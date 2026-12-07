import { BrowserWindow, ipcMain, WebContents } from 'electron'
import { FileFailure } from './boardProtocol'
import type { installSerialIpc } from './serialIpc'
import type { SerialFileService } from './serialFileService'

interface Handle {
    id?: string
    sender: WebContents
    generation: string
    signal: AbortSignal
    service: SerialFileService
    dispose: () => Promise<null>
}

export function installSerialFileIpc (view: ReturnType<typeof installSerialIpc>): () => Promise<void> {
    const handles = new Set<Handle>()
    const services = new Map<AbortSignal, SerialFileService>()
    function owned (sender: WebContents, generation: string) {
        const current = view(sender, generation)
        if (!services.has(current.signal)) {
            const service = current.session.files
            services.set(current.signal, service)
            current.signal.addEventListener('abort', () => {
                services.delete(current.signal)
                for (const h of handles) {
                    if (h.signal === current.signal) { void h.dispose().catch(() => undefined) }
                }
                void service.stop().catch(() => undefined)
            }, { once: true })
        }
        return current
    }
    let stopping = false
    function listen (op: string, handler: (sender: WebContents, args: any) => unknown) {
        ipcMain.handle('coport-serial-fs:' + op, async (event, args) => {
            try {
                if (stopping || !BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
                    throw new FileFailure('invalid_argument')
                }
                return { ok: true, result: await handler(event.sender, args ?? {}) }
            } catch (error) {
                return { ok: false, error: { code: error.code ?? 'remote_error', message: error.message, reason: error.reason,
                    details: error.details, retryable: ['busy', 'not_ready', 'timeout', 'transfer_failed'].includes(error.code) } }
            }
        })
    }
    listen('open', (sender, { generation, probe }) => {
        if (typeof probe !== 'boolean') { throw new FileFailure('invalid_argument') }
        const { session, signal } = owned(sender, generation)
        return session.files.open(probe, signal)
    })
    for (const op of ['list', 'stat', 'realpath', 'readlink', 'mkdir', 'rmdir', 'unlink']) {
        listen(op, (sender, { generation, path }) => {
            const { session, signal } = owned(sender, generation)
            return session.files.pathOp(op, path, signal)
        })
    }
    function registerStart (direction: 'pull' | 'push') {
        listen(direction, async (sender, { generation, path, size }) => {
            const { session, signal } = owned(sender, generation)
            if (Array.from(handles).filter(h => h.sender === sender).length >= 16) { throw new FileFailure('busy', 'line_busy') }
            const service = session.files
            let closing: Promise<null> | undefined = undefined
            const ready = service.start(direction, path, size, signal)
            // Lifecycle callbacks run only after the handle is registered below.
            function dispose (): Promise<null> {
                return closing ??= ready.then(({ id }) => service.close(id), () => null).finally(() => {
                    // eslint-disable-next-line @typescript-eslint/no-use-before-define
                    handles.delete(handle)
                })
            }
            const handle: Handle = { service, sender, generation, signal, dispose }
            handles.add(handle)
            try {
                const result = await ready
                handle.id = result.id
                if (signal.aborted || stopping) { throw new FileFailure('channel_lost') }
                return result
            } catch (error) {
                await dispose()
                throw error
            }
        })
    }
    registerStart('pull')
    registerStart('push')
    for (const op of ['read', 'write', 'verify', 'finish', 'close']) {
        listen(op, async (sender, { id, bytes }) => {
            const handle = Array.from(handles).find(h => h.sender === sender && h.id === id && typeof id === 'string')
            if (!handle && op === 'close') { return null }
            if (!handle) { throw new FileFailure('channel_lost') }
            view(sender, handle.generation)
            if (op === 'close') { return handle.dispose() }
            if (op === 'write') { return handle.service.write(id, bytes) }
            if (op === 'read') { return handle.service.read(id) }
            if (op === 'verify') { return handle.service.verify(id) }
            const result = await handle.service.finish(id)
            await handle.dispose()
            return result
        })
    }
    return async () => {
        stopping = true
        await Promise.allSettled(Array.from(handles, h => h.dispose()))
        await Promise.allSettled(Array.from(services.values(), service => service.stop()))
    }
}
