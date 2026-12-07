export interface ParsedRelease {
    name: string
    version: string
    body: string
    date: Date
}

export interface ReleasesResponseOk {
    kind: 'ok'
    releases: ParsedRelease[]
}

export interface ReleasesResponseEmpty {
    kind: 'empty'
}

export interface ReleasesResponseError {
    kind: 'error'
    errorClass: 'http' | 'parse'
}

export type ReleasesResponseResult =
    | ReleasesResponseOk
    | ReleasesResponseEmpty
    | ReleasesResponseError

export function parseReleasesResponse (status: number, body: unknown): ReleasesResponseResult {
    if (status !== 200) {
        return { kind: 'error', errorClass: 'http' }
    }
    if (!Array.isArray(body)) {
        return { kind: 'error', errorClass: 'parse' }
    }
    if (body.length === 0) {
        return { kind: 'empty' }
    }

    const releases: ParsedRelease[] = []
    for (const item of body) {
        if (!item || typeof item !== 'object') {
            return { kind: 'error', errorClass: 'parse' }
        }
        const record = item as Record<string, unknown>
        const version = typeof record.tag_name === 'string' ? record.tag_name : ''
        const rawName = typeof record.name === 'string' ? record.name.trim() : ''
        const name = rawName.length > 0 ? rawName : version
        const releaseBody = typeof record.body === 'string' ? record.body : ''
        const dateSource = typeof record.created_at === 'string' && record.created_at
            ? record.created_at
            : (typeof record.published_at === 'string' ? record.published_at : '')
        releases.push({
            name,
            version,
            body: releaseBody,
            date: new Date(dateSource),
        })
    }

    return { kind: 'ok', releases }
}
