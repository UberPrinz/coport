export type CoportLanguageCode = 'en-US' | 'zh-CN'

export type CoportLocaleResolutionReason = 'configured' | 'auto' | 'fallback'

export interface CoportLocaleResolution {
    code: CoportLanguageCode
    reason: CoportLocaleResolutionReason
}

export const COPORT_LANGUAGES = [
    {
        code: 'en-US',
        name: 'English',
    },
    {
        code: 'zh-CN',
        name: '简体中文',
    },
] as const

export function isCoportLanguage (code: string | null | undefined): code is CoportLanguageCode {
    return code === 'en-US' || code === 'zh-CN'
}

export function resolveCoportLanguage (
    configured: string | null | undefined,
    navigatorLanguages: readonly string[],
): CoportLocaleResolution {
    if (typeof configured === 'string' && configured.length > 0) {
        if (isCoportLanguage(configured)) {
            return { code: configured, reason: 'configured' }
        }
        return { code: 'en-US', reason: 'fallback' }
    }

    for (const rawCandidate of navigatorLanguages) {
        const candidate = rawCandidate.trim()
        if (!candidate) {
            continue
        }
        if (isCoportLanguage(candidate)) {
            return { code: candidate, reason: 'auto' }
        }
        const lower = candidate.toLowerCase()
        if (lower === 'zh' || lower.startsWith('zh-') || lower.startsWith('zh_')) {
            return { code: 'zh-CN', reason: 'auto' }
        }
        if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) {
            return { code: 'en-US', reason: 'auto' }
        }
    }

    return { code: 'en-US', reason: 'auto' }
}
