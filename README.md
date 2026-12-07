# Coport

[简体中文](README.zh-CN.md)

Coport is an all-in-one shell for embedded engineers. Connect to a board over serial, inspect files, and work across local and remote shells from one desktop app.

## Capabilities

- **Shared serial** lets Coport tabs and MCP clients use the same serial connection. Write arbitration keeps competing inputs from being interleaved.
- **Serial file browser** lists and transfers files on supported remote shells over the serial connection.
- **ADB** opens a device shell and file panel. Install Android Platform Tools and authorize the device for ADB access.
- **SSH/SFTP and Telnet** provide remote shells, with integrated file browsing and transfers for SFTP.
- **Local shell** opens folders from Coport’s directory quick-open or from macOS Finder after enabling shell integration.
- **MCP** lets an AI client open or join a shared serial session, read terminal output, and submit input through the same arbitration as the human operator.

## Install on macOS

Download the arm64 DMG or ZIP from [Coport Releases](https://github.com/UberPrinz/coport/releases), then move `Coport.app` to `/Applications`. The release includes `SHA256SUMS.txt` for checking the download with `shasum -a 256 -c SHA256SUMS.txt` when both archives are present.

The package is ad-hoc signed. macOS may quarantine a downloaded app on first launch. After verifying the download, use **System Settings → Privacy & Security → Open Anyway** if macOS presents that option.

To build and install a local copy from source, run `npm run coport:install`. See the [development guide](HACKING.md) for prerequisites and packaging commands.

## MCP clients

Install Coport in `/Applications`. The bundled stdio server connects to the local Coport process.

**Claude Code**

```sh
claude mcp add --transport stdio coport -- /Applications/Coport.app/Contents/MacOS/coport-mcp
```

**Cursor**. Add the entry to your project’s `.cursor/mcp.json` or your user configuration at `~/.cursor/mcp.json`.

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

Existing configurations that pass `--tabby` to `coport-mcp` remain compatible.

## Coport URL protocol

Coport uses `coport://`. Update links that previously used `tabby://`. For example, this opens a local terminal in an existing directory. URL-encode spaces and other special characters in the path.

```sh
open 'coport://open?directory=/Users/me/Board%20Project'
```

## Remote Working Directory Detection

In an SSH session, configure the remote shell to report its current directory before each prompt. Coport’s SSH directory detection consumes OSC 1337 `CurrentDir`. If your shell integration already emits OSC 7, keep it and add the OSC 1337 report for Coport.

For remote Bash, add the following to `~/.bashrc` and reconnect.

```bash
_coport_report_cwd() { printf '\033]1337;CurrentDir=%s\007' "$PWD"; }
PROMPT_COMMAND+=( _coport_report_cwd )
```

For remote Zsh, put the function in `~/.zshrc` and register it with `autoload -Uz add-zsh-hook` followed by `add-zsh-hook precmd _coport_report_cwd`.

## Plugins

Use **Settings → Plugins** to search for, install, and manage plugins. Coport retains compatibility with the Tabby plugin marketplace and the npm `tabby-plugin` keyword.

## Privacy and offline use

Coport sends zero telemetry and includes neither Mixpanel nor Sentry. Tabby Web cloud sync is absent. Local and serial work can run offline. Plugin searches and release notes use the network when opened, and remote sessions use their respective connections.

## License and credits

Coport is released under the [MIT License](LICENSE) and builds on the MIT-licensed [Tabby](https://github.com/Eugeny/tabby). See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for bundled dependencies and attributions. The macOS packages exclude the Windows-only GPL-3.0 Clink distribution.
