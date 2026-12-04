import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Subject } from 'rxjs'
import { FileDownload, FileUpload } from '../../tabby-core/src/api/platform.ts'
import type { MessageBoxOptions, MessageBoxResult } from '../../tabby-core/src/api/platform.ts'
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

class MemoryUpload extends FileUpload {
    private offset = 0
    closed = false

    constructor (
        private readonly fileName: string,
        private readonly payload: Uint8Array,
        private readonly readChunkSize = 128 * 1024,
        private readonly onBeforeRead?: (offset: number) => Promise<void> | void,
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
        return this.payload.length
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

    it('serializes concurrent uploads, keeps pendingCommit until finish, chunks writes, and supports 0-byte files', async () => {
        const timeline: string[] = []
        const writtenSizes: number[] = []
        let nextId = 0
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

        assert.equal(finishPendingSnapshot, false, 'upload must stay pendingCommit until finish resolves')
        assert.equal(upload1.isComplete(), true)
        assert.equal(upload2.isComplete(), true)
        assert.equal(upload1.closed, true)
        assert.equal(upload2.closed, true)
        assert.ok(writtenSizes.every(len => len > 0 && len <= 64 * 1024))
        assert.equal(writtenSizes.reduce((sum, len) => sum + len, 0), payload1.length)
        // Strict serialization: first file finishes before second file starts push.
        assert.ok(timeline.indexOf('finish:up-1') < timeline.indexOf('push:/tmp/empty.bin:0'))
        assert.deepEqual(timeline.slice(-2), ['push:/tmp/empty.bin:0', 'finish:up-2'])
    })

    it('invokes close without finish when an upload is cancelled mid-transfer', async () => {
        let closeCount = 0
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
        assert.equal(finishCount, 0)
        assert.equal(upload.isCancelled(), true)
        assert.equal(upload.isComplete(), false)
    })
})
