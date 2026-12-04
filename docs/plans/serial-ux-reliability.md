# serial-ux-reliability 交付计划

- 方案与基线：[docs/specs/serial-ux-reliability.md](../specs/serial-ux-reliability.md)，功能分支 `feat/serial-ux-reliability`（起点 `883ed281`，基于 `feat/local-folder-shell`）。
- 目标与现状：彻底解决 Coport 串口「离线/掉线撞 `ENOENT` 卡死、关标签后台占坑致 `config_conflict` 闪退或与 WindTerm 互斥、`/dev/tty.*` 枚举致 WCH 优先与苹果提示失效、运行时切高波特率报 `EINVAL`、重复弹波特率选择框、无法随时刷新切口」问题，同时严格控制 UI 改动面（不加侧边栏、保留用户既有蓝牙黑名单）。
- 约束：macOS arm64 为主目标；遵守 `docs/coport/upstream-changes.md` 上游白名单；同一工作区按改动范围串行交接（非前端 → Codex `--model gpt-6.2-astra`，前端 → agy，统一只读审查 → Codex `--model gpt-6.2-astra`）。
- 确认与授权：G1（S1–S9 与量化阈值、L 级分级、路由）与 G2（路线 A：自有 `queuedRead.c` + 主进程纯引用计数与原子参数记忆 + 渲染端重连控制）均已由用户确认；全部里程碑（M1–M3）已获执行授权，持续推进至统一审查收敛、G3 真机验收与汇总 MR 就绪。
- MR 汇总边界：单仓库 `coport-tabby` 沿用同一分支 `feat/serial-ux-reliability`，M1/M2 以快速静态检查 + 阶段定向快测通过并提交 commit 结束（不做中间审查、不跑收尾重门禁）；M3 完成跨端联调与 1 次全量 L0–L3 后交回编排方触发唯一一次统一代码审查，经 G3 终验后创建汇总 PR（目标分支以仓库默认合并策略对齐 `main` / `feat/local-folder-shell`）并跟进 CI。

## MVP 建议

**推荐的首期闭环（即 G1 已确认的完整 S1–S9）：** 开发者在 macOS 上用 Coport 调试 FTDI/CH340 硬件串口并与 AI（MCP）及 WindTerm 协作时，能够一键直连 `/dev/cu.*`（记住波特率不弹窗）、随时刷新切口与在线切高波特率、断线/占坑自动等待恢复、关标签无 AI 绑定时立即释放端口。

| 范围 | 需求引用与能力 | 保留 / 推迟的理由 | 去向 |
|---|---|---|---|
| 首期包含 | S1（`/dev/cu.*` 统一、WCH 优先与旧黑名单兼容）、S2（纯引用计数与 MCP 共存）、S3（冲突不闪退就地接回/替换）、S4/S5（500/1000 ms 自动等待重连、暂停/按键重试与资源上限）、S6（按设备记参数与 Recent 修复）、S7（工具栏全状态刷新切口/改速与 `Alt-K`）、S8（原生 `IOSSIOSPEED` 高波特率切换修复）、S9（真机热插拔与多工具终验） | S1–S8 共同构成「可靠连接 + 随时刷新 + 零占坑」的最小可用闭环，缺任一项都会残留核心故障（如无 S2 仍占坑、无 S4/S5 拔插仍卡死、无 S8 高波特率仍切不动） | M1 + M2 + M3 |
| 首期推迟 | 无（已按用户指示在 G1/G2 排除常驻侧边栏、隐式蓝牙过滤与纯 MCP 无 UI 后台自动重连） | 保持改动面精简聚焦，不引入多余 UI 与私有解析器耦合 | 不排期 |

- 成功判据：全部自动化矩阵行（L0–L2，含 `[重测·收尾]`）通过、统一审查收敛无常规 P0/P1、G3 真机验收项（S9 三项 L4）由用户确认通过、汇总 PR CI 全绿。
- 价值反馈：G3 真机验收阶段由用户在真实 FTDI/CH340 与 WindTerm 环境下实测反馈。
- 主要风险与前置验证：G2 已选择路线 A，消除第三方补丁重编与 `@xterm/headless` 内部重置两项高风险假设；剩余可控风险为跨进程 IPC 契约同步与既有 `smoke.mjs` 生命周期断言更新，通过在 M1 先定主进程契约、M2 接入前端、M3 集中跑打包仿真闭环控制。

## 里程碑计划

MVP 覆盖：M1 + M2 + M3 共同构成完整首期范围。

| 里程碑与归属 | 可验收结果与范围 | 需求 / 验收引用 | 主要负责方 | 前置条件 | 结束条件 |
|---|---|---|---|---|---|
| M1 · MVP（主进程与原生层） | 完成 `queuedRead.c` 异步 `openSerialPort`（先 `flock` 后 `termios`）与 `setBaudRate`（`IOSSIOSPEED` + `TIOCOUTQ`）、`serialDevice.ts` 规范 `/dev/cu.*` 枚举、`sessionManager.ts` 纯引用计数/优先 `cu.*`/版本锁冲突替换、`serialSettingsStore.ts` 原子参数记忆、`serialIpc.ts` 与 `mcpTools.ts` 契约升级及对应 L0/L1 定向测试 | 方案「目标架构」「交互协议」功能 1–6；验收矩阵：`/dev/cu.*` 解析、纯引用计数主进程侧、冲突替换、参数账本、原生 `openSerialPort`/`setBaudRate` | Codex（`--model gpt-6.2-astra`） | 方案定版与分支 `feat/serial-ux-reliability` 就绪 | `node scripts/coport/sim/build-fixtures.mjs`、扩展后的 `serial-arbitration.test.cjs` 与 `mcp-peer-uid.test.cjs`、`yarn run lint` 与 `check-upstream-diff.mjs` 通过并提交 M1 commit（不做中间审查、不跑收尾全量打包） |
| M2 · MVP（前端交互与重连控制） | 完成零 DOM `serialReconnect.ts`（500/1000 ms、暂停、按键不入队）及单测、WCH 排序与黑名单 `devtty`/`devcu` 兼容、`Recent` 参数保留、`SelectorModalComponent` 原地刷新、`Alt-K` 专用串口选择器、串口工具栏全状态切口/改速/窄分屏适配及冲突就地接回/替换卡片 | 方案「交互过程」「状态机」；验收矩阵：S1 列表与黑名单、S3 冲突 UI、S4/S5 重连控制器单测、S6 记忆应用与 Recent、S7 工具栏与 `Alt-K` | agy（独立上下文，默认模型） | M1 commit 已落地，主进程 IPC 契约就绪 | `serialReconnect.test.ts`、`serial-profiles.test.mjs`、`yarn run build:typings`、`yarn run lint`、`yarn run build` 与 `check-upstream-diff.mjs` 通过并提交 M2 commit（不做中间审查） |
| M3 · MVP（跨端仿真验收与全量收尾） | 更新并扩展 `scripts/coport/smoke.mjs`、`coport_serial.py`、`serial-core.cjs` 覆盖纯引用计数（无 MCP 释放 + 有 MCP 保活）、冲突两按钮、离线/掉线/忙等待与 500/1000 ms 节奏、≥30 s 稳态、16 台上限、窄分屏工具栏与 `Alt-K` 刷新；执行 1 次全量 L0–L3（含签名打包、全套 sim 与既有回归）并记录交付证据 | 验收矩阵全部 L0–L2 行（含全部 `[重测·收尾]` 与既有回归） | Codex（`--model gpt-6.2-astra`） | M2 commit 已落地 | 全部 L0–L2（含 `[重测·收尾]`）与签名/白名单门禁通过，提交 M3 commit 并写齐 `docs/delivery/serial-ux-reliability.md`，交回编排方触发唯一一次统一独立代码审查 |

### M1 执行范围与交接

- 执行边界：仅改动主进程/原生层（`app/lib/coport/*`、`app/lib/index.ts`）、对应主进程单测/夹具（`scripts/coport/sim/build-fixtures.mjs`、`serial-arbitration.test.cjs`、`mcp-peer-uid.test.cjs`）及 `docs/coport/upstream-changes.md` 白名单登记；**不改动**前端 Angular 组件（留给 M2 agy），保持现有渲染器在 M2 落地前对 `coport-serial:ensure` / `detach` / `update-baudrate` 的兼容调用不崩溃。
- 设计与验收就绪：方案 `docs/specs/serial-ux-reliability.md` 已定版，无未决项或阻塞预研。
- 最早联调点：M1 结束时即通过 `build-fixtures.mjs` 编译真实 `coport-queued-read.node` 与主进程模块，在真实 macOS PTY 与外部 `flock` 句柄上验证核心链路。

| 仓库 / 现有工作区 | 当前任务与责任 | 里程碑起始提交 / 功能分支 / 最终目标分支 | 对端 / 环境依赖 |
|---|---|---|---|
| `/Users/shenyue/project/coport-tabby` | 实现 M1 主进程原生扩展、纯引用计数、参数持久化、IPC 扩展与 M1 定向测试 | `a769282a` / `feat/serial-ux-reliability` / `main` | macOS arm64 本机 `clang`、Node 22、Electron 43 |

## 当前进展与问题

| 里程碑 | 当前状态与实际结果 | 起止 commit / 证据 / 交付记录 / 汇总 MR | 下一动作与负责方 |
|---|---|---|---|
| M1 | 主进程与原生层定向验收通过 | `a769282a..5c840b52`，见[交付记录](../delivery/serial-ux-reliability.md) | 交接 M2 |
| M2 | 前端交互与重连控制定向验收通过 | `042324ce..4cd2c5b5`，见[交付记录](../delivery/serial-ux-reliability.md) | 交接 M3 |
| M3 | 打包跨端仿真及全部自动化门禁通过 | `94ec1809..ced5b76b`，见[交付记录](../delivery/serial-ux-reliability.md) | 进入统一独立审查（R1） |
| R1 + R2 | R1 首审 13 项全部修复并在 R2 增量核验关闭（20 组全量验证通过，0 P0 / 0 P1，增量残余 2 项 P2 并入 G3 交用户拍板） | `2dc8592b..f272b254`（证据 `7eef7025`），见[交付记录](../delivery/serial-ux-reliability.md) | 进入 G3 真机验收（FTDI/CH340 热插拔、WindTerm 交替占用、高波特率切换与蓝牙黑名单） |
| G3 真机验收 | 通过（用户确认全部 L4 体验通过，放行 2 项 R2 增量 P2 并授权提交与合入） | 被测提交 `f272b254`，候选包 `dist/coport-serial-ux/mac-arm64/Coport.app`，见[交付记录](../delivery/serial-ux-reliability.md#g3-真机验收通过) | 推送 `feat/serial-ux-reliability`，创建汇总 PR 至 `main`，待 CI 全绿后合入 |

M1–M3、R1 + R2 统一审查与 G3 真机验收均已通过（残余 P0 = 0、P1 = 0，2 项 R2 增量 P2 由用户放行）。当前推进汇总 PR 创建、GitHub Actions CI 验收及合入 `main`。
