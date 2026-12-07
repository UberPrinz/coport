// Registers main-process error logging - must be first so it catches import-time errors
import { logMainError } from './errors'

import { app, ipcMain, Menu, dialog } from 'electron'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

// set userData Path on portable version
import './portable'

// set defaults of environment variables
import 'dotenv/config'
process.env.TABBY_PLUGINS ??= ''
// coport: Explicit user-data overrides isolate config, caches, plugins and IPC.
const isolatedDir = app.commandLine.getSwitchValue('user-data-dir')
const testHeadless = !!isolatedDir && process.env.COPORT_TEST_HEADLESS === '1'
if (isolatedDir) {
    const directory = resolve(isolatedDir)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    app.setPath('userData', directory)
    process.env.TABBY_CONFIG_DIRECTORY = directory
}
process.env.TABBY_CONFIG_DIRECTORY ??= app.getPath('userData')

process.setSourceMapsEnabled(true)
import './lru'
import { parseArgs } from './cli'
import { COPORT_URL_SCHEME, isCoportURL, isLegacyTabbyURL } from './urlHandler'
import { Application } from './app'
import electronDebug from 'electron-debug'
import { loadConfig } from './config'
// coport: Serial state belongs to the main process and survives renderer teardown.
import { SessionManager } from './coport/sessionManager'
import { SerialSettingsStore } from './coport/serialSettingsStore'
import { installSerialFileIpc } from './coport/serialFileIpc'
import { installSerialIpc } from './coport/serialIpc'
import { McpHost } from './coport/mcpHost'
import { AdbService } from './coport/adbService'
import { installAdbIpc } from './coport/adbIpc'
import { installFilePanelStateIpc } from './coport/filePanelStateIpc'

import { installLocalDirectoryIpc } from './coport/localDirectoryIpc'
import { createOpenDirectoryArgv, createOpenFileBatcher, createPendingOpenPaths } from './coport/openPathQueue'

const argv = parseArgs(process.argv, process.cwd(), app.getVersion())

// eslint-disable-next-line @typescript-eslint/init-declarations
let configStore: any

try {
    configStore = loadConfig()
} catch (err) {
    if (testHeadless) {
        logMainError('Could not read config', err)
    } else {
        dialog.showErrorBox('Could not read config', err.message)
    }
    app.exit(1)
}

process.mainModule = module

const application = new Application(configStore, testHeadless)
const serial = new SessionManager()
const adb = new AdbService(isolatedDir ? process.env.COPORT_TEST_ADB : undefined, configStore?.terminal?.environment)
const mcp = process.platform === 'darwin'
    ? new McpHost(serial, isolatedDir && process.env.COPORT_TEST_SOCKET
        ? process.env.COPORT_TEST_SOCKET : join(app.getPath('userData'), 'mcp.sock'), undefined, adb)
    : undefined
const background = process.argv.includes('--coport-background')

let quitting = false
let servicesStopped = false
let stopSerialTransfers: (() => Promise<void>) | undefined = undefined
let stopAdbTransfers: (() => Promise<void>) | undefined = undefined
async function stopSerial (): Promise<void> {
    try {
        await stopSerialTransfers?.()
    } finally {
        await serial.shutdown()
    }
}

// coport: Leave serial intact if the renderer cancels the quit request.
app.on('will-quit', event => {
    if (!servicesStopped) {
        event.preventDefault()
        if (!quitting) {
            quitting = true
            void Promise.allSettled([mcp?.stop(), stopSerial(), stopAdbTransfers?.()]).then(() => {
                servicesStopped = true
                app.quit()
            })
        }
    }
})

// coport: Isolated runs leave the host URL handler untouched.
if (isolatedDir) {
    console.info('[coport-protocol] skipped=isolated')
} else {
    let registered = false
    try {
        if (!process.defaultApp) {
            registered = app.setAsDefaultProtocolClient(COPORT_URL_SCHEME)
        } else if (process.argv.length >= 2) {
            registered = app.setAsDefaultProtocolClient(COPORT_URL_SCHEME, process.execPath, [process.argv[1]])
        }
    } catch {
        // Protocol registration is best effort.
    }
    console.info(`[coport-protocol] register scheme=${COPORT_URL_SCHEME} ok=${registered}`)

    let wasDefault = false
    let removed = false
    try {
        wasDefault = app.isDefaultProtocolClient('tabby')
        if (wasDefault) {
            removed = app.removeAsDefaultProtocolClient('tabby')
        }
    } catch {
        // An OS error must not block startup.
    }
    console.info(`[coport-protocol] legacy scheme=tabby wasDefault=${wasDefault} removed=${removed}`)
}

ipcMain.on('app:new-window', () => {
    application.newWindow()
})

process.on('uncaughtException', err => {
    application.broadcast('uncaughtException', err)
})

if (argv.d && !testHeadless) {
    electronDebug({
        isEnabled: true,
        showDevTools: true,
        devToolsMode: 'undocked',
    })
}

const pendingOpenPaths = createPendingOpenPaths()
let initialOpenUrl: string | undefined = undefined
let initialCliDispatched = false
let finishStartup: (() => void) | undefined = undefined
const startupComplete = new Promise<void>(done => { finishStartup = done })

const openFiles = createOpenFileBatcher(paths => {
    if (!initialCliDispatched) {
        pendingOpenPaths.append(paths)
    } else if (!quitting) {
        void startupComplete.then(() => {
            if (!quitting) {
                return application.handleSecondInstance(createOpenDirectoryArgv(paths), process.cwd(), 'open-file')
            }
            return undefined
        })
            .catch(error => logMainError('Could not open files', error))
    }
})

async function start (): Promise<void> {
    if (process.platform === 'darwin') {
        if (testHeadless) {
            app.dock?.hide()
        } else {
            app.dock?.setMenu(Menu.buildFromTemplate([
                {
                    label: 'New window',
                    click () {
                        void application.newWindow()
                    },
                },
            ]))
        }
    }

    try {
        application.init()
        const serialSettings = new SerialSettingsStore(join(app.getPath('userData'), 'coport-serial-settings.json'))
        stopSerialTransfers = installSerialFileIpc(installSerialIpc(serial, serialSettings, testHeadless))
        stopAdbTransfers = installAdbIpc(adb)
        installFilePanelStateIpc()
        installLocalDirectoryIpc(isolatedDir)
        await mcp?.start()
        console.log('coport: ready')
        const cwd = process.cwd()
        if (background) {
            await openFiles.whenIdle()
            const { initialPaths } = pendingOpenPaths.take(false)
            initialCliDispatched = true
            if (initialPaths.length) {
                void application.handleSecondInstance(createOpenDirectoryArgv(initialPaths), cwd, 'open-file')
                    .catch(error => logMainError('Could not open files', error))
            }
            return
        }

        const options = { hidden: argv.hidden }
        await application.ensureWindowReady(options)
        await openFiles.whenIdle()
        const { initialPaths, followUpPaths } = pendingOpenPaths.take(!!argv._.length || process.argv.some(isCoportURL) || process.argv.some(isLegacyTabbyURL))
        initialCliDispatched = true
        if (initialPaths.length) {
            await application.dispatchCliArguments(createOpenDirectoryArgv(initialPaths), cwd, false, 'open-file', options)
        } else {
            const urlSource = initialOpenUrl === (process.argv.find(isCoportURL) ?? process.argv.find(isLegacyTabbyURL)) && initialOpenUrl !== undefined
                ? 'open-url' : 'argv'
            await application.dispatchCliArguments(process.argv, cwd, false, undefined, options, urlSource)
        }
        if (followUpPaths.length) {
            await application.dispatchCliArguments(createOpenDirectoryArgv(followUpPaths), cwd, true, 'open-file', options)
        }
    } catch (err) {
        await mcp?.stop()
        logMainError('Failed to start Coport', err)
        if (!background && !testHeadless) {
            dialog.showErrorBox('Coport failed to start', String(err?.stack ?? err))
        }
        app.exit(1)
    }
}

app.once('ready', () => {
    void start().finally(finishStartup)
})

app.on('open-file', (event, filePath) => {
    event.preventDefault()
    if (!quitting) {
        openFiles.enqueue(filePath)
    }
})

app.on('activate', async () => {
    if (!app.isReady() || (!initialCliDispatched && !background)) {
        return
    }
    await startupComplete
    await openFiles.whenIdle()
    if (!quitting) {
        const window = await application.ensureWindowReady()
        await window.present()
    }
})

// Handle URL scheme on macOS.
app.on('open-url', async (event, url) => {
    event.preventDefault()
    if (!initialCliDispatched && !background && !application.hasWindows()) {
        initialOpenUrl ??= url
        process.argv.push(url)
    } else {
        await startupComplete
        if (!quitting) {
            await application.handleSecondInstance([url], process.cwd(), 'open-url')
        }
    }
})

app.on('second-instance', async (_event, newArgv, cwd) => {
    // coport: A shim launch must not reveal any windows.
    if (!newArgv.includes('--coport-background')) {
        await startupComplete
        if (!quitting) {
            await application.handleSecondInstance(newArgv, cwd)
        }
    }
})

if (!app.requestSingleInstanceLock()) {
    app.quit()
    app.exit(0)
}
