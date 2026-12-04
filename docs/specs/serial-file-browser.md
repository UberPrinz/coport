# 串口文件浏览器（serial-file-browser）技术方案

交付分级：**L**。基线：`origin/main`（`19e81edc`）。本方案为已完成 G1/G2 全部关键决策、且阻塞前置预研 **P1/P2 已在实机全部准出** 的可实施定版方案，交付计划见 [docs/plans/serial-file-browser.md](../plans/serial-file-browser.md)。

## 需求与验收

目标：在 CoPort 串口标签页接入共享文件浏览面板（对齐 ADB 面板交互），让用户在不依赖网口/ADB、对目标板零预装零持久改动的前提下，直接浏览与收发嵌入式 Linux 串口设备上的文件；且在板端后台守护进程持续向 `/dev/console` 打印日志期间，无需停止后台程序即可随时浏览与传输，同时保持串口终端画面与滚屏历史干净。

范围：
- 串口工具栏新增 `Files` 开关，复用 `origin/main` 共享 `sftp-panel` 全部能力（目录浏览、文件/目录下载、文件/目录上传与拖拽上传、新建目录、删除、路径栏单击编辑、目录记忆/收藏/最近目录、直接输入即过滤与纯键盘钻取、目录不可读逐级回退）；
- 目标设备为已进入 Linux / POSIX 命令行（含 BusyBox 精简环境，零板端预装）的串口；
- 所有串口全局共用状态作用域 `serial:shared`（最近目录 20 条、收藏 50 条、上次目录，永不淘汰，重启保留）；
- 主进程线路租约与前置分流（静默隐藏面板命令与传输流、原样透传后台日志、租约期暂存 ≤ 4 KiB 人工输入释后回放、绝不发 `0x03` 打断用户程序）；
- 921600 高速压缩分片下载、16 KiB 原始二进制分片上传、单分片最多重传 3 次（共 4 次尝试）、30 s 无进展超时、> 5 MB 先确认后传输、≤ 3 s 零 `Ctrl-C` 取消清理及自动降级；
- 上游改动白名单登记与 L0–L4 全量验收。

不做：不支持 U-Boot / 裸机 MCU / MicroPython / 只读日志串口；不新增重命名、chmod 编辑、本地编辑自动回传或内置文本/日志预览器；不改变既有 MCP 6 工具（`open_serial`、`read_terminal`、`write_serial`、`prepare_shell`、`exec`、`get_view_state`）的入参、出参和错误码；不改变 SSH / ADB 文件面板既有行为。

交付计划：[docs/plans/serial-file-browser.md](../plans/serial-file-browser.md)（M0 前置预研已准出，M1–M3 构成完整 MVP）。单位约定：`KB/s` 按 `1024 B/s` 计量；串口线速按会话实际 `databits + parity + stopbits + 1`（8N1 为 10 bit/byte）计算。

| 需求与类型 | 条件与触发行为 | 用户视角可验证的通过标准（SMART） |
|---|---|---|
| 按需开启与目录浏览（SFB-1 · 功能行为） | 打开串口标签页；点击工具栏 `Files`；浏览目录、单击路径栏编辑、输入即过滤与键盘钻取；初始目录或手动跳转目录不可读 | 打开串口标签不向设备发送任何探测字符（0 字节）；点击 `Files` 后恢复上次串口目录（无历史时为 `/`），展示名称、大小与修改时间；鼠标与纯键盘钻取、路径栏单击编辑、输入即过滤正常；初始恢复路径不可读时逐级回退至可读父目录或 `/` 并给非阻塞提示，手动跳转不可读目录时提示错误并保留当前有效列表 |
| 后台日志不停机与终端画面静默共存（SFB-2 · 功能行为） | 板端后台守护进程持续/周期性向 `/dev/console` 打印日志期间，打开面板、浏览目录并收发文件 | 无需停止后台程序即可随时浏览与收发；面板内部命令、回显、列表与数据帧均不出现在串口终端窗口、滚屏历史与 MCP `read_terminal`（0 字节协议泄漏）；设备后台日志仍原样持续显示；操作结束后 `pwd`、环境变量、`$?` 与 `termios` 完全不变，可立即继续正常敲命令 |
| 温和探测与忙碌不打断（SFB-3 · 功能行为） | 后台日志把提示符顶走后点击 `Files`/「重试」；或串口未登录、运行全屏程序（`vi`/`top`）、前台持续输出（`tail -f`）、存在未回车人工输入、MCP AI 执行中 | 仅因后台日志顶走提示符且无未回车输入、非全屏时，点击 `Files`/「重试」可被动推断或轻探 1 个 `\r` 恢复提示符并列出目录；其他忙碌/未就绪场景明确提示「串口忙碌/未就绪」与「重试」按钮，控制路径向串口发送 `0x03` 次数为 0；租约期间用户在终端键入的内容暂存（≤ 4 KiB）并在释放后按序回放，工具栏显示占用提示，超 4 KiB 返回忙碌 |
| 文件与目录收发、新建、删除及取消清理（SFB-4 · 功能行为） | 文件/目录下载、上传（含拖拽）、新建目录、删除；传输中途取消；精简 BusyBox 缺少 `gzip`/`stat`/`rz` 环境 | 双向文件内容 SHA-256 100% 字节级一致；本地原子落盘，板端临时文件整文件校验通过后 `mv -f` 原子替换；取消在 ≤ 3.0 s 内中止并释放串口，控制路径发送 `0x03` 为 0，本地和板端无残留临时文件或损坏目标；缺 `gzip`/`stat`/`rz` 时自动降级完成全部操作 |
| 5 MB 大文件确认与日志穿插容错（SFB-5 · 功能行为） | 单文件 > 5 MB 发起下载或上传；浏览或分片传输中途遭遇后台日志穿插/分片损坏或链路停滞 | 单文件 > 5 MB（含目录传输中每个 > 5 MB 文件）在打开保存框或发起远端传输前弹窗显示大小与按当前波特率估算的耗时，点「取消」不占串口不建临时文件；噪声行自动滤除，受损分片自动重传（首传 + 最多 3 次重传，共 4 次尝试），恢复后完整交付；单分片连续 4 次尝试失败或 30 s 无合法协议进展时明确报错终止，不产生损坏目标 |
| 全局串口状态记忆与既有能力回归（SFB-6 · 功能行为） | 切换不同串口、重启应用；串口断线或重连；使用 SSH/ADB 面板与 MCP 串口 | 串口最近目录（上限 20）、星标收藏（上限 50）与上次目录在所有串口间全局共用（`serial:shared`）、永不淘汰，重启保留；串口断开或重连时面板清晰显示「串口已断开」与重试，不卡死 Loading；既有 SSH/ADB 文件面板与 MCP 6 工具回归无退化 |
| 响应延迟与吞吐量化标准（SFB-7 · 性能与规模） | 921600 参考设备（`/dev/cu.usbserial-A45P861Z`，Buildroot Linux 6.1）端到端实测；115200 仿真限速；1,000 条目本地过滤 | ① 列目录：≤ 100 项目录中位 ≤ 500 ms，500+ 项大目录 ≤ 2,000 ms；② 下载（≥ 256 KB 样本）：不可压缩数据 ≥ 45 KB/s，可压缩文件（gzip -1 比 ~4×）≥ 80 KB/s；③ 上传（≥ 256 KB 样本）：≥ 40 KB/s；④ 115200 仿真：不可压缩下载 ≥ 5 KB/s、上传 ≥ 4.5 KB/s；⑤ 1,000 条目本地键盘过滤单次 ≤ 16 ms 且 0 次远端请求 |
| 真机交互与观感人工验收（SFB-8 · L4 体验） | macOS 打包版 CoPort 连接实机，在后台日志持续打印下实操 | 用户亲手完成 `Files` 打开、浏览、拖拽上传、下载、静默观感核对、> 5 MB 取消与继续、运行 `top` 时忙碌提示验证，体验自然顺手 |

## 业界方案调研与选型依据

查证日期：`2026-12-04`。围绕零板端预装驱动、交互式控制台抗日志穿插分帧、无硬件流控高速上传/下载与终端静默四个核心问题检索一手资料与维护中实现：

| 候选方案与复用方式 | 可复用能力、适配成本与适用边界 | 成熟度及关键假设证据 | 来源及版本／查证日期 | 取舍依据 |
|---|---|---|---|---|
| Midnight Commander FISH / shell VFS（跨行业机制借鉴） | 零守护进程，通过远端 shell 执行 `ls`/`dd`/`head` 脚本并按协议状态行判结果；但假设独占无回显管道，未处理交互终端回显与 `/dev/console` 日志穿插 | 已有充分证据（mc 长期生产使用） | [MC shell VFS](https://github.com/MidnightCommander/mc/tree/master/src/vfs/shell) · 2026-12-04 | **借鉴其无代理子脚本模式**，补齐前置分流、回显隐藏、nonce 控制帧、分片校验重传与 `termios` 自动恢复 |
| GNU Emacs TRAMP inline base64/gzip（跨行业机制借鉴） | 在无 out-of-band 工具时经交互 shell 管道用 `gzip + base64` 编解码传文件；但在无流控串口下大段文本易受规范模式行限和回显拖慢 | 已有充分证据（Emacs 长期生产使用） | [GNU TRAMP Manual](https://www.gnu.org/software/tramp/) · 2026-12-04 | **采用其下行 `gzip -1c \| base64` 思路与 BusyBox 降级经验**；上行不用规范模式大段文本注入，改用原始二进制分片 |
| `lrzsz` (`rz`/`sz`) + Tabby 内置 `zmodem.js`（直接复用候选） | 8-bit 流式传输 + CRC32；但精简 BusyBox 无 `rz/sz`，`zmodem.js ^0.1.9` 长期未维护且位于渲染进程，`/dev/console` 后台日志易打断 ZMODEM 帧头，取消依赖 `Ctrl-X` 序列且默认写 CWD | 有条件可用（无法满足精简 BusyBox 必达与主进程共享架构） | [zmodem.js](https://github.com/FGasper/zmodemjs)、`tabby-terminal/src/features/zmodem.ts` · 2026-12-04 | **排除**：需维护双套上行协议且无法覆盖精简设备 |
| BusyBox `rx`（XMODEM）/ 板端 `sftp-server` / PPP / `python3` 代理 | XMODEM 128 B 停等在 921600 下吞吐 < 10 KB/s；`sftp-server`/PPP 违反零板端改动；`python3` 在精简设备缺失 | 已有充分证据（不满足项目硬约束） | [BusyBox 文档](https://busybox.net/downloads/BusyBox.html) · 2026-12-04 | **排除**（`python3` 不作为主路径，避免维护双栈） |
| Linux `tty` / `n_tty` 行规程语义（底层机制依据） | 规范模式 `N_TTY_BUF_SIZE = 4096`（macOS 1024）限制单行输入；`stty raw opost -echo -isig -ixon -ixoff -icrnl` 可实现全 256 字节空间原始二进制接收并保持日志输出换行；内核 `atomic_write_lock` 串行多写者单次 `write()` | **已通过 P1/P2 实机预研充分验证**（发现 BusyBox `ash` 需显式加 `read -t 10` 配合 `VTIME=100` 才可靠超时） | [termios(3)](https://man7.org/linux/man-pages/man3/termios.3.html)、[Linux 6.1 n_tty.c](https://github.com/torvalds/linux/blob/v6.1/drivers/tty/n_tty.c) · 2026-12-04 | **采用**：主进程线路租约 + 前置 `ConsoleDemux` + 临时子 Shell（多行短 Stage-2、`read -t 10` + `VTIME=100` 看门狗、16 KiB 原始二进制上传、32 KiB 压缩 Base64 下载） |

无现成组件同时满足“单串口交互控制台共享 + `/dev/console` 持续日志不中断 + 终端零刷屏 + 零板端预装 + 精简 BusyBox 降级”，因此自研轻量临时子 Shell 通道与主进程前置分流器，同时直接复用 CoPort 既有 `SFTPPanelComponent`、`FileBackend`、`FilePanelStateCoordinator` 与原子本地下载基础设施。

## 前置预研与准出标准（已通过）

G2-3 授权对两项阻塞假设在参考板 `/dev/cu.usbserial-A45P861Z`（Buildroot Linux 6.1.83 aarch64，BusyBox 1.35.0 ash，FTDI 921600 8N1 `-crtscts`）上完成了独立 PoC 实测，完整原始记录与每轮数据见 [docs/delivery/serial-file-browser-pre-research.md](../delivery/serial-file-browser-pre-research.md) 与 [scripts/coport/probe/serial_fs_poc.py](../../scripts/coport/probe/serial_fs_poc.py)。

### P1：静默共存与环境不变

假设：临时子 Shell 引导回显可被完整隐藏；协议行与 `/dev/console` 并发后台日志可无损分流；退出后 `pwd`/环境变量/`$?`/`termios` 零变化且无多余提示符；断流后板端可自动恢复。

### P2：921600 无硬件流控吞吐、完整性与零 Ctrl-C 取消

假设：无 RTS/CTS 硬件流控时，921600 下 32 KiB 分片压缩/裸 Base64 下载与 16 KiB 全 256 字节空间原始二进制上传的误码率可控（重传率 < 2%）且吞吐达标，零 `0x03` 中途取消 ≤ 3.0 s。

### 实测准出结论与对正式设计的 4 项定型修正

| 验证项 | 准出标准 | 实机实测结果（2026-12-04） | 判定 |
|---|---|---|---|
| P1 静默共存（50 轮 + 10 行/s 注入日志 + 真实 OTA） | 协议泄漏 0 B；注入日志 100% 逐字节完整透传 | 复测 50/50 轮：协议泄漏 **0 B**，注入日志 **438/438（100%）**；追加精确帧边界复核 **436/436（100%，含 199 行紧邻 OSC 6974 边界）** | **PASS** |
| P1 环境不变与重复提示符 | 初始 `$?=0` 与 `$?=42` 下 `pwd`/环境摘要/`$?`/`stty -g` 全一致；无日志时重复提示符 0 次 | 两组 4/4 全一致，无日志可见输出 **0 B**，重复提示符 **0 次** | **PASS** |
| P1 看门狗自恢复 | 主机静默断流后板端 ≤ 13 s 自动恢复原 `stty` 与提示符，发送 `0x03` 为 0 | 3 次实测：**10.3045 / 10.3146 / 10.3189 s**，均恢复原 `stty -g` 与可用 `# ` | **PASS** |
| P1 列目录延迟 | `/etc`（≤100 项）中位 ≤ 500 ms；`/usr/bin`（500+ 项）中位 ≤ 2,000 ms | `/etc`（48 项）中位 **51.92 ms**；`/usr/bin`（548 项）中位 **364.21 ms** | **PASS** |
| P2 随机下载（1 MiB，32 KiB Base64） | ≥ 45 KB/s，SHA-256 100%，重传率 < 2% | 中位 **61.23 KiB/s**，3/3 SHA-256 一致，重传 **0/32（0%）** | **PASS** |
| P2 文本下载（1 MiB 4.13× 压缩，32 KiB `gzip -1c` + Base64） | ≥ 80 KB/s，SHA-256 100%，重传率 < 2% | 中位 **217.09 KiB/s**，3/3 SHA-256 一致，重传 **0/32（0%）** | **PASS** |
| P2 随机上传（1 MiB 全 256 字节空间，16 KiB 原始二进制 `head -c`） | ≥ 40 KB/s，SHA-256 100%，重传率 < 2% | 中位 **76.70 KiB/s**，3/3 SHA-256 一致，重传 **0/64（0%）** | **PASS** |
| P2 零 `Ctrl-C` 取消（2 MiB 样本各 3 次） | 每次 ≤ 3.0 s，板端残留 0，控制 `0x03` = 0 | 下载取消中位 **0.827 s**（最慢 0.8301 s）；上传补零取消中位 **0.5247 s**（最慢 0.5256 s）；残留 0，控制 `0x03` = 0 | **PASS** |

预研直接暴露并定型了 4 项必须纳入正式实现的协议细节：
1. **多行短 Stage-2 载入**：单行超长 Stage-2 受限于规范模式 `MAX_CANON`（macOS 1024 B / Linux 4096 B），正式实现统一采用 Stage-1 关闭回显后限时逐行拼装（每行 < 256 B），读到完整结束哨兵后才执行；
2. **双保险板端看门狗**：仅靠 `stty min 0 time 100` 时 BusyBox `ash` 的 `read` 未在 10 s 返回 EOF，必须同时在命令循环使用 `read -t 10`（降级在不支持 `read -t` 的旧 shell 时由 `VTIME=100` 兜底）；
3. **64 项批量 `stat`**：逐项 fork `stat` 列 548 项需 2,445 ms（超门槛），正式实现必须每批最多 64 项合并调用 `stat`（降至 364 ms）；
4. **回显折行吸收**：BusyBox `ash` lineedit 在长 Stage-1 回显中插入 `CR CR LF` 折行控制符，`ConsoleDemux` 在 `echo` 模式下必须消费匹配回显子串的折行字符，确保 0 字节泄漏。

## 目标架构与影响范围

运行边界分为四端：外部 AI 进程（经 `mcp.sock`）、CoPort 主进程（单线程，物理串口、线路租约、前置分流、权威终端历史与持久化状态的唯一所有者）、渲染进程（Angular UI 与 `SFTPPanelComponent`）、目标板 Linux（零预装）。实线箭头表示调用与数据流方向，虚线箭头表示只读状态查询。

```mermaid
flowchart TB
    subgraph AIP["外部 AI 进程"]
        MCPC["MCP 客户端 + coport-mcp"]
    end
    subgraph MAIN["CoPort 主进程 app/lib/coport"]
        direction TB
        subgraph M1["协议接入层：鉴权、校验与路由"]
            MCPH["mcpHost.ts + mcpTools.ts<br/>MCP 六工具契约不变"]
            SIPC["serialIpc.ts<br/>coport-serial:* 视图与人工输入"]
            FIPC["serialFileIpc.ts<br/>coport-serial-fs:* 请求与传输句柄"]
            PSIPC["filePanelStateIpc.ts<br/>coport-file-panel-state:*"]
        end
        subgraph M2["会话编排层"]
            SESS["sessionManager.ts SerialSession<br/>读管线、代次、改速、生命周期"]
            FSVC["serialFileService.ts SerialFileService<br/>每代次操作队列、租约状态机、能力缓存、传输作业"]
            EXEC["serialExec.ts SerialExec<br/>MCP exec 与 prepare_shell"]
        end
        subgraph M3["线路与协议解析层"]
            HUB["serialHub.ts SerialHub<br/>写队列 64 KiB、输入仲裁、线路租约、人工暂存 4 KiB"]
            DEMUX["consoleDemux.ts ConsoleDemux<br/>回显折行隐藏、OSC 6974 协议提取、日志透传、收尾判定"]
            PW["promptWatch.ts PromptWatch<br/>最近提示符文本与写序号"]
            HEAD["headlessTerminal.ts + history.js<br/>权威画面、逻辑行历史、重连快照"]
            BSCR["boardScript.ts + boardProtocol.ts<br/>Stage-1/2 脚本、命令构造、降级链、帧解析与哈希"]
        end
        DEV["serialDevice.ts<br/>bindings-cpp 单一 fd"]
        STORE[("userData/coport-file-panel-state.json<br/>含全局 serial:shared")]
    end
    subgraph REN["渲染进程"]
        direction TB
        STAB["tabby-serial SerialTabComponent<br/>Files 入口、租约状态提示"]
        PANEL["tabby-ssh SFTPPanelComponent<br/>目录导航、过滤、收藏、传输调度"]
        SFB["tabby-serial SerialFileBackend<br/>实现 FileBackend、>5 MB 预确认"]
        SSES["tabby-serial SerialSession 代理"]
    end
    subgraph BOARD["目标板 Linux（零预装）"]
        direction TB
        CON["/dev/console n_tty<br/>termios、回显、按 write 串行"]
        USH["用户交互 shell ash/bash"]
        SUB["临时子 shell 租约<br/>( ... ) 内 read -t 10 分派循环"]
        DAEMON["后台守护进程日志"]
        TOOLS["既有工具 stat/ls/dd/head/gzip/base64/sha256sum/md5sum/sed/stty"]
    end
    MCPC -->|"MCP stdio 经 mcp.sock"| MCPH
    MCPH -->|"exec / prepare_shell"| EXEC
    MCPH -->|"write_serial enqueue"| HUB
    MCPH -->|"read_terminal"| HEAD
    EXEC -->|"enqueue exec 源"| HUB
    EXEC -.->|"hub.leased 判忙"| HUB
    SSES <-->|"coport-serial:*"| SIPC
    SIPC -->|"enqueue human"| HUB
    SFB -->|"invoke coport-serial-fs:*"| FIPC
    FIPC -->|"coport-serial-fs:state 事件"| STAB
    FIPC --> FSVC
    FSVC -->|"acquireLease / leaseWrite / releaseLease"| HUB
    FSVC -->|"installDemux / removeDemux"| SESS
    FSVC -.->|"就绪状态"| PW
    FSVC --> BSCR
    HUB -->|"write"| DEV
    DEV -->|"设备原始字节"| SESS
    SESS -->|"原始字节"| DEMUX
    DEMUX -->|"协议帧回调"| FSVC
    DEMUX -->|"仅透传字节"| HEAD
    DEMUX -->|"仅透传字节"| EXEC
    HEAD -.->|"当前行"| PW
    SESS -->|"output 事件 仅透传"| SIPC
    STAB --> PANEL
    PANEL --> SFB
    PANEL -->|"coport-file-panel-state:op"| PSIPC
    PSIPC --> STORE
    DEV <-->|"UART 921600 8N1"| CON
    CON <--> USH
    CON <--> SUB
    DAEMON -->|"write"| CON
    SUB --> TOOLS
```

源码定位与设计提议：
- 已有模块：`app/lib/coport/{sessionManager,serialHub,serialExec,serialIpc,headlessTerminal,promptTracker,mcpTools,filePanelStateIpc}.ts`、`app/lib/coport/history.js`、`app/lib/index.ts`、`tabby-serial/src/{api.ts,index.ts,components/serialTab.component.*}`、`tabby-serial/package.json`、`tabby-ssh/src/{api/fileBackend.ts,components/sftpPanel.component.ts,utils/filePanelState.ts,index.ts}`、`tabby-adb/src/adbFileBackend.ts`。
- 拟新增模块（设计提议）：主进程 `app/lib/coport/{consoleDemux,promptWatch,boardProtocol,boardScript,serialFileService,serialFileIpc}.ts`；渲染端 `tabby-serial/src/serialFileBackend.ts`。
- 跨层与进程边界：`tabby-ssh` 在 `scripts/vars.mjs` 中已位于 `tabby-serial` 之前，`tabby-serial` 可直接声明 `tabby-ssh` peerDependency 复用 `TabbySSHModule` 与 `FileBackend`；本地原子下载沿用 `tabby-electron/src/services/platform.service.ts` 既有的 `atomicDownloads = true` 机制（主进程 `coport-adb:fs:reserve-local` 已在应用启动时常驻注册）。

### 关键架构取舍（G2-1 / G2-2 已裁决）

| 取舍维度 | 最小改动方案（未采用）：扩展 `SerialExec` `__cp` + Base64 + `Ctrl-C` | 架构优化方案（**G2-1 采用**）：线路租约 + 前置分流 + 临时子 Shell |
|---|---|---|
| 需求覆盖 | 需改写用户 `PS1` 并注入 `__cp`（违反环境不变）；每操作污染历史；规范模式行限与回显使静默和 40 KB/s 上传风险高 | 全覆盖 SFB-1 ~ SFB-8，已在 P1/P2 实机全项准出（上传 76.7 KiB/s、泄漏 0 B） |
| 架构收益 | 与 MCP `SerialExec` 状态机紧耦合 | 文件通道与 MCP/人工输入解耦；`ConsoleDemux` 与协议编解码零 Electron 依赖、可充分单测 |
| 改动范围与成本 | 改动少，但后续排错和维护成本高 | 主进程新增 6 个独立职责模块，对 `SerialHub`/`SerialSession`/`SerialExec`/`SFTPPanelComponent` 仅做小幅增量扩展 |
| 风险与验证 | `Ctrl-C` 取消存在误中断进程风险 | 全程零 `0x03` 取消 + `read -t 10`/`VTIME=100` 自恢复；P1/P2 实机已闭环 |

G2-2 确认的关键行为决策：
1. **租约期人工键入策略**：暂存 ≤ 4 KiB 并在租约释放后按序回放（走正常 `enqueue` 仲裁），工具栏实时提示「文件操作占用中，键入将稍后发送」；累计超过 4 KiB 拒绝新键入并返回 `busy`。
2. **分片重传口径**：单分片失败（哈希不符、帧缺失/畸形、数据行非法）最多重传 3 次，即 `MAX_CHUNK_ATTEMPTS = 4`（首传 1 次 + 3 次重传均失败即终止）。
3. **> 5 MB 确认时机**：由 `SFTPPanelComponent` 调用 `FileBackend.confirmLargeTransfer` 在打开保存框（下载）或发起远端 `push`（上传）之前触发；目录收发对每个 > 5 MB 文件单独确认。

### 租约状态机与关键约束

状态所有者：`SerialFileService`（每 `SerialSession` 代次懒创建一个实例，会话关闭时中止全部作业）。

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> checking: 面板请求入队
    checking --> idle: 硬拒绝 busy 或 not_ready
    checking --> probing: 被动推断失败且 probe=true
    probing --> idle: 1.5s 内无提示符 not_ready
    probing --> bootstrapping: 出现提示符
    checking --> bootstrapping: 被动推断就绪并同步 acquireLease
    bootstrapping --> handshaking: 收到 CoPoRt-FB1 发送多行 Stage-2
    bootstrapping --> aborting: 1.5s 无 ack
    handshaking --> leased: 收到 R 帧并缓存能力位图
    handshaking --> aborting: 2s 无 R 帧
    leased --> leased: 串行执行队列操作，每 4s 发 k 保活
    leased --> releasing: 队列空闲 500ms 或面板关闭
    leased --> aborting: 30s 无合法协议进展或断线
    releasing --> settling: 收到 Z 帧
    releasing --> aborting: 2s 无 Z 帧
    settling --> idle: 收尾提示符判定完成并 releaseLease
    aborting --> idle: 释放隐藏回显、removeDemux、releaseLease
```

必须维持的 5 项不变量：
1. **分流先于 headless 与视图**：`SerialSession.read()` 在 `terminal.ingest`、`rememberDisplayFrame`、`emit('output')`、`exec.receive` 之前调用 `demux.push(bytes)`；当透传字节为 0 时不写 headless、不发 `output`、不增 `seq`，但仍必须调用 `hub.consumeBytesAheadOfInterrupt(rawCount)` 与 `watch()` 维持读写泵送。
2. **单车道独占与竞态消除**：就绪检查的最后一步与 `hub.acquireLease(owner)` 必须在同一同步事件循环片段内完成，避免与 MCP/人工写入交错。租约期间 `SerialExec.runningOperation()` 因 `hub.leased === true` 立即返回 `terminal_busy`（`reason: 'executing'`）；MCP `write_serial` 与 `changeBaudRate` 返回 `busy`；`HeadlessTerminal` 发出的 `terminal` 源自动应答在租约期间静默丢弃。
3. **就绪判定顺序**：
   - 硬拒绝（同步）：会话断开→`channel_lost`；`SerialExec` 活动/准备中→`busy/ai_executing`；`hub.humanInputPending` 或遗留半行→`busy/user_input_pending`；写队列非空或待发中断→`busy/line_busy`；全屏→`not_ready/fullscreen`；当前行匹配 `/login:|password:/i`→`not_ready/not_logged_in`。
   - 被动推断（0 字节）：`PromptWatch` 在每次解析后若光标行匹配 `PROMPT_LINE`（`/[#$] *$/`，由 `serialExec.ts` 单一导出）记录 `{ text, writeSeq }`；若 `hub.writeSeq` 未变，说明之后无任何写入、仅后台日志顶走提示符→直接就绪；若最近 1.5 s 内有写入则先被动等待 ≤ 1.5 s。
   - 温和探测：仅 `open({ probe: true })`（用户显式点 `Files` 或「重试」）且硬条件全部通过时，以独立 `probe` 源发送单个 `\r`（不隐藏），1.5 s 内出现 `PROMPT_LINE`→就绪，否则 `not_ready/not_at_prompt`。严禁发送 `0x03`。
4. **控制台分流（`ConsoleDemux`）规则**：
   - `echo` 模式：按 Stage-1 文本逐字节前缀匹配并隐藏（吸收 BusyBox lineedit 在长行中插入的 `CR CR LF` 折行）；不匹配的外来完整行（含日志）透传；行 `CoPoRt-FB1` 置 `ready=true` 并隐藏；`ack` 后到 `R` 帧前仅透传外来完整行；超时中止时将已缓冲的未匹配回显释放，避免吞掉真实错误。
   - `framed` 模式：任意位置识别 `ESC]6974;<N>;...BEL` 控制帧（`R`/`C`/`D`/`E`/`Z`）；识别 `<T>L ` 列表行（标签前如有无换行外来前缀先透传）；在 `C`..`D` 分片括号内识别合法编码数据行（以 `<T>:` 开头，后接 base64/hex 编码。每次租约的四位随机十六进制 N 生成保留标签 `<T> = @<N>@`，只有当前标签标识载荷。裸 `:QUJD` 等日志逐字节透传。无换行日志可紧邻该标签）；其他字节一经排除协议前缀即流式透传（单行缓冲上限 600 B）。
   - `settle` 模式：收到 `Z` 帧后等待 ≤ 300 ms 捕获退出后的提示符；仅当“租约开始时光标在提示符行末”且“租约期间透传字节为 0”且清理后文本匹配原提示符时**抑制**并调用 `releaseLease({ promptRestored: true })`，否则**透传**新提示符。
5. **板端零持久改动与能力降级**：
   - Stage-1 先保存 `stty -g` 并安装退出恢复 trap，再关闭回显，每行以 `read -t 10` 等待，缺少 `-t` 时临时使用非规范模式与 `VMIN=0, VTIME=100`。仅完整读到 `CoPoRt-FB2` 才执行脚本，超时或 EOF 丢弃已接收内容并恢复终端。
   - ACK、R、Z 分别有 1.5、2、2 秒应答时限。主机从驱动写出完成起，另计本次命令的线上时间（字节数 × bitsPerByte / baudrate），提前收到应答即可继续。
   - Stage-2（多行，每行 < 256 B，以 `CoPoRt-FB2` 结束）：执行 `stty raw opost -echo -isig -ixon -ixoff -icrnl -iexten min 0 time 100 || exit 9; exec 2>/dev/null`，启用 `read -t 10`（降级无 `-t` 时由 `VTIME=100` 兜底）读取 `<N> <q> <fn> ...`，非 `<N>` 行或 `<N> Q` 或 10 s 超时立刻退出并执行 `stty "$S"; o Z; exit $R`；
   - 能力探测在每代次首次 `R` 帧完成并缓存（支持环境变量 `COPORT_SERIAL_FS_DISABLE_TOOLS` 屏蔽指定工具以测试降级）：
     - 列目录时逐名过滤 CR/LF 后按 64 项调用 `stat` 或 GNU、BusyBox、通用 `ls -ldn`。降级列表也跳过目标文本含 CR/LF 的软链。成功应答携带跳过数，主机记录非零计数。
     - 下载编码：`gzip -1c | base64`（按扩展名/内容自动跳过已压缩文件如 `.gz`/`.xz`/`.zip`/`.jpg`/`.png`/`.mp4`）→ `base64` → `uuencode -m -` → `hexdump`/`od`；
     - 上传接收：`head -c N` 原始二进制 → `dd iflag=fullblock bs=N count=1` → `base64 -d`（缺 `head`/`fullblock` 时降级文本 Base64）；
     - 哈希校验：分片 `md5sum`→`sha1sum`→`sha256sum`→`cksum`；整文件 `sha256sum`→`md5sum`→`sha1sum`→`cksum`。

### 传输参数与取消策略

| 参数 | 配置 | 依据 |
|---|---|---|
| 下载分片 `B` / 窗口 | ≥ 460800：`32 KiB`；≥ 230400：`16 KiB`；≥ 115200：`4 KiB`；≤ 4800：256 B；4801–9600：512 B；其余低速：1 KiB；≤ 19200 每批 1 片，按需读取；更高速每批 2 片、最多预排 1 批；主机已校验缓冲 ≤ 4 片 | P2 实测 921600 下随机 61.23 / 压缩 217.09 KiB/s；取消排空实测 0.83 s（≤ 3 s） |
| 上传分片 | ≥ 460800：`16 KiB`；≥ 115200：`4 KiB`；更低：`1 KiB`；停等确认；主机暂存 ≤ 2 片形成背压 | P2 实测 921600 下全 256 字节空间 76.70 KiB/s、0% 重传；补零取消实测 0.52 s（≤ 3 s） |
| 重试与超时 | 同分片最多重传 3 次（`MAX_CHUNK_ATTEMPTS = 4`）；下载按 go-back-N 从受损片重拉；无合法协议进展 30 s 终止；非传输单命令 10 s | SFB-5 |
| 整文件校验与原子性 | 下载仅接受普通文件（允许软链指向普通文件）。对 size=0 的 /proc、/sys 常规伪文件每片只取一次有界快照，以实际字节数判 EOF。流式边校验边供 `read` 推进进度条，全部收齐核对板端 `f` 整文件哈希（`/proc`/`/sys` 等 size=0 伪文件仅分片校验），通过后 `read` 返回空切片触发平台 `completeDownload()` 原子 `rename`；上传在准备与提交时分别检查目标，仅接受新路径或现有普通文件，拒绝软链与特殊节点。写同目录 `.coport-upload-<uuid>.tmp`（列表中隐藏），`h` 核对整文件哈希一致后按目标原权限（若有）`chmod` + `mv -f` 原子替换 | SFB-4 |
| 零 `Ctrl-C` 取消 | 下载：停止预排，排空当前窗口后发 `<N> Q`；上传发出 `v` 后等待板端实际提交结果；此前取消以零字节补齐当前正在接收的分片使其返回状态码 74 丢弃，再发 `z` 删除临时文件与 `<N> Q` | 全程 0 个 `0x03`，P2 实测最慢 0.83 s |
| > 5 MB 估算公式 | 阈值 `5 * 1024 * 1024` B（5 MiB）；估算秒数 `size * w / (baudrate / bitsPerByte * eta)`：上传 `w=1.01, eta=0.80`，下载 `w=1.49, eta=0.85`（并注明可压缩文件会更快） | SFB-5 |

每 76 个 Base64 字符对应 57 B 原始数据，行前缀 `@<N>@:` 占 7 B，加 CRLF 共 85 B，下载线长倍率约为 `85/57 = 1.49`。以 M0 实机随机下载中位数 61.23 KiB/s 按行开销折算，新格式在 921600 下约 57 KiB/s，按波特率比例在 115200 下约 7.1 KiB/s。两项为估算，M3 实测判定 SFB-7。

### 影响范围

| 模块与文件 | 变更内容 |
|---|---|
| `app/lib/coport/serialHub.ts` | 新增线路租约（`acquireLease`/`leaseWrite`/`releaseLease`/`leased`）、`writeSeq` 与租约期 ≤ 4 KiB 人工输入暂存回放；租约期丢弃 `terminal` 源、拒绝他源与 `enqueueUrgent` |
| `app/lib/coport/sessionManager.ts` | `SerialSession.read()` 在 headless 之前接入 `ConsoleDemux` 并更新 `PromptWatch`；每代次懒创建 `SerialFileService` 并在 `close()` 中止；租约中 `changeBaudRate` 返回 `busy` |
| `app/lib/coport/serialExec.ts` | `runningOperation()` 计入 `hub.leased`；导出单一事实源 `PROMPT_LINE` |
| `app/lib/index.ts` | 注册 `installSerialFileIpc(serial)` 并在 `will-quit` 安全清理全部活动传输 |
| `app/lib/coport/{consoleDemux,promptWatch,boardProtocol,boardScript,serialFileService,serialFileIpc}.ts` | 新增主进程分流、提示符观测、协议编解码、板端脚本构造、串口文件服务与 IPC 处理器 |
| `tabby-ssh/src/api/fileBackend.ts`、`components/sftpPanel.component.ts`、`utils/filePanelState.ts`、`index.ts` | 导出 `SERIAL_FILE_PANEL_SCOPE = 'serial:shared'`（非 `ssh:` 前缀天然永不淘汰）；`FileBackend` 新增 3 个可选成员 `confirmLargeTransfer`、`sequentialFolderDownload`、`closedMessage` |
| `tabby-serial/src/serialFileBackend.ts`、`api.ts`、`index.ts`、`components/serialTab.component.{ts,pug,scss}`、`package.json` | 新增 `SerialFileBackend`、工具栏 `Files` 按钮与租约状态提示、`<sftp-panel>` 挂载、公开 `generationId`/`baudrate` 与 `tabby-ssh` peer 依赖 |
| `scripts/coport/sim/build-fixtures.mjs`、`shell_device.py`、`coport_serial_fs.mjs`、`docs/coport/upstream-changes.md` | 扩展构建夹具、L0–L3 测试与上游改动白名单登记 |

### 根因日志与可观测设计

主进程日志统一前缀 `[coport-serial-fs]`，每条必带 `gen`（代次前 8 位）、`lease`（nonce）、`q`、`op`：

| 关键节点 | 必带定位上下文 | 级别与脱敏约束 |
|---|---|---|
| 就绪判定与探测 | `result`（ready/rejected）、`basis`（passive/probe/reason）、`writeSeqDelta`、当前行脱敏摘要（总长度 + 末 16 字符） | `INFO`（通过）/ `WARN`（拒绝）；不记录完整命令行内容 |
| 租约状态迁移 | `from -> to`、`durationMs`、`ackMs`/`readyMs`/`settleMs`、能力位图 | `INFO`（正常）/ `WARN`（超时与中止） |
| 分流统计 | `hiddenBytes`、`passthroughBytes`、`passthroughLines`、`settleDecision`（suppressed/passed/mismatch） | `DEBUG`（常规）/ `WARN`（echo 中止释放） |
| 传输与重传 | `direction`、`size`、`encoding`、`chunkIndex`、`attempt`、`failReason`（hash/malformed/missing/timeout）、`throughputKBps`、`fileHashMatch` | `INFO`（起止汇总）/ `WARN`（重传与降级）/ `ERROR`（终止）；严禁记录文件内容或上传载荷 |
| 外部边界失败 | `code`、`reason`、`boardStatus`、`stderrSummary`（≤ 256 B） | `ERROR` / `WARN` |

## 交互过程

### 场景一：用户点击 Files 首次打开并列目录（后台日志穿插）

触发条件：串口已连接，shell 空闲但后台 OTA 日志已把提示符顶走；覆盖被动推断、两段引导、批量列目录与自动释放。

```mermaid
sequenceDiagram
    actor U as 用户
    participant ST as 渲染／SerialTabComponent
    participant PN as 渲染／SFTPPanelComponent
    participant FB as 渲染／SerialFileBackend
    participant FI as 主／serialFileIpc
    participant FS as 主／SerialFileService
    participant HB as 主／SerialHub
    participant DX as 主／ConsoleDemux
    participant BD as 板／交互shell与临时子shell
    U->>ST: 点击工具栏 Files
    ST->>PN: 挂载面板 stateScope=serial:shared
    PN->>FB: session.openSFTP()
    FB->>FI: invoke coport-serial-fs:open {generation, probe:true}
    FI->>FS: open(probe=true)
    FS->>FS: 硬检查通过，PromptWatch 核对 writeSeq 未变
    FS->>HB: acquireLease(owner) 同步
    FS->>DX: installDemux(echo, STAGE1)
    FS->>HB: leaseWrite(STAGE1 + LF)
    BD-->>DX: STAGE1 回显(含折行) + 后台日志行 + CoPoRt-FB1
    DX-->>ST: 仅透传后台日志行（coport-serial:output）
    FS->>HB: leaseWrite(多行短 STAGE2 + CoPoRt-FB2)
    BD-->>DX: OSC 6974 R 帧 + 能力位图
    FI-->>FB: {capabilities, baudrate, bitsPerByte}
    PN->>FB: readdir(上次目录或 /)
    FB->>FI: invoke coport-serial-fs:list {generation, path}
    FS->>HB: leaseWrite(N q l path)
    BD-->>DX: 64 项批量 stat 列表行 + 穿插日志行 + E 帧(count)
    DX->>FS: 列表行与 E 帧（日志行实时透传至终端）
    FS-->>FI: Entry[]（条目数校验一致）
    FI-->>PN: 渲染文件列表
    FS->>HB: 队列空闲 500ms 后发送 N Q
    BD-->>DX: OSC 6974 Z 帧 + 用户 shell 提示符
    DX->>DX: 租约期间有日志透传，提示符透传
    FS->>HB: releaseLease，按序回放暂存人工输入
```

### 场景二：忙碌拒绝、未就绪与温和探测

触发条件：用户点击 `Files` 或面板「重试」；覆盖硬拒绝与 1 个 `\r` 温和探测分支。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PN as 渲染／SFTPPanelComponent
    participant FI as 主／serialFileIpc
    participant FS as 主／SerialFileService
    participant EX as 主／SerialExec
    participant HB as 主／SerialHub
    participant BD as 板／交互shell
    U->>PN: 点击 Files 或 重试
    PN->>FI: invoke coport-serial-fs:open {generation, probe:true}
    FI->>FS: open(probe=true)
    alt MCP exec 执行中
        FS->>EX: runningOperation() 为真
        FS-->>PN: busy / ai_executing（显示忙碌与重试）
    else 存在未回车人工输入或写队列忙
        FS->>HB: humanInputPending 或队列非空
        FS-->>PN: busy / user_input_pending 或 line_busy
    else 全屏或 login/password 提示
        FS-->>PN: not_ready / fullscreen 或 not_logged_in
    else 被动推断失败且硬条件通过
        FS->>HB: enqueue 单个 CR（probe 源，可见）
        alt 1.5s 内出现 PROMPT_LINE
            BD-->>FS: 返回新提示符
            FS-->>PN: 进入引导并返回就绪
        else 1.5s 无提示符（如 tail -f）
            FS-->>PN: not_ready / not_at_prompt（0 个 0x03）
        end
    end
```

### 场景三：> 5 MB 大文件下载（先确认后弹保存框、分片压缩与单片重传）

触发条件：用户点击下载一个大小 > 5 MB 的远端文件。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PN as 渲染／SFTPPanelComponent
    participant FB as 渲染／SerialFileBackend
    participant PL as 渲染／PlatformService
    participant FI as 主／serialFileIpc
    participant FS as 主／SerialFileService
    participant DX as 主／ConsoleDemux
    participant BD as 板／临时子shell
    U->>PN: 点击下载文件（size > 5 MiB）
    PN->>FB: confirmLargeTransfer('download', name, size)
    FB->>U: showMessageBox（大小 + 波特率估算耗时）
    alt 用户取消
        FB-->>PN: false（不弹保存框、0 IPC、不占串口）
    else 用户继续
        FB-->>PN: true
        PN->>PL: startDownload(name, mode, size, atomic=true)
        PL-->>PN: FileDownload（同目录临时文件）
        PN->>FB: download(path, transfer)
        FB->>FI: invoke coport-serial-fs:pull {generation, path, size}
        FI->>FS: 入队、取得租约、stat 获取快照大小
        FI-->>FB: {id, size}
        FS->>BD: N q g path 0 2 32768 gz|b64（最多预排 1 批）
        BD-->>DX: C 帧 + 带租约标签的数据行 + 穿插日志行 + D 帧(rawlen, hash)
        DX->>FS: 提取分片并透传日志至终端
        FS->>FS: 解码解压并校验分片哈希
        opt 分片受损
            FS->>BD: go-back-N 重拉该片（最多重传 3 次，共 4 次尝试）
        end
        loop 流式消费直至 EOF
            FB->>FI: invoke coport-serial-fs:read {id}
            FI-->>FB: Uint8Array（已校验，实时推进进度条）
            FB->>PL: transfer.write(bytes)
        end
        FS->>BD: N q f path size（整文件哈希核对）
        FI-->>FB: read 返回空 Uint8Array(0)
        FB->>PL: transfer.completeDownload()（原子 rename）
        FB->>FI: invoke coport-serial-fs:close {id}
    end
```

### 场景四：原始二进制上传与零 Ctrl-C 补零取消

触发条件：用户上传或拖拽文件（> 5 MB 先经 `confirmLargeTransfer`），上传中途点击取消。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PN as 渲染／SFTPPanelComponent
    participant FB as 渲染／SerialFileBackend
    participant FI as 主／serialFileIpc
    participant FS as 主／SerialFileService
    participant HB as 主／SerialHub
    participant BD as 板／临时子shell
    U->>PN: 上传或拖拽文件
    PN->>FB: confirmLargeTransfer('upload', name, size)
    PN->>FB: upload(path, transfer)（setPendingCommit=true）
    FB->>FI: invoke coport-serial-fs:push {generation, path, size}
    FS->>BD: N q p tmp target（清扫旧 .tmp 并建空 tmp）
    BD-->>FS: E q 0
    FI-->>FB: {id}
    loop 每 16 KiB（≤2 片背压）
        FB->>FI: invoke coport-serial-fs:write {id, bytes}
        FS->>HB: leaseWrite(N q w tmp len md5 + 原始二进制载荷)
        BD-->>FS: E q 0 或 E q 74（重传，最多 3 次）
    end
    alt 用户中途取消
        U->>PN: 点击取消
        FB->>FI: invoke coport-serial-fs:close {id}
        FS->>HB: 零字节补齐当前未满 16 KiB 分片
        BD-->>FS: E q 74（自动丢弃受损分片）
        FS->>BD: N q z tmp tmp.c 随后 N Q
        BD-->>FS: E q 0 与 Z 帧（恢复 stty 与提示符）
        FI-->>FB: close 返回（≤ 3.0 s，0 个 0x03）
    else 正常结束
        FB->>FI: invoke coport-serial-fs:verify {id}
        FS->>BD: N q h tmp（此时仍可取消）
        FI-->>FB: 整文件哈希匹配
        FB->>FI: invoke coport-serial-fs:finish {id}
        FS->>BD: N q v tmp target 原子 mv
        BD-->>FS: E q 0
        FI-->>FB: finish 成功，transfer 标记完成
    end
```

### 场景五：传输中串口断开与重连

触发条件：USB 拔出或用户点击工具栏 `Disconnect`。

```mermaid
sequenceDiagram
    participant SS as 主／SerialSession
    participant FS as 主／SerialFileService
    participant FI as 主／serialFileIpc
    participant FB as 渲染／SerialFileBackend
    participant PN as 渲染／SFTPPanelComponent
    participant BD as 板／临时子shell
    SS->>FS: close(reason) 中止全部排队与在途作业
    FS-->>FI: 所有挂起请求返回 channel_lost
    SS-->>FB: coport-serial:ended {generation}
    FB-->>PN: closed$ 触发，显示 closedMessage（串口已断开）与重试
    BD->>BD: read -t 10 / VTIME=100 静默超时，trap 恢复 stty 并退出子 shell
    PN->>FB: 用户重连后点击重试，重新绑定新 generation 调 open(probe=true)
```

## 交互协议

### 公共约定

- **传输与鉴权**：渲染进程通过 `ipcRenderer.invoke('coport-serial-fs:<op>', args)` 调用主进程；主进程校验调用方为有效 `BrowserWindow` 且 `event.senderFrame === event.sender.mainFrame`，且 `generation` 必须为该 `webContents` 当前挂接的视图代次（复用 `serialIpc` 视图归属检查）。
- **响应封装**：成功 `{ ok: true, result }`；失败 `{ ok: false, error: { code, message, retryable, reason?, details? } }`。二进制数据使用 `Uint8Array` 结构化克隆。
- **传输句柄生命周期**：`id` 为 UUID，归属创建它的 `webContents`，单窗口并发句柄上限 16；窗口销毁、渲染进程崩溃、主 frame 非原地导航或应用 `will-quit` 时自动触发 `close(id)` 并清理临时文件。
- **路径约束**：所有远端路径须为绝对 POSIX 路径、有效 UTF-8、不含 `NUL`/`CR`/`LF`、字节长度 ≤ 4096。列表返回自动排除 `.`、`..` 与 `.coport-upload-*`。

`Entry` 结构：

| 字段 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `name` | string | 是 | 文件/目录基名 | UTF-8，非法字节替换 `U+FFFD` |
| `fullPath` | string | 是 | 规范绝对路径 | 以 `/` 开头 |
| `isDirectory` | boolean | 是 | 是否目录 | `(mode & 0o170000) === 0o040000`（软链接为其自身类型） |
| `isSymlink` | boolean | 是 | 是否符号链接 | `(mode & 0o170000) === 0o120000` |
| `mode` | number | 是 | POSIX `st_mode` | `ls` 降级由权限串换算 |
| `size` | number | 是 | 字节数 | 非负整数 |
| `modified` | number | 是 | 修改时间（Unix 秒） | 未知时为 `0`，渲染端转为 `Date` |

### 功能：主进程串口文件 IPC（`coport-serial-fs:*` 与 `coport-serial-fs:state`）

场景：渲染进程 `SerialFileBackend` 驱动主进程 `SerialFileService` 完成探测、浏览、增删与流式收发，并向工具栏推送租约占用状态。

| op | 请求 body（无 Header/path/query） | 成功响应 `result` |
|---|---|---|
| `open` | `{ generation: string, probe: boolean }` | `{ capabilities: { list: 'stat'\|'ls-gnu'\|'ls-bb'\|'ls', down: 'gzip+b64'\|'b64'\|'uu'\|'hex'\|'od', up: 'head'\|'dd-fullblock'\|'base64', chunkHash: 'md5'\|'sha1'\|'sha256'\|'cksum', fileHash: 'sha256'\|'md5'\|'sha1'\|'cksum', missing: string[] }, baudrate: number, bitsPerByte: number }` |
| `list` | `{ generation: string, path: string }` | `Entry[]` |
| `stat` | `{ generation: string, path: string }` | `Entry`（跟随符号链接 `stat -L`） |
| `readlink` | `{ generation: string, path: string }` | `string` |
| `realpath` | `{ generation: string, path: string }` | `string` |
| `mkdir` / `rmdir` / `unlink` | `{ generation: string, path: string }` | `null` |
| `pull` | `{ generation: string, path: string, size: number }` | `{ id: string, size: number \| null }`（板端快照大小；`/proc` 等伪文件为 `null`） |
| `read` | `{ id: string }` | `Uint8Array`（1–262,144 B；长度为 0 表示 EOF 且整文件校验通过） |
| `push` | `{ generation: string, path: string, size: number }` | `{ id: string }` |
| `write` | `{ id: string, bytes: Uint8Array }`（1–262,144 B） | `null`（写入主进程 ≤ 2 片背压队列后返回） |
| `verify` | `{ id: string }` | `null`（板端临时文件与主机累计哈希匹配，此阶段可用 `close` 取消） |
| `finish` | `{ id: string }` | `null`（未校验时先执行可取消的整文件校验，随后按原子 `mv -f` 的实际结果返回） |
| `close` | `{ id: string }` | `null`（幂等；中止传输并清理两端后返回，≤ 3 s） |

主→渲染推送事件 `coport-serial-fs:state`（仅发往当前挂接该代次的 `webContents`）：
`{ generation: string, lease: 'idle' | 'acquiring' | 'leased' | 'releasing', transfer: boolean, deferredInputBytes: number }`。

#### 错误码与调用方处理

| `code` | `reason` | `retryable` | 触发条件 | 调用方处理 |
|---|---|---|---|---|
| `channel_lost` | — | false | 串口断开/代次失效/视图未挂接 | 触发 `closed$`，面板显示离线态与重试 |
| `busy` | `user_input_pending` / `ai_executing` / `line_busy` | true | 就绪硬拒绝或租约冲突 | 保留现有列表（或进入错误态），显示「串口忙碌」与重试 |
| `not_ready` | `not_at_prompt` / `fullscreen` / `not_logged_in` / `bootstrap_failed` | true | 无提示符、全屏、未登录或引导超时 | 显示「串口未就绪」与重试，不发 `0x03` |
| `unreadable_directory` | `unreadable_directory` | false | 目录不存在、无权限或非目录（板端码 2/13/20） | `isDirectoryUnavailable` 返回 `true`，触发初始回退或手动跳转保底 |
| `remote_error` | `not_found` / `permission_denied` / `exists` / `is_directory` / `unsupported_file_type` / `not_empty` / `no_space` / `read_only` / `failed` | false | 板端命令执行失败 | 弹出错误通知，保留当前列表 |
| `missing_tool` | — | false | 必需能力均缺失（`details.tools` 列出缺失项） | 通知用户板端缺少所需工具 |
| `transfer_failed` | `chunk_retry_exhausted` / `stalled` / `verify_mismatch` / `source_changed` | true | 分片 4 次失败、30 s 无进展或整文件校验不符（两端已清理） | 取消传输并提示错误，用户可重新发起 |
| `cancelled` | — | false | 已调用 `close` | 静默结束 |
| `timeout` | — | true | 非传输命令 10 s 无进展 | 通知超时并允许重试 |
| `invalid_argument` | — | false | 路径或参数非法 | 拒绝调用并记录错误 |

#### 场景处理规则

| 场景 | 处理规则 |
|---|---|
| 传输中租约中断 | 确定失败，本地原子下载删除临时文件，板端旧 `.coport-upload-*.tmp` 在下次同目录 `p` 时清扫 |
| `v`（原子 `mv`）发出后断线 | 属结果不确定：返回 `channel_lost`，不自动重试，由用户重连后核对目标文件大小/时间决定 |
| 重复 `close(id)` | 幂等复用首次清理 promise，不重复写串口 |
| 旧租约迟到字节/帧 | 非当前 `nonce` 的控制帧不会被新 `ConsoleDemux` 识别为数据，不会污染新请求 |
| 并发面板操作 | `SerialFileService` 按代次维护串行队列；目录下载由 `sequentialFolderDownload=true` 避免内部 `readdir` 与 `download` 并行争抢 |

#### 短调用示例

```json
// 请求：ipcRenderer.invoke('coport-serial-fs:open', ...)
{ "generation": "39CEFB1D-DAEE-4764-A0A6-7BADA091482D", "probe": true }

// 成功响应
{
  "ok": true,
  "result": {
    "capabilities": { "list": "stat", "down": "gzip+b64", "up": "head", "chunkHash": "md5", "fileHash": "sha256", "missing": [] },
    "baudrate": 921600,
    "bitsPerByte": 10
  }
}

// 典型失败响应（MCP AI 正在执行）
{
  "ok": false,
  "error": { "code": "busy", "reason": "ai_executing", "message": "Serial shell is busy: ai_executing", "retryable": true }
}
```

### 内部契约：`SerialHub` 线路租约与 `FileBackend` 可选扩展

`app/lib/coport/serialHub.ts` 新增成员：
```ts
get leased (): boolean
writeSeq: number
acquireLease (owner: symbol): void
leaseWrite (owner: symbol, data: Buffer): Promise<void>
releaseLease (owner: symbol, opts: { promptRestored: boolean }): void
```
- `acquireLease`：若已关闭抛 `channel_lost`；若存在待写队列、`inputOwner`、`orphanedInput`、`pendingInterrupt`、`interruptReserved` 或已租出抛 `busy`。
- 租约期间 `enqueue`：`terminal` 源静默丢弃；`human` 源追加至暂存缓冲（累计上限 `4096` B，超限抛 `busy`）；其他源与 `enqueueUrgent` 抛 `busy`；`fencePromptEvidence` 暂停。`releaseLease` 解除租约，按 `promptRestored` 恢复提示符状态并按序回放暂存 `human` 字节。

`tabby-ssh/src/api/fileBackend.ts` 新增可选成员（对 `SFTPSession` 与 `AdbFileBackend` 100% 向后兼容）：
```ts
readonly closedMessage?: string
readonly sequentialFolderDownload?: boolean
confirmLargeTransfer?: (direction: 'upload' | 'download', name: string, size: number) => Promise<boolean>
```

## 对外协议变更

比较基线：`origin/main`（`19e81edc`）。所有变更加入同一应用构建同步发布，无跨版本数据迁移。

| 接口／字段／行为 | 变更类型 | 变更前 | 变更后 | 哪一方如何适配 |
|---|---|---|---|---|
| MCP 六工具入参、出参、错误码 | 不变 | `app/lib/coport/mcpTools.ts` 现行契约 | 保持一致 | 无需适配 |
| MCP `exec`/`prepare_shell` 忙碌触发条件 | 修改（语义） | 仅因全屏/未准备/执行中返回 `terminal_busy` | 文件面板租约期间亦返回 `terminal_busy`（`details.reason = 'executing'`） | MCP 客户端按既有 retryable 语义重试 |
| MCP `write_serial` 忙碌触发条件 | 修改（语义） | 仅因他方半行输入返回 `busy` | 文件面板租约期间亦返回 `busy` | MCP 客户端按既有 retryable 语义重试 |
| `read_terminal`、`coport-serial:output`、attach 快照 | 修改 | 包含物理串口全部字节 | 租约期间面板协议与回显被前置滤除，仅含透传字节（后台日志原样保留） | 无需适配 |
| `coport-serial:input` | 修改 | 立即入队或返回 `busy` | 租约期间暂存 ≤ 4 KiB 并在释放后按序回放，超限返回 `busy` | 渲染端工具栏监听状态事件给出提示 |
| `coport-serial:update-baudrate` | 修改 | 无租约互斥 | 租约期间返回 `busy` | 渲染端既有错误通知直接提示 |
| `coport-serial-fs:*` 与 `coport-serial-fs:state` | 新增 | 此前不存在 | 见“交互协议”章节完整定义 | `tabby-serial` 新增 `SerialFileBackend` 与 `SerialTabComponent` 消费 |
| 持久化状态作用域 `serial:shared` | 新增 | 此前不存在 | 沿用 `coport-file-panel-state.json` `version 1` 结构，永不淘汰 | `tabby-ssh` 导出 `SERIAL_FILE_PANEL_SCOPE` |
| `FileBackend.{closedMessage,sequentialFolderDownload,confirmLargeTransfer}` | 新增（可选） | 此前不存在 | 可选扩展，缺省保持原 SFTP/ADB 行为 | `SFTPPanelComponent` 按可选能力调用，`SerialFileBackend` 实现 |

## 验收矩阵

以下为计划验证（M0 的 P1/P2 预研已通过，应用实现尚未执行）。级别：L0 静态与单元／L1 主机集成／L2 仿真环境／L3 真实设备·脚本驱动／L4 真实设备·人工操作。

| 用户场景／验收项 | 级别（重型加注 `[重测·收尾]`） | 自动化入口（L0–L3） | 用户视角通过标准与证据 |
|---|---|---|---|
| 板端脚本构造、参数转义、能力降级链与帧编解码 | L0 | `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/serial-fs-protocol.test.cjs`（提议新增） | 特殊字符路径（空格/引号/中文/`$`/反引号）正确转义、含 CR/LF/NUL 被拒；全工具与精简降级链选型正确；gzip+b64/b64/uu/hex/od 与 4 种哈希校验通过；退出码 0 |
| 控制台前置分流：回显折行隐藏、协议提取与日志原样透传 | L0 | `node --test scripts/coport/sim/serial-fs-demux.test.cjs`（提议新增） | 覆盖回显任意字节日志穿插、CR-CR-LF 折行、帧边界相邻日志、无换行粘连、类 base64 日志与收尾提示符抑制/透传；透传流 0 字节泄漏且日志 100% 保留；退出码 0 |
| 线路租约与人工暂存回放、AI 及终端应答仲裁 | L0 | `node --test scripts/coport/sim/serial-arbitration.test.cjs`（扩展既有测试） | 既有仲裁断言全过；租约中 human ≤ 4 KiB 暂存释后按序回放、超 4 KiB 返回 `busy`、`terminal` 源丢弃、MCP 源与 urgent 返回 `busy`；退出码 0 |
| 全局串口状态作用域 `serial:shared` 与 20/50 上限永不淘汰 | L0 | `npm run test:ssh-term`（扩展 `tabby-ssh/test/filePanelNavigation.test.ts`） | 超过 50 个 SSH 作用域淘汰时 `serial:shared` 不受影响；最近 20、收藏 50 去重裁剪正确；1,000 条目过滤 P95 ≤ 16 ms；退出码 0 |
| > 5 MB 预确认与耗时估算、取消 0 IPC 与目录顺序下载 | L0 | `node --import ./scripts/test-register.mjs --test "tabby-{terminal,electron,serial}/test/*.test.ts"`（提议新增 `tabby-serial/test/serialFileBackend.test.ts`） | ≤ 5 MiB 不弹窗、> 5 MiB 在保存框/传输前弹窗；921600/115200 估算与公式一致；点取消 IPC 计数为 0 且不创建本地文件；退出码 0 |
| MCP 六工具契约不变与租约期错误映射 | L1 | `python3 -B scripts/coport/sim/wire_test.py`（既有）+ `node --test scripts/coport/sim/serial-fs-mcp.test.cjs`（提议新增） | 六工具 schema/响应与既有快照逐字一致；租约中 `exec`/`prepare_shell` 返回 `terminal_busy/executing`，`write_serial` 返回 `busy`，`read_terminal` 0 泄漏 |
| 打开串口 0 探测、按需开启 Files 与目录浏览/过滤/回退 | L2 | `node scripts/coport/sim/coport_serial_fs.mjs "$bundle" --scenario browse,fallback,filter`（提议新增） | 连接后 5 s PTY 收到 0 字节；点 Files 显示正确列表；纯键盘钻取、路径编辑、过滤（0 远端请求）及初始不可读逐级回退/手动不可读保留列表全通过 |
| 后台持续日志不停机下浏览收发、终端静默与环境不变 | L2 + L3 | `coport_serial_fs.mjs --scenario coexist,env-intact`（L3 加 `--device /dev/cu.usbserial-A45P861Z --baud 921600`） | 10 行/s 注入日志期间完成浏览与双向传输；终端画面、headless 历史与 `read_terminal` 协议泄漏 0 B，注入日志 100% 完整；前后 `pwd`/`env`/`$?`/`stty -g` 100% 一致 |
| 温和探测、五类忙碌不打断与租约期人工键入回放 | L2 + L3 | `coport_serial_fs.mjs --scenario probe,busy,deferred-input` | 被动推断 0 字节或温和探测仅发 1 个 `\r` 恢复；未登录/全屏/`tail -f`/未回车输入/AI 执行中提示忙碌与重试，控制路径 `0x03` 次数为 0；租约期键入释后正确执行 |
| 文件与目录双向收发、拖拽、新建、删除与零 Ctrl-C 取消清理 | L2 + L3 | `coport_serial_fs.mjs --scenario transfer,cancel` | 0 B/1 B/256 KiB/嵌套目录双向 SHA-256 100% 一致，原子替换；取消每次 ≤ 3.0 s，两端无临时残留，控制 `0x03` = 0 |
| 精简 BusyBox 缺 `gzip`/`stat`/`rz` 自动降级 | L2 + L3 | `coport_serial_fs.mjs --scenario degrade`（L2 移除垫片；L3 通过 `COPORT_SERIAL_FS_DISABLE_TOOLS` 与受限环境验证） | 缺失 `gzip`/`stat`/`rz` 下浏览、下载、上传、新建、删除全通过且 SHA-256 一致，日志记录降级路径 |
| 日志穿插受损分片重传、4 次失败与 30 s 无进展终止 | L2 | `coport_serial_fs.mjs --scenario fault` | 单次受损自动重传交付；连续 4 次失败报 `chunk_retry_exhausted`、停滞 30 s 报 `stalled`，两端均不残留损坏文件 |
| 断线重连恢复、全局状态重启保留与 SSH/ADB 既有回归 | L2 | `coport_serial_fs.mjs --scenario disconnect,restart` + 既有 `coport_shells.mjs` / `coport_shells.py` | 断线 1 s 内显示「串口已断开」与重试，重连可恢复；跨串口共享收藏与目录重启保留；SSH/ADB 全量回归通过 |
| 921600 实机延迟与吞吐及 115200 限速吞吐基准 | L2 + L3 `[重测·收尾]` | `coport_serial_fs.mjs --scenario bench`（L3 实机 921600；L2 限速 115200） | 921600：≤ 100 项 ≤ 500 ms、500+ 项 ≤ 2,000 ms；随机下载 ≥ 45 KB/s、压缩下载 ≥ 80 KB/s、上传 ≥ 40 KB/s；115200：不可压缩下载 ≥ 5 KB/s、上传 ≥ 4.5 KB/s；保存统计 JSON |
| 静态规范、全包构建、签名打包与上游白名单门禁 | L0 `[重测·收尾]` | `npm run lint`、`npm run build`、`node scripts/coport/check-upstream-diff.mjs` | 退出码均为 0，全部改动路径均已登记 |

### 人工验收项（L4 · 用户视角）

| 用户场景 | 无法脚本化原因 | 用户动作 | 预期体验与 agent 判定依据 |
|---|---|---|---|
| 打包版 CoPort 实机串口文件面板综合体验 | 真实 macOS 打包应用、物理 FTDI 串口、Finder 真实拖拽及“终端画面不刷屏”主观观感需人确认 | 安装本次构建的 `Coport.app`，连接 `/dev/cu.usbserial-A45P861Z`，在板端后台日志持续输出下：① 点开 `Files` 浏览 `/` 与 `/usr/bin` 并敲字过滤；② 从 Finder 拖入文件上传并点击下载一个文件；③ 对 > 5 MB 文件分别体验取消与继续；④ 在串口打开 `top` 后点 `Files` 观察忙碌提示 | 用户确认终端只见后台日志无刷屏乱码、交互流畅、弹窗与忙碌提示清晰；agent 核对构建提交 SHA、主进程 `[coport-serial-fs]` 日志（泄漏计数 0、哈希全一致、控制 `0x03` = 0）及端到端文件哈希 |
