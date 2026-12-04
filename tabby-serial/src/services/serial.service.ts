import { Injectable } from '@angular/core'
import { ipcRenderer } from 'electron'
import WSABinding from 'serialport-binding-webserialapi'
import AbstractBinding from '@serialport/binding-abstract'
import { autoDetect } from '@serialport/bindings-cpp'
import { HostAppService, Platform } from 'tabby-core'
import {
    ActiveSerialSessionSummary,
    FormattedSerialPort,
    ListedSerialPort,
    StoredSerialPrefs,
    canonicalSerialPort,
    formatSerialPorts,
} from './serialPorts'

export { ActiveSerialSessionSummary, StoredSerialPrefs }

export interface SerialPortsState {
    ports: FormattedSerialPort[]
    activeSessions: ActiveSerialSessionSummary[]
}

export interface ListPortsOptions {
    throwOnError?: boolean
}

@Injectable({ providedIn: 'root' })
export class SerialService {
    private constructor (
        private hostApp: HostAppService,
    ) { }

    detectBinding (): typeof AbstractBinding {
        return this.hostApp.platform === Platform.Web ? WSABinding : autoDetect()
    }

    async listPortsWithState (options?: ListPortsOptions): Promise<SerialPortsState> {
        try {
            if (this.hostApp.platform === Platform.Web) {
                const rawPorts = await WSABinding.list()
                return {
                    ports: formatSerialPorts(rawPorts),
                    activeSessions: [],
                }
            }
            const response = await ipcRenderer.invoke('coport-serial:list-ports', {})
            if (!response?.ok) {
                console.error('Failed to list serial ports', response?.error)
                if (options?.throwOnError) {
                    const reason = response?.error?.message ?? response?.error?.code ?? 'Failed to list serial ports'
                    throw new Error(String(reason))
                }
                return { ports: [], activeSessions: [] }
            }
            const rawPorts: ListedSerialPort[] = response.result?.ports ?? []
            const activeSessions: ActiveSerialSessionSummary[] = response.result?.activeSessions ?? []
            return {
                ports: formatSerialPorts(rawPorts, activeSessions),
                activeSessions,
            }
        } catch (err) {
            console.error('Failed to list serial ports', err)
            if (options?.throwOnError) {
                throw err
            }
            return { ports: [], activeSessions: [] }
        }
    }

    async listPorts (): Promise<FormattedSerialPort[]> {
        return (await this.listPortsWithState()).ports
    }

    getDevicePrefs (port: string): Promise<StoredSerialPrefs | null>
    getDevicePrefs (): Promise<Record<string, StoredSerialPrefs>>
    async getDevicePrefs (port?: string): Promise<StoredSerialPrefs | null | Record<string, StoredSerialPrefs>> {
        if (this.hostApp.platform === Platform.Web) {
            return port !== undefined ? null : {}
        }
        try {
            const args = port !== undefined ? { port: canonicalSerialPort(port) } : {}
            const response = await ipcRenderer.invoke('coport-serial:get-prefs', args)
            if (!response?.ok) {
                console.warn('Failed to load serial device prefs', response?.error)
                return port !== undefined ? null : {}
            }
            if (port !== undefined) {
                return (response.result?.prefs ?? null) as StoredSerialPrefs | null
            }
            return (response.result?.entries ?? {}) as Record<string, StoredSerialPrefs>
        } catch (err) {
            console.warn('Failed to load serial device prefs', err)
            return port !== undefined ? null : {}
        }
    }
}
