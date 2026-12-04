/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'
import { Component, Injector, Input } from '@angular/core'
import {
    AppService,
    Platform,
    ProfilesService,
    RecoveryToken,
    SelectorOption,
    SelectorService,
    SplitTabComponent,
} from 'tabby-core'
import { BaseTerminalTabComponent, ConnectableTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import {
    BAUD_RATES,
    SerialIpcError,
    SerialPortInfo,
    SerialProfile,
    SerialReplaceToken,
    SerialSession,
} from '../api'
import { SerialService } from '../services/serial.service'
import {
    canonicalSerialPort,
    serialPortWeight,
    serialProfileIdForPort,
} from '../services/serialPorts'
import {
    SerialActiveParams,
    SerialAttemptContext,
    SerialAttemptResult,
    SerialReconnectController,
    SerialReconnectSnapshot,
    SerialReconnectState,
} from '../utils/serialReconnect'

const OSC_FOCUS_IN = Buffer.from('\x1b[I')
const OSC_FOCUS_OUT = Buffer.from('\x1b[O')

/** @hidden */
@Component({
    selector: 'serial-tab',
    template: `${BaseTerminalTabComponent.template} ${require('./serialTab.component.pug')}`,
    styleUrls: ['./serialTab.component.scss', ...BaseTerminalTabComponent.styles],
    animations: BaseTerminalTabComponent.animations,
})
export class SerialTabComponent extends ConnectableTerminalTabComponent<SerialProfile> {
    readonly preferRightSplitForExternalShell = true
    @Input() skipNonStandardBaudConfirm = false
    session: SerialSession|null = null
    Platform = Platform
    reconnectSnapshot: SerialReconnectSnapshot

    private readonly reconnectController: SerialReconnectController
    private readonly serial: SerialService
    private lastWrite: Promise<void> = Promise.resolve()
    private closing = false
    private switchingTarget = false
    private hasConnectedOnce = false
    private activeAttemptSession: SerialSession|null = null
    private confirmedNonStandardBauds = new Set<number>()
    private lastTerminalNoticeKey: string | null = null
    private lastLoggedVisualKey: string | null = null

    constructor (
        injector: Injector,
        private selector: SelectorService,
    ) {
        super(injector)
        this.serial = injector.get(SerialService)
        this.enableToolbar = true
        this.reconnectController = new SerialReconnectController({
            attemptConnect: context => this.attemptConnect(context),
            onStateChange: snapshot => this.zone.run(() => this.onReconnectStateChange(snapshot)),
        })
        this.reconnectSnapshot = this.reconnectController.getSnapshot()
    }

    get reconnectState (): SerialReconnectState {
        return this.reconnectSnapshot.state
    }

    get isWaitingState (): boolean {
        const { state, waitMode, pausedReason } = this.reconnectSnapshot
        return state === 'waiting_device' || state === 'waiting_busy' ||
            (state === 'connecting' && waitMode !== null && pausedReason === null)
    }

    get isPausedState (): boolean {
        const { state, pausedReason } = this.reconnectSnapshot
        return state === 'paused' || (state === 'connecting' && pausedReason !== null)
    }

    get statusTooltip (): string {
        if (this.session?.open) {
            return `已连接 ${this.profile.options.port} (${this.profile.options.baudrate})`
        }
        if (this.isWaitingState) {
            const mode = this.reconnectSnapshot.waitMode ?? this.reconnectSnapshot.state
            return mode === 'waiting_busy'
                ? '端口正被其他进程占用，每 1000 ms 自动重试'
                : '等待串口设备上线，每 500 ms 自动重连'
        }
        if (this.isPausedState) {
            return '已暂停自动重连'
        }
        if (this.reconnectState === 'conflict') {
            return '串口参数冲突，等待确认'
        }
        return '串口未连接'
    }

    get conflictParamsSummary (): string {
        const active = this.reconnectSnapshot.active
        if (!active) {
            return ''
        }
        const parityChar = active.parity ? active.parity.slice(0, 1).toUpperCase() : 'N'
        return `${active.baudrate} (${active.databits}${parityChar}${active.stopbits})`
    }

    get conflictHolderSummary (): string {
        const conflict = this.reconnectSnapshot.conflict
        if (!conflict) {
            return ''
        }
        const parts: string[] = []
        if (conflict.mcpRefs > 0) {
            parts.push(`AI/MCP 绑定 ${conflict.mcpRefs}`)
        }
        if (conflict.uiAttached) {
            parts.push('已有窗口标签打开')
        }
        return parts.join(' · ')
    }

    ngOnInit () {
        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendInput('\x1b[H')
                    break
                case 'end':
                    this.sendInput('\x1b[F')
                    break
                case 'restart-serial-session':
                    void this.reconnect()
                    break
            }
        })

        super.ngOnInit()

        // coport: The main-process xterm is the sole producer of device replies.
        this.frontend!.suppressDeviceReports = true
        setImmediate(() => {
            this.setTitle(this.profile.name)
        })
    }

    protected clearServiceMessagesOnConnect (): void {
        // coport: The view was already reset before snapshot replay.
    }

    sendInput (data: string|Buffer): void {
        const buf = data instanceof Buffer ? data : Buffer.from(data, 'utf-8')
        if (buf.equals(OSC_FOCUS_IN) || buf.equals(OSC_FOCUS_OUT)) {
            return
        }
        const state = this.reconnectController.state
        if (state === 'waiting_device' || state === 'waiting_busy' || state === 'paused' || state === 'disconnected') {
            this.reconnectController.triggerImmediateRetry()
            return
        }
        if (state !== 'connected' || !this.session?.open) {
            return
        }
        super.sendInput(buf)
    }

    async write (text: string): Promise<void> {
        this.lastWrite = super.write(text)
        await this.lastWrite
    }

    async initializeSession () {
        await super.initializeSession()
        const baudrate = Number(this.profile.options.baudrate)
        const confirmed = await this.confirmNonStandardBaudRateIfNeeded(baudrate)
        if (!confirmed || this.closing) {
            return
        }
        this.reconnectController.start()
    }

    protected attachSessionHandlers () {
        this.attachSessionHandler(this.session!.serviceMessage$, msg => {
            void this.write(`\r\n${colors.black.bgWhite(' Serial ')} ${msg}\r\n`)
            this.session?.resize(this.size.columns, this.size.rows)
        })
        super.attachSessionHandlers()
    }

    protected onSessionClosed (destroyOnSessionClose = false): void {
        if (this.isDisconnectedByHand || this.switchingTarget) {
            return
        }
        if (destroyOnSessionClose || this.profile.behaviorOnSessionEnd === 'close') {
            this.destroy()
        }
    }

    protected onSessionDestroyed (): void {
        const endedSession = this.session
        const endReason = endedSession?.endReason
        if (this.activeAttemptSession === endedSession) {
            this.activeAttemptSession = null
        }
        this.setSession(null)
        this.frontend?.resetTerminalModes()

        if (this.closing || this.switchingTarget) {
            return
        }
        if (this.isDisconnectedByHand) {
            this.reconnectController.markDisconnected('disconnected', 'Disconnected by user')
            return
        }
        if (endReason === 'device_lost') {
            if (this.profile.behaviorOnSessionEnd === 'close') {
                return
            }
            this.reconnectController.onSessionEnded('device_lost', 'Serial device disconnected')
            return
        }
        if (this.reconnectController.state === 'connected') {
            this.reconnectController.onSessionEnded(endReason ?? 'disconnected')
        }
    }

    async changePort (): Promise<void> {
        if (this.hostApp.platform === Platform.Web) {
            return
        }
        const profilesService = this.injector.get(ProfilesService)
        const currentCanonical = this.profile.options.port ? canonicalSerialPort(this.profile.options.port) : ''

        const buildOptions = async (): Promise<SelectorOption<SerialPortInfo>[]> => {
            const [{ ports }, prefs] = await Promise.all([
                this.serial.listPortsWithState(),
                this.serial.getDevicePrefs(),
            ])
            const options: SelectorOption<SerialPortInfo>[] = []
            for (const port of ports) {
                const canonical = canonicalSerialPort(port.name)
                const isCurrent = canonical === currentCanonical
                const builtinStub = {
                    id: serialProfileIdForPort(canonical),
                    type: 'serial',
                    name: canonical,
                    isBuiltin: true,
                    options: { port: canonical },
                }
                if (!isCurrent && !port.activeSession && profilesService.isProfileBlacklisted(builtinStub)) {
                    continue
                }
                const remembered = Object.prototype.hasOwnProperty.call(prefs, canonical) ? prefs[canonical] : undefined
                const descParts = [
                    isCurrent ? '当前端口' : '',
                    port.description ?? '',
                    !port.activeSession && remembered ? `${remembered.baudrate} bps` : '',
                ].filter(Boolean)
                const orderMatch = /^\/dev\/(?:cu|tty)\.(wchusbserial|usbserial-)(.+)$/.exec(canonical)
                options.push({
                    key: canonical,
                    name: canonical,
                    description: descParts.join(' · ') || undefined,
                    icon: 'fas fa-microchip',
                    weight: port.activeSession && !port.activeSession.uiAttached && port.activeSession.mcpRefs > 0
                        ? 0
                        : serialPortWeight(canonical),
                    ...(orderMatch ? {
                        searchOrderGroup: orderMatch[2],
                        searchOrderPriority: orderMatch[1] === 'wchusbserial' ? 0 : 1,
                    } : {}),
                    result: port,
                })
            }
            return options
        }

        const selected = await this.selector.show<SerialPortInfo>(
            this.translate.instant('Select serial port'),
            await buildOptions(),
            {
                onRefresh: buildOptions,
                refreshTooltip: this.translate.instant('Refresh serial ports (⌘R / F5)'),
            },
        ).catch(() => null)

        if (!selected || this.closing) {
            return
        }

        const nextPort = canonicalSerialPort(selected.name)
        if (nextPort === currentCanonical) {
            if (!this.session?.open) {
                this.isDisconnectedByHand = false
                this.lastTerminalNoticeKey = null
                this.reconnectController.resetAndConnect()
            }
            return
        }

        this.switchingTarget = true
        this.isDisconnectedByHand = false
        this.lastTerminalNoticeKey = null
        try {
            if (selected.activeSession) {
                this.applySerialConfig(selected.activeSession.config)
                this.skipNonStandardBaudConfirm = true
            } else {
                const remembered = await this.serial.getDevicePrefs(nextPort)
                if (remembered) {
                    this.applySerialConfig({ ...remembered, port: nextPort })
                    this.skipNonStandardBaudConfirm = true
                } else {
                    this.profile.options.port = nextPort
                    if (!this.profile.options.baudrate) {
                        this.profile.options.baudrate = 115200
                    }
                }
            }

            const oldSession = this.session ?? this.activeAttemptSession
            this.activeAttemptSession = null
            this.setSession(null)
            if (oldSession) {
                await oldSession.destroy().catch(() => undefined)
            }
            this.setTitle(nextPort)
        } finally {
            this.switchingTarget = false
        }

        if (!this.isClosing()) {
            this.reconnectController.resetAndConnect()
        }
    }

    private isClosing (): boolean {
        return this.closing
    }

    async changeBaudRate (): Promise<void> {
        if (this.hostApp.platform === Platform.Web) {
            return
        }
        const rate = await this.selector.show<number>(
            this.translate.instant(_('Baud rate')),
            BAUD_RATES.map(x => ({
                name: x.toString(), result: x, weight: x,
            })),
        ).catch(() => null)
        if (!rate || this.closing) {
            return
        }

        if (this.session?.open) {
            if (rate !== this.profile.options.baudrate) {
                await this.session.changeBaudRate(rate).catch(error => this.notifications.error(error.message))
            }
            return
        }

        this.profile.options.baudrate = rate
        this.isDisconnectedByHand = false
        this.lastTerminalNoticeKey = null
        const pending = this.activeAttemptSession
        if (pending && !pending.open) {
            this.activeAttemptSession = null
            this.setSession(null)
            await pending.destroy().catch(() => undefined)
        }
        this.reconnectController.resetAndConnect()
    }

    pauseReconnect (): void {
        this.reconnectController.pause()
    }

    resumeReconnect (): void {
        this.isDisconnectedByHand = false
        this.reconnectController.resume()
    }

    retryNow (): void {
        this.isDisconnectedByHand = false
        this.reconnectController.triggerImmediateRetry()
    }

    attachWithActiveConfig (): void {
        const active = this.reconnectSnapshot.active
        if (!active || this.closing) {
            return
        }
        this.applyActiveParams(active)
        this.skipNonStandardBaudConfirm = true
        this.isDisconnectedByHand = false
        this.lastTerminalNoticeKey = null
        this.reconnectController.resetAndConnect()
    }

    replaceActiveSession (): void {
        const conflict = this.reconnectSnapshot.conflict
        if (!conflict || this.closing) {
            return
        }
        this.isDisconnectedByHand = false
        this.lastTerminalNoticeKey = null
        this.reconnectController.resetAndConnect({
            generation: conflict.generation,
            configRevision: conflict.configRevision,
        })
    }

    private async attemptConnect (context: SerialAttemptContext): Promise<SerialAttemptResult> {
        if (this.closing || !this.frontend) {
            return { ok: false, error: { code: 'channel_lost', message: 'Tab closing', retryable: false } }
        }
        return this.runSingleAttempt(context, context.replace)
    }

    private async runSingleAttempt (
        context: SerialAttemptContext,
        replace?: SerialReplaceToken,
    ): Promise<SerialAttemptResult> {
        const session = new SerialSession(this.injector, this.profile, {
            focus: () => this.focusSerialTab(),
            replay: (snapshot, meta) => {
                // coport: The spinner clears the cursor line when stopped.
                this.stopSpinner()
                if (meta.reused || !this.hasConnectedOnce) {
                    return this.write('\x1bc' + snapshot)
                }
                const port = this.profile.options.port
                const baudrate = this.profile.options.baudrate
                const banner = `\r\n${colors.black.bgGreen(' Serial ')} Reconnected to ${port} (${baudrate})\r\n`
                return this.write(snapshot ? banner + snapshot : banner)
            },
            flush: () => this.lastWrite,
        }, this.frontend as XTermFrontend)

        this.activeAttemptSession = session
        this.setSession(session)

        const showSpinner = !this.hasConnectedOnce && context.trigger === 'initial'
        if (showSpinner) {
            this.startSpinner(this.translate.instant(_('Connecting')))
        }

        try {
            await session.start(replace ? { replace } : undefined)
            if (this.closing || this.activeAttemptSession !== session) {
                await session.destroy().catch(() => undefined)
                return { ok: false, error: { code: 'channel_lost', message: 'Serial attempt superseded', retryable: false } }
            }
            this.stopSpinner()
            if (session.focusedExisting) {
                this.activeAttemptSession = null
                this.destroy()
                return { ok: true, focusedExisting: true }
            }
            if (!session.open) {
                const reason = session.endReason
                if (reason === 'device_lost') {
                    if (this.profile.behaviorOnSessionEnd === 'close') {
                        return { ok: false, error: { code: 'channel_lost', message: 'Serial session closed', retryable: false } }
                    }
                    return { ok: false, error: { code: 'device_lost', message: 'Serial device disconnected', retryable: true } }
                }
                return { ok: false, error: { code: 'channel_lost', message: 'Serial session detached', retryable: false } }
            }
            this.hasConnectedOnce = true
            this.lastTerminalNoticeKey = null
            if (session.canonicalPath && this.profile.isBuiltin) {
                this.setTitle(this.profile.name)
            }
            session.resize(this.size.columns, this.size.rows)
            return { ok: true }
        } catch (error) {
            this.stopSpinner()
            if (this.activeAttemptSession === session) {
                this.activeAttemptSession = null
                if (this.session === session) {
                    this.setSession(null)
                }
            }
            await session.destroy().catch(() => undefined)

            if (replace && error instanceof SerialIpcError && error.code === 'channel_lost' && !this.closing) {
                // Target session selected for replacement ended before replace ran; try fresh open once.
                return this.runSingleAttempt(context, undefined)
            }
            if (error instanceof SerialIpcError) {
                return {
                    ok: false,
                    error: {
                        code: error.code,
                        message: error.message,
                        retryable: error.retryable,
                        active: error.active,
                        conflict: error.conflict,
                    },
                }
            }
            return {
                ok: false,
                error: {
                    code: 'port_unavailable',
                    message: error instanceof Error ? error.message : String(error),
                    retryable: false,
                },
            }
        }
    }

    private onReconnectStateChange (snapshot: SerialReconnectSnapshot): void {
        this.reconnectSnapshot = snapshot
        if (this.closing || snapshot.state === 'disposed') {
            return
        }

        const visualKey = `${this.visualStateKey(snapshot)}:${snapshot.reason ?? ''}:${this.profile.options.port}:${this.profile.options.baudrate}`
        if (visualKey !== this.lastLoggedVisualKey) {
            this.lastLoggedVisualKey = visualKey
            this.logger.info('Serial reconnect state changed', {
                viewId: this.activeAttemptSession?.viewId ?? null,
                fromState: snapshot.previousState,
                toState: snapshot.state,
                port: this.profile.options.port,
                baudrate: this.profile.options.baudrate,
                reason: snapshot.reason,
                nextDelayMs: snapshot.nextDelayMs,
            })
        }

        if (snapshot.state === 'connecting' || snapshot.state === 'connected') {
            return
        }

        const port = this.profile.options.port || 'serial'
        const noticeKey = `${snapshot.state}:${snapshot.reason ?? ''}:${port}:${this.profile.options.baudrate}:${snapshot.conflict?.generation ?? ''}:${snapshot.conflict?.configRevision ?? ''}`
        if (noticeKey === this.lastTerminalNoticeKey) {
            return
        }
        this.lastTerminalNoticeKey = noticeKey

        if (snapshot.state === 'waiting_device') {
            const detail = snapshot.reason === 'device_lost'
                ? `设备 ${port} 已断开，正在等待重新上线（每 500 ms 自动重连，按任意键立即重试）...`
                : `等待设备 ${port} 上线（每 500 ms 自动重连，按任意键立即重试）...`
            void this.write(`\r\n${colors.black.bgYellow(' Serial ')} ${colors.yellow(detail)}\r\n`)
        } else if (snapshot.state === 'waiting_busy') {
            void this.write(`\r\n${colors.black.bgYellow(' Serial ')} ${colors.yellow(`端口 ${port} 正被其他进程占用（每 1000 ms 自动重试，按任意键立即重试）...`)}\r\n`)
        } else if (snapshot.state === 'paused') {
            void this.write(`\r\n${colors.black.bgWhite(' Serial ')} 已暂停自动重连（按任意键或点击“立即重试”手动探测）\r\n`)
        } else if (snapshot.state === 'conflict') {
            const activeBaud = snapshot.active?.baudrate ?? '?'
            void this.write(`\r\n${colors.black.bgRed(' Serial ')} ${colors.yellow(`端口 ${port} 已被其他会话以 ${activeBaud} bps 打开，请选择接回或替换`)}\r\n`)
        } else if (snapshot.reason && snapshot.reason !== 'disconnected' && snapshot.reason !== 'channel_lost') {
            void this.write(`\r\n${colors.black.bgRed(' X ')} ${colors.red(snapshot.message ?? snapshot.reason)}\r\n`)
        } else if (snapshot.previousState === 'connected') {
            void this.write(`\r\n${colors.black.bgWhite(' SERIAL ')} session closed\r\n`)
        }
    }

    private visualStateKey (snapshot: SerialReconnectSnapshot): string {
        if (snapshot.state === 'connecting' && snapshot.waitMode !== null && snapshot.pausedReason === null) {
            return snapshot.waitMode
        }
        if (snapshot.state === 'connecting' && snapshot.pausedReason !== null) {
            return 'paused'
        }
        return snapshot.state
    }

    private async confirmNonStandardBaudRateIfNeeded (baudrate: number): Promise<boolean> {
        if (!baudrate || BAUD_RATES.includes(baudrate) || this.skipNonStandardBaudConfirm || this.confirmedNonStandardBauds.has(baudrate)) {
            return true
        }
        if (this.hostApp.platform !== Platform.Web && this.profile.options.port) {
            const prefs = await this.serial.getDevicePrefs(this.profile.options.port)
            if (prefs && prefs.baudrate === baudrate) {
                this.confirmedNonStandardBauds.add(baudrate)
                return true
            }
        }
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Use non-standard baud rate {baudrate}?'), { baudrate }),
            buttons: [this.translate.instant(_('Connect')), this.translate.instant(_('Cancel'))],
            defaultId: 1,
            cancelId: 1,
        })
        if (response.response === 0) {
            this.confirmedNonStandardBauds.add(baudrate)
            return true
        }
        return false
    }

    private applyActiveParams (active: SerialActiveParams): void {
        this.profile.options.port = canonicalSerialPort(active.port)
        this.profile.options.baudrate = active.baudrate
        this.profile.options.databits = active.databits
        this.profile.options.stopbits = active.stopbits
        this.profile.options.parity = active.parity
        this.profile.options.rtscts = active.flowControl.rtscts
        this.profile.options.xon = active.flowControl.xon
        this.profile.options.xoff = active.flowControl.xoff
        this.profile.options.xany = active.flowControl.xany
    }

    private applySerialConfig (config: {
        port: string
        baudrate: number
        databits: 5 | 6 | 7 | 8
        stopbits: 1 | 1.5 | 2
        parity: string
        rtscts: boolean
        xon: boolean
        xoff: boolean
        xany: boolean
    }): void {
        this.profile.options.port = canonicalSerialPort(config.port)
        this.profile.options.baudrate = config.baudrate
        this.profile.options.databits = config.databits
        this.profile.options.stopbits = config.stopbits
        this.profile.options.parity = config.parity
        this.profile.options.rtscts = config.rtscts
        this.profile.options.xon = config.xon
        this.profile.options.xoff = config.xoff
        this.profile.options.xany = config.xany
    }

    private focusSerialTab (): void {
        let root = this.parent
        while (root?.parent) {
            root = root.parent
        }
        this.injector.get(AppService).selectTab(root ?? this)
        if (root instanceof SplitTabComponent) {
            root.focus(this)
        }
    }

    async getRecoveryToken (): Promise<RecoveryToken | null> {
        return null
    }

    async disconnect (): Promise<void> {
        this.isDisconnectedByHand = true
        this.stopSpinner()
        const current = this.session ?? this.activeAttemptSession
        this.reconnectController.markDisconnected('disconnected', 'Disconnected by user')
        if (current?.canDisconnect) {
            await current.disconnect().catch(error => this.notifications.error(error.message))
        } else if (current) {
            await current.destroy(false, 'disconnected').catch(() => undefined)
        }
    }

    async reconnect (): Promise<void> {
        if (this.session?.canDisconnect) {
            await this.disconnect()
        } else if (this.activeAttemptSession) {
            const pending = this.activeAttemptSession
            this.activeAttemptSession = null
            await pending.destroy(false, 'disconnected').catch(() => undefined)
        }
        this.isDisconnectedByHand = false
        this.lastTerminalNoticeKey = null
        this.frontend?.resetTerminalModes()
        const baudrate = Number(this.profile.options.baudrate)
        const confirmed = await this.confirmNonStandardBaudRateIfNeeded(baudrate)
        if (!confirmed || this.closing) {
            return
        }
        this.reconnectController.resetAndConnect()
    }

    ngOnDestroy (): void {
        this.closing = true
        this.reconnectController.dispose()
        this.detachSessionHandlers()
        const current = this.session ?? this.activeAttemptSession
        this.activeAttemptSession = null
        void current?.destroy()
        super.ngOnDestroy()
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.endsWith('close\r') ||
        this.recentInputs.endsWith('quit\r')
    }
}
