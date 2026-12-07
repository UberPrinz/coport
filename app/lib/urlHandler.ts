import { createParserConfig } from './cli'
import { parse as parseShellCommand } from 'shell-quote'

export const COPORT_URL_SCHEME = 'coport'
export type CoportUrlSource = 'open-url' | 'argv' | 'second-instance'

export function isCoportURL (arg: string): boolean {
    return arg.toLowerCase().startsWith(`${COPORT_URL_SCHEME}://`)
}

export function isLegacyTabbyURL (arg: string): boolean {
    return arg.toLowerCase().startsWith('tabby://')
}

export function parseCoportURL (url: string, source: CoportUrlSource = 'argv'): any {
    if (!isCoportURL(url)) {
        return null
    }
    try {
        // NOTE: the url host may be lowercased (xdg-open), need to use the original command
        const urlInstance = new URL(url)
        const command = urlInstance.host || urlInstance.pathname.replace(/^\/+/, '').split('/')[0]
        const config = createParserConfig()
        const commandConfig = config.commands.find(cmd => {
            const primaryCommand = Array.isArray(cmd.command) ? cmd.command[0] : cmd.command
            return command.toLowerCase() === primaryCommand.split(/\s+/)[0].toLowerCase()
        })
        if (!commandConfig) {
            console.warn(`[coport-url] source=${source} reason=unknown_command`)
            return null
        }
        const primaryCommand = Array.isArray(commandConfig.command) ? commandConfig.command[0] : commandConfig.command
        const actualCommand = primaryCommand.split(/\s+/)[0]
        const argv: any = {
            _: [actualCommand],
        }
        for (const [key, value] of urlInstance.searchParams.entries()) {
            if (key === '_' || key === '__proto__') {
                continue
            }
            if (actualCommand === 'open' && key === 'directory') {
                const current = argv.directory
                argv.directory = current === undefined ? value : [current].flat().concat(value)
                continue
            }
            let parsedValue: any = value
            const optionConfig = commandConfig.options?.[key] ?? commandConfig.positionals?.[key]
            if (optionConfig) {
                switch (optionConfig.type) {
                    case 'boolean':
                        parsedValue = value === 'true' || value === ''
                        break
                    case 'number':
                        parsedValue = parseInt(value, 10)
                        break
                    case 'array':
                        parsedValue = parseShellCommand(value).filter(item => typeof item === 'string')
                        break
                    case 'string':
                    default:
                        parsedValue = value
                        break
                }
            } else {
                parsedValue = value
            }
            argv[key] = parsedValue
            if (actualCommand === 'open' && key === 'new-tab') {
                argv.newTab = parsedValue
            }
        }

        const directoryCount = argv.directory === undefined ? 0 : [argv.directory].flat().length
        console.info(`[coport-url] source=${source} command=${actualCommand} directoryCount=${directoryCount} newTab=${argv.newTab === true} split=${argv.split === true}`)
        return argv
    } catch {
        console.warn(`[coport-url] source=${source} reason=invalid_url`)
        return null
    }
}
