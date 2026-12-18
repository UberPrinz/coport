// Exercise the production renderer and main process over an isolated serial connection.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { parseArgs } from 'node:util'
import { evaluate, renderer, waitFor } from './renderer.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    scenario: { type: 'string', default: 'browse' }, device: { type: 'string' },
    baud: { type: 'string', default: '115200' }, rate: { type: 'string', default: '0' },
} })
assert.equal(positionals.length, 1, 'Supply a packaged Coport.app')
const baud = Number(values.baud)
const rate = Number(values.rate)
assert.ok(Number.isSafeInteger(baud) && baud > 0, 'Expected a positive baud rate')
assert.ok(Number.isSafeInteger(rate) && rate >= 0, 'Expected a nonnegative byte rate')
const bundle = resolve(positionals[0])
const run = await realpath(await mkdtemp('/tmp/cpfb-l3-'))
const base = values.device ? '/tmp/' + basename(run) : join(run, 'fixtures')
const profile = join(run, 'profile')
const endpoint = join(run, 'mcp.sock')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
let device = values.device
let board, lines, app, page, initialStty
let initialPrompt
let ownsRemote = false
const events = []
const js = (expr, timeout = 30000) => evaluate(page, expr, timeout)
const control = async (op, args = {}) => {
    board.stdin.write(JSON.stringify({ op, ...args }) + '\n')
    return JSON.parse((await lines.next()).value)
}
const ipc = (op, args = {}) => js(`request(${JSON.stringify(op)}, ${JSON.stringify(args)})`, 120000)
const nav = path => js(`panel().navigate(${JSON.stringify(path)})`, 60000)
const click = id => js(`document.querySelector('[data-testid="${id}"]').click()`)
const state = () => js('({ path: panel()?.path, names: panel()?.fileList?.map(x => x.name), error: panel()?.loadError })')

async function launch (mask = '') {
    await mkdir(profile, { recursive: true })
    const portFile = join(profile, 'DevToolsActivePort')
    await rm(portFile, { force: true })
    await writeFile(join(profile, 'config.yaml'), JSON.stringify({
        enableAnalytics: false, enableAutomaticUpdates: false, recoverTabs: false,
        hacks: { disableGPU: true }, profiles: [{ name: 'FS fixture', type: 'serial', options: { port: device, baudrate: baud } }],
    }))
    const env = { ...process.env, COPORT_TEST_HEADLESS: process.env.COPORT_TEST_HEADLESS ?? '1', COPORT_TEST_SOCKET: endpoint, COPORT_TEST_ADB: join(run, 'absent-adb'), TABBY_PLUGINS: '', COPORT_SERIAL_FS_DISABLE_TOOLS: mask }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.TABBY_DEV
    delete env.COPORT_TEST_AUTOSTART_APP
    app = spawn(join(bundle, 'Contents/MacOS/Coport'), ['--user-data-dir=' + profile, '--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    let pending = ''
    app.stdout.on('data', bytes => {
        process.stdout.write(bytes)
        pending += bytes.toString()
        const frames = /\[coport-serial-fs\] \{([\s\S]*?)\n\}/g
        for (const match of pending.matchAll(frames)) {
            const fields = Object.fromEntries(Array.from(match[1].matchAll(/(\w+): (?:'([^']*)'|(\d+))/g),
                field => [field[1], field[2] ?? Number(field[3])]))
            events.push(fields)
        }
        const last = pending.lastIndexOf('\n}')
        if (last >= 0) pending = pending.slice(last + 2)
        if (pending.length > 65536) pending = pending.slice(-65536)
    })
    const port = await waitFor(async () => Number((await readFile(portFile, 'utf8')).split('\n')[0]))
    page = await waitFor(async () => {
        const target = await renderer(port)
        return target && await evaluate(target, "require('electron').ipcRenderer.listenerCount('cli') > 0") && target
    })
    await js(`(() => {
        const ipc = require('electron').ipcRenderer
        window.comp = sel => {
            const el = document.querySelector(sel)
            if (!el) return
            const { lView, nodeIndex } = require('@angular/core').ɵgetLContext(el)
            const n = lView[1].data[nodeIndex]
            return lView[n.directiveStart + n.componentOffset]
        }
        window.tab = () => comp('serial-tab')
        window.panel = () => comp('serial-tab sftp-panel')
        window.request = async (op, args) => {
            const reply = await ipc.invoke('coport-serial-fs:' + op, { generation: tab().session.generationId, ...args })
            if (!reply.ok) throw Error(JSON.stringify(reply.error))
            return reply.result
        }
        ipc.emit('cli', null, { _: ['profile'], profileName: 'FS fixture' }, '/', false)
    })()`)
    await waitFor(() => js("!!document.querySelector('[data-testid=serial-files-toggle]')"))
}

async function browse () {
    if (board) {
        await sleep(5000)
        const initial = await control('status')
        assert.equal(initial.writes, 0, JSON.stringify(initial))
        await control('emit', { text: '\r\n# ' })
    }
    await click('serial-files-toggle')
    await waitFor(async () => (await state()).names, 20000).catch(async error => { throw Error(JSON.stringify(await state()), { cause: error }) })
    if (!board) return
    await nav(base)
    assert.deepEqual((await state()).names, ['nested'])
    await js(`(() => {
        const el = document.querySelector('sftp-panel')
        el.focus()
        el.dispatchEvent(new KeyboardEvent('keydown', { key:'n', bubbles:true }))
        panel().cdr.detectChanges()
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true }))
    })()`)
    await waitFor(async () => (await state()).path === base + '/nested')
    await click('path-edit-spacer')
    assert.equal(await js("!!document.querySelector('[data-testid=path-input]')"), true)
}

async function upload (path, bytes) {
    const { id } = await ipc('push', { path, size: bytes.length })
    try {
        for (let i = 0; i < bytes.length; i += 65536) {
            const encoded = bytes.subarray(i, i + 65536).toString('base64')
            await js(`request('write', { id: ${JSON.stringify(id)}, bytes: Buffer.from('${encoded}', 'base64') })`, 90000)
        }
        await ipc('finish', { id })
    } finally { await ipc('close', { id }) }
}
async function download (path, size) {
    const result = await ipc('pull', { path, size })
    const chunks = []
    try {
        for (;;) {
            const data = await js(`request('read', {id:${JSON.stringify(result.id)}}).then(x => Buffer.from(x).toString('base64'))`, 90000)
            if (!data) break
            chunks.push(Buffer.from(data, 'base64'))
        }
    } finally { await ipc('close', { id: result.id }) }
    return Buffer.concat(chunks)
}
async function transfer () {
    const dir = join(base, 'test-transfer')
    await ipc('mkdir', { path: dir })
    for (const size of [0, 1, 262144]) {
        const bytes = randomBytes(size)
        const path = join(dir, 'payload')
        await upload(path, bytes)
        if (board) assert.equal(hash(await readFile(path)), hash(bytes))
        else assert.equal((await shell('sha256sum < ' + path)).text.split(/\s+/)[0], hash(bytes))
        assert.equal(hash(await download(path, size)), hash(bytes))
    }
    await ipc('unlink', { path: join(dir, 'payload') })
    const local = await mkdtemp(join(run, 'folder-'))
    const source = join(local, 'tree')
    const destination = join(local, 'received')
    const leaf = randomBytes(1537)
    await mkdir(join(source, 'inner'), { recursive: true })
    await mkdir(destination)
    await writeFile(join(source, 'inner', 'leaf'), leaf)
    await nav(dir)
    await js(`(async () => {
        const p = panel()
        await p.uploadOneFolder(await p.platform.startUploadDirectory([${JSON.stringify(source)}]))
        const folder = p.fileList.find(x => x.name === 'tree')
        if (!folder?.isDirectory) throw Error('Uploaded folder missing')
        const picker = p.platform.pickDirectory
        p.platform.pickDirectory = async () => ${JSON.stringify(destination)}
        try { await p.downloadFolder(folder) } finally { p.platform.pickDirectory = picker }
    })()`, 60000)
    assert.equal(hash(await readFile(join(destination, 'tree/inner/leaf'))), hash(leaf))
    await ipc('unlink', { path: join(dir, 'tree/inner/leaf') })
    await ipc('rmdir', { path: join(dir, 'tree/inner') })
    await ipc('rmdir', { path: join(dir, 'tree') })
    await nav(base)
    await ipc('rmdir', { path: dir })
}
async function batch () {
    assert.ok(board, 'batch scenario runs against the simulated serial board')
    const dir = join(base, 'batch-serial')
    await mkdir(join(dir, 'folder'), { recursive: true })
    await mkdir(join(dir, 'target-dir'), { recursive: true })
    await writeFile(join(dir, 'f1.log'), 'serial-one\n')
    await writeFile(join(dir, 'f2.log'), 'serial-two\n')
    await writeFile(join(dir, 'folder', 'inner.txt'), 'serial-inner\n')
    await writeFile(join(dir, 'target-dir', 'survive.txt'), 'must-survive\n')
    await symlink(join(dir, 'target-dir'), join(dir, 'link-dir'))

    const dest = await mkdtemp(join(run, 'serial-batch-dest-'))
    await writeFile(join(dest, 'f1.log'), 'LOCAL-EXISTING\n')

    await nav(dir)
    const outcome = await js(`(async () => {
        const p = panel()
        const appRoot = comp('app-root')
        const check = name => {
            const idx = p.filteredFileList.findIndex(x => x.name === name)
            p.onCheckboxClick(p.filteredFileList[idx], idx, new MouseEvent('click', { bubbles: true, cancelable: true }))
        }
        check('f1.log')
        check('f2.log')
        check('folder')
        check('link-dir')

        // Filter prunes hidden item link-dir
        p.showFilter = true
        p.onFilterTextChange('f')
        const afterFilter = p.getSelectedItems().map(x => x.name)
        p.clearFilter()
        check('link-dir')

        // Strictly serial batch download into pre-seeded dest
        const origPick = p.platform.pickDirectory
        p.platform.pickDirectory = async () => ${JSON.stringify(dest)}
        const transfersBefore = appRoot.activeTransfers.length
        try {
            await p.downloadSelectedItems()
        } finally {
            p.platform.pickDirectory = origPick
        }
        const transfersAdded = appRoot.activeTransfers.length - transfersBefore

        // Batch delete with single confirm (default Cancel=1 -> confirm Delete=0)
        const origBox = p.platform.showMessageBox
        const dialogs = []
        p.platform.showMessageBox = async opts => {
            dialogs.push(opts)
            return { response: 0 }
        }
        try {
            await p.deleteSelectedItems()
        } finally {
            p.platform.showMessageBox = origBox
        }
        const remaining = p.fileList.map(x => x.name).sort()
        const selectedAfter = p.getSelectedCount()
        return { afterFilter, transfersAdded, dialogs, remaining, selectedAfter }
    })()`, 90000)

    assert.deepEqual(outcome.afterFilter, ['folder', 'f1.log', 'f2.log'])
    assert.equal(outcome.transfersAdded, 1)
    assert.equal(await readFile(join(dest, 'f1.log'), 'utf8'), 'LOCAL-EXISTING\n')
    assert.equal(await readFile(join(dest, 'f1 (1).log'), 'utf8'), 'serial-one\n')
    assert.equal(await readFile(join(dest, 'f2.log'), 'utf8'), 'serial-two\n')
    assert.equal(await readFile(join(dest, 'folder', 'inner.txt'), 'utf8'), 'serial-inner\n')
    assert.equal(await readFile(join(dest, 'link-dir', 'survive.txt'), 'utf8'), 'must-survive\n')
    assert.equal(outcome.dialogs.length, 1)
    assert.equal(outcome.dialogs[0].defaultId, 1)
    assert.equal(outcome.dialogs[0].cancelId, 1)
    assert.match(outcome.dialogs[0].detail ?? '', /without sending Ctrl-C/)
    assert.deepEqual(outcome.remaining, ['target-dir'])
    assert.equal(outcome.selectedAfter, 0)
    assert.equal(await readFile(join(dir, 'target-dir', 'survive.txt'), 'utf8'), 'must-survive\n')

    // Unified > 5 MiB pre-confirm on Serial: decline -> 0 pull IPC & 0 pickDirectory calls
    await writeFile(join(dir, 'big1.bin'), Buffer.alloc(3 * 1024 * 1024))
    await writeFile(join(dir, 'big2.bin'), Buffer.alloc(3 * 1024 * 1024))
    await nav(dir)
    const largeDeclined = await js(`(async () => {
        const p = panel()
        const ipc = require('electron').ipcRenderer
        const origInvoke = ipc.invoke
        let pulls = 0
        ipc.invoke = function (ch, ...args) {
            if (ch === 'coport-serial-fs:pull') pulls++
            return origInvoke.call(this, ch, ...args)
        }
        const origPick = p.platform.pickDirectory
        let picks = 0
        p.platform.pickDirectory = async () => { picks++; return ${JSON.stringify(dest)} }
        const origBox = p.platform.showMessageBox
        const prompts = []
        p.platform.showMessageBox = async opts => { prompts.push(opts); return { response: 1 } }
        try {
            const check = name => {
                const idx = p.filteredFileList.findIndex(x => x.name === name)
                p.onCheckboxClick(p.filteredFileList[idx], idx, new MouseEvent('click', { bubbles: true, cancelable: true }))
            }
            check('big1.bin')
            check('big2.bin')
            await p.downloadSelectedItems()
            return { pulls, picks, prompts }
        } finally {
            ipc.invoke = origInvoke
            p.platform.pickDirectory = origPick
            p.platform.showMessageBox = origBox
        }
    })()`, 30000)
    assert.equal(largeDeclined.prompts.length, 1)
    assert.match(largeDeclined.prompts[0].message, /Download 2 items \(6\.00 MiB\) over serial\?/)
    assert.equal(largeDeclined.picks, 0)
    assert.equal(largeDeclined.pulls, 0)

    await nav(base)
    await rm(dir, { recursive: true, force: true })
    await rm(dest, { recursive: true, force: true })
}
async function filter () {
    const dir = join(base, 'bulk')
    await mkdir(dir)
    for (let i = 0; i < 1000; i++) await writeFile(join(dir, 'entry-' + i), '')
    await nav(dir)
    assert.equal((await state()).names.length, 1000)
    const stats = await js(`(() => {
        const p = panel(), ipc = require('electron').ipcRenderer, original = ipc.invoke
        let lists = 0
        ipc.invoke = function (channel, ...args) {
            if (channel === 'coport-serial-fs:list') lists++
            return original.call(this, channel, ...args)
        }
        try {
            p.openFilter()
            const start = performance.now()
            p.onFilterTextChange('entry-998')
            p.cdr.detectChanges()
            return { ms: performance.now()-start, lists, count: p.filteredEntries.length }
        } finally { ipc.invoke = original }
    })()`)
    console.log(JSON.stringify({ filter: stats }))
    assert.equal(stats.count, 1)
    assert.equal(stats.lists, 0)
    assert.ok(stats.ms <= 16)
}
function logSample (size) {
    const levels = ['INFO', 'WARN', 'DEBUG']
    let text = ''
    for (let seq = 0; text.length < size; seq++) {
        const trace = hash(String(seq)).slice(0, 24)
        text += `seq=${seq} level=${levels[seq % levels.length]} service=serial event=transfer status=ready trace=${trace}\n`
    }
    return Buffer.from(text.slice(0, size))
}

const kibPerSecond = (bytes, durationMs) => bytes / 1024 / (durationMs / 1000)

async function bench () {
    const path = join(base, 'bench')
    const bytes = randomBytes(262144)
    const start = performance.now()
    await upload(path, bytes)
    const middle = performance.now()
    const received = await download(path, bytes.length)
    const end = performance.now()
    assert.equal(hash(received), hash(bytes))
    const up = kibPerSecond(bytes.length, middle - start), down = kibPerSecond(bytes.length, end - middle)
    console.log(JSON.stringify({ baud, rate: Number(values.rate), bytes: bytes.length, uploadKiBps: up, downloadKiBps: down }))
    assert.ok(up >= (board ? 4.5 : 40))
    assert.ok(down >= (board ? 5 : 45))
    if (!board) {
        const text = logSample(bytes.length)
        const gzipRatio = text.length / gzipSync(text, { level: 1 }).length
        assert.ok(gzipRatio >= 3 && gzipRatio <= 5, String(gzipRatio))
        await upload(path, text)
        const t = performance.now()
        const downloaded = await download(path, text.length)
        const compressedKiBps = kibPerSecond(text.length, performance.now() - t)
        assert.equal(hash(downloaded), hash(text))
        console.log(JSON.stringify({ compressedKiBps, gzipRatio }))
        assert.ok(compressedKiBps >= 80)
        for (const [count, limit] of [[100, 500], [512, 2000]]) {
            const directory = join(base, 'items-' + count)
            const prep = await shell(`mkdir ${directory} && (cd ${directory}; i=0; while [ "$i" -lt ${count} ]; do : > "$i"; i=$((i+1)); done) && echo ready`)
            assert.equal(prep.text, 'ready')
            await ipc('open', { probe: true })
            const samplesMs = []
            for (let i = 0; i < 5; i++) {
                const before = performance.now()
                const entries = await ipc('list', { path: directory })
                samplesMs.push(performance.now() - before)
                assert.equal(entries.length, count)
            }
            const medianMs = [...samplesMs].sort((a, b) => a - b)[2]
            console.log(JSON.stringify({ entries: count, samplesMs, medianMs }))
            assert.ok(medianMs <= limit)
        }
    }
    await ipc('unlink', { path })
}

const load = createRequire(new URL('../../../app/package.json', import.meta.url))
const { Client } = load('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = load('@modelcontextprotocol/sdk/client/stdio.js')
let mcp
async function bindMcp () {
    mcp = new Client({ name: 'serial-file-browser', version: '1' })
    await mcp.connect(new StdioClientTransport({ command: join(bundle, 'Contents/MacOS/coport-mcp'), env: { COPORT_TEST_SOCKET: endpoint } }))
    assert.equal((await tool('open_serial', { path: device, baud })).reused, true)
}
async function tool (name, args = {}) {
    const result = (await mcp.callTool({ name, arguments: args })).structuredContent
    assert.ok(!result.error, JSON.stringify(result.error))
    return result
}
async function idle () {
    await waitFor(() => js("!tab().isFileLeaseBusy"), 15000)
}
async function visible () {
    return js(`(() => {
        const b=tab().frontend.xterm.buffer.active
        return Array.from({length:b.length}, (_,i)=>b.getLine(i)?.translateToString(true)).join('\\n')
    })()`)
}
async function sendInput (text) {
    await js(`tab().sendInput(${JSON.stringify(text)})`)
}
async function shell (command) {
    await idle()
    const tag = randomBytes(5).toString('hex')
    const finish = 'END' + tag
    await sendInput(` (printf '\\nSTART%s\\n' ${tag}; ${command}; printf '\\nEND%s\\n' ${tag})\r`)
    return waitFor(async () => {
        const txt = await visible()
        const match = txt.match(new RegExp('START' + tag + '\\n([\\s\\S]*?)\\n' + finish))
        return match && { text: match[1].trim() }
    })
}
async function environment () {
    // Capture $? before printf or any other shell command changes it.
    const snapshot = async () => {
        await idle()
        const tag = randomBytes(4).toString('hex')
        await sendInput(` (r=$?; printf '\\nSN%s\\n' ${tag}; echo "$r"; pwd; env | sort | md5sum; stty -g; printf '\\nEN%s\\n' ${tag}; exit "$r")\r`)
        return waitFor(async () => (await visible()).match(new RegExp('SN' + tag + '\\n([\\s\\S]+?)\\nEN' + tag))?.[1])
    }
    await idle()
    await sendInput(' (exit 42)\r')
    const before = await snapshot()
    assert.match(before, /^42\n/)
    await ipc('list', { path: base })
    assert.equal(await snapshot(), before)
    assert.equal((await shell('echo usable')).text, 'usable')
}
async function fallback () {
    const missing = join(base, 'missing', 'deep')
    await js(`panel().activeStore.recordVisit('serial:shared', ${JSON.stringify(missing)})`)
    await click('serial-files-toggle')
    await waitFor(() => js('!panel()'))
    await click('serial-files-toggle')
    await waitFor(async () => (await state()).path === base && await js("!!document.querySelector('[data-testid=fallback-banner]')"))
    const before = await state()
    await nav(missing)
    assert.deepEqual(await state(), before)
    assert.ok(await js("!!document.querySelector('[data-testid=error-banner]')"))
}
async function cancel () {
    const path = join(base, 'cancel')
    const seed = randomBytes(98304)
    const local = join(run, 'cancel-result')
    const previous = Buffer.from('existing download')
    await writeFile(local, previous)
    await upload(path, seed)
    const interrupts = board && (await control('status')).interrupts
    const id = (await ipc('push', { path, size: seed.length })).id
    await js(`request('write',{id:${JSON.stringify(id)},bytes:Buffer.alloc(4096,66)})`)
    if (board) assert.deepEqual(await readFile(path), seed)
    const writing = js(`request('write',{id:${JSON.stringify(id)},bytes:Buffer.alloc(65536,66)})`)
    const settled = writing.catch(error => assert.match(String(error), /cancel/))
    await sleep(50)
    const start = performance.now()
    await ipc('close', { id })
    await settled
    await idle()
    const uploadMs = performance.now() - start
    assert.ok(uploadMs <= 3000, 'Upload cancellation took ' + uploadMs)
    assert.equal(hash(await download(path, seed.length)), hash(seed))

    const downloadMs = await js(`(async () => {
        const p = panel(), transfer = await p.platform.startDownload('cancel', undefined,
            ${seed.length}, ${JSON.stringify(local)}, true)
        const write = transfer.write.bind(transfer)
        let cancelledAt
        transfer.write = async bytes => {
            await write(bytes)
            cancelledAt = performance.now()
            transfer.cancel()
        }
        try {
            await p.sftp.download(${JSON.stringify(path)}, transfer)
            throw Error('Download completed after cancellation')
        } catch (error) {
            if (!cancelledAt || !/cancel/i.test(error.message)) throw error
        } finally { await transfer.waitForClose() }
        return performance.now() - cancelledAt
    })()`, 30000)
    await idle()
    assert.ok(downloadMs <= 3000, 'Download cancellation took ' + downloadMs)
    assert.deepEqual(await readFile(local), previous)
    assert.ok(!(await readdir(run)).some(name => name.startsWith('.coport-download-')))
    if (board) assert.ok(!(await readdir(base)).some(name => name.startsWith('.coport-upload-')))
    else assert.equal((await shell('ls -A ' + base + " | grep '^\\.coport-upload-' | wc -l")).text, '0')
    if (board) assert.equal((await control('status')).interrupts, interrupts)
    console.log(JSON.stringify({ cancelUploadMs: uploadMs, cancelDownloadMs: downloadMs }))
    await ipc('unlink', { path })
    assert.equal((await shell('echo usable')).text, 'usable')
}
async function coexist () {
    await idle()
    const marker = 'CPFB-LOG-'
    await js(`(() => {
        window.displayChunks = []
        window.captureDisplay = (_, e) => displayChunks.push(Buffer.from(e.bytes))
        require('electron').ipcRenderer.on('coport-serial:output', captureDisplay)
    })()`)
    let count
    const tracking = join(base, 'logger')
    if (board) await control('noise', { on: true })
    else await shell(`(i=0; while :; do i=$((i+1)); printf 'CPFB-LOG-%06d\\n' "$i" > /dev/console; echo "$i" > ${tracking}.count; sleep .1; done) >/dev/null 2>&1 & echo $! > ${tracking}.pid`)
    try {
        await nav(base)
        const path = join(base, 'coexist')
        const bytes = randomBytes(8192)
        await upload(path, bytes)
        assert.equal(hash(await download(path, bytes.length)), hash(bytes))
        await ipc('unlink', { path })
        await idle()
    } finally {
        if (board) count = (await control('noise', { on: false })).seq
        else {
            const stopped = await shell(`p=$(cat ${tracking}.pid); kill "$p" && { i=0; while kill -0 "$p" 2>/dev/null && [ "$i" -lt 20 ]; do sleep .1; i=$((i+1)); done; }; if ! kill -0 "$p" 2>/dev/null; then rm -f ${tracking}.pid && cat ${tracking}.count; fi`)
            count = Number(stopped.text.trim().split(/\s+/).at(-1))
        }
    }
    assert.ok(count >= 2)
    const history = await tool('read_terminal', { max_lines: 2000 })
    const wire = await js(`(() => {
        require('electron').ipcRenderer.off('coport-serial:output', captureDisplay)
        return Buffer.concat(displayChunks).toString()
    })()`)
    for (const text of [wire, await visible(), JSON.stringify(history)]) {
        assert.doesNotMatch(text, /CoPoRt-FB[12]|@[a-f0-9]{4}@[L:]|6974;|while IFS= read -r X/)
        for (let i = 1; i <= count; i++) assert.ok(text.includes(marker + String(i).padStart(6, '0')), 'Missing log ' + i)
    }
    console.log(JSON.stringify({ coexistLogCount: count }))
}
async function fault () {
    const path = join(base, 'fault')
    const bytes = randomBytes(1024)
    await upload(path, bytes)
    await control('corrupt', { count: 1 })
    assert.equal(hash(await download(path, bytes.length)), hash(bytes))
    const target = join(run, 'fault-download')
    const original = Buffer.from('existing target')
    await writeFile(target, original)
    await control('corrupt', { count: 4 })
    const failingDownload = js(`(async () => {
        const p = panel()
        const t = await p.platform.startDownload('fault', undefined, ${bytes.length}, ${JSON.stringify(target)}, true)
        try { await p.sftp.download(${JSON.stringify(path)}, t) }
        finally { await t.waitForClose() }
    })()`)
    await assert.rejects(failingDownload, /chunk verification failed after retries/)
    assert.equal((await control('status')).remaining, 0)
    assert.ok(events.some(e => e.reason === 'chunk_retry_exhausted'))
    assert.deepEqual(await readFile(target), original)
    assert.ok(!(await readdir(run)).some(name => name.startsWith('.coport-download-')))
    const { id } = await ipc('pull', { path, size: bytes.length })
    try {
        await control('pause', { seconds: 31 })
        const started = performance.now()
        await assert.rejects(ipc('read', { id }), /stalled/)
        const elapsed = performance.now() - started
        assert.ok(elapsed >= 29500 && elapsed < 32000, 'Stall reported after ' + elapsed + ' ms')
        console.log(JSON.stringify({ stalledMs: elapsed }))
    } finally { await ipc('close', { id }) }
    assert.equal(hash(await readFile(path)), hash(bytes))
    assert.ok(!(await readdir(base)).some(n => n.startsWith('.coport-upload-')))
}

async function stopApp () {
    if (app && app.exitCode === null && app.signalCode === null) {
        const exit = once(app, 'exit')
        app.kill()
        if (!await Promise.race([exit.then(() => true), sleep(2000, false)])) {
            app.kill('SIGKILL')
            await exit
        }
    }
    await rm(join(profile, 'DevToolsActivePort'), { force: true })
}
async function probe () {
    await idle()
    const start = board && (await control('status')).writes
    const before = events.length
    await ipc('open', { probe: false })
    await waitFor(() => events.slice(before).some(e => e.op === 'acquire' && e.basis === 'passive' && e.probeBytes === 0))
    if (board) {
        const data = Buffer.from((await control('wire', { offset: start })).hex, 'hex')
        assert.equal(data[0], 32) // The first byte belongs to Stage 1.
    }
    await idle()
    await sendInput(" (read answer)\r")
    await sleep(200)
    if (board) await control('emit', { text: 'background log\r\n' })
    const offset = board && (await control('status')).writes
    await ipc('open', { probe: true })
    await waitFor(() => events.slice(before).some(e => e.op === 'acquire' && e.basis === 'probe' && e.probeBytes === 1))
    if (board) {
        const data = Buffer.from((await control('wire', { offset })).hex, 'hex')
        assert.equal(data.subarray(0, 2).toString(), '\r ')
        assert.equal(data.filter(byte => byte === 13).length, 1)
    }
    await idle()
}
async function busy () {
    const check = async reason => {
        await click('serial-files-toggle')
        await waitFor(() => js('!panel()'))
        await click('serial-files-toggle')
        await waitFor(() => js("!!document.querySelector('[data-testid=retry-button]')"))
        assert.match((await state()).error.message, reason)
    }
    const resume = async () => {
        await click('retry-button')
        await waitFor(async () => (await state()).names)
        await idle()
    }
    await idle()
    const before = board && await control('status')
    if (board) {
        await control('emit', { text: '\r\nlogin: ' })
        await check(/login required/)
        await control('emit', { text: '\r\n# ' })
        await resume()
        await control('emit', { text: '\x1b[?1049h' })
        await check(/fullscreen/)
        await control('emit', { text: '\x1b[?1049l\r\n# ' })
        await resume()
    }
    const partial = 'echo '
    await sendInput(partial)
    try { await check(/pending terminal input/) }
    finally { await sendInput('\x7f'.repeat(partial.length) + '\r') }
    await resume()
    // Opening Files allows 1.5 s idle plus 1.5 s after the probe.
    await sendInput('sleep 4\r')
    await check(/no shell prompt/)
    await waitFor(async () => /[#$]\s*$/.test((await tool('read_terminal')).current_line))
    await resume()
    await shell('echo ready')
    await waitFor(async () => {
        const current = (await tool('read_terminal')).current_line
        return /[#$]\s*$/.test(current) && (await tool('prepare_shell')).prepared
    })
    const ai = tool('exec', { command: 'sleep 2' })
    void ai.catch(() => {})
    await sleep(350)
    await check(/AI command/)
    await ai
    await resume()
    if (board) assert.equal((await control('status')).interrupts, before.interrupts)
}
async function deferred () {
    const path = join(base, 'deferred')
    if (!board) {
        const bytes = randomBytes(262144)
        const { id } = await ipc('push', { path, size: bytes.length })
        const command = 'echo CPFB_L3_DEF\r'
        const output = /^CPFB_L3_DEF$/m
        try {
            for (let offset = 0; offset < bytes.length; offset += 65536) {
                const encoded = bytes.subarray(offset, offset + 65536).toString('base64')
                await js(`request('write', { id: ${JSON.stringify(id)}, bytes: Buffer.from('${encoded}', 'base64') })`)
                if (offset === 0) {
                    await sendInput(command)
                    await waitFor(() => js(`tab().fileState?.deferredInputBytes === ${command.length}`))
                    assert.doesNotMatch(await visible(), output)
                }
            }
            await ipc('finish', { id })
        } finally { await ipc('close', { id }) }
        await idle()
        await waitFor(async () => output.test(await visible()))
        assert.equal((await shell('sha256sum < ' + path)).text.split(/\s+/)[0], hash(bytes))
        await ipc('unlink', { path })
        return
    }
    const { id } = await ipc('push', { path, size: 1 })
    try {
        await sendInput("printf 'ONE%s\\n' 101\r")
        await sendInput("printf 'TWO%s\\n' 202\r")
        await waitFor(() => js('tab().fileState?.deferredInputBytes > 0'))
        await sendInput('x'.repeat(4097))
        await waitFor(() => js("/busy|buffer|queue|deferred/i.test(document.querySelector('toast-container, .toast-container, .notyf, ngb-toast')?.innerText ?? '')"))
        assert.doesNotMatch(await visible(), /ONE101/)
    } finally { await ipc('close', { id }) }
    await waitFor(async () => /ONE101[\s\S]*TWO202/.test(await visible()))
}
async function reconnect () {
    await js(`(async () => { tab().profile.options.port = ${JSON.stringify(device)}; await tab().reconnect() })()`)
    await waitFor(() => js('!!tab()?.session?.open'))
    if (board) await control('emit', { text: '\r\n# ' })
    await waitFor(async () => (await state()).names || await js("!!document.querySelector('[data-testid=retry-button]')"))
    await js("document.querySelector('[data-testid=retry-button]')?.click()")
    await waitFor(async () => (await state()).names)
}
async function disconnect () {
    const gen = await js('tab().session.generationId.slice(0, 8)')
    await ipc('open', { probe: true })
    const start = performance.now()
    await control('disconnect')
    await waitFor(async () => /Serial connection closed/.test((await state()).error?.message), 1000)
    assert.ok(performance.now() - start <= 1000)
    assert.ok(await js("!!document.querySelector('[data-testid=retry-button]')"))
    await waitFor(async () => (await control('status')).restored, 14000)
    device = (await control('reconnect')).path
    await reconnect()
    const errors = () => events.filter(e => e.gen === gen && e.op === 'error').length
    const count = errors()
    await sleep(1200)
    assert.equal(errors(), count, 'Detached session continued scheduling work')

    await idle()
    await control('hold-bootstrap')
    const opening = assert.rejects(ipc('open', { probe: true }), /channel_lost/)
    // Observe the rejection immediately even if waiting for the fixture fails first.
    void opening.catch(() => {})
    await waitFor(async () => (await control('status')).bootstrapAck, 2000)
    assert.equal((await control('status')).restored, false)
    await control('disconnect')
    await opening
    await waitFor(async () => (await control('status')).restored, 14000)
    device = (await control('reconnect')).path
    await reconnect()
    console.log(JSON.stringify({ bootstrapDisconnect: 'after ACK', termiosRestored: true }))
}
async function degrade () {
    await idle()
    if (board) await control('remove', { tools: ['stat', 'gzip', 'rz'] })
    else await restartWithMask('stat,gzip,rz')
    try {
        if (board) await reconnect()
        const caps = (await ipc('open', { probe: true })).capabilities
        assert.ok(caps.list.startsWith('ls'))
        assert.equal(caps.down, 'b64')
        await transfer()
    } finally {
        if (board) {
            await control('restore', { tools: ['stat', 'gzip', 'rz'] })
            await reconnect()
        } else await restartWithMask('')
    }
}
async function restartWithMask (mask) {
    await idle()
    await mcp.close()
    await stopApp()
    await launch(mask)
    await bindMcp()
    await click('serial-files-toggle')
    await waitFor(async () => (await state()).names)
}
async function restart () {
    await nav(base)
    await click('favorite-toggle')
    await idle()
    await mcp.close()
    await stopApp()
    await control('disconnect')
    const previous = device
    device = (await control('reconnect')).path
    assert.notEqual(device, previous)
    await launch()
    await bindMcp()
    await control('emit', { text: '\r\n# ' })
    await click('serial-files-toggle')
    await waitFor(async () => (await state()).names)
    assert.equal((await state()).path, base)
    assert.ok(await js(`panel().favorites.includes(${JSON.stringify(base)}) && panel().recentPaths.includes(${JSON.stringify(base)})`))
}

try {
    if (!device) {
        await mkdir(join(base, 'nested'), { recursive: true })
        board = spawn('python3', ['-B', new URL('./shell_device.py', import.meta.url).pathname, run, '--rate', values.rate], { stdio: ['pipe', 'pipe', 'inherit'] })
        lines = createInterface({ input: board.stdout })[Symbol.asyncIterator]()
        device = JSON.parse((await lines.next()).value).path
    } else {
        assert.ok((await stat(device)).isCharacterDevice(), 'Board port must be online')
        const owner = spawnSync('/usr/sbin/lsof', [device], { encoding: 'utf8' })
        assert.ok(owner.status === 1 && !owner.stdout && !owner.stderr, 'Board port must be idle')
    }
    await launch()
    await bindMcp()
    if (values.device) {
        initialStty = (await shell('stty -g')).text
        initialPrompt = await waitFor(async () => {
            const line = (await tool('read_terminal')).current_line
            return /[#$]\s*$/.test(line) && line.trimEnd()
        })
        assert.equal((await shell('mkdir ' + base + ' && echo created')).text, 'created')
        ownsRemote = true
    }
    const scenarios = { browse, filter, transfer, batch, bench, coexist, fallback, cancel, fault, probe, busy, degrade, disconnect, restart, 'deferred-input': deferred, 'env-intact': environment }
    if (!values.scenario.split(',').includes('browse')) {
        if (board) await control('emit', { text: '\r\n# ' })
        await click('serial-files-toggle')
        await waitFor(async () => (await state()).names)
    }
    for (const name of values.scenario.split(',')) {
        const start = performance.now()
        assert.ok(scenarios[name], 'Unsupported scenario ' + name)
        await scenarios[name]()
        console.log(JSON.stringify({ scenario: name, elapsedMs: performance.now() - start, passed: true }))
    }
    await idle()
    const releases = events.filter(e => e.op === 'release')
    assert.ok(releases.length)
    assert.ok(releases.every(e => e.controlInterrupts === 0))
    console.log(JSON.stringify({ completedLeases: releases.length, controlInterrupts: 0 }))
} finally {
    try {
        if (ownsRemote) {
            // A failed renderer operation can leave the console logger running.
            await shell(`if test -s ${base}/logger.pid; then kill "$(cat ${base}/logger.pid)" 2>/dev/null; rm -f ${base}/logger.pid; fi`)
            assert.equal((await shell('rm -rf ' + base + ' && test ! -e ' + base + ' && echo clean')).text, 'clean')
            assert.equal((await shell('stty -g')).text, initialStty)
            await waitFor(async () => (await tool('read_terminal')).current_line.trimEnd() === initialPrompt)
            assert.equal((await shell('for d in /tmp/cpfb-l3-*; do test ! -e "$d" || echo "$d"; done')).text, '')
            console.log(JSON.stringify({ removedDirectory: base, boardTempTreeEmpty: true, sttyRestored: true, promptRestored: true }))
        }
    } finally {
        try {
            await mcp?.close()
        } finally {
            await stopApp()
            if (board) {
                board.stdin.end()
                if (board.exitCode === null && board.signalCode === null) await once(board, 'exit')
            }
            await rm(run, { recursive: true, force: true })
        }
    }
}
