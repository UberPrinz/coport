import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { COPORT_LINKS } from '../src/coportLinks.ts'
import { COPORT_LANGUAGES, isCoportLanguage, resolveCoportLanguage } from '../src/utils/coportLocale.ts'
import { normalizeCoportConfig } from '../src/utils/coportConfigCompat.ts'
import { HomeBaseService } from '../src/services/homeBase.service.ts'

function createMockStorage (initial: Record<string, string> = {}) {
    const map = new Map<string, string>(Object.entries(initial))
    return {
        getItem (key: string): string | null {
            return map.has(key) ? map.get(key)! : null
        },
        setItem (key: string, value: string): void {
            map.set(key, String(value))
        },
        removeItem (key: string): void {
            map.delete(key)
        },
        keys (): string[] {
            return [...map.keys()]
        },
    }
}

describe('COPORT_LINKS', () => {
    it('points all public links to UberPrinz/coport', () => {
        assert.equal(COPORT_LINKS.repository, 'https://github.com/UberPrinz/coport')
        assert.equal(COPORT_LINKS.newIssue, 'https://github.com/UberPrinz/coport/issues/new')
        assert.equal(COPORT_LINKS.releases, 'https://github.com/UberPrinz/coport/releases')
        assert.equal(COPORT_LINKS.releasesApi, 'https://api.github.com/repos/UberPrinz/coport/releases')
        assert.equal(COPORT_LINKS.latestReleaseApi, 'https://api.github.com/repos/UberPrinz/coport/releases/latest')
        assert.equal(COPORT_LINKS.website, 'https://github.com/UberPrinz/coport')
        assert.equal(COPORT_LINKS.cwdDetectionDoc, 'https://github.com/UberPrinz/coport#remote-working-directory-detection')
    })
})

describe('resolveCoportLanguage', () => {
    it('exposes only English and Simplified Chinese in COPORT_LANGUAGES', () => {
        assert.deepEqual(COPORT_LANGUAGES, [
            { code: 'en-US', name: 'English' },
            { code: 'zh-CN', name: '简体中文' },
        ])
        assert.equal(isCoportLanguage('en-US'), true)
        assert.equal(isCoportLanguage('zh-CN'), true)
        assert.equal(isCoportLanguage('ja-JP'), false)
        assert.equal(isCoportLanguage(null), false)
    })

    it('returns configured value when it is supported', () => {
        assert.deepEqual(resolveCoportLanguage('en-US', ['zh-CN']), { code: 'en-US', reason: 'configured' })
        assert.deepEqual(resolveCoportLanguage('zh-CN', ['en-US']), { code: 'zh-CN', reason: 'configured' })
    })

    it('falls back to en-US for unsupported non-empty configured values', () => {
        for (const legacy of ['ja-JP', 'zh-TW', 'en-GB', 'de-DE']) {
            assert.deepEqual(resolveCoportLanguage(legacy, ['zh-CN']), { code: 'en-US', reason: 'fallback' })
        }
    })

    it('matches navigator languages in order when configured is empty', () => {
        assert.deepEqual(resolveCoportLanguage(null, ['zh-CN']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(undefined, ['zh-Hans-CN', 'en-US']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage('', ['zh-TW']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['zh']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['zh_HK']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['en-GB', 'zh-CN']), { code: 'en-US', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['en']), { code: 'en-US', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['ja-JP', 'zh-Hans-CN']), { code: 'zh-CN', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, ['ja-JP', 'fr-FR']), { code: 'en-US', reason: 'auto' })
        assert.deepEqual(resolveCoportLanguage(null, []), { code: 'en-US', reason: 'auto' })
    })
})

describe('normalizeCoportConfig', () => {
    it('renames legacy default color schemes idempotently without bumping version or deleting legacy fields', () => {
        const colors = ['#000000', '#ffffff']
        const lightColors = ['#111111', '#eeeeee']
        const config = {
            version: 8,
            enableAnalytics: true,
            language: 'ja-JP',
            configSync: {
                host: 'https://example.invalid',
                token: 'secret-token',
                auto: true,
            },
            terminal: {
                colorScheme: { name: 'Tabby Default', colors },
                lightColorScheme: { name: 'Tabby Default Light', colors: lightColors },
            },
        }

        const first = normalizeCoportConfig(config)
        assert.deepEqual(first, { colorSchemeRenamed: true, lightColorSchemeRenamed: true })
        assert.equal(config.terminal.colorScheme.name, 'Coport Default')
        assert.equal(config.terminal.lightColorScheme.name, 'Coport Default Light')
        assert.deepEqual(config.terminal.colorScheme.colors, colors)
        assert.deepEqual(config.terminal.lightColorScheme.colors, lightColors)
        assert.equal(config.version, 8)
        assert.equal(config.enableAnalytics, true)
        assert.equal(config.language, 'ja-JP')
        assert.deepEqual(config.configSync, { host: 'https://example.invalid', token: 'secret-token', auto: true })

        const second = normalizeCoportConfig(config)
        assert.deepEqual(second, { colorSchemeRenamed: false, lightColorSchemeRenamed: false })
        assert.equal(config.terminal.colorScheme.name, 'Coport Default')
        assert.equal(config.terminal.lightColorScheme.name, 'Coport Default Light')
    })

    it('leaves custom schemes and non-object inputs untouched', () => {
        const custom = {
            version: 8,
            terminal: {
                colorScheme: { name: 'Solarized Dark' },
                lightColorScheme: { name: 'Solarized Light' },
            },
        }
        assert.deepEqual(normalizeCoportConfig(custom), { colorSchemeRenamed: false, lightColorSchemeRenamed: false })
        assert.equal(custom.terminal.colorScheme.name, 'Solarized Dark')
        assert.equal(custom.terminal.lightColorScheme.name, 'Solarized Light')
        assert.deepEqual(normalizeCoportConfig(null), { colorSchemeRenamed: false, lightColorSchemeRenamed: false })
    })
})

describe('HomeBaseService', () => {
    it('clears legacy analytics storage keys without logging UUIDs and routes all links to Coport', () => {
        const secretUuid = '11111111-2222-3333-4444-555555555555'
        const storage = createMockStorage({
            analyticsUserID: secretUuid,
            installEventSent: 'true',
            unrelatedKey: 'keep-me',
        })
        const previousWindow = (globalThis as any).window
        ;(globalThis as any).window = { localStorage: storage }

        try {
            const openedUrls: string[] = []
            const infoLogs: string[] = []
            const warnLogs: string[] = []
            const logService = {
                create: () => ({
                    info: (...args: any[]) => infoLogs.push(args.join(' ')),
                    warn: (...args: any[]) => warnLogs.push(args.join(' ')),
                    debug () {},
                    error () {},
                    log () {},
                }),
            } as any
            const config = {
                store: {
                    enableAnalytics: true,
                    enableWelcomeTab: false,
                    terminal: { frontend: 'xterm-webgl' },
                },
            } as any
            const platform = {
                getAppVersion: () => '0.1.0',
                getOSRelease: () => '26.0.0',
                openExternal: async (url: string) => { openedUrls.push(url) },
            } as any
            const hostApp = { platform: 'macOS' } as any
            const bootstrapData = {
                installedPlugins: [
                    { name: 'core', isBuiltin: true },
                    { name: 'coport-fixture', isBuiltin: false },
                ],
            } as any

            const service = new HomeBaseService(config, platform, hostApp, bootstrapData, logService)

            assert.equal(service.appVersion, '0.1.0')
            assert.equal(service.mixpanel, null)
            assert.equal(service.mixpanel?.track?.('x'), undefined)
            assert.equal(storage.getItem('analyticsUserID'), null)
            assert.equal(storage.getItem('installEventSent'), null)
            assert.equal(storage.getItem('unrelatedKey'), 'keep-me')
            assert.equal(infoLogs.length, 1)
            assert.match(infoLogs[0], /\[coport-homebase\] cleared legacy analytics keys count=2/)
            assert.ok(!infoLogs[0].includes(secretUuid))

            service.openGitHub()
            service.reportBug()
            service.openDiscord()
            service.openTranslations()
            service.enableAnalytics()

            assert.equal(openedUrls[0], COPORT_LINKS.repository)
            assert.ok(openedUrls[1].startsWith(`${COPORT_LINKS.newIssue}?body=`))
            const decodedBody = decodeURIComponent(openedUrls[1].slice(`${COPORT_LINKS.newIssue}?body=`.length))
            assert.match(decodedBody, /Version: 0\.1\.0/)
            assert.match(decodedBody, /Plugins: coport-fixture/)
            assert.match(decodedBody, /Frontend: xterm-webgl/)
            assert.equal(openedUrls[2], COPORT_LINKS.repository)
            assert.equal(openedUrls[3], COPORT_LINKS.repository)

            assert.equal(storage.getItem('analyticsUserID'), null)
            assert.equal(storage.getItem('installEventSent'), null)
            assert.deepEqual(service.getAnalyticsProperties(), {})
            assert.equal(warnLogs.length, 3)
            assert.match(warnLogs[0], /deprecated openDiscord\(\)/)
            assert.match(warnLogs[1], /deprecated openTranslations\(\)/)
            assert.match(warnLogs[2], /deprecated enableAnalytics\(\)/)

            const secondService = new HomeBaseService(config, platform, hostApp, bootstrapData, logService)
            assert.equal(secondService.mixpanel, null)
            assert.match(infoLogs[1], /\[coport-homebase\] cleared legacy analytics keys count=0/)
        } finally {
            if (previousWindow === undefined) {
                delete (globalThis as any).window
            } else {
                ;(globalThis as any).window = previousWindow
            }
        }
    })
})
