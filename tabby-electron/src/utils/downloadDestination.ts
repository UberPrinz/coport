import * as path from 'path'
import * as fs from 'fs/promises'

const MAX_CONFLICT_ATTEMPTS = 10000
const HARDLINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP', 'EROFS'])

export interface ConflictResolutionOptions {
    caseInsensitive?: boolean
}

/**
 * Resolve `relativePath` against `basePath` and ensure the result stays inside `basePath`.
 */
export function resolveInsideBase (basePath: string, relativePath: string): string {
    const base = path.resolve(basePath)
    const target = path.resolve(base, relativePath)
    const rel = path.relative(base, target)
    if (rel !== '' && (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))) {
        throw new Error(`Refusing access outside the target directory: ${relativePath}`)
    }
    return target
}

export function formatConflictName (name: string, index: number, isDirectory: boolean): string {
    if (!Number.isInteger(index) || index < 1) {
        return name
    }
    if (isDirectory) {
        return `${name} (${index})`
    }
    const parsed = path.posix.parse(name)
    return `${parsed.name} (${index})${parsed.ext}`
}

function isCaseInsensitivePlatform (options?: ConflictResolutionOptions): boolean {
    if (typeof options?.caseInsensitive === 'boolean') {
        return options.caseInsensitive
    }
    return process.platform === 'darwin' || process.platform === 'win32'
}

export function normalizeReservationKey (fullPath: string, options?: ConflictResolutionOptions): string {
    const resolved = path.resolve(fullPath)
    return isCaseInsensitivePlatform(options) ? resolved.toLowerCase() : resolved
}

function normalizeRelativePosixPath (relativePath: string): string {
    const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!cleaned || cleaned === '.') {
        throw new Error(`Invalid relative destination path: ${relativePath}`)
    }
    return cleaned
}

function getErrnoCode (error: unknown): string | undefined {
    if (typeof error === 'object' && error !== null && 'code' in error) {
        const code = (error as { code?: unknown }).code
        return typeof code === 'string' ? code : undefined
    }
    return undefined
}

export async function createUniqueDirectory (
    basePath: string,
    relativePath: string,
    reserved?: Set<string>,
    options?: ConflictResolutionOptions,
): Promise<{ relativePath: string, fullPath: string }> {
    const cleanRel = normalizeRelativePosixPath(relativePath)
    resolveInsideBase(basePath, cleanRel)

    const parentRel = path.posix.dirname(cleanRel)
    const baseName = path.posix.basename(cleanRel)
    if (parentRel !== '.') {
        await fs.mkdir(resolveInsideBase(basePath, parentRel), { recursive: true })
    }

    for (let attempt = 0; attempt <= MAX_CONFLICT_ATTEMPTS; attempt++) {
        const candidateName = attempt === 0 ? baseName : formatConflictName(baseName, attempt, true)
        const candidateRel = parentRel === '.' ? candidateName : `${parentRel}/${candidateName}`
        const candidateFull = resolveInsideBase(basePath, candidateRel)
        const key = normalizeReservationKey(candidateFull, options)
        if (reserved?.has(key)) {
            continue
        }
        try {
            await fs.mkdir(candidateFull)
            reserved?.add(key)
            return { relativePath: candidateRel, fullPath: candidateFull }
        } catch (error) {
            if (getErrnoCode(error) === 'EEXIST') {
                reserved?.add(key)
                continue
            }
            throw error
        }
    }
    throw new Error(`Could not allocate unique directory name for ${relativePath}`)
}

export async function allocateUniqueFilePath (
    basePath: string,
    relativePath: string,
    reserved?: Set<string>,
    options?: ConflictResolutionOptions,
): Promise<{ relativePath: string, fullPath: string }> {
    const cleanRel = normalizeRelativePosixPath(relativePath)
    resolveInsideBase(basePath, cleanRel)

    const parentRel = path.posix.dirname(cleanRel)
    const baseName = path.posix.basename(cleanRel)

    for (let attempt = 0; attempt <= MAX_CONFLICT_ATTEMPTS; attempt++) {
        const candidateName = attempt === 0 ? baseName : formatConflictName(baseName, attempt, false)
        const candidateRel = parentRel === '.' ? candidateName : `${parentRel}/${candidateName}`
        const candidateFull = resolveInsideBase(basePath, candidateRel)
        const key = normalizeReservationKey(candidateFull, options)
        if (reserved?.has(key)) {
            continue
        }
        try {
            await fs.lstat(candidateFull)
            reserved?.add(key)
        } catch (error) {
            if (getErrnoCode(error) === 'ENOENT') {
                reserved?.add(key)
                return { relativePath: candidateRel, fullPath: candidateFull }
            }
            throw error
        }
    }
    throw new Error(`Could not allocate unique file name for ${relativePath}`)
}

export interface CommitFileOptions extends ConflictResolutionOptions {
    mode?: number
    linkFn?: (existingPath: string, newPath: string) => Promise<void>
    openFn?: (targetPath: string, flags: string, mode?: number) => Promise<fs.FileHandle>
    isAborted?: () => boolean
    onCommittingChange?: (committing: boolean) => void
    copyChunkSize?: number
}

async function copyFileToExclusiveHandle (
    sourcePath: string,
    destHandle: fs.FileHandle,
    isAborted?: () => boolean,
    chunkSize = 256 * 1024,
): Promise<void> {
    const srcHandle = await fs.open(sourcePath, 'r')
    try {
        const buffer = Buffer.allocUnsafe(chunkSize)
        while (true) {
            if (isAborted?.()) {
                throw new Error('Download cancelled')
            }
            const { bytesRead } = await srcHandle.read(buffer, 0, buffer.length, null)
            if (bytesRead <= 0) {
                break
            }
            let offset = 0
            while (offset < bytesRead) {
                if (isAborted?.()) {
                    throw new Error('Download cancelled')
                }
                const { bytesWritten } = await destHandle.write(buffer, offset, bytesRead - offset, null)
                if (bytesWritten <= 0) {
                    throw new Error('Failed to write exclusive destination file')
                }
                offset += bytesWritten
            }
        }
        if (isAborted?.()) {
            throw new Error('Download cancelled')
        }
    } finally {
        await srcHandle.close().catch(() => null)
    }
}

export async function commitFileWithoutOverwrite (
    tempPath: string,
    preferredFullPath: string,
    reserved?: Set<string>,
    options?: CommitFileOptions,
): Promise<string> {
    const dir = path.dirname(preferredFullPath)
    const baseName = path.basename(preferredFullPath)
    const linkFn = options?.linkFn ?? ((src: string, dst: string) => fs.link(src, dst))
    const openFn = options?.openFn ?? ((dst: string, flags: string, mode?: number) => fs.open(dst, flags, mode))
    let fallbackToExclusiveCopy = false

    for (let attempt = 0; attempt <= MAX_CONFLICT_ATTEMPTS; attempt++) {
        if (options?.isAborted?.()) {
            throw new Error('Download cancelled')
        }
        const candidateName = attempt === 0 ? baseName : formatConflictName(baseName, attempt, false)
        const candidateFull = path.join(dir, candidateName)
        const key = normalizeReservationKey(candidateFull, options)
        if (attempt > 0 && reserved?.has(key)) {
            continue
        }

        if (!fallbackToExclusiveCopy) {
            options?.onCommittingChange?.(true)
            try {
                await linkFn(tempPath, candidateFull)
                reserved?.add(key)
                await fs.unlink(tempPath).catch(() => null)
                return candidateFull
            } catch (error) {
                options?.onCommittingChange?.(false)
                const code = getErrnoCode(error)
                if (code === 'EEXIST') {
                    reserved?.add(key)
                    continue
                }
                if (code && HARDLINK_FALLBACK_CODES.has(code)) {
                    fallbackToExclusiveCopy = true
                } else {
                    throw error
                }
            }
        }

        if (options?.isAborted?.()) {
            throw new Error('Download cancelled')
        }

        // Atomic O_CREAT|O_EXCL fallback for filesystems without hard link support (e.g. FAT32/exFAT):
        // never calls rename(2), remains cancellable throughout copy, and cleans up incomplete target on abort/error.
        let destHandle: fs.FileHandle | null = null
        try {
            destHandle = await openFn(candidateFull, 'wx', options?.mode ?? 0o666)
        } catch (openError) {
            if (getErrnoCode(openError) === 'EEXIST') {
                reserved?.add(key)
                continue
            }
            throw openError
        }
        try {
            await copyFileToExclusiveHandle(tempPath, destHandle, options?.isAborted, options?.copyChunkSize)
            await destHandle.close()
            destHandle = null
            if (options?.isAborted?.()) {
                throw new Error('Download cancelled')
            }
            if (options?.mode !== undefined) {
                await fs.chmod(candidateFull, options.mode).catch(() => null)
            }
            options?.onCommittingChange?.(true)
            reserved?.add(key)
            await fs.unlink(tempPath).catch(() => null)
            return candidateFull
        } catch (copyError) {
            options?.onCommittingChange?.(false)
            if (destHandle) {
                await destHandle.close().catch(() => null)
            }
            await fs.unlink(candidateFull).catch(() => null)
            throw copyError
        }
    }

    throw new Error(`Could not commit downloaded file without overwriting: ${preferredFullPath}`)
}

export interface StagedTemporaryRecord {
    id?: string
    path: string
}

export interface CancellableStagedOpenOps<THandle extends { close: () => Promise<unknown> }> {
    atomic: boolean
    filePath: string
    openFlag: string
    mode: number
    isAborted: () => boolean
    reserveTemporary: () => Promise<StagedTemporaryRecord>
    releaseTemporary: (temp: StagedTemporaryRecord) => Promise<void>
    openHandle: (targetPath: string, flags: string, mode?: number) => Promise<THandle>
    onTemporaryAcquired?: (temp: StagedTemporaryRecord | undefined) => void
    onHandleAcquired?: (handle: THandle | undefined) => void
}

/**
 * Acquire staged download temporary reservation and file handle safely against concurrent cancel/close.
 * If cancellation arrives while either async step is in flight, the late-delivered resource is always
 * closed and released before rejecting with "Download cancelled".
 */
export async function openStagedFileResources<THandle extends { close: () => Promise<unknown> }> (
    ops: CancellableStagedOpenOps<THandle>,
): Promise<{ temporary?: StagedTemporaryRecord, handle: THandle }> {
    let temporary: StagedTemporaryRecord | undefined = undefined
    let handle: THandle | undefined = undefined
    try {
        if (ops.isAborted()) {
            throw new Error('Download cancelled')
        }
        if (ops.atomic) {
            temporary = await ops.reserveTemporary()
            if (ops.isAborted()) {
                throw new Error('Download cancelled')
            }
            ops.onTemporaryAcquired?.(temporary)
            handle = await ops.openHandle(temporary.path, 'r+')
        } else {
            handle = await ops.openHandle(ops.filePath, ops.openFlag, ops.mode)
        }
        if (ops.isAborted()) {
            throw new Error('Download cancelled')
        }
        ops.onHandleAcquired?.(handle)
        return { temporary, handle }
    } catch (error) {
        if (handle) {
            ops.onHandleAcquired?.(undefined)
            await handle.close().catch(() => null)
        }
        if (temporary) {
            ops.onTemporaryAcquired?.(undefined)
            await ops.releaseTemporary(temporary).catch(() => null)
        }
        throw error
    }
}
