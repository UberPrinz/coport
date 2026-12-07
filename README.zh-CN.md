# Coport

[English](README.md)

Coport 是面向嵌入式工程师的一体化 Shell。你可以在同一个桌面应用中连接串口设备、浏览设备文件，并使用本地与远程终端。

## 核心能力

- **共享串口**让 Coport 标签页和 MCP 客户端共用一个串口连接，并通过写入仲裁防止不同来源的输入拼接。
- **串口文件浏览器**可通过串口在受支持的远端 Shell 上浏览和传输文件。
- **ADB Shell 与文件面板**支持设备终端和文件操作。请先安装 Android Platform Tools，并在设备上授权 ADB。
- **SSH/SFTP 与 Telnet**提供远程终端，SFTP 支持集成的文件浏览与传输。
- **本地目录速开**可在 Coport 中打开指定目录。启用 Shell 集成后，也可以从 macOS Finder 打开目录终端。
- **MCP**让 AI 客户端加入人机共享串口会话，读取终端输出，并通过同一套仲裁提交输入。

## macOS 安装

在 [Coport Releases](https://github.com/UberPrinz/coport/releases) 下载 arm64 DMG 或 ZIP，将 `Coport.app` 移到 `/Applications`。如果两个归档都已下载，可在同一目录运行 `shasum -a 256 -c SHA256SUMS.txt` 校验。

发布包采用 ad-hoc 签名。macOS 可能对下载的应用添加隔离标记（quarantine），并在首次打开时拦截。确认产物可信后，可在系统提示允许时前往 **系统设置 → 隐私与安全性 → 仍要打开**。

如需从源码构建并安装到本机，运行 `npm run coport:install`。环境要求和打包命令见[开发指南](HACKING.md)。

## MCP 客户端

将 Coport 安装到 `/Applications` 后，使用包内的 stdio 服务连接本机 Coport。

**Claude Code**

```sh
claude mcp add --transport stdio coport -- /Applications/Coport.app/Contents/MacOS/coport-mcp
```

**Cursor**。将以下配置添加到项目的 `.cursor/mcp.json` 或用户目录的 `~/.cursor/mcp.json`。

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

## Coport URL 协议

Coport 已从 `tabby://` 切换到 `coport://`。更新旧链接，并对目录路径中的空格等特殊字符做 URL 编码。例如，可在指定的现有目录中打开本地终端。

```sh
open 'coport://open?directory=/Users/me/Board%20Project'
```

## 远程工作目录检测

在远端 Shell 的提示符钩子中上报当前目录。Coport 的 SSH 工作目录检测读取 OSC 1337 的 `CurrentDir`。如果已有 Shell 集成发送 OSC 7，可继续保留，并为 Coport 增加 OSC 1337 上报。

对于远端 Bash，在 `~/.bashrc` 中加入以下内容并重新连接。

```bash
_coport_report_cwd() { printf '\033]1337;CurrentDir=%s\007' "$PWD"; }
PROMPT_COMMAND+=( _coport_report_cwd )
```

对于远端 Zsh，将该函数加入 `~/.zshrc`，然后使用 `autoload -Uz add-zsh-hook` 和 `add-zsh-hook precmd _coport_report_cwd` 注册钩子。

## 插件

在 **设置 → 插件** 中搜索、安装和管理插件。Coport 保留与 Tabby 插件市场和 npm `tabby-plugin` 关键字的兼容性。

## 隐私与离线使用

Coport 零遥测，不包含 Mixpanel、Sentry 或 Tabby Web 云同步。本地和串口功能可离线使用。插件搜索和版本说明在打开时访问网络，远程会话通过相应的连接工作。

## 许可与致谢

Coport 采用 [MIT 许可证](LICENSE)，基于同样采用 MIT 许可证的 [Tabby](https://github.com/Eugeny/tabby) 构建。随包依赖及署名见[第三方声明](THIRD_PARTY_NOTICES.md)。macOS 包排除仅用于 Windows 的 GPL-3.0 Clink。
