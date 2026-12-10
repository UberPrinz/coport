# Coport

**Human + AI Co-debugging over Shared Serial — an all-in-one desktop terminal for embedded engineers.**

[简体中文](README.zh-CN.md) · [Releases](https://github.com/UberPrinz/coport/releases) · [Roadmap](#roadmap) · [Hacking Guide](HACKING.md)

Coport lets **Claude Code, Cursor, Codex, and human engineers share the exact same serial port** without port-fighting. Inspect live board logs together, run commands through write arbitration, browse and transfer board files over serial without stopping background services, and keep Serial, ADB, SSH/SFTP, Telnet, and Local shells in one zero-telemetry desktop app.

> **Platform status:** Currently supports **macOS Apple Silicon (`arm64`)** with ad-hoc signing. Windows & Linux support is tracked in [#11](https://github.com/UberPrinz/coport/issues/11), and Apple Developer notarization / Homebrew Cask in [#10](https://github.com/UberPrinz/coport/issues/10).

![Coport shared-serial, write arbitration, and serial file browser demo](docs/assets/coport-demo.gif)

*Walkthrough (captured from Coport + `coport-mcp` over simulated UART):*
1. **Shared Serial** — Human UART console (`115200` 8N1) and Claude Code join the exact same port via `open_serial` (`reused: true`), with zero `port_busy` errors.
2. **Write Arbitration** — Human types an unsubmitted half-line; AI `write_serial` yields cleanly with `code: "busy"` instead of interleaving bytes on the wire.
3. **Seamless Handoff** — Once the human presses `Enter`, AI commands execute cleanly with zero reconnects.
4. **Non-Intrusive Serial Files** — Click **Files** to browse and transfer board files over plain UART with zero board preinstall while `/dev/console` logs keep running untouched.

## Capabilities

- **Human + AI Shared Serial with Write Arbitration** — Shared serial lets Coport tabs and MCP clients share one physical serial connection (deduplicated by `st_rdev`). Line-level write arbitration keeps human typing and AI commands from interleaving on the wire, preserves human `Ctrl+C` takeover, and keeps terminal history readable even after disconnect.
- **Non-Intrusive Serial File Browser** — Serial file browser lists, filters, uploads, and downloads files directly on embedded Linux shells over UART — no board-side daemon or preinstall required, and continuous `/dev/console` background logs keep running without cluttering your terminal.
- **ADB Shell & File Panel** — Open an Android/Linux ADB shell and integrated file panel with favorites, recent directories, and keyboard filtering. Install Android Platform Tools and authorize the device for ADB access.
- **SSH/SFTP & Telnet** — Full remote terminal sessions with integrated SFTP file browsing, transfers, and OSC 1337 remote working directory detection.
- **Local Shell & Finder Integration** — Open local project folders via directory quick-open (`⌘-O`), tab-bar drag-and-drop, smart split beside Serial/ADB tabs, or macOS Finder Quick Actions after enabling shell integration.
- **Built-in Local MCP Server** — Ships a native `coport-mcp` stdio shim inside `Coport.app` over a `0600` UID-verified Unix socket (`mcp.sock`). Auto-launches Coport in headless background mode if needed.
- **Zero Telemetry & Offline-First** — Coport sends zero telemetry (no Mixpanel, no Sentry, no cloud sync) so lab and air-gapped serial debugging stays local.

## Comparison

| Capability | Coport | Upstream Tabby | Standalone `serial-mcp` |
|---|---|---|---|
| Human GUI terminal + AI MCP on the **same** serial port | Yes (single fd, `st_rdev` dedup) | No (no MCP) | No (exclusive port lock / port-fighting) |
| Human/AI write arbitration & half-line protection | Yes (`busy` on conflict, human `Ctrl+C` priority) | N/A | No |
| Non-intrusive serial file browser (zero board preinstall) | Yes (UART demux, background logs keep running) | No | No |
| ADB shell + file panel + MCP `exec` ADB auto-routing | Yes | No | No |
| SSH/SFTP, Telnet & Local shell (Finder + smart split) | Yes | Yes (SSH/Telnet/Local) | No |
| Zero telemetry & no cloud sync | Yes | Opt-out analytics / Sentry / Tabby Web | Usually yes |
| Tabby plugin marketplace compatibility | Yes (`tabby-plugin`) | Yes | N/A |

## Install on macOS

Download the `arm64` DMG or ZIP from [Coport Releases](https://github.com/UberPrinz/coport/releases), then move `Coport.app` to `/Applications`. Each release includes `SHA256SUMS.txt` so you can verify downloads before launching:

```sh
shasum -a 256 -c SHA256SUMS.txt
```

### First-launch note (ad-hoc signing)

Current builds are **ad-hoc signed** (Bundle ID: `io.github.uberprinz.coport`; notarization and Homebrew Cask are tracked in [#10](https://github.com/UberPrinz/coport/issues/10)). macOS may apply a quarantine attribute to downloaded archives and block the first launch. After verifying the checksum:

1. Try opening `/Applications/Coport.app` once, then go to **System Settings → Privacy & Security → Open Anyway** if macOS presents that option.
2. Or clear the quarantine attribute from Terminal after verifying `SHA256SUMS.txt`:

```sh
xattr -dr com.apple.quarantine /Applications/Coport.app
```

To build and install a local copy from source, run `npm run coport:install`. See the [development guide](HACKING.md) for prerequisites and packaging commands.

## MCP clients

Install Coport in `/Applications`. The bundled stdio shim (`/Applications/Coport.app/Contents/MacOS/coport-mcp`) connects to the local Coport process over a user-private Unix socket and auto-starts Coport in the background if it is not yet running.

**Claude Code**

```sh
claude mcp add --transport stdio coport -- /Applications/Coport.app/Contents/MacOS/coport-mcp
```

**Cursor** — add this entry to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (user):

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

## MCP Tools

Coport exposes 6 MCP tools over stdio:

| Tool | Key Arguments | Behavior & Notes |
|---|---|---|
| `open_serial` | `path` (required), `baud` (`115200`), `dataBits` (`8`), `parity` (`none`), `stopBits` (`1`), `flowControl` (`none`) | Opens or joins a shared serial session and binds this MCP connection. Deduplicates symlinks/aliases by `st_rdev`; returns `reused: true` when joining an active session with matching settings, or `config_conflict` on parameter mismatch. |
| `read_terminal` | `after_line`, `max_lines` (`1..2000`, default `200`), `wait_ms` (`0..10000`, default `0`) | Reads committed terminal lines plus the live `current_line` and `fullscreen` flag. History remains readable after disconnect. `wait_ms` waits for new lines when paired with `after_line`. |
| `write_serial` | `data` (required), `encoding` (`utf8` \| `hex`, default `utf8`) | Queues 1–65,536 raw bytes onto the bound serial port through write arbitration. Returns `busy` (zero bytes sent) if another input source has an unsubmitted half-line. |
| `prepare_shell` | *(none)* | Prepares shell completion markers on an idle `#` or `$` prompt before running serial `exec`. Call `read_terminal` first; rejects fullscreen apps, pending human input, and continuation prompts. Never runs automatically. |
| `exec` | `command` (required), `timeout_ms` (`1000..600000`, default `30000`), `max_output_bytes` (`1024..4194304`, default `262144`) | Executes a device `sh` command via **ADB** when an authorized ADB device is available; otherwise falls back to the prepared idle serial shell (including `adb_fallback` diagnostics when applicable). Serial timeout sends `Ctrl+C`; ADB timeout kills only the local `adb` process. |
| `get_view_state` | *(none)* | **Reserved compatibility stub:** kept in the 6-tool schema for existing MCP clients while the built-in log viewer ([#12](https://github.com/UberPrinz/coport/issues/12)) is planned; currently always returns `{ "log": null }`. |

## Roadmap

Tracked in GitHub Issues:

- [#9](https://github.com/UberPrinz/coport/issues/9) — Dynamic embedded workbench start page (live Serial/ADB device discovery & one-click MCP config copy)
- [#10](https://github.com/UberPrinz/coport/issues/10) — macOS Apple Developer notarization & Homebrew Cask distribution
- [#11](https://github.com/UberPrinz/coport/issues/11) — Cross-platform support (Windows & Linux builds + cross-platform MCP shim)
- [#12](https://github.com/UberPrinz/coport/issues/12) — Embedded debugging enhancements (serial log viewer/highlighting & capture, RTS/DTR line control, board workspace grouping)

## Coport URL protocol

Coport uses `coport://` (replacing `tabby://` so it does not collide with upstream Tabby). URL-encode spaces and special characters in paths:

```sh
open 'coport://open?directory=/Users/me/Board%20Project'
```

## Remote Working Directory Detection

In an SSH session, configure the remote shell to report its current directory before each prompt. Coport’s SSH directory detection consumes OSC 1337 `CurrentDir`. If your shell integration already emits OSC 7, keep it and add the OSC 1337 report for Coport.

For remote Bash, add the following to `~/.bashrc` and reconnect:

```bash
_coport_report_cwd() { printf '\033]1337;CurrentDir=%s\007' "$PWD"; }
PROMPT_COMMAND+=( _coport_report_cwd )
```

For remote Zsh, put the function in `~/.zshrc` and register it with `autoload -Uz add-zsh-hook` followed by `add-zsh-hook precmd _coport_report_cwd`.

## Plugins

Use **Settings → Plugins** to search for, install, and manage plugins. Coport retains compatibility with the Tabby plugin marketplace and the npm `tabby-plugin` keyword.

## Privacy and offline use

Coport sends zero telemetry and includes neither Mixpanel nor Sentry. Tabby Web cloud sync is absent. Local and serial work can run completely offline. Plugin searches and release notes use the network only when opened, and remote sessions use their respective connections.

## License and credits

Coport is released under the [MIT License](LICENSE) and builds on the MIT-licensed [Tabby](https://github.com/Eugeny/tabby). See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for bundled dependencies and attributions. The macOS packages exclude the Windows-only GPL-3.0 Clink distribution.
