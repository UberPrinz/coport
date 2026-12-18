import assert from 'node:assert/strict'
import * as nodeModule from 'node:module'
import { describe, it } from 'node:test'
import { Subject } from 'rxjs'
import { DirectoryDownload, DirectoryUpload, FileDownload, FileUpload } from '../../tabby-core/src/api/platform.ts'
import type { MessageBoxOptions, MessageBoxResult } from '../../tabby-core/src/api/platform.ts'
import type { SFTPFile } from '../../tabby-ssh/src/session/sftp.ts'
import {
    cancelPendingFileUpload,
    isSFTPChannelClosedError,
    isTransientConnectionError,
} from '../../tabby-ssh/src/utils/filePanelFallback.ts'
import {
    SERIAL_LARGE_TRANSFER_THRESHOLD,
    SerialFileBackend,
    createSerialRequestError,
    estimateSerialTransferSeconds,
    formatSerialTransferEta,
    openSerialFileSession,
} from '../src/serialFileBackend.ts'
import type { SerialFileInvoker } from '../src/serialFileBackend.ts'

const platformModuleUrl = new URL('../../tabby-core/src/api/platform.ts', import.meta.url).href
const coportLinksModuleUrl = new URL('../../tabby-core/src/coportLinks.ts', import.meta.url).href
const contextMenuModuleUrl = new URL('../../tabby-ssh/src/api/contextMenu.ts', import.meta.url).href

nodeModule.registerHooks({
    resolve (specifier, context, nextResolve) {
        if (specifier === 'tabby-core') {
            return { url: 'sftp-panel-test-stub:tabby-core', shortCircuit: true }
        }
        if (specifier === '@angular/core') {
            return { url: 'sftp-panel-test-stub:angular-core', shortCircuit: true }
        }
        if (specifier === '@ng-bootstrap/ng-bootstrap') {
            return { url: 'sftp-panel-test-stub:ng-bootstrap', shortCircuit: true }
        }
        if (specifier === '../api' && context.parentURL?.endsWith('/tabby-ssh/src/components/sftpPanel.component.ts')) {
            return { url: contextMenuModuleUrl, shortCircuit: true }
        }
        return nextResolve(specifier, context)
    },
    load (url, context, nextLoad) {
        if (url === 'sftp-panel-test-stub:tabby-core') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    export { FileTransfer, FileDownload, DirectoryDownload, FileUpload, DirectoryUpload, PlatformService } from ${JSON.stringify(platformModuleUrl)}
                    export { COPORT_LINKS } from ${JSON.stringify(coportLinksModuleUrl)}
                    export class BaseComponent {}
                    export class SubscriptionContainer {
                        constructor () { this.subscriptions = [] }
                        addSubscription (s) { this.subscriptions.push(s) }
                        subscribe (observable, handler) { this.subscriptions.push(observable.subscribe(handler)) }
                        cancelAll () { for (const s of this.subscriptions) s.unsubscribe(); this.subscriptions = [] }
                    }
                `,
            }
        }
        if (url === 'sftp-panel-test-stub:angular-core') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    const noopDecorator = () => () => undefined
                    export const Component = noopDecorator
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
        if (url === 'sftp-panel-test-stub:ng-bootstrap') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    export class NgbModal {}
                    export class NgbActiveModal {}
                `,
            }
        }
        return nextLoad(url, context)
    },
})

const { SFTPPanelComponent } = await import('../../tabby-ssh/src/components/sftpPanel.component.ts')

class MemoryUpload extends FileUpload {
    private offset = 0
    closed = false

    constructor (
        private readonly fileName: string,
        private readonly payload: Uint8Array,
        private readonly readChunkSize = 128 * 1024,
        private readonly onBeforeRead?: (offset: number) => Promise<void> | void,
        private readonly reportedSize?: number,
    ) {
        super()
    }

    getName (): string {
        return this.fileName
    }

    getMode (): number {
        return 0o644
    }

    getSize (): number {
        return this.reportedSize ?? this.payload.length
    }

    async read (): Promise<Uint8Array> {
        if (this.onBeforeRead) {
            await this.onBeforeRead(this.offset)
        }
        if (this.offset >= this.payload.length) {
            return new Uint8Array(0)
        }
        const next = this.payload.subarray(this.offset, this.offset + this.readChunkSize)
        this.offset += next.length
        this.increaseProgress(next.length)
        return next
    }

    close (): void {
        this.closed = true
    }
}

class MemoryDownload extends FileDownload {
    readonly chunks: Uint8Array[] = []
    completedDownloads = 0
    closed = false

    constructor (
        private readonly fileName: string,
        private readonly expectedSize: number,
        private readonly onWrite?: (chunk: Uint8Array) => Promise<void> | void,
    ) {
        super()
    }

    getName (): string {
        return this.fileName
    }

    getSize (): number {
        return this.expectedSize
    }

    async write (buffer: Uint8Array): Promise<void> {
        this.chunks.push(Uint8Array.from(buffer))
        this.increaseProgress(buffer.length)
        if (this.onWrite) {
            await this.onWrite(buffer)
        }
    }

    async completeDownload (): Promise<void> {
        this.completedDownloads++
        await super.completeDownload()
    }

    close (): void {
        this.closed = true
    }
}

interface RecordedCreatedFile {
    relativePath: string
    mode: number | undefined
    size: number
    atomic?: boolean
    preserveExistingMode?: boolean
    download: MemoryDownload
}

class MemoryDirectoryDownload extends DirectoryDownload {
    readonly createdDirectories: string[] = []
    readonly createdFiles: RecordedCreatedFile[] = []
    readonly totalSizeHistory: number[] = []
    closed = false

    constructor (private readonly folderName: string) {
        super()
    }

    getName (): string {
        return this.folderName
    }

    getSize (): number {
        return this.getTotalSize()
    }

    override setTotalSize (size: number): void {
        super.setTotalSize(size)
        this.totalSizeHistory.push(size)
    }

    async createDirectory (relativePath: string): Promise<void> {
        this.createdDirectories.push(relativePath)
    }

    async createFile (
        relativePath: string,
        mode: number | undefined,
        size: number,
        atomic?: boolean,
        preserveExistingMode?: boolean,
    ): Promise<FileDownload> {
        const download = new MemoryDownload(relativePath, size)
        this.createdFiles.push({
            relativePath,
            mode,
            size,
            atomic,
            preserveExistingMode,
            download,
        })
        return download
    }

    close (): void {
        this.closed = true
    }
}

describe('serialFileBackend pure helpers', () => {
    it('matches the revised 1.49x download and 1.01x upload estimation formulas at 921600 and 115200 bps', () => {
        assert.equal(SERIAL_LARGE_TRANSFER_THRESHOLD, 5 * 1024 * 1024)

        const fiveMiB = 5 * 1024 * 1024
        const expectedUp921600 = (fiveMiB * 1.01) / ((921600 / 10) * 0.80)
        const expectedDown921600 = (fiveMiB * 1.49) / ((921600 / 10) * 0.85)
        const expectedUp115200 = (fiveMiB * 1.01) / ((115200 / 10) * 0.80)
        const expectedDown115200 = (fiveMiB * 1.49) / ((115200 / 10) * 0.85)

        assert.ok(Math.abs(estimateSerialTransferSeconds('upload', fiveMiB, 921600, 10) - expectedUp921600) < 1e-9)
        assert.ok(Math.abs(estimateSerialTransferSeconds('download', fiveMiB, 921600, 10) - expectedDown921600) < 1e-9)
        assert.ok(Math.abs(estimateSerialTransferSeconds('upload', fiveMiB, 115200, 10) - expectedUp115200) < 1e-9)
        assert.ok(Math.abs(estimateSerialTransferSeconds('download', fiveMiB, 115200, 10) - expectedDown115200) < 1e-9)

        // Custom framing (e.g. 8E1 => 11 bits/byte) scales linearly with bitsPerByte.
        const expectedDown8E1 = (fiveMiB * 1.49) / ((115200 / 11) * 0.85)
        assert.ok(Math.abs(estimateSerialTransferSeconds('download', fiveMiB, 115200, 11) - expectedDown8E1) < 1e-9)

        assert.equal(estimateSerialTransferSeconds('upload', 0, 921600, 10), 0)
        assert.equal(estimateSerialTransferSeconds('download', -5, 921600, 10), 0)
    })

    it('formats ETA values across sub-second, seconds, minutes, and hours', () => {
        assert.equal(formatSerialTransferEta(0), '0s')
        assert.equal(formatSerialTransferEta(-10), '0s')
        assert.equal(formatSerialTransferEta(0.4), '< 1s')
        assert.equal(formatSerialTransferEta(45.2), '45s')
        assert.equal(formatSerialTransferEta(100), '1m 40s')
        assert.equal(formatSerialTransferEta(120), '2m')
        assert.equal(formatSerialTransferEta(3600), '1h')
        assert.equal(formatSerialTransferEta(4500), '1h 15m')
    })
})

describe('SerialFileBackend confirmation, errors, and metadata', () => {
    it('skips confirmation at <= 5 MiB, prompts at 5 MiB + 1 B with live baudrate/ETA, and cancels with 0 IPC calls', async () => {
        const ipcCalls: { channel: string, args?: object }[] = []
        const prompts: MessageBoxOptions[] = []
        let nextResponse = 1
        let baudrate = 921600

        const backend = new SerialFileBackend({
            generation: 'gen-1',
            getBaudrate: () => baudrate,
            bitsPerByte: 10,
            showMessageBox: async (options): Promise<MessageBoxResult> => {
                prompts.push(options)
                return { response: nextResponse }
            },
            invoke: async (channel, args) => {
                ipcCalls.push({ channel, args })
                return { ok: true, result: null }
            },
        })

        // Exactly 5 MiB does NOT prompt.
        assert.equal(await backend.confirmLargeTransfer('download', 'exact.bin', SERIAL_LARGE_TRANSFER_THRESHOLD), true)
        assert.equal(await backend.confirmLargeTransfer('upload', 'exact.bin', SERIAL_LARGE_TRANSFER_THRESHOLD), true)
        assert.equal(prompts.length, 0)
        assert.equal(ipcCalls.length, 0)

        // 5 MiB + 1 B prompts for download, includes filename/size/baudrate/ETA/compression note, and cancel yields false with 0 IPC.
        const overThreshold = SERIAL_LARGE_TRANSFER_THRESHOLD + 1
        nextResponse = 1
        const downloadAllowed = await backend.confirmLargeTransfer('download', 'rootfs.img', overThreshold)
        assert.equal(downloadAllowed, false)
        assert.equal(prompts.length, 1)
        assert.equal(ipcCalls.length, 0)
        assert.match(prompts[0].message, /rootfs\.img/)
        assert.match(prompts[0].message, /5\.00 MiB/)
        assert.match(prompts[0].detail ?? '', /921600 bps/)
        const expectedDownEta = formatSerialTransferEta(estimateSerialTransferSeconds('download', overThreshold, 921600, 10))
        assert.ok((prompts[0].detail ?? '').includes(expectedDownEta))
        assert.match(prompts[0].detail ?? '', /compressible/i)

        // Switching baudrate to 115200 dynamically updates upload confirmation prompt and Continue returns true.
        baudrate = 115200
        nextResponse = 0
        const uploadAllowed = await backend.confirmLargeTransfer('upload', 'firmware.bin', overThreshold)
        assert.equal(uploadAllowed, true)
        assert.equal(prompts.length, 2)
        assert.equal(ipcCalls.length, 0)
        assert.match(prompts[1].message, /firmware\.bin/)
        assert.match(prompts[1].detail ?? '', /115200 bps/)
        const expectedUpEta = formatSerialTransferEta(estimateSerialTransferSeconds('upload', overThreshold, 115200, 10))
        assert.ok((prompts[1].detail ?? '').includes(expectedUpEta))
        assert.doesNotMatch(prompts[1].detail ?? '', /compressible/i)

        // Cancelling an upload pre-confirmation cancels the FileUpload transfer and sends 0 IPC.
        nextResponse = 1
        const cancelledUpload = new MemoryUpload('huge.tar', new Uint8Array(8))
        const confirmed = await backend.confirmLargeTransfer('upload', cancelledUpload.getName(), overThreshold)
        assert.equal(confirmed, false)
        cancelPendingFileUpload(cancelledUpload)
        assert.equal(cancelledUpload.isCancelled(), true)
        assert.equal(ipcCalls.length, 0)
    })

    it('exposes closedMessage, sequentialFolderDownload, normalizePath, and distinguishes unreadable_directory from busy/not_ready/channel_lost', async () => {
        const closed$ = new Subject<void>()
        let closedCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-2',
            closed$,
            invoke: async (channel, args) => {
                if (channel === 'coport-serial-fs:realpath') {
                    return { ok: true, result: '/real/path' }
                }
                if (channel === 'coport-serial-fs:list') {
                    return {
                        ok: true,
                        result: [
                            {
                                name: 'app.log',
                                fullPath: '/var/log/app.log',
                                isDirectory: false,
                                isSymlink: false,
                                mode: 0o100644,
                                size: 42,
                                modified: 1700000000,
                            },
                        ],
                    }
                }
                if (channel === 'coport-serial-fs:stat') {
                    return {
                        ok: false,
                        error: {
                            code: 'missing_tool',
                            message: 'missing_tool',
                            retryable: false,
                            details: { tools: ['stat', 'base64'] },
                        },
                    }
                }
                return { ok: true, result: args }
            },
        })

        assert.equal(backend.atomicDownloads, true)
        assert.equal(backend.preserveExistingMode, false)
        assert.equal(backend.sequentialFolderDownload, true)
        assert.equal(backend.closedMessage, 'Serial connection closed')
        assert.equal(backend.normalizePath('/a/b/../c/'), '/a/c/')
        assert.equal(await backend.resolvePath('/link/..'), '/real/path')

        const entries = await backend.readdir('/var/log')
        assert.equal(entries.length, 1)
        assert.equal(entries[0].name, 'app.log')
        assert.ok(entries[0].modified instanceof Date)
        assert.equal(entries[0].modified.getTime(), 1700000000 * 1000)

        backend.closed$?.subscribe(() => {
            closedCount++
        })
        closed$.next()
        assert.equal(closedCount, 1)

        // Error fields (code, reason, retryable, details) are preserved cleanly.
        await assert.rejects(
            () => backend.stat('/missing'),
            (error: any) => {
                assert.equal(error.code, 'missing_tool')
                assert.equal(error.retryable, false)
                assert.deepEqual(error.details, { tools: ['stat', 'base64'] })
                assert.match(error.message, /stat, base64/)
                return true
            },
        )

        const unreadable = createSerialRequestError({
            code: 'unreadable_directory',
            reason: 'unreadable_directory',
            retryable: false,
        })
        assert.equal(backend.isDirectoryUnavailable(unreadable), true)
        assert.equal(isSFTPChannelClosedError(unreadable), false)

        for (const payload of [
            { code: 'busy', reason: 'ai_executing', retryable: true },
            { code: 'busy', reason: 'user_input_pending', retryable: true },
            { code: 'busy', reason: 'line_busy', retryable: true },
            { code: 'not_ready', reason: 'not_at_prompt', retryable: true },
            { code: 'not_ready', reason: 'fullscreen', retryable: true },
            { code: 'not_ready', reason: 'not_logged_in', retryable: true },
            { code: 'not_ready', reason: 'bootstrap_failed', retryable: true },
        ]) {
            const err = createSerialRequestError(payload)
            assert.equal(err.code, payload.code)
            assert.equal(err.reason, payload.reason)
            assert.equal(err.retryable, true)
            assert.equal(backend.isDirectoryUnavailable(err), false)
            assert.equal(isSFTPChannelClosedError(err), false, `must not treat ${payload.code}/${payload.reason} as closed`)
            assert.equal(isTransientConnectionError(err), false, `must not treat ${payload.code}/${payload.reason} as transient`)
        }

        const lost = createSerialRequestError({ code: 'channel_lost', retryable: false })
        assert.equal(backend.isDirectoryUnavailable(lost), false)
        assert.equal(isSFTPChannelClosedError(lost), true)
        assert.equal(isTransientConnectionError(lost), true)
    })

    it('invokes coport-serial-fs:open with generation and probe flag', async () => {
        const calls: { channel: string, args?: object }[] = []
        const result = await openSerialFileSession('gen-open', true, async (channel, args) => {
            calls.push({ channel, args })
            return {
                ok: true,
                result: {
                    capabilities: { list: 'stat', down: 'gzip+b64', up: 'head', chunkHash: 'md5', fileHash: 'sha256', missing: [] },
                    baudrate: 921600,
                    bitsPerByte: 10,
                },
            }
        })
        assert.deepEqual(calls, [{ channel: 'coport-serial-fs:open', args: { generation: 'gen-open', probe: true } }])
        assert.equal(result.baudrate, 921600)
        assert.equal(result.bitsPerByte, 10)
    })

    it('maps stat, readlink, mkdir, rmdir, and unlink to coport-serial-fs IPC channels', async () => {
        const calls: { channel: string, args?: object }[] = []
        const backend = new SerialFileBackend({
            generation: 'gen-ops',
            invoke: async (channel, args) => {
                calls.push({ channel, args })
                if (channel === 'coport-serial-fs:stat') {
                    return {
                        ok: true,
                        result: {
                            name: 'rc.local',
                            fullPath: '/etc/rc.local',
                            isDirectory: false,
                            isSymlink: false,
                            mode: 0o100755,
                            size: 128,
                            modified: 1700000123,
                        },
                    }
                }
                if (channel === 'coport-serial-fs:readlink') {
                    return { ok: true, result: '/etc/init.d/rc.local' }
                }
                return { ok: true, result: null }
            },
        })

        const st = await backend.stat('/etc/rc.local')
        assert.equal(st.name, 'rc.local')
        assert.equal(st.size, 128)
        assert.equal(st.modified.getTime(), 1700000123 * 1000)
        assert.equal(await backend.readlink('/etc/rc.link'), '/etc/init.d/rc.local')
        await backend.mkdir('/tmp/newdir')
        await backend.rmdir('/tmp/newdir')
        await backend.unlink('/tmp/oldfile')

        assert.deepEqual(calls, [
            { channel: 'coport-serial-fs:stat', args: { generation: 'gen-ops', path: '/etc/rc.local' } },
            { channel: 'coport-serial-fs:readlink', args: { generation: 'gen-ops', path: '/etc/rc.link' } },
            { channel: 'coport-serial-fs:mkdir', args: { generation: 'gen-ops', path: '/tmp/newdir' } },
            { channel: 'coport-serial-fs:rmdir', args: { generation: 'gen-ops', path: '/tmp/newdir' } },
            { channel: 'coport-serial-fs:unlink', args: { generation: 'gen-ops', path: '/tmp/oldfile' } },
        ])
    })
})

describe('SerialFileBackend streaming download & upload contracts', () => {
    it('streams download chunks into transfer.write, completes on empty EOF chunk, and calls close', async () => {
        const ops: string[] = []
        const chunks = [Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5]), new Uint8Array(0)]
        let readIndex = 0
        const backend = new SerialFileBackend({
            generation: 'gen-dl',
            invoke: async (channel, args: any) => {
                ops.push(channel)
                if (channel === 'coport-serial-fs:pull') {
                    assert.deepEqual(args, { generation: 'gen-dl', path: '/tmp/a.bin', size: 5 })
                    return { ok: true, result: { id: 'dl-1', size: 5 } }
                }
                if (channel === 'coport-serial-fs:read') {
                    assert.deepEqual(args, { id: 'dl-1' })
                    return { ok: true, result: chunks[readIndex++] }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'dl-1' })
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const download = new MemoryDownload('a.bin', 5)
        await backend.download('/tmp/a.bin', download)

        assert.deepEqual(ops, [
            'coport-serial-fs:pull',
            'coport-serial-fs:read',
            'coport-serial-fs:read',
            'coport-serial-fs:read',
            'coport-serial-fs:close',
        ])
        assert.deepEqual(Array.from(Buffer.concat(download.chunks)), [1, 2, 3, 4, 5])
        assert.equal(download.completedDownloads, 1)
        assert.equal(download.isComplete(), true)
        assert.equal(download.closed, true)
    })

    it('invokes close exactly once and aborts without completeDownload when download is cancelled mid-stream', async () => {
        let closeCount = 0
        let releaseRead: ((value: unknown) => void) | undefined = undefined
        let readCalls = 0
        const backend = new SerialFileBackend({
            generation: 'gen-dl-cancel',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:pull') {
                    return { ok: true, result: { id: 'dl-cancel', size: 100 } }
                }
                if (channel === 'coport-serial-fs:read') {
                    readCalls++
                    if (readCalls === 1) {
                        return { ok: true, result: Uint8Array.from([9, 8, 7]) }
                    }
                    return new Promise(resolve => {
                        releaseRead = resolve
                    })
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'dl-cancel' })
                    closeCount++
                    releaseRead?.({ ok: false, error: { code: 'cancelled', retryable: false } })
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const download = new MemoryDownload('cancel.bin', 100, () => {
            setTimeout(() => download.cancel(), 5)
        })

        await assert.rejects(() => backend.download('/tmp/cancel.bin', download), /cancelled/i)
        assert.equal(closeCount, 1)
        assert.equal(download.completedDownloads, 0)
        assert.equal(download.isCancelled(), true)
    })

    it('serializes concurrent uploads, runs verify before finish, keeps pendingCommit until finish, chunks writes, and supports 0-byte files', async () => {
        const timeline: string[] = []
        const writtenSizes: number[] = []
        let nextId = 0
        let verifyPendingSnapshot = false
        let finishPendingSnapshot = false
        let upload1Ref: MemoryUpload | undefined = undefined

        const invoke: SerialFileInvoker = async (channel, args: any) => {
            if (channel === 'coport-serial-fs:push') {
                const id = `up-${++nextId}`
                timeline.push(`push:${args.path}:${args.size}`)
                return { ok: true, result: { id } }
            }
            if (channel === 'coport-serial-fs:write') {
                writtenSizes.push(args.bytes.length)
                timeline.push(`write:${args.id}:${args.bytes.length}`)
                return { ok: true, result: null }
            }
            if (channel === 'coport-serial-fs:verify') {
                if (args.id === 'up-1' && upload1Ref) {
                    verifyPendingSnapshot = upload1Ref.isComplete()
                }
                timeline.push(`verify:${args.id}`)
                return { ok: true, result: null }
            }
            if (channel === 'coport-serial-fs:finish') {
                if (args.id === 'up-1' && upload1Ref) {
                    // Must still NOT report complete before remote finish commits.
                    finishPendingSnapshot = upload1Ref.isComplete()
                }
                timeline.push(`finish:${args.id}`)
                return { ok: true, result: null }
            }
            if (channel === 'coport-serial-fs:close') {
                timeline.push(`close:${args.id}`)
                return { ok: true, result: null }
            }
            throw new Error(`Unexpected channel: ${channel}`)
        }

        const backend = new SerialFileBackend({ generation: 'gen-up', invoke })
        const payload1 = new Uint8Array(70 * 1024).fill(0x5a)
        const upload1 = new MemoryUpload('first.bin', payload1, 70 * 1024)
        upload1Ref = upload1
        const upload2 = new MemoryUpload('empty.bin', new Uint8Array(0))

        await Promise.all([
            backend.upload('/tmp/first.bin', upload1),
            backend.upload('/tmp/empty.bin', upload2),
        ])

        assert.equal(verifyPendingSnapshot, false, 'upload must stay pendingCommit during verify')
        assert.equal(finishPendingSnapshot, false, 'upload must stay pendingCommit until finish resolves')
        assert.equal(upload1.isComplete(), true)
        assert.equal(upload2.isComplete(), true)
        assert.equal(upload1.closed, true)
        assert.equal(upload2.closed, true)
        assert.ok(writtenSizes.every(len => len > 0 && len <= 64 * 1024))
        assert.equal(writtenSizes.reduce((sum, len) => sum + len, 0), payload1.length)
        // Strict serialization: first file verifies and finishes before second file starts push.
        assert.ok(timeline.indexOf('verify:up-1') < timeline.indexOf('finish:up-1'))
        assert.ok(timeline.indexOf('finish:up-1') < timeline.indexOf('push:/tmp/empty.bin:0'))
        assert.deepEqual(timeline.slice(-3), ['push:/tmp/empty.bin:0', 'verify:up-2', 'finish:up-2'])
    })

    it('invokes close without finish when an upload is cancelled mid-transfer', async () => {
        let closeCount = 0
        let verifyCount = 0
        let finishCount = 0
        let releaseWrite: ((value: unknown) => void) | undefined = undefined
        const backend = new SerialFileBackend({
            generation: 'gen-up-cancel',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-cancel' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return new Promise(resolve => {
                        releaseWrite = resolve
                    })
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'up-cancel' })
                    closeCount++
                    releaseWrite?.({ ok: false, error: { code: 'cancelled', retryable: false } })
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('big.bin', new Uint8Array(32 * 1024), 16 * 1024)
        setTimeout(() => upload.cancel(), 15)

        await assert.rejects(() => backend.upload('/tmp/big.bin', upload), /cancelled/i)
        assert.equal(closeCount, 1)
        assert.equal(verifyCount, 0)
        assert.equal(finishCount, 0)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
    })

    it('invokes close with 0 finish IPC calls when transfer.cancel() fires during verify IPC', async () => {
        let verifyCount = 0
        let finishCount = 0
        let closeCount = 0
        let releaseVerify: ((value: unknown) => void) | undefined = undefined
        const backend = new SerialFileBackend({
            generation: 'gen-verify-cancel',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-verify-cancel' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    assert.deepEqual(args, { id: 'up-verify-cancel' })
                    setTimeout(() => upload.cancel(), 5)
                    return new Promise(resolve => {
                        releaseVerify = resolve
                    })
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'up-verify-cancel' })
                    closeCount++
                    releaseVerify?.({ ok: false, error: { code: 'cancelled', retryable: false } })
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('verify-cancel.bin', Uint8Array.from([1, 2, 3, 4]))
        await assert.rejects(() => backend.upload('/tmp/verify-cancel.bin', upload), /cancelled/i)

        assert.equal(verifyCount, 1)
        assert.equal(closeCount, 1)
        assert.equal(finishCount, 0)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
    })

    it('aborts with 0 finish IPC calls when transfer.cancel() fires right before verify resolves', async () => {
        let verifyCount = 0
        let finishCount = 0
        let closeCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-verify-race',
            cancelPollIntervalMs: 500,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-verify-race' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    assert.deepEqual(args, { id: 'up-verify-race' })
                    upload.cancel()
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'up-verify-race' })
                    closeCount++
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('verify-race.bin', Uint8Array.from([4, 3, 2, 1]))
        await assert.rejects(() => backend.upload('/tmp/verify-race.bin', upload), /Upload cancelled/)

        assert.equal(verifyCount, 1)
        assert.equal(finishCount, 0)
        assert.equal(closeCount, 1)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
    })

    it('invokes close with 0 finish IPC calls and preserves error status when verify fails', async () => {
        let verifyCount = 0
        let finishCount = 0
        let closeCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-verify-mismatch',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-verify-mismatch' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    assert.deepEqual(args, { id: 'up-verify-mismatch' })
                    return {
                        ok: false,
                        error: { code: 'transfer_failed', reason: 'verify_mismatch', retryable: false },
                    }
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'up-verify-mismatch' })
                    closeCount++
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('bad-hash.bin', Uint8Array.from([7, 8, 9]))
        await assert.rejects(() => backend.upload('/tmp/bad-hash.bin', upload), /verification mismatch/i)

        assert.equal(verifyCount, 1)
        assert.equal(finishCount, 0)
        assert.equal(closeCount, 1)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
        assert.equal(upload.getStatus(), 'Serial transfer failed: file verification mismatch')
    })

    it('keeps upload committed without abort close when transfer.cancel() fires after verify during finish IPC and finish resolves', async () => {
        let verifyCount = 0
        let closeCount = 0
        let finishCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-commit-ok',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-commit-ok' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    assert.deepEqual(args, { id: 'up-commit-ok' })
                    assert.equal(finishCount, 0)
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    assert.equal(verifyCount, 1)
                    assert.equal(args.id, 'up-commit-ok')
                    assert.equal(upload.isComplete(), false)
                    assert.equal(upload.isCancelled(), false)
                    upload.cancel()
                    assert.equal(upload.isCancelled(), false, 'cancel during committing window must not mark transfer cancelled')
                    await new Promise(resolve => setTimeout(resolve, 35))
                    assert.equal(closeCount, 0, 'cancel poll monitor must be stopped before finish')
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:close') {
                    closeCount++
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('commit-ok.bin', Uint8Array.from([1, 2, 3, 4]))
        await backend.upload('/tmp/commit-ok.bin', upload)

        assert.equal(verifyCount, 1)
        assert.equal(finishCount, 1)
        assert.equal(closeCount, 0)
        assert.equal(upload.isCancelled(), false)
        assert.equal(upload.isComplete(), true)
        assert.equal(upload.closed, true)

        // Post-commit cancel() remains a no-op.
        upload.cancel()
        assert.equal(upload.isCancelled(), false)
        assert.equal(upload.isComplete(), true)
    })

    it('replays Upload cancelled status and calls close when transfer.cancel() fires during finish IPC and finish rejects', async () => {
        let verifyCount = 0
        let closeCount = 0
        let finishCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-commit-fail',
            cancelPollIntervalMs: 10,
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-commit-fail' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    assert.deepEqual(args, { id: 'up-commit-fail' })
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:finish') {
                    finishCount++
                    assert.equal(args.id, 'up-commit-fail')
                    upload.cancel()
                    assert.equal(upload.isCancelled(), false)
                    await new Promise(resolve => setTimeout(resolve, 35))
                    assert.equal(closeCount, 0, 'must not send close while finish IPC is still in flight')
                    return {
                        ok: false,
                        error: { code: 'transfer_failed', reason: 'verify_mismatch', retryable: false },
                    }
                }
                if (channel === 'coport-serial-fs:close') {
                    assert.deepEqual(args, { id: 'up-commit-fail' })
                    closeCount++
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('commit-fail.bin', Uint8Array.from([5, 6, 7, 8]))
        await assert.rejects(() => backend.upload('/tmp/commit-fail.bin', upload), /verification mismatch/i)

        assert.equal(verifyCount, 1)
        assert.equal(finishCount, 1)
        assert.equal(closeCount, 1)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
        assert.equal(upload.getStatus(), 'Upload cancelled')
    })

    it('preserves finish error message when finish rejects without a cancel request during commit', async () => {
        let verifyCount = 0
        let closeCount = 0
        const backend = new SerialFileBackend({
            generation: 'gen-commit-err',
            cancelPollIntervalMs: 10,
            invoke: async (channel) => {
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: 'up-commit-err' } }
                }
                if (channel === 'coport-serial-fs:write') {
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:verify') {
                    verifyCount++
                    return { ok: true, result: null }
                }
                if (channel === 'coport-serial-fs:finish') {
                    return {
                        ok: false,
                        error: { code: 'remote_error', reason: 'no_space', retryable: false },
                    }
                }
                if (channel === 'coport-serial-fs:close') {
                    closeCount++
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        const upload = new MemoryUpload('no-space.bin', Uint8Array.from([9, 10]))
        await assert.rejects(() => backend.upload('/tmp/no-space.bin', upload), /No space left on device/)

        assert.equal(verifyCount, 1)
        assert.equal(closeCount, 1)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
        assert.equal(upload.getStatus(), 'No space left on device')
    })
})

describe('SFTPPanelComponent real entry-point tests with SerialFileBackend', () => {
    async function createPanelHarness (options: {
        invoke: SerialFileInvoker
        onMessageBox: (opts: MessageBoxOptions) => Promise<MessageBoxResult> | MessageBoxResult
        queuedUploads?: FileUpload[]
        baudrate?: number
    }) {
        const events: string[] = []
        const ipcCalls: { channel: string, args?: any }[] = []
        const showMessageBoxCalls: MessageBoxOptions[] = []
        const startDownloadCalls: {
            name: string
            mode: number | undefined
            size: number
            atomic?: boolean
            preserveExistingMode?: boolean
        }[] = []
        const directoryDownloads: MemoryDirectoryDownload[] = []
        const notificationErrors: string[] = []
        let startUploadCalls = 0
        let uploadQueue = options.queuedUploads ?? []

        const platform = {
            showMessageBox: async (opts: MessageBoxOptions): Promise<MessageBoxResult> => {
                events.push(`showMessageBox:${opts.message}`)
                showMessageBoxCalls.push(opts)
                return options.onMessageBox(opts)
            },
            startDownload: async (
                name: string,
                mode: number | undefined,
                size: number,
                _filePath?: string,
                atomic?: boolean,
                _canOpen?: () => boolean,
                preserveExistingMode?: boolean,
            ): Promise<FileDownload> => {
                events.push(`startDownload:${name}`)
                startDownloadCalls.push({ name, mode, size, atomic, preserveExistingMode })
                return new MemoryDownload(name, size)
            },
            startDownloadDirectory: async (name: string): Promise<DirectoryDownload> => {
                events.push(`startDownloadDirectory:${name}`)
                const transfer = new MemoryDirectoryDownload(name)
                directoryDownloads.push(transfer)
                return transfer
            },
            startUpload: async (): Promise<FileUpload[]> => {
                startUploadCalls++
                const next = uploadQueue
                uploadQueue = []
                return next
            },
        }

        const notifications = {
            error: (msg: string) => {
                notificationErrors.push(msg)
            },
            notice: () => undefined,
        }

        const backend = new SerialFileBackend({
            generation: 'gen-panel',
            baudrate: options.baudrate ?? 921600,
            bitsPerByte: 10,
            showMessageBox: opts => platform.showMessageBox(opts),
            invoke: async (channel, args) => {
                events.push(`ipc:${channel}`)
                ipcCalls.push({ channel, args })
                return options.invoke(channel, args)
            },
        })

        const panel = new SFTPPanelComponent(
            { hasOpenModals: () => false, open: () => { throw new Error('unexpected modal') } } as any,
            notifications as any,
            platform as any,
            { nativeElement: { focus: () => undefined, contains: () => false, querySelector: () => null } } as any,
            { detectChanges: () => undefined, markForCheck: () => undefined } as any,
            [],
        )
        panel.session = { openSFTP: async () => backend }
        await panel.ngOnInit()

        const resetCounters = (): void => {
            events.length = 0
            ipcCalls.length = 0
            showMessageBoxCalls.length = 0
            startDownloadCalls.length = 0
            directoryDownloads.length = 0
            notificationErrors.length = 0
            startUploadCalls = 0
        }

        return {
            panel,
            backend,
            events,
            ipcCalls,
            showMessageBoxCalls,
            startDownloadCalls,
            directoryDownloads,
            notificationErrors,
            getStartUploadCalls: () => startUploadCalls,
            setQueuedUploads: (uploads: FileUpload[]) => {
                uploadQueue = uploads
            },
            resetCounters,
        }
    }

    it('panel.download() runs confirmLargeTransfer before platform.startDownload and sends 0 pull IPC on cancel', async () => {
        let nextResponse = 1
        let readDelivered = false
        const harness = await createPanelHarness({
            onMessageBox: () => ({ response: nextResponse }),
            invoke: async (channel) => {
                if (channel === 'coport-serial-fs:list') {
                    return { ok: true, result: [] }
                }
                if (channel === 'coport-serial-fs:pull') {
                    readDelivered = false
                    return { ok: true, result: { id: 'dl-panel-1', size: SERIAL_LARGE_TRANSFER_THRESHOLD + 1 } }
                }
                if (channel === 'coport-serial-fs:read') {
                    if (!readDelivered) {
                        readDelivered = true
                        return { ok: true, result: Uint8Array.from([1, 2, 3]) }
                    }
                    return { ok: true, result: new Uint8Array(0) }
                }
                if (channel === 'coport-serial-fs:close') {
                    return { ok: true, result: null }
                }
                return { ok: true, result: null }
            },
        })

        try {
            harness.resetCounters()
            const overThreshold = SERIAL_LARGE_TRANSFER_THRESHOLD + 1

            // Decline confirmation: 0 startDownload calls and 0 pull IPC.
            nextResponse = 1
            await harness.panel.download('/remote/rootfs.img', 0o100644, overThreshold)

            assert.equal(harness.showMessageBoxCalls.length, 1)
            assert.match(harness.showMessageBoxCalls[0].message, /rootfs\.img/)
            assert.equal(harness.startDownloadCalls.length, 0)
            assert.equal(harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:pull').length, 0)
            assert.equal(harness.ipcCalls.length, 0)
            assert.equal(harness.notificationErrors.length, 0)

            // Confirm continuation: showMessageBox strictly precedes startDownload and pull IPC.
            harness.resetCounters()
            nextResponse = 0
            await harness.panel.download('/remote/rootfs.img', 0o100644, overThreshold)

            assert.equal(harness.showMessageBoxCalls.length, 1)
            assert.equal(harness.startDownloadCalls.length, 1)
            assert.equal(harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:pull').length, 1)
            const msgIdx = harness.events.findIndex(ev => ev.startsWith('showMessageBox:'))
            const startIdx = harness.events.findIndex(ev => ev === 'startDownload:rootfs.img')
            const pullIdx = harness.events.findIndex(ev => ev === 'ipc:coport-serial-fs:pull')
            assert.ok(msgIdx >= 0 && startIdx > msgIdx && pullIdx > startIdx)
            assert.equal(harness.notificationErrors.length, 0)
        } finally {
            harness.panel.ngOnDestroy()
        }
    })

    it('panel.upload() and panel.uploadOne() cancel > 5 MiB uploads with 0 push IPC on decline', async () => {
        const harness = await createPanelHarness({
            onMessageBox: () => ({ response: 1 }),
            invoke: async (channel) => {
                if (channel === 'coport-serial-fs:list') {
                    return { ok: true, result: [] }
                }
                return { ok: true, result: null }
            },
        })

        try {
            harness.resetCounters()
            const overThreshold = SERIAL_LARGE_TRANSFER_THRESHOLD + 1024

            const viaUpload = new MemoryUpload('via-upload.bin', Uint8Array.from([1, 2]), 64 * 1024, undefined, overThreshold)
            harness.setQueuedUploads([viaUpload])
            await harness.panel.upload()

            assert.equal(harness.getStartUploadCalls(), 1)
            assert.equal(harness.showMessageBoxCalls.length, 1)
            assert.equal(viaUpload.isCancelled(), true)
            assert.equal(viaUpload.isComplete(), false)
            assert.equal(harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:push').length, 0)
            assert.equal(harness.ipcCalls.length, 0)

            const viaUploadOne = new MemoryUpload('via-upload-one.bin', Uint8Array.from([3, 4]), 64 * 1024, undefined, overThreshold)
            await harness.panel.uploadOne(viaUploadOne)

            assert.equal(harness.showMessageBoxCalls.length, 2)
            assert.equal(viaUploadOne.isCancelled(), true)
            assert.equal(viaUploadOne.isComplete(), false)
            assert.equal(harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:push').length, 0)
            assert.equal(harness.ipcCalls.length, 0)
            assert.equal(harness.notificationErrors.length, 0)
        } finally {
            harness.panel.ngOnDestroy()
        }
    })

    it('panel.uploadOneFolder() prompts per > 5 MiB file, cancels first with 0 push IPC, and uploads second large + small file', async () => {
        let promptIndex = 0
        let nextUploadId = 0
        const harness = await createPanelHarness({
            onMessageBox: () => {
                // First large file declined (1), second large file confirmed (0).
                const response = promptIndex === 0 ? 1 : 0
                promptIndex++
                return { response }
            },
            invoke: async (channel) => {
                if (channel === 'coport-serial-fs:list') {
                    return { ok: true, result: [] }
                }
                if (channel === 'coport-serial-fs:push') {
                    return { ok: true, result: { id: `folder-up-${++nextUploadId}` } }
                }
                return { ok: true, result: null }
            },
        })

        try {
            harness.resetCounters()
            const sixMiB = 6 * 1024 * 1024
            const sevenMiB = 7 * 1024 * 1024

            const bigDeclined = new MemoryUpload('big-1.img', Uint8Array.from([1, 2, 3]), 64 * 1024, undefined, sixMiB)
            const smallFile = new MemoryUpload('notes.txt', Uint8Array.from([65, 66, 67]))
            const bigConfirmed = new MemoryUpload('big-2.img', Uint8Array.from([4, 5, 6]), 64 * 1024, undefined, sevenMiB)

            const nestedDir = new DirectoryUpload('nested')
            nestedDir.pushChildren(bigConfirmed)

            const rootDir = new DirectoryUpload('release')
            rootDir.pushChildren(bigDeclined)
            rootDir.pushChildren(smallFile)
            rootDir.pushChildren(nestedDir)

            await harness.panel.uploadOneFolder(rootDir, '/remote')

            assert.equal(harness.showMessageBoxCalls.length, 2)
            assert.match(harness.showMessageBoxCalls[0].message, /big-1\.img/)
            assert.match(harness.showMessageBoxCalls[1].message, /big-2\.img/)

            assert.equal(bigDeclined.isCancelled(), true)
            assert.equal(bigDeclined.isComplete(), false)
            assert.equal(smallFile.isCancelled(), false)
            assert.equal(smallFile.isComplete(), true)
            assert.equal(bigConfirmed.isCancelled(), false)
            assert.equal(bigConfirmed.isComplete(), true)

            const pushPaths = harness.ipcCalls
                .filter(call => call.channel === 'coport-serial-fs:push')
                .map(call => call.args.path)
            assert.deepEqual(pushPaths, [
                '/remote/notes.txt',
                '/remote/nested/big-2.img',
            ])
            assert.equal(pushPaths.some(p => p.includes('big-1.img')), false)
            assert.equal(harness.notificationErrors.length, 0)
        } finally {
            harness.panel.ngOnDestroy()
        }
    })

    it('panel.downloadFolder() resolves symlink sizes via stat, enforces > 5 MiB confirmation on target size, and guards broken/cyclic symlinks', async () => {
        const sixMiB = 6 * 1024 * 1024
        const sevenMiB = 7 * 1024 * 1024
        const eightMiB = 8 * 1024 * 1024
        const nineMiB = 9 * 1024 * 1024
        const smallSize = 16
        let nextPullId = 0
        const deliveredPulls = new Set<string>()

        const folderEntries = [
            {
                name: 'big-decline.bin',
                fullPath: '/remote/export/big-decline.bin',
                isDirectory: false,
                isSymlink: false,
                mode: 0o100644,
                size: sixMiB,
                modified: 1700000000,
            },
            {
                name: 'big-confirm.bin',
                fullPath: '/remote/export/big-confirm.bin',
                isDirectory: false,
                isSymlink: false,
                mode: 0o100755,
                size: sevenMiB,
                modified: 1700000000,
            },
            {
                name: 'link-big-cancel.bin',
                fullPath: '/remote/export/link-big-cancel.bin',
                isDirectory: false,
                isSymlink: true,
                mode: 0o120777,
                size: 14,
                modified: 1700000000,
            },
            {
                name: 'link-big-ok.bin',
                fullPath: '/remote/export/link-big-ok.bin',
                isDirectory: false,
                isSymlink: true,
                mode: 0o120777,
                size: 14,
                modified: 1700000000,
            },
            {
                name: 'small.txt',
                fullPath: '/remote/export/small.txt',
                isDirectory: false,
                isSymlink: false,
                mode: 0o100644,
                size: smallSize,
                modified: 1700000000,
            },
            {
                name: 'broken-link',
                fullPath: '/remote/export/broken-link',
                isDirectory: false,
                isSymlink: true,
                mode: 0o120777,
                size: 12,
                modified: 1700000000,
            },
            {
                name: 'loop-parent',
                fullPath: '/remote/export/loop-parent',
                isDirectory: false,
                isSymlink: true,
                mode: 0o120777,
                size: 14,
                modified: 1700000000,
            },
        ]

        const harness = await createPanelHarness({
            onMessageBox: opts => {
                if (opts.message.includes('big-decline.bin') || opts.message.includes('link-big-cancel.bin')) {
                    return { response: 1 }
                }
                return { response: 0 }
            },
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:list') {
                    if (args.path === '/remote/export') {
                        return { ok: true, result: folderEntries }
                    }
                    return { ok: true, result: [] }
                }
                if (channel === 'coport-serial-fs:stat') {
                    if (args.path === '/remote/export/link-big-cancel.bin') {
                        return {
                            ok: true,
                            result: {
                                name: 'link-big-cancel.bin',
                                fullPath: '/remote/export/link-big-cancel.bin',
                                isDirectory: false,
                                isSymlink: false,
                                mode: 0o100640,
                                size: eightMiB,
                                modified: 1700000000,
                            },
                        }
                    }
                    if (args.path === '/remote/export/link-big-ok.bin') {
                        return {
                            ok: true,
                            result: {
                                name: 'link-big-ok.bin',
                                fullPath: '/remote/export/link-big-ok.bin',
                                isDirectory: false,
                                isSymlink: false,
                                mode: 0o100600,
                                size: nineMiB,
                                modified: 1700000000,
                            },
                        }
                    }
                    if (args.path === '/remote/export/broken-link') {
                        return {
                            ok: false,
                            error: { code: 'remote_error', reason: 'not_found', retryable: false },
                        }
                    }
                    if (args.path === '/remote/export/loop-parent') {
                        return {
                            ok: true,
                            result: {
                                name: 'loop-parent',
                                fullPath: '/remote/export/loop-parent',
                                isDirectory: true,
                                isSymlink: false,
                                mode: 0o040755,
                                size: 4096,
                                modified: 1700000000,
                            },
                        }
                    }
                    throw new Error(`Unexpected stat path: ${args.path}`)
                }
                if (channel === 'coport-serial-fs:realpath') {
                    if (args.path === '/remote/export/loop-parent' || args.path === '/remote/export') {
                        return { ok: true, result: '/remote/export' }
                    }
                    return { ok: true, result: args.path }
                }
                if (channel === 'coport-serial-fs:pull') {
                    const id = `dl-folder-${++nextPullId}`
                    return { ok: true, result: { id, size: args.size } }
                }
                if (channel === 'coport-serial-fs:read') {
                    if (!deliveredPulls.has(args.id)) {
                        deliveredPulls.add(args.id)
                        return { ok: true, result: Uint8Array.from([7, 8, 9]) }
                    }
                    return { ok: true, result: new Uint8Array(0) }
                }
                if (channel === 'coport-serial-fs:close') {
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        try {
            harness.resetCounters()
            const confirmCalls: { direction: string, name: string, size: number }[] = []
            const origConfirm = harness.backend.confirmLargeTransfer.bind(harness.backend)
            harness.backend.confirmLargeTransfer = async (direction, name, size) => {
                confirmCalls.push({ direction, name, size })
                return origConfirm(direction, name, size)
            }

            const folder: SFTPFile = {
                name: 'export',
                fullPath: '/remote/export',
                isDirectory: true,
                isSymlink: false,
                mode: 0o040755,
                size: 4096,
                modified: new Date(1700000000 * 1000),
            }
            await harness.panel.downloadFolder(folder)

            assert.equal(harness.directoryDownloads.length, 1)
            const dirTransfer = harness.directoryDownloads[0]

            // Symlinks resolved via stat; regular files never trigger stat.
            const statPaths = harness.ipcCalls
                .filter(call => call.channel === 'coport-serial-fs:stat')
                .map(call => call.args.path)
            assert.ok(statPaths.includes('/remote/export/link-big-cancel.bin'))
            assert.ok(statPaths.includes('/remote/export/link-big-ok.bin'))
            assert.ok(statPaths.includes('/remote/export/broken-link'))
            assert.ok(statPaths.includes('/remote/export/loop-parent'))
            assert.equal(statPaths.includes('/remote/export/big-decline.bin'), false)
            assert.equal(statPaths.includes('/remote/export/big-confirm.bin'), false)
            assert.equal(statPaths.includes('/remote/export/small.txt'), false)

            // confirmLargeTransfer receives resolved target sizes (8 MiB & 9 MiB, NOT 14 B).
            assert.deepEqual(confirmCalls, [
                { direction: 'download', name: 'big-decline.bin', size: sixMiB },
                { direction: 'download', name: 'big-confirm.bin', size: sevenMiB },
                { direction: 'download', name: 'link-big-cancel.bin', size: eightMiB },
                { direction: 'download', name: 'link-big-ok.bin', size: nineMiB },
                { direction: 'download', name: 'small.txt', size: smallSize },
            ])
            assert.equal(harness.showMessageBoxCalls.length, 4)
            assert.match(harness.showMessageBoxCalls[2].message, /link-big-cancel\.bin.*8\.00 MiB/)
            assert.match(harness.showMessageBoxCalls[3].message, /link-big-ok\.bin.*9\.00 MiB/)

            // setTotalSize includes resolved symlink target sizes (NOT 14 B), then subtracts declined target sizes.
            const fullResolvedTotal = sixMiB + sevenMiB + eightMiB + nineMiB + smallSize
            assert.ok(dirTransfer.totalSizeHistory.includes(fullResolvedTotal))
            assert.equal(dirTransfer.getTotalSize(), sevenMiB + nineMiB + smallSize)

            // Declined files & broken link have 0 createFile and 0 pull calls; confirmed files use resolved size & mode.
            assert.deepEqual(
                dirTransfer.createdFiles.map(f => ({
                    relativePath: f.relativePath,
                    mode: f.mode,
                    size: f.size,
                })),
                [
                    { relativePath: 'big-confirm.bin', mode: 0o100755, size: sevenMiB },
                    { relativePath: 'link-big-ok.bin', mode: 0o100600, size: nineMiB },
                    { relativePath: 'small.txt', mode: 0o100644, size: smallSize },
                ],
            )

            const pullPaths = harness.ipcCalls
                .filter(call => call.channel === 'coport-serial-fs:pull')
                .map(call => call.args.path)
            assert.deepEqual(pullPaths, [
                '/remote/export/big-confirm.bin',
                '/remote/export/link-big-ok.bin',
                '/remote/export/small.txt',
            ])
            assert.equal(pullPaths.includes('/remote/export/link-big-cancel.bin'), false)
            assert.equal(pullPaths.includes('/remote/export/big-decline.bin'), false)

            // Cyclic directory symlink is never created locally and never causes infinite recursion.
            assert.deepEqual(dirTransfer.createdDirectories, [])

            // Broken symlink produces exactly 1 error notification (during download, skipped silently in size calculation).
            assert.equal(harness.notificationErrors.length, 1)
            assert.match(harness.notificationErrors[0], /No such file or directory/)

            assert.equal(dirTransfer.isComplete(), true)
            assert.equal(dirTransfer.closed, true)
        } finally {
            harness.panel.ngOnDestroy()
        }
    })

    it('panel.downloadFolder() with SerialFileBackend downloads sibling alias + real dir, stops true ancestor cycles, and traverses > 64 nested levels', async () => {
        let nextPullId = 0
        const deliveredPulls = new Set<string>()

        const deepDepth = 70
        const deepDirEntries = new Map<string, any[]>()
        let deepPath = '/deep'
        for (let level = 1; level <= deepDepth; level++) {
            const name = `d${String(level).padStart(2, '0')}`
            const childPath = `${deepPath}/${name}`
            const items: any[] = [
                {
                    name,
                    fullPath: childPath,
                    isDirectory: true,
                    isSymlink: false,
                    mode: 0o040755,
                    size: 4096,
                    modified: 1700000000,
                },
            ]
            deepDirEntries.set(deepPath, items)
            deepPath = childPath
        }
        deepDirEntries.set(deepPath, [
            {
                name: 'leaf.txt',
                fullPath: `${deepPath}/leaf.txt`,
                isDirectory: false,
                isSymlink: false,
                mode: 0o100644,
                size: 777,
                modified: 1700000000,
            },
        ])

        const treeEntries: Record<string, any[]> = {
            '/': [],
            '/root': [
                {
                    name: 'alias',
                    fullPath: '/root/alias',
                    isDirectory: false,
                    isSymlink: true,
                    mode: 0o120777,
                    size: 10,
                    modified: 1700000000,
                },
                {
                    name: 'data',
                    fullPath: '/root/data',
                    isDirectory: true,
                    isSymlink: false,
                    mode: 0o040755,
                    size: 4096,
                    modified: 1700000000,
                },
                {
                    name: 'a',
                    fullPath: '/root/a',
                    isDirectory: true,
                    isSymlink: false,
                    mode: 0o040755,
                    size: 4096,
                    modified: 1700000000,
                },
            ],
            '/root/alias': [
                {
                    name: 'payload.bin',
                    fullPath: '/root/alias/payload.bin',
                    isDirectory: false,
                    isSymlink: false,
                    mode: 0o100644,
                    size: 123,
                    modified: 1700000000,
                },
            ],
            '/root/data': [
                {
                    name: 'payload.bin',
                    fullPath: '/root/data/payload.bin',
                    isDirectory: false,
                    isSymlink: false,
                    mode: 0o100644,
                    size: 123,
                    modified: 1700000000,
                },
            ],
            '/root/a': [
                {
                    name: 'sub',
                    fullPath: '/root/a/sub',
                    isDirectory: true,
                    isSymlink: false,
                    mode: 0o040755,
                    size: 4096,
                    modified: 1700000000,
                },
            ],
            '/root/a/sub': [
                {
                    name: 'nested.txt',
                    fullPath: '/root/a/sub/nested.txt',
                    isDirectory: false,
                    isSymlink: false,
                    mode: 0o100644,
                    size: 45,
                    modified: 1700000000,
                },
                {
                    name: 'loop',
                    fullPath: '/root/a/sub/loop',
                    isDirectory: false,
                    isSymlink: true,
                    mode: 0o120777,
                    size: 7,
                    modified: 1700000000,
                },
            ],
        }

        const harness = await createPanelHarness({
            onMessageBox: () => ({ response: 0 }),
            invoke: async (channel, args: any) => {
                if (channel === 'coport-serial-fs:list') {
                    if (deepDirEntries.has(args.path)) {
                        return { ok: true, result: deepDirEntries.get(args.path) }
                    }
                    return { ok: true, result: treeEntries[args.path] ?? [] }
                }
                if (channel === 'coport-serial-fs:stat') {
                    if (args.path === '/root/alias' || args.path === '/root/a/sub/loop') {
                        return {
                            ok: true,
                            result: {
                                name: args.path.split('/').pop(),
                                fullPath: args.path,
                                isDirectory: true,
                                isSymlink: false,
                                mode: 0o040755,
                                size: 4096,
                                modified: 1700000000,
                            },
                        }
                    }
                    throw new Error(`Unexpected stat path: ${args.path}`)
                }
                if (channel === 'coport-serial-fs:realpath') {
                    if (args.path === '/root/alias') {
                        return { ok: true, result: '/root/data' }
                    }
                    if (args.path === '/root/a/sub/loop') {
                        return { ok: true, result: '/root/a' }
                    }
                    return { ok: true, result: args.path }
                }
                if (channel === 'coport-serial-fs:pull') {
                    return { ok: true, result: { id: `dl-tree-${++nextPullId}`, size: args.size } }
                }
                if (channel === 'coport-serial-fs:read') {
                    if (!deliveredPulls.has(args.id)) {
                        deliveredPulls.add(args.id)
                        return { ok: true, result: Uint8Array.from([1]) }
                    }
                    return { ok: true, result: new Uint8Array(0) }
                }
                if (channel === 'coport-serial-fs:close') {
                    return { ok: true, result: null }
                }
                throw new Error(`Unexpected channel: ${channel}`)
            },
        })

        try {
            // Case 1: sibling alias -> /root/data before real /root/data, plus true ancestor cycle a/sub/loop -> /root/a.
            harness.resetCounters()
            await harness.panel.downloadFolder({
                name: 'root',
                fullPath: '/root',
                isDirectory: true,
                isSymlink: false,
                mode: 0o040755,
                size: 4096,
                modified: new Date(1700000000 * 1000),
            })

            assert.equal(harness.directoryDownloads.length, 1)
            const rootTransfer = harness.directoryDownloads[0]
            assert.equal(rootTransfer.getTotalSize(), 123 + 123 + 45)
            assert.deepEqual(rootTransfer.createdDirectories, ['alias', 'data', 'a', 'a/sub'])
            assert.deepEqual(
                rootTransfer.createdFiles.map(f => ({ relativePath: f.relativePath, size: f.size })),
                [
                    { relativePath: 'alias/payload.bin', size: 123 },
                    { relativePath: 'data/payload.bin', size: 123 },
                    { relativePath: 'a/sub/nested.txt', size: 45 },
                ],
            )
            assert.deepEqual(
                harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:pull').map(call => call.args.path),
                ['/root/alias/payload.bin', '/root/data/payload.bin', '/root/a/sub/nested.txt'],
            )
            assert.equal(harness.notificationErrors.length, 0)
            assert.equal(rootTransfer.isComplete(), true)

            // Case 2: 70-level acyclic directory reaches depth 70 without truncation or realpath calls.
            harness.resetCounters()
            await harness.panel.downloadFolder({
                name: 'deep',
                fullPath: '/deep',
                isDirectory: true,
                isSymlink: false,
                mode: 0o040755,
                size: 4096,
                modified: new Date(1700000000 * 1000),
            })

            assert.equal(harness.directoryDownloads.length, 1)
            const deepTransfer = harness.directoryDownloads[0]
            const expectedRelativeDir = Array.from({ length: deepDepth }, (_, i) => `d${String(i + 1).padStart(2, '0')}`).join('/')
            assert.equal(deepTransfer.getTotalSize(), 777)
            assert.equal(deepTransfer.createdDirectories.length, deepDepth)
            assert.equal(deepTransfer.createdDirectories[deepDepth - 1], expectedRelativeDir)
            assert.deepEqual(
                deepTransfer.createdFiles.map(f => ({ relativePath: f.relativePath, size: f.size })),
                [{ relativePath: `${expectedRelativeDir}/leaf.txt`, size: 777 }],
            )
            assert.equal(harness.ipcCalls.filter(call => call.channel === 'coport-serial-fs:realpath').length, 0)
            assert.equal(harness.notificationErrors.length, 0)
            assert.equal(deepTransfer.isComplete(), true)
        } finally {
            harness.panel.ngOnDestroy()
        }
    })

    it('formats batch confirmLargeTransfer prompt with item count, aggregate size, baudrate, and ETA', async () => {
        const prompts: MessageBoxOptions[] = []
        let nextResponse = 1
        const backend = new SerialFileBackend({
            generation: 'gen-batch',
            baudrate: 921600,
            bitsPerByte: 10,
            showMessageBox: async options => {
                prompts.push(options)
                return { response: nextResponse }
            },
            invoke: async () => ({ ok: true, result: null }),
        })

        // Aggregate <= 5 MiB does not prompt
        assert.equal(await backend.confirmLargeTransfer('download', '5 items', SERIAL_LARGE_TRANSFER_THRESHOLD, { itemCount: 5 }), true)
        assert.equal(prompts.length, 0)

        // Aggregate > 5 MiB prompts once with item count and aggregate size, default Cancel
        const total = 6 * 1024 * 1024
        assert.equal(await backend.confirmLargeTransfer('download', '6 items', total, { itemCount: 6 }), false)
        assert.equal(prompts.length, 1)
        assert.match(prompts[0].message, /Download 6 items \(6\.00 MiB\) over serial\?/)
        assert.match(prompts[0].detail ?? '', /921600 bps/)
        assert.equal(prompts[0].defaultId, 1)
        assert.equal(prompts[0].cancelId, 1)

        nextResponse = 0
        assert.equal(await backend.confirmLargeTransfer('download', '6 items', total, { itemCount: 6 }), true)
        assert.equal(prompts.length, 2)
    })
})
