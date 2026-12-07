import { Injectable, NgModule } from '@angular/core'
import { ToolbarButton, ToolbarButtonProvider } from 'tabby-core'

@Injectable()
class FixtureButtonProvider extends ToolbarButtonProvider {
    provide (): ToolbarButton[] {
        return [{
            icon: 'star',
            title: 'Coport fixture toolbar button',
            click: () => { document.body.dataset.coportFixture = 'activated' },
        }]
    }
}

@NgModule({
    providers: [{ provide: ToolbarButtonProvider, useClass: FixtureButtonProvider, multi: true }],
})
export default class FixtureModule {}
