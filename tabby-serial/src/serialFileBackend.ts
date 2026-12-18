import { posix } from 'path'
import type { Observable } from 'rxjs'
import type { FileDownload, FileUpload, MessageBoxOptions, MessageBoxResult } from 'tabby-core'
import type { FileBackend, SFTPFile } from 'tabby-ssh'

export const SERIAL_LARGE_TRANSFER_THRESHOLD = 5 * 1024 * 1024

const UPLOAD_IPC_CHUNK_SIZE = 64 * 1024
const DEFAULT_CANCEL_POLL_INTERVAL_MS = 50
const DEFAULT_BAUDRATE = 115200
const DEFAULT_BITS_PER_BYTE = 10

export type SerialTransferDirection = 'upload' | 'download'
export type SerialFileInvoker = (channel: string, args?: object) => Promise<unknown>

export interface SerialFileCapabilities {
    list: string
    down: string
    up: string
    chunkHash: string
    fileHash: string
    missing: string[]
}

export interface SerialFileOpenResult {
    capabilities: SerialFileCapabilities
    baudrate: number
    bitsPerByte: number
}

export interface SerialFileErrorPayload {
    code?: string
    message?: string
    reason?: string
    retryable?: boolean
    details?: Record<string, unknown>
}

export interface SerialRequestError extends Error {
    code?: string
    reason?: string
    retryable?: boolean
    details?: Record<string, unknown>
}

interface SerialFileEntry extends Omit<SFTPFile, 'modified'> {
    modified: number
}

interface SerialIpcReply<T> {
    ok: boolean
    result?: T
    error?: SerialFileErrorPayload
}

export interface SerialFileBackendOptions {
    generation: string
    closed$?: Observable<void>
    baudrate?: number
    getBaudrate?: () => number
    bitsPerByte?: number
    showMessageBox?: (options: MessageBoxOptions) => Promise<MessageBoxResult>
    invoke?: SerialFileInvoker
    cancelPollIntervalMs?: number
}

export function estimateSerialTransferSeconds (
    direction: SerialTransferDirection,
    size: number,
    baudrate: number,
    bitsPerByte = DEFAULT_BITS_PER_BYTE,
): number {
    if (!Number.isFinite(size) || size <= 0) {
        return 0
    }
    const effectiveBaud = Number.isFinite(baudrate) && baudrate > 0 ? baudrate : DEFAULT_BAUDRATE
    const effectiveBitsPerByte = Number.isFinite(bitsPerByte) && bitsPerByte > 0 ? bitsPerByte : DEFAULT_BITS_PER_BYTE
    const wireMultiplier = direction === 'upload' ? 1.01 : 1.49
    const efficiency = direction === 'upload' ? 0.80 : 0.85
    const effectiveBytesPerSecond = (effectiveBaud / effectiveBitsPerByte) * efficiency
    return (size * wireMultiplier) / effectiveBytesPerSecond
}

export function formatSerialTransferEta (seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return '0s'
    }
    if (seconds < 1) {
        return '< 1s'
    }
    const totalSeconds = Math.round(seconds)
    if (totalSeconds < 60) {
        return `${totalSeconds}s`
    }
    if (totalSeconds < 3600) {
        const minutes = Math.floor(totalSeconds / 60)
        const remainingSeconds = totalSeconds % 60
        return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`
    }
    const hours = Math.floor(totalSeconds / 3600)
    const remainingMinutes = Math.floor((totalSeconds % 3600) / 60)
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`
}

export function formatSerialTransferSize (bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return '0 B'
    }
    const gib = 1024 * 1024 * 1024
    const mib = 1024 * 1024
    const kib = 1024
    if (bytes >= gib) {
        return `${(bytes / gib).toFixed(2)} GiB`
    }
    if (bytes >= mib) {
        return `${(bytes / mib).toFixed(2)} MiB`
    }
    if (bytes >= kib) {
        return `${(bytes / kib).toFixed(1)} KiB`
    }
    return `${Math.round(bytes)} B`
}

function formatSerialErrorMessage (payload?: SerialFileErrorPayload): string {
    const code = payload?.code
    const reason = payload?.reason
    const rawMessage = typeof payload?.message === 'string' && payload.message.trim() ? payload.message.trim() : undefined

    switch (code) {
        case 'channel_lost':
            return 'Serial connection closed'
        case 'busy':
            switch (reason) {
                case 'ai_executing':
                    return 'Serial shell is busy (AI command in progress)'
                case 'user_input_pending':
                    return 'Serial shell is busy (pending terminal input)'
                case 'line_busy':
                    return 'Serial shell is busy (serial line is occupied)'
                default:
                    return 'Serial shell is busy'
            }
        case 'not_ready':
            switch (reason) {
                case 'not_at_prompt':
                    return 'Serial shell is not ready (no shell prompt detected)'
                case 'fullscreen':
                    return 'Serial shell is not ready (fullscreen program is active)'
                case 'not_logged_in':
                    return 'Serial shell is not ready (login required)'
                case 'bootstrap_failed':
                    return 'Serial shell is not ready (helper initialization failed)'
                default:
                    return 'Serial shell is not ready'
            }
        case 'unreadable_directory':
            return rawMessage && rawMessage !== 'unreadable_directory'
                ? rawMessage
                : 'Unable to read directory'
        case 'timeout':
            return 'Serial file operation timed out'
        case 'missing_tool': {
            const rawTools = payload?.details?.tools
            const tools = Array.isArray(rawTools)
                ? rawTools.filter((tool): tool is string => typeof tool === 'string' && tool.length > 0)
                : []
            return tools.length > 0
                ? `Required board tools are missing: ${tools.join(', ')}`
                : 'Required board tools are missing'
        }
        case 'transfer_failed':
            switch (reason) {
                case 'chunk_retry_exhausted':
                    return 'Serial transfer failed: chunk verification failed after retries'
                case 'stalled':
                    return 'Serial transfer failed: no protocol progress for 30s'
                case 'verify_mismatch':
                    return 'Serial transfer failed: file verification mismatch'
                case 'source_changed':
                    return 'Serial transfer failed: source file changed during transfer'
                default:
                    return 'Serial transfer failed'
            }
        case 'cancelled':
            return 'Serial transfer cancelled'
        case 'remote_error':
            switch (reason) {
                case 'not_found':
                    return 'No such file or directory'
                case 'permission_denied':
                    return 'Permission denied'
                case 'exists':
                    return 'File or directory already exists'
                case 'is_directory':
                    return 'Target is a directory'
                case 'not_empty':
                    return 'Directory is not empty'
                case 'no_space':
                    return 'No space left on device'
                case 'read_only':
                    return 'Read-only file system'
                default:
                    return rawMessage && rawMessage !== 'failed' ? rawMessage : 'Remote serial file operation failed'
            }
        case 'invalid_argument':
            return rawMessage && rawMessage !== 'invalid_argument' ? rawMessage : 'Invalid serial file argument'
        default:
            return rawMessage ?? code ?? 'Serial file operation failed'
    }
}

export function createSerialRequestError (payload?: SerialFileErrorPayload): SerialRequestError {
    const error: SerialRequestError = new Error(formatSerialErrorMessage(payload))
    if (typeof payload?.code === 'string') {
        error.code = payload.code
    }
    if (typeof payload?.reason === 'string') {
        error.reason = payload.reason
    } else if (payload?.code === 'unreadable_directory') {
        error.reason = 'unreadable_directory'
    }
    if (typeof payload?.retryable === 'boolean') {
        error.retryable = payload.retryable
    }
    if (payload?.details !== undefined) {
        error.details = payload.details
    }
    return error
}

function defaultSerialInvoke (channel: string, args?: object): Promise<unknown> {
    let electronModule: unknown = undefined
    if (typeof window !== 'undefined') {
        const win = window as unknown as { require?: (id: string) => unknown }
        electronModule = win.require?.('electron')
    }
    if (!electronModule && typeof require === 'function') {
        electronModule = require('electron')
    }
    const ipc = (electronModule as { ipcRenderer?: { invoke?: SerialFileInvoker } } | undefined)?.ipcRenderer
    if (!ipc?.invoke) {
        return Promise.reject(new Error('Electron ipcRenderer is not available'))
    }
    return ipc.invoke(channel, args)
}

export async function serialFileRequest<T> (
    op: string,
    args?: object,
    invoke: SerialFileInvoker = defaultSerialInvoke,
): Promise<T> {
    const reply = await invoke(`coport-serial-fs:${op}`, args) as SerialIpcReply<T> | undefined
    if (!reply || !reply.ok) {
        throw createSerialRequestError(reply?.error)
    }
    return reply.result as T
}

export function openSerialFileSession (
    generation: string,
    probe: boolean,
    invoke?: SerialFileInvoker,
): Promise<SerialFileOpenResult> {
    return serialFileRequest<SerialFileOpenResult>('open', { generation, probe }, invoke)
}

function normalizeTransferSize (size: number): number {
    return Number.isSafeInteger(size) && size >= 0 ? size : 0
}

export class SerialFileBackend implements FileBackend {
    readonly atomicDownloads = true
    readonly preserveExistingMode = false
    readonly sequentialFolderDownload = true
    readonly closedMessage = 'Serial connection closed'
    readonly closed$?: Observable<void>
    readonly normalizePath = (value: string): string => posix.normalize(value)
    readonly isDirectoryUnavailable = (error: unknown): boolean =>
        typeof error === 'object' && error !== null && (error as { reason?: unknown }).reason === 'unreadable_directory'

    private generation: string
    private fallbackBaudrate: number
    private getBaudrate?: () => number
    private bitsPerByte: number
    private showMessageBox?: (options: MessageBoxOptions) => Promise<MessageBoxResult>
    private invoke: SerialFileInvoker
    private cancelPollIntervalMs: number
    private uploads = Promise.resolve()

    constructor (options: SerialFileBackendOptions) {
        this.generation = options.generation
        this.closed$ = options.closed$
        this.fallbackBaudrate = options.baudrate ?? DEFAULT_BAUDRATE
        this.getBaudrate = options.getBaudrate
        this.bitsPerByte = options.bitsPerByte ?? DEFAULT_BITS_PER_BYTE
        this.showMessageBox = options.showMessageBox
        this.invoke = options.invoke ?? defaultSerialInvoke
        this.cancelPollIntervalMs = options.cancelPollIntervalMs ?? DEFAULT_CANCEL_POLL_INTERVAL_MS
    }

    private resolveBaudrate (): number {
        const dynamicRate = this.getBaudrate?.()
        if (typeof dynamicRate === 'number' && Number.isFinite(dynamicRate) && dynamicRate > 0) {
            return dynamicRate
        }
        return Number.isFinite(this.fallbackBaudrate) && this.fallbackBaudrate > 0
            ? this.fallbackBaudrate
            : DEFAULT_BAUDRATE
    }

    private request<T> (op: string, args: object): Promise<T> {
        return serialFileRequest<T>(op, { generation: this.generation, ...args }, this.invoke)
    }

    private handleRequest<T> (op: string, args: object): Promise<T> {
        return serialFileRequest<T>(op, args, this.invoke)
    }

    async confirmLargeTransfer (
        direction: SerialTransferDirection,
        name: string,
        size: number,
        options?: { itemCount?: number },
    ): Promise<boolean> {
        if (!Number.isFinite(size) || size <= SERIAL_LARGE_TRANSFER_THRESHOLD) {
            return true
        }
        if (!this.showMessageBox) {
            return true
        }
        const baudrate = this.resolveBaudrate()
        const seconds = estimateSerialTransferSeconds(direction, size, baudrate, this.bitsPerByte)
        const eta = formatSerialTransferEta(seconds)
        const sizeText = formatSerialTransferSize(size)
        const action = direction === 'upload' ? 'Upload' : 'Download'
        const detail = direction === 'download'
            ? `Current baud rate: ${baudrate} bps. Estimated time: ~${eta} (compressible content may transfer faster).`
            : `Current baud rate: ${baudrate} bps. Estimated time: ~${eta}.`
        const itemCount = options?.itemCount
        const message = typeof itemCount === 'number' && itemCount > 1
            ? `${action} ${itemCount} items (${sizeText}) over serial?`
            : `${action} large file "${name}" (${sizeText}) over serial?`
        const result = await this.showMessageBox({
            type: 'warning',
            message,
            detail,
            buttons: ['Continue', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
        })
        return result.response === 0
    }

    async resolvePath (targetPath: string): Promise<string> {
        const resolved = await this.request<string | null>('realpath', { path: targetPath })
        return resolved ?? this.normalizePath(targetPath)
    }

    async readdir (targetPath: string): Promise<SFTPFile[]> {
        const entries = await this.request<SerialFileEntry[]>('list', { path: targetPath })
        return entries.map(entry => ({ ...entry, modified: new Date(entry.modified * 1000) }))
    }

    async stat (targetPath: string): Promise<SFTPFile> {
        const entry = await this.request<SerialFileEntry>('stat', { path: targetPath })
        return { ...entry, modified: new Date(entry.modified * 1000) }
    }

    async readlink (targetPath: string): Promise<string> {
        const target = await this.request<string | null>('readlink', { path: targetPath })
        return target ?? ''
    }

    async mkdir (targetPath: string): Promise<void> {
        await this.request('mkdir', { path: targetPath })
    }

    async rmdir (targetPath: string): Promise<void> {
        await this.request('rmdir', { path: targetPath })
    }

    async unlink (targetPath: string): Promise<void> {
        await this.request('unlink', { path: targetPath })
    }

    upload (targetPath: string, transfer: FileUpload): Promise<void> {
        transfer.setPendingCommit(true)
        const queued = this.uploads.then(() => this.uploadFile(targetPath, transfer))
        this.uploads = queued.catch(() => undefined)
        return queued.finally(() => transfer.setPendingCommit(false))
    }

    private async uploadFile (targetPath: string, transfer: FileUpload): Promise<void> {
        let id: string | undefined = undefined
        let monitor: ReturnType<typeof setInterval> | undefined = undefined
        let finished = false
        let closing: Promise<void> | undefined = undefined
        const stopMonitor = (): void => {
            if (monitor) {
                clearInterval(monitor)
                monitor = undefined
            }
        }
        const closeHandle = (): Promise<void> => {
            if (!id) {
                return Promise.resolve()
            }
            closing ??= this.handleRequest('close', { id }).then(() => undefined, () => undefined)
            return closing
        }
        const optionalTransfer = transfer as {
            setCommitting?: (committing: boolean) => void
            consumeCancelRequestedDuringCommit?: () => boolean
            markCommitted?: () => void
            setCompleted?: (completed: boolean) => void
        }

        try {
            if (transfer.isCancelled()) {
                throw new Error('Upload cancelled')
            }
            const started = await this.request<{ id: string }>('push', {
                path: targetPath,
                size: normalizeTransferSize(transfer.getSize()),
            })
            id = started.id
            if (transfer.isCancelled()) {
                await closeHandle()
                throw new Error('Upload cancelled')
            }
            monitor = setInterval(() => {
                if (transfer.isCancelled()) {
                    stopMonitor()
                    void closeHandle()
                }
            }, this.cancelPollIntervalMs)

            while (!transfer.isCancelled()) {
                const data = await transfer.read()
                if (transfer.isCancelled()) {
                    break
                }
                if (!data.length) {
                    await this.handleRequest('verify', { id })
                    if (transfer.isCancelled()) {
                        throw new Error('Upload cancelled')
                    }
                    stopMonitor()
                    optionalTransfer.setCommitting?.(true)
                    await this.handleRequest('finish', { id })
                    finished = true
                    optionalTransfer.markCommitted?.()
                    transfer.setPendingCommit(false)
                    optionalTransfer.setCompleted?.(true)
                    transfer.close()
                    return
                }
                for (let offset = 0; offset < data.length; offset += UPLOAD_IPC_CHUNK_SIZE) {
                    if (transfer.isCancelled()) {
                        throw new Error('Upload cancelled')
                    }
                    await this.handleRequest('write', {
                        id,
                        bytes: data.subarray(offset, offset + UPLOAD_IPC_CHUNK_SIZE),
                    })
                }
            }
            throw new Error('Upload cancelled')
        } catch (error) {
            optionalTransfer.setCommitting?.(false)
            const cancelRequested = optionalTransfer.consumeCancelRequestedDuringCommit?.()
            transfer.setStatus(cancelRequested ? 'Upload cancelled' : error instanceof Error ? error.message : String(error))
            transfer.cancel()
            throw error
        } finally {
            stopMonitor()
            if (!finished) {
                await closeHandle()
            }
        }
    }

    async download (targetPath: string, transfer: FileDownload): Promise<void> {
        let id: string | undefined = undefined
        let monitor: ReturnType<typeof setInterval> | undefined = undefined
        let closing: Promise<void> | undefined = undefined
        const closeHandle = (): Promise<void> => {
            if (!id) {
                return Promise.resolve()
            }
            closing ??= this.handleRequest('close', { id }).then(() => undefined, () => undefined)
            return closing
        }

        try {
            if (transfer.isCancelled()) {
                throw new Error('Download cancelled')
            }
            const started = await this.request<{ id: string, size: number | null }>('pull', {
                path: targetPath,
                size: normalizeTransferSize(transfer.getSize()),
            })
            id = started.id
            if (transfer.isCancelled()) {
                await closeHandle()
                throw new Error('Download cancelled')
            }
            monitor = setInterval(() => {
                if (transfer.isCancelled()) {
                    clearInterval(monitor)
                    void closeHandle()
                }
            }, this.cancelPollIntervalMs)

            while (!transfer.isCancelled()) {
                const data = await this.handleRequest<Uint8Array>('read', { id })
                if (transfer.isCancelled()) {
                    break
                }
                if (!data.length) {
                    await transfer.completeDownload()
                    return
                }
                await transfer.write(data)
            }
            throw new Error('Download cancelled')
        } catch (error) {
            transfer.setStatus(error instanceof Error ? error.message : String(error))
            transfer.cancel()
            throw error
        } finally {
            if (monitor) {
                clearInterval(monitor)
            }
            await closeHandle()
        }
    }
}
