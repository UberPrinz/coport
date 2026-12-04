import slugify from 'slugify'

const wchNode = /^\/dev\/(?:cu|tty)\.wchusbserial(.+)$/
const appleNode = /^\/dev\/(?:cu|tty)\.usbserial-(.+)$/
const darwinSerialNode = /^\/dev\/(?:cu|tty)\.(.+)$/

export const APPLE_DRIVER_WARNING = '苹果驱动，高波特率可能失真'

export interface ListedSerialPort {
    path: string
    canonicalPath?: string
    manufacturer?: string
    serialNumber?: string
    vendorId?: string
    productId?: string
    locationId?: string
}

export interface SerialParamsConfig {
    port: string
    baudrate: number
    databits: 5 | 6 | 7 | 8
    stopbits: 1 | 1.5 | 2
    parity: 'none' | 'odd' | 'even' | 'mark' | 'space'
    rtscts: boolean
    xon: boolean
    xoff: boolean
    xany: boolean
}

export interface StoredSerialPrefs extends Omit<SerialParamsConfig, 'port'> {
    updatedAt: number
}

export interface ActiveSerialSessionSummary {
    generation: string
    path: string
    canonicalPath: string
    config: SerialParamsConfig
    configRevision: number
    uiAttached: boolean
    mcpRefs: number
}

export interface FormattedSerialPort {
    name: string
    description?: string
    activeSession?: ActiveSerialSessionSummary
}

export function canonicalSerialPort (port: string): string {
    return port.replace(/^\/dev\/tty\./, '/dev/cu.')
}

export function serialProfileIdForPort (port: string): string {
    return `serial:port-${slugify(canonicalSerialPort(port)).replace('.', '-')}`
}

export function serialBlacklistAliases (idOrPort: string): string[] {
    if (idOrPort.startsWith('serial:port-devcu-')) {
        const suffix = idOrPort.slice('serial:port-devcu-'.length)
        return [idOrPort, `serial:port-devtty-${suffix}`]
    }
    if (idOrPort.startsWith('serial:port-devtty-')) {
        const suffix = idOrPort.slice('serial:port-devtty-'.length)
        return [`serial:port-devcu-${suffix}`, idOrPort]
    }
    const darwinMatch = darwinSerialNode.exec(idOrPort)
    if (darwinMatch) {
        const cuId = `serial:port-${slugify(`/dev/cu.${darwinMatch[1]}`).replace('.', '-')}`
        const ttyId = `serial:port-${slugify(`/dev/tty.${darwinMatch[1]}`).replace('.', '-')}`
        return cuId === ttyId ? [cuId] : [cuId, ttyId]
    }
    if (idOrPort.startsWith('serial:')) {
        return [idOrPort]
    }
    return [serialProfileIdForPort(idOrPort)]
}

export function isSerialIdBlacklisted (idOrPort: string, blacklist: readonly string[]): boolean {
    if (!blacklist.length) {
        return false
    }
    const aliases = serialBlacklistAliases(idOrPort)
    return aliases.some(alias => blacklist.includes(alias))
}

export function unblacklistSerialIds (idOrPort: string, blacklist: readonly string[]): string[] {
    const aliases = new Set(serialBlacklistAliases(idOrPort))
    return blacklist.filter(id => !aliases.has(id))
}

export function serialPortWeight (path: string): number {
    return wchNode.test(path) ? 1.9 : 2
}

export function formatActiveSessionNote (session: ActiveSerialSessionSummary): string {
    if (!session.uiAttached && session.mcpRefs > 0) {
        return `后台运行中 · AI 占用 · ${session.config.baudrate}`
    }
    if (!session.uiAttached) {
        return `后台运行中 · ${session.config.baudrate}`
    }
    if (session.mcpRefs > 0) {
        return `运行中 · AI 共用 · ${session.config.baudrate}`
    }
    return `已连接 · ${session.config.baudrate}`
}

// coport: Keep all upstream-listed ports while preferring the WCH driver,
// canonicalizing macOS callout paths, and merging active background sessions.
export function formatSerialPorts (
    ports: ListedSerialPort[],
    activeSessions: ActiveSerialSessionSummary[] = [],
): FormattedSerialPort[] {
    const mergedPorts = new Map<string, ListedSerialPort>()
    for (const port of ports) {
        const canonical = canonicalSerialPort(port.canonicalPath ?? port.path)
        const existing = mergedPorts.get(canonical)
        if (!existing) {
            mergedPorts.set(canonical, { ...port, path: canonical, canonicalPath: canonical })
        } else {
            mergedPorts.set(canonical, {
                ...existing,
                ...port,
                path: canonical,
                canonicalPath: canonical,
                manufacturer: existing.manufacturer ? existing.manufacturer : port.manufacturer,
                serialNumber: existing.serialNumber ? existing.serialNumber : port.serialNumber,
                vendorId: existing.vendorId ? existing.vendorId : port.vendorId,
                productId: existing.productId ? existing.productId : port.productId,
                locationId: existing.locationId ? existing.locationId : port.locationId,
            })
        }
    }

    const sessionsByPath = new Map<string, ActiveSerialSessionSummary>()
    for (const session of activeSessions) {
        const canonical = canonicalSerialPort(session.canonicalPath || session.path)
        if (!sessionsByPath.has(canonical)) {
            sessionsByPath.set(canonical, {
                ...session,
                path: canonical,
                canonicalPath: canonical,
                config: { ...session.config, port: canonical },
            })
        }
    }

    const allPaths = [...mergedPorts.keys(), ...sessionsByPath.keys()]
    const adapters = new Set(allPaths.map(path => wchNode.exec(path)?.[1]).filter((value): value is string => Boolean(value)))

    const result: FormattedSerialPort[] = []

    for (const [canonical, port] of mergedPorts) {
        const appleSuffix = appleNode.exec(canonical)?.[1]
        const hardwareName = `${port.manufacturer ?? ''} ${port.serialNumber ?? ''}`.trim()
        const activeSession = sessionsByPath.get(canonical)
        const description = [
            hardwareName,
            appleSuffix && adapters.has(appleSuffix) ? APPLE_DRIVER_WARNING : '',
            activeSession ? formatActiveSessionNote(activeSession) : '',
        ].filter(Boolean).join(' · ')
        const entry: FormattedSerialPort = {
            name: canonical,
            description: description || undefined,
        }
        if (activeSession) {
            entry.activeSession = activeSession
        }
        result.push(entry)
    }

    for (const [canonical, activeSession] of sessionsByPath) {
        if (mergedPorts.has(canonical)) {
            continue
        }
        const appleSuffix = appleNode.exec(canonical)?.[1]
        const description = [
            appleSuffix && adapters.has(appleSuffix) ? APPLE_DRIVER_WARNING : '',
            formatActiveSessionNote(activeSession),
        ].filter(Boolean).join(' · ')
        result.push({
            name: canonical,
            description: description || undefined,
            activeSession,
        })
    }

    return result.sort((a, b) => serialPortWeight(a.name) - serialPortWeight(b.name))
}
