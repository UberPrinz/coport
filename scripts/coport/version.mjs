export function resolveCoportVersion ({ baseVersion, ref, tagsAtHead, shortSha }) {
    if (typeof baseVersion !== 'string' || baseVersion.match(/^\d+\.\d+\.\d+$/)?.[0] !== baseVersion) {
        throw Object.assign(new Error(`COPORT_VERSION_INVALID: expected X.Y.Z, got ${baseVersion}`), { code: 'COPORT_VERSION_INVALID' })
    }
    const tag = `v${baseVersion}`
    const releaseRef = `refs/tags/${tag}`
    if (ref?.startsWith('refs/tags/') && ref !== releaseRef) {
        throw Object.assign(new Error(`COPORT_TAG_MISMATCH: expected ${releaseRef}, got ${ref}`), { code: 'COPORT_TAG_MISMATCH' })
    }
    if (ref ? ref === releaseRef : tagsAtHead.includes(tag)) {
        return { version: baseVersion, channel: 'release', tag }
    }
    const suffix = shortSha?.length === 8 && /^[0-9a-f]{8}$/.test(shortSha) ? `g${shortSha}` : 'local'
    return { version: `${baseVersion}-dev.${suffix}`, channel: 'dev', tag: null }
}
