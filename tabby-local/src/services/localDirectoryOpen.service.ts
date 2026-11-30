import * as os from 'os'
import * as path from 'path'
import { Injectable, Type } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import {
    AppService,
    BaseTabComponent,
    ConfigService,
    HostWindowService,
    LogService,
    Logger,
    NewTabParameters,
    NotificationsService,
    PartialProfile,
    PlatformService,
    ProfilesService,
    SplitTabComponent,
    TabsService,
    TranslateService,
} from 'tabby-core'
import { LocalProfile } from '../api'
import { TerminalTabComponent } from '../components/terminalTab.component'
import { TerminalService } from './terminal.service'
import { resolveGuestCWD } from '../wslPath'
import {
    DirectoryOpenAction,
    DirectoryOpenCoordinator,
    DirectoryOpenMode,
    DirectoryOpenOverride,
    LocalDirectoryScopeState,
    LocalDirectoryStateChangeListener,
    LocalDirectoryStateClient,
    createDirectoryOpenCoordinator,
    createLocalDirectoryStateClient,
    normalizeDirectoryOpenMode,
    resolveDirectoryOpenAction,
    subscribeLocalDirectoryStateChanges,
} from '../utils/localDirectoryQuickOpen'

export const LOCAL_DIR_IPC_LIST_DOWNLOADS = 'coport-local-dir:list-downloads'
export const LOCAL_DIR_IPC_RESOLVE_PATHS = 'coport-local-dir:resolve-paths'

export interface LocalDirectoryEntry {
    path: string
    name: string
    mtimeMs: number
}

export interface ListDownloadsResult {
    available: boolean
    reason: 'not_found' | 'permission_denied' | 'error' | null
    rootPath: string
    directories: LocalDirectoryEntry[]
    scanDurationMs: number
}

export interface ResolvePathsRequest {
    paths: string[]
    cwd?: string
    allowFileParent: boolean
    maxCount?: number
}

export interface ResolvePathError {
    input: string
    reason: 'empty' | 'not_found' | 'not_directory' | 'permission_denied'
    message: string
}

export interface ResolvePathsResult {
    directories: string[]
    truncatedCount: number
    errors: ResolvePathError[]
}

export type LocalDirectoryOpenSource = 'cli' | 'quick-open' | 'tab-bar-drop'

export interface OpenPathsOptions {
    cwd?: string
    allowFileParent: boolean
    overrideMode?: DirectoryOpenOverride
    source: LocalDirectoryOpenSource
    bringToFront?: boolean
    suppressErrorToast?: boolean
    maxCount?: number
}

export interface OpenPathsOutcome {
    openedDirectories: string[]
    openedTabs: TerminalTabComponent[]
    truncatedCount: number
    errors: ResolvePathError[]
    failureMessage?: string
}

interface PreparedLocalTab {
    profile: PartialProfile<LocalProfile>
    splitParams: NewTabParameters<BaseTabComponent> | null
}

export interface ActiveSplitContext {
    activeSplit: SplitTabComponent | null
    focusedTab: BaseTabComponent | null
    hasActiveSplitTab: boolean
    activeTabPreferSplit: boolean
    activeSplitPaneCount: number
}

interface ElectronInvokeRenderer {
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
}

@Injectable({ providedIn: 'root' })
export class LocalDirectoryOpenService {
    private logger: Logger
    private stateClient: LocalDirectoryStateClient
    private openCoordinator: DirectoryOpenCoordinator = createDirectoryOpenCoordinator()
    private quickOpenModalComponent: Type<unknown> | null = null
    private quickOpenModalRef: NgbModalRef | null = null

    constructor (
        private app: AppService,
        private config: ConfigService,
        private profilesService: ProfilesService,
        private tabsService: TabsService,
        private terminalService: TerminalService,
        private platform: PlatformService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
        private ngbModal: NgbModal,
        private translate: TranslateService,
        log: LogService,
    ) {
        this.logger = log.create('localDirectoryOpen')
        this.stateClient = createLocalDirectoryStateClient()
    }

    registerQuickOpenModal (component: Type<unknown>): void {
        this.quickOpenModalComponent = component
    }

    getHomeDirectory (): string {
        try {
            return os.homedir()
        } catch {
            return ''
        }
    }

    getConfiguredMode (): DirectoryOpenMode {
        return normalizeDirectoryOpenMode(this.config.store?.terminal?.directoryOpenMode)
    }

    getState (): LocalDirectoryScopeState {
        return this.stateClient.getState()
    }

    toggleFavorite (dirPath: string): boolean {
        return this.stateClient.toggleFavorite(dirPath)
    }

    recordVisit (dirPath: string): LocalDirectoryScopeState {
        return this.stateClient.recordVisit(dirPath)
    }

    subscribeStateChanges (listener: LocalDirectoryStateChangeListener): () => void {
        return subscribeLocalDirectoryStateChanges(listener)
    }

    getActiveSplitContext (): ActiveSplitContext {
        const activeTab = this.app.activeTab
        if (activeTab instanceof SplitTabComponent) {
            const allTabs = activeTab.getAllTabs()
            const focusedTab: BaseTabComponent | null = activeTab.getFocusedTab() ?? (allTabs.length > 0 ? allTabs[0] : null)
            return {
                activeSplit: activeTab,
                focusedTab,
                hasActiveSplitTab: allTabs.length > 0,
                activeTabPreferSplit: Boolean(focusedTab?.preferRightSplitForExternalShell),
                activeSplitPaneCount: allTabs.length,
            }
        }
        return {
            activeSplit: null,
            focusedTab: activeTab,
            hasActiveSplitTab: false,
            activeTabPreferSplit: false,
            activeSplitPaneCount: 0,
        }
    }

    previewOpenAction (overrideMode: DirectoryOpenOverride = 'default', context?: ActiveSplitContext): DirectoryOpenAction {
        const ctx = context ?? this.getActiveSplitContext()
        return resolveDirectoryOpenAction({
            configuredMode: this.getConfiguredMode(),
            explicitOverride: overrideMode,
            activeTabPreferSplit: ctx.activeTabPreferSplit,
            activeSplitPaneCount: ctx.activeSplitPaneCount,
            hasActiveSplitTab: ctx.hasActiveSplitTab,
            batchIndex: 0,
        })
    }

    async listDownloads (limit?: number): Promise<ListDownloadsResult> {
        const fallbackRoot = path.join(this.getHomeDirectory(), 'Downloads')
        const ipc = this.getIpcRenderer()
        if (!ipc) {
            return {
                available: false,
                reason: 'error',
                rootPath: fallbackRoot,
                directories: [],
                scanDurationMs: 0,
            }
        }
        try {
            const result = await ipc.invoke(
                LOCAL_DIR_IPC_LIST_DOWNLOADS,
                limit !== undefined ? { limit } : undefined,
            ) as ListDownloadsResult
            return result
        } catch (error) {
            this.logger.warn('Failed to list Downloads directories', { error: (error as Error).message })
            return {
                available: false,
                reason: 'error',
                rootPath: fallbackRoot,
                directories: [],
                scanDurationMs: 0,
            }
        }
    }

    async resolvePaths (request: ResolvePathsRequest): Promise<ResolvePathsResult> {
        const ipc = this.getIpcRenderer()
        if (!ipc) {
            return {
                directories: [],
                truncatedCount: 0,
                errors: request.paths.map(input => ({
                    input,
                    reason: 'not_found',
                    message: 'Local directory resolution is unavailable',
                })),
            }
        }
        try {
            return await ipc.invoke(LOCAL_DIR_IPC_RESOLVE_PATHS, request) as ResolvePathsResult
        } catch (error) {
            const message = (error as Error).message || 'Could not resolve local directory paths'
            this.logger.warn('Failed to resolve local directory paths', { paths: request.paths, error: message })
            return {
                directories: [],
                truncatedCount: 0,
                errors: request.paths.map(input => ({
                    input,
                    reason: 'not_found',
                    message,
                })),
            }
        }
    }

    async openPaths (paths: string[], options: OpenPathsOptions): Promise<OpenPathsOutcome> {
        await this.config.ready$.toPromise()
        const resolved = await this.resolvePaths({
            paths,
            cwd: options.cwd,
            allowFileParent: options.allowFileParent,
            maxCount: options.maxCount,
        })

        const openedDirectories: string[] = []
        const openedTabs: TerminalTabComponent[] = []
        let failureMessage: string | undefined = undefined

        if (resolved.directories.length > 0) {
            const batchResults = await this.openCoordinator.runBatch<SplitTabComponent, BaseTabComponent, PreparedLocalTab>(
                resolved.directories,
                options.overrideMode ?? 'default',
                {
                    getConfiguredMode: () => this.getConfiguredMode(),
                    getActiveSplitContext: () => this.getActiveSplitContext(),
                    getCurrentTabs: () => this.app.tabs,
                    getActiveTab: () => this.app.activeTab,
                    getSplitChildren: split => split.getAllTabs(),
                    onActionResolved: info => {
                        this.logger.info('Opening local directory terminal', {
                            source: options.source,
                            configuredMode: info.configuredMode,
                            explicitOverride: info.explicitOverride,
                            activeTabPreferSplit: info.splitContext.activeTabPreferSplit,
                            paneCount: info.splitContext.activeSplitPaneCount,
                            resolvedAction: info.resolvedAction,
                            cwd: info.directory,
                        })
                    },
                    prepareLocalTab: async (directory, plannedAction) => {
                        const localProfile = await this.terminalService.getDefaultLocalProfile()
                        if (!localProfile) {
                            const message = this.translate.instant('No local shell profile is available')
                            this.logger.warn('No local shell profile available to open directory', {
                                source: options.source,
                                cwd: directory,
                            })
                            return { prepared: null, errorMessage: message }
                        }
                        if (plannedAction === 'split-right') {
                            try {
                                const splitParams = await this.buildLocalSplitTabParameters(localProfile, directory)
                                if (!splitParams) {
                                    const message = this.translate.instant('Could not prepare local terminal for {path}', { path: directory })
                                    this.logger.warn('Could not build tab parameters for split local terminal', {
                                        source: options.source,
                                        cwd: directory,
                                    })
                                    return { prepared: null, errorMessage: message }
                                }
                                return { prepared: { profile: localProfile, splitParams } }
                            } catch (error) {
                                const detail = (error as Error).message
                                this.logger.warn('Failed to prepare local split terminal', {
                                    source: options.source,
                                    cwd: directory,
                                    error: detail,
                                })
                                return {
                                    prepared: null,
                                    errorMessage: detail || this.translate.instant('Failed to open local terminal'),
                                }
                            }
                        }
                        return { prepared: { profile: localProfile, splitParams: null } }
                    },
                    openInRightSplit: async (split, anchor, prepared) => {
                        if (!prepared.splitParams) {
                            return null
                        }
                        return this.openDirectoryInRightSplit(split, anchor, prepared.splitParams)
                    },
                    openInNewTab: async (directory, prepared) => {
                        try {
                            return await this.terminalService.openTab(prepared.profile, directory)
                        } catch (error) {
                            this.logger.warn('Failed to open local directory terminal in new tab', {
                                source: options.source,
                                cwd: directory,
                                error: (error as Error).message,
                            })
                            return null
                        }
                    },
                    onDirectoryOpened: (directory, tab) => {
                        openedDirectories.push(directory)
                        openedTabs.push(tab as TerminalTabComponent)
                        this.recordVisit(directory)
                    },
                },
            )

            for (const item of batchResults) {
                if (!item.tab && !failureMessage) {
                    failureMessage = item.errorMessage ?? this.translate.instant(
                        'Unable to open local terminal for {path}',
                        { path: item.directory },
                    )
                }
            }
        }

        if (options.bringToFront) {
            this.hostWindow.bringToFront()
        }

        if (resolved.truncatedCount > 0) {
            this.notifications.info(
                this.translate.instant(
                    'Opened {opened} folders ({skipped} skipped, maximum 5 at once)',
                    { opened: openedDirectories.length, skipped: resolved.truncatedCount },
                ),
            )
        }

        if (resolved.errors.length > 0 && !options.suppressErrorToast) {
            const first = resolved.errors[0]
            const summary = resolved.errors.length > 1
                ? `${first.message}: ${first.input} (+${resolved.errors.length - 1})`
                : `${first.message}: ${first.input}`
            this.notifications.error(summary)
        }
        if (failureMessage && !options.suppressErrorToast) {
            this.notifications.error(failureMessage)
        }

        return {
            openedDirectories,
            openedTabs,
            truncatedCount: resolved.truncatedCount,
            errors: resolved.errors,
            failureMessage,
        }
    }

    async openDirectory (
        directory: string,
        options: {
            source: LocalDirectoryOpenSource
            overrideMode?: DirectoryOpenOverride
            bringToFront?: boolean
            suppressErrorToast?: boolean
        },
    ): Promise<TerminalTabComponent | null> {
        const outcome = await this.openPaths([directory], {
            allowFileParent: false,
            overrideMode: options.overrideMode,
            source: options.source,
            bringToFront: options.bringToFront,
            suppressErrorToast: options.suppressErrorToast,
        })
        return outcome.openedTabs[0] ?? null
    }

    async pickAndOpenDirectory (
        overrideMode: DirectoryOpenOverride = 'default',
        source: LocalDirectoryOpenSource = 'quick-open',
    ): Promise<TerminalTabComponent | null> {
        const selected = await this.platform.pickDirectory()
        if (!selected) {
            return null
        }
        return this.openDirectory(selected, {
            source,
            overrideMode,
        })
    }

    openQuickOpenModal (): NgbModalRef | null {
        if (this.quickOpenModalRef) {
            return this.quickOpenModalRef
        }
        if (!this.quickOpenModalComponent) {
            this.logger.warn('DirectoryQuickOpenModalComponent is not registered')
            return null
        }
        const modalRef = this.ngbModal.open(this.quickOpenModalComponent, {
            windowClass: 'coport-directory-quick-open-modal',
        })
        this.quickOpenModalRef = modalRef
        void modalRef.result.finally(() => {
            if (this.quickOpenModalRef === modalRef) {
                this.quickOpenModalRef = null
            }
        }).catch(() => null)
        return modalRef
    }

    private async buildLocalSplitTabParameters (
        profile: PartialProfile<LocalProfile>,
        directory: string,
    ): Promise<NewTabParameters<BaseTabComponent> | null> {
        const fullProfile = this.profilesService.getConfigProxyForProfile(profile)
        const resolvedCwd = resolveGuestCWD(directory, fullProfile.options.fsBase)
        return this.profilesService.newTabParametersForProfile({
            ...fullProfile,
            options: {
                ...fullProfile.options,
                cwd: resolvedCwd ?? undefined,
            },
        })
    }

    private async openDirectoryInRightSplit (
        activeSplit: SplitTabComponent,
        focusedTab: BaseTabComponent,
        params: NewTabParameters<BaseTabComponent>,
    ): Promise<TerminalTabComponent | null> {
        const newTab = this.tabsService.create(params) as TerminalTabComponent
        try {
            await activeSplit.addTab(newTab, focusedTab, 'r')
            activeSplit.focus(newTab)
            return newTab
        } catch (error) {
            if (!newTab.parent) {
                newTab.destroy()
            }
            this.logger.warn('Failed to attach right-split local terminal', {
                error: (error as Error).message,
            })
            return null
        }
    }

    private getIpcRenderer (): ElectronInvokeRenderer | null {
        if (typeof window === 'undefined') {
            return null
        }
        try {
            const win = window as unknown as { require?: (id: string) => unknown }
            const electronModule = win.require?.('electron') as { ipcRenderer?: unknown } | undefined
            const renderer = electronModule?.ipcRenderer as Partial<ElectronInvokeRenderer> | undefined
            if (renderer && typeof renderer.invoke === 'function') {
                return renderer as ElectronInvokeRenderer
            }
        } catch {
            // Non-Electron runtime.
        }
        return null
    }
}
