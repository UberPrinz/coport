import { Component, HostBinding } from '@angular/core'
import { WIN_BUILD_CONPTY_SUPPORTED, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, isWindowsBuild, ConfigService } from 'tabby-core'
import { DirectoryOpenMode, normalizeDirectoryOpenMode } from '../utils/localDirectoryQuickOpen'

/** @hidden */
@Component({
    templateUrl: './shellSettingsTab.component.pug',
})
export class ShellSettingsTabComponent {
    isConPTYAvailable: boolean
    isBundledConPTYAvailable: boolean

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
    ) {
        this.isConPTYAvailable = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)
        this.isBundledConPTYAvailable = isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)
    }

    get directoryOpenMode (): DirectoryOpenMode {
        return normalizeDirectoryOpenMode(this.config.store.terminal.directoryOpenMode)
    }

    set directoryOpenMode (value: DirectoryOpenMode) {
        this.config.store.terminal.directoryOpenMode = normalizeDirectoryOpenMode(value)
        this.config.save()
    }
}
