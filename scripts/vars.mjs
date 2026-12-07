import * as path from 'path'
import * as fs from 'fs'
import { execFileSync } from 'node:child_process'
import { resolveCoportVersion } from './coport/version.mjs'

process.env.ARCH = ((process.env.ARCH || process.arch) === 'arm') ? 'armv7l' : (process.env.ARCH || process.arch)

import * as url from 'url'
const __dirname = url.fileURLToPath(new URL('.', import.meta.url))

const electronInfo = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../node_modules/electron/package.json')))

function readGit (...args) {
    try {
        return execFileSync('git', args, {
            cwd: path.resolve(__dirname, '..'),
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
    } catch {
        return ''
    }
}

const { version: baseVersion } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../app/package.json')))
const ref = process.env.GITHUB_REF
const tagsAtHead = readGit('tag', '--points-at', 'HEAD').split('\n').filter(Boolean)
const shortSha = readGit('rev-parse', '--short=8', 'HEAD').slice(0, 8) || undefined
const context = `[coport-version] base=${baseVersion} ref=${ref ?? '-'} tagsAtHead=${JSON.stringify(tagsAtHead)} sha=${shortSha ?? '-'}`
let resolved
try {
    resolved = resolveCoportVersion({ baseVersion, ref, tagsAtHead, shortSha })
} catch (error) {
    console.error(`${context} -> error=${error.code}`)
    throw error
}
export const { version } = resolved
console.log(`${context} -> version=${version} channel=${resolved.channel}`)

export const builtinPlugins = [
    'tabby-core',
    'tabby-settings',
    'tabby-terminal',
    'tabby-community-color-schemes',
    'tabby-ssh',
    'tabby-serial',
    'tabby-telnet',
    'tabby-local',
    'tabby-adb', // coport: Build after its Local and SSH dependencies.
    'tabby-electron',
    'tabby-plugin-manager',
    'tabby-linkifier',
    'tabby-auto-sudo-password',
]

export const allPackages = builtinPlugins

export const bundledModules = [
    '@angular',
    '@ng-bootstrap',
]
export const electronVersion = electronInfo.version
