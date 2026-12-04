# 串口文件浏览器交付计划

- 方案与基线：[docs/specs/serial-file-browser.md](../specs/serial-file-browser.md)（定版，随功能分支首个文档提交入库）；原始基线 `19e81edc`，交付分支已 rebase 到 `origin/main`（`4920e6ca`）。
- 目标与现状：在 CoPort 串口标签页接入与 ADB 一致的共享文件面板，实现零板端预装、后台持续日志不停机、终端画面静默共存以及 921600 高速双向文件传输。现状：`origin/main` 已有主进程共享串口（`SerialHub`/`SerialExec`/`HeadlessTerminal`）与共享 `sftp-panel`（`FileBackend` + `FilePanelStateCoordinator`），缺少串口线路租约、前置控制台分流、板端临时子 Shell 文件通道及 `tabby-serial` 面板接入。
- 约束：面向 macOS arm64；真机验证设备为 FTDI `/dev/cu.usbserial-A45P861Z`（921600 8N1 `-crtscts`，Buildroot Linux 6.1.83 aarch64，BusyBox 1.35.0 ash）；本机无 Docker/BusyBox，精简工具降级在 L2 垫片和 L3 实机受限环境中覆盖；同仓串行交接，写工作区期间不并行写。
- 确认与授权：G1 已确认全部 SFB-1 ~ SFB-8 即为首期 MVP，并明确执行路由（非前端与独立审查用 `codex` `gpt-6.2-astra`，前端用 `antigravity` 默认模型）；G2 已裁决方案 A（线路租约 + 前置分流 + 临时子 Shell）、租约期 4 KiB 人工暂存回放及 P1/P2 预研授权。M0（P1/P2）已在实机全项准出，按 `/dev-flow` 连续推进 M1–M3 直至统一独立审查、G3 真机验收与 G4 汇总 PR 就绪（不合并、不指派 reviewer）。
- MR 汇总边界：单仓库 `UberPrinz/coport`，当前工作区 `/Users/shenyue/orca/workspaces/coport-tabby/serial_file_browser`，功能分支 `UberPrinz/serial_file_browser`（目标分支 `main`）。M1、M2 以快速静态检查与本阶段定向快测通过并提交 commit 结束；M3 收尾集中执行 1 次全量 L0–L3（含 `[重测·收尾]`）与合并前门禁后交回编排方统一审查，经 G3 后汇总提 PR 并完成 CI。

## MVP 建议

**推荐的首期闭环**：嵌入式 Linux 开发者在 macOS CoPort 打开串口后（哪怕板端后台服务正在持续向 `/dev/console` 刷日志），无需停掉任何后台程序、无需在板端预装软件，点击工具栏 `Files` 即可像 SFTP/ADB 一样浏览目录、敲字过滤、收藏常用路径、下载与拖拽上传文件，且串口终端画面干净不刷屏、随时可继续敲命令。

| 范围 | 需求引用与能力 | 保留／推迟的理由 | 去向 |
|---|---|---|---|
| 首期包含 | SFB-1 按需开启与目录浏览、SFB-6 全局状态 `serial:shared` | 构成串口文件浏览器的入口、目录导航、收藏过滤与离线恢复骨架 | M1 + M2 + M3 |
| 首期包含 | SFB-2 后台日志不停机与终端静默、SFB-3 温和探测与忙碌不打断 | 用户的核心痛点与使用前提（后台持续刷日志时不中断、不冲乱终端） | M1 + M2 + M3 |
| 首期包含 | SFB-4 双向收发/新建/删除/取消与 BusyBox 降级、SFB-5 > 5 MB 确认与日志容错、SFB-7 延迟与吞吐 | 完整可用闭环，确保文件字节级安全与 921600 实用速度 | M1 + M2 + M3 |
| 首期包含 | SFB-8 打包版真机人工体验验收 | 验证真实 macOS 打包应用的拖拽、静默观感与交互顺手度 | G3（L4） |
| 首期不做 | U-Boot/裸机/MicroPython/只读口、重命名、chmod、本地编辑回传、内置预览器 | G1 已明确排除，不影响核心嵌入式 Linux 调试闭环 | 无（不排期） |

- 成功判据：spec 验收矩阵中全部 L0–L3 自动化验证行通过（含 `[重测·收尾]` 实机基准与 SSH/ADB/MCP 回归）；统一独立审查收敛无常规路径 P0/P1；G3（SFB-8）用户实机验收通过；汇总 PR 非 Draft 且 CI 全绿。
- 价值反馈：G3 实机体验与 PR 合入后日常串口调试反馈，由用户提供；此前仅代表工程与验收就绪。
- 主要风险与前置验证：P1（静默共存、环境不变、看门狗）与 P2（921600 无流控原始二进制上传/压缩下载吞吐与零 `Ctrl-C` 取消）已在 M0 全部实机准出（见 [serial-file-browser-pre-research.md](../delivery/serial-file-browser-pre-research.md)）。剩余实现期关注点为精简 BusyBox 降级矩阵与 `SFTPPanelComponent` 现有行为零退化，在 M1–M3 自动化矩阵覆盖。
- 取舍与待决定事项：G1/G2 全部关键决定均已确认，无阻塞待决项。

## 里程碑计划

MVP 由 **M1、M2、M3** 共同构成；**M0** 为已完成的前置预研，不计入 MVP 功能里程碑。

| 里程碑与归属 | 可验收结果与范围 | 需求／验收引用 | 主要负责方 | 前置条件 | 结束条件 |
|---|---|---|---|---|---|
| **M0 · 前置预研（已完成）** | P1 静默共存/环境/看门狗/目录延迟 + P2 921600 吞吐/完整性/零 `Ctrl-C` 取消实机实测准出，产出 PoC 与原始测量证据 | spec“前置预研与准出标准” P1、P2 | `codex`（`gpt-6.2-astra`） | G2-3 授权 + 实机串口释放 | **已准出**：全项 PASS，证据落盘 `docs/delivery/serial-file-browser-pre-research.md` |
| **M1 · MVP（主进程协议与串口文件引擎）** | 在主进程实现 `SerialHub` 线路租约与 4 KiB 人工暂存回放、`ConsoleDemux` 前置分流、`PromptWatch`、`boardProtocol`/`boardScript`（多行短 Stage-2、`read -t 10` + `VTIME=100`、64 项批量 `stat`、全降级链）、`SerialFileService`、`serialFileIpc` 及 `SerialSession`/`SerialExec`/`app/lib/index.ts` 接入；补齐 `build-fixtures.mjs` 与 L0/L1 测试 | SFB-2、SFB-3、SFB-4、SFB-5、SFB-6；spec 验收矩阵前 3 行（协议/降级、分流、租约仲裁）与第 6 行（MCP 契约不变与租约期错误映射） | `codex`（`gpt-6.2-astra`） | 定版 spec/plan 入库；工作区依赖就绪 | 快速静态检查（main webpack + ESLint）+ M1 定向 L0/L1 快测（`serial-fs-protocol`、`serial-fs-demux`、`serial-arbitration`、`serial-fs-mcp`）全部通过并提交 commit；**不做中间审查、不跑收尾重测** |
| **M2 · MVP（渲染端面板接入与交互）** | 扩展 `tabby-ssh`（`SERIAL_FILE_PANEL_SCOPE = 'serial:shared'`、`FileBackend.{closedMessage,sequentialFolderDownload,confirmLargeTransfer}`、`SFTPPanelComponent` 适配）；实现 `tabby-serial/src/serialFileBackend.ts`（含 > 5 MB 预确认与耗时估算）、`SerialTabComponent` 工具栏 `Files` 按钮与租约占用提示、`<sftp-panel>` 挂载及断线重连绑定；补齐前端 L0 单测与上游白名单登记 | SFB-1、SFB-5、SFB-6；spec 验收矩阵第 4、5 行（`serial:shared` 永不淘汰与 1,000 项过滤 ≤ 16 ms、> 5 MB 预确认与取消 0 IPC） | `antigravity`（默认模型） | M1 提交 commit | 快速静态检查（typings + 插件构建 + ESLint）+ M2 定向 L0 快测（`test:ssh-term`、`tabby-serial/test/serialFileBackend.test.ts`）通过并提交 commit；**不做中间审查** |
| **M3 · MVP（L2 仿真、L3 实机脚本与收尾全量门禁）** | 扩展 `scripts/coport/sim/shell_device.py`、新增 `scripts/coport/sim/coport_serial_fs.mjs`，构建隔离 macOS 打包应用并集中执行 1 次完整 L0–L3 矩阵（含 `[重测·收尾]` 921600 实机基准、115200 限速基准、BusyBox 降级、既有 SSH/ADB 与 MCP 回归、`npm run lint`/`build`/`check-upstream-diff.mjs`），产出客观证据与 L4 人工操作清单 | SFB-1 ~ SFB-7 全部 L0–L3 矩阵行（含 `[重测·收尾]`） | `codex`（`gpt-6.2-astra`） | M2 提交 commit；L3 阶段参考板串口空闲 | 全部 L0–L3 与合并前门禁通过并提交 commit，附同 commit 客观证据返回编排方进入统一审查（R1）→ G3（L4）→ G4（汇总 PR 与 CI） |

### M1 · 主进程协议与串口文件引擎交付范围

- 执行边界：覆盖 `app/lib/coport/*`、`app/lib/index.ts`、`scripts/coport/sim/{build-fixtures.mjs,serial-arbitration.test.cjs,serial-fs-protocol.test.cjs,serial-fs-demux.test.cjs,serial-fs-mcp.test.cjs}` 与 `docs/coport/upstream-changes.md`（主进程部分）；不修改 `tabby-serial`/`tabby-ssh` 渲染端组件。
- 设计与验收就绪：spec 中架构、租约状态机、分流规则、`coport-serial-fs:*` 完整契约、错误码、场景规则及 L0/L1 验收行均已定稿且经 M0 实机验证无缺口。
- 最早联调点：M1 结束后即在主机上通过 L0/L1 真实协议编解码、分流语料、仲裁与 MCP 共存测试闭环；M2 完成后即进入 M3 打包应用全链路 L2/L3 联调。

| 仓库／现有工作区 | 当前任务与责任 | 里程碑起始提交／功能分支／最终目标分支 | 对端／环境依赖 |
|---|---|---|---|
| `/Users/shenyue/orca/workspaces/coport-tabby/serial_file_browser` | 补齐独立 worktree 依赖，实现 M1 主进程串口文件引擎、前置分流、线路租约与 IPC，跑通 L0/L1 快测并提交 | 分支 `UberPrinz/serial_file_browser`（起点：spec/plan 提交）→ 最终目标 `main` | 仅主机环境（无需实机串口）；若工作区缺 `node_modules`，按仓库安装脚本或从主仓隔离补齐 |

## 当前进展与问题

| 里程碑 | 当前状态与实际结果 | 起止 commit／证据／交付记录／汇总 MR | 下一动作与负责方 |
|---|---|---|---|
| M0 | **通过**，已完成准出：P1（50 轮 0 B 泄漏、438/438 与 436/436 完整透传、环境 4/4 一致、看门狗 10.32 s、`/etc` 51.9 ms、`/usr/bin` 364.2 ms）与 P2（随机下载 61.23 / 文本下载 217.09 / 随机原始上传 76.70 KiB/s、0% 重传、零 `0x03` 取消 ≤ 0.83 s）全部 PASS | 证据：[docs/delivery/serial-file-browser-pre-research.md](../delivery/serial-file-browser-pre-research.md)、探针 [scripts/coport/probe/serial_fs_poc.py](../../scripts/coport/probe/serial_fs_poc.py) | 已随定版方案提交 `1c13c2c5` |
| M1 | **通过**，已交付主进程租约、分流、板端协议、文件引擎与 IPC，定向 L0/L1、webpack、ESLint 与白名单通过 | 起点 `1c13c2c5`，终点 `3c5c0b4b`（[M1 交付记录](../delivery/serial-file-browser-M1.md)） | 已交接 M2 完成 |
| M2 | **通过**，已交付渲染端共享文件面板接入、`serial:shared` 全局作用域、`SerialFileBackend`、> 5 MB 预确认与工具栏租约提示，typings、webpack、ESLint、定向 L0 与白名单通过 | 起点 `3c5c0b4b`，终点 `072c8ac8`，见 [M2 交付记录](../delivery/serial-file-browser-M2.md)  | 已交接 M3 |
| M3 | **通过**，含限速 PTY 全场景、921600 参考板和四种终端回归 | 首轮 `e74a60a3`，全量证据见 [M3 交付记录](../delivery/serial-file-browser-M3.md) | 已完成 |
| R1 / R2 | **通过**，R1 的 11 个问题全部关闭，R2 新增的 2 项 P1 与 2 项 P2 已修复并回归 | R1 收尾 `b1984bd0`，R2 收尾 `1d757362` | 已完成两轮审查 |
| G3 | **通过**，用户确认 L4 真机操作清单 4/4 通过 | [真机验收记录](../delivery/serial-file-browser-M3.md#g3-真机验收通过) | 已完成 |
| G4 | 已就绪，分支基于 `4920e6ca` 完成重建及 13 项本地门禁，含 PR #4 和 #5 打包交互 | [rebase 后全量回归](../delivery/serial-file-browser-M3.md#rebase-到-originmain4920e6ca后全量回归) | 创建汇总 PR，跟踪 Lint 与 macOS-Build |
