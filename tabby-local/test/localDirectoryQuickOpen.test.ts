import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, it } from 'node:test'
import {
    LOCAL_DIRECTORY_MAX_FAVORITES,
    LOCAL_DIRECTORY_MAX_RECENT,
    LOCAL_DIRECTORY_SCOPE,
    LOCAL_DIRECTORY_STATE_IPC_CHANGED,
    LOCAL_DIRECTORY_STATE_IPC_OP,
    SMART_SPLIT_MAX_PANES,
    buildQuickOpenEntries,
    createDirectoryOpenCoordinator,
    createLocalDirectoryStateClient,
    extractOpenDirectoriesFromCLI,
    formatDisplayPath,
    isDirectPathQuery,
    isSplitRightTargetStillValid,
    matchAndHighlightText,
    normalizeDirectoryOpenMode,
    normalizeLocalDirectoryPath,
    resolveDirectoryOpenAction,
    selectLocalShellProfile,
    subscribeLocalDirectoryStateChanges,
} from '../src/utils/localDirectoryQuickOpen.ts'
import type { LocalDirectoryIpcRendererLike } from '../src/utils/localDirectoryQuickOpen.ts'

register(new URL('../../scripts/test-hooks.mjs', import.meta.url))
const { createFilePanelStateCoordinator, FILE_PANEL_STATE_FILENAME } = await import('../../app/lib/coport/filePanelStateCoordinator.ts')

function extractHighlightedText (segments: readonly { text: string, highlighted: boolean }[]): string {
    return segments.filter(segment => segment.highlighted).map(segment => segment.text).join('')
}

function reconstructText (segments: readonly { text: string, highlighted: boolean }[]): string {
    return segments.map(segment => segment.text).join('')
}

describe('localDirectoryQuickOpen', () => {
    it('groups favorites, recent, and downloads in order with strict cross-group deduplication', () => {
        const homeDir = '/Users/alice'
        const result = buildQuickOpenEntries({
            homeDir,
            favorites: [
                '/Users/alice/work/fw-core/',
                '/Users/alice/Downloads/release-v2',
            ],
            recent: [
                '/Users/alice/work/fw-core',
                '/Users/alice/projects/board-bringup/',
                '/Users/alice/Downloads/uart-tools',
            ],
            downloads: [
                { path: '/Users/alice/Downloads/release-v2', name: 'release-v2', mtimeMs: 3000 },
                { path: '/Users/alice/Downloads/uart-tools', name: 'uart-tools', mtimeMs: 2000 },
                { path: '/Users/alice/Downloads/sdk-bundle', name: 'sdk-bundle', mtimeMs: 1000 },
            ],
            query: '',
        })

        assert.equal(result.isDirectPath, false)
        assert.equal(result.totalCandidates, 5)
        assert.deepEqual(
            result.entries.map(item => ({
                path: item.path,
                name: item.name,
                group: item.group,
                isFavorite: item.isFavorite,
                displayPath: item.displayPath,
                mtimeMs: item.mtimeMs,
            })),
            [
                {
                    path: '/Users/alice/work/fw-core',
                    name: 'fw-core',
                    group: 'favorites',
                    isFavorite: true,
                    displayPath: '~/work/fw-core',
                    mtimeMs: null,
                },
                {
                    path: '/Users/alice/Downloads/release-v2',
                    name: 'release-v2',
                    group: 'favorites',
                    isFavorite: true,
                    displayPath: '~/Downloads/release-v2',
                    mtimeMs: 3000,
                },
                {
                    path: '/Users/alice/projects/board-bringup',
                    name: 'board-bringup',
                    group: 'recent',
                    isFavorite: false,
                    displayPath: '~/projects/board-bringup',
                    mtimeMs: null,
                },
                {
                    path: '/Users/alice/Downloads/uart-tools',
                    name: 'uart-tools',
                    group: 'recent',
                    isFavorite: false,
                    displayPath: '~/Downloads/uart-tools',
                    mtimeMs: 2000,
                },
                {
                    path: '/Users/alice/Downloads/sdk-bundle',
                    name: 'sdk-bundle',
                    group: 'downloads',
                    isFavorite: false,
                    displayPath: '~/Downloads/sdk-bundle',
                    mtimeMs: 1000,
                },
            ],
        )

        assert.equal(formatDisplayPath('/Users/alice', '/Users/alice'), '~')
        assert.equal(formatDisplayPath('/Users/alice/Downloads/a/', '/Users/alice/'), '~/Downloads/a')
        assert.equal(formatDisplayPath('/opt/homebrew/bin', '/Users/alice'), '/opt/homebrew/bin')
        assert.equal(normalizeLocalDirectoryPath('/Users/alice//dev/./proj/'), '/Users/alice/dev/proj')
    })

    it('ranks exact > prefix > substring > subsequence and highlights UTF-16 safely including Turkish İ and Greek sigma', () => {
        const exact = matchAndHighlightText('fw', 'FW')
        const prefix = matchAndHighlightText('fw_2026', 'fw')
        const substring = matchAndHighlightText('board-fw-tools', 'fw')
        const subseq = matchAndHighlightText('flash_workspace', 'fw')
        const miss = matchAndHighlightText('serial-monitor', 'xyz')

        assert.ok(exact && prefix && substring && subseq)
        assert.equal(miss, null)
        assert.equal(exact.tier, 0)
        assert.equal(prefix.tier, 1)
        assert.equal(substring.tier, 2)
        assert.equal(subseq.tier, 3)
        assert.ok(exact.score > prefix.score && prefix.score > substring.score && substring.score > subseq.score)
        assert.equal(extractHighlightedText(exact.segments), 'fw')
        assert.equal(extractHighlightedText(prefix.segments), 'fw')
        assert.equal(extractHighlightedText(substring.segments), 'fw')
        assert.equal(extractHighlightedText(subseq.segments), 'fw')

        // Turkish dotted capital İ expands from 1 UTF-16 unit to 2 on toLowerCase()
        const turkishPrefix = matchAndHighlightText('İstanbul', 'i')
        assert.ok(turkishPrefix)
        assert.deepEqual(turkishPrefix.ranges, [[0, 1]])
        assert.equal(extractHighlightedText(turkishPrefix.segments), 'İ')
        assert.equal(reconstructText(turkishPrefix.segments), 'İstanbul')

        const turkishSub = matchAndHighlightText('İstanbul', 'stan')
        assert.ok(turkishSub)
        assert.deepEqual(turkishSub.ranges, [[1, 5]])
        assert.equal(extractHighlightedText(turkishSub.segments), 'stan')

        // Combined Turkish İ expansion + emoji surrogate pair must never slice mid-surrogate
        const emojiText = 'İ🚀fw'
        const emojiMatch = matchAndHighlightText(emojiText, '🚀')
        assert.ok(emojiMatch)
        assert.deepEqual(emojiMatch.ranges, [[1, 3]])
        assert.equal(extractHighlightedText(emojiMatch.segments), '🚀')
        assert.equal(reconstructText(emojiMatch.segments), emojiText)

        // Greek final sigma (ς) and regular/uppercase sigma (σ/Σ) equivalence
        const greekFromFinal = matchAndHighlightText('Καλησπέρας', 'ασ')
        const greekFromUpper = matchAndHighlightText('Καλησπέρας', 'ΑΣ')
        const greekFromMedial = matchAndHighlightText('Κόσμος', 'ς')
        assert.ok(greekFromFinal && greekFromUpper && greekFromMedial)
        assert.equal(extractHighlightedText(greekFromFinal.segments), 'ας')
        assert.equal(extractHighlightedText(greekFromUpper.segments), 'ας')
        assert.equal(reconstructText(greekFromFinal.segments), 'Καλησπέρας')
        assert.ok(extractHighlightedText(greekFromMedial.segments).length === 1)

        // Matching across both name and displayPath highlights both fields
        const filtered = buildQuickOpenEntries({
            homeDir: '/Users/alice',
            favorites: ['/Users/alice/firmware/app'],
            recent: ['/Users/alice/work/fw_2026'],
            downloads: [
                { path: '/Users/alice/Downloads/fw', name: 'fw', mtimeMs: 500 },
                { path: '/Users/alice/Downloads/notes', name: 'notes', mtimeMs: 400 },
            ],
            query: 'fw',
        })
        assert.deepEqual(filtered.entries.map(item => item.name), ['fw', 'fw_2026', 'app'])
        assert.equal(extractHighlightedText(filtered.entries[0].nameSegments), 'fw')
        assert.equal(extractHighlightedText(filtered.entries[2].pathSegments), 'fw')
    })

    it('filters 500 candidates in <= 16 ms', () => {
        const homeDir = '/Users/alice'
        const downloads = Array.from({ length: 500 }, (_, index) => ({
            path: `/Users/alice/Downloads/firmware-package-${String(index).padStart(3, '0')}-rev${index % 7}`,
            name: `firmware-package-${String(index).padStart(3, '0')}-rev${index % 7}`,
            mtimeMs: 1_700_000_000_000 + index * 1000,
        }))

        const started = performance.now()
        const result = buildQuickOpenEntries({
            homeDir,
            favorites: ['/Users/alice/work/fw-main'],
            recent: ['/Users/alice/projects/esp32-fw'],
            downloads,
            query: 'fw49',
        })
        const elapsedMs = performance.now() - started

        assert.ok(result.entries.length > 0)
        assert.ok(
            elapsedMs <= 16,
            `Expected 500-candidate filter to complete in <= 16 ms, got ${elapsedMs.toFixed(2)} ms`,
        )
        console.info(`localDirectoryQuickOpen 500-candidate filter duration: ${elapsedMs.toFixed(2)} ms`)
    })

    it('resolves smart split, explicit overrides, toggle inversion, and batch overflow rules', () => {
        assert.equal(SMART_SPLIT_MAX_PANES, 3)
        assert.equal(normalizeDirectoryOpenMode(undefined), 'smart')
        assert.equal(normalizeDirectoryOpenMode('unknown'), 'smart')
        assert.equal(normalizeDirectoryOpenMode('new-tab'), 'new-tab')
        assert.equal(normalizeDirectoryOpenMode('split-right'), 'split-right')

        // Smart mode with Serial/ADB active (< 3 panes -> split-right, >= 3 panes -> new-tab)
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 2,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 3,
            hasActiveSplitTab: true,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 4,
            hasActiveSplitTab: true,
        }), 'new-tab')

        // Smart mode with Local/SSH or no active split tab -> new-tab
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 0,
            hasActiveSplitTab: false,
        }), 'new-tab')

        // Always new-tab & always split-right modes
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'new-tab',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'split-right',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 4,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'split-right',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 0,
            hasActiveSplitTab: false,
        }), 'new-tab')

        // Explicit overrides: new-tab, split-right, toggle (⌘+Enter)
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'new-tab',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'new-tab',
            explicitOverride: 'split-right',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'new-tab',
            explicitOverride: 'split-right',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 0,
            hasActiveSplitTab: false,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'toggle',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'toggle',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'toggle',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 3,
            hasActiveSplitTab: true,
        }), 'split-right')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'toggle',
            activeTabPreferSplit: false,
            activeSplitPaneCount: 0,
            hasActiveSplitTab: false,
        }), 'new-tab')

        // Batch items beyond index 0 always open in a new tab
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'smart',
            explicitOverride: 'split-right',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
            batchIndex: 1,
        }), 'new-tab')
        assert.equal(resolveDirectoryOpenAction({
            configuredMode: 'split-right',
            explicitOverride: 'toggle',
            activeTabPreferSplit: true,
            activeSplitPaneCount: 1,
            hasActiveSplitTab: true,
            batchIndex: 2,
        }), 'new-tab')
    })

    it('detects direct path inputs for absolute and home-relative paths', () => {
        assert.equal(isDirectPathQuery('/'), true)
        assert.equal(isDirectPathQuery('/tmp/fw_dir'), true)
        assert.equal(isDirectPathQuery('~'), true)
        assert.equal(isDirectPathQuery('~/Downloads/pkg'), true)
        assert.equal(isDirectPathQuery('  ~/Projects/app  '), true)
        assert.equal(isDirectPathQuery('C:\\Users\\alice'), true)

        assert.equal(isDirectPathQuery(''), false)
        assert.equal(isDirectPathQuery('   '), false)
        assert.equal(isDirectPathQuery('fw_2'), false)
        assert.equal(isDirectPathQuery('Downloads/sub'), false)
        assert.equal(isDirectPathQuery('~other'), false)

        const direct = buildQuickOpenEntries({
            homeDir: '/Users/alice',
            favorites: [],
            recent: [],
            downloads: [],
            query: '~/Downloads/custom',
        })
        assert.equal(direct.isDirectPath, true)
    })

    it('persists local:directories through FilePanelStateCoordinator with 50/20 caps and immunity from SSH LRU eviction', () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'coport-local-dir-state-'))
        const filePath = join(tempDir, FILE_PANEL_STATE_FILENAME)

        try {
            const ipcListeners: ((event: unknown, payload: unknown) => void)[] = []
            let tick = 10_000
            const coordinator = createFilePanelStateCoordinator({
                filePath,
                nowProvider: () => ++tick,
                broadcast: payload => {
                    for (const listener of ipcListeners) {
                        listener({}, payload)
                    }
                },
            })

            const ipcRenderer: LocalDirectoryIpcRendererLike = {
                sendSync: (channel, payload) => {
                    assert.equal(channel, LOCAL_DIRECTORY_STATE_IPC_OP)
                    return coordinator.handleOp(payload)
                },
                on: (channel, listener) => {
                    assert.equal(channel, LOCAL_DIRECTORY_STATE_IPC_CHANGED)
                    ipcListeners.push(listener)
                },
            }

            const observedEvents: string[] = []
            const unsubscribe = subscribeLocalDirectoryStateChanges(event => {
                observedEvents.push(event.scope)
            })

            const client = createLocalDirectoryStateClient({ ipcRenderer })

            for (let i = 1; i <= 55; i++) {
                client.addFavorite(`/Users/alice/fav-${i}`)
            }
            for (let i = 1; i <= 25; i++) {
                client.recordVisit(`/Users/alice/recent-${i}`)
            }

            const beforeSshState = client.getState()
            assert.equal(beforeSshState.favorites.length, LOCAL_DIRECTORY_MAX_FAVORITES)
            assert.equal(beforeSshState.favorites[0], '/Users/alice/fav-55')
            assert.equal(beforeSshState.favorites[LOCAL_DIRECTORY_MAX_FAVORITES - 1], '/Users/alice/fav-6')
            assert.equal(beforeSshState.recent.length, LOCAL_DIRECTORY_MAX_RECENT)
            assert.equal(beforeSshState.recent[0], '/Users/alice/recent-25')
            assert.equal(beforeSshState.recent[LOCAL_DIRECTORY_MAX_RECENT - 1], '/Users/alice/recent-6')

            // Toggle favorite off and back on without mutating recent
            assert.equal(client.isFavorite('/Users/alice/fav-55/'), true)
            assert.equal(client.toggleFavorite('/Users/alice/fav-55'), false)
            assert.equal(client.isFavorite('/Users/alice/fav-55'), false)
            assert.equal(client.toggleFavorite('/Users/alice/fav-55'), true)
            assert.equal(client.isFavorite('/Users/alice/fav-55'), true)
            assert.ok(observedEvents.includes(LOCAL_DIRECTORY_SCOPE))

            // Write 55 distinct ssh:* scopes to trigger SSH LRU eviction (cap = 50)
            for (let i = 1; i <= 55; i++) {
                const response = coordinator.handleOp({
                    op: 'recordVisit',
                    scope: `ssh:dev@host-${i}:22`,
                    path: `/srv/app-${i}`,
                })
                assert.equal(response.ok, true)
            }

            const snapshot = coordinator.store.getSnapshot()
            const sshScopes = Object.keys(snapshot.scopes).filter(scope => scope.startsWith('ssh:'))
            assert.equal(sshScopes.length, 50)
            assert.ok(LOCAL_DIRECTORY_SCOPE in snapshot.scopes)
            assert.equal(snapshot.scopes[LOCAL_DIRECTORY_SCOPE].favorites.length, LOCAL_DIRECTORY_MAX_FAVORITES)
            assert.equal(snapshot.scopes[LOCAL_DIRECTORY_SCOPE].recent.length, LOCAL_DIRECTORY_MAX_RECENT)
            assert.equal(snapshot.scopes[LOCAL_DIRECTORY_SCOPE].favorites[0], '/Users/alice/fav-55')
            assert.equal(snapshot.scopes[LOCAL_DIRECTORY_SCOPE].recent[0], '/Users/alice/recent-25')

            // Reload from persisted JSON on disk to verify restart durability
            const reloaded = createFilePanelStateCoordinator({ filePath })
            const reloadedLocal = reloaded.store.getScopeState(LOCAL_DIRECTORY_SCOPE)
            assert.equal(reloadedLocal.favorites.length, LOCAL_DIRECTORY_MAX_FAVORITES)
            assert.equal(reloadedLocal.recent.length, LOCAL_DIRECTORY_MAX_RECENT)
            assert.equal(reloadedLocal.favorites[0], '/Users/alice/fav-55')
            assert.equal(reloadedLocal.recent[0], '/Users/alice/recent-25')

            unsubscribe()
        } finally {
            rmSync(tempDir, { recursive: true, force: true })
        }
    })

    it('falls back cleanly to bounded in-memory state when Electron IPC is unavailable', () => {
        const client = createLocalDirectoryStateClient({ ipcRenderer: null })
        for (let i = 1; i <= 52; i++) {
            client.addFavorite(`/tmp/mem-fav-${i}`)
        }
        for (let i = 1; i <= 24; i++) {
            client.recordVisit(`/tmp/mem-rec-${i}`)
        }
        assert.equal(client.getFavorites().length, LOCAL_DIRECTORY_MAX_FAVORITES)
        assert.equal(client.getRecent().length, LOCAL_DIRECTORY_MAX_RECENT)
        assert.equal(client.toggleFavorite('/tmp/mem-fav-52'), false)
        assert.equal(client.isFavorite('/tmp/mem-fav-52'), false)
        assert.equal(client.toggleFavorite('/tmp/mem-fav-52'), true)
        assert.equal(client.isFavorite('/tmp/mem-fav-52'), true)
    })

    it('selects only local shell profiles even when global default is SSH, serial, or missing', () => {
        const sshProfile = { id: 'ssh:prod', type: 'ssh', isBuiltin: false }
        const serialProfile = { id: 'serial:usb0', type: 'serial', isBuiltin: false }
        const builtinLocal = { id: 'local:zsh', type: 'local', isBuiltin: true }
        const customLocal = { id: 'local:custom-fish', type: 'local', isBuiltin: false }
        const mixed = [sshProfile, serialProfile, customLocal, builtinLocal]

        // Default is SSH -> falls back to builtin local shell
        assert.equal(selectLocalShellProfile(mixed, 'ssh:prod'), builtinLocal)
        // Default is Serial -> falls back to builtin local shell
        assert.equal(selectLocalShellProfile(mixed, 'serial:usb0'), builtinLocal)
        // Default is custom local -> honors configured local shell
        assert.equal(selectLocalShellProfile(mixed, 'local:custom-fish'), customLocal)
        // Default is missing / unset -> falls back to builtin local shell
        assert.equal(selectLocalShellProfile(mixed, undefined), builtinLocal)
        assert.equal(selectLocalShellProfile(mixed, 'local:deleted'), builtinLocal)
        // No builtin local profile -> falls back to first custom local profile
        assert.equal(selectLocalShellProfile([sshProfile, serialProfile, customLocal], 'ssh:prod'), customLocal)
        // No local profiles at all -> returns null
        assert.equal(selectLocalShellProfile([sshProfile, serialProfile], 'ssh:prod'), null)
    })

    it('extracts CLI open directories defensively including trailing literal paths after -- without duplicates', () => {
        // Already normalized by main-process parseArgs
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open'], directory: ['-foo'] }, '/cwd'),
            ['-foo'],
        )
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open'], directory: ['/a', '-foo', '/b'] }, '/cwd'),
            ['/a', '-foo', '/b'],
        )

        // Synthetic / unmerged yargs tail in argv._ or argv['--']
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open', '-foo'], directory: [] }, '/cwd'),
            ['-foo'],
        )
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open', '-foo', '/b'], directory: ['/a'] }, '/cwd'),
            ['/a', '-foo', '/b'],
        )
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open', '/a', '-foo'], directory: ['/a'] }, '/cwd'),
            ['/a', '-foo'],
        )
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open'], directory: ['/a'], '--': ['-foo', '/b'] }, '/cwd'),
            ['/a', '-foo', '/b'],
        )

        // Legacy single string & empty fallback to cwd
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open'], directory: '/single/path' }, '/cwd'),
            ['/single/path'],
        )
        assert.deepEqual(
            extractOpenDirectoriesFromCLI({ _: ['open'], directory: [] }, '/cwd'),
            ['/cwd'],
        )
    })

    it('serializes concurrent smart-split opens so two requests on a 2-pane serial tab never exceed 3 panes', async () => {
        interface FakeTab {
            id: string
            preferRightSplitForExternalShell: boolean
        }
        interface FakeSplit {
            id: string
            children: FakeTab[]
            focused: FakeTab | null
        }

        const serialTab: FakeTab = { id: 'serial-1', preferRightSplitForExternalShell: true }
        const existingLocal: FakeTab = { id: 'local-0', preferRightSplitForExternalShell: false }
        const activeSplit: FakeSplit = {
            id: 'split-1',
            children: [serialTab, existingLocal],
            focused: serialTab,
        }
        const topLevelTabs: FakeSplit[] = [activeSplit]
        let activeTopTab: FakeSplit = activeSplit

        const coordinator = createDirectoryOpenCoordinator()
        const recordedVisits: string[] = []
        const actionsTaken: { directory: string, action: string }[] = []

        const makeExecutor = (delayMs: number) => ({
            getConfiguredMode: () => 'smart' as const,
            getActiveSplitContext: () => ({
                activeSplit: activeTopTab,
                focusedTab: activeTopTab.focused,
                hasActiveSplitTab: activeTopTab.children.length > 0,
                activeTabPreferSplit: Boolean(activeTopTab.focused?.preferRightSplitForExternalShell),
                activeSplitPaneCount: activeTopTab.children.length,
            }),
            getCurrentTabs: () => topLevelTabs,
            getActiveTab: () => activeTopTab,
            getSplitChildren: (split: FakeSplit) => split.children,
            prepareLocalTab: async (directory: string) => {
                await new Promise(resolve => setTimeout(resolve, delayMs))
                return { prepared: { directory } }
            },
            openInRightSplit: async (split: FakeSplit, _anchor: FakeTab, prepared: { directory: string }) => {
                await new Promise(resolve => setTimeout(resolve, delayMs))
                const created: FakeTab = { id: `split:${prepared.directory}`, preferRightSplitForExternalShell: false }
                split.children.push(created)
                // Even if focus remained on serialTab, paneCount is now 3 and must block a 4th pane.
                return created
            },
            openInNewTab: async (directory: string) => {
                const created: FakeTab = { id: `tab:${directory}`, preferRightSplitForExternalShell: false }
                const nextSplit: FakeSplit = { id: `split:${directory}`, children: [created], focused: created }
                topLevelTabs.push(nextSplit)
                activeTopTab = nextSplit
                return created
            },
            onDirectoryOpened: (directory: string, _tab: FakeTab, action: 'new-tab' | 'split-right') => {
                recordedVisits.push(directory)
                actionsTaken.push({ directory, action })
            },
        })

        const [first, second] = await Promise.all([
            coordinator.runBatch(['/tmp/dir-1'], 'default', makeExecutor(15)),
            coordinator.runBatch(['/tmp/dir-2'], 'default', makeExecutor(5)),
        ])

        assert.equal(first[0].action, 'split-right')
        assert.equal(second[0].action, 'new-tab')
        assert.equal(activeSplit.children.length, 3)
        assert.equal(topLevelTabs.length, 2)
        assert.deepEqual(actionsTaken, [
            { directory: '/tmp/dir-1', action: 'split-right' },
            { directory: '/tmp/dir-2', action: 'new-tab' },
        ])
        assert.deepEqual(recordedVisits, ['/tmp/dir-1', '/tmp/dir-2'])
    })

    it('falls back to new-tab when split anchor closes mid-flight and skips recordVisit when no local profile exists', async () => {
        interface FakeTab {
            id: string
            preferRightSplitForExternalShell: boolean
        }
        interface FakeSplit {
            id: string
            children: FakeTab[]
            focused: FakeTab | null
        }

        const anchor: FakeTab = { id: 'serial-anchor', preferRightSplitForExternalShell: true }
        const sibling: FakeTab = { id: 'other-pane', preferRightSplitForExternalShell: false }
        const split: FakeSplit = { id: 'split-1', children: [anchor, sibling], focused: anchor }
        const topLevelTabs: FakeSplit[] = [split]

        const coordinator = createDirectoryOpenCoordinator()
        let splitInsertAttempts = 0
        const visits: string[] = []

        const closedAnchorResult = await coordinator.runBatch(['/tmp/fallback-dir'], 'default', {
            getConfiguredMode: () => 'smart',
            getActiveSplitContext: () => ({
                activeSplit: split,
                focusedTab: split.focused,
                hasActiveSplitTab: split.children.length > 0,
                activeTabPreferSplit: Boolean(split.focused?.preferRightSplitForExternalShell),
                activeSplitPaneCount: split.children.length,
            }),
            getCurrentTabs: () => topLevelTabs,
            getActiveTab: () => split,
            getSplitChildren: target => target.children,
            prepareLocalTab: async (directory: string) => {
                // Simulate user closing the serial anchor pane while profile resolution is awaiting.
                split.children = [sibling]
                split.focused = sibling
                return { prepared: { directory } }
            },
            openInRightSplit: async () => {
                splitInsertAttempts++
                return { id: 'unexpected-split', preferRightSplitForExternalShell: false }
            },
            openInNewTab: async (directory: string) => ({
                id: `new-tab:${directory}`,
                preferRightSplitForExternalShell: false,
            }),
            onDirectoryOpened: (directory: string) => {
                visits.push(directory)
            },
        })

        assert.equal(splitInsertAttempts, 0)
        assert.equal(closedAnchorResult[0].action, 'new-tab')
        assert.equal(closedAnchorResult[0].tab?.id, 'new-tab:/tmp/fallback-dir')
        assert.deepEqual(visits, ['/tmp/fallback-dir'])

        // Direct validation check: closed split tab or >= 3 panes under smart mode must reject right-split
        assert.equal(isSplitRightTargetStillValid({
            configuredMode: 'smart',
            explicitOverride: 'default',
            targetSplit: split,
            targetAnchor: sibling,
            currentTabs: [],
            activeTab: split,
            currentSplitChildren: [sibling],
        }), false)
        assert.equal(isSplitRightTargetStillValid({
            configuredMode: 'smart',
            explicitOverride: 'default',
            targetSplit: split,
            targetAnchor: sibling,
            currentTabs: [split],
            activeTab: split,
            currentSplitChildren: [
                sibling,
                { id: 'p2', preferRightSplitForExternalShell: false },
                { id: 'p3', preferRightSplitForExternalShell: false },
            ],
        }), false)

        // When no local profile exists, prepared is null and onDirectoryOpened / recordVisit is never invoked.
        const noProfileVisits: string[] = []
        const noProfileResult = await coordinator.runBatch(['/tmp/no-local'], 'default', {
            getConfiguredMode: () => 'smart',
            getActiveSplitContext: () => ({
                activeSplit: split,
                focusedTab: sibling,
                hasActiveSplitTab: true,
                activeTabPreferSplit: false,
                activeSplitPaneCount: 1,
            }),
            getCurrentTabs: () => [split],
            getActiveTab: () => split,
            getSplitChildren: target => target.children,
            prepareLocalTab: async () => ({ prepared: null, errorMessage: 'No local shell profile is available' }),
            openInRightSplit: async () => null,
            openInNewTab: async () => null,
            onDirectoryOpened: directory => {
                noProfileVisits.push(directory)
            },
        })

        assert.equal(noProfileResult[0].tab, null)
        assert.equal(noProfileResult[0].errorMessage, 'No local shell profile is available')
        assert.deepEqual(noProfileVisits, [])
    })
})
