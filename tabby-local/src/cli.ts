import * as path from 'path'
import * as fs from 'mz/fs'
import { Injectable } from '@angular/core'
import { CLIHandler, CLIEvent, AppService, ConfigService, HostWindowService, ProfilesService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'
import { TerminalService } from './services/terminal.service'
import { LocalDirectoryOpenService } from './services/localDirectoryOpen.service'
import { DirectoryOpenOverride } from './utils/localDirectoryQuickOpen'

@Injectable()
export class TerminalCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = 0

    constructor (
        private hostWindow: HostWindowService,
        private terminal: TerminalService,
        private directoryOpen: LocalDirectoryOpenService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        const op = event.argv._[0]

        if (op === 'open') {
            await this.handleOpenDirectories(event)
        } else if (op === 'run') {
            await this.handleRunCommand(event.argv.command!)
        } else {
            return false
        }

        return true
    }

    private async handleOpenDirectories (event: CLIEvent) {
        const parsedDirectories = Array.isArray(event.argv.directory)
            ? event.argv.directory.filter((item): item is string => typeof item === 'string')
            : typeof event.argv.directory === 'string'
                ? [event.argv.directory]
                : []
        const directories = parsedDirectories.length > 0 ? parsedDirectories : [event.cwd]
        const newTab = Boolean(event.argv.newTab ?? event.argv['new-tab'])
        const split = Boolean(event.argv.split)
        const overrideMode: DirectoryOpenOverride = newTab ? 'new-tab' : split ? 'split-right' : 'default'

        await this.directoryOpen.openPaths(directories, {
            cwd: event.cwd,
            allowFileParent: true,
            overrideMode,
            source: 'cli',
            bringToFront: true,
        })
    }

    private async handleRunCommand (command: string[]) {
        if ((await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(`Run "{command}"?`, { command: command.join(' ') }),
            buttons: [
                this.translate.instant('Run'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 0,
            cancelId: 1,
        })).response === 1) {
            return
        }

        this.terminal.openTab({
            type: 'local',
            name: '',
            options: {
                command: command[0],
                args: command.slice(1),
            },
        }, null, true)
        this.hostWindow.bringToFront()
    }
}


@Injectable()
export class OpenPathCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = -100

    constructor (
        private terminal: TerminalService,
        private directoryOpen: LocalDirectoryOpenService,
        private profiles: ProfilesService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        const op = event.argv._[0]
        const opAsPath = op ? path.resolve(event.cwd, op) : null

        if (opAsPath && await fs.exists(opAsPath)) {
            let isDir = false
            try {
                isDir = (await fs.stat(opAsPath)).isDirectory()
            } catch {
                isDir = false
            }
            if (isDir) {
                await this.directoryOpen.openPaths([opAsPath], {
                    cwd: event.cwd,
                    allowFileParent: false,
                    overrideMode: 'default',
                    source: 'cli',
                    bringToFront: true,
                })
                return true
            }

            const profile = await this.terminal.getDefaultProfile()
            if (opAsPath.endsWith('.sh') || opAsPath.endsWith('.command')) {
                profile.options!.pauseAfterExit = true
                profile.options?.args?.push(opAsPath)
                this.terminal.openTab(profile)
                this.hostWindow.bringToFront()
                return true
            } else if (opAsPath.endsWith('.bat')) {
                const psProfile = (await this.profiles.getProfiles()).find(x => x.id === 'cmd')
                if (psProfile) {
                    psProfile.options!.pauseAfterExit = true
                    psProfile.options?.args?.push(opAsPath)
                    this.terminal.openTab(psProfile)
                    this.hostWindow.bringToFront()
                    return true
                }
            } else if (opAsPath.endsWith('.ps1')) {
                const cmdProfile = (await this.profiles.getProfiles()).find(x => x.id === 'powershell')
                if (cmdProfile) {
                    cmdProfile.options!.pauseAfterExit = true
                    cmdProfile.options?.args?.push(opAsPath)
                    this.terminal.openTab(cmdProfile)
                    this.hostWindow.bringToFront()
                    return true
                }
            } else {
                this.notifications.error('Cannot handle scripts of this type')
            }
        }

        return false
    }
}

@Injectable()
export class AutoOpenTabCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = -1000

    constructor (
        private app: AppService,
        private config: ConfigService,
        private terminal: TerminalService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        if (!event.secondInstance && this.config.store.terminal.autoOpen && !this.config.store.enableWelcomeTab) {
            this.app.ready$.subscribe(() => {
                if (this.app.tabs.length === 0) {
                    this.terminal.openTab()
                }
            })
            return true
        }
        return false
    }
}
