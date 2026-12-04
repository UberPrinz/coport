import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import deepClone from 'clone-deep'
import { Injectable, Injector } from '@angular/core'
import {
    HostAppService,
    NewTabParameters,
    PartialProfile,
    Platform,
    ProfilesService,
    QuickConnectProfileProvider,
    SelectorOption,
    SelectorService,
    TranslateService,
    serialProfileIdForPort,
} from 'tabby-core'
import { SerialProfileSettingsComponent } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'
import { ActiveSerialSessionSummary, SerialService, StoredSerialPrefs } from './services/serial.service'
import {
    FormattedSerialPort,
    canonicalSerialPort,
    serialPortWeight,
} from './services/serialPorts'
import { BAUD_RATES, SerialProfile } from './api'

interface SerialParameterSource {
    baudrate: number
    databits: 5 | 6 | 7 | 8
    stopbits: 1 | 1.5 | 2
    parity: string
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
}

@Injectable({ providedIn: 'root' })
export class SerialProfilesService extends QuickConnectProfileProvider<SerialProfile> {
    id = 'serial'
    name = _('Serial')
    settingsComponent = SerialProfileSettingsComponent
    configDefaults = {
        options: {
            port: null,
            baudrate: null,
            databits: 8,
            stopbits: 1,
            parity: 'none',
            rtscts: false,
            xon: false,
            xoff: false,
            xany: false,
            inputMode: null,
            outputMode: null,
            inputNewlines: null,
            outputNewlines: null,
            scripts: [],
            slowSend: false,
            input: { backspace: 'backspace' },
        },
        clearServiceMessagesOnConnect: false,
    }

    private cachedPrefs: Record<string, StoredSerialPrefs> = {}
    private cachedActiveSessions = new Map<string, ActiveSerialSessionSummary>()

    constructor (
        private injector: Injector,
        private selector: SelectorService,
        private serial: SerialService,
        private hostApp: HostAppService,
        private translate: TranslateService,
    ) {
        super()
    }

    async getBuiltinProfiles (): Promise<SerialProfile[]> {
        return this.loadBuiltinProfiles(false)
    }

    async refreshBuiltinProfiles (): Promise<SerialProfile[]> {
        return this.loadBuiltinProfiles(true)
    }

    private async loadBuiltinProfiles (throwOnError: boolean): Promise<SerialProfile[]> {
        if (this.hostApp.platform === Platform.Web) {
            return [
                {
                    id: `serial:web`,
                    type: 'serial',
                    name: this.translate.instant('Serial connection'),
                    icon: 'fas fa-microchip',
                    isBuiltin: true,
                } as SerialProfile,
            ]
        }

        const [{ ports, activeSessions }, prefs] = await Promise.all([
            this.serial.listPortsWithState({ throwOnError }),
            this.serial.getDevicePrefs(),
        ])
        this.updateCaches(activeSessions, prefs)

        return [
            {
                id: `serial:template`,
                type: 'serial',
                name: this.translate.instant('Serial connection'),
                icon: 'fas fa-microchip',
                isBuiltin: true,
                isTemplate: true,
            } as SerialProfile,
            ...ports.map(p => this.buildBuiltinProfile(p)),
        ]
    }

    async getNewTabParameters (profile: SerialProfile): Promise<NewTabParameters<SerialTabComponent> | null> {
        const launchedFromRecent = this.injector.get(ProfilesService).isRecentProfileLaunch(profile)
        // ConfigProxy exposes options through accessors. A tab edits its own
        // values when switching targets or accepting another session's settings.
        profile = deepClone({ ...profile, options: { ...profile.options } })
        const rawPort = profile.options.port
        const canonicalPort = rawPort ? canonicalSerialPort(rawPort) : ''

        const isBuiltinOrUnsetBaud = Boolean(profile.isBuiltin || !profile.options.baudrate)
        let resolvedFromMemoryOrActive = false

        if (this.hostApp.platform !== Platform.Web && canonicalPort) {
            if (isBuiltinOrUnsetBaud) {
                const { activeSessions } = await this.serial.listPortsWithState()
                const active = activeSessions.find(session => canonicalSerialPort(session.canonicalPath || session.path) === canonicalPort)
                if (active) {
                    this.applySerialParams(profile, active.config)
                    resolvedFromMemoryOrActive = true
                } else {
                    const remembered = await this.serial.getDevicePrefs(canonicalPort)
                    if (remembered) {
                        this.applySerialParams(profile, remembered)
                        resolvedFromMemoryOrActive = true
                    }
                }
            } else if (launchedFromRecent) {
                const remembered = await this.serial.getDevicePrefs(canonicalPort)
                if (remembered) {
                    this.applySerialParams(profile, remembered)
                    resolvedFromMemoryOrActive = true
                }
            }
        }

        if (!profile.options.baudrate) {
            const rate = await this.selector.show<number>(
                this.translate.instant('Baud rate'),
                BAUD_RATES.map(x => ({
                    name: x.toString(), result: x, weight: x,
                })),
            ).catch(() => null)
            if (!rate) {
                return null
            }
            profile.options.baudrate = rate
        }

        return {
            type: SerialTabComponent,
            inputs: {
                profile,
                ...(resolvedFromMemoryOrActive ? { skipNonStandardBaudConfirm: true } : {}),
            },
        }
    }

    async openSerialQuickSelector (): Promise<void> {
        if (this.selector.active) {
            return
        }
        const profilesService = this.injector.get(ProfilesService)

        if (this.hostApp.platform === Platform.Web) {
            const webProfile = (await this.getBuiltinProfiles()).at(0)
            if (webProfile) {
                await profilesService.launchProfile(webProfile)
            }
            return
        }

        const buildOptions = async (throwOnError: boolean): Promise<SelectorOption<SerialProfile>[]> => {
            const [{ ports, activeSessions }, prefs] = await Promise.all([
                this.serial.listPortsWithState({ throwOnError }),
                this.serial.getDevicePrefs(),
            ])
            this.updateCaches(activeSessions, prefs)

            const options: SelectorOption<SerialProfile>[] = []
            for (const port of ports) {
                const profile = this.buildBuiltinProfile(port)
                const isBackgroundMcp = Boolean(port.activeSession && !port.activeSession.uiAttached && port.activeSession.mcpRefs > 0)
                if (!port.activeSession && profilesService.isProfileBlacklisted(profile)) {
                    continue
                }
                const canonical = canonicalSerialPort(port.name)
                const remembered = Object.prototype.hasOwnProperty.call(prefs, canonical) ? prefs[canonical] : undefined
                const descParts = [
                    port.description ?? '',
                    !port.activeSession && remembered ? `${remembered.baudrate} bps` : '',
                ].filter(Boolean)
                const orderMatch = /^\/dev\/(?:cu|tty)\.(wchusbserial|usbserial-)(.+)$/.exec(canonical)
                options.push({
                    key: canonical,
                    name: canonical,
                    description: descParts.join(' · ') || undefined,
                    group: isBackgroundMcp
                        ? this.translate.instant('Background sessions')
                        : this.translate.instant('Serial ports'),
                    icon: 'fas fa-microchip',
                    weight: isBackgroundMcp ? 0 : serialPortWeight(canonical),
                    ...(orderMatch ? {
                        searchOrderGroup: orderMatch[2],
                        searchOrderPriority: orderMatch[1] === 'wchusbserial' ? 0 : 1,
                    } : {}),
                    result: profile,
                })
            }
            return options
        }

        const selected = await this.selector.show<SerialProfile>(
            this.translate.instant('Select serial port'),
            await buildOptions(false),
            {
                onRefresh: () => buildOptions(true),
                refreshTooltip: this.translate.instant('Refresh serial ports (⌘R / F5)'),
            },
        ).catch(() => null)

        if (selected) {
            await profilesService.launchProfile(selected)
        }
    }

    getSuggestedName (profile: SerialProfile): string {
        return profile.options.port ? canonicalSerialPort(profile.options.port) : ''
    }

    getDescription (profile: SerialProfile): string {
        if (!profile.options.port) {
            return ''
        }
        const canonical = canonicalSerialPort(profile.options.port)
        const parts = [canonical]
        if (profile.options.baudrate) {
            parts.push(String(profile.options.baudrate))
        } else {
            const active = this.cachedActiveSessions.get(canonical)
            const remembered = Object.prototype.hasOwnProperty.call(this.cachedPrefs, canonical) ? this.cachedPrefs[canonical] : undefined
            if (active) {
                if (!profile.name.includes(String(active.config.baudrate))) {
                    parts.push(String(active.config.baudrate))
                }
            } else if (remembered) {
                parts.push(String(remembered.baudrate))
            }
        }
        return parts.join(' · ')
    }

    quickConnect (query: string): PartialProfile<SerialProfile> {
        let port = query
        let baudrate = 115200
        if (query.includes('@')) {
            baudrate = parseInt(port.split('@')[1]) || baudrate
            port = port.split('@')[0]
        } else if (query.includes(':')) {
            baudrate = parseInt(port.split(':')[1]) || baudrate
            port = port.split(':')[0]
        }

        return {
            name: query,
            type: 'serial',
            options: {
                port,
                baudrate,
            },
        }
    }

    intoQuickConnectString (profile: SerialProfile): string|null {
        if (!profile.options.port) {
            return null
        }
        // baudrate defaults to null ("not chosen yet"), unlike ssh/telnet's real port
        // defaults - so null and 115200 both render bare, and both parse back to 115200
        const { port, baudrate } = profile.options
        return baudrate && baudrate !== 115200 ? `${port}@${baudrate}` : port
    }

    private buildBuiltinProfile (port: FormattedSerialPort): SerialProfile {
        const canonical = canonicalSerialPort(port.name)
        return {
            id: serialProfileIdForPort(canonical),
            type: 'serial',
            name: port.description ?
                this.translate.instant('Serial: {description}', port) :
                this.translate.instant('Serial'),
            icon: 'fas fa-microchip',
            isBuiltin: true,
            weight: serialPortWeight(canonical), // coport: Preserve WCH priority in the selector.
            options: {
                port: canonical,
            },
        } as SerialProfile
    }

    private applySerialParams (profile: SerialProfile, params: SerialParameterSource): void {
        profile.options.baudrate = params.baudrate
        profile.options.databits = params.databits
        profile.options.stopbits = params.stopbits
        profile.options.parity = params.parity
        profile.options.rtscts = params.rtscts
        profile.options.xon = params.xon
        profile.options.xoff = params.xoff
        profile.options.xany = params.xany
    }

    private updateCaches (activeSessions: ActiveSerialSessionSummary[], prefs: Record<string, StoredSerialPrefs>): void {
        this.cachedPrefs = prefs
        this.cachedActiveSessions.clear()
        for (const session of activeSessions) {
            const canonical = canonicalSerialPort(session.canonicalPath || session.path)
            this.cachedActiveSessions.set(canonical, session)
        }
    }
}
