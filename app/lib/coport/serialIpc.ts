import { randomUUID } from 'node:crypto'
import { listSerialPorts } from './serialDevice'
import { SerialSettingsStore } from './serialSettingsStore'
import { BrowserWindow, ipcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { SERIAL_BUDGET, SerialFailure } from './serialHub'
import { SessionManager, SerialSession, TerminalSize, SerialConfig } from './sessionManager'

function activeParameters (config: SerialConfig): object {
    const { port, baudrate, databits, stopbits, parity, rtscts, xon, xoff, xany } = config
    return { port, baudrate, databits, stopbits, parity, flowControl: { rtscts, xon, xoff, xany } }
}

function terminalSize ({ cols, rows }: TerminalSize): TerminalSize {
    if (!Number.isInteger(cols) || cols < 2 || cols > 1000 ||
        !Number.isInteger(rows) || rows < 1 || rows > 1000) {
        throw new SerialFailure('invalid_argument', 'Invalid terminal dimensions')
    }
    return { cols, rows }
}

interface View {
    viewId: string
    window: BrowserWindow
    signal: AbortSignal
    sender: WebContents
    profileId?: string
    dispose: () => Promise<void>
    attach: (size: TerminalSize, legacyDisplay?: boolean) => Promise<ReturnType<SerialSession['snapshot']>>
    resize: (size: TerminalSize) => Promise<void>
}

export function installSerialIpc (manager: SessionManager, store: SerialSettingsStore, testHeadless = false): (sender: WebContents, generation: string) => { signal: AbortSignal, session: SerialSession } {
    const views = new Map<string, View>()

    const pendingViews = new Map<string, { sender: WebContents, cancelled: boolean }>()

    function listen (action: string, handler: (event: IpcMainInvokeEvent, args: any) => unknown): void {
        ipcMain.handle(`coport-serial:${action}`, async (event, args) => {
            try {
                if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
                    throw new SerialFailure('invalid_argument', 'Serial IPC requires the main window frame')
                }
                return { ok: true, result: await handler(event, args ?? {}) }
            } catch (error) {
                if (error instanceof SerialFailure) {
                    return { ok: false, error: {
                        code: error.code, message: error.message,
                        retryable: ['device_not_found', 'port_busy', 'busy', 'queue_full', 'timeout'].includes(error.code),
                        ...(error.conflict ? { conflict: error.conflict } : {}),
                        ...(error.active ? { active: activeParameters(error.active as SerialConfig) } : {}),
                    } }
                }
                console.error('coport: serial IPC failed', error)
                return { ok: false, error: { code: 'channel_lost', message: error.message, retryable: false } }
            }
        })
    }

    function reserveView (session: SerialSession, sender: WebContents, window: BrowserWindow, viewId: string, token: symbol, profileId?: string): void {
        const generation = session.generation
        const lifetime = new AbortController()
        const pending = new Map<number, number>()
        let buffered = 0
        let sentSeq = -1
        let attachPromise: ReturnType<View['attach']> | undefined = undefined
        let attached = false
        let view: View | undefined = undefined
        const output = (event: { seq: number, bytes: Buffer }) => {
            if (!attached || sender.isDestroyed()) {
                return
            }
            buffered += event.bytes.length
            if (buffered > SERIAL_BUDGET) {
                sender.send('coport-serial:view-detached', { generation })
                view?.dispose()
                return
            }
            sentSeq = event.seq
            pending.set(event.seq, event.bytes.length)
            sender.send('coport-serial:output', event)
        }
        const ack = (seq: number) => {
            if (seq > sentSeq) {
                return
            }
            for (const [key, bytes] of pending) {
                if (key > seq) {
                    break
                }
                pending.delete(key)
                buffered -= bytes
            }
        }
        const fileState = (state: object) => {
            if (!sender.isDestroyed()) { sender.send('coport-serial-fs:state', state) }
        }
        const ended = (event: object) => {
            if (!sender.isDestroyed()) {
                sender.send('coport-serial:ended', event)
            }
            view?.dispose()
        }
        const checkAttachedWindow = () => {
            if (views.get(generation) !== view || sender.isDestroyed()) {
                throw new SerialFailure('channel_lost', 'Serial view was detached')
            }
        }
        const onAck = (event: IpcMainEvent, data?: { generation: string, seq: number }) => {
            if (event.sender === sender && data?.generation === generation && Number.isSafeInteger(data.seq)) {
                ack(data.seq)
            }
        }
        const navigation = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
            if (isMainFrame && !isInPlace) {
                view?.dispose()
            }
        }
        const dispose = () => {
            if (lifetime.signal.aborted) {
                return Promise.resolve()
            }
            lifetime.abort()
            if (views.get(generation) === view) {
                views.delete(generation)
            }
            session.off('output', output)
            session.off('file-state', fileState)
            session.off('ended', ended)
            sender.off('destroyed', dispose)
            sender.off('render-process-gone', dispose)
            sender.off('did-start-navigation', navigation)
            ipcMain.off('coport-serial:ack', onAck)
            return manager.release(generation, token).catch(console.error)
        }
        view = {
            sender, window, viewId, profileId, signal: lifetime.signal,
            dispose,
            attach: ({ cols, rows }, legacyDisplay) => {
                const attach = () => {
                    checkAttachedWindow()
                    session.terminal.resize(cols, rows)
                    const result = session.snapshot(legacyDisplay)
                    attached = true
                    return result
                }
                return attachPromise ??= (legacyDisplay ? session.afterOutput(attach)
                    : session.afterSnapshotBoundary(attach, lifetime.signal)).catch(error => {
                    attachPromise = undefined
                    throw error
                })
            },
            resize: ({ cols, rows }) => session.afterOutput(() => {
                checkAttachedWindow()
                if (!attached) {
                    throw new SerialFailure('channel_lost', 'Serial view is not attached')
                }
                session.terminal.resize(cols, rows)
                sender.send('coport-serial:resized', { generation, cols, rows })
            }),
        }
        views.set(generation, view)
        session.on('output', output)
        session.on('file-state', fileState)
        session.on('ended', ended)
        sender.once('destroyed', dispose)
        sender.once('render-process-gone', dispose)
        sender.on('did-start-navigation', navigation)
        ipcMain.on('coport-serial:ack', onAck)
    }

    const ensureView = (terminalReplies: boolean) => async (
        { sender }: IpcMainInvokeEvent, { config, reveal, windowId, profileId, cols, rows, viewId = randomUUID(), replace },
    ) => {
        const window = BrowserWindow.fromWebContents(sender)!
        if (typeof reveal !== 'boolean' || (reveal && windowId !== window.id)) {
            throw new SerialFailure('invalid_argument', 'Reveal requires the caller window ID')
        }
        const savedProfile = reveal && typeof profileId === 'string' && profileId ? profileId : undefined
        if (typeof viewId !== 'string' || viewId.length === 0 || pendingViews.has(viewId) ||
            [...views.values()].some(view => view.viewId === viewId)) {
            throw new SerialFailure('invalid_argument', 'Expected a unique view ID')
        }
        if (replace !== undefined && (!reveal || !replace || typeof replace.generation !== 'string' ||
            !Number.isSafeInteger(replace.configRevision) || replace.configRevision < 1)) {
            throw new SerialFailure('invalid_argument', 'Invalid replacement token')
        }
        const size = reveal ? terminalSize({ cols, rows }) : undefined
        const token = Symbol('ui')
        const pending = { sender, cancelled: false }
        const cancel = () => { pending.cancelled = true }
        const navigation = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
            if (mainFrame && !inPlace) {
                cancel()
            }
        }
        pendingViews.set(viewId, pending)
        sender.once('destroyed', cancel)
        sender.once('render-process-gone', cancel)
        sender.on('did-start-navigation', navigation)
        const start = Date.now()
        try {
            const { session, reused } = await manager.ensure(config, terminalReplies, savedProfile, size,
                reveal ? { token, kind: 'ui' } : undefined, replace, viewId)
            const generation = session.generation
            const result = { generation, reused, canonicalPath: session.path, configRevision: session.configRevision }
            if (pending.cancelled || sender.isDestroyed()) {
                await manager.release(generation, token)
                console.info('coport: cancelled serial view', { viewId, generation, lateCancel: true,
                    closed: !session.hub.connected, ms: Date.now() - start })
                throw new SerialFailure('channel_lost', 'Serial view was detached')
            }
            if (!reveal) {
                return result
            }
            const existing = views.get(generation)
            if (existing && !existing.window.isDestroyed()) {
                await manager.release(generation, token)
                if (!testHeadless) {
                    if (existing.window.isMinimized()) {
                        existing.window.restore()
                    }
                    existing.window.show()
                    existing.window.focus()
                }
                existing.sender.send('coport-serial:focus', { generation })
                await store.save({ ...session.config, port: session.path })
                return { ...result, focus: { windowId: existing.window.id, tabId: generation } }
            }
            session.setTerminalReplies(terminalReplies)
            reserveView(session, sender, window, viewId, token, savedProfile)
            await store.save({ ...session.config, port: session.path })
            if (views.get(generation)?.viewId !== viewId) {
                throw new SerialFailure('channel_lost', 'Serial view was detached')
            }
            return { ...result, activeBaudrate: session.config.baudrate }
        } finally {
            pendingViews.delete(viewId)
            sender.off('destroyed', cancel)
            sender.off('render-process-gone', cancel)
            sender.off('did-start-navigation', navigation)
        }
    }
    listen('list-ports', async () => ({ ports: await listSerialPorts(), activeSessions: manager.listSessions() }))
    listen('get-prefs', (_event, { port }) => {
        if (port !== undefined && (typeof port !== 'string' || !port)) {
            throw new SerialFailure('invalid_argument', 'Invalid port')
        }
        return store.get(port)
    })
    listen('ensure', ensureView(true))
    // Hex monitoring still parses authoritative history, without replying to bytes as terminal queries.
    listen('ensure-hex-view', ensureView(false))

    function ownedView (sender: WebContents, generation: string): View {
        manager.get(generation)
        const view = views.get(generation)
        if (view?.sender !== sender) {
            throw new SerialFailure('channel_lost', 'Serial view is not attached to this window')
        }
        return view
    }

    listen('attach', ({ sender }, args) => ownedView(sender, args.generation).attach(terminalSize(args)))
    // This private renderer path reuses the attach lifecycle for legacy output modes.
    listen('attach-display', ({ sender }, args) => ownedView(sender, args.generation).attach(terminalSize(args), true))
    listen('resize', ({ sender }, args) => ownedView(sender, args.generation).resize(terminalSize(args)))
    listen('input', ({ sender }, { generation, bytes }) => {
        ownedView(sender, generation)
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > SERIAL_BUDGET) {
            throw new SerialFailure('invalid_argument', 'Serial input must contain 1–65536 bytes')
        }
        return { queued: manager.get(generation).hub.enqueue(Buffer.from(bytes), 'human') }
    })
    listen('detach', async ({ sender }, { generation, viewId }) => {
        if (!generation && !viewId) {
            throw new SerialFailure('invalid_argument', 'Expected generation or view ID')
        }
        const pending = pendingViews.get(viewId)
        if (pending?.sender === sender) {
            pending.cancelled = true
        }
        const view = generation ? views.get(generation) : [...views.values()].find(item => item.viewId === viewId)
        if (view?.sender === sender && (!viewId || view.viewId === viewId)) {
            await view.dispose()
        }
        return null
    })
    listen('update-baudrate', ({ sender }, { generation, baudrate }) => {
        const view = ownedView(sender, generation)
        return manager.get(generation).changeBaudRate(baudrate, view.profileId, config => store.save(config))
    })
    listen('disconnect', ({ sender }, { generation }) => {
        ownedView(sender, generation)
        return manager.disconnect(generation)
    })
    return (sender: WebContents, generation: string) => ({
        signal: ownedView(sender, generation).signal,
        session: manager.get(generation),
    })
}
