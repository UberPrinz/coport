# Coport macOS 串口可靠性与交互改造方案

交付分级：**L**。基线提交：`883ed281`（分支 `feat/local-folder-shell`）。本方案面向 macOS arm64，覆盖 G1 确认的全部范围（S1–S9）及 G2 裁决的「路线 A（自有原生模块 + 主进程纯引用计数与参数记忆 + 渲染端重连控制）」，为本次约定范围的定版可实施方案。

## 需求与验收

目标：根治 Coport 串口「插拔/复位撞上 `ENOENT` 卡死、关标签后台静默占坑致 `config_conflict` 闪退或与 WindTerm 争抢、`/dev/tty.*` 枚举导致 WCH 优先与苹果驱动提示失效、运行中切高波特率（>230400）报 `EINVAL`、每次重开重复弹窗选波特率、无法随时刷新端口列表」六类核心痛点。

范围：
- macOS 串口列表与展示路径统一 `/dev/cu.*`、兼容历史 `serial:port-devtty-*` 黑名单与旧 `/dev/tty.*` 路径输入、修复 WCH 优先与苹果驱动提示；
- 主进程纯引用计数生命周期（`UI 视图 + MCP 绑定`），取代原 R7 中「无 MCP 绑定关窗仍保活」的旧行为，并支持参数冲突不闪退、就地接回或版本锁替换；
- 自有 Node-API 原生扩展（`app/lib/coport/queuedRead.c`）实现「先 `flock` 再 `termios`」异步打开（不扰动外部占用工具）与基于 `IOSSIOSPEED` 的在线高波特率切换；
- 主进程原子持久化设备参数记忆（`userData/coport-serial-settings.json`），消除内置与 `Recent` 重复弹波特率选择框；
- 渲染端自动等待重连状态机（离线/掉线 500 ms、占用 1000 ms，持续等待可暂停/按键立刻重试，热插拔重连保留滚屏历史）；
- 串口工具栏全状态随时刷新切口/改波特率（窄分屏防挤出）及补全 `Alt-K` 实时可刷新串口选择器。

不做：不新增类似 WindTerm 的常驻侧边栏或独立配置抽屉；不硬塞隐式蓝牙过滤（尊重用户既有 `profileBlacklist`）；不修改 `@serialport/bindings-cpp` 补丁或强制 `node-gyp` 重编；不拆主进程 `generation/epoch` 也不触碰 `@xterm/headless` 私有解析器重置；不改变 MCP 既有六工具的入参、出参和错误码兼容快照；不涉及 Windows/Linux 新系统集成（保持跨平台编译与 WebSerial 路径可编译）。

交付计划：[docs/plans/serial-ux-reliability.md](../plans/serial-ux-reliability.md)（M1 主进程与原生层、M2 前端交互与重连控制、M3 跨端联调与全量收尾）。

| 需求与类型 | 条件与触发行为 | 用户视角可验证的通过标准（SMART） |
|---|---|---|
| S1 macOS `/dev/cu.*` 统一、WCH 优先与旧配置兼容（功能行为） | 在 macOS 上打开 `⌘E` / `Alt-K` / 串口工具栏端口列表；加载已有含 `serial:port-devtty-*` 黑名单的 `config.yaml`；手动输入、从旧 profile 或通过 MCP `open_serial` 传入 `/dev/tty.*` | ① 列表与工具栏统一显示 `/dev/cu.*`，每个驱动节点只出现 1 条（不重复列出 `tty.*`）；② 同适配器同时存在 WCH 与苹果驱动时，WCH 排在前面，苹果节点标注“苹果驱动，高波特率可能失真”；③ 已有 `serial:port-devtty-*` 黑名单继续生效，原隐藏项不重现，且在设置页取消隐藏时一并清理旧 ID；④ 传入 `/dev/tty.*` 时优先直接解析对应 `/dev/cu.*`（即使 `tty.*` 暂缺而 `cu.*` 就绪也能打开） |
| S2 纯引用计数生命周期与 MCP 共享共存（功能行为） | 分别在「无 MCP 绑定」和「有 1 个或多个 MCP 绑定」下关闭串口标签、关闭窗口、断开 MCP 客户端，以及在工具栏点击 `Disconnect` | ① 无 MCP 绑定时，关闭串口标签或关闭窗口后主进程立即释放端口 fd（`lsof` 句柄归零，外部工具如 WindTerm 可立刻打开）；② 有 MCP 绑定时，关闭标签/窗口后会话在后台保活、MCP 读写与历史不中断，串口列表标出“后台运行中 · AI 占用”，点击即可无损挂回同会话并恢复历史；当最后一个 MCP 客户端也断开且无 UI 标签时自动释放 fd；③ 工具栏显式点击 `Disconnect` 时立即断开整条会话释放 fd（已绑定 MCP 收到 `channel_lost`，但 `read_terminal` 仍可读历史） |
| S3 参数冲突不闪退、就地接回或替换（功能行为） | 目标物理串口已有活跃会话（如被 MCP 或另一标签以 115200 占用）时，用户以不同参数（如 921600）打开同一串口 | 新标签不自动销毁闪退，而在标签内展示当前活动参数及占用状态（是否含 AI 绑定），提供两个一键按钮：①「按当前参数接回」保持同一物理 fd 与历史；②「断开旧会话并用新参数重连」经版本校验后原子关闭旧会话并按新参数打开（若确认期间旧会话参数已变，展示最新冲突信息而不误杀新会话） |
| S4 自动等待重连、手动暂停与随时按键重试（功能行为） | 首次打开时设备离线（`ENOENT`）、运行中途设备拔出/复位掉线（`device_lost`）或端口被外部进程占用（`port_busy`）；用户按回车/任意键、点暂停/恢复、或点 `Disconnect` | ① 上述三种场景均进入清晰可见的“等待重连中”状态并标明具体原因，不再停在死红字页；② 按回车或任意键立即触发 1 次探测（该按键不入队发往串口）；③ 点击暂停后停止定时探测，仍保留按键/按钮手动重试；点击恢复继续自动等待；④ 主动点击 `Disconnect` 后不自动重连；⑤ 掉线自动重连成功后保留终端原有滚屏历史并追加恢复提示，不盲目清屏（`behaviorOnSessionEnd === 'close'` 的显式配置仍按原策略关标签） |
| S5 自动重连探测节奏、恢复时延与资源上限（性能与规模） | 模拟离线/掉线、外部独占、连续等待 ≥ 30 秒及并发打开 17 台串口 | ① 离线/掉线每 **500 ms（±150 ms）** 探测 1 次，端口占用每 **1000 ms（±200 ms）** 重试 1 次，持续等待无超时上限；② 设备上线或外部占用释放后 **≤ 1.5 秒** 内自动连回并恢复双向收发；③ 连续等待 **≥ 30 秒** 期间单设备最多 1 个在途打开操作、无 fd 或定时器泄漏、端口忙重试期间不改写外部进程已设定的串口 `termios`；④ 关闭标签后 100% 停止探测且迟到打开的 fd 自动关闭；⑤ 维持单进程最多 **16 台**并发活跃/打开中串口上限，第 17 台报 `queue_full` 且不影响既有会话（离线等待标签不占主进程设备槽） |
| S6 按设备记住波特率与参数（功能行为） | 连接某设备或在线切换波特率后，重新从内置列表、`Recent` 或快捷入口打开同一设备（分别测试在线与离线状态） | ① 按规范化 `/dev/cu.*` 路径记住上次成功连接或在线改速后的全套串口参数（`baudrate/databits/stopbits/parity/rtscts/xon/xoff/xany`，LRU 上限 **100 台**）；② 之后从内置列表或 `Recent` 重开同一设备直接沿用记住的参数连接，不再弹窗选波特率（首次新设备仍弹波特率选择）；③ 点击在线 `Recent` 不被内置默认 `baudrate: null` 抹掉；点击离线 `Recent` 直接进入 S4 自动等待重连；④ 驱动拒绝的失败参数不污染已存记忆 |
| S7 随时刷新可用串口与就地改参数（功能行为 / 性能） | 在串口标签已连接、等待重连、暂停或断开状态下使用工具栏；或按快捷键 `Alt-K` | ① 工具栏全状态均可点击端口按钮打开实时串口列表（内置顶部「刷新」按钮与 `⌘R`/`F5` 快捷刷新，列表刷新耗时 **≤ 1 秒**，刷新保留搜索词与有效选中项），支持就地切换端口；② 工具栏全状态均可点击波特率按钮修改波特率（在线立即生效，断开/等待态即时更新目标参数并触发重试）；③ 较窄分屏（≥ 360 px 面板宽）下路径文本截断省略，关键操作按钮可见不被挤出视口；④ 按 `Alt-K` 弹出专用串口选择器，实时列出在线 `/dev/cu.*` 设备与后台运行中的 MCP 会话，支持一键刷新与直连 |
| S8 修复 macOS 运行时切高波特率失败（功能行为） | 已连接串口在 macOS 上通过工具栏切至 `460800`、`921600`、`1500000` 及标准/自定义波特率 | 不再因 `@serialport/bindings-cpp` 传 `-1` 给 `IOSSIOSPEED` 报 `EINVAL`；在同一 fd 上完成改速后持续正常收发，并同步更新工具栏显示与设备记忆；驱动不支持时返回清晰原因并保持原成功记忆不变 |
| S9 真机热插拔与多工具协作终验（功能行为） | 在真机 macOS 上使用 FTDI（`A45P861Z`）/ CH340（WCH）串口线与 WindTerm 交替操作 | 物理拔插/板子复位自动重连且保留滚屏、无 MCP 关标签后 WindTerm 立即打开、重开直接沿用 921600 不弹窗、工具栏与 `Alt-K` 随时刷新切口、在线切换 921600/115200 收发正常、原隐藏蓝牙项不重现 |

## 业界方案调研与选型依据

围绕三个关键问题进行核查（查证日期：2026-12-04）：macOS 串口 `IOSSIOSPEED` 高波特率切换与防扰动加锁顺序、macOS `IOSerialBSDClient` callout（`/dev/cu.*`）枚举、以及跨进程引用计数与重连状态机归属。

| 候选方案与复用方式 | 可复用能力、适配成本与适用边界 | 成熟度及关键假设证据 | 来源及版本／查证日期 | 取舍依据 |
|---|---|---|---|---|
| 扩展自有 Node-API 模块 `app/lib/coport/queuedRead.c` + 复用 `DarwinPortBinding` 的 `Poller`/`close`（适配复用 + 必要自研） | 在 `queuedRead.c` 中用 `napi_create_async_work` 实现 `openSerialPort`（严格按 `open(O_NONBLOCK)` → `flock(LOCK_EX\|LOCK_NB)` → `termios` → `IOSSIOSPEED` 顺序）与 `setBaudRate`（标准 ≤230400 走 `cfsetspeed`/`tcsetattr` 兼容 PTY，高/自定义速率走 `speed_t` + `IOSSIOSPEED`，且 `TIOCOUTQ` 非空返回 `busy`、不无条件 `TCIOFLUSH`）；由 `scripts/coport/build-native.mjs` 每次构建 `clang -bundle` 直编 | 已有充分证据：`queuedRead.c` 已随 M1–M4 在签名包稳定运行并由 `electron-builder.yml` 解包；`DarwinPortBinding` 构造函数与 `Poller` 在 `@serialport/bindings-cpp@11.0.3` 中已公开导出；`IOSSIOSPEED` 与 Qt SerialPort / `libserialport` 做法一致 | 仓库 `app/lib/coport/queuedRead.c`、`scripts/coport/build-native.mjs`、`app/node_modules/@serialport/bindings-cpp/dist/darwin.js`；[Qt SerialPort Darwin](https://github.com/qt/qtserialport/blob/dev/src/serialport/qserialport_unix.cpp)、[libserialport](https://github.com/JuliaIO/libserialport/blob/master/serialport.c)（2026-12-04 查证） | **采用（G2 路线 A）**。完全规避 `app/node_modules/@serialport/bindings-cpp/prebuilds/darwin-x64+arm64` 遮蔽补丁及 `build-macos.mjs` 在 arm64 上跳过 `npmRebuild` 的构建风险；单次 `open` 直接完成探锁与配置，无 TOCTOU 且不产生额外 DTR 脉冲 |
| 补丁修改 `@serialport/bindings-cpp@11.0.3` 并强制源码重编（适配复用） | 在 `app/patches/@serialport+bindings-cpp+11.0.3.patch` 修 `darwin_list.cpp` 与 `serialport_unix.cpp`，改造 `scripts/build-native.mjs` 与打包链强制 `node-gyp` 重编 | 有条件可用：本地核实 `app/node_modules/@serialport/bindings-cpp/build/Release` 当前不存在，运行期实际加载 `prebuilds/darwin-x64+arm64`，需额外验证 `node-gyp-build` 与签名包加载路径 | 仓库 `app/patches/@serialport+bindings-cpp+11.0.3.patch`、`scripts/build-macos.mjs:42`（2026-12-04 核实） | **排除（G2 路线 B）**。维护第三方 C++ 补丁与重编链成本高、CI 与本机易回退到 prebuild |
| 主进程调用 `SerialPort.binding.list()` 后规范映射到 `/dev/cu.*` 并附 `/dev/cu.*` 补漏（直接复用 + 轻量适配） | 保留现有 IOKit USB 元数据（`manufacturer`/`serialNumber`/`vendorId`/`productId`/`locationId`），将 `/dev/tty.<name>` 规范映射为 `/dev/cu.<name>` 并核对节点存在性，必要时用 `/dev` 目录的 `cu.*` 补漏去重 | 已有充分证据：macOS `IOSerialBSDClient` 为每个实例成对发布 `IODialinDevice` 与 `IOCalloutDevice`；在主进程执行可与 `SessionManager` 活跃后台会话一次合并返回 | 仓库 `app/node_modules/@serialport/bindings-cpp/src/darwin_list.cpp`；[Apple DTS `IOCalloutDevice`](https://developer.apple.com/forums/thread/734418)（2026-12-04 查证） | **采用**。零第三方 C++ 补丁，保留全部 USB 元数据，一次 IPC 返回物理端口与后台会话 |
| 主进程纯引用计数 `SessionManager` + 渲染端 `SerialReconnectController`（适配复用） | 主进程专注设备互斥、引用计数、在途 `viewId` 取消、版本锁冲突替换与参数持久化；渲染端用零 DOM 纯状态控制器驱动 500/1000 ms 自动重连与按键重试 | 已有充分证据：复用现有 `SessionManager`、`HeadlessTerminal` 与全部 MCP/sim 契约，不触碰 `@xterm/headless` 私有 parser 重置 | 仓库 `app/lib/coport/sessionManager.ts`、`app/lib/coport/serialIpc.ts`、`app/lib/coport/filePanelStateCoordinator.ts`（2026-12-04 核实） | **采用（G2 路线 A）**。避免拆分 `generation/epoch` 引入的私有 API 耦合，离线等待不占 16 台活跃设备槽，断线重连天然保留滚屏历史 |
| 主进程拆分 `generation/epoch` 并后台轮询无 UI 的 MCP 会话 | 允许无 UI 标签的纯 MCP 会话在热插拔后自动恢复同 `generation` | 关键能力未证实：需跨 fd 重置 `@xterm/headless` 内部 `_parser`/`_utf8Decoder` 且改变 MCP 掉线 `channel_lost` 契约，等待会话挤占 16 台名额 | 仓库 `app/lib/coport/headlessTerminal.ts`、`scripts/coport/sim/wire_test.py`（2026-12-04 核实） | **排除（G2 路线 B）**。复杂度高且偏离最小可控改动目标 |
| 主进程独立原子 JSON 账本 `userData/coport-serial-settings.json`（借鉴复用） | 复用 `filePanelStateCoordinator.ts` 的「同目录临时文件 + `rename` + `0o600` + 内存缓存」单写入者模式，独立存储每台设备串口线参数（上限 100 条 LRU） | 已有充分证据：`filePanelStateCoordinator.ts` 已在本仓库通过多窗并发与 G3 验收 | 仓库 `app/lib/coport/filePanelStateCoordinator.ts`（2026-12-04 核实） | **采用**。避免频繁写 `config.yaml` 引发多窗竞争，损坏时优雅回退不阻塞串口连接 |

无阻塞技术假设，无需前置预研。所有底层依赖（`clang -bundle` 编译 `queuedRead.c`、`napi_create_async_work`、`flock`/`termios`/`IOSSIOSPEED`/`TIOCOUTQ`、`DarwinPortBinding`、Electron IPC、原子 JSON 写入、Node 22 `node --test`）均已在当前 macOS 环境中证实可用。

## 目标架构与影响范围

系统运行边界分为 **Electron 渲染进程（Tabby 窗口）**、**Electron 主进程（Coport 串口与 MCP 宿主）** 和 **macOS 串口驱动/外部客户端**。主进程是物理设备 fd、引用计数、端口列表、后台会话摘要与设备参数账本的唯一事实源；渲染进程负责选择器刷新、黑名单别名匹配、串口标签工具栏、冲突操作卡片及自动等待重连控制。下图中实线表示进程内调用/读写，虚线表示跨进程 IPC、Unix socket 或系统调用。

```mermaid
flowchart TB
    subgraph REN["Electron 渲染进程（Tabby 窗口）"]
        direction TB
        subgraph R_UI["交互层"]
            TAB["tabby-serial / SerialTabComponent\n工具栏切口改速、等待态提示、冲突接回/替换"]
            MODAL["tabby-core / SelectorModalComponent\n可选刷新按钮与 ⌘R/F5、保留搜索词"]
            SETTINGS["tabby-settings / ProfilesSettingsTabComponent\n与 ProfileTreeComponent 黑名单展示/取消隐藏"]
        end
        subgraph R_APP["编排与纯逻辑层"]
            RECONN["tabby-serial / utils/serialReconnect.ts\n零 DOM 500/1000ms 单并发重连控制器"]
            PROFILES["tabby-serial / SerialProfilesService\nAlt-K 专用选择器、WCH 排序、参数记忆应用"]
            COREPROF["tabby-core / ProfilesService\n统一黑名单别名匹配与 Recent 波特率保留"]
            SERIALSVC["tabby-serial / SerialService & api.ts SerialSession\nviewId 登记、IPC 封装、输出 ACK 与流控"]
        end
        TAB --> RECONN
        TAB --> SERIALSVC
        TAB --> MODAL
        PROFILES --> SERIALSVC
        PROFILES --> MODAL
        COREPROF --> PROFILES
        SETTINGS --> COREPROF
    end

    subgraph MAIN["Electron 主进程 app/lib/coport"]
        direction TB
        subgraph M_API["协议接入层"]
            IPC["serialIpc.ts\n主窗口主 frame 鉴权 IPC、viewId 在途取消与事件投递"]
            MCP["mcpHost.ts & mcpTools.ts\nUnix socket 鉴权、MCP 引用绑定与释放"]
        end
        subgraph M_CORE["会话与持久化层"]
            SM["sessionManager.ts\n纯引用计数、configRevision 冲突替换、16 设备上限、优先 cu.* 识别"]
            PREFS["serialSettingsStore.ts\n按规范路径原子持久化参数（100 条 LRU）"]
            PREFSFILE[("userData/coport-serial-settings.json")]
            HUB["serialHub.ts / serialExec.ts / headlessTerminal.ts\n防拼接仲裁、命令执行、历史与快照"]
        end
        subgraph M_DEV["设备与原生层"]
            DEV["serialDevice.ts\n规范 /dev/cu.* 枚举、异步打开与在线改速包装"]
            NATIVE["queuedRead.c -> coport-queued-read.node\nopenSerialPort(先 flock 后 termios) / setBaudRate(IOSSIOSPEED) / queuedReadBytes"]
        end
        IPC --> SM
        IPC --> PREFS
        IPC --> DEV
        MCP --> SM
        SM --> HUB
        SM --> DEV
        SM --> PREFS
        PREFS --> PREFSFILE
        DEV --> NATIVE
    end

    CLIENT["外部 MCP 客户端 / coport-mcp shim"] -.->|"Unix socket JSON-RPC"| MCP
    SERIALSVC -.->|"coport-serial:* invoke / send / events"| IPC
    NATIVE -.->|"IOKit / devfs / flock / termios / IOSSIOSPEED"| OSX["macOS 串口驱动"]
```

源码定位与设计提议：
- **拟新增模块**：`app/lib/coport/serialSettingsStore.ts`（主进程原子设备参数账本）、`tabby-serial/src/utils/serialReconnect.ts`（渲染端零 DOM 自动重连控制器）、`tabby-serial/test/serialReconnect.test.ts`（L0 控制器单测）。
- **既有模块改造**：`app/lib/coport/{queuedRead.c,serialDevice.ts,sessionManager.ts,serialIpc.ts,mcpTools.ts}`、`app/lib/index.ts`、`tabby-serial/src/{api.ts,index.ts,profiles.ts,services/serial.service.ts,services/serialPorts.ts,components/serialTab.component.{ts,pug,scss}}`、`tabby-core/src/{api/selector.ts,services/selector.service.ts,services/profiles.service.ts,components/selectorModal.component.{ts,pug},components/profileTree.component.ts}`、`tabby-settings/src/components/profilesSettingsTab.component.ts`、`docs/coport/upstream-changes.md`（同步白名单登记）以及仿真测试 `scripts/coport/{smoke.mjs,sim/*}`。

架构与方案取舍结论：G2 已选定**路线 A**（见前表对比），未采用路线 B（`bindings-cpp` 补丁重编 + 主进程 `generation/epoch` 拆分）。

### 核心不变量与状态所有权

1. **规范路径与设备身份**：
   - Darwin 规范化函数 `canonicalDarwinPort(port)`：若 `port` 以 `/dev/tty.` 开头则映射为 `/dev/cu.` + 后缀；其余路径（含 `/dev/ttys*` PTY、符号链接）保持原样。
   - `identifyDevice(port)` 执行顺序：若 `port` 为 `/dev/tty.<x>`，**优先**尝试 `realpath('/dev/cu.<x>')`；仅当其失败时才回退 `realpath(port)` 并对解析目标再次应用 `darwinCalloutPath`。随后 `stat(resolved, { bigint: true })` 校验 `isCharacterDevice()` 并提取 `rdev`。
   - 失败码精确区分：`ENOENT`/`ENOTDIR`/`ENXIO`/`ENODEV` → `device_not_found`（IPC `retryable: true`，MCP 映射为既有 `invalid_argument`）；`EBUSY`/`EWOULDBLOCK` → `port_busy`（`retryable: true`）；`EACCES`/`EPERM` → `permission_denied`（MCP 映射为既有 `port_busy`）；参数非法或非字符设备 → `invalid_argument`。
2. **纯引用计数与在途取消**：
   - `SerialSession` 持有 `holders = new Map<symbol, 'ui' | 'mcp'>()`、`configRevision = 1`（每次在线改速成功递增）和 `trackedHolders: boolean`。
   - **UI 视图引用**：每个串口标签在发起 `ensure` 前生成 `viewId`（UUID）。`serialIpc.ts` 在调用 `manager.ensure(...)` 之前将 `viewId` 登记到 `pendingViews`，并为该次请求创建 `uiToken = Symbol(viewId)`。
     - 若 `detach({ viewId })` 或窗口销毁/导航发生在 `ensure` 异步完成前，`pendingViews` 标记 `canceled = true`；`ensure` 返回后立即调用 `manager.release(generation, uiToken)`，确保晚到打开的 fd 当即关闭，绝不泄漏。
     - 若 `ensure` 命中同配置已有视图并执行前置聚焦（`focus`），不保留重复 UI 引用，立即释放临时 `uiToken`（原有视图仍持有自己的 `uiToken`）。
     - 视图拆离（`detach`、关标签、关窗、renderer crash、导航或 64 KiB ACK 背压拆离）统一走幂等 `view.dispose()` → `manager.release(generation, uiToken)`。
   - **MCP 绑定引用**：`McpConnection` 使用 `this.source` 作为 `{ token: this.source, kind: 'mcp' }` 传入 `manager.ensure`。
     - 若 `open_serial` 切换到另一个不同的会话，先确保目标成功，再释放旧会话上的 `this.source`；若 `open_serial` 失败，保留原有绑定不受影响。
     - 若 MCP 连接在 `ensure` 异步返回前已关闭，立即释放 `this.source`。
     - `McpConnection.close()` 调用 `clientDisconnected(this.source)` 并释放当前 `this.binding` 上的 `this.source`。
   - **零引用自动关闭 vs 显式 Disconnect**：
     - `manager.release(generation, token)` 从 `holders` 删除 `token`；当 `trackedHolders && holders.size === 0` 时立即调用 `end(identity, 'disconnected')` 关闭 fd。
     - `manager.disconnect(generation)`（工具栏显式点 `Disconnect`）无视剩余 `holders` 立即结束整条会话并关闭 fd；已绑定 MCP 保留对旧 `SerialSession.terminal.history` 的只读引用，写入/执行返回 `channel_lost`。
3. **冲突替换乐观锁与单并发门控**：
   - `config_conflict` 错误携带 `active`（兼容旧 6 字段）与 `conflict: { generation, configRevision, uiAttached, mcpRefs }`。
   - 用户点击「断开旧会话并用新参数重连」时，携带 `replace: { generation, configRevision }` 调用 `ensure`。主进程在 `ensureDevice` 同一设备串行门控内校验 `existing.generation === replace.generation && existing.configRevision === replace.configRevision`：匹配则调用 `end(identity, 'disconnected')` 等待关闭完成后按新参数打开；不匹配则返回最新 `config_conflict`（含新 `active`/`conflict`），绝不误杀用户未确认的新会话。
4. **原生打开与在线改速安全边界**：
   - `openSerialPort` 在 `napi_create_async_work` 工作线程中顺序执行：① `open(path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)`；② `flock(fd, LOCK_EX | LOCK_NB)`（**严禁在 `flock` 前调用 `tcsetattr`**）；③ `tcgetattr` + 配置 raw 8N1/校验/停止位/流控/`CLOCAL|CREAD|HUPCL` + `tcsetattr`；④ 设波特率（≤230400 标准档位走 `cfsetispeed`/`cfsetospeed` + `tcsetattr`，其余走 `speed_t` + `ioctl(fd, IOSSIOSPEED, &speed)`）；⑤ `tcflush(fd, TCIOFLUSH)`。任一步失败立即 `close(fd)` 并返回 `{ errno, syscall, stage, message }`。
   - 在线 `setBaudRate(fd, baudRate)`：主进程先校验 `SerialHub` 无排队待发字节（有则返回可重试 `busy`），在工作线程通过 `ioctl(fd, TIOCOUTQ, &pending)` 确认内核发送缓冲为 0（非 0 返回 `busy`，不调会阻塞的 `tcdrain`），随后执行与打开共享的设速函数，**不执行 `TCIOFLUSH`**。成功提交后递增 `configRevision` 并写入 `serialSettingsStore`；失败保留原速率与原记忆。
5. **黑名单别名与参数记忆单一事实源**：
   - 黑名单：`SerialProfilesService` 提供 `serialBlacklistAliases(idOrPort)`，将 `/dev/cu.<x>` 的 `serial:port-devcu-<slug>` 与历史 `serial:port-devtty-<slug>` 关联；`ProfilesService.isProfileBlacklisted(profile)` 统一判定（供选择器、profile 树、设置页与 `Alt-K` 共用）；设置页取消隐藏时同时移除所有等价别名 ID，隐藏新项时写入规范 `devcu` ID，不批量改写原 `config.yaml`。
   - 参数记忆：`SerialSettingsStore`（主进程 `userData/coport-serial-settings.json`，权限 `0o600`，单写者原子 `rename`，上限 **100** 条按 `updatedAt` LRU 淘汰）在每次成功 `open`（有 UI 视图或经 `update-baudrate` 成功提交）后记录规范路径的完整串口参数。前端通过 `coport-serial:get-prefs` 读取；首次打开内置端口优先查后台活跃会话 → 再查记忆参数 → 无记忆才弹波特率选择器。点击 `Recent` 保留并合入最新记忆参数，不再被内置 `baudrate: null` 抹空。

### 根因日志与可观测设计

| 关键节点 | 必带定位上下文 | 级别与脱敏约束 |
|---|---|---|
| 原生打开/探锁/改速失败（`serialDevice.ts`） | `stage`（`open\|lock\|tcgetattr\|tcsetattr\|set_speed\|tiocoutq`）、`syscall`、`errno`、设备路径 basename、目标 `baudrate`、耗时 `ms` | `WARN`（忙/离线按首次与状态变更记录，避免 500 ms 刷屏）；`ERROR`（未预期系统错误）；禁止记录任何串口收发载荷 |
| 引用计数变化与零引用释放（`sessionManager.ts`） | `generation`、设备 basename、`action`（`acquire\|release\|disconnect\|device_lost`）、`holderKind`（`ui\|mcp`）、`uiRefs`、`mcpRefs`、是否触发关闭 | `INFO`；不输出敏感内容 |
| 冲突与版本锁替换（`sessionManager.ts` / `serialIpc.ts`） | `viewId`、`targetGeneration`、`expectedRevision`、`actualRevision`、当前与请求 `baudrate`、结果（`attached\|replaced\|stale_conflict`） | `INFO` / `WARN` |
| 在途 `ensure` 取消与迟到 fd 回收（`serialIpc.ts` / `sessionManager.ts`） | `viewId`、`generation`、`lateCancel: true`、fd 是否关闭、耗时 `ms` | `INFO` / `WARN` |
| 参数账本读写失败或损坏降级（`serialSettingsStore.ts`） | 文件路径 basename、阶段（`load\|persist`）、错误码、条目数 | `WARN`；禁止记录设备输出或历史 |
| 渲染端自动重连状态迁移（`serialTab.component.ts`） | `viewId`、`fromState -> toState`、规范 `port`、`baudrate`、`reason`、`nextDelayMs` | `DEBUG`/`INFO`（仅在状态变化时记录，不在同状态每次定时探测重复刷日志） |

## 交互过程

### 场景 1：首次打开离线或掉线自动等待重连、按键立即重试与关标签回收

覆盖用户从内置/`Recent` 打开离线设备（或在线遇热插拔掉线），按回车立刻探测，以及在原生打开未返回前关闭标签的安全回收路径。

```mermaid
sequenceDiagram
    actor U as 用户
    participant Tab as 渲染进程／SerialTabComponent
    participant RC as 渲染进程／SerialReconnectController
    participant IPC as 主进程／serialIpc
    participant SM as 主进程／SessionManager
    participant DEV as 主进程／serialDevice+queuedRead

    U->>Tab: 打开 /dev/cu.usbserial-A45P861Z (记忆 921600)
    Tab->>RC: start(config)
    RC->>IPC: coport-serial:ensure(viewId, config, reveal:true, cols, rows)
    IPC->>SM: ensure(config, holder:uiToken)
    SM->>DEV: identifyDevice(优先 /dev/cu.*)
    DEV-->>SM: ENOENT -> device_not_found
    SM-->>IPC: SerialFailure(device_not_found, retryable:true)
    IPC-->>RC: {ok:false, error:{code:'device_not_found'}}
    RC-->>Tab: state='waiting_device', nextDelay=500ms (单次提示不刷屏)
    U->>Tab: 按回车键
    Tab->>RC: triggerImmediateRetry() (不发送回车字节到串口)
    RC->>IPC: coport-serial:ensure(viewId, config, reveal:true, cols, rows)
    IPC->>SM: ensure(config, holder:uiToken)
    SM->>DEV: openSerialPort(open -> flock -> termios -> IOSSIOSPEED)
    alt 设备已上线且标签存活
        DEV-->>SM: SerialDevice(fd)
        SM-->>IPC: {session, reused:false}
        IPC-->>RC: {ok:true, result:{generation, reused:false, canonicalPath, activeBaudrate}}
        Tab->>IPC: coport-serial:attach(generation, cols, rows)
        IPC-->>Tab: {snapshot, seq}
        Note over Tab: 重连非 reused 会话不发 \x1bc，保留滚屏历史并输出已重连提示
    else 用户在 openSerialPort 返回前关闭标签
        U->>Tab: 关闭标签 (ngOnDestroy)
        Tab->>RC: dispose() (停止全部定时器)
        Tab->>IPC: coport-serial:detach(viewId)
        Note over IPC: 标记 pendingViews[viewId].canceled = true
        DEV-->>SM: 迟到返回 SerialDevice(fd)
        SM-->>IPC: {session}
        IPC->>SM: release(generation, uiToken)
        Note over SM: holders 归零 -> 立即 close(fd)
    end
```

### 场景 2：纯引用计数、MCP 共享后台保活与参数冲突就地解决

覆盖 MCP 与 UI 共用单 fd、关标签按引用计数决定释放或保活、从列表挂回及冲突两路径操作。

```mermaid
sequenceDiagram
    participant MCP as 主进程／McpConnection
    participant SM as 主进程／SessionManager
    participant IPC as 主进程／serialIpc
    participant Tab as 渲染进程／SerialTabComponent

    MCP->>SM: ensure(config:115200, holder:mcpToken)
    SM-->>MCP: {session(gen1, rev:1), reused:false}
    Note over SM: holders={mcpToken} (refCount=1)
    Tab->>IPC: ensure(viewId1, config:921600, reveal:true)
    IPC->>SM: ensure(config:921600, holder:uiToken1)
    SM-->>IPC: config_conflict(active:115200, conflict:{gen1, rev:1, mcpRefs:1})
    IPC-->>Tab: {ok:false, error:{code:'config_conflict', active, conflict}}
    Note over Tab: 保留标签并展示冲突卡片，不销毁标签
    alt 选择「按当前参数接回」
        Tab->>IPC: ensure(viewId1, config:115200, reveal:true)
        IPC->>SM: ensure(config:115200, holder:uiToken1)
        SM-->>IPC: {session(gen1), reused:true}
        Note over SM: holders={mcpToken, uiToken1} (refCount=2)
    else 选择「断开旧会话并用 921600 重连」
        Tab->>IPC: ensure(viewId1, config:921600, replace:{generation:gen1, configRevision:1})
        IPC->>SM: 校验 rev==1 -> end(gen1, 'disconnected') -> open(921600)
        SM-->>IPC: {session(gen2, rev:1), reused:false}
        Note over MCP: gen1 结束，write_serial 返回 channel_lost，read_terminal 仍可读历史
    end
    Tab->>IPC: detach(viewId1) (用户关闭标签)
    IPC->>SM: release(gen, uiToken1)
    alt 仍有 MCP 引用
        Note over SM: holders 非空 -> 后台保活，list-ports 标为后台运行中
        MCP->>SM: close() -> release(gen, mcpToken)
        Note over SM: holders 归零 -> 立即 close(fd)
    else 无 MCP 引用
        Note over SM: holders 归零 -> 立即 close(fd)
    end
```

### 渲染端重连状态机（所有者：`tabby-serial/src/utils/serialReconnect.ts`）

```mermaid
stateDiagram-v2
    [*] --> Connecting: start / connect
    Connecting --> Connected: ensure + attach 成功
    Connecting --> WaitingDevice: device_not_found (500 ms)
    Connecting --> WaitingBusy: port_busy (1000 ms)
    Connecting --> Conflict: config_conflict
    Connecting --> Disconnected: invalid_argument / permission_denied / queue_full / timeout
    Connected --> WaitingDevice: device_lost (且 behaviorOnSessionEnd != close)
    Connected --> Disconnected: 显式 Disconnect / replaced / view_detached
    WaitingDevice --> Connecting: 500 ms 到期 / 按任意键 / 点重试 / 改波特率或切口
    WaitingBusy --> Connecting: 1000 ms 到期 / 按任意键 / 点重试 / 改波特率或切口
    WaitingDevice --> Paused: 点击暂停自动等待
    WaitingBusy --> Paused: 点击暂停自动等待
    Paused --> WaitingDevice: 恢复等待 (原因为离线/掉线，立即重试)
    Paused --> WaitingBusy: 恢复等待 (原因为占用，立即重试)
    Paused --> Connecting: 按任意键 / 点立即重试 (单次尝试，仍离线或占用回到 Paused，config_conflict 进入 Conflict 展示接回和替换按钮)
    Conflict --> Connecting: 按当前参数接回 / 断开旧会话并替换 / 切口
    Disconnected --> Connecting: 按任意键 / 点 Connect / 改波特率或切口
    WaitingDevice --> Disconnected: 显式断开 / 停止等待
    WaitingBusy --> Disconnected: 显式断开 / 停止等待
    Paused --> Disconnected: 显式断开
    Connecting --> Disposed: ngOnDestroy
    Connected --> Disposed: ngOnDestroy
    WaitingDevice --> Disposed: ngOnDestroy
    WaitingBusy --> Disposed: ngOnDestroy
    Paused --> Disposed: ngOnDestroy
    Conflict --> Disposed: ngOnDestroy
    Disconnected --> Disposed: ngOnDestroy
```

## 交互协议

### 公共定义（主进程 ↔ 渲染进程 IPC）

- 通道命名：`coport-serial:<action>`（Electron `ipcRenderer.invoke` / `ipcMain.handle`，无 HTTP Header/query/path）。
- 鉴权：主进程校验 `BrowserWindow.fromWebContents(event.sender)` 存在且 `event.senderFrame === event.sender.mainFrame`，否则返回 `invalid_argument`。
- 成功封装：`{ ok: true, result: T }`。
- 失败封装：`{ ok: false, error: { code: string, message: string, retryable: boolean, active?: ActiveSerialParams, conflict?: ConflictInfo } }`。
  - `retryable: true` 错误码：`device_not_found`、`port_busy`、`busy`、`queue_full`、`timeout`。
  - `retryable: false` 错误码：`invalid_argument`、`permission_denied`、`config_conflict`、`channel_lost`、`port_unavailable`。
- `SerialParams`：`{ port: string, baudrate: number, databits: 5|6|7|8, stopbits: 1|1.5|2, parity: 'none'|'odd'|'even'|'mark'|'space', rtscts: boolean, xon: boolean, xoff: boolean, xany: boolean }`。
- `ActiveSerialParams`：`{ port, baudrate, databits, stopbits, parity, flowControl: { rtscts, xon, xoff, xany } }`（保持既有结构兼容）。
- `ConflictInfo`：`{ generation: string, configRevision: number, uiAttached: boolean, mcpRefs: number }`。

### 功能 1：实时扫描可用串口与后台会话（`coport-serial:list-ports`）

用户打开 `⌘E`、`Alt-K`、串口工具栏端口切换列表或点击刷新按钮时调用。

| 项目 | 定义 |
|---|---|
| 发送方 / 接收方 | 渲染进程 `SerialService` → 主进程 `serialIpc.ts` |
| 协议入口 | `ipcRenderer.invoke('coport-serial:list-ports', {})` |
| 请求字段 | 空对象 `{}`（无参数） |
| 成功响应 `result` | `{ ports: ListedSerialPort[], activeSessions: ActiveSerialSessionSummary[] }` |

`ListedSerialPort`：`{ path: string, canonicalPath: string, manufacturer?: string, serialNumber?: string, vendorId?: string, productId?: string, locationId?: string }`（macOS 上 `path === canonicalPath`，统一为 `/dev/cu.*`）。
`ActiveSerialSessionSummary`：`{ generation: string, path: string, canonicalPath: string, config: SerialParams, configRevision: number, uiAttached: boolean, mcpRefs: number }`。

场景处理规则：
- 主进程对并发到达的 `list-ports` 请求合用同一次底层 `SerialPort.binding.list()` 扫描，超时 3 s 返回 `timeout`；正常设备数下在 ≤ 200 ms 返回（远低于 S7 的 ≤ 1 s 阈值）。
- macOS 枚举将 `darwin_list` 返回的 `/dev/tty.<x>` 映射为 `/dev/cu.<x>`（经 `access` 确认），并扫描 `/dev` 中未被 `darwin_list` 覆盖的 `cu.*` 节点做补漏去重；保留原始 USB 元数据。

```json
// 成功响应示例
{
  "ok": true,
  "result": {
    "ports": [
      {
        "path": "/dev/cu.wchusbserial1110",
        "canonicalPath": "/dev/cu.wchusbserial1110",
        "manufacturer": "WCH",
        "serialNumber": "1110"
      }
    ],
    "activeSessions": [
      {
        "generation": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
        "path": "/dev/cu.wchusbserial1110",
        "canonicalPath": "/dev/cu.wchusbserial1110",
        "config": {
          "port": "/dev/cu.wchusbserial1110",
          "baudrate": 921600,
          "databits": 8,
          "stopbits": 1,
          "parity": "none",
          "rtscts": false,
          "xon": false,
          "xoff": false,
          "xany": false
        },
        "configRevision": 1,
        "uiAttached": false,
        "mcpRefs": 1
      }
    ]
  }
}
```

### 功能 2：设备参数记忆查询（`coport-serial:get-prefs`）

用户从内置列表、`Recent` 或工具栏切口准备连接串口时查询已记住的串口参数。

| 项目 | 定义 |
|---|---|
| 发送方 / 接收方 | 渲染进程 `SerialService` → 主进程 `serialIpc.ts` → `serialSettingsStore.ts` |
| 协议入口 | `ipcRenderer.invoke('coport-serial:get-prefs', { port? })` |
| 请求字段 | `port?: string`（可选；传入时按规范路径查单条，缺省返回全部记忆表快照供列表展示上次波特率） |
| 成功响应 `result` | 传入 `port` 时：`{ canonicalPath: string, prefs: StoredSerialPrefs \| null }`；未传 `port` 时：`{ entries: Record<string, StoredSerialPrefs> }` |

`StoredSerialPrefs`：`{ baudrate: number, databits: 5|6|7|8, stopbits: 1|1.5|2, parity: 'none'|'odd'|'even'|'mark'|'space', rtscts: boolean, xon: boolean, xoff: boolean, xany: boolean, updatedAt: number }`。

场景处理规则：
- 仅在主进程成功打开设备（`reveal: true` UI 连接成功）或成功执行 `update-baudrate` 后由主进程写入，前端不直接写无效参数；磁盘损坏或读失败时返回 `null`/`{}` 并记 `WARN` 日志，不阻塞打开串口。
- 超过 **100 条**时按 `updatedAt` 淘汰最久未使用的条目。

### 功能 3：打开、复用、聚焦与冲突替换（`coport-serial:ensure` / `ensure-hex-view`）

串口标签连接、自动重试、冲突接回或冲突替换时调用。

#### 请求字段

| 字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `config` | `Partial<SerialParams>` | 是 | 请求串口参数 | `port` 非空字符串；`baudrate` 为 `1..4294967295` 整数；其余缺省 `8/1/none/false` |
| `reveal` | `boolean` | 是 | 是否绑定 UI 视图 | 真实串口标签传 `true`；仅保留 `false` 给只读仿真探针 |
| `windowId` | `number` | `reveal=true` 时是 | 调用窗口 ID | 必须等于 `BrowserWindow.fromWebContents(sender).id` |
| `cols` / `rows` | `number` | `reveal=true` 时是 | 初始终端尺寸 | `cols: 2..1000`、`rows: 1..1000` 整数 |
| `viewId` | `string` | `reveal=true` 时推荐（缺省兼容自动生成） | 渲染端视图尝试唯一 ID | 非空字符串；用于在途取消与幂等释放 |
| `profileId` | `string` | 否 | Profile ID | 保留既有参数兼容 |
| `replace` | `{ generation: string, configRevision: number }` | 否 | 冲突替换令牌 | 仅在用户点击「断开旧会话并用新参数重连」时传入；`reveal` 须为 `true` |

#### 成功响应 `result`

| 字段路径 | 类型 | 必填 | 含义 |
|---|---|---|---|
| `generation` | `string` | 是 | 逻辑会话 UUID |
| `reused` | `boolean` | 是 | 是否复用了已有活跃会话 |
| `canonicalPath` | `string` | 是 | 规范化后的设备路径（如 `/dev/cu.usbserial-A45P861Z`） |
| `activeBaudrate` | `number` | `reveal=true` 非 focus 时是 | 当前会话实际生效波特率 |
| `configRevision` | `number` | 是 | 当前会话配置版本号 |
| `focus` | `{ windowId: number, tabId: string }` | 仅命中已有视图聚焦时 | 已存在可见视图，新标签应自行关闭并让原标签获得焦点 |

#### 失败响应与场景处理规则

| 错误码 | 触发条件 | 调用方处理 |
|---|---|---|
| `device_not_found` | 路径不存在、节点未就绪（`ENOENT`/`ENOTDIR`/`ENXIO`/`ENODEV`） | 进入 `WaitingDevice`（500 ms 探测） |
| `port_busy` | 外部进程持有 `flock` 或 `TIOCEXCL` 独占（`EBUSY`/`EWOULDBLOCK`） | 进入 `WaitingBusy`（1000 ms 重试） |
| `config_conflict` | 同一 `st_rdev` 上存在参数不同的活跃会话，或 `replace` 的 `generation`/`configRevision` 已过期 | 保留标签进入 `Conflict`，展示 `error.active` 与 `error.conflict` 并提供接回/替换按钮 |
| `permission_denied` | `EACCES`/`EPERM` | 进入 `Disconnected`，提示权限不足，保留手动重试 |
| `queue_full` | 活跃/打开中设备已达 16 台上限 | 进入 `Disconnected`，提示已达 16 台上限，保留手动重试 |
| `invalid_argument` | 非法参数、非法尺寸、非字符设备 | 进入 `Disconnected`，提示修正参数 |
| `timeout` | 打开超过 15 s 截止时间 | 进入 `Disconnected`，提示超时，保留手动重试（迟到 fd 由主进程自动关闭） |

### 功能 4：视图拆离与引用释放（`coport-serial:detach`）

标签关闭、窗口关闭、端口切换释放旧视图或取消在途 `ensure` 时调用。

| 项目 | 定义 |
|---|---|
| 发送方 / 接收方 | 渲染进程 `SerialSession` / `SerialTabComponent` → 主进程 `serialIpc.ts` |
| 协议入口 | `ipcRenderer.invoke('coport-serial:detach', { generation?, viewId? })` |
| 请求字段 | `generation?: string`、`viewId?: string`（至少提供其一） |
| 成功结果 | `{ ok: true, result: null }`（幂等） |
| 副作用 | 若 `viewId` 仍在 `pendingViews` 中，标记取消待 `ensure` 返回后立刻 `release`；若已绑定视图，执行 `view.dispose()` 释放 UI 引用，当该会话 `holders` 归零时立即关闭物理 fd |

### 功能 5：在线修改波特率（`coport-serial:update-baudrate`）

用户在已连接串口标签的工具栏切换波特率时调用。

| 项目 | 定义 |
|---|---|
| 发送方 / 接收方 | 渲染进程 `SerialSession` → 主进程 `serialIpc.ts` → `SessionManager` → `queuedRead.c` |
| 协议入口 | `ipcRenderer.invoke('coport-serial:update-baudrate', { generation, baudrate })` |
| 成功结果 | `{ ok: true, result: { baudrate: number, configRevision: number, persisted: boolean } }` |
| 失败处理 | `busy`（发送队列或内核 `TIOCOUTQ` 非空，可重试）；`invalid_argument`（驱动拒绝该速率，附原生原因）；`channel_lost`（会话已结束）。失败时不修改会话波特率、不更新设备记忆 |

### 功能 6：自有 Node-API 原生扩展增量（`app/lib/coport/queuedRead.c`）

在现有 `queuedReadBytes` / `peerUid` / `peerEnded` 之外，新增两项仅 macOS 使用的异步 Node-API 函数，编译产物仍为 `app/dist/coport-queued-read.node`。

| 导出函数 | 签名与返回 | 契约与线程/所有权规则 |
|---|---|---|
| `openSerialPort` | `openSerialPort(options: { path: string, baudRate: number, dataBits: number, stopBits: number, parity: string, rtscts: boolean, xon: boolean, xoff: boolean, xany: boolean }): Promise<number>` | 通过 `napi_create_async_work` 在 libuv 工作线程执行：`open(O_RDWR\|O_NOCTTY\|O_NONBLOCK\|O_CLOEXEC)` → `flock(fd, LOCK_EX\|LOCK_NB)` → `tcgetattr`/`tcsetattr` → 设波特率（≤230400 走标准 `termios`，其余走 `IOSSIOSPEED`）→ `tcflush(TCIOFLUSH)`。成功返回新 `fd`（所有权移交 `serialDevice.ts` 包装为 `DarwinPortBinding`）；任一步失败立即 `close(fd)` 并 reject 带 `errno`/`syscall`/`stage` 属性的 `Error` |
| `setBaudRate` | `setBaudRate(fd: number, baudRate: number): Promise<void>` | 通过 `napi_create_async_work` 在工作线程执行：校验 `baudRate` 为 `1..0xffffffff` 无符号 32 位整数；查询 `ioctl(fd, TIOCOUTQ, &pending)`，若 `pending > 0` 则以 `stage='tiocoutq'`、`errno=EBUSY` 拒绝；随后对标准 POSIX 档位（≤230400）走 `tcgetattr` + `cfsetispeed`/`cfsetospeed` + `tcsetattr(TCSANOW)`，对高/自定义档位（460800/921600/1500000/自定义）传 `speed_t speed = (speed_t)baudRate` 给 `ioctl(fd, IOSSIOSPEED, &speed)`，不调 `TCIOFLUSH`；由主进程 `SessionManager.settingsUpdate` 与 `close()` 串行门控防止并发操作同一 `fd` |

### MCP 协议保持兼容声明

`McpHost` 与 `McpConnection` 对外 6 个工具（`open_serial`、`read_terminal`、`write_serial`、`prepare_shell`、`exec`、`get_view_state`）的 tool schema、JSON-RPC 响应结构与错误码保持 100% 向后兼容：
- `open_serial` 接受 `/dev/tty.*` 并优先映射打开 `/dev/cu.*`，返回的 `path` 为规范 `/dev/cu.*` 路径；将内部 `device_not_found` 仍映射为 MCP 既有 `invalid_argument`，`permission_denied` 映射为既有 `port_busy`；
- `open_serial` 成功绑定计入会话引用计数，连接断开（EOF/close）或改绑新会话时自动释放旧引用（若引用归零立即关闭 fd）。

## 对外协议变更

比较基线：当前分支起点 `883ed281`（源码位置：`app/lib/coport/serialIpc.ts`、`app/lib/coport/sessionManager.ts`、`app/lib/coport/serialDevice.ts`、`app/lib/coport/queuedRead.c`、`app/lib/coport/mcpTools.ts`）。

| 接口 / 字段 / 行为 | 变更类型 | 变更前（`883ed281`） | 变更后 | 适配方 |
|---|---|---|---|---|
| `coport-serial:list-ports` | 新增 | 此前不存在（渲染器直接调 `SerialPort.binding.list()` 返回 `/dev/tty.*`） | 主进程返回规范 `/dev/cu.*` 端口列表 + 活跃后台会话摘要 | `serialIpc.ts` 提供，`SerialService` / `SerialProfilesService` / `SerialTabComponent` 消费 |
| `coport-serial:get-prefs` | 新增 | 此前不存在 | 主进程返回 `userData/coport-serial-settings.json` 中的设备记忆参数 | `serialIpc.ts` + `serialSettingsStore.ts` 提供，`SerialService` / `SerialProfilesService` / `SerialTabComponent` 消费 |
| `coport-serial:ensure` / `ensure-hex-view` | 修改 | 请求仅含 `{config, reveal, windowId, profileId, cols, rows}`；返回 `{generation, reused, focus?, activeBaudrate?}`；不存在的设备返回 `invalid_argument`；`config_conflict` 仅返回 `error.active` | 请求新增可选 `viewId`、`replace: {generation, configRevision}`；返回新增 `canonicalPath`、`configRevision`；离线设备返回 `device_not_found(retryable:true)`，权限拒绝返回 `permission_denied`；`config_conflict` 额外附带 `error.conflict` | `serialIpc.ts`、`sessionManager.ts` 与 `tabby-serial/src/api.ts`、`serialTab.component.ts` 同步更新 |
| `coport-serial:detach` | 修改 | 仅接收 `{generation}`，注销视图但不释放底层 fd | 支持 `{generation?, viewId?}`，取消在途 `ensure` 并释放 UI 引用；引用归零时立即关闭 fd | `serialIpc.ts`、`sessionManager.ts`、`tabby-serial/src/api.ts` 与 `scripts/coport/smoke.mjs` 同步更新 |
| `coport-serial:update-baudrate` | 修改 | 返回 `undefined`；底层走 `@serialport/bindings-cpp` 的 `port.update`（macOS >230400 必败） | 返回 `{baudrate, configRevision, persisted}`；macOS 走自有 `queuedRead.c` 的 `setBaudRate(IOSSIOSPEED)` 并持久化记忆 | `serialIpc.ts`、`serialDevice.ts`、`queuedRead.c`、`tabby-serial/src/api.ts` 同步更新 |
| 无 MCP 绑定时的关窗/关标签行为（原 R7） | 修改 | 关标签与关全部窗口均保活串口 fd | 纯引用计数：无 MCP 绑定时关标签/关窗口立即释放 fd；有 MCP 绑定时继续后台保活直至最后一个引用离开 | `sessionManager.ts`、`serialIpc.ts`、`mcpTools.ts` 同步更新；`scripts/coport/smoke.mjs` 更新 `--geometry` 断言并新增无 MCP 释放用例 |
| 持久化文件 `userData/coport-serial-settings.json` | 新增 | 此前不存在 | 新增 `version: 1` 原子 JSON 文件（0600，100 条 LRU） | 主进程 `serialSettingsStore.ts` 独占读写；旧版回退无影响 |

兼容与上线：主进程与渲染进程同打包于 `Coport.app`，同步更新无跨版本漂移；已有用户 `config.yaml`（含 `profileBlacklist`、`profiles`）与既有外部 MCP 客户端零配置兼容。

## 验收矩阵

以下为计划验证，尚未执行。级别：L0 静态与单元／L1 主机集成／L2 仿真环境／L3 真实设备·脚本驱动／L4 真实设备·人工操作。

| 用户场景 / 验收项 | 级别 | 自动化入口（L0–L3） | 用户视角通过标准与证据 |
|---|---|---|---|
| macOS 列表统一 `/dev/cu.*`、WCH 优先排序、苹果驱动提示与历史 `devtty` 黑名单兼容 | L0 / L1 | `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs`（扩展 `/dev/tty.*` 映射、去重、WCH 排序、苹果驱动标注及 `devtty`/`devcu` 黑名单别名匹配与取消隐藏双删用例） | 所有断言通过退出 0；列表每驱动节点仅 1 条 `/dev/cu.*`，WCH 排前、苹果有提示，历史 `serial:port-devtty-*` 隐藏生效且取消隐藏清理旧 ID |
| 仅 `/dev/cu.*` 就绪时旧 `/dev/tty.*` 路径可正常打开且设备归并单一 fd | L1 / L2 | `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs` + `python3 -B scripts/coport/sim/coport_serial.py "$electron" --extended`（扩展优先 `/dev/cu.*` 路径解析、离线返 `device_not_found` 与 MCP 返 `invalid_argument` 映射） | 测试退出 0；模拟 `tty.*` 缺失而 `cu.*` 存在时 `identifyDevice` 成功返回 `cu.*`；同设备交叉打开仅 1 个 fd |
| 纯引用计数生命周期：无 MCP 关标签/关窗即释放，有 MCP 后台保活并可无损挂回，显式断开立即释放 | L1 / L2 | `node --test scripts/coport/sim/serial-arbitration.test.cjs` + `python3 -B scripts/coport/sim/coport_serial.py "$bundle" --lifecycle`、`--geometry`、`--hex-monitor`（扩展无 MCP 关标签/关窗 `lsof=0`、多 MCP 绑定逐个断开至零释放、在途 `ensure` 关标签晚到 fd 回收） | 测试退出 0；无 MCP 关闭后 `lsof` 严格为 0 且外部进程立即可打开；有 MCP 关窗 `lsof=1`、MCP 读写正常、重开挂回同 `generation` 且历史完整；显式 `Disconnect` 后 `lsof=0`、MCP 写报 `channel_lost` 且历史可读 |
| 参数冲突不销毁标签，支持按当前参数接回与版本锁校验替换 | L1 / L2 | `node --test scripts/coport/sim/serial-arbitration.test.cjs` + `python3 -B scripts/coport/sim/coport_serial.py "$bundle" --lifecycle`（扩展冲突 UI 卡片、两按钮操作及过期 `configRevision` 防误杀断言） | 测试退出 0；冲突时请求标签保持存活并展示活动参数；点击接回复用同 `generation`；点击替换关闭旧会话并建立新 `generation` 且总 fd 始终 ≤ 1；版本过期返回最新冲突不误杀 |
| 自动等待重连状态机：离线/掉线 500 ms、外部占用 1000 ms、暂停/恢复、按键立即重试不入队、≥30 s 无泄漏与 16 台上限 | L0 / L1 / L2 `[重测·收尾]` | **拟新增** `node --experimental-strip-types --test tabby-serial/test/serialReconnect.test.ts`（可控时钟验证 500/1000 ms 节奏、单并发门控、按键不发字节、暂停恢复、dispose 清理）+ 扩展 `scripts/coport/sim/serial-arbitration.test.cjs`、`scripts/coport/sim/coport_serial.py "$bundle" --lifecycle`（真实 PTY 拔插/外部 `flock` 占用释放 ≤ 1.5 s 恢复、≥30 s 稳态与 16 台上限验证） | 全部用例退出 0；记录逐次尝试时间戳验证 500±150 ms 与 1000±200 ms；解除占用/上线到双向收发 ≤ 1.5 s；≥ 30 s 持续等待单设备在途数 ≤ 1、关标签后定时器与 fd 归零；第 17 台返回 `queue_full`；外部 `flock` 占用重试期间对端 `termios` 字节级不变 |
| 按设备记住串口参数、Recent 行为修复与失败不污染记忆 | L0 / L1 / L2 | 扩展 `scripts/coport/sim/serial-arbitration.test.cjs`（`SerialSettingsStore` 原子写入、0600 权限、损坏恢复、100 条 LRU、归一化键）+ `scripts/coport/sim/serial-profiles.test.mjs` + `coport_serial.py "$bundle" --lifecycle`（内置与在线/离线 Recent 重开验证） | 测试退出 0；重开同一设备直接沿用记住的波特率不弹窗；在线 Recent 保留波特率；离线 Recent 直接进入等待重连；失败速率不覆盖旧记忆 |
| 工具栏全状态刷新切口/改波特率、窄分屏不挤出与 `Alt-K` 专用串口选择器 | L2 | 扩展 `scripts/coport/smoke.mjs` CDP 驱动用例（在 Connected / Waiting / Disconnected 态触发工具栏切口刷新、改波特率、360 px 窄视口按钮可见性断言、以及 `Alt-K` 唤起与刷新保留搜索词测试） | 用例退出 0；列表刷新耗时 ≤ 1 s；360 px 窄视口下关键按钮 `getBoundingClientRect` 全部在工具栏视口内无裁切；`Alt-K` 仅列串口与后台会话并可原地刷新直连 |
| macOS 原生 `openSerialPort`（先 `flock` 后 `termios`）与 `setBaudRate`（高波特率 `IOSSIOSPEED` 与 `TIOCOUTQ` 保护） | L1 / L2 | `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-arbitration.test.cjs`（针对 `coport-queued-read.node` 实测 PTY 标速切换、先加锁不改外部 `termios`、高波特率实参传递与非法参数/忙队列错误结构） | 测试退出 0；标准波特率在 PTY 上切换成功；`flock` 拒绝在修改 `termios` 之前发生；高/自定义速率向 `IOSSIOSPEED` 传递完整正值而非 `-1` |
| 既有串口防拼接仲裁、分帧挂接、MCP 协议、SSH/ADB/目录速开回归与构建白名单门禁 | L0 / L2 `[重测·收尾]` | `yarn run lint`、`yarn run test:ssh-term`、`yarn run test:unit`、`node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts`、`yarn run build`、`node scripts/prepackage-plugins.mjs`、`COPORT_BUILD_OUTPUT=dist/coport-serial-ux node scripts/build-macos.mjs`、`codesign --verify --deep --strict dist/coport-serial-ux/mac-arm64/Coport.app`、`python3 -B scripts/coport/sim/coport_serial.py "$bundle" --split-attach`、`coport_history.py`、`wire_test.py`、`shim_autostart.py`、`scripts/coport/sim/serial_exec.sh "$bundle"`、`node scripts/coport/check-upstream-diff.mjs` | 全部命令退出 0；签名严格校验通过；上游差异白名单 0 违规；既有回归 0 失败 |

### 人工验收项（L4 · 用户视角）

| 用户场景 | 无法脚本化原因 | 用户动作 | 预期体验与 agent 判定依据 |
|---|---|---|---|
| FTDI / CH340 真机热插拔自动重连与滚屏保留 | 需物理拔插 USB 线或板子断电复位 | 连接 FTDI（`A45P861Z`）或 CH340（921600）后直接拔掉 USB 线，观察状态并试按暂停/回车，几秒后重新插回 | 拔线后标签清晰提示等待设备上线（不死机）；重新插回后约 1 秒内自动连回并继续收发，原有日志滚屏完整保留；结合 Coport 日志确认无泄漏句柄 |
| 关标签释放与 WindTerm 交替打开 | 需与宿主机外部商业软件 WindTerm 协同观察 | 在无 AI 绑定时关闭 Coport 串口标签后立即在 WindTerm 打开同一串口；再反向在 WindTerm 占着串口时于 Coport 打开，随后关闭 WindTerm | Coport 关标签后 WindTerm 立即正常打开收发（`lsof` 证实 Coport fd 为 0）；反向打开时 Coport 显示端口占用等待且不破坏 WindTerm 正常收发，关掉 WindTerm 后 Coport 自动连上 |
| 按设备记参数、在线切高波特率、刷新切口与蓝牙黑名单保持 | 需真实硬件高波特率收发及主观界面观感验收 | 关闭后从 `⌘E` / `Recent` / `Alt-K` 重新打开同一串口；在线切换 `115200` ↔ `921600` 并交互收发；点工具栏刷新切口并确认之前隐藏的蓝牙串口未重现 | 重开直接以 921600 连接不弹窗；在线切 921600 无 `EINVAL` 且收发不乱码；`Alt-K` 与工具栏刷新流畅、窄分屏按钮清晰；原隐藏蓝牙串口保持隐藏 |
