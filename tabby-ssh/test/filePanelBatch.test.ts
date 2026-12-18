import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import * as testHooks from '../../scripts/test-hooks.mjs'
import type { FileBackend } from '../src/api/fileBackend.ts'
import type { SFTPFile } from '../src/session/sftp.ts'

const platformModuleUrl = new URL('../../tabby-core/src/api/platform.ts', import.meta.url).href

registerHooks({
    resolve (specifier, context, nextResolve) {
        if (specifier === 'tabby-core') {
            return { url: 'batch-test-stub:tabby-core', shortCircuit: true }
        }
        return testHooks.resolve(specifier, context, nextResolve)
    },
    load (url, context, nextLoad) {
        if (url === 'batch-test-stub:tabby-core') {
            return {
                format: 'module',
                shortCircuit: true,
                source: `
                    export { FileTransfer, FileDownload, DirectoryDownload } from ${JSON.stringify(platformModuleUrl)}
                `,
            }
        }
        return testHooks.load(url, context, nextLoad)
    },
})

const { DirectoryDownload, FileDownload } = await import('../../tabby-core/src/api/platform.ts')
const {
    buildBatchDeleteConfirm,
    classifyBatchError,
    formatBatchDeleteSummary,
    formatBatchDownloadSummary,
    isUnsafeDeletePath,
    resolveBatchDownloadConcurrency,
    runBatchDelete,
    runBatchDownload,
} = await import('../src/utils/filePanelBatch.ts')

function makeEntry (
    dir: string,
    name: string,
    options?: Partial<Pick<SFTPFile, 'isDirectory' | 'isSymlink' | 'size' | 'mode'>>,
): SFTPFile {
    const isDirectory = options?.isDirectory ?? false
    const isSymlink = options?.isSymlink ?? false
    return {
        name,
        fullPath: dir === '/' ? `/${name}` : `${dir}/${name}`,
        isDirectory,
        isSymlink,
        mode: options?.mode ?? (isDirectory ? 0o040755 : isSymlink ? 0o120777 : 0o100644),
        size: options?.size ?? (isDirectory ? 0 : 100),
        modified: new Date(1700000000000),
    }
}

class FakeChildDownload extends FileDownload {
    readonly relativePath: string
    private size: number
    private onProgress: (bytes: number) => void
    chunks: Uint8Array[] = []
    committed = false
    constructor (
        relativePath: string,
        size: number,
        onProgress: (bytes: number) => void,
    ) {
        super()
        this.relativePath = relativePath
        this.size = size
        this.onProgress = onProgress
        this.setTotalSize(size)
        this.setPendingCommit(true)
    }
    getName (): string { return this.relativePath }
    getSize (): number { return this.size }
    async write (buffer: Uint8Array): Promise<void> {
        this.chunks.push(buffer)
        this.increaseProgress(buffer.length)
        this.onProgress(buffer.length)
    }
    async completeDownload (): Promise<void> {
        this.committed = true
        await super.completeDownload()
    }
    close (): void { /* noop */ }
}

class FakeBatchTransfer extends DirectoryDownload {
    createdDirs: string[] = []
    createdFiles: FakeChildDownload[] = []
    closed = false
    private existingDirs: Set<string>
    private caseInsensitive: boolean

    constructor (existingDirs: string[] = [], caseInsensitive = false) {
        super()
        this.caseInsensitive = caseInsensitive
        this.existingDirs = new Set(existingDirs.map(d => caseInsensitive ? d.toLowerCase() : d))
        this.setPendingCommit(true)
    }
    getName (): string { return 'batch' }
    getSize (): number { return this.getTotalSize() }
    setCompleted (completed: boolean): void {
        if (completed) {
            this.setPendingCommit(false)
        }
        super.setCompleted(completed)
    }
    cancel (): void {
        super.cancel()
        for (const child of this.createdFiles) {
            if (!child.isCancelled() && !child.isComplete()) {
                child.cancel()
            }
        }
    }
    async createDirectory (relativePath: string): Promise<void> {
        this.createdDirs.push(relativePath)
    }
    async createUniqueDirectory (relativePath: string): Promise<string> {
        let candidate = relativePath
        let idx = 1
        const keyOf = (p: string) => this.caseInsensitive ? p.toLowerCase() : p
        while (this.existingDirs.has(keyOf(candidate))) {
            candidate = `${relativePath} (${idx++})`
        }
        this.existingDirs.add(keyOf(candidate))
        this.createdDirs.push(candidate)
        return candidate
    }
    async createFile (relativePath: string, _mode: number | undefined, size: number): Promise<FileDownload> {
        const child = new FakeChildDownload(relativePath, size, bytes => this.increaseProgress(bytes))
        this.createdFiles.push(child)
        return child
    }
    async createUniqueFile (relativePath: string, _mode: number | undefined, size: number): Promise<{ relativePath: string, transfer: FileDownload }> {
        const child = new FakeChildDownload(relativePath, size, bytes => this.increaseProgress(bytes))
        this.createdFiles.push(child)
        return { relativePath, transfer: child }
    }
    close (): void {
        this.closed = true
    }
}

describe('filePanelBatch concurrency and error classification', () => {
    it('resolves channel concurrency (SSH=4, ADB=2, Serial=1) and classifies errors', () => {
        assert.equal(resolveBatchDownloadConcurrency({}), 4)
        assert.equal(resolveBatchDownloadConcurrency({ maxBatchDownloadConcurrency: 2 }), 2)
        assert.equal(resolveBatchDownloadConcurrency({ sequentialFolderDownload: true, maxBatchDownloadConcurrency: 4 }), 1)

        assert.equal(classifyBatchError(Object.assign(new Error('closed'), { code: 'channel_lost' })), 'channel_fatal')
        assert.equal(classifyBatchError(Object.assign(new Error('busy'), { code: 'busy' })), 'channel_fatal')
        assert.equal(classifyBatchError(new Error('SFTP channel closed')), 'channel_fatal')
        assert.equal(classifyBatchError(new Error('ADB device emulator-5554 is offline')), 'channel_fatal')
        assert.equal(classifyBatchError(Object.assign(new Error('disk full'), { code: 'ENOSPC', syscall: 'write' })), 'local_fatal')
        assert.equal(classifyBatchError(Object.assign(new Error('No space left on device'), { code: 'remote_error', reason: 'no_space' })), 'item_error')
        assert.equal(classifyBatchError(Object.assign(new Error('Permission denied'), { code: 'EACCES' })), 'item_error')
    })
})

describe('runBatchDownload', () => {
    it('enforces bounded peak concurrency per backend (SSH=4, ADB=2, Serial=1)', async () => {
        for (const [label, backendFlags, expectedPeak] of [
            ['SSH', {}, 4],
            ['ADB', { maxBatchDownloadConcurrency: 2 }, 2],
            ['Serial', { sequentialFolderDownload: true }, 1],
        ] as const) {
            const items = Array.from({ length: 10 }, (_, i) => makeEntry('/logs', `f${i}.log`, { size: 10 }))
            let inFlight = 0
            let maxInFlight = 0
            const backend: FileBackend = {
                ...backendFlags,
                readdir: async () => [],
                stat: async () => { throw new Error('unused') },
                readlink: async () => '',
                mkdir: async () => undefined,
                rmdir: async () => undefined,
                unlink: async () => undefined,
                upload: async () => undefined,
                download: async (_p, child) => {
                    inFlight++
                    maxInFlight = Math.max(maxInFlight, inFlight)
                    await new Promise(resolve => setTimeout(resolve, 10))
                    await child.write(new Uint8Array(10))
                    await child.completeDownload()
                    inFlight--
                },
            }
            const transfer = new FakeBatchTransfer()
            const result = await runBatchDownload(items, transfer, backend, {
                isActive: () => true,
                batchLabel: '10 items',
            })
            assert.equal(result.succeededCount, 10, label)
            assert.equal(result.failed.length, 0, label)
            assert.ok(maxInFlight <= expectedPeak, `${label}: peak ${maxInFlight} exceeded ${expectedPeak}`)
            if (expectedPeak === 1) {
                assert.equal(maxInFlight, 1)
            } else {
                assert.ok(maxInFlight >= 2, `${label}: expected parallel execution, got peak ${maxInFlight}`)
            }
            assert.equal(transfer.isComplete(), true)
            assert.equal(transfer.getCompletedBytes(), 100)
        }
    })

    it('handles mixed files/dirs/symlink cycles and rebases nested paths when top-level dir conflicts', async () => {
        const tree: Record<string, SFTPFile[]> = {
            '/data/logs': [
                makeEntry('/data/logs', 'app.log', { size: 50 }),
                makeEntry('/data/logs', 'sub', { isDirectory: true }),
                makeEntry('/data/logs', 'loop', { isSymlink: true }),
            ],
            '/data/logs/sub': [
                makeEntry('/data/logs/sub', 'deep.log', { size: 30 }),
            ],
        }
        const backend: FileBackend = {
            normalizePath: p => p,
            readdir: async p => tree[p] ?? [],
            stat: async p => {
                if (p === '/data/logs/loop') {
                    return makeEntry('/data', 'logs', { isDirectory: true })
                }
                if (p === '/data/link-file') {
                    return makeEntry('/data', 'real.bin', { size: 20 })
                }
                throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            },
            readlink: async p => {
                if (p === '/data/logs/loop') {
                    return '/data/logs'
                }
                if (p === '/data/link-file') {
                    return '/data/real.bin'
                }
                throw Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' })
            },
            mkdir: async () => undefined,
            rmdir: async () => undefined,
            unlink: async () => undefined,
            upload: async () => undefined,
            download: async (_p, child) => {
                await child.write(new Uint8Array(child.getSize()))
                await child.completeDownload()
            },
        }
        const selected = [
            makeEntry('/data', 'logs', { isDirectory: true }),
            makeEntry('/data', 'link-file', { isSymlink: true }),
        ]
        // Simulate pre-existing local "logs" directory -> remapped to "logs (1)"
        const transfer = new FakeBatchTransfer(['logs'])
        const result = await runBatchDownload(selected, transfer, backend, {
            isActive: () => true,
            batchLabel: '2 items',
        })
        assert.equal(result.succeededCount, 3)
        assert.equal(result.failed.length, 0)
        assert.deepEqual(transfer.createdDirs, ['logs (1)', 'logs (1)/sub'])
        assert.deepEqual(
            transfer.createdFiles.map(f => f.relativePath).sort(),
            ['link-file', 'logs (1)/app.log', 'logs (1)/sub/deep.log'],
        )
        assert.equal(transfer.getCompletedBytes(), 100)
        assert.equal(transfer.isComplete(), true)
    })

    it('runs unified single large-transfer confirm for Serial after scan and leaves 0 local dirs/files on decline', async () => {
        const confirmCalls: Array<{ name: string, size: number, itemCount?: number }> = []
        let downloadCalls = 0
        const items = Array.from({ length: 6 }, (_, i) => makeEntry('/var', `chunk-${i}.bin`, { size: 1024 * 1024 }))
        const backend: FileBackend = {
            sequentialFolderDownload: true,
            confirmLargeTransfer: async (_dir, name, size, opts) => {
                confirmCalls.push({ name, size, itemCount: opts?.itemCount })
                return false
            },
            readdir: async () => [],
            stat: async () => { throw new Error('unused') },
            readlink: async () => '',
            mkdir: async () => undefined,
            rmdir: async () => undefined,
            unlink: async () => undefined,
            upload: async () => undefined,
            download: async () => { downloadCalls++ },
        }
        const transfer = new FakeBatchTransfer()
        const result = await runBatchDownload(items, transfer, backend, {
            isActive: () => true,
            batchLabel: '6 items',
        })
        assert.equal(confirmCalls.length, 1)
        assert.equal(confirmCalls[0].size, 6 * 1024 * 1024)
        assert.equal(confirmCalls[0].itemCount, 6)
        assert.equal(downloadCalls, 0)
        assert.equal(transfer.createdDirs.length, 0)
        assert.equal(transfer.createdFiles.length, 0)
        assert.equal(result.cancelled, true)
        assert.equal(transfer.isCancelled(), true)
    })

    it('isolates item errors while aborting immediately on channel-fatal errors', async () => {
        // Case 1: One item fails with EACCES, others succeed
        const items = [
            makeEntry('/var', 'ok1.log', { size: 50 }),
            makeEntry('/var', 'secret.log', { size: 200 }),
            makeEntry('/var', 'ok2.log', { size: 50 }),
        ]
        const backend: FileBackend = {
            sequentialFolderDownload: true,
            readdir: async () => [],
            stat: async () => { throw new Error('unused') },
            readlink: async () => '',
            mkdir: async () => undefined,
            rmdir: async () => undefined,
            unlink: async () => undefined,
            upload: async () => undefined,
            download: async (remotePath, child) => {
                if (remotePath.endsWith('secret.log')) {
                    throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
                }
                await child.write(new Uint8Array(child.getSize()))
                await child.completeDownload()
            },
        }
        const transfer = new FakeBatchTransfer()
        const partial = await runBatchDownload(items, transfer, backend, {
            isActive: () => true,
            batchLabel: '3 items',
        })
        assert.equal(partial.succeededCount, 2)
        assert.equal(partial.failed.length, 1)
        assert.equal(partial.failed[0].name, 'secret.log')
        assert.equal(transfer.isComplete(), true)
        assert.equal(transfer.getTotalSize(), 100)
        assert.equal(transfer.getCompletedBytes(), 100)
        assert.equal(formatBatchDownloadSummary(partial).level, 'error')

        // Case 2: Channel drops on second item -> aborts third immediately
        const attempted: string[] = []
        const dropBackend: FileBackend = {
            ...backend,
            download: async (remotePath, child) => {
                attempted.push(remotePath)
                if (remotePath.endsWith('secret.log')) {
                    throw Object.assign(new Error('Serial connection closed'), { code: 'channel_lost' })
                }
                await child.write(new Uint8Array(child.getSize()))
                await child.completeDownload()
            },
        }
        const transfer2 = new FakeBatchTransfer()
        const aborted = await runBatchDownload(items, transfer2, dropBackend, {
            isActive: () => true,
            batchLabel: '3 items',
        })
        assert.equal(aborted.aborted, true)
        assert.deepEqual(attempted, ['/var/ok1.log', '/var/secret.log'])
        assert.equal(transfer2.isCancelled(), true)
    })

    it('separates case-colliding nested subdirectories on case-insensitive volumes and marks all-failed non-empty dirs as failed', async () => {
        // Case A: logs/App and logs/app on case-insensitive macOS volume must NOT merge
        const tree: Record<string, SFTPFile[]> = {
            '/remote/logs': [
                makeEntry('/remote/logs', 'App', { isDirectory: true }),
                makeEntry('/remote/logs', 'app', { isDirectory: true }),
            ],
            '/remote/logs/App': [makeEntry('/remote/logs/App', 'upper.txt', { size: 10 })],
            '/remote/logs/app': [makeEntry('/remote/logs/app', 'lower.txt', { size: 10 })],
        }
        const backend: FileBackend = {
            normalizePath: p => p,
            readdir: async p => tree[p] ?? [],
            stat: async () => { throw new Error('unused') },
            readlink: async () => '',
            mkdir: async () => undefined,
            rmdir: async () => undefined,
            unlink: async () => undefined,
            upload: async () => undefined,
            download: async (_p, child) => {
                await child.write(new Uint8Array(child.getSize()))
                await child.completeDownload()
            },
        }
        const ciTransfer = new FakeBatchTransfer([], true)
        const ciRes = await runBatchDownload([makeEntry('/remote', 'logs', { isDirectory: true })], ciTransfer, backend, {
            isActive: () => true,
            batchLabel: 'logs',
        })
        assert.equal(ciRes.succeededCount, 2)
        assert.deepEqual(ciTransfer.createdDirs, ['logs', 'logs/App', 'logs/app (1)'])
        assert.deepEqual(
            ciTransfer.createdFiles.map(f => f.relativePath).sort(),
            ['logs/App/upper.txt', 'logs/app (1)/lower.txt'],
        )

        // Case B: directory with 1 unreadable file (0 files succeeded) must fail (NOT green complete)
        const failBackend: FileBackend = {
            ...backend,
            readdir: async p => p === '/remote/locked-dir' ? [makeEntry('/remote/locked-dir', 'secret.bin', { size: 50 })] : [],
            download: async () => {
                throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
            },
        }
        const failTransfer = new FakeBatchTransfer()
        const failRes = await runBatchDownload([makeEntry('/remote', 'locked-dir', { isDirectory: true })], failTransfer, failBackend, {
            isActive: () => true,
            batchLabel: 'locked-dir',
        })
        assert.equal(failRes.succeededCount, 0)
        assert.equal(failRes.failed.length, 1)
        assert.equal(failTransfer.isComplete(), false)
        assert.equal(failTransfer.isCancelled(), true)

        // Case C: genuinely empty directory with 0 errors completes cleanly
        const emptyTransfer = new FakeBatchTransfer()
        const emptyRes = await runBatchDownload([makeEntry('/remote', 'empty-dir', { isDirectory: true })], emptyTransfer, failBackend, {
            isActive: () => true,
            batchLabel: 'empty-dir',
        })
        assert.equal(emptyRes.failed.length, 0)
        assert.equal(emptyTransfer.isComplete(), true)
    })
})

describe('batch delete guardrails and runBatchDelete', () => {
    it('builds safe warning confirm dialog defaulting to Cancel with directory warning and 5-item preview', () => {
        const items = [
            makeEntry('/var/log', 'old-logs', { isDirectory: true }),
            makeEntry('/var/log', 'current-link', { isSymlink: true }),
            makeEntry('/var/log', 'a.log'),
            makeEntry('/var/log', 'b.log'),
            makeEntry('/var/log', 'c.log'),
            makeEntry('/var/log', 'd.log'),
            makeEntry('/var/log', 'e.log'),
        ]
        const confirm = buildBatchDeleteConfirm(items, '/var/log', { isSerial: true })
        assert.equal(confirm.type, 'warning')
        assert.equal(confirm.defaultId, 1)
        assert.equal(confirm.cancelId, 1)
        assert.deepEqual(confirm.buttons, ['Delete 7 items', 'Cancel'])
        assert.match(confirm.message, /7 selected items/)
        assert.match(confirm.message, /1 directory and all their contents/)
        assert.match(confirm.detail ?? '', /old-logs\//)
        assert.match(confirm.detail ?? '', /current-link \(symlink - target preserved\)/)
        assert.match(confirm.detail ?? '', /\.\.\. and 2 more items/)
        assert.match(confirm.detail ?? '', /Location: \/var\/log/)
        assert.match(confirm.detail ?? '', /without sending Ctrl-C/)

        assert.equal(isUnsafeDeletePath('/'), true)
        assert.equal(isUnsafeDeletePath('///'), true)
        assert.equal(isUnsafeDeletePath('/var/../etc'), true)
        assert.equal(isUnsafeDeletePath('/var/log/a.log'), false)
    })

    it('deletes strictly serially post-order, never follows symlinks, isolates item errors, and stops on cancel or channel_lost', async () => {
        const ops: string[] = []
        const tree: Record<string, SFTPFile[]> = {
            '/work/dirA': [
                makeEntry('/work/dirA', 'child.txt'),
                makeEntry('/work/dirA', 'inner', { isDirectory: true }),
            ],
            '/work/dirA/inner': [
                makeEntry('/work/dirA/inner', 'leaf.txt'),
            ],
            '/work/target-dir': [
                makeEntry('/work/target-dir', 'must-survive.txt'),
            ],
        }
        const backend = {
            readdir: async (p: string) => {
                ops.push(`readdir:${p}`)
                return tree[p] ?? []
            },
            readlink: async () => {
                throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' })
            },
            unlink: async (p: string) => {
                ops.push(`unlink:${p}`)
                if (p === '/work/locked.txt') {
                    throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
                }
            },
            rmdir: async (p: string) => {
                ops.push(`rmdir:${p}`)
            },
        }

        const items = [
            makeEntry('/work', 'dirA', { isDirectory: true }),
            // Symlink pointing to /work/target-dir must ONLY unlink itself, never readdir target-dir
            makeEntry('/work', 'sym-to-dir', { isSymlink: true, isDirectory: false }),
            makeEntry('/work', 'locked.txt'),
            makeEntry('/work', 'ok.txt'),
            makeEntry('/', '', { isDirectory: true }), // unsafe root '/'
        ]
        const res = await runBatchDelete(items, backend, () => true)
        assert.deepEqual(ops, [
            'readdir:/work/dirA',
            'unlink:/work/dirA/child.txt',
            'readdir:/work/dirA/inner',
            'unlink:/work/dirA/inner/leaf.txt',
            'rmdir:/work/dirA/inner',
            'rmdir:/work/dirA',
            'unlink:/work/sym-to-dir',
            'unlink:/work/locked.txt',
            'unlink:/work/ok.txt',
        ])
        assert.equal(res.deletedCount, 3)
        assert.equal(res.failed.length, 2) // locked.txt + unsafe '/'
        assert.equal(res.cancelled, false)
        assert.equal(res.aborted, false)
        assert.equal(formatBatchDeleteSummary(res).level, 'error')

        // Mid-run cancel stops immediately before next item
        let allowContinue = true
        const cancelOps: string[] = []
        const cancelRes = await runBatchDelete(
            [makeEntry('/work', 'first.txt'), makeEntry('/work', 'second.txt'), makeEntry('/work', 'third.txt')],
            {
                readdir: async () => [],
                readlink: async () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }) },
                unlink: async p => {
                    cancelOps.push(p)
                    allowContinue = false
                },
                rmdir: async () => undefined,
            },
            () => allowContinue,
        )
        assert.deepEqual(cancelOps, ['/work/first.txt'])
        assert.equal(cancelRes.deletedCount, 1)
        assert.equal(cancelRes.cancelled, true)
        assert.equal(cancelRes.abortedCount, 2)

        // Channel loss aborts immediately
        const lostOps: string[] = []
        const lostRes = await runBatchDelete(
            [makeEntry('/work', 'one.txt'), makeEntry('/work', 'two.txt')],
            {
                readdir: async () => [],
                readlink: async () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }) },
                unlink: async p => {
                    lostOps.push(p)
                    throw Object.assign(new Error('Serial connection closed'), { code: 'channel_lost' })
                },
                rmdir: async () => undefined,
            },
            () => true,
        )
        assert.deepEqual(lostOps, ['/work/one.txt'])
        assert.equal(lostRes.aborted, true)
        assert.equal(lostRes.abortedCount, 2)
    })

    it('refuses recursion if a listed directory was replaced by a symlink before delete, and counts failures per top-level item', async () => {
        // Case 1: Directory replaced by symlink during confirmation dialog
        const touched: string[] = []
        const replacedRes = await runBatchDelete(
            [makeEntry('/work', 'swapped-dir', { isDirectory: true, isSymlink: false })],
            {
                readlink: async p => p === '/work/swapped-dir' ? '/work/protected-target' : '',
                readdir: async p => {
                    touched.push(`readdir:${p}`)
                    return [makeEntry('/work/swapped-dir', 'precious.txt')]
                },
                unlink: async p => { touched.push(`unlink:${p}`) },
                rmdir: async p => { touched.push(`rmdir:${p}`) },
            },
            () => true,
        )
        assert.deepEqual(touched, [])
        assert.equal(replacedRes.deletedCount, 0)
        assert.equal(replacedRes.failed.length, 1)
        assert.match(replacedRes.failed[0].message, /replaced after listing/)

        // Case 2: 1 directory with 2 locked child files + 1 deletable file -> deleted=1, failed=1 (totalTop=2)
        const tree: Record<string, SFTPFile[]> = {
            '/work/locked-dir': [
                makeEntry('/work/locked-dir', 'a.lock'),
                makeEntry('/work/locked-dir', 'b.lock'),
            ],
        }
        const countRes = await runBatchDelete(
            [
                makeEntry('/work', 'locked-dir', { isDirectory: true }),
                makeEntry('/work', 'good.txt'),
            ],
            {
                readlink: async () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }) },
                readdir: async p => tree[p] ?? [],
                unlink: async p => {
                    if (p.endsWith('.lock')) {
                        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
                    }
                },
                rmdir: async () => {
                    throw Object.assign(new Error('Directory not empty'), { code: 'ENOTEMPTY' })
                },
            },
            () => true,
        )
        assert.equal(countRes.totalTop, 2)
        assert.equal(countRes.deletedCount, 1)
        assert.equal(countRes.failed.length, 1)
        assert.equal(countRes.abortedCount, 0)
        const summary = formatBatchDeleteSummary(countRes)
        assert.match(summary.message, /Deleted 1 of 2 items \(1 failed\)/)
        assert.match(summary.message, /a\.lock: Permission denied/)
        assert.match(summary.message, /b\.lock: Permission denied/)
    })
})
