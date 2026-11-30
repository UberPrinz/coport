# 目录速开终端交付记录

## 阶段 1 · 非前端底座与 macOS 集成

- [目录速开终端与 macOS Finder 接管](../specs/local-folder-shell.md)
- `feat/local-folder-shell` 从 `ffb875f58890a5f874af9a07600e870a516f3114` 开始交付。
- 阶段 1 验证完成。本记录随阶段 1 提交，验证在提交前从同一份源码执行。
- 当前审查及 CI 修复轮次均为 0。统一审查随三阶段功能与全量验证收尾。

### 范围与交接

- Finder、Dock 与 CLI 路径统一投递至就绪窗口。启动时缓冲 Finder 的原始路径，运行期间使用 40 ms 归并。显式启动命令保留为首条命令，缓冲的 Finder 路径紧随其后投递。
- 主窗口主 frame 可通过 `coport-local-dir:resolve-paths` 获取 `directories`、`truncatedCount` 和 `errors`，通过 `coport-local-dir:list-downloads` 获取单层扫描结果。仅隔离启动支持 `COPORT_TEST_DOWNLOADS_DIR` 与 `COPORT_TEST_SERVICES_DIR` 夹具。
- CLI 投递 `directory: string[]`，现有单值 `tabby://open` 仍投递 `directory: string`，重复目录参数按顺序形成数组。`--new-tab` CLI 暴露 `newTab`。阶段 2 接入渲染器并按方案处理两个打开方式标志的优先级。
- macOS 注册候选 `public.folder` 查看器。Shell 集成和安装脚本共用同一套 Coport 快速操作生成逻辑。普通文件父目录在 shell 里通过参数展开提取，保留路径末尾换行。标签栏可调用 `PlatformService.getPathForFile?.(file)`。
- 阶段 2 接入目录速开、标签栏拖放和智能分屏，随后阶段 3 验证真实打包应用的 Finder、后台唤醒与串口保活，并记录全量 L0–L2 及统一审查结果。

### 验证证据

环境为本机 macOS 27.0.1（26A434，arm64），Node 22.23.5，Yarn 1.22.22。以下命令均退出 0。

| 命令 | 结果 |
|---|---|
| `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs` | 9 项通过。覆盖路径去重与截断、权限拒绝、40 ms 归并与冷启动缓冲、Downloads 扫描、生成 plist 与真实 shell 参数传递、CLI / URL 和 `public.folder`。500 条混合条目扫描耗时 **6.93 ms**，返回最新 20 项。 |
| `npm run test:ssh-term` | 47 项通过。 |
| `npm run test:unit` | 11 项通过。 |
| `npm run build:typings` | 内置插件声明文件生成完成。 |
| `npm run lint` | 通过。 |
| `node scripts/coport/check-upstream-diff.mjs` | 相对 `54869e10` 的 139 个差异路径均已登记。 |
| `node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` | 主进程 TypeScript 检查通过。 |
| `node scripts/coport/install-macos.mjs --help` | 安装脚本在 Node 22 加载共享生成逻辑并展示 `--skip-shell-integration`。 |

L2 打包、真实窗口投递及串口保活测试留待阶段 3。Finder 菜单和实际拖放体验属于最终 L4 验收。

## 阶段 2 · 前端目录速开、智能分屏、标签栏拖放与设置 UI

- 基线提交：`ba6face1621758c8db0cdf2aad867065f036c9c4`（分支 `feat/local-folder-shell`）。
- 阶段 2 实现与定向/全量编译验证完成；按编排声明跳过中间独立审查，待阶段 3 完成 L2 仿真与收尾全量门禁后统一触发 Codex 独立审查。

### 范围与交接

- **`tabby-core` 与串口/ADB 分屏接口**：
  - `BaseTabComponent` 新增 `preferRightSplitForExternalShell: boolean = false`，`SerialTabComponent` 与 `AdbTabComponent` 显式声明为 `true`；
  - `AppService` 新增 `tabBarFilesDropped$` / `emitTabBarFilesDropped(paths)`，`CLIEvent` 扩展多目录及 `--split` / `--new-tab` 字段；
  - `AppRootComponent`（`.tab-bar`）绑定外源 `'Files'` 拖拽事件（进入深度计数 + 窗口级 `drop`/`dragend` 兜底归零、非阻断高亮提示徽标、`platform.getPathForFile` 加合成事件 `file.path` 回退），不干扰 CDK 标签拖拽排序，且终端正文区 `PathDropDecorator` 粘贴路径行为完全不变。
- **`tabby-local` 纯逻辑与统一打开编排**：
  - 新增零 DOM 纯模块 `tabby-local/src/utils/localDirectoryQuickOpen.ts`（零运行时导入、无 TS `enum`、无构造函数参数属性），提供 `resolveDirectoryOpenAction`、UTF-16 安全模糊匹配与高亮（兼容 `'İ'`、代理对与希腊语 `'ς'`/`'σ'`）、跨组严格去重与 `~` 路径展示、`local:directories` 作用域 IPC 状态客户端及内存回退；
  - 新增 `LocalDirectoryOpenService` 统一承接 CLI、目录速开与 `.tab-bar` 拖放，调用 `coport-local-dir:resolve-paths` / `coport-local-dir:list-downloads`，按策略执行右侧分屏（`SplitTabComponent.addTab(..., 'r')` 并聚焦）或新建顶层标签、记录最近访问、输出结构化日志并展示截断/错误提示，同时提供原生选目录与防重入速开弹窗入口；
  - 修复阶段 1 `app/lib/coport/localDirectoryIpc.ts` 在 `strictNullChecks` 下 `request` 缩窄告警，确保全量 `npm run build` 零错误通过。
- **目录速开弹窗、入口接线与设置 UI**：
  - 新增 `DirectoryQuickOpenModalComponent` 与 `folder-terminal.svg`：支持收藏/最近/Downloads 分组、`<mark>` 高亮、星标实时同步不关窗、IME 组字态防护、`↑/↓`/`Enter`/`⌘+Enter`（非 macOS 兼 `Ctrl+Enter`）/`Esc`、动态按键提示、直达路径（`/` 或 `~`）校验及错误保留输入、Downloads 不可用温和提示与「浏览其他文件夹…」入口；
  - 完成 `TerminalCLIHandler` / `OpenPathCLIHandler`、`terminal.directoryOpenMode` 默认配置、`'open-directory-terminal'` 快捷键（macOS `⌘-O`，Win/Linux `Ctrl-Shift-O`）、顶栏工具按钮、`AppService.tabBarFilesDropped$` 订阅，以及全平台可见的 Shell 设置页默认打开策略下拉框与 `tabby-settings` macOS Shell integration 说明更新。
- 阶段 3 将基于阶段 1+2 代码执行 macOS 打包、L2 自动化仿真脚本（`scripts/coport/sim/local_folder_shell.mjs`）及全量回归门禁。

### 验证证据

环境为本机 macOS arm64，Node v26.4.0，Yarn 1.22.22。以下命令均在阶段 2 最终代码树上退出 0：

| 命令 | 结果 |
|---|---|
| `node --experimental-strip-types --test tabby-local/test/localDirectoryQuickOpen.test.ts` | 7 项通过。覆盖分组去重、模糊匹配与 UTF-16/Turkish `İ`/Greek `ς` 高亮、500 候选项过滤（实测 **2.31 ms** ≤ 16 ms）、`resolveDirectoryOpenAction` 全矩阵与批量溢出、直达路径检测、真实 `FilePanelStateCoordinator` 50 收藏 / 20 最近上限与 55 个 `ssh:*` 作用域写入后永不淘汰及内存回退。 |
| `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs` | 9 项通过（500 条目扫描 **1.32 ms** ≤ 100 ms）。 |
| `npm run test:ssh-term` | 47 项通过。 |
| `npm run test:unit` | 11 项通过。 |
| `npm run build:typings` | 全部 14 个内置插件声明文件生成通过。 |
| `npm run lint` | 通过（0 错误，0 警告）。 |
| `npm run build` | 原生组件、typings、主进程、渲染进程、全部插件与 web webpack 及 Angular 模板编译通过。 |
| `node scripts/coport/check-upstream-diff.mjs` | 相对 `54869e10` 的 159 个差异路径均已登记。 |

## 阶段 3 · macOS 打包仿真与 L0–L2 收尾

- 分支 `feat/local-folder-shell`，基线 `f7e1eaf989f839ad219232f86be0218610bc9999`。
- 新增打包 L2 仿真，覆盖 LaunchServices 冷启动、第二实例唤醒、MCP 串口保活、普通文件回退、批量截断、串口和 ADB 智能分屏、速开性能与状态持久化、标签栏与终端正文的真实文件拖放，以及隔离目录内的 Finder 快速操作安装和卸载。
- Shell 集成开关等待当前装卸完成后同步状态，避免快速切换时重复执行安装。隔离实例只管理显式夹具目录或配置目录下的 `Services`，且跳过系统服务缓存刷新。Downloads 不可用时，面板显示原因提示并省略分组标题。
- GitHub Actions 的 `Lint` job 新增两套目录速开 L0 测试。远端 CI 待编排方推进，本阶段审查与 CI 修复轮次均为 0。

### 收尾门禁

环境为 macOS 27.0.1（26A434，arm64）、Node 26.4.0、Yarn 1.22.22 和 Electron 43.7.0。下表记录生成本阶段提交前以同一份可执行源码运行的实测结果。另用 Node 22.23.5 执行两套新增 L0，16 项通过。

| 命令 | 退出码 | 耗时（秒） | 实测结果 |
|---|---:|---:|---|
| `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs` | 0 | 1.26 | 9 项通过。500 条目扫描 14.44 ms，保留前 20 条。 |
| `node --experimental-strip-types --test tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 0.54 | 7 项通过。500 候选过滤 4.89 ms，覆盖收藏 50 条和最近 20 条上限。 |
| `npm run test:ssh-term` | 0 | 0.78 | 47 项通过。 |
| `npm run test:unit` | 0 | 1.12 | 11 项通过。 |
| `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs` | 0 | 0.16 | 2 项通过。 |
| `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 4.23 | 14 项通过。 |
| `npm run build:typings` | 0 | 17.51 | 内置插件声明生成通过。 |
| `npm run lint` | 0 | 18.39 | 零错误、零警告。 |
| `npm run build` | 0 | 46.70 | 原生组件、主进程、渲染进程、插件和 Web 编译通过。 |
| `node scripts/prepackage-plugins.mjs` | 0 | 3.19 | 打包插件依赖准备完成。 |
| `COPORT_BUILD_OUTPUT=dist/coport-l2 node scripts/build-macos.mjs` | 0 | 41.72 | arm64 Coport.app、DMG 和 ZIP 打包及 ad-hoc 签名通过。 |
| `codesign --verify --deep --strict dist/coport-l2/mac-arm64/Coport.app && codesign --verify --strict dist/coport-l2/mac-arm64/Coport.app/Contents/MacOS/coport-mcp` | 0 | 0.29 | 应用和 MCP shim 签名验证通过。 |
| `node scripts/coport/sim/local_folder_shell.mjs dist/coport-l2/mac-arm64/Coport.app` | 0 | 23.79 | A–G 全部通过。500 条目首屏 25.00 ms，逐键过滤 2.70, 2.40, 2.20, 1.80 ms，串口持续输出并保留同一 MCP 会话。7 个目录打开前 5 个，提示跳过 2 个。 |
| `python3 scripts/coport/sim/coport_shells.py dist/coport-l2/mac-arm64/Coport.app` | 0 | 21.76 | 通过本地、ADB、SSH、串口、MCP、文件面板及关窗清理回归。ADB 文件面板 1,000 项过滤峰值 2.60 ms。 |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.12 | 相对 `54869e10` 的 160 个差异路径全部登记。 |

日志与测量结果在本机 `dist/coport-l2-evidence/`，签名产物在 `dist/coport-l2/`。两处均由 Git 忽略。下一步由编排方在干净只读上下文执行统一审查，随后进行 L4 Finder、Dock 和拖放体验验收。

## R1 独立审查与修复记录

累计独立审查 **1 轮**。R1 审查范围为 `ffb875f5..254a8349`。以下修复合并后交给编排方执行一次 R2 增量核验。

| 编号 | R1 发现与修复 | 对应提交 | 验证 |
|---|---|---|---|
| P1-1 | Ubuntu Lint 调用 macOS 原生 `plutil`。两份 workflow 改用纯 JS 验证 XML 结构与实体还原，macOS CI 同时执行 `plutil` 原生校验。 | `5774b956` | 目录 L0 通过，含 XML 与 shell 参数往返。第 1 步的本机 Node 22 与模拟非 darwin 分支通过。远端 CI 待运行。 |
| P1-2 | 全局 SSH 或串口 profile 可能被误用来打开目录。目录入口显式选择本地 profile，并将同一选择用于新标签和右侧分屏。 | `830e5aba`、本提交 | 本地 profile 选择 L0 与串口作为全局默认的 L2 通过。新标签和右侧分屏均为实际本地终端，`pwd` 和最近记录吻合。 |
| P2-1 | 关窗确认或渲染器销毁可能丢掉已出队的外部路径。窗口标记关窗中状态，投递跳过该窗口，等待处理回执并在中断时重选。取消关闭后该窗口恢复可接收。 | `5774b956`、`830e5aba` | L0 覆盖关窗、取消、就绪前销毁和投递中断。L2 覆盖 LaunchServices 与第二实例重新唤醒。 |
| P2-2 | 并发打开目录时，等待 profile 或标签参数可能使分屏上下文失效。对目录打开串行调度，在真正创建分屏前重新核对焦点和窗格数。 | `830e5aba` | L0 覆盖并发与同步边界，L2 覆盖串口/ADB 分屏及批量首项分屏、次项新标签。 |
| P2-3 | `open -- -dash-dir` 的字面参数可能被丢弃。主进程按原顺序保留分隔符后的路径，渲染器补齐旧形态的尾随参数且避免重复。 | `5774b956`、`830e5aba`、本提交 | L0 覆盖混合参数和打开标志。L2 从真实隔离 cwd 执行此命令并核对 `pwd`。 |
| P2-4 | 提前词法折叠 `..` 会忽略符号链接遍历。含父段路径先让文件系统遍历，再从真实路径解析目录或文件父目录。 | `5774b956`、本提交 | L0 覆盖临时链接和 macOS `/var/..`，L2 使用真实链接核对 shell `pwd`。 |
| P2-5 | 主进程同步 I/O 与用于日志的重复解析会阻塞批次处理。原始路径去重后以有界并发异步解析，主进程记录来源与原始数量，详细结果在解析端记录。 | `5774b956` | L0 覆盖去重、错误、顺序和截断。L2 原生批次收到 7 条，打开前 5 条并报告 2 条跳过。 |
| P2-6 | 多窗口开关会停留在旧状态，部分装卸后也需要重读磁盘。严格检查两份 workflow，装卸尝试后广播，经主窗口主 frame 校验。Settings 订阅并重读，失败时报告错误并同步实际状态。 | `5774b956`、`830e5aba`、本提交 | L0 覆盖部分安装，L2 窗口 B 实时跟随窗口 A 开启和关闭，隔离 Tabby workflow 保留。 |
| P2-7 | 原 L2 缺少七类运行态与交互断言。补齐原生冷启动/无窗唤醒/热打开/批次、原生选择结果确认与取消、双窗口收藏和设置同步、CDK 标签排序、智能批量分屏、非本地默认 profile，以及符号链接父段和连字符目录。 | 本提交 | 七组 L2 断言全部通过。`local_folder_shell.mjs` 对签名产物制作临时隔离副本，以独立 bundle ID 保证 LaunchServices 只投递到测试实例。目录选择在渲染器的原生弹窗调用处返回夹具结果。 |

R1 保留两项 P3 供 G3 真机验收裁决。

1. 速开面板直输路径经 `trim()` 去掉尾随空格。
2. 慢提交返回错误时，可能覆写提交后已经编辑的输入。

### R1 收尾门禁

环境为 macOS 27.0.1（26A434，arm64）、Node 26.4.0、Yarn 1.22.22、Electron 43.7.0。原始逐项日志与命令结果保存在 Git 忽略目录 `dist/coport-l2-evidence/r1-closeout/`，签名产物在 `dist/coport-l2/`。

| 命令 | 退出码 | 耗时（秒） | 实测结果 |
|---|---:|---:|---|
| `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs` | 0 | 0.86 | 11 项通过，500 条目扫描 5.77 ms。 |
| `node --experimental-strip-types --test tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 0.39 | 11 项通过，500 候选过滤 2.32 ms。 |
| `npm run test:ssh-term` | 0 | 0.52 | 47 项通过。 |
| `npm run test:unit` | 0 | 0.39 | 11 项通过。 |
| `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs` | 0 | 0.12 | 2 项通过。 |
| `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 2.11 | 14 项通过。 |
| `npm run build:typings` | 0 | 14.15 | 全部内置插件声明生成通过。 |
| `npm run lint` | 0 | 19.96 | 零错误、零警告。 |
| `npm run build` | 0 | 42.18 | 原生组件、主进程、渲染器、插件和 Web 构建通过。 |
| `node scripts/prepackage-plugins.mjs` | 0 | 3.20 | 插件打包依赖准备完成。 |
| `COPORT_BUILD_OUTPUT=dist/coport-l2 node scripts/build-macos.mjs` | 0 | 42.56 | Coport.app、DMG 和 ZIP 打包并 ad-hoc 签名通过。 |
| `codesign --verify --deep --strict dist/coport-l2/mac-arm64/Coport.app && codesign --verify --strict dist/coport-l2/mac-arm64/Coport.app/Contents/MacOS/coport-mcp` | 0 | 0.49 | 应用与 MCP shim 签名验证通过。 |
| `node scripts/coport/sim/local_folder_shell.mjs dist/coport-l2/mac-arm64/Coport.app` | 0 | 34.38 | A–G 与 P2-7 的七组断言全部通过。500 条目首屏 21.80 ms，逐键过滤 3.20, 3.20, 2.30, 2.10 ms，峰值 3.20 ms。七条原生路径归为一批，打开五条，原 MCP 串口会话持续可读写。 |
| `python3 scripts/coport/sim/coport_shells.py dist/coport-l2/mac-arm64/Coport.app` | 0 | 25.73 | 本地终端、串口、ADB、SSH、MCP 和文件面板回归通过。ADB 文件面板 1,000 项过滤峰值 4.00 ms。 |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.10 | 相对 `54869e10` 的 162 个差异路径全部登记。 |

逐项日志命名为 `01.log` 至 `15.log`。`results.jsonl` 汇总命令、退出码与耗时，`commit.txt` 关联最终提交。

## R2 增量关闭核验与 G3 就绪

- **累计独立审查轮次**：**2 轮**（R1 首审 + R2 增量核验，按 `dev-flow` 最多 2 轮硬刹车收敛，不再开启第 3 轮）。
- **核验范围**：`254a834984548438dd4820df862dc7e26acc20ae..7c7c50dc3a2a40604441cf0152bd40a8b21dfdb7`（干净只读上下文，直接采信 `7c7c50dc` 同提交 15 条门禁证据）。
- **结论**：R1 报告的全部 **2 项 P1 + 7 项 P2 均已确认关闭**，**无残留或新引入的 P0 / P1**；按两轮硬刹车将 R2 新指出的 3 项边缘 P2 与 R1 保留的 2 项 P3 一并提交用户在 **G3 真机验收**时拍板（放行或按需追修）：
  1. **[R2·边缘 P2]** 同一批次同时传入等价目录（如 `Coport open /var/tmp/../tmp /var/tmp`）时，含 `..` 路径经 `realpath` 解析为 `/private/var/tmp` 而无 `..` 路径保留 `/var/tmp`，字符串去重会占用两个批量名额（`app/lib/coport/openPathQueue.ts:82,119`）。
  2. **[R2·边缘 P2]** 含 `..` 且末段为指向文件的符号链接（如 `Coport open /var/../etc/localtime`）时，先对整条路径做 `realpath` 再取父目录会落到链接目标的父目录，而非该链接所在的 `/etc`（`app/lib/coport/openPathQueue.ts:85`）。
  3. **[R2·边缘 P2]** CLI 传入显式空字符串参数（如 `Coport open ""`）时，`extractOpenDirectoriesFromCLI` 过滤空串后回落为当前目录 `cwd`，而非返回 `empty` 错误（`tabby-local/src/utils/localDirectoryQuickOpen.ts:242,258`）。
  4. **[R1·P3]** 速开面板直输路径经 `trim()` 去掉尾随空格（`tabby-local/src/components/directoryQuickOpenModal.component.ts:343`）。
  5. **[R1·P3]** 速开面板慢提交返回错误时，可能覆写提交期间用户已改写输入后的状态（`tabby-local/src/components/directoryQuickOpenModal.component.ts:180,343`）。

## G3 真机验收通过

- **当前状态**：G3 真机验收通过，推送分支并创建 PR 跟进远端 CI。
- **被测代码提交**：`7c7c50dc3a2a40604441cf0152bd40a8b21dfdb7`。
- **安装与签名**：`node scripts/coport/install-macos.mjs --from dist/coport-l2/mac-arm64/Coport.app --force-quit` 安装至 `/Applications/Coport.app`，版本 `1.0.239-nightly.0`，bundle ID 为 `local.coport.app`。`codesign --verify --deep --strict /Applications/Coport.app` 通过。安装自动注册了 `~/Library/Services/Open Coport here.workflow` 与 `~/Library/Services/Paste path into Coport.workflow`。
- **用户验收**：通过。用户确认 Finder 快速操作、Dock 和标签栏拖放、终端正文区拖放、串口右侧分屏、`Command + O` 目录速开及设置项体验均符合预期。
- **用户裁决**：上述全部 5 项遗留边缘项（3 项 R2 边缘 P2 和 2 项 R1 P3）明确放行，无需追修。
