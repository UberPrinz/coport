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
