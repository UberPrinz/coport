import assert from 'node:assert/strict'
import { symlink, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { devtools } from './renderer.mjs'

export async function checkReviewCases ({
    target, run, device, second, alias, ui, wait, key, action, toolbar, switchPort, open, closeTab,
    connectMcp, select, connected, list, recent, event, ping, speedProbe,
}) {
    const pause = async () => {
        await wait("!!document.querySelector('[data-serial-action=pause]')")
        await action('pause')
        await wait("!!document.querySelector('[data-serial-action=resume]')")
    }
    await unlink(alias)
    await open('Isolated hotplug')
    await pause()
    await ui(`require('electron').ipcRenderer.emit('cli', null, { _: ['open'], directory: ${JSON.stringify(run)}, split: true }, '/', false)`)
    await wait("document.querySelector('serial-tab')?.closest('split-tab')?.querySelector('terminalTab') != null")
    await toolbar(['resume', 'retry'], 38400, 720)
    await pause()
    await switchPort(second)
    await closeTab()

    for (const trigger of ['button', 'Enter']) {
        await open('Isolated hotplug')
        await pause()
        const client = await connectMcp()
        try {
            const opening = await client.callTool({ name: 'open_serial', arguments: { path: device, baud: 57600 } })
            assert.ok(opening.structuredContent.session_id)
            await symlink(device, alias)
            if (trigger === 'button') {
                await action('retry')
            } else {
                await ui("document.querySelector('serial-tab textarea').focus()")
                await key('Enter', 'Enter', 0, '\r')
            }
            await wait("document.querySelector('.serial-conflict-bar')?.innerText.includes('57600')")
            for (const name of ['conflict-attach', 'conflict-replace']) {
                assert.equal(await ui(`document.querySelector('[data-serial-action="${name}"]').getBoundingClientRect().width > 0`), true)
            }
            await closeTab()
            await unlink(alias)
            console.log(JSON.stringify({ case: 'paused-retry-conflict', trigger, actions: ['attach', 'replace'] }))
        } finally {
            await client.close()
        }
    }

    await event('ux-attach-device')
    await ui(`(() => {
        window.gateNextAttach = true
        require('electron').ipcRenderer.once('coport-serial:ended', (_, e) => { window.heldEnd = e })
    })()`)
    await open('Isolated hotplug')
    const held = await wait('window.heldGeneration')
    assert.equal((await list())[0].generation, held)
    await event('ux-attach-loss')
    await wait(`window.heldEnd?.generation === ${JSON.stringify(held)} && heldEnd.reason === 'device_lost'`)
    await ui('window.releaseHeldAttach()')
    await wait("document.querySelector('.serial-status-dot')?.title.includes('500 ms')")
    await symlink(device, alias)
    await wait(connected, 1500)
    assert.notEqual((await list())[0].generation, held)
    await ping('attachRecovered')
    await closeTab()
    console.log(JSON.stringify({ case: 'device-loss-during-attach', held, recovered: true }))

    const legacy = '/dev/tty.coport-' + basename(run)
    await open('Isolated legacy path')
    await wait(`probes.some(p => p.config.port === ${JSON.stringify(legacy)} && p.error === 'device_not_found')`)
    await closeTab()

    const flow = await connectMcp()
    try {
        const opening = await flow.callTool({ name: 'open_serial', arguments: { path: device, flowControl: 'hardware' } })
        assert.ok(opening.structuredContent.session_id)
        await open('Isolated serial profile')
        const bar = await wait("document.querySelector('.serial-conflict-bar')?.innerText")
        assert.match(bar, /115200/)
        assert.match(bar, /8N1/)
        assert.match(bar, /RTS\/CTS/)
        const [active] = await list()
        const requested = await ui('probes.at(-1).config')
        for (const field of ['baudrate', 'databits', 'stopbits', 'parity', 'xon', 'xoff', 'xany']) {
            assert.equal(requested[field], active.config[field], field)
        }
        assert.equal(requested.rtscts, false)
        assert.equal(active.config.rtscts, true)
        console.log(JSON.stringify({ case: 'flow-only-conflict', rate: requested.baudrate, flow: 'RTS/CTS' }))
        await closeTab()
    } finally {
        await flow.close()
    }

    const name = 'Isolated serial profile'
    const saved = async () => {
        await key('e', 'KeyE', 4)
        // The saved entry follows Recent when both carry the same name.
        await select(name, true)
        await wait(connected)
        assert.equal((await list())[0].config.baudrate, 115200)
    }
    await speedProbe(12345)
    try {
        await saved()
        await ui(`(() => {
            const dialog = require('@electron/remote').dialog
            const original = dialog.showMessageBox
            dialog.showMessageBox = async (_, options) => {
                window.customPrompt = options.message
                return { response: 0, checkboxChecked: false }
            }
            window.restorePrompt = () => { dialog.showMessageBox = original }
        })()`)
        const [before] = await list()
        await action('baudrate')
        await wait("document.querySelector('.selector-header input')?.placeholder === 'Baud rate'")
        await devtools(target, 'Input.insertText', { text: '12345' })
        await wait("document.querySelector('.modal .active .title')?.textContent.includes('12345')")
        await key('Enter', 'Enter', 0, '\r')
        await wait('window.lastRateUpdate?.reply.result?.baudrate === 12345')
        assert.match(await ui('window.customPrompt'), /12345/)
        const receipt = await ui('window.lastRateUpdate')
        assert.equal(receipt.generation, before.generation)
        assert.equal(receipt.reply.result.configRevision, before.configRevision + 1)
        assert.equal(receipt.reply.result.persisted, true)
        const [after] = await list()
        assert.equal(after.generation, before.generation)
        assert.equal(after.config.baudrate, 12345)
        console.log(JSON.stringify({ case: 'toolbar-custom-speed', ...receipt }))
        await action('baudrate')
        await select('57600')
        await wait('window.lastRateUpdate?.reply.result?.baudrate === 57600')
        await closeTab()
    } finally {
        await ui('window.restorePrompt?.(); window.restoreSpeed()')
    }
    await recent(name)
    await wait(connected)
    assert.equal((await list())[0].config.baudrate, 57600)
    await closeTab()
    await saved()
    await closeTab()
    console.log(JSON.stringify({ case: 'saved-profile', recentBaud: 57600, explicitBaud: 115200, legacy }))
}

export async function checkSelectorKeys ({ device, second, ui, wait, key, refresh, connectMcp, closeTab, connected, list }) {
    await key('k', 'KeyK', 1)
    await refresh()
    const titles = "[...document.querySelectorAll('.modal .list-group-item .title')].map(i => i.textContent.trim())"
    const active = "document.querySelector('.modal .list-group-item.active .title')?.textContent.trim()"
    const before = await ui(titles)
    const selected = before.indexOf(device) > before.indexOf(second) ? device : second
    const initialIndex = before.indexOf(selected)
    assert.ok(initialIndex > 0 && before.includes(device) && before.includes(second))
    await ui("document.querySelector('.selector-header input').focus()")
    const startIndex = before.indexOf(await ui(active))
    assert.ok(startIndex >= 0)
    for (let i = startIndex; i !== initialIndex;) {
        await key('ArrowDown', 'ArrowDown')
        i = (i + 1) % before.length
        await wait(`${active} === ${JSON.stringify(before[i])}`)
    }
    assert.equal(await ui(active), selected)
    const client = await connectMcp()
    try {
        const opened = await client.callTool({ name: 'open_serial', arguments: { path: selected } })
        const generation = opened.structuredContent.session_id.toLowerCase()
        for (const [k, code, mods] of [['r', 'KeyR', 4], ['F5', 'F5', 0]]) {
            const scans = await ui('window.scans')
            await key(k, code, mods)
            await wait(`window.scans > ${scans} && !document.querySelector('.selector-refresh-btn').disabled`, 1000)
            const after = await ui(titles)
            assert.deepEqual(after.toSorted(), before.toSorted())
            assert.equal(after[0], selected)
            assert.equal(await ui(active), selected)
        }
        await key('Tab', 'Tab')
        await wait("document.activeElement.matches('.selector-refresh-btn')")
        const scans = await ui('window.scans')
        await key('Enter', 'Enter', 0, '\r')
        await wait(`window.scans > ${scans} && document.querySelector('.selector-refresh-btn')?.disabled === false`, 1000)
        assert.equal(await ui("document.querySelectorAll('serial-tab').length"), 0)
        await ui("document.querySelector('.selector-header input').focus()")
        await wait(`${active} === ${JSON.stringify(selected)} && document.activeElement.matches('.selector-header input')`)
        await key('Enter', 'Enter')
        await wait(connected)
        const [session] = await list()
        assert.equal(session.generation, generation)
        assert.equal(session.path, selected)
        assert.equal(session.uiAttached, true)
        await closeTab()
        console.log(JSON.stringify({ case: 'selector-keyboard', selected, beforeIndex: initialIndex, afterIndex: 0, keys: ['⌘R', 'F5', 'Tab Enter', 'Enter'] }))
    } finally {
        await client.close()
    }
}
