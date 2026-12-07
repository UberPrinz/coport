# Developing Coport

Coport is an Electron desktop application with an Angular and TypeScript renderer. Webpack builds the application and its built-in plugins.

## Build and run on macOS

Use Node.js 22, Yarn Classic 1.22, and Xcode Command Line Tools. Install the Rust toolchain and the `aarch64-apple-darwin` target for the arm64 native build.

```sh
yarn --network-timeout 1000000
npm run build
yarn start
```

Run `npm run lint`, `npm run test:unit`, and `npm run test:ssh-term` for local checks. See [AGENTS.md](AGENTS.md) for targeted checks and isolated app simulations.

## Package and install

After building, run the packaging commands below. The repository's [CI workflow](.github/workflows/build.yml) shows the Electron builder setup used in CI.

```sh
node scripts/prepackage-plugins.mjs
node scripts/build-macos.mjs
node scripts/coport/verify-release.mjs dist
```

The package step produces an ad-hoc signed app, DMG, ZIP, and SHA-256 manifest under `dist/`. Run `npm run coport:install` to build and install locally.

## Project layout

- `app/lib/` and `app/src/` contain the Electron main process and renderer entry points.
- `app/lib/coport/` contains the shared serial and MCP services.
- `tabby-*/` contains built-in plugins. The package names are part of the Tabby plugin compatibility contract.
- `scripts/coport/` contains packaging checks and simulation tools.

## Third-party plugins

### Plugin layout
```
tabby-pluginname
├─ src                                  # Typescript code
|  ├─ components                        # Angular components
|  |  ├─ foo.component.ts               # Code
|  |  ├─ foo.component.scss             # Styles
|  |  └─ foo.component.pug              # Template
|  ├─ services                          # Angular services
|  |  └─ foo.service.ts
|  ├─ api.ts                            # Publicly exported API
|  └─ index.ts                          # Module entry point
├─ package.json
├─ tsconfig.json
└─ webpack.config.js
```

### Loading and publishing plugins

The app will load all plugins from the source checkout in the dev mode, from the user's plugins directory at all times (click `Open Plugins Directory` under `Settings` > `Plugins`) and from the directory specified by the `TABBY_PLUGINS` environment var.

Only modules whose `package.json` file contains a `tabby-plugin` keyword will be loaded.

If you're currently in your plugin's directory, start Coport as `TABBY_PLUGINS="$(pwd)" /Applications/Coport.app/Contents/MacOS/Coport --debug`

A plugin should only provide a default export, which should be a `NgModule` class (or a `NgModuleWithDependencies` where applicable). This module will be injected as a dependency to the app's root module.

```javascript
import { NgModule } from '@angular/core'

@NgModule()
export default class MyModule {
  constructor () {
    console.log('Angular engaged, cap\'n.')
  }
}
```

Plugins provide functionality by exporting singular or multi providers:


```javascript
import { NgModule, Injectable } from '@angular/core'
import { ToolbarButtonProvider, ToolbarButton } from 'tabby-core'

@Injectable()
export class MyButtonProvider extends ToolbarButtonProvider {
    provide (): ToolbarButton[] {
        return [{
            icon: 'star',
            title: 'Foobar',
            weight: 10,
            click: () => {
                alert('Woohoo!')
            }
        }]
    }
}

@NgModule({
    providers: [
        { provide: ToolbarButtonProvider, useClass: MyButtonProvider, multi: true },
    ],
})
export default class MyModule { }
```


See `tabby-core/src/api/index.ts`, `tabby-settings/src/api.ts`, `tabby-local/src/api.ts` and `tabby-terminal/src/api.ts` for the available extension points.

Also check out [the example plugin](https://github.com/Eugeny/tabby-clippy).

Publish your plugin on NPM with a `tabby-plugin` keyword to make it appear in the Plugin Manager.
