export interface CoportConfigNormalizeResult {
    colorSchemeRenamed: boolean
    lightColorSchemeRenamed: boolean
}

export function normalizeCoportConfig (config: unknown): CoportConfigNormalizeResult {
    let colorSchemeRenamed = false
    let lightColorSchemeRenamed = false

    if (config && typeof config === 'object') {
        const terminal = (config as Record<string, any>).terminal
        if (terminal && typeof terminal === 'object') {
            if (terminal.colorScheme?.name === 'Tabby Default') {
                terminal.colorScheme.name = 'Coport Default'
                colorSchemeRenamed = true
            }
            if (terminal.lightColorScheme?.name === 'Tabby Default Light') {
                terminal.lightColorScheme.name = 'Coport Default Light'
                lightColorSchemeRenamed = true
            }
        }
    }

    return {
        colorSchemeRenamed,
        lightColorSchemeRenamed,
    }
}
