# Coport 独立工程化与首个 macOS 发布基线（coport-standalone-v0.1）交付计划

- 方案与基线：[docs/specs/coport-standalone.md](../specs/coport-standalone.md)，分支 `UberPrinz/product_able`，基线提交 `33c9177b`（与 `origin/main` 一致）。
- 目标与现状：当前仓库仍携带 Tabby 上游白名单门禁、`v1.0.238` 历史版本推导、`tabby://` URL 协议、Mixpanel/Sentry/Keygen/Tabby Web 云同步、`web`/`tabby-web`/`snap`/旧 Automator workflow 及界面/CLI/MCP/多语言中的 Tabby 品牌残留。目标是将其收敛为面向嵌入式工程师的独立发布工程，交付首个 macOS arm64 版本 `0.1.0`，同时保留 `tabby-plugin-manager` 及 Tabby 插件市场兼容。
- 约束：沿用现有仓库 `UberPrinz/coport` 与当前工作区 `/Users/shenyue/orca/workspaces/coport-tabby/product_able`（不新建仓库、不建嵌套 worktree）；首发 macOS arm64 ad-hoc 签名；同一工作区按里程碑串行交接，禁止并行写入同一工作区。
- 确认与授权：G1 已由用户明确确认（采用选项 A 独立发布基线、`0.1.0` 版本、`coport://` 协议、保留插件商店、首发 macOS ad-hoc 签名）；独立方案（`antigravity` · `Claude Opus 5.5`）与编排方方案已完成合成且无实质分歧，G2 自动通过；当前已获授权连续推进全部里程碑（M1–M3）直至统一独立审查、G3 真机验收与汇总 MR 就绪。
- MR 汇总边界：全部功能里程碑（M1–M3）沿用同一功能分支 `UberPrinz/product_able`，目标合并分支 `main`；中间里程碑以快速静态检查＋定向快测通过并提交 commit 结束（不做中间审查、不跑收尾重测），待 M3 收尾集中执行 1 次全量 L0–L3 与唯一一次累计 diff 独立审查后，统一创建/更新汇总 MR 并跟进 CI。

## MVP 建议

**推荐的首期闭环：** 嵌入式工程师从 `UberPrinz/coport` 下载独立打包的 macOS arm64 `Coport.app`（`0.1.0`），零 Tabby 视觉残留、零上游遥测/云服务连接、以独立 `coport://` 协议与原版 Tabby 互不冲突地运行，完整使用共享串口、串口文件浏览器、ADB、SSH/SFTP、本地目录与 MCP 能力，并继续在「设置 → 插件」中使用 Tabby 插件生态。

| 范围 | 需求引用与能力 | 保留／推迟的理由 | 去向 |
|---|---|---|---|
| 首期包含 | R1 独立身份与版本产物、R2 `coport://` 协议、R3 零遥测与上游链接清空、R4 品牌/CLI/MCP 文案统一与中英语言收敛、R5 插件商店兼容 Tabby 生态、R6 冗余裁剪后零回归、R7 开源文档与独立 CI 发布流水线、R8 macOS 实机品牌观感 | 缺任一项都无法形成可独立公开发布、无 Tabby 残留且核心功能零回归的首个 `0.1.0` 基线 | M1、M2、M3 |
| 首期推迟 | 动态嵌入式工作台首屏（实时发现 USB 串口/ADB 设备与一键复制 MCP 配置）、Apple 公证签名/Homebrew Cask、Windows/Linux 跨平台构建与 MCP shim、源码内部 `tabby-*` 目录更名 | 不影响首个独立 macOS `0.1.0` 工程化与发布闭环；且保留内部 `tabby-*` 包名是兼容 Tabby 插件市场的前提 | 后续独立 `/dev-flow` 需求 |

- 成功判据：满足 [docs/specs/coport-standalone.md](../specs/coport-standalone.md) 验收矩阵全部 L0–L3 自动化验证项（零回归、零禁用端点、品牌扫描零未登记命中、打包与 `verify-release.mjs` 通过）以及 L4 实机品牌观感验收；PR 推送后 GitHub Actions `Lint` 与 `macOS-Build` 全部通过。
- 价值反馈：G3 真机验收由用户在 macOS 实机亲自检查品牌视觉、托盘图标与插件商店体验；正式发版（打 `v0.1.0` tag）由用户合入 MR 后自行决策触发。
- 主要风险与前置验证：无阻塞前置预研。主要工程风险为（1）删除 `web`/`tabby-web` 与 `mixpanel`/`@sentry/*` 后依赖安装或 webpack 构建断裂——通过 M1/M2 定向构建与 M3 全量打包校验控制；（2）清理 Tabby 文案误伤第三方插件加载契约或旧配置兼容——通过保留内部 `tabby-*` 标识清单、离线夹具插件加载测试与旧配置 30s 零请求 L2 用例控制。
- 取舍与待决定事项：无未决项，全部决策已在 G1/G2 确认。

## 里程碑计划

MVP 覆盖：**M1 + M2 + M3** 共同构成完整 `coport-standalone-v0.1` MVP 闭环。

| 里程碑与归属 | 可验收结果与范围 | 需求／验收引用 | 主要负责方（路由） | 前置条件 | 结束条件 |
|---|---|---|---|---|---|
| **M1 · MVP**：工程与发布独立化、主进程协议/CLI/MCP 与冗余模块裁剪 | 独立版本解析 `0.1.0`（`version.mjs`、`vars.mjs`、`app/package.json`）；`build-macos.mjs` 去 Keygen 并输出 `SHA256SUMS.txt`；新增 `verify-release.mjs`；`coport://` 协议切换与历史 `tabby` 释放；CLI `--help` 改 `coport`；Help → Website 接入 `COPORT_LINKS`；MCP `serverInfo.version` 与文案改 Coport；彻底删除 Sentry、`dev-app-update.yml`、`web/`、`tabby-web/`、`tabby-web-demo/`、`firebase.json`、`snap/`、`extras/automator-workflows/`、`check-upstream-diff.mjs` 等冗余模块；更新 `electron-builder.yml`（排除 `clink`、纳入 `LICENSE`/`THIRD_PARTY_NOTICES.md`）与 `LICENSE`/`THIRD_PARTY_NOTICES.md` | R1（版本解析与产物契约）、R2（`coport://` 解析）、R3（移除 Sentry/Keygen 与 Help 菜单外链）、R4（CLI/MCP 文案）、R6（裁剪构建脚本与主进程单测）、R7（`LICENSE`/`THIRD_PARTY_NOTICES.md`）；对应验收矩阵 L0/L1 行 | **Codex**（非前端） | 方案与计划已定稿提交；worktree `node_modules` 已通过 APFS CoW 就绪 | 主进程 `tsc --noEmit`、目标目录 `eslint`、`build:typings`、`standalone.test.mjs`（M1 组）、`local-folder-shell.test.mjs` 与主进程 `.test.cjs` 全部通过；提交 M1 commit 并更新交付记录（不做审查，不跑打包重测） |
| **M2 · MVP**：品牌视觉资产、前端去 Tabby 化、零遥测/去云同步、语言收敛与插件商店兼容 | 生成矢量 `logo.svg`、`icon.svg` 与 macOS 单色模板托盘图；清理启动屏/欢迎页/空启动页/标题栏/默认窗口标题/设置页/弹窗/SSH/终端配色/自动 sudo 提示中的 Tabby 品牌；移除 `mixpanel`、`ConfigSync` 与遥测/Discord/翻译入口；`releaseNotesTab` 改指向 `UberPrinz/coport` 并支持空态/错误态；`LocaleService` 收敛至 `en-US`+`zh-CN` 并实现运行时安全回退；`ConfigService` 加载时幂等归一化默认配色名（保持 `version: 8`）；更新 `zh-CN.po` 并清理其余 22 份 `.po`；`tabby-plugin-manager` 移除 `tabby-web` 残留 | R3（零遥测/去云同步/渲染外链）、R4（界面品牌与双语收敛回退）、R5（插件商店兼容）；对应验收矩阵 L0/L1 前端与品牌扫描行 | **agy**（前端，默认模型） | M1 commit 已落地当前分支 `UberPrinz/product_able` | `build:typings`、受影响前端模块 webpack 构建、目标目录 `eslint`、`npm run test:unit`（含 `coportStandalone.test.ts` 与 `releaseNotes.test.ts`）、`standalone.test.mjs`（品牌/语言组）全部通过；提交 M2 commit 并更新交付记录（不做审查，不跑打包重测） |
| **M3 · MVP 收尾**：开源文档重写、CI 流水线、L2/L3 独立应用验收脚本与全量收尾验证 | 删除 9 份多余多语言 README 与上游残留文件/多余 workflow；重写中英文 `README.md`、`README.zh-CN.md`、`HACKING.md`、`CODE_OF_CONDUCT.md`、`.github/ISSUE_TEMPLATE/*`、`.github/dependabot.yml`、`.gitignore`、冻结 `upstream-changes.md` 并更新 `coport-fork.md` 备注；更新 `.github/workflows/build.yml`；补齐 `standalone.test.mjs`（docs/ci 组）与 `standalone_app.mjs`（含 `renderer.mjs` CDP `watch()` 与 `tabby-coport-fixture` 离线插件夹具）；执行全量 L0–L3（含 `[重测·收尾]` 打包、`verify-release.mjs`、`standalone_app.mjs` 全部场景与既有全套打包回归） | R1–R7 全部 L0–L3 验收矩阵行（含全部 `[重测·收尾]`） | **Codex**（非前端） | M2 commit 已落地当前分支 `UberPrinz/product_able` | 全量静态检查、单测、macOS arm64 打包、`verify-release.mjs`、`standalone_app.mjs` 全场景与全套既有打包回归全部退出码 0；提交 M3 commit 并将客观命令、退出码、耗时与截图路径写入交付记录 `docs/delivery/coport-standalone.md`，返回编排方触发唯一一次统一独立代码审查 |

### M1 交付边界 · 工程与发布独立化、主进程协议/CLI/MCP 与冗余模块裁剪

- 执行边界：严格限定于 spec「影响范围」中的构建/发布脚本、包元数据、主进程、冗余模块/文件裁剪、`tabby-core/src/coportLinks.ts`（单一事实源供主进程与前端共用）、`LICENSE`/`THIRD_PARTY_NOTICES.md` 及对应 L0/L1 定向测试；不触碰 M2 前端组件/样式/图标/`locale/` 与 M3 仓库 README/`build.yml` 以外的收尾项。
- 设计与验收就绪：spec 已定稿，共享依赖（`COPORT_LINKS`、`COPORT_URL_SCHEME`、`resolveCoportVersion`）契约与验收入口均已明确。
- 最早联调点：M1 提交即通过 `standalone.test.mjs`、`local-folder-shell.test.mjs` 与主进程 `.test.cjs` 套件验证版本解析、`coport://` 解析、CLI `--help` 与 MCP 协议兼容性。

| 仓库／现有工作区 | 当前任务与责任 | 里程碑起始提交／功能分支／最终目标分支 | 对端／环境依赖 |
|---|---|---|---|
| `/Users/shenyue/orca/workspaces/coport-tabby/product_able` | M1 编码、定向快测、更新交付记录并提交 commit | 起始：`94a3588a`／分支：`UberPrinz/product_able`／目标：`main` | 本地 Node 22+、Yarn Classic 1.22、主仓 APFS CoW `node_modules` |

## 当前进展与问题

| 里程碑 | 当前状态与实际结果 | 起止 commit／证据／交付记录／汇总 MR | 下一动作与负责方 |
|---|---|---|---|
| M1 | 里程碑已提交。六条定向验证命令均退出 0，单测 20/20 与 43/43 | 起始 `94a3588a`，结束 `6e0f5572`（[交付记录](../delivery/coport-standalone.md)） | 交接 **agy** 执行 M2 |
| M2 | 里程碑已提交。五条定向验证命令均退出 0，单测 53/53、SSH 50/50、独立工程与目录速开 23/23 | 起始 `6e0f5572`，结束于追加 M2 节的[交付记录](../delivery/coport-standalone.md)提交 | 交接 **Codex** 执行 M3 |
| M3 | 开源文档、独立 CI 和静默打包验收已完成，本机全量收尾通过 | `630c89f3..c42e77a6`，[交付记录](../delivery/coport-standalone.md)记录测试与产物 | R1 修复与 R2 增量核验已完成 |
| R2 / G3 | F1–F6 已关闭，R8 真机体验验收通过，用户放行 3 项非阻塞尾项。L3 原生只读复核确认当前包接管 `coport://`，旧版开发包仍绑定 `tabby://` | 被测提交 `4c512168`，[交付记录](../delivery/coport-standalone.md#r2-核验与-g3-真机验收)记录验收和 L3 原始查询 | **Codex** 创建目标为 `main` 的汇总 PR，跟进 GitHub Actions |

MVP 进展：M1–M3 开发与本机全量收尾通过。统一独立审查共 2 轮，G3 真机验收已通过，L3 历史绑定按已知限制放行。G4 的 CI 链接和最终结果记录在汇总 PR。
