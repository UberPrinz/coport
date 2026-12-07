import assert from 'node:assert/strict'
import { readFile, symlink, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { checkReviewCases, checkSelectorKeys } from './serial_ux_review.mjs'
import { devtools, evaluate, waitFor } from './renderer.mjs'

export async function exerciseSerialUx ({ target, run, device, second, openProfile, connectMcp, countFds, quit }) {
    const alias = join(run, 'hotplug')
    const ui = expression => evaluate(target, expression)
    const wait = async (expression, timeout) => {
        try {
            return await waitFor(() => ui(expression), timeout)
        } catch (cause) {
            const state = await ui(`({ text: document.body.innerText, probes: probes.slice(-3), errors: window.coportSmokeErrors?.slice(-4) })`)
            throw new Error(`Failed condition ${expression}: ${JSON.stringify(state)}`, { cause })
        }
    }
    const click = selector => ui(`document.querySelector(${JSON.stringify(selector)}).click()`)
    const action = name => click(`[data-serial-action="${name}"]`)
    const closeTab = async () => {
        await wait("document.querySelectorAll('tab-header.active').length === 1 && !document.querySelector('.modal,.ng-animating')")
        await click('tab-header.active .buttons button:last-child')
        await wait("!document.querySelector('serial-tab')")
    }
    const connected = "!!document.querySelector('serial-tab .text-success')"
    const open = name => openProfile(target, name, 115200, false, false)
    const list = () => ui("require('electron').ipcRenderer.invoke('coport-serial:list-ports', {}).then(r => r.result.activeSessions)")
    const event = async (name, data = {}) => {
        console.log(JSON.stringify({ case: name, ...data }))
        await waitFor(() => readFile(join(run, name), 'utf8').then(() => true))
    }
    const key = async (key, code, modifiers = 0, text) => {
        for (const type of ['keyDown', 'keyUp']) {
            await devtools(target, 'Input.dispatchKeyEvent', { type, key, code, modifiers,
                windowsVirtualKeyCode: ({ Enter: 13, Escape: 27, Tab: 9, F5: 116, ArrowDown: 40 })[key] ?? key.toUpperCase().charCodeAt(0),
                ...(type === 'keyDown' && text ? { text } : {}) })
        }
    }
    const recovered = (condition, start) => {
        const elapsedMs = Math.round(performance.now() - start)
        assert.ok(elapsedMs <= 1500, `${condition}: ${elapsedMs} ms`)
        console.log(JSON.stringify({ case: 'serial-recovered', condition, elapsedMs }))
    }
    const prefs = async rate => {
        const file = JSON.parse(await readFile(join(run, 'coport-serial-settings.json'), 'utf8'))
        assert.equal(file.version, 1)
        const entry = file.entries[device]
        const { updatedAt, ...settings } = entry
        assert.ok(Number.isSafeInteger(updatedAt))
        assert.deepEqual(settings, { baudrate: rate, databits: 8, stopbits: 1, parity: 'none',
            rtscts: false, xon: false, xoff: false, xany: false })
    }
    const cadence = async (code, period, tolerance, count) => {
        const rows = await wait(`window.probes.filter(p => p.error === '${code}').length >= ${count} && window.probes`, period * count + 3000)
        const completed = rows.filter(p => p.error === code).slice(-count)
        for (let i = 1; i < completed.length; i++) {
            const gap = completed[i].start - completed[i - 1].start
            assert.ok(Math.abs(gap - period) <= tolerance, JSON.stringify({ code, gap, period }))
            assert.ok(completed[i].start >= completed[i - 1].end)
        }
        console.log(JSON.stringify({ case: 'probe-cadence', code, starts: completed.map(p => Math.round(p.start)) }))
    }

    // Private PTYs are absent from IOKit enumeration. Expose only our online PTY
    // to selectors, after the real scan, and observe actual serial IPC completions.
    await ui(`(() => {
        window.probes = []
        window.scans = 0
        const ipc = require('electron').ipcRenderer, invoke = ipc.invoke.bind(ipc)
        ipc.invoke = async (channel, ...args) => {
            const probe = { start: performance.now(), config: args[0]?.config }
            if (channel === 'coport-serial:ensure') probes.push(probe)
            if (channel === 'coport-serial:list-ports' && window.failNextScan) {
                window.failNextScan = false
                return { ok: false, error: { code: 'timeout', message: 'fixture scan timeout', retryable: true } }
            }
            if (channel === 'coport-serial:attach' && window.gateNextAttach) {
                window.gateNextAttach = false
                window.heldGeneration = args[0].generation
                await new Promise(resolve => { window.releaseHeldAttach = resolve })
            }
            const reply = await invoke(channel, ...args)
            if (channel === 'coport-serial:update-baudrate') window.lastRateUpdate = { ...args[0], reply }
            Object.assign(probe, { end: performance.now(), error: reply.error?.code, result: reply.result })
            if (channel === 'coport-serial:list-ports' && reply.ok) {
                scans++
                for (const path of ${JSON.stringify([device, second, alias])}) {
                    if (require('fs').existsSync(path)) reply.result.ports.push({ path, canonicalPath: path })
                }
            }
            return reply
        }
        const { XTermFrontend } = require('tabby-terminal')
        window.serialResets = 0
        const write = XTermFrontend.prototype.write
        XTermFrontend.prototype.write = function (data) {
            if (this.xterm === window.uxTerm && data.includes('\\x1bc')) window.serialResets++
            return write.call(this, data)
        }
        const attach = XTermFrontend.prototype.attach
        XTermFrontend.prototype.attach = function (host, profile) {
            if (host.closest('serial-tab')) window.uxTerm = this.xterm
            return attach.call(this, host, profile)
        }
        return true
    })()`)
    const dialog = '.selector-header input'
    const select = async (text, last = false) => {
        const predicate = `item.querySelector('.title').textContent.trim() === ${JSON.stringify(text)}`
        const option = `[...document.querySelectorAll('.modal-body .list-group-item')].${last ? 'findLast' : 'find'}(item => ${predicate})`
        await wait(`!!(${option})`)
        await ui(`(() => {
            const selected = ${option}
            window.lastSelector = selected.closest('.modal')
            selected.click()
        })()`)
        await wait('!window.lastSelector.isConnected')
    }
    const refresh = async (query = '') => {
        await wait(`document.querySelector('${dialog}') && !!document.querySelector('.selector-refresh-btn')`)
        await ui(`(() => {
            const input = document.querySelector('${dialog}')
            input.value = ${JSON.stringify(query)}
            input.dispatchEvent(new Event('input', { bubbles: true }))
            window.selectorInput = input
            return true
        })()`)
        const before = await ui('window.scans')
        const start = performance.now()
        await click('.selector-refresh-btn')
        await wait(`window.scans > ${before} && !document.querySelector('.selector-refresh-btn').disabled`, 1000)
        const elapsedMs = Math.ceil(performance.now() - start)
        assert.ok(elapsedMs <= 1000, `refresh took ${elapsedMs} ms`)
        console.log(JSON.stringify({ case: 'selector-refresh', elapsedMs }))
        assert.equal(await ui(`window.selectorInput === document.querySelector('${dialog}') && selectorInput.value`), query)
    }
    const switchPort = async port => {
        await action('port')
        await refresh(port)
        await select(port)
        await wait(`document.querySelector('.serial-port-btn')?.title === ${JSON.stringify(port)} && ${connected}`)
    }
    const toolbar = async (expected, baud, windowWidth = 360) => {
        await ui(`(() => {
            const w = require('@electron/remote').getCurrentWindow()
            w.setMinimumSize(360, 400)
            w.setContentSize(${windowWidth}, 700)
        })()`)
        await wait("document.querySelector('serial-tab terminal-toolbar').getBoundingClientRect().width === 360")
        await ui("document.querySelector('serial-tab terminal-toolbar').dispatchEvent(new MouseEvent('mouseenter'))")
        await wait("document.querySelector('serial-tab terminal-toolbar').getBoundingClientRect().top >= 0")
        const box = await ui(`(() => {
            const bar = document.querySelector('serial-tab terminal-toolbar')
            const rect = bar.getBoundingClientRect()
            return { width: rect.width, buttons: [...bar.querySelectorAll('.serial-target-group button,.serial-actions-group button')].map(b => {
                const r = b.getBoundingClientRect()
                const group = b.parentElement.getBoundingClientRect()
                return { label: b.dataset.serialAction || b.innerText.trim(), width: r.width,
                    inside: r.top >= rect.top && r.bottom <= rect.bottom && r.left >= Math.max(rect.left, group.left) - .5 && r.right <= Math.min(rect.right, group.right) + .5 }
            }) }
        })()`)
        assert.equal(box.width, 360)
        assert.deepEqual(box.buttons.map(b => b.label), ['port', 'baudrate', ...expected])
        assert.ok(box.buttons.every(b => b.inside && b.width > 0), JSON.stringify(box))
        console.log(JSON.stringify({ case: 'toolbar', ...box }))
        await action('port')
        await refresh()
        await key('Escape', 'Escape')
        await wait(`!document.querySelector('${dialog}')`)
        await action('baudrate')
        await select(String(baud))
        await wait(`document.querySelector('.serial-baud-btn strong')?.textContent.trim() === '${baud}'`)
    }

    const speedProbe = async rate => {
        const probe = resolve('scripts/coport/sim/pty-speed.cjs')
        await ui(`(() => {
            const remote = require('@electron/remote')
            const load = remote.process.getBuiltinModule('module').createRequire(remote.app.getAppPath() + '/package.json')
            window.restoreSpeed = load(${JSON.stringify(probe)})(remote.app.getAppPath(), ${JSON.stringify(device)}, ${rate})
        })()`)
    }
    const ping = async marker => {
        await ui("document.querySelector('serial-tab textarea').focus()")
        await devtools(target, 'Input.insertText', { text: marker })
        await event('ux-' + marker, { marker })
        await wait(`Array.from({length: uxTerm.buffer.active.length}, (_, i) =>
            uxTerm.buffer.active.getLine(i).translateToString(true)).some(line => line.includes('${marker}'))`)
    }
    await open('Isolated hotplug')
    await cadence('device_not_found', 500, 150, 5)
    const preKey = await ui('probes.length')
    await ui("document.querySelector('serial-tab textarea').focus()")
    await key('Enter', 'Enter', 0, '\r')
    await wait(`probes.length > ${preKey}`, 300)
    await action('pause')
    const paused = await ui('probes.length')
    await delay(1100)
    assert.equal(await ui('probes.length'), paused)
    await event('ux-no-input')
    await action('resume')
    await toolbar(['pause', 'retry'], 57600)
    await switchPort(second)
    await closeTab()
    await open('Isolated hotplug')
    await wait("!!document.querySelector('[data-serial-action=pause]')")
    await action('baudrate')
    await select('57600')
    const online = performance.now()
    await symlink(device, alias)
    await wait(connected, 1500)
    await ping('online')
    recovered('online', online)
    await prefs(57600)
    await toolbar(['files', 'Disconnect', 'Reconnect'], 38400)
    await prefs(38400)
    await switchPort(second)
    await switchPort(device)
    await ui(`[...document.querySelectorAll('serial-tab button')].find(b => b.textContent.trim() === 'Disconnect').click()`)
    await wait("!!document.querySelector('[data-serial-action=connect]')")
    await toolbar(['connect'], 19200)
    await wait(connected)
    await ui(`[...document.querySelectorAll('serial-tab button')].find(b => b.textContent.trim() === 'Disconnect').click()`)
    await wait("!!document.querySelector('[data-serial-action=connect]')")
    await switchPort(second)
    await switchPort(device)
    await closeTab()

    // Launch a remembered builtin through the serial selector, then the same device from Recent.
    await key('k', 'KeyK', 1)
    await wait("document.querySelector('.selector-header input')?.placeholder === 'Select serial port'")
    assert.equal(await ui(`[...document.querySelectorAll('.modal .list-group-item .title')]
        .every(item => item.textContent.trim().startsWith('/'))`), true)
    await refresh(device)
    await select(device)
    await wait(connected)
    assert.equal(await ui("document.querySelector('.serial-baud-btn strong').textContent.trim()"), '19200')
    await closeTab()
    const recent = async (label = device) => {
        await key('e', 'KeyE', 4)
        await wait("!!document.querySelector('.modal-body label.group-header')")
        await ui(`(() => {
            const group = [...document.querySelectorAll('label.group-header')].find(e => e.textContent.trim() === 'Recent')
            const item = group.nextElementSibling
            if (!item.textContent.includes(${JSON.stringify(label)})) throw Error(item.textContent)
            item.click()
        })()`)
    }
    await recent()
    await wait(connected)
    assert.equal(await ui("document.querySelector('.serial-baud-btn strong').textContent.trim()"), '19200')
    await closeTab()

    const review = { target, run, device, second, alias, ui, wait, key, action, toolbar, switchPort, open, closeTab,
        connectMcp, select, connected, list, recent, event, ping, speedProbe, refresh }
    await checkReviewCases(review)

    await event('ux-lock')
    await ui('probes.length = 0')
    await open('Isolated serial profile')
    await cadence('port_busy', 1000, 200, 4)
    assert.equal(countFds(), 0)
    const unlocked = performance.now()
    await event('ux-unlock')
    await wait(connected, 1500)
    await ping('unlocked')
    recovered('unlocked', unlocked)
    await closeTab()

    const client = await connectMcp()
    try {
        const opening = await client.callTool({ name: 'open_serial', arguments: { path: device } })
        const id = opening.structuredContent.session_id.toLowerCase()
        await open('Isolated conflict')
        const bar = await wait("document.querySelector('.serial-conflict-bar')?.innerText")
        assert.match(bar, /115200/)
        assert.match(bar, /AI\/MCP 绑定 1/)
        assert.equal(await ui("document.querySelectorAll('serial-tab').length"), 1)
        await action('conflict-attach')
        await wait(connected)
        assert.equal((await list())[0].generation, id)
        await closeTab()
        const [background] = await list()
        assert.equal(background.uiAttached, false)
        assert.equal(background.mcpRefs, 1)
        await key('k', 'KeyK', 1)
        await refresh()
        const highlighted = "document.querySelector('.modal .active .title').textContent.trim()"
        const selectedBeforeFailure = await ui(highlighted)
        const beforeFailure = await ui("document.querySelector('.modal-body .list-group').innerText")
        assert.ok(beforeFailure.includes(second) && beforeFailure.includes('后台运行中'))
        await ui('window.failNextScan = true')
        await key('F5', 'F5')
        await wait("document.querySelector('.selector-refresh-error')?.innerText.includes('fixture scan timeout')")
        assert.equal(await ui("document.querySelector('.modal-body .list-group').innerText"), beforeFailure)
        assert.equal(await ui(highlighted), selectedBeforeFailure)
        await refresh(device)
        assert.equal(await ui("!!document.querySelector('.selector-refresh-error')"), false)
        console.log(JSON.stringify({ case: 'refresh-error-recovered', backgroundRetained: true }))
        assert.match(await ui("document.querySelector('.modal-body .list-group-item').textContent"), /后台运行中/)
        await ui("document.querySelector('.selector-header input').focus()")
        await key('Escape', 'Escape')
        await wait("!document.querySelector('.modal')")
        const observer = await connectMcp()
        try {
            const joined = await observer.callTool({ name: 'open_serial', arguments: { path: device } })
            assert.equal(joined.structuredContent.session_id.toLowerCase(), id)
            assert.equal((await list())[0].mcpRefs, 2)
        } finally {
            await observer.close()
        }
        await waitFor(async () => (await list())[0]?.mcpRefs === 1)
        assert.equal(countFds(), 1)
    } finally {
        await client.close()
    }
    await waitFor(() => countFds() === 0)
    await checkSelectorKeys(review)
    // Darwin PTYs reject IOSSIOSPEED. Exercise replacement once with the shipped
    // native open, then use the existing ioctl-argument probe for the 921600 case.
    for (const rate of [230400, 921600]) {
        const replacer = await connectMcp()
        try {
            const opening = await replacer.callTool({ name: 'open_serial', arguments: { path: device } })
            const id = opening.structuredContent.session_id.toLowerCase()
            await open(rate === 230400 ? 'Isolated standard conflict' : 'Isolated conflict')
            const bar = await wait("document.querySelector('.serial-conflict-bar')?.innerText")
            assert.match(bar, /115200/)
            assert.match(bar, /AI\/MCP 绑定 1/)
            if (rate === 921600) {
                await speedProbe(rate)
            }
            const replaced = action('conflict-replace').then(() => wait(connected))
            let finished = false
            void replaced.then(() => { finished = true }, () => { finished = true })
            // Start sampling before dispatch reaches the renderer. Keep observing
            // across the disconnect/open transition as well as the settled state.
            try {
                do {
                    assert.ok(countFds() <= 1)
                    await delay(10)
                } while (!finished)
            } finally {
                await replaced
            }
            const [active] = await list()
            assert.notEqual(active.generation, id)
            assert.equal(active.config.baudrate, rate)
            assert.equal(countFds(), 1)
            await closeTab()
            assert.equal(countFds(), 0)
            console.log(JSON.stringify({ case: 'conflict-replaced', rate, old: id, generation: active.generation,
                openedFds: 1, speedIoctlProbe: rate === 921600 }))
        } finally {
            if (rate === 921600) await ui('window.restoreSpeed?.()')
            await replacer.close()
        }
    }
    await wait("!document.querySelector('.modal')")
    await key('k', 'KeyK', 1)
    await refresh(alias)
    await select(alias)
    await select('115200')
    await wait(connected)
    const beforeDisconnect = (await list())[0].generation
    await ui(`[...document.querySelectorAll('serial-tab button')].find(b => b.textContent.trim() === 'Disconnect').click()`)
    await wait("!!document.querySelector('[data-serial-action=connect]')")
    await ui("document.querySelector('serial-tab textarea').focus()")
    await key('Enter', 'Enter', 0, '\r')
    await wait(connected)
    assert.notEqual((await list())[0].generation, beforeDisconnect)
    await ping('scrollback')
    const resets = await ui('window.serialResets')
    await unlink(alias)
    await event('ux-unplug')
    await wait("document.querySelector('.serial-status-dot')?.title.includes('500 ms')")
    const replugged = performance.now()
    await symlink(second, alias)
    await wait(connected, 1500)
    await ping('replugged')
    recovered('replugged', replugged)
    assert.equal(await ui(`Array.from({length: uxTerm.buffer.active.length}, (_, i) =>
        uxTerm.buffer.active.getLine(i).translateToString(true)).some(line => line.includes('scrollback'))`), true)
    assert.equal(await ui('window.serialResets'), resets)
    await closeTab()
    await unlink(alias)
    await recent(alias)
    await ui('probes.length = 0')
    for (let samples = 10; samples <= 60; samples += 10) {
        await wait(`probes.length >= ${samples}`, 7000)
        assert.equal(countFds(), 0)
    }
    await cadence('device_not_found', 500, 150, 61)
    await closeTab()
    const stopped = await ui('probes.length')
    await delay(1250)
    assert.equal(await ui('probes.length'), stopped)
    assert.equal(countFds(), 0)

    await quit(target)
}
