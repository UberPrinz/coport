# 串口文件浏览器 M1 交付记录

## 交付范围

主进程在串口既有写队列上仲裁文件租约，并在 headless 终端与 MCP 历史之前分流接收字节。每代次的文件服务负责提示符观测、温和探测、板端脚本、能力降级、分片窗口、校验重传、原子上传与取消。文件 IPC 复用串口视图的所有权与失效信号，在窗口退出和应用退出时清理句柄。

分支为 `UberPrinz/serial_file_browser`。起点为 `2b76432d23709667f98a38c62fee1314b7513487`。终点是首次加入本记录的 M1 提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/delivery/serial-file-browser-M1.md` 取得完整 SHA。

## 内部协议偏差

M0 使用裸冒号标识分片数据。日志也可打印 `:QUJD`，无论载荷与日志出现的先后顺序如何，同一载荷都能通过分片哈希。协调方确认 M1 使用每次租约的四位十六进制随机值 N，保留 `@<N>@:` 给编码数据，沿用 `@<N>@L ` 给列表。普通冒号行完整透传。单测把标签、数据、日志和结束提示符拆到单字节输入并比对输出。

76 个 Base64 字符连同标签和 CRLF 共 85 B，对应 57 B 原始数据。规格按 1.49 倍线长更新下载耗时公式。基于 M0 的 921600 / 115200 吞吐折算约为 57 / 7.1 KiB/s，最终实测归 M3。

## 验证证据

2026-12-04，在仓库根目录计量各子进程从启动到退出的墙钟时间。夹具先构建，随后并行运行定向测试、主进程打包、静态检查与白名单检查。

| 命令 | 退出码 | 耗时 | 结果 |
|---|---:|---:|---|
| `node scripts/coport/sim/build-fixtures.mjs` | 0 | 1.811 s | 原生组件与测试夹具编译完成 |
| `node --test scripts/coport/sim/serial-fs-protocol.test.cjs scripts/coport/sim/serial-fs-demux.test.cjs scripts/coport/sim/serial-arbitration.test.cjs scripts/coport/sim/serial-fs-mcp.test.cjs scripts/coport/sim/mcp-peer-uid.test.cjs` | 0 | 3.526 s | 27 项通过，失败、取消、跳过均为 0 |
| `./node_modules/.bin/webpack --config app/webpack.config.main.mjs` | 0 | 4.372 s | tabby-main 编译成功 |
| `./node_modules/.bin/eslint --ext ts app/lib` | 0 | 3.889 s | 无诊断 |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.206 s | 相对 54869e10 的 142 个路径均在登记范围 |

本机测试以生成的 Stage-2 运行 Bash 子进程，将其输出接回主进程文件服务。三种上传降级各传输并回读 70,003 B 随机文件，校验原子提交、取消清理、单次损坏重传和连续四次损坏终止。macOS 下用适配函数提供 GNU stat 格式和 termios 测试边界。独立接收测试覆盖 BusyBox 折行、标签边界、保留日志、提示符收尾；MCP/IPC 测试覆盖租约错误映射、主 frame 与代次归属、16 句柄上限及清理。

## 下一阶段

由编排方派发 M2 渲染端面板接入，下载耗时估算使用修订后的 1.49 倍线长。打包应用、实机吞吐及用户体验按计划在 M3 与 G3 验收。
