import * as glasstron from 'glasstron'
import { Subject, Observable, debounceTime, firstValueFrom, merge } from 'rxjs'
import { BrowserWindow, app, ipcMain, Rectangle, Menu, screen, BrowserWindowConstructorOptions, TouchBar, nativeImage, WebContents, nativeTheme, type IpcMainEvent } from 'electron'
import ElectronConfig = require('electron-config')
import { enable as enableRemote } from '@electron/remote/main'
import * as path from 'path'
import macOSRelease from 'macos-release'
import { compare as compareVersions } from 'compare-versions'

import type { Application } from './app'
import { parseArgs } from './cli'
import { CoportUrlSource, isCoportURL, isLegacyTabbyURL, parseCoportURL } from './urlHandler'
import { isWindowsBuild } from './windows'
import { acceptsExternalOpen } from './coport/openPathQueue'


export interface WindowOptions {
    hidden?: boolean
}

type GlasstronWindow = BrowserWindow & {
    blurType?: string | null
    setBlur?: (_: boolean) => void
}

const isWindows11 = isWindowsBuild(22621)

const macOSVibrancyType: any = process.platform === 'darwin' ? compareVersions(macOSRelease().version || '0.0', '10.14', '>=') ? 'fullscreen-ui' : 'dark' : null

const activityIcon = nativeImage.createFromPath(`${app.getAppPath()}/assets/activity.png`)

export class Window {
    ready: Promise<void>
    isMainWindow = false
    webContents: WebContents
    private visible = new Subject<boolean>()
    private closed = new Subject<void>()
    private window?: GlasstronWindow
    private windowConfig: ElectronConfig
    private windowBounds?: Rectangle
    private closing = false
    private closeApproved = false
    private closeRequested = new Subject<void>()
    private nextCliDelivery = 0
    private cliDeliveries = new Map<number, (handled: boolean) => void>()
    private lastVibrancy: { enabled: boolean, type?: string } | null = null
    private disableVibrancyWhileDragging = false
    private touchBarControl: any
    private isFluentVibrancy = false
    private dockHidden = false

    get visible$ (): Observable<boolean> { return this.visible }
    get closed$ (): Observable<void> { return this.closed }
    get isClosing (): boolean { return this.closing }

    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    constructor (private application: Application, private configStore: any, _options?: WindowOptions) {
        const options = _options ?? {}

        this.windowConfig = new ElectronConfig({ name: 'window' })
        this.windowBounds = this.windowConfig.get('windowBoundaries')

        const maximized = this.windowConfig.get('maximized')
        const bwOptions: BrowserWindowConstructorOptions = {
            width: 800,
            height: 600,
            title: app.name, // coport: Use the packaged product name.
            minWidth: 400,
            minHeight: 300,
            webPreferences: {
                nodeIntegration: true,
                backgroundThrottling: false,
                contextIsolation: false,
            },
            maximizable: true,
            frame: false,
            show: false,
            ...(application.testHeadless ? { focusable: false, paintWhenInitiallyHidden: true } : {}),
            backgroundColor: '#00000000',
            acceptFirstMouse: true,
        }

        if (this.windowBounds) {
            Object.assign(bwOptions, this.windowBounds)
            const closestDisplay = screen.getDisplayNearestPoint( { x: this.windowBounds.x, y: this.windowBounds.y } )

            const [left1, top1, right1, bottom1] = [this.windowBounds.x, this.windowBounds.y, this.windowBounds.x + this.windowBounds.width, this.windowBounds.y + this.windowBounds.height]
            const [left2, top2, right2, bottom2] = [closestDisplay.bounds.x, closestDisplay.bounds.y, closestDisplay.bounds.x + closestDisplay.bounds.width, closestDisplay.bounds.y + closestDisplay.bounds.height]

            if ((left2 > right1 || right2 < left1 || top2 > bottom1 || bottom2 < top1) && !maximized) {
                bwOptions.x = closestDisplay.bounds.width / 2 - bwOptions.width! / 2
                bwOptions.y = closestDisplay.bounds.height / 2 - bwOptions.height! / 2
            }
        }

        if (this.configStore.appearance?.frame === 'native') {
            bwOptions.frame = true
        } else {
            bwOptions.titleBarStyle = 'hidden'
            if (process.platform === 'win32') {
                bwOptions.titleBarOverlay = {
                    color: '#00000000',
                }
            }
        }

        if (process.platform === 'darwin') {
            bwOptions.visualEffectState = 'active'
        }

        if (process.platform === 'darwin' || isWindows11) {
            this.window = new BrowserWindow(bwOptions) as GlasstronWindow
        } else {
            this.window = new glasstron.BrowserWindow(bwOptions) as GlasstronWindow
        }

        if (application.testHeadless) {
            this.window.setIgnoreMouseEvents(true)
        }
        this.webContents = this.window.webContents

        this.window.webContents.once('did-finish-load', () => {
            if (process.platform === 'darwin') {
                this.window!.setVibrancy(macOSVibrancyType)
            } else if (process.platform === 'win32' && this.configStore.appearance?.vibrancy) {
                this.setVibrancy(true)
            }

            this.setDarkMode(this.configStore.appearance?.colorSchemeMode ?? 'dark')

            if (!options.hidden && !application.testHeadless) {
                if (maximized) {
                    this.window!.maximize()
                } else {
                    this.window!.show()
                }
                this.window!.focus()
                this.window!.moveTop()
                application.focus()
            }
        })

        this.window.on('blur', () => {
            if (
                (this.configStore.appearance?.dock ?? 'off') !== 'off' &&
                this.configStore.appearance?.dockHideOnBlur &&
                !BrowserWindow.getFocusedWindow() &&
                this.window?.isEnabled()
            ) {
                this.hide()
            }
        })

        enableRemote(this.window.webContents)

        this.window.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'))

        this.window.webContents.setVisualZoomLevelLimits(1, 1)
        this.window.webContents.setZoomFactor(1)
        this.window.webContents.session.setPermissionCheckHandler(() => true)
        this.window.webContents.session.setDevicePermissionHandler(() => true)
        this.window.webContents.session.setSpellCheckerEnabled(false)

        if (process.platform === 'darwin') {
            this.touchBarControl = new TouchBar.TouchBarSegmentedControl({
                segments: [],
                change: index => this.send('touchbar-selection', index),
            })
            this.window.setTouchBar(new TouchBar({
                items: [this.touchBarControl],
            }))
        } else {
            this.window.setMenu(null)
        }

        this.setupWindowManagement()
        // coport: Updates are managed outside the application.

        this.ready = new Promise(resolve => {
            const onReady = (event: IpcMainEvent) => {
                if (event.sender === this.webContents) {
                    ipcMain.removeListener('app:ready', onReady)
                    resolve()
                }
            }
            ipcMain.on('app:ready', onReady)
            this.closed$.subscribe(() => {
                ipcMain.removeListener('app:ready', onReady)
                resolve()
            })
        })

        this.webContents.ipc.on('cli:handled', (event, id: number) => {
            if (event.senderFrame === this.webContents.mainFrame) {
                this.cliDeliveries.get(id)?.(true)
            }
        })
        this.webContents.on('render-process-gone', () => {
            if (this.cliDeliveries.size) {
                this.window?.destroy()
            }
        })
    }

    waitForReadyOrClosing (): Promise<void> {
        return firstValueFrom(merge(this.ready, this.closeRequested))
    }

    makeMain (): void {
        this.isMainWindow = true
        this.window?.webContents.send('host:became-main-window')
    }

    setVibrancy(enabled: boolean, type?: string, userRequested?: boolean): void {
        if (!this.window) {
            return
        }
        if (userRequested ?? true) {
            this.lastVibrancy = { enabled, type }
        }
        if (process.platform === 'win32') {
            if (isWindows11) {
                try {
                    this.window.setBackgroundMaterial(enabled ? 'acrylic' : 'none')
                    this.isFluentVibrancy = enabled
                } catch (error) {
                    console.error('Failed to set window acrylic', error)
                }
            } else {
                try {
                    this.window.blurType = enabled ? type === 'fluent' ? 'acrylic' : 'blurbehind' : null
                    this.window.setBlur?.(enabled)
                    this.isFluentVibrancy = enabled && type === 'fluent'
                } catch (error) {
                    console.error('Failed to set window blur', error)
                }
            }
        } else if (process.platform === 'linux') {
            this.window.setBackgroundColor(enabled ? '#00000000' : '#131d27')
            this.window.setBlur?.(enabled)
        } else {
            this.window.setVibrancy(enabled ? macOSVibrancyType : null)
        }
    }

    setDarkMode (mode: string): void {
        if (process.platform === 'darwin') {
            if ('light' === mode ) {
                nativeTheme.themeSource = 'light'
            } else if ('auto' === mode) {
                nativeTheme.themeSource = 'system'
            } else {
                nativeTheme.themeSource = 'dark'
            }
        }
    }

    focus (): void {
        if (!this.application.testHeadless) {
            this.window?.focus()
        }
    }

    send (event: string, ...args: any[]): void {
        if (!this.window) {
            return
        }
        this.window.webContents.send(event, ...args)
        if (event === 'host:config-change') {
            this.configStore = args[0]
            this.enableDockedWindowStyles(this.isDockedOnTop())
        }
    }

    isDestroyed (): boolean {
        return !this.window || this.window.isDestroyed() || this.webContents.isDestroyed()
    }

    isFocused (): boolean {
        return this.window!.isFocused()
    }

    isVisible (): boolean {
        return this.window!.isVisible()
    }

    isDockedOnTop (): boolean {
        return this.isMainWindow && this.configStore.appearance?.dock && this.configStore.appearance?.dock !== 'off' && (this.configStore.appearance?.dockAlwaysOnTop ?? true)
    }

    async hide (): Promise<void> {
        if (this.application.testHeadless || !this.window) {
            return
        }
        if (process.platform === 'darwin') {
            // Lose focus
            Menu.sendActionToFirstResponder('hide:')
            // Don't disable docked window styles when hiding - keep dock hidden if feature is enabled
            if (this.isDockedOnTop()) {
                // Temporarily disable always-on-top and other properties while hidden
                if (this.window.isAlwaysOnTop()) {
                    this.window.setAlwaysOnTop(false)
                }
            }
        }
        this.window.blur()
        this.window.hide()
    }

    async show (): Promise<void> {
        const window = this.window
        if (this.application.testHeadless || !window) {
            return
        }
        await this.enableDockedWindowStyles(this.isDockedOnTop())
        if (!window.isDestroyed()) {
            window.show()
            window.focus()
        }
    }

    async present (): Promise<void> {
        const window = this.window
        if (this.application.testHeadless || !window) {
            return
        }
        await this.show()
        if (!window.isDestroyed()) {
            window.moveTop()
        }
    }

    async tryPassCliArguments (
        argv: string[], cwd: string, secondInstance: boolean, urlSource: CoportUrlSource = secondInstance ? 'second-instance' : 'argv',
    ): Promise<{ parsed: any } | undefined> {
        const window = this.window
        if (!window || !acceptsExternalOpen(this)) {
            return undefined
        }
        const urlArg = argv.find(isCoportURL)
        if (!urlArg && argv.some(isLegacyTabbyURL)) {
            console.warn(`[coport-url] source=${urlSource} reason=legacy_scheme`)
            // The renderer's fallback CLI handlers can open a window or tab for an empty command.
            return { parsed: { _: [] } }
        }
        const parsed = urlArg ? parseCoportURL(urlArg, urlSource) : parseArgs(argv, cwd, app.getVersion())
        if (!parsed) {
            return { parsed }
        }
        // Wait for directory handlers before an ordinary close can tear down their renderer.
        const id = parsed?._?.[0] === 'open' ? this.nextCliDelivery++ : undefined
        const handled = id === undefined ? undefined : new Promise<boolean>(resolve => {
            this.cliDeliveries.set(id, resolve)
        })
        try {
            window.webContents.send('cli', parsed, cwd, secondInstance, id)
            if (handled && !await handled) {
                return undefined
            }
            return { parsed }
        } finally {
            if (id !== undefined) {
                this.cliDeliveries.delete(id)
                if (this.closing && !this.cliDeliveries.size && !this.isDestroyed()) {
                    this.send('host:window-close-request')
                }
            }
        }
    }

    private async enableDockedWindowStyles (enabled: boolean) {
        const window = this.window
        if (this.application.testHeadless || !window) {
            return
        }
        if (process.platform === 'darwin') {
            if (enabled) {
                if (!this.dockHidden) {
                    app.dock?.hide()
                    this.dockHidden = true
                }
                window.setAlwaysOnTop(true, 'screen-saver', 1)
                if (!window.isVisibleOnAllWorkspaces()) {
                    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
                }
                if (window.fullScreenable) {
                    window.setFullScreenable(false)
                }
            } else {
                if (this.dockHidden) {
                    await app.dock?.show()
                    this.dockHidden = false
                }
                if (window.isDestroyed()) {
                    return
                }
                if (window.isAlwaysOnTop()) {
                    window.setAlwaysOnTop(false)
                }
                if (window.isVisibleOnAllWorkspaces()) {
                    window.setVisibleOnAllWorkspaces(false)
                }
                if (!window.fullScreenable) {
                    window.setFullScreenable(true)
                }
            }
        }
    }

    private setupWindowManagement () {
        if (!this.window) {
            return
        }
        this.window.on('show', () => {
            this.visible.next(true)
            this.send('host:window-shown')
        })

        this.window.on('hide', () => {
            this.visible.next(false)
        })

        const moveSubscription = new Observable<void>(observer => {
            this.window?.on('move', () => observer.next())
        }).pipe(debounceTime(250)).subscribe(() => {
            this.send('host:window-moved')
        })

        this.window.on('closed', () => {
            moveSubscription.unsubscribe()
        })

        this.window.on('enter-full-screen', () => this.send('host:window-enter-full-screen'))
        this.window.on('leave-full-screen', () => this.send('host:window-leave-full-screen'))

        this.window.on('maximize', () => this.send('host:window-maximized'))
        this.window.on('unmaximize', () => this.send('host:window-unmaximized'))

        this.window.on('close', event => {
            if (!this.closeApproved) {
                event.preventDefault()
                if (!this.closing) {
                    this.closing = true
                    this.closeRequested.next()
                    if (!this.cliDeliveries.size) {
                        this.send('host:window-close-request')
                    }
                }
                return
            }
            this.windowConfig.set('windowBoundaries', this.windowBounds)
            this.windowConfig.set('maximized', this.window!.isMaximized())
        })

        this.window.on('closed', () => {
            this.destroy()
        })

        this.window.on('resize', () => {
            if (!this.window?.isMaximized()) {
                this.windowBounds = this.window?.getBounds()
            }
        })

        this.window.on('move', () => {
            if (!this.window?.isMaximized()) {
                this.windowBounds = this.window?.getBounds()
            }
        })

        this.window.on('focus', () => {
            this.window?.flashFrame(false)
            this.send('host:window-focused')
            // Re-apply acrylic on Win11 when window gains focus
            if (isWindows11 && this.lastVibrancy?.enabled) {
                this.window?.setBackgroundMaterial('acrylic')
            }
        })

        this.window.on('blur', () => {
            // Re-apply acrylic on Win11 when window loses focus
            if (isWindows11 && this.lastVibrancy?.enabled) {
                this.window?.setBackgroundMaterial('acrylic')
            }
        })

        this.on('ready', () => {
            this.window?.webContents.send('start', {
                config: this.configStore,
                executable: app.getPath('exe'),
                windowID: this.window.id,
                isMainWindow: this.isMainWindow,
                userPluginsPath: this.application.userPluginsPath,
            })
        })

        this.on('window-minimize', () => {
            if (!this.application.testHeadless) {
                this.window?.minimize()
            }
        })

        this.on('window-set-bounds', (_, bounds) => {
            this.window?.setBounds(bounds)
        })

        this.on('window-set-always-on-top', (_, flag) => {
            this.window?.setAlwaysOnTop(flag)
        })

        this.on('window-set-vibrancy', (_, enabled, type) => {
            this.setVibrancy(enabled, type)
        })

        this.on('window-set-dark-mode', (_, mode) => {
            this.setDarkMode(mode)
        })

        this.on('window-set-window-controls-color', (_, theme) => {
            if (process.platform === 'win32') {
                const symbolColor: string = theme.foreground
                this.window?.setTitleBarOverlay(
                    {
                        symbolColor: symbolColor,
                        height: 32,
                    },
                )
            }
        })

        this.on('window-set-title', (_, title) => {
            this.window?.setTitle(title)
        })

        this.on('window-bring-to-front', () => {
            if (this.application.testHeadless) {
                return
            }
            if (this.window?.isMinimized()) {
                this.window.restore()
            }
            this.present()
        })

        // coport: Keep a cancelled quit from affecting a later ordinary close.
        this.on('window-close-cancelled', () => {
            this.closing = false
            this.application.cancelQuitRequest()
        })
        this.on('window-close', () => {
            this.closing = true
            this.closeApproved = true
            this.closeRequested.next()
            this.window?.close()
        })

        this.on('window-set-touch-bar', (_, segments, selectedIndex) => {
            this.touchBarControl.segments = segments.map(s => ({
                label: s.label,
                icon: s.hasActivity ? activityIcon : undefined,
            }))
            this.touchBarControl.selectedIndex = selectedIndex
        })

        this.window.webContents.setWindowOpenHandler(() => {
            return { action: 'deny' }
        })

        this.on('window-set-disable-vibrancy-while-dragging', (_event, value) => {
            this.disableVibrancyWhileDragging = value && this.configStore.hacks?.disableVibrancyWhileDragging
        })

        let moveEndedTimeout: any = null
        const onBoundsChange = () => {
            if (!this.lastVibrancy?.enabled || !this.disableVibrancyWhileDragging || !this.isFluentVibrancy) {
                return
            }
            this.setVibrancy(false, undefined, false)
            if (moveEndedTimeout) {
                clearTimeout(moveEndedTimeout)
            }
            moveEndedTimeout = setTimeout(() => {
                this.setVibrancy(this.lastVibrancy!.enabled, this.lastVibrancy!.type)
            }, 50)
        }
        this.window.on('move', onBoundsChange)
        this.window.on('resize', onBoundsChange)

        this.on('window-set-traffic-light-position', (_event, x, y) => {
            this.window?.setWindowButtonPosition({ x, y })
        })

        this.on('window-set-opacity', (_event, opacity) => {
            this.window?.setOpacity(opacity)
        })

        this.on('window-set-progress-bar', (_, value) => {
            this.window?.setProgressBar(value, { mode: value < 0 ? 'none' : 'normal' })
        })

        this.on('window-flash-frame', () => {
            if (this.window && !this.window.isFocused()) {
                this.window.flashFrame(true)
            }
        })
    }

    on (event: string, listener: (...args: any[]) => void): void {
        ipcMain.on(event, (e, ...args) => {
            if (!this.window || e.sender !== this.window.webContents) {
                return
            }
            listener(e, ...args)
        })
    }

    private destroy () {
        this.window = undefined
        for (const resolve of this.cliDeliveries.values()) {
            resolve(false)
        }
        this.closeRequested.complete()
        this.closed.next()
        this.visible.complete()
        this.closed.complete()
    }
}
