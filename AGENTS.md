# Coport (`coport-tabby`) Agent Guide

## Repository
- Fork of Tabby (`54869e1`). Active development targets `main` (`origin/main`), NOT `master` (`origin/HEAD` points to `origin/master`; verify `git log -1` in new worktrees and base on `origin/main`).
- CI runs `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs` and checks the packaged release with `node scripts/coport/verify-release.mjs dist`. The upstream change list is historical.

## Toolchain & Worktree `node_modules`
- Toolchain: `/opt/homebrew/bin/node` (CI uses Node 22; host uses Node 26) and Yarn Classic 1.22 (`/opt/homebrew/bin/yarn`, required by `scripts/build-typings.mjs`, `scripts/prepackage-plugins.mjs`, `scripts/install-deps.mjs`). `npm run <script>` and `./node_modules/.bin/{eslint,tsc,webpack}` also work directly.
- Never symlink top-level `node_modules` in a git worktree: relative `node_modules/tabby-* -> ../tabby-*` links would resolve to the main checkout instead of your worktree. Clone via APFS CoW (`zsh`/`bash` safe; skips `tabby-adb` and `tabby-uac` without glob errors):
```sh
MAIN="$(dirname "$(git rev-parse --git-common-dir)")"
for d in . app tabby-*; do [ -d "$MAIN/$d/node_modules" ] && [ ! -e "$d/node_modules" ] && cp -cR "$MAIN/$d/node_modules" "$d/node_modules"; done
```
- Fresh checkout with no populated main repo: `yarn --network-timeout 1000000`.

## Lint, Typecheck & Build
- Lint: `npm run lint` (full: `eslint --ext ts */src */lib`) or `./node_modules/.bin/eslint --ext ts <dir>` (targeted, e.g. `app/lib`, `tabby-serial/src`).
- Typecheck / typings: `npm run build:typings` (all builtin plugins); `./node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` (main process).
- Full build: `npm run build` (`scripts/coport/build-native.mjs` + `build:typings` + `scripts/build-modules.mjs`).
- Targeted build: `node scripts/coport/build-native.mjs`; `./node_modules/.bin/webpack --config app/webpack.config.main.mjs` (main), `app/webpack.config.mjs` (renderer), or `<plugin>/webpack.config.mjs`.

## Tests & Simulation
- Packaged app simulations default to quiet mode. Coport keeps test windows hidden and avoids taking focus only when both `--user-data-dir` and `COPORT_TEST_HEADLESS=1` are set. Use `COPORT_TEST_HEADLESS=0` to observe the windows.
- Pure zero-DOM TS tests (no TS parameter properties or extension-less imports):
  - `npm run test:ssh-term` (`node --experimental-strip-types --test tabby-ssh/test/*.test.ts`)
  - `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts`
- Plugin internal TS tests (`--experimental-strip-types` fails on TS parameter properties, decorators, extension-less imports, and `tabby-core` stubs—use `scripts/test-register.mjs`, and keep quotes around brace globs in `zsh` because `tabby-electron/test/` does not exist):
  - `npm run test:unit` (`node --import ./scripts/test-register.mjs --test "tabby-{core,settings,terminal,electron,serial}/test/*.test.ts"`)
- Main-process Coport tests (compile fixtures first):
  - `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs scripts/coport/sim/serial-fs-protocol.test.cjs scripts/coport/sim/serial-fs-demux.test.cjs scripts/coport/sim/serial-fs-mcp.test.cjs`
- Packaged app sims (`APP=dist/<out>/mac-arm64/Coport.app`):
  - `python3 -B scripts/coport/sim/coport_serial.py "$APP" --lifecycle|--geometry|--hex-monitor|--split-attach|--serial-ux`
  - `python3 -B scripts/coport/sim/wire_test.py "$APP"`, `python3 -B scripts/coport/sim/coport_shells.py "$APP"`, `scripts/coport/sim/serial_exec.sh "$APP"`, `node scripts/coport/sim/local_folder_shell.mjs "$APP"`, `node scripts/coport/sim/coport_serial_fs.mjs "$APP" --scenario <list>`

## macOS Packaging & Real-Board Serial Guardrail
- Ad-hoc arm64 package: `npm run build && node scripts/prepackage-plugins.mjs && COPORT_BUILD_OUTPUT=dist/<out> node scripts/build-macos.mjs` (optional `COPORT_ELECTRON_DIST=<dir>` reuses cached Electron).
- Verify signature: `codesign --verify --deep --strict dist/<out>/mac-arm64/Coport.app && codesign --verify --strict dist/<out>/mac-arm64/Coport.app/Contents/MacOS/coport-mcp`.
- Install locally: `npm run coport:install` (`node scripts/coport/install-macos.mjs`; flags: `--from <app> --force-quit --skip-shell-integration`).
- **Real-board serial guardrail**: Before opening any hardware serial port (`/dev/cu.usbserial-*`, `/dev/cu.wchusbserial*`), check locks with `lsof /dev/cu.usbserial-*` (or exact `/dev/cu.<port>` to avoid `zsh` nomatch) and `pgrep -fl Coport`. Running `Coport.app` holds `flock(LOCK_EX | LOCK_NB)` on open ports—do not kill the user's app unasked; coordinate disconnect/quit first.
- **Merge & local reinstall guardrail**: When authorized to merge changes to `main`, cold-backup user config/data if storage schema changes, rebuild and overwrite `/Applications/Coport.app` via `npm run coport:install`, verify codesign, and confirm clean real launch before closing.
- **Local signing stability & Local Network smoke**: When rebuilding/reinstalling locally, prefer reusing a stable local signing identity (avoid unnecessary ad-hoc `LC_UUID` churn that triggers macOS Local Network silent blocks on SSH); after reinstall, verify SSH/local network reachability from the installed `.app`.
- **UI discoverability & real-window smoke**: New interactive controls must not rely solely on hidden hover/shortcut discovery; verify the primary new interactive trigger in the packaged `Coport.app` window before handoff.
