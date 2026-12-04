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
    assert.deepEqual([921600, 230400, 115200, 57600].map(protocol.chunkSizes), [
        { down: 32768, up: 16384 }, { down: 16384, up: 4096 }, { down: 4096, up: 4096 }, { down: 1024, up: 1024 },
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
                const stat = process.platform === 'darwin'
                    ? 'stat(){ fmt=$2; shift 2; for x do mode=$(/usr/bin/stat -f %p "$x"); printf "%s %s %s %s\\n" "${fmt%% %f*} $(printf %x "$mode")" "$(/usr/bin/stat -f %z "$x")" "$(/usr/bin/stat -f %m "$x")" "$x"; done; }; ' : ''
                child = spawn('bash', ['-c', 'stty(){ :; }; ' + stat + 'R=0; ' + script], { env: { ...process.env, COPORT_SERIAL_FS_DISABLE_TOOLS: disabled } })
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
    await service.finish(up.id)
    assert.deepEqual(readFileSync(path), raw)
    assert.deepEqual((await service.pathOp('list', dir)).map(e => e.name), [require('node:path').basename(path)])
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
