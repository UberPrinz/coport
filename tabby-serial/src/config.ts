import { altKeyName, ConfigProvider } from 'tabby-core'

/** @hidden */
export class SerialConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            serial: [
                `${altKeyName}-K`,
            ],
            'restart-serial-session': [],
        },
    }

    platformDefaults = { }
}
