import { tags } from './boardProtocol'
import { STAGE1 } from './boardScript'

export interface Packet { kind: 'ack' | 'frame' | 'list' | 'data', value: string, raw?: Buffer }

// latin1 gives every wire byte exactly one string index, including broken UTF-8.
export class ConsoleDemux {
    private markers: ReturnType<typeof tags>
    private pending = ''
    private echo = 0
    private echoHeld = ''
    private matchedSinceBoundary = 0
    private foreign = false
    private chunk = false
    private ack = false
    private mode: 'echo' | 'framed' | 'settle' = 'echo'
    passthroughLines = 0
    passthroughBytes = 0
    hiddenBytes = 0

    constructor (nonce: string, private prompt: string | undefined, private packet: (event: Packet) => void) {
        this.markers = tags(nonce)
    }

    private consumeEcho (take: (length: number, hide?: boolean) => string, visible: string[]): boolean {
        if (this.foreign) {
            const newline = this.pending.indexOf('\n')
            if (newline < 0 && this.pending.length < 600) { return false }
            if (newline >= 0 && this.matchedSinceBoundary) {
                // A logger may start with the same bytes as the next echo.
                // Locate the resumed echo before assigning that shared prefix.
                const after = this.pending.slice(newline + 1)
                let best = -1, rollback = 0
                for (let n = 0; n <= this.matchedSinceBoundary; n++) {
                    const rest = STAGE1.slice(this.echo - n)
                    let match = 0
                    while (match < rest.length && rest[match] === after[match]) { match++ }
                    if (match > best) { best = match; rollback = n }
                }
                if (best === after.length && after.length < STAGE1.length) { return false }
                if (rollback) {
                    visible.push(this.echoHeld.slice(-rollback))
                    this.echoHeld = this.echoHeld.slice(0, -rollback)
                    this.echo -= rollback
                    this.hiddenBytes -= rollback
                    this.passthroughBytes += rollback
                }
            }
            take(newline < 0 ? this.pending.length : newline + 1)
            this.foreign = newline < 0
            this.matchedSinceBoundary = 0
            return true
        }
        const next = this.pending[0]
        if ((this.echo === STAGE1.length || !this.echo) && this.pending.startsWith('CoPoRt-FB1')) {
            const end = this.pending.indexOf('\n')
            if (end < 0 && this.pending.length < 600) { return false }
            if (end >= 0 && /^CoPoRt-FB1\r*$/.test(this.pending.slice(0, end))) {
                take(end + 1, true)
                this.echoHeld = ''
                this.ack = true
                this.packet({ kind: 'ack', value: '' })
                return true
            }
        }
        if ((this.echo === STAGE1.length || !this.echo) && 'CoPoRt-FB1'.startsWith(this.pending)) { return false }
        if (this.echo < STAGE1.length && next === STAGE1[this.echo]) {
            this.echoHeld += take(1, true)
            this.matchedSinceBoundary++
            this.echo++
            return true
        }
        const wraps = this.echo === STAGE1.length ? ['\r\r\n', '\r\n', '\n'] : ['\r\r\n']
        const wrap = wraps.find(x => this.pending.startsWith(x))
        if (wrap) {
            this.matchedSinceBoundary = 0
            this.echoHeld += take(wrap.length, true)
            return true
        }
        if (wraps.some(x => x.startsWith(this.pending))) { return false }
        this.foreign = true
        return true
    }

    push (data: Buffer): Buffer {
        this.pending += data.toString('latin1')
        const visible: string[] = []
        const take = (length: number, hide = false) => {
            const text = this.pending.slice(0, length)
            this.pending = this.pending.slice(length)
            if (hide) {
                this.hiddenBytes += length
            } else {
                this.passthroughLines += text.split('\n').length - 1
                this.passthroughBytes += length
                visible.push(text)
            }
            return text
        }
        while (this.pending && this.mode !== 'settle') {
            if (this.mode === 'echo' && !this.ack) {
                if (!this.consumeEcho(take, visible)) { break }
                continue
            }
            const { frame, list, data: payload } = this.markers
            const candidates = this.mode === 'echo' ? [frame] : this.chunk ? [frame, list, payload] : [frame, list]
            const marker = candidates.find(x => this.pending.startsWith(x))
            if (!marker) {
                const start = candidates.map(x => this.pending.indexOf(x[0], 1)).filter(i => i >= 0)
                if (candidates.some(x => x.startsWith(this.pending))) { break }
                take(start.length ? Math.min(...start) : this.pending.length)
                continue
            }
            const control = marker === frame
            const end = this.pending.indexOf(control ? '\x07' : '\n', marker.length)
            const nextFrame = control ? -1 : this.pending.indexOf(frame, marker.length)
            if (nextFrame >= 0 && (end < 0 || nextFrame < end)) {
                // A lost line terminator must never swallow the closing D/E frame.
                take(nextFrame, true)
                if (marker === payload) { this.packet({ kind: 'data', value: '!' }) }
                continue
            }
            if (end < 0 && this.pending.length <= 600) { break }
            if (end < 0 || end > 600) {
                take(1)
                continue
            }
            const value = this.pending.slice(marker.length, end).replace(/\r+$/, '')
            if (control && !/^[RCDEZ](?: |$)/.test(value)) {
                take(1)
                continue
            }
            take(end + 1, true)
            if (control) {
                const kind = value.split(' ', 1)[0]
                if (kind === 'R') { this.mode = 'framed' }
                if (kind === 'C' || kind === 'D') { this.chunk = kind === 'C' }
                if (kind === 'Z') { this.mode = 'settle' }
            }
            const raw = Buffer.from(value, 'latin1')
            this.packet({ kind: control ? 'frame' : marker === list ? 'list' : 'data',
                value: raw.toString(), raw: marker === list ? raw : undefined })
        }
        if (this.mode === 'settle' && this.pending.length > 600) {
            take(this.pending.length)
        }
        return Buffer.from(visible.join(''), 'latin1')
    }

    finish (): { bytes: Buffer, restored: boolean } {
        const pending = Buffer.from(this.echoHeld + this.pending, 'latin1')
        const text = pending.toString().replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '')
        const restored = this.mode === 'settle' && !this.passthroughBytes && !!this.prompt && text.trimEnd() === this.prompt.trimEnd()
        this.pending = this.echoHeld = ''
        return { bytes: restored ? Buffer.alloc(0) : pending, restored }
    }
}
