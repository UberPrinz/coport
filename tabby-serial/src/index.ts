import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { ToastrModule } from 'ngx-toastr'
import TabbyCoreModule, { ConfigProvider, HotkeyProvider, HotkeysService, ProfileProvider } from 'tabby-core'
import TabbySSHModule from 'tabby-ssh'
import TabbyTerminalModule from 'tabby-terminal'

import { SerialProfileSettingsComponent } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'

import { SerialConfigProvider } from './config'
import { SerialHotkeyProvider } from './hotkeys'
import { SerialProfilesService } from './profiles'

/** @hidden */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        ToastrModule,
        TabbyCoreModule,
        TabbySSHModule,
        TabbyTerminalModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SerialConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: SerialProfilesService, multi: true },
        // coport: Serial profile views are opened explicitly after a restart.
        { provide: HotkeyProvider, useClass: SerialHotkeyProvider, multi: true },
    ],
    declarations: [
        SerialProfileSettingsComponent,
        SerialTabComponent,
    ],
})
export default class SerialModule { // eslint-disable-line @typescript-eslint/no-extraneous-class
    private constructor (
        hotkeys: HotkeysService,
        serialProfiles: SerialProfilesService,
    ) {
        hotkeys.hotkey$.subscribe(hotkey => {
            if (hotkey === 'serial') {
                void serialProfiles.openSerialQuickSelector()
            }
        })
    }
}

export { SerialTabComponent }
export { SerialSession, SerialIpcError, SerialFileState } from './api'
export {
    SerialFileBackend,
    SERIAL_LARGE_TRANSFER_THRESHOLD,
    estimateSerialTransferSeconds,
    formatSerialTransferEta,
} from './serialFileBackend'
