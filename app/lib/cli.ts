import createYargs from 'yargs/yargs'

interface YargsOption {
    type?: 'string' | 'number' | 'boolean' | 'array'
    alias?: string
    describe?: string
    default?: any
    choices?: string[]
}

interface CommandConfig {
    command: string | string[]
    description: string
    options?: Record<string, YargsOption>
    positionals?: Record<string, YargsOption>
}

interface ParserConfig {
    usage: string
    commands: CommandConfig[]
    options: Record<string, YargsOption>
    version?: string
}

export function createParserConfig (version?: string): ParserConfig {
    return {
        usage: 'coport [command] [arguments]',
        commands: [
            {
                command: 'open [directory...]',
                description: 'open shells in local directories',
                options: {
                    split: { type: 'boolean', describe: 'Open in a split pane' },
                    'new-tab': { type: 'boolean', describe: 'Open in a new tab' },
                },
                positionals: {
                    directory: { type: 'string' },
                },
            },
            {
                command: ['run [command...]', '/k'],
                description: 'run a command in the terminal',
                options: {
                    command: { type: 'array' },
                },
            },
            {
                command: 'profile [profileName]',
                description: 'open a tab with specified profile',
                options: {
                    profileName: { type: 'string' },
                },
            },
            {
                command: 'paste [text]',
                description: 'paste stdin into the active tab',
                options: {
                    escape: {
                        alias: 'e',
                        type: 'boolean',
                        describe: 'Perform shell escaping',
                    },
                },
                positionals: {
                    text: { type: 'string' },
                },
            },
            {
                command: 'recent [index]',
                description: 'open a tab with a recent profile',
                options: {
                    profileNumber: { type: 'number' },
                },
            },
            {
                command: 'quickConnect <providerId> <query>',
                description: 'open a tab for specified quick connect provider',
                positionals: {
                    providerId: {
                        describe: 'The name of a quick connect profile provider',
                        type: 'string',
                    },
                    query: {
                        describe: 'The quick connect query string',
                        type: 'string',
                    },
                },
            },
        ],
        options: {
            debug: {
                alias: 'd',
                describe: 'Show DevTools on start',
                type: 'boolean',
            },
            hidden: {
                describe: 'Start minimized',
                type: 'boolean',
            },
        },
        version,
    }
}

function applyOptionsToYargs (yargsInstance: any, options: Record<string, YargsOption>, method: 'option' | 'positional') {
    return Object.entries(options).reduce(
        (yargs, [key, value]) => yargs[method](key, value),
        yargsInstance,
    )
}

function createParserFromConfig (config: ParserConfig) {
    let parser = createYargs().scriptName('coport').usage(config.usage)
    config.commands.forEach(cmd => {
        const builder = (yargsInstance: any) => {
            let instance = yargsInstance
            if (cmd.options) {
                instance = applyOptionsToYargs(instance, cmd.options, 'option')
            }
            if (cmd.positionals) {
                instance = applyOptionsToYargs(instance, cmd.positionals, 'positional')
            }
            return instance
        }
        parser = parser.command(cmd.command, cmd.description, builder)
    })
    parser = applyOptionsToYargs(parser, config.options, 'option')
    return parser.version(config.version ?? false).help('help')
}

export function parseArgs (argv: string[], cwd: string, version?: string): any {
    const args = /(?:^|[\\/])node(?:js)?(?:\.exe)?$/i.test(argv[0] ?? '') ? argv.slice(2) : argv.slice(1)
    const config = createParserConfig(version)
    const parser = createParserFromConfig(config)
    const parsed = parser.parse(args)
    if (parsed._[0] === 'open' && Array.isArray(parsed.directory)) {
        const separator = args.indexOf('--')
        // yargs puts the literal tail outside the variadic positional.
        const directories = parsed.directory.concat(separator === -1 ? [] : args.slice(separator + 1))
        parsed.directory = directories.length ? directories : [cwd]
        parsed._ = ['open']
        delete parsed['--']
    }
    return parsed
}

export function renderCliHelp (version?: string): Promise<string> {
    return new Promise((resolve, reject) => {
        createParserFromConfig(createParserConfig(version)).exitProcess(false).parse(['--help'], (error: Error | null, _argv: unknown, output: string) => {
            if (error) {
                reject(error)
            } else {
                resolve(output)
            }
        })
    })
}
