/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import * as yaml from 'js-yaml'
import { debounce } from 'utils-decorators/dist/esm/debounce/debounce'
import { Component, ElementRef, Inject, Input, HostBinding, Injector, NgZone, ViewChild } from '@angular/core'
import {
    ConfigService,
    BaseTabComponent,
    HostAppService,
    Platform,
    HomeBaseService,
    NotificationsService,
    PlatformService,
    HostWindowService,
    AppService,
    LocaleService,
    TranslateService,
} from 'tabby-core'

import { SettingsTabProvider } from '../api'
import { ReleaseNotesComponent } from './releaseNotesTab.component'

/** @hidden */
@Component({
    selector: 'settings-tab',
    templateUrl: './settingsTab.component.pug',
    styleUrls: [
        './settingsTab.component.scss',
    ],
})
export class SettingsTabComponent extends BaseTabComponent {
    @Input() activeTab: string
    Platform = Platform
    configDefaults: any
    configFile: string
    isShellIntegrationInstalled = false
    updatingShellIntegration = false
    showConfigDefaults = false
    allLanguages = LocaleService.allLanguages
    @HostBinding('class.pad-window-controls') padWindowControls = false
    @ViewChild('shellIntegrationCheckbox') shellIntegrationCheckbox?: ElementRef<HTMLInputElement>
    private shellIntegrationSyncSeq = 0
    private pendingShellIntegrationRefresh = false
    private isDestroyed = false

    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        public hostWindow: HostWindowService,
        public homeBase: HomeBaseService,
        public platform: PlatformService,
        public locale: LocaleService,
        private app: AppService,
        private notifications: NotificationsService,
        private zone: NgZone,
        @Inject(SettingsTabProvider) public settingsProviders: SettingsTabProvider[],
        private translate: TranslateService,
        injector: Injector,
    ) {
        super(injector)
        this.setTitle(this.translate.instant(_('Settings')))
        this.settingsProviders = config.enabledServices(this.settingsProviders)
        this.settingsProviders = this.settingsProviders.filter(x => !!x.getComponentType())
        this.settingsProviders.sort((a, b) => a.weight - b.weight + a.title.localeCompare(b.title))

        this.configDefaults = yaml.dump(config.getDefaults())

        const onConfigChange = () => {
            this.configFile = config.readRaw()
            this.padWindowControls = hostApp.platform === Platform.macOS
                && config.store.appearance.tabsLocation !== 'top'
        }

        this.subscribeUntilDestroyed(config.changed$, onConfigChange)
        this.subscribeUntilDestroyed(this.platform.shellIntegrationChanged$, () => {
            void this.refreshShellIntegrationState()
        })
        onConfigChange()
    }

    async ngOnInit () {
        await this.refreshShellIntegrationState()
    }

    async toggleShellIntegration (checkbox: HTMLInputElement) {
        if (this.updatingShellIntegration) {
            return
        }
        this.updatingShellIntegration = true
        this.pendingShellIntegrationRefresh = false
        ++this.shellIntegrationSyncSeq
        const targetInstalled = checkbox.checked
        try {
            if (targetInstalled) {
                await this.platform.installShellIntegration()
            } else {
                await this.platform.uninstallShellIntegration()
            }
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            this.notifications.error(
                this.translate.instant(_('Failed to update shell integration')),
                detail,
            )
        } finally {
            let installed = this.isShellIntegrationInstalled
            try {
                installed = await this.platform.isShellIntegrationInstalled()
            } catch {
                // Keep previous state only if reading disk status also fails.
            }
            ++this.shellIntegrationSyncSeq
            if (!this.isTabDestroyed()) {
                this.zone.run(() => {
                    this.isShellIntegrationInstalled = installed
                    checkbox.checked = installed
                    this.updatingShellIntegration = false
                })
                if (this.consumePendingShellIntegrationRefresh()) {
                    void this.refreshShellIntegrationState()
                }
            }
        }
    }

    ngOnDestroy () {
        this.isDestroyed = true
        this.config.save()
        super.ngOnDestroy()
    }

    private isTabDestroyed (): boolean {
        return this.isDestroyed
    }

    private consumePendingShellIntegrationRefresh (): boolean {
        if (!this.pendingShellIntegrationRefresh) {
            return false
        }
        this.pendingShellIntegrationRefresh = false
        return true
    }

    private isShellIntegrationRefreshStale (seq: number): boolean {
        return this.isDestroyed || seq !== this.shellIntegrationSyncSeq || this.updatingShellIntegration
    }

    private async refreshShellIntegrationState (): Promise<void> {
        if (this.isDestroyed) {
            return
        }
        if (this.updatingShellIntegration) {
            this.pendingShellIntegrationRefresh = true
            return
        }
        const seq = ++this.shellIntegrationSyncSeq
        try {
            const installed = await this.platform.isShellIntegrationInstalled()
            if (this.isShellIntegrationRefreshStale(seq)) {
                return
            }
            this.applyShellIntegrationState(installed)
        } catch {
            // Keep current UI state when status probe fails.
        }
    }

    private applyShellIntegrationState (installed: boolean, checkbox?: HTMLInputElement): void {
        this.zone.run(() => {
            this.isShellIntegrationInstalled = installed
            const targetCheckbox = checkbox ?? this.shellIntegrationCheckbox?.nativeElement
            if (targetCheckbox) {
                targetCheckbox.checked = installed
            }
        })
    }

    restartApp () {
        this.hostApp.relaunch()
    }

    @debounce(500)
    saveConfiguration (requireRestart?: boolean) {
        this.config.save()
        if (requireRestart) {
            this.config.requestRestart()
        }
    }

    saveConfigFile () {
        if (this.isConfigFileValid()) {
            this.config.writeRaw(this.configFile)
        }
    }

    showConfigFile () {
        this.platform.showItemInFolder(this.platform.getConfigPath()!)
    }

    isConfigFileValid () {
        try {
            yaml.load(this.configFile)
            return true
        } catch {
            return false
        }
    }

    // coport: There is no in-app update action.
    showReleaseNotes () {
        this.app.openNewTabRaw({
            type: ReleaseNotesComponent,
        })
    }
}
