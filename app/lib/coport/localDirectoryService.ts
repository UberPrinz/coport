import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const MAX_RECENT_DIRECTORIES = 20
const STAT_CONCURRENCY = 32

interface LocalDirectoryEntry {
    path: string
    name: string
    mtimeMs: number
}

interface ListDownloadsResult {
    available: boolean
    reason: 'not_found' | 'permission_denied' | 'error' | null
    rootPath: string
    directories: LocalDirectoryEntry[]
    scanDurationMs: number
}

export async function listRecentSubdirectories (
    rootPath: string,
    { limit = MAX_RECENT_DIRECTORIES }: { limit?: number } = {},
): Promise<ListDownloadsResult> {
    const started = performance.now()
    const maxEntries = Number.isFinite(limit) ? Math.min(MAX_RECENT_DIRECTORIES, Math.max(1, Math.floor(limit))) : MAX_RECENT_DIRECTORIES
    let entryCount = 0

    try {
        const entries = await fs.readdir(rootPath, { withFileTypes: true })
        entryCount = entries.length
        const candidates = entries.filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
        const directories: LocalDirectoryEntry[] = []
        let next = 0
        await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, async () => {
            while (next < candidates.length) {
                const { name } = candidates[next++]
                const path = join(rootPath, name)
                try {
                    const stat = await fs.stat(path)
                    if (stat.isDirectory()) {
                        directories.push({ path, name, mtimeMs: stat.mtimeMs })
                    }
                } catch {
                    // A broken link or a single inaccessible entry does not invalidate the scan.
                }
            }
        }))

        directories.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
        const returned = directories.slice(0, maxEntries)
        const scanDurationMs = performance.now() - started
        const context = { rootPath, entryCount, returnedCount: returned.length, scanDurationMs }
        if (scanDurationMs > 80) {
            console.warn('coport: Downloads directory scan', context)
        } else {
            console.info('coport: Downloads directory scan', context)
        }
        return { available: true, reason: null, rootPath, directories: returned, scanDurationMs }
    } catch (error) {
        const errorCode = (error as { code?: string }).code
        const scanDurationMs = performance.now() - started
        console.warn('coport: Downloads directory unavailable', { rootPath, entryCount, returnedCount: 0, scanDurationMs, errorCode })
        const reason = errorCode === 'ENOENT' ? 'not_found' : errorCode === 'EACCES' || errorCode === 'EPERM' ? 'permission_denied' : 'error'
        return { available: false, reason, rootPath, directories: [], scanDurationMs }
    }
}
