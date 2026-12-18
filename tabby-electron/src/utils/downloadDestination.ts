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

export async function commitFileWithoutOverwrite (
    tempPath: string,
    preferredFullPath: string,
    reserved?: Set<string>,
    options?: ConflictResolutionOptions,
): Promise<string> {
    const dir = path.dirname(preferredFullPath)
    const baseName = path.basename(preferredFullPath)
    let fallbackToRename = false

    for (let attempt = 0; attempt <= MAX_CONFLICT_ATTEMPTS; attempt++) {
        const candidateName = attempt === 0 ? baseName : formatConflictName(baseName, attempt, false)
        const candidateFull = path.join(dir, candidateName)
        const key = normalizeReservationKey(candidateFull, options)
        if (attempt > 0 && reserved?.has(key)) {
            continue
        }

        if (!fallbackToRename) {
            try {
                await fs.link(tempPath, candidateFull)
                reserved?.add(key)
                await fs.unlink(tempPath).catch(() => null)
                return candidateFull
            } catch (error) {
                const code = getErrnoCode(error)
                if (code === 'EEXIST') {
                    reserved?.add(key)
                    continue
                }
                if (code && HARDLINK_FALLBACK_CODES.has(code)) {
                    fallbackToRename = true
                } else {
                    throw error
                }
            }
        }

        // Fallback for filesystems without hard link support (e.g. FAT32/exFAT):
        // check lstat right before rename so existing files are not clobbered.
        try {
            await fs.lstat(candidateFull)
            reserved?.add(key)
            continue
        } catch (statError) {
            if (getErrnoCode(statError) !== 'ENOENT') {
                throw statError
            }
        }
        await fs.rename(tempPath, candidateFull)
        reserved?.add(key)
        return candidateFull
    }

    throw new Error(`Could not commit downloaded file without overwriting: ${preferredFullPath}`)
}
