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
