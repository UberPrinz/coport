export interface FileSelectionState {
    readonly selectedPaths: ReadonlySet<string>
    readonly anchorPath: string | null
}

export interface SelectableFileLike {
    fullPath: string
    isDirectory: boolean
    isSymlink: boolean
    size: number
}

export interface FileSelectionSummary {
    totalCount: number
    fileCount: number
    directoryCount: number
    symlinkCount: number
    knownFileBytes: number
}

export const EMPTY_FILE_SELECTION: FileSelectionState = {
    selectedPaths: new Set<string>(),
    anchorPath: null,
}

export const EMPTY_FILE_SELECTION_SUMMARY: FileSelectionSummary = {
    totalCount: 0,
    fileCount: 0,
    directoryCount: 0,
    symlinkCount: 0,
    knownFileBytes: 0,
}

export function createEmptyFileSelection (): FileSelectionState {
    return EMPTY_FILE_SELECTION
}

export function toggleItemSelection (
    state: FileSelectionState,
    fullPath: string,
): FileSelectionState {
    const next = new Set(state.selectedPaths)
    if (next.has(fullPath)) {
        next.delete(fullPath)
    } else {
        next.add(fullPath)
    }
    return {
        selectedPaths: next,
        anchorPath: fullPath,
    }
}

export function selectItemRange (
    state: FileSelectionState,
    orderedPaths: readonly string[],
    targetPath: string,
    fallbackAnchor?: string | null,
    additive = false,
): FileSelectionState {
    const targetIndex = orderedPaths.indexOf(targetPath)
    if (targetIndex < 0) {
        return state
    }

    let anchorPath: string | null = null
    let anchorIndex = -1
    if (state.anchorPath !== null) {
        const idx = orderedPaths.indexOf(state.anchorPath)
        if (idx >= 0) {
            anchorPath = state.anchorPath
            anchorIndex = idx
        }
    }
    if (anchorIndex < 0 && fallbackAnchor) {
        const idx = orderedPaths.indexOf(fallbackAnchor)
        if (idx >= 0) {
            anchorPath = fallbackAnchor
            anchorIndex = idx
        }
    }
    if (anchorIndex < 0) {
        anchorPath = targetPath
        anchorIndex = targetIndex
    }

    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const next = additive ? new Set(state.selectedPaths) : new Set<string>()
    for (let i = start; i <= end; i++) {
        next.add(orderedPaths[i])
    }
    return {
        selectedPaths: next,
        anchorPath,
    }
}

export function selectAllVisible (
    orderedPaths: readonly string[],
    currentAnchor?: string | null,
): FileSelectionState {
    if (orderedPaths.length === 0) {
        return EMPTY_FILE_SELECTION
    }
    const next = new Set(orderedPaths)
    const anchorPath = currentAnchor && next.has(currentAnchor)
        ? currentAnchor
        : orderedPaths[0]
    return {
        selectedPaths: next,
        anchorPath,
    }
}

export function pruneSelectionToVisible (
    state: FileSelectionState,
    visiblePaths: readonly string[],
): FileSelectionState {
    if (state.selectedPaths.size === 0 && state.anchorPath === null) {
        return state
    }
    if (visiblePaths.length === 0) {
        return EMPTY_FILE_SELECTION
    }
    const visibleSet = new Set(visiblePaths)
    let changed = false
    const next = new Set<string>()
    for (const selectedPath of state.selectedPaths) {
        if (visibleSet.has(selectedPath)) {
            next.add(selectedPath)
        } else {
            changed = true
        }
    }
    const nextAnchor = state.anchorPath !== null && visibleSet.has(state.anchorPath)
        ? state.anchorPath
        : null
    if (!changed && nextAnchor === state.anchorPath) {
        return state
    }
    if (next.size === 0 && nextAnchor === null) {
        return EMPTY_FILE_SELECTION
    }
    return {
        selectedPaths: next,
        anchorPath: nextAnchor,
    }
}

export function getOrderedSelectedItems<T extends { fullPath: string }> (
    orderedItems: readonly T[],
    selectedPaths: ReadonlySet<string>,
): T[] {
    if (selectedPaths.size === 0 || orderedItems.length === 0) {
        return []
    }
    const result: T[] = []
    for (const item of orderedItems) {
        if (selectedPaths.has(item.fullPath)) {
            result.push(item)
        }
    }
    return result
}

export function summarizeSelection (
    items: readonly SelectableFileLike[],
): FileSelectionSummary {
    if (items.length === 0) {
        return EMPTY_FILE_SELECTION_SUMMARY
    }
    let fileCount = 0
    let directoryCount = 0
    let symlinkCount = 0
    let knownFileBytes = 0
    for (const item of items) {
        if (item.isSymlink) {
            symlinkCount++
        } else if (item.isDirectory) {
            directoryCount++
        } else {
            fileCount++
            if (Number.isFinite(item.size) && item.size > 0) {
                knownFileBytes += item.size
            }
        }
    }
    return {
        totalCount: items.length,
        fileCount,
        directoryCount,
        symlinkCount,
        knownFileBytes,
    }
}
