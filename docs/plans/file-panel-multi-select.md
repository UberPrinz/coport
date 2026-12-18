# 文件面板多选、批量下载与批量删除交付计划

- 方案与基线：[docs/specs/file-panel-multi-select.md](../specs/file-panel-multi-select.md)（G1/G2 全部裁决已定版）；仓库基线 `origin/main`（`d5df4765`），功能分支 `UberPrinz/feat-file-panel-multi-select`（目标分支 `main`）。
- 目标与现状：在 Coport 统一文件面板（`SFTPPanelComponent` + `FileBackend`）上为 SSH/SFTP、ADB 与共享串口一次性补齐多选、批量下载（单次选目录、防覆盖重命名、聚合进度）与批量删除（单次确认、三端串行安全护栏）。现状：面板仅维护单焦点 `selectedIndex`，`startDownload` 逐个弹保存框，`ElectronDirectoryDownload` 存在进度/速度归零、无级联取消、缺 Finder 定位路径及强制套空壳目录问题，`SFTPDeleteModalComponent` 仅支持单项删除。
- 约束：
  1. **严禁占屏红线**：全生命周期所有自动化测试与 Electron 仿真必须严格无头/离屏运行（`COPORT_TEST_HEADLESS=1` + 隔离 `--user-data-dir` + 拦截原生对话框），严禁弹出前台可见窗口或抢占桌面焦点；
  2. **Worktree 依赖隔离**：当前 worktree 若缺少 `node_modules`，按 `AGENTS.md` 使用 APFS CoW（`cp -cR`）从主仓复制，严禁符号链接顶层 `node_modules`；
  3. **单一审查发起人**：获准 G2 进入交付后，由本 `dev-flow` 编排会话唯一发起统一只读审查（最多 R1 + R2 两轮封顶；优先 `Codex` 默认模型，遇配额/满载无缝回退干净只读 `agy` 默认模型），总控不重复发起审查。
- 确认与授权：G1 四项核心行为与 G2 三项细节（G2-1 并发上限 SSH=4/ADB=2/Serial=1、G2-2 多选态 `Enter` 触发批量下载、G2-3 批量删除不绑 `Backspace`/`Delete` 快捷键）均已由沈悦正式批准；已授权按本计划连续推进 M1–M3 直至全量无头验证绿灯、统一 R1/R2 独立只读审查闭环并开出 **Draft PR**（关联 `Closes #15`，绝不自动合并、不指派 reviewer）。
- MR 汇总边界：单仓库 `UberPrinz/coport`，全程沿用同一功能分支 `UberPrinz/feat-file-panel-multi-select`（目标 `main`）；中间里程碑（M1、Wave 2 分片 M2a/M2b）仅跑本模块 L0 静态检查与定向快测并提交 commit，**不做中间审查、不跑收尾重测**；全部功能里程碑合回集成完成后在 M3 收尾统一执行 1 次全量 L0/L2 门禁、Draft PR 远端 CI 与唯一累计 diff 独立审查。

## MVP 建议

**推荐的首期闭环**：嵌入式开发者在 Coport 的 SSH/SFTP、ADB 或共享串口文件面板中，可通过复选框/`Cmd/Ctrl`/`Shift`/`Cmd/Ctrl+A` 与实时过滤精准勾选多个文件/目录/软链，一键完成「单次选目录、同名自动重命名不覆盖、传输菜单单条聚合进度」的批量下载，以及「单次默认安全确认、串行可取消、不跟随软链、失败汇总」的批量删除。

| 范围 | 需求引用与能力 | 保留／推迟的理由 | 去向 |
|---|---|---|---|
| 首期包含 | FPMS-1 多选交互与旧习惯兼容、FPMS-2 过滤所见即所得与生命周期清理 | 多选能力的基础交互与防误操作核心前置，去掉则无法选择批量目标 | M1（Wave 1） |
| 首期包含 | FPMS-3 批量下载防覆盖落盘、FPMS-4 聚合传输进度与 Finder 定位、FPMS-5 三端差异化并发与串口统一预确认 | 解决 Issue #15 高频日志/配置拉取痛点，并一次性修复目录下载进度/取消/定位缺陷 | M2a + M2b（Wave 2）→ M3（Wave 3） |
| 首期包含 | FPMS-6 批量删除安全护栏、串行进度/取消与单删向后兼容 | 沈悦 G1 明确升级纳入首期，补齐日常清理日志/临时文件的高频闭环 | M2b（Wave 2）→ M3（Wave 3） |
| 首期包含 | FPMS-7 1,000 条目响应与并发/残余约束、无头 L2 三端回归 | 保障大目录不卡顿、串口安全边界与三端零退化 | M1 / M2 / M3 收尾 |
| 首期不做 | 跨目录累计选择、批量重命名/`chmod`、打包压缩下载、远端 `rm -rf` 协议扩展 | 不影响首期核心多选收删闭环，且避免侵入底层三端协议 | 不排期 |

- 成功判据：spec 验收矩阵中全部 L0 与无头 L2 自动化验证行通过（`COPORT_TEST_HEADLESS=1`）；累计 diff 统一独立审查（≤ 2 轮）无常规路径 P0/P1；G3（L4 视觉与手感体验，若用户确认执行）通过；汇总 PR 转为非 Draft 且远端 CI 全绿。
- 价值反馈：G3 真机体验及合入后日常嵌入式调试反馈由沈悦提供；此前仅代表工程与自动化验收就绪。
- 主要风险与前置验证：无阻塞技术假设，无需前置预研。主要实现风险为：① 并发下载与外部文件写入的本地覆盖竞态（通过 POSIX `link+unlink` 防覆盖提交 + L0 并发文件单测消除）；② `SFTPPanelComponent` 既有键盘导航/虚拟滚动/单删测试回归（通过纯逻辑外提 + L0/L2 全回归兜底）；③ 串口多选批量删除/下载的零 `0x03` 取消与租约释放（通过严格串行 + L2 `coport_serial_fs.mjs` 验证）。
- 取舍与待决定事项：G1/G2 全部关键决定均已确认，无阻塞待决项。

## 里程碑计划

MVP 由 **M1、M2（并行分片 M2a ‖ M2b）、M3** 共同构成。

**并行分组与隔离边界（Wave 编排）**：
- **Wave 1（M1 · 契约冻结与多选交互）**：在主功能工作区冻结 `tabby-core/src/api/platform.ts` 与 `tabby-ssh/src/api/fileBackend.ts` 的最小向后兼容接口契约，并完成纯多选引擎与 `SFTPPanelComponent` 多选 UI/交互，提交 M1 commit 作为 Wave 2 契约基线。
- **Wave 2（M2a ‖ M2b · 零共享文件写入冲突的受控并行）**：基于 M1 commit 预分配 2 个独立 sub-worktree（每个按 APFS CoW 复制 `node_modules`），**文件写入边界完全互斥**：
  - **M2a（平台落盘 + 传输菜单 + ADB/Serial 后端适配）**：仅写入 `tabby-core/src/components/transfersMenu.*`、`tabby-electron/**`、`tabby-adb/**`、`tabby-serial/**`；
  - **M2b（批量下载/删除纯编排引擎 + 批量删除弹窗）**：仅写入 `tabby-ssh/src/utils/filePanelBatch.ts`、`tabby-ssh/src/components/sftpDeleteModal.*`、`tabby-ssh/test/filePanelBatch.test.ts`；
  - 分片内仅跑本模块 L0 静态检查与定向快测，严禁运行全仓构建或 L2 仿真。
- **Wave 3（M3 · 合回集成、面板与菜单接线、三端无头 L2 仿真与统一收尾）**：按顺序将 M2a、M2b 合回主功能分支并清理临时 sub-worktree；完成 `SFTPPanelComponent` / `CommonSFTPContextMenu` 接线与集成单测；扩展并执行严格无头 L2 仿真及全量收尾门禁，随后冻结提交进入统一 R1/R2 只读审查、Draft PR CI 与 G3/G4。

| 里程碑与归属 | 波次（Wave） | 可验收结果与范围 | 需求／验收引用 | 主要负责方 | 前置条件 | 结束条件 |
|---|---|---|---|---|---|---|
| **M1 · MVP（契约冻结、多选状态模型与面板交互）** | Wave 1（串行基线） | 冻结 `PlatformService`/`DirectoryDownload`/`FileTransfer`/`FileBackend` 可选接口契约；实现 `filePanelSelection.ts` 与 `SFTPPanelComponent` 复选框、修饰键多选、跨虚拟滚动连选、过滤隐藏项剔除、批量操作条、`Esc` 分层清除、只读多选 API 与 L0 单测 | FPMS-1、FPMS-2、FPMS-7（1,000 项 ≤ 16 ms）；spec 验收矩阵第 1 行 | `agy`（前端默认模型） | 沈悦审批 G2；worktree 补齐 CoW `node_modules` | `npm run build:typings`、定向 ESLint（`tabby-core/src tabby-ssh/src`）、`npm run test:ssh-term` 通过并提交 commit；**不做中间审查** |
| **M2a · MVP（平台防覆盖落盘、聚合进度与三端后端适配）** | Wave 2（并行分片 A） | 实现 `downloadDestination.ts`（同名重命名、`mkdir` 与 `link+unlink` 防覆盖）、`ElectronPlatformService.startDownloadBatch`、`ElectronDirectoryDownload` 进度/速度聚合+级联取消+Finder 路径、`TransfersMenuComponent` 修复、`EditSFTPContextMenu` 多选适配、`AdbFileBackend` 并发=2、`SerialFileBackend` 批次预确认文案与 L0 单测 | FPMS-3、FPMS-4、FPMS-5（后端与平台侧）；spec 验收矩阵第 3、4 行 | `Codex`（非前端/文件系统默认模型；配额满载自动切 `agy`） | M1 commit 就绪；独立 sub-worktree A | 定向 ESLint（`tabby-core/src tabby-electron/src tabby-adb/src tabby-serial/src`）、`npm run test:unit` 通过并提交 commit；**不跑全仓构建与 L2** |
| **M2b · MVP（批量下载/删除纯编排引擎与删除进度弹窗）** | Wave 2（并行分片 B） | 实现 `filePanelBatch.ts`（混合条目扫描、symlink 环防重、受控并发池、错分引擎、批量删除确认构建器、三端统一串行后序删除引擎）与 `SFTPDeleteModalComponent` 批量进度/取消/结果汇总（100% 兼容单删），补齐 L0 单测 | FPMS-3、FPMS-5（调度与错分）、FPMS-6；spec 验收矩阵第 2 行 | `agy`（前端默认模型） | M1 commit 就绪；独立 sub-worktree B | 定向 ESLint（`tabby-ssh/src`）、`npm run test:ssh-term` 通过并提交 commit；**不跑全仓构建与 L2** |
| **M3 · MVP（合回集成、面板/菜单接线、无头 L2 仿真与统一收尾）** | Wave 3（集成与收尾） | 合回 M2a & M2b 并清理 sub-worktree；接线 `SFTPPanelComponent`（批量下载/批量删除/操作条动作/`Enter` 行为）与 `CommonSFTPContextMenu`（`Download N items`/`Delete N items`，保留 `deleteItem` 兼容）；扩展无头 `coport_shells.mjs`（SSH+ADB）与 `coport_serial_fs.mjs`（Serial）；构建隔离打包版并集中执行 1 次全量 L0 + 无头 L2 门禁，冻结提交交编排方发起统一 R1/R2 审查与 Draft PR CI | FPMS-1 ~ FPMS-7 全部 L0 & L2 矩阵行（含 `[重测·收尾]`） | 接线：`agy`（默认模型）；L2 仿真与收尾验证：`Codex`（默认模型，满载自动切 `agy`）；统一 R1/R2：编排方新开干净只读 `Codex`（满载自动切 `agy`） | M2a、M2b 均已提交 commit | 全部 L0 + 无头 L2（`COPORT_TEST_HEADLESS=1`）+ `npm run build`/`lint`/`build:typings` 通过并冻结提交 → 统一 R1（最多 R2）收敛 → G3（如启用）→ G4 PR 非 Draft 且 CI 全绿 |

### 即将启动的首个里程碑：M1 · 契约冻结、多选状态模型与面板交互（待 G2 批准后启动）

- 执行边界：仅修改 `tabby-core/src/api/platform.ts`、`tabby-ssh/src/api/fileBackend.ts`、`tabby-ssh/src/components/sftpPanel.component.{ts,pug,scss}`，新增 `tabby-ssh/src/utils/filePanelSelection.ts` 与 `tabby-ssh/test/filePanelMultiSelect.test.ts`；不包含 `ElectronPlatformService` 实现与批量下载/删除业务执行逻辑（操作条按钮先预留接线口）。
- 设计与验收就绪：spec 内部契约一、三、四及验收矩阵第 1 行已定义完毕；待沈悦确认 G2 决策卡后即可立即进入实施。
- 最早联调点：M1 提交后立即在主机 L0 验证 1,000 条目多选性能与全部交互语义；M2a ‖ M2b 并行完成合回 M3 后，即通过无头隔离 Electron 打包应用打通 SSH/ADB/Serial 三端真实通道端到端联调。

| 仓库／现有工作区 | 当前任务与责任 | 里程碑起始提交／功能分支／最终目标分支 | 对端／环境依赖 |
|---|---|---|---|
| `<worktree>/feat-file-panel-multi-select` | 先以 APFS CoW 补齐 worktree `node_modules`，完成 M1 接口契约冻结、多选引擎、面板交互与 L0 快测并提交 | 起点 `d5df4765` / 分支 `UberPrinz/feat-file-panel-multi-select` → 目标 `main` | 仅主机 Node 22+ / Yarn 1.22，零 GUI 弹窗 |

## 当前进展与问题

| 里程碑 | 当前状态与实际结果 | 起止 commit／证据／交付记录／汇总 MR | 下一动作与负责方 |
|---|---|---|---|
| G2 方案与计划 | **已批准**：G1/G2 全部裁决已定稿入库 | `69f334f5`；Spec: [docs/specs/file-panel-multi-select.md](../specs/file-panel-multi-select.md) | 已进入工程交付 |
| M1 | **通过**：契约冻结、纯多选状态引擎、面板复选框/修饰键/操作条/键盘流与 L0 单测（55/55） | `aed89b74` | 已交接 M2a |
| M2a | **通过**：防覆盖落盘引擎、平台批量下载、聚合进度/级联取消/Finder 路径修复、ADB/Serial 后端适配与 L0 单测（61/61） | `d2869636` | 已交接 M2b |
| M2b | **通过**：批量下载/删除纯编排引擎、安全护栏与 `SFTPDeleteModalComponent` 批量模式（62/62） | `370d9b00` | 已交接 M3 |
| M3 | **通过**：面板与菜单接线、三端无头 L2 端到端回归（`coport_shells.py` SSH+ADB、`coport_serial_fs.mjs` Serial `controlInterrupts=0`）与全量 L0（170/170） | `22a2d7e9` | 已进入统一 R1 审查 |
| R1 / R2 | **已完成 2 轮封顶审查**：R1（`codex` 只读）检出 1 P0 + 1 P1 + 4 P2，全部于 `813d7760` 修复；R2（`codex` 只读）确认原 6 项全关闭，并提出 `ENOTSUP` 降级拷贝可见性与可取消两项增量项，已在最终提交闭环并通过 174/174 L0 + 隔离打包校验 + SSH/ADB/Serial 双套严格无头 L2 回归 | R1 修复 `813d7760`；R2 收口见当前分支 HEAD | 推送分支并创建 Draft PR，等待 CI 与沈悦 G3/G4 终验 |

MVP 进展：工程交付、全量无头自动化验证与 R1/R2 审查闭环已完成，当前以 Draft PR 交付等待远端 CI 与沈悦 G3/G4 终验。
