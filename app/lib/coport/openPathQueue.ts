import { constants, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve, sep } from 'node:path'

export const MAX_BATCH_OPEN_DIRECTORIES = 5
export const OPEN_FILE_BATCH_MS = 40

interface OpenWindow {
    readonly isClosing: boolean
    isDestroyed: () => boolean
    waitForReadyOrClosing: () => Promise<unknown>
}

export function acceptsExternalOpen (window: OpenWindow): boolean {
    return !window.isClosing && !window.isDestroyed()
}

export async function deliverToOpenWindow<W extends OpenWindow, T> (
    select: () => W,
    deliver: (window: W) => T | undefined | Promise<T | undefined>,
): Promise<T> {
    while (true) {
        const window = select()
        await window.waitForReadyOrClosing()
        if (acceptsExternalOpen(window)) {
            try {
                const result = await deliver(window)
                if (result !== undefined) {
                    return result
                }
            } catch (error) {
                if (acceptsExternalOpen(window)) {
                    throw error
                }
            }
        }
    }
}

interface ResolvePathsRequest {
    paths: string[]
    cwd?: string
    allowFileParent: boolean
    maxCount?: number
}

interface ResolvePathError {
    input: string
    reason: 'empty' | 'not_found' | 'not_directory' | 'permission_denied'
    message: string
}

interface ResolvePathsResult {
    directories: string[]
    truncatedCount: number
    errors: ResolvePathError[]
}

const pathErrorMessages: Record<ResolvePathError['reason'], string> = {
    empty: 'No path was provided',
    not_found: 'Path does not exist',
    not_directory: 'Path is not a directory',
    permission_denied: 'Directory is not accessible',
}

export async function resolveLocalDirectoryPaths ({
    paths, cwd = homedir(), allowFileParent, maxCount = MAX_BATCH_OPEN_DIRECTORIES,
}: ResolvePathsRequest, onFsError?: (path: string, errorCode?: string) => void): Promise<ResolvePathsResult> {
    const limit = Number.isFinite(maxCount) ? Math.min(MAX_BATCH_OPEN_DIRECTORIES, Math.max(1, Math.floor(maxCount))) : MAX_BATCH_OPEN_DIRECTORIES
    const inputs = [...new Set(paths)]
    const results: (string | ResolvePathError)[] = new Array(inputs.length)
    const resolveInput = async (input: string): Promise<string | ResolvePathError> => {
        const error = (reason: ResolvePathError['reason']): ResolvePathError => ({ input, reason, message: pathErrorMessages[reason] })
        if (input === '') {
            return error('empty')
        }

        const expanded = input === '~' || input.startsWith('~/') ? homedir() + input.slice(1) : input
        const base = isAbsolute(cwd) ? cwd : process.cwd() + sep + cwd
        const raw = isAbsolute(expanded) ? expanded : base + sep + expanded
        // A symlink can change what the following '..' means. Let the filesystem traverse it.
        const hasParent = (sep === '\\' ? raw.split(/[\\/]/) : raw.split('/')).includes('..')
        let directory = hasParent ? raw : resolve(cwd, expanded)
        try {
            const stat = await fs.stat(directory)
            if (!stat.isDirectory() && (!allowFileParent || !stat.isFile())) {
                return error('not_directory')
            }
            if (hasParent) {
                directory = await fs.realpath(directory)
            }
            if (stat.isFile()) {
                directory = dirname(directory)
            }
            await fs.access(directory, constants.R_OK | constants.X_OK)
            return directory
        } catch (failure) {
            const code = (failure as { code?: string }).code
            onFsError?.(directory, code)
            switch (code) {
                case 'EACCES':
                case 'EPERM':
                    return error('permission_denied')
                case 'ENOTDIR':
                    return error('not_directory')
                default:
                    return error('not_found')
            }
        }
    }
    let next = 0
    await Promise.all(Array.from({ length: Math.min(8, inputs.length) }, async () => {
        while (next < inputs.length) {
            const index = next++
            results[index] = await resolveInput(inputs[index])
        }
    }))

    const directories = [...new Set(results.filter((result): result is string => typeof result === 'string'))]
    return {
        directories: directories.slice(0, limit),
        truncatedCount: Math.max(0, directories.length - limit),
        errors: results.filter((result): result is ResolvePathError => typeof result !== 'string'),
    }
}

export function createOpenFileBatcher (deliver: (paths: string[]) => void): {
    enqueue: (path: string) => void
    whenIdle: () => Promise<void>
} {
    let paths: string[] = []
    let pending: Promise<void> | undefined = undefined

    return {
        enqueue (path) {
            paths.push(path)
            if (!pending) {
                pending = new Promise(done => {
                    setTimeout(() => {
                        const batch = paths
                        paths = []
                        pending = undefined
                        try {
                            deliver(batch)
                        } finally {
                            done()
                        }
                    }, OPEN_FILE_BATCH_MS)
                })
            }
        },
        whenIdle: () => pending ?? Promise.resolve(),
    }
}

export function createOpenDirectoryArgv (paths: string[]): string[] {
    return ['Coport', 'open', ...paths]
}

export function createPendingOpenPaths (): {
    append: (batch: string[]) => void
    take: (hasExplicitCommand: boolean) => { initialPaths: string[], followUpPaths: string[] }
} {
    let paths: string[] = []
    return {
        append (batch) {
            paths = paths.concat(batch)
        },
        take (hasExplicitCommand) {
            const saved = paths
            paths = []
            return hasExplicitCommand ? { initialPaths: [], followUpPaths: saved } : { initialPaths: saved, followUpPaths: [] }
        },
    }
}
