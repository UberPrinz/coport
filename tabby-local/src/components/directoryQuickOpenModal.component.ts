import {
    AfterViewInit,
    ChangeDetectorRef,
    Component,
    ElementRef,
    HostListener,
    OnDestroy,
    OnInit,
    QueryList,
    ViewChild,
    ViewChildren,
} from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { HostAppService, Platform, TranslateService } from 'tabby-core'
import {
    ActiveSplitContext,
    ListDownloadsResult,
    LocalDirectoryEntry,
    LocalDirectoryOpenService,
} from '../services/localDirectoryOpen.service'
import {
    DirectoryOpenAction,
    DirectoryOpenOverride,
    LOCAL_DIRECTORY_SCOPE,
    QuickOpenEntry,
    QuickOpenGroup,
    buildQuickOpenEntries,
} from '../utils/localDirectoryQuickOpen'

/** @hidden */
@Component({
    selector: 'directory-quick-open-modal',
    templateUrl: './directoryQuickOpenModal.component.pug',
    styleUrls: ['./directoryQuickOpenModal.component.scss'],
})
export class DirectoryQuickOpenModalComponent implements OnInit, AfterViewInit, OnDestroy {
    @ViewChild('filterInput') filterInput?: ElementRef<HTMLInputElement>
    @ViewChildren('item') itemChildren?: QueryList<ElementRef<HTMLElement>>

    filter = ''
    entries: QuickOpenEntry[] = []
    isDirectPath = false
    selectedIndex = -1
    errorMessage: string | null = null
    downloadsLoaded = false
    downloadsAvailable = true
    downloadsReason: ListDownloadsResult['reason'] = null
    downloadsRootPath = ''
    isMacOS = false
    primaryAction: DirectoryOpenAction = 'new-tab'
    secondaryAction: DirectoryOpenAction = 'new-tab'
    canToggleAction = false

    private homeDir = ''
    private favorites: string[] = []
    private recent: string[] = []
    private downloads: LocalDirectoryEntry[] = []
    private splitContext: ActiveSplitContext | null = null
    private unsubscribeStateChanges: (() => void) | null = null
    private destroyed = false
    private submitting = false

    constructor (
        public modalInstance: NgbActiveModal,
        private directoryOpen: LocalDirectoryOpenService,
        private hostApp: HostAppService,
        private translate: TranslateService,
        private cdr: ChangeDetectorRef,
    ) {
        this.isMacOS = this.hostApp.platform === Platform.macOS
    }

    get hasQuery (): boolean {
        return this.filter.trim().length > 0
    }

    get toggleShortcutLabel (): string {
        return this.isMacOS ? '⌘+Enter' : 'Ctrl+Enter'
    }

    get primaryActionLabel (): string {
        return this.getActionLabel(this.primaryAction)
    }

    get secondaryActionLabel (): string {
        return this.getActionLabel(this.secondaryAction)
    }

    get downloadsNoticeText (): string {
        if (this.downloadsReason === 'permission_denied') {
            return this.translate.instant('~/Downloads cannot be read (permission denied)')
        }
        if (this.downloadsReason === 'not_found') {
            return this.translate.instant('~/Downloads folder was not found')
        }
        return this.translate.instant('~/Downloads is currently unavailable')
    }

    ngOnInit (): void {
        this.homeDir = this.directoryOpen.getHomeDirectory()
        this.refreshActionPreview()
        this.syncStoredState()
        this.rebuildEntries(false)

        this.unsubscribeStateChanges = this.directoryOpen.subscribeStateChanges(event => {
            if (this.destroyed || event.scope !== LOCAL_DIRECTORY_SCOPE) {
                return
            }
            this.syncStoredState()
            this.rebuildEntries(true)
            this.cdr.detectChanges()
        })

        void this.loadDownloads()
    }

    ngAfterViewInit (): void {
        this.focusInput()
        setTimeout(() => {
            if (!this.destroyed) {
                this.focusInput()
            }
        }, 0)
    }

    ngOnDestroy (): void {
        this.destroyed = true
        if (this.unsubscribeStateChanges) {
            this.unsubscribeStateChanges()
            this.unsubscribeStateChanges = null
        }
    }

    @HostListener('keydown', ['$event'])
    onKeyDown (event: KeyboardEvent): void {
        if (event.isComposing || event.keyCode === 229) {
            return
        }

        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            this.close()
            return
        }

        if (event.key === 'ArrowDown') {
            event.preventDefault()
            this.moveSelection(1)
            return
        }

        if (event.key === 'ArrowUp') {
            event.preventDefault()
            this.moveSelection(-1)
            return
        }

        if (event.key === 'Enter') {
            if (event.target instanceof HTMLButtonElement) {
                return
            }
            event.preventDefault()
            event.stopPropagation()
            const overrideMode = this.resolveToggleOverride(event)
            if (this.isDirectPath && this.selectedIndex === -1) {
                void this.submitDirectPath(overrideMode)
                return
            }
            if (this.selectedIndex >= 0 && this.selectedIndex < this.entries.length) {
                void this.openEntry(this.entries[this.selectedIndex], overrideMode)
                return
            }
            if (this.isDirectPath) {
                void this.submitDirectPath(overrideMode)
            }
        }
    }

    onFilterChange (): void {
        this.errorMessage = null
        this.rebuildEntries(false)
    }

    clearFilter (): void {
        this.filter = ''
        this.errorMessage = null
        this.rebuildEntries(false)
        this.focusInput()
    }

    shouldShowGroupHeader (index: number): boolean {
        if (this.hasQuery) {
            return false
        }
        return index === 0 || this.entries[index].group !== this.entries[index - 1].group
    }

    getGroupLabel (group: QuickOpenGroup): string {
        if (group === 'favorites') {
            return this.translate.instant('Favorites')
        }
        if (group === 'recent') {
            return this.translate.instant('Recent')
        }
        return this.translate.instant('Downloads')
    }

    onSelectEntry (event: MouseEvent, entry: QuickOpenEntry): void {
        event.preventDefault()
        const overrideMode = this.resolveToggleOverride(event)
        void this.openEntry(entry, overrideMode)
    }

    onSelectDirectPath (event: MouseEvent): void {
        event.preventDefault()
        const overrideMode = this.resolveToggleOverride(event)
        void this.submitDirectPath(overrideMode)
    }

    onToggleFavorite (event: MouseEvent, entry: QuickOpenEntry): void {
        event.preventDefault()
        event.stopPropagation()
        this.directoryOpen.toggleFavorite(entry.path)
        this.syncStoredState()
        this.rebuildEntries(true)
        this.focusInput()
    }

    async onBrowse (event: MouseEvent): Promise<void> {
        event.preventDefault()
        if (this.submitting) {
            return
        }
        const overrideMode = this.resolveToggleOverride(event)
        this.submitting = true
        try {
            const tab = await this.directoryOpen.pickAndOpenDirectory(overrideMode, 'quick-open')
            if (tab && !this.destroyed) {
                this.modalInstance.close(tab)
            } else if (!this.destroyed) {
                this.focusInput()
            }
        } finally {
            this.submitting = false
        }
    }

    close (): void {
        this.modalInstance.dismiss()
    }

    private async loadDownloads (): Promise<void> {
        const result = await this.directoryOpen.listDownloads()
        if (this.destroyed) {
            return
        }
        this.downloadsLoaded = true
        this.downloadsAvailable = result.available
        this.downloadsReason = result.reason
        this.downloadsRootPath = result.rootPath
        this.downloads = result.directories
        this.rebuildEntries(true)
        this.cdr.detectChanges()
    }

    private syncStoredState (): void {
        const state = this.directoryOpen.getState()
        this.favorites = state.favorites
        this.recent = state.recent
    }

    private refreshActionPreview (): void {
        this.splitContext = this.directoryOpen.getActiveSplitContext()
        this.primaryAction = this.directoryOpen.previewOpenAction('default', this.splitContext)
        this.secondaryAction = this.directoryOpen.previewOpenAction('toggle', this.splitContext)
        this.canToggleAction = this.primaryAction !== this.secondaryAction
    }

    private rebuildEntries (preserveSelection: boolean): void {
        const prevSelectedPath = preserveSelection && this.selectedIndex >= 0 && this.selectedIndex < this.entries.length
            ? this.entries[this.selectedIndex].path
            : null

        const built = buildQuickOpenEntries({
            favorites: this.favorites,
            recent: this.recent,
            downloads: this.downloads,
            homeDir: this.homeDir,
            query: this.filter,
        })
        this.entries = built.entries
        this.isDirectPath = built.isDirectPath

        if (prevSelectedPath) {
            const nextIdx = this.entries.findIndex(item => item.path === prevSelectedPath)
            if (nextIdx !== -1) {
                this.selectedIndex = nextIdx
                return
            }
        }

        if (this.isDirectPath) {
            this.selectedIndex = -1
        } else if (this.entries.length > 0) {
            if (preserveSelection && this.selectedIndex >= 0) {
                this.selectedIndex = Math.min(this.selectedIndex, this.entries.length - 1)
            } else {
                this.selectedIndex = 0
            }
        } else {
            this.selectedIndex = -1
        }
    }

    private moveSelection (delta: 1 | -1): void {
        if (this.entries.length === 0) {
            this.selectedIndex = -1
            return
        }
        if (this.isDirectPath) {
            const min = -1
            const max = this.entries.length - 1
            let next = this.selectedIndex + delta
            if (next > max) {
                next = min
            } else if (next < min) {
                next = max
            }
            this.selectedIndex = next
        } else {
            this.selectedIndex = (this.selectedIndex + delta + this.entries.length) % this.entries.length
        }

        if (this.selectedIndex >= 0) {
            const items = this.itemChildren?.toArray()
            items?.[this.selectedIndex]?.nativeElement.scrollIntoView({
                block: 'nearest',
            })
        }
    }

    private async submitDirectPath (overrideMode: DirectoryOpenOverride): Promise<void> {
        const rawPath = this.filter.trim()
        if (!rawPath || this.submitting) {
            return
        }
        this.submitting = true
        this.errorMessage = null
        try {
            const outcome = await this.directoryOpen.openPaths([rawPath], {
                allowFileParent: false,
                overrideMode,
                source: 'quick-open',
                suppressErrorToast: true,
            })
            if (this.destroyed) {
                return
            }
            if (outcome.openedTabs.length > 0) {
                this.modalInstance.close(outcome.openedTabs[0])
                return
            }
            if (outcome.errors.length > 0) {
                const err = outcome.errors[0]
                this.errorMessage = `${err.message}: ${err.input}`
            } else {
                this.errorMessage = outcome.failureMessage ?? this.translate.instant('Unable to open folder: {path}', { path: rawPath })
            }
            this.cdr.detectChanges()
            this.focusInput()
        } finally {
            this.submitting = false
        }
    }

    private async openEntry (entry: QuickOpenEntry, overrideMode: DirectoryOpenOverride): Promise<void> {
        if (this.submitting) {
            return
        }
        this.submitting = true
        this.errorMessage = null
        try {
            const outcome = await this.directoryOpen.openPaths([entry.path], {
                allowFileParent: false,
                overrideMode,
                source: 'quick-open',
                suppressErrorToast: true,
            })
            if (this.destroyed) {
                return
            }
            if (outcome.openedTabs.length > 0) {
                this.modalInstance.close(outcome.openedTabs[0])
                return
            }
            if (outcome.errors.length > 0) {
                const err = outcome.errors[0]
                this.errorMessage = `${err.message}: ${entry.displayPath}`
            } else {
                this.errorMessage = outcome.failureMessage ?? this.translate.instant('Unable to open folder: {path}', { path: entry.displayPath })
            }
            this.cdr.detectChanges()
            this.focusInput()
        } finally {
            this.submitting = false
        }
    }

    private resolveToggleOverride (event: KeyboardEvent | MouseEvent): DirectoryOpenOverride {
        const isToggle = this.isMacOS ? event.metaKey : (event.ctrlKey || event.metaKey)
        return isToggle ? 'toggle' : 'default'
    }

    private getActionLabel (action: DirectoryOpenAction): string {
        return action === 'split-right'
            ? this.translate.instant('Split right')
            : this.translate.instant('New tab')
    }

    private focusInput (): void {
        this.filterInput?.nativeElement.focus()
    }
}
