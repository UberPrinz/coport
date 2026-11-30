# Coport 目录速开终端与 macOS Finder 接管

交付分级：**M**。本方案在单仓库 `/Users/shenyue/project/coport-tabby` 内打通「Finder 外部接管 + Coport 内部目录速开 + 标签栏拖拽 + 串口/ADB 智能分屏」四条入口，彻底消除在 macOS 上解压目录后仍需切换系统自带 Terminal.app 的割裂感。本次为完整范围定版方案，可一次交付。

## 需求与验收

目标：让用户在「下载压缩包 → Finder 解压成文件夹 → 在目标目录开终端执行命令 → 同时查看串口/ADB 输出」的工作流中，只用 Finder（或直接留在 Coport）加 Coport 单窗口即可闭环，不再唤起 Mac 自带 Terminal.app，也不遮挡正在滚动的串口/ADB 输出。

范围：
- macOS Finder 右键快速操作（`Open Coport here.workflow` / `Paste path into Coport.workflow`）生成、设置开关与安装脚本同步；
- `CFBundleDocumentTypes` (`public.folder`) 声明、主进程 `open-file`（含冷启动缓冲、批量归并与后台无窗 MCP 模式唤醒）、CLI `open [directory...] [--split | --new-tab]` 及文件自动回退父目录；
- 智能分屏策略（当前焦点为串口或 ADB 且当前分屏窗格数 `< 3` 时默认右侧分屏，其余新建顶层标签；支持 `smart` / `new-tab` / `split-right` 设置项与 `⌘+Enter` 瞬时反转）；
- Coport 内「目录速开」模态框（`⌘-O` / 顶栏工具按钮）：收藏目录、最近打开目录、`~/Downloads` 最近修改子目录、模糊匹配与命中高亮、星标收藏、直接输入路径、调用原生目录选择框；
- 顶栏标签区拖拽文件夹/文件直接开本地终端（带高亮提示，不破坏正文区拖放粘贴路径）；
- L0/L2 自动化验收测试与 `docs/coport/upstream-changes.md` 白名单登记。

不做：不在 Coport 内开发完整本机文件树或内置解压器；不引入 AppleScript 轮询 Finder 前台窗口（避免 ad-hoc 重签反复弹 TCC Automation 授权）；不修改 MCP、串口或 ADB 对外协议；不支持 Windows/Linux 新增目录速开系统集成（保留跨平台编译兼容）。

| 需求与类型 | 条件与触发行为 | 用户视角可验证的通过标准（SMART） |
|---|---|---|
| Finder 右键快速操作与 CLI 打开目录（功能行为） | 在设置中开启 Shell 集成或运行安装脚本后，在 Finder 对文件夹、普通文件或多选项目触发快速操作，或通过命令行 `open`/`Coport` 传路径打开 | ① 安装/开启后在 `~/Library/Services/` 生成指向当前 `Coport.app` 的 Coport 快速操作（不再指向 `Tabby.app`），关闭开关后移除；② 对文件夹触发时唤醒 Coport 并以该目录打开本地终端；③ 对普通文件触发时自动以其所在父目录打开本地终端，不静默无响应；④ 同时选中多个项目时按序打开去重后的目录，单次最多同时打开 **5 个**（超出时仅打开前 5 个并给出提示，避免误选卡死）；⑤ 路径含空格、中文或特殊字符时准确进入目标目录 |
| Dock 拖放、打开方式与冷启动/后台唤醒（功能行为） | 分别在 Coport 未运行、后台无窗口运行（`--coport-background` 如 MCP 拉起）、已有可见窗口三种状态下，拖文件夹到 Dock 图标或执行 `open -a Coport <目录>` | 三种状态下均能展示并前置 Coport 窗口，自动以目标目录打开本地终端（不丢失传入路径、冷启动不额外生成空白默认目录标签）；后台已有活动串口会话时保持串口连接不断开 |
| 智能分屏与打开方式切换（功能行为） | 当前激活标签分别为串口/ADB、本地/SSH 终端、无标签，以及在设置页修改默认打开方式（智能分屏 / 始终新标签 / 始终右侧分屏） | ① 默认「智能分屏」下：当前焦点窗格为串口或 ADB 且当前分屏页窗格数 `< 3` 时，新打开的本地终端出现在当前视图**右侧分屏**（串口/ADB 输出保持可见）；当前已是本地/SSH、无标签，或当前分屏页窗格数 `≥ 3` 时新建顶层标签；② 速开面板中 `Enter` 按默认策略打开，`⌘+Enter` 切换为另一种方式（右侧分屏 ↔ 新标签）；③ 批量打开 `> 1` 个目录时，首项遵循解析后的打开方式，其余项以新顶层标签打开，避免单页挤出过窄分屏；④ 设置页修改默认策略后立即生效，重启应用后保持配置 |
| Coport 内「目录速开」面板（功能行为） | 按 `⌘-O` 或点击顶栏「打开目录终端」按钮，进行浏览、过滤、收藏、直接输路径与系统目录选择 | ① 面板按序展示「收藏目录」「最近打开目录」「`~/Downloads` 最近修改的子目录」（按修改时间倒序）与「浏览其他文件夹…」入口；② 直接敲字实时模糊过滤并高亮命中字符，`↑/↓` 切换选中项、`Enter` / `⌘+Enter` 打开、`Esc` 关闭；③ 一键星标收藏或取消收藏，经任一入口成功打开的目录自动记入最近列表并在重启与多窗口间保持同步；④ 直接输入存在的绝对路径或 `~/` 路径可回车打开，输入不存在或非目录路径时在面板内给出明确错误提示且不清空已输入文本；⑤ 点「浏览其他文件夹…」弹出系统原生目录选择框，选定即打开，取消无副作用 |
| 标签栏拖放文件夹开终端（功能行为） | 从 Finder 拖拽文件夹或文件到顶栏标签区 vs 拖拽到终端正文区域 | ① 拖入顶栏标签区时显示清晰高亮反馈，松手后按当前默认打开策略以该目录（或文件父目录）打开本地终端；② 拖入终端正文区域仍保持原有的「转义并粘贴路径」行为，互不冲突；③ 不干扰标签页拖拽排序 |
| 目录扫描耗时、过滤响应与容量上限（性能与规模） | `~/Downloads` 含 500 个一级文件/子目录时唤起速开面板并连续敲字过滤；累计打开 >20 个目录、收藏 >50 个目录；`~/Downloads` 不存在或无权限 | ① `~/Downloads` 含 **500 个**一级条目时（仅扫描 1 层、不递归），从唤起速开面板到可交互列表渲染完成 **≤ 100 ms**，不阻塞正在滚动的串口输出；② 500 条候选项下单次键入模糊过滤耗时 **≤ 16 ms**；③ 容量上限：收藏目录 **50 条**、最近打开目录 **20 条**（规范化去重、最近置顶）、`~/Downloads` 展示最新修改的 **20 个**子目录，超限时自动裁剪不报错且不丢失最新项；④ `~/Downloads` 缺失或无权限时优雅跳过该分组并提示原因，面板其余分组正常可用 |
| 既有能力回归与构建/白名单门禁（功能行为） | 运行全量单测、仿真测试、构建打包、代码规范与上游白名单脚本 | 既有串口、ADB、SSH 文件面板与本地终端自动化测试无回归；Lint、macOS ad-hoc 签名打包与 `docs/coport/upstream-changes.md` 白名单校验 0 违规 |

## 业界方案调研与选型依据

围绕三个关键设计问题展开调研：macOS Finder → 第三方终端的原生接管机制、Electron 对 `NSServices` / Automator Quick Action / `open-file` 的支持边界、以及本地目录状态与模糊匹配在本仓库的复用方式。查证日期：2026-11-30。

| 候选方案与复用方式 | 可复用能力、适配成本与适用边界 | 成熟度及关键假设证据 | 来源及版本／查证日期 | 取舍依据 |
|---|---|---|---|---|
| `CFBundleDocumentTypes` (`public.folder`) + Electron `app.on('open-file')`（跨产品标准模式，Warp / Ghostty / iTerm2） | 声明应用可作为文件夹的 `Alternate` Viewer，原生支持 Dock 拖放、Finder「打开方式」与 `open -a Coport <目录>`；不污染普通文件的默认「打开方式」列表 | 已有充分证据：macOS LaunchServices 与 Electron 官方标准事件 | [Electron `app` `open-file` 文档](https://www.electronjs.org/docs/latest/api/app#event-open-file-macos)、[Apple `CFBundleDocumentTypes`](https://developer.apple.com/documentation/bundleresources/information_property_list/cfbundledocumenttypes)（2026-11-30 查证） | 采用。作为 Finder / Dock / `open -a` 统一原生入口，无额外 TCC 权限弹窗 |
| 动态生成 macOS Automator Quick Action（`~/Library/Services/*.workflow`，适配复用上游 `ShellIntegrationService`） | 直接出现在 Finder 右键「快速操作」与「服务」菜单，支持系统快捷键绑定；脚本动态指向当前安装路径，并通过 `/usr/bin/open -a "$APP" ...` 唤醒，规避 Electron 缺少 Cocoa `NSServices` selector 与前景子进程挂起 Automator 的问题 | 已有充分证据：仓库已有 `ShellIntegrationService` 与 `~/Library/Services` 安装框架；macOS Sonoma/Sequoia 原生支持无签名用户态 `.workflow` | 仓库源码 `tabby-electron/src/services/shellIntegration.service.ts`、`extras/automator-workflows/`（2026-11-30 核实） | 采用。替换写死 `/Applications/Tabby.app` 且仅传 `"$1"` 的旧静态包，原生支持多选、文件回退父目录及冷/暖启动 |
| `Info.plist` `NSServices` + 原生 Objective-C Bridge | 可省去 `~/Library/Services` 文件写入 | 关键能力未证实（在 Electron 下需新增原生 `.node` Objective-C `NSApp.servicesProvider` 桥接，且受 ad-hoc 签名下系统 Services 缓存刷新不稳定影响） | Electron 主进程无内建 `NSServices` JS 回调（2026-11-30 查证） | 排除。新增原生 ObjC 维护成本高，收益不如动态 Quick Action |
| AppleScript 读取最前 Finder 窗口路径 | 可在 Coport 内一键读取 Finder 当前路径 | 有条件可用：Coport 采用 ad-hoc 签名，每次重新打包安装导致 CDHash 变化，macOS 会反复弹出 TCC Automation 授权提示 | 仓库 `electron-builder.yml`（`hardenedRuntime: false` ad-hoc 签名，2026-11-30 核实） | 排除。改用「`~/Downloads` 最近修改子目录 + 收藏/最近目录 + 标签栏拖放 + 原生选目录」免授权组合 |
| 复用本仓库主进程 `FilePanelStateCoordinator`（新增 `'local:directories'` 作用域） | 直接复用 `userData/coport-file-panel-state.json` 单线程原子落盘、严格递增时间戳、全窗口变更广播及 20 最近 / 50 收藏容量上限，永不被 SSH 50 主机 LRU 淘汰 | 已有充分证据：已在 `feat/file-panel-navigation` 通过 L0/L2/G3 验收 | 仓库源码 `app/lib/coport/filePanelStateCoordinator.ts`、`tabby-ssh/src/utils/filePanelState.ts`（2026-11-30 核实） | 采用。零新增状态文件、零重复持久化实现，且不引入 `tabby-local` 对 `tabby-ssh` 的插件依赖 |
| 零 DOM 纯逻辑模块 `tabby-local/src/utils/localDirectoryQuickOpen.ts`（自研轻量匹配与编排） | 对目录名称与 `~` 展示路径做精确/前缀/子串/子序列分级打分、UTF-16 安全高亮分段、去重分组与智能分屏决策，500 条目耗时 < 2 ms | 已有充分证据：零外部依赖，兼容 webpack TS 4 与 Node 22 `--experimental-strip-types --test` | 本文设计，借鉴仓库 `tabby-ssh/src/utils/filePanelFilter.ts` | 采用。避免 `tabby-local` 依赖 `tabby-ssh` 或引入第三方依赖，且支持名称+路径双字段高亮 |

无阻塞技术假设，无需前置预研。所有依赖（Electron `open-file` / `ipcMain.handle`、`fs.promises.readdir`/`stat`、`PlatformService.pickDirectory()`、`SplitTabComponent.addTab()`、`FilePanelStateCoordinator`、Node 22 `node --test`）均已在当前仓库运行并验证。

## 目标架构与影响范围

运行边界位于 **macOS 系统 / Finder**、**Coport 主进程（Node / Electron Main）** 和 **Coport 渲染进程（Tabby 窗口）** 三层之间。主进程拥有外部启动队列（`open-file` / CLI）、`~/Downloads` 异步单层扫描、本地路径校验以及持久化状态文件（`coport-file-panel-state.json`）；渲染进程负责速开弹窗交互、标签栏拖放接收、智能分屏编排与设置展示。下图中实线箭头表示同步/异步函数调用或数据读写，虚线箭头表示跨进程 IPC 或 OS 事件。

```mermaid
flowchart TB
    subgraph OS["macOS 系统与外部调用方"]
        FINDER["Finder 快速操作 / Dock 拖放 / open -a Coport"]
        CLI["终端 CLI：Coport open [--split|--new-tab] <paths...>"]
        SERVICES[("~/Library/Services/Open Coport here.workflow")]
    end

    subgraph MAIN["Coport 主进程 app/lib"]
        direction TB
        subgraph M_IN["入口与窗口调度层"]
            INDEX["app/lib/index.ts\nopen-file / second-instance / 冷启动与后台唤醒"]
            APP["app/lib/app.ts & window.ts\n串行建窗 / 等待 window.ready / passCliArguments"]
            CLICFG["app/lib/cli.ts\n解析 open [directory...] --split --new-tab"]
        end
        subgraph M_CORE["本地目录服务与状态层"]
            QUEUE["app/lib/coport/openPathQueue.ts\n冷启动缓冲 / open-file 归并 / 路径与父目录解析 / 5 项上限"]
            DIRSVC["app/lib/coport/localDirectoryService.ts\n~/Downloads 1 层异步扫描（Top 20）/ ~ 路径展开与校验"]
            DIRIPC["app/lib/coport/localDirectoryIpc.ts\n主窗口主 frame 鉴权 IPC"]
            STATEIPC["app/lib/coport/filePanelStateIpc.ts & Coordinator\n复用 atomic JSON，新增 scope='local:directories'"]
            STATEFILE[("userData/coport-file-panel-state.json")]
        end
        INDEX --> QUEUE
        INDEX --> APP
        APP --> CLICFG
        DIRIPC --> DIRSVC
        STATEIPC --> STATEFILE
    end

    subgraph REN["Coport 渲染进程（Tabby 窗口）"]
        direction TB
        subgraph R_UI["交互层"]
            ROOT["tabby-core / AppRootComponent\n.tab-bar 文件夹拖放高亮与事件派发"]
            MODAL["tabby-local / DirectoryQuickOpenModalComponent\n⌘-O / 工具栏按钮 / 模糊高亮 / 星标 / Enter & ⌘+Enter"]
            SHSET["tabby-local / ShellSettingsTabComponent\n默认打开策略设置（smart / new-tab / split-right）"]
            TABMETA["tabby-serial SerialTab & tabby-adb AdbTab\npreferRightSplitForExternalShell = true"]
        end
        subgraph R_APP["编排与纯逻辑层"]
            OPENSVC["tabby-local / LocalDirectoryOpenService\n统一打开入口、智能分屏编排、最近目录记录与提示"]
            PURE["tabby-local / utils/localDirectoryQuickOpen.ts\n零 DOM 模糊打分高亮、分组去重、分屏策略纯函数、状态客户端"]
            CLIHDL["tabby-local / cli.ts\nTerminalCLIHandler & OpenPathCLIHandler 接入统一入口"]
        end
        subgraph R_PLAT["平台适配层"]
            PLAT["tabby-electron / ElectronPlatformService & ShellIntegrationService\ngetPathForFile / pickDirectory / 动态 Quick Action 装卸"]
            WFGEN["tabby-electron / utils/coportWorkflows.ts\n生成 Open Coport here 与 Paste path into Coport"]
        end
        ROOT -->|"AppService.tabBarFilesDropped$"| OPENSVC
        MODAL --> OPENSVC
        MODAL --> PURE
        CLIHDL --> OPENSVC
        OPENSVC --> PURE
        OPENSVC -->|"读取 preferRightSplitForExternalShell"| TABMETA
        OPENSVC -->|"选择原生目录"| PLAT
        PLAT --> WFGEN
    end

    FINDER -.->|"open-file / open -a"| INDEX
    SERVICES -.->|"/usr/bin/open -a Coport.app"| FINDER
    CLI -.->|"second-instance / argv"| INDEX
    APP -.->|"IPC 'cli'"| CLIHDL
    OPENSVC -.->|"IPC coport-local-dir:*"| DIRIPC
    PURE -.->|"IPC coport-file-panel-state:*"| STATEIPC
    WFGEN -->|"写入/移除"| SERVICES
```

源码定位与设计提议：
- **既有模块**：`app/lib/index.ts`、`app/lib/app.ts`、`app/lib/cli.ts`、`app/lib/coport/filePanelStateIpc.ts`、`electron-builder.yml`、`scripts/coport/install-macos.mjs`、`tabby-core/src/api/platform.ts`、`tabby-core/src/components/baseTab.component.ts`、`tabby-core/src/components/appRoot.component.{ts,pug,scss}`、`tabby-core/src/services/app.service.ts`、`tabby-electron/src/services/platform.service.ts`、`tabby-electron/src/services/shellIntegration.service.ts`、`tabby-local/src/{index,cli,config,hotkeys,buttonProvider}.ts`、`tabby-local/src/services/terminal.service.ts`、`tabby-local/src/components/shellSettingsTab.component.{ts,pug}`、`tabby-serial/src/components/serialTab.component.ts`、`tabby-adb/src/adbTab.component.ts`。
- **新增设计提议模块**：
  - 非前端底座（Codex）：`app/lib/coport/openPathQueue.ts`、`app/lib/coport/localDirectoryService.ts`、`app/lib/coport/localDirectoryIpc.ts`、`tabby-electron/src/utils/coportWorkflows.ts`、`scripts/coport/sim/local-folder-shell.test.mjs`（L0）、`scripts/coport/sim/local_folder_shell.mjs`（L2）。
  - 前端交互（agy）：`tabby-local/src/utils/localDirectoryQuickOpen.ts`、`tabby-local/src/services/localDirectoryOpen.service.ts`、`tabby-local/src/components/directoryQuickOpenModal.component.{ts,pug,scss}`、`tabby-local/src/icons/folder-terminal.svg`、`tabby-local/test/localDirectoryQuickOpen.test.ts`（L0）。

影响范围与协议说明：
- **对外协议影响**：不改变任何对外网络协议、MCP 工具 schema、串口 `coport-serial:*` 或 ADB `coport-adb:*` 协议；仅新增应用内部渲染进程↔主进程 IPC `coport-local-dir:*`，并在现有 `coport-file-panel-state:*` 内使用新作用域键 `'local:directories'`，单仓同步交付，无需数据迁移。
- **插件依赖方向**：所有改动严格保持 `tabby-core` ← `tabby-terminal` / `tabby-settings` ← `tabby-local` ← `tabby-adb` / `tabby-electron` 单向依赖，无新增跨插件循环引用；`tabby-core` 仅暴露平台无关接口 `BaseTabComponent.preferRightSplitForExternalShell`、`PlatformService.getPathForFile?` 与 `AppService.tabBarFilesDropped$`。

### 关键设计取舍与代选记录（低风险自动准出）

1. **采用动态生成 `.workflow` 取代修改上游二进制 `_CodeSignature` 包**：最小改动可编辑 `extras/automator-workflows/` 的旧 XML，但旧包残留 Tabby 的失效 `_CodeSignature` 且写死 `/Applications/Tabby.app` 与单参数 `"$1"`；改由纯模块 `coportWorkflows.ts`（及 `install-macos.mjs` 共用模板）按实际 `Coport.app` 路径动态写入无签名用户态 `.workflow`，且保留上游旧文件不增噪音 diff。
2. **Finder Quick Action 经 `/usr/bin/open -a "$APP"` 传递目录（文件在脚本中回退 `dirname`）**：无论 Coport 未启动、后台无窗运行或已打开窗口，均由 LaunchServices 原生投递 `open-file` 且脚本立即退出（不挂起菜单栏 Automator 齿轮），对多选超 5 项也在主进程侧统一做去重截断并向渲染进程传递 `truncatedCount` 提示。
3. **跨插件识别串口/ADB 标签采用 `BaseTabComponent.preferRightSplitForExternalShell`**：核实源码发现 `AdbTabComponent` 的 `profile.type` 实际为 `'local'`，不能按 `profile.type` 猜测；由 `SerialTabComponent` 与 `AdbTabComponent` 显式声明该标志，既为单一事实源又零循环依赖。
4. **冷启动 `open-file` 合并进首窗 CLI 投递**：macOS 通过 Dock 拖放或 `open -a Coport <目录>` 冷启动时，`open-file` 常先于 `app.ready` 到达而 `process.argv` 不含目标路径；将缓冲路径合成为初始窗口的 `open` CLI 参数投递后，`TerminalCLIHandler`（`priority = 0`）优先命中并阻断 `AutoOpenTabCLIHandler`（`priority = -1000`），避免多开一个空白默认目录标签。
5. **批量打开与智能分屏溢出保护**：单次批量打开硬上限为 5（去重保序），超出提示被跳过数量；批量 `> 1` 项时仅第 1 项应用智能分屏/分屏策略，其余项自动新建顶层标签；智能分屏在当前 `SplitTabComponent` 已有 `≥ 3` 窗格时自动回退新顶层标签。

### 根因日志与可观测设计

| 关键节点 | 必带定位上下文 | 级别与脱敏约束 |
|---|---|---|
| 主进程 `open-file` / `second-instance` 入队与唤醒（`app/lib/index.ts`、`app/lib/app.ts`） | `source`（`open-file`/`second-instance`）、`appState`（`cold`/`background`/`warm`）、`windowCreated`、`rawCount`、`resolvedCount`、`truncatedCount` | `INFO`（正常路径）/ `WARN`（截断或路径解析失败）；不记录文件内容 |
| 主进程 `~/Downloads` 扫描与路径校验（`app/lib/coport/localDirectoryService.ts`） | `rootPath`、`entryCount`、`returnedCount`、`scanDurationMs`、失败时 `errorCode`（`ENOENT`/`EACCES` 等） | `INFO`（超 80 ms 升 `WARN`）/ `WARN`（不可读降级）；仅记路径与错误码 |
| 渲染进程统一目录打开与分屏决策（`tabby-local/src/services/localDirectoryOpen.service.ts`） | `source`（`cli`/`quick-open`/`tab-bar-drop`）、`configuredMode`、`explicitOverride`、`activeTabPreferSplit`、`paneCount`、`resolvedAction`（`split-right`/`new-tab`）、`cwd` | `INFO` / `WARN`（路径无效或打开失败） |
| Shell Integration 安装/卸载（`tabby-electron/src/services/shellIntegration.service.ts`） | `action`（`install`/`remove`）、`appBundlePath`、`workflowNames`、失败时 `errorMessage` | `INFO` / `ERROR` |

## 交互过程

### 场景一：Finder / Dock / `open -a` 触发打开目录（含冷启动与后台无窗唤醒）

覆盖 Coport 未运行、后台 MCP 无窗运行与已有可见窗口三种状态下的路径归并、窗口就绪等待与串口智能分屏打开。

```mermaid
sequenceDiagram
    participant U as 用户 / Finder
    participant MAIN as 主进程 index.ts & openPathQueue
    participant APP as 主进程 Application & Window
    participant CLI as 渲染进程 TerminalCLIHandler
    participant SVC as 渲染进程 LocalDirectoryOpenService
    participant TAB as AppService / SplitTabComponent

    U->>MAIN: open-file(path) 或 second-instance("open", paths)
    MAIN->>MAIN: 40ms 短窗归并同批次 open-file 路径
    alt 应用尚未 ready（冷启动）
        MAIN->>MAIN: 暂存至 pendingOpenPaths
        Note over MAIN: app.on('ready') 建窗并 await window.ready 后合成 open CLI 投递
    else 后台无窗口运行（--coport-background）
        MAIN->>APP: ensureWindowReady() 串行新建窗口并 await window.ready
        Note over MAIN: 后台 SessionManager 中的串口 fd 与 MCP 不受影响
    else 已有可见窗口
        MAIN->>APP: await targetWindow.ready 并 present/focus
    end
    APP->>CLI: IPC 'cli' (argv={_:['open'], directory:[...], split?, newTab?})
    CLI->>SVC: openPaths(paths, {allowFileParent: true, overrideMode, source: 'cli'})
    SVC->>MAIN: IPC coport-local-dir:resolve-paths({paths, allowFileParent: true})
    MAIN-->>SVC: {directories:[...<=5], truncatedCount, errors:[...]}
    loop 对每个有效目录（idx=0..N-1）
        SVC->>SVC: resolveDirectoryOpenAction(mode, override, activeTab, paneCount, idx)
        alt 解析为 split-right
            SVC->>TAB: activeSplit.addTab(newLocalTab, focusedTab, 'r')
        else 解析为 new-tab
            SVC->>TAB: app.openNewTab(localTabParams)
        end
        SVC->>MAIN: IPC coport-file-panel-state:op(recordVisit, 'local:directories', dir)
    end
    alt truncatedCount > 0 或存在无效路径
        SVC-->>U: Toast 非阻塞提示已打开数量与跳过/失败原因
    end
```

### 场景二：Coport 内「目录速开」面板（`⌘-O` / 工具栏按钮）

用户在观看串口输出时呼出速开面板，浏览 `~/Downloads` 刚解压目录或敲字模糊过滤并按 `Enter` / `⌘+Enter` 打开本地终端。

```mermaid
sequenceDiagram
    participant U as 用户
    participant MODAL as DirectoryQuickOpenModal
    participant PURE as localDirectoryQuickOpen.ts
    participant MAIN as 主进程 localDirectoryIpc & filePanelStateIpc
    participant SVC as LocalDirectoryOpenService

    U->>MODAL: 按 ⌘-O 或点击顶栏「打开目录终端」按钮
    par 并行拉取本地数据（不阻塞串口渲染）
        MODAL->>PURE: stateClient.getScopeState('local:directories')
        PURE->>MAIN: IPC coport-file-panel-state:op(getScope)
        MAIN-->>PURE: {favorites: <=50, recent: <=20}
    and
        MODAL->>MAIN: IPC coport-local-dir:list-downloads()
        MAIN-->>MODAL: {available, rootPath, directories: <=20, scanDurationMs}
    end
    MODAL->>PURE: buildQuickOpenEntries(favorites, recent, downloads, query='')
    PURE-->>MODAL: 分组候选列表（收藏 -> 最近 -> ~/Downloads 最近修改 -> 浏览...）
    Note over MODAL: 渲染列表并聚焦搜索框（500 条目扫描+渲染 <= 100ms）
    U->>MODAL: 键入字符过滤（如 "fw_2"）
    MODAL->>PURE: buildQuickOpenEntries(..., query='fw_2')
    PURE-->>MODAL: 排序结果与高亮区间（0 次磁盘/IPC 请求，<= 16ms）
    alt 用户按 Enter 或 ⌘+Enter 选中目录项
        MODAL->>SVC: openDirectory(item.path, {overrideMode})
        SVC->>MAIN: recordVisit('local:directories', item.path)
        MODAL->>MODAL: 关闭弹窗并聚焦新建本地终端
    else 用户直接输入 /... 或 ~/... 并按 Enter
        MODAL->>MAIN: IPC coport-local-dir:resolve-paths({paths:[query], allowFileParent: false})
        alt 存在且为目录
            MAIN-->>MODAL: {directories:[resolvedPath], errors:[]}
            MODAL->>SVC: openDirectory(resolvedPath, {overrideMode})
            MODAL->>MODAL: 关闭弹窗
        else 不存在或非目录
            MAIN-->>MODAL: {directories:[], errors:[{reason, message}]}
            Note over MODAL: 面板内展示错误提示，保留已输入文本不关闭弹窗
        end
    else 用户点击「浏览其他文件夹…」
        MODAL->>SVC: pickAndOpenDirectory(overrideMode)
        SVC->>U: PlatformService.pickDirectory() 系统原生目录选择框
    end
```

### 场景三：顶栏标签区拖拽文件夹开终端

用户从 Finder 拖拽文件夹/文件到 Coport 顶栏标签区，与正文区粘贴路径互不干扰。

```mermaid
sequenceDiagram
    participant U as 用户 / Finder
    participant ROOT as tabby-core / AppRootComponent (.tab-bar)
    participant PLAT as tabby-electron / ElectronPlatformService
    participant SVC as tabby-local / LocalDirectoryOpenService

    U->>ROOT: 拖入外部文件/文件夹进入 .tab-bar（dataTransfer.types 含 'Files'）
    ROOT->>ROOT: dragDepth++，激活 tabBarFileDropActive 高亮态
    U->>ROOT: 在 .tab-bar 松手触发 drop
    ROOT->>PLAT: 逐个调用 getPathForFile(file) 提取本机路径
    PLAT-->>ROOT: paths[]
    ROOT->>ROOT: 重置高亮态，event.preventDefault() + stopPropagation()
    ROOT->>SVC: app.emitTabBarFilesDropped(paths)
    SVC->>SVC: openPaths(paths, {allowFileParent: true, source: 'tab-bar-drop'})
    Note over U,SVC: 若拖放目标在终端正文区，仍由 PathDropDecorator 粘贴转义路径
```

## 交互协议

本功能不改动任何对外协议；以下定义应用内部跨进程 IPC、CLI 扩展与组件/配置契约。所有新增 `coport-local-dir:*` IPC 均校验 `BrowserWindow.fromWebContents(event.sender) && event.senderFrame === event.sender.mainFrame`，拒绝非主窗口或子 frame 调用。

### 功能：枚举 `~/Downloads` 最近修改子目录

呼出目录速开面板时由渲染进程请求主进程异步扫描 `~/Downloads` 一级子目录。

| 项目 | 定义 |
|---|---|
| 发送方 | `tabby-local/src/components/directoryQuickOpenModal.component.ts`（经 `LocalDirectoryOpenService`） |
| 接收方 | `app/lib/coport/localDirectoryIpc.ts` → `localDirectoryService.ts` |
| 协议入口 | `ipcRenderer.invoke('coport-local-dir:list-downloads', options?)` |
| 前提与鉴权 | 主窗口主 frame；无额外参数必填 |
| 成功结果 | 返回 `ListDownloadsResult` 对象（永不抛未捕获异常阻塞弹窗） |

#### 请求字段

| 字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `limit` | `number` | 否 | 最多返回子目录条数 | 默认 `20`，范围 `1..20`（超出自动截断至 `20`） |

#### 成功响应

| 完整字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `available` | `boolean` | 是 | `~/Downloads` 是否存在且可读 | `false` 时 `directories` 为 `[]` |
| `reason` | `'not_found' \| 'permission_denied' \| 'error' \| null` | 是 | 不可用时的错误分类 | `available === true` 时为 `null` |
| `rootPath` | `string` | 是 | 实际扫描目录绝对路径 | 生产固定为 `app.getPath('downloads')`（或 `~/Downloads`）；仅在 `--user-data-dir` 隔离模式下允许 `COPORT_TEST_DOWNLOADS_DIR` 覆盖 |
| `directories` | `LocalDirectoryEntry[]` | 是 | 一级子目录列表（含指向目录的有效符号链接，跳过隐藏点目录） | 按 `mtimeMs` 降序、同毫秒按 `name` 升序，上限 `20` |
| `directories[].path` | `string` | 是 | 目录绝对路径 | POSIX 规范绝对路径 |
| `directories[].name` | `string` | 是 | 目录名 | `path.basename` |
| `directories[].mtimeMs` | `number` | 是 | 最近修改时间 | 毫秒时间戳 |
| `scanDurationMs` | `number` | 是 | 主进程本次扫描耗时 | 毫秒（浮点），供观测与性能断言 |

#### 场景处理规则

| 场景 | 处理规则 |
|---|---|
| `~/Downloads` 含大量普通文件、坏符号链接或隐藏文件 | 仅扫描 1 层不递归；用 `withFileTypes: true` 先跳过普通非链接文件，仅对目录与符号链接并发（有限并发度 32）执行 `fs.promises.stat` 获取 `mtimeMs` 与确认链接目标为目录；单个条目 `stat` 失败（如坏链接/竞态删除）静默跳过不影响其余条目 |
| `~/Downloads` 不存在或权限拒绝（`ENOENT`/`EACCES`/`EPERM`） | 返回 `available: false` 与对应 `reason`，渲染端跳过该分组并展示温和提示，收藏/最近/原生选择仍可用 |
| 非主窗口/子 frame 调用 | 抛出鉴权错误拒绝执行 |

### 功能：解析并校验待打开的本地路径列表

统一处理 CLI、Finder 快速操作、标签栏拖放及速开面板手输路径的规范化、`~` 展开、文件父目录回退与单次批量 5 项上限控制。

| 项目 | 定义 |
|---|---|
| 发送方 | `tabby-local/src/services/localDirectoryOpen.service.ts` |
| 接收方 | `app/lib/coport/localDirectoryIpc.ts` → `openPathQueue.ts` |
| 协议入口 | `ipcRenderer.invoke('coport-local-dir:resolve-paths', request)` |
| 前提与鉴权 | 主窗口主 frame |
| 成功结果 | 返回去重且至多 5 个有效目录路径及错误信息 |

#### 请求字段

| 字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `paths` | `string[]` | 是 | 待解析路径列表 | 允许相对路径（配 `cwd`）、`~` / `~/...` 与绝对路径 |
| `cwd` | `string` | 否 | 相对路径基准目录 | 缺省为 `os.homedir()` |
| `allowFileParent` | `boolean` | 是 | 传入普通文件时是否自动回退到其父目录 | Finder / CLI / 标签栏拖放传 `true`；速开面板手输路径传 `false` |
| `maxCount` | `number` | 否 | 单次最多返回目录数 | 默认且上限均为 `5` |

#### 成功响应

| 完整字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `directories` | `string[]` | 是 | 已验证存在且为目录的规范绝对路径 | 去重保序，长度 `0..5` |
| `truncatedCount` | `number` | 是 | 因超出 5 项上限而被跳过的去重后有效目录数 | `≥ 0` |
| `errors` | `ResolvePathError[]` | 是 | 无法打开的输入项列表 | 每项含 `{ input: string, reason: 'empty' \| 'not_found' \| 'not_directory' \| 'permission_denied', message: string }` |

### 功能：CLI 与持久化状态扩展约定

1. **CLI `open` 命令扩展**（`app/lib/cli.ts`、`tabby-local/src/cli.ts`）：
   - 签名：`coport open [directory...] [--split] [--new-tab]`（兼容单参数 `open <dir>` 及 `OpenPathCLIHandler` 的直接路径参数）。
   - 优先级：`--split` 与 `--new-tab` 同时指定时以 `--new-tab` 为保守优先或拒绝冲突（约定显式 `--split` 映射 `split-right`，`--new-tab` 映射 `new-tab`，未指定则为 `default` 跟随配置）。
   - `tabby://open?directory=...` URL 仍兼容原有 `directory` 字符串参数。
2. **持久化作用域约定**（复用 `coport-file-panel-state:*` IPC）：
   - 作用域常量：`LOCAL_DIRECTORY_SCOPE = 'local:directories'`。
   - 复用 `FilePanelStateCoordinator` 现有 `version: 1` 快照结构，无结构变更：`recent` 上限 **20**、`favorites` 上限 **50**、规范化去重、严格递增时间戳、全窗口 `coport-file-panel-state:changed` 广播；`pruneSSHScopes` 仅作用于 `ssh:*`，永不淘汰 `'local:directories'`。
3. **本地配置与快捷键约定**（`tabby-local/src/config.ts`、`tabby-local/src/hotkeys.ts`）：
   - `config.store.terminal.directoryOpenMode`：枚举 `'smart' | 'new-tab' | 'split-right'`，默认 `'smart'`。
   - 快捷键 ID：`'open-directory-terminal'`，macOS 默认绑定 `['⌘-O']`。
4. **Finder Quick Action 产物约定**（`tabby-electron/src/utils/coportWorkflows.ts`、`scripts/coport/install-macos.mjs`）：
   - 在 `~/Library/Services/` 管理两项：`Open Coport here.workflow`（接收 `com.apple.Automator.fileSystemObject`，在脚本内将非目录路径转为 `dirname` 后调用 `/usr/bin/open -a "<Coport.app>" ...`）与 `Paste path into Coport.workflow`（调用 `"<Coport.app>/Contents/MacOS/Coport" paste --escape "$1"` 后台脱钩执行，不挂起 Automator）。
   - 不删除或覆盖用户已有的 `Open Tabby here.workflow` / `Paste path into Tabby.workflow`。
   - `electron-builder.yml` 在 `mac.extendInfo.CFBundleDocumentTypes` 注册 `public.folder`（`CFBundleTypeRole: Viewer`、`LSHandlerRank: Alternate`）。

## 验收矩阵

以下为计划验证，尚未执行。级别：L0 静态与单元／L1 主机集成／L2 仿真环境／L3 真实设备·脚本驱动／L4 真实设备·人工操作。

| 用户场景／验收项 | 级别 | 自动化入口（L0–L3）／验收方式 | 用户视角通过标准与证据 |
|---|---|---|---|
| 路径解析、文件回退父目录、批量 5 项截断、冷启动与后台唤醒队列 | L0 | `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs`（设计提议） | 含空格/中文/特殊字符目录准确解析；普通文件在 `allowFileParent=true` 时回退父目录、在 `false` 时报 `not_directory`；传入 8 个不同目录时仅返回前 5 个且 `truncatedCount=3`；冷启动缓冲与 40ms `open-file` 批合并正确不丢路径。证据：退出码 0 及测试名列表 |
| `~/Downloads` 500 条目单层扫描性能、排序、20 条上限与无权限降级 | L0 | `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs`（设计提议） | 500 个一级混合条目（文件+子目录+隐藏目录+坏链接）扫描仅返回最新修改的前 20 个可见子目录（按 mtime 倒序），耗时 **≤ 100 ms** 且不递归子层；目录缺失或 `chmod 0o000` 时返回 `available: false` 且不抛异常。证据：退出码 0 及实测 `scanDurationMs` 日志 |
| Finder Quick Action 生成、安装/卸载幂等与 `Info.plist` 声明检查 | L0 | `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs`（设计提议） | 生成的 `Open Coport here.workflow` 与 `Paste path into Coport.workflow` 指向目标 `Coport.app`（不含 `/Applications/Tabby.app`）、正确处理多选及含空格路径且脚本语法通过 `sh -n`；安装/卸载后文件状态正确且不删用户既有 Tabby workflow。证据：退出码 0 |
| 目录速开模糊过滤、高亮分段、智能分屏策略与 50 收藏 / 20 最近上限 | L0 | `node --experimental-strip-types --test tabby-local/test/localDirectoryQuickOpen.test.ts`（设计提议） | 分组顺序为收藏→最近→Downloads（跨组去重）；大小写不敏感模糊匹配与高亮区间准确；500 候选项单次过滤耗时 **≤ 16 ms**；智能分屏在串口/ADB 且窗格 `< 3` 时返回 `split-right`，在本地/SSH、无标签或窗格 `≥ 3` 时返回 `new-tab`，`⌘+Enter` 反转策略准确；收藏 50 / 最近 20 上限与 `'local:directories'` 永不被 SSH LRU 淘汰。证据：退出码 0 及实测过滤耗时日志 |
| 外部拉起（冷启动、后台 MCP 无窗唤醒、热启动、`open -a` 路径、文件回退父目录与 5 项截断）及串口不断开 | L2 | `node scripts/coport/sim/local_folder_shell.mjs <Coport.app>`（设计提议） | 在隔离 `--user-data-dir` 与真实打包 `Coport.app` 下：① 冷启动携带目录不误开空白默认标签，shell `pwd` 精确匹配含空格中文目标目录；② 后台 `--coport-background` 连接活动模拟串口后触发目录打开，窗口唤醒、目标目录打开且原串口会话保持存活；③ 传入普通文件回退父目录；④ 传入 7 个目录仅开前 5 个并弹出截断提示。证据：脚本退出码 0 及断言日志 |
| 智能分屏、配置切换持久化、目录速开（含 500 条目性能）、收藏/最近持久化与标签栏拖放（不破坏正文区拖放） | L2 | `node scripts/coport/sim/local_folder_shell.mjs <Coport.app>`（设计提议） | ① 串口/ADB 激活时默认右侧分屏（串口仍可见），第 3 个窗格上限后回退新标签；切换设置为 `new-tab` / `split-right` 立即生效并跨重启保留；② `⌘-O` 打开速开面板在 500 条目 `COPORT_TEST_DOWNLOADS_DIR` 下端到端首屏渲染 **≤ 100 ms**、过滤 **≤ 16 ms**；直接输入有效/无效路径行为正确；星标收藏与最近记录跨重启保留；③ 向 `.tab-bar` 派发文件夹拖放打开目标目录终端，向终端正文区派发拖放仍粘贴转义路径；④ 设置页切换 Shell 集成在隔离目录安装/卸载成功。证据：脚本退出码 0 及耗时/状态断言日志 |
| 既有串口、ADB、SSH 文件面板与本地终端全量回归 | L2 `[重测·收尾]` | `python3 scripts/coport/sim/coport_shells.py <Coport.app>` | 既有四类终端、ADB/SSH 文件面板、MCP 与串口仲裁仿真全部通过无回归。证据：脚本退出码 0 |
| 代码规范、类型检查、既有单测、macOS ad-hoc 打包与上游改动白名单门禁 | L0 `[重测·收尾]` | `node scripts/coport/check-upstream-diff.mjs`、`npm run test:ssh-term`、`npm run test:unit`、`node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs`、`npm run build:typings`、`npm run lint`、`npm run build`、`node scripts/prepackage-plugins.mjs`、`node scripts/build-macos.mjs` | 全部命令退出码 0，`codesign --verify --deep --strict` 通过，`Info.plist` 包含 `public.folder`，白名单 0 未登记路径。证据：各命令退出码 0 |

### 人工验收项（L4 · 用户视角）

| 用户场景 | 无法脚本化原因 | 用户动作 | 预期体验与 agent 判定依据 |
|---|---|---|---|
| 真实 Finder 解压目录 → 快速操作/Dock 拖放/标签栏拖放 → 串口右侧分屏跑命令端到端体验 | macOS 真实 Finder 右键「快速操作」系统菜单呈现、Dock/窗口真实拖拽物理手感，以及边跑命令边看串口输出的主观流畅度需人亲自体验 | 安装构建后的 `/Applications/Coport.app`：① 打开一个串口标签；② 在 Finder 解压或右键一个文件夹选择「快速操作 → Open Coport here」（或将该文件夹拖到 Coport Dock 图标 / 顶栏标签区），确认自动在串口右侧分屏打开该目录终端且不启动 Mac 自带 Terminal.app；③ 在 Coport 内按 `⌘-O` 确认 `~/Downloads` 刚解压目录排在前列，敲字过滤并按 `Enter`/`⌘+Enter` 打开终端，再拖一个文件到终端正文区确认仍粘贴路径 | 用户确认全程无需打开 Mac 自带终端、串口不被遮挡、拖拽与快捷键顺手流畅；agent 核对安装构建版本与被测提交 SHA，采纳用户结论（本项聚焦真实 macOS Finder 系统集成与主观手感，需人工判定） |
