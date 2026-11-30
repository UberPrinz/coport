import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { devtools, evaluate, renderer, waitFor } from './renderer.mjs'

assert.equal(process.platform, 'darwin')
assert.ok(process.argv[2], 'Usage: node local_folder_shell.mjs <Coport.app>')
const bundle = await realpath(resolve(process.argv[2]))
const binary = join(bundle, 'Contents/MacOS/Coport')
const requireApp = createRequire(new URL('../../../app/package.json', import.meta.url))
const { Client } = requireApp('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = requireApp('@modelcontextprotocol/sdk/client/stdio.js')
const exec = promisify(execFile)
const js = JSON.stringify
const run = await realpath(await mkdtemp('/tmp/cp-local-dir-'))
const profile = join(run, 'profile')
const downloads = join(run, 'Downloads')
const inaccessible = join(run, 'inaccessible')
const services = join(run, 'Services')
const endpoint = join(run, 'mcp.sock')
const logs = []
let app, nativeLaunch, pty, mcp, page
let phase = 'fixtures'

function plist (path) {
    return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }))
}

function child (command, args, options) {
    const proc = spawn(command, args, options)
    proc.on('error', error => logs.push(String(error)))
    proc.stderr.on('data', data => logs.push(String(data)))
    return proc
}

async function stop (proc) {
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
        const stopped = once(proc, 'exit')
        proc.kill()
        if (!await Promise.race([stopped, delay(2000, false)])) {
            proc.kill('SIGKILL')
            await stopped
        }
    }
}

const evalJs = expression => evaluate(page, expression)
const call = (fn, ...args) => evalJs(`(${fn})(...${js(args)})`)
const until = (fn, ...args) => waitFor(() => call(fn, ...args))
const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0']

async function debugPort () {
    return waitFor(async () => Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]))
}

async function connectRenderer (port) {
    page = await waitFor(async () => {
        const target = await renderer(port)
        return target && await evaluate(target, "!!document.querySelector('[data-coport-tabbar-drop]')") && target
    })
    await call(() => {
        // The packaged Angular renderer omits window.ng.
        window.component = element => {
            if (!element) return null
            const context = require('@angular/core').ɵgetLContext(element)
            const node = context?.lView?.[1]?.data?.[context.nodeIndex]
            return node ? context.lView[node.directiveStart + node.componentOffset] : null
        }
        window.root = component(document.querySelector('app-root'))
        window.localTab = cwd => [...document.querySelectorAll('terminaltab')]
            .map(component).find(tab => tab?.profile.options.cwd === cwd)
        window.toolbar = label => {
            const button = [...document.querySelectorAll('.tab-bar .btn-group > .d-flex > button')]
                .find(button => {
                    const { lView, nodeIndex } = require('@angular/core').ɵgetLContext(button)
                    const node = lView[1].data[nodeIndex]
                    return lView.slice(node.directiveStart, node.directiveEnd)
                        .some(directive => directive?.ngbTooltip === label)
                })
            if (!button) return false
            button.click()
            return true
        }
        window.key = (key, metaKey = false, code = key) => document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key, code, metaKey, bubbles: true, cancelable: true }))
    })
    await until(() => root?.ready && root.rightToolbarButtons?.length > 0)
}

async function prepareLaunch () {
    page = undefined
    await rm(join(profile, 'DevToolsActivePort'), { force: true })
}

async function launch (env, ...argv) {
    await prepareLaunch()
    app = child(binary, [...args, ...argv], { env })
    app.stdout.on('data', data => logs.push(String(data)))
    return debugPort()
}

async function quit () {
    await call(() => {
        const { app } = require('@electron/remote')
        setTimeout(() => app.quit(), 50)
    })
    const proc = app ?? nativeLaunch
    await waitFor(() => proc.exitCode !== null || proc.signalCode !== null)
    assert.equal(proc.exitCode, 0)
    app = nativeLaunch = page = undefined
}

async function open (...paths) {
    await exec(binary, [args[0], 'open', ...paths])
}

async function proofCwd (cwd) {
    await until(path => localTab(path)?.session?.open, cwd)
    const output = join(run, 'pwd.txt')
    await rm(output, { force: true })
    await call((path, file) => localTab(path).sendInput("pwd -P > '" + file + "'\r"), cwd, output)
    assert.equal(await waitFor(async () => (await readFile(output, 'utf8')).trimEnd()), await realpath(cwd))
}

const topology = () => call(() => root.app.tabs.map(tab => tab.getAllTabs?.()
    .map(pane => pane.profile?.options?.cwd ?? pane.profile?.type) ?? []))

async function inNewTab (cwd, trigger) {
    const before = await topology()
    await trigger()
    await until(path => !!localTab(path), cwd)
    assert.deepEqual(await topology(), [...before, [cwd]])
}

async function rightOf (selector, cwd, trigger) {
    const context = await until(selector => {
        const anchor = [...document.querySelectorAll(selector)].find(e => e.getBoundingClientRect().width && e.closest('.content-tab-active'))
        const split = component(anchor?.closest('split-tab'))
        if (split?.getFocusedTab() !== component(anchor) || !anchor) return false
        window.splitAnchor = anchor
        return { top: root.app.tabs.length, panes: split.getAllTabs().length }
    }, selector)
    await trigger()
    await until(path => !!localTab(path), cwd)
    assert.deepEqual(await call(path => {
        const terminal = [...document.querySelectorAll('terminaltab')].find(e => component(e) === localTab(path))
        const split = splitAnchor.closest('split-tab')
        const left = splitAnchor.getBoundingClientRect()
        const right = terminal.getBoundingClientRect()
        return {
            top: root.app.tabs.length,
            panes: component(split).getAllTabs().length,
            sideBySide: terminal.closest('split-tab') === split && left.width > 0 && right.width > 0 &&
                right.left > left.left && Math.abs(right.top - left.top) < 2,
        }
    }, cwd), { top: context.top, panes: context.panes + 1, sideBySide: true })
}

async function settings (section) {
    await until(() => toolbar('Settings'))
    await until(label => {
        const link = [...document.querySelectorAll('settings-tab .nav-link')].find(e => e.textContent.trim() === label)
        link?.click()
        return !!link
    }, section)
}

async function setMode (mode) {
    await settings('Shell')
    await until(mode => {
        const select = document.querySelector('[data-coport-setting="directory-open-mode"]')
        if (!select) return false
        select.value = mode
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return true
    }, mode)
}

const focusTab = selector => until(selector => {
    const anchor = document.querySelector(selector)
    const split = component(anchor?.closest('split-tab'))
    if (!split) return false
    root.app.selectTab(split)
    split.focus(component(anchor))
    return split.getFocusedTab() === component(anchor)
}, selector)

async function showQuickOpen (shortcut = false, expectedDownloads = 0) {
    return call(async (shortcut, expectedDownloads) => {
        const start = performance.now()
        return new Promise((done, reject) => {
            const selector = '[data-coport-quick-open]'
            const observer = new MutationObserver(() => {
                const dialog = document.querySelector(selector)
                if (dialog?.contains(document.activeElement) &&
                    (!expectedDownloads || dialog.querySelectorAll('[data-coport-group="downloads"]').length === expectedDownloads)) {
                    if (!dialog.querySelector('[data-coport-quick-open-input]').getBoundingClientRect().width) return
                    const duration = performance.now() - start
                    clearTimeout(timeout)
                    observer.disconnect()
                    done(duration)
                }
            })
            const timeout = setTimeout(() => {
                observer.disconnect()
                reject(new Error('Quick Open did not render a focused list'))
            }, 2000)
            observer.observe(document.body, { childList: true, subtree: true, attributes: true })
            if (shortcut) {
                key('o', true, 'KeyO')
            } else if (!toolbar('Open terminal in folder')) {
                clearTimeout(timeout)
                observer.disconnect()
                reject(new Error('Quick Open toolbar button was missing'))
            }
        })
    }, shortcut, expectedDownloads)
}

const panelClosed = () => until(() => !document.querySelector('[data-coport-quick-open]'))
const press = (name, meta) => call((name, meta) => key(name, meta), name, meta)
const selected = () => call(() => document.querySelector('[data-coport-selected="true"]')?.dataset.coportPath)
const rows = () => call(() => [...document.querySelectorAll('[data-coport-quick-open-item]')]
    .map(({ dataset }) => [dataset.coportGroup, dataset.coportPath]))

const filter = text => call(async text => {
    const input = document.querySelector('[data-coport-quick-open-input]')
    const start = performance.now()
    input.value = text
    input.dispatchEvent(new InputEvent('input', { data: text.at(-1), bubbles: true, inputType: 'insertText' }))
    // Allow Angular's input microtasks to finish before inspecting the rendered result.
    await new Promise(done => queueMicrotask(done))
    const paths = [...document.querySelectorAll('[data-coport-quick-open-item]')].map(row => ({
        path: row.dataset.coportPath, highlighted: !!row.querySelector('mark'),
    }))
    return { ms: performance.now() - start, paths }
}, text)

async function drag (path, selector, tabBar = false) {
    await call(() => {
        window.dragInput = Object.assign(document.createElement('input'), {
            id: 'coport-sim-drag-file', type: 'file', hidden: true,
        })
        document.body.append(dragInput)
    })
    try {
        const { root } = await devtools(page, 'DOM.getDocument', { depth: 3 })
        const doc = root.children.find(node => node.nodeName === 'HTML')
        const body = doc.children.find(node => node.nodeName === 'BODY')
        const input = body.children.find(node => node.attributes?.includes('coport-sim-drag-file'))
        // backendNodeId remains valid across DevTools connections. The File retains its native path.
        await devtools(page, 'DOM.setFileInputFiles', { files: [path], backendNodeId: input.backendNodeId })
        assert.equal(await call(() => require('electron').webUtils.getPathForFile(dragInput.files[0])), path)
        const fire = type => call((selector, type) => {
            const dataTransfer = new DataTransfer()
            dataTransfer.items.add(dragInput.files[0])
            return !document.querySelector(selector).dispatchEvent(
                new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
        }, selector, type)
        assert.equal(await fire('dragenter'), tabBar)
        await fire('dragover')
        if (tabBar) {
            await until(selector => document.querySelector(selector).dataset.coportTabbarDropActive === 'true', selector)
        }
        assert.equal(await fire('drop'), true)
        if (tabBar) {
            await until(selector => document.querySelector(selector).dataset.coportTabbarDropActive === 'false', selector)
        }
    } finally {
        await call(() => {
            dragInput.remove()
            delete window.dragInput
        })
    }
}

try {
    const types = plist(join(bundle, 'Contents/Info.plist')).CFBundleDocumentTypes
    assert.deepEqual(types.map(type => type.LSItemContentTypes), [['public.folder']])
    assert.equal(types[0].LSHandlerRank, 'Alternate')
    assert.equal(types[0].CFBundleTypeRole, 'Viewer')
    for (const key of ['CFBundleTypeExtensions', 'CFBundleTypeMIMETypes', 'CFBundleTypeOSTypes']) {
        assert.equal(types[0][key], undefined)
    }

    const cold = join(run, '固件 包 (v2.1) & test')
    const paths = Object.fromEntries('wake parent serial second adb overflow local newtab split absolute tilde drop-folder drop-file paste'.split(' ')
        .map(name => [name, join(run, name)]))
    const batch = Array.from({ length: 7 }, (_, i) => join(run, `batch-${i + 1}`))
    await Promise.all([profile, downloads, inaccessible, services, cold, ...Object.values(paths), ...batch].map(path => mkdir(path)))
    const ordinary = join(paths.parent, 'ordinary.txt')
    const droppedFile = join(paths['drop-file'], "a 'b' & c.txt")
    await Promise.all([ordinary, droppedFile].map(path => writeFile(path, 'fixture\n')))

    const entries = Array.from({ length: 125 }, (_, i) => join(downloads, `firmware-${String(i).padStart(3, '0')}`))
    for (const [i, dir] of entries.entries()) {
        await Promise.all([
            mkdir(dir), mkdir(join(downloads, `.hidden-${i}`)), writeFile(join(downloads, `file-${i}.txt`), ''),
            symlink('missing', join(downloads, `broken-${i}`)),
        ])
        await utimes(dir, 1700000000 + i, 1700000000 + i)
    }
    assert.equal((await readdir(downloads)).length, 500)
    const latest = entries.slice(-20).reverse()
    const favorite = latest[0]
    const adbRoot = join(run, 'adb')
    const adbScript = fileURLToPath(new URL('./prepare_adb.py', import.meta.url))
    const adb = execFileSync('python3', ['-B', adbScript, '--prepare', adbRoot], { encoding: 'utf8' }).trim()
    await writeFile(join(adbRoot, 'state.json'), js({ devices: [['one', 'device']] }))
    pty = child('python3', ['-u', '-c', String.raw`
import os, pty, select, sys, time, tty
master, slave = pty.openpty()
try:
    tty.setraw(slave)
    print(os.ttyname(slave))
    for line in sys.stdin:
        op, text = line.rstrip('\n').split(' ', 1)
        if op == 'send':
            os.write(master, text.encode() + b'\r\n')
            print('sent')
        elif op == 'stream':
            for index in range(64):
                os.write(master, f'{text}-{index}\r\n'.encode())
                if index == 0:
                    print('streaming')
                time.sleep(0.005)
        else:
            size = len(text.encode()) + 1
            data = b''
            while len(data) < size and select.select([master], [], [], 2)[0]:
                data += os.read(master, size - len(data))
            print(data.hex())
finally:
    os.close(slave)
    os.close(master)
`])
    const ptyLines = createInterface({ input: pty.stdout })[Symbol.asyncIterator]()
    const ptyLine = async () => (await Promise.race([ptyLines.next(), delay(4000, { done: true }, { ref: false })])).value
    const serial = await ptyLine()
    assert.match(serial, /^\/dev\/ttys\d+$/)

    await writeFile(join(profile, 'config.yaml'), js({
        language: 'en', enableAnalytics: false, enableAutomaticUpdates: false, enableWelcomeTab: false, recoverTabs: false,
        hacks: { disableGPU: true }, accessibility: { animations: false },
        terminal: { autoOpen: true, profile: 'local:l2-shell', environment: { ZDOTDIR: run, HISTFILE: '/dev/null' } },
        profiles: [
            { id: 'local:l2-shell', type: 'local', name: 'L2 Shell', options: { command: '/bin/zsh', args: ['-f'], cwd: run } },
            { type: 'serial', name: 'L2 Serial', options: { port: serial, baudrate: 115200 } },
            { type: 'coport-adb', name: 'L2 ADB', options: { serial: 'one' } },
        ],
    }))
    const overrides = {
        COPORT_TEST_ADB: adb, COPORT_TEST_SOCKET: endpoint, COPORT_TEST_DOWNLOADS_DIR: downloads,
        COPORT_TEST_SERVICES_DIR: services, TABBY_PLUGINS: '',
    }
    const env = { ...process.env, ...overrides }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'TABBY_DEV', 'COPORT_TEST_AUTOSTART_APP']) delete env[key]

    phase = 'A: native cold launch'
    await prepareLaunch()
    const nativeLog = join(run, 'native.log')
    await writeFile(nativeLog, '')
    // -n confines LaunchServices delivery to a new instance even if the user runs Coport.
    nativeLaunch = child('/usr/bin/open', ['-n', '-W', '-a', bundle, cold, '--stdout', nativeLog, '--stderr', nativeLog,
        ...Object.entries(overrides).flatMap(([key, value]) => ['--env', `${key}=${value}`]), '--args', ...args], { env })
    await connectRenderer(await debugPort())
    await proofCwd(cold)
    assert.deepEqual(await topology(), [[cold]])
    await quit()
    console.log('A passed: LaunchServices cold start, exactly one tab and shell pwd matches the Unicode directory')

    phase = 'B: background serial and wake'
    const port = await launch(env, '--coport-background')
    await waitFor(async () => (await readdir(run)).includes('mcp.sock'))
    mcp = new Client({ name: 'local-folder-shell-l2', version: '1' })
    await mcp.connect(new StdioClientTransport({ command: join(bundle, 'Contents/MacOS/coport-mcp'), env: { COPORT_TEST_SOCKET: endpoint } }))
    const tool = async (name, arguments_ = {}) => {
        const response = await mcp.callTool({ name, arguments: arguments_ })
        assert.ok(!response.isError && response.structuredContent && !response.structuredContent.error, js(response))
        return response.structuredContent
    }
    const session = await tool('open_serial', { path: serial })
    assert.equal(session.path, serial)
    assert.ok(session.session_id)
    const serialRoundTrip = async text => {
        const payload = `${text}\r`
        assert.deepEqual(await tool('write_serial', { data: payload }), { bytes_queued: Buffer.byteLength(payload) })
        pty.stdin.write(`read ${text}\n`)
        assert.equal(await ptyLine(), Buffer.from(payload).toString('hex'))
        const marker = `PTY-${text}`
        pty.stdin.write(`send ${marker}\n`)
        assert.equal(await ptyLine(), 'sent')
        await waitFor(async () => js(await tool('read_terminal')).includes(marker))
    }
    await serialRoundTrip('before wake')
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(target => target.type === 'page').length, 0)
    await open(paths.wake)
    await connectRenderer(port)
    await proofCwd(paths.wake)
    await until(() => require('@electron/remote').getCurrentWindow().isVisible())
    await serialRoundTrip('after wake')
    assert.equal((await tool('open_serial', { path: serial })).session_id, session.session_id)
    console.log(`B passed: zero windows before wake, visible afterwards, two serial round trips in session ${session.session_id}`)

    phase = 'C: file fallback and batch limit'
    await inNewTab(paths.parent, () => open(ordinary))
    await proofCwd(paths.parent)
    const beforeBatch = await topology()
    await open(...batch)
    await until(() => document.querySelector('.toast-message')?.textContent.includes('2 skipped'))
    assert.deepEqual(await topology(), [...beforeBatch, ...batch.slice(0, 5).map(path => [path])])
    console.log('C passed: file fallback and first 5 of 7 directories, with 2 skipped in the toast')

    phase = 'D: real Serial/ADB panes and mode changes'
    const openProfile = name => exec(binary, [args[0], 'profile', name])
    await openProfile('L2 Serial')
    await focusTab('serial-tab')
    await rightOf('serial-tab', paths.serial, () => open(paths.serial))
    await focusTab('serial-tab')
    await rightOf('serial-tab', paths.second, () => open(paths.second))
    await focusTab('serial-tab')
    await inNewTab(paths.overflow, () => open(paths.overflow))
    await inNewTab(paths.local, () => open(paths.local))
    await openProfile('L2 ADB')
    await until(() => component(document.querySelector('coport-adb-tab'))?.session?.open)
    await focusTab('coport-adb-tab')
    await rightOf('coport-adb-tab', paths.adb, () => open(paths.adb))
    await setMode('new-tab')
    await focusTab('serial-tab')
    await inNewTab(paths.newtab, () => open(paths.newtab))
    await setMode('split-right')
    await focusTab('serial-tab')
    await rightOf('serial-tab', paths.split, () => open(paths.split))
    console.log('D passed: Serial and ADB right splits, 3-pane and local fallback, both mode changes applied')

    phase = 'E: quick-open rendering, keyboard, paths and state'
    await focusTab('serial-tab')
    await until(() => component(document.querySelector('serial-tab'))?.session?.open)
    pty.stdin.write('stream QUICK-OPEN-SERIAL\n')
    assert.equal(await ptyLine(), 'streaming')
    const renderMs = await showQuickOpen(true, 20)
    console.log(`E timing: 500 fixture entries, interactivity ${renderMs.toFixed(2)} ms`)
    assert.ok(renderMs <= 100, `Quick Open list took ${renderMs.toFixed(2)} ms`)
    assert.deepEqual((await rows()).filter(([group]) => group === 'downloads').map(([, path]) => path), latest)
    const selection = await selected()
    await press('ArrowDown')
    assert.notEqual(await selected(), selection)
    await press('ArrowUp')
    assert.equal(await selected(), selection)
    const filterTimes = []
    for (const [query, count] of [['f', 20], ['fw', 20], ['fw1', 20], ['fw12', 6]]) {
        const result = await filter(query)
        const results = result.paths.filter(({ path }) => latest.includes(path))
        assert.equal(results.length, count, `Unexpected number of Downloads results for ${query}`)
        assert.ok(results.every(result => result.highlighted), `Missing rendered fuzzy highlights for ${query}`)
        filterTimes.push(result.ms)
    }
    console.log(`E timing: filters ${filterTimes.map(ms => ms.toFixed(2)).join(', ')} ms`)
    assert.ok(Math.max(...filterTimes) <= 16, `Quick Open filter times (ms): ${filterTimes}`)
    await until(() => {
        const buffer = component(document.querySelector('serial-tab'))?.frontend?.xterm.buffer.active
        return buffer?.getLine(buffer.baseY + buffer.cursorY - 1)?.translateToString(true).includes('QUICK-OPEN-SERIAL-63')
    })
    await press('Escape')
    await panelClosed()

    await showQuickOpen()
    await until(path => [...document.querySelectorAll('[data-coport-quick-open-item]')]
        .some(row => row.dataset.coportPath === path), favorite)
    const star = path => call(path => [...document.querySelectorAll('[data-coport-quick-open-item]')]
        .find(e => e.dataset.coportPath === path)?.querySelector('[data-coport-quick-open-star]').click(), path)
    await star(favorite)
    await until(path => document.querySelector('[data-coport-group="favorites"]')?.dataset.coportPath === path, favorite)
    await star(favorite)
    await until(() => !document.querySelector('[data-coport-group="favorites"]') && !!document.querySelector('[data-coport-quick-open]'))
    await star(favorite)
    assert.equal(await selected() !== undefined, true)

    for (const [invalid, message] of [[join(run, 'nonexistent'), /does not exist/], [ordinary, /not a directory/]]) {
        await filter(invalid)
        await press('Enter')
        const error = await until(() => document.querySelector('[data-coport-quick-open-error]')?.textContent.trim())
        assert.match(error, message)
        assert.equal(await call(() => document.querySelector('[data-coport-quick-open-input]').value), invalid)
    }
    await filter(paths.absolute)
    await rightOf('serial-tab', paths.absolute, () => press('Enter'))
    await panelClosed()
    await proofCwd(paths.absolute)
    await showQuickOpen()
    await filter('~/' + relative(homedir(), paths.tilde))
    await inNewTab(paths.tilde, () => press('Enter', true))
    await panelClosed()
    await proofCwd(paths.tilde)

    // The inverse shortcut also needs to split when the configured default is a new tab.
    await setMode('new-tab')
    await focusTab('serial-tab')
    await showQuickOpen()
    await filter('fw124')
    assert.equal(await selected(), favorite)
    await rightOf('serial-tab', favorite, () => press('Enter', true))
    await panelClosed()
    await setMode('split-right')
    const state = () => readFile(join(profile, 'coport-file-panel-state.json'), 'utf8').then(JSON.parse)
        .then(snapshot => snapshot.scopes['local:directories'])
    const stored = await waitFor(async () => {
        const scope = await state()
        return scope?.favorites.includes(favorite) && scope.recent[0] === favorite && scope
    })
    assert.deepEqual(stored.favorites, [favorite])
    assert.deepEqual(stored.recent.slice(0, 3), [favorite, paths.tilde, paths.absolute])
    await mcp.close()
    mcp = undefined
    await quit()
    await connectRenderer(await launch(env, 'open', paths.paste))
    await settings('Shell')
    assert.equal(await until(() => document.querySelector('[data-coport-setting="directory-open-mode"]')?.value), 'split-right')
    await showQuickOpen()
    const restartedState = await state()
    assert.deepEqual(restartedState.favorites, stored.favorites)
    assert.deepEqual(restartedState.recent, [paths.paste, ...stored.recent].slice(0, 20))
    assert.ok(restartedState.updatedAt > stored.updatedAt)
    const restartedRows = await rows()
    assert.deepEqual(restartedRows.slice(0, 3), [['favorites', favorite], ['recent', paths.paste], ['recent', paths.tilde]])
    await press('Escape')
    await panelClosed()
    console.log('E passed: keyboard, toolbar, direct paths, errors, favorites, recents and settings after restart')

    phase = 'F: tab bar vs terminal drag and drop'
    const tabBar = '[data-coport-tabbar-drop]'
    await setMode('new-tab')
    await inNewTab(paths['drop-folder'], () => drag(paths['drop-folder'], tabBar, true))
    await inNewTab(paths['drop-file'], () => drag(droppedFile, tabBar, true))
    await proofCwd(paths['drop-file'])
    const beforePaste = await topology()
    const pastedPath = join(run, 'pasted.txt')
    await until(cwd => {
        const tab = localTab(cwd)
        // A PTY can be ready while xterm is still attaching its DOM drop listener.
        return tab?.frontend?.drop$.observed && !!tab.frontend.hostEventHandlers?.drop &&
            root.app.activeTab?.getFocusedTab() === tab
    }, paths['drop-file'])
    await call(cwd => {
        const tab = localTab(cwd)
        tab.sendInput('printf "%s" ')
        const sendInput = tab.sendInput
        tab.sendInput = function (data) {
            this.sendInput = sendInput
            window.pastedInput = data
            return sendInput.call(this, data)
        }
    }, paths['drop-file'])
    await drag(droppedFile, '.content-tab-active terminaltab .xterm')
    const pastedInput = await until(() => window.pastedInput)
    assert.ok(pastedInput.includes("'" + droppedFile.replaceAll("'", "'\\''") + "' "), pastedInput)
    await call((cwd, output) => localTab(cwd).sendInput(" > '" + output + "'\r"), paths['drop-file'], pastedPath)
    assert.equal(await waitFor(async () => (await readFile(pastedPath, 'utf8')) || false), droppedFile)
    assert.deepEqual(await topology(), beforePaste)
    console.log('F passed: tab-bar highlight and opening, terminal shell receives escaped file path without another tab')

    phase = 'G: isolated Shell Integration'
    const sentinel = join(services, 'Open Tabby here.workflow')
    await mkdir(sentinel)
    await writeFile(join(sentinel, 'sentinel'), 'preserve\n')
    await settings('Application')
    const toggle = () => until(() => {
        const checkbox = document.querySelector('[data-coport-setting="shell-integration"] input[type="checkbox"]')
        if (!checkbox || checkbox.disabled) return false
        checkbox.click()
        return true
    })
    await toggle()
    const workflows = ['Open Coport here.workflow', 'Paste path into Coport.workflow']
    for (const name of workflows) {
        const file = join(services, name, 'Contents/document.wflow')
        await waitFor(() => readFile(file, 'utf8'))
        const content = js(plist(file))
        assert.ok(content.includes(bundle), file)
        assert.ok(!content.includes('Tabby.app'), file)
        assert.ok(plist(join(services, name, 'Contents/Info.plist')).NSServices.length, name)
    }
    await until(() => {
        const checkbox = document.querySelector('[data-coport-setting="shell-integration"] input')
        return checkbox?.checked && !checkbox.disabled
    })
    await toggle()
    await waitFor(async () => (await readdir(services)).length === 1)
    await until(() => {
        const checkbox = document.querySelector('[data-coport-setting="shell-integration"] input')
        return checkbox && !checkbox.checked && !checkbox.disabled
    })
    assert.equal(await readFile(join(sentinel, 'sentinel'), 'utf8'), 'preserve\n')
    console.log('G passed: both workflows installed and removed, Tabby sentinel preserved')

    phase = 'E: unavailable Downloads'
    const unavailable = async pattern => {
        await showQuickOpen()
        const notice = await until(() => document.querySelector('[data-coport-quick-open-downloads-notice]')?.textContent.trim())
        assert.match(notice, pattern)
        const groups = (await rows()).map(([group]) => group)
        assert.ok(groups.includes('favorites') && groups.includes('recent') && !groups.includes('downloads'))
        assert.equal(await call(() => {
            const panel = document.querySelector('[data-coport-quick-open]')
            return !panel.querySelector('[data-coport-quick-open-browse]').disabled &&
                ![...panel.querySelectorAll('.group-header')].some(header => header.textContent.trim() === 'Downloads')
        }), true)
        await press('Escape')
        await panelClosed()
    }
    await rename(downloads, join(run, 'Downloads-moved'))
    await unavailable(/folder was not found/)
    await rename(inaccessible, downloads)
    await chmod(downloads, 0o000)
    await unavailable(/permission denied/)
    await settings('Shell')
    await quit()
    await connectRenderer(await launch(env))
    await settings('Shell')
    assert.equal(await until(() => document.querySelector('[data-coport-setting="directory-open-mode"]')?.value), 'new-tab')
    await quit()
    console.log('E degradation passed: ENOENT and EACCES with remaining groups usable; new-tab persisted across restart')
} catch (error) {
    console.error(phase, logs.slice(-25).join(''))
    if (nativeLaunch) console.error(await readFile(join(run, 'native.log'), 'utf8').catch(() => ''))
    if (page) console.error(await call(() => document.body.innerText.slice(-3000)).catch(() => 'Renderer unavailable'))
    if (phase.startsWith('G') && page) console.error(await call(async () => {
        const settings = component(document.querySelector('settings-tab'))
        const input = document.querySelector('[data-coport-setting="shell-integration"] input')
        return { checked: input?.checked, disabled: input?.disabled,
            installed: settings?.isShellIntegrationInstalled, updating: settings?.updatingShellIntegration }
    }).catch(() => null))
    throw error
} finally {
    await mcp?.close().catch(() => null)
    if (nativeLaunch) {
        // open -W is a separate process. Kill only the instance with our unique profile argument.
        const processes = execFileSync('/bin/ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' })
        for (const line of processes.split('\n')) {
            const match = line.trim().match(/^(\d+) (.*)$/)
            if (match?.[2].startsWith(binary + ' ') && match[2].split(' ').includes(args[0])) {
                try { process.kill(Number(match[1])) } catch (error) { if (error.code !== 'ESRCH') throw error }
            }
        }
    }
    await stop(nativeLaunch)
    await stop(app)
    await stop(pty)
    await chmod(downloads, 0o700).catch(() => null)
    await rm(run, { recursive: true, force: true })
}
