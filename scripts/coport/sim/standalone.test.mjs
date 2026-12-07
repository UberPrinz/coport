import assert from 'node:assert/strict'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import yaml from 'js-yaml'
import semver from 'semver'
import { resolveCoportVersion } from '../version.mjs'
import '../../test-register.mjs'

const root = new URL('../../../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const exists = file => lstatSync(new URL(file, root), { throwIfNoEntry: false }) !== undefined

test('version: exact app tag produces a release', () => {
    const { version: baseVersion } = JSON.parse(read('app/package.json'))
    assert.equal(baseVersion, '0.1.0')
    const tag = `v${baseVersion}`
    const expected = { version: baseVersion, channel: 'release', tag }
    assert.deepEqual(resolveCoportVersion({ baseVersion, ref: `refs/tags/${tag}`, tagsAtHead: [] }), expected)
    assert.deepEqual(resolveCoportVersion({ baseVersion, tagsAtHead: ['v1.0.238', tag] }), expected)
})

test('version: an old local tag is ignored and development versions are valid SemVer', () => {
    const input = { baseVersion: '0.1.0', ref: 'refs/pull/8/merge', tagsAtHead: ['v1.0.238'] }
    const dev = resolveCoportVersion({ ...input, shortSha: '01234567' })
    assert.deepEqual(dev, { version: '0.1.0-dev.g01234567', channel: 'dev', tag: null })
    assert.equal(semver.valid(dev.version), dev.version)
    assert.deepEqual(resolveCoportVersion(input), { version: '0.1.0-dev.local', channel: 'dev', tag: null })
})

test('version: invalid base versions and mismatched CI tag refs fail with stable codes', () => {
    for (const baseVersion of ['0.1', '0.1.0-dev', '0.1.0+metadata', 'v0.1.0', '0.1.0\n', undefined]) {
        assert.throws(() => resolveCoportVersion({ baseVersion, tagsAtHead: [] }), { code: 'COPORT_VERSION_INVALID' })
    }
    assert.throws(() => resolveCoportVersion({
        baseVersion: '0.1.0', tagsAtHead: ['v0.1.0'], ref: 'refs/tags/v1.0.238',
    }), { code: 'COPORT_TAG_MISMATCH' })
})

test('protocol: supports Coport scheme, command casing and typed options', async () => {
    const { COPORT_URL_SCHEME, isCoportURL, parseCoportURL } = await import('../../../app/lib/urlHandler.ts')
    assert.equal(COPORT_URL_SCHEME, 'coport')
    assert.ok(isCoportURL('COPORT://OPEN'))
    assert.ok(!isCoportURL('tabby://open'))
    assert.equal(parseCoportURL('tabby://open'), null)
    assert.deepEqual(parseCoportURL('COPORT:///OPEN?directory=%2Ftest&new-tab=&split=true'), {
        _: ['open'], directory: '/test', 'new-tab': true, newTab: true, split: true,
    })
    assert.deepEqual(parseCoportURL('coport://quickconnect?providerId=ssh&query=board'), {
        _: ['quickConnect'], providerId: 'ssh', query: 'board',
    })
    assert.deepEqual(parseCoportURL('coport://run?command=echo%20%22one%20two%22'), { _: ['run'], command: ['echo', 'one two'] })
    assert.equal(parseCoportURL('coport://unknown?directory=%2Fprivate'), null)
    assert.equal(parseCoportURL('coport://[broken'), null)
})

test('protocol: packager declares only Coport and startup registers the shared scheme', () => {
    const builder = yaml.load(read('electron-builder.yml'))
    assert.deepEqual(builder.protocols, [{ name: 'Coport URL', schemes: ['coport'] }])
    const main = read('app/lib/index.ts')
    assert.match(main, /setAsDefaultProtocolClient\(COPORT_URL_SCHEME/)
    assert.doesNotMatch(main, /setAsDefaultProtocolClient\(\s*['"]tabby['"]/)
    assert.match(main, /removeAsDefaultProtocolClient\('tabby'\)/)
})

test('cli: help starts with Coport and retains commands and flags', async () => {
    const { renderCliHelp } = await import('../../../app/lib/cli.ts')
    const help = await renderCliHelp('0.1.0')
    assert.equal(help.split('\n')[0], 'coport [command] [arguments]')
    for (const command of ['open', 'run', 'profile', 'paste', 'recent', 'quickConnect']) {
        assert.match(help, new RegExp(`^\\s+coport ${command} `, 'm'))
    }
    for (const flag of ['--debug', '--hidden', '--version', '--help']) {
        assert.ok(help.includes(flag), flag)
    }
    assert.doesNotMatch(help, /\btabby\b/i)
})

test('help-menu: Website opens the shared Coport repository link', async () => {
    const { COPORT_LINKS } = await import('../../../tabby-core/src/coportLinks.ts')
    const { buildHelpMenu } = await import('../../../app/lib/coport/helpMenu.ts')
    const opened = []
    const menu = buildHelpMenu(url => opened.push(url))
    assert.equal(menu.role, 'help')
    menu.submenu.find(item => item.label === 'Website').click()
    assert.equal(COPORT_LINKS.website, 'https://github.com/UberPrinz/coport')
    assert.deepEqual(opened, [COPORT_LINKS.website])
})

test('license: notices retain original and Coport attributions and document Clink exclusion', () => {
    const license = read('LICENSE')
    assert.match(license, /Copyright \(c\) 2017 Tabby Developers/)
    assert.match(license, /Copyright \(c\) 2026 Coport contributors/)
    const notices = read('THIRD_PARTY_NOTICES.md')
    for (const component of ['Tabby', 'Electron', 'Angular', 'xterm.js', 'node-pty', 'serialport', 'MCP SDK', 'Font Awesome', 'Source Sans Pro', 'Source Code Pro']) {
        assert.ok(notices.includes(component), component)
    }
    assert.match(notices, /Clink.*GPL-3\.0.*macOS packages exclude Clink/)
    const builder = yaml.load(read('electron-builder.yml'))
    assert.ok(builder.extraResources.includes('LICENSE'))
    assert.ok(builder.extraResources.includes('THIRD_PARTY_NOTICES.md'))
    assert.ok(builder.extraResources.find(entry => entry.from === 'extras').filter.includes('!clink/**'))
})

test('cleanup-m1: retired modules and scripts are absent and built-in plugin paths exist', async () => {
    for (const path of [
        'web', 'tabby-web', 'tabby-web-demo', 'firebase.json', 'snap', 'extras/automator-workflows',
        'node_modules/tabby-web', 'app/dev-app-update.yml', 'app/lib/sentry.ts', 'scripts/coport/check-upstream-diff.mjs',
        'scripts/sentry-upload.mjs', 'scripts/publish-plugins.mjs', 'scripts/build-docs.mjs', 'typedoc.mjs',
    ]) {
        assert.equal(exists(path), false, path)
    }
    const { allPackages, builtinPlugins } = await import('../../vars.mjs')
    assert.equal(allPackages, builtinPlugins)
    assert.ok(!builtinPlugins.includes('tabby-web'))
    for (const plugin of builtinPlugins) {
        assert.ok(existsSync(new URL(`${plugin}/package.json`, root)), plugin)
    }
})
