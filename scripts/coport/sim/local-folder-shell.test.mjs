import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import yaml from 'js-yaml'
import plist from 'plist'
import { parseArgs } from '../../../app/lib/cli.ts'
import { listRecentSubdirectories } from '../../../app/lib/coport/localDirectoryService.ts'
import { acceptsExternalOpen, createOpenDirectoryArgv, createOpenFileBatcher, createPendingOpenPaths, deliverToOpenWindow, resolveLocalDirectoryPaths } from '../../../app/lib/coport/openPathQueue.ts'
import { areCoportWorkflowsInstalled, COPORT_WORKFLOW_NAMES, installCoportWorkflows, removeCoportWorkflows } from '../../../tabby-electron/src/utils/coportWorkflows.ts'

function fixture (t, root = tmpdir()) {
    const directory = mkdtempSync(join(realpathSync(root), 'coport-local-folder-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    return directory
}

const require = createRequire(import.meta.url)
const { DOMParser } = createRequire(require.resolve('plist'))('@xmldom/xmldom')

function readWorkflowPlist (file) {
    const xml = readFileSync(file, 'utf8')
    const doc = new DOMParser({ onError: (level, message) => assert.fail(level + ': ' + message) }).parseFromString(xml, 'application/xml')
    assert.equal(doc.documentElement.tagName, 'plist')
    assert.equal(doc.documentElement.getAttribute('version'), '1.0')
    assert.deepEqual(Array.from(doc.documentElement.childNodes).filter(node => node.nodeType === 1).map(node => node.tagName), ['dict'])
    const parsed = plist.parse(xml)
    if (process.platform === 'darwin') {
        const native = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', file], { encoding: 'utf8' })
        assert.deepEqual(parsed, JSON.parse(native))
    }
    return parsed
}

test('directory paths preserve special characters, expand home and fall back from ordinary files', async t => {
    const cwd = fixture(t)
    const directory = join(cwd, '空格 & both \' " quotes\n')
    const file = join(directory, 'notes.txt')
    mkdirSync(directory)
    writeFileSync(file, '')
    const homeDir = fixture(t, homedir())
    const paths = ['空格 & both \' " quotes\n', file, '~', '~/' + homeDir.split('/').at(-1)]
    const resolved = await resolveLocalDirectoryPaths({ paths, cwd, allowFileParent: true })
    assert.deepEqual(resolved, { directories: [directory, homedir(), join(homedir(), homeDir.split('/').at(-1))], truncatedCount: 0, errors: [] })

    const result = await resolveLocalDirectoryPaths({ paths: [file, '', 'absent', join(file, 'child')], cwd, allowFileParent: false })
    assert.deepEqual(result.directories, [])
    assert.deepEqual(result.errors.map(error => error.reason), ['not_directory', 'empty', 'not_found', 'not_directory'])
    assert.ok(result.errors.every(error => error.message))
})

test('directory path limits count only unique valid directories and never exceed five', async t => {
    const cwd = fixture(t)
    const paths = Array.from({ length: 8 }, (_, i) => join(cwd, String(i)))
    paths.forEach(path => mkdirSync(path))
    const missing = join(cwd, 'missing')
    const request = { paths: [paths[0], ...paths, missing, missing], cwd, allowFileParent: true }
    for (const maxCount of [undefined, 9]) {
        const failures = []
        const result = await resolveLocalDirectoryPaths({ ...request, maxCount }, path => failures.push(path))
        assert.deepEqual(result.directories, paths.slice(0, 5))
        assert.equal(result.truncatedCount, 3)
        assert.equal(result.errors[0].reason, 'not_found')
        assert.equal(result.errors.length, 1)
        assert.deepEqual(failures, [missing])
    }
    assert.equal((await resolveLocalDirectoryPaths({ ...request, maxCount: 2 })).truncatedCount, 6)
})

test('parent segments follow symlinks through the filesystem before resolving directories or file parents', async t => {
    const cwd = fixture(t)
    const parent = join(cwd, 'target')
    mkdirSync(join(parent, 'child'), { recursive: true })
    writeFileSync(join(parent, 'notes'), '')
    symlinkSync(join(parent, 'child'), join(cwd, 'link'))
    const paths = ['link/..', cwd + '/link/../notes', './link']
    if (process.platform === 'darwin') {
        paths.push('/var/..', '/var/../etc/hosts')
    }
    const result = await resolveLocalDirectoryPaths({ paths, cwd, allowFileParent: true })
    const expected = [parent, join(cwd, 'link')]
    if (process.platform === 'darwin') {
        expected.push('/private', '/private/etc')
    }
    assert.deepEqual(result, { directories: expected, truncatedCount: 0, errors: [] })
    const noFallback = await resolveLocalDirectoryPaths({
        paths: ['link/../notes', 'absent/..'], cwd, allowFileParent: false,
    })
    assert.deepEqual(noFallback.errors.map(error => error.reason), ['not_directory', 'not_found'])
})

test('chmod 000 directories report permission denied for opens and Downloads scans', async t => {
    const root = fixture(t)
    const locked = join(root, 'locked')
    mkdirSync(locked)
    writeFileSync(join(locked, 'file'), '')
    chmodSync(locked, 0o000)
    try {
        // On root-run CI, run the same read operations as a non-privileged user.
        const read = async () => [
            await resolveLocalDirectoryPaths({ paths: [locked, join(locked, 'file')], allowFileParent: true }),
            await listRecentSubdirectories(locked),
        ]
        let result
        if (process.getuid?.() === 0) {
            const pathModule = new URL('../../../app/lib/coport/openPathQueue.ts', import.meta.url)
            const scanModule = new URL('../../../app/lib/coport/localDirectoryService.ts', import.meta.url)
            chmodSync(root, 0o755)
            const input = [
                'import { resolveLocalDirectoryPaths } from ' + JSON.stringify(pathModule.href),
                'import { listRecentSubdirectories } from ' + JSON.stringify(scanModule.href),
                'const locked = process.argv[1]',
                'process.stdout.write(JSON.stringify([',
                '    await resolveLocalDirectoryPaths({ paths: [locked, locked + "/file"], allowFileParent: true }),',
                '    await listRecentSubdirectories(locked),',
                ']))',
            ].join('\n')
            result = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', input, locked], { uid: 65534, encoding: 'utf8' }))
        } else {
            result = await read()
        }
        const [resolved, scanned] = result
        assert.deepEqual(resolved.errors.map(error => error.reason), ['permission_denied', 'permission_denied'])
        assert.deepEqual({ ...scanned, scanDurationMs: 0 }, {
            available: false, reason: 'permission_denied', rootPath: locked, directories: [], scanDurationMs: 0,
        })
    } finally {
        chmodSync(locked, 0o700)
    }
})

test('open-file batches collect for 40 ms and cold startup drains pending paths once', async () => {
    const batches = []
    const pending = createPendingOpenPaths()
    const openFiles = createOpenFileBatcher(paths => {
        batches.push(paths)
        pending.append(paths)
    })
    openFiles.enqueue('/finder/first')
    assert.deepEqual(batches, [])
    await delay(5)
    openFiles.enqueue('/finder/second')
    await openFiles.whenIdle()
    assert.deepEqual(batches, [['/finder/first', '/finder/second']])

    openFiles.enqueue('/finder/third')
    await openFiles.whenIdle()
    const { initialPaths, followUpPaths } = pending.take(false)
    assert.deepEqual(createOpenDirectoryArgv(initialPaths), ['Coport', 'open', '/finder/first', '/finder/second', '/finder/third'])
    assert.deepEqual(followUpPaths, [])
    assert.deepEqual(pending.take(false), { initialPaths: [], followUpPaths: [] })

    pending.append(['/finder/while-cli-starts'])
    assert.deepEqual(pending.take(true), { initialPaths: [], followUpPaths: ['/finder/while-cli-starts'] })
})

test('external paths bypass a closing window and retry after destruction before readiness or during delivery', async () => {
    const closing = { isClosing: true, isDestroyed: () => false, waitForReadyOrClosing: () => Promise.resolve() }
    const starting = { ...closing, isClosing: false, destroyed: false, isDestroyed () { return this.destroyed } }
    starting.waitForReadyOrClosing = async () => { starting.destroyed = true }
    const confirming = { ...closing, isClosing: false }
    confirming.waitForReadyOrClosing = async () => { confirming.isClosing = true }
    const dispatchFailure = { ...closing, isClosing: false }
    const interrupted = { ...closing, isClosing: false }
    const cancelled = { ...closing }
    const discovered = [closing, starting, confirming, dispatchFailure, interrupted, cancelled]
    const paths = ['/first', '/second']
    const calls = []
    const delivered = await deliverToOpenWindow(
        () => {
            const window = discovered.find(acceptsExternalOpen)
            discovered.splice(discovered.indexOf(window), 1)
            return window
        },
        async window => {
            calls.push({ window, paths })
            if (window === dispatchFailure) {
                window.isDestroyed = () => true
                throw new Error('WebContents destroyed')
            }
            if (window === interrupted) {
                window.isDestroyed = () => true
                cancelled.isClosing = false
                return undefined
            }
            return paths
        },
    )
    assert.equal(delivered, paths)
    assert.deepEqual(calls, [dispatchFailure, interrupted, cancelled].map(window => ({ window, paths })))
    assert.deepEqual(discovered, [closing])
})

test('Downloads scans 500 mixed entries, ignores nested files and broken links, and returns the latest 20', async t => {
    const root = fixture(t)
    const epoch = 1700000000
    for (let i = 0; i < 48; i++) {
        const folder = join(root, 'folder-' + String(i).padStart(2, '0'))
        mkdirSync(folder)
        mkdirSync(join(folder, 'nested'))
        utimesSync(join(folder, 'nested'), epoch + 1000, epoch + 1000)
        utimesSync(folder, epoch, epoch + (i === 46 ? 47 : i))
    }
    for (let i = 0; i < 450; i++) {
        writeFileSync(join(root, 'file-' + i), '')
    }
    mkdirSync(join(root, '.hidden'))
    symlinkSync(join(root, 'missing'), join(root, 'broken'))
    const result = await listRecentSubdirectories(root, { limit: 50 })
    t.diagnostic('500 entries scanned in ' + result.scanDurationMs.toFixed(2) + ' ms')
    assert.equal(result.available, true)
    assert.equal(result.reason, null)
    assert.ok(result.scanDurationMs <= 100)
    assert.deepEqual(result.directories.map(entry => entry.name), [
        'folder-46', 'folder-47',
        ...Array.from({ length: 18 }, (_, i) => 'folder-' + (45 - i)),
    ])
    assert.ok(result.directories.every(entry => entry.path === join(root, entry.name)))
    assert.equal(result.directories[0].mtimeMs, (epoch + 47) * 1000)

    symlinkSync(join(root, 'folder-47'), join(root, 'alias'))
    symlinkSync(join(root, 'file-0'), join(root, 'linked-file'))
    assert.deepEqual((await listRecentSubdirectories(root, { limit: 1 })).directories.map(entry => entry.name), ['alias'])
    assert.equal((await listRecentSubdirectories(root)).directories.length, 20)
    const missing = await listRecentSubdirectories(join(root, 'missing'))
    assert.equal(missing.available, false)
    assert.equal(missing.reason, 'not_found')
    assert.deepEqual(missing.directories, [])
})

test('Finder Quick Actions install and refresh; shell scripts preserve selection order and exact file parents', async t => {
    const root = fixture(t)
    const services = join(root, 'Library', 'Services')
    const app = join(root, '测试 & <quotes \' ">\nCoport.app')
    const originalTabby = join(services, 'Open Tabby here.workflow')
    mkdirSync(originalTabby, { recursive: true })
    writeFileSync(join(originalTabby, 'marker'), 'keep me')

    assert.equal(areCoportWorkflowsInstalled(services), false)
    const workflows = installCoportWorkflows(app, services)
    assert.deepEqual(workflows, COPORT_WORKFLOW_NAMES.map(name => join(services, name)))
    assert.equal(areCoportWorkflowsInstalled(services), true)

    const getCommand = workflow => {
        const info = join(workflow, 'Contents', 'Info.plist')
        const document = join(workflow, 'Contents', 'document.wflow')
        for (const file of [info, document]) {
            assert.doesNotMatch(readFileSync(file, 'utf8'), /Tabby\.app/)
        }
        const service = readWorkflowPlist(info).NSServices
        assert.equal(service.length, 1)
        assert.equal(service[0].NSMenuItem.default, COPORT_WORKFLOW_NAMES[workflows.indexOf(workflow)].slice(0, -'.workflow'.length))
        assert.deepEqual(service[0].NSSendFileTypes, ['public.item'])
        const extracted = readWorkflowPlist(document)
        assert.equal(extracted.workflowMetaData.workflowTypeIdentifier, 'com.apple.Automator.servicesMenu')
        assert.equal(extracted.workflowMetaData.serviceInputTypeIdentifier, 'com.apple.Automator.fileSystemObject')
        const parameters = extracted.actions[0].action.ActionParameters
        assert.equal(parameters.inputMethod, 1)
        execFileSync('/bin/sh', ['-n'], { input: parameters.COMMAND_STRING })
        return parameters.COMMAND_STRING
    }
    const [openCommand, pasteCommand] = workflows.map(getCommand)
    const missingDocument = join(workflows[1], 'Contents', 'document.wflow')
    rmSync(missingDocument)
    assert.equal(areCoportWorkflowsInstalled(services), false)
    mkdirSync(missingDocument)
    assert.throws(() => installCoportWorkflows(app, services))
    assert.equal(areCoportWorkflowsInstalled(services), false)
    rmSync(missingDocument, { recursive: true })
    writeFileSync(missingDocument, '')
    assert.equal(areCoportWorkflowsInstalled(services), false)
    installCoportWorkflows(app, services)
    const selectedFolder = join(root, 'first folder 中文')
    const fileParent = join(root, 'file parent \' "\n')
    const selectedFile = join(fileParent, 'a file.txt')
    mkdirSync(selectedFolder)
    mkdirSync(fileParent)
    writeFileSync(selectedFile, '')

    const capture = join(root, 'capture-open')
    writeFileSync(capture, '#!/bin/sh\nprintf "%s\\0" "$@"\n', { mode: 0o700 })
    const output = execFileSync('/bin/sh', ['-c', openCommand.replace('/usr/bin/open', '"$CAPTURE_OPEN"'), 'quick-action', selectedFolder, selectedFile], {
        env: { ...process.env, CAPTURE_OPEN: capture },
        encoding: 'utf8',
    })
    assert.deepEqual(output.split('\0'), ['-a', app, selectedFolder, fileParent, ''])

    const fakeExecutable = join(app, 'Contents', 'MacOS', 'Coport')
    const pasteCapture = join(root, 'pasted-args')
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(fakeExecutable, '#!/bin/sh\nprintf "%s\\0" "$@" > "$PASTE_CAPTURE.tmp"\nmv "$PASTE_CAPTURE.tmp" "$PASTE_CAPTURE"\n', { mode: 0o700 })
    execFileSync('/bin/sh', ['-c', pasteCommand, 'quick-action', selectedFile], {
        env: { ...process.env, PASTE_CAPTURE: pasteCapture },
    })
    for (let i = 0; i < 100 && !existsSync(pasteCapture); i++) {
        await delay(10)
    }
    assert.deepEqual(readFileSync(pasteCapture, 'utf8').split('\0'), ['paste', '--escape', selectedFile, ''])

    assert.deepEqual(installCoportWorkflows(app, services), workflows)
    assert.deepEqual(workflows.map(getCommand), [openCommand, pasteCommand])
    const moved = join(root, 'Moved Coport.app')
    installCoportWorkflows(moved, services)
    assert.ok(getCommand(workflows[0]).includes(moved))
    removeCoportWorkflows(services)
    removeCoportWorkflows(services)
    assert.equal(areCoportWorkflowsInstalled(services), false)
    assert.ok(workflows.every(workflow => !existsSync(workflow)))
    assert.equal(readFileSync(join(originalTabby, 'marker'), 'utf8'), 'keep me')
})

test('open CLI accepts multiple directories, flags and the default cwd', () => {
    const options = parseArgs(['Coport', 'open', 'dir1', 'dir2', '--split'], '/cwd')
    assert.deepEqual(options._, ['open'])
    assert.deepEqual(options.directory, ['dir1', 'dir2'])
    assert.equal(options.split, true)
    const newTab = parseArgs(['/Applications/node tools/Coport.app/Contents/MacOS/Coport', 'open', 'dir1', '--new-tab'], '/cwd')
    assert.deepEqual(newTab.directory, ['dir1'])
    assert.equal(newTab.newTab, true)
    assert.deepEqual(parseArgs(['Coport', 'open'], '/cwd').directory, ['/cwd'])
    assert.deepEqual(parseArgs(['/usr/bin/node', 'app', 'open', '/with 空格'], '/cwd').directory, ['/with 空格'])
    assert.deepEqual(parseArgs(['Coport', 'open', '--', '-foo'], '/cwd').directory, ['-foo'])
    assert.deepEqual(parseArgs(['Coport', 'open', '/a', '--', '-foo', '/b'], '/cwd').directory, ['/a', '-foo', '/b'])
    const literal = parseArgs(['Coport', 'open', '--split', '/a', '--new-tab', '--', '-foo', '/b', '007', '--split'], '/cwd')
    assert.deepEqual(literal._, ['open'])
    assert.deepEqual(literal.directory, ['/a', '-foo', '/b', '007', '--split'])
    assert.equal(literal.split, true)
    assert.equal(literal.newTab, true)
})

test('Coport links retain literal directory strings and repeated values form a batch', async () => {
    await import('../../test-register.mjs')
    const { isCoportURL, parseCoportURL } = await import('../../../app/lib/urlHandler.ts')
    const first = '/path with spaces/中文'
    const second = '/quotes \' " and newline\n'
    const link = new URL('coport://open')
    assert.equal(isCoportURL(link.href), true)
    link.searchParams.append('directory', first)
    assert.equal(parseCoportURL(link.href).directory, first)
    link.searchParams.append('directory', second)
    link.searchParams.set('new-tab', 'true')
    assert.deepEqual(parseCoportURL(link.href), { _: ['open'], directory: [first, second], 'new-tab': true, newTab: true })
    const legacy = link.href.replace('coport:', 'tabby:')
    assert.equal(isCoportURL(legacy), false)
    assert.equal(parseCoportURL(legacy), null)
})

test('macOS bundle declares the folder document type as an alternate viewer', () => {
    const config = yaml.load(readFileSync(new URL('../../../electron-builder.yml', import.meta.url), 'utf8'))
    assert.deepEqual(config.mac.extendInfo.CFBundleDocumentTypes, [{
        CFBundleTypeName: 'Folder', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.folder'],
    }])
})
