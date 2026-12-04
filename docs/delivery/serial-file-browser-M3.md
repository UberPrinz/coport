# 串口文件浏览器 M3 交付记录

M0–M3、R1/R2 和 G3 已通过。基于 `origin/main`（`4920e6ca`）重建签名包并完成全量自动化回归，已就绪进入 G4 汇总 PR 与 CI。

2026-12-04，R1 修复轮次覆盖 F1–F11。以下指标来自 R1-Fix-C 的 macOS arm64 隔离签名包、115200 限速 PTY 和 921600 实机（FTDI `/dev/cu.usbserial-A45P861Z`，8N1，无流控）。

分支为 `UberPrinz/serial_file_browser`，目标为 `main`。M3 首轮提交为 `2565f761`。通过 `git log -1 --format=%H --fixed-strings --grep="完成 R1-Fix-C 吞吐"` 可取得本次复验提交。工作区 `dist/m3-gates/r1-fix-c/` 保留各次运行日志与退出码，`final/` 保留最终 L2、wire 与 SSH/ADB 运行。

## R1 修复轮次记录

| 审查项 | 修复提交 | 关闭依据 |
|---|---|---|
| F1 吞吐单位 | R1-Fix-C | L2、L3 端到端随机上传和下载以及 L3 压缩下载均按 KiB/s 断言 |
| F2 引导中断 | `90b0a4ae`、R1-Fix-C | L1 部分脚本超时丢弃；L2 收到 Stage-1 ACK 且关闭回显后断线，板端恢复原 termios，重连可列目录 |
| F3 特殊节点 | `90b0a4ae` | L1 覆盖下载源类型、零长度伪文件有界读取以及上传准备和提交时的目标类型检查 |
| F4 低速引导 | `90b0a4ae` | L1 覆盖 4800 baud 与独立 ACK/R/Z 应答时限 |
| F5 上传提交时取消 | `90b0a4ae`、`3306046c` | 后端等待板端提交结果，前端锁定提交态；定向测试覆盖成功、取消和错误分支 |
| F6 低速取消 | `90b0a4ae` | 9600 baud 定向测试仅排空当前片，2 秒内释放 |
| F7 目录内大文件软链 | `3306046c` | 真实共享面板按软链目标大小预确认，覆盖坏链与循环目录 |
| F8 CR/LF 文件名 | `90b0a4ae` | stat/ls 列表回归覆盖编码前跳过与跳过计数 |
| F9 基准代表性 | R1-Fix-C | 固定日志样本用序号、级别和序号 SHA-256 的前 24 个十六进制字符生成；整文件 gzip -1 压缩比须在 3–5×，两种目录各测 5 次 |
| F10 真实面板入口 | `3306046c` | 共享面板收发和目录入口覆盖取消确认后零传输 IPC |
| F11 实机忙碌与暂存 | R1-Fix-C | MCP 执行 `sleep 2`、输入半行并退格后提交空行、前台 `sleep 4` 三种情形触发对应忙碌提示，重试后恢复；256 KiB 上传中暂存的命令在租约释放后独立输出 `CPFB_L3_DEF` |

前台命令持续 4 秒，以覆盖打开 Files 时的 1.5 秒静默等待和回车探测后至多 1.5 秒等待。两条 sleep 均自然结束。

## 交付改动

- 在原 PTY 夹具增加隔离 PATH、工具移除与恢复、按字节限速、10 行/s 编号日志和故障控制。关闭模拟串口时保留板端 shell，以验证看门狗自行恢复 termios。
- 新增打包版自动验收入口 `scripts/coport/sim/coport_serial_fs.mjs`。通过真实渲染器、主进程、隔离 MCP 和串口完成操作。实机只在本次创建的临时树内放置文件，退出前清理并核对终端。
- 修复温和探测写出回车后、写队列清空前误报线路忙的问题。断开的会话停止安排租约释放定时器。实测覆盖探测回车计数和断开后旧会话停止调度。

## 验收结果

吞吐按用户数据字节数除以整次上传或下载的墙钟时间计算，单位 KiB/s 为 1,024 B/s。随机数据和可压缩数据各为 262,144 B。

| 测量项 | L2 · 115200（11520 B/s 仿真） | L3 · 921600 实机 | 门槛 |
|---|---:|---:|---|
| 随机下载 | 6.65 KiB/s | 57.43 KiB/s | ≥5 / ≥45 KiB/s |
| 随机上传 | 10.13 KiB/s | 74.80 KiB/s | ≥4.5 / ≥40 KiB/s |
| 可压缩下载 | — | 246.05 KiB/s（4.207×） | ≥80 KiB/s |
| 100 项 / 512 项列表 | — | 63.92 / 221.43 ms（中位数） | ≤500 / ≤2,000 ms |
| 上传 / 下载中途取消 | 0.674 / 1.541 s | 0.495 / 0.878 s | 每次 ≤3.0 s |
| 后台日志 | 37/37 行 | 14/14 行 | 每个序号均到达显示字节流、终端画面和 MCP 读取的 headless 历史，协议泄漏 0 B |
| 租约释放 / 控制路径 0x03 | 20 次 / 0 | 22 次 / 0 | 0 个控制中断 |

- L2 连接 5 s 发出 0 B，键盘钻取和路径栏编辑通过。初始目录逐级回退并显示提示，手动跳转失败保留列表。1,000 项过滤耗时 1.00 ms，列表 IPC 为 0。
- 被动判定发送 0 个探测字节，温和探测只发 1 个回车。L2 五种忙碌状态均显示重试，租约期间输入按序执行，超过 4 KiB 有提示。不同串口及隔离进程重启后恢复 `serial:shared` 的收藏、最近与上次目录。
- L2、L3 均完成 0 B、1 B、256 KiB 文件传输及嵌套目录双向传输，SHA-256 均匹配。取消后原文件内容完整，两端临时文件已清理。屏蔽 gzip、stat、rz 后重走目录及收发操作，实机选用 ls 和无压缩 Base64。
- L2 损坏一个分片后自动重传成功。连续四次损坏返回 `chunk_retry_exhausted`，下载目标保持原内容。无进展 30.010 s 返回 `stalled`。模拟拔线 1 s 内显示断开提示与重试，看门狗恢复板端终端设置，重连后恢复列表。
- L3 操作前后 `pwd`、环境排序摘要、退出状态及 `stty -g` 一致，返回提示符后命令立即执行。已停止日志注入进程并验证 PID 退出。清理断言确认本轮 `/tmp/cpfb-l3-msKtxl` 已移除，板端无匹配的临时树，原 termios 与原提示符恢复；退出后 lsof 显示串口无持有者。

L3 的 100 项列表五次分别为 63.76、64.31、63.87、64.82、63.92 ms；512 项分别为 221.43、224.48、221.51、220.42、218.80 ms。

## R1-Fix-C 命令与退出状态

在仓库根目录执行，耗时为本工作区收尾实测墙钟时间（取整）。以下命令使用 Bash，`APP="$PWD/dist/coport-serial-fs/mac-arm64/Coport.app"`。插件预打包内层使用本机 npm 缓存的 Yarn Classic 和离线包缓存，通过临时 PATH 提供 yarn。已在隔离包中核对 13 个桌面内置插件及其生产依赖的 package.json，共 40 个包；另一个 tabby-web 仅参与 typings。首次 SSH/ADB 回归在渲染器等待删除操作时超时（退出 1），同一签名包与夹具复跑退出 0，原日志保留于 shells.log。

| 门禁命令 | 退出码 | 耗时 |
|---|---:|---:|
| `node scripts/coport/build-native.mjs` | 0 | 2 s |
| 逐个内置插件执行下列 typings 命令（14 个） | 0 | 10 s |
| `node scripts/build-modules.mjs` | 0 | 29 s |
| `node scripts/prepackage-plugins.mjs` | 0 | 4 s |
| `COPORT_ELECTRON_DIST=/Users/shenyue/project/coport-tabby/dist/coport-m0/electron COPORT_BUILD_OUTPUT="$PWD/dist/coport-serial-fs" ARCH=arm64 node scripts/build-macos.mjs` | 0 | 45 s |
| `codesign --verify --deep --strict "$APP"` | 0 | <1 s |
| `node scripts/coport/sim/build-fixtures.mjs` | 0 | 4 s |
| `node --test scripts/coport/sim/{serial-fs-protocol,serial-fs-demux,serial-arbitration,serial-fs-mcp,mcp-peer-uid}.test.cjs` | 0 | 30 s，32/32 |
| `npm run test:ssh-term` | 0 | 1 s，49/49 |
| `npm run test:unit` | 0 | <1 s，28/28 |
| `python3 -B scripts/coport/sim/wire_test.py "$APP"` | 0 | 9 s，6 个 MCP 工具契约、Swift 快照、会话上限及断线后零写入 |
| `python3 -B scripts/coport/sim/coport_shells.py "$APP"` | 0 | 24 s，SSH/ADB 与四种终端同窗 |
| `python3 -B scripts/coport/sim/serial_exec.py "$APP" all` | 0 | 48 s，原仿真 shell 的 MCP 执行回归 |
| 下列 L2 全场景命令 | 0 | 331 s，15/15 |
| 下列 L3 实机命令 | 0 | 79 s，9/9 |
| `./node_modules/.bin/eslint --ext ts */src */lib` | 0 | 21 s |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | <1 s |

```bash
node -e "import('./scripts/vars.mjs').then(async ({ builtinPlugins }) => { const { execFileSync } = await import('node:child_process'); for (const p of builtinPlugins) execFileSync('./node_modules/.bin/tsc', ['--project', p + '/tsconfig.typings.json'], { stdio: 'inherit' }); })"

node scripts/coport/sim/coport_serial_fs.mjs "$APP" \
  --scenario browse,fallback,filter,coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,fault,disconnect,restart,bench \
  --rate 11520

node scripts/coport/sim/coport_serial_fs.mjs "$APP" \
  --device /dev/cu.usbserial-A45P861Z --baud 921600 \
  --scenario coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,bench
```

## R2 增量核验与定向修复

R2 增量核验确认上表 F1–F11 的原审查场景全部关闭，同时发现 2 项 P1、2 项 P2 回归。按用户裁决 A 完成以下修复，以受影响的自动化回归作为进入 G3 的依据。

| 级别 | 用户可见问题 | 修复提交与定向证据 |
|---|---|---|
| P1 | 大文件上传在整文件校验期间提前锁定取消 | `6b982f43` 拆出可取消的 `verify` 并保留直接 `finish` 兼容路径。`9644436e` 在校验返回且再次确认未取消后才锁定提交。前端单测覆盖校验中取消、校验返回时取消、校验失败与提交期间取消。 |
| P1 | 目录下载先遇到指向同级真实目录的软链时，会漏下真实目录 | `9644436e` 改为按当前分支祖先链判环。串口顺序遍历与 SSH/ADB 风格并行遍历单测均核对别名和真实目录完整下载，并验证回指祖先的环会停止。 |
| P2 | 普通无环目录超过 64 层时下载静默截断 | `9644436e` 移除深度截断。两种遍历模式均核对第 70 层文件。 |
| P2 | 精简设备缺少 `readlink` 时，`ls` 降级列表丢失普通软链 | `6b982f43` 修复软链条目处理。协议测试覆盖缺少 `readlink` 的列表，打包回归另行覆盖缺少 `stat` 时的目录收发。 |

### R2-Fix-C 签名包与回归证据

G3 使用 `dist/coport-serial-fs/mac-arm64/Coport.app`（macOS arm64，ad-hoc，CDHash `5a284d3c06988a44baf25d45bb6a3f1cbcf14305`）。沿用上文 R1-Fix-C 构建命令、缓存 Yarn Classic 和隔离输出配置。包内含 13 个桌面插件，已核对串口及 SSH 插件打包后的 `dist/index.js` 与本轮编译输出逐字节一致。每项命令、退出码和耗时见工作区 `dist/m3-gates/r2-fix-c/results.jsonl`，同目录保留各项日志。

| 命令或门禁 | 退出码 | 实测结果 |
|---|---:|---|
| `build-native.mjs`、14 个插件 typings、`build-modules.mjs`、`prepackage-plugins.mjs` | 各 0 | 依次为 1.68、8.94、23.71、3.11 s |
| `build-macos.mjs`、`codesign --verify --deep --strict "$APP"` | 各 0 | 构建 37.71 s，严格验签 0.17 s |
| `build-fixtures.mjs`、五个主进程定向测试文件（同上表） | 各 0 | 夹具 2.62 s，测试 32/32，30.42 s |
| `npm run test:ssh-term`、`npm run test:unit` | 各 0 | 分别为 50/50、32/32，0.61、0.67 s |
| `python3 -B scripts/coport/sim/wire_test.py "$APP"` | 0 | 12.44 s，6 个 MCP 工具、Swift 字段兼容、断线后零写入 |
| `python3 -B scripts/coport/sim/coport_shells.py "$APP"` | 0 | 20.43 s，四种终端同窗及 SSH/ADB 面板回归 |
| `node scripts/coport/sim/coport_serial_fs.mjs "$APP" --scenario transfer,cancel,degrade` | 0 | 3/3，10.40 s。文件与嵌套目录往返哈希一致，覆盖面板上传校验后提交、直接 finish 兼容路径及 ls 降级。取消上传 318 ms、下载 321 ms，原文件内容保留。 |
| `./node_modules/.bin/eslint --ext ts */src */lib`、`node scripts/coport/check-upstream-diff.mjs` | 各 0 | 13.82、0.08 s；上游差异检查通过，150 个登记路径 |

本轮沿用 R1-Fix-C 的 115200／921600 吞吐测量，R2 两个修复提交保留原线协议与分片参数。

## G3（L4）真机人工操作清单

1. 打开本次构建的 `dist/coport-serial-fs/mac-arm64/Coport.app`，以 921600 连接参考板并进入 shell。让板上平时的后台日志继续输出。点 **Files**，依次浏览 `/` 和 `/usr/bin`，键入文件名片段并用方向键和回车选择。应能顺畅找到文件，终端里仍能看到正常日志。
2. 在可写的测试目录，从 Finder 拖入一个文件，待进度完成后再下载到另一个本地目录。面板应显示新文件，两份文件打开后内容一致。回到终端敲一条命令，应能立即看到结果，屏幕上没有文件传输编码。
3. 拖入一个大于 5 MiB 的文件，在确认框查看大小和预计耗时，先取消，再重试并选择继续。取消后目录保持原样，继续后能看到传输进度。下载这个大文件时也应先看到确认框。
4. 关闭文件面板，在串口运行 `top`，再点 **Files**。应看到忙碌或未就绪提示，`top` 仍正常运行。按 `q` 退出后点重试，应恢复浏览。

## G3 真机验收通过

用户确认上述 L4 清单 4/4 通过，涵盖持续日志下浏览与过滤、拖放收发后终端可用、大文件确认及取消、前台运行 `top` 时保持忙碌且退出后重试成功。人工验收使用 `dist/coport-serial-fs/mac-arm64/Coport.app`，CDHash 为 `5a284d3c06988a44baf25d45bb6a3f1cbcf14305`。原被测代码 `9644436e` 和交付记录 `0e6edb71`，rebase 后分别为 `ee25b4a8`、`1d757362`。

## Rebase 到 origin/main（4920e6ca）后全量回归

M0–M3 对应 `1c13c2c5`、`3c5c0b4b`、`072c8ac8`、`e74a60a3`。R1 对应 `0e4cc384`、`2e719dba`、`b1984bd0`。R2 对应 `9c333b46`、`ee25b4a8`、`1d757362`。本轮在 `1783f7c4033226612a24e5eb04250c81f2036c0b` 接入五组主进程 CI 测试，保留 360 px 工具栏的按钮顺序、可见范围和宽度断言。

按 R1-Fix-C 配置重建 Electron 原生依赖、Coport 原生组件、14 个插件 typings 和所有模块。使用缓存 Yarn Classic 预打包，并用本机 Electron 发行包生成 arm64 ad-hoc 签名应用。13 个桌面插件的 `dist/index.js` 对应本轮编译输出，生产依赖清单与预打包目录逐字节一致。应用 deep/strict 和内置 `coport-mcp` strict 验签均退出 0。新包 CDHash 为 `1ceff9ab80adbeac28ec28d4382356b27bc4d195`。

下表的 `APP="$PWD/dist/coport-serial-fs/mac-arm64/Coport.app"`。每次执行的原始输出和 `results.jsonl` 保存在工作区 `dist/m3-gates/post-rebase/`。

| 门禁 | 命令 | 退出码 | 秒 | 实测结果 |
|---:|---|---:|---:|---|
| 1 | `node scripts/coport/sim/build-fixtures.mjs` | 0 | 2.27 | 夹具构建通过 |
| 2 | `node --test scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs scripts/coport/sim/serial-fs-protocol.test.cjs scripts/coport/sim/serial-fs-demux.test.cjs scripts/coport/sim/serial-fs-mcp.test.cjs` | 0 | 30.46 | 43/43，仲裁、对端 UID、板端协议、分流、MCP 共存 |
| 3 | `npm run test:ssh-term` | 0 | 0.73 | 50/50 |
| 4 | `npm run test:unit` | 0 | 0.86 | 41/41，含 serialFileBackend.test.ts 和 serialReconnect.test.ts |
| 5 | `node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts` | 0 | 0.90 | 27/27，含 localDirectoryQuickOpen 的 11 项 |
| 6 | `python3 -B scripts/coport/sim/wire_test.py "$APP"` | 0 | 15.65 | 6 个 MCP 工具、Swift 字段一致，断开后写入 0 次 |
| 7 | `python3 -B scripts/coport/sim/coport_shells.py "$APP"` | 0 | 24.88 | SSH、ADB、本地 shell 和串口同窗，文件面板收发及重连通过 |
| 8 | `python3 -B scripts/coport/sim/serial_exec.py "$APP" all` | 0 | 55.32 | 239 项检查通过，使用私有 PTY 与 /bin/sh |
| 9 | `node scripts/coport/sim/coport_serial_fs.mjs "$APP" --scenario browse,fallback,filter,coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,fault,disconnect,restart --rate 11520` | 0 | 266.74 | 14/14，断开与重启通过，20 次释放，0 次控制中断 |
| 10 | `node scripts/coport/sim/serial_ux.mjs "$APP"` | 0 | 0.04 | 直接调用仅加载模块。另以 PR #5 的实际入口执行工具栏与重连，见下文 |
| 11 | `node scripts/coport/sim/local_folder_shell.mjs "$APP"` | 0 | 33.30 | PR #4 打包交互，Finder、目录快开、拖放、跨窗口同步与降级通过 |
| 12 | `./node_modules/.bin/eslint --ext ts */src */lib` | 0 | 15.92 | 0 错误，0 警告 |
| 13 | `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.09 | 204 个上游差异路径已登记 |

第 10 项的完整交互驱动为 `python3 -B scripts/coport/sim/coport_serial.py "$APP" --serial-ux`，耗时 59.20 s，退出 0。已连接状态的 360 px 工具栏内可见 Files、Disconnect、Reconnect，私有 PTY 拔插后恢复通信，保留滚屏历史。

本次重放覆盖模拟串口。沿用 R1-Fix-C 的 921600 实机和 115200 限速 PTY 吞吐、延迟及完整性结果。rebase 后的板端协议、脚本和帧分流实现与原被测代码逐字节一致，具体数值与环境见上文验收结果。
