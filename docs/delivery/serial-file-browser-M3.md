# 串口文件浏览器 M3 交付记录

2026-12-04，macOS arm64 隔离签名包通过 L0–L3。L2 覆盖 15 个场景，L3 在 FTDI 串口 `/dev/cu.usbserial-A45P861Z`（921600，8N1，无流控）运行 7 个场景。等待 dev-flow 统一独立审查，随后进入 G3。

分支为 `UberPrinz/serial_file_browser`，目标为 `main`，M3 起点为 `8ce868c72979dc80be9b0718aad2026eea448b01`。被测提交是首次添加本记录的提交，可在仓库根目录运行 `git log -1 --diff-filter=A --format=%H -- docs/delivery/serial-file-browser-M3.md` 取得完整 SHA。当前工作区的 `dist/m3-gates/` 保留收尾日志，其下以完整 SHA 命名的目录保存提交后复验的各命令输出及 `results.jsonl`。

## 交付改动

- 在原 PTY 夹具增加隔离 PATH、工具移除与恢复、按字节限速、10 行/s 编号日志和故障控制。关闭模拟串口时保留板端 shell，以验证看门狗自行恢复 termios。
- 新增打包版自动验收入口 `scripts/coport/sim/coport_serial_fs.mjs`。通过真实渲染器、主进程、隔离 MCP 和串口完成操作。实机只在本次创建的临时树内放置文件，退出前清理并核对终端。
- 修复温和探测写出回车后、写队列清空前误报线路忙的问题。断开的会话停止安排租约释放定时器。实测覆盖探测回车计数和断开后旧会话停止调度。

## 验收结果

吞吐按用户数据字节数除以整次上传或下载的墙钟时间计算，单位 KB/s 为 1,000 B/s。随机数据和可压缩数据各为 262,144 B。

| 测量项 | L2 · 115200（11520 B/s 仿真） | L3 · 921600 实机 | 门槛 |
|---|---:|---:|---|
| 随机下载 | 6.18 KB/s | 58.86 KB/s | ≥5 / ≥45 KB/s |
| 随机上传 | 9.15 KB/s | 77.28 KB/s | ≥4.5 / ≥40 KB/s |
| 可压缩下载 | — | 722.57 KB/s | ≥80 KB/s |
| 100 项 / 512 项列表 | — | 64.86 / 220.44 ms | ≤500 / ≤2,000 ms |
| 上传 / 下载中途取消 | 0.722 / 1.598 s | 0.496 / 0.879 s | 每次 ≤3.0 s |
| 后台日志 | 37/37 行 | 15/15 行 | 每个序号均到达显示字节流、终端画面和 MCP 读取的 headless 历史，协议泄漏 0 B |
| 租约释放 / 控制路径 0x03 | 20 次 / 0 | 18 次 / 0 | 0 个控制中断 |

- L2 连接 5 s 发出 0 B，键盘钻取和路径栏编辑通过。初始目录逐级回退并显示提示，手动跳转失败保留列表。1,000 项过滤耗时 1.60 ms，列表 IPC 为 0。
- 被动判定发送 0 个探测字节，温和探测只发 1 个回车。L2 五种忙碌状态均显示重试，租约期间输入按序执行，超过 4 KiB 有提示。不同串口及隔离进程重启后恢复 `serial:shared` 的收藏、最近与上次目录。
- L2、L3 均完成 0 B、1 B、256 KiB 文件传输及嵌套目录双向传输，SHA-256 均匹配。取消后原文件内容完整，两端临时文件已清理。屏蔽 gzip、stat、rz 后重走目录及收发操作，实机选用 ls 和无压缩 Base64。
- L2 损坏一个分片后自动重传成功。连续四次损坏返回 `chunk_retry_exhausted`，下载目标保持原内容。无进展 30.008 s 返回 `stalled`。模拟拔线 1 s 内显示断开提示与重试，看门狗恢复板端终端设置，重连后恢复列表。
- L3 操作前后 `pwd`、环境排序摘要、退出状态及 `stty -g` 一致，返回提示符后命令立即执行。已停止日志注入进程并验证 PID 退出。清理断言确认本轮 `/tmp/cpfb-l3-U0VRFl` 已移除，原 termios 与原提示符恢复。

## 命令与退出状态

在仓库根目录执行，耗时为本工作区收尾实测墙钟时间（取整）。以下命令使用 Bash，`APP="$PWD/dist/coport-serial-fs/mac-arm64/Coport.app"`。插件预打包内层使用本机 npm 缓存的 Yarn Classic 和离线包缓存，通过临时 PATH 提供 yarn。首次未提供 yarn 时脚本返回 0 而插件缺依赖，故最终验收同时核对安装日志、应用启动和 SSH/ADB 实际操作。

| 门禁命令 | 退出码 | 耗时 |
|---|---:|---:|
| `node scripts/coport/build-native.mjs` | 0 | 3 s |
| 逐个内置插件执行下列 typings 命令（14 个） | 0 | 11 s |
| `node scripts/build-modules.mjs` | 0 | 约 25 s |
| `node scripts/prepackage-plugins.mjs` | 0 | 3 s |
| `COPORT_ELECTRON_DIST=/Users/shenyue/project/coport-tabby/dist/coport-m0/electron COPORT_BUILD_OUTPUT="$PWD/dist/coport-serial-fs" ARCH=arm64 node scripts/build-macos.mjs` | 0 | 37 s |
| `codesign --verify --deep --strict "$APP"` | 0 | <1 s |
| `node scripts/coport/sim/build-fixtures.mjs` | 0 | 3 s |
| `node --test scripts/coport/sim/{serial-fs-protocol,serial-fs-demux,serial-arbitration,serial-fs-mcp,mcp-peer-uid}.test.cjs` | 0 | 3 s，27/27 |
| `npm run test:ssh-term` | 0 | <1 s，48/48 |
| `npm run test:unit` | 0 | 约 1 s，21/21 |
| `python3 -B scripts/coport/sim/wire_test.py "$APP"` | 0 | 9 s，6 个 MCP 工具契约、Swift 快照、会话上限及断线后零写入 |
| `python3 -B scripts/coport/sim/coport_shells.py "$APP"` | 0 | 20 s，SSH/ADB 与四种终端同窗 |
| `python3 -B scripts/coport/sim/serial_exec.py "$APP" all` | 0 | 52 s，原仿真 shell 的 MCP 执行回归 |
| 下列 L2 全场景命令 | 0 | 347 s，15/15 |
| 下列 L3 实机命令 | 0 | 62 s，7/7 |
| `./node_modules/.bin/eslint --ext ts */src */lib` | 0 | 13 s |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | <1 s |

```bash
node -e "import('./scripts/vars.mjs').then(async ({ builtinPlugins }) => { const { execFileSync } = await import('node:child_process'); for (const p of builtinPlugins) execFileSync('./node_modules/.bin/tsc', ['--project', p + '/tsconfig.typings.json'], { stdio: 'inherit' }); })"

node scripts/coport/sim/coport_serial_fs.mjs "$APP" \
  --scenario browse,fallback,filter,coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,fault,disconnect,restart,bench \
  --rate 11520

node scripts/coport/sim/coport_serial_fs.mjs "$APP" \
  --device /dev/cu.usbserial-A45P861Z --baud 921600 \
  --scenario coexist,env-intact,probe,transfer,cancel,degrade,bench
```

## G3（L4）真机人工操作清单

1. 打开本次构建的 `dist/coport-serial-fs/mac-arm64/Coport.app`，以 921600 连接参考板并进入 shell。让板上平时的后台日志继续输出。点 **Files**，依次浏览 `/` 和 `/usr/bin`，键入文件名片段并用方向键和回车选择。应能顺畅找到文件，终端里仍能看到正常日志。
2. 在可写的测试目录，从 Finder 拖入一个文件，待进度完成后再下载到另一个本地目录。面板应显示新文件，两份文件打开后内容一致。回到终端敲一条命令，应能立即看到结果，屏幕上没有文件传输编码。
3. 拖入一个大于 5 MiB 的文件，在确认框查看大小和预计耗时，先取消，再重试并选择继续。取消后目录保持原样，继续后能看到传输进度。下载这个大文件时也应先看到确认框。
4. 关闭文件面板，在串口运行 `top`，再点 **Files**。应看到忙碌或未就绪提示，`top` 仍正常运行。按 `q` 退出后点重试，应恢复浏览。
