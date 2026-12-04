import slugify from 'slugify'

const darwinSerialNode = /^\/dev\/(?:cu|tty)\.(.+)$/

export interface SerialBlacklistProfileLike {
    id?: string
    type?: string
    isBuiltin?: boolean
    options?: {
        port?: unknown
    }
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

export function getProfileBlacklistIds (profile: SerialBlacklistProfileLike): string[] {
    const ids = new Set<string>()
    if (profile.id) {
        if (profile.type === 'serial') {
            for (const alias of serialBlacklistAliases(profile.id)) {
                ids.add(alias)
            }
        } else {
            ids.add(profile.id)
        }
    }
    if (profile.type === 'serial' && profile.isBuiltin && typeof profile.options?.port === 'string') {
        if (darwinSerialNode.test(profile.options.port)) {
            for (const alias of serialBlacklistAliases(profile.options.port)) {
                ids.add(alias)
            }
        }
    }
    return [...ids]
}

export function isProfileBlacklistedInList (profile: SerialBlacklistProfileLike, blacklist: readonly string[]): boolean {
    if (!blacklist.length) {
        return false
    }
    return getProfileBlacklistIds(profile).some(id => blacklist.includes(id))
}

export function addProfileToBlacklist (profile: SerialBlacklistProfileLike, blacklist: readonly string[]): string[] {
    const canonicalId = profile.type === 'serial' && profile.id?.startsWith('serial:port-devtty-')
        ? 'serial:port-devcu-' + profile.id.slice('serial:port-devtty-'.length)
        : profile.id
    if (!canonicalId || blacklist.includes(canonicalId)) {
        return [...blacklist]
    }
    return [...blacklist, canonicalId]
}

export function removeProfileFromBlacklist (profile: SerialBlacklistProfileLike, blacklist: readonly string[]): string[] {
    const ids = new Set(getProfileBlacklistIds(profile))
    if (!ids.size) {
        return [...blacklist]
    }
    return blacklist.filter(id => !ids.has(id))
}
