import type { MenuItemConstructorOptions } from 'electron'
import { COPORT_LINKS } from '../../../tabby-core/src/coportLinks'

export function buildHelpMenu (openExternal: (url: string) => unknown): MenuItemConstructorOptions {
    return {
        role: 'help',
        submenu: [
            {
                label: 'Website',
                click () {
                    openExternal(COPORT_LINKS.website)
                },
            },
        ],
    }
}
