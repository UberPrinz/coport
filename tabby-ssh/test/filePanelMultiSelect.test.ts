import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { performance } from 'node:perf_hooks'
import { describe, it } from 'node:test'
import { Subject } from 'rxjs'
import {
    createEmptyFileSelection,
    getOrderedSelectedItems,
    pruneSelectionToVisible,
    selectAllVisible,
    selectItemRange,
    summarizeSelection,
    toggleItemSelection,
} from '../src/utils/filePanelSelection.ts'
import type { SFTPFile } from '../src/session/sftp.ts'
import type { FileBackend } from '../src/api/fileBackend.ts'
import * as testHooks from '../../scripts/test-hooks.mjs'

const platformModuleUrl = new URL('../../tabby-core/src/api/platform.ts', import.meta.url).href
const coportLinksModuleUrl = new URL('../../tabby-core/src/coportLinks.ts', import.meta.url).href
const contextMenuModuleUrl = new URL('../src/api/contextMenu.ts', import.meta.url).href

registerHooks({
    resolve (specifier, context, nextResolve) {
        if (specifier === 'tabby-core') {
            return { url: 'multi-select-test-stub:tabby-core', shortCircuit: true }
        }
        if (specifier === '@angular/core') {
            return { url: 'multi-select-test-stub:angular-core', shortCircuit: true }
        }
        if (specifier === '@ng-bootstrap/ng-bootstrap') {
            return { url: 'multi-select-test-stub:ng-bootstrap', shortCircuit: true }
        }
        if (specifier === '../api' && context.parentURL?.endsWith('/tabby-ssh/src/components/sftpPanel.component.ts')) {
            return { url: contextMenuModuleUrl, shortCircuit: true }
        }
        return testHooks.resolve(specifier, context, nextResolve)
    },
    load (url, context, nextLoad) {
        if (url === 'multi-select-test-stub:tabby-core') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    export { FileTransfer, FileDownload, DirectoryDownload, FileUpload, DirectoryUpload, PlatformService } from ${JSON.stringify(platformModuleUrl)}
                    export { COPORT_LINKS } from ${JSON.stringify(coportLinksModuleUrl)}
                    export const Platform = { macOS: 'macOS', Windows: 'Windows', Linux: 'Linux', Web: 'Web' }
                    export class HostAppService {}
                    export class TranslateService {}
                    export class NotificationsService {}
                    export class BaseComponent {
                        constructor () { this.destroyed$ = { subscribe: () => undefined } }
                    }
                    export class SubscriptionContainer {
                        constructor () { this.subscriptions = [] }
                        addSubscription (s) { this.subscriptions.push(s) }
                        subscribe (observable, handler) { this.subscriptions.push(observable.subscribe(handler)) }
                        cancelAll () { for (const s of this.subscriptions) s.unsubscribe(); this.subscriptions = [] }
                    }
                `,
            }
        }
        if (url === 'multi-select-test-stub:angular-core') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    const noopDecorator = () => () => undefined
                    export const Component = noopDecorator
                    export const Injectable = noopDecorator
                    export const HostBinding = noopDecorator
                    export const HostListener = noopDecorator
                    export const Inject = noopDecorator
                    export const Input = noopDecorator
                    export const Optional = noopDecorator
                    export const Output = noopDecorator
                    export const ViewChild = noopDecorator
                    export class EventEmitter {
                        emit () {}
                        next () {}
                    }
                `,
            }
        }
        if (url === 'multi-select-test-stub:ng-bootstrap') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    export class NgbModal {}
                    export class NgbActiveModal {}
                `,
            }
        }
        return testHooks.load(url, context, nextLoad)
    },
})

const { SFTPPanelComponent } = await import('../src/components/sftpPanel.component.ts')
const { CommonSFTPContextMenu } = await import('../src/sftpContextMenu.ts')
const { SFTPDeleteModalComponent } = await import('../src/components/sftpDeleteModal.component.ts')

function makeEntry (
    dir: string,
    name: string,
    options?: Partial<Pick<SFTPFile, 'isDirectory' | 'isSymlink' | 'size' | 'mode'>>,
): SFTPFile {
    const isDirectory = options?.isDirectory ?? false
    const isSymlink = options?.isSymlink ?? false
    return {
        name,
        fullPath: dir === '/' ? `/${name}` : `${dir}/${name}`,
        isDirectory,
        isSymlink,
        mode: options?.mode ?? (isDirectory ? 0o040755 : isSymlink ? 0o120777 : 0o100644),
        size: options?.size ?? (isDirectory ? 0 : 128),
        modified: new Date(1700000000000),
    }
}

function makeMouseEvent (overrides?: Partial<MouseEvent>): MouseEvent {
    return {
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
        ...overrides,
    } as unknown as MouseEvent
}

function makeKeyEvent (key: string, overrides?: Partial<KeyboardEvent>): KeyboardEvent {
    let prevented = false
    let stopped = false
    return {
        key,
        keyCode: 0,
        isComposing: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: () => { prevented = true },
        stopPropagation: () => { stopped = true },
        get defaultPrevented () { return prevented },
        get propagationStopped () { return stopped },
        ...overrides,
    } as unknown as KeyboardEvent
}

async function createMountedPanel (directories: Record<string, SFTPFile[]>) {
    const opened: string[] = []
    const downloaded: string[] = []
    const closed$ = new Subject<void>()
    let readdirCalls = 0
    const backend: FileBackend = {
        closed$,
        normalizePath: value => value,
        readdir: async dirPath => {
            readdirCalls++
            const list = directories[dirPath]
            if (!list) {
                throw Object.assign(new Error(`No such file: ${dirPath}`), { code: 'ENOENT' })
            }
            return list
        },
        stat: async itemPath => {
            for (const list of Object.values(directories)) {
                const hit = list.find(entry => entry.fullPath === itemPath)
                if (hit) {
                    return hit
                }
            }
            throw Object.assign(new Error(`No such file: ${itemPath}`), { code: 'ENOENT' })
        },
        readlink: async () => '',
        mkdir: async () => undefined,
        rmdir: async () => undefined,
        unlink: async () => undefined,
        upload: async () => undefined,
        download: async itemPath => {
            downloaded.push(itemPath)
        },
    }

    const panel = new SFTPPanelComponent(
        { hasOpenModals: () => false, open: () => ({ result: Promise.resolve() }) } as any,
        { error: () => undefined, notice: () => undefined } as any,
        {
            startDownload: async (name: string) => {
                opened.push(name)
                return null
            },
            popupContextMenu: () => undefined,
        } as any,
        { nativeElement: { focus: () => undefined, contains: () => false, querySelector: () => null } } as any,
        { detectChanges: () => undefined, markForCheck: () => undefined } as any,
        [],
    )
    panel.session = { openSFTP: async () => backend }
    panel.defaultPath = '/logs'
    await panel.ngOnInit()
    return {
        panel,
        backend,
        closed$,
        opened,
        downloaded,
        getReaddirCalls: () => readdirCalls,
    }
}

describe('filePanelSelection (pure engine)', () => {
    it('supports toggle, forward/backward range selection with persistent anchor, additive range, selectAll, and summary', () => {
        const ordered = ['/logs/a.log', '/logs/b.log', '/logs/c.log', '/logs/d.log', '/logs/e.log']
        let state = createEmptyFileSelection()

        state = toggleItemSelection(state, '/logs/b.log')
        assert.deepEqual([...state.selectedPaths], ['/logs/b.log'])
        assert.equal(state.anchorPath, '/logs/b.log')

        // Shift forward from anchor b -> d
        state = selectItemRange(state, ordered, '/logs/d.log')
        assert.deepEqual([...state.selectedPaths], ['/logs/b.log', '/logs/c.log', '/logs/d.log'])
        assert.equal(state.anchorPath, '/logs/b.log')

        // Subsequent Shift backward from same anchor b -> a replaces range
        state = selectItemRange(state, ordered, '/logs/a.log')
        assert.deepEqual([...state.selectedPaths], ['/logs/a.log', '/logs/b.log'])
        assert.equal(state.anchorPath, '/logs/b.log')

        // Additive Shift keeps previous items and adds b -> e
        state = selectItemRange(state, ordered, '/logs/e.log', null, true)
        assert.deepEqual([...state.selectedPaths], ordered)

        // Toggle off one item
        state = toggleItemSelection(state, '/logs/c.log')
        assert.equal(state.selectedPaths.has('/logs/c.log'), false)
        assert.equal(state.selectedPaths.size, 4)

        // Prune to filtered subset removes hidden items and clears hidden anchor
        const pruned = pruneSelectionToVisible(state, ['/logs/a.log', '/logs/d.log'])
        assert.deepEqual([...pruned.selectedPaths], ['/logs/a.log', '/logs/d.log'])
        assert.equal(pruned.anchorPath, null)

        // Summary excludes directory & symlink sizes from knownFileBytes
        const entries = [
            makeEntry('/logs', 'dir1', { isDirectory: true, size: 4096 }),
            makeEntry('/logs', 'link1', { isSymlink: true, size: 12 }),
            makeEntry('/logs', 'a.log', { size: 512 }),
            makeEntry('/logs', 'd.log', { size: 1024 }),
        ]
        const summary = summarizeSelection(entries)
        assert.deepEqual(summary, {
            totalCount: 4,
            fileCount: 2,
            directoryCount: 1,
            symlinkCount: 1,
            knownFileBytes: 1536,
        })
    })

    it('executes selectAll, cross-window Shift range, and filter prune on 1,000 entries within 16 ms', () => {
        const items = Array.from({ length: 1000 }, (_, i) => makeEntry('/big', `file-${String(i).padStart(4, '0')}.log`, { size: 1024 }))
        const ordered = items.map(item => item.fullPath)
        const visibleAfterFilter = ordered.filter((_, i) => i % 3 === 0)

        let maxMs = 0
        for (let run = 0; run < 20; run++) {
            const t0 = performance.now()
            const all = selectAllVisible(ordered)
            const t1 = performance.now()
            const ranged = selectItemRange(toggleItemSelection(createEmptyFileSelection(), ordered[0]), ordered, ordered[999])
            const t2 = performance.now()
            const pruned = pruneSelectionToVisible(all, visibleAfterFilter)
            const orderedSelected = getOrderedSelectedItems(items, pruned.selectedPaths)
            const summary = summarizeSelection(orderedSelected)
            const t3 = performance.now()

            assert.equal(all.selectedPaths.size, 1000)
            assert.equal(ranged.selectedPaths.size, 1000)
            assert.equal(pruned.selectedPaths.size, visibleAfterFilter.length)
            assert.equal(summary.knownFileBytes, visibleAfterFilter.length * 1024)
            maxMs = Math.max(maxMs, t1 - t0, t2 - t1, t3 - t2)
        }
        assert.ok(maxMs <= 16, `Expected <= 16ms per op on 1,000 entries, got ${maxMs.toFixed(2)}ms`)
    })
})

describe('SFTPPanelComponent multi-select interactions (M1)', () => {
    it('supports checkbox, Cmd/Ctrl+click, cross-virtual-scroll Shift+click, Cmd/Ctrl+A, and plain-click exit+open (G1)', async () => {
        const entries = Array.from({ length: 120 }, (_, i) => makeEntry('/logs', `item-${String(i).padStart(3, '0')}.log`, { size: 100 }))
        const { panel, opened, getReaddirCalls } = await createMountedPanel({ '/logs': entries })
        const readdirBefore = getReaddirCalls()

        // Virtual scrolling is active (120 > VIRTUAL_THRESHOLD=80)
        assert.ok(panel.visibleEntries.length < 120)

        // Checkbox click toggles selection without opening file
        panel.onCheckboxClick(panel.filteredFileList[0], 0, makeMouseEvent())
        assert.equal(panel.getSelectedCount(), 1)
        assert.equal(opened.length, 0)
        assert.equal(panel.visibleEntries[0].checked, true)

        // Shift+click at index 115 (outside initial virtual window) selects 0..115
        panel.onItemClick(panel.filteredFileList[115], 115, makeMouseEvent({ shiftKey: true }))
        assert.equal(panel.getSelectedCount(), 116)
        assert.equal(panel.selectionSummary.knownFileBytes, 11600)
        assert.equal(opened.length, 0)

        // Cmd+click toggles a single item off without opening
        panel.onItemClick(panel.filteredFileList[1], 1, makeMouseEvent({ metaKey: true }))
        assert.equal(panel.getSelectedCount(), 115)
        assert.equal(panel.isItemSelected(panel.filteredFileList[1]), false)

        // Cmd+A selects all 120 visible entries
        panel.onKeyDown(makeKeyEvent('a', { metaKey: true }))
        assert.equal(panel.getSelectedCount(), 120)
        assert.equal(panel.isAllVisibleSelected, true)

        // Plain click while multi-selected (G1): exits multi-select AND opens/downloads clicked file
        panel.onItemClick(panel.filteredFileList[5], 5, makeMouseEvent())
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(panel.getSelectedCount(), 0)
        assert.deepEqual(opened, ['item-005.log'])
        assert.equal(getReaddirCalls(), readdirBefore)

        panel.ngOnDestroy()
    })

    it('prunes hidden items on filter change (G1), keeps still-present items on refresh, and clears on directory change or disconnect', async () => {
        const dirs: Record<string, SFTPFile[]> = {
            '/logs': [
                makeEntry('/logs', 'sub', { isDirectory: true }),
                makeEntry('/logs', 'alpha.log', { size: 10 }),
                makeEntry('/logs', 'beta.log', { size: 20 }),
                makeEntry('/logs', 'gamma.txt', { size: 30 }),
            ],
            '/logs/sub': [
                makeEntry('/logs/sub', 'nested.log', { size: 40 }),
            ],
        }
        const { panel, closed$ } = await createMountedPanel(dirs)

        // Select alpha.log, beta.log, gamma.txt
        panel.onKeyDown(makeKeyEvent('a', { ctrlKey: true }))
        assert.equal(panel.getSelectedCount(), 4)

        // Type filter ".log" -> sub and gamma.txt become hidden and are pruned immediately
        panel.showFilter = true
        panel.onFilterTextChange('.log')
        assert.deepEqual(panel.getSelectedItems().map(i => i.name), ['alpha.log', 'beta.log'])
        assert.equal(panel.selectionSummary.knownFileBytes, 30)

        // Clearing filter does NOT resurrect previously pruned hidden items
        panel.clearFilter()
        assert.deepEqual(panel.getSelectedItems().map(i => i.name), ['alpha.log', 'beta.log'])

        // Refreshing same directory when beta.log disappeared remotely keeps alpha.log only
        dirs['/logs'] = [
            makeEntry('/logs', 'sub', { isDirectory: true }),
            makeEntry('/logs', 'alpha.log', { size: 10 }),
        ]
        await panel.navigate('/logs')
        assert.deepEqual(panel.getSelectedItems().map(i => i.name), ['alpha.log'])

        // Navigating to another directory clears selection completely
        await panel.navigate('/logs/sub')
        assert.equal(panel.getSelectedCount(), 0)

        // Selecting and triggering backend close clears selection
        panel.onCheckboxClick(panel.filteredFileList[0], 0, makeMouseEvent())
        assert.equal(panel.getSelectedCount(), 1)
        closed$.next()
        assert.equal(panel.getSelectedCount(), 0)

        panel.ngOnDestroy()
    })

    it('enforces Esc layered clear, Enter batch download (G2-2), no Delete shortcut (G2-3), and preserves filterInput Cmd+A', async () => {
        const { panel } = await createMountedPanel({
            '/logs': [
                makeEntry('/logs', 'a.log', { size: 10 }),
                makeEntry('/logs', 'b.log', { size: 20 }),
            ],
        })
        let closedEmitted = false
        panel.closed.emit = () => { closedEmitted = true }

        let batchDownloads = 0
        let batchDeletes = 0
        panel.downloadSelectedItems = async () => { batchDownloads++ }
        panel.deleteSelectedItems = async () => { batchDeletes++ }

        // Cmd+A when focus is inside filterInput does NOT steal text selection
        const fakeFilterInput = { tagName: 'INPUT' } as unknown as HTMLInputElement
        panel.filterInput = { nativeElement: fakeFilterInput } as any
        panel.showFilter = true
        panel.onFilterTextChange('a')
        panel.onKeyDown(makeKeyEvent('a', { metaKey: true, target: fakeFilterInput as any }))
        assert.equal(panel.getSelectedCount(), 0)

        // Select visible item via checkbox while filter is active
        panel.onCheckboxClick(panel.filteredFileList[0], 0, makeMouseEvent())
        assert.equal(panel.getSelectedCount(), 1)

        // Enter while multi-selected triggers batch download (G2-2)
        panel.onKeyDown(makeKeyEvent('Enter'))
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(batchDownloads, 1)

        // Delete key does NOT trigger batch delete (G2-3)
        panel.onKeyDown(makeKeyEvent('Delete'))
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(batchDeletes, 0)

        // First Esc clears multi-select while keeping filter active
        panel.onKeyDown(makeKeyEvent('Escape'))
        assert.equal(panel.getSelectedCount(), 0)
        assert.equal(panel.showFilter, true)
        assert.equal(panel.filterText, 'a')
        assert.equal(closedEmitted, false)

        // Second Esc clears filter and still never closes panel
        panel.onKeyDown(makeKeyEvent('Escape'))
        assert.equal(panel.showFilter, false)
        assert.equal(panel.filterText, '')
        assert.equal(closedEmitted, false)

        panel.ngOnDestroy()
    })

    it('switches context menu between multi-select batch actions and single-item menu without breaking deleteItem', async () => {
        const { panel } = await createMountedPanel({
            '/logs': [
                makeEntry('/logs', 'a.log', { size: 10 }),
                makeEntry('/logs', 'b.log', { size: 20 }),
                makeEntry('/logs', 'c.log', { size: 30 }),
            ],
        })
        const menuProvider = new CommonSFTPContextMenu(
            panel.platform,
            {} as any,
            {
                instant: (tpl: string, params?: Record<string, unknown>) =>
                    tpl.replace(/\{(\w+)\}/g, (_, key) => String(params?.[key] ?? '')),
            } as any,
            { platform: 'macOS' } as any,
        )

        // Select a.log and b.log; c.log remains unselected
        panel.onCheckboxClick(panel.filteredFileList[0], 0, makeMouseEvent())
        panel.onCheckboxClick(panel.filteredFileList[1], 1, makeMouseEvent())

        // Right-clicking selected a.log returns batch actions
        const multiItems = await menuProvider.getItems(panel.filteredFileList[0], panel)
        assert.deepEqual(
            multiItems.map(m => m.label),
            ['Download 2 items', 'Delete 2 items', 'Clear selection'],
        )

        // Right-clicking unselected c.log keeps single-item menu
        const singleItems = await menuProvider.getItems(panel.filteredFileList[2], panel)
        assert.deepEqual(
            singleItems.map(m => m.label),
            ['Create directory', 'Download', 'Delete'],
        )
        assert.equal(typeof menuProvider.deleteItem, 'function')

        panel.ngOnDestroy()
    })

    it('guards Serial pre-confirm before startDownloadBatch and guards batch delete against cancel or navigation during confirm', async () => {
        const unlinked: string[] = []
        const notices: string[] = []
        const errors: string[] = []
        let startBatchCalls = 0
        let confirmCalls = 0
        const dirs: Record<string, SFTPFile[]> = {
            '/logs': [
                makeEntry('/logs', 'big1.bin', { size: 4 * 1024 * 1024 }),
                makeEntry('/logs', 'big2.bin', { size: 4 * 1024 * 1024 }),
            ],
            '/other': [],
        }

        const backend: FileBackend = {
            sequentialFolderDownload: true,
            normalizePath: p => p,
            confirmLargeTransfer: async () => {
                confirmCalls++
                return false
            },
            readdir: async p => dirs[p] ?? [],
            stat: async () => { throw new Error('unused') },
            readlink: async () => '',
            mkdir: async () => undefined,
            rmdir: async () => undefined,
            unlink: async p => {
                unlinked.push(p)
                dirs['/logs'] = dirs['/logs'].filter(item => item.fullPath !== p)
            },
            upload: async () => undefined,
            download: async () => undefined,
        }

        let nextBoxResponse = 1
        let onShowBox: (() => Promise<void> | void) | null = null
        const panel = new SFTPPanelComponent(
            {
                hasOpenModals: () => false,
                open: (comp: unknown) => {
                    assert.equal(comp, SFTPDeleteModalComponent)
                    let resolveResult!: (v: unknown) => void
                    const result = new Promise(resolve => { resolveResult = resolve })
                    const instance = new SFTPDeleteModalComponent(
                        {
                            close: (v: unknown) => resolveResult(v),
                            dismiss: () => resolveResult(null),
                        } as any,
                        { error: (m: string) => errors.push(m) } as any,
                    )
                    queueMicrotask(() => { void instance.ngOnInit() })
                    return { componentInstance: instance, result, dismiss: () => resolveResult(null) }
                },
            } as any,
            {
                notice: (m: string) => notices.push(m),
                error: (m: string) => errors.push(m),
            } as any,
            {
                startDownloadBatch: async () => {
                    startBatchCalls++
                    return null
                },
                showMessageBox: async () => {
                    await onShowBox?.()
                    return { response: nextBoxResponse }
                },
                popupContextMenu: () => undefined,
            } as any,
            { nativeElement: { focus: () => undefined, contains: () => false, querySelector: () => null } } as any,
            { detectChanges: () => undefined, markForCheck: () => undefined } as any,
            [],
        )
        panel.session = { openSFTP: async () => backend }
        panel.defaultPath = '/logs'
        await panel.ngOnInit()

        // 1. Plain files totaling 8 MiB on Serial: declined confirm -> 0 startDownloadBatch calls
        panel.selectAllVisibleItems()
        await panel.downloadSelectedItems()
        assert.equal(confirmCalls, 1)
        assert.equal(startBatchCalls, 0)

        // 2. Batch delete declined (default Cancel = 1) -> 0 unlink calls
        nextBoxResponse = 1
        await panel.deleteSelectedItems()
        assert.equal(unlinked.length, 0)
        assert.equal(panel.getSelectedCount(), 2)

        // 3. Navigating away while delete confirm dialog is open -> 0 unlink calls even if user clicks Delete
        nextBoxResponse = 0
        onShowBox = async () => { await panel.navigate('/other') }
        await panel.deleteSelectedItems()
        assert.equal(unlinked.length, 0)
        onShowBox = null

        // 4. Confirm delete in active directory -> deletes serially, clears selection, refreshes list, notices
        await panel.navigate('/logs')
        panel.selectAllVisibleItems()
        nextBoxResponse = 0
        await panel.deleteSelectedItems()
        assert.deepEqual(unlinked, ['/logs/big1.bin', '/logs/big2.bin'])
        assert.equal(panel.getSelectedCount(), 0)
        assert.equal(panel.fileList?.length, 0)
        assert.equal(notices.some(m => /Deleted 2 items/.test(m)), true)
        assert.equal(errors.length, 0)

        panel.ngOnDestroy()
    })

    it('supports top-bar Select toggle mode, row-click toggling, Esc/toggle exit, and preserves default interactions when off', async () => {
        const dirs: Record<string, SFTPFile[]> = {
            '/logs': [
                makeEntry('/logs', 'sub', { isDirectory: true }),
                makeEntry('/logs', 'a.log', { size: 10 }),
                makeEntry('/logs', 'b.log', { size: 20 }),
                makeEntry('/logs', 'c.log', { size: 30 }),
            ],
            '/logs/sub': [
                makeEntry('/logs/sub', 'nested.log', { size: 40 }),
            ],
        }
        const { panel, opened } = await createMountedPanel(dirs)

        // Initially selectMode is off and multi-select is inactive
        assert.equal(panel.selectMode, false)
        assert.equal(panel.isMultiSelectActive, false)

        // Toggle Select button ON -> enters multi-select mode even with 0 checked items and closes places dropdown
        panel.showPlacesDropdown = true
        panel.toggleSelectMode(makeMouseEvent())
        assert.equal(panel.selectMode, true)
        assert.equal(panel.isMultiSelectActive, true)
        assert.equal(panel.showPlacesDropdown, false)
        assert.equal(panel.getSelectedCount(), 0)

        // Plain row click on a file or directory toggles selection without opening/downloading/navigating
        const subIdx = panel.filteredFileList.findIndex(item => item.name === 'sub')
        const aIdx = panel.filteredFileList.findIndex(item => item.name === 'a.log')
        const bIdx = panel.filteredFileList.findIndex(item => item.name === 'b.log')
        const cIdx = panel.filteredFileList.findIndex(item => item.name === 'c.log')
        panel.onItemClick(panel.filteredFileList[subIdx], subIdx, makeMouseEvent())
        panel.onItemClick(panel.filteredFileList[aIdx], aIdx, makeMouseEvent())
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(panel.path, '/logs')
        assert.equal(opened.length, 0)
        assert.deepEqual(panel.getSelectedItems().map(item => item.name), ['sub', 'a.log'])

        // Clicking an already-checked row or checkbox in selectMode toggles it off while staying in selectMode
        panel.onItemClick(panel.filteredFileList[subIdx], subIdx, makeMouseEvent())
        panel.onCheckboxClick(panel.filteredFileList[bIdx], bIdx, makeMouseEvent())
        assert.equal(panel.selectMode, true)
        assert.deepEqual(panel.getSelectedItems().map(item => item.name), ['a.log', 'b.log'])

        // Shift+click range selection still works inside selectMode
        panel.onItemClick(panel.filteredFileList[cIdx], cIdx, makeMouseEvent({ shiftKey: true }))
        assert.deepEqual(panel.getSelectedItems().map(item => item.name), ['b.log', 'c.log'])

        // Refreshing the same directory preserves selectMode and surviving selections
        await panel.navigate('/logs')
        assert.equal(panel.selectMode, true)
        assert.deepEqual(panel.getSelectedItems().map(item => item.name), ['b.log', 'c.log'])

        // Clicking Select toggle button again exits selectMode and clears selection
        panel.toggleSelectMode(makeMouseEvent())
        assert.equal(panel.selectMode, false)
        assert.equal(panel.isMultiSelectActive, false)
        assert.equal(panel.getSelectedCount(), 0)

        // Esc exits selectMode and clears selection while keeping filter active for the next Esc
        panel.showFilter = true
        panel.onFilterTextChange('.log')
        panel.toggleSelectMode(makeMouseEvent())
        panel.onItemClick(panel.filteredFileList[0], 0, makeMouseEvent())
        assert.equal(panel.selectMode, true)
        assert.equal(panel.getSelectedCount(), 1)
        panel.onKeyDown(makeKeyEvent('Escape'))
        assert.equal(panel.selectMode, false)
        assert.equal(panel.isMultiSelectActive, false)
        assert.equal(panel.getSelectedCount(), 0)
        assert.equal(panel.showFilter, true)
        assert.equal(panel.filterText, '.log')

        // Esc also exits empty selectMode (0 items checked) before clearing filter
        panel.toggleSelectMode(makeMouseEvent())
        assert.equal(panel.selectMode, true)
        panel.onKeyDown(makeKeyEvent('Escape'))
        assert.equal(panel.selectMode, false)
        assert.equal(panel.showFilter, true)
        panel.onKeyDown(makeKeyEvent('Escape'))
        assert.equal(panel.showFilter, false)

        // Navigating to a different directory exits selectMode
        panel.toggleSelectMode(makeMouseEvent())
        assert.equal(panel.selectMode, true)
        await panel.navigate('/logs/sub')
        assert.equal(panel.selectMode, false)
        assert.equal(panel.getSelectedCount(), 0)

        // Back in /logs with selectMode OFF: default checkbox, Cmd+click, Shift+click, Cmd+A, and plain-click open all work
        await panel.navigate('/logs')
        panel.onCheckboxClick(panel.filteredFileList[aIdx], aIdx, makeMouseEvent())
        assert.equal(panel.selectMode, false)
        assert.equal(panel.isMultiSelectActive, true)
        assert.equal(panel.getSelectedCount(), 1)
        panel.onItemClick(panel.filteredFileList[cIdx], cIdx, makeMouseEvent({ shiftKey: true }))
        assert.equal(panel.getSelectedCount(), 3)
        panel.onItemClick(panel.filteredFileList[bIdx], bIdx, makeMouseEvent({ metaKey: true }))
        assert.equal(panel.getSelectedCount(), 2)
        panel.onKeyDown(makeKeyEvent('a', { metaKey: true }))
        assert.equal(panel.getSelectedCount(), 4)
        panel.onItemClick(panel.filteredFileList[aIdx], aIdx, makeMouseEvent())
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(panel.getSelectedCount(), 0)
        assert.equal(panel.isMultiSelectActive, false)
        assert.deepEqual(opened, ['a.log'])

        panel.ngOnDestroy()
    })

    it('keeps row-checkbox subtly visible by default, full opacity in multi-select/checked states, absent on go-up, and wires Select toggle in template', () => {
        const pug = readFileSync(new URL('../src/components/sftpPanel.component.pug', import.meta.url), 'utf8')
        const scss = readFileSync(new URL('../src/components/sftpPanel.component.scss', import.meta.url), 'utf8')

        assert.match(pug, /data-testid='select-mode-toggle'/)
        assert.match(pug, /\[class\.active\]='selectMode'/)
        assert.match(pug, /\[attr\.aria-pressed\]='selectMode'/)
        assert.match(pug, /\(click\)='toggleSelectMode\(\$event\)'/)
        assert.match(pug, /div\(translate\) Select/)
        assert.match(pug, /\[class\.multi-select-active\]='isMultiSelectActive'/)

        const goUpBlock = pug.slice(pug.indexOf("data-testid='go-up-item'"), pug.indexOf('.virtual-spacer'))
        assert.equal(goUpBlock.includes('row-checkbox'), false)

        assert.match(scss, /\.row-checkbox\s*\{[^}]*opacity:\s*0?\.3\b/)
        assert.match(scss, /\.file-row:hover\s+\.row-checkbox,\s*\.file-row:focus-within\s+\.row-checkbox\s*\{[^}]*opacity:\s*0?\.85\b/)
        assert.match(scss, /\.multi-select-active\s+\.file-row\s+\.row-checkbox,\s*\.file-row\.checked\s+\.row-checkbox\s*\{[^}]*opacity:\s*1\b/)
    })
})
