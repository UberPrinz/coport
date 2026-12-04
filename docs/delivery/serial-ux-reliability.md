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
