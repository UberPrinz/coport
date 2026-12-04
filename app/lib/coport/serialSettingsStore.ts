import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { canonicalDarwinPort, serialConfig, SerialConfig } from './sessionManager'

interface Prefs extends Omit<SerialConfig, 'port'> { updatedAt: number }

export class SerialSettingsStore {
    private loaded?: Promise<Record<string, Prefs>>
    private writing = Promise.resolve()

    constructor (private path: string) {}

    private entries (): Promise<Record<string, Prefs>> {
        return this.loaded ??= this.load()
    }

    private async load (): Promise<Record<string, Prefs>> {
        const entries: Record<string, Prefs> = Object.create(null)
        try {
            const data = JSON.parse(await readFile(this.path, 'utf8'))
            if (data.version !== 1 || !data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
                throw new Error('Invalid settings format')
            }
            for (const [key, raw] of Object.entries(data.entries)) {
                const prefs = raw as Prefs
                const { port, ...params } = serialConfig({ ...prefs, port: key })
                if (Object.keys(params).some(field => !(field in prefs)) || !Number.isSafeInteger(prefs.updatedAt)) {
                    throw new Error('Invalid timestamp')
                }
                entries[canonicalDarwinPort(port)] = { ...params, updatedAt: prefs.updatedAt }
            }
            this.trim(entries)
            return entries
        } catch (error) {
            if (error.code !== 'ENOENT') {
                this.warn('load', error, 0)
            }
            return Object.create(null)
        }
    }

    private warn (stage: string, error: Error & { code?: string }, count: number): void {
        console.warn('coport: serial settings', { file: basename(this.path), stage, code: error.code ?? error.name, count })
    }

    private trim (entries: Record<string, Prefs>): void {
        const keys = Object.keys(entries).sort((a, b) => entries[b].updatedAt - entries[a].updatedAt)
        for (const key of keys.slice(100)) {
            Reflect.deleteProperty(entries, key)
        }
    }

    async get (port?: string): Promise<{ entries: Record<string, Prefs> } | { canonicalPath: string, prefs: Prefs | null }> {
        await this.writing
        const entries = await this.entries()
        if (port === undefined) {
            return { entries: { ...entries } }
        }
        const canonicalPath = canonicalDarwinPort(port)
        return { canonicalPath, prefs: Object.prototype.hasOwnProperty.call(entries, canonicalPath) ? { ...entries[canonicalPath] } : null }
    }

    save (config: SerialConfig): Promise<boolean> {
        const save = async () => {
            const current = await this.entries()
            const { port, ...params } = config
            const updatedAt = Math.max(Date.now(), ...Object.values(current).map(prefs => prefs.updatedAt + 1))
            const entries = { ...current, [canonicalDarwinPort(port)]: { ...params, updatedAt } }
            this.trim(entries)
            const temp = this.path + '.' + randomUUID()
            try {
                await writeFile(temp, JSON.stringify({ version: 1, entries }), { mode: 0o600, flag: 'wx' })
                await rename(temp, this.path)
                this.loaded = Promise.resolve(entries)
                return true
            } catch (error) {
                await unlink(temp).catch(() => undefined)
                this.warn('persist', error, Object.keys(current).length)
                return false
            }
        }
        const result = this.writing.then(save)
        this.writing = result.then(() => undefined, () => undefined)
        return result
    }
}
