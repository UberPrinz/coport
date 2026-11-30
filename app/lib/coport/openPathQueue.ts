import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'

export const MAX_BATCH_OPEN_DIRECTORIES = 5
export const OPEN_FILE_BATCH_MS = 40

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

export function resolveLocalDirectoryPaths ({
    paths, cwd = homedir(), allowFileParent, maxCount = MAX_BATCH_OPEN_DIRECTORIES,
}: ResolvePathsRequest, onFsError?: (path: string, errorCode?: string) => void): ResolvePathsResult {
    const unique = new Set<string>()
    const errors: ResolvePathError[] = []
    const limit = Number.isFinite(maxCount) ? Math.min(MAX_BATCH_OPEN_DIRECTORIES, Math.max(1, Math.floor(maxCount))) : MAX_BATCH_OPEN_DIRECTORIES
    const addError = (input: string, reason: ResolvePathError['reason']) => {
        errors.push({ input, reason, message: pathErrorMessages[reason] })
    }

    for (const input of paths) {
        if (input === '') {
            addError(input, 'empty')
            continue
        }

        let directory = resolve(cwd, input)
        if (input === '~' || input.startsWith('~/')) {
            directory = resolve(homedir(), '.' + input.slice(1))
        }
        try {
            const stat = statSync(directory)
            if (!stat.isDirectory()) {
                if (!allowFileParent || !stat.isFile()) {
                    addError(input, 'not_directory')
                    continue
                }
                directory = dirname(directory)
            }
            accessSync(directory, constants.R_OK | constants.X_OK)
            unique.add(directory)
        } catch (error) {
            const code = (error as { code?: string }).code
            onFsError?.(directory, code)
            switch (code) {
                case 'EACCES':
                case 'EPERM':
                    addError(input, 'permission_denied')
                    break
                case 'ENOTDIR':
                    addError(input, 'not_directory')
                    break
                default:
                    addError(input, 'not_found')
                    break
            }
        }
    }

    return {
        directories: [...unique].slice(0, limit),
        truncatedCount: Math.max(0, unique.size - limit),
        errors,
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
