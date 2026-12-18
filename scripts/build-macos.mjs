#!/usr/bin/env node
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { build as builder } from 'electron-builder'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { patchAppBundleMachOUuids } from './coport/macho-uuid.mjs'
import * as vars from './vars.mjs'

process.env.ARCH = process.env.ARCH || process.arch
const outputDir = resolve(process.env.COPORT_BUILD_OUTPUT || 'dist')

// coport: This fork ships ad-hoc signed macOS packages, including PR builds.
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME']) {
    delete process.env[name]
}
process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
process.env.CSC_FOR_PULL_REQUEST = 'true'

const codesign = promisify(execFile)
const bundleId = 'io.github.uberprinz.coport'
async function signCoport ({ app }) {
    // coport: Give Electron main & helper binaries deterministic bundle-scoped LC_UUIDs
    // before ad-hoc signing so macOS Local Network privacy (nehelper UUID cache) never
    // collides with other Electron apps or legacy local.coport.app installs.
    patchAppBundleMachOUuids(app, bundleId)
    await codesign('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app])
    await codesign('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
}

builder({
    dir: true,
    mac: ['dmg', 'zip'],
    x64: process.env.ARCH === 'x86_64',
    arm64: process.env.ARCH === 'arm64',
    config: {
        extraMetadata: {
            version: vars.version,
        },
        forceCodeSigning: true,
        directories: { output: outputDir },
        ...(process.env.COPORT_ELECTRON_DIST ? { electronDist: process.env.COPORT_ELECTRON_DIST } : {}),
        mac: {
            identity: '-',
            sign: signCoport,
            notarize: false,
        },
        npmRebuild: process.env.ARCH !== 'arm64',
    },
    publish: 'never',
}).then(async artifacts => {
    const files = artifacts.map(file => basename(file)).filter(file => /\.(dmg|zip)$/.test(file)).sort()
    if (files.length !== 2 || !files[0].endsWith('.dmg') || !files[1].endsWith('.zip')) {
        throw new Error(`Expected one .dmg and one .zip in ${outputDir}, got ${files.join(', ')}`)
    }
    const lines = await Promise.all(files.map(async file => {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(join(outputDir, file))) {
            hash.update(chunk)
        }
        return `${hash.digest('hex')}  ${file}\n`
    }))
    await writeFile(join(outputDir, 'SHA256SUMS.txt'), lines.join(''))
}).catch(e => {
    console.error(e)
    process.exit(1)
})
