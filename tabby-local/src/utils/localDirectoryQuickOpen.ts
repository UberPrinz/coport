export const LOCAL_DIRECTORY_SCOPE = 'local:directories'
export const LOCAL_DIRECTORY_STATE_IPC_OP = 'coport-file-panel-state:op'
export const LOCAL_DIRECTORY_STATE_IPC_CHANGED = 'coport-file-panel-state:changed'
export const LOCAL_DIRECTORY_MAX_FAVORITES = 50
export const LOCAL_DIRECTORY_MAX_RECENT = 20
export const SMART_SPLIT_MAX_PANES = 3

export type DirectoryOpenMode = 'smart' | 'new-tab' | 'split-right'
export type DirectoryOpenOverride = 'default' | 'new-tab' | 'split-right' | 'toggle'
export type DirectoryOpenAction = 'new-tab' | 'split-right'
export type QuickOpenGroup = 'favorites' | 'recent' | 'downloads'

export interface ResolveDirectoryOpenActionInput {
    configuredMode: DirectoryOpenMode | string | null | undefined
    explicitOverride?: DirectoryOpenOverride | null
    activeTabPreferSplit: boolean
    activeSplitPaneCount: number
    hasActiveSplitTab: boolean
    batchIndex?: number
}

export interface LocalShellProfileLike {
    id?: string
    type?: string
    isBuiltin?: boolean
}

export interface OpenCLIArgvLike {
    _?: unknown[]
    directory?: unknown
    '--'?: unknown
}

export interface SplitRightTargetValidationInput<TSplit, TTab> {
    configuredMode: DirectoryOpenMode
    explicitOverride: DirectoryOpenOverride
    targetSplit: TSplit | null
    targetAnchor: TTab | null
    currentTabs: readonly unknown[]
    activeTab: unknown
    currentSplitChildren: readonly TTab[]
}

export interface SerializedDirectoryOpenContext<TSplit, TTab> {
    activeSplit: TSplit | null
    focusedTab: TTab | null
    hasActiveSplitTab: boolean
    activeTabPreferSplit: boolean
    activeSplitPaneCount: number
}

export interface SerializedDirectoryOpenItemResult<TTab> {
    directory: string
    action: DirectoryOpenAction
    tab: TTab | null
    errorMessage?: string
}

export interface SerializedDirectoryOpenExecutor<TSplit, TTab, TPrepared> {
    getConfiguredMode: () => DirectoryOpenMode
    getActiveSplitContext: () => SerializedDirectoryOpenContext<TSplit, TTab>
    getCurrentTabs: () => readonly unknown[]
    getActiveTab: () => unknown
    getSplitChildren: (split: TSplit) => readonly TTab[]
    prepareLocalTab: (
        directory: string,
        plannedAction: DirectoryOpenAction,
    ) => Promise<{ prepared: TPrepared | null, errorMessage?: string }>
    openInRightSplit: (split: TSplit, anchor: TTab, prepared: TPrepared) => Promise<TTab | null>
    openInNewTab: (directory: string, prepared: TPrepared) => Promise<TTab | null>
    onDirectoryOpened?: (directory: string, tab: TTab, action: DirectoryOpenAction) => void
    onActionResolved?: (info: {
        directory: string
        configuredMode: DirectoryOpenMode
        explicitOverride: DirectoryOpenOverride
        splitContext: SerializedDirectoryOpenContext<TSplit, TTab>
        resolvedAction: DirectoryOpenAction
        batchIndex: number
    }) => void
}

export interface DirectoryOpenCoordinator {
    runBatch: <TSplit, TTab, TPrepared>(
        directories: readonly string[],
        overrideMode: DirectoryOpenOverride,
        executor: SerializedDirectoryOpenExecutor<TSplit, TTab, TPrepared>,
    ) => Promise<SerializedDirectoryOpenItemResult<TTab>[]>
}

export interface TextHighlightSegment {
    text: string
    highlighted: boolean
}

export interface TextMatchResult {
    tier: 0 | 1 | 2 | 3
    score: number
    ranges: (readonly [number, number])[]
    segments: TextHighlightSegment[]
}

export interface QuickOpenDownloadEntry {
    path: string
    name?: string
    mtimeMs: number
}

export interface BuildQuickOpenEntriesInput {
    favorites: readonly string[]
    recent: readonly string[]
    downloads: readonly QuickOpenDownloadEntry[]
    homeDir?: string | null
    query?: string | null
}

export interface QuickOpenEntry {
    path: string
    name: string
    displayPath: string
    group: QuickOpenGroup
    isFavorite: boolean
    mtimeMs: number | null
    nameSegments: TextHighlightSegment[]
    pathSegments: TextHighlightSegment[]
    matchTier: 0 | 1 | 2 | 3
    matchScore: number
}

export interface QuickOpenBuildResult {
    query: string
    isDirectPath: boolean
    entries: QuickOpenEntry[]
    totalCandidates: number
}

export interface LocalDirectoryScopeState {
    recent: string[]
    favorites: string[]
    updatedAt: number
}

export interface LocalDirectoryIpcRendererLike {
    sendSync: (channel: string, payload: unknown) => unknown
    on?: (channel: string, listener: (event: unknown, payload: unknown) => void) => unknown
}

export interface LocalDirectoryStateChangeEvent {
    scope: string
    evictedScopes: string[]
}

export type LocalDirectoryStateChangeListener = (event: LocalDirectoryStateChangeEvent) => void

export interface LocalDirectoryStateClient {
    getState: () => LocalDirectoryScopeState
    getFavorites: () => string[]
    getRecent: () => string[]
    isFavorite: (dirPath: string) => boolean
    recordVisit: (dirPath: string) => LocalDirectoryScopeState
    addFavorite: (dirPath: string) => LocalDirectoryScopeState
    removeFavorite: (dirPath: string) => LocalDirectoryScopeState
    toggleFavorite: (dirPath: string) => boolean
}

export interface CreateLocalDirectoryStateClientOptions {
    ipcRenderer?: LocalDirectoryIpcRendererLike | null
    scope?: string
}

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[\\/]/
const WORD_BOUNDARY_CHARS = new Set(['/', '\\', '-', '_', ' ', '.'])
const FORBIDDEN_SCOPES = new Set(['__proto__', 'constructor', 'prototype'])

const stateChangeListeners = new Set<LocalDirectoryStateChangeListener>()
const registeredIpcRenderers = new WeakSet()

export function normalizeDirectoryOpenMode (mode: unknown): DirectoryOpenMode {
    if (mode === 'new-tab' || mode === 'split-right' || mode === 'smart') {
        return mode
    }
    return 'smart'
}

export function resolveDirectoryOpenAction (input: ResolveDirectoryOpenActionInput): DirectoryOpenAction {
    const batchIndex = typeof input.batchIndex === 'number' && Number.isFinite(input.batchIndex)
        ? Math.max(0, Math.trunc(input.batchIndex))
        : 0
    if (batchIndex > 0) {
        return 'new-tab'
    }

    const mode = normalizeDirectoryOpenMode(input.configuredMode)
    const canSplit = Boolean(input.hasActiveSplitTab)
    const paneCount = Number.isFinite(input.activeSplitPaneCount) ? input.activeSplitPaneCount : 0

    let baseAction: DirectoryOpenAction = 'new-tab'
    if (mode === 'smart') {
        baseAction = canSplit && input.activeTabPreferSplit && paneCount < SMART_SPLIT_MAX_PANES
            ? 'split-right'
            : 'new-tab'
    } else if (mode === 'split-right') {
        baseAction = canSplit ? 'split-right' : 'new-tab'
    }

    const override = input.explicitOverride ?? 'default'
    if (override === 'new-tab') {
        return 'new-tab'
    }
    if (override === 'split-right') {
        return canSplit ? 'split-right' : 'new-tab'
    }
    if (override === 'toggle') {
        if (baseAction === 'split-right') {
            return 'new-tab'
        }
        return canSplit ? 'split-right' : 'new-tab'
    }
    return baseAction
}

export function selectLocalShellProfile<T extends LocalShellProfileLike> (
    profiles: readonly T[],
    configuredProfileId: string | null | undefined,
): T | null {
    const localProfiles = profiles.filter(profile => profile.type === 'local')
    if (localProfiles.length === 0) {
        return null
    }
    if (configuredProfileId) {
        const configured = localProfiles.find(profile => profile.id === configuredProfileId)
        if (configured) {
            return configured
        }
    }
    const builtin = localProfiles.find(profile => Boolean(profile.isBuiltin))
    if (builtin) {
        return builtin
    }
    return localProfiles[0]
}

export function extractOpenDirectoriesFromCLI (
    argv: OpenCLIArgvLike,
    cwd: string,
): string[] {
    const result: string[] = []
    const seenFromDirectory = new Set<string>()
    const pushExtra = (value: unknown): void => {
        if (typeof value !== 'string' || value.length === 0) {
            return
        }
        if (!seenFromDirectory.has(value)) {
            seenFromDirectory.add(value)
            result.push(value)
        }
    }

    if (Array.isArray(argv.directory)) {
        for (const item of argv.directory) {
            if (typeof item === 'string' && item.length > 0) {
                result.push(item)
                seenFromDirectory.add(item)
            }
        }
    } else if (typeof argv.directory === 'string' && argv.directory.length > 0) {
        result.push(argv.directory)
        seenFromDirectory.add(argv.directory)
    }

    if (Array.isArray(argv._) && argv._.length > 1) {
        for (let i = 1; i < argv._.length; i++) {
            pushExtra(argv._[i])
        }
    }

    if (Array.isArray(argv['--'])) {
        for (const item of argv['--']) {
            pushExtra(item)
        }
    }

    return result.length > 0 ? result : [cwd]
}

export function isSplitRightTargetStillValid<TSplit, TTab> (
    input: SplitRightTargetValidationInput<TSplit, TTab>,
): boolean {
    if (input.targetSplit === null || input.targetAnchor === null) {
        return false
    }
    if (input.activeTab !== input.targetSplit) {
        return false
    }
    if (!input.currentTabs.includes(input.targetSplit)) {
        return false
    }
    if (!input.currentSplitChildren.includes(input.targetAnchor)) {
        return false
    }
    if (input.configuredMode === 'smart' && input.explicitOverride === 'default') {
        if (input.currentSplitChildren.length >= SMART_SPLIT_MAX_PANES) {
            return false
        }
    }
    return true
}

export function createDirectoryOpenCoordinator (): DirectoryOpenCoordinator {
    let queue: Promise<void> = Promise.resolve()

    const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
        const next = queue.then(task, task)
        queue = next.then(() => undefined, () => undefined)
        return next
    }

    return {
        runBatch: <TSplit, TTab, TPrepared>(
            directories: readonly string[],
            overrideMode: DirectoryOpenOverride,
            executor: SerializedDirectoryOpenExecutor<TSplit, TTab, TPrepared>,
        ): Promise<SerializedDirectoryOpenItemResult<TTab>[]> => enqueue(async () => {
            const results: SerializedDirectoryOpenItemResult<TTab>[] = []
            const configuredMode = executor.getConfiguredMode()

            for (let i = 0; i < directories.length; i++) {
                const directory = directories[i]
                const splitContext = executor.getActiveSplitContext()
                const plannedAction = resolveDirectoryOpenAction({
                    configuredMode,
                    explicitOverride: overrideMode,
                    activeTabPreferSplit: splitContext.activeTabPreferSplit,
                    activeSplitPaneCount: splitContext.activeSplitPaneCount,
                    hasActiveSplitTab: splitContext.hasActiveSplitTab,
                    batchIndex: i,
                })

                executor.onActionResolved?.({
                    directory,
                    configuredMode,
                    explicitOverride: overrideMode,
                    splitContext,
                    resolvedAction: plannedAction,
                    batchIndex: i,
                })

                const { prepared, errorMessage } = await executor.prepareLocalTab(directory, plannedAction)
                if (prepared === null) {
                    results.push({
                        directory,
                        action: plannedAction,
                        tab: null,
                        errorMessage,
                    })
                    continue
                }

                let finalAction: DirectoryOpenAction = plannedAction
                let openedTab: TTab | null = null

                if (plannedAction === 'split-right' && splitContext.activeSplit !== null && splitContext.focusedTab !== null) {
                    const targetSplit = splitContext.activeSplit
                    const targetAnchor = splitContext.focusedTab
                    const stillValid = isSplitRightTargetStillValid({
                        configuredMode,
                        explicitOverride: overrideMode,
                        targetSplit,
                        targetAnchor,
                        currentTabs: executor.getCurrentTabs(),
                        activeTab: executor.getActiveTab(),
                        currentSplitChildren: executor.getSplitChildren(targetSplit),
                    })
                    if (stillValid) {
                        openedTab = await executor.openInRightSplit(targetSplit, targetAnchor, prepared)
                    } else {
                        finalAction = 'new-tab'
                        openedTab = await executor.openInNewTab(directory, prepared)
                    }
                } else {
                    finalAction = 'new-tab'
                    openedTab = await executor.openInNewTab(directory, prepared)
                }

                if (openedTab !== null) {
                    executor.onDirectoryOpened?.(directory, openedTab, finalAction)
                }
                results.push({
                    directory,
                    action: finalAction,
                    tab: openedTab,
                })
            }

            return results
        }),
    }
}

export function normalizeLocalDirectoryPath (rawPath: string): string {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
        return ''
    }
    if (WINDOWS_DRIVE_PREFIX.test(rawPath)) {
        const drive = rawPath.slice(0, 2)
        const rest = rawPath.slice(2).replace(/\\/g, '/')
        const segments = rest.split('/')
        const resolved: string[] = []
        for (const segment of segments) {
            if (!segment || segment === '.') {
                continue
            }
            if (segment === '..') {
                resolved.pop()
            } else {
                resolved.push(segment)
            }
        }
        return resolved.length > 0 ? `${drive}\\${resolved.join('\\')}` : `${drive}\\`
    }

    const segments = rawPath.split('/')
    const resolved: string[] = []
    for (const segment of segments) {
        if (!segment || segment === '.') {
            continue
        }
        if (segment === '..') {
            resolved.pop()
        } else {
            resolved.push(segment)
        }
    }
    return resolved.length > 0 ? `/${resolved.join('/')}` : '/'
}

export function getDirectoryBaseName (fullPath: string): string {
    if (!fullPath) {
        return ''
    }
    if (fullPath === '/') {
        return '/'
    }
    if (WINDOWS_DRIVE_PREFIX.test(fullPath)) {
        const trimmed = fullPath.replace(/[\\/]+$/, '')
        if (trimmed.length <= 2) {
            return `${trimmed}\\`
        }
        const sepIdx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
        return sepIdx >= 0 ? trimmed.slice(sepIdx + 1) : trimmed
    }
    const trimmed = fullPath.replace(/\/+$/, '')
    if (!trimmed) {
        return '/'
    }
    const slashIdx = trimmed.lastIndexOf('/')
    return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed
}

export function formatDisplayPath (fullPath: string, homeDir?: string | null): string {
    if (!fullPath) {
        return ''
    }
    if (!homeDir || homeDir === '/') {
        return fullPath
    }
    const normalizedHome = normalizeLocalDirectoryPath(homeDir)
    if (!normalizedHome || normalizedHome === '/') {
        return fullPath
    }
    const normalizedPath = normalizeLocalDirectoryPath(fullPath)
    if (normalizedPath === normalizedHome) {
        return '~'
    }
    const sep = WINDOWS_DRIVE_PREFIX.test(normalizedHome) ? '\\' : '/'
    if (normalizedPath.startsWith(normalizedHome + sep)) {
        return `~${normalizedPath.slice(normalizedHome.length)}`
    }
    return normalizedPath
}

export function isDirectPathQuery (query: string | null | undefined): boolean {
    if (!query) {
        return false
    }
    const trimmed = query.trim()
    if (!trimmed) {
        return false
    }
    return trimmed === '~' ||
        trimmed.startsWith('~/') ||
        trimmed.startsWith('~\\') ||
        trimmed.startsWith('/') ||
        WINDOWS_DRIVE_PREFIX.test(trimmed)
}

export function mergeHighlightRanges (indices: readonly number[]): (readonly [number, number])[] {
    if (indices.length === 0) {
        return []
    }
    const ranges: (readonly [number, number])[] = []
    let start = indices[0]
    let end = start + 1
    for (let i = 1; i < indices.length; i++) {
        const idx = indices[i]
        if (idx <= end) {
            if (idx + 1 > end) {
                end = idx + 1
            }
        } else {
            ranges.push([start, end])
            start = idx
            end = idx + 1
        }
    }
    ranges.push([start, end])
    return ranges
}

export function splitTextByHighlights (
    text: string,
    ranges: readonly (readonly [number, number])[],
): TextHighlightSegment[] {
    if (!text) {
        return []
    }
    if (ranges.length === 0) {
        return [{ text, highlighted: false }]
    }
    const segments: TextHighlightSegment[] = []
    let cursor = 0
    for (const [rawStart, rawEnd] of ranges) {
        const start = Math.max(cursor, Math.min(rawStart, text.length))
        const end = Math.max(start, Math.min(rawEnd, text.length))
        if (start > cursor) {
            segments.push({ text: text.slice(cursor, start), highlighted: false })
        }
        if (end > start) {
            segments.push({ text: text.slice(start, end), highlighted: true })
        }
        cursor = end
    }
    if (cursor < text.length) {
        segments.push({ text: text.slice(cursor), highlighted: false })
    }
    return segments
}

function normalizeForCaseInsensitiveMatch (text: string): string {
    const lowered = text.toLowerCase()
    return lowered.includes('\u03C2') ? lowered.replace(/\u03C2/g, '\u03C3') : lowered
}

function buildLowerToOrigMap (text: string, fullLower: string): number[] {
    const map: number[] = []
    let prevLowerLen = 0
    for (let i = 0; i < text.length;) {
        const code = text.charCodeAt(i)
        const isSurrogatePair = code >= 0xD800 &&
            code <= 0xDBFF &&
            i + 1 < text.length &&
            text.charCodeAt(i + 1) >= 0xDC00 &&
            text.charCodeAt(i + 1) <= 0xDFFF
        const step = isSurrogatePair ? 2 : 1
        const nextLowerLen = text.slice(0, i + step).toLowerCase().length
        const delta = nextLowerLen - prevLowerLen
        for (let j = 0; j < delta; j++) {
            map.push(i + Math.min(j, step - 1))
        }
        prevLowerLen = nextLowerLen
        i += step
    }
    while (map.length < fullLower.length) {
        map.push(Math.max(0, text.length - 1))
    }
    return map
}

function mapLowerSpanToRanges (
    start: number,
    end: number,
    map: readonly number[] | null,
    textLength: number,
): (readonly [number, number])[] {
    if (!map) {
        return [[start, Math.min(end, textLength)]]
    }
    const indices: number[] = []
    for (let i = start; i < end && i < map.length; i++) {
        indices.push(map[i])
    }
    return mergeHighlightRanges(indices)
}

function isWordBoundary (text: string, index: number): boolean {
    if (index <= 0) {
        return true
    }
    return WORD_BOUNDARY_CHARS.has(text.charAt(index - 1))
}

export function matchAndHighlightText (text: string, query: string): TextMatchResult | null {
    const trimmedQuery = query.trim()
    const lowerQuery = normalizeForCaseInsensitiveMatch(trimmedQuery)
    if (!lowerQuery) {
        return {
            tier: 0,
            score: 0,
            ranges: [],
            segments: text ? [{ text, highlighted: false }] : [],
        }
    }

    const lowerText = normalizeForCaseInsensitiveMatch(text)
    const queryLen = lowerQuery.length
    const textLen = lowerText.length
    if (queryLen > textLen) {
        return null
    }

    const lowerToOrig = textLen === text.length ? null : buildLowerToOrigMap(text, lowerText)

    if (lowerText === lowerQuery) {
        const ranges: (readonly [number, number])[] = [[0, text.length]]
        return {
            tier: 0,
            score: 1000,
            ranges,
            segments: splitTextByHighlights(text, ranges),
        }
    }

    if (lowerText.startsWith(lowerQuery)) {
        const ranges = mapLowerSpanToRanges(0, queryLen, lowerToOrig, text.length)
        const score = 900 - Math.min(200, textLen - queryLen)
        return {
            tier: 1,
            score,
            ranges,
            segments: splitTextByHighlights(text, ranges),
        }
    }

    const substringIndex = lowerText.indexOf(lowerQuery)
    if (substringIndex !== -1) {
        const ranges = mapLowerSpanToRanges(substringIndex, substringIndex + queryLen, lowerToOrig, text.length)
        const origStart = lowerToOrig ? lowerToOrig[substringIndex] : substringIndex
        const boundaryBonus = isWordBoundary(text, origStart) ? 40 : 0
        const score = 600 - Math.min(150, substringIndex * 2) - Math.min(50, textLen - queryLen) + boundaryBonus
        return {
            tier: 2,
            score,
            ranges,
            segments: splitTextByHighlights(text, ranges),
        }
    }

    const matchedIndices: number[] = []
    let queryPos = 0
    let firstPos = -1
    let lastPos = -1
    let boundaryHits = 0
    for (let textPos = 0; textPos < textLen && queryPos < queryLen; textPos++) {
        if (lowerText.charCodeAt(textPos) === lowerQuery.charCodeAt(queryPos)) {
            const origIndex = lowerToOrig ? lowerToOrig[textPos] : textPos
            matchedIndices.push(origIndex)
            if (firstPos === -1) {
                firstPos = textPos
            }
            lastPos = textPos
            if (isWordBoundary(text, origIndex)) {
                boundaryHits++
            }
            queryPos++
        }
    }

    if (queryPos !== queryLen) {
        return null
    }

    const ranges = mergeHighlightRanges(matchedIndices)
    const span = lastPos - firstPos + 1
    const score = 300 - Math.min(200, span) - Math.min(50, firstPos) + Math.min(40, boundaryHits * 8)
    return {
        tier: 3,
        score,
        ranges,
        segments: splitTextByHighlights(text, ranges),
    }
}

interface CandidateSeed {
    path: string
    name: string
    displayPath: string
    group: QuickOpenGroup
    isFavorite: boolean
    mtimeMs: number | null
    order: number
}

function getGroupPriority (group: QuickOpenGroup): number {
    if (group === 'favorites') {
        return 0
    }
    if (group === 'recent') {
        return 1
    }
    return 2
}

export function buildQuickOpenEntries (input: BuildQuickOpenEntriesInput): QuickOpenBuildResult {
    const trimmedQuery = (input.query ?? '').trim()
    const isDirectPath = isDirectPathQuery(trimmedQuery)
    const homeDir = input.homeDir ?? null

    const downloadMtimeByPath = new Map<string, number>()
    const downloadNameByPath = new Map<string, string>()
    for (const item of input.downloads) {
        const normalized = normalizeLocalDirectoryPath(item.path)
        if (!normalized) {
            continue
        }
        if (!downloadMtimeByPath.has(normalized)) {
            downloadMtimeByPath.set(normalized, item.mtimeMs)
        }
        if (item.name && !downloadNameByPath.has(normalized)) {
            downloadNameByPath.set(normalized, item.name)
        }
    }

    const seen = new Set<string>()
    const candidates: CandidateSeed[] = []
    const pushCandidate = (rawPath: string, group: QuickOpenGroup, isFavorite: boolean, fallbackName?: string): void => {
        const normalized = normalizeLocalDirectoryPath(rawPath)
        if (!normalized || seen.has(normalized)) {
            return
        }
        seen.add(normalized)
        const fallback = fallbackName && fallbackName.length > 0 ? fallbackName : null
        const name = fallback ?? downloadNameByPath.get(normalized) ?? getDirectoryBaseName(normalized)
        const displayPath = formatDisplayPath(normalized, homeDir)
        candidates.push({
            path: normalized,
            name,
            displayPath,
            group,
            isFavorite,
            mtimeMs: downloadMtimeByPath.get(normalized) ?? null,
            order: candidates.length,
        })
    }

    for (const fav of input.favorites) {
        pushCandidate(fav, 'favorites', true)
    }
    for (const rec of input.recent) {
        pushCandidate(rec, 'recent', false)
    }
    for (const dl of input.downloads) {
        pushCandidate(dl.path, 'downloads', false, dl.name)
    }

    if (!trimmedQuery) {
        return {
            query: '',
            isDirectPath: false,
            totalCandidates: candidates.length,
            entries: candidates.map(seed => ({
                path: seed.path,
                name: seed.name,
                displayPath: seed.displayPath,
                group: seed.group,
                isFavorite: seed.isFavorite,
                mtimeMs: seed.mtimeMs,
                nameSegments: seed.name ? [{ text: seed.name, highlighted: false }] : [],
                pathSegments: seed.displayPath ? [{ text: seed.displayPath, highlighted: false }] : [],
                matchTier: 0,
                matchScore: 0,
            })),
        }
    }

    const displayQuery = homeDir ? formatDisplayPath(trimmedQuery, homeDir) : trimmedQuery
    const ranked: { entry: QuickOpenEntry, groupPriority: number, order: number }[] = []

    for (const seed of candidates) {
        const nameMatch = matchAndHighlightText(seed.name, trimmedQuery)
        let pathMatch = matchAndHighlightText(seed.displayPath, trimmedQuery)
        if (!pathMatch && displayQuery !== trimmedQuery) {
            pathMatch = matchAndHighlightText(seed.displayPath, displayQuery)
        }
        if (!nameMatch && !pathMatch) {
            continue
        }

        const nameScore = nameMatch ? nameMatch.score + 50 : -1
        const pathScore = pathMatch ? pathMatch.score : -1
        const matchScore = Math.max(nameScore, pathScore)
        const matchTier: 0 | 1 | 2 | 3 = nameMatch && pathMatch
            ? (nameMatch.tier <= pathMatch.tier ? nameMatch.tier : pathMatch.tier)
            : (nameMatch ? nameMatch.tier : pathMatch!.tier)

        ranked.push({
            groupPriority: getGroupPriority(seed.group),
            order: seed.order,
            entry: {
                path: seed.path,
                name: seed.name,
                displayPath: seed.displayPath,
                group: seed.group,
                isFavorite: seed.isFavorite,
                mtimeMs: seed.mtimeMs,
                nameSegments: nameMatch
                    ? nameMatch.segments
                    : (seed.name ? [{ text: seed.name, highlighted: false }] : []),
                pathSegments: pathMatch
                    ? pathMatch.segments
                    : (seed.displayPath ? [{ text: seed.displayPath, highlighted: false }] : []),
                matchTier,
                matchScore,
            },
        })
    }

    ranked.sort((a, b) => {
        if (a.entry.matchScore !== b.entry.matchScore) {
            return b.entry.matchScore - a.entry.matchScore
        }
        if (a.groupPriority !== b.groupPriority) {
            return a.groupPriority - b.groupPriority
        }
        return a.order - b.order
    })

    return {
        query: trimmedQuery,
        isDirectPath,
        totalCandidates: candidates.length,
        entries: ranked.map(item => item.entry),
    }
}

function isPlainRecord (value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function dedupeAndCap (paths: readonly unknown[], limit: number): string[] {
    const result: string[] = []
    const seen = new Set<string>()
    for (const item of paths) {
        if (typeof item !== 'string') {
            continue
        }
        const normalized = normalizeLocalDirectoryPath(item)
        if (!normalized || seen.has(normalized)) {
            continue
        }
        seen.add(normalized)
        result.push(normalized)
        if (result.length >= limit) {
            break
        }
    }
    return result
}

function sanitizeScopeState (candidate: unknown): LocalDirectoryScopeState {
    if (!isPlainRecord(candidate)) {
        return { recent: [], favorites: [], updatedAt: 0 }
    }
    const recent = Array.isArray(candidate.recent)
        ? dedupeAndCap(candidate.recent, LOCAL_DIRECTORY_MAX_RECENT)
        : []
    const favorites = Array.isArray(candidate.favorites)
        ? dedupeAndCap(candidate.favorites, LOCAL_DIRECTORY_MAX_FAVORITES)
        : []
    const updatedAt = typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : 0
    return { recent, favorites, updatedAt }
}

function sanitizeEvictedScopes (raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return []
    }
    return raw.filter((item): item is string => typeof item === 'string' && item.length > 0 && !FORBIDDEN_SCOPES.has(item))
}

function notifyLocalDirectoryStateChanges (event: LocalDirectoryStateChangeEvent): void {
    for (const listener of [...stateChangeListeners]) {
        try {
            listener(event)
        } catch {
            // Keep sibling listeners isolated.
        }
    }
}

export function subscribeLocalDirectoryStateChanges (
    listener: LocalDirectoryStateChangeListener,
): () => void {
    stateChangeListeners.add(listener)
    return () => {
        stateChangeListeners.delete(listener)
    }
}

function attachIpcChangeBridge (ipcRenderer: LocalDirectoryIpcRendererLike): void {
    if (registeredIpcRenderers.has(ipcRenderer) || typeof ipcRenderer.on !== 'function') {
        return
    }
    registeredIpcRenderers.add(ipcRenderer)
    ipcRenderer.on(LOCAL_DIRECTORY_STATE_IPC_CHANGED, (_event, payload) => {
        if (!isPlainRecord(payload) || typeof payload.scope !== 'string' || !payload.scope) {
            return
        }
        notifyLocalDirectoryStateChanges({
            scope: payload.scope,
            evictedScopes: sanitizeEvictedScopes(payload.evictedScopes),
        })
    })
}

function resolveDefaultIpcRenderer (): LocalDirectoryIpcRendererLike | null {
    if (typeof window === 'undefined') {
        return null
    }
    try {
        const win = window as unknown as { require?: (id: string) => unknown }
        const electronModule = win.require?.('electron')
        if (isPlainRecord(electronModule) && isPlainRecord(electronModule.ipcRenderer)) {
            const candidate = electronModule.ipcRenderer as unknown as LocalDirectoryIpcRendererLike
            if (typeof candidate.sendSync === 'function') {
                return candidate
            }
        }
    } catch {
        // Non-Electron runtime falls back to memory state.
    }
    return null
}

export function createLocalDirectoryStateClient (
    options?: CreateLocalDirectoryStateClientOptions,
): LocalDirectoryStateClient {
    const scope = options?.scope && !FORBIDDEN_SCOPES.has(options.scope)
        ? options.scope
        : LOCAL_DIRECTORY_SCOPE
    const ipc = options && 'ipcRenderer' in options
        ? (options.ipcRenderer ?? null)
        : resolveDefaultIpcRenderer()

    if (ipc) {
        attachIpcChangeBridge(ipc)
    }

    let memoryState: LocalDirectoryScopeState = {
        recent: [],
        favorites: [],
        updatedAt: 0,
    }

    const cloneMemoryState = (): LocalDirectoryScopeState => ({
        recent: [...memoryState.recent],
        favorites: [...memoryState.favorites],
        updatedAt: memoryState.updatedAt,
    })

    const nextMemoryTimestamp = (): number => {
        const now = Math.max(Date.now(), memoryState.updatedAt + 1)
        memoryState.updatedAt = now
        return now
    }

    const invokeIpc = (request: Record<string, unknown>): { ok: true, result?: unknown, evictedScopes?: unknown } | null => {
        if (!ipc) {
            return null
        }
        try {
            const response = ipc.sendSync(LOCAL_DIRECTORY_STATE_IPC_OP, request)
            if (isPlainRecord(response) && response.ok === true) {
                return response as { ok: true, result?: unknown, evictedScopes?: unknown }
            }
        } catch {
            // Fall back to in-memory state when IPC is unavailable.
        }
        return null
    }

    const getState = (): LocalDirectoryScopeState => {
        const response = invokeIpc({ op: 'getScope', scope })
        if (response) {
            const parsed = sanitizeScopeState(response.result)
            memoryState = {
                recent: [...parsed.recent],
                favorites: [...parsed.favorites],
                updatedAt: parsed.updatedAt,
            }
            return parsed
        }
        return cloneMemoryState()
    }

    const recordVisit = (dirPath: string): LocalDirectoryScopeState => {
        const normalized = normalizeLocalDirectoryPath(dirPath)
        if (!normalized) {
            return getState()
        }
        const response = invokeIpc({ op: 'recordVisit', scope, path: normalized })
        if (response) {
            const parsed = sanitizeScopeState(response.result)
            memoryState = {
                recent: [...parsed.recent],
                favorites: [...parsed.favorites],
                updatedAt: parsed.updatedAt,
            }
            notifyLocalDirectoryStateChanges({
                scope,
                evictedScopes: sanitizeEvictedScopes(response.evictedScopes),
            })
            return parsed
        }
        memoryState.recent = [normalized, ...memoryState.recent.filter(item => item !== normalized)]
            .slice(0, LOCAL_DIRECTORY_MAX_RECENT)
        nextMemoryTimestamp()
        notifyLocalDirectoryStateChanges({ scope, evictedScopes: [] })
        return cloneMemoryState()
    }

    const addFavorite = (dirPath: string): LocalDirectoryScopeState => {
        const normalized = normalizeLocalDirectoryPath(dirPath)
        if (!normalized) {
            return getState()
        }
        const response = invokeIpc({ op: 'addFavorite', scope, path: normalized })
        if (response) {
            const parsed = sanitizeScopeState(response.result)
            memoryState = {
                recent: [...parsed.recent],
                favorites: [...parsed.favorites],
                updatedAt: parsed.updatedAt,
            }
            notifyLocalDirectoryStateChanges({
                scope,
                evictedScopes: sanitizeEvictedScopes(response.evictedScopes),
            })
            return parsed
        }
        memoryState.favorites = [normalized, ...memoryState.favorites.filter(item => item !== normalized)]
            .slice(0, LOCAL_DIRECTORY_MAX_FAVORITES)
        nextMemoryTimestamp()
        notifyLocalDirectoryStateChanges({ scope, evictedScopes: [] })
        return cloneMemoryState()
    }

    const removeFavorite = (dirPath: string): LocalDirectoryScopeState => {
        const normalized = normalizeLocalDirectoryPath(dirPath)
        if (!normalized) {
            return getState()
        }
        const response = invokeIpc({ op: 'removeFavorite', scope, path: normalized })
        if (response) {
            const parsed = sanitizeScopeState(response.result)
            memoryState = {
                recent: [...parsed.recent],
                favorites: [...parsed.favorites],
                updatedAt: parsed.updatedAt,
            }
            notifyLocalDirectoryStateChanges({
                scope,
                evictedScopes: sanitizeEvictedScopes(response.evictedScopes),
            })
            return parsed
        }
        memoryState.favorites = memoryState.favorites.filter(item => item !== normalized)
        nextMemoryTimestamp()
        notifyLocalDirectoryStateChanges({ scope, evictedScopes: [] })
        return cloneMemoryState()
    }

    const toggleFavorite = (dirPath: string): boolean => {
        const normalized = normalizeLocalDirectoryPath(dirPath)
        if (!normalized) {
            return false
        }
        const response = invokeIpc({ op: 'toggleFavorite', scope, path: normalized })
        if (response && typeof response.result === 'boolean') {
            notifyLocalDirectoryStateChanges({
                scope,
                evictedScopes: sanitizeEvictedScopes(response.evictedScopes),
            })
            return response.result
        }
        let added = false
        if (memoryState.favorites.includes(normalized)) {
            memoryState.favorites = memoryState.favorites.filter(item => item !== normalized)
            added = false
        } else {
            memoryState.favorites = [normalized, ...memoryState.favorites].slice(0, LOCAL_DIRECTORY_MAX_FAVORITES)
            added = true
        }
        nextMemoryTimestamp()
        notifyLocalDirectoryStateChanges({ scope, evictedScopes: [] })
        return added
    }

    return {
        getState,
        getFavorites: () => getState().favorites,
        getRecent: () => getState().recent,
        isFavorite: (dirPath: string) => {
            const normalized = normalizeLocalDirectoryPath(dirPath)
            if (!normalized) {
                return false
            }
            return getState().favorites.includes(normalized)
        },
        recordVisit,
        addFavorite,
        removeFavorite,
        toggleFavorite,
    }
}
