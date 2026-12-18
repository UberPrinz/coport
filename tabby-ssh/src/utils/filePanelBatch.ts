import { posix as path } from 'path'
import type { DirectoryDownload, FileDownload, MessageBoxOptions } from 'tabby-core'
import type { FileBackend } from '../api/fileBackend'
import type { SFTPFile } from '../session/sftp'
import {
    extractErrorMessage,
    isSFTPChannelClosedError,
    isTransientConnectionError,
} from './filePanelFallback'
import { normalizeFilePanelPath } from './filePanelState'

export const DEFAULT_SSH_BATCH_DOWNLOAD_CONCURRENCY = 4
export const MAX_DELETE_PREVIEW_ITEMS = 5
export const MAX_FAILURE_SUMMARY_ITEMS = 5
const MAX_SYMLINK_FOLLOW_DEPTH = 16

export type BatchErrorClass = 'channel_fatal' | 'local_fatal' | 'item_error'

export interface BatchItemFailure {
    path: string
    name: string
    message: string
}

export interface BatchDownloadResult {
    totalFiles: number
    succeededCount: number
    dirCount: number
    failed: BatchItemFailure[]
    cancelled: boolean
    aborted: boolean
    fatalError?: string
}

export interface BatchDeleteProgress {
    completedTop: number
    totalTop: number
    currentPath: string
    deletedCount: number
    failedCount: number
}

export interface BatchDeleteResult {
    totalTop: number
    deletedCount: number
    failed: BatchItemFailure[]
    abortedCount: number
    cancelled: boolean
    aborted: boolean
    fatalError?: string
}

interface BatchDownloadDirTask {
    topIndex: number
    relativePath: string
    parentRelativePath: string | null
    baseName: string
    remotePath: string
    isEmptyLeaf: boolean
}

interface BatchDownloadFileTask {
    topIndex: number
    relativePath: string
    parentRelativePath: string | null
    baseName: string
    remotePath: string
    mode: number | undefined
    size: number
}

interface FolderTraversalState {
    resolvedPaths: Map<string, string | null>
}

interface FolderBranchContext {
    ancestors: Set<string>
    physicalDir: string
}

const CHANNEL_FATAL_CODES = new Set(['channel_lost', 'busy', 'not_ready', 'timeout'])
const LOCAL_FATAL_FS_CODES = new Set(['ENOSPC', 'EROFS', 'EDQUOT', 'EMFILE', 'ENFILE'])
const ADB_CHANNEL_FATAL_PATTERN = /\badb\s+(?:device\b.*\b(?:offline|unavailable|unauthorized)|executable was not found|transfer is unavailable|device discovery failed)\b/i

export function resolveBatchDownloadConcurrency (backend: Pick<FileBackend, 'sequentialFolderDownload' | 'maxBatchDownloadConcurrency'>): number {
    if (backend.sequentialFolderDownload) {
        return 1
    }
    const configured = backend.maxBatchDownloadConcurrency
    if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) {
        return configured
    }
    return DEFAULT_SSH_BATCH_DOWNLOAD_CONCURRENCY
}

export function classifyBatchError (error: unknown, source: 'remote' | 'local' = 'remote'): BatchErrorClass {
    if (typeof error === 'object' && error !== null) {
        const candidate = error as { code?: unknown, reason?: unknown, syscall?: unknown }
        if (typeof candidate.code === 'string' && CHANNEL_FATAL_CODES.has(candidate.code)) {
            return 'channel_fatal'
        }
        if (candidate.reason === 'adb_unavailable') {
            return 'channel_fatal'
        }
        if (source === 'local') {
            if (typeof candidate.code === 'string' && (LOCAL_FATAL_FS_CODES.has(candidate.code) || candidate.code === 'EACCES' || candidate.code === 'EPERM')) {
                return 'local_fatal'
            }
        } else if (
            candidate.code !== 'remote_error' &&
            typeof candidate.syscall === 'string' &&
            typeof candidate.code === 'string' &&
            LOCAL_FATAL_FS_CODES.has(candidate.code)
        ) {
            return 'local_fatal'
        }
    }
    const message = extractErrorMessage(error)
    if (source === 'local') {
        if (/Refusing access outside the target directory/i.test(message)) {
            return 'local_fatal'
        }
        return 'local_fatal'
    }
    if (isSFTPChannelClosedError(error) || isTransientConnectionError(error) || ADB_CHANNEL_FATAL_PATTERN.test(message)) {
        return 'channel_fatal'
    }
    return 'item_error'
}

export function isUnsafeDeletePath (fullPath: string): boolean {
    if (typeof fullPath !== 'string' || fullPath.trim() === '') {
        return true
    }
    if (/^\/+$/.test(fullPath)) {
        return true
    }
    const segments = fullPath.split('/')
    return segments.some(segment => segment === '.' || segment === '..')
}

export function buildBatchDeleteConfirm (
    items: readonly SFTPFile[],
    currentPath: string,
    options?: { isSerial?: boolean },
): MessageBoxOptions {
    const count = items.length
    const dirCount = items.filter(item => item.isDirectory && !item.isSymlink).length
    let message = ''
    if (count === 1) {
        message = dirCount === 1
            ? `Permanently delete folder "${items[0].name}" and all its contents?`
            : `Permanently delete "${items[0].name}"?`
    } else if (dirCount > 0) {
        const dirWord = dirCount === 1 ? 'directory' : 'directories'
        message = `Permanently delete ${count} selected items (including ${dirCount} ${dirWord} and all their contents)?`
    } else {
        message = `Permanently delete ${count} selected items?`
    }

    const previewLines = items.slice(0, MAX_DELETE_PREVIEW_ITEMS).map(item => {
        if (item.isSymlink) {
            return `• ${item.name} (symlink - target preserved)`
        }
        if (item.isDirectory) {
            return `• ${item.name}/`
        }
        return `• ${item.name}`
    })
    if (count > MAX_DELETE_PREVIEW_ITEMS) {
        previewLines.push(`... and ${count - MAX_DELETE_PREVIEW_ITEMS} more items`)
    }
    const detailParts = [
        previewLines.join('\n'),
        `Location: ${currentPath}`,
    ]
    if (options?.isSerial) {
        detailParts.push('Serial mode deletes items sequentially; you can cancel at any time without sending Ctrl-C.')
    }
    detailParts.push('This action cannot be undone.')

    return {
        type: 'warning',
        message,
        detail: detailParts.join('\n\n'),
        buttons: [
            count === 1 ? 'Delete' : `Delete ${count} items`,
            'Cancel',
        ],
        defaultId: 1,
        cancelId: 1,
    }
}

export function formatFailureList (failures: readonly BatchItemFailure[]): string {
    const shown = failures.slice(0, MAX_FAILURE_SUMMARY_ITEMS).map(f => `${f.name}: ${f.message}`)
    if (failures.length > MAX_FAILURE_SUMMARY_ITEMS) {
        shown.push(`... and ${failures.length - MAX_FAILURE_SUMMARY_ITEMS} more`)
    }
    return shown.join('; ')
}

export async function verifyDirectoryNotSymlink (
    dirPath: string,
    backend: Pick<FileBackend, 'readlink'>,
): Promise<'safe' | 'symlink'> {
    if (typeof backend.readlink !== 'function') {
        return 'symlink'
    }
    try {
        const target = await backend.readlink(dirPath)
        if (typeof target === 'string' && target.length > 0) {
            return 'symlink'
        }
        return 'safe'
    } catch (error) {
        if (classifyBatchError(error, 'remote') === 'channel_fatal') {
            throw error
        }
        return 'safe'
    }
}

export async function runBatchDelete (
    items: readonly SFTPFile[],
    backend: Pick<FileBackend, 'readdir' | 'readlink' | 'unlink' | 'rmdir'>,
    shouldContinue: () => boolean,
    onProgress?: (progress: BatchDeleteProgress) => void,
): Promise<BatchDeleteResult> {
    const failed: BatchItemFailure[] = []
    let deletedCount = 0
    let abortedCount = 0
    let cancelled = false
    let aborted = false
    let fatalError: string | undefined = undefined

    const deleteNode = async (
        node: SFTPFile,
        topIndex: number,
        itemErrors: BatchItemFailure[],
    ): Promise<'ok' | 'item_failed' | 'stopped' | 'fatal'> => {
        if (!shouldContinue()) {
            return 'stopped'
        }
        if (isUnsafeDeletePath(node.fullPath)) {
            itemErrors.push({
                path: node.fullPath,
                name: node.name,
                message: `Refusing to delete protected path: ${node.fullPath}`,
            })
            return 'item_failed'
        }
        onProgress?.({
            completedTop: topIndex,
            totalTop: items.length,
            currentPath: node.fullPath,
            deletedCount,
            failedCount: failed.length,
        })

        // Strictly never follow symlinks during delete: re-verify via readlink right before recursing
        // so a directory replaced with a symlink after listing cannot redirect deletion into its target.
        if (node.isDirectory && !node.isSymlink) {
            let linkCheck: 'safe' | 'symlink' = 'symlink'
            try {
                linkCheck = await verifyDirectoryNotSymlink(node.fullPath, backend)
            } catch (error) {
                fatalError = extractErrorMessage(error)
                return 'fatal'
            }
            if (!shouldContinue()) {
                return 'stopped'
            }
            if (linkCheck === 'symlink') {
                itemErrors.push({
                    path: node.fullPath,
                    name: node.name,
                    message: 'Refusing to recurse into symlink (directory was replaced after listing)',
                })
                return 'item_failed'
            }

            let children: SFTPFile[] = []
            try {
                children = await backend.readdir(node.fullPath)
            } catch (error) {
                if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                    fatalError = extractErrorMessage(error)
                    return 'fatal'
                }
                itemErrors.push({
                    path: node.fullPath,
                    name: node.name,
                    message: extractErrorMessage(error),
                })
                return 'item_failed'
            }
            let childHadFailure = false
            for (const child of children) {
                if (!shouldContinue()) {
                    return 'stopped'
                }
                const outcome = await deleteNode(child, topIndex, itemErrors)
                if (outcome === 'stopped' || outcome === 'fatal') {
                    return outcome
                }
                if (outcome === 'item_failed') {
                    childHadFailure = true
                }
            }
            if (!shouldContinue()) {
                return 'stopped'
            }
            onProgress?.({
                completedTop: topIndex,
                totalTop: items.length,
                currentPath: node.fullPath,
                deletedCount,
                failedCount: failed.length,
            })
            try {
                await backend.rmdir(node.fullPath)
                return childHadFailure ? 'item_failed' : 'ok'
            } catch (error) {
                if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                    fatalError = extractErrorMessage(error)
                    return 'fatal'
                }
                if (!childHadFailure) {
                    itemErrors.push({
                        path: node.fullPath,
                        name: node.name,
                        message: extractErrorMessage(error),
                    })
                }
                return 'item_failed'
            }
        }

        try {
            await backend.unlink(node.fullPath)
            return 'ok'
        } catch (error) {
            if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                fatalError = extractErrorMessage(error)
                return 'fatal'
            }
            itemErrors.push({
                path: node.fullPath,
                name: node.name,
                message: extractErrorMessage(error),
            })
            return 'item_failed'
        }
    }

    for (let i = 0; i < items.length; i++) {
        if (!shouldContinue()) {
            cancelled = true
            abortedCount = items.length - i
            break
        }
        const itemErrors: BatchItemFailure[] = []
        const outcome = await deleteNode(items[i], i, itemErrors)
        if (outcome === 'ok') {
            deletedCount++
            onProgress?.({
                completedTop: i + 1,
                totalTop: items.length,
                currentPath: items[i].fullPath,
                deletedCount,
                failedCount: failed.length,
            })
        } else if (outcome === 'stopped') {
            cancelled = true
            abortedCount = items.length - i
            break
        } else if (outcome === 'fatal') {
            aborted = true
            abortedCount = items.length - i
            break
        } else {
            const topItem = items[i]
            if (itemErrors.length === 1 && itemErrors[0].path === topItem.fullPath) {
                failed.push(itemErrors[0])
            } else {
                failed.push({
                    path: topItem.fullPath,
                    name: topItem.name,
                    message: itemErrors.length > 0 ? formatFailureList(itemErrors) : 'Delete failed',
                })
            }
            onProgress?.({
                completedTop: i + 1,
                totalTop: items.length,
                currentPath: topItem.fullPath,
                deletedCount,
                failedCount: failed.length,
            })
        }
    }

    return {
        totalTop: items.length,
        deletedCount,
        failed,
        abortedCount,
        cancelled,
        aborted,
        fatalError,
    }
}

async function resolveSymlinkDirectoryPath (
    itemPath: string,
    backend: FileBackend,
    isActive: () => boolean,
    physicalParentDir?: string,
): Promise<string | undefined> {
    if (!isActive()) {
        return undefined
    }
    if (backend.resolvePath && backend.normalizePath) {
        try {
            const resolved = await backend.resolvePath(itemPath)
            if (!isActive()) {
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
        if (!isActive()) {
            return undefined
        }
        try {
            const linkTarget = await backend.readlink(current)
            if (!isActive()) {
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

async function resolveCanonicalAncestorPath (
    ancestor: string,
    backend: FileBackend,
    isActive: () => boolean,
    state: FolderTraversalState,
): Promise<string | null> {
    const cached = state.resolvedPaths.get(ancestor)
    if (cached !== undefined) {
        return cached
    }
    let resolvedAncestor: string | null = null
    try {
        const resolved = await backend.resolvePath!(ancestor)
        if (!isActive()) {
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

async function tryEnterFolderDirectory (
    item: SFTPFile,
    backend: FileBackend,
    isActive: () => boolean,
    state: FolderTraversalState,
    branch: FolderBranchContext,
): Promise<FolderBranchContext | null> {
    if (!isActive()) {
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
            const resolvedAncestor = await resolveCanonicalAncestorPath(ancestor, backend, isActive, state)
            if (!isActive()) {
                return null
            }
            if (resolvedAncestor) {
                nextAncestors.add(resolvedAncestor)
            }
        }
    }
    const resolvedTarget = await resolveSymlinkDirectoryPath(item.fullPath, backend, isActive, branch.physicalDir)
    if (!isActive()) {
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

function makeDirRemapKey (topIndex: number, originalRelativePath: string): string {
    return `${topIndex}:${originalRelativePath}`
}

function resolveRemappedChildPath (
    topIndex: number,
    parentRelativePath: string | null,
    baseName: string,
    dirRemap: Map<string, string>,
): string {
    if (parentRelativePath === null) {
        return baseName
    }
    const remappedParent = dirRemap.get(makeDirRemapKey(topIndex, parentRelativePath)) ?? parentRelativePath
    return `${remappedParent}/${baseName}`
}

interface BatchScanOutput {
    manifestDirs: BatchDownloadDirTask[]
    manifestFiles: BatchDownloadFileTask[]
    failed: BatchItemFailure[]
    totalBytes: number
    fatalAbortError?: string
}

async function scanBatchDownloadItems (
    items: readonly SFTPFile[],
    transfer: DirectoryDownload,
    backend: FileBackend,
    isActive: () => boolean,
): Promise<BatchScanOutput> {
    const manifestDirs: BatchDownloadDirTask[] = []
    const manifestFiles: BatchDownloadFileTask[] = []
    const failed: BatchItemFailure[] = []
    let totalBytes = 0
    let fatalAbortError: string | undefined = undefined

    const shouldKeepRunning = (): boolean => isActive() && !transfer.isCancelled() && !fatalAbortError

    const scanDirectory = async (
        folder: SFTPFile,
        dirTask: BatchDownloadDirTask,
        state: FolderTraversalState,
        branch: FolderBranchContext,
    ): Promise<void> => {
        if (!shouldKeepRunning()) {
            return
        }
        let entries: SFTPFile[] = []
        try {
            entries = await backend.readdir(folder.fullPath)
        } catch (error) {
            if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                fatalAbortError = extractErrorMessage(error)
                transfer.cancel()
                return
            }
            failed.push({
                path: folder.fullPath,
                name: dirTask.relativePath,
                message: extractErrorMessage(error),
            })
            return
        }
        if (entries.length === 0) {
            dirTask.isEmptyLeaf = true
            return
        }

        for (const entry of entries) {
            if (!shouldKeepRunning()) {
                return
            }
            const childRel = `${dirTask.relativePath}/${entry.name}`
            let target: SFTPFile = entry
            if (entry.isSymlink) {
                try {
                    target = await backend.stat(entry.fullPath)
                } catch (error) {
                    if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                        fatalAbortError = extractErrorMessage(error)
                        transfer.cancel()
                        return
                    }
                    failed.push({
                        path: entry.fullPath,
                        name: childRel,
                        message: extractErrorMessage(error),
                    })
                    continue
                }
            }
            if (!shouldKeepRunning()) {
                return
            }
            if (target.isDirectory) {
                const nextBranch = await tryEnterFolderDirectory(entry, backend, shouldKeepRunning, state, branch)
                if (!nextBranch) {
                    continue
                }
                const childDirTask: BatchDownloadDirTask = {
                    topIndex: dirTask.topIndex,
                    relativePath: childRel,
                    parentRelativePath: dirTask.relativePath,
                    baseName: entry.name,
                    remotePath: entry.fullPath,
                    isEmptyLeaf: false,
                }
                manifestDirs.push(childDirTask)
                await scanDirectory(entry, childDirTask, state, nextBranch)
            } else {
                const size = Number.isFinite(target.size) && target.size > 0 ? target.size : 0
                manifestFiles.push({
                    topIndex: dirTask.topIndex,
                    relativePath: childRel,
                    parentRelativePath: dirTask.relativePath,
                    baseName: entry.name,
                    remotePath: entry.fullPath,
                    mode: target.hasMode === false ? undefined : target.mode,
                    size,
                })
                totalBytes += size
                transfer.setTotalSize(totalBytes)
            }
        }
    }

    transfer.setStatus('Scanning...')
    for (let topIndex = 0; topIndex < items.length; topIndex++) {
        if (!shouldKeepRunning()) {
            break
        }
        const item = items[topIndex]
        let target: SFTPFile = item
        if (item.isSymlink) {
            try {
                target = await backend.stat(item.fullPath)
            } catch (error) {
                if (classifyBatchError(error, 'remote') === 'channel_fatal') {
                    fatalAbortError = extractErrorMessage(error)
                    transfer.cancel()
                    break
                }
                failed.push({
                    path: item.fullPath,
                    name: item.name,
                    message: extractErrorMessage(error),
                })
                continue
            }
        }
        if (!shouldKeepRunning()) {
            break
        }
        if (target.isDirectory) {
            const normalizedRoot = normalizeFilePanelPath(item.fullPath, false)
            const ancestors = new Set<string>([normalizedRoot])
            const resolvedPaths = new Map<string, string | null>()
            let physicalDir = normalizedRoot
            if (item.isSymlink) {
                const resolved = await resolveSymlinkDirectoryPath(item.fullPath, backend, shouldKeepRunning)
                if (resolved) {
                    ancestors.add(resolved)
                    resolvedPaths.set(normalizedRoot, resolved)
                    resolvedPaths.set(resolved, resolved)
                    physicalDir = resolved
                }
            }
            const topDirTask: BatchDownloadDirTask = {
                topIndex,
                relativePath: item.name,
                parentRelativePath: null,
                baseName: item.name,
                remotePath: item.fullPath,
                isEmptyLeaf: false,
            }
            manifestDirs.push(topDirTask)
            await scanDirectory(
                item,
                topDirTask,
                { resolvedPaths },
                { ancestors, physicalDir },
            )
        } else {
            const size = Number.isFinite(target.size) && target.size > 0 ? target.size : 0
            manifestFiles.push({
                topIndex,
                relativePath: item.name,
                parentRelativePath: null,
                baseName: item.name,
                remotePath: item.fullPath,
                mode: target.hasMode === false ? undefined : target.mode,
                size,
            })
            totalBytes += size
            transfer.setTotalSize(totalBytes)
        }
    }

    return { manifestDirs, manifestFiles, failed, totalBytes, fatalAbortError }
}

export async function runBatchDownload (
    items: readonly SFTPFile[],
    transfer: DirectoryDownload,
    backend: FileBackend,
    options: {
        isActive: () => boolean
        batchLabel: string
        preConfirmedLargeTransfer?: boolean
    },
): Promise<BatchDownloadResult> {
    let fatalAbortError: string | undefined = undefined
    const shouldKeepRunning = (): boolean => options.isActive() && !transfer.isCancelled() && !fatalAbortError

    try {
        const scanned = await scanBatchDownloadItems(items, transfer, backend, options.isActive)
        const { manifestDirs, manifestFiles, failed, totalBytes } = scanned
        fatalAbortError = scanned.fatalAbortError

        if (!shouldKeepRunning()) {
            transfer.cancel()
            return {
                totalFiles: manifestFiles.length,
                succeededCount: 0,
                dirCount: 0,
                failed,
                cancelled: !fatalAbortError,
                aborted: Boolean(fatalAbortError),
                fatalError: fatalAbortError,
            }
        }

        // Phase 2: Unified batch large-transfer pre-confirmation (e.g. Serial > 5 MiB) BEFORE creating any local dirs/files
        if (!options.preConfirmedLargeTransfer && backend.confirmLargeTransfer && manifestFiles.length > 0 && totalBytes > 0) {
            const confirmed = await backend.confirmLargeTransfer(
                'download',
                options.batchLabel,
                totalBytes,
                { itemCount: manifestFiles.length },
            )
            if (!confirmed || !shouldKeepRunning()) {
                transfer.cancel()
                return {
                    totalFiles: manifestFiles.length,
                    succeededCount: 0,
                    dirCount: 0,
                    failed,
                    cancelled: true,
                    aborted: false,
                }
            }
        }

        // Phase 3: Create destination directories at every nesting level with unique naming
        // so both top-level conflicts and case-colliding sibling subdirectories stay isolated.
        const dirRemap = new Map<string, string>()
        let createdDirCount = 0
        let succeededEmptyDirCount = 0
        for (const dirTask of manifestDirs) {
            if (!shouldKeepRunning()) {
                break
            }
            try {
                const candidateRel = resolveRemappedChildPath(
                    dirTask.topIndex,
                    dirTask.parentRelativePath,
                    dirTask.baseName,
                    dirRemap,
                )
                const actualRel = transfer.createUniqueDirectory
                    ? await transfer.createUniqueDirectory(candidateRel)
                    : (await transfer.createDirectory(candidateRel), candidateRel)
                dirRemap.set(makeDirRemapKey(dirTask.topIndex, dirTask.relativePath), actualRel)
                createdDirCount++
                if (dirTask.isEmptyLeaf) {
                    succeededEmptyDirCount++
                }
            } catch (error) {
                fatalAbortError = extractErrorMessage(error)
                transfer.cancel()
                break
            }
        }

        if (!shouldKeepRunning()) {
            transfer.cancel()
            return {
                totalFiles: manifestFiles.length,
                succeededCount: 0,
                dirCount: createdDirCount,
                failed,
                cancelled: !fatalAbortError,
                aborted: Boolean(fatalAbortError),
                fatalError: fatalAbortError,
            }
        }

        // Phase 4: Bounded-concurrency file download pool (Serial=1, ADB=2, SSH=4)
        const concurrency = resolveBatchDownloadConcurrency(backend)
        const totalFiles = manifestFiles.length
        let nextIndex = 0
        let processedCount = 0
        let succeededCount = 0

        const worker = async (): Promise<void> => {
            while (shouldKeepRunning()) {
                const index = nextIndex++
                if (index >= totalFiles) {
                    return
                }
                const task = manifestFiles[index]
                const targetRel = resolveRemappedChildPath(
                    task.topIndex,
                    task.parentRelativePath,
                    task.baseName,
                    dirRemap,
                )
                transfer.setStatus(`${Math.min(processedCount + 1, totalFiles)}/${totalFiles} · ${path.basename(targetRel)}`)

                let child: FileDownload | null = null
                try {
                    if (transfer.createUniqueFile) {
                        const created = await transfer.createUniqueFile(
                            targetRel,
                            task.mode,
                            task.size,
                            backend.atomicDownloads,
                            backend.preserveExistingMode,
                        )
                        child = created.transfer
                    } else {
                        child = await transfer.createFile(
                            targetRel,
                            task.mode,
                            task.size,
                            backend.atomicDownloads,
                            backend.preserveExistingMode,
                        )
                    }
                } catch (error) {
                    if (!shouldKeepRunning()) {
                        return
                    }
                    fatalAbortError = extractErrorMessage(error)
                    transfer.cancel()
                    return
                }

                if (!shouldKeepRunning()) {
                    child.cancel()
                    return
                }

                const beforeBytes = child.getCompletedBytes()
                try {
                    await backend.download(task.remotePath, child)
                    succeededCount++
                    processedCount++
                } catch (error) {
                    if (!child.isCancelled() && !child.isComplete()) {
                        child.cancel()
                    }
                    if (!shouldKeepRunning()) {
                        return
                    }
                    const errClass = classifyBatchError(error, 'remote')
                    if (errClass === 'channel_fatal' || errClass === 'local_fatal') {
                        fatalAbortError = extractErrorMessage(error)
                        transfer.cancel()
                        return
                    }
                    const written = Math.max(0, child.getCompletedBytes() - beforeBytes)
                    const unwritten = Math.max(0, task.size - written)
                    if (unwritten > 0) {
                        transfer.setTotalSize(Math.max(transfer.getCompletedBytes(), transfer.getTotalSize() - unwritten))
                    }
                    failed.push({
                        path: task.remotePath,
                        name: targetRel,
                        message: extractErrorMessage(error),
                    })
                    processedCount++
                }
            }
        }

        const workerCount = Math.min(concurrency, totalFiles)
        if (workerCount > 0) {
            await Promise.all(Array.from({ length: workerCount }, () => worker()))
        }

        if (!shouldKeepRunning()) {
            transfer.cancel()
            return {
                totalFiles,
                succeededCount,
                dirCount: createdDirCount,
                failed,
                cancelled: !fatalAbortError,
                aborted: Boolean(fatalAbortError),
                fatalError: fatalAbortError,
            }
        }

        const hasEffectiveSuccess = succeededCount > 0 || succeededEmptyDirCount > 0
        if (failed.length > 0 && !hasEffectiveSuccess) {
            transfer.setStatus(`Failed (${failed.length})`)
            transfer.cancel()
        } else if (failed.length > 0) {
            transfer.setStatus(`Completed with ${failed.length} failed (${succeededCount}/${totalFiles})`)
            transfer.setCompleted(true)
        } else {
            transfer.setStatus('')
            transfer.setCompleted(true)
        }

        return {
            totalFiles,
            succeededCount,
            dirCount: createdDirCount,
            failed,
            cancelled: false,
            aborted: false,
        }
    } finally {
        transfer.close()
    }
}

export function formatBatchDownloadSummary (result: BatchDownloadResult): { level: 'notice' | 'error' | null, message: string } {
    if (result.aborted) {
        return {
            level: 'error',
            message: `Batch download aborted (${result.succeededCount}/${result.totalFiles} completed): ${result.fatalError ?? 'connection lost'}`,
        }
    }
    if (result.cancelled) {
        return { level: null, message: '' }
    }
    if (result.failed.length > 0) {
        return {
            level: 'error',
            message: `Downloaded ${result.succeededCount} of ${result.totalFiles} files (${result.failed.length} failed): ${formatFailureList(result.failed)}`,
        }
    }
    return { level: null, message: '' }
}

export function formatBatchDeleteSummary (result: BatchDeleteResult): { level: 'notice' | 'error', message: string } {
    if (result.aborted) {
        return {
            level: 'error',
            message: `Delete aborted (${result.deletedCount} deleted, ${result.failed.length} failed, ${result.abortedCount} skipped): ${result.fatalError ?? 'connection lost'}`,
        }
    }
    if (result.cancelled) {
        return {
            level: 'notice',
            message: `Delete cancelled: deleted ${result.deletedCount} of ${result.totalTop} items (${result.abortedCount} skipped)`,
        }
    }
    if (result.failed.length > 0) {
        return {
            level: 'error',
            message: `Deleted ${result.deletedCount} of ${result.totalTop} items (${result.failed.length} failed): ${formatFailureList(result.failed)}`,
        }
    }
    return {
        level: 'notice',
        message: result.deletedCount === 1
            ? 'Deleted 1 item'
            : `Deleted ${result.deletedCount} items`,
    }
}
