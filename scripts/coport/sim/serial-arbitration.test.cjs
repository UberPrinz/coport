const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { McpConnection } = require('../../../dist/coport-m1/compiled/mcpTools.js')
const { SessionManager } = require('../../../dist/coport-m1/compiled/sessionManager.js')
const { SerialHub } = require('../../../dist/coport-m1/compiled/serialHub.js')
const { SerialExec } = require('../../../dist/coport-m1/compiled/serialExec.js')
const { PromptTracker } = require('../../../dist/coport-m1/compiled/promptTracker.js')

const prompt = '\x1b]133;A\x07# \x1b]133;B\x07'
const bytes = data => Buffer.from(data)
const failingWith = (code, reason) => error => {
    assert.equal(error.code, code)
    if (reason) assert.equal(error.details.reason, reason)
    return true
}

function setup (readPrompt = async () => ({ text: '', current_line: '# ' })) {
    const writes = []
    const device = {
        blocked: false,
        pending: 0,
        queuedReadBytes: () => device.pending,
        write (data, offset) {
            if (device.blocked) return -1
            writes.push(data.subarray(offset))
            return data.length - offset
        },
    }
    const hub = new SerialHub(device, () => {})
    const exec = new SerialExec(hub, () => readPrompt(hub))
    hub.onEnqueued = data => exec.enqueued(data)
    return {
        hub, exec, device,
        read: data => exec.receive(bytes(data)),
        drain () {
            hub.drainWrites()
            return Buffer.concat(writes.splice(0))
        },
        enqueue: (data, source) => hub.enqueue(bytes(data), source),
    }
}

test('shared half-line protection, terminal replies, pasted newline, Ctrl-O and Ctrl-C', () => {
    const { hub, drain, enqueue } = setup()
    const first = Symbol()
    const second = Symbol()
    enqueue('\x1b[200~half\r', 'human')
    enqueue('\x1b[201', 'human')
    enqueue('~', 'human')
    assert.throws(() => enqueue('AI\r', first), failingWith('busy'))
    enqueue('\x1b[1;2R', 'terminal')
    enqueue('\x1b\r', 'human')
    assert.equal(hub.humanInputPending, true)
    enqueue('\n', 'human')
    enqueue('AI', first)
    assert.throws(() => enqueue('\r', second), failingWith('busy'))
    enqueue('\x03', 'human')
    assert.throws(() => enqueue('x'.repeat(65536), second), failingWith('queue_full'))
    assert.equal(hub.humanInputPending, false)
    enqueue('OK\r', 'human')
    assert.equal(drain().toString(), '\x1b[200~half\r\x1b[201~\x1b[1;2R\x1b\r\nAI\x03OK\r')

    enqueue('one\x0f', first)
    assert.throws(() => enqueue('two\r', second), failingWith('busy'))
    enqueue('\x03', second)
    enqueue('two\r', second)
    assert.equal(drain().toString(), 'one\x0f\x03two\r')
})

test('exec reserves Ctrl-C capacity and fences it behind earlier device bytes', () => {
    const { hub, device, drain, enqueue } = setup()
    hub.reserveInterrupt()
    enqueue('x'.repeat(65535), Symbol())
    assert.throws(() => enqueue('\r', Symbol()), failingWith('queue_full'))
    let interruptWritten = false
    hub.enqueueUrgent(bytes('\x03'), () => { interruptWritten = true })
    device.pending = 8
    assert.deepEqual(drain(), bytes('x'.repeat(65535)))
    assert.equal(interruptWritten, false)
    assert.equal(hub.wantsWrite, false)
    device.pending = 0
    hub.consumeBytesAheadOfInterrupt(8)
    assert.deepEqual(drain(), bytes('\x03'))
    assert.equal(interruptWritten, true)
    enqueue('next\r', 'human')
    assert.deepEqual(drain(), bytes('next\r'))
})

test('canceling an unsent interrupt preserves an owned half-line', () => {
    const { hub, drain, enqueue } = setup()
    hub.reserveInterrupt()
    enqueue('human draft', 'human')
    const pending = hub.enqueueUrgent(bytes('\x03'))
    assert.equal(hub.cancelPendingInterrupt(pending), true)
    assert.throws(() => enqueue('ai\r', Symbol()), failingWith('busy'))
    enqueue('\r', 'human')
    assert.equal(drain().toString(), 'human draft\r')
})

test('orphan recovery requires fresh evidence across interrupt cancellation', () => {
    const { hub, device, drain, enqueue } = setup()
    const owner = Symbol()
    hub.confirmEmptyPrompt(hub.observePromptOutput(1).token)
    enqueue('half', owner)
    assert.equal(drain().toString(), 'half')
    device.pending = 10
    const pending = hub.enqueueUrgent(bytes('\x03'))
    hub.clientDisconnected(owner)
    assert.equal(hub.cancelPendingInterrupt(pending), true)
    assert.equal(hub.observePromptOutput(10), undefined)
    device.pending = 0
    const fresh = hub.observePromptOutput(1)
    const fence = hub.enqueueUrgent(bytes('\x03'))
    hub.confirmEmptyPrompt(fresh.token)
    assert.throws(() => enqueue('next\r', 'human'), failingWith('busy'))
    assert.equal(hub.cancelPendingInterrupt(fence), true)
    enqueue('next\r', 'human')
    assert.deepEqual(drain(), bytes('next\r'))
})

test('old completion cannot rearm prompt after Ctrl-C', () => {
    const { hub, drain, enqueue } = setup()
    const ai = Symbol()
    hub.confirmEmptyPrompt(hub.observePromptOutput(1).token)
    enqueue('run\r', ai)
    assert.equal(drain().toString(), 'run\r')
    const pending = hub.observePromptOutput(1)
    enqueue('\x03', 'human')
    hub.confirmEmptyPrompt(pending.token)
    assert.equal(drain().toString(), '\x03')
    assert.equal(hub.observePromptOutput(1), undefined)
    enqueue('half', ai)
    assert.equal(drain().toString(), 'half')
    hub.clientDisconnected(ai)
    assert.equal(hub.observePromptOutput(1), undefined)
    assert.throws(() => enqueue('next\r', 'human'), failingWith('busy'))
    enqueue('\x03', 'human')
    enqueue('next\r', 'human')
    assert.equal(drain().toString(), '\x03next\r')
})

const alive = () => false
const tick = () => new Promise(resolve => setImmediate(resolve))
async function begin (fixture, command = 'true') {
    const response = fixture.exec.run(command, 250, 1024, alive)
    await tick()
    const frame = fixture.drain().toString()
    const id = /^__cp (\w{8}) /.exec(frame)?.[1]
    assert.ok(id, frame)
    return { response, id, frame }
}

test('prepare rules, retries, fullscreen, atomic human sequence, and quote byte limit', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let current = '> '
    const fixture = setup(async () => ({ text: '', current_line: current }))
    const { hub, exec, read, drain } = fixture
    await assert.rejects(exec.run('true', 30000, 1024, alive), failingWith('terminal_busy', 'not_prepared'))
    await assert.rejects(exec.prepare(alive), failingWith('terminal_busy', 'not_at_prompt'))
    assert.equal(drain().length, 0)
    current = '# '
    const preparation = exec.prepare(alive)
    const failed = assert.rejects(preparation, failingWith('prepare_failed'))
    await tick()
    assert.match(drain().toString(), /^__cp\(\).*export -n PS1 2>\/dev\/null\r$/)
    t.mock.timers.tick(3000)
    await failed
    const retry = exec.prepare(alive)
    await tick()
    assert.ok(drain().length)
    read(prompt)
    assert.equal(await retry, false)
    assert.equal(await exec.prepare(alive), true)
    for (const mode of [47, 1047, 1049]) {
        read(`\x1b[?${mode}h`)
        await assert.rejects(exec.prepare(alive), failingWith('terminal_busy', 'fullscreen'))
        await assert.rejects(exec.run('true', 30000, 1024, alive), failingWith('terminal_busy', 'fullscreen'))
        read(`\x1b[?${mode}l`)
        await assert.rejects(exec.run('true', 30000, 1024, alive), failingWith('terminal_busy', 'running'))
        read(prompt)
    }
    for (const command of ['x'.repeat(899), "'".repeat(300), '中'.repeat(300)]) {
        await assert.rejects(exec.run(command, 30000, 1024, alive), failingWith('command_too_long'))
    }
    assert.equal(drain().length, 0)

    const racing = setup(async racingHub => {
        racingHub.enqueue(bytes('x'), 'human')
        return { text: '', current_line: '# ' }
    })
    racing.read(prompt)
    await assert.rejects(racing.exec.run('true', 30000, 1024, alive), failingWith('terminal_busy', 'user_input_pending'))
    assert.equal(racing.drain().toString(), 'x')
    hub.close()
})

test('exec isolates marker output, prevents concurrent commands and returns partial output on disconnect', async () => {
    const fixture = setup()
    const { hub, exec, read, drain } = fixture
    read(prompt)
    const { response, id, frame } = await begin(fixture, "printf '中文'; exit 7")
    assert.ok(frame.endsWith(" 'printf '\\''中文'\\''; exit 7'\r"), frame)
    await assert.rejects(exec.run('true', 30000, 1024, alive), failingWith('terminal_busy', 'executing'))
    assert.equal(drain().length, 0)
    read(`echoed wrapper\r\n\x1b]6973;S;${id}\x07中文\r\n\x1b[31mred\x1b[0m\r\n[ 1.23] coport-kmsg\r\n\x1b]6973;E;${id};7\x07`)
    const result = await response
    assert.equal(result.exit_code, 7)
    assert.equal(result.output, '中文\nred\n[ 1.23] coport-kmsg\n')

    read(prompt)
    const lost = await begin(fixture)
    read(`\x1b]6973;S;${lost.id}\x07partial`)
    exec.close()
    hub.close()
    await assert.rejects(lost.response, error => {
        assert.equal(error.code, 'channel_lost')
        assert.deepEqual(error.details, { channel: 'serial', partial_output: 'partial' })
        return true
    })
    await assert.rejects(setup().exec.run('true', 1000, 1024, alive), failingWith('terminal_busy', 'not_prepared'))
})

test('unsent Ctrl-C cancels its byte and preserves the unrelated half-line', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const fixture = setup()
    const { device, drain, enqueue, read } = fixture
    read(prompt)
    const { response } = await begin(fixture)
    device.blocked = true
    enqueue('x'.repeat(65535), 'human')
    const rejected = assert.rejects(response, error => {
        assert.equal(error.code, 'timeout')
        assert.deepEqual(error.details, {
            channel: 'serial', interrupt: 'ctrl_c_not_sent', partial_output: '', shell_recovered: false,
        })
        return true
    })
    t.mock.timers.tick(250)
    t.mock.timers.tick(2000)
    await rejected
    device.blocked = false
    assert.deepEqual(drain(), bytes('x'.repeat(65535)))
    assert.throws(() => enqueue('ai\r', Symbol()), failingWith('busy'))
})

test('a prompt before Ctrl-C does not count as recovery and a late command result is ignored', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const recovered of [false, true]) {
        const fixture = setup()
        const { device, drain, enqueue, read } = fixture
        read(prompt)
        const { response, id } = await begin(fixture)
        const rejected = assert.rejects(response, error => {
            assert.equal(error.code, 'timeout')
            assert.deepEqual(error.details, {
                channel: 'serial', interrupt: 'ctrl_c_sent', partial_output: 'partial', shell_recovered: recovered,
            })
            return true
        })
        read(`\x1b]6973;S;${id}\x07partial`)
        device.blocked = true
        enqueue('x'.repeat(65535), 'human')
        t.mock.timers.tick(400)
        read(prompt)
        device.blocked = false
        assert.deepEqual(drain(), bytes('x'.repeat(65535) + '\x03'))
        if (recovered) read(prompt)
        t.mock.timers.tick(2000)
        await rejected
        read(`\x1b]6973;E;${id};0\x07`)
    }
})

test('fragmented markers tolerate interleaved kernel records and unterminated escapes', () => {
    const noise = '[ 123.456] coport-kmsg\r\n'
    const markers = { '133;A': 'promptA', '133;B': 'promptB', '6973;S;1234abcd': 'start', '6973;E;1234abcd;127': 'end' }
    for (const [marker, type] of Object.entries(markers)) {
        const sequence = '\x1b]' + marker
        for (let split = 0; split <= sequence.length; split++) {
            const tracker = new PromptTracker()
            const events = []
            for (const byte of bytes(sequence.slice(0, split) + noise + sequence.slice(split) + '\x07')) {
                tracker.feed(bytes([byte]), event => events.push(event))
            }
            assert.deepEqual(events.map(event => event.type), ['bytes', type])
            assert.equal(events[0].data.toString(), noise)
        }
    }
    for (const unfinished of ['\x1b]', '\x1b[', '\x1b[31', '\x1b]title']) {
        const tracker = new PromptTracker()
        const events = []
        for (const byte of bytes(`\x1b]6973;S;1234abcd\x07hello${unfinished}\x1b]6973;E;1234abcd;7\x07\x1b]133;B\x07`)) {
            tracker.feed(bytes([byte]), event => events.push(event))
        }
        assert.deepEqual(events.filter(event => event.type === 'end'), [{ type: 'end', id: '1234abcd', status: 7 }])
    }
})

test('MCP preserves the native serial open error contract when errno is omitted', async () => {
    for (const [message, code] of [
        ['Error: Permission denied, cannot open /dev/null', 'port_busy'],
        ['Error: Resource busy, cannot open /dev/null', 'port_busy'],
        ['Error: Resource temporarily unavailable, cannot open /dev/null', 'port_busy'],
        ['Error Resource temporarily unavailable Cannot lock port', 'port_busy'],
        ['Error: No such file or directory, cannot open /dev/null', 'invalid_argument'],
    ]) {
        const manager = new SessionManager(async () => { throw new Error(message) })
        const result = await new McpConnection(manager).call('open_serial', { path: '/dev/null' })
        assert.equal(result.error.code, code)
        assert.equal(result.error.retryable, code === 'port_busy')
    }
})

test('path lookup consumes the open deadline and cannot trigger a late open', async () => {
    const lookupFailure = new Error('lookup failed')
    let started = 0
    const manager = new SessionManager(
        async () => { started++ },
        20,
        async path => {
            await delay(70)
            if (path === '/missing') throw lookupFailure
            return { path, identity: 1n }
        },
    )
    await Promise.all(['/alias', '/missing'].map(port => assert.rejects(
        manager.ensure({ port, baudrate: 115200 }), failingWith('timeout'),
    )))
    await delay(80)
    assert.equal(started, 0)
})

test('later lookup completion cannot take precedence over an earlier request for the same device', async () => {
    const opens = []
    const failure = new Error('first open failed')
    const manager = new SessionManager(
        async path => {
            opens.push(path)
            await delay(20)
            throw failure
        },
        3000,
        async path => {
            if (path === '/first') await delay(15)
            return { path, identity: 1n }
        },
    )
    const requests = ['/first', '/alias'].map(port => manager.ensure({ port, baudrate: 115200 }))
    for (const outcome of await Promise.allSettled(requests)) {
        assert.equal(outcome.reason, failure)
    }
    assert.deepEqual(opens, ['/first'])
})

const { identifyDevice, serialConfig } = require('../../../dist/coport-m1/compiled/sessionManager.js')
const { SerialSettingsStore } = require('../../../dist/coport-m1/compiled/serialSettingsStore.js')
const { serialFailure, listSerialPorts } = require('../../../dist/coport-m1/compiled/serialDevice.js')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

test('Darwin identification prefers callout before resolving a missing tty', async () => {
    const lookups = []
    const device = await identifyDevice('/dev/tty.fixture', async port => {
        lookups.push(port)
        if (port === '/dev/cu.fixture') return '/dev/null'
        throw Object.assign(new Error(), { code: 'ENOENT' })
    })
    assert.equal(device.path, '/dev/null')
    assert.deepEqual(lookups, ['/dev/cu.fixture'])
    await assert.rejects(identifyDevice('/dev/cu.coport-never-present'), failingWith('device_not_found'))
    for (const code of ['ENOENT', 'ENOTDIR', 'ENXIO', 'ENODEV']) {
        assert.equal(serialFailure({ errno: os.constants.errno[code] }).code, 'device_not_found')
    }
})

test('concurrent Darwin scans share one list, preserve metadata and supplement devfs', async t => {
    const compiled = require('node:module').createRequire(require.resolve('../../../dist/coport-m1/compiled/serialDevice.js'))
    const binding = compiled('serialport').SerialPort.binding
    const list = t.mock.method(binding, 'list', async () => [{ path: '/dev/tty.fixture', vendorId: '1234' }])
    const promises = require('node:fs/promises')
    t.mock.method(promises, 'access', async port => assert.equal(port, '/dev/cu.fixture'))
    t.mock.method(promises, 'readdir', async () => ['cu.fixture', 'cu.extra', 'tty.extra'])
    const [a, b] = await Promise.all([listSerialPorts(), listSerialPorts()])
    assert.equal(a, b)
    assert.equal(list.mock.callCount(), 1)
    assert.deepEqual(a, [
        { path: '/dev/cu.fixture', canonicalPath: '/dev/cu.fixture', vendorId: '1234' },
        { path: '/dev/cu.extra', canonicalPath: '/dev/cu.extra' },
    ])
})

test('refresh after a caller timeout joins the still-running physical scan', async t => {
    const compiled = require('node:module').createRequire(require.resolve('../../../dist/coport-m1/compiled/serialDevice.js'))
    const binding = compiled('serialport').SerialPort.binding
    const scan = Promise.withResolvers()
    const list = t.mock.method(binding, 'list', () => scan.promise)
    await assert.rejects(listSerialPorts(10), failingWith('timeout'))
    const refresh = listSerialPorts()
    assert.equal(list.mock.callCount(), 1)
    scan.resolve([])
    assert.ok(Array.isArray(await refresh))
    await listSerialPorts()
    assert.equal(list.mock.callCount(), 2)
})

const config = { port: '/dev/cu.first', baudrate: 115200 }
function devices (beforeOpen = async () => {}) {
    const closed = []
    const manager = new SessionManager(async port => {
        await beforeOpen(port)
        return {
            queuedReadBytes: () => 0, onReady () {}, watch () {},
            write: () => -1, setBaudRate: async () => {},
            close: async () => { closed.push(port) },
        }
    }, 3000, async port => ({ path: port, identity: port === config.port ? 1n : 2n }))
    return { manager, closed }
}

test('UI and MCP holders release only their own reference and disconnect forces close', async () => {
    const { manager, closed } = devices()
    const join = kind => {
        const holder = { kind, token: Symbol() }
        return manager.ensure(config, true, undefined, undefined, holder).then(({ session }) => ({
            session, release: () => manager.release(session.generation, holder.token),
        }))
    }
    await (await join('ui')).release()
    const [ui, m1, m2] = await Promise.all(['ui', 'mcp', 'mcp'].map(join))
    assert.equal(manager.listSessions()[0].mcpRefs, 2)
    await ui.release()
    await m1.release()
    assert.equal(manager.listSessions()[0].uiAttached, false)
    assert.equal(closed.length, 1)
    await m2.release()
    assert.equal(closed.length, 2)
    const next = await join('ui')
    await join('mcp')
    await manager.disconnect(next.session.generation)
    await next.release()
    assert.equal(closed.length, 3)
    assert.deepEqual(manager.listSessions(), [])
})

test('baud changes block human, MCP and urgent writes through native completion', async () => {
    let writable, watchingWrites
    let nativeUpdate
    const writes = []
    const manager = new SessionManager(async () => ({
        queuedReadBytes: () => 0,
        onReady: (_, onWritable) => { writable = onWritable },
        watch: (_, write) => { watchingWrites = write },
        write: (data, offset) => { writes.push(data.subarray(offset).toString()); return data.length - offset },
        setBaudRate: () => { nativeUpdate = Promise.withResolvers(); return nativeUpdate.promise },
        close: async () => {},
    }), 3000, async path => ({ path, identity: 1n }))
    const client = new McpConnection(manager)
    try {
        const result = await client.call('open_serial', { path: config.port })
        const session = manager.get(result.session_id.toLowerCase())
        const owner = Symbol()
        session.hub.acquireLease(owner)
        await assert.rejects(session.changeBaudRate(38400), failingWith('busy'))
        assert.equal(session.hub.writesPaused, false)
        assert.equal(nativeUpdate, undefined)
        session.hub.releaseLease(owner, { promptRestored: true })
        session.hub.enqueue(bytes('queued\r'), 'human')
        const blocked = session.changeBaudRate(38400)
        assert.equal(watchingWrites, false)
        writable() // A previously armed writable callback can arrive after the gate closes.
        assert.deepEqual(writes, [])
        await assert.rejects(blocked, failingWith('busy'))
        assert.equal(watchingWrites, true)
        writable()
        assert.deepEqual(writes.splice(0), ['queued\r'])

        for (const fail of [false, true]) {
            const changing = session.changeBaudRate(fail ? 19200 : 57600)
            await Promise.resolve()
            const pending = nativeUpdate
            assert.ok(pending)
            assert.throws(() => session.hub.acquireLease(owner), failingWith('busy'))
            assert.throws(() => session.hub.enqueue(bytes('human'), 'human'), failingWith('busy'))
            const { error } = await client.call('write_serial', { data: 'mcp' })
            assert.equal(error.code, 'busy')
            assert.equal(error.retryable, true)
            assert.throws(() => session.hub.enqueueUrgent(bytes('\x03')), failingWith('busy'))
            session.queueReply(bytes('reply'))
            writable()
            assert.equal(watchingWrites, false)
            assert.deepEqual(writes, [])
            if (fail) {
                pending.reject(new Error('rate rejected'))
                await assert.rejects(changing, failingWith('invalid_argument'))
            } else {
                pending.resolve()
                assert.equal((await changing).baudrate, 57600)
            }
            nativeUpdate = undefined
            assert.equal(watchingWrites, true)
            writable()
            assert.deepEqual(writes.splice(0), ['reply'])
        }
        assert.equal(session.hub.enqueue(bytes('ok\r'), 'human'), 3)
        writable()
        assert.deepEqual(writes, ['ok\r'])
    } finally {
        nativeUpdate?.resolve()
        client.close()
        await manager.shutdown()
    }
})

test('replacement guards both revision and generation inside the device queue', async () => {
    const { manager, closed } = devices()
    const holder = { kind: 'mcp', token: Symbol() }
    const { session } = await manager.ensure(config, true, undefined, undefined, holder)
    const other = { ...config, baudrate: 9600 }
    const ensure = replace => manager.ensure(other, true, undefined, undefined, holder, replace)
    const revision = { generation: session.generation, configRevision: 1 }
    await assert.rejects(ensure(), error => {
        assert.deepEqual(error.conflict, { ...revision, uiAttached: false, mcpRefs: 1 })
        assert.equal(error.active.baudrate, 115200)
        return error.code === 'config_conflict'
    })
    await session.changeBaudRate(19200)
    await assert.rejects(ensure(revision), error => error.code === 'config_conflict' && error.conflict.configRevision === 2)
    session.hub.enqueue(bytes('x'), 'human')
    await assert.rejects(session.changeBaudRate(38400), failingWith('busy'))
    assert.equal(closed.length, 0)
    const replace = { ...revision, configRevision: 2 }
    const [first, stale] = await Promise.allSettled([ensure(replace), ensure(replace)])
    assert.equal(first.value.session.configRevision, 1)
    assert.equal(stale.reason.conflict.generation, first.value.session.generation)
    assert.equal(closed.length, 1)
    await manager.shutdown()
})

test('serial settings replace complete files atomically, normalize aliases, recover and evict LRU', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coport-prefs-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'prefs.json')
    fs.writeFileSync(file, 'broken')
    const store = new SerialSettingsStore(file)
    const warn = t.mock.method(console, 'warn', () => {})
    assert.deepEqual((await store.get()).entries, {})
    assert.equal(warn.mock.callCount(), 1)
    const save = (name, rate = 9600) => store.save(serialConfig({ port: '/dev/tty.' + name, baudrate: rate }))
    assert.equal(await save('0'), true)
    const original = fs.openSync(file, 'r')
    try {
        await Promise.all(Array.from({ length: 99 }, (_, i) => save(String(i + 1))))
        await save('0', 115200)
        await save('100')
        assert.equal(JSON.parse(fs.readFileSync(original)).entries['/dev/cu.0'].baudrate, 9600)
    } finally {
        fs.closeSync(original)
    }
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(dir), ['prefs.json'])
    const reopened = new SerialSettingsStore(file)
    const { entries } = await reopened.get()
    assert.equal(Object.keys(entries).length, 100)
    assert.equal(entries['/dev/cu.1'], undefined)
    assert.equal((await reopened.get('/dev/tty.0')).prefs.baudrate, 115200)
    assert.equal(JSON.parse(fs.readFileSync(file)).version, 1)
})

test('IPC detach and destroyed renderer reclaim a late open, completed views release by ID', async t => {
    const { EventEmitter } = require('node:events')
    const handlers = new Map()
    const ipcMain = new EventEmitter()
    ipcMain.handle = (name, handler) => handlers.set(name, handler)
    const sender = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send () {} })
    const window = { id: 1, isDestroyed: () => false }
    const Module = require('node:module')
    const load = Module._load
    t.mock.method(Module, '_load', function (id, ...args) {
        if (id === 'electron') return { ipcMain, BrowserWindow: { fromWebContents: () => window } }
        return load.call(this, id, ...args)
    })
    const { installSerialIpc } = require('../../../dist/coport-m1/compiled/serialIpc.js')
    let opening, finish
    const { manager, closed } = devices(async () => {
        opening()
        await new Promise(resolve => { finish = resolve })
    })
    const saves = []
    installSerialIpc(manager, { save: async prefs => { saves.push(prefs); return true } })
    const invoke = (name, args) => handlers.get('coport-serial:' + name)({ sender, senderFrame: sender.mainFrame }, args)
    for (const action of ['detach', 'destroyed', 'attach']) {
        const started = new Promise(resolve => { opening = resolve })
        const ensured = invoke('ensure', { config, reveal: true, windowId: 1, cols: 80, rows: 24, viewId: action })
        await started
        if (action === 'detach') await invoke('detach', { viewId: action })
        if (action === 'destroyed') sender.emit('destroyed')
        finish()
        const response = await ensured
        if (action === 'attach') {
            assert.equal(response.result.configRevision, 1)
            const changed = await invoke('update-baudrate', { generation: response.result.generation, baudrate: 57600 })
            assert.deepEqual(changed.result, { baudrate: 57600, configRevision: 2, persisted: true })
            await invoke('detach', { viewId: action })
        } else {
            assert.equal(response.error.code, 'channel_lost')
        }
        assert.deepEqual(manager.listSessions(), [])
    }
    assert.deepEqual(saves.map(prefs => prefs.baudrate), [115200, 57600])
    assert.equal(closed.length, 3)
})

test('MCP rebind keeps previous on failure, releases on success, EOF and late completion', async () => {
    let started, finish
    const { manager, closed } = devices(async port => {
        if (port === '/denied') throw serialFailure({ code: 'EPERM' })
        if (port === '/missing') throw serialFailure({ code: 'ENXIO' })
        if (port === '/late') {
            started()
            await new Promise(resolve => { finish = resolve })
        }
    })
    const client = new McpConnection(manager)
    const open = path => client.call('open_serial', { path })
    const first = await open(config.port)
    assert.equal((await open('/missing')).error.code, 'invalid_argument')
    assert.equal((await open('/denied')).error.code, 'port_busy')
    assert.equal(manager.listSessions()[0].generation.toUpperCase(), first.session_id)
    await open('/second')
    assert.deepEqual(closed, [config.port])
    client.close()
    await delay(0)
    assert.deepEqual(closed, [config.port, '/second'])
    const late = new McpConnection(manager)
    const opening = new Promise(resolve => { started = resolve })
    const pending = late.call('open_serial', { path: '/late' })
    await opening
    late.close()
    finish()
    assert.equal((await pending).error.code, 'channel_lost')
    assert.deepEqual(closed, [config.port, '/second', '/late'])
})

test('native PTY locking preserves termios and live speed changes respect queued data', () => {
    const { execFileSync } = require('node:child_process')
    const driver = async () => {
        const assert = require('node:assert/strict')
        const fs = require('node:fs')
        const { errno } = require('node:os').constants
        const [addon, path, mode, master] = process.argv.slice(1)
        const native = require(addon)
        const options = { path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none',
            rtscts: false, xon: false, xoff: false, xany: false }
        if (mode === 'locked') {
            await assert.rejects(native.openSerialPort(options), error => error.stage === 'lock' &&
                error.syscall === 'flock' && error.errno === errno.EWOULDBLOCK)
            return
        }
        const fd = await native.openSerialPort(options)
        try {
            for (const invalid of [0, -1, 1.5, NaN, Infinity, 0x100000000]) {
                await assert.rejects(native.setBaudRate(fd, invalid), error => error.stage === 'validate' && error.errno === errno.EINVAL)
            }
            fs.writeSync(Number(master), Buffer.from('X'))
            await native.setBaudRate(fd, 57600)
            const byte = Buffer.alloc(1)
            assert.equal(fs.readSync(fd, byte), 1)
            assert.equal(byte.toString(), 'X')
            const probe = require(require('node:path').join(require('node:path').dirname(addon), 'serial-speed-probe.node'))
            for (const rate of [12345, 460800, 921600, 1500000, 0xffffffff]) {
                await assert.rejects(native.setBaudRate(fd, rate), error => error.stage === 'set_speed' &&
                    error.syscall === 'IOSSIOSPEED' && error.errno === errno.ENOTTY)
                process.env.COPORT_FIXTURE_SPEED = String(rate)
                await probe.setBaudRate(fd, rate)
            }
            const block = Buffer.alloc(8192, 'x')
            assert.ok(fs.writeSync(fd, block) > 0)
            await assert.rejects(native.setBaudRate(fd, 9600), error => error.stage === 'tiocoutq' &&
                error.syscall === 'TIOCOUTQ' && error.errno === errno.EBUSY)
        } finally {
            fs.closeSync(fd)
        }
    }
    const addon = require.resolve('../../../dist/coport-m1/compiled/coport-queued-read.node')
    execFileSync('python3', ['-c', `
import fcntl, os, pty, subprocess, sys, termios
node, addon, script = sys.argv[1:]
master, slave = pty.openpty()
port = os.ttyname(slave)
def run(mode):
    subprocess.run([node, '-e', script, addon, port, mode, str(master)], pass_fds=(master,), check=True, timeout=10)
fcntl.flock(slave, fcntl.LOCK_EX)
before = termios.tcgetattr(slave)
run('locked')
assert termios.tcgetattr(slave) == before
fcntl.flock(slave, fcntl.LOCK_UN)
run('unlocked')
assert termios.tcgetattr(slave)[4:6] == [termios.B57600, termios.B57600]
`, process.execPath, addon, '(' + driver.toString() + ')().catch(e => { console.error(e); process.exitCode = 1 })'])
})

test('MCP preserves the 16-active-device wire response and reuse at capacity', async t => {
    const manager = new SessionManager(async () => ({
        queuedReadBytes: () => 0, watch () {}, onReady () {}, close: async () => {},
    }), 3000, async path => ({ path, identity: BigInt(path.split('/').at(-1)) }))
    t.after(() => manager.shutdown())
    const clients = Array.from({ length: 16 }, () => new McpConnection(manager))
    for (const [i, client] of clients.entries()) {
        assert.equal((await client.call('open_serial', { path: '/test/' + i })).reused, false)
    }
    const limit = await clients[0].call('open_serial', { path: '/test/16' })
    assert.deepEqual(limit, { error: { code: 'queue_full', message: 'Shared serial queue is full', retryable: true } })
    assert.equal((await clients[0].call('open_serial', { path: '/test/0' })).reused, true)
    clients.forEach(client => client.close())
    assert.deepEqual(manager.listSessions(), [])
})

test('lease owns the wire and replays at most 4096 human bytes in order', () => {
    const { hub, drain, enqueue } = setup()
    const owner = Symbol()
    hub.acquireLease(owner)
    assert.equal(enqueue('reply', 'terminal'), 0)
    assert.throws(() => enqueue('mcp', Symbol()), failingWith('busy'))
    assert.throws(() => hub.enqueueUrgent(bytes('\x03')), failingWith('busy'))
    enqueue('x'.repeat(4095), 'human')
    enqueue('\r', 'human')
    assert.throws(() => enqueue('!', 'human'), failingWith('busy'))
    hub.leaseWrite(owner, bytes('wire'))
    assert.equal(drain().toString(), 'wire')
    assert.equal(hub.writeSeq, 1)
    hub.releaseLease(owner, { promptRestored: true })
    assert.equal(drain().toString(), 'x'.repeat(4095) + '\r')
    assert.equal(hub.writeSeq, 3)
})
