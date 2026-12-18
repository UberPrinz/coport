import * as path from 'path'
import * as crypto from 'crypto'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import { webUtils } from 'electron'
import promiseIpc, { RendererProcessType } from 'electron-promise-ipc'
import { execFile } from 'mz/child_process'
import { Injectable, NgZone } from '@angular/core'
import { PlatformService, ClipboardContent, Platform, MenuItemOptions, MessageBoxOptions, MessageBoxResult, DirectoryUpload, FileUpload, FileDownload, DirectoryDownload, FileUploadOptions, wrapPromise, TranslateService, FileTransfer, PlatformTheme } from 'tabby-core'
import { ElectronService } from '../services/electron.service'
import { ElectronHostWindow } from './hostWindow.service'
import { ShellIntegrationService } from './shellIntegration.service'
import { ElectronHostAppService } from './hostApp.service'
import { configPath } from '../../../app/lib/config'
import { resolveAtomicDownloadMode } from '../../../app/lib/coport/downloadMode'
import {
    allocateUniqueFilePath,
    commitFileWithoutOverwrite,
    createUniqueDirectory,
    openStagedFileResources,
    resolveInsideBase,
} from '../utils/downloadDestination'
export { resolveInsideBase }
const fontManager = require('fontmanager-redux') // eslint-disable-line

/* eslint-disable block-scoped-var */

try {
    // eslint-disable-next-line no-var
    var windowsProcessTreeNative = require('@tabby-gang/windows-process-tree/build/Release/windows_process_tree.node')
    // eslint-disable-next-line no-var
    var wnr = require('windows-native-registry')
} catch { }

@Injectable({ providedIn: 'root' })
export class ElectronPlatformService extends PlatformService {
    supportsWindowControls = true
    private safeExternalSchemes = new Set(['http', 'https', 'ftp', 'mailto'])
    private configPath: string

    constructor (
        private hostApp: ElectronHostAppService,
        private hostWindow: ElectronHostWindow,
        private electron: ElectronService,
        private zone: NgZone,
        private shellIntegration: ShellIntegrationService,
        private translate: TranslateService,
    ) {
        super()
        this.configPath = configPath

        electron.ipcRenderer.on('host:display-metrics-changed', () => {
            this.zone.run(() => this.displayMetricsChanged.next())
        })

        electron.ipcRenderer.on('coport-shell-integration:changed', () => {
            this.zone.run(() => this.shellIntegrationChanged.next())
        })

        electron.nativeTheme.on('updated', () => {
            this.zone.run(() => this.themeChanged.next(this.getTheme()))
        })
    }

    getPathForFile (file: File): string | null {
        return webUtils.getPathForFile(file) || null
    }

    private async collectAllFiles (dir: string, root: DirectoryUpload, opened: FileUpload[]): Promise<DirectoryUpload> {
        const items = await fs.readdir(dir, { withFileTypes: true })
        for (const item of items) {
            if (item.isDirectory()) {
                const childDir = new DirectoryUpload(item.name)
                root.pushChildren(childDir)
                await this.collectAllFiles(path.join(dir, item.name), childDir, opened)
            } else {
                const file = new ElectronFileUpload(path.join(dir, item.name), this.electron)
                opened.push(file)
                root.pushChildren(file)
                await wrapPromise(this.zone, file.open())
            }
        }
        return root
    }

    async getAllFiles (dir: string, root: DirectoryUpload): Promise<DirectoryUpload> {
        const opened: FileUpload[] = []
        try {
            await this.collectAllFiles(dir, root, opened)
        } catch (error) {
            for (const file of opened) {
                if (!file.isCancelled()) {
                    file.cancel()
                }
            }
            throw error
        }
        for (const file of opened) {
            this.fileTransferStarted.next(file)
        }
        return root
    }

    readClipboard (): string {
        return this.electron.clipboard.readText()
    }

    setClipboard (content: ClipboardContent): void {
        require('@electron/remote').clipboard.write(content)
    }

    async installPlugin (name: string, version: string): Promise<void> {
        await (promiseIpc as RendererProcessType).send('plugin-manager:install', name, version)
    }

    async uninstallPlugin (name: string): Promise<void> {
        await (promiseIpc as RendererProcessType).send('plugin-manager:uninstall', name)
    }

    async isProcessRunning (name: string): Promise<boolean> {
        if (this.hostApp.platform === Platform.Windows) {
            return new Promise<boolean>(resolve => {
                windowsProcessTreeNative.getProcessList(list => { // eslint-disable-line block-scoped-var
                    resolve(list.some(x => x.name === name))
                }, 0)
            })
        } else {
            throw new Error('Not supported')
        }
    }

    getWinSCPPath (): string|null {
        const key = wnr.getRegistryKey(wnr.HK.CR, 'WinSCP.Url\\DefaultIcon')
        if (key?.['']) {
            let detectedPath = key[''].value?.split(',')[0]
            detectedPath = detectedPath?.substring(1, detectedPath.length - 1)
            return detectedPath
        }
        return null
    }

    async exec (app: string, argv: string[]): Promise<void> {
        await execFile(app, argv)
    }

    isShellIntegrationSupported (): boolean {
        return this.hostApp.platform !== Platform.Linux
    }

    async isShellIntegrationInstalled (): Promise<boolean> {
        return this.shellIntegration.isInstalled()
    }

    async installShellIntegration (): Promise<void> {
        await this.shellIntegration.install()
    }

    async uninstallShellIntegration (): Promise<void> {
        await this.shellIntegration.remove()
    }

    async loadConfig (): Promise<string> {
        if (fsSync.existsSync(this.configPath)) {
            return fs.readFile(this.configPath, 'utf8')
        } else {
            return ''
        }
    }

    async saveConfig (content: string): Promise<void> {
        await this.hostApp.saveConfig(content)
    }

    getConfigPath (): string|null {
        return this.configPath
    }

    showItemInFolder (p: string): void {
        this.electron.shell.showItemInFolder(p)
    }

    async openExternal (url: string): Promise<void> {
        const scheme = this.getExternalScheme(url)
        if (scheme && this.safeExternalSchemes.has(scheme)) {
            await this.electron.shell.openExternal(url)
        } else {
            await this.confirmAndOpenExternal(url)
        }
    }

    private getExternalScheme (url: string): string | null {
        try {
            const protocol = new URL(url.trim()).protocol
            return protocol ? protocol.replace(':', '').toLowerCase() : null
        } catch {
            return null
        }
    }

    private async confirmAndOpenExternal (url: string): Promise<void> {
        const scheme = this.getExternalScheme(url)
        const result = await this.electron.dialog.showMessageBox(
            this.hostWindow.getWindow(),
            {
                type: 'warning',
                message: this.translate.instant(`Open this app-specific "${scheme}" URI?`),
                detail: url,
                buttons: [
                    this.translate.instant('Open'),
                    this.translate.instant('Cancel'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )

        if (result.response === 0) {
            await this.electron.shell.openExternal(url)
        }
    }

    openPath (p: string): void {
        this.electron.shell.openPath(p)
    }

    getOSRelease (): string {
        return os.release()
    }

    getAppVersion (): string {
        return this.electron.app.getVersion()
    }

    async listFonts (): Promise<string[]> {
        if (this.hostApp.platform === Platform.Windows || this.hostApp.platform === Platform.macOS) {
            let fonts = await new Promise<any[]>(resolve => fontManager.getAvailableFonts(resolve))
            fonts = fonts.map(x => x.family.trim())
            return fonts
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (this.hostApp.platform === Platform.Linux) {
            const stdout = (await execFile('fc-list', [':spacing=mono']))[0]
            const fonts = stdout.toString()
                .split('\n')
                .filter(x => !!x)
                .map(x => x.split(':')[1].trim())
                .map(x => x.split(',')[0].trim())
            fonts.sort()
            return fonts
        }
        return []
    }

    popupContextMenu (menu: MenuItemOptions[], _event?: MouseEvent): void {
        this.electron.Menu.buildFromTemplate(menu.map(item => this.rewrapMenuItemOptions(item))).popup({})
    }

    rewrapMenuItemOptions (menu: MenuItemOptions): MenuItemOptions {
        return {
            ...menu,
            click: () => {
                this.zone.run(() => {
                    menu.click?.()
                })
            },
            submenu: menu.submenu ? menu.submenu.map(x => this.rewrapMenuItemOptions(x)) : undefined,
        }
    }

    async showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult> {
        return this.electron.dialog.showMessageBox(this.hostWindow.getWindow(), options)
    }

    quit (): void {
        this.electron.app.exit(0)
    }

    async startUpload (options?: FileUploadOptions, paths?: string[]): Promise<FileUpload[]> {
        options ??= { multiple: false }

        const properties: any[] = ['openFile', 'treatPackageAsDirectory']
        if (options.multiple) {
            properties.push('multiSelections')
        }

        if (!paths) {
            const result = await this.electron.dialog.showOpenDialog(
                this.hostWindow.getWindow(),
                {
                    buttonLabel: this.translate.instant('Select'),
                    properties,
                },
            )
            if (result.canceled) {
                return []
            }
            paths = result.filePaths
        }

        const opened: ElectronFileUpload[] = []
        try {
            for (const p of paths) {
                const transfer = new ElectronFileUpload(p, this.electron)
                opened.push(transfer)
                await wrapPromise(this.zone, transfer.open())
            }
        } catch (error) {
            for (const transfer of opened) {
                if (!transfer.isCancelled()) {
                    transfer.cancel()
                }
            }
            throw error
        }
        for (const transfer of opened) {
            this.fileTransferStarted.next(transfer)
        }
        return opened
    }

    async startUploadDirectory (paths?: string[]): Promise<DirectoryUpload> {
        const properties: any[] = ['openFile', 'treatPackageAsDirectory', 'openDirectory']

        if (!paths) {
            const result = await this.electron.dialog.showOpenDialog(
                this.hostWindow.getWindow(),
                {
                    buttonLabel: this.translate.instant('Select'),
                    properties,
                },
            )
            if (result.canceled) {
                return new DirectoryUpload()
            }
            paths = result.filePaths
        }

        const root = new DirectoryUpload()
        root.pushChildren(await this.getAllFiles(paths[0].split(path.sep).join(path.posix.sep), new DirectoryUpload(path.basename(paths[0]))))
        return root
    }

    async startDownload (
        name: string,
        mode: number | undefined,
        size: number,
        filePath?: string,
        atomic = false,
        canOpen?: () => boolean,
        preserveExistingMode = false,
    ): Promise<FileDownload|null> {
        if (!filePath) {
            const result = await this.electron.dialog.showSaveDialog(
                this.hostWindow.getWindow(),
                {
                    defaultPath: name,
                },
            )
            if (!result.filePath) {
                return null
            }
            filePath = result.filePath
        }
        if (canOpen && !canOpen()) {
            return null
        }
        const transfer = new ElectronFileDownload(filePath, mode, size, this.electron, atomic, canOpen, preserveExistingMode)
        try {
            await wrapPromise(this.zone, transfer.open())
        } catch (error) {
            if (canOpen && !canOpen()) {
                await transfer.waitForClose()
                return null
            }
            throw error
        }
        if (canOpen && !canOpen()) {
            transfer.cancel()
            await transfer.waitForClose()
            return null
        }
        this.fileTransferStarted.next(transfer)
        return transfer
    }

    async startDownloadDirectory (
        name: string,
        estimatedSize?: number,
        canOpen?: () => boolean,
    ): Promise<DirectoryDownload|null> {
        const selectedFolder = await this.pickDirectory(this.translate.instant('Select destination folder for {name}', { name }), this.translate.instant('Download here'))
        if (!selectedFolder) {
            return null
        }
        if (canOpen && !canOpen()) {
            return null
        }

        let downloadPath = resolveInsideBase(selectedFolder, name)
        let counter = 1
        while (fsSync.existsSync(downloadPath)) {
            downloadPath = resolveInsideBase(selectedFolder, `${name} (${counter})`)
            counter++
        }

        const transfer = new ElectronDirectoryDownload(downloadPath, name, estimatedSize ?? 0, this.electron, this.zone, canOpen)
        await wrapPromise(this.zone, transfer.open())
        if (canOpen && !canOpen()) {
            transfer.cancel()
            return null
        }
        this.fileTransferStarted.next(transfer)
        return transfer
    }

    async startDownloadBatch (
        name: string,
        estimatedSize?: number,
        canOpen?: () => boolean,
    ): Promise<DirectoryDownload|null> {
        const selectedFolder = await this.pickDirectory(
            this.translate.instant('Select destination folder for {name}', { name }),
            this.translate.instant('Download here'),
        )
        if (!selectedFolder) {
            return null
        }
        if (canOpen && !canOpen()) {
            return null
        }
        const transfer = new ElectronDirectoryDownload(
            selectedFolder,
            name,
            estimatedSize ?? 0,
            this.electron,
            this.zone,
            canOpen,
            { isBatch: true },
        )
        await wrapPromise(this.zone, transfer.open())
        if (canOpen && !canOpen()) {
            transfer.cancel()
            return null
        }
        this.fileTransferStarted.next(transfer)
        return transfer
    }

    _registerFileTransfer (transfer: FileTransfer): void {
        this.fileTransferStarted.next(transfer)
    }

    setErrorHandler (handler: (_: any) => void): void {
        this.electron.ipcRenderer.on('uncaughtException', (_$event, err) => {
            handler(err)
        })
    }

    async pickDirectory (title?: string, buttonLabel?: string): Promise<string | null> {
        const result = await this.electron.dialog.showOpenDialog(
            this.hostWindow.getWindow(),
            {
                title,
                buttonLabel,
                properties: ['openDirectory', 'showHiddenFiles'],
            },
        )
        if (result.canceled || !result.filePaths.length) {
            return null
        }
        return result.filePaths[0]
    }

    getTheme (): PlatformTheme {
        if (this.electron.nativeTheme.shouldUseDarkColors) {
            return 'dark'
        } else {
            return 'light'
        }
    }
}

class ElectronFileUpload extends FileUpload {
    private size = 0
    private mode = 0
    private file?: fs.FileHandle
    private buffer: Uint8Array
    private powerSaveBlocker = 0
    private closed = false

    constructor (private filePath: string, private electron: ElectronService) {
        super()
        this.buffer = new Uint8Array(256 * 1024)
        this.powerSaveBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
    }

    async open (): Promise<void> {
        try {
            const stat = await fs.stat(this.filePath)
            this.size = stat.size
            this.mode = stat.mode
            this.setTotalSize(this.size)
            const handle = await fs.open(this.filePath, 'r')
            if (this.closed || this.isCancelled()) {
                await handle.close().catch(() => null)
                return
            }
            this.file = handle
        } catch (error) {
            this.cancel()
            throw error
        }
    }

    getName (): string {
        return path.basename(this.filePath)
    }

    getMode (): number {
        return this.mode
    }

    getSize (): number {
        return this.size
    }

    async read (): Promise<Uint8Array> {
        if (!this.file) {
            throw new Error('File handle is closed')
        }
        const result = await this.file.read(this.buffer, 0, this.buffer.length, null)
        this.increaseProgress(result.bytesRead)
        if (this.getSize() > 0 && this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
        return this.buffer.slice(0, result.bytesRead)
    }

    close (): void {
        if (this.closed) {
            return
        }
        this.closed = true
        if (!this.isCancelled() && this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
        this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
        const handle = this.file
        this.file = undefined
        void handle?.close().catch(() => null)
    }
}

class ElectronFileDownload extends FileDownload {
    private file?: fs.FileHandle
    private powerSaveBlocker = 0
    private temporary?: { id?: string, path: string }
    private closing?: Promise<void>
    private cleanupPromise?: Promise<void>
    private closed = false

    constructor (
        private filePath: string,
        private mode: number | undefined,
        private size: number,
        private electron: ElectronService,
        private atomic = false,
        private canCommit?: () => boolean,
        private preserveExistingMode = false,
        private options?: {
            autoRename?: boolean
            reservedPaths?: Set<string>
            onProgress?: (bytes: number) => void
            onCommitted?: (finalPath: string) => void
            onClosed?: () => void
        },
    ) {
        super()
        this.powerSaveBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
        this.setTotalSize(size)
        this.setPendingCommit(atomic)
    }

    getRevealPath (): string | null {
        return this.filePath
    }

    private async reserveTemporary (): Promise<{ id?: string, path: string }> {
        const ipcRenderer = this.electron.ipcRenderer as { invoke?: (channel: string, ...args: any[]) => Promise<any> } | undefined
        if (ipcRenderer?.invoke) {
            try {
                const reply = await ipcRenderer.invoke('coport-adb:fs:reserve-local', { target: this.filePath })
                if (reply && typeof reply === 'object' && 'ok' in reply) {
                    if (!reply.ok) {
                        throw new Error(reply.error?.message ?? 'Failed to reserve download destination')
                    }
                    return reply.result
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                if (!/no handler registered/i.test(message)) {
                    throw error
                }
            }
        }
        const tempPath = path.join(path.dirname(this.filePath), `.coport-download-${crypto.randomUUID()}`)
        const handle = await fs.open(tempPath, 'wx', 0o600)
        await handle.close()
        return { path: tempPath }
    }

    private releaseTemporaryRecord (temp: { id?: string, path: string }): Promise<void> {
        if (temp.id) {
            return this.electron.ipcRenderer.invoke('coport-adb:fs:release-local', { id: temp.id }).then(() => undefined)
        }
        return fs.rm(temp.path, { force: true })
    }

    private releaseTemporary (): Promise<void> {
        const temp = this.temporary
        if (!temp) {
            return Promise.resolve()
        }
        this.temporary = undefined
        return this.releaseTemporaryRecord(temp)
    }

    async open (): Promise<void> {
        try {
            const opened = await openStagedFileResources<fs.FileHandle>({
                atomic: this.atomic,
                filePath: this.filePath,
                openFlag: this.options?.autoRename ? 'wx' : 'w',
                mode: this.mode ?? 0o666,
                isAborted: () => this.closed || this.isCancelled() || Boolean(this.canCommit && !this.canCommit()),
                reserveTemporary: () => this.reserveTemporary(),
                releaseTemporary: temp => {
                    if (this.temporary === temp) {
                        this.temporary = undefined
                    }
                    return this.releaseTemporaryRecord(temp)
                },
                openHandle: (targetPath, flags, mode) => fs.open(targetPath, flags, mode),
                onTemporaryAcquired: temp => {
                    this.temporary = temp
                },
                onHandleAcquired: handle => {
                    this.file = handle
                },
            })
            this.temporary = opened.temporary
            this.file = opened.handle
        } catch (error) {
            this.close()
            await this.waitForClose()
            throw error
        }
    }

    getName (): string {
        return path.basename(this.filePath)
    }

    getSize (): number {
        return this.size
    }

    async write (buffer: Uint8Array): Promise<void> {
        let pos = 0
        while (pos < buffer.length) {
            const result = await this.file!.write(buffer, pos, buffer.length - pos, null)
            this.increaseProgress(result.bytesWritten)
            this.options?.onProgress?.(result.bytesWritten)
            pos += result.bytesWritten
        }
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
    }

    private closeHandle (): Promise<void> {
        return this.closing ??= this.file?.close() ?? Promise.resolve()
    }

    private isCommitAborted (): boolean {
        return this.closed || this.isCancelled() || !this.temporary || Boolean(this.canCommit && !this.canCommit())
    }

    async completeDownload (): Promise<void> {
        if (this.temporary) {
            const tempPath = this.temporary.path
            await this.closeHandle()
            if (this.isCommitAborted()) {
                this.cancel()
                await this.waitForClose()
                throw new Error('Download cancelled')
            }
            let existingMode: number | undefined = undefined
            if (!this.options?.autoRename) {
                try {
                    existingMode = (await fs.stat(this.filePath)).mode
                } catch (error) {
                    const isNotFound = typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
                    if (!isNotFound) {
                        this.close()
                        await this.waitForClose()
                        throw error
                    }
                }
            }
            const targetMode = resolveAtomicDownloadMode(this.mode, process.umask(), existingMode, this.preserveExistingMode)
            if (this.isCommitAborted()) {
                this.cancel()
                await this.waitForClose()
                throw new Error('Download cancelled')
            }
            try {
                await fs.chmod(tempPath, targetMode)
            } catch (error) {
                if (this.isCommitAborted()) {
                    this.cancel()
                    await this.waitForClose()
                    throw new Error('Download cancelled')
                }
                this.close()
                await this.waitForClose()
                throw error
            }
            if (this.isCommitAborted()) {
                this.cancel()
                await this.waitForClose()
                throw new Error('Download cancelled')
            }
            try {
                if (this.options?.autoRename) {
                    this.filePath = await commitFileWithoutOverwrite(tempPath, this.filePath, this.options.reservedPaths, {
                        mode: targetMode,
                        isAborted: () => this.isCommitAborted(),
                        onCommittingChange: committing => {
                            if (committing) {
                                this.setCommitting(true)
                            } else {
                                const cancelRequested = this.consumeCancelRequestedDuringCommit()
                                this.setCommitting(false)
                                if (cancelRequested) {
                                    this.cancel()
                                }
                            }
                        },
                    })
                } else {
                    this.setCommitting(true)
                    await fs.rename(tempPath, this.filePath)
                }
            } catch (error) {
                const cancelRequested = this.consumeCancelRequestedDuringCommit()
                this.setCommitting(false)
                if (cancelRequested) {
                    this.cancel()
                } else {
                    this.close()
                }
                await this.waitForClose()
                throw error
            }
            this.options?.onCommitted?.(this.filePath)
            await super.completeDownload()
            await this.waitForClose()
            return
        } else if (this.isCancelled() || (this.canCommit && !this.canCommit())) {
            this.cancel()
            await this.waitForClose()
            throw new Error('Download cancelled')
        }
        this.options?.onCommitted?.(this.filePath)
        await super.completeDownload()
    }

    async waitForClose (): Promise<void> {
        await this.cleanupPromise
    }

    close (): void {
        if (this.closed) {
            return
        }
        this.closed = true
        this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
        this.options?.onClosed?.()
        this.cleanupPromise = this.closeHandle()
            .finally(() => this.releaseTemporary())
            .catch(console.error)
    }
}

class ElectronDirectoryDownload extends DirectoryDownload {
    private powerSaveBlocker = 0
    private closed = false
    private activeChildren = new Set<ElectronFileDownload>()
    private reservedPaths = new Set<string>()
    private firstCommittedPath: string | null = null
    private isBatch = false

    constructor (
        private basePath: string,
        private name: string,
        estimatedSize: number,
        private electron: ElectronService,
        private zone: NgZone,
        private canCommit?: () => boolean,
        options?: { isBatch?: boolean },
    ) {
        super()
        this.isBatch = Boolean(options?.isBatch)
        this.powerSaveBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
        this.setTotalSize(estimatedSize)
        this.setPendingCommit(true)
    }

    get filePath (): string {
        return this.getRevealPath()
    }

    getRevealPath (): string {
        if (this.isBatch && this.firstCommittedPath) {
            return this.firstCommittedPath
        }
        return this.basePath
    }

    setCompleted (completed: boolean): void {
        if (completed) {
            this.setPendingCommit(false)
        }
        super.setCompleted(completed)
    }

    cancel (): void {
        super.cancel()
        for (const child of [...this.activeChildren]) {
            if (!child.isCancelled() && !child.isComplete()) {
                child.cancel()
            }
        }
        this.activeChildren.clear()
    }

    async open (): Promise<void> {
        await fs.mkdir(this.basePath, { recursive: true })
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return this.getTotalSize()
    }

    async createDirectory (relativePath: string): Promise<void> {
        const fullPath = resolveInsideBase(this.basePath, relativePath)
        await fs.mkdir(fullPath, { recursive: true })
    }

    async createUniqueDirectory (relativePath: string): Promise<string> {
        const created = await createUniqueDirectory(this.basePath, relativePath, this.reservedPaths)
        if (!this.firstCommittedPath) {
            this.firstCommittedPath = created.fullPath
        }
        return created.relativePath
    }

    async createFile (
        relativePath: string,
        mode: number | undefined,
        size: number,
        atomic = false,
        preserveExistingMode = false,
    ): Promise<FileDownload> {
        const fullPath = resolveInsideBase(this.basePath, relativePath)
        await fs.mkdir(path.dirname(fullPath), { recursive: true })
        return this.openChildFile(fullPath, mode, size, atomic, preserveExistingMode, false)
    }

    async createUniqueFile (
        relativePath: string,
        mode: number | undefined,
        size: number,
        atomic = false,
        preserveExistingMode = false,
    ): Promise<{ relativePath: string, transfer: FileDownload }> {
        const allocated = await allocateUniqueFilePath(this.basePath, relativePath, this.reservedPaths)
        await fs.mkdir(path.dirname(allocated.fullPath), { recursive: true })
        const transfer = await this.openChildFile(allocated.fullPath, mode, size, atomic, preserveExistingMode, true)
        return { relativePath: allocated.relativePath, transfer }
    }

    private async openChildFile (
        fullPath: string,
        mode: number | undefined,
        size: number,
        atomic: boolean,
        preserveExistingMode: boolean,
        autoRename: boolean,
    ): Promise<FileDownload> {
        const canCommitChild = () => !this.isCancelled() && (!this.canCommit || this.canCommit())
        const fileDownload = new ElectronFileDownload(
            fullPath,
            mode,
            size,
            this.electron,
            atomic,
            canCommitChild,
            preserveExistingMode,
            {
                autoRename,
                reservedPaths: autoRename ? this.reservedPaths : undefined,
                onProgress: bytes => this.increaseProgress(bytes),
                onCommitted: committedPath => {
                    if (!this.firstCommittedPath) {
                        this.firstCommittedPath = committedPath
                    }
                },
                onClosed: () => {
                    this.activeChildren.delete(fileDownload)
                },
            },
        )
        this.activeChildren.add(fileDownload)
        try {
            await wrapPromise(this.zone, fileDownload.open())
            if (this.isCancelled()) {
                fileDownload.cancel()
                throw new Error('Download cancelled')
            }
            return fileDownload
        } catch (error) {
            this.activeChildren.delete(fileDownload)
            throw error
        }
    }

    close (): void {
        if (this.closed) {
            return
        }
        this.closed = true
        this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
        if (this.isCancelled()) {
            for (const child of [...this.activeChildren]) {
                if (!child.isCancelled() && !child.isComplete()) {
                    child.cancel()
                }
            }
            this.activeChildren.clear()
        }
    }
}
