import * as path from 'path'
import { homedir } from 'node:os'
import { Injectable } from '@angular/core'
import { HostAppService, Platform } from 'tabby-core'
import { ElectronService } from '../services/electron.service'
import {
    areCoportWorkflowsInstalled,
    COPORT_WORKFLOW_NAMES,
    installCoportWorkflows,
    refreshCoportWorkflowServices,
    removeCoportWorkflows,
} from '../utils/coportWorkflows'

/* eslint-disable block-scoped-var */

try {
    var wnr = require('windows-native-registry') // eslint-disable-line @typescript-eslint/no-var-requires, no-var
} catch (_) { }

@Injectable({ providedIn: 'root' })
export class ShellIntegrationService {
    private registryKeys = [
        {
            path: 'Software\\Classes\\Directory\\Background\\shell\\Tabby',
            value: 'Open Tabby here',
            command: 'open "%V"',
        },
        {
            path: 'SOFTWARE\\Classes\\Directory\\shell\\Tabby',
            value: 'Open Tabby here',
            command: 'open "%V"',
        },
        {
            path: 'Software\\Classes\\*\\shell\\Tabby',
            value: 'Paste path into Tabby',
            command: 'paste "%V"',
        },
    ]

    private constructor (
        private electron: ElectronService,
        private hostApp: HostAppService,
    ) {
        void this.updatePaths().catch(error => console.error('coport: could not refresh shell integration', error.message))
    }

    private get servicesDir (): string {
        const isolatedDir = this.electron.app.commandLine.getSwitchValue('user-data-dir')
        if (isolatedDir) {
            return path.resolve(process.env.COPORT_TEST_SERVICES_DIR ?? path.join(isolatedDir, 'Services'))
        }
        return path.join(homedir(), 'Library', 'Services')
    }

    private async updateCoportWorkflows (action: 'install' | 'remove'): Promise<void> {
        const executable = this.electron.app.getPath('exe')
        const appBundlePath = path.dirname(path.dirname(path.dirname(executable)))
        const context = { action, appBundlePath, workflowNames: COPORT_WORKFLOW_NAMES }
        try {
            if (action === 'install') {
                if (!appBundlePath.endsWith('.app')) {
                    throw new Error('Could not locate the application bundle')
                }
                installCoportWorkflows(appBundlePath, this.servicesDir)
            } else {
                removeCoportWorkflows(this.servicesDir)
            }
            if (!this.electron.app.commandLine.hasSwitch('user-data-dir')) {
                await refreshCoportWorkflowServices()
            }
            console.info('coport: Finder Quick Actions updated', context)
        } catch (error) {
            console.error('coport: could not update Finder Quick Actions', { ...context, errorMessage: error.message })
            throw error
        }
    }

    async isInstalled (): Promise<boolean> {
        if (this.hostApp.platform === Platform.macOS) {
            return areCoportWorkflowsInstalled(this.servicesDir)
        } else if (this.hostApp.platform === Platform.Windows) {
            return !!wnr.getRegistryKey(wnr.HK.CU, this.registryKeys[0].path)
        }
        return true
    }

    async install (): Promise<void> {
        try {
            const exe: string = process.env.PORTABLE_EXECUTABLE_FILE ?? this.electron.app.getPath('exe')
            if (this.hostApp.platform === Platform.macOS) {
                await this.updateCoportWorkflows('install')
            } else if (this.hostApp.platform === Platform.Windows) {
                for (const registryKey of this.registryKeys) {
                    wnr.createRegistryKey(wnr.HK.CU, registryKey.path)
                    wnr.createRegistryKey(wnr.HK.CU, registryKey.path + '\\command')
                    wnr.setRegistryValue(wnr.HK.CU, registryKey.path, '', wnr.REG.SZ, registryKey.value)
                    wnr.setRegistryValue(wnr.HK.CU, registryKey.path, 'Icon', wnr.REG.SZ, exe)
                    wnr.setRegistryValue(wnr.HK.CU, registryKey.path + '\\command', '', wnr.REG.SZ, exe + ' ' + registryKey.command)
                }

                if (wnr.getRegistryKey(wnr.HK.CU, 'Software\\Classes\\Directory\\Background\\shell\\Open Tabby here')) {
                    wnr.deleteRegistryKey(wnr.HK.CU, 'Software\\Classes\\Directory\\Background\\shell\\Open Tabby here')
                }
                if (wnr.getRegistryKey(wnr.HK.CU, 'Software\\Classes\\*\\shell\\Paste path into Tabby')) {
                    wnr.deleteRegistryKey(wnr.HK.CU, 'Software\\Classes\\*\\shell\\Paste path into Tabby')
                }
            }
        } finally {
            this.electron.ipcRenderer.send('coport-shell-integration:notify-changed')
        }
    }

    async remove (): Promise<void> {
        try {
            if (this.hostApp.platform === Platform.macOS) {
                await this.updateCoportWorkflows('remove')
            } else if (this.hostApp.platform === Platform.Windows) {
                for (const registryKey of this.registryKeys) {
                    wnr.deleteRegistryKey(wnr.HK.CU, registryKey.path)
                }
            }
        } finally {
            this.electron.ipcRenderer.send('coport-shell-integration:notify-changed')
        }
    }

    private async updatePaths (): Promise<void> {
        // Update paths in case of an update
        if (this.hostApp.platform === Platform.macOS && areCoportWorkflowsInstalled(this.servicesDir)) {
            await this.install()
        } else if (this.hostApp.platform === Platform.Windows && await this.isInstalled()) {
            await this.install()
        }
    }
}
