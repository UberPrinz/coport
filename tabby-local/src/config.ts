import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class TerminalConfigProvider extends ConfigProvider {
    defaults = {
        terminal: {
            autoOpen: true,
            useConPTY: true,
            environment: {},
            setComSpec: false,
            windowsRefreshEnvironment: true,
            directoryOpenMode: 'smart',
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            terminal: {
                profile: 'local:default',
            },
            hotkeys: {
                'new-tab': [
                    '⌘-T',
                ],
                'open-directory-terminal': [
                    '⌘-O',
                ],
            },
        },
        [Platform.Windows]: {
            terminal: {
                profile: 'local:cmd-clink',
            },
            hotkeys: {
                'new-tab': [
                    'Ctrl-Shift-T',
                ],
                'open-directory-terminal': [
                    'Ctrl-Shift-O',
                ],
            },
        },
        [Platform.Linux]: {
            terminal: {
                profile: 'local:default',
            },
            hotkeys: {
                'new-tab': [
                    'Ctrl-Shift-T',
                ],
                'open-directory-terminal': [
                    'Ctrl-Shift-O',
                ],
            },
        },
    }
}
