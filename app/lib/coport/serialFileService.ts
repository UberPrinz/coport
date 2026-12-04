import { randomBytes, randomUUID } from 'crypto'
import { posix } from 'path'
import { setTimeout as delay } from 'timers/promises'
import { Capabilities, Entry, capabilities, chunkSizes, decodeChunk, digest, FileFailure, MAX_CHUNK_ATTEMPTS, parseEntry, quote, remotePath } from './boardProtocol'
import { stage2, STAGE1 } from './boardScript'
import { ConsoleDemux, Packet } from './consoleDemux'
import { PROMPT_LINE } from './serialExec'
import type { SerialSession } from './sessionManager'

type State = 'idle' | 'acquiring' | 'leased' | 'releasing'
interface Transfer {
    id: string
    direction: 'pull' | 'push'
    path: string
    temp: string
    size: number | null
    offset: number
    index: number
    hash: ReturnType<typeof digest>
    buffer: Buffer[]
    eof: boolean
    failure?: Error
    prefetch?: Promise<void>
    started: number
    verified?: boolean
    committing?: boolean
    cancelled: boolean
}

export class SerialFileService {
    private owner = Symbol('serial files')
    private nonce = ''
    private controlInterrupts = 0
    private changed = performance.now()
    private state: State = 'idle'
    private caps?: Capabilities
    private q = 0
    private transfer?: Transfer
    private queue = Promise.resolve()
    private idleTimer?: ReturnType<typeof setTimeout>
    private keepalive?: ReturnType<typeof setInterval>
    private progressTimer?: ReturnType<typeof setTimeout>
    private gate?: { accept: (packet: Packet) => void, fail: (error: Error) => void }
    private gone = false
    private failures = new Map<string, FileFailure>()
    private reservedIO = new Set<string>()

    constructor (private session: SerialSession) {
        session.hub.onDeferred = () => this.publish()
    }

    private publish (state = this.state) {
        if (state !== this.state) {
            const now = performance.now()
            this.log('lease', { from: this.state, to: state, durationMs: Math.round(now - this.changed) })
            this.changed = now
        }
        this.state = state
        this.session.emit('file-state', { generation: this.session.generation, lease: state,
            transfer: !!this.transfer, deferredInputBytes: this.session.hub.deferredInputBytes })
    }

    private log (op: string, fields: object) {
        console.info('[coport-serial-fs]', { gen: this.session.generation.slice(0, 8), lease: this.nonce, q: this.q, op, ...fields })
    }

    private ordered<T> (work: () => Promise<T>): Promise<T> {
        clearTimeout(this.idleTimer)
        const result = this.queue.then(async () => {
            clearTimeout(this.idleTimer)
            if (this.gone) { throw new FileFailure('channel_lost') }
            return work()
        })
        this.queue = result.then(() => undefined, error => {
            this.log('error', { code: error.code, reason: error.reason })
        }).finally(() => {
            if (!this.gone && !this.transfer && this.state === 'leased') {
                this.idleTimer = setTimeout(() => { void this.ordered(() => this.release()).catch(() => undefined) }, 500)
            }
        })
        return result
    }

    private send (data: string | Buffer, done?: () => void) {
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
        for (let offset = bytes.indexOf(3); offset >= 0; offset = bytes.indexOf(3, offset + 1)) {
            this.controlInterrupts++
        }
        return this.session.hub.leaseWrite(this.owner, bytes, done)
    }

    private exchange (send: (arm: (timeout: number) => void) => void, accept: (packet: Packet) => 'done' | 'progress' | undefined, ms: number): Promise<void> {
        return new Promise((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined = undefined
            const end = (error?: Error) => {
                clearTimeout(timer)
                this.gate = undefined
                if (error) { reject(error) } else { resolve() }
            }
            const arm = (timeout = ms) => {
                if (this.gate?.fail !== end) { return }
                clearTimeout(timer)
                timer = setTimeout(() => end(ms === 30000 ? new FileFailure('transfer_failed', 'stalled') : new FileFailure('timeout')), timeout)
            }
            this.gate = {
                accept: packet => {
                    try {
                        const result = accept(packet)
                        if (result === 'done') { end() } else if (result === 'progress') { arm() }
                    } catch (error) { end(error) }
                },
                fail: end,
            }
            arm()
            try { send(arm) } catch (error) { end(error) }
        })
    }

    private get bitsPerByte (): number {
        const { databits, stopbits, parity } = this.session.config
        return 1 + databits + stopbits + Number(parity !== 'none')
    }

    private handshake (wire: string, responseMs: number, accept: (p: Packet) => 'done' | undefined) {
        const wireMs = Math.ceil(Buffer.byteLength(wire) * this.bitsPerByte * 1000 / this.session.config.baudrate)
        // The driver can accept the entire write before its UART drains.
        return this.exchange(arm => {
            arm(wireMs + 30000)
            this.send(wire, () => arm(wireMs + responseMs))
        }, accept, responseMs)
    }

    private hardReady (line: string) {
        const { hub, exec } = this.session
        if (!hub.connected) { throw new FileFailure('channel_lost') }
        if (exec.runningOperation()) { throw new FileFailure('busy', 'ai_executing') }
        if (hub.inputPending) { throw new FileFailure('busy', 'user_input_pending') }
        if (hub.lineBusy || this.session.settingsPending) { throw new FileFailure('busy', 'line_busy') }
        if (exec.fullscreen) { throw new FileFailure('not_ready', 'fullscreen') }
        if (/login:|password:/i.test(line)) { throw new FileFailure('not_ready', 'not_logged_in') }
    }

    private async acquire (probe: boolean, signal?: AbortSignal) {
        if (signal?.aborted) { throw new FileFailure('channel_lost') }
        if (this.state === 'leased') { return }
        const session = this.session
        const hub = session.hub
        let probed = false
        let probePending = false
        const probeSent = () => { probePending = false }
        let deadline = hub.lastWriteAt + 1500
        for (;;) {
            const { current_line: line } = await session.afterOutput(() => session.terminal.history.prompt())
            if (signal?.aborted) { throw new FileFailure('channel_lost') }
            if (probePending && hub.connected && Date.now() < deadline) {
                await delay(25)
                continue
            }
            this.hardReady(line)
            const recent = session.promptWatch.latest
            if (recent && recent.writeSeq === hub.writeSeq) {
                hub.acquireLease(this.owner)
                this.controlInterrupts = 0
                this.nonce = randomBytes(2).toString('hex')
                session.demux = new ConsoleDemux(this.nonce, PROMPT_LINE.test(line) ? line : undefined, packet => {
                    if (packet.kind === 'frame' && packet.value === 'Z' && this.state === 'leased') {
                        this.gate?.fail(new FileFailure('transfer_failed', 'stalled'))
                        this.transfer = undefined
                        this.publish('releasing')
                        clearInterval(this.keepalive)
                        void delay(300).then(() => this.ordered(() => this.detach())).catch(() => undefined)
                    } else {
                        this.gate?.accept(packet)
                    }
                })
                this.log('acquire', { result: 'ready', basis: probed ? 'probe' : 'passive', probeBytes: probed ? 1 : 0, writeSeqDelta: hub.writeSeq - recent.writeSeq, lineLength: line.length, lineTail: line.slice(-16) })
                break
            }
            if (Date.now() < deadline) {
                await delay(25)
                continue
            }
            if (!probe || probed) { throw new FileFailure('not_ready', 'not_at_prompt') }
            probePending = true
            hub.enqueue(Buffer.from('\r'), Symbol('file probe'), probeSent)
            probed = true
            deadline = Date.now() + 1500
        }
        this.publish('acquiring')
        try {
            const started = performance.now()
            await this.handshake(STAGE1 + '\n', 1500, p => p.kind === 'ack' ? 'done' : undefined)
            const ackMs = performance.now() - started
            await this.handshake(stage2(this.nonce, undefined, this.caps), 2000, p => {
                if (p.kind === 'frame' && p.value.startsWith('R ')) {
                    this.caps = capabilities(p.value.split(' ').slice(1))
                    return 'done'
                }
                return undefined
            })
            this.publish('leased')
            this.log('ready', { ...this.caps, ackMs, readyMs: performance.now() - started })
            this.keepalive = setInterval(() => {
                if (!this.gate && this.state === 'leased') { this.send(this.nonce + ' 0 k\n') }
            }, 4000)
        } catch (error) {
            if (error.code === 'missing_tool') { await this.release() } else { await this.detach() }
            throw error.code === 'timeout' ? new FileFailure('not_ready', 'bootstrap_failed') : error
        }
    }

    private async detach () {
        clearInterval(this.keepalive)
        if (!this.session.hub.leased) { return }
        await this.session.afterOutput(() => {
            const demux = this.session.demux!
            const { bytes, restored } = demux.finish()
            this.session.demux = undefined
            if (restored && this.session.promptWatch.latest) {
                this.session.promptWatch.observe(this.session.promptWatch.latest.text, this.session.hub.writeSeq)
            }
            const writeSeq = this.session.hub.writeSeq
            this.session.hub.releaseLease(this.owner, { promptRestored: restored })
            this.session.displayBytesRead(bytes, 0, writeSeq)
            this.log('release', { controlInterrupts: this.controlInterrupts, restored, settleDecision: restored ? 'suppressed' : 'passed', passthroughLines: demux.passthroughLines, hiddenBytes: demux.hiddenBytes, passthroughBytes: demux.passthroughBytes + bytes.length })
            this.publish('idle')
        })
    }

    private async release () {
        if (!this.session.hub.leased || this.gone) { return }
        this.publish('releasing')
        try {
            await this.handshake(this.nonce + ' Q\n', 2000, p => p.kind === 'frame' && p.value === 'Z' ? 'done' : undefined)
            await delay(300)
        } finally { await this.detach() }
    }

    async stop (): Promise<void> {
        if (this.transfer) { await this.close(this.transfer.id) }
        await this.ordered(() => this.release())
    }

    disconnect (): void {
        this.gone = true
        clearTimeout(this.progressTimer)
        clearTimeout(this.idleTimer)
        clearInterval(this.keepalive)
        this.gate?.fail(new FileFailure('channel_lost'))
        this.session.demux = undefined
        this.transfer = undefined
        this.failures.clear()
    }

    private async command (fn: string, args: (number | string)[], consume?: (packet: Packet) => void, payload?: Buffer) {
        const seq = ++this.q
        let result = ''
        const cmd = [this.nonce, seq, fn, ...args.map(a => quote(String(a)))].join(' ') + '\n'
        const t = this.transfer
        let writing = Promise.resolve()
        await this.exchange(() => {
            this.send(cmd)
            if (payload && t) {
                writing = this.payload(t, payload)
                void writing.catch(error => this.gate?.fail(error))
            }
        }, p => {
            if (p.kind === 'frame') {
                const [kind, id, rc, ...tail] = p.value.split(/ +/)
                if (id !== String(seq)) { return undefined }
                if (kind === 'E') {
                    if (rc !== '0') {
                        if (rc === '75') { throw new FileFailure('transfer_failed', 'source_changed') }
                        if (rc === '74') { throw new FileFailure('transfer_failed', 'verify_mismatch') }
                        if (fn === 'l') { throw new FileFailure('unreadable_directory', 'unreadable_directory') }
                        const reasons = { '2': 'not_found', '13': 'permission_denied', '17': 'exists', '21': 'is_directory', '22': 'unsupported_file_type',
                            '28': 'no_space', '30': 'read_only', '39': 'not_empty' }
                        this.log('board-error', { boardStatus: Number(rc), command: fn })
                        throw new FileFailure('remote_error', reasons[rc] ?? 'failed')
                    }
                    result = tail.join(' ')
                    return 'done'
                }
            }
            consume?.(p)
            return 'progress'
        }, t ? 30000 : 10000)
        await writing
        return result
    }

    private async payload (t: Transfer, raw: Buffer) {
        const encoded = this.caps!.up === 'base64'
        for (let offset = 0; offset < raw.length; offset += 768) {
            const part = raw.subarray(offset, offset + 768)
            const data = t.cancelled ? Buffer.alloc(part.length) : part
            const wire = encoded ? Buffer.from(data.toString('base64')) : data
            await new Promise<void>((resolve, reject) => {
                const lost = () => reject(new FileFailure('channel_lost'))
                this.session.once('ended', lost)
                try {
                    this.session.hub.leaseWrite(this.owner, wire, () => { this.session.off('ended', lost); resolve() })
                } catch (error) { this.session.off('ended', lost); reject(error) }
            })
        }
        if (encoded) { this.send('\n') }
    }

    open (probe: boolean, signal?: AbortSignal): Promise<{ capabilities: Capabilities, baudrate: number, bitsPerByte: number }> {
        return this.ordered(async () => {
            await this.acquire(probe, signal)
            return { capabilities: this.caps!, baudrate: this.session.config.baudrate, bitsPerByte: this.bitsPerByte }
        })
    }

    private async entries (path: string, single: boolean) {
        const entries: ReturnType<typeof parseEntry>[] = []
        const skipped = await this.command(single ? 's' : 'l', [path], p => {
            if (p.kind === 'list') {
                const e = parseEntry(p.value, single ? posix.dirname(path) : path, this.caps!.list)
                if (single) { e.fullPath = path; e.name = posix.basename(path) || '/' }
                if (single || (!['.', '..'].includes(e.name) && !e.name.startsWith('.coport-upload-'))) { entries.push(e) }
            }
        })
        if (!single && Number(skipped) > 0) { this.log('list', { skippedControlNames: Number(skipped) }) }
        if (single && entries.length !== 1) { throw new FileFailure('remote_error', 'not_found') }
        return entries
    }

    pathOp (op: string, value: unknown, signal?: AbortSignal): Promise<Entry[] | Entry | string | null> {
        const path = remotePath(value)
        return this.ordered(async () => {
            await this.acquire(false, signal)
            if (op === 'list') { return this.entries(path, false) }
            if (op === 'stat') { return (await this.entries(path, true))[0] }
            const target: Buffer[] = []
            await this.command(op, [path], p => { if (p.kind === 'list') { target.push(p.raw ?? Buffer.from(p.value)) } })
            return target.length ? Buffer.concat(target).toString() : null
        })
    }

    start (direction: 'push' | 'pull', value: unknown, size: number, signal?: AbortSignal): Promise<{ id: string, size?: number | null }> {
        const path = remotePath(value)
        if (!Number.isSafeInteger(size) || size < 0) { throw new FileFailure('invalid_argument') }
        return this.ordered(async () => {
            if (this.transfer) { throw new FileFailure('busy', 'line_busy') }
            await this.acquire(false, signal)
            const id = randomUUID()
            const temp = posix.join(posix.dirname(path), '.coport-upload-' + id + '.tmp')
            let snapshot: number | null = size
            if (direction === 'push') { await this.command('p', [temp, path]) } else {
                const entry = (await this.entries(path, true))[0]
                if (entry.isDirectory) { throw new FileFailure('remote_error', 'is_directory') }
                if ((entry.mode & 0o170000) !== 0o100000) { throw new FileFailure('remote_error', 'unsupported_file_type') }
                snapshot = entry.size === 0 && /^\/(proc|sys)\//.test(path) ? null : entry.size
            }
            this.transfer = { id, direction, path, temp, size: snapshot, offset: 0, index: 0, hash: digest(this.caps!.fileHash),
                buffer: [], started: performance.now(), eof: false, cancelled: false }
            this.log('start', { direction, size: snapshot, encoding: direction === 'push' ? this.caps!.up : this.caps!.down })
            this.touch(this.transfer)
            this.publish()
            return direction === 'pull' ? { id, size: snapshot } : { id }
        })
    }

    private touch (t: Transfer) {
        clearTimeout(this.progressTimer)
        this.progressTimer = setTimeout(() => {
            this.failures.set(t.id, new FileFailure('transfer_failed', 'stalled'))
            t.cancelled = true
            void this.ordered(() => this.end(t)).catch(() => undefined)
        }, 30000)
    }

    private io<T> (id: string, direction: string, work: (t: Transfer) => Promise<T>) {
        const failure = this.failures.get(id)
        if (failure) { throw failure }
        if (this.reservedIO.has(id)) { throw new FileFailure('busy', 'line_busy') }
        this.reservedIO.add(id)
        return this.ordered(async () => {
            const t = this.transfer
            if (t?.id !== id || t.direction !== direction || t.cancelled) { throw new FileFailure('cancelled') }
            clearTimeout(this.progressTimer)
            try {
                const result = await work(t)
                // Cancellation can arrive during the awaited operation.
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (t.cancelled) { throw new FileFailure('cancelled') }
                if (this.transfer === t) { this.touch(t) }
                return result
            } catch (error) {
                if (error.reason === 'stalled') {
                    // The board watchdog restores termios on its own. Keep the lane
                    // fenced while cleanup runs, without extending the caller deadline.
                    void this.ordered(() => this.end(t)).catch(() => undefined)
                } else {
                    await this.end(t)
                }
                throw error
            }
        }).finally(() => this.reservedIO.delete(id))
    }

    private async window (t: Transfer) {
        const { down: size, window } = chunkSizes(this.session.config.baudrate)
        const enc = this.caps!.down === 'gzip+b64' && /\.(?:gz|xz|zip|jpe?g|png|mp4|bz2|webp|pdf)$/i.test(t.path) ? 'b64' : this.caps!.down
        const stop = t.index + (t.size === null ? 1 : Math.min(window, Math.ceil((t.size - t.offset) / size)))
        let failures = 0
        while (t.index < stop && !t.eof && !t.cancelled) {
            let lines: string[] = []
            let length = 0
            let damaged = false
            const start = t.index
            await this.command('g', [t.path, start, stop - start, size, enc, t.size === null ? 'pseudo' : 'file'], p => {
                if (damaged || t.cancelled) { return }
                if (p.kind === 'data') {
                    length += p.value.length
                    if (length > size * 2 + 1024) { damaged = true } else { lines.push(p.value) }
                }
                if (p.kind !== 'frame') { return }
                const [kind, , index, len, hash] = p.value.split(/ +/)
                if (kind === 'C') { lines = []; length = 0 }
                if (kind === 'D' && Number(index) === t.index) {
                    const raw = Number(len)
                    try {
                        if (!Number.isSafeInteger(raw) || raw < 0 || raw > size) { throw new Error('size') }
                        const bytes = decodeChunk(enc, lines, raw, this.caps!.chunkHash, hash)
                        if (t.size !== null && raw !== Math.min(size, t.size - t.offset)) {
                            throw new FileFailure('transfer_failed', 'source_changed')
                        }
                        if (raw) { t.buffer.push(bytes); t.hash.update(bytes) }
                        t.offset += raw
                        t.index++
                        t.eof = raw < size || t.offset === t.size
                    } catch (error) {
                        if (error.reason === 'source_changed') { throw error }
                        damaged = true
                    }
                }
            })
            if (t.index !== start) { failures = 0 }
            if (t.index < stop) {
                failures++
                this.log('retry', { direction: 'pull', chunkIndex: t.index, attempt: failures, failReason: 'invalid_or_missing_chunk' })
            }
            if (failures >= MAX_CHUNK_ATTEMPTS) {
                throw new FileFailure('transfer_failed', 'chunk_retry_exhausted')
            }
        }
    }

    read (id: string): Promise<Buffer> {
        return this.io(id, 'pull', async t => {
            if (t.failure) { throw t.failure }
            if (!t.buffer.length && !t.eof && t.offset !== t.size) { await this.window(t) }
            if (t.cancelled) { throw new FileFailure('cancelled') }
            if (t.buffer.length) {
                const next = t.buffer.shift()!
                if (chunkSizes(this.session.config.baudrate).window > 1 && !t.eof && !t.prefetch && t.buffer.length <= 2) {
                    t.prefetch = this.ordered(async () => {
                        if (!t.cancelled && this.transfer === t) { await this.window(t) }
                    }).catch(error => { t.failure = error }).finally(() => { t.prefetch = undefined })
                }
                return next
            }
            if (t.size !== null && t.hash.finish() !== await this.command('f', [t.path, t.size])) {
                throw new FileFailure('transfer_failed', 'verify_mismatch')
            }
            this.log('complete', { direction: t.direction, size: t.offset, fileHashMatch: t.size !== null, throughputKBps: t.offset / Math.max(1, performance.now() - t.started) })
            this.transfer = undefined
            this.publish()
            return Buffer.alloc(0)
        })
    }

    write (id: string, bytes: Uint8Array): Promise<null> {
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 262144) { throw new FileFailure('invalid_argument') }
        return this.io(id, 'push', async t => {
            const size = chunkSizes(this.session.config.baudrate).up
            if (t.offset + bytes.length > t.size!) { throw new FileFailure('invalid_argument') }
            for (let i = 0; i < bytes.length; i += size) {
                const part = Buffer.from(bytes.buffer, bytes.byteOffset + i, Math.min(size, bytes.length - i))
                const hash = digest(this.caps!.chunkHash)
                hash.update(part)
                const expected = hash.finish()
                for (let n = 1; ; n++) {
                    if (t.cancelled) { throw new FileFailure('cancelled') }
                    try {
                        await this.command('w', [t.temp, part.length, expected], undefined, part)
                        break
                    } catch (error) {
                        if (error.reason !== 'verify_mismatch') { throw error }
                        this.log('retry', { direction: 'push', chunkIndex: Math.floor(t.offset / size), attempt: n, failReason: 'hash' })
                        if (n === MAX_CHUNK_ATTEMPTS) { throw new FileFailure('transfer_failed', 'chunk_retry_exhausted') }
                    }
                }
                t.hash.update(part)
                t.offset += part.length
            }
            return null
        })
    }

    private async verifyUpload (t: Transfer) {
        if (t.verified) { return }
        if (t.offset !== t.size) { throw new FileFailure('transfer_failed', 'verify_mismatch') }
        const actual = await this.command('h', [t.temp])
        if (t.cancelled) { throw new FileFailure('cancelled') }
        if (t.hash.finish() !== actual) { throw new FileFailure('transfer_failed', 'verify_mismatch') }
        t.verified = true
    }

    verify (id: string): Promise<null> {
        return this.io(id, 'push', async t => {
            await this.verifyUpload(t)
            return null
        })
    }

    finish (id: string): Promise<null> {
        return this.io(id, 'push', async t => {
            if (!t.verified) { await this.verifyUpload(t) }
            if (t.cancelled) { throw new FileFailure('cancelled') }
            t.committing = true
            await this.command('v', [t.temp, t.path])
            this.log('complete', { direction: t.direction, size: t.offset, fileHashMatch: true, throughputKBps: t.offset / Math.max(1, performance.now() - t.started) })
            this.transfer = undefined
            this.publish()
            return null
        })
    }

    private async end (t: Transfer) {
        clearTimeout(this.progressTimer)
        if (this.transfer !== t || this.gone) { return }
        this.transfer = undefined
        try {
            if (t.direction === 'push') { await this.command('z', [t.temp]) }
        } finally { await this.release() }
    }

    close (id: string): Promise<null> {
        this.failures.delete(id)
        const t = this.transfer
        if (!t || t.id !== id) { return Promise.resolve(null) }
        if (!t.committing) { t.cancelled = true }
        return this.ordered(async () => { await this.end(t); return null })
    }
}
