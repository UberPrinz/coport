import { Injectable, Inject, Optional } from '@angular/core'
import { ConfigService } from './config.service'
import { LogService, Logger } from './log.service'
import { PlatformService } from '../api/platform'
import { BOOTSTRAP_DATA, BootstrapData } from '../api/mainProcess'
import { HostAppService } from '../api/hostApp'
import { COPORT_LINKS } from '../coportLinks'

const LEGACY_ANALYTICS_STORAGE_KEYS = ['analyticsUserID', 'installEventSent'] as const

@Injectable({ providedIn: 'root' })
export class HomeBaseService {
    appVersion: string
    mixpanel: any = null
    private logger?: Logger

    /** @hidden */
    constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private hostApp: HostAppService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
        @Optional() log?: LogService,
    ) {
        this.appVersion = platform.getAppVersion()
        this.logger = log?.create('coport-homebase')
        this.clearLegacyAnalyticsStorage()
    }

    openGitHub (): void {
        this.platform.openExternal(COPORT_LINKS.repository)
    }

    /** @deprecated Kept for third-party Tabby plugin compatibility; opens Coport repository instead. */
    openDiscord (): void {
        this.logger?.warn('[coport-homebase] deprecated openDiscord()')
        this.platform.openExternal(COPORT_LINKS.repository)
    }

    /** @deprecated Kept for third-party Tabby plugin compatibility; opens Coport repository instead. */
    openTranslations (): void {
        this.logger?.warn('[coport-homebase] deprecated openTranslations()')
        this.platform.openExternal(COPORT_LINKS.repository)
    }

    reportBug (): void {
        let body = `Version: ${this.appVersion}\n`
        body += `Platform: ${this.hostApp.platform} ${process.arch} ${this.platform.getOSRelease()}\n`
        const plugins = this.bootstrapData.installedPlugins.filter(x => !x.isBuiltin).map(x => x.name)
        body += `Plugins: ${plugins.join(', ') || 'none'}\n`
        body += `Frontend: ${this.config.store.terminal?.frontend}\n\n`
        this.platform.openExternal(`${COPORT_LINKS.newIssue}?body=${encodeURIComponent(body)}`)
    }

    /** @deprecated Telemetry has been removed in Coport; kept as a no-op for plugin compatibility. */
    enableAnalytics (): void {
        this.logger?.warn('[coport-homebase] deprecated enableAnalytics()')
    }

    /** @deprecated Telemetry has been removed in Coport; always returns an empty object. */
    getAnalyticsProperties (): Record<string, string> {
        return {}
    }

    private clearLegacyAnalyticsStorage (): void {
        let clearedCount = 0
        try {
            const storage = typeof window !== 'undefined' ? window.localStorage : undefined
            if (storage) {
                for (const key of LEGACY_ANALYTICS_STORAGE_KEYS) {
                    if (storage.getItem(key) !== null) {
                        storage.removeItem(key)
                        clearedCount++
                    }
                }
            }
        } catch {
            // Ignore restricted storage environments.
        }
        this.logger?.info(`[coport-homebase] cleared legacy analytics keys count=${clearedCount}`)
    }
}
