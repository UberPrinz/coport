# Coport 上游改动记录

> 历史记录。自 `33c9177b` 起冻结，后续变更无需登记。现行发布门禁见[独立工程化方案](../specs/coport-standalone.md)。

基线为 Tabby v1.0.238（`54869e1`）。[规格中的白名单和同步流程](../specs/coport-fork.md#上游改动清单与同步流程)

| 上游文件 | Coport 改动 |
|---|---|
| `app/lib/index.ts` | 注册主进程串口、串口文件、ADB 与文件面板状态 IPC、MCP host 及安全退出流程，注入设备串口参数账本，处理后台启动和隔离数据目录，避免隔离启动改写宿主协议注册；合并 Finder 路径并在首窗或后台唤醒后投递目录命令 |
| `app/lib/app.ts`、`app/lib/window.ts`、`tabby-electron/src/services/hostApp.service.ts` | 菜单、托盘和窗口使用打包后的名称。移除主进程自动更新器。目录投递等待渲染器就绪和处理回执，跳过关窗中的窗口并在投递中断时重选。主窗口主 frame 可触发 Shell 集成变更广播 |
| `app/lib/cli.ts`、`app/lib/urlHandler.ts`、`app/lib/yargs.d.ts` | 支持多目录 `open` 与 `--split` / `--new-tab`，保留 `--` 之后的字面路径和旧目录 URL |
| `app/lib/coport/openPathQueue.ts`、`app/lib/coport/localDirectoryService.ts`、`app/lib/coport/localDirectoryIpc.ts` | 外部路径批处理、目录解析与 Downloads 扫描均采用有界并发。含 `..` 的路径保留文件系统遍历语义。IPC 校验主窗口和主 frame |
| `app/lib/sentry.ts` | 保留构建和 preload 入口，移除 Sentry 初始化 |
| `app/package.json` | 为 Electron 声明产品名，加入 headless、serialize 与锁定的 MCP SDK 1.29.0 |
| `app/yarn.lock` | Yarn 生成的 headless、serialize、MCP SDK 及其传递依赖锁项 |
| `app/webpack.config.main.mjs` | 从 app 包解析 serialport 和 MCP SDK，外部加载 DarwinPortBinding 和串口打开、改速、FIONREAD、getpeereid 与 socket EOF 探测共用的 Node-API 模块 |
| `build/mac/icon.icns`、`electron-builder.yml` | 更换为 Coport 图标、产品名、bundle ID 与 macOS 产物名称。将 Node-API 模块从 asar 解包，将 Swift shim 放在 Contents/MacOS。ad-hoc 模式关闭 hardened runtime，移除 ElectronTeamID；将 Coport 注册为 `public.folder` 的候选查看器 |
| `package.json` | 在 macOS 构建时编译 Coport 的原生组件，提供 `coport:install` 本机安装入口，声明跨平台 workflow 验证依赖，并将 `tabby-serial/test/*.test.ts` 纳入 `test:unit` |
| `.github/workflows/build.yml`、`.github/workflows/docs.yml`、`.github/workflows/release.yml` | 将 CI 收敛为 Lint 与 macOS arm64 ad-hoc 签名构建，接入白名单与 Coport 单测，在 `v*` tag 时发布 GitHub Release；停用上游自动文档部署与旧版空草稿发布 |
| `tabby-core/src/api/hostWindow.ts`、`tabby-core/src/api/cli.ts`、`tabby-core/src/components/baseTab.component.ts`、`tabby-core/src/services/app.service.ts`、`tabby-electron/src/services/hostWindow.service.ts` | 窗口拒绝关闭时通知主进程取消退出请求，保留活动串口；扩展 CLI 多目录与分屏标志类型、`BaseTabComponent.preferRightSplitForExternalShell` 智能分屏接口及 `AppService.tabBarFilesDropped$` 标签栏文件拖放事件 |
| `tabby-core/src/api/index.ts`、`tabby-core/src/api/selector.ts`、`tabby-core/src/api/serialBlacklist.ts`、`tabby-core/src/services/selector.service.ts`、`tabby-core/src/services/profiles.service.ts`、`tabby-core/src/commands.ts`、`tabby-core/src/components/selectorModal.component.ts`、`tabby-core/src/components/selectorModal.component.pug`、`tabby-core/src/components/selectorModal.component.scss`、`tabby-core/src/components/profileTree.component.ts` | 在快速连接及过滤结果中保留同一适配器的驱动顺序（兼容 `cu.` 与 `tty.`）；选择器支持可选原地刷新按钮与 `⌘R`/`F5` 快捷键，保留搜索词与选中项、刷新失败保留原列表并展示重试提示、聚焦按钮按 Enter 保留原生按钮激活；新增共享零 DOM `serialBlacklist.ts` 统一串口黑名单 `devcu`/`devtty` 别名判定与双删逻辑，修复 `Recent` 串口启动合入最新设备记忆并保留旧 `/dev/tty.*` 原始连接目标交由主进程回退 |
| `tabby-core/src/configDefaults.yaml` | 关闭默认统计与自动更新 |
| `tabby-core/src/components/appRoot.component.ts`、`tabby-core/src/components/appRoot.component.pug`、`tabby-core/src/components/appRoot.component.scss` | 移除更新定时检查和工具栏更新入口；为 `.tab-bar` 增加外部文件夹拖放高亮反馈与路径派发（不干扰标签拖拽排序和正文区路径粘贴） |
| `tabby-settings/src/components/settingsTab.component.ts`、`tabby-settings/src/components/settingsTab.component.pug`、`tabby-settings/src/components/profilesSettingsTab.component.ts` | 移除设置中的更新入口及对应状态，应用标题改为 Coport；展示 Coport Finder 快速操作说明，订阅 `shellIntegrationChanged$` 多窗同步开关状态，装卸失败后重读磁盘真实状态并弹窗报错；Profile 设置页隐藏/取消隐藏复用 `ProfilesService` 串口黑名单别名同步移除历史 `devtty` ID |
| `tabby-serial/package.json`、`tabby-serial/tsconfig.json`、`tabby-serial/tsconfig.typings.json`、`tabby-serial/src/api.ts`、`tabby-serial/src/serialFileBackend.ts`、`tabby-serial/src/components/serialTab.component.ts`、`tabby-serial/src/components/serialTab.component.pug`、`tabby-serial/src/components/serialTab.component.scss`、`tabby-serial/src/index.ts`、`tabby-serial/src/config.ts`、`tabby-serial/test/serialFileBackend.test.ts` | 串口标签经主进程 IPC 打开、写入、挂回和断开（带 `viewId` 在途取消、结构化错误与冲突替换），重复打开聚焦原视图，掉线自动重连保留滚屏历史、按键立即重试不入队，冲突时就地提供接回/替换操作栏，工具栏全状态支持刷新切口/改波特率并适配窄分屏；重连保留调用方明确选择的稳定设备别名；`SerialModule` 按宿主平台的 Alt 键名接入 `Alt-K` 专用串口选择器；声明 `preferRightSplitForExternalShell = true` 支持智能右侧分屏；接入共享 `sftp-panel`、`SerialFileBackend`、工具栏 `Files` 入口、租约占用提示、> 5 MB 预确认估算与 L0 单测；排除 `test/` 于 TS/typings 编译之外 |
| `tabby-serial/src/services/serial.service.ts`、`tabby-serial/src/services/serialPorts.ts`、`tabby-serial/src/profiles.ts` | 非 Web 平台改走主进程 `list-ports`/`get-prefs` IPC，统一 `/dev/cu.*` 规范路径、WCH 优先排序、苹果驱动提示与后台 MCP 会话合并，分离标签参数与已保存的 Profile，按设备记住参数消除重复波特率弹窗并提供 `Alt-K` 实时可刷新串口选择器 |
| `tabby-serial/src/utils/serialReconnect.ts`、`tabby-serial/test/serialReconnect.test.ts` | 串口自动重连零 DOM 状态控制器（500/1000 ms 单并发调度、暂停/恢复、冲突与 `dispose` 清理）及 L0 单元测试 |
| `tabby-terminal/src/frontends/frontend.ts`、`tabby-terminal/src/frontends/xtermFrontend.ts` | 仅对共享串口丢弃自动上报，渲染器在 xterm 完成写入后确认输出，按主进程输出顺序应用尺寸 |
| `tabby-terminal/src/api/connectableTerminalTab.component.ts`、`tabby-ssh/src/components/sshTab.component.ts`、`tabby-ssh/src/components/sshTab.component.pug` | 允许可连接的标签选择不保存恢复令牌，保留 SSH 恢复行为；向文件面板透传按 `authUsername@host:port` 隔离的状态作用域并在无历史时透传检测到的 CWD |
| `scripts/vars.mjs` | 注册内置 `tabby-adb` 包，沿用上游插件构建、依赖安装和打包入口 |
| `tabby-core/src/api/profileProvider.ts`、`tabby-core/src/api/platform.ts` | 设备选择取消时返回空标签参数。ADB/SSH 分阶段下载与上传在远端提交前保持处理中并在不可逆提交期锁定取消语义，为下载接口增加打开前/提交前会话有效性守卫、可选目标权限保留标志与 `number \| undefined` 权限语义，排队中的 `FileUpload`（含 0 字节文件）在 `close()` 提交前保持未完成，拖拽扫描推迟注册传输并在中途失败或拒绝接收时取消已创建传输；公开可选的拖放路径提取方法 |
| `tabby-ssh/src/components/sftpPanel.component.ts`、`tabby-ssh/src/components/sftpPanel.component.pug`、`tabby-ssh/src/components/sftpPanel.component.scss`、`tabby-ssh/src/components/sftpDeleteModal.component.ts`、`tabby-ssh/src/session/ssh.ts`、`tabby-ssh/src/session/sftp.ts`、`tabby-ssh/src/session/sftpUpload.ts`、`tabby-ssh/src/index.ts`、`tabby-ssh/src/sftpContextMenu.ts`、`tabby-ssh/src/api/fileBackend.ts` | 文件面板、目录处理与删除复用 `FileBackend`，保留原 SSH/SFTP 会话和标签入口；监听 SFTP 通道关闭失效缓存并支持重试重建；SSH `resolvePath` 优先通过父目录 `readdir` 不跟随符号链接确认目录类型，仅在父目录返回权限拒绝（`0111` 仅搜索目录）时降级 `stat` + 二次 `readlink` 夹逼复核；SSH 上传在 `handle.close()` 后复核取消态并在不可逆提交前锁定取消；SSH 下载启用原子落盘、已有目标原权限严格保留与显式 `0000`/`undefined` 权限区分，目录上传跳过已提前取消的单个排队文件；增强状态保值、无硬编码上限与规范路径复读父目录回退、重试、收藏/历史、直接敲字模糊过滤与键盘钻取；新增 `SERIAL_FILE_PANEL_SCOPE`（`serial:shared`）与 `FileBackend.{closedMessage,sequentialFolderDownload,confirmLargeTransfer}` 可选扩展支持串口单车道顺序传输与 > 5 MB 预确认 |
| `tabby-ssh/src/utils/filePanelState.ts`、`tabby-ssh/src/utils/filePanelFilter.ts`、`tabby-ssh/src/utils/filePanelFallback.ts`、`tabby-ssh/test/filePanelNavigation.test.ts` | 文件面板状态保值、模糊过滤与逐级回退的零 DOM 纯逻辑模块与 L0 单测 |
| `tabby-electron/src/services/shellIntegration.service.ts`、`tabby-electron/src/utils/coportWorkflows.ts`、`scripts/coport/install-macos.mjs` | 依据实际安装路径生成、刷新并卸载两项 Finder 快速操作，安装脚本支持跳过。隔离实例仅管理自己的快速操作。按两项工作流的完整性判断状态，每次装卸尝试后刷新多窗口状态 |
| `tabby-local/src/buttonProvider.ts`、`tabby-local/src/cli.ts`、`tabby-local/src/config.ts`、`tabby-local/src/hotkeys.ts`、`tabby-local/src/index.ts`、`tabby-local/src/services/terminal.service.ts`、`tabby-local/src/settings.ts`、`tabby-local/src/components/shellSettingsTab.component.ts`、`tabby-local/src/components/shellSettingsTab.component.pug`、`tabby-local/tsconfig.json`、`tabby-local/tsconfig.typings.json` | 接入统一本地目录打开编排、独立本地 shell profile 解析、CLI 多目录与 `--` 尾随参数兼容及分屏标志、`⌘-O` 目录速开快捷键与工具栏按钮、标签栏文件拖放监听，以及全平台可见的 Shell 默认目录打开策略设置；排除 `test/` 于 typings 编译之外 |
| `tabby-local/src/utils/localDirectoryQuickOpen.ts`、`tabby-local/src/services/localDirectoryOpen.service.ts`、`tabby-local/src/components/directoryQuickOpenModal.component.ts`、`tabby-local/src/components/directoryQuickOpenModal.component.pug`、`tabby-local/src/components/directoryQuickOpenModal.component.scss`、`tabby-local/src/icons/folder-terminal.svg`、`tabby-local/test/localDirectoryQuickOpen.test.ts` | 新增本地目录速开零 DOM 纯逻辑与状态客户端、智能分屏统一打开服务、速开模态框 UI/图标及阶段 2 L0 单测 |
| `scripts/coport/sim/local-folder-shell.test.mjs` | 路径、窗口重投递、Downloads 扫描、CLI、Finder 快速操作及部分安装状态的 L0 验证。跨平台解析 XML，macOS 同时校验原生 `plutil` |
| `scripts/coport/sim/local_folder_shell.mjs`、`scripts/coport/sim/renderer.mjs` | 在隔离的 macOS 打包应用中验证目录速开、Finder/CLI 投递、串口保活、拖放与 Shell 集成，共用 DevTools 命令以投递带有真实夹具路径的文件 |
| `docs/specs/local-folder-shell.md`、`docs/delivery/local-folder-shell.md`、`docs/coport/upstream-changes.md` | 目录速开方案、阶段验收记录和上游改动清单 |
| `tabby-electron/src/sftpContextMenu.ts` | 将依赖 SSH chmod 和断开事件的本地编辑限制在 SFTP 后端 |
| `tabby-electron/src/services/platform.service.ts` | ADB/SSH 原子下载先写同目录临时文件并在校验会话守卫后按权限规则（SSH 覆盖严格保留目标原权限，新建区分显式 `0000` 与 `undefined` 默认 `0666 & ~umask`；ADB 保持既有覆盖规则）`chmod` 后进入不可取消提交态原子 `rename` 替换目标（取消/失败仅删临时文件，保留 ADB 关窗清理路径）；目录/多文件上传扫描中途失败时自动取消并关闭已打开文件句柄与 powerSaveBlocker 且不残留全局传输；使用 Electron 的 `webUtils.getPathForFile` 提取拖放路径 |
| `tabby-core/src/directives/dropZone.directive.ts` | 在 Finder 文件扫描前捕获目标上下文（兼容路径字符串与会话快照），实现 `OnDestroy` 并在销毁或无监听者时递归取消扫描完成的拖拽上传且不发射事件，保留既有 transfer 事件 |
| `scripts/build-macos.mjs` | 创建 DMG 和 ZIP 前强制执行 ad-hoc 签名和校验。停止 Team ID 与 notarization 配置，支持通过 COPORT_BUILD_OUTPUT 和 COPORT_ELECTRON_DIST 指定隔离构建路径与缓存 Electron |
| `app/lib/coport/*`、`extras/coport-mcp/*`、`scripts/coport/*`、`tabby-adb/*` | fork 新增的串口、MCP、ADB、文件面板状态协调器代码与自动验收 |
| `AGENTS.md`、`CLAUDE.md` | Coport 仓库构建、工作树依赖、测试与实机串口协作指引 |
| `docs/coport/*`、`docs/delivery/coport-fork-*`、`docs/delivery/file-panel-navigation.md`、`docs/delivery/serial-file-browser-*`、`docs/delivery/serial-ux-reliability.md`、`docs/plans/coport-fork.md`、`docs/plans/serial-file-browser.md`、`docs/plans/serial-ux-reliability.md`、`docs/specs/coport-fork.md`、`docs/specs/file-panel-navigation.md`、`docs/specs/serial-file-browser.md`、`docs/specs/serial-ux-reliability.md` | fork 新增的规格、计划、交付证据和进度记录 |

## 同步上游

1. 从目标上游稳定 tag 建立同步基线，在 `sync/<tag>` 分支合入它并按表处理冲突。
2. 运行 `node scripts/coport/check-upstream-diff.mjs <tag>`。表格首列是执行清单，使用从仓库根目录开始的路径。带星号的前缀只允许新增文件，已有上游路径需要逐项登记。
3. 完成签名、P1 历史一致性和隔离全量测试，把差异检查与测试证据放进同步 PR。本版汇总 PR 的 CI 尚未接入差异检查和 Coport 隔离 sim，由同步或交付时执行。
