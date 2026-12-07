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
