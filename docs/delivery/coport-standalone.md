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
