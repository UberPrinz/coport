/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Injectable } from '@angular/core'
import { ToolbarButtonProvider, ToolbarButton, TranslateService } from 'tabby-core'
import { TerminalService } from './services/terminal.service'
import { LocalDirectoryOpenService } from './services/localDirectoryOpen.service'

/** @hidden */
@Injectable()
export class ButtonProvider extends ToolbarButtonProvider {
    constructor (
        private terminal: TerminalService,
        private directoryOpen: LocalDirectoryOpenService,
        private translate: TranslateService,
    ) {
        super()
    }

    provide (): ToolbarButton[] {
        return [
            {
                icon: require('./icons/plus.svg'),
                title: this.translate.instant('New terminal'),
                touchBarNSImage: 'NSTouchBarAddDetailTemplate',
                click: () => {
                    this.terminal.openTab()
                },
            },
            {
                icon: require('./icons/folder-terminal.svg'),
                title: this.translate.instant('Open terminal in folder'),
                touchBarNSImage: 'NSImageNameFolderTemplate',
                click: () => {
                    this.directoryOpen.openQuickOpenModal()
                },
            },
        ]
    }
}
