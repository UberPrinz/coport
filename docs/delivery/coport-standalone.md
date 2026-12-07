# Coport 独立工程化交付记录

## M1 · 工程与发布独立化、主进程协议及模块裁剪

- 状态：里程碑已提交。
- 功能分支 `UberPrinz/product_able`，起始提交 `94a3588adccd10274d9e9ceba6a29ebab025bd5e`，汇总目标 `main`。
- 结束提交是新增本记录的提交。执行 `git log -1 --diff-filter=A --format=%H -- docs/delivery/coport-standalone.md` 可获取完整 SHA，后续里程碑追加记录时仍能定位。
- [技术方案](../specs/coport-standalone.md) · [交付计划](../plans/coport-standalone.md)

### 交付范围

- 以 `app/package.json` 的 `0.1.0` 解析发行和开发版本，固定 macOS 打包发布策略并生成 `SHA256SUMS.txt`。新增发布校验脚本，检查产物、签名、plist、随包资源及禁用端点。
- 切换 `coport://` 注册和派发，保留目录及命令解析契约。遗留深链仅聚焦窗口。CLI 帮助使用 Coport，Help → Website 使用共享的 `COPORT_LINKS`，MCP 握手使用应用版本并更新工具和断连文案。
- 移除 Web、Snap、旧 Automator、Sentry、Keygen 发布配置和历史差异门禁。随包提供 MIT 许可及第三方声明，Clink 资源仅保留于 Windows 打包配置。
- 根锁文件移除了 Sentry 与 TypeDoc 条目。发布校验声明直接依赖锁文件中的 `@electron/asar@3.4.1`，复用当前已装版本。

### 验证证据

环境为本机 macOS 27.0.1（26A434，arm64）、Node v26.4.0、Yarn 1.22.22。下表是提交前在同一份可执行源码上的最终实测结果，耗时为每条命令的墙钟时间。

| 命令 | 退出码 | 通过 / 总数 | 耗时 | 备注 |
|---|---:|---:|---:|---|
| `./node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` | 0 | — | 1.187 s | 主进程通过 |
| `./node_modules/.bin/eslint --ext ts app/lib tabby-core/src/coportLinks.ts tabby-core/src/api/index.ts` | 0 | — | 3.898 s | 目标文件 0 错误、0 警告 |
| `npm run build:typings` | 0 | — | 15.470 s | 13 个内置插件声明生成成功 |
| `./node_modules/.bin/webpack --config app/webpack.config.main.mjs && ./node_modules/.bin/webpack --config app/webpack.config.mjs` | 0 | — | 10.480 s | 主进程成功。渲染入口成功，输出 50 条警告，涉及未使用的 TypeScript 入口、Sass 旧版 JS API 和 `any-promise` 动态依赖 |
| `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs scripts/coport/sim/local-folder-shell.test.mjs` | 0 | 20 / 20 | 0.870 s | 独立工程 9 项，目录速开 11 项 |
| `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs scripts/coport/sim/serial-fs-protocol.test.cjs scripts/coport/sim/serial-fs-demux.test.cjs scripts/coport/sim/serial-fs-mcp.test.cjs` | 0 | 43 / 43 | 32.934 s | 原生与 TypeScript 夹具编译成功，串口仲裁、MCP peer UID 和串口文件协议、解复用及 MCP 用例通过 |

首次 lint 检出未绑定的菜单回调、Electron 测试环境兜底的类型声明和变量初始化问题。首次清理快测发现已删除模块目录内的本地依赖残留。修复后重跑了受影响的检查，最终结果见上表。

### 交接

- M2 由 `agy` 在同一分支继续品牌、前端遥测和云同步、语言与插件商店兼容工作。
- M3 一并验证真实 macOS 产物、`verify-release.mjs`、系统深链及完整回归。统一独立审查、远端 CI 和 G3 实机验收均在收尾阶段执行。

## M2 · 品牌视觉资产、前端去 Tabby 化、零遥测/去云同步、语言收敛与插件商店兼容

- 状态：里程碑已提交。
- 功能分支 `UberPrinz/product_able`，起始提交 `6e0f55724bc260413b4933682a54389b7cc9339f`，汇总目标 `main`。
- 结束提交是追加本节的 M2 提交。执行 `git log -1 -S '## M2 ·' --format=%H -- docs/delivery/coport-standalone.md` 可获取完整 SHA。
- [技术方案](../specs/coport-standalone.md) · [交付计划](../plans/coport-standalone.md)

### 交付范围

- 新增离线品牌资产生成脚本 `scripts/coport/generate-brand-assets.mjs`（基于系统原生 `sips`，无新增 npm 依赖），生成纯矢量 `app/assets/logo.svg` 与 `build/icons/icon.svg`、macOS 单色模板托盘图 `app/assets/tray-darwin{,Highlight}Template{@2x,}.png`，以及 `app/assets/tray.png` 与 `build/icons/*.png`；更新启动屏 `app/index.pug` 为 `Coport` 并去除 `sup α`，保留内部 CSS 钩子。
- `tabby-core`：从 `package.json`、`yarn.lock` 与本地 `node_modules` 彻底移除 `mixpanel` 及其孤立传递依赖；从 `configDefaults.yaml` 移除 `enableAnalytics`；改造 `HomeBaseService` 接入 `COPORT_LINKS`、构造时幂等清理 `localStorage` 旧遥测键并保留第三方插件 `@deprecated` 兼容空壳；新增 `utils/coportLocale.ts` 并收敛 `LocaleService` 至 `en-US`/`zh-CN` 及运行时安全回退；新增 `utils/coportConfigCompat.ts` 并在 `ConfigService.migrate()` 末尾幂等归一化旧默认配色名（保持 `version: 8` 且不破坏旧配置，同时移除 `version < 7` 中的上游云同步端点字面量）；清理欢迎页、空启动页、标题栏、安全模式与保险库弹窗中的 Tabby 文案与遥测开关。
- `tabby-settings`：删除 `configSync.service.ts`、`configSyncSettingsTab.component.{ts,pug}` 及注册与默认配置；从设置页移除 Discord、翻译站与遥测开关；新增 `utils/releaseNotes.ts` 零 DOM 解析器并改造 `releaseNotesTab` 接入 `COPORT_LINKS.releasesApi`，支持首页空态/错误态、“Open on GitHub”入口与末页停止分页；更新窗口/保险库/配置页品牌文案。
- 其他前端插件与多语言：`tabby-electron` 默认窗口标题改 `Coport`、更新器常量改用 `COPORT_LINKS.latestReleaseApi` 与 Coport 重启提示；`tabby-terminal` 默认配色更名为 `Coport Default` / `Coport Default Light` 并更新 `%COMSPEC%` 文案；`tabby-ssh` 工作目录检测链接改用 `COPORT_LINKS.cwdDetectionDoc` 并更新空密码/X11 文案；`tabby-auto-sudo-password` 粘贴徽标改为 ` Coport `；`tabby-plugin-manager` 从 `FORCE_ENABLE` 移除 `tabby-web`；`locale/` 仅保留 `en-US.po`、`zh-CN.po` 与 `app.pot`，清零 `zh-CN.po` 中的 Tabby 品牌译文并补齐新增 Coport 文案翻译。
- 测试覆盖：新增 `tabby-core/test/coportStandalone.test.ts` 与 `tabby-settings/test/releaseNotes.test.ts`（并同步将 `test` 排除在 `tabby-{core,settings}/tsconfig*.json` 声明编译之外）；在 `scripts/coport/sim/standalone.test.mjs` 追加 `brand`、`locale` 与 `plugins-and-assets` 静态校验组；在单测 `tabby-core` stub 中复用 `COPORT_LINKS` 单一事实源。

### 验证证据

环境为本机 macOS 27.0.1（26A434，arm64）、Node v26.4.0、Yarn 1.22.22。下表为提交前在同一份可执行源码上的最终实测结果，耗时为每条命令的墙钟时间。

| 命令 | 退出码 | 通过 / 总数 | 耗时 | 备注 |
|---|---:|---:|---:|---|
| `npm run build:typings` | 0 | — | 14.610 s | 13 个内置插件类型检查与声明生成全部通过 |
| `./node_modules/.bin/eslint --ext ts tabby-core/src tabby-settings/src tabby-electron/src tabby-terminal/src tabby-ssh/src tabby-auto-sudo-password/src tabby-plugin-manager/src` | 0 | — | 7.123 s | 7 个受影响模块 0 错误、0 警告 |
| `./node_modules/.bin/webpack --config app/webpack.config.mjs && for m in tabby-core tabby-settings tabby-electron tabby-terminal tabby-ssh tabby-auto-sudo-password tabby-plugin-manager; do ./node_modules/.bin/webpack --config "$m/webpack.config.mjs" \|\| exit 1; done` | 0 | — | 23.757 s | `app` 与 7 个受影响前端插件全部构建成功（仅既有 Sass 旧版 JS API 及 `any-promise` 警告）；11 个产物 JS 文件扫描 0 条禁用上游端点命中 |
| `npm run test:unit && npm run test:ssh-term` | 0 | 103 / 103 | 1.432 s | `test:unit` 53/53（含新增 `coportStandalone` 8 项与 `releaseNotes` 4 项），`test:ssh-term` 50/50 |
| `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs scripts/coport/sim/local-folder-shell.test.mjs` | 0 | 23 / 23 | 0.788 s | `standalone.test.mjs` 12/12（含 M2 `brand`、`locale`、`plugins-and-assets` 组），`local-folder-shell.test.mjs` 11/11 |

首次验证发现三处小问题：ESLint 报 `HomeBaseService.mixpanel` 可推断类型及 `SettingsModule` 仅含构造函数；`tabby-serial` 与 `tabby-ssh` 单测内置的 `tabby-core` stub 缺少 `COPORT_LINKS` 导出；`standalone.test.mjs` 的 Windows 注册表白名单正则需匹配转义反斜杠。全部修复后重跑相关检查，结果均退出码 0（见上表）。

### 交接

- M3 交接 `Codex` 在同一分支 `UberPrinz/product_able` 继续：完成根目录开源文档重写、多余多语言 README 与上游残留文件清理、`.github/workflows/build.yml` 独立流水线、L2/L3 独立应用验收脚本及全量 L0–L3 收尾验证。
- 统一独立审查、远端 CI 与 G3 实机验收留待 M3 收尾完成后由编排方统一触发。

## M3 · 开源文档、独立发布与全量回归

- 功能分支 `UberPrinz/product_able`，起始提交 `630c89f3`，目标 `main`。统一审查轮次为 0，由编排方发起。
- 中文和英文 README 覆盖嵌入式工作流、macOS 安装、stdio MCP、`coport://`、插件、隐私及许可。退役上游仓库文件，冻结历史修改清单。SSH 文档明确 Coport 使用 OSC 1337 的 `CurrentDir`，可与现有 OSC 7 一起发出。
- CI 在 Lint 运行独立工程契约测试。macOS 作业校验 app、MCP shim、DMG、ZIP 和校验文件，再上传三个发行资产。Release 作业仅响应 `v*` tag 的 push。
- 打包测试默认启用静默模式，仅当提供隔离 `--user-data-dir` 且 `COPORT_TEST_HEADLESS=1` 时隐藏窗口和 Dock、禁止窗口聚焦与注册全局快捷键，并保留 CDP 渲染。用 `COPORT_TEST_HEADLESS=0` 可观察窗口。静默版在原生托盘调用前记录同一个 tooltip 值，实际托盘显示留待 G3。
- 主机为 macOS 27.0.1（26A434）、arm64、Node 26.4.0、Yarn 1.22.22。短测检查窗口隐藏、不可聚焦、无焦点且 Dock 隐藏，AppKit 的 50 次前台采样中测试包出现 0 次。英语设置页和简体中文安全模式截图已目检清晰可读。
- 本机安装的 Coport 正占用真实串口。LaunchServices 的 L3 读回随 G3 安装被测包后运行，Automation 只使用私有 PTY 和隔离数据目录。

### 实测证据

下表记录 M3 提交前在功能分支上的实测结果。开发包使用工作区基线的开发版本号 `0.1.0-dev.g630c89f3`。表中 `$APP` 为 `dist/standalone-m3/mac-arm64/Coport.app`，日志位于 `dist/standalone-evidence/logs/`，耗时以墙钟秒计。M3 提交可用 `git log -1 -S '## M3 ·' --format=%H -- docs/delivery/coport-standalone.md` 定位。提交后以 M3 SHA 重打最终版本与复验，复验记录保存到 `dist/standalone-evidence/final/`。

| 实际命令 | 退出码 | 通过数 | 耗时 | 日志 |
|---|---:|---:|---:|---|
| `npm run lint` | 0 | — | 16 s | `lint.log` |
| `npm run build:typings` | 0 | 13/13 插件 | 24 s | `typings.log` |
| `./node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` | 0 | — | 3 s | `main-tsc.log` |
| `npm run test:ssh-term` | 0 | 50/50 | 1 s | `ssh-unit.log` |
| `npm run test:unit` | 0 | 53/53 | 2 s | `unit.log` |
| `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 42/42 | 2 s | `standalone.log` |
| `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs scripts/coport/sim/serial-fs-protocol.test.cjs scripts/coport/sim/serial-fs-demux.test.cjs scripts/coport/sim/serial-fs-mcp.test.cjs` | 0 | 43/43 | 40 s | `main-units.log` |
| `npm run build && node scripts/prepackage-plugins.mjs` | 0 | — | 42 s | `build.log` |
| `USE_HARD_LINKS=false COPORT_ELECTRON_DIST="$PWD/node_modules/electron/dist" COPORT_BUILD_OUTPUT=dist/standalone-m3 node scripts/build-macos.mjs` | 0 | 2/2 归档及校验文件 | 36 s | `package.log` |
| `node scripts/coport/verify-release.mjs dist/standalone-m3` | 0 | 23/23 | 1 s | `verify.log` |
| `"$APP/Contents/MacOS/Coport" --help --user-data-dir="$(mktemp -d)"` | 0 | 1/1 | 1 s | `help.log` |
| `node scripts/coport/sim/standalone_app.mjs "$APP" --scenario brand-ui,url,legacy-config,links,plugins-search,plugins-load --evidence-dir dist/standalone-evidence` | 0 | 6/6 | 55 s | `standalone-app.log` |
| `python3 -B scripts/coport/sim/wire_test.py "$APP"` | 0 | 5/5 检查组 | 15 s | `wire.log` |
| `python3 -B scripts/coport/sim/shim_autostart.py "$APP"` | 0 | 1/1 | 1 s | `shim.log` |
| `python3 -B scripts/coport/sim/coport_shells.py "$APP"` | 0 | 1/1 综合组 | 31 s | `shells.log` |
| `python3 -B scripts/coport/sim/serial_exec.py "$APP" all` | 0 | 239/239，含 200 条命令 | 53 s | `serial-exec.log` |
| `node scripts/coport/sim/coport_serial_fs.mjs "$APP" --scenario browse,fallback,filter,coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,fault,disconnect,restart --rate 11520` | 0 | 14/14 | 275 s | `serial-fs.log` |
| `node scripts/coport/sim/local_folder_shell.mjs "$APP"` | 0 | 11/11 场景 | 33 s | `local-folder.log` |
| `node scripts/coport/smoke.mjs "$APP"` | 0 | 1/1 | 7 s | `smoke.log` |
| `python3 -B scripts/coport/sim/coport_serial.py "$APP" --lifecycle` | 0 | 1/1 综合组，含 channel_lost | 12 s | `smoke-lifecycle.log` |
| `GITHUB_REF=refs/tags/v0.1.0 USE_HARD_LINKS=false COPORT_ELECTRON_DIST="$PWD/node_modules/electron/dist" COPORT_BUILD_OUTPUT=dist/standalone-m3-tag node scripts/build-macos.mjs` | 0 | 2/2 归档及校验文件 | 36 s | `tag-package.log` |
| `GITHUB_REF=refs/tags/v0.1.0 node scripts/coport/verify-release.mjs dist/standalone-m3-tag` | 0 | 23/23 | 1 s | `tag-verify.log` |
| `node scripts/coport/sim/standalone_app.mjs dist/standalone-m3-tag/mac-arm64/Coport.app --scenario brand-ui --evidence-dir dist/standalone-evidence/tag` | 0 | 1/1 双语品牌场景 | 12 s | `tag-brand.log` |

- 独立应用的逐场景耗时、DOM、截图及持续 CDP 网络记录保存在 `dist/standalone-evidence/standalone-app.json`、`brand-ui.json`、`brand-{en-US,zh-CN}-*.png`、`legacy-config-requests.json`、`url.json`、`links.json`、`plugins-search.json` 与 `plugins-load.json`。旧配置仅发出一个 Coport GitHub Releases 请求，禁用请求为 0。版本说明空态由 CDP 返回固定的 HTTP 200 空列表，插件搜索使用真实 npm 请求。
- 首轮产物扫描命中了 linkifier 编译输出中的旧 GitHub 链接注释。保留上游引用编号并移除该 URL 后，产物扫描通过。串口文件浏览器的重启用例曾读到旧 CDP 端口。每次启动前移除隔离目录里的旧端口文件后，定向和全量回归通过。
- 开发包和 SHA256 校验文件见 `dist/standalone-m3/`，用 `GITHUB_REF` 模拟的 `0.1.0` tag 包见 `dist/standalone-m3-tag/`。本地复用了 CI 的 electron-builder 兼容处理及缓存的 arm64 Electron。运行期产生既有 Sass 和 Electron 依赖警告。
- L3 在 G3 安装被测版本并首启后运行 `node scripts/coport/sim/standalone_app.mjs "$APP" --scenario launchservices`，查询采用只读 JXA。本次未覆盖安装、终止用户实例或打开真实串口。远端 CI 待统一审查后由汇总 MR 触发。


## R1 审查与修复

第 1 轮独立审查已完成。R1 修复从 `088e6952` 开始，R2 增量关闭核验交编排方执行。

- F1（P0）由新增本节的 R1 提交修复。版本解析优先采用显式 CI 引用，分支和 PR 即使在相同的发行 tag 提交上也始终生成开发版。仅在本地缺省或空引用时按 HEAD tag 选择频道，方案和回归断言已同步。
- F2–F6（P2）由 `088e6952` 和新增本节的 R1 提交修复。`088e6952` 在版本说明任意后续页加载失败时保留已加载条目并显示错误提示与 GitHub 入口，同时恢复 `HomeBaseService.mixpanel: any` 的公开类型。新增本节的提交保留已有串口标签的 renderer 聚焦消息，在静默模式下抑制原生窗口前置，并恢复原生 Dock reopen AppleEvent 到 `activate` 的生命周期覆盖。独立版本测试从 `app/package.json` 读取实际版本，纯函数边界使用独立测试输入。
- 新增本节的 R1 提交可用 `git log -1 -S '## R1 审查与修复' --format=%H -- docs/delivery/coport-standalone.md` 定位。

### 统一验证

在 macOS arm64 上以 `COPORT_TEST_HEADLESS=1` 运行，串口生命周期使用私有 PTY。日志路径相对于 `dist/standalone-evidence/r1-fix/logs/`，耗时为墙钟秒。打包前重编 `dist/coport-m1/reopen`。表中为提交前同源码的验证结果，最终 SHA 开发包的复验日志留在 `dist/standalone-evidence/r1-fix/final/`。

| 命令 | 退出码 | 通过数 | 耗时 | 日志 |
|---|---:|---:|---:|---|
| `npm run lint` | 0 | — | 17 s | `lint.log` |
| `./node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` | 0 | — | 2 s | `main-tsc.log` |
| `npm run build:typings` | 0 | 13/13 插件 | 16 s | `typings.log` |
| `npm run test:unit && npm run test:ssh-term` | 0 | 55/55 + 50/50 | 2 s | `unit.log` |
| `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs scripts/coport/sim/local-folder-shell.test.mjs` | 0 | 27/27 | 2 s | `standalone.log` |
| `npm run build && node scripts/prepackage-plugins.mjs` | 0 | — | 41 s | `build.log` |
| `USE_HARD_LINKS=false COPORT_ELECTRON_DIST="$PWD/node_modules/electron/dist" COPORT_BUILD_OUTPUT=dist/standalone-m3 node scripts/build-macos.mjs && node scripts/coport/verify-release.mjs dist/standalone-m3` | 0 | 23/23 发布检查 | 37 s | `package.log` |
| `node scripts/coport/sim/standalone_app.mjs dist/standalone-m3/mac-arm64/Coport.app --scenario brand-ui,url,links --evidence-dir dist/standalone-evidence/r1-fix` | 0 | 3/3 | 18 s | `brand-url-links.log` |
| `node scripts/coport/smoke.mjs dist/standalone-m3/mac-arm64/Coport.app && python3 -B scripts/coport/sim/coport_serial.py dist/standalone-m3/mac-arm64/Coport.app --lifecycle` | 0 | 2/2 检查组 | 21 s | `smoke-lifecycle.log` |

AppKit 记录 100 次前台采样，测试包成为前台应用 0 次。生命周期日志记录了 `activate` 后同源串口会话与历史恢复。重开窗口和复用已有串口视图后，原生窗口均隐藏且无焦点，renderer 收到聚焦消息。截图和 JSON 见 `dist/standalone-evidence/r1-fix/`，签名产物见 `dist/standalone-m3/`。

### G3 待用户裁决

- P3 托盘版本验收。`scripts/coport/sim/standalone_app.mjs` 的静默路径校验计算出的 tooltip，`app/lib/app.ts` 在该路径跳过原生 `Tray.setToolTip`。留待 G3 在显示原生托盘时确认真实 tooltip。
- P3 基础版本前导零。`scripts/coport/version.mjs` 接受 `00.1.0` 一类输入。留待 G3 决定是否收紧解析器契约。

## R2 核验与 G3 真机验收

- 累计审查 2 轮（R1 首审与 R2 增量关闭核验）。R2 对 `c42e77a6..4c512168` 进行只读核验，确认 F1（P0）及 F2–F6（5 项 P2）全部关闭，无 P0/P1 残留。
- G3（R8 / L4）通过。用户在本机 macOS arm64 安装并运行 `0.1.0-dev.g4c512168`（`4c512168`），确认品牌视觉、托盘、双语设置页和插件商店体验通过。
- 用户同步放行 3 项非阻塞尾项：R2 新增的 P2 为独立运行 `smoke.mjs` 依赖 `build-fixtures.mjs` 生成 `dist/coport-m1/reopen`。R1 的 2 项 P3 分别为静默路径只检查计算出的托盘 tooltip，以及 `version.mjs` 接受基础版本前导零。
- L3 只读查询运行 `node scripts/coport/sim/standalone_app.mjs dist/standalone-m3/mac-arm64/Coport.app --scenario launchservices --evidence-dir dist/standalone-evidence/g3`。安装版本校验通过；JXA 输出 `handlers: {}`，在 `coport` 断言处退出 1。原始记录见 `dist/standalone-evidence/g3/launchservices.json`。
- 同机使用 Swift 直接只读调用 `LSCopyDefaultHandlerForURLScheme`，实测 `handlers.coport === 'local.coport.app'`，`handlers.tabby === 'local.coport.app'`。`NSWorkspace` 将 `coport://` 解析到 `/Applications/Coport.app`，将 `tabby://` 解析到旧版 `1.0.239-nightly.0` 开发包。当前安装包的 `Info.plist` 只声明 `coport`，历史 `tabby` 绑定按[技术方案](../specs/coport-standalone.md)的已知限制放行。补充证据见 `dist/standalone-evidence/g3/launchservices-native.json`。
