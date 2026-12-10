# Coport

**人机共享串口 MCP 调试终端 — 面向嵌入式工程师的一体化桌面 Shell。**

[English](README.md) · [Releases](https://github.com/UberPrinz/coport/releases) · [路线图](#路线图) · [开发指南](HACKING.md)

Coport 让 **Claude Code、Cursor、Codex 与工程师共用同一串口** 协同调试硬件，不再互相抢口。你可以一边盯着板卡实时日志、手动敲命令，一边让 AI 通过写入仲裁安全读写同一串口；还能在不中断后台串口日志、零板端预装的前提下直接浏览与收发设备文件，并在同一个零遥测桌面应用里统一使用串口、ADB、SSH/SFTP、Telnet 与本地终端。

> **当前支持平台：** 首发支持 **macOS Apple Silicon (`arm64`)**，采用 ad-hoc 签名。Windows / Linux 跨平台支持见 [#11](https://github.com/UberPrinz/coport/issues/11)，Apple Developer 公证签名与 Homebrew Cask 分发见 [#10](https://github.com/UberPrinz/coport/issues/10)。

![Coport 人机共享串口、写入仲裁与串口文件浏览器演示](docs/assets/coport-demo.gif)

*功能演示（基于 Coport 与真实 `coport-mcp` 在模拟串口环境实抓）：*
1. **人机共享串口** — 工程师串口控制台（`115200` 8N1）与 Claude Code 通过 `open_serial` 共用同一端口（`reused: true`），零 `port_busy` 抢口冲突。
2. **写入仲裁保护** — 工程师键入半行未回车命令时，AI 调用 `write_serial` 被写入仲裁安全拦截（`code: "busy"`），绝不在线路上拼串。
3. **无缝接力执行** — 工程师回车完成后，AI 指令自动顺滑执行，无需断连重连。
4. **零侵入串口文件浏览器** — 点击串口工具栏 **Files**，免板端预装浏览与传输文件，后台 `/dev/console` 日志持续输出且终端画面不刷屏。

## 核心能力

- **人机共享串口与写入仲裁** — 共享串口让 Coport 标签页与多个 MCP 客户端共用同一个物理串口连接（按 `st_rdev` 归并别名设备节点）。行级写入仲裁防止人工输入与 AI 指令在线路上互相拼接，保留人工 `Ctrl+C` 最高接管权，断连后终端历史仍可读。
- **零侵入串口文件浏览器** — 串口文件浏览器可直接通过串口在嵌入式 Linux Shell 上浏览、键盘过滤、收藏与双向传输文件；无需在开发板预装任何服务端，持续刷向 `/dev/console` 的后台日志不停机且不冲乱终端画面。
- **ADB Shell 与文件面板** — 内置设备终端与文件面板，支持上次目录保值、收藏、最近目录与输入即过滤。请先安装 Android Platform Tools 并在设备上授权 ADB。
- **SSH/SFTP 与 Telnet** — 提供完整的远程终端、集成 SFTP 文件浏览与传输，以及基于 OSC 1337 的远程工作目录检测。
- **本地终端与 Finder 集成** — 支持应用内目录速开（`⌘-O`）、标签栏拖拽文件夹、在串口/ADB 旁智能右侧分屏，以及启用 Shell 集成后的 macOS Finder 右键快速操作。
- **内置本机 MCP 服务** — `Coport.app` 内置原生 `coport-mcp` stdio 桥接程序，通过 `0600` 权限且校验对端 UID 的 Unix Socket（`mcp.sock`）与主进程通信；应用未运行时自动后台无窗拉起。
- **零遥测与离线可用** — 零遥测、无 Mixpanel、无 Sentry、无云端同步，实验室与离线环境均可安全使用。

## 方案对比

| 能力维度 | Coport | 原版 Tabby | 独立 `serial-mcp` 服务 |
|---|---|---|---|
| 人工 GUI 终端与 AI MCP **共用同一串口** | 支持（单 fd，`st_rdev` 归并） | 不支持（无 MCP） | 不支持（独占串口，人机互相抢口） |
| 写入仲裁与人工半行保护 | 支持（冲突返回 `busy`，`Ctrl+C` 人工优先） | 不适用 | 不支持 |
| 零侵入串口文件浏览器（免板端预装） | 支持（前置分流，后台日志不停机） | 不支持 | 不支持 |
| ADB Shell + 文件面板 + MCP `exec` 自动优先 ADB | 支持 | 不支持 | 不支持 |
| SSH/SFTP、Telnet 与本地终端（Finder + 智能分屏） | 支持 | 支持（SSH/Telnet/Local） | 不支持 |
| 零遥测、无云端同步 | 支持 | 默认含统计/Sentry/Tabby Web 入口 | 通常支持 |
| Tabby 插件市场兼容 | 支持（`tabby-plugin`） | 支持 | 不适用 |

## macOS 安装

在 [Coport Releases](https://github.com/UberPrinz/coport/releases) 下载 `arm64` DMG 或 ZIP，将 `Coport.app` 拖入 `/Applications`。每次发布均附带 `SHA256SUMS.txt`，启动前建议校验：

```sh
shasum -a 256 -c SHA256SUMS.txt
```

### 首次启动放行说明（ad-hoc 签名）

当前版本采用 **ad-hoc 签名**（Bundle ID：`io.github.uberprinz.coport`；Apple 公证签名与 Homebrew Cask 见 [#10](https://github.com/UberPrinz/coport/issues/10)）。macOS 可能对下载的归档附加隔离标记（quarantine）并在首次打开时拦截。校验 `SHA256SUMS.txt` 确认产物可信后，可通过任一方式放行：

1. 先尝试打开一次 `/Applications/Coport.app`，再前往 **系统设置 → 隐私与安全性 → 仍要打开**。
2. 或在终端手动移除隔离属性：

```sh
xattr -dr com.apple.quarantine /Applications/Coport.app
```

如需从源码构建并安装到本机，运行 `npm run coport:install`。环境要求与打包命令见[开发指南](HACKING.md)。

## MCP 客户端

将 Coport 安装到 `/Applications` 后，直接使用包内的 stdio 服务（`/Applications/Coport.app/Contents/MacOS/coport-mcp`）连接本机 Coport；若应用尚未启动，桥接程序会自动在后台拉起。

**Claude Code**

```sh
claude mcp add --transport stdio coport -- /Applications/Coport.app/Contents/MacOS/coport-mcp
```

**Cursor** — 将以下配置加入项目的 `.cursor/mcp.json` 或用户目录的 `~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "coport": {
      "command": "/Applications/Coport.app/Contents/MacOS/coport-mcp"
    }
  }
}
```

**Codex**

```sh
codex mcp add coport -- /Applications/Coport.app/Contents/MacOS/coport-mcp
```

旧配置中传给 `coport-mcp` 的 `--tabby` 参数仍然兼容。

## MCP 工具清单

Coport 通过 stdio 对外暴露 6 个 MCP 工具：

| 工具名 | 核心参数 | 行为与说明 |
|---|---|---|
| `open_serial` | `path`（必填）、`baud`（`115200`）、`dataBits`（`8`）、`parity`（`none`）、`stopBits`（`1`）、`flowControl`（`none`） | 打开或加入共享串口会话并绑定当前 MCP 连接。按 `st_rdev` 归并符号链接/设备别名；参数一致时复用已有会话（`reused: true`），参数不一致时返回 `config_conflict`。 |
| `read_terminal` | `after_line`、`max_lines`（`1..2000`，默认 `200`）、`wait_ms`（`0..10000`，默认 `0`） | 读取已提交终端行、当前未换行内容 `current_line` 及 `fullscreen` 状态。断连后历史仍可读；传入 `after_line` 时可用 `wait_ms` 增量等待新输出。 |
| `write_serial` | `data`（必填）、`encoding`（`utf8` \| `hex`，默认 `utf8`） | 经写入仲裁向已绑定串口发送 1–65,536 字节原始数据。若人工或其他来源存在未提交半行，则返回 `busy`（发送 0 字节）。 |
| `prepare_shell` | *（无参数）* | 在空闲 `#` 或 `$` 提示符上准备串口 `exec` 所需的标记。调用前需先 `read_terminal` 确认提示符；拒绝全屏程序、未提交人工输入及续行提示符，绝不自动执行。 |
| `exec` | `command`（必填）、`timeout_ms`（`1000..600000`，默认 `30000`）、`max_output_bytes`（`1024..4194304`，默认 `262144`） | 存在已授权 **ADB** 设备时优先经 ADB 执行设备 `sh` 命令，否则回退到已准备好的空闲串口 Shell（不可用时在结果/错误中附带 `adb_fallback` 说明）。串口超时发送 `Ctrl+C`，ADB 超时仅终止本机 `adb` 进程。 |
| `get_view_state` | *（无参数）* | **预留兼容占位工具：** 为后续内置日志查看器（[#12](https://github.com/UberPrinz/coport/issues/12)）与旧 MCP 客户端 6 工具契约保留，当前固定返回 `{ "log": null }`。 |

## 路线图

公开迭代计划在 GitHub Issues 跟踪：

- [#9](https://github.com/UberPrinz/coport/issues/9) — 嵌入式动态工作台首屏（实时串口/ADB 发现与一键复制 MCP 配置）
- [#10](https://github.com/UberPrinz/coport/issues/10) — macOS Apple Developer 公证签名与 Homebrew Cask 分发
- [#11](https://github.com/UberPrinz/coport/issues/11) — 跨平台支持（Windows / Linux 构建与跨平台 MCP Shim）
- [#12](https://github.com/UberPrinz/coport/issues/12) — 嵌入式调试增强（串口日志高亮与落盘、RTS/DTR 控制、板卡工作区编组）

## Coport URL 协议

Coport 已从 `tabby://` 切换到 `coport://`（避免与原版 Tabby 冲突）。路径中的空格和特殊字符请做 URL 编码：

```sh
open 'coport://open?directory=/Users/me/Board%20Project'
```

## 远程工作目录检测

在远端 Shell 的提示符钩子中上报当前目录。Coport 的 SSH 工作目录检测读取 OSC 1337 的 `CurrentDir`。如果已有 Shell 集成发送 OSC 7，可继续保留，并为 Coport 增加 OSC 1337 上报。

对于远端 Bash，在 `~/.bashrc` 中加入以下内容并重新连接：

```bash
_coport_report_cwd() { printf '\033]1337;CurrentDir=%s\007' "$PWD"; }
PROMPT_COMMAND+=( _coport_report_cwd )
```

对于远端 Zsh，将该函数加入 `~/.zshrc`，然后使用 `autoload -Uz add-zsh-hook` 和 `add-zsh-hook precmd _coport_report_cwd` 注册钩子。

## 插件

在 **设置 → 插件** 中搜索、安装和管理插件。Coport 保留与 Tabby 插件市场和 npm `tabby-plugin` 关键字的兼容性。

## 隐私与离线使用

Coport 零遥测，不包含 Mixpanel、Sentry 或 Tabby Web 云同步。本地与串口功能可完全离线使用。插件搜索和版本说明仅在打开时访问网络，远程会话通过相应的连接工作。

## 许可与致谢

Coport 采用 [MIT 许可证](LICENSE)，基于同样采用 MIT 许可证的 [Tabby](https://github.com/Eugeny/tabby) 构建。随包依赖及署名见[第三方声明](THIRD_PARTY_NOTICES.md)。macOS 包排除仅用于 Windows 的 GPL-3.0 Clink。
