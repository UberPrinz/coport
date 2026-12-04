# 串口可靠性交付记录

## M1 主进程与原生层

分支为 `feat/serial-ux-reliability`，起点为 `a769282af7dbc82995fb7a92fb64409de0f79b29`，M1 被测实现提交为 `5c840b52f27079d14b3144b1c29cee9a43296ca9`。

- macOS 异步打开先取得独占锁，再修改 termios。打开和在线改速共用标准档与自定义速率处理。在线改速检查应用及内核发送队列，并保留待读数据。
- 主进程通过 DarwinPortBinding 管理 fd，优先解析和列出 callout 节点，合并扫描结果与 USB 元数据。UI 和 MCP 按持有者释放，替换请求在同设备队列内核验 generation 与 configRevision。
- IPC 支持设备扫描、活跃会话、参数记忆、在途取消及在线改速回执。UI 成功打开和改速后将设置写入同目录临时文件并原子替换，权限 0600，最多保留 100 个设备。
- MCP 改绑成功、连接关闭及异步打开迟到时回收引用。保留既有响应字段及设备缺失、权限、容量错误的 wire 映射。

### M1 定向验证

环境为 macOS arm64、Node v26.4.0、Yarn Classic 1.22.22。本机通过已缓存的 Yarn 可执行文件运行仓库 lint。

| 命令 | 退出码 | 证据 |
|---|---:|---|
| `node scripts/coport/sim/build-fixtures.mjs` | 0 | clang 编译生产与速率探针 Node-API 模块，无编译警告。TypeScript 主进程夹具编译通过 |
| `node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 23/23 通过，0 跳过，1028 ms。Darwin 私有 PTY、并发枚举、UI/MCP 生命周期、版本锁、IPC 取消、原子写与 LRU、MCP 错误契约及外部 UID 拒绝 |
| `./node_modules/.bin/webpack --config app/webpack.config.main.mjs` | 0 | webpack 5.110.3 成功，3893 ms |
| `yarn run lint` | 0 | 仓库 ESLint 通过，19.77 s |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 上游基线 54869e10，167 个登记路径 |

PTY 验证了持锁失败前后的完整 termios 相同、57600 生效、改速保留待读输入，以及 TIOCOUTQ 非空返回 EBUSY。真实 PTY 对 IOSSIOSPEED 返回 ENOTTY，同一源码的夹具版在 ioctl 边界验证 12345、460800、921600、1500000 与 4294967295 的完整 speed_t 实参。

### 交接

M2 可接入定版 IPC 并实现前端重连。M3 跑完整 wire 套件前，需要按新的引用生命周期准备存活连接。现有 wire_test.py 的两处夹具依赖旧的零引用保活行为：第 176 行期望再次打开无人持有的第二设备时 reused 为真，第 423 行用单个连接连续改绑来占满 16 个名额。应分别为被复用设备及容量测试的每个设备保留持有者，再验证原响应断言。打包、整套 wire 回归、独立审查及 FTDI/CH340 实机验收按计划留给后续阶段。

## M2 前端交互与重连控制

分支为 `feat/serial-ux-reliability`，起点为 `042324cecd2ec39bed5ef24eb6673f8c00d09a59`，M2 被测实现提交为 `4cd2c5b5083ee66db869f5a14be5e2a29a1467a4`。

- 新增零 DOM 自动重连控制器 `tabby-serial/src/utils/serialReconnect.ts`（`device_not_found`/`device_lost` 500 ms、`port_busy` 1000 ms、`config_conflict` 停留冲突态、其余错误落入 `disconnected`），具备单并发单调调度、暂停/恢复、按键或按钮立即重试（`paused` 态失败仍回 `paused`）、切口/改速重置与 `dispose()` 彻底清理，并在 `tabby-serial/tsconfig*.json` 排除 `test/`。
- `SerialService` 非 Web 平台改走主进程 `coport-serial:list-ports` 与 `coport-serial:get-prefs` IPC（保留 WebSerial 路径）；`serialPorts.ts` 统一 `/dev/cu.*` 规范路径、WCH 优先与苹果驱动标注，合并展示后台 MCP 活跃会话（`后台运行中 · AI 占用 · <baudrate>`）且不重复，并提供 `serialProfileIdForPort` 与 `serialBlacklistAliases` 双向别名映射。
- `ProfilesService` 统一 `isProfileBlacklisted` / `blacklistProfile` / `unblacklistProfile`（`⌘E`、`ProfileTreeComponent`、`ProfilesSettingsTabComponent`、`Alt-K` 共用；取消隐藏双删 `devcu`/`devtty`，新隐藏写规范 `devcu`），修复 `showProfileSelector` 与 `CoreCommandProvider`（StartPage）中 `Recent` 串口被内置 `baudrate: null` 抹掉的问题并兼容 `cu.`/`tty.` 排序；`SelectorService.show` 新增兼容旧签名的可选 `onRefresh`，`SelectorModalComponent` 增加顶部刷新按钮与 `⌘R`/`F5`（并发合用、保留搜索词与选中项、关闭后忽略迟到结果）。
- `SerialProfilesService` 在打开内置或未设波特率串口时优先沿用主进程活动会话，其次沿用设备参数记忆，仅对新设备弹波特率框；`SerialModule` 监听 `hotkey === 'serial'`（`Alt-K`）唤起专用可刷新串口选择器。
- `SerialSession` 为每次连接生成唯一 `viewId` 并在 `destroy()` 携带 `detach` 取消在途 `ensure`，保留结构化 `SerialIpcError`（含 `active`/`conflict`）、支持 `replace` 令牌、透传结束原因并适配 `update-baudrate` 新回执（`persisted === false` 非阻塞提示）；`SerialTabComponent` 接入自动重连、拦截等待/暂停/断开态按键立即重试不入队、热插拔新会话重连不发 `\x1bc` 保留滚屏历史、冲突时不销毁标签提供就地「按当前参数接回」与「断开旧会话并用新参数重连」操作条，工具栏全状态支持切口与改速并做 ≥360 px 窄分屏路径截断适配，同时保留 `.text-success`、`strong` 波特率、`Disconnect` 精确文本与 `behaviorOnSessionEnd === 'close'` 行为。

### M2 定向验证

环境为 macOS arm64、Node v26.4.0、Yarn Classic 1.22.22（通过本机已缓存 Yarn 可执行文件执行 `build:typings`/`lint`/`build`）。

| 命令 | 退出码 | 证据 |
|---|---:|---|
| `node --experimental-strip-types --test tabby-serial/test/serialReconnect.test.ts` | 0 | 7/7 通过，0 跳过，107.7 ms。覆盖 500/1000 ms 节奏、单并发单调调度、≥30 s（35 s / 71 次探测）无定时器泄漏、暂停/恢复/手动重试、冲突不自动重试与 `replace` 透传、致命错误落入 `disconnected`、掉线重连与切口重置及 `dispose()` 阻断迟到结果 |
| `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs` | 0 | 5/5 通过，0 跳过，81.4 ms。覆盖 `/dev/tty.*` → `/dev/cu.*` 统一去重、WCH 优先与苹果驱动标注、后台 MCP 会话融合与补条、`devtty` ↔ `devcu` 黑名单别名匹配及取消隐藏双删 |
| `yarn run build:typings` | 0 | 全部 15 个内置模块 TypeScript 类型声明生成通过，15.72 s |
| `yarn run lint` | 0 | 仓库 ESLint 通过（0 error / 0 warning），18.68 s |
| `yarn run build` | 0 | 原生扩展、`build:typings` 与全模块 webpack（含 `tabby-core`、`tabby-settings`、`tabby-serial`、`tabby-web`、`app`）构建通过，44.23 s |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 上游基线 `54869e10`，179 个登记路径全部匹配 |

### M2 交接

前端交互、重连控制器、选择器原地刷新与 `Alt-K` 均已就绪并编译通过；按中间里程碑规则跳过内部代码审查与完整 macOS 打包。下一阶段交接 M3（Codex）更新并扩展跨端仿真脚本（`smoke.mjs`、`coport_serial.py`、`serial-core.cjs`、`wire_test.py` 持有者适配），完成全量 L0–L3（含签名打包、窄分屏工具栏/冲突 UI/自动重连/Alt-K 仿真与既有回归）及统一代码审查前置收尾。

## M3 跨端仿真与全量 L0–L3 验证

功能分支 `feat/serial-ux-reliability`，本阶段从 `94ec18092180433ba05b2cfbdee0726615e43915` 开始。以下命令在实现提交 `ced5b76bbd701a3cfa9cffc67fe398c7a8977996` 上运行。被测签名包为 `dist/coport-serial-ux/mac-arm64/Coport.app`。环境为 macOS 27.0.1 arm64、Node 26.4.0、Yarn 1.22.22、Electron 43.7.0。打包仿真使用隔离的 userData 与 MCP socket，串口收发使用私有 PTY。21 项清单命令与 2 项补充回归全部退出 0。

**本次实测修复。** macOS 热键识别器生成 `⌥-K`，串口快捷键使用平台提供的修饰键名。切口或接回冲突会话时，嵌套 ConfigProxy 会写回已保存的 Profile，标签现使用独立的参数对象。串口会话曾把用户选择的软链接改写为首次连接的 PTY 路径，导致换设备后重试旧节点。标签现保留重试目标，主进程仍按设备身份及规范路径仲裁。MCP 容量夹具为 16 台设备各保留一个连接，几何夹具为需要后台保活的阶段显式持有 MCP 绑定。

```sh
export ELECTRON_BIN="$PWD/dist/coport-m0/electron/Electron.app/Contents/MacOS/Electron"
export BUNDLE="$PWD/dist/coport-serial-ux/mac-arm64/Coport.app"
```

| 命令 | 退出码 | 耗时（秒） | 核对结果 |
|---|---:|---:|---|
| `node scripts/coport/sim/build-fixtures.mjs` | 0 | 1.8 | 编译原生 addon、IOSSIOSPEED 实参探针、主进程 TS 与 Dock 重开夹具。 |
| `node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 2.68 | 23 项通过。外部 UID 拒绝、持锁前后 termios、版本过期替换、UI 取消与 MCP 引用、速率实参、16 台上限。 |
| `node --experimental-strip-types --test tabby-serial/test/serialReconnect.test.ts scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 0.81 | 34 项通过。控制器 35 s、单并发、500/1000 ms、端口归一/黑名单、目录与 shell 回归。 |
| `yarn run test:ssh-term` | 0 | 0.76 | 47 项通过，覆盖 SSH 与文件面板回归。 |
| `yarn run test:unit` | 0 | 0.79 | 11 项通过，覆盖 BaseSession 销毁与输出缓冲、WebGL 前端及 Electron 回归。 |
| `yarn run lint` | 0 | 17.51 | ESLint 检查仓库 TS 源码。 |
| `yarn run build` | 0 | 39.38 | 原生扩展、typings 和各模块 webpack 构建成功。日志含 Sass、webpack 依赖及未使用 TS 文件告警。 |
| `node scripts/prepackage-plugins.mjs` | 0 | 3.15 | 内置插件预打包成功。 |
| `COPORT_ELECTRON_DIST="$PWD/dist/coport-m0/electron" COPORT_BUILD_OUTPUT=dist/coport-serial-ux node scripts/build-macos.mjs` | 0 | 37.72 | 使用 macOS arm64 本地 Electron 43.7.0，生成 ad-hoc 签名应用、DMG 与 ZIP。 |
| `codesign --verify --deep --strict dist/coport-serial-ux/mac-arm64/Coport.app && codesign --verify --strict dist/coport-serial-ux/mac-arm64/Coport.app/Contents/MacOS/coport-mcp` | 0 | 0.24 | 应用 deep/strict 和内置 coport-mcp strict 两项验证均成功。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$ELECTRON_BIN" --extended` | 0 | 2.74 | UI 先开、AI 先开与并发别名打开均共享一代。每轮 fd 1→0，在线 57600。开机噪声后的半行互斥与终端回报字节一致。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --lifecycle` | 0 | 16.3 | MCP 关窗保活、后台收发、重开同一代恢复快照、在线 57600、显式断开及退出零 fd。登录脚本仅执行一次。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --geometry` | 0 | 11.8 | 有 MCP 时无窗保持 1 个应用 fd 并恢复 120/80 列栅格。无 MCP 关标签、关窗后系统 lsof 均为 0，外部进程立即独占并双向收发。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --hex-monitor` | 0 | 9.75 | 十六进制模式保持原始快照字节，终端自动应答 0 字节。后台同代挂回，断开无 fd。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --split-attach` | 0 | 14.59 | 分帧 UTF-8/CSI、颜色与光标重放、快照/实时帧序、挂接超时重试、取消、掉线关闭标签通过。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --serial-ux` | 0 | 52.16 | 用户路径明细见下表。上线、解锁、拔插后的双向收发分别耗时 333、1053、567 ms。 |
| `python3 -B scripts/coport/sim/wire_test.py "$BUNDLE"` | 0 | 12.84 | MCP 工具响应与 Swift 契约一致。别名 1 fd，孤立半行 1.66 ms 拒写。40 次受压回报、16 台持有、第 17 台 queue_full、满额跨绑定复用通过。 |
| `python3 -B scripts/coport/sim/coport_history.py "$BUNDLE"` | 0 | 6.58 | 历史末行索引 20000，清屏后游标连续，长轮询唤醒。长行 16383 字节，私有原始输出未落盘。 |
| `python3 -B scripts/coport/sim/shim_autostart.py "$BUNDLE"` | 0 | 0.56 | 隔离冷启动 436.59 ms。socket 可用，renderer target 为 0，兼容旧 --tabby 标志。 |
| `scripts/coport/sim/serial_exec.sh "$BUNDLE"` | 0 | 55.3 | 200 次命令样本，239 项检查。回显、退出状态、噪声、限额与仲裁通过。 |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.08 | Coport upstream diff passed against 54869e10 (182 registered paths) |
| `python3 -B scripts/coport/sim/coport_serial.py "$ELECTRON_BIN" --timeout` | 0 | 15.71 | 延迟物理打开被回收，实测 15004.2 ms 超时，主进程 fd 为 0。 |
| `python3 -B scripts/coport/sim/coport_serial.py "$ELECTRON_BIN" --open-noise` | 0 | 0.69 | 真实 PTY 开机噪声后自动应答、输入仲裁与半行互斥字节精确匹配。 |

### 打包应用用户路径

| 需求 | 观测与断言 |
|---|---|
| S2 | 无 MCP 时分别关闭标签与窗口。系统 `lsof` 为 0，Python 进程立即执行非阻塞独占锁并与同一 PTY 双向传输。两个 MCP 绑定依次关闭，引用从 2 降到 1 时仍有 1 个 fd，最后断开后归零。关窗后台保留历史、同代挂回和断开后只读历史分见 lifecycle、geometry、hex-monitor。 |
| S3 | MCP 持 115200，请求 921600 的标签保留，冲突条显示 115200 与一个 AI/MCP 绑定。接回保留 generation。替换在 230400 与 921600 两档生成新 generation，过渡采样均 ≤1 fd，关标签后归零。230400 使用原打包驱动。Darwin PTY 对 921600 的 IOSSIOSPEED 返回 ENOTTY，此用例仅对本次私有 PTY 的该档打开使用同源码 ioctl 夹具，核验 speed_t 实参。真实线速留给 G3。 |
| S4/S5 | 外部持锁时 4 次尝试，间隔 1004–1008 ms。保留外部设置的完整 termios。离线稳态 61 次尝试，跨度 30.37 s，间隔 502–510 ms，无重叠。周期采样私有 PTY fd 为 0。等待时回车立即触发一次探测且设备收 0 字节，暂停期间计数不变。关闭标签后计数和 fd 稳定。 |
| 热插拔 | 关闭实际 PTY master，同一软链接指向第二个私有 PTY 后重新接通。原 xterm 缓冲仍含掉线前标记，重连期间没有新的 RIS 清屏。新旧设备均以真实收发确认。 |
| S6 | 连接和在线改速后逐项读取 userData 下的 `coport-serial-settings.json`，检查版本、时间、速率和线路参数。内置选择和在线 Recent 沿用 19200，无需选择波特率。拔除后从 Recent 打开直接进入等待。 |
| S7 | 360 px 窗口下在 Connected / Waiting / Disconnected 三态逐个检查端口、速率及相应动作按钮边界和可用宽度。各态均实际切口、改速。Alt-K 唤起专用列表并显示后台会话。共 11 次原地刷新耗时 4–84 ms，保留搜索词和原输入框。PTY 由测试在真实扫描结果中补入以供 UI 选择。 |

全部自动化门禁通过，交回编排方发起唯一一次统一独立审查。G3 的 FTDI/CH340 实机热插拔、高波特率收发和 WindTerm 交替占用仍待验收。本阶段无推送或 MR。

## R1 审查修复与复测证据

分支 `feat/serial-ux-reliability`，被测提交 `f272b25418da1554d93f0efd9600fb247a1cbd01`。该提交包含主进程与状态图修复 `48aea665`、前端修复 `3da1091d` 和本批仿真断言。以下 20 组命令在该提交上顺序执行，耗时为墙钟秒数。签名包为 `dist/coport-serial-ux/mac-arm64/Coport.app`（arm64，ad-hoc，CDHash `5cb799a07bd68be8be60c915ac55f6243c451e17`）。

```sh
export ELECTRON_BIN="$PWD/dist/coport-m0/electron/Electron.app/Contents/MacOS/Electron"
export BUNDLE="$PWD/dist/coport-serial-ux/mac-arm64/Coport.app"
```

| # | 命令 | 退出码 | 耗时（s） | 验证结果 |
|---|---|---:|---:|---|
| 1 | `node scripts/coport/sim/build-fixtures.mjs` | 0 | 2.1 | 构建主进程 JS、原生 PTY/速率夹具与 MCP 测试程序。 |
| 2 | `node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 1.28 | 25/25，通过物理写门控、慢扫描复用、PTY 锁、引用计数、MCP 对端身份等断言。 |
| 3 | `node --experimental-strip-types --test tabby-serial/test/serialReconnect.test.ts scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 0.79 | 36/36，通过重连控制器、共享黑名单与串口配置、目录速开回归。 |
| 4 | `yarn run test:ssh-term && yarn run test:unit` | 0 | 1.38 | SSH 等回归 47/47，单元回归 11/11。 |
| 5 | `yarn run lint` | 0 | 16.91 | 仓库 TypeScript ESLint 通过。 |
| 6 | `yarn run build` | 0 | 38.74 | 原生扩展、类型声明与各模块 webpack 构建成功，构建输出含既有警告。 |
| 7 | `node scripts/prepackage-plugins.mjs` | 0 | 3.21 | 内置插件预打包成功。 |
| 8 | `COPORT_ELECTRON_DIST="$PWD/dist/coport-m0/electron" COPORT_BUILD_OUTPUT=dist/coport-serial-ux node scripts/build-macos.mjs` | 0 | 38.11 | 使用本机缓存的 Electron 生成 arm64 Coport.app、DMG 与 ZIP。 |
| 9 | `codesign --verify --deep --strict "$BUNDLE" && codesign --verify --strict "$BUNDLE/Contents/MacOS/coport-mcp"` | 0 | 0.19 | 应用 deep/strict 与内置 coport-mcp strict 验签均成功。 |
| 10 | `python3 -B scripts/coport/sim/coport_serial.py "$ELECTRON_BIN" --extended` | 0 | 2.72 | UI、MCP、并发别名打开、改速与输入仲裁均通过。 |
| 11 | `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --lifecycle` | 0 | 15.86 | MCP 保活、关窗后台读写、同代挂回、登录脚本仅一次和最终释放通过。 |
| 12 | `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --geometry` | 0 | 11.78 | 关窗或关标签后零持有，外部进程立即独占并收发；有 MCP 时关窗保持会话与栅格。 |
| 13 | `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --hex-monitor` | 0 | 9.79 | 十六进制监视显示与 MCP 原始字节一致，断开后历史可读。 |
| 14 | `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --split-attach` | 0 | 14.49 | 分帧快照、实时帧、挂接超时重试、取消与掉线处理通过。 |
| 15 | `python3 -B scripts/coport/sim/coport_serial.py "$BUNDLE" --serial-ux` | 0 | 58.3 | 上线、解锁和二次拔插恢复双向收发分别为 336、1059、564 ms。按钮刷新 4–86 ms。快捷键刷新后原第 8 项移至首项且被正确挂接。 |
| 16 | `python3 -B scripts/coport/sim/wire_test.py "$BUNDLE"` | 0 | 12.98 | 逐工具响应、错误码、16 台设备持有、第 17 台容量错误、满额复用与仲裁通过。 |
| 17 | `python3 -B scripts/coport/sim/coport_history.py "$BUNDLE"` | 0 | 6.58 | 输出历史、长行、清屏、长轮询与原始数据隐私断言通过。 |
| 18 | `python3 -B scripts/coport/sim/shim_autostart.py "$BUNDLE"` | 0 | 0.58 | 无 UI 的 MCP 冷启动、socket 就绪与兼容 CLI 参数通过。 |
| 19 | `scripts/coport/sim/serial_exec.sh "$BUNDLE"` | 0 | 55.73 | 串口命令、退出状态、并发仲裁与压力样本通过。 |
| 20 | `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.1 | Coport upstream diff passed against 54869e10 (184 registered paths)。 |

离线稳态观测 61 次，跨度 30.381 s，相邻探测 502–511 ms，无重叠。关闭标签后探测计数保持不变，私有 PTY 的应用 fd 为 0。逐项原始日志、命令结果和被测 SHA 已保存在本地构建目录 `dist/coport-serial-ux/r1-validation.zip`。

### R1 的 13 项修复与关闭证据

| 审查项 | 本轮验证 |
|---|---|
| P0 暂停态遇冲突 | 方案图已明确冲突优先级。离线标签暂停后，MCP 以 57600 打开设备，请求标签仍为 115200。分别用立即重试按钮与终端 Enter 触发，均看到活动速率和可见的接回、替换按钮。 |
| P1 #1 挂接期间拔线 | 在真实 ensure 返回 generation 后挂起 attach。关闭对应私有 PTY master，核对该代结束事件为 `device_lost`，释放挂接门控后出现 500 ms 等待。软链接上线后换代，终端与新 PTY 双向传输 `attachRecovered`。 |
| P1 #2 主动断开后再拔线 | 点击 Disconnect，确认出现连接按钮，聚焦终端后按 Enter，取得新 generation。给旧 PTY 写入并回显 `scrollback` 后关闭 master，切换到新 PTY，自动恢复收发 `replugged`，旧滚屏仍在，RIS 清屏计数不变。 |
| P2 #1 自定义速率 | 已连接工具栏输入 12345，回车后测试应答确认提示。回执保持 generation，configRevision 增 1，persisted 为 true，活动速率为 12345。Darwin PTY 不支持 IOSSIOSPEED，此路径在私有 PTY 的原生 ioctl 边界核对 speed_t 为 12345。 |
| P2 #2 已保存配置与 Recent | 直接打开已保存的 115200 配置，工具栏改为 57600。关闭后从 Recent 重开为 57600，再从配置列表直接打开为显式的 115200。三次均核对活动会话。 |
| P2 #3 旧 tty 目标 | 用真实配置入口打开本次隔离实例专属的缺失 /dev/tty.*。实际 ensure IPC 的 config.port 保留完整 tty 路径，返回 device_not_found。主进程路径选择另由 Darwin identification 单测覆盖。 |
| P2 #4 改速时物理写互斥 | 主进程受控测试挂起原生改速，覆盖人工、MCP 和紧急写入，检查可重试 busy 与底层零写出，检查改速成功及失败后恢复。 |
| P2 #5 仅流控冲突 | MCP 与 UI 均为 115200 8N1。逐项核对其他线路参数相同，仅 rtscts 不同；请求标签的冲突条显示 115200、8N1 与 RTS/CTS。 |
| P2 #6 刷新失败 | 真实选择器打开后令一次 list-ports 返回超时。原列表全文、后台运行中条目和当前高亮保留，界面显示错误细节；再次刷新成功清除提示。 |
| P2 #7 旧黑名单 | 单测直接调用设置页与选择器所用的共享生产逻辑，验证旧 devtty ID 隐藏、取消隐藏同时清除两个 ID、新操作写入规范 devcu ID。 |
| P2 #8 键盘刷新与选中设备 | 用方向键高亮非首项，再令 MCP 持有该 PTY，使其变为后台列表首项。分别通过 ⌘R 和 F5 触发真实扫描，在 1 s 内完成，条目集合不变，高亮仍为同一设备。搜索框 Enter 后核对挂接路径、原 generation 和 UI 引用。 |
| P2 #9 超时后扫描复用 | 主进程定向测试让首个调用超时，第二次刷新仍共享同一底层扫描。扫描计数保持 1，待底层 settle 后新调用才使计数增至 2。 |
| P2 #10 刷新按钮键盘激活 | Tab 将焦点从搜索框移至刷新按钮。Enter 后扫描增加、弹窗仍在且串口标签数为 0；再次聚焦搜索框后 Enter 才挂接高亮设备。 |

S7 的 Paused 态额外使用真实左右分屏。在串口旁通过目录打开命令建立本地终端，720 px 内容区内串口工具栏宽 360 px。端口、速率、恢复和立即重试按钮的矩形均在各自按钮组及工具栏边界内。通过该工具栏切换至 38400，再从暂停态选择第二个在线 PTY 并确认已连接。

本轮全部自动化验证通过。硬件线速及 FTDI/CH340 实机收发仍属 G3；提交与签名包交由编排方进行唯一一轮 R2 增量关闭核验。

## 统一独立审查收敛记录（R1 + R2）

- **R1 首审（Codex `gpt-6.2-astra`，独立干净只读上下文）**：审查范围 `883ed281..2dc8592b`，报告见本地忽略目录 `dist/coport-serial-ux/r1-review-report.md`。检出 P0 1 项、P1 2 项、常规 P2 10 项、边缘 P2 0 项、P3 0 项。经三批串行修复（`48aea665` 主进程/状态图、`3da1091d` 前端 10 项、`f272b254` 打包仿真回归与全量 20 组复测）后进入 R2。
- **R2 增量关闭核验（Codex `gpt-6.2-astra`，独立干净只读上下文）**：审查范围 `2dc8592b..f272b254`（`7eef7025` 仅更新交付记录），报告见本地忽略目录 `dist/coport-serial-ux/r2-review-report.md`。
  - **R1 原场景关闭结果**：13/13 全部关闭（残余 P0 = 0、P1 = 0）。
  - **R2 增量新增 2 项 P2（按 2 轮审查硬刹车规则并入 G3 交用户拍板）**：
    1. `[P2][用户体验]` 从旧 `/dev/tty.*` 保存配置打开当前离线设备时，在等待态工具栏端口按钮标题与文案直接读取原始 `profile.options.port` 显示 `/dev/tty.*`（连上后会被 `canonicalPath` 转为 `/dev/cu.*`），涉及 `tabby-serial/src/components/serialTab.component.pug`。
    2. `[P2][用户体验]` 当用户手写 `config.yaml` 为 `type: serial` 配置指定非 `serial:` 前缀的自定义 ID（如 `id: bench-uart`）时，`tabby-core/src/api/serialBlacklist.ts` 的 `serialBlacklistAliases` 会将其转成 `serial:port-bench-uart`，导致设置页隐藏判定与取消隐藏失效（内置串口 `serial:port-devcu-*` / `serial:port-devtty-*` 及 UI 创建的 `serial:custom:...` 不受影响）。
- **审查结论与下一节点**：R1 + R2 共 2 轮审查已完成，残余 P0 = 0、P1 = 0；停止自动审查循环，将上述 2 项 P2 与 L4 真机体验项一并提交用户进入 **G3 真机验收**（被测提交 `f272b25418da1554d93f0efd9600fb247a1cbd01`，签名包 `dist/coport-serial-ux/mac-arm64/Coport.app`，CDHash `5cb799a07bd68be8be60c915ac55f6243c451e17`）。

## G3 真机验收通过

- **验收环境与候选包**：macOS arm64 真机，加载用户真实 `~/Library/Application Support/Coport` 数据目录运行候选签名包 `dist/coport-serial-ux/mac-arm64/Coport.app`（被测代码提交 `f272b25418da1554d93f0efd9600fb247a1cbd01`，CDHash `5cb799a07bd68be8be60c915ac55f6243c451e17`）。
- **用户结论**：用户在彻底退出旧包并切换至候选签名包后完成 L4 三项真机体验（FTDI/CH340 热插拔自动重连与滚屏保留、无 MCP 关标签释放与 WindTerm 交替打开、按设备记参数不重复弹波特率框与在线切高波特率 / 刷新切口 / 蓝牙黑名单保持），确认「测试通过」，放行 R2 增量残余的 2 项低影响 P2，并明确指示提交 PR、等待 CI 通过后合入 `main`。
- **宿主机核验观测**：
  - 进程确认运行目标候选包 `dist/coport-serial-ux/mac-arm64/Coport.app`（PID `62406`）；
  - 设备参数记忆文件 `~/Library/Application Support/Coport/coport-serial-settings.json` 已原子落盘，权限严格为 `-rw-------`（`0600`，195 字节）；
  - `lsof -p 62406` 确认当前仅持有活跃会话对应的单一 callout 句柄 `/dev/cu.usbserial-A45P861Z`（fd `59u`），无 `/dev/tty.*` 重复或残留泄漏句柄。
