#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import plist from 'plist'
import { verifyAppBundleMachOUuids } from './macho-uuid.mjs'
import { version } from '../vars.mjs'

const outputDir = resolve(process.argv[2] ?? 'dist')
const artifactNames = [`coport-${version}-macos-arm64.dmg`, `coport-${version}-macos-arm64.zip`]
const bundle = join(outputDir, 'mac-arm64', 'Coport.app')
const contents = join(bundle, 'Contents')
const resources = join(contents, 'Resources')
const plugins = join(resources, 'builtin-plugins')
const forbiddenEndpoints = [
    'api.mixpanel.com', 'sentry.io', 'api.tabby.sh', 'app.tabby.sh', 'translate.tabby.sh',
    'tabby.sh/go', 'discord.gg', 'api.keygen.sh', 'eugeny.github.io', 'repos/eugeny/tabby', 'github.com/Eugeny/tabby',
]

function check (name, expected, actual) {
    const pass = JSON.stringify(actual) === JSON.stringify(expected)
    console[pass ? 'log' : 'error'](`[verify] ${name} ${pass ? 'PASS' : 'FAIL'} expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`)
    if (!pass) {
        process.exitCode = 1
    }
    return pass
}

function existsAs (path, type) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat?.[type]() === true
}

function run (executable, args, cwd) {
    const result = spawnSync(executable, args, { cwd, encoding: 'utf8' })
    return {
        status: result.status,
        stdout: result.stdout,
        output: [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
    }
}

function checkCommand (name, executable, args, cwd) {
    const result = run(executable, args, cwd)
    if (!check(name, 0, result.status)) {
        console.error(result.output)
    }
}

function checkSignature (name, path, flags) {
    checkCommand(name, '/usr/bin/codesign', ['--verify', ...flags, '--strict', path])
    const details = run('/usr/bin/codesign', ['--display', '--verbose=2', path])
    check(`${name} ad-hoc`, true, details.status === 0 && /^Signature=adhoc$/m.test(details.output))
}

function checkEndpoints (asar) {
    const appFiles = listPackage(asar).map(file => file.replace(/^\//, '')).filter(file => /^dist\/[^/]+\.js$/.test(file))
    check('app.asar dist JS present', true, appFiles.length > 0)

    function scan (file, buffer) {
        // Latin-1 keeps each character offset equal to its byte offset in the bundle.
        const content = buffer.toString('latin1').toLowerCase()
        let matches = 0
        for (const endpoint of forbiddenEndpoints) {
            const needle = endpoint.toLowerCase()
            for (let offset = content.indexOf(needle); offset !== -1; offset = content.indexOf(needle, offset + needle.length)) {
                console.error(`[verify] endpoint FAIL file=${file} endpoint=${endpoint} offset=${offset}`)
                matches++
            }
        }
        return matches
    }

    let matches = 0
    for (const file of appFiles) {
        matches += scan(`app.asar/${file}`, extractFile(asar, file))
    }
    const builtinNames = readdirSync(plugins, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name.startsWith('tabby-'))
        .map(entry => entry.name)
    check('built-in plugin directories present', true, builtinNames.length > 0)
    for (const name of builtinNames) {
        const dist = join(plugins, name, 'dist')
        for (const entry of readdirSync(dist, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith('.js')) {
                const path = join(dist, entry.name)
                matches += scan(relative(resources, path), readFileSync(path))
            }
        }
    }
    check('forbidden endpoints', 0, matches)
}

try {
    check('Coport.app directory', true, existsAs(bundle, 'isDirectory'))
    for (const name of artifactNames) {
        check(name, true, existsAs(join(outputDir, name), 'isFile'))
    }
    const checksumPath = join(outputDir, 'SHA256SUMS.txt')
    if (check('SHA256SUMS.txt file', true, existsAs(checksumPath, 'isFile'))) {
        const sums = readFileSync(checksumPath, 'utf8')
        const lines = sums.split('\n')
        const layout = lines.length === 3 && lines[2] === '' && artifactNames.every((name, index) =>
            /^[0-9a-f]{64}$/.test(lines[index].slice(0, 64)) && lines[index].slice(64) === `  ${name}`,
        )
        if (check('SHA256SUMS.txt format and order', true, layout)) {
            checkCommand('artifact checksums', '/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS.txt'], outputDir)
        }
    }
    checkSignature('Coport.app signature', bundle, ['--deep'])
    checkSignature('coport-mcp signature', join(contents, 'MacOS', 'coport-mcp'), [])

    const infoResult = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', join(contents, 'Info.plist')])
    if (check('Info.plist readable', 0, infoResult.status)) {
        const info = plist.parse(infoResult.stdout)
        check('CFBundleIdentifier', 'io.github.uberprinz.coport', info.CFBundleIdentifier)
        check('CFBundleShortVersionString', version, info.CFBundleShortVersionString)
        check('CFBundleURLSchemes', ['coport'], info.CFBundleURLTypes?.flatMap(type => type.CFBundleURLSchemes ?? []) ?? [])
        check('NSHumanReadableCopyright', 'Copyright © 2026 Coport contributors', info.NSHumanReadableCopyright)
        check('NSLocalNetworkUsageDescription present', true, typeof info.NSLocalNetworkUsageDescription === 'string' && info.NSLocalNetworkUsageDescription.trim().length > 0)
    } else {
        console.error(infoResult.output)
    }

    const uuidChecks = verifyAppBundleMachOUuids(bundle, 'io.github.uberprinz.coport')
    check('Mach-O executable LC_UUID count >= 1', true, uuidChecks.length >= 1)
    for (const entry of uuidChecks) {
        const allMatch = entry.slices.length > 0 && entry.slices.every(slice => slice.matches)
        check(`LC_UUID ${entry.relativePath}`, true, allMatch)
    }

    for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
        check(`Resources/${name}`, true, existsAs(join(resources, name), 'isFile'))
    }
    for (const name of ['extras/clink', 'extras/automator-workflows', 'builtin-plugins/tabby-web']) {
        check(`Resources/${name} present`, false, lstatSync(join(resources, name), { throwIfNoEntry: false }) !== undefined)
    }
    checkEndpoints(join(resources, 'app.asar'))
} catch (error) {
    console.error(`[verify] release FAIL ${error.message}`)
    process.exitCode = 1
}
