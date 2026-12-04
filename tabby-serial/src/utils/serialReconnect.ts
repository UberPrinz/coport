export const SERIAL_DEVICE_RETRY_DELAY_MS = 500
export const SERIAL_BUSY_RETRY_DELAY_MS = 1000

export type SerialReconnectState =
    | 'connecting'
    | 'connected'
    | 'waiting_device'
    | 'waiting_busy'
    | 'paused'
    | 'conflict'
    | 'disconnected'
    | 'disposed'

export type SerialWaitMode = 'waiting_device' | 'waiting_busy'

export type SerialAttemptTrigger = 'initial' | 'timer' | 'manual' | 'resume' | 'reset'

export interface SerialConflictInfo {
    generation: string
    configRevision: number
    uiAttached: boolean
    mcpRefs: number
}

export interface SerialActiveParams {
    port: string
    baudrate: number
    databits: 5 | 6 | 7 | 8
    stopbits: 1 | 1.5 | 2
    parity: string
    flowControl: {
        rtscts: boolean
        xon: boolean
        xoff: boolean
        xany: boolean
    }
}

export interface SerialReplaceToken {
    generation: string
    configRevision: number
}

export interface SerialAttemptFailure {
    code: string
    message: string
    retryable?: boolean
    active?: SerialActiveParams
    conflict?: SerialConflictInfo
}

export type SerialAttemptResult =
    | { ok: true, focusedExisting?: boolean }
    | { ok: false, error: SerialAttemptFailure }

export interface SerialAttemptContext {
    attempt: number
    trigger: SerialAttemptTrigger
    replace?: SerialReplaceToken
}

export interface SerialReconnectClock {
    setTimeout: (callback: () => void, delayMs: number) => unknown
    clearTimeout: (handle: unknown) => void
}

export interface SerialReconnectSnapshot {
    state: SerialReconnectState
    previousState: SerialReconnectState | null
    attemptInFlight: boolean
    attemptCount: number
    trigger: SerialAttemptTrigger | null
    reason: string | null
    message: string | null
    nextDelayMs: number | null
    waitMode: SerialWaitMode | null
    pausedReason: SerialWaitMode | null
    active?: SerialActiveParams
    conflict?: SerialConflictInfo
}

export interface SerialReconnectOptions {
    attemptConnect: (context: SerialAttemptContext) => Promise<SerialAttemptResult>
    onStateChange?: (snapshot: SerialReconnectSnapshot) => void
    deviceRetryDelayMs?: number
    busyRetryDelayMs?: number
    clock?: SerialReconnectClock
}

const defaultClock: SerialReconnectClock = {
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function normalizeFailure (error: unknown): SerialAttemptFailure {
    if (error && typeof error === 'object') {
        const record = error as Partial<SerialAttemptFailure>
        if (typeof record.code === 'string' && record.code) {
            return {
                code: record.code,
                message: typeof record.message === 'string' ? record.message : record.code,
                retryable: record.retryable,
                active: record.active,
                conflict: record.conflict,
            }
        }
        if (typeof record.message === 'string' && record.message) {
            return {
                code: 'port_unavailable',
                message: record.message,
                retryable: false,
            }
        }
    }
    return {
        code: 'port_unavailable',
        message: String(error ?? 'Serial connection failed'),
        retryable: false,
    }
}

export class SerialReconnectController {
    private readonly attemptConnect: (context: SerialAttemptContext) => Promise<SerialAttemptResult>
    private readonly onStateChange?: (snapshot: SerialReconnectSnapshot) => void
    private readonly deviceRetryDelayMs: number
    private readonly busyRetryDelayMs: number
    private readonly clock: SerialReconnectClock

    private _state: SerialReconnectState = 'disconnected'
    private previousState: SerialReconnectState | null = null
    private inFlight = false
    private attemptCount = 0
    private trigger: SerialAttemptTrigger | null = null
    private reason: string | null = null
    private message: string | null = null
    private nextDelayMs: number | null = null
    private waitMode: SerialWaitMode | null = null
    private pausedReason: SerialWaitMode | null = null
    private active?: SerialActiveParams
    private conflict?: SerialConflictInfo

    private timer: unknown = null
    private epoch = 0
    private retryReturnToPaused = false
    private queuedReset: { replace?: SerialReplaceToken } | null = null
    private pendingInFlightEndReason: { reason: string, message?: string } | null = null

    constructor (options: SerialReconnectOptions) {
        this.attemptConnect = options.attemptConnect
        this.onStateChange = options.onStateChange
        this.deviceRetryDelayMs = options.deviceRetryDelayMs ?? SERIAL_DEVICE_RETRY_DELAY_MS
        this.busyRetryDelayMs = options.busyRetryDelayMs ?? SERIAL_BUSY_RETRY_DELAY_MS
        this.clock = options.clock ?? defaultClock
    }

    get state (): SerialReconnectState {
        return this._state
    }

    get attemptInFlight (): boolean {
        return this.inFlight
    }

    getSnapshot (): SerialReconnectSnapshot {
        return {
            state: this._state,
            previousState: this.previousState,
            attemptInFlight: this.inFlight,
            attemptCount: this.attemptCount,
            trigger: this.trigger,
            reason: this.reason,
            message: this.message,
            nextDelayMs: this.nextDelayMs,
            waitMode: this.waitMode,
            pausedReason: this.pausedReason,
            active: this.active,
            conflict: this.conflict,
        }
    }

    start (replace?: SerialReplaceToken): void {
        if (this._state === 'disposed' || this._state === 'connected') {
            return
        }
        if (this.inFlight) {
            return
        }
        this.clearTimer()
        this.retryReturnToPaused = false
        this.pausedReason = null
        this.waitMode = null
        this.active = undefined
        this.conflict = undefined
        this.reason = null
        this.message = null
        this.nextDelayMs = null
        this.launchAttempt('initial', replace)
    }

    resetAndConnect (replace?: SerialReplaceToken): void {
        if (this._state === 'disposed') {
            return
        }
        this.epoch++
        this.clearTimer()
        this.retryReturnToPaused = false
        this.pendingInFlightEndReason = null
        this.pausedReason = null
        this.waitMode = null
        this.active = undefined
        this.conflict = undefined
        this.reason = null
        this.message = null
        this.nextDelayMs = null
        if (this.inFlight) {
            this.queuedReset = { replace }
            return
        }
        this.queuedReset = null
        this.launchAttempt('reset', replace)
    }

    triggerImmediateRetry (): boolean {
        if (this._state === 'disposed' || this._state === 'connected' || this._state === 'conflict') {
            return false
        }
        if (this.inFlight || this._state === 'connecting') {
            return false
        }
        const fromPaused = this._state === 'paused'
        this.clearTimer()
        this.retryReturnToPaused = fromPaused
        if (!fromPaused) {
            this.pausedReason = null
        }
        this.nextDelayMs = null
        this.launchAttempt('manual')
        return true
    }

    pause (): void {
        if (this._state === 'disposed') {
            return
        }
        if (this._state === 'waiting_device' || this._state === 'waiting_busy') {
            this.clearTimer()
            this.pausedReason = this._state
            this.waitMode = this._state
            this.nextDelayMs = null
            this.retryReturnToPaused = false
            this.transition('paused')
            return
        }
        if (this._state === 'connecting' && this.inFlight) {
            this.retryReturnToPaused = true
            this.pausedReason = this.waitMode ?? this.pausedReason ?? 'waiting_device'
        }
    }

    resume (): void {
        if (this._state === 'disposed') {
            return
        }
        if (this._state === 'connecting' && this.inFlight) {
            this.retryReturnToPaused = false
            return
        }
        if (this._state !== 'paused') {
            return
        }
        this.clearTimer()
        this.retryReturnToPaused = false
        this.waitMode = this.pausedReason ?? 'waiting_device'
        this.pausedReason = null
        this.nextDelayMs = null
        this.launchAttempt('resume')
    }

    onSessionEnded (reason: string, message?: string): void {
        if (this._state === 'disposed') {
            return
        }
        if (this.inFlight && this._state !== 'connected') {
            if (reason === 'device_lost' || !this.pendingInFlightEndReason) {
                this.pendingInFlightEndReason = { reason, message }
            }
            return
        }
        this.pendingInFlightEndReason = null
        this.clearTimer()
        this.retryReturnToPaused = false
        this.active = undefined
        this.conflict = undefined
        this.trigger = null
        if (reason === 'device_lost') {
            this.reason = 'device_lost'
            this.message = message ?? 'Serial device disconnected'
            this.waitMode = 'waiting_device'
            this.pausedReason = null
            this.nextDelayMs = this.deviceRetryDelayMs
            this.transition('waiting_device')
            this.scheduleRetry(this.deviceRetryDelayMs)
            return
        }
        this.reason = reason || 'disconnected'
        this.message = message ?? null
        this.waitMode = null
        this.pausedReason = null
        this.nextDelayMs = null
        this.transition('disconnected')
    }

    markDisconnected (reason = 'disconnected', message?: string): void {
        if (this._state === 'disposed') {
            return
        }
        this.epoch++
        this.queuedReset = null
        this.pendingInFlightEndReason = null
        this.clearTimer()
        this.retryReturnToPaused = false
        this.waitMode = null
        this.pausedReason = null
        this.active = undefined
        this.conflict = undefined
        this.trigger = null
        this.reason = reason
        this.message = message ?? null
        this.nextDelayMs = null
        this.transition('disconnected')
    }

    dispose (): void {
        if (this._state === 'disposed') {
            return
        }
        this.epoch++
        this.queuedReset = null
        this.pendingInFlightEndReason = null
        this.clearTimer()
        this.retryReturnToPaused = false
        this.nextDelayMs = null
        this.previousState = this._state
        this._state = 'disposed'
    }

    private launchAttempt (trigger: SerialAttemptTrigger, replace?: SerialReplaceToken): void {
        if (this._state === 'disposed' || this.inFlight) {
            return
        }
        this.clearTimer()
        this.inFlight = true
        this.pendingInFlightEndReason = null
        this.attemptCount++
        this.trigger = trigger
        const attempt = this.attemptCount
        const attemptEpoch = this.epoch
        this.transition('connecting')

        Promise.resolve()
            .then(() => this.attemptConnect({ attempt, trigger, replace }))
            .then(
                result => this.finishAttempt(attemptEpoch, result),
                error => this.finishAttempt(attemptEpoch, { ok: false, error: normalizeFailure(error) }),
            )
    }

    private finishAttempt (attemptEpoch: number, result: SerialAttemptResult): void {
        this.inFlight = false
        const inFlightEnd = this.pendingInFlightEndReason
        this.pendingInFlightEndReason = null
        if (this._state === 'disposed') {
            return
        }
        if (attemptEpoch !== this.epoch) {
            const pending = this.queuedReset
            if (pending) {
                this.queuedReset = null
                this.launchAttempt('reset', pending.replace)
            }
            return
        }
        if (result.ok) {
            this.retryReturnToPaused = false
            this.waitMode = null
            this.pausedReason = null
            this.active = undefined
            this.conflict = undefined
            this.reason = null
            this.message = null
            this.nextDelayMs = null
            if (result.focusedExisting) {
                this.transition('disconnected')
                return
            }
            this.transition('connected')
            return
        }

        const failure = result.error.code === 'channel_lost' && inFlightEnd?.reason === 'device_lost'
            ? {
                code: 'device_lost',
                message: inFlightEnd.message ?? result.error.message,
                retryable: true,
            }
            : result.error
        this.reason = failure.code
        this.message = failure.message

        if (failure.code === 'device_not_found' || failure.code === 'device_lost') {
            this.active = undefined
            this.conflict = undefined
            this.waitMode = 'waiting_device'
            if (this.retryReturnToPaused) {
                this.retryReturnToPaused = false
                this.pausedReason = 'waiting_device'
                this.nextDelayMs = null
                this.transition('paused')
                return
            }
            this.pausedReason = null
            this.nextDelayMs = this.deviceRetryDelayMs
            this.transition('waiting_device')
            this.scheduleRetry(this.deviceRetryDelayMs)
            return
        }

        if (failure.code === 'port_busy') {
            this.active = undefined
            this.conflict = undefined
            this.waitMode = 'waiting_busy'
            if (this.retryReturnToPaused) {
                this.retryReturnToPaused = false
                this.pausedReason = 'waiting_busy'
                this.nextDelayMs = null
                this.transition('paused')
                return
            }
            this.pausedReason = null
            this.nextDelayMs = this.busyRetryDelayMs
            this.transition('waiting_busy')
            this.scheduleRetry(this.busyRetryDelayMs)
            return
        }

        // Non-transient outcomes (including config_conflict during a paused manual
        // probe) exit paused mode so conflict/disconnect actions are presented immediately.
        this.retryReturnToPaused = false
        this.waitMode = null
        this.pausedReason = null
        this.nextDelayMs = null

        if (failure.code === 'config_conflict') {
            this.active = failure.active
            this.conflict = failure.conflict
            this.transition('conflict')
            return
        }

        this.active = undefined
        this.conflict = undefined
        this.transition('disconnected')
    }

    private scheduleRetry (delayMs: number): void {
        this.clearTimer()
        const scheduledEpoch = this.epoch
        this.timer = this.clock.setTimeout(() => {
            this.timer = null
            if (this._state === 'disposed' || scheduledEpoch !== this.epoch) {
                return
            }
            if (this._state !== 'waiting_device' && this._state !== 'waiting_busy') {
                return
            }
            this.launchAttempt('timer')
        }, delayMs)
    }

    private clearTimer (): void {
        if (this.timer !== null) {
            this.clock.clearTimeout(this.timer)
            this.timer = null
        }
    }

    private transition (next: SerialReconnectState): void {
        if (this._state === 'disposed') {
            return
        }
        this.previousState = this._state
        this._state = next
        this.onStateChange?.(this.getSnapshot())
    }
}
