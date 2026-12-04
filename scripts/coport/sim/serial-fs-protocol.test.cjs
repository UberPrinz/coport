const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { gzipSync } = require('node:zlib')
const protocol = require('../../../dist/coport-m1/compiled/boardProtocol')
const { STAGE1, stage2 } = require('../../../dist/coport-m1/compiled/boardScript')
const { ConsoleDemux } = require('../../../dist/coport-m1/compiled/consoleDemux')

test('quoted paths stay one argument and controls never enter the command wire', () => {
    for (const path of ["/a b'中`$\"", '/x\x03y']) {
        const quoted = protocol.quote(protocol.remotePath(path))
        assert.ok(!quoted.includes('\x03'))
        assert.equal(execFileSync('sh', ['-c', 'printf %s ' + quoted]).toString(), path)
    }
    for (const path of ['../dir', '/x\0', '/x\r', '/x\n', '/\ud800', '/' + 'x'.repeat(4096)]) {
        assert.throws(() => protocol.remotePath(path), { code: 'invalid_argument' })
    }
    assert.ok(STAGE1.indexOf('[ -n "$S" ]') < STAGE1.indexOf('trap '))
    assert.ok(stage2('a4cd').trimEnd().split('\n').every(line => Buffer.byteLength(line) < 256))
})

test('decode all download formats and check four independent hash algorithms', () => {
    const raw = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
    for (const alg of ['md5', 'sha1', 'sha256', 'cksum']) {
        const expected = alg === 'cksum' ? execFileSync('cksum', { input: raw }).toString().split(' ')[0] :
            require('node:crypto').createHash(alg).update(raw).digest('hex')
        for (const enc of ['gzip+b64', 'b64', 'uu', 'hex', 'od']) {
            const text = enc === 'gzip+b64' ? gzipSync(raw).toString('base64') : raw.toString(['od', 'hex'].includes(enc) ? 'hex' : 'base64')
            assert.deepEqual(protocol.decodeChunk(enc, [text], 256, alg, expected), raw)
            assert.throws(() => protocol.decodeChunk(enc, [text], 256, alg, 'bad'))
        }
    }
    assert.deepEqual([921600, 230400, 115200, 57600, 19200, 9600, 4800].map(protocol.chunkSizes), [
        { window: 2, down: 32768, up: 16384 }, { window: 2, down: 16384, up: 4096 }, { window: 2, down: 4096, up: 4096 }, { window: 2, down: 1024, up: 1024 },
        { window: 1, down: 1024, up: 1024 }, { window: 1, down: 512, up: 1024 }, { window: 1, down: 256, up: 1024 },
    ])
})

test('run emitted shell for tagged downloads and exercise tool mask on the host', t => {
    const dir = mkdtempSync(join(tmpdir(), 'coport-protocol-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, "quoted' $file.bin")
    const raw = Buffer.from('wire bytes\n'.repeat(90))
    writeFileSync(path, raw)
    for (const [mask, enc] of [['', 'gzip+b64'], ['gzip', 'b64'], ['gzip,base64', 'uu'], ['gzip,base64,uuencode', 'hex'], ['gzip,base64,uuencode,hexdump', 'od']]) {
        const script = stage2('a4cd', mask).trimEnd().split('\n').slice(0, -1).join(' ')
        const output = execFileSync('bash', ['-c', 'stty(){ :; }; R=0; ' + script], {
            input: "a4cd 1 g " + protocol.quote(path) + ' 0 1 1024 ' + enc + '\na4cd Q\n',
        })
        const packets = []
        const d = new ConsoleDemux('a4cd', undefined, p => packets.push(p))
        const visible = d.push(Buffer.concat([Buffer.from('CoPoRt-FB1\n'), output]))
        assert.equal(visible.toString(), '')
        const caps = protocol.capabilities(packets.find(p => p.value.startsWith('R ')).value.split(' ').slice(1))
        assert.equal(caps.down, enc)
        const hash = packets.find(p => p.value.startsWith('D ')).value.split(' ').at(-1)
        assert.deepEqual(protocol.decodeChunk(enc, packets.filter(p => p.kind === 'data').map(p => p.value), raw.length, caps.chunkHash, hash), raw)
    }
})

const hostStat = process.platform === 'darwin'
    ? 'stat(){ fmt=$2; shift 2; for x do mode=$(/usr/bin/stat -f %p "$x"); printf "%s %s %s %s\\n" "${fmt%% %f*} $(printf %x "$mode")" "$(/usr/bin/stat -f %z "$x")" "$(/usr/bin/stat -f %m "$x")" "$x"; done; }; ' : ''

async function exerciseTransfer (t, upMode, disabled) {
    const { spawn } = require('node:child_process')
    const { EventEmitter } = require('node:events')
    const { readFileSync, readdirSync } = require('node:fs')
    const { SerialFileService } = require('../../../dist/coport-m1/compiled/serialFileService')
    const { PromptWatch } = require('../../../dist/coport-m1/compiled/promptWatch')
    const dir = mkdtempSync(join(tmpdir(), 'coport-service-'))
    const path = join(dir, "data ' $中")
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let child, owner, corrupt = false, alwaysCorrupt = false, attempts = 0
    let onHash, onCommit, closing
    let hashes = 0, commits = 0
    const visible = []
    const session = new EventEmitter()
    function receive (data) { visible.push(session.demux.push(Buffer.from(data))) }
    const hub = {
        writeSeq: 0, connected: true, lastWriteAt: 0, get leased () { return !!owner },
        acquireLease (id) { assert.ok(!owner); owner = id },
        releaseLease (id) { assert.equal(owner, id); owner = undefined },
        leaseWrite (id, bytes, done) {
            assert.equal(id, owner)
            this.writeSeq++
            if (bytes.toString() === STAGE1 + '\n') {
                setImmediate(() => receive(STAGE1 + '\r\nCoPoRt-FB1\r\n'))
            } else if (bytes.toString().endsWith('CoPoRt-FB2\n')) {
                const script = bytes.toString().trimEnd().split('\n').slice(0, -1).join(' ')
                child = spawn('bash', ['-c', 'stty(){ :; }; ' + hostStat + 'R=0; ' + script], { env: { ...process.env, COPORT_SERIAL_FS_DISABLE_TOOLS: disabled } })
                child.stdout.on('data', data => {
                    if ((corrupt || alwaysCorrupt) && /@[a-f0-9]{4}@:[A-Za-z0-9+/]/.test(data.toString())) {
                        corrupt = false
                        data = Buffer.from(data.toString().replace(/(@[a-f0-9]{4}@:)[A-Za-z0-9+/]/, '$1!'))
                    }
                    receive(data)
                    if (data.toString().includes(';Z\x07')) receive('# ')
                })
            } else {
                if (alwaysCorrupt && /^[a-f0-9]{4} \d+ g /.test(bytes.toString())) attempts++
                child.stdin.write(bytes)
                if (/^[a-f0-9]{4} \d+ h /.test(bytes.toString())) {
                    hashes++
                    if (onHash) closing = onHash()
                }
                if (/^[a-f0-9]{4} \d+ v /.test(bytes.toString())) {
                    commits++
                    if (onCommit) closing = onCommit()
                }
            }
            if (done) setImmediate(done)
        },
    }
    Object.assign(session, { generation: 'abcdefgh', hub, exec: { runningOperation: () => false }, config: { baudrate: 921600, databits: 8, stopbits: 1, parity: 'none' },
        terminal: { history: { prompt: () => ({ current_line: '# ' }) } }, promptWatch: new PromptWatch(),
        afterOutput: async cb => cb(), displayBytesRead: data => visible.push(data) })
    session.promptWatch.observe('# ', 0)
    const service = new SerialFileService(session)
    t.after(() => { service.disconnect(); child?.kill() })
    const opened = await service.open(false)
    assert.equal(opened.bitsPerByte, 10)
    assert.equal(opened.capabilities.up, upMode)
    const raw = require('node:crypto').randomBytes(70003)
    const up = await service.start('push', path, raw.length)
    await service.write(up.id, raw)
    assert.equal(await service.verify(up.id), null)
    onCommit = () => service.close(up.id)
    await service.finish(up.id)
    assert.ok(closing)
    await closing
    onCommit = undefined
    assert.deepEqual([hashes, commits], [1, 1])
    const interrupted = await service.start('push', path, 0)
    onHash = () => service.close(interrupted.id)
    await assert.rejects(service.verify(interrupted.id), { code: 'cancelled' })
    await closing
    onHash = undefined
    assert.deepEqual([hashes, commits], [2, 1])
    assert.deepEqual(readdirSync(dir), [require('node:path').basename(path)])
    assert.deepEqual(readFileSync(path), raw)
    assert.deepEqual((await service.pathOp('list', dir)).map(e => e.name), [require('node:path').basename(path)])
    const fifo = join(dir, 'fifo')
    execFileSync('mkfifo', [fifo])
    for (const node of [fifo, '/dev/zero']) {
        for (const direction of ['pull', 'push']) {
            await assert.rejects(service.start(direction, node, 0), { code: 'remote_error', reason: 'unsupported_file_type' })
        }
    }
    rmSync(fifo)
    const replacing = await service.start('push', fifo, 0)
    execFileSync('mkfifo', [fifo])
    await assert.rejects(service.finish(replacing.id), { code: 'remote_error', reason: 'unsupported_file_type' })
    assert.ok(require('node:fs').statSync(fifo).isFIFO())
    rmSync(fifo)
    const down = await service.start('pull', path, 0)
    assert.equal(down.size, raw.length)
    corrupt = true
    const chunks = []
    for (;;) {
        const bytes = await service.read(down.id)
        if (!bytes.length) break
        chunks.push(bytes)
    }
    assert.deepEqual(Buffer.concat(chunks), raw)
    assert.equal(corrupt, false)
    const broken = await service.start('pull', path, raw.length)
    alwaysCorrupt = true
    await assert.rejects(service.read(broken.id), { code: 'transfer_failed', reason: 'chunk_retry_exhausted' })
    assert.equal(attempts, 4)
    alwaysCorrupt = false
    const cancelled = await service.start('push', path, raw.length)
    const writing = service.write(cancelled.id, raw)
    await new Promise(resolve => setImmediate(resolve))
    const close = service.close(cancelled.id)
    await assert.rejects(writing, e => e.code === 'cancelled' || e.reason === 'verify_mismatch')
    await close
    assert.deepEqual(readFileSync(path), raw)
    assert.equal(readdirSync(dir).length, 1)
    assert.equal(hub.leased, false)
    assert.equal(Buffer.concat(visible).length, 0)
}

for (const [upMode, disabled] of [['head', ''], ['dd-fullblock', 'head'], ['base64', 'head,dd']]) {
    test('file service list, upload, finish, download, retry and cancel with ' + upMode,
        { timeout: 10000 }, t => exerciseTransfer(t, upMode, disabled))
}

test('probe all capability choices, parse listing fallbacks and reject incomplete toolsets', () => {
    function probe(mask, style) {
        const script = stage2('a4cd', mask).trimEnd().split('\n').slice(0, -1).join(' ')
        const helpers = [
            'stty(){ :; }; stat(){ :; }; uuencode(){ :; }; dd(){ :; };',
            'ls(){ case "$*" in *--time-style*) [ "$style" = gnu ];; *-ldne*) [ "$style" = bb ];; *) :;; esac; };',
        ].join(' ')
        const out = execFileSync('bash', ['-c', 'style=' + style + '; R=0; ' + helpers + script], { input: 'a4cd Q\n' })
        const fields = /;R ([^\x07]+)/.exec(out.toString())[1].split(' ')
        return protocol.capabilities(fields)
    }
    const full = probe('', 'gnu')
    assert.equal(full.list, 'stat')
    assert.equal(full.up, 'head')
    const mid = probe('stat,gzip,head,md5sum,sha256sum', 'gnu')
    assert.deepEqual([mid.list, mid.down, mid.up, mid.chunkHash, mid.fileHash], ['ls-gnu', 'b64', 'dd-fullblock', 'sha1', 'sha1'])
    const low = probe('stat,head,dd,md5sum,sha1sum,sha256sum', 'bb')
    assert.deepEqual([low.list, low.up, low.chunkHash], ['ls-bb', 'base64', 'cksum'])
    assert.equal(probe('stat,base64', 'none').down, 'uu')
    assert.equal(probe('stat', 'none').list, 'ls')
    assert.throws(() => probe('head,dd,base64', 'none'), { code: 'missing_tool' })
    for (const [style, date] of [['ls-gnu', '1700000000'], ['ls-bb', 'Tue Nov 14 20:00:00 2023'], ['ls', 'Nov 14  2023']]) {
        const entry = protocol.parseEntry('-rwsr-x--x 1 0 0 13 ' + date + ' file name', '/tmp', style)
        assert.equal(entry.mode, 0o104751)
        assert.equal(entry.fullPath, '/tmp/file name')
        assert.equal(entry.size, 13)
    }
})

test('interrupted Stage-1 restores the PTY and discards the partial script', () => {
    execFileSync('python3', ['-c', `
import os, pty, select, subprocess, sys, termios
from concurrent.futures import ThreadPoolExecutor
def check(fallback):
    master, slave = pty.openpty()
    original = termios.tcgetattr(slave)
    shell = 'read(){ [ "$1" != -t ] && builtin read "$@"; }; ' if fallback else ''
    with subprocess.Popen(['bash', '-c', shell + sys.argv[1]], stdin=slave, stdout=slave) as child:
        try:
            assert select.select([master], [], [], 2)[0]
            assert b'CoPoRt-FB1' in os.read(master, 1024)
            assert not (termios.tcgetattr(slave)[3] & termios.ECHO)
            os.write(master, b'echo PARTIAL_EXECUTED;\\n')
            child.wait(timeout=13)
            # BSD sets the transient PENDIN bit when re-entering canonical mode.
            # A nonblocking read reprocesses pending input just as the outer shell would.
            os.set_blocking(slave, False)
            try:
                assert not os.read(slave, 1)
            except BlockingIOError:
                pass
            assert termios.tcgetattr(slave) == original
            assert not select.select([master], [], [], 0)[0]
        finally:
            child.kill()
            os.close(master)
            os.close(slave)
with ThreadPoolExecutor(2) as pool:
    list(pool.map(check, [False, True]))
`, STAGE1], { timeout: 16000 })
})

test('real directory listing skips CR/LF records before stat or ls emits any bytes', t => {
    const dir = mkdtempSync(join(tmpdir(), 'coport-names-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    for (const name of ['normal', 'prefix\nleak', 'prefix\rleak']) writeFileSync(join(dir, name), '')
    const { symlinkSync } = require('node:fs')
    for (const list of ['stat', 'ls']) {
        if (list === 'ls') {
            symlinkSync('normal', join(dir, 'link'))
            symlinkSync('normal\nleak\n', join(dir, 'multiline'))
        }
        const caps = { list, down: 'b64', up: 'head', chunkHash: 'cksum', fileHash: 'cksum', missing: [] }
        const body = stage2('a4cd', '', caps).trimEnd().split('\n').slice(0, -1).join(' ')
        const unavailable = list === 'ls' ? 'readlink(){ return 127; }; ' : ''
        const out = execFileSync('bash', ['-c', 'stty(){ :; }; ' + hostStat + unavailable + 'R=0; ' + body],
            { input: 'a4cd 1 l ' + protocol.quote(dir) + '\na4cd Q\n', env: { ...process.env, COPORT_SERIAL_FS_DISABLE_TOOLS: list === 'ls' ? 'stat,readlink' : '' } })
        const packets = []
        const demux = new ConsoleDemux('a4cd', undefined, p => packets.push(p))
        assert.equal(demux.push(Buffer.concat([Buffer.from('CoPoRt-FB1\n'), out])).length, 0)
        assert.equal(demux.finish().bytes.length, 0)
        const entries = packets.filter(p => p.kind === 'list').map(p => protocol.parseEntry(p.value, dir, list))
        assert.deepEqual(entries.map(e => e.name).sort(), list === 'ls' ? ['link', 'normal'] : ['normal'])
        if (list === 'ls') assert.equal(entries.find(e => e.name === 'link').isSymlink, true)
        assert.ok(packets.some(p => p.value === 'E 1 0 ' + (list === 'ls' ? 3 : 2)))
    }
})

test('pseudo-file chunks measure and hash the same bounded read, including EOF', t => {
    const dir = mkdtempSync(join(tmpdir(), 'coport-pseudo-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'pseudo'), trace = join(dir, 'reads')
    writeFileSync(path, 'abcdef')
    const body = stage2('a4cd').trimEnd().split('\n').slice(0, -1).join(' ')
    const shell = 'stty(){ :; }; dd(){ echo "$*" >> "$TRACE"; command dd "$@"; }; R=0; '
    const input = [0, 1, 2].map(i => `a4cd ${i+1} g ${protocol.quote(path)} ${i} 1 4 b64 pseudo\n`).join('')
    const out = execFileSync('bash', ['-c', shell + body], { input: input + 'a4cd Q\n', env: { ...process.env, TRACE: trace }, timeout: 2000 })
    const packets = []
    const demux = new ConsoleDemux('a4cd', undefined, p => packets.push(p))
    demux.push(Buffer.concat([Buffer.from('CoPoRt-FB1\n'), out]))
    assert.deepEqual(packets.filter(p => p.value.startsWith('D ')).map(p => Number(p.value.split(' ')[3])), [4, 2, 0])
    assert.equal(require('node:fs').readFileSync(trace, 'utf8').split('\n').filter(x => x.includes('count=1')).length, 3)
})

function simulatedService (t, baudrate, write) {
    const { EventEmitter } = require('node:events')
    const { SerialFileService } = require('../../../dist/coport-m1/compiled/serialFileService')
    const { PromptWatch } = require('../../../dist/coport-m1/compiled/promptWatch')
    const session = Object.assign(new EventEmitter(), {
        config: { baudrate, databits: 8, stopbits: 1, parity: 'none' }, generation: 'simulation',
        terminal: { history: { prompt: () => ({ current_line: '# ' }) } },
        exec: { runningOperation: () => false }, promptWatch: new PromptWatch(),
        afterOutput: async cb => cb(), displayBytesRead () {},
    })
    let nonce
    const receive = bytes => session.demux.push(Buffer.from(bytes))
    const frame = value => receive('\x1b]6974;' + nonce + ';' + value + '\x07')
    const hub = session.hub = {
        connected: true, leased: false, writeSeq: 0,
        acquireLease () { this.leased = true }, releaseLease () { this.leased = false },
        leaseWrite (owner, bytes, done) {
            this.writeSeq++
            const wire = bytes.toString()
            if (wire.endsWith('CoPoRt-FB2\n')) nonce = / N=([a-f0-9]{4});/.exec(wire)[1]
            write(wire, done, receive, frame)
        },
    }
    session.promptWatch.observe('# ', 0)
    const service = new SerialFileService(session)
    t.after(() => service.disconnect())
    return { service, hub }
}

test('4800 baud bootstrap and independent missing ACK, R and Z deadlines', async t => {
    await Promise.all(['slow', 'ack', 'ready', 'release'].map(async scenario => {
        const baud = scenario === 'slow' ? 4800 : 921600
        let waitFrom, tx
        const { service, hub } = simulatedService(t, baud, (wire, done, receive, frame) => {
            tx = Math.ceil(Buffer.byteLength(wire) * 10000 / baud)
            // The driver callback precedes physical drain. Delay the callback for slow writes too.
            setTimeout(() => {
                done()
                waitFrom = performance.now()
                if (wire === STAGE1 + '\n' && scenario !== 'ack') {
                    setTimeout(() => receive('CoPoRt-FB1\n'), tx)
                } else if (wire.endsWith('CoPoRt-FB2\n') && scenario !== 'ready') {
                    if (scenario === 'slow') assert.ok(tx > 10000)
                    setTimeout(() => frame('R stat b64 head cksum cksum'), tx)
                }
            }, scenario === 'slow' ? 100 : 0)
        })
        if (scenario === 'slow') {
            await service.open(false)
            return
        }
        if (scenario === 'release') {
            await service.open(false)
            await assert.rejects(service.stop(), { code: 'timeout' })
        } else {
            await assert.rejects(service.open(false), { code: 'not_ready', reason: 'bootstrap_failed' })
        }
        const elapsed = performance.now() - waitFrom - tx
        const expected = scenario === 'ack' ? 1500 : 2000
        assert.ok(elapsed >= expected - 20 && elapsed < expected + 300, scenario + ' ' + elapsed)
        assert.equal(hub.leased, false)
    }))
})

test('9600 baud cancellation drains only the current chunk and releases within two seconds', async t => {
    let cancel, closing, started, windows = 0, quitting = false
    const { service, hub } = simulatedService(t, 9600, (wire, done, receive, frame) => {
        done?.()
        if (wire === STAGE1 + '\n') return receive('CoPoRt-FB1\n')
        if (wire.endsWith('CoPoRt-FB2\n')) return frame('R stat b64 head cksum cksum')
        const [nonce, q, op] = wire.trim().split(' ')
        if (q === 'Q') { quitting = true; return frame('Z') }
        if (op === 's') {
            receive('@' + nonce + '@L 81a4 8192 0 ./file\n')
            return frame('E ' + q + ' 0')
        }
        assert.equal(op, 'g')
        assert.match(wire, /'0' '1' '512' 'b64'/)
        windows++
        frame('C ' + q + ' 0')
        started = performance.now()
        closing = cancel()
        const encoded = Buffer.alloc(512).toString('base64').match(/.{1,76}/g).map(line => '@' + nonce + '@:' + line + '\r\n').join('')
        setTimeout(() => {
            receive(encoded)
            frame('D ' + q + ' 0 512 0')
            frame('E ' + q + ' 0')
        }, Math.ceil((Buffer.byteLength(encoded) + 64) * 10000 / 9600))
    })
    const { id } = await service.start('pull', '/file', 8192)
    cancel = () => service.close(id)
    await assert.rejects(service.read(id), { code: 'cancelled' })
    await closing
    assert.ok(performance.now() - started <= 2000)
    assert.equal(windows, 1)
    assert.ok(quitting)
    assert.equal(hub.leased, false)
})
