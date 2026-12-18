import * as C from 'constants'
import { posix as path } from 'path'
import { Subscription } from 'rxjs'
import {
    AfterViewInit,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostBinding,
    HostListener,
    Inject,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    Optional,
    Output,
    SimpleChanges,
    ViewChild,
} from '@angular/core'
import { COPORT_LINKS, FileUpload, DirectoryUpload, DirectoryDownload, MenuItemOptions, NotificationsService, PlatformService } from 'tabby-core'
import { SFTPFile } from '../session/sftp'
import { FileBackend } from '../api/fileBackend'
import { SFTPContextMenuItemProvider } from '../api'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { SFTPCreateDirectoryModalComponent } from './sftpCreateDirectoryModal.component'
import { SFTPDeleteModalComponent } from './sftpDeleteModal.component'
import {
    BatchDeleteResult,
    buildBatchDeleteConfirm,
    formatBatchDeleteSummary,
    formatBatchDownloadSummary,
    resolveBatchDownloadConcurrency,
    runBatchDownload,
} from '../utils/filePanelBatch'
import {
    createDefaultFilePanelStateClient,
    FilePanelStateClient,
    FilePanelStateStore,
    getFilePanelScopeStorageKey,
    normalizeFilePanelPath,
    subscribeFilePanelStateChanges,
} from '../utils/filePanelState'
import {
    FilteredFileEntry,
    filterAndSortEntries,
    sortFileEntries,
} from '../utils/filePanelFilter'
import {
    createEmptyFileSelection,
    EMPTY_FILE_SELECTION_SUMMARY,
    FileSelectionState,
    FileSelectionSummary,
    getOrderedSelectedItems,
    pruneSelectionToVisible,
    selectAllVisible,
    selectItemRange,
    summarizeSelection,
    toggleItemSelection,
} from '../utils/filePanelSelection'
import {
    cancelPendingDirectoryUpload,
    cancelPendingFileUpload,
    extractErrorMessage,
    finalizeCanonicalDirectoryListing,
    isSFTPChannelClosedError,
    isTransientConnectionError,
    resolveCanonicalReadableDirectory,
    shouldSkipQueuedFileUpload,
} from '../utils/filePanelFallback'

interface DropUploadTarget {
    path: string
    backend: FileBackend | null
    epoch: number
    request: number
}

interface PathSegment {
    name: string
    path: string
}

interface FallbackNotice {
    requestedPath: string
    resolvedPath: string
    reason: string
}

interface PanelErrorNotice {
    path: string
    message: string
}

interface VisibleFileRow {
    index: number
    entry: FilteredFileEntry<SFTPFile>
    icon: string
    mode: string
    checked: boolean
}

interface FolderTraversalState {
    resolvedPaths: Map<string, string | null>
    totalSize: number
}

interface FolderBranchContext {
    ancestors: Set<string>
    physicalDir: string
}

const VIRTUAL_ROW_HEIGHT = 36
const VIRTUAL_THRESHOLD = 80
const VIRTUAL_OVERSCAN = 10
const VIRTUAL_MIN_WINDOW = 36
const MAX_SYMLINK_FOLLOW_DEPTH = 16

@Component({
    selector: 'sftp-panel',
    templateUrl: './sftpPanel.component.pug',
    styleUrls: ['./sftpPanel.component.scss'],
})
export class SFTPPanelComponent implements OnInit, AfterViewInit, OnChanges, OnDestroy {
    @HostBinding('attr.tabindex') readonly tabIndex = 0
    @Input() session: { openSFTP: (failedBackend?: FileBackend) => Promise<FileBackend> } // coport: Used by SSH and ADB.
    @Output() closed = new EventEmitter<void>()
    @Output() pathChange = new EventEmitter<string>()
    @Input() cwdDetectionAvailable: boolean | null = false
    @Input() rootLabel = 'SFTP' // coport: ADB uses the same panel.
    @Input() defaultPath = '/'
    @Input() stateScope: string | null = null

    @ViewChild('pathInput') pathInput?: ElementRef<HTMLInputElement>
    @ViewChild('filterInput') filterInput?: ElementRef<HTMLInputElement>
    @ViewChild('bodyContainer') bodyContainer?: ElementRef<HTMLElement>

    sftp: FileBackend
    fileList: SFTPFile[] | null = null
    filteredFileList: SFTPFile[] = []
    filteredEntries: FilteredFileEntry<SFTPFile>[] = []
    visibleEntries: VisibleFileRow[] = []
    topSpacerHeight = 0
    bottomSpacerHeight = 0
    pathSegments: PathSegment[] = []
    editingPath: string | null = null
    showFilter = false
    filterText = ''
    selectMode = false
    selectedIndex = -1
    selectionState: FileSelectionState = createEmptyFileSelection()
    selectionSummary: FileSelectionSummary = EMPTY_FILE_SELECTION_SUMMARY
    favorites: string[] = []
    recentPaths: string[] = []
    isCurrentPathFavorite = false
    showPlacesDropdown = false
    fallbackNotice: FallbackNotice | null = null
    errorNotice: PanelErrorNotice | null = null
    loadError: PanelErrorNotice | null = null

    private backend: FileBackend | null = null
    private failedBackendForReopen: FileBackend | null = null
    private backendClosedSub: Subscription | null = null
    private bodyResizeObserver: ResizeObserver | null = null
    private unsubscribeStateChanges: (() => void) | null = null
    private openModals = new Set<NgbModalRef>()
    private initialPathInput: string | null = null
    private currentPath = '/'
    private unfilteredEntries: FilteredFileEntry<SFTPFile>[] = []
    private rowMetaCache = new Map<string, { icon: string, mode: string }>()
    private visibleStartIndex = 0
    private visibleEndIndex = 0
    private navigation = 0
    private _sessionEpoch = 0
    private initialized = false
    private destroyed = false
    private persistentStore: FilePanelStateClient
    private memoryStore = new FilePanelStateStore(null)

    get sessionEpoch (): number {
        return this._sessionEpoch
    }

    isSessionActive (epoch: number, backend: FileBackend | null | undefined): boolean {
        return !this.destroyed &&
            epoch === this._sessionEpoch &&
            Boolean(backend) &&
            this.backend === backend
    }

    registerModal (modal: NgbModalRef): void {
        this.openModals.add(modal)
        modal.result.finally(() => {
            this.openModals.delete(modal)
        }).catch(() => null)
    }

    private dismissOpenModals (): void {
        for (const modal of [...this.openModals]) {
            try {
                modal.dismiss('session-changed')
            } catch {
                // Ignore already-closed modal.
            }
        }
        this.openModals.clear()
    }

    readonly getDropTarget = (): DropUploadTarget => ({
        path: this.path,
        backend: this.backend,
        epoch: this._sessionEpoch,
        request: this.navigation,
    })

    private readonly handleStorageEvent = (event: StorageEvent): void => {
        if (this.destroyed) {
            return
        }
        if (event.key === null || (this.stateScope && event.key === getFilePanelScopeStorageKey(this.stateScope))) {
            this.syncStoredPlaces()
            this.cdr.detectChanges()
        }
    }

    @Input()
    get path (): string {
        return this.currentPath
    }

    set path (value: string | null | undefined) {
        if (value == null || value.trim() === '') {
            this.initialPathInput = null
            return
        }
        this.initialPathInput = value
        this.currentPath = value
    }

    get isFilterActive (): boolean {
        return this.showFilter && this.filterText.trim() !== ''
    }

    get selectedCount (): number {
        return this.selectionState.selectedPaths.size
    }

    get isMultiSelectActive (): boolean {
        return this.selectMode || this.selectedCount > 0
    }

    toggleSelectMode (event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        this.showPlacesDropdown = false
        if (this.selectMode) {
            this.exitSelectMode()
        } else {
            this.selectMode = true
        }
        this.focusPanelIfOwned()
    }

    exitSelectMode (): void {
        this.selectMode = false
        this.clearSelection()
    }

    get isAllVisibleSelected (): boolean {
        return this.filteredFileList.length > 0 && this.selectionState.selectedPaths.size === this.filteredFileList.length
    }

    getSelectedItems (): SFTPFile[] {
        return getOrderedSelectedItems(this.filteredFileList, this.selectionState.selectedPaths)
    }

    getSelectedCount (): number {
        return this.selectionState.selectedPaths.size
    }

    isPathSelected (fullPath: string): boolean {
        return this.selectionState.selectedPaths.has(fullPath)
    }

    isItemSelected (item: SFTPFile): boolean {
        return this.selectionState.selectedPaths.has(item.fullPath)
    }

    clearSelection (): void {
        if (this.selectionState.selectedPaths.size === 0 && this.selectionState.anchorPath === null) {
            return
        }
        this.selectionState = createEmptyFileSelection()
        this.selectionSummary = EMPTY_FILE_SELECTION_SUMMARY
        this.syncVisibleRowChecked()
    }

    selectAllVisibleItems (): void {
        if (!this.fileList || this.filteredFileList.length === 0) {
            return
        }
        this.applySelectionState(
            selectAllVisible(this.getVisiblePaths(), this.selectionState.anchorPath),
        )
    }

    toggleSelectAllVisible (event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        if (this.isAllVisibleSelected) {
            this.clearSelection()
        } else {
            this.selectAllVisibleItems()
        }
        this.focusPanelIfOwned()
    }

    private getVisiblePaths (): string[] {
        return this.filteredFileList.map(item => item.fullPath)
    }

    private applySelectionState (next: FileSelectionState): void {
        this.selectionState = next
        this.selectionSummary = summarizeSelection(
            getOrderedSelectedItems(this.filteredFileList, next.selectedPaths),
        )
        this.syncVisibleRowChecked()
    }

    private syncVisibleRowChecked (): void {
        if (this.visibleEntries.length === 0) {
            return
        }
        for (const row of this.visibleEntries) {
            row.checked = this.selectionState.selectedPaths.has(row.entry.item.fullPath)
        }
    }

    private pruneSelectionToVisibleEntries (): void {
        if (this.selectionState.selectedPaths.size === 0 && this.selectionState.anchorPath === null) {
            this.selectionSummary = EMPTY_FILE_SELECTION_SUMMARY
            return
        }
        const next = pruneSelectionToVisible(this.selectionState, this.getVisiblePaths())
        this.selectionState = next
        this.selectionSummary = summarizeSelection(
            getOrderedSelectedItems(this.filteredFileList, next.selectedPaths),
        )
    }

    constructor (
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        public platform: PlatformService,
        private elementRef: ElementRef<HTMLElement>,
        private cdr: ChangeDetectorRef,
        @Optional() @Inject(SFTPContextMenuItemProvider) protected contextMenuProviders: SFTPContextMenuItemProvider[],
    ) {
        this.contextMenuProviders.sort((a, b) => a.weight - b.weight)
        this.persistentStore = createDefaultFilePanelStateClient()
    }

    async ngOnInit (): Promise<void> {
        this.initialized = true
        if (typeof window !== 'undefined') {
            window.addEventListener('storage', this.handleStorageEvent)
        }
        this.unsubscribeStateChanges = subscribeFilePanelStateChanges(event => {
            if (this.destroyed || !this.stateScope) {
                return
            }
            const evicted = Boolean(event.evictedScopes?.includes(this.stateScope))
            if (event.scope !== this.stateScope && !evicted) {
                return
            }
            this.syncStoredPlaces()
            if (event.source !== this.persistentStore || evicted) {
                this.cdr.detectChanges()
            } else {
                this.cdr.markForCheck()
            }
        })
        this.syncStoredPlaces()
        await this.initializeBackendAndNavigate()
    }

    ngAfterViewInit (): void {
        this.focusPanel()
        const body = this.bodyContainer?.nativeElement
        if (body && typeof ResizeObserver !== 'undefined') {
            this.bodyResizeObserver = new ResizeObserver(() => {
                this.handleBodyResize()
            })
            this.bodyResizeObserver.observe(body)
        }
    }

    ngOnChanges (changes: SimpleChanges): void {
        if (!this.initialized || this.destroyed) {
            return
        }
        const sessionChanged = 'session' in changes && !changes.session.firstChange
        const scopeChanged = 'stateScope' in changes && !changes.stateScope.firstChange
        if (!sessionChanged && !scopeChanged) {
            return
        }
        this._sessionEpoch++
        this.navigation++
        this.dismissOpenModals()
        this.backendClosedSub?.unsubscribe()
        this.backendClosedSub = null
        if (sessionChanged) {
            this.backend = null
            this.sftp = null as unknown as FileBackend
        }
        this.failedBackendForReopen = null
        if (!('path' in changes)) {
            this.initialPathInput = null
        }
        this.loadError = null
        this.errorNotice = null
        this.fallbackNotice = null
        this.editingPath = null
        this.showPlacesDropdown = false
        this.clearFilter()
        this.resetFileLists()
        this.currentPath = this.normalizePathValue(this.defaultPath)
        this.rebuildPathSegments(this.currentPath)
        this.syncStoredPlaces()
        this.cdr.markForCheck()
        void this.initializeBackendAndNavigate()
    }

    ngOnDestroy (): void {
        this.destroyed = true
        this._sessionEpoch++
        this.navigation++
        this.dismissOpenModals()
        this.detachBackend()
        this.failedBackendForReopen = null
        this.bodyResizeObserver?.disconnect()
        this.bodyResizeObserver = null
        this.unsubscribeStateChanges?.()
        this.unsubscribeStateChanges = null
        if (typeof window !== 'undefined') {
            window.removeEventListener('storage', this.handleStorageEvent)
        }
    }

    private detachBackend (rememberAsFailed = false): void {
        if (rememberAsFailed && this.backend) {
            this.failedBackendForReopen = this.backend
        }
        this.backendClosedSub?.unsubscribe()
        this.backendClosedSub = null
        this.backend = null
    }

    private attachBackend (backend: FileBackend): void {
        this.backend = backend
        this.sftp = backend
        this.failedBackendForReopen = null
        this.backendClosedSub?.unsubscribe()
        this.backendClosedSub = backend.closed$?.subscribe(() => {
            if (this.backend === backend) {
                this.navigation++
                this.detachBackend(true)
                if (!this.destroyed) {
                    this.resetFileLists()
                    this.loadError = {
                        path: this.currentPath,
                        message: backend.closedMessage ?? 'SFTP channel closed',
                    }
                    this.cdr.detectChanges()
                }
            }
        }) ?? null
    }

    private get activeStore (): FilePanelStateClient {
        return this.stateScope ? this.persistentStore : this.memoryStore
    }

    private get activeScope (): string {
        return this.stateScope ?? 'memory'
    }

    private get shouldPreserveDotDot (): boolean {
        if (this.backend) {
            return !this.backend.normalizePath
        }
        return this.activeScope.startsWith('ssh:')
    }

    private normalizePathValue (rawPath: string): string {
        if (this.backend?.normalizePath) {
            return normalizeFilePanelPath(this.backend.normalizePath(rawPath), false)
        }
        return normalizeFilePanelPath(rawPath, this.shouldPreserveDotDot)
    }

    private joinChildPath (basePath: string, childName: string): string {
        if (this.backend?.normalizePath) {
            return path.join(basePath, childName)
        }
        if (!basePath || basePath === '/') {
            return `/${childName}`
        }
        return basePath.endsWith('/') ? `${basePath}${childName}` : `${basePath}/${childName}`
    }

    private isDirectoryUnavailableError (error: unknown, backend: FileBackend | null = this.backend): boolean {
        return backend?.isDirectoryUnavailable?.(error) ?? false
    }

    private resetFileLists (): void {
        this.fileList = null
        this.unfilteredEntries = []
        this.filteredEntries = []
        this.filteredFileList = []
        this.visibleEntries = []
        this.topSpacerHeight = 0
        this.bottomSpacerHeight = 0
        this.visibleStartIndex = 0
        this.visibleEndIndex = 0
        this.selectedIndex = -1
        this.selectMode = false
        this.selectionState = createEmptyFileSelection()
        this.selectionSummary = EMPTY_FILE_SELECTION_SUMMARY
    }

    private async initializeBackendAndNavigate (
        overrideStartPath?: string,
        failedBackend: FileBackend | null = null,
        request = ++this.navigation,
    ): Promise<void> {
        const epoch = this._sessionEpoch
        const savedLastPath = this.activeStore.getLastPath(this.activeScope)
        const rawStartPath = overrideStartPath ?? savedLastPath ?? this.initialPathInput ?? this.defaultPath
        this.loadError = null
        this.errorNotice = null
        this.fallbackNotice = null

        if (!this.backend) {
            try {
                const backend = await this.session.openSFTP(failedBackend ?? undefined)
                if (this.destroyed || request !== this.navigation || epoch !== this._sessionEpoch) {
                    return
                }
                this.attachBackend(backend)
            } catch (error) {
                if (this.destroyed || request !== this.navigation || epoch !== this._sessionEpoch) {
                    return
                }
                const startPath = this.normalizePathValue(rawStartPath)
                const message = extractErrorMessage(error)
                this.setCurrentPath(startPath, false)
                this.loadError = { path: startPath, message }
                this.notifications.error(message)
                return
            }
        } else if (!this.backendClosedSub && this.backend.closed$) {
            this.attachBackend(this.backend)
        }

        await this.navigateWithFallback(this.normalizePathValue(rawStartPath), request)
    }

    private setCurrentPath (nextPath: string, emitChange = true): void {
        const normalized = this.normalizePathValue(nextPath)
        this.currentPath = normalized
        if (emitChange) {
            this.pathChange.next(normalized)
        }
        this.rebuildPathSegments(normalized)
        this.isCurrentPathFavorite = this.favorites.includes(normalized)
    }

    private rebuildPathSegments (targetPath: string): void {
        this.pathSegments = []
        if (targetPath === '/') {
            return
        }
        const parts = targetPath.split('/').filter(Boolean)
        let acc = ''
        for (const part of parts) {
            acc += `/${part}`
            this.pathSegments.push({
                name: part,
                path: acc,
            })
        }
    }

    private applyLoadedEntries (entries: SFTPFile[]): void {
        const sorted = sortFileEntries(entries)
        this.fileList = sorted
        this.rowMetaCache.clear()
        this.unfilteredEntries = sorted.map(item => {
            this.rowMetaCache.set(item.fullPath, {
                icon: this.getIcon(item),
                mode: this.getModeString(item),
            })
            return {
                item,
                tier: 0,
                ranges: [],
                segments: [{ text: item.name, highlighted: false }],
            }
        })
        this.updateFilteredList(true)
    }

    private syncStoredPlaces (): void {
        const record = this.activeStore.getScopeState(this.activeScope)
        this.favorites = record.favorites
        this.recentPaths = record.recent
        this.isCurrentPathFavorite = this.favorites.includes(this.currentPath)
    }

    private recordCurrentDirectory (dirPath: string): void {
        this.activeStore.recordVisit(this.activeScope, dirPath)
        this.syncStoredPlaces()
    }

    private isNavigationStale (request: number, epoch: number, backend: FileBackend | null): boolean {
        return this.destroyed || request !== this.navigation || !this.isSessionActive(epoch, backend)
    }

    private async navigateWithFallback (targetPath: string, request = ++this.navigation): Promise<void> {
        const backend = this.backend
        const epoch = this._sessionEpoch
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        const normalizedTarget = this.normalizePathValue(targetPath)
        this.setCurrentPath(normalizedTarget, false)
        this.clearFilter()
        this.resetFileLists()
        this.loadError = null
        this.errorNotice = null
        this.fallbackNotice = null

        const result = await resolveCanonicalReadableDirectory(
            normalizedTarget,
            dirPath => backend.readdir(dirPath),
            error => this.isDirectoryUnavailableError(error, backend),
            backend.resolvePath ? dirPath => backend.resolvePath!(dirPath) : undefined,
            rawPath => this.normalizePathValue(rawPath),
            () => this.isNavigationStale(request, epoch, backend),
            this.shouldPreserveDotDot,
        )

        if (result.cancelled || this.isNavigationStale(request, epoch, backend)) {
            return
        }

        if (result.ok) {
            this.setCurrentPath(result.path, true)
            this.applyLoadedEntries(result.entries)
            this.loadError = null
            if (result.fellBackFrom) {
                this.fallbackNotice = {
                    requestedPath: normalizedTarget,
                    resolvedPath: result.path,
                    reason: result.fallbackReason ?? 'Directory is unavailable',
                }
            }
            this.recordCurrentDirectory(result.path)
            this.focusPanelIfOwned()
            return
        }

        if (isSFTPChannelClosedError(result.error) && this.backend === backend) {
            this.detachBackend(true)
        }
        this.setCurrentPath(result.path, false)
        this.resetFileLists()
        this.loadError = {
            path: result.path,
            message: result.errorMessage,
        }
        this.notifications.error(result.errorMessage)
    }

    async navigate (newPath: string, _fallbackOnError = false): Promise<void> {
        await this.navigateWithRequest(newPath, ++this.navigation)
    }

    private async navigateWithRequest (newPath: string, request: number): Promise<void> {
        if (!this.backend) {
            await this.initializeBackendAndNavigate(newPath, this.failedBackendForReopen, request)
            return
        }
        const backend = this.backend
        const epoch = this._sessionEpoch
        const normalizedPath = this.normalizePathValue(newPath)
        const hadValidList = this.fileList !== null
        let errorTargetPath = normalizedPath
        this.showPlacesDropdown = false

        if (!hadValidList) {
            this.loadError = null
        }

        try {
            const rawEntries = await backend.readdir(normalizedPath)
            if (this.isNavigationStale(request, epoch, backend)) {
                return
            }
            const finalized = await finalizeCanonicalDirectoryListing(
                normalizedPath,
                rawEntries,
                backend.resolvePath ? dirPath => backend.resolvePath!(dirPath) : undefined,
                dirPath => backend.readdir(dirPath),
                rawPath => this.normalizePathValue(rawPath),
                () => this.isNavigationStale(request, epoch, backend),
                this.shouldPreserveDotDot,
                resolved => {
                    errorTargetPath = resolved
                },
            )
            if (finalized.cancelled || this.isNavigationStale(request, epoch, backend)) {
                return
            }
            const previousPath = this.currentPath
            if (finalized.path !== previousPath) {
                this.exitSelectMode()
            }
            this.setCurrentPath(finalized.path, true)
            this.clearFilter()
            this.fallbackNotice = null
            this.errorNotice = null
            this.loadError = null
            this.applyLoadedEntries(finalized.entries)
            this.recordCurrentDirectory(finalized.path)
            this.focusPanelIfOwned()
        } catch (error) {
            if (this.isNavigationStale(request, epoch, backend)) {
                return
            }
            const message = extractErrorMessage(error)
            const unavailable = this.isDirectoryUnavailableError(error, backend)
            const channelClosed = isSFTPChannelClosedError(error)
            const transient = isTransientConnectionError(error)
            this.notifications.error(message)
            if (hadValidList && (unavailable || !transient)) {
                this.errorNotice = {
                    path: errorTargetPath,
                    message,
                }
                this.cdr.detectChanges()
                this.focusPanelIfOwned()
            } else {
                if (channelClosed && this.backend === backend) {
                    this.detachBackend(true)
                }
                this.setCurrentPath(errorTargetPath, false)
                this.resetFileLists()
                this.loadError = {
                    path: errorTargetPath,
                    message,
                }
            }
        }
    }

    async retryLoad (): Promise<void> {
        const retryPath = this.loadError?.path ?? this.currentPath
        if (this.backend && !this.failedBackendForReopen) {
            await this.initializeBackendAndNavigate(retryPath, null)
            return
        }
        const failed = this.failedBackendForReopen
        this.detachBackend(false)
        this.failedBackendForReopen = null
        await this.initializeBackendAndNavigate(retryPath, failed)
    }

    refresh (): void {
        if (this.loadError) {
            void this.retryLoad()
            return
        }
        void this.navigate(this.path)
    }

    getFileType (fileExtension: string): string {
        const codeExtensions = ['js', 'ts', 'py', 'java', 'cpp', 'h', 'cs', 'html', 'css', 'rb', 'php', 'swift', 'go', 'kt', 'sh', 'json', 'cc', 'c', 'xml']
        const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp']
        const pdfExtensions = ['pdf']
        const archiveExtensions = ['zip', 'rar', 'tar', 'gz']
        const wordExtensions = ['doc', 'docx']
        const videoExtensions = ['mp4', 'avi', 'mkv', 'mov']
        const powerpointExtensions = ['ppt', 'pptx']
        const textExtensions = ['txt', 'log']
        const audioExtensions = ['mp3', 'wav', 'flac']
        const excelExtensions = ['xls', 'xlsx']

        const lowerCaseExtension = fileExtension.toLowerCase()

        if (codeExtensions.includes(lowerCaseExtension)) {
            return 'code'
        } else if (imageExtensions.includes(lowerCaseExtension)) {
            return 'image'
        } else if (pdfExtensions.includes(lowerCaseExtension)) {
            return 'pdf'
        } else if (archiveExtensions.includes(lowerCaseExtension)) {
            return 'archive'
        } else if (wordExtensions.includes(lowerCaseExtension)) {
            return 'word'
        } else if (videoExtensions.includes(lowerCaseExtension)) {
            return 'video'
        } else if (powerpointExtensions.includes(lowerCaseExtension)) {
            return 'powerpoint'
        } else if (textExtensions.includes(lowerCaseExtension)) {
            return 'text'
        } else if (audioExtensions.includes(lowerCaseExtension)) {
            return 'audio'
        } else if (excelExtensions.includes(lowerCaseExtension)) {
            return 'excel'
        } else {
            return 'unknown'
        }
    }

    getIcon (item: SFTPFile): string {
        if (item.isDirectory) {
            return 'fas fa-folder text-info'
        }
        if (item.isSymlink) {
            return 'fas fa-link text-warning'
        }
        const fileMatch = /\.([^.]+)$/.exec(item.name)
        const extension = fileMatch ? fileMatch[1] : null
        if (extension !== null) {
            const fileType = this.getFileType(extension)

            switch (fileType) {
                case 'unknown':
                    return 'fas fa-file'
                default:
                    return `fa-solid fa-file-${fileType} `
            }
        }
        return 'fas fa-file'
    }

    goUp (): void {
        if (this.path === '/') {
            return
        }
        if (this.backend?.normalizePath) {
            void this.navigate(path.dirname(this.path))
            return
        }
        const parts = this.path.split('/').filter(Boolean)
        if (parts.includes('..')) {
            void this.navigate(this.joinChildPath(this.path, '..'))
            return
        }
        parts.pop()
        void this.navigate(parts.length > 0 ? `/${parts.join('/')}` : '/')
    }

    private async resolveLink (
        item: SFTPFile,
        request?: number,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
        notifyError = true,
    ): Promise<SFTPFile | undefined> {
        if (!item.isSymlink) {
            return item
        }
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return undefined
        }
        try {
            const resolved = await backend.stat(item.fullPath)
            if (!this.isSessionActive(epoch, backend)) {
                return undefined
            }
            return resolved
        } catch (error) {
            if (notifyError && this.isSessionActive(epoch, backend) && (request === undefined || request === this.navigation)) {
                this.notifications.error(extractErrorMessage(error))
            }
            return undefined
        }
    }

    private getDownloadMode (item: SFTPFile): number | undefined {
        return item.hasMode === false ? undefined : item.mode
    }

    async open (item: SFTPFile, options?: { clearFilterOnDownload?: boolean }): Promise<void> {
        const backend = this.backend
        const epoch = this._sessionEpoch
        if (!backend) {
            return
        }
        const request = ++this.navigation
        const target = await this.resolveLink(item, request, backend, epoch)
        if (!target || !this.isSessionActive(epoch, backend) || request !== this.navigation) {
            return
        }
        if (target.isDirectory) {
            await this.navigateWithRequest(item.fullPath, request)
        } else {
            if (options?.clearFilterOnDownload) {
                this.clearFilter(true)
            }
            await this.download(item.fullPath, this.getDownloadMode(target), target.size, backend, epoch)
            if (options?.clearFilterOnDownload && this.isSessionActive(epoch, backend)) {
                this.focusPanelIfOwned()
            }
        }
    }

    onItemClick (item: SFTPFile, index: number, event?: MouseEvent): void {
        const isToggleMod = Boolean(event && (event.metaKey || event.ctrlKey))
        const isShift = Boolean(event?.shiftKey)
        if (isShift) {
            event?.preventDefault()
            event?.stopPropagation()
            const fallbackAnchor = this.selectedIndex >= 0 && this.selectedIndex < this.filteredEntries.length
                ? this.filteredEntries[this.selectedIndex].item.fullPath
                : null
            this.applySelectionState(
                selectItemRange(this.selectionState, this.getVisiblePaths(), item.fullPath, fallbackAnchor, isToggleMod),
            )
            this.selectedIndex = index
            this.focusPanelIfOwned()
            return
        }
        if (isToggleMod || this.selectMode) {
            event?.preventDefault()
            event?.stopPropagation()
            this.applySelectionState(toggleItemSelection(this.selectionState, item.fullPath))
            this.selectedIndex = index
            this.focusPanelIfOwned()
            return
        }
        if (this.selectedCount > 0) {
            this.clearSelection()
        }
        this.selectedIndex = index
        void this.open(item)
    }

    onCheckboxClick (item: SFTPFile, index: number, event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) {
            const fallbackAnchor = this.selectedIndex >= 0 && this.selectedIndex < this.filteredEntries.length
                ? this.filteredEntries[this.selectedIndex].item.fullPath
                : null
            this.applySelectionState(
                selectItemRange(this.selectionState, this.getVisiblePaths(), item.fullPath, fallbackAnchor, true),
            )
        } else {
            this.applySelectionState(toggleItemSelection(this.selectionState, item.fullPath))
        }
        this.selectedIndex = index
        this.focusPanelIfOwned()
    }

    onItemContextMenu (item: SFTPFile, index: number, event: MouseEvent): void {
        this.selectedIndex = index
        void this.showContextMenu(item, event)
    }

    async downloadSelectedItems (
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        const items = this.getSelectedItems()
        if (items.length === 0) {
            return
        }
        const batchId = Math.random().toString(16).slice(2, 10)
        const startedAt = Date.now()
        const batchLabel = items.length === 1 ? items[0].name : `${items.length} items`
        const hasDirsOrSymlinks = items.some(item => item.isDirectory || item.isSymlink)
        const knownBytes = items.reduce(
            (sum, item) => sum + (!item.isDirectory && !item.isSymlink && Number.isFinite(item.size) && item.size > 0 ? item.size : 0),
            0,
        )
        try {
            let preConfirmed = false
            if (!hasDirsOrSymlinks && backend.confirmLargeTransfer && knownBytes > 0) {
                const confirmed = await backend.confirmLargeTransfer('download', batchLabel, knownBytes, { itemCount: items.length })
                if (!confirmed || !this.isSessionActive(epoch, backend)) {
                    return
                }
                preConfirmed = true
            }
            const transfer = await this.platform.startDownloadBatch(
                batchLabel,
                knownBytes,
                () => this.isSessionActive(epoch, backend),
            )
            if (!transfer) {
                return
            }
            if (!this.isSessionActive(epoch, backend)) {
                transfer.cancel()
                transfer.close()
                return
            }
            console.info('[coport-file-batch]', {
                batchId,
                op: 'download',
                phase: 'start',
                selectedCount: items.length,
                knownBytes,
                concurrency: resolveBatchDownloadConcurrency(backend),
            })
            const result = await runBatchDownload(items, transfer, backend, {
                isActive: () => this.isSessionActive(epoch, backend),
                batchLabel,
                preConfirmedLargeTransfer: preConfirmed,
            })
            console.info('[coport-file-batch]', {
                batchId,
                op: 'download',
                phase: 'end',
                succeeded: result.succeededCount,
                totalFiles: result.totalFiles,
                failed: result.failed.length,
                cancelled: result.cancelled,
                aborted: result.aborted,
                durationMs: Date.now() - startedAt,
            })
            if (!this.isSessionActive(epoch, backend)) {
                return
            }
            const summary = formatBatchDownloadSummary(result)
            if (summary.level === 'error') {
                this.notifications.error(summary.message)
            } else if (summary.level === 'notice') {
                this.notifications.notice(summary.message)
            }
        } catch (error) {
            if (this.isSessionActive(epoch, backend)) {
                this.notifications.error(`Failed to download selected items: ${extractErrorMessage(error)}`)
            }
        }
    }

    async deleteSelectedItems (
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        const items = this.getSelectedItems()
        if (items.length === 0) {
            return
        }
        const batchId = Math.random().toString(16).slice(2, 10)
        const startedAt = Date.now()
        const targetDir = this.path
        const request = this.navigation
        const hasDirectories = items.some(item => item.isDirectory && !item.isSymlink)
        const confirmOptions = buildBatchDeleteConfirm(items, targetDir, {
            isSerial: Boolean(backend.sequentialFolderDownload),
        })
        const confirm = await this.platform.showMessageBox(confirmOptions)
        if (confirm.response !== 0) {
            return
        }
        if (!this.isSessionActive(epoch, backend) || request !== this.navigation || this.path !== targetDir) {
            return
        }
        console.info('[coport-file-batch]', {
            batchId,
            op: 'delete',
            phase: 'start',
            selectedCount: items.length,
            hasDirectories,
        })
        const modal = this.ngbModal.open(SFTPDeleteModalComponent, { backdrop: 'static' })
        this.registerModal(modal)
        modal.componentInstance.items = items
        modal.componentInstance.sftp = backend
        modal.componentInstance.shouldContinue = () => this.isSessionActive(epoch, backend)
        const result = await modal.result.catch(() => null) as BatchDeleteResult | null
        console.info('[coport-file-batch]', {
            batchId,
            op: 'delete',
            phase: 'end',
            deleted: result?.deletedCount ?? 0,
            failed: result?.failed.length ?? 0,
            aborted: result?.aborted ?? false,
            cancelled: result?.cancelled ?? false,
            durationMs: Date.now() - startedAt,
        })
        if (!this.isSessionActive(epoch, backend)) {
            return
        }
        this.clearSelection()
        if (result) {
            const summary = formatBatchDeleteSummary(result)
            if (summary.level === 'error') {
                this.notifications.error(summary.message)
            } else {
                this.notifications.notice(summary.message)
            }
        }
        if (!result?.aborted && request === this.navigation && this.path === targetDir) {
            await this.navigate(targetDir)
        }
    }

    async downloadItem (
        item: SFTPFile,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        const request = this.navigation
        const target = await this.resolveLink(item, request, backend, epoch)
        if (!target || !this.isSessionActive(epoch, backend) || request !== this.navigation) {
            return
        }
        if (target.isDirectory) {
            await this.downloadFolder(item, backend, epoch)
        } else {
            await this.download(item.fullPath, this.getDownloadMode(target), target.size, backend, epoch)
        }
    }

    async openCreateDirectoryModal (
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        const request = this.navigation
        const basePath = this.path
        const modal = this.ngbModal.open(SFTPCreateDirectoryModalComponent)
        this.registerModal(modal)
        const directoryName = await modal.result.catch(() => null)
        if (!this.isSessionActive(epoch, backend) || request !== this.navigation) {
            return
        }
        if (directoryName?.trim()) {
            const targetPath = this.joinChildPath(basePath, directoryName)
            backend.mkdir(targetPath).then(() => {
                if (!this.isSessionActive(epoch, backend)) {
                    return
                }
                this.notifications.notice('The directory was created successfully')
                if (request === this.navigation) {
                    void this.navigate(targetPath)
                }
            }).catch(() => {
                if (this.isSessionActive(epoch, backend)) {
                    this.notifications.error('The directory could not be created')
                }
            })
        }
    }

    async upload (): Promise<void> {
        const backend = this.backend
        const epoch = this._sessionEpoch
        if (!backend) {
            return
        }
        const request = this.navigation
        const target = this.path
        let transfers: FileUpload[] = []
        const handled = new Set<FileUpload>()
        let uploadedAny = false
        try {
            transfers = await this.platform.startUpload({ multiple: true })
            if (!this.isSessionActive(epoch, backend)) {
                for (const transfer of transfers) {
                    this.cancelFileUpload(transfer, handled)
                }
                return
            }
            if (backend.sequentialFolderDownload) {
                for (const transfer of transfers) {
                    if (!this.isSessionActive(epoch, backend)) {
                        this.cancelFileUpload(transfer, handled)
                        continue
                    }
                    if (await this.uploadSingleFile(transfer, target, backend, epoch, handled)) {
                        uploadedAny = true
                    }
                }
                if (uploadedAny && this.isSessionActive(epoch, backend) && request === this.navigation && this.path === target) {
                    await this.navigate(target)
                }
            } else {
                await Promise.all(transfers.map(t => this.uploadOne(t, target, request, backend, epoch, handled)))
            }
        } catch (error) {
            for (const transfer of transfers) {
                this.cancelFileUpload(transfer, handled)
            }
            if (this.isSessionActive(epoch, backend)) {
                this.notifications.error(extractErrorMessage(error))
                if (uploadedAny && request === this.navigation && this.path === target) {
                    void this.navigate(target)
                }
            }
        }
    }

    private cancelFileUpload (transfer: FileUpload, handled?: Set<FileUpload>): void {
        cancelPendingFileUpload(transfer, handled)
    }

    private cancelDirectoryUpload (transfer: DirectoryUpload, handled?: Set<FileUpload>): void {
        cancelPendingDirectoryUpload(transfer, handled)
    }

    async uploadFolder (): Promise<void> {
        const backend = this.backend
        const epoch = this._sessionEpoch
        if (!backend) {
            return
        }
        const request = this.navigation
        const target = this.path
        try {
            const transfer = await this.platform.startUploadDirectory()
            if (!this.isSessionActive(epoch, backend)) {
                this.cancelDirectoryUpload(transfer)
                return
            }
            await this.uploadOneFolder(transfer, target, request, backend, epoch)
        } catch (error) {
            if (this.isSessionActive(epoch, backend)) {
                this.notifications.error(extractErrorMessage(error))
            }
        }
    }

    async uploadOneFolder (
        transfer: DirectoryUpload,
        target: string | DropUploadTarget = this.path,
        request = this.navigation,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        const base = typeof target === 'string' ? target : target.path
        const resolvedRequest = typeof target === 'string' ? request : target.request
        const resolvedBackend = typeof target === 'string' ? backend : target.backend
        const resolvedEpoch = typeof target === 'string' ? epoch : target.epoch
        if (!resolvedBackend || !this.isSessionActive(resolvedEpoch, resolvedBackend)) {
            this.cancelDirectoryUpload(transfer)
            return
        }
        const handled = new Set<FileUpload>()
        try {
            const mutated = await this.uploadDirectoryEntries(transfer, base, resolvedBackend, resolvedEpoch, handled)
            if (!this.isSessionActive(resolvedEpoch, resolvedBackend)) {
                this.cancelDirectoryUpload(transfer, handled)
                return
            }
            if (mutated && resolvedRequest === this.navigation && base === this.path) {
                await this.navigate(base)
            }
        } catch (error) {
            this.cancelDirectoryUpload(transfer, handled)
            if (this.isSessionActive(resolvedEpoch, resolvedBackend)) {
                this.notifications.error(extractErrorMessage(error))
            }
        }
    }

    private async uploadDirectoryEntries (
        transfer: DirectoryUpload,
        directory: string,
        backend: FileBackend,
        epoch: number,
        handled: Set<FileUpload>,
    ): Promise<boolean> {
        if (!this.isSessionActive(epoch, backend)) {
            return false
        }
        let mutated = false
        for (const child of transfer.getChildrens()) {
            if (!this.isSessionActive(epoch, backend)) {
                return mutated
            }
            const target = this.joinChildPath(directory, child.getName())
            if (child instanceof DirectoryUpload) {
                try {
                    await backend.mkdir(target)
                    mutated = true
                } catch {
                    // Intentionally ignoring errors from making duplicate dirs.
                }
                if (!this.isSessionActive(epoch, backend)) {
                    return mutated
                }
                if (await this.uploadDirectoryEntries(child, target, backend, epoch, handled)) {
                    mutated = true
                }
            } else {
                if (shouldSkipQueuedFileUpload(child)) {
                    handled.add(child)
                    continue
                }
                if (backend.confirmLargeTransfer) {
                    const confirmed = await backend.confirmLargeTransfer('upload', child.getName(), child.getSize())
                    if (!confirmed || !this.isSessionActive(epoch, backend) || shouldSkipQueuedFileUpload(child)) {
                        this.cancelFileUpload(child, handled)
                        continue
                    }
                }
                handled.add(child)
                await backend.upload(target, child)
                mutated = true
            }
        }
        return mutated
    }

    private async uploadSingleFile (
        transfer: FileUpload,
        target: string,
        backend: FileBackend,
        epoch: number,
        handled?: Set<FileUpload>,
    ): Promise<boolean> {
        if (!this.isSessionActive(epoch, backend)) {
            this.cancelFileUpload(transfer, handled)
            return false
        }
        if (shouldSkipQueuedFileUpload(transfer)) {
            handled?.add(transfer)
            return false
        }
        if (backend.confirmLargeTransfer) {
            const confirmed = await backend.confirmLargeTransfer('upload', transfer.getName(), transfer.getSize())
            if (!confirmed || !this.isSessionActive(epoch, backend) || shouldSkipQueuedFileUpload(transfer)) {
                this.cancelFileUpload(transfer, handled)
                return false
            }
        }
        handled?.add(transfer)
        await backend.upload(this.joinChildPath(target, transfer.getName()), transfer)
        return true
    }

    async uploadOne (
        transfer: FileUpload,
        target = this.path,
        request = this.navigation,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
        handled?: Set<FileUpload>,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            this.cancelFileUpload(transfer, handled)
            return
        }
        const uploaded = await this.uploadSingleFile(transfer, target, backend, epoch, handled)
        if (uploaded && this.isSessionActive(epoch, backend) && request === this.navigation && this.path === target) {
            await this.navigate(target)
        }
    }

    async download (
        itemPath: string,
        mode: number | undefined,
        size: number,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        try {
            if (backend.confirmLargeTransfer) {
                const confirmed = await backend.confirmLargeTransfer('download', path.basename(itemPath), size)
                if (!confirmed || !this.isSessionActive(epoch, backend)) {
                    return
                }
            }
            const transfer = await this.platform.startDownload(
                path.basename(itemPath),
                mode,
                size,
                undefined,
                backend.atomicDownloads,
                () => this.isSessionActive(epoch, backend),
                backend.preserveExistingMode,
            )
            if (!transfer) {
                return
            }
            if (!this.isSessionActive(epoch, backend)) {
                transfer.cancel()
                return
            }
            await backend.download(itemPath, transfer)
        } catch (error) {
            if (this.isSessionActive(epoch, backend)) {
                this.notifications.error(extractErrorMessage(error))
            }
        }
    }

    async downloadFolder (
        folder: SFTPFile,
        backend: FileBackend | null = this.backend,
        epoch = this._sessionEpoch,
    ): Promise<void> {
        if (!backend || !this.isSessionActive(epoch, backend)) {
            return
        }
        try {
            const transfer = await this.platform.startDownloadDirectory(
                folder.name,
                0,
                () => this.isSessionActive(epoch, backend),
            )
            if (!transfer) {
                return
            }
            if (!this.isSessionActive(epoch, backend)) {
                transfer.cancel()
                return
            }

            try {
                if (backend.sequentialFolderDownload) {
                    await this.calculateFolderSizeAndUpdate(folder, transfer, backend, epoch)
                    if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                        transfer.cancel()
                        return
                    }
                    await this.downloadFolderRecursive(folder, transfer, '', backend, epoch)
                } else {
                    // Start background size calculation and download simultaneously
                    const sizeCalculationPromise = this.calculateFolderSizeAndUpdate(folder, transfer, backend, epoch)
                    const downloadPromise = this.downloadFolderRecursive(folder, transfer, '', backend, epoch)
                    await Promise.all([sizeCalculationPromise, downloadPromise])
                }
                if (!this.isSessionActive(epoch, backend)) {
                    transfer.cancel()
                    return
                }
                transfer.setStatus('')
                transfer.setCompleted(true)
            } catch (error) {
                transfer.cancel()
                throw error
            } finally {
                transfer.close()
            }
        } catch (error) {
            if (this.isSessionActive(epoch, backend)) {
                this.notifications.error(`Failed to download folder: ${extractErrorMessage(error)}`)
                throw error
            }
        }
    }

    private async resolveSymlinkDirectoryPath (
        itemPath: string,
        backend: FileBackend,
        epoch: number,
        physicalParentDir?: string,
    ): Promise<string | undefined> {
        if (!this.isSessionActive(epoch, backend)) {
            return undefined
        }
        if (backend.resolvePath && backend.normalizePath) {
            try {
                const resolved = await backend.resolvePath(itemPath)
                if (!this.isSessionActive(epoch, backend)) {
                    return undefined
                }
                if (resolved) {
                    return normalizeFilePanelPath(resolved, false)
                }
            } catch {
                // Fall back to readlink resolution below.
            }
        }
        let current = normalizeFilePanelPath(itemPath, false)
        const seen = new Set<string>([current])
        for (let depth = 0; depth < MAX_SYMLINK_FOLLOW_DEPTH; depth++) {
            if (!this.isSessionActive(epoch, backend)) {
                return undefined
            }
            try {
                const linkTarget = await backend.readlink(current)
                if (!this.isSessionActive(epoch, backend)) {
                    return undefined
                }
                if (!linkTarget) {
                    return current
                }
                const baseDir = depth === 0 && physicalParentDir ? physicalParentDir : path.dirname(current)
                const next = normalizeFilePanelPath(path.resolve(baseDir, linkTarget), false)
                if (seen.has(next)) {
                    return next
                }
                seen.add(next)
                current = next
            } catch {
                return current
            }
        }
        return current
    }

    private async initFolderTraversalState (
        folder: SFTPFile,
        backend: FileBackend,
        epoch: number,
    ): Promise<{ state: FolderTraversalState, branch: FolderBranchContext }> {
        const normalizedRoot = normalizeFilePanelPath(folder.fullPath, false)
        const ancestors = new Set<string>([normalizedRoot])
        const resolvedPaths = new Map<string, string | null>()
        let physicalDir = normalizedRoot
        if (folder.isSymlink) {
            const resolved = await this.resolveSymlinkDirectoryPath(folder.fullPath, backend, epoch)
            if (resolved) {
                ancestors.add(resolved)
                resolvedPaths.set(normalizedRoot, resolved)
                resolvedPaths.set(resolved, resolved)
                physicalDir = resolved
            }
        }
        return {
            state: {
                resolvedPaths,
                totalSize: 0,
            },
            branch: {
                ancestors,
                physicalDir,
            },
        }
    }

    private async resolveCanonicalAncestorPath (
        ancestor: string,
        backend: FileBackend,
        epoch: number,
        state: FolderTraversalState,
    ): Promise<string | null> {
        const cached = state.resolvedPaths.get(ancestor)
        if (cached !== undefined) {
            return cached
        }
        let resolvedAncestor: string | null = null
        try {
            const resolved = await backend.resolvePath!(ancestor)
            if (!this.isSessionActive(epoch, backend)) {
                return null
            }
            resolvedAncestor = resolved ? normalizeFilePanelPath(resolved, false) : null
        } catch {
            resolvedAncestor = null
        }
        state.resolvedPaths.set(ancestor, resolvedAncestor)
        if (resolvedAncestor) {
            state.resolvedPaths.set(resolvedAncestor, resolvedAncestor)
        }
        return resolvedAncestor
    }

    private async tryEnterFolderDirectory (
        item: SFTPFile,
        backend: FileBackend,
        epoch: number,
        state: FolderTraversalState,
        branch: FolderBranchContext,
    ): Promise<FolderBranchContext | null> {
        if (!this.isSessionActive(epoch, backend)) {
            return null
        }
        const normalizedPath = normalizeFilePanelPath(item.fullPath, false)
        if (branch.ancestors.has(normalizedPath)) {
            return null
        }
        if (!item.isSymlink) {
            const physicalPath = normalizeFilePanelPath(path.join(branch.physicalDir, item.name), false)
            if (branch.ancestors.has(physicalPath)) {
                return null
            }
            const nextAncestors = new Set(branch.ancestors)
            nextAncestors.add(normalizedPath)
            nextAncestors.add(physicalPath)
            return { ancestors: nextAncestors, physicalDir: physicalPath }
        }
        const nextAncestors = new Set(branch.ancestors)
        if (backend.resolvePath && backend.normalizePath) {
            for (const ancestor of branch.ancestors) {
                const resolvedAncestor = await this.resolveCanonicalAncestorPath(ancestor, backend, epoch, state)
                if (!this.isSessionActive(epoch, backend)) {
                    return null
                }
                if (resolvedAncestor) {
                    nextAncestors.add(resolvedAncestor)
                }
            }
        }
        const resolvedTarget = await this.resolveSymlinkDirectoryPath(item.fullPath, backend, epoch, branch.physicalDir)
        if (!this.isSessionActive(epoch, backend)) {
            return null
        }
        if (nextAncestors.has(normalizedPath) || (resolvedTarget && nextAncestors.has(resolvedTarget))) {
            return null
        }
        nextAncestors.add(normalizedPath)
        if (resolvedTarget) {
            nextAncestors.add(resolvedTarget)
            state.resolvedPaths.set(normalizedPath, resolvedTarget)
            state.resolvedPaths.set(resolvedTarget, resolvedTarget)
            return { ancestors: nextAncestors, physicalDir: resolvedTarget }
        }
        return { ancestors: nextAncestors, physicalDir: normalizedPath }
    }

    private async calculateFolderSizeAndUpdate (
        folder: SFTPFile,
        transfer: DirectoryDownload,
        backend: FileBackend,
        epoch: number,
        state?: FolderTraversalState,
        branch?: FolderBranchContext,
    ): Promise<number> {
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            return state?.totalSize ?? 0
        }
        let traversal = state
        let currentBranch = branch
        if (!traversal || !currentBranch) {
            const initialized = await this.initFolderTraversalState(folder, backend, epoch)
            traversal = initialized.state
            currentBranch = initialized.branch
        }
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            return traversal.totalSize
        }
        const items = await backend.readdir(folder.fullPath)
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            return traversal.totalSize
        }
        for (const item of items) {
            if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                return traversal.totalSize
            }
            const target = item.isSymlink
                ? await this.resolveLink(item, undefined, backend, epoch, false)
                : item
            if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                return traversal.totalSize
            }
            if (!target) {
                continue
            }
            if (target.isDirectory) {
                const nextBranch = await this.tryEnterFolderDirectory(
                    item,
                    backend,
                    epoch,
                    traversal,
                    currentBranch,
                )
                if (!nextBranch) {
                    continue
                }
                await this.calculateFolderSizeAndUpdate(item, transfer, backend, epoch, traversal, nextBranch)
            } else {
                traversal.totalSize += target.size
                transfer.setTotalSize(traversal.totalSize)
            }
        }
        return traversal.totalSize
    }

    private async downloadFolderRecursive (
        folder: SFTPFile,
        transfer: DirectoryDownload,
        relativePath: string,
        backend: FileBackend,
        epoch: number,
        state?: FolderTraversalState,
        branch?: FolderBranchContext,
    ): Promise<void> {
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            throw new Error('Download cancelled')
        }
        let traversal = state
        let currentBranch = branch
        if (!traversal || !currentBranch) {
            const initialized = await this.initFolderTraversalState(folder, backend, epoch)
            traversal = initialized.state
            currentBranch = initialized.branch
        }
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            throw new Error('Download cancelled')
        }
        const items = await backend.readdir(folder.fullPath)
        if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
            throw new Error('Download cancelled')
        }

        for (const item of items) {
            if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                throw new Error('Download cancelled')
            }

            const itemRelativePath = relativePath ? `${relativePath}/${item.name}` : item.name
            transfer.setStatus(itemRelativePath)

            const target = item.isSymlink
                ? await this.resolveLink(item, undefined, backend, epoch, true)
                : item
            if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                throw new Error('Download cancelled')
            }
            if (!target) {
                continue
            }

            if (target.isDirectory) {
                const nextBranch = await this.tryEnterFolderDirectory(
                    item,
                    backend,
                    epoch,
                    traversal,
                    currentBranch,
                )
                if (!nextBranch) {
                    if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                        throw new Error('Download cancelled')
                    }
                    continue
                }
                if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                    throw new Error('Download cancelled')
                }
                await transfer.createDirectory(itemRelativePath)
                if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                    throw new Error('Download cancelled')
                }
                await this.downloadFolderRecursive(item, transfer, itemRelativePath, backend, epoch, traversal, nextBranch)
            } else {
                if (backend.confirmLargeTransfer) {
                    const confirmed = await backend.confirmLargeTransfer('download', itemRelativePath, target.size)
                    if (transfer.isCancelled() || !this.isSessionActive(epoch, backend)) {
                        throw new Error('Download cancelled')
                    }
                    if (!confirmed) {
                        transfer.setTotalSize(Math.max(0, transfer.getTotalSize() - target.size))
                        continue
                    }
                }
                const fileDownload = await transfer.createFile(
                    itemRelativePath,
                    this.getDownloadMode(target),
                    target.size,
                    backend.atomicDownloads,
                    backend.preserveExistingMode,
                )
                if (!this.isSessionActive(epoch, backend)) {
                    fileDownload.cancel()
                    throw new Error('Download cancelled')
                }
                await backend.download(item.fullPath, fileDownload)
            }
        }
    }

    getModeString (item: SFTPFile): string {
        const s = 'SGdrwxrwxrwx'
        const e = '   ---------'
        const c = [
            0o4000, 0o2000, C.S_IFDIR,
            C.S_IRUSR, C.S_IWUSR, C.S_IXUSR,
            C.S_IRGRP, C.S_IWGRP, C.S_IXGRP,
            C.S_IROTH, C.S_IWOTH, C.S_IXOTH,
        ]
        let result = ''
        for (let i = 0; i < c.length; i++) {
            result += item.mode & c[i] ? s[i] : e[i]
        }
        return result
    }

    async buildContextMenu (item: SFTPFile): Promise<MenuItemOptions[]> {
        let items: MenuItemOptions[] = []
        for (const section of await Promise.all(this.contextMenuProviders.map(x => x.getItems(item, this)))) {
            items.push({ type: 'separator' })
            items = items.concat(section)
        }
        return items.slice(1)
    }

    async showContextMenu (item: SFTPFile, event: MouseEvent): Promise<void> {
        event.preventDefault()
        event.stopPropagation()
        this.platform.popupContextMenu(await this.buildContextMenu(item), event)
    }

    get shouldShowCWDTip (): boolean {
        return !window.localStorage.sshCWDTipDismissed
    }

    dismissCWDTip (): void {
        window.localStorage.sshCWDTipDismissed = 'true'
    }

    openCWDDetectionDoc (): void {
        this.platform.openExternal(COPORT_LINKS.cwdDetectionDoc)
    }

    editPath (event?: Event): void {
        event?.stopPropagation()
        this.showPlacesDropdown = false
        this.editingPath = this.path
        this.cdr.detectChanges()
        const input = this.pathInput?.nativeElement
        if (input) {
            input.focus()
            input.select()
        }
    }

    onPathInputKeyDown (event: KeyboardEvent): void {
        if (event.isComposing || event.keyCode === 229) {
            event.stopPropagation()
            return
        }
        if (event.key === 'Enter') {
            this.confirmPath(event)
            return
        }
        if (event.key === 'Escape') {
            this.cancelPathEdit(event)
        }
    }

    confirmPath (event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        if (this.editingPath === null) {
            return
        }
        const raw = this.editingPath
        this.editingPath = null
        const target = raw.trim() === '' ? '/' : raw
        void this.navigate(target)
    }

    cancelPathEdit (event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        if (this.editingPath === null) {
            return
        }
        this.editingPath = null
        if (event?.type !== 'blur') {
            this.cdr.detectChanges()
            this.focusPanel()
        }
    }

    toggleCurrentFavorite (event?: Event): void {
        event?.stopPropagation()
        this.activeStore.toggleFavorite(this.activeScope, this.path)
        this.syncStoredPlaces()
    }

    removeFavoritePath (targetPath: string, event?: Event): void {
        event?.stopPropagation()
        this.activeStore.removeFavorite(this.activeScope, targetPath)
        this.syncStoredPlaces()
    }

    togglePlacesDropdown (event?: Event): void {
        event?.stopPropagation()
        this.syncStoredPlaces()
        this.showPlacesDropdown = !this.showPlacesDropdown
    }

    openPlace (targetPath: string, event?: Event): void {
        event?.stopPropagation()
        this.showPlacesDropdown = false
        void this.navigate(targetPath)
    }

    getPathLabel (targetPath: string): string {
        if (targetPath === '/') {
            return '/'
        }
        const base = path.basename(targetPath)
        const duplicates = this.favorites.filter(item => item !== '/' && path.basename(item) === base)
        if (duplicates.length > 1) {
            const parent = path.basename(path.dirname(targetPath))
            return parent ? `${parent}/${base}` : targetPath
        }
        return base || targetPath
    }

    close (): void {
        this.closed.emit()
    }

    openFilter (event?: Event): void {
        event?.stopPropagation()
        this.showPlacesDropdown = false
        this.showFilter = true
        this.cdr.detectChanges()
        const input = this.filterInput?.nativeElement
        if (input) {
            input.focus()
            input.setSelectionRange(this.filterText.length, this.filterText.length)
        }
    }

    clearFilter (refocusPanel = false): void {
        this.showFilter = false
        this.filterText = ''
        this.updateFilteredList(false)
        if (refocusPanel) {
            this.focusPanel()
        }
    }

    onFilterTextChange (value: string): void {
        this.filterText = value
        this.onFilterChange()
    }

    onFilterChange (): void {
        this.updateFilteredList(true)
    }

    trackByVisibleRow (_index: number, row: VisibleFileRow): string {
        return row.entry.item.fullPath
    }

    trackBySegment (index: number): number {
        return index
    }

    onBodyScroll (): void {
        if (this.filteredEntries.length <= VIRTUAL_THRESHOLD) {
            return
        }
        const { start, end } = this.computeVisibleRange(this.filteredEntries.length)
        if (start !== this.visibleStartIndex || end !== this.visibleEndIndex) {
            this.updateVisibleEntries(start, end)
        }
    }

    private handleBodyResize (): void {
        if (this.destroyed || this.filteredEntries.length <= VIRTUAL_THRESHOLD) {
            return
        }
        const { start, end } = this.computeVisibleRange(this.filteredEntries.length)
        if (start !== this.visibleStartIndex || end !== this.visibleEndIndex) {
            this.updateVisibleEntries(start, end)
            this.cdr.detectChanges()
        }
    }

    private computeVisibleRange (total: number): { start: number, end: number } {
        if (total <= VIRTUAL_THRESHOLD) {
            return { start: 0, end: total }
        }
        const body = this.bodyContainer?.nativeElement
        const scrollTop = body?.scrollTop ?? 0
        const viewportHeight = body && body.clientHeight > 0 ? body.clientHeight : 480
        const windowCount = Math.max(
            VIRTUAL_MIN_WINDOW,
            Math.ceil(viewportHeight / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2,
        )
        const start = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN)
        const end = Math.min(total, start + windowCount)
        return { start, end }
    }

    private updateVisibleEntries (explicitStart?: number, explicitEnd?: number): void {
        const total = this.filteredEntries.length
        if (total === 0) {
            this.visibleEntries = []
            this.topSpacerHeight = 0
            this.bottomSpacerHeight = 0
            this.visibleStartIndex = 0
            this.visibleEndIndex = 0
            return
        }
        const range = explicitStart !== undefined && explicitEnd !== undefined
            ? { start: explicitStart, end: explicitEnd }
            : this.computeVisibleRange(total)
        this.visibleStartIndex = range.start
        this.visibleEndIndex = range.end
        this.topSpacerHeight = range.start * VIRTUAL_ROW_HEIGHT
        this.bottomSpacerHeight = (total - range.end) * VIRTUAL_ROW_HEIGHT
        const rows: VisibleFileRow[] = new Array(range.end - range.start)
        for (let i = range.start; i < range.end; i++) {
            const entry = this.filteredEntries[i]
            let meta = this.rowMetaCache.get(entry.item.fullPath)
            if (!meta) {
                meta = {
                    icon: this.getIcon(entry.item),
                    mode: this.getModeString(entry.item),
                }
                this.rowMetaCache.set(entry.item.fullPath, meta)
            }
            rows[i - range.start] = {
                index: i,
                entry,
                icon: meta.icon,
                mode: meta.mode,
                checked: this.selectionState.selectedPaths.has(entry.item.fullPath),
            }
        }
        this.visibleEntries = rows
    }

    focusPanel (): void {
        if (this.destroyed || this.editingPath !== null || this.ngbModal.hasOpenModals()) {
            return
        }
        this.elementRef.nativeElement.focus({ preventScroll: true })
    }

    private focusPanelIfOwned (): void {
        if (this.destroyed || this.editingPath !== null || this.ngbModal.hasOpenModals()) {
            return
        }
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (
            !active ||
            active === document.body ||
            active === document.documentElement ||
            this.elementRef.nativeElement.contains(active)
        ) {
            this.focusPanel()
        }
    }

    private updateFilteredList (resetSelection: boolean): void {
        if (!this.fileList) {
            this.filteredEntries = []
            this.filteredFileList = []
            this.visibleEntries = []
            this.topSpacerHeight = 0
            this.bottomSpacerHeight = 0
            this.visibleStartIndex = 0
            this.visibleEndIndex = 0
            this.selectedIndex = -1
            return
        }

        if (!this.isFilterActive) {
            this.filteredEntries = this.unfilteredEntries
            this.filteredFileList = this.fileList
        } else {
            this.filteredEntries = filterAndSortEntries(this.fileList, this.filterText)
            this.filteredFileList = this.filteredEntries.map(entry => entry.item)
        }

        this.pruneSelectionToVisibleEntries()

        if (this.filteredEntries.length === 0) {
            this.selectedIndex = -1
        } else if (resetSelection || this.selectedIndex < 0 || this.selectedIndex >= this.filteredEntries.length) {
            this.selectedIndex = 0
            if (resetSelection && this.bodyContainer?.nativeElement) {
                this.bodyContainer.nativeElement.scrollTop = 0
            }
        }
        this.updateVisibleEntries()
    }

    private moveSelection (delta: number): void {
        const count = this.filteredEntries.length
        if (count === 0) {
            this.selectedIndex = -1
            return
        }
        if (this.selectedIndex < 0) {
            this.selectedIndex = delta > 0 ? 0 : count - 1
        } else {
            this.selectedIndex = Math.max(0, Math.min(count - 1, this.selectedIndex + delta))
        }
        this.cdr.detectChanges()
        this.scrollSelectedIntoView()
    }

    private scrollSelectedIntoView (): void {
        if (this.selectedIndex < 0) {
            return
        }
        if (this.filteredEntries.length > VIRTUAL_THRESHOLD && this.bodyContainer?.nativeElement) {
            const body = this.bodyContainer.nativeElement
            const viewportHeight = body.clientHeight > 0 ? body.clientHeight : 480
            const rowTop = this.selectedIndex * VIRTUAL_ROW_HEIGHT
            const rowBottom = rowTop + VIRTUAL_ROW_HEIGHT
            if (rowTop < body.scrollTop) {
                body.scrollTop = rowTop
            } else if (rowBottom > body.scrollTop + viewportHeight) {
                body.scrollTop = Math.max(0, rowBottom - viewportHeight)
            }
            this.updateVisibleEntries()
            this.cdr.detectChanges()
        }
        const selectedEl = this.elementRef.nativeElement.querySelector<HTMLElement>(
            `.list-group-item[data-index="${this.selectedIndex}"]`,
        )
        selectedEl?.scrollIntoView({ block: 'nearest' })
    }

    private async activateSelectedItem (): Promise<void> {
        if (this.selectedCount > 0) {
            await this.downloadSelectedItems()
            return
        }
        if (this.selectedIndex < 0 || this.selectedIndex >= this.filteredEntries.length) {
            return
        }
        const item = this.filteredEntries[this.selectedIndex].item
        await this.open(item, { clearFilterOnDownload: true })
    }

    handleEscape (event?: Event): void {
        event?.preventDefault()
        event?.stopPropagation()
        if (this.editingPath !== null) {
            this.cancelPathEdit()
            return
        }
        if (this.showPlacesDropdown) {
            this.showPlacesDropdown = false
            this.focusPanel()
            return
        }
        if (this.selectMode || this.selectedCount > 0) {
            this.exitSelectMode()
            this.focusPanel()
            return
        }
        if (this.showFilter || this.filterText !== '') {
            this.clearFilter(true)
        }
    }

    @HostListener('click', ['$event'])
    onHostClick (event: MouseEvent): void {
        event.stopPropagation()
        if (this.showPlacesDropdown) {
            const target = event.target as HTMLElement | null
            if (!target?.closest('.places-dropdown')) {
                this.showPlacesDropdown = false
            }
        }
    }

    @HostListener('keydown', ['$event'])
    onKeyDown (event: KeyboardEvent): void {
        if (this.ngbModal.hasOpenModals()) {
            return
        }
        if (event.isComposing || event.keyCode === 229) {
            return
        }

        const target = event.target as HTMLElement | null
        const isFilterInput = Boolean(this.filterInput?.nativeElement && target === this.filterInput.nativeElement)

        if (this.editingPath !== null) {
            if (event.key === 'Escape') {
                this.cancelPathEdit(event)
            }
            return
        }

        if (event.key === 'Escape') {
            this.handleEscape(event)
            return
        }

        const isOtherEditable = !isFilterInput && Boolean(
            target && (
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.tagName === 'SELECT' ||
                target.isContentEditable
            ),
        )
        if (isOtherEditable) {
            return
        }

        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
            if (!isFilterInput && this.fileList !== null) {
                event.preventDefault()
                event.stopPropagation()
                this.selectAllVisibleItems()
            }
            return
        }

        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
            if (event.key === 'ArrowDown') {
                event.preventDefault()
                event.stopPropagation()
                this.moveSelection(1)
                return
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault()
                event.stopPropagation()
                this.moveSelection(-1)
                return
            }
            if (event.key === 'Enter') {
                if (!isFilterInput && target?.closest('button, a')) {
                    return
                }
                event.preventDefault()
                event.stopPropagation()
                void this.activateSelectedItem()
                return
            }
            if (event.key === 'Backspace') {
                if (this.filterText.length === 0) {
                    if (!event.repeat) {
                        event.preventDefault()
                        event.stopPropagation()
                        this.goUp()
                    }
                    return
                }
                if (!isFilterInput) {
                    event.preventDefault()
                    event.stopPropagation()
                    this.filterText = this.filterText.slice(0, -1)
                    this.onFilterChange()
                }
                return
            }

            if (!isFilterInput && event.key.length === 1) {
                if (event.key === ' ' && (!this.showFilter || this.filterText === '')) {
                    return
                }
                if (this.fileList === null) {
                    return
                }
                event.preventDefault()
                event.stopPropagation()
                this.showPlacesDropdown = false
                this.showFilter = true
                this.filterText += event.key
                this.onFilterChange()
                this.cdr.detectChanges()
                const input = this.filterInput?.nativeElement
                if (input) {
                    input.focus()
                    input.setSelectionRange(this.filterText.length, this.filterText.length)
                }
            }
        }
    }
}
