import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import yaml from 'js-yaml'
import { devtools, evaluate, renderer, waitFor, watch } from './renderer.mjs'

const exec = promisify(execFile)
const bundle = resolve(process.argv[2] ?? 'dist/mac-arm64/Coport.app')
const value = flag => {
    const index = process.argv.indexOf(flag, 3)
    return index === -1 ? undefined : process.argv[index + 1]
}
const evidence = resolve(value('--evidence-dir') ?? 'dist/standalone-evidence')
const repository = 'https://github.com/UberPrinz/coport'
const releases = 'https://api.github.com/repos/UberPrinz/coport/releases'
const releasePage = releases + '?page=1'
const fixture = new URL('../../../dist/coport-m1/plugins/tabby-coport-fixture/', import.meta.url)
const binary = join(bundle, 'Contents/MacOS/Coport')
const testHeadless = process.env.COPORT_TEST_HEADLESS ?? '1'
async function bundleVersion (bundle) {
    const { stdout } = await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(bundle, 'Contents/Info.plist')])
    return JSON.parse(stdout).CFBundleShortVersionString
}
const version = await bundleVersion(bundle)
const { version: baseVersion } = JSON.parse(await readFile(new URL('../../../app/package.json', import.meta.url), 'utf8'))
assert.match(baseVersion, /^\d+\.\d+\.\d+$/)
assert.match(version, new RegExp(`^${baseVersion.split('.').join('\\.')}(-dev\\.g[0-9a-f]{8})?$`))
await mkdir(evidence, { recursive: true })

const save = (file, data) => writeFile(join(evidence, file), JSON.stringify(data, null, 2) + '\n')
const call = (target, fn, ...args) => evaluate(target, '(' + fn + ')(...' + JSON.stringify(args) + ')')
const until = (target, fn, ...args) => waitFor(() => call(target, fn, ...args))
const screenshot = async (target, name) => {
    const { data } = await devtools(target, 'Page.captureScreenshot', { format: 'png' })
    await writeFile(join(evidence, name + '.png'), Buffer.from(data, 'base64'))
}
const click = (target, selector, text) => until(target, (selector, text) => {
    const element = [...document.querySelectorAll(selector)].find(e => e.getClientRects().length && e.textContent.toLowerCase().includes(text.toLowerCase()))
    element?.click()
    return !!element
}, selector, text)
const setupDOM = target => call(target, () => {
    window.component = element => {
        if (!element) return null
        // Production Angular omits debug utilities from window.ng.
        const context = require('@angular/core').ɵgetLContext(element)
        const node = context?.lView?.[1]?.data?.[context.nodeIndex]
        return node ? context.lView[node.directiveStart + node.componentOffset] : null
    }
    window.toolbar = title => {
        const button = [...document.querySelectorAll('.tab-bar button')].find(element => {
            const context = require('@angular/core').ɵgetLContext(element)
            const node = context?.lView?.[1]?.data?.[context.nodeIndex]
            return node && context.lView.slice(node.directiveStart, node.directiveEnd)
                .some(directive => directive?.ngbTooltip === title)
        })
        button?.click()
        return !!button
    }
})
const ready = async target => {
    await until(target, () => !!document.querySelector('[data-coport-tabbar-drop]'))
    await setupDOM(target)
    await until(target, () => component(document.querySelector('app-root'))?.ready)
}
const settings = (target, label = 'Settings') => until(target, label => toolbar(label), label)
const openMain = (target, source, ...args) => call(target, (source, args) => {
    // Inspect this test instance through its existing Electron remote bridge.
    const remote = require('@electron/remote')
    return remote.getGlobal('process').getBuiltinModule('vm').runInThisContext('(' + source + ')')(remote.getCurrentWindow(), ...args)
}, String(source), args)

async function isolated (label, config, scenario, options = {}) {
    const profile = await mkdtemp('/tmp/cp-standalone-')
    const env = {
        ...process.env, COPORT_TEST_HEADLESS: testHeadless, TABBY_PLUGINS: '', COPORT_TEST_SOCKET: join(profile, 'mcp.sock'),
        COPORT_TEST_ADB: join(profile, 'no-adb'), TABBY_CONFIG_DIRECTORY: profile,
    }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'TABBY_DEV', 'COPORT_TEST_AUTOSTART_APP']) delete env[key]
    const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0']
    let app, target, logs = ''
    const log = data => { logs += data }
    async function stop () {
        if (!app || app.exitCode !== null || app.signalCode !== null || !app.pid) return
        const exit = once(app, 'exit')
        app.kill('SIGTERM')
        if (!await Promise.race([exit, delay(3000, false)])) {
            app.kill('SIGKILL')
            await exit
        }
    }
    async function launch (...argv) {
        await rm(join(profile, 'DevToolsActivePort'), { force: true })
        app = spawn(binary, [...args, ...argv], { env })
        app.on('error', log)
        app.stdout.on('data', log)
        app.stderr.on('data', log)
        const port = await waitFor(async () => Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]))
        target = await waitFor(() => renderer(port))
        return target
    }
    const writeConfig = data => writeFile(join(profile, 'config.yaml'), yaml.dump({
        version: 8, language: 'en-US', ...data, terminal: { autoOpen: false, ...data.terminal },
    }))
    try {
        await writeConfig(config)
        await options.prepare?.(profile)
        return await scenario({
            launch, stop, profile, writeConfig,
            sendInstance: arg => exec(binary, [args[0], arg], { env, timeout: 10000 }),
            logs: () => logs,
        })
    } catch (error) {
        if (target) {
            const snapshot = await call(target, () => document.body?.innerText.slice(0, 12000)).catch(() => null)
            await save(label + '-failure-dom.json', snapshot)
            await screenshot(target, label + '-failure').catch(() => null)
        }
        throw error
    } finally {
        await stop()
        await writeFile(join(evidence, label + '.log'), logs)
        await rm(profile, { recursive: true, force: true })
    }
}

async function logo (target, selector) {
    const source = await readFile(new URL('../../../app/assets/logo.svg', import.meta.url))
    const bytes = await call(target, selector => {
        const element = document.querySelector(selector + ' .tabby-logo')
        const url = getComputedStyle(element).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]
        if (!url) throw new Error('Logo background is missing')
        if (url.startsWith('data:')) {
            const [header, data] = url.split(/,(.*)/s)
            return header.includes(';base64') ? data : Buffer.from(decodeURIComponent(data)).toString('base64')
        }
        const fileURLToPath = require('url').fileURLToPath
        return require('fs').readFileSync(fileURLToPath(new URL(url, location.href))).toString('base64')
    }, selector)
    assert.deepEqual(Buffer.from(bytes, 'base64'), source)
}

const forbiddenUI = /\btabby\b|analytics|telemetry|discord|help translate|config sync|cloud sync|遥测|分析数据|协助翻译|云同步|配置同步|1\.0\.2\b/i
async function screen (target, name, selector, expected) {
    const body = await until(target, (selector, pattern, flags) => {
        const text = document.querySelector(selector)?.innerText
        return text && new RegExp(pattern, flags).test(text) && text
    }, selector, expected.source, expected.flags)
    assert.doesNotMatch(body, forbiddenUI, name)
    await screenshot(target, name)
    return body
}

async function splash (target, name) {
    await openMain(target, window => {
        const contents = window.webContents
        const send = contents.send
        contents.send = function (channel, ...args) {
            if (channel !== 'start') return send.call(this, channel, ...args)
            this.send = send
            globalThis.resumeCoportFixture = () => { delete globalThis.resumeCoportFixture; send.call(contents, channel, ...args) }
        }
    })
    await devtools(target, 'Page.reload', {})
    await screen(target, name, '.preload-logo', /^Coport$/m)
    await logo(target, '.preload-logo')
    await openMain(target, () => { globalThis.resumeCoportFixture() })
}

async function installFixture (profile, broken = false) {
    const destination = join(profile, 'plugins/node_modules/tabby-coport-fixture')
    await cp(fixture, destination, { recursive: true })
    if (broken) {
        // A constructor failure reaches bootstrap's fallback even in Angular production mode.
        await writeFile(join(destination, 'dist/index.js'), `
const { NgModule } = require('@angular/core')
exports.default = NgModule({})(class BrokenCoportFixture {
    constructor () { throw new Error('Coport fixture initialization failed') }
})
`)
    }
}

const locales = {
    'en-US': { welcome: /Thank you for downloading Coport/, automatic: 'Automatic', settings: 'Settings',
        application: /Application settings/, close: 'Close and never show again', safe: /Coport could not start/,
        vault: 'Vault', unlock: /Vault is locked/, showVault: 'Show vault contents' },
    'zh-CN': { welcome: /感谢您下载 Coport/, automatic: '自动', settings: '设置',
        application: /应用程序设置|应用设置/, close: '关闭且不再提示', safe: /Coport 无法|Coport 未能/,
        vault: '保险库', unlock: /保险库已锁定/, showVault: '显示保险库内容' },
}
const clean = (target) => call(target, () => !window.safeModeReason && !document.querySelector('ngb-modal-window, .toast-error'))

function encryptedVault () {
    const salt = randomBytes(8)
    const iv = randomBytes(16)
    const key = pbkdf2Sync('fixture-passphrase', salt, 100000, 32, 'sha512')
    const cipher = createCipheriv('aes-256-cbc', key, iv)
    return {
        version: 1, keySalt: salt.toString('hex'), iv: iv.toString('hex'),
        contents: Buffer.concat([cipher.update(JSON.stringify({ secrets: [] })), cipher.final()]).toString('base64'),
    }
}

async function brandUI () {
    const snapshots = {}
    for (const [language, labels] of Object.entries(locales)) {
        const prefix = 'brand-' + language
        snapshots[language] = await isolated(prefix, { language, enableWelcomeTab: true, vault: encryptedVault() }, async ({ launch, logs }) => {
            const target = await launch()
            await ready(target)
            await splash(target, prefix + '-splash')
            await ready(target)
            const welcome = await screen(target, prefix + '-welcome', 'welcome-page', labels.welcome)
            await logo(target, 'welcome-page')
            const languages = selector => call(target, selector => [...document.querySelectorAll(selector + ' select option')].map(e => e.textContent.trim()), selector)
            assert.deepEqual(await languages('welcome-page'), [labels.automatic, 'English', '简体中文'])
            await click(target, 'welcome-page button', labels.close)
            const start = await screen(target, prefix + '-start', 'start-page', /Coport/)
            await logo(target, 'start-page')
            assert.equal(await call(target, () => document.querySelector('start-page footer .form-control-static').innerText.split(/[:：]\s*/).at(-1)), version)
            const title = await call(target, () => require('@electron/remote').getCurrentWindow().getTitle())
            assert.equal(title, 'Coport')
            await settings(target, labels.settings)
            const appSettings = await screen(target, prefix + '-settings', 'settings-tab', labels.application)
            assert.equal(await call(target, () => document.querySelector('settings-tab .logo-area .text-muted').innerText), version)
            await logo(target, 'settings-tab')
            assert.deepEqual(await languages('settings-tab'), [labels.automatic, 'English', '简体中文'])
            const nav = await call(target, () => [...document.querySelectorAll('settings-tab .nav-link')].map(e => e.id))
            assert.ok(nav.length > 3)
            assert.ok(!nav.some(id => id.includes('config-sync')))
            const windowState = await call(target, () => {
                const { app, getCurrentWindow } = require('@electron/remote')
                const window = getCurrentWindow()
                return { visible: window.isVisible(), focusable: window.isFocusable(), focused: window.isFocused(), dockVisible: app.dock.isVisible() }
            })
            let tray = null
            if (testHeadless === '1') {
                tray = await waitFor(() => logs().match(/\[coport-test\] tray tooltip: (.+)/)?.[1])
                assert.equal(tray, 'Coport ' + version)
                assert.deepEqual(windowState, { visible: false, focusable: false, focused: false, dockVisible: false })
            } else {
                assert.equal(windowState.visible, true)
            }
            await click(target, 'settings-tab .nav-link', labels.vault)
            await click(target, 'vault-settings-tab button', labels.showVault)
            const vault = await screen(target, prefix + '-vault', 'ngb-modal-window', labels.unlock)
            assert.match(vault, /Coport/)
            return { welcome, start, appSettings, vault, title, tray, nav, windowState }
        })
        snapshots[language].safeMode = await isolated(prefix + '-safe', { language, enableWelcomeTab: false }, async ({ launch }) => {
            const target = await launch()
            const modal = await screen(target, prefix + '-safe', 'ngb-modal-window', labels.safe)
            assert.match(modal, /Coport fixture initialization failed/)
            return modal
        }, { prepare: profile => installFixture(profile, true) })
    }
    await save('brand-ui.json', { version, snapshots })
}

async function urls () {
    const report = await isolated('url', { enableWelcomeTab: false }, async ({ launch, profile, sendInstance, logs }) => {
        const cold = join(profile, 'cold start')
        const warm = join(profile, 'second instance')
        const old = join(profile, 'legacy')
        for (const path of [cold, warm, old]) await mkdir(path)
        const link = (scheme, path) => scheme + '://open?directory=' + encodeURIComponent(path) + '&new-tab=true'
        const target = await launch(link('coport', cold))
        await ready(target)
        const cwd = path => until(target, path => [...document.querySelectorAll('terminaltab')].some(e => {
            const tab = component(e)
            return tab?.profile?.type === 'local' && tab.profile.options.cwd === path && tab.session?.open
        }), path)
        const tabs = () => call(target, () => component(document.querySelector('app-root')).app.tabs.length)
        await cwd(cold)
        const firstCount = await tabs()
        await sendInstance(link('coport', warm))
        await cwd(warm)
        const count = await tabs()
        assert.equal(count, firstCount + 1)
        await sendInstance(link('tabby', old))
        await waitFor(() => /source=second-instance reason=legacy_scheme/.test(logs()))
        assert.equal(await tabs(), count)
        await screenshot(target, 'url')
        return { cold, warm, tabs: count, legacyRejected: true }
    })
    await save('url.json', report)
}

async function legacyConfig () {
    const report = await isolated('legacy-config', { enableWelcomeTab: false }, async ({ launch, stop, writeConfig }) => {
        const preflight = await launch()
        await ready(preflight)
        assert.equal(await call(preflight, () => {
            localStorage.setItem('analyticsUserID', 'legacy-id')
            localStorage.setItem('installEventSent', 'true')
            return localStorage.getItem('analyticsUserID')
        }), 'legacy-id')
        // Flush Chromium's DOM storage before the first launch with the legacy config.
        await openMain(preflight, window => {
            window.webContents.session.flushStorageData()
        })
        await stop()
        await writeConfig({
            enableAnalytics: true, configSync: { host: 'https://api.tabby.sh', token: 'tok', auto: true },
            language: 'ja-JP', terminal: { colorScheme: { name: 'Tabby Default' } }, enableWelcomeTab: true,
        })
        const target = await launch()
        const network = []
        const runtimeErrors = []
        const cdp = await watch(target, event => {
            if (event.method === 'Network.requestWillBeSent') network.push(event.params.request.url)
            if (event.method === 'Runtime.exceptionThrown') runtimeErrors.push(event.params.exceptionDetails.text)
        })
        try {
            await cdp.send('Network.enable')
            await cdp.send('Runtime.enable')
            const start = performance.now()
            await ready(target)
            await until(target, () => document.querySelector('welcome-page')?.innerText.includes('Thank you for downloading Coport'))
            await settings(target)
            const migrated = await call(target, () => {
                const config = component(document.querySelector('settings-tab')).config
                return {
                    analyticsUserID: localStorage.getItem('analyticsUserID'), installEventSent: localStorage.getItem('installEventSent'),
                    color: config.store.terminal.colorScheme.name, version: config.store.version,
                }
            })
            assert.deepEqual(migrated, { analyticsUserID: null, installEventSent: null, color: 'Coport Default', version: 8 })
            await click(target, 'settings-tab button', "What's new")
            await until(target, () => !!document.querySelector('release-notes-tab'))
            await delay(Math.max(0, 30000 - (performance.now() - start)))
            await cdp.send('Runtime.evaluate', { expression: 'true' }) // Confirm the subscription stayed connected.
            const startupResources = await call(target, () => performance.getEntriesByType('resource').map(entry => entry.name))
            const external = [...new Set([...startupResources, ...network].filter(url => /^https?:/i.test(url)))]
            assert.ok(external.includes(releasePage), 'Missing release request in network evidence')
            assert.deepEqual(external.filter(url => url !== releasePage), [])
            assert.deepEqual(runtimeErrors, [])
            assert.equal(await clean(target), true)
            await screenshot(target, 'legacy-config')
            return { migrated, monitoredMs: Math.round(performance.now() - start), external, runtimeErrors }
        } finally {
            cdp.close()
            await save('legacy-config-requests.json', { network, runtimeErrors })
        }
    })
    await save('legacy-config.json', report)
}

async function links () {
    const report = await isolated('links', { enableWelcomeTab: false }, async ({ launch }) => {
        const target = await launch()
        await ready(target)
        await settings(target)
        await call(target, () => {
            const { platform } = component(document.querySelector('settings-tab'))
            window.fixtureLinks = []
            platform.openExternal = async url => { fixtureLinks.push(url) }
        })
        const requested = []
        const interceptions = []
        const cdp = await watch(target, event => {
            if (event.method === 'Network.requestWillBeSent' && event.params.request.url.startsWith(releases)) {
                requested.push(event.params.request.url)
            }
            if (event.method === 'Fetch.requestPaused') {
                interceptions.push(cdp.send('Fetch.fulfillRequest', {
                    requestId: event.params.requestId, responseCode: 200,
                    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from('[]').toString('base64'),
                }))
            }
        })
        try {
            await cdp.send('Network.enable')
            await cdp.send('Fetch.enable', { patterns: [{ urlPattern: releasePage }] })
            await click(target, 'settings-tab button', 'Source code')
            await click(target, 'settings-tab button', 'Report a problem')
            await click(target, 'settings-tab button', "What's new")
            await until(target, () => document.querySelector('release-notes-tab')?.innerText.includes('No release notes yet'))
            await click(target, 'release-notes-tab button', 'Open on GitHub')
            await call(target, () => {
                const element = document.querySelector('release-notes-tab')
                for (let i = 0; i < 5; i++) {
                    element.dispatchEvent(new Event('scroll'))
                    component(element).onScrolled()
                }
            })
            await delay(500)
            await Promise.all(interceptions)
            assert.deepEqual(requested, [releasePage])
            const opened = await call(target, () => fixtureLinks)
            assert.equal(opened.length, 3)
            assert.equal(opened[0], repository)
            assert.ok(opened[1].startsWith(repository + '/issues/new?'))
            assert.ok(new URL(opened[1]).searchParams.get('body').includes(version))
            assert.equal(opened[2], repository + '/releases')
            await screenshot(target, 'links-empty-releases')
            return { opened, requested, response: 'fixture HTTP 200 with zero releases' }
        } finally {
            cdp.close()
        }
    })
    await save('links.json', report)
}

const openPlugins = async target => {
    await settings(target)
    await click(target, 'settings-tab .nav-link', 'Plugins')
}
const installed = async target => {
    await click(target, 'settings-tab .nav-tabs .nav-link', 'Installed')
    return until(target, () => {
        const names = [...document.querySelectorAll('settings-tab ngb-accordion strong')].map(e => e.innerText)
        return names.length && names
    })
}

async function pluginsSearch () {
    const report = await isolated('plugins-search', { enableWelcomeTab: false }, async ({ launch }) => {
        const target = await launch()
        await ready(target)
        await openPlugins(target)
        const results = []
        const cdp = await watch(target, event => {
            if (event.method !== 'Network.responseReceived') return
            const { requestId, response } = event.params
            const url = new URL(response.url)
            if (url.hostname === 'registry.npmjs.com' && url.searchParams.get('text') === 'keywords:tabby-plugin serial') {
                results.push({ requestId, status: response.status })
            }
        })
        try {
            await cdp.send('Network.enable')
            await until(target, () => {
                const input = document.querySelector('input[placeholder="Search plugins"]')
                if (!input) return false
                input.value = 'serial'
                input.dispatchEvent(new Event('input', { bubbles: true }))
                return true
            })
            const start = performance.now()
            const matches = await waitFor(async () => {
                const response = results.at(-1)
                if (response?.status !== 200) return false
                const payload = await cdp.send('Network.getResponseBody', { requestId: response.requestId })
                const items = JSON.parse(payload.base64Encoded ? Buffer.from(payload.body, 'base64').toString() : payload.body)
                const names = await call(target, () => [...document.querySelectorAll('settings-tab ngb-accordion strong')].map(e => e.innerText))
                const matches = items.objects.map(item => item.package.name)
                    .filter(name => name.startsWith('tabby-') && names.includes(name.slice(6)))
                return matches.length && matches
            }, 15000).catch(error => { throw new Error('No npm tabby-plugin results for serial within 15 seconds', { cause: error }) })
            const elapsedMs = Math.round(performance.now() - start)
            await screenshot(target, 'plugins-search')
            const names = await installed(target)
            assert.ok(!names.includes('web'))
            return { matches, installed: names, elapsedMs }
        } finally {
            cdp.close()
        }
    })
    await save('plugins-search.json', report)
}

async function pluginsLoad () {
    const report = await isolated('plugins-load', { enableWelcomeTab: false }, async ({ profile, launch, stop }) => {
        const first = await launch()
        await ready(first)
        await stop()
        await installFixture(profile)
        const target = await launch()
        await ready(target)
        assert.equal(await clean(target), true)
        await until(target, () => toolbar('Coport fixture toolbar button'))
        assert.equal(await call(target, () => document.body.dataset.coportFixture), 'activated')
        await openPlugins(target)
        const names = await installed(target)
        assert.ok(names.includes('coport-fixture'))
        await screenshot(target, 'plugins-load')
        return { installed: names, fixtureButtonActivated: true }
    })
    await save('plugins-load.json', report)
}

async function launchservices () {
    // Query only. The caller installs and starts the intended bundle separately.
    const processCheck = async (cmd, args) => {
        try { return (await exec(cmd, args)).stdout } catch (error) {
            if (error.code === 1) return error.stdout
            throw error
        }
    }
    const processes = await processCheck('/usr/bin/pgrep', ['-fl', 'Coport'])
    const serial = (await readdir('/dev')).filter(name => /^cu\.(usbserial-|wchusbserial)/.test(name))
    const locks = serial.length ? await processCheck('/usr/sbin/lsof', serial.map(name => join('/dev', name))) : ''
    const installedVersion = await bundleVersion('/Applications/Coport.app')
    assert.equal(installedVersion, version, 'Install the bundle being validated before checking LaunchServices')
    const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', [
        "ObjC.import('CoreServices')",
        "const handler = scheme => ObjC.unwrap($.LSCopyDefaultHandlerForURLScheme($(scheme))) || null",
        "JSON.stringify({ coport: handler('coport'), tabby: handler('tabby') })",
    ].join('\n')])
    const handlers = JSON.parse(stdout)
    await save('launchservices.json', { processes, locks, handlers, installedVersion })
    assert.equal(handlers.coport, 'io.github.uberprinz.coport')
    assert.notEqual(handlers.tabby, 'io.github.uberprinz.coport')
}

const scenarios = {
    'brand-ui': brandUI, url: urls, 'legacy-config': legacyConfig,
    links, 'plugins-search': pluginsSearch, 'plugins-load': pluginsLoad, launchservices,
}
const selected = value('--scenario')?.split(',') ?? Object.keys(scenarios).filter(name => name !== 'launchservices')
for (const name of selected) assert.ok(Object.hasOwn(scenarios, name), 'Unknown scenario: ' + name)
const results = []
for (const name of selected) {
    const start = performance.now()
    try {
        await scenarios[name]()
        results.push({ name, passed: true, elapsedMs: Math.round(performance.now() - start) })
        console.log(name + ' PASS')
    } catch (error) {
        results.push({ name, passed: false, elapsedMs: Math.round(performance.now() - start), error: String(error) })
        console.error(name + ' FAIL', error)
        process.exitCode = 1
    }
}
await save('standalone-app.json', { bundle, version, results })
