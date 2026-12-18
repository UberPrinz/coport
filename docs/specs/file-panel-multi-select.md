# 文件面板多选、批量下载与批量删除（file-panel-multi-select）

> 状态：**定版可实施（G1/G2 全部裁决已确认）**。交付分级：**L**（单仓跨 5 个内置插件、分 3 个里程碑交付；不改动外部线协议/MCP/持久化格式，免触发独立方案）。基线：`origin/main`（`d5df4765`），关联 Issue [#15](https://github.com/UberPrinz/coport/issues/15)。

## 需求与验收

目标：为 Coport 的 SSH/SFTP、ADB 与共享串口三大通道共用的文件面板（`SFTPPanelComponent` + `FileBackend`）统一补齐多选、批量下载（含混合文件/目录/软链与聚合进度）及批量删除（含单次确认与三端安全护栏），消除嵌入式调试中逐个点击保存或逐个删除日志/配置的高频低效操作。

范围：
- **多选状态与面板交互**：行首复选框、`Cmd/Ctrl + 单击`、`Shift + 单击`（跨虚拟滚动范围连选）、`Cmd/Ctrl + A`、无修饰键单击退出多选并按原逻辑打开、过滤词变化自动剔除隐藏项选中态、紧凑批量操作条、`Esc` 分层清除、`Enter` 多选态批量下载（G2-2 已确认）、右键上下文菜单适配并保持 `SFTPContextMenuItemProvider` 签名兼容；
- **批量下载与聚合传输进度**：仅弹 1 次目录选择框直接落盘（不套空壳目录）、本地同名自动追加序号重命名且绝不覆盖已有文件（`name (1).ext` / `dir (1)`）、`PlatformService.startDownloadBatch` 与 `TransfersMenuComponent` 聚合单条进度（修复目录下载图标/0 字节完成态/进度与速度归零/级联取消/Finder 定位路径）、混合文件/目录/软链环检测、三端差异化并发与错误隔离、串口严格串行与按批次总大小统一 > 5 MiB ETA 预确认；
- **批量删除与安全护栏**：单次明确确认弹窗（默认焦点 `Cancel`、展示总项数/含目录递归警示/前 5 项预览/当前目录路径）、三端统一串行逐项深度优先删除（不发 `rm -rf`、绝不跟随符号链接删除目标目录、根目录 `/` 与 `..` 硬拦截）、可随时取消的进度弹窗（保持单删 `deleteItem` 契约向后兼容）、串口零 `0x03` 取消边界、单项业务失败汇总继续与通道断连/会话切换立即中止；
- **全无头自动化验证**：L0 纯逻辑与真实临时目录单测 + L2 严格无头隔离 Electron 仿真回归（`COPORT_TEST_HEADLESS=1`，严禁占屏或抢占焦点）。

不做：不改动 SSH SFTP、ADB (`coport-adb:*`)、串口 (`coport-serial-fs:*`) 或 MCP 底层通信协议；不支持跨目录累计选择（切换目录清空多选）；不支持批量重命名、批量 `chmod`、批量压缩打包下载或跨面板拖拽复制；不引入远端 `rm -rf` 快捷命令。

交付计划：[docs/plans/file-panel-multi-select.md](../plans/file-panel-multi-select.md)（M1–M3 构成完整 MVP，Wave 2 拆分零冲突并行分片）。

| 需求与类型 | 条件与触发行为 | 用户视角可验证的通过标准（SMART） |
|---|---|---|
| 多选交互与旧习惯兼容（FPMS-1 · 功能行为） | 在 SSH、ADB 或串口文件面板中使用行首复选框、`Cmd/Ctrl + 单击`、`Shift + 单击`、`Cmd/Ctrl + A`、无修饰键单击、`Esc`、右键菜单 | ① 复选框悬停或多选态可见，点击复选框仅切换勾选态（支持 `Shift + 复选框` 连选）；`Cmd/Ctrl + 单击` 切换勾选；`Shift + 单击` 按当前列表顺序跨虚拟滚动窗口范围连选；面板获焦（非输入框编辑态）按 `Cmd/Ctrl + A` 全选当前可见列表；② 已有勾选项时无修饰键单击某行立即退出多选并按原逻辑进入目录或触发单文件下载；③ 选中 ≥ 1 项显示紧凑批量操作条（数量、目录数、已知文件总大小、Download、红色 Delete、Clear）；④ `Esc` 按「路径编辑 → 收藏/历史下拉 → 清空多选 → 清空过滤」分层收敛，不误关面板；⑤ 右键已选条目（已选 ≥ 2 项）显示 `Download N items` / `Delete N items` / `Clear selection`，右键未选条目保持原单项菜单，且不改动 `SFTPContextMenuItemProvider` 公开签名 |
| 过滤所见即所得与生命周期清理（FPMS-2 · 功能行为） | 勾选若干项后键入/修改/清空过滤词；手动刷新目录；切换目录、切换会话/账号、通道断开或关闭面板 | ① 过滤词变化导致部分已选项隐藏时，隐藏项立即移出选中集合，批量操作条计数/大小同步更新，下载与删除仅作用于当前可见且已勾选的条目；② 同一目录刷新时仅剔除远端已消失项，仍存在项保留勾选；③ 切换目录、切换会话/账号、后端断开或销毁面板时清空多选与锚点，已打开的确认/删除弹窗自动关闭且不向新会话下发任何操作 |
| 批量下载落盘与防覆盖冲突（FPMS-3 · 功能行为） | 勾选多个文件、目录与符号链接（混合）触发批量下载；目标目录已存在同名文件/目录（含点文件、多段后缀、macOS 大小写冲突及并发同名） | ① 全程仅弹 1 次目录选择框，所选文件与子目录直接落盘到目标目录（不额外套空壳目录）；② 同名文件自动重命名为 `name (1).ext` / `.env (1)`，同名目录（含内层大小写冲突子目录）自动重命名为 `dir (1)`，零弹窗打断且原有文件字节 100% 不被覆盖；③ 符号链接文件下载其目标内容，符号链接目录经环检测防无限递归；④ 保持 `atomicDownloads` 落盘契约：支持硬链的标准卷（macOS APFS/HFS+、Linux ext4 等）经 `link(2)+unlink(2)` 原子可见且零覆盖；不支持硬链的卷（FAT32/exFAT）降级为可中断的 `open('wx')` 排他拷贝（绝不覆盖已有文件，取消或失败时立即清理半成品与临时文件；注：因目标文件系统缺少原子硬链/排他重命名原语，本地拷贝窗口内外部读进程可能短暂可见拷贝中目标），取消或单文件失败时目标路径 0 残留临时文件 |
| 聚合传输进度与 Finder 定位（FPMS-4 · 功能行为） | 同时批量下载 ≥ 2 个（含 50 个）文件/目录，观察顶部传输菜单、点击取消按钮、完成后点击条目定位 | ① 无论批次包含多少文件或目录，传输面板仅新增 1 条聚合下载条目，显示正确下载图标、批次名、当前进度 `k/N · 文件名`、实时累计字节/百分比与速率；② 0 字节或扫描阶段不误判为已完成；③ 点击取消按钮立即中止在途及队列中所有子传输并清理全部未提交临时文件；④ 点击条目在 Finder 中打开并定位到落盘目标（批量优先定位首个已提交顶层项，回退目标目录） |
| 三端差异化调度与串口统一预确认（FPMS-5 · 功能行为） | 分别在 SSH/SFTP、ADB、共享串口执行批量下载，含串口选中总大小 > 5 MiB（如 20 个 1 MiB 文件或含目录）及单文件权限失败/通道断开场景 | ① 并发上限：SSH/SFTP ≤ 4、ADB ≤ 2、串口严格 = 1（先串行扫描清单再串行拉取）；② 串口批次总大小 > 5 MiB 时仅触发 1 次统一预确认弹窗（展示总项数、总大小、当前波特率与估算 ETA），用户取消时 0 本地文件/目录创建、0 远端 `pull` IPC；③ 单项业务失败（无权限/不存在/悬空软链/不支持节点）不中断其余项，结束后汇总展示失败项与原因；通道断开/超时/会话切换/本地盘满立即中止整批并回收所有句柄 |
| 批量删除安全护栏与三端串行边界（FPMS-6 · 功能行为） | 在 SSH/SFTP、ADB、共享串口勾选混合文件、非空目录与指向目录的符号链接触发批量删除；测试取消、单删失败汇总、串口取消与通道断开 | ① 仅通过操作条红色 Delete 按钮或右键 `Delete N items` 触发（不绑定 `Backspace`/`Delete` 键盘快捷删除），点击确认前远端 `unlink`/`rmdir` 调用为 0；② 单次警告确认弹窗默认焦点为 `Cancel`，展示总项数、含目录递归警告、前 5 项预览（含目录 `/` 与 `(symlink)` 标识）及当前目录路径；③ 三端统一串行深度优先逐项删除（不发 `rm -rf`），符号链接仅 `unlink` 自身绝不递归删除其目标目录，硬拒绝 `/` 或含 `..` 路径；④ 进度弹窗实时显示 `k/N` 与当前路径，点击取消立即停止后续队列且串口发送 `0x03` 次数为 0；⑤ 单项权限/不存在失败不阻断其余顶层项并汇总报告，通道断开/串口忙碌/超时立即中止并汇报已删/失败/未执行数；⑥ 完成后清空多选并刷新当前目录；既有单删 `CommonSFTPContextMenu.deleteItem` 行为与签名 100% 兼容 |
| 性能与规模约束（FPMS-7 · 性能与规模） | 当前目录含 1,000 个条目（启用虚拟滚动）执行全选、跨虚拟窗口 `Shift` 连选、过滤词变化裁剪选中态；同时批量下载 50 个文件 | ① 1,000 条目下 `Cmd/Ctrl + A`、跨首尾 `Shift` 连选、过滤词变化同步裁剪隐藏选中态，单次纯状态更新耗时均 ≤ 16 ms 且触发 0 次远端请求；② 虚拟滚动 DOM 行数仍受可见窗口 + overscan 约束不退化为全量渲染；③ 50 文件批量下载仅生成 1 条传输面板记录，峰值并发严格不超过通道上限（SSH ≤ 4 / ADB ≤ 2 / Serial = 1），取消后临时文件残留 = 0 |

## 业界方案调研与选型依据

查证日期：`2026-12-18`。围绕“本地原子防覆盖落盘”“破坏性批量删除确认交互”与“前端大列表多选状态管理”三个核心问题查证一手资料与仓库现状：

| 候选方案与复用方式 | 可复用能力、适配成本与适用边界 | 成熟度及关键假设证据 | 来源及版本／查证日期 | 取舍依据 |
|---|---|---|---|---|
| POSIX `link(2)` + `unlink(2)` 与 `O_CREAT\|O_EXCL` 排他拷贝（底层机制借鉴） | `rename(2)` 在 POSIX 上会静默覆写已有目标；`link(2)` 在目标已存在时内核原子返回 `EEXIST` 且绝不覆盖；在不支持硬链的文件系统（FAT32/exFAT，返回 `EXDEV`/`EPERM`/`ENOTSUP`）降级为 `open(O_CREAT\|O_EXCL)` 排他创建拷贝再删临时文件，全程绝不调用 `rename(2)`，全文件系统保证零覆盖与取消零残留 | 已有充分证据：POSIX/Linux/macOS APFS/FAT32 标准系统调用语义，Node `fs.promises.link` 与 `fs.promises.open('wx')` 原生支持 | [man7.org `link(2)`](https://man7.org/linux/man-pages/man2/link.2.html)、[man7.org `open(2)`](https://man7.org/linux/man-pages/man2/open.2.html)（2026-12-18 查证） | **采用**。封装在零 Electron 依赖的 `tabby-electron/src/utils/downloadDestination.ts`，直接通过 L0 真实文件系统并发与降级竞态测试验证 |
| Apple macOS HIG 破坏性警告弹窗规范（跨行业交互借鉴） | 针对高危不可逆操作（如批量永久删除），建议将 `Cancel` 设为默认焦点按钮（`defaultId: cancelId`），使用明确动词按钮文案而非泛化的 Yes/No，在正文中明确破坏范围 | 已有充分证据：Apple 官方 macOS 设计规范，Electron `dialog.showMessageBox` 原生支持 `defaultId`/`cancelId`/`detail` | [Apple HIG - Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts)（2026-12-18 查证） | **采用**。批量删除确认框固定 `defaultId: 1, cancelId: 1`（默认聚焦 Cancel），明确展示总项数、目录递归风险与前 5 项预览 |
| 复用并扩展仓库既有 `DirectoryDownload` + `SFTPDeleteModalComponent`（直接适配复用） | 仓库已具备 `DirectoryDownload`、`ElectronDirectoryDownload`、`FileBackend`（SSH/ADB/Serial）、`tryEnterFolderDirectory` 环检测与 `SFTPDeleteModalComponent`；扩展可选方法即可兼容三端与既有插件，同时顺带修复 `ElectronDirectoryDownload` 进度/速度归零、级联取消与 Finder 定位缺陷 | 已有充分证据：源码已核实（`tabby-core/src/api/platform.ts`、`tabby-electron/src/services/platform.service.ts`、`tabby-ssh/src/components/sftpPanel.component.ts`、`sftpDeleteModal.component.ts`） | 仓库基线 `d5df4765`（2026-12-18 核实） | **采用**。零新增第三方依赖、零底层协议变更、三端一次受益 |
| 远端批量 `rm -rf` 命令扩展（评估排除） | 理论上可减少目录删除往返次数，但需要同步修改 SSH/ADB/Serial 三端后端与 `boardScript.ts` 协议、难以中途安全取消、串口无法在不发 `0x03` 下中断深目录删除且一旦路径边界失误破坏面极大 | 已有充分证据：违反零协议改动与串口零 `0x03` 取消硬约束 | `app/lib/coport/boardScript.ts`、`adbService.ts`（2026-12-18 核实） | **排除**。统一沿用 `FileBackend` 的 `readdir` + `unlink` + `rmdir` 串行后序删除 |

无阻塞技术假设，无需前置预研。所有依赖（Angular 15、Electron 43 `dialog`/`fs.promises.link`、`FileBackend`、Node `node --test`、隔离无头 Electron 仿真套件 `coport_shells.mjs` 与 `coport_serial_fs.mjs`）均已在当前仓库验证可用。

## 目标架构与影响范围

运行边界位于渲染进程（Angular UI、纯逻辑编排引擎、各通道 `FileBackend` 与 `ElectronPlatformService`）与主进程（既有文件/串口/ADB IPC，零新增主进程 IPC 通道）之间。以下架构图中，实线箭头表示同步/异步函数调用与数据流，虚线箭头表示接口实现或既有跨进程 IPC。

```mermaid
flowchart TB
    subgraph REN["渲染进程（Tabby / Coport 窗口）"]
        direction TB
        subgraph UI["交互层"]
            PANEL["tabby-ssh / SFTPPanelComponent<br/>复选框、修饰键多选、批量操作条、键盘流"]
            MENU["tabby-ssh / CommonSFTPContextMenu<br/>tabby-electron / EditSFTPContextMenu<br/>多选与单选上下文菜单"]
            DELMODAL["tabby-ssh / SFTPDeleteModalComponent<br/>单删兼容 + 批量删除进度/取消/结果汇总"]
            TMENU["tabby-core / TransfersMenuComponent<br/>聚合单条进度、下载图标、Finder 定位"]
        end
        subgraph LOGIC["纯逻辑编排层（零 DOM/Electron 依赖，L0 直测）"]
            SEL["tabby-ssh / filePanelSelection.ts<br/>Set 路径选中态、跨虚拟窗连选、过滤裁剪"]
            BATCH["tabby-ssh / filePanelBatch.ts<br/>下载清单扫描、并发池、错分、删除确认与串行删除引擎"]
            DEST["tabby-electron / downloadDestination.ts<br/>同名序号命名、原子 mkdir、link+unlink 防覆盖提交"]
        end
        subgraph PORT["能力接口层"]
            FB["tabby-ssh / FileBackend<br/>maxBatchDownloadConcurrency? / sequentialFolderDownload? / confirmLargeTransfer?"]
            PLATAPI["tabby-core / PlatformService & DirectoryDownload<br/>startDownloadBatch? / createUnique* / getRevealPath?"]
        end
        subgraph ADAPTER["通道与平台适配层"]
            SFTPS["tabby-ssh / SFTPSession<br/>默认并发 4"]
            ADBFB["tabby-adb / AdbFileBackend<br/>maxBatchDownloadConcurrency = 2"]
            SERFB["tabby-serial / SerialFileBackend<br/>sequentialFolderDownload = true，批次总大小统一预确认"]
            EPLAT["tabby-electron / ElectronPlatformService<br/>ElectronDirectoryDownload 进度聚合与级联取消"]
        end

        PANEL -->|"多选状态变更与过滤裁剪"| SEL
        PANEL -->|"菜单项构建（只读选中集合）"| MENU
        PANEL -->|"批量下载编排"| BATCH
        PANEL -->|"打开批量删除进度框"| DELMODAL
        DELMODAL -->|"串行后序删除"| BATCH
        PANEL -->|"startDownloadBatch / showMessageBox"| PLATAPI
        BATCH -->|"readdir/stat/readlink/download/unlink/rmdir"| FB
        BATCH -->|"createUniqueDirectory / createUniqueFile"| PLATAPI
        EPLAT -->|"冲突重命名与防覆盖提交"| DEST
        EPLAT -->|"fileTransferStarted$"| TMENU
        PLATAPI -.->|"实现"| EPLAT
        FB -.->|"实现"| SFTPS
        FB -.->|"实现"| ADBFB
        FB -.->|"实现"| SERFB
    end
    subgraph MAIN["Coport 主进程（零代码变更）"]
        AIPC["app/lib/coport/adbIpc.ts<br/>reserve-local / release-local / adb fs"]
        SIPC["app/lib/coport/serialFileIpc.ts<br/>SerialFileService 串行租约与零 0x03 取消"]
    end
    ADBFB -.->|"既有 IPC coport-adb:fs:*"| AIPC
    SERFB -.->|"既有 IPC coport-serial-fs:*"| SIPC
    EPLAT -.->|"既有 IPC coport-adb:fs:reserve-local"| AIPC
```

源码定位与设计提议：
- **既有改动模块**：
  - `tabby-core/src/api/platform.ts`、`tabby-core/src/components/transfersMenu.component.ts`
  - `tabby-electron/src/services/platform.service.ts`、`tabby-electron/src/sftpContextMenu.ts`
  - `tabby-ssh/src/api/fileBackend.ts`、`tabby-ssh/src/components/sftpPanel.component.{ts,pug,scss}`、`tabby-ssh/src/sftpContextMenu.ts`、`tabby-ssh/src/components/sftpDeleteModal.component.{ts,pug}`
  - `tabby-adb/src/adbFileBackend.ts`
  - `tabby-serial/src/serialFileBackend.ts`
- **新增设计提议模块**：
  - `tabby-ssh/src/utils/filePanelSelection.ts`（纯多选状态引擎）
  - `tabby-ssh/src/utils/filePanelBatch.ts`（纯批量下载与批量删除编排引擎）
  - `tabby-electron/src/utils/downloadDestination.ts`（纯本地冲突重命名与原子防覆盖落盘引擎）
  - 测试新增/扩展：`tabby-ssh/test/filePanelMultiSelect.test.ts`、`tabby-ssh/test/filePanelBatch.test.ts`、`tabby-electron/test/downloadDestination.test.ts`、`tabby-serial/test/serialFileBackend.test.ts`、`scripts/coport/sim/coport_shells.mjs`、`scripts/coport/sim/coport_serial_fs.mjs`。

### 架构方案取舍

| 取舍维度 | 最小改动方案（未采用）：全部逻辑堆入 `SFTPPanelComponent` 与 `platform.service.ts` | 架构优化方案（**推荐采用**）：抽离 3 个零 DOM/Electron 纯引擎 + 复用 `DirectoryDownload` |
|---|---|---|
| 需求覆盖 | 满足功能，但 `sftpPanel.component.ts` 已达 1,934 行，再叠加入 600+ 行批量逻辑极难维护与评审 | 完整覆盖 FPMS-1 ~ FPMS-7，同时顺带根治 `ElectronDirectoryDownload` 进度/取消/定位历史缺陷 |
| 架构收益 | 状态、并发调度、错误分类与 Angular 生命周期紧耦合，难以单测边界时序 | 多选状态机、批量下载/删除编排、POSIX 防覆盖落盘完全纯函数化，支持 Wave 2 零冲突并行开发与 L0 毫秒级穷举单测 |
| 改动范围与成本 | 修改文件少 3 个，但测试成本与回归风险更高 | 新增 3 个职责单一的 `utils/*.ts` 文件，对 `sftpPanel.component.ts` 仅作轻量 UI/事件接线，维护成本更低 |
| 风险与验证 | 需高度依赖重型 Electron 仿真才能测到并发/冲突/软链边界 | L0 直接覆盖 95% 逻辑与 1,000 项性能/真实磁盘并发覆盖测试，L2 聚焦三端真通道端到端验证 |

协议影响说明：不改变任何对外网络协议、MCP 工具或主进程 IPC（`coport-adb:*`、`coport-serial-fs:*`、`coport-file-panel-state:*` 均零变更）。仅对仓库内部渲染进程抽象（`PlatformService`、`DirectoryDownload`、`FileTransfer`、`FileBackend`、`SFTPPanelComponent`）作**纯向后兼容的可选成员扩展**，既有插件与单测桩零破坏。

### 根因日志与可观测设计

渲染进程批量编排日志统一使用结构化前缀 `[coport-file-batch]`，每批次生成短 `batchId`（8 位随机 hex）：

| 关键节点 | 必带定位上下文 | 级别与脱敏约束 |
|---|---|---|
| 批量下载启动/清单完成 | `batchId`、`op: 'download'`、`channel`（ssh/adb/serial）、`selectedCount`、`manifestFiles`、`manifestDirs`、`totalBytes`、`concurrency` | `INFO`；仅记录数量/大小，不记录文件内容 |
| 批量下载单项冲突重命名/失败 | `batchId`、`op: 'download'`、`relativePath`、`resolvedPath`（冲突时）、`errorClass`（item/channel/local_io）、`reason` | `WARN`（单项失败）/ `ERROR`（通道或本地 IO 中止） |
| 批量下载收口 | `batchId`、`op: 'download'`、`outcome`（completed/partial/cancelled/aborted）、`succeeded`、`failed`、`durationMs` | `INFO` / `WARN` |
| 批量删除启动/取消/收口 | `batchId`、`op: 'delete'`、`channel`、`selectedCount`、`hasDirectories`、`outcome`、`deleted`、`failed`、`aborted`、`reason?`、`durationMs` | `INFO`（正常）/ `WARN`（取消或部分失败）/ `ERROR`（通道中止） |

## 交互过程

### 场景一：多选、过滤裁剪与混合批量下载（含串口统一预确认与冲突重命名）

触发条件：用户在文件面板勾选多个文件/目录/软链（含过滤后勾选）并点击批量操作条 `Download`、右键 `Download N items` 或多选态按 `Enter`。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PN as 渲染／SFTPPanelComponent
    participant SEL as 渲染／filePanelSelection
    participant BT as 渲染／filePanelBatch
    participant PL as 渲染／ElectronPlatformService
    participant DEST as 渲染／downloadDestination
    participant FB as 渲染／FileBackend(SSH/ADB/Serial)
    participant TM as 渲染／TransfersMenuComponent

    U->>PN: 复选框 / Cmd+Click / Shift+Click / Cmd+A
    PN->>SEL: toggle / selectRange / selectAll
    opt 输入或修改过滤词
        PN->>SEL: pruneToVisible(filteredEntries)
        Note over PN: 隐藏项立即移出选中集，刷新操作条计数
    end
    U->>PN: 点击 Download（或右键 Download N items / Enter）
    Note over PN: 锁定 selectedItems 快照、backend、epoch
    alt 串口且无目录/软链且已知总大小 > 5 MiB
        PN->>FB: confirmLargeTransfer('download', batchLabel, knownBytes, {itemCount})
        alt 用户取消
            FB-->>PN: false（0 pickDirectory、0 IPC、0 租约）
        end
    end
    PN->>PL: startDownloadBatch(batchLabel, knownBytes, canOpen)
    PL->>U: pickDirectory（仅弹 1 次）
    PL-->>PN: ElectronDirectoryDownload（pendingCommit=true）
    PL-->>TM: fileTransferStarted$（聚合 1 条记录）
    PN->>BT: runBatchDownload(items, transfer, backend, isActive)
    BT->>FB: 扫描清单（Serial 严格串行；SSH/ADB 解析软链与目录环）
    alt 串口且扫描后 totalBytes > 5 MiB（尚未预确认）
        BT->>FB: confirmLargeTransfer('download', batchLabel, totalBytes, {itemCount})
        alt 用户取消
            FB-->>BT: false（0 本地文件/目录创建，cancel transfer）
        end
    end
    loop 按通道并发度（Serial=1 / ADB=2 / SSH=4）
        BT->>PL: createUniqueDirectory / createUniqueFile
        PL->>DEST: 原子 mkdir(EEXIST 重命名) / 打开原子临时文件
        BT->>FB: download(remotePath, childFileDownload)
        FB->>PL: child.write(chunk) -> 实时上报父 transfer 累计字节与速率
        FB->>PL: child.completeDownload()
        PL->>DEST: link(tmp, candidate) 遇 EEXIST 递增 (n) + unlink(tmp)
    end
    alt 通道断开 / 本地盘满 / 用户点击取消
        Note over BT,PL: 立即 cancel 父 transfer 级联取消全部在途子传输与临时文件
    else 全部完成或部分单项失败
        BT-->>PN: BatchDownloadResult{succeeded, failed[], cancelled, aborted}
        Note over PN,TM: 更新聚合条目状态，若有失败项展示汇总错误通知
    end
```

### 场景二：多选批量删除（单次确认弹窗、串行安全删除与取消/断连中止）

触发条件：用户在文件面板勾选 1 个或多个条目后，点击批量操作条红色 `Delete` 按钮或右键 `Delete N items`。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PN as 渲染／SFTPPanelComponent
    participant BT as 渲染／filePanelBatch
    participant PL as 渲染／PlatformService
    participant DM as 渲染／SFTPDeleteModalComponent
    participant FB as 渲染／FileBackend(SSH/ADB/Serial)

    U->>PN: 点击操作条 Delete 或右键 Delete N items
    PN->>BT: buildBatchDeleteConfirm(items, currentPath, isSerial)
    BT-->>PN: {message, detail(前5项+目录警示), defaultId:1, cancelId:1}
    PN->>PL: showMessageBox(confirmOptions)
    alt 用户取消 / 关闭弹窗 / 等待期间会话或目录变化
        PL-->>PN: response !== 0（0 次 unlink/rmdir）
    else 用户确认删除（response === 0 且会话仍活跃）
        PN->>DM: ngbModal.open(SFTPDeleteModalComponent) 并 registerModal
        DM->>BT: runBatchDelete(items, backend, shouldContinue, onProgress)
        loop 严格串行遍历顶层选中项
            BT->>BT: 校验路径非 '/' 且不含 '..'
            alt entry.isDirectory && !entry.isSymlink
                BT->>FB: readdir(entry.fullPath)
                Note over BT: 递归后序删除子项，再 rmdir(entry.fullPath)
            else 普通文件或符号链接（绝不跟随软链目标）
                BT->>FB: unlink(entry.fullPath)
            end
            alt 单项业务失败（EACCES/ENOENT/EROFS/not_empty）
                Note over BT: 记录到 failures[]，继续后续顶层项
            else 通道断开 / busy / not_ready / timeout / 用户点击 Cancel
                Note over BT: 立即跳出循环；未执行项记入 aborted；串口 0 个 0x03
            end
            BT-->>DM: onProgress({completedTop, totalTop, currentPath, failedCount})
        end
        DM-->>PN: BatchDeleteResult{deleted, failed[], aborted, cancelled}
        Note over PN: 清空多选态；若会话仍活跃且未断连则刷新当前目录；展示结果/失败汇总通知
    end
```

## 交互协议

本功能仅扩展渲染进程内部 TypeScript 模块接口，不涉及 HTTP、MCP 或主进程 IPC 协议变更。

### 内部契约一：纯多选状态引擎（`tabby-ssh/src/utils/filePanelSelection.ts`）

场景：`SFTPPanelComponent` 通过纯函数维护基于规范 `fullPath` 的多选集合，与虚拟滚动解耦。

| 符号与签名 | 参数与返回值 | 约束与规则 |
|---|---|---|
| `FileSelectionState` | `{ selectedPaths: ReadonlySet<string>, anchorPath: string \| null }` | `selectedPaths` 仅存当前目录可见条目的 `fullPath`；不存渲染行索引 |
| `toggleItemSelection(state, fullPath)` | 切换指定 `fullPath` 选中态并设 `anchorPath = fullPath` | 返回新不可变状态对象 |
| `selectItemRange(state, orderedPaths, targetPath, fallbackAnchor?, additive?)` | 基于 `orderedPaths`（当前 `filteredEntries` 完整顺序）从 `state.anchorPath ?? fallbackAnchor ?? targetPath` 到 `targetPath` 闭区间连选 | 跨越虚拟滚动不可见区域仍准确；`additive=true` 时与原集合取并集，否则替换为当前范围；保持 `anchorPath` 不变以便连续 `Shift + 点击` 调整终点 |
| `selectAllVisible(orderedPaths)` | 选中 `orderedPaths` 全部路径，`anchorPath` 保持首项或既有锚点 | 空列表返回空集合 |
| `pruneSelectionToVisible(state, visiblePaths)` | 仅保留 `visiblePaths` 中存在的路径；若 `anchorPath` 不可见则置 `null` | 每次过滤词变化与同目录刷新必调，确保所见即所得；1,000 条目耗时 ≤ 2 ms |
| `summarizeSelection(items)` | 返回 `{ totalCount, fileCount, directoryCount, symlinkCount, knownFileBytes }` | `knownFileBytes` 仅累加普通文件（`!isDirectory && !isSymlink`）大小；目录与未解析软链不计入近似字节 |

### 内部契约二：本地防覆盖落盘引擎（`tabby-electron/src/utils/downloadDestination.ts`）

场景：`ElectronDirectoryDownload` 在目标目录内创建目录与提交下载文件时保证同名自动重命名且永不覆盖已有文件。

| 符号与签名 | 行为与约束 |
|---|---|
| `formatConflictName(name: string, index: number, isDirectory: boolean): string` | `index >= 1`；目录固定返回 `${name} (${index})`；文件使用 POSIX/Node `path.parse`：`app.log` → `app (1).log`，`.bashrc` → `.bashrc (1)`，`.env.local` → `.env (1).local`，`README` → `README (1)` |
| `createUniqueDirectory(basePath: string, relativePath: string, reserved?: Set<string>): Promise<{ relativePath: string, fullPath: string }>` | 先经 `resolveInsideBase(basePath, relativePath)` 防路径穿越；对顶层目录段循环尝试无 `recursive` 的 `fs.mkdir(candidate)`，遇 `EEXIST` 或内存保留表冲突（macOS/Windows 按小写键判重）自动递增 `index`，直至原子创建成功并写入 `reserved` |
| `allocateUniqueFilePath(basePath: string, relativePath: string, reserved?: Set<string>): Promise<{ relativePath: string, fullPath: string }>` | 结合 `reserved`（大小写不敏感平台按小写归一）与 `fs.lstat` 预选当前未占用的文件名，并立即登记到 `reserved` 避免同批次并发撞车 |
| `commitFileWithoutOverwrite(tempPath: string, preferredFullPath: string, reserved?: Set<string>, options?)` | 核心防覆盖提交：支持硬链的卷循环调用 `fs.link(tempPath, candidate)` 并在该瞬时原子调用区间锁定 `committing`，成功后 `fs.unlink(tempPath)` 返回最终路径（原子可见且零覆盖）；若 `link` 返回 `EEXIST` 则递增 `(n)` 重试；若文件系统不支持硬链（`EXDEV`/`EPERM`/`ENOTSUP`/`ENOSYS`/`EOPNOTSUPP`），释放 `committing` 锁并降级为可取消的原子 `fs.open(candidate, 'wx', mode)`（`O_CREAT\|O_EXCL`）遇 `EEXIST` 递增、分块拷贝期间每块核对 `isAborted()`，取消或出错立即关闭并 `unlink(candidate)` 清理半成品（绝不调用 `fs.rename`，仅在拷贝关闭完成后锁定提交并删 `tempPath`；注：该降级受限于 FAT32/exFAT 缺少原子排他替换原语，拷贝窗口内可能短暂可见，但保证绝不覆盖已有文件且取消即删） |

### 内部契约三：`PlatformService`、`DirectoryDownload` 与 `TransfersMenuComponent` 扩展

| 模块与成员 | 签名与默认值 | 语义与向后兼容规则 |
|---|---|---|
| `FileTransfer.getRevealPath?` | `getRevealPath? (): string \| null` | 返回点击传输项时在系统文件管理器展示的路径；`ElectronFileDownload` 返回最终 `filePath`，`ElectronDirectoryDownload` 在批量模式返回首个已提交顶层项路径（未提交时回退 `basePath`），单目录模式返回 `basePath` |
| `DirectoryDownload.createUniqueDirectory?` | `createUniqueDirectory? (relativePath: string): Promise<string>` | 在 `basePath` 内原子创建不冲突目录并返回实际相对路径（如 `logs (1)`） |
| `DirectoryDownload.createUniqueFile?` | `createUniqueFile? (relativePath: string, mode: number \| undefined, size: number, atomic?: boolean, preserveExistingMode?: boolean): Promise<{ relativePath: string, transfer: FileDownload }>` | 在 `basePath` 内分配不冲突文件路径并打开子 `FileDownload`（`atomic=true` 时提交走 `commitFileWithoutOverwrite`），且子文件写入字节实时累加到父 `DirectoryDownload` 的 `completedBytes` 与 `speed` |
| `PlatformService.startDownloadBatch` | 非抽象默认方法：`async startDownloadBatch (name: string, estimatedSize?: number, canOpen?: () => boolean): Promise<DirectoryDownload \| null>` | 默认抛 `Not implemented`（不破坏外部/测试子类）；`ElectronPlatformService` 实现：弹 `pickDirectory`，以所选目录直接作为 `basePath`（不套额外空壳目录），构造 `ElectronDirectoryDownload`（初始 `pendingCommit=true`，维护活动子传输集合，父 `cancel()` 级联取消全部在途子传输） |
| `TransfersMenuComponent` | 修复 `isDownload`、`getProgress`、`showTransfer` | `isDownload` 同时识别 `FileDownload` 与 `DirectoryDownload`；`getProgress` 对 `size <= 0` 返回 `isComplete() ? 100 : 0` 并限制在 `[0, 100]`；`showTransfer` 优先读 `getRevealPath?.()` 再回退 `transfer['filePath']` |

### 内部契约四：`FileBackend`、批量编排引擎（`filePanelBatch.ts`）与上下文菜单兼容

| 模块与成员 | 定义与约束 |
|---|---|
| `FileBackend.maxBatchDownloadConcurrency?` | 可选正整数；有效并发度解析规则：`backend.sequentialFolderDownload ? 1 : (backend.maxBatchDownloadConcurrency ?? 4)`。各后端配置：`SerialFileBackend` 维持 `sequentialFolderDownload = true`（并发 = 1）；`AdbFileBackend` 设为 `2`；`SFTPSession` 缺省 `4` |
| `FileBackend.confirmLargeTransfer?` | 签名向后兼容扩展：`(direction: 'upload' \| 'download', name: string, size: number, options?: { itemCount?: number }) => Promise<boolean>`；`SerialFileBackend` 当 `options?.itemCount > 1` 时文案展示项数与总大小及当前波特率估算 ETA，其余单文件调用行为完全不变 |
| `SFTPPanelComponent` 公开只读接口 | `getSelectedItems(): SFTPFile[]`、`getSelectedCount(): number`、`isItemSelected(item: SFTPFile): boolean`、`clearSelection(): void`、`downloadSelectedItems(backend?, epoch?): Promise<void>`、`deleteSelectedItems(backend?, epoch?): Promise<void>`；`SFTPContextMenuItemProvider.getItems(item, panel)` 与 `CommonSFTPContextMenu.deleteItem(item, session, panel?, epoch?)` 签名与行为 100% 不变 |
| `classifyBatchError(error, backend)` | 将异常精确分为三类：① `channel_fatal`（`isSFTPChannelClosedError`、`isTransientConnectionError`、`code` 属于 `channel_lost`/`busy`/`not_ready`/`timeout` 或 `ADB device ... is offline/unavailable`）→ 立即中止整批；② `local_fatal`（本地 `ENOSPC`/`EACCES`/`EROFS` 等落盘写错误）→ 立即中止整批；③ `item_error`（远端单文件无权限/不存在/不支持节点/目录非空/悬空软链等）→ 记录失败原因，继续剩余项 |
| `buildBatchDeleteConfirm(items, currentPath, isSerial)` | 生成 `MessageBoxOptions`：`type: 'warning'`、`buttons: ['Delete N items', 'Cancel']`、`defaultId: 1`、`cancelId: 1`；若 `items.some(i => i.isDirectory && !i.isSymlink)` 则在 `message` 中显式警告将递归删除目录及全部内容；`detail` 列出前 5 项名称（目录加 `/`、软链加 ` (symlink)`）+ 超出折叠数 + 当前目录路径（串口追加串行可取消说明） |
| `runBatchDelete(items, backend, shouldContinue, onProgress)` | 严格串行执行：① 硬拒绝 `fullPath === '/'` 或含 `..` 路径；② 仅 `entry.isDirectory && !entry.isSymlink` 才允许递归，且每次 `readdir` 前均实时调用 `backend.readlink(dirPath)` 复核未被替换为符号链接（若已变为符号链接则立即拒绝递归并报错，绝不删目标目录内容；注：SFTP v3/ADB/BusyBox 协议不含原子 `openat(O_NOFOLLOW)`，`readlink` 复核闭合列表至确认期间与逐级目录的替换窗口）；③ 符号链接直接 `unlink` 绝不 `stat`/跟随；④ 每步前后均校验 `shouldContinue()`，按顶层选中项严格计入 `deletedCount + failed.length + abortedCount === totalTop`（子项错误汇总归属对应顶层目录明细，不重复累计失败数） |

场景处理规则：

| 场景 | 处理规则 |
|---|---|
| 批量下载中部分子文件失败 | 从父 `DirectoryDownload.totalSize` 中扣除该文件未写入的剩余字节（`target.size - writtenBytes`），释放其临时文件；若最终成功 ≥ 1 项，父传输标为完成且 status 注明 `Completed with M failed`，弹出失败汇总通知；若 0 项成功则标为取消/失败并弹错 |
| 批量下载过程中点击传输面板 `×` 取消 | `ElectronDirectoryDownload.cancel()` 立即设置 `cancelled = true` 并调用全部活动子 `ElectronFileDownload.cancel()`；SSH/ADB/Serial 各自取消监听中止远端拉取并清理全部未提交临时文件，串口发送 `0x03` 次数为 0 |
| 批量删除中点击 `Cancel` 或切换会话/关闭面板 | `shouldContinue()` 立即返回 `false`；当前正在执行的单个 `readdir`/`unlink`/`rmdir` 自然返回后（不发 `0x03`）立即退出循环，未执行的剩余项计入 `abortedCount`，已删除项不回滚并在提示中准确告知已删数与未执行数 |
| 过滤态下全选并删除/下载 | 仅操作当前可见且已勾选的子集；隐藏条目已在过滤词变化时被 `pruneSelectionToVisible` 剔除，绝不误操作不可见文件 |

## 验收矩阵

以下为计划验证，尚未执行。级别：L0 静态与单元／L1 主机集成／L2 仿真环境（严格无头 `COPORT_TEST_HEADLESS=1`，严禁占屏）／L3 真实设备·脚本驱动／L4 真实设备·人工操作。

| 用户场景／验收项 | 级别 | 自动化入口（L0–L3）／验收方式 | 用户视角通过标准与证据 |
|---|---|---|---|
| 多选状态机、跨虚拟窗口连选、过滤隐藏项剔除与 1,000 条目性能阈值 | L0 | `npm run test:ssh-term`（新增 `tabby-ssh/test/filePanelMultiSelect.test.ts`，设计提议） | 覆盖复选框切换、`Cmd/Ctrl + 单击`、跨虚拟窗口 `Shift` 连选、`Cmd/Ctrl + A`、无修饰键单击退出多选并打开、`Esc` 分层清除、过滤变化剔除隐藏项、刷新裁剪消失项与切目录/切会话清空；1,000 条目全选、跨首尾连选与过滤裁剪单次耗时均 ≤ 16 ms 且 0 远端请求。证据：命令退出码 0、用例清单与实测耗时日志 |
| 批量下载编排（混合文件/目录/软链环检测、三端并发上限、单项/通道错误隔离）与批量删除安全引擎 | L0 | `npm run test:ssh-term`（新增 `tabby-ssh/test/filePanelBatch.test.ts`，设计提议） | 验证 SSH=4 / ADB=2 / Serial=1 峰值并发受控、symlink 目录环终止、单项失败继续并汇总、通道断连立即中止、批量删除确认弹窗参数（`defaultId=1`/`cancelId=1`/目录警示/前 5 项预览）、`/` 与 `..` 硬拒绝、软链绝不跟随递归删目标、取消立即停队列且统计准确、`SFTPContextMenuItemProvider` 与 `deleteItem` 向后兼容。证据：命令退出码 0 及用例清单 |
| 本地同名自动重命名、POSIX `link+unlink` 防覆盖、聚合进度与级联取消 | L0 | `npm run test:unit`（新增 `tabby-electron/test/downloadDestination.test.ts`，设计提议） | 在真实临时目录验证普通文件/点文件/多后缀/目录冲突重命名（`a (1).log`、`.env (1)`、`dir (1)`），并发同时提交同名文件 0 覆盖且原文件字节不变，取消后临时文件残留 = 0；验证 `ElectronDirectoryDownload` 进度/速度聚合、0 字节不误判完成、父 `cancel()` 级联取消子句柄、`getRevealPath()` 正确及 `TransfersMenuComponent` 图标与百分比修复。证据：命令退出码 0 及用例清单 |
| 串口批量总大小 > 5 MiB 统一预确认与取消零 IPC | L0 | `npm run test:unit`（扩展 `tabby-serial/test/serialFileBackend.test.ts`，设计提议） | 20×300 KiB（6 MiB）或目录合计 > 5 MiB 在串口仅弹 1 次统一预确认（含总项数、总大小、波特率与 ETA），点取消返回 `false` 且远端 `pull` IPC 计数为 0、本地 0 文件/目录创建；既有单文件与单目录测试零回归。证据：命令退出码 0 |
| SSH/SFTP 与 ADB 面板多选、批量下载与批量删除端到端回归（无头） | L2 `[重测·收尾]` | `COPORT_TEST_HEADLESS=1 node scripts/coport/sim/coport_shells.mjs`（扩展既有脚本，设计提议） | 在隔离无头 Electron + 本机 sshd + 伪 ADB 环境中：勾选混合文件+目录+指向目录的软链，过滤词变化剔除隐藏项；批量下载仅 1 次 `pickDirectory`、同名自动重命名不覆盖已有文件、传输菜单仅 1 条聚合进度；批量删除仅 1 次确认（默认 Cancel）、软链目标目录完好、部分无权限失败汇总且其余删除成功、刷新后列表一致；全程 0 前台窗口弹出。证据：脚本退出码 0 及断言日志 |
| 共享串口文件面板多选、严格串行批量下载/删除与零 `0x03` 取消回归（无头） | L2 `[重测·收尾]` | `COPORT_TEST_HEADLESS=1 node scripts/coport/sim/coport_serial_fs.mjs`（扩展既有脚本，设计提议） | 在隔离无头 Electron + PTY 仿真板卡环境中：批量下载严格串行（并发=1）、> 5 MiB 仅 1 次预确认、取消 0 临时残留且 `controlInterrupts === 0`；批量删除严格串行、中途取消与断线立即中止且 `controlInterrupts === 0`、终端无协议泄漏；全程 0 前台窗口弹出。证据：脚本退出码 0 及断言日志 |
| 全仓静态检查、类型构建、单测与打包校验门禁 | L0 `[重测·收尾]` | `npm run build:typings && npm run lint && npm run test:ssh-term && npm run test:unit && node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs && npm run build` | 类型生成、ESLint 0 错误、全量 L0 单测与构建全部通过。证据：各命令退出码 0 |

### 人工验收项（L4 · 用户视角）

| 用户场景 | 无法脚本化原因 | 用户动作 | 预期体验与 agent 判定依据 |
|---|---|---|---|
| macOS 打包版多选视觉观感、原生目录选择/删除确认弹窗与 Finder 定位体验 | 复选框悬停/对齐观感、批量操作条紧凑度、原生 macOS 对话框焦点与 Finder 定位体验需人主观判断 | 安装打包后的 `Coport.app`，在 SSH/ADB/串口任一面板：① 勾选多项（含目录与过滤后筛选）确认复选框与操作条布局清爽无遮挡；② 批量下载到已有同名文件的目录，核对自动重命名且原文件完好，点传输条目定位 Finder；③ 勾选文件与目录点删除，核对警告弹窗默认聚焦 Cancel 且展示清晰，取消与确认删除均符合预期 | 用户确认交互顺手、无遮挡、弹窗防误触清晰；agent 核对打包提交 SHA 与安装版本并采纳结论 |

## G2 裁决记录（已确认）

以下 3 项关键参数与行为决定已由沈悦在 G2 全部按推荐默认拍板定案，作为本方案正式约束：

1. **G2-1 · 批量下载三端并发上限**：采用 **SSH/SFTP = 4、ADB = 2、串口 = 1（严格串行）**。
2. **G2-2 · 多选态下按 `Enter` 键的行为**：采用 **触发「批量下载已选项」**（按 `Esc` 立即退出多选恢复目录导航，无修饰键单击按 G1 退出多选并打开）。
3. **G2-3 · 批量删除快捷键与安全护栏**：采用 **不绑定 `Backspace`/`Delete` 键盘快捷删除**（防与 `Backspace` 返回上级冲突，仅通过批量操作条红色 Delete 按钮和右键 `Delete N items` 触发）；单次确认弹窗默认焦点为 `Cancel`，展示总项数、目录递归警示与前 5 项预览，三端统一串行逐项删除且绝不跟随软链。
