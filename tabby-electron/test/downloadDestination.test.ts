import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
    allocateUniqueFilePath,
    commitFileWithoutOverwrite,
    createUniqueDirectory,
    formatConflictName,
    resolveInsideBase,
} from '../src/utils/downloadDestination'
import { DirectoryDownload, FileDownload, FileTransfer } from '../../tabby-core/src/api/platform'
import { TransfersMenuComponent } from '../../tabby-core/src/components/transfersMenu.component'

class DummyFileDownload extends FileDownload {
    constructor (private reveal: string, private size: number) {
        super()
        this.setTotalSize(size)
    }
    getName (): string { return 'a.bin' }
    getSize (): number { return this.size }
    getRevealPath (): string { return this.reveal }
    async write (buf: Uint8Array): Promise<void> { this.increaseProgress(buf.length) }
    close (): void { /* noop */ }
}

class DummyDirectoryDownload extends DirectoryDownload {
    constructor (private reveal: string, size: number) {
        super()
        this.setTotalSize(size)
        this.setPendingCommit(true)
    }
    getName (): string { return '3 items' }
    getSize (): number { return this.getTotalSize() }
    getRevealPath (): string { return this.reveal }
    addProgress (bytes: number): void { this.increaseProgress(bytes) }
    async createDirectory (): Promise<void> { /* noop */ }
    async createFile (): Promise<FileDownload> { throw new Error('unused') }
    close (): void { /* noop */ }
}

describe('downloadDestination (conflict renaming and POSIX non-overwrite commit)', () => {
    it('formats conflict names for normal files, dotfiles, multi-extension files, extensionless files, and directories', () => {
        assert.equal(formatConflictName('app.log', 1, false), 'app (1).log')
        assert.equal(formatConflictName('app.log', 2, false), 'app (2).log')
        assert.equal(formatConflictName('.bashrc', 1, false), '.bashrc (1)')
        assert.equal(formatConflictName('.env.local', 1, false), '.env (1).local')
        assert.equal(formatConflictName('archive.tar.gz', 1, false), 'archive.tar (1).gz')
        assert.equal(formatConflictName('README', 1, false), 'README (1)')
        assert.equal(formatConflictName('logs', 1, true), 'logs (1)')
        assert.equal(formatConflictName('v1.2.3', 1, true), 'v1.2.3 (1)')
        assert.equal(formatConflictName('app.log', 0, false), 'app.log')
    })

    it('rejects path traversal outside basePath', () => {
        const base = '/tmp/coport-dest'
        assert.throws(() => resolveInsideBase(base, '../escape.txt'), /Refusing access outside/)
        assert.throws(() => resolveInsideBase(base, '/etc/passwd'), /Refusing access outside/)
    })

    it('creates unique directories atomically without overwriting existing folders', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coport-dest-dir-'))
        try {
            const reserved = new Set<string>()
            await fs.mkdir(path.join(root, 'logs'))
            await fs.writeFile(path.join(root, 'logs', 'keep.txt'), 'original')

            const first = await createUniqueDirectory(root, 'logs', reserved)
            assert.equal(first.relativePath, 'logs (1)')
            assert.equal(await fs.readFile(path.join(root, 'logs', 'keep.txt'), 'utf8'), 'original')

            const [second, third] = await Promise.all([
                createUniqueDirectory(root, 'logs', reserved),
                createUniqueDirectory(root, 'logs', reserved),
            ])
            const rels = [second.relativePath, third.relativePath].sort()
            assert.deepEqual(rels, ['logs (2)', 'logs (3)'])
        } finally {
            await fs.rm(root, { recursive: true, force: true })
        }
    })

    it('commits downloaded files via link+unlink without overwriting pre-existing, external-race, or concurrent files', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coport-dest-file-'))
        try {
            const reserved = new Set<string>()
            await fs.writeFile(path.join(root, 'app.log'), 'EXISTING-CONTENT')

            // 1. Pre-existing conflict allocates app (1).log and preserves original bytes
            const allocated = await allocateUniqueFilePath(root, 'app.log', reserved)
            assert.equal(allocated.relativePath, 'app (1).log')
            const tmp1 = path.join(root, '.coport-download-tmp1')
            await fs.writeFile(tmp1, 'NEW-CONTENT-1')
            const committed1 = await commitFileWithoutOverwrite(tmp1, allocated.fullPath, reserved)
            assert.equal(path.basename(committed1), 'app (1).log')
            assert.equal(await fs.readFile(path.join(root, 'app.log'), 'utf8'), 'EXISTING-CONTENT')
            assert.equal(await fs.readFile(committed1, 'utf8'), 'NEW-CONTENT-1')
            await assert.rejects(() => fs.lstat(tmp1), { code: 'ENOENT' })

            // 2. External process creates target file AFTER allocateUniqueFilePath and BEFORE commit
            const lateAlloc = await allocateUniqueFilePath(root, 'late.log', reserved)
            assert.equal(lateAlloc.relativePath, 'late.log')
            await fs.writeFile(lateAlloc.fullPath, 'EXTERNAL-WINNER')
            const tmp2 = path.join(root, '.coport-download-tmp2')
            await fs.writeFile(tmp2, 'DOWNLOAD-SAFE')
            const committed2 = await commitFileWithoutOverwrite(tmp2, lateAlloc.fullPath, reserved)
            assert.equal(path.basename(committed2), 'late (1).log')
            assert.equal(await fs.readFile(lateAlloc.fullPath, 'utf8'), 'EXTERNAL-WINNER')
            assert.equal(await fs.readFile(committed2, 'utf8'), 'DOWNLOAD-SAFE')

            // 3. Two concurrent commits racing on the exact same preferredFullPath both survive with zero overwrite
            const raceTarget = path.join(root, 'race.bin')
            const tmpA = path.join(root, '.coport-download-tmpA')
            const tmpB = path.join(root, '.coport-download-tmpB')
            await fs.writeFile(tmpA, 'PAYLOAD-A')
            await fs.writeFile(tmpB, 'PAYLOAD-B')
            const [resA, resB] = await Promise.all([
                commitFileWithoutOverwrite(tmpA, raceTarget),
                commitFileWithoutOverwrite(tmpB, raceTarget),
            ])
            assert.notEqual(resA, resB)
            const names = [path.basename(resA), path.basename(resB)].sort()
            assert.deepEqual(names, ['race (1).bin', 'race.bin'])
            const contents = (await Promise.all([fs.readFile(resA, 'utf8'), fs.readFile(resB, 'utf8')])).sort()
            assert.deepEqual(contents, ['PAYLOAD-A', 'PAYLOAD-B'])
            const entries = await fs.readdir(root)
            assert.equal(entries.some(name => name.startsWith('.coport-download-')), false)
        } finally {
            await fs.rm(root, { recursive: true, force: true })
        }
    })
})

describe('TransfersMenuComponent directory/batch transfer fixes', () => {
    it('recognizes DirectoryDownload as download, guards zero-size progress, and reveals via getRevealPath', () => {
        const revealed: string[] = []
        const menu = new TransfersMenuComponent(
            { store: { appearance: { vibrancy: false } } } as any,
            { showItemInFolder: (p: string) => revealed.push(p) } as any,
            { instant: (s: string) => s } as any,
        )

        const fileTransfer = new DummyFileDownload('/tmp/out/a.bin', 100)
        const dirTransfer = new DummyDirectoryDownload('/tmp/out/first.log', 0)

        assert.equal(menu.isDownload(fileTransfer), true)
        assert.equal(menu.isDownload(dirTransfer), true)

        // Zero-size pending transfer must not be NaN or prematurely 100%
        assert.equal(dirTransfer.isComplete(), false)
        assert.equal(menu.getProgress(dirTransfer), 0)

        // Aggregate progress clamps cleanly and reaches 100% when completed
        dirTransfer.setTotalSize(200)
        dirTransfer.addProgress(50)
        assert.equal(menu.getProgress(dirTransfer), 25)
        dirTransfer.setPendingCommit(false)
        dirTransfer.setCompleted(true)
        assert.equal(dirTransfer.isComplete(), true)

        // Zero-size completed transfer shows 100%
        const emptyDone = new DummyDirectoryDownload('/tmp/out/empty-dir', 0)
        emptyDone.setPendingCommit(false)
        emptyDone.setCompleted(true)
        assert.equal(menu.getProgress(emptyDone), 100)

        menu.showTransfer(dirTransfer)
        menu.showTransfer(fileTransfer)
        const legacyTransfer = { filePath: '/tmp/out/legacy.bin' } as unknown as FileTransfer
        menu.showTransfer(legacyTransfer)
        assert.deepEqual(revealed, ['/tmp/out/first.log', '/tmp/out/a.bin', '/tmp/out/legacy.bin'])
    })
})
