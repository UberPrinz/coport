import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
    SERIAL_BUSY_RETRY_DELAY_MS,
    SERIAL_DEVICE_RETRY_DELAY_MS,
    SerialReconnectController,
} from '../src/utils/serialReconnect.ts'
import type {
    SerialAttemptContext,
    SerialAttemptResult,
    SerialReconnectClock,
    SerialReconnectSnapshot,
} from '../src/utils/serialReconnect.ts'

interface ScheduledTimer {
    id: number
    fireAt: number
    delayMs: number
    callback: () => void
    cleared: boolean
}

class FakeClock {
    now = 0
    private nextId = 1
    private timers = new Map<number, ScheduledTimer>()

    readonly clock: SerialReconnectClock = {
        setTimeout: (callback, delayMs) => {
            const id = this.nextId++
            this.timers.set(id, {
                id,
                fireAt: this.now + delayMs,
                delayMs,
                callback,
                cleared: false,
            })
            return id
        },
        clearTimeout: handle => {
            const id = handle as number
            const entry = this.timers.get(id)
            if (entry) {
                entry.cleared = true
                this.timers.delete(id)
            }
        },
    }

    get pendingCount (): number {
        return this.timers.size
    }

    pendingDelays (): number[] {
        return [...this.timers.values()].map(entry => entry.delayMs)
    }

    async advanceBy (ms: number): Promise<void> {
        const target = this.now + ms
        while (true) {
            const next = [...this.timers.values()]
                .filter(entry => !entry.cleared && entry.fireAt <= target)
                .sort((a, b) => a.fireAt - b.fireAt || a.id - b.id)[0]
            if (!next) {
                break
            }
            this.now = next.fireAt
            this.timers.delete(next.id)
            next.callback()
            await flushMicrotasks()
        }
        this.now = target
        await flushMicrotasks()
    }
}

async function flushMicrotasks (turns = 6): Promise<void> {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve()
    }
}

function deferred<T> () {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

describe('SerialReconnectController', () => {
    it('retries device_not_found every 500 ms and port_busy every 1000 ms', async () => {
        const fake = new FakeClock()
        const timestamps: number[] = []
        const states: SerialReconnectSnapshot['state'][] = []
        let mode: 'missing' | 'busy' | 'ready' = 'missing'

        const controller = new SerialReconnectController({
            clock: fake.clock,
            onStateChange: snapshot => states.push(snapshot.state),
            attemptConnect: async () => {
                timestamps.push(fake.now)
                if (mode === 'missing') {
                    return { ok: false, error: { code: 'device_not_found', message: 'ENOENT', retryable: true } }
                }
                if (mode === 'busy') {
                    return { ok: false, error: { code: 'port_busy', message: 'EBUSY', retryable: true } }
                }
                return { ok: true }
            },
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'waiting_device')
        assert.deepEqual(fake.pendingDelays(), [SERIAL_DEVICE_RETRY_DELAY_MS])

        await fake.advanceBy(499)
        assert.equal(timestamps.length, 1)
        await fake.advanceBy(1)
        assert.equal(timestamps.length, 2)
        assert.equal(timestamps[1] - timestamps[0], 500)
        assert.equal(controller.state, 'waiting_device')

        // Switch error to port_busy: next attempt transitions to waiting_busy (1000 ms cadence)
        mode = 'busy'
        await fake.advanceBy(500)
        assert.equal(timestamps.length, 3)
        assert.equal(controller.state, 'waiting_busy')
        assert.deepEqual(fake.pendingDelays(), [SERIAL_BUSY_RETRY_DELAY_MS])

        await fake.advanceBy(999)
        assert.equal(timestamps.length, 3)
        await fake.advanceBy(1)
        assert.equal(timestamps.length, 4)
        assert.equal(timestamps[3] - timestamps[2], 1000)
        assert.equal(controller.state, 'waiting_busy')

        // Release port_busy -> connects on next 1000 ms probe
        mode = 'ready'
        await fake.advanceBy(1000)
        assert.equal(controller.state, 'connected')
        assert.equal(fake.pendingCount, 0)
        assert.equal(states.at(-1), 'connected')
    })

    it('enforces single concurrency and monotonic scheduling when an attempt exceeds the retry interval', async () => {
        const fake = new FakeClock()
        let activeCalls = 0
        let maxActiveCalls = 0
        const pending: ReturnType<typeof deferred<SerialAttemptResult>>[] = []

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: () => {
                activeCalls++
                maxActiveCalls = Math.max(maxActiveCalls, activeCalls)
                const d = deferred<SerialAttemptResult>()
                pending.push(d)
                return d.promise.finally(() => {
                    activeCalls--
                })
            },
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'connecting')
        assert.equal(controller.attemptInFlight, true)
        assert.equal(pending.length, 1)

        // Coalesce manual retry and duplicate start while attempt is in flight
        assert.equal(controller.triggerImmediateRetry(), false)
        controller.start()
        await flushMicrotasks()
        assert.equal(pending.length, 1)
        assert.equal(maxActiveCalls, 1)

        // Attempt takes 1800 ms (> 500 ms interval) before failing with device_not_found
        await fake.advanceBy(1800)
        assert.equal(pending.length, 1)
        assert.equal(fake.pendingCount, 0)

        pending[0].resolve({ ok: false, error: { code: 'device_not_found', message: 'ENOENT', retryable: true } })
        await flushMicrotasks()
        assert.equal(controller.state, 'waiting_device')
        assert.equal(fake.pendingCount, 1)
        assert.deepEqual(fake.pendingDelays(), [500])

        // Only schedules one next attempt 500 ms after completion (no catch-up burst)
        await fake.advanceBy(499)
        assert.equal(pending.length, 1)
        await fake.advanceBy(1)
        assert.equal(pending.length, 2)
        assert.equal(maxActiveCalls, 1)

        pending[1].resolve({ ok: true })
        await flushMicrotasks()
        assert.equal(controller.state, 'connected')
        assert.equal(fake.pendingCount, 0)
    })

    it('waits continuously for >= 30 seconds without timeout or timer leaks', async () => {
        const fake = new FakeClock()
        let attempts = 0
        let maxPendingTimers = 0

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: async () => {
                attempts++
                return { ok: false, error: { code: 'device_not_found', message: 'offline', retryable: true } }
            },
        })

        controller.start()
        await flushMicrotasks()
        for (let step = 0; step < 70; step++) {
            maxPendingTimers = Math.max(maxPendingTimers, fake.pendingCount)
            await fake.advanceBy(500)
        }

        // 35 seconds elapsed: 1 initial attempt + 70 scheduled probes
        assert.equal(fake.now, 35_000)
        assert.equal(attempts, 71)
        assert.equal(controller.state, 'waiting_device')
        assert.equal(maxPendingTimers, 1)
        assert.equal(fake.pendingCount, 1)

        controller.dispose()
        assert.equal(controller.state, 'disposed')
        assert.equal(fake.pendingCount, 0)
    })

    it('supports pause, manual retry returning to paused on failure, and resume with immediate probe', async () => {
        const fake = new FakeClock()
        const triggers: SerialAttemptContext['trigger'][] = []
        let succeed = false

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: async ctx => {
                triggers.push(ctx.trigger)
                if (succeed) {
                    return { ok: true }
                }
                return { ok: false, error: { code: 'device_not_found', message: 'offline', retryable: true } }
            },
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'waiting_device')
        assert.equal(fake.pendingCount, 1)

        // Pause clears pending timer and stops automatic probes
        controller.pause()
        assert.equal(controller.state, 'paused')
        assert.equal(fake.pendingCount, 0)
        assert.equal(controller.getSnapshot().pausedReason, 'waiting_device')

        await fake.advanceBy(5000)
        assert.equal(triggers.length, 1)

        // Manual retry while paused probes once and returns to paused on failure (still no timer)
        assert.equal(controller.triggerImmediateRetry(), true)
        await flushMicrotasks()
        assert.deepEqual(triggers, ['initial', 'manual'])
        assert.equal(controller.state, 'paused')
        assert.equal(fake.pendingCount, 0)

        // Resume triggers immediate probe and restores automatic timer on failure
        controller.resume()
        await flushMicrotasks()
        assert.deepEqual(triggers, ['initial', 'manual', 'resume'])
        assert.equal(controller.state, 'waiting_device')
        assert.equal(fake.pendingCount, 1)

        // Keypress while waiting cancels pending timer and probes immediately
        succeed = true
        assert.equal(controller.triggerImmediateRetry(), true)
        await flushMicrotasks()
        assert.deepEqual(triggers, ['initial', 'manual', 'resume', 'manual'])
        assert.equal(controller.state, 'connected')
        assert.equal(fake.pendingCount, 0)
    })

    it('handles config_conflict without auto-retry and routes fatal errors to disconnected with manual retry', async () => {
        const fake = new FakeClock()
        const active = {
            port: '/dev/cu.usbserial-A',
            baudrate: 115200,
            databits: 8 as const,
            stopbits: 1 as const,
            parity: 'none',
            flowControl: { rtscts: false, xon: false, xoff: false, xany: false },
        }
        const conflict = {
            generation: 'gen-1',
            configRevision: 2,
            uiAttached: false,
            mcpRefs: 1,
        }
        const receivedReplaces: (SerialAttemptContext['replace'])[] = []
        let nextResult: SerialAttemptResult = {
            ok: false,
            error: { code: 'config_conflict', message: 'conflict', retryable: false, active, conflict },
        }

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: async ctx => {
                receivedReplaces.push(ctx.replace)
                return nextResult
            },
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'conflict')
        assert.deepEqual(controller.getSnapshot().active, active)
        assert.deepEqual(controller.getSnapshot().conflict, conflict)
        assert.equal(fake.pendingCount, 0)

        // Neither timer nor keypress auto-retries conflict
        await fake.advanceBy(10_000)
        assert.equal(controller.triggerImmediateRetry(), false)
        assert.equal(receivedReplaces.length, 1)

        // Explicit replace via resetAndConnect forwards replacement token
        nextResult = { ok: true }
        controller.resetAndConnect({ generation: 'gen-1', configRevision: 2 })
        await flushMicrotasks()
        assert.equal(controller.state, 'connected')
        assert.deepEqual(receivedReplaces[1], { generation: 'gen-1', configRevision: 2 })
        assert.equal(controller.getSnapshot().conflict, undefined)

        // Fatal error on next disconnect/reconnect lands in disconnected (no timer, manual retry works)
        controller.onSessionEnded('disconnected')
        assert.equal(controller.state, 'disconnected')
        assert.equal(fake.pendingCount, 0)

        for (const code of ['invalid_argument', 'permission_denied', 'queue_full', 'timeout', 'port_unavailable']) {
            nextResult = { ok: false, error: { code, message: `err:${code}`, retryable: false } }
            assert.equal(controller.triggerImmediateRetry(), true)
            await flushMicrotasks()
            assert.equal(controller.state, 'disconnected')
            assert.equal(controller.getSnapshot().reason, code)
            assert.equal(fake.pendingCount, 0)
        }
    })

    it('re-enters waiting_device on device_lost and resets cleanly on port/baud change without leaking in-flight results', async () => {
        const fake = new FakeClock()
        const attempt1 = deferred<SerialAttemptResult>()
        const attempt2 = deferred<SerialAttemptResult>()
        let callIndex = 0
        const transitions: SerialReconnectSnapshot[] = []

        const controller = new SerialReconnectController({
            clock: fake.clock,
            onStateChange: snapshot => transitions.push(snapshot),
            attemptConnect: () => {
                callIndex++
                if (callIndex === 1) {
                    return Promise.resolve({ ok: true })
                }
                if (callIndex === 2) {
                    return attempt1.promise
                }
                return attempt2.promise
            },
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'connected')

        // Live device drops -> waits 500 ms before probing
        controller.onSessionEnded('device_lost')
        assert.equal(controller.state, 'waiting_device')
        assert.deepEqual(fake.pendingDelays(), [500])

        await fake.advanceBy(500)
        assert.equal(controller.state, 'connecting')
        assert.equal(callIndex, 2)

        // User switches port/baudrate while attempt 2 is still in flight
        controller.resetAndConnect()
        assert.equal(callIndex, 2) // Strict single concurrency until stale attempt settles

        // Late result from stale attempt 2 must NOT enter connected or schedule retry; queues attempt 3 immediately
        attempt1.resolve({ ok: false, error: { code: 'port_busy', message: 'stale busy' } })
        await flushMicrotasks()
        assert.equal(callIndex, 3)
        assert.equal(controller.state, 'connecting')
        assert.equal(fake.pendingCount, 0)

        attempt2.resolve({ ok: true })
        await flushMicrotasks()
        assert.equal(controller.state, 'connected')
        assert.equal(transitions.some(t => t.state === 'waiting_busy'), false)
    })

    it('clears timers and blocks callbacks and late promise resolutions after dispose()', async () => {
        const fake = new FakeClock()
        const pending = deferred<SerialAttemptResult>()
        const eventsAfterDispose: SerialReconnectSnapshot[] = []
        let disposed = false

        const controller = new SerialReconnectController({
            clock: fake.clock,
            onStateChange: snapshot => {
                if (disposed) {
                    eventsAfterDispose.push(snapshot)
                }
            },
            attemptConnect: () => pending.promise,
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'connecting')

        disposed = true
        controller.dispose()
        assert.equal(controller.state, 'disposed')
        assert.equal(fake.pendingCount, 0)

        // Late resolution & subsequent calls must all be completely ignored
        pending.resolve({ ok: true })
        controller.start()
        controller.pause()
        controller.resume()
        controller.triggerImmediateRetry()
        controller.onSessionEnded('device_lost')
        controller.resetAndConnect()
        await fake.advanceBy(5000)

        assert.equal(controller.state, 'disposed')
        assert.equal(fake.pendingCount, 0)
        assert.deepEqual(eventsAfterDispose, [])
    })

    it('transitions from paused manual retry to conflict on config_conflict while returning to paused on transient errors', async () => {
        const fake = new FakeClock()
        const active = {
            port: '/dev/cu.usbserial-PAUSED',
            baudrate: 115200,
            databits: 8 as const,
            stopbits: 1 as const,
            parity: 'none',
            flowControl: { rtscts: true, xon: false, xoff: false, xany: false },
        }
        const conflict = {
            generation: 'gen-paused-conflict',
            configRevision: 3,
            uiAttached: false,
            mcpRefs: 1,
        }
        let nextResult: SerialAttemptResult = {
            ok: false,
            error: { code: 'device_not_found', message: 'offline', retryable: true },
        }

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: async () => nextResult,
        })

        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'waiting_device')

        controller.pause()
        assert.equal(controller.state, 'paused')
        assert.equal(controller.getSnapshot().pausedReason, 'waiting_device')
        assert.equal(fake.pendingCount, 0)

        // Manual retry hits port_busy -> stays paused with updated pausedReason and no auto timer
        nextResult = { ok: false, error: { code: 'port_busy', message: 'busy', retryable: true } }
        assert.equal(controller.triggerImmediateRetry(), true)
        await flushMicrotasks()
        assert.equal(controller.state, 'paused')
        assert.equal(controller.getSnapshot().pausedReason, 'waiting_busy')
        assert.equal(fake.pendingCount, 0)

        // Manual retry hits config_conflict -> enters conflict with active/conflict payload and no auto timer
        nextResult = {
            ok: false,
            error: { code: 'config_conflict', message: 'conflict', retryable: false, active, conflict },
        }
        assert.equal(controller.triggerImmediateRetry(), true)
        await flushMicrotasks()
        assert.equal(controller.state, 'conflict')
        assert.equal(controller.getSnapshot().pausedReason, null)
        assert.deepEqual(controller.getSnapshot().active, active)
        assert.deepEqual(controller.getSnapshot().conflict, conflict)
        assert.equal(fake.pendingCount, 0)

        // Pausing while an attempt is in-flight that returns config_conflict also enters conflict
        const inFlight = deferred<SerialAttemptResult>()
        const controller2 = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: () => inFlight.promise,
        })
        controller2.start()
        await flushMicrotasks()
        controller2.pause()
        inFlight.resolve({
            ok: false,
            error: { code: 'config_conflict', message: 'conflict', retryable: false, active, conflict },
        })
        await flushMicrotasks()
        assert.equal(controller2.state, 'conflict')
        assert.deepEqual(controller2.getSnapshot().conflict, conflict)
        assert.equal(fake.pendingCount, 0)
    })

    it('enters waiting_device when device_lost occurs mid-connect/attach instead of swallowing as channel_lost', async () => {
        const fake = new FakeClock()
        const pendingAttach = deferred<SerialAttemptResult>()
        let attemptIndex = 0

        const controller = new SerialReconnectController({
            clock: fake.clock,
            attemptConnect: () => {
                attemptIndex++
                if (attemptIndex === 1) {
                    return pendingAttach.promise
                }
                if (attemptIndex === 2) {
                    return Promise.resolve({
                        ok: false,
                        error: { code: 'device_lost', message: 'lost during attach', retryable: true },
                    })
                }
                return Promise.resolve({ ok: true })
            },
        })

        // Case 1: onSessionEnded('device_lost') arrives while attempt 1 is awaiting attach,
        // and attempt 1 subsequently finishes with channel_lost -> promoted to waiting_device (500 ms).
        controller.start()
        await flushMicrotasks()
        assert.equal(controller.state, 'connecting')
        assert.equal(controller.attemptInFlight, true)

        controller.onSessionEnded('device_lost', 'Serial device disconnected')
        assert.equal(controller.state, 'connecting')

        pendingAttach.resolve({
            ok: false,
            error: { code: 'channel_lost', message: 'Serial view was detached', retryable: false },
        })
        await flushMicrotasks()
        assert.equal(controller.state, 'waiting_device')
        assert.equal(controller.getSnapshot().reason, 'device_lost')
        assert.deepEqual(fake.pendingDelays(), [SERIAL_DEVICE_RETRY_DELAY_MS])

        // Case 2: next 500 ms attempt directly returns device_lost -> stays waiting_device (500 ms)
        await fake.advanceBy(SERIAL_DEVICE_RETRY_DELAY_MS)
        assert.equal(attemptIndex, 2)
        assert.equal(controller.state, 'waiting_device')
        assert.deepEqual(fake.pendingDelays(), [SERIAL_DEVICE_RETRY_DELAY_MS])

        // Case 3: device returns on next 500 ms probe -> connects automatically
        await fake.advanceBy(SERIAL_DEVICE_RETRY_DELAY_MS)
        assert.equal(attemptIndex, 3)
        assert.equal(controller.state, 'connected')
        assert.equal(fake.pendingCount, 0)
    })
})
