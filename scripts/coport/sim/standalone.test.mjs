import assert from 'node:assert/strict'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'
import semver from 'semver'
import { resolveCoportVersion } from '../version.mjs'
import '../../test-register.mjs'

const root = new URL('../../../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const exists = file => lstatSync(new URL(file, root), { throwIfNoEntry: false }) !== undefined

test('version: exact app tag produces a release', () => {
    const { version: baseVersion } = JSON.parse(read('app/package.json'))
    assert.match(baseVersion, /^\d+\.\d+\.\d+$/)
    assert.equal(semver.valid(baseVersion), baseVersion)
    assert.notEqual(baseVersion, '1.0.238')
    const tag = `v${baseVersion}`
    const expected = { version: baseVersion, channel: 'release', tag }
    assert.deepEqual(resolveCoportVersion({ baseVersion, ref: `refs/tags/${tag}`, tagsAtHead: [] }), expected)
    assert.deepEqual(resolveCoportVersion({ baseVersion, tagsAtHead: ['v1.0.238', tag] }), expected)
    assert.deepEqual(resolveCoportVersion({ baseVersion, ref: '', tagsAtHead: [tag] }), expected)
})

test('version: an explicit non-tag CI ref stays dev even with a matching HEAD tag', () => {
    for (const ref of ['refs/heads/main', 'refs/pull/8/merge']) {
        const dev = resolveCoportVersion({ baseVersion: '0.1.0', ref, tagsAtHead: ['v0.1.0'], shortSha: '01234567' })
        assert.deepEqual(dev, { version: '0.1.0-dev.g01234567', channel: 'dev', tag: null })
        assert.equal(semver.valid(dev.version), dev.version)
    }
})

test('version: an old local tag is ignored and missing SHA falls back to dev.local', () => {
    const input = { baseVersion: '0.1.0', tagsAtHead: ['v1.0.238'] }
    assert.deepEqual(resolveCoportVersion(input), { version: '0.1.0-dev.local', channel: 'dev', tag: null })
})

test('version: invalid base versions and mismatched CI tag refs fail with stable codes', () => {
    for (const baseVersion of ['0.1', '0.1.0-dev', '0.1.0+metadata', 'v0.1.0', '0.1.0\n', undefined]) {
        assert.throws(() => resolveCoportVersion({ baseVersion, tagsAtHead: [] }), { code: 'COPORT_VERSION_INVALID' })
    }
    assert.throws(() => resolveCoportVersion({
        baseVersion: '1.2.3', tagsAtHead: ['v1.2.3'], ref: 'refs/tags/v1.0.238',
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

test('identity: bundle ID is formalized to io.github.uberprinz.coport across packager, shim, and verification scripts', () => {
    const bundleId = 'io.github.uberprinz.coport'
    const builder = yaml.load(read('electron-builder.yml'))
    assert.equal(builder.appId, bundleId)
    assert.deepEqual(builder.protocols, [{ name: 'Coport URL', schemes: ['coport'] }])
    assert.equal(typeof builder.mac?.extendInfo?.NSLocalNetworkUsageDescription, 'string')
    assert.ok(builder.mac.extendInfo.NSLocalNetworkUsageDescription.trim().length > 0)

    const mainSwift = read('extras/coport-mcp/main.swift')
    assert.ok(mainSwift.includes(`"-b", "${bundleId}"`), 'extras/coport-mcp/main.swift should launch formalized bundle ID')
    assert.doesNotMatch(mainSwift, /local\.coport\.app/)

    for (const file of [
        'scripts/coport/install-macos.mjs',
        'scripts/coport/verify-release.mjs',
        'scripts/coport/smoke.mjs',
        'scripts/coport/sim/standalone_app.mjs',
    ]) {
        const content = read(file)
        assert.ok(content.includes(bundleId), `${file} should reference ${bundleId}`)
        assert.doesNotMatch(content, /local\.coport\.app/, `${file} should not retain local.coport.app`)
    }

    const main = read('app/lib/index.ts')
    assert.match(main, /setAsDefaultProtocolClient\(COPORT_URL_SCHEME/)
    assert.doesNotMatch(main, /setAsDefaultProtocolClient\(\s*['"]tabby['"]/)
    assert.match(main, /removeAsDefaultProtocolClient\('tabby'\)/)
})

test('mcp: get_view_state description transparently documents reserved null behavior and stays synced with wire fixture', () => {
    const mcpToolsSrc = read('app/lib/coport/mcpTools.ts')
    const fixture = JSON.parse(read('scripts/coport/sim/swift-mcp.json'))
    const fixtureTool = fixture.tools.find(entry => entry.name === 'get_view_state')
    assert.ok(fixtureTool, 'swift-mcp.json should include get_view_state')
    assert.match(fixtureTool.description, /log.*null/i)
    assert.match(fixtureTool.description, /reserved|compatibility/i)
    assert.ok(mcpToolsSrc.includes(`tool('get_view_state', '${fixtureTool.description}')`),
        'app/lib/coport/mcpTools.ts and scripts/coport/sim/swift-mcp.json must match get_view_state description')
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

function walkFiles (dirUrl, predicate, out = []) {
    for (const entry of readdirSync(dirUrl, { withFileTypes: true })) {
        const entryUrl = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dirUrl)
        if (entry.isDirectory()) {
            walkFiles(entryUrl, predicate, out)
        } else if (entry.isFile() && predicate(entry.name)) {
            out.push(entryUrl)
        }
    }
    return out
}

function stripTsComments (source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
        .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function readPngSize (fileUrl) {
    const buf = readFileSync(fileUrl)
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(signature), `invalid PNG header: ${fileURLToPath(fileUrl)}`)
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR')
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    }
}

test('brand: frontend templates, user-visible source, and locale files have zero unwhitelisted Tabby or forbidden upstream endpoints', async () => {
    const rootPath = fileURLToPath(root)
    const { builtinPlugins } = await import('../../vars.mjs')
    const forbiddenEndpoints = [
        'api.mixpanel.com', 'sentry.io', 'api.tabby.sh', 'app.tabby.sh', 'translate.tabby.sh',
        'tabby.sh/go', 'discord.gg', 'api.keygen.sh', 'eugeny.github.io', 'repos/eugeny/tabby', 'github.com/Eugeny/tabby',
    ]
    // Intentional compatibility retentions documented in docs/specs/coport-standalone.md
    const allowedTabbyPatterns = new Map([
        ['tabby-local/src/session.ts', [/TERM_PROGRAM:\s*'Tabby'/]],
        ['tabby-core/src/utils/coportConfigCompat.ts', [/'Tabby Default(?: Light)?'/]],
        ['tabby-electron/src/services/shellIntegration.service.ts', [
            /Software\\\\Classes\\\\.*\\\\shell\\\\(?:Tabby|Open Tabby here|Paste path into Tabby)/i,
            /value:\s*'(?:Open Tabby here|Paste path into Tabby)'/,
        ]],
    ])

    const targetFiles = [
        new URL('app/index.pug', root),
        new URL('locale/en-US.po', root),
        new URL('locale/zh-CN.po', root),
    ]
    for (const plugin of builtinPlugins) {
        const srcUrl = new URL(`${plugin}/src/`, root)
        if (existsSync(srcUrl)) {
            walkFiles(srcUrl, name => name.endsWith('.pug') || name.endsWith('.ts'), targetFiles)
        }
    }

    const unexpectedTabby = []
    const forbiddenHits = []

    for (const fileUrl of targetFiles) {
        const relPath = relative(rootPath, fileURLToPath(fileUrl)).replace(/\\/g, '/')
        const raw = readFileSync(fileUrl, 'utf8')
        const content = relPath.endsWith('.ts')
            ? stripTsComments(raw)
            : relPath.endsWith('.po')
                ? raw.split('\n').map(line => (line.startsWith('#') ? '' : line)).join('\n')
                : raw

        const lower = content.toLowerCase()
        for (const endpoint of forbiddenEndpoints) {
            if (lower.includes(endpoint.toLowerCase())) {
                forbiddenHits.push(`${relPath}: ${endpoint}`)
            }
        }

        const allowlist = allowedTabbyPatterns.get(relPath) ?? []
        const lines = content.split('\n')
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            if (!/\bTabby\b/.test(line)) {
                continue
            }
            if (allowlist.some(pattern => pattern.test(line))) {
                continue
            }
            unexpectedTabby.push(`${relPath}:${i + 1}: ${line.trim()}`)
        }
    }

    assert.deepEqual(unexpectedTabby, [], `Unexpected Tabby brand strings:\n${unexpectedTabby.join('\n')}`)
    assert.deepEqual(forbiddenHits, [], `Forbidden upstream endpoints found:\n${forbiddenHits.join('\n')}`)

    for (const splashOrLanding of [
        'app/index.pug',
        'tabby-core/src/components/welcomeTab.component.pug',
        'tabby-core/src/components/startPage.component.pug',
    ]) {
        const tpl = read(splashOrLanding)
        assert.match(tpl, /h1\.tabby-title Coport/, splashOrLanding)
        assert.doesNotMatch(tpl, /\bsup\b/, splashOrLanding)
    }

    const welcomeTpl = read('tabby-core/src/components/welcomeTab.component.pug')
    assert.doesNotMatch(welcomeTpl, /enableAnalytics/)
    const settingsTpl = read('tabby-settings/src/components/settingsTab.component.pug')
    assert.doesNotMatch(settingsTpl, /enableAnalytics|openDiscord|openTranslations/)
    assert.equal(exists('tabby-settings/src/services/configSync.service.ts'), false)
    assert.equal(exists('tabby-settings/src/components/configSyncSettingsTab.component.ts'), false)
    assert.equal(exists('tabby-settings/src/components/configSyncSettingsTab.component.pug'), false)
})

test('locale: locale directory contains only app.pot, en-US.po, and zh-CN.po matching COPORT_LANGUAGES', async () => {
    const entries = readdirSync(new URL('locale/', root)).sort()
    assert.deepEqual(entries, ['app.pot', 'en-US.po', 'zh-CN.po'])

    const { COPORT_LANGUAGES } = await import('../../../tabby-core/src/utils/coportLocale.ts')
    const poCodes = entries.filter(name => name.endsWith('.po')).map(name => name.replace(/\.po$/, ''))
    assert.deepEqual(COPORT_LANGUAGES.map(lang => lang.code), poCodes)

    const zhPo = read('locale/zh-CN.po')
    for (const requiredMsgId of [
        'Thank you for downloading Coport!',
        'Coport could not start with your plugins, so all third party plugins have been disabled in this session. The error was:',
        'No release notes yet',
        'Could not load release notes',
        'Open on GitHub',
    ]) {
        assert.ok(zhPo.includes(`msgid "${requiredMsgId}"`), `missing zh-CN translation for: ${requiredMsgId}`)
    }
})

test('plugins-and-assets: plugin manager drops tabby-web, mixpanel is removed, and Coport SVG/PNG brand assets are valid', () => {
    const pluginsTab = read('tabby-plugin-manager/src/components/pluginsSettingsTab.component.ts')
    const forceEnableMatch = pluginsTab.match(/const FORCE_ENABLE\s*=\s*\[([^\]]+)\]/)
    assert.ok(forceEnableMatch, 'FORCE_ENABLE declaration missing')
    assert.doesNotMatch(forceEnableMatch[1], /tabby-web/)

    const corePkg = JSON.parse(read('tabby-core/package.json'))
    assert.equal(corePkg.devDependencies?.mixpanel, undefined)
    assert.equal(corePkg.dependencies?.mixpanel, undefined)
    assert.doesNotMatch(read('tabby-core/yarn.lock'), /^mixpanel@/m)
    assert.equal(exists('tabby-core/node_modules/mixpanel'), false)

    for (const svgPath of ['app/assets/logo.svg', 'build/icons/icon.svg']) {
        const svg = read(svgPath)
        assert.match(svg, /viewBox="0 0 1024 1024"/, svgPath)
        assert.doesNotMatch(svg, /<image\b|data:image\//i, svgPath)
    }

    const expectedPngs = [
        ['app/assets/tray-darwinTemplate.png', 16, 16],
        ['app/assets/tray-darwinTemplate@2x.png', 32, 32],
        ['app/assets/tray-darwinHighlightTemplate.png', 16, 16],
        ['app/assets/tray-darwinHighlightTemplate@2x.png', 32, 32],
        ['app/assets/tray.png', 32, 32],
        ['build/icons/16x16.png', 16, 16],
        ['build/icons/32x32.png', 32, 32],
        ['build/icons/64x64.png', 64, 64],
        ['build/icons/128x128.png', 128, 128],
        ['build/icons/256x256.png', 256, 256],
        ['build/icons/512x512.png', 512, 512],
        ['build/icons/Icon-MacOS-512x512@2x.png', 1024, 1024],
    ]
    for (const [pngPath, width, height] of expectedPngs) {
        assert.equal(exists(pngPath), true, pngPath)
        assert.deepEqual(readPngSize(new URL(pngPath, root)), { width, height }, pngPath)
    }
})

test('docs: both README files describe Coport and link to the other language and license notices', async () => {
    const { COPORT_LINKS } = await import('../../../tabby-core/src/coportLinks.ts')
    const guide = [
        ['README.md', 'README.zh-CN.md', [
            'Capabilities', 'Comparison', 'Install on macOS', 'MCP clients', 'MCP Tools', 'Roadmap',
            'Coport URL protocol', 'Remote Working Directory Detection', 'Plugins', 'Privacy and offline use', 'License and credits',
        ], ['Shared serial', 'Serial file browser', 'zero telemetry']],
        ['README.zh-CN.md', 'README.md', [
            '核心能力', '方案对比', 'macOS 安装', 'MCP 客户端', 'MCP 工具清单', '路线图',
            'Coport URL 协议', '远程工作目录检测', '插件', '隐私与离线使用', '许可与致谢',
        ], ['共享串口', '串口文件浏览器', '零遥测']],
    ]
    for (const [file, sibling, headings, localizedTerms] of guide) {
        const content = read(file)
        for (const heading of headings) assert.ok(content.split('\n').includes(`## ${heading}`), `${file}: ${heading}`)
        for (const link of [sibling, 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
            assert.ok(content.includes(`](${link})`) && exists(link), `${file}: ${link}`)
        }
        for (const term of [
            ...localizedTerms, 'ADB', 'SSH/SFTP', 'Telnet', 'Finder', 'ad-hoc', 'quarantine',
            'io.github.uberprinz.coport', 'xattr -dr com.apple.quarantine',
            'npm run coport:install', 'Claude Code', 'Cursor', 'Codex',
            '/Applications/Coport.app/Contents/MacOS/coport-mcp', '--tabby',
            'open_serial', 'read_terminal', 'write_serial', 'prepare_shell', 'exec', 'get_view_state',
            'issues/9', 'issues/10', 'issues/11', 'issues/12',
            'coport://open?directory=', 'tabby://', 'tabby-plugin', 'Mixpanel', 'Sentry',
            'OSC 1337', 'OSC 7', 'MIT', 'GPL-3.0', 'Clink',
        ]) assert.ok(content.includes(term), `${file}: ${term}`)
    }
    const cwdHeading = guide[0][2][7]
    assert.equal(new URL(COPORT_LINKS.cwdDetectionDoc).hash, `#${cwdHeading.toLowerCase().replaceAll(' ', '-')}`)
})

test('repo-hygiene: issue templates welcome bilingual feedback, dependabot is throttled, and docs avoid personal paths', () => {
    for (const template of ['.github/ISSUE_TEMPLATE/issue-report.md', '.github/ISSUE_TEMPLATE/feature_request.md']) {
        const src = read(template)
        assert.doesNotMatch(src, /ENGLISH ONLY/i, template)
        assert.match(src, /English.*中文|中文.*English/i, template)
    }

    const dependabot = yaml.load(read('.github/dependabot.yml'))
    assert.equal(dependabot.version, 2)
    assert.ok(Array.isArray(dependabot.updates) && dependabot.updates.length > 0)
    for (const entry of dependabot.updates) {
        const scope = entry.directory ?? JSON.stringify(entry.directories)
        assert.notEqual(entry.schedule?.interval, 'daily', `dependabot entry for ${scope} should not run daily`)
        assert.ok((entry['open-pull-requests-limit'] ?? 0) <= 5, `dependabot PR limit for ${scope} should be <= 5`)
        assert.ok(entry.groups && Object.keys(entry.groups).length > 0, `dependabot entry for ${scope} should group updates`)
    }

    const docFiles = walkFiles(new URL('docs/', root), name => name.endsWith('.md') || name.endsWith('.txt'))
    const allowedUserDirs = new Set(['me', 'alice', 'bob', 'user', 'example', 'yourname'])
    for (const fileUrl of docFiles) {
        const content = readFileSync(fileUrl, 'utf8')
        const matches = [...content.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)]
        for (const match of matches) {
            assert.ok(allowedUserDirs.has(match[1].toLowerCase()),
                `Unexpected personal macOS home path "${match[0]}" in ${fileURLToPath(fileUrl)}`)
        }
    }
})

test('ci: standalone checks and signed artifacts gate tag-only releases', () => {
    const src = read('.github/workflows/build.yml')
    assert.doesNotMatch(src, /check-upstream-diff/)
    assert.deepEqual(readdirSync(new URL('.github/workflows/', root)), ['build.yml'])
    const { on, jobs } = yaml.load(src)
    assert.deepEqual(on.push.tags, ['v*'])
    assert.deepEqual(on.pull_request.branches, ['main'])
    const runs = id => jobs[id].steps.flatMap(step => step.run ?? []).join('\n')
    assert.match(runs('Lint'), /node --experimental-strip-types --test scripts\/coport\/sim\/standalone\.test\.mjs/)
    assert.equal(jobs['macOS-Build'].needs, 'Lint')
    assert.match(runs('macOS-Build'), /node scripts\/build-macos\.mjs[\s\S]*node scripts\/coport\/verify-release\.mjs dist[\s\S]*mv dist\/\*\.dmg dist\/\*\.zip dist\/SHA256SUMS\.txt artifact-macos\//)
    assert.equal(jobs.Release.needs, 'macOS-Build')
    assert.equal(jobs.Release.if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')")
    assert.match(runs('Release'), /gh release create .*--title "Coport \$TAG"/)
})

test('cleanup-m3: upstream readmes, repo metadata, workflows and screenshots are removed', () => {
    for (const file of [
        ...['de-DE', 'es-ES', 'id-ID', 'it-IT', 'ja-JP', 'ko-KR', 'pl-PL', 'pt-BR', 'ru-RU'].map(lang => `README.${lang}.md`),
        '.all-contributorsrc', '.github/FUNDING.yml', '.well-known', '.mergify.yml', '.github/stale.yml',
        '.github/workflows/docs.yml', '.github/workflows/release.yml', '.github/workflows/codeql-analysis.yml',
        'docs/kofi.png', 'docs/readme.png', 'docs/readme-ssh.png', 'docs/readme-terminal.png',
    ]) assert.equal(exists(file), false, file)
})

test('macos-local-network: Mach-O LC_UUID patching is deterministic, idempotent, and bundle-scoped across thin and fat binaries', async () => {
    const {
        deriveMachOUuid,
        formatUuid,
        patchMachOUuidBuffer,
        readMachOUuids,
    } = await import('../macho-uuid.mjs')

    function makeThinMachO64 (cputype, cpusubtype, uuidHex) {
        const buf = Buffer.alloc(64, 0)
        buf.writeUInt32LE(0xfeedfacf, 0) // MH_MAGIC_64
        buf.writeInt32LE(cputype, 4)
        buf.writeInt32LE(cpusubtype, 8)
        buf.writeUInt32LE(2, 12) // MH_EXECUTE
        buf.writeUInt32LE(1, 16) // ncmds
        buf.writeUInt32LE(24, 20) // sizeofcmds
        buf.writeUInt32LE(0x1b, 32) // LC_UUID
        buf.writeUInt32LE(24, 36) // cmdsize
        Buffer.from(uuidHex.replace(/-/g, ''), 'hex').copy(buf, 40)
        return buf
    }

    const upstreamUuid = '4C4C44C3-5555-3144-A15C-347B7FDCC1E9'
    const arm64Slice = makeThinMachO64(0x0100000c, 0, upstreamUuid)
    const patched = patchMachOUuidBuffer(arm64Slice, {
        bundleId: 'io.github.uberprinz.coport',
        relativePath: 'Contents/MacOS/Coport',
    })
    assert.equal(patched.length, 1)
    assert.equal(patched[0].previousUuid, upstreamUuid)
    assert.notEqual(patched[0].uuid, upstreamUuid)
    assert.ok(!patched[0].uuid.startsWith('4C4C44'))
    assert.equal(readMachOUuids(arm64Slice)[0].uuid, patched[0].uuid)

    // Idempotent across repeated patches
    const patchedAgain = patchMachOUuidBuffer(arm64Slice, {
        bundleId: 'io.github.uberprinz.coport',
        relativePath: 'Contents/MacOS/Coport',
    })
    assert.equal(patchedAgain[0].uuid, patched[0].uuid)

    // Distinct across bundle IDs and helper paths
    const legacyUuid = formatUuid(deriveMachOUuid({
        bundleId: 'local.coport.app',
        relativePath: 'Contents/MacOS/Coport',
        cputype: 0x0100000c,
        cpusubtype: 0,
    }))
    const helperUuid = formatUuid(deriveMachOUuid({
        bundleId: 'io.github.uberprinz.coport',
        relativePath: 'Contents/Frameworks/Coport Helper.app/Contents/MacOS/Coport Helper',
        cputype: 0x0100000c,
        cpusubtype: 0,
    }))
    assert.notEqual(patched[0].uuid, legacyUuid)
    assert.notEqual(patched[0].uuid, helperUuid)

    // Universal (FAT_MAGIC) binary patches every slice independently
    const s1 = makeThinMachO64(0x0100000c, 0, upstreamUuid)
    const s2 = makeThinMachO64(0x01000007, 3, upstreamUuid)
    const fatHeader = Buffer.alloc(8 + 20 * 2, 0)
    fatHeader.writeUInt32BE(0xcafebabe, 0)
    fatHeader.writeUInt32BE(2, 4)
    fatHeader.writeUInt32BE(fatHeader.length, 8 + 8)
    fatHeader.writeUInt32BE(s1.length, 8 + 12)
    fatHeader.writeUInt32BE(fatHeader.length + s1.length, 8 + 20 + 8)
    fatHeader.writeUInt32BE(s2.length, 8 + 20 + 12)
    const fat = Buffer.concat([fatHeader, s1, s2])
    const fatPatched = patchMachOUuidBuffer(fat, {
        bundleId: 'io.github.uberprinz.coport',
        relativePath: 'Contents/MacOS/Coport',
    })
    assert.equal(fatPatched.length, 2)
    assert.notEqual(fatPatched[0].uuid, fatPatched[1].uuid)
    assert.deepEqual(readMachOUuids(fat).map(s => s.uuid), fatPatched.map(s => s.uuid))
})
