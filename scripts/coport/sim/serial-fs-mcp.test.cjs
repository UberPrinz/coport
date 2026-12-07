const test = require('node:test')
const assert = require('node:assert/strict')
const { SerialSession, serialConfig } = require('../../../dist/coport-m1/compiled/sessionManager')
const { McpConnection } = require('../../../dist/coport-m1/compiled/mcpTools')
const { ConsoleDemux } = require('../../../dist/coport-m1/compiled/consoleDemux')
const { STAGE1 } = require('../../../dist/coport-m1/compiled/boardScript')

test('MCP calls during file lease retain their contract and see only demultiplexed history', async t => {
    let incoming, ready
    const device = {
        queuedReadBytes: () => 0, watch () {}, close () {},
        onReady (read) { ready = read }, read (buf) { return incoming.copy(buf) },
    }
    const session = new SerialSession(serialConfig({ port: '/dev/null', baudrate: 921600 }), '/dev/null', device, () => assert.fail('device lost'), true)
    t.after(() => session.close('disconnected'))
    const mcp = new McpConnection({ ensure: async () => ({ session, reused: true }) })
    await mcp.call('open_serial', { path: '/dev/null' })
    session.hub.acquireLease(Symbol())
    for (const [tool, args] of [['exec', { command: 'true' }], ['prepare_shell', {}], ['write_serial', { data: 'x' }]]) {
        const result = await mcp.call(tool, args)
        assert.equal(result.error.code, tool === 'write_serial' ? 'busy' : 'terminal_busy')
        if (tool !== 'write_serial') assert.equal(result.error.details.reason, 'executing')
    }
    session.demux = new ConsoleDemux('abcd', undefined, () => {})
    const display = []
    session.on('output', frame => display.push(frame.bytes))
    incoming = Buffer.from(STAGE1 + '\r\nCoPoRt-FB1\r\n\x1b]6974;abcd;R\x07@abcd@L hidden\n')
    ready()
    assert.equal(session.snapshot().seq, 0)
    incoming = Buffer.from('board log\r\n')
    ready()
    await session.afterOutput(() => {})
    assert.equal(Buffer.concat(display).toString(), 'board log\r\n')
    const history = JSON.stringify(await mcp.call('read_terminal', {}))
    assert.match(history, /board log/)
    assert.doesNotMatch(history, /CoPoRt|hidden|6974|stty/)
})

test('file IPC checks sender frame, view generation, pending handle limit and owner cleanup', async t => {
    const Module = require('node:module')
    const { EventEmitter } = require('node:events')
    const handlers = new Map()
    const electron = {
        BrowserWindow: { fromWebContents: sender => sender.window },
        ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    }
    let install
    const original = Module._load
    try {
        Module._load = function (request, ...rest) {
            return request === 'electron' ? electron : original.call(this, request, ...rest)
        }
        install = require('../../../dist/coport-m1/compiled/serialFileIpc').installSerialFileIpc
    } finally { Module._load = original }
    const sender = Object.assign(new EventEmitter(), { mainFrame: {}, window: {} })
    const other = { mainFrame: {}, window: {} }
    const lifetime = new AbortController()
    const closed = [], verified = []
    let count = 0, stopped = 0
    const files = {
        async start () { return { id: 'file-' + ++count } },
        async verify (id) { verified.push(id); return null },
        async finish () { return null },
        async close (id) { closed.push(id); return null }, async stop () { stopped++ },
    }
    const stop = install((owner, gen) => {
        if (owner !== sender || gen !== 'current') throw Object.assign(new Error('Detached'), { code: 'channel_lost' })
        return { session: { files }, signal: lifetime.signal }
    })
    t.after(stop)
    const call = (op, args, from = sender, frame = from.mainFrame) =>
        handlers.get('coport-serial-fs:' + op)({ sender: from, senderFrame: frame }, args)
    assert.equal((await call('push', {}, sender, {})).error.code, 'invalid_argument')
    assert.equal((await call('list', { generation: 'stale' })).error.code, 'channel_lost')
    const starts = await Promise.all(Array.from({ length: 17 }, () => call('push', { generation: 'current', path: '/file', size: 0 })))
    assert.equal(starts.filter(s => s.ok).length, 16)
    assert.equal(starts.at(-1).error.code, 'busy')
    assert.equal((await call('write', { id: 'file-1', bytes: Buffer.from('x') }, other)).error.code, 'channel_lost')
    assert.equal((await call('verify', { id: 'file-2' }, other)).error.code, 'channel_lost')
    assert.equal((await call('verify', { id: 'file-2' }, sender, {})).error.code, 'invalid_argument')
    assert.deepEqual(await call('verify', { id: 'file-2' }), { ok: true, result: null })
    assert.deepEqual(verified, ['file-2'])
    assert.deepEqual(closed, [])
    assert.deepEqual(await call('finish', { id: 'file-2' }), { ok: true, result: null })
    assert.deepEqual(closed, ['file-2'])
    await Promise.all([call('close', { id: 'file-1' }), call('close', { id: 'file-1' })])
    lifetime.abort()
    await stop()
    assert.equal(stopped, 1)
    assert.equal(new Set(closed).size, 16)
    assert.equal(closed.length, 16)
})
