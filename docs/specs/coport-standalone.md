# Coport 独立工程化与首个 macOS 发布基线（coport-standalone-v0.1）

交付分级：**L**。基线：`UberPrinz/product_able`（`33c9177b`，与 `origin/main` 一致）。本方案已与独立只读方案（`antigravity` · `Claude Opus 5.5`）完成逐项对比合成，两份方案在架构边界、协议语义与验收标准上无实质分歧，核心决策（`0.1.0` 独立版本、`coport://` 协议、保留插件商店兼容、零遥测与模块裁剪）均已在 G1 获用户确认，低风险细节代选见文末记录，G2 自动通过。交付计划见 [docs/plans/coport-standalone.md](../plans/coport-standalone.md)。

## 需求与验收

目标：将 `UberPrinz/coport` 从“带上游白名单门禁的 Tabby 分支”收敛为面向嵌入式工程师的可独立发布工程，交付首个无上游服务依赖、无 Tabby 视觉残留、保留 Tabby 插件生态兼容的 macOS arm64 版本 `0.1.0`，并将 CI 改造为独立的静态检查、单元测试、打包与 `v*` tag 发布流水线。

范围：
1. 工程与发布独立化：退役上游改动白名单门禁；版本体系脱离历史 `v1.0.238` git tag，以 `app/package.json` 的 `0.1.0` 为单一事实源；系统 URL 协议切换为独立 `coport://`（不与原版 Tabby 抢占 `tabby://`）。
2. 彻底去上游服务与零遥测：移除 Mixpanel、Sentry、Keygen 与 Tabby Web 云同步（Config Sync）；GitHub、提 Issue、版本说明（What's new）与菜单 Help → Website 统一指向 `https://github.com/UberPrinz/coport`；移除 Discord 与 Tabby 翻译站入口。
3. 品牌视觉与文案统一：基于现有 Coport 图标（`build/mac/icon.icns`）生成应用内矢量 SVG Logo 与 macOS 菜单栏托盘模板图；全面清理启动加载屏、欢迎页、空启动页、默认窗口标题、设置页、安全模式/保险库弹窗、CLI `--help` 及 MCP 工具描述/断连提示中的 Tabby 品牌残留；多语言收敛为 `en-US` + `zh-CN`，旧配置平滑回退。
4. 完整保留 `tabby-plugin-manager` 插件商店与内部 `tabby-*` 插件加载/依赖契约。
5. 裁剪冗余模块与重写开源文档：删除 `web/`、`tabby-web`、`tabby-web-demo`、`firebase.json`、`snap/`、旧 Tabby Automator workflow 及上游残留仓库文件（9 份非目标语言 README、`.all-contributorsrc`、`.github/FUNDING.yml` 等）；补齐 MIT `LICENSE` 与 `THIRD_PARTY_NOTICES.md`（macOS 包排除 Windows 专用 GPL-3.0 `clink`）；重写面向嵌入式工程师的 `README.md` 与 `README.zh-CN.md`。

不做（留待后续独立需求）：动态嵌入式工作台首屏（实时枚举本机 USB 串口/ADB 设备与一键复制 MCP 配置）；Apple Developer 签名公证、Homebrew Cask、Windows / Linux 跨平台构建与 MCP shim 移植；重命名源码内部 `tabby-*` 目录、包名、CSS 类名及插件关键字。

可实施范围：下表全部需求（R1–R8）。

> 性能与规模约束：无新增性能／规模约束。既有共享串口、串口文件浏览器、ADB、目录速开与 MCP 核心能力及自动化回归必须全部保持通过，不得退化。

| 需求与类型 | 条件与触发行为 | 用户视角可验证的通过标准（SMART） |
|---|---|---|
| R1 独立身份与版本产物（功能行为） | 在 macOS arm64 主机或 CI 执行打包，分别验证 `v0.1.0` tag 构建与非 tag 开发构建 | 产出 `Coport.app`、`coport-<version>-macos-arm64.dmg`、`coport-<version>-macos-arm64.zip` 与 `SHA256SUMS.txt`（`shasum -a 256 -c` 全部通过）；`CFBundleIdentifier` 为 `io.github.uberprinz.coport`（v0.1.0 起自历史 `local.coport.app` 正式化）；`codesign --verify --deep --strict` 退出码为 0。tag 构建在设置页、空启动页、托盘提示与 `Info.plist` 中均显示 `0.1.0`；开发构建显示 `0.1.0-dev.g<8 位提交哈希>`；任何位置不再出现 `1.0.238` 或 `1.0.239-nightly` |
| R2 独立 URL 协议（功能行为） | 安装打包版后，通过系统或命令行打开 `coport://open?directory=<绝对路径>` | `Info.plist` 的 `CFBundleURLTypes` 仅声明 `coport`（不含 `tabby`）；冷启动与已运行两条路径均打开指向该目录的本地终端标签；`tabby://` 链接不再由 Coport 处理 |
| R3 零遥测与上游链接清空（功能行为） | 新装及携带旧配置（含 `enableAnalytics: true`、`configSync.host/token/auto`）各启动一次，打开欢迎页、设置页并触发各外链 | 页面不再出现遥测开关、Discord、翻译站与 Tabby Web 云同步入口；启动与运行无错误弹窗或安全模式；运行期间向 Mixpanel、Sentry、`*.tabby.sh`、Keygen 及 `api.github.com/repos/eugeny/*` 发出的请求数为 0；GitHub、反馈问题、版本说明与菜单 Help → Website 均指向 `github.com/UberPrinz/coport` |
| R4 界面品牌、CLI 与 MCP 文案统一（功能行为） | 分别以英文和简体中文查看启动屏、欢迎页、空启动页、窗口标题、设置页、安全模式与保险库弹窗；执行 `Coport --help`；MCP 客户端调用 `initialize`/`tools/list` 并触发断连 | 上述界面均展示 Coport 名称与图标，无 “Tabby” 品牌文案；CLI 帮助首行为 `coport [command] [arguments]`；MCP 握手版本为应用版本、工具描述与 `channel_lost` 提示使用 Coport；语言下拉列表仅含自动/English/简体中文，旧配置残留已裁剪语言（如 `ja-JP`）时平滑以英文显示且不报错 |
| R5 插件商店兼容 Tabby 生态（功能行为） | 打开“设置 → 插件”输入关键词检索；在隔离数据目录放入第三方 `tabby-*` 插件并重启 | 插件页正常可用，搜索返回 npm 上带 `tabby-plugin` 关键字的条目；已安装内置列表不含 `web`（`tabby-web`）；第三方 `tabby-*` 插件被正常加载运行且不触发安全模式 |
| R6 裁剪后零回归（功能行为） | 移除 Web/Snap/旧 Automator workflow 后执行全量静态检查、单测与打包回归 | lint、typings、单元测试、共享串口与 MCP（含 `coport-mcp --tabby` 旧参数兼容）、ADB 文件面板、串口文件浏览器与目录速开自动化回归全部退出码 0 |
| R7 开源文档与发布流水线（功能行为） | 检查仓库根目录文档与 GitHub Actions 工作流 | 根目录提供面向嵌入式工程师的 `README.md`、`README.zh-CN.md`、MIT `LICENSE`（保留 Tabby 原版权声明）与 `THIRD_PARTY_NOTICES.md`；CI 不含上游白名单门禁，PR/main 运行静态检查、单测与 macOS 打包，`v*` tag 自动发布含 dmg、zip 与 `SHA256SUMS.txt` 的 GitHub Release |
| R8 macOS 实机品牌观感与基础体验（功能行为，人工） | 用户在 macOS 实机启动打包版 `Coport.app` | 目视确认 Dock 图标、菜单栏托盘图标（浅色/深色外观）、启动屏、欢迎页/空启动页、设置页（中/英文切换）均无 Tabby 视觉残留，且「设置 → 插件」可看到插件列表 |

## 业界方案调研与选型依据

围绕独立版本管理、macOS URL 协议迁移、彻底零遥测、品牌与外链单一事实源、macOS 托盘模板图生成、开源许可合规及第三方插件兼容 7 项问题开展检索（查证日期：2026-12-07）。因本仓库为高度定制的 Electron + Angular 多包结构，不存在直接替换的成套发行框架，以下按问题比较复用方案：

| 候选方案与复用方式 | 可复用能力、适配成本与适用边界 | 成熟度及关键假设证据 | 来源及版本／查证日期 | 取舍依据 |
|---|---|---|---|---|
| 版本：以 `app/package.json` 的 `version` 为唯一事实源，tag 仅做一致性门禁（直接复用 electron-builder 元数据机制） | `electron-builder` 原生消费 `extraMetadata.version`；只需新增纯函数 `scripts/coport/version.mjs` 并接入 `scripts/vars.mjs` | 已有充分证据：本仓当前已通过 `extraMetadata.version` 注入预发布版本 `1.0.239-nightly.0` 并通过 macOS 打包与 ad-hoc 签名实测（`docs/delivery/serial-file-browser-M3.md`） | [electron-builder Configuration](https://www.electron.build/configuration/configuration)（26.16，2026-12-07 查证） | 采用。与仓库内历史 `v1.0.238` 等数百个上游 tag 彻底解耦 |
| 版本：`git describe --tags --match` / `release-please` / `semantic-release` | 需依赖历史 tag 过滤或强制 Conventional Commits | `git describe` 在首个 `v0.1.0` tag 之前仍命中 `v1.0.238`；仓库提交规范采用 `ADD:/FIX:/DOC:` 而非 Conventional Commits | 本仓 `git describe --tags` 实测；googleapis/release-please 文档（2026-12-07） | 排除 |
| 协议：`electron-builder.yml` `protocols` 静态声明 + `app.setAsDefaultProtocolClient('coport')` + 尽力释放历史 `tabby`（直接复用 Electron API） | macOS 强制依赖 `Info.plist` 的 `CFBundleURLTypes` 声明；对历史 pre-0.1.0 测试包残留的默认处理器，仅在 `isDefaultProtocolClient('tabby')` 为真时调用 `removeAsDefaultProtocolClient('tabby')` | 声明与注册：已有充分证据。历史释放：有条件可用（`Info.plist` 不再声明 `tabby` 时 LaunchServices 行为需实机核实，作为非阻塞自愈步骤并记日志） | [Electron `app` API](https://www.electronjs.org/docs/latest/api/app)（Electron 43，2026-12-07 查证） | 采用 |
| 零遥测：借鉴 VSCodium 删除遥测代码路径与端点，并配打包产物静态扫描（跨行业借鉴） | 直接删除 `mixpanel`、`@sentry/*`、Keygen、Config Sync 与 `app/dev-app-update.yml`，避免“仅关默认值但旧配置仍上报”的漏洞 | 已有充分证据：VSCodium 通过移除遥测端点实现发行版零上报；本仓实测旧配置 `enableAnalytics: true` 确会触发 Mixpanel 初始化 | [VSCodium Docs](https://vscodium.com/)（2026-12-07 查证）；`tabby-core/src/services/homeBase.service.ts` | 采用删除路径＋产物扫描；不引入 VSCodium 的构建期 `product.json` 注入框架 |
| 品牌与外链：TypeScript 只读常量单一事实源 `COPORT_LINKS`（轻量自研） | 集中存放全部 `UberPrinz/coport` 外链，渲染进程经 `tabby-core` 导入，主进程按仓库既有先例（`filePanelStateIpc.ts` 引用 `tabby-ssh/src/utils`）经相对路径共享 | 已有充分证据：仓库主进程与插件已有同仓 TS 相对路径共享先例 | 本仓 `app/lib/coport/filePanelStateIpc.ts` | 采用。无需改写 `tabby-core` typings 布局 |
| 托盘图标：Electron/macOS Template 规范 + macOS 原生 `sips` 离线栅格化（直接复用系统工具） | 命名沿用 `tray-darwinTemplate.png`（16×16）与 `@2x`（32×32），纯黑＋透明通道由 macOS 自动适配深浅菜单栏；用系统 `sips` 离线生成并提交 PNG，零新增 npm 依赖 | 已有充分证据：Electron 官方文档规范，且本机 `sips -s format png` 实测可正确将 SVG 栅格化为 32×32 RGBA PNG | [Electron Tray / NativeImage](https://www.electronjs.org/docs/latest/api/tray)（2026-12-07 查证）；本机实测 | 采用；排除引入 `sharp`/`resvg` 构建依赖 |
| 开源合规：MIT 原版权保留 + `THIRD_PARTY_NOTICES.md` + macOS 包排除 GPL-3.0 `extras/clink` | `LICENSE` 保留 `Copyright (c) 2017 Tabby Developers` 并追加 Coport 版权行；两份文件随包打入 `Contents/Resources/`；macOS 包过滤 `!clink/**`（Windows 专用二进制，仓库仍保留供未来 Windows 构建） | 已有充分证据：MIT 许可原文及 `extras/clink/LICENSE`（GPL-3.0） | 仓库 `LICENSE`、`extras/clink/LICENSE` | 采用 |
| 插件生态兼容：分离应用版本（`0.1.0`）与内置插件包版本（保留 `1.0.231-nightly.0`） | npm 上 Tabby 第三方插件普遍声明 `peerDependencies: { "tabby-core": "^1.0.0" }`（如 `tabby-quick-cmds@1.2.5`）；保持内部 `tabby-*` 包名与版本不变可确保零破坏兼容 | 已有充分证据：2026-12-07 查证 `registry.npmjs.com` 上 `keywords:tabby-plugin serial` 返回 233 条，`tabby-quick-cmds@1.2.5` 依赖 `tabby-core ^1.0.0` | `registry.npmjs.com`（2026-12-07 查证） | 采用 |

无阻塞性技术假设，不设前置预研章节。两项非阻塞未知项处理方式明确：（1）`removeAsDefaultProtocolClient('tabby')` 在已移除 `Info.plist` `tabby` 声明后的实机效果，归入 L3 验证且失败仅记日志不阻断；（2）`UberPrinz/coport` 当前实测有 0 个 GitHub Release（`GET /repos/UberPrinz/coport/releases` 返回 `[]`），版本说明页显式设计空状态与错误态。

## 目标架构与影响范围

系统按运行边界分为三块：构建与发布（GitHub Actions 与本机 `scripts/`）、`Coport.app` 运行时（Electron 主进程与渲染进程内置插件）、外部系统。图中实线箭头表示调用或数据流并标注具体接口；层次不代表必须逐层经过。单一事实源归属：应用版本号归 `app/package.json`，URL 协议名归 `app/lib/urlHandler.ts`，外链归 `tabby-core/src/coportLinks.ts`，支持语言归 `tabby-core/src/utils/coportLocale.ts`，配置数据归 `ConfigService`（`userData/config.yaml`，保持 `version: 8` 不变）。

```mermaid
flowchart TB
    subgraph CI["构建与发布边界：.github/workflows/build.yml 与 scripts/"]
        direction TB
        subgraph CI1["流水线作业"]
            LINT["Lint 作业：lint、build:typings、单测、standalone.test.mjs"]
            MACJOB["macOS-Build 作业：yarn build、prepackage-plugins、build-macos、verify-release"]
            RELJOB["Release 作业：gh release create/upload，仅 v* tag"]
        end
        subgraph CI2["版本与打包模块"]
            VARS["scripts/vars.mjs：version、builtinPlugins"]
            VER["scripts/coport/version.mjs：resolveCoportVersion()"]
            BM["scripts/build-macos.mjs：ad-hoc 签名与 SHA256SUMS.txt"]
            EB["electron-builder 与 electron-builder.yml"]
            VERIFY["scripts/coport/verify-release.mjs：Info.plist、签名、产物与端点扫描"]
        end
        PKGV[("app/package.json：version 0.1.0")]
        LINT --> MACJOB --> RELJOB
        MACJOB -->|"node scripts/build-macos.mjs"| BM
        BM -->|"import version"| VARS
        VARS -->|"resolveCoportVersion()"| VER
        VARS -->|"读取 version"| PKGV
        BM -->|"builder(extraMetadata.version)"| EB
        MACJOB -->|"node scripts/coport/verify-release.mjs dist"| VERIFY
    end

    subgraph APP["Coport.app 运行边界：macOS arm64，ad-hoc 签名"]
        direction TB
        subgraph MAIN["主进程 app/lib"]
            IDX["index.ts：协议注册、open-url、second-instance、启动派发"]
            URLH["urlHandler.ts：COPORT_URL_SCHEME、isCoportURL()、parseCoportURL()"]
            CLIP["cli.ts：parseArgs()、renderCliHelp()"]
            WINM["window.ts：tryPassCliArguments()、IPC cli / cli:handled"]
            MENU["app.ts 与 coport/helpMenu.ts：Help 菜单 Website、托盘"]
            MCPH["coport/mcpHost.ts 与 mcpTools.ts：serverInfo、工具描述、channel_lost"]
        end
        subgraph REND["渲染进程内置插件 builtin-plugins/tabby-*"]
            subgraph RUI["界面层"]
                PRE["app/index.pug 与 app/src/preload.scss：启动屏"]
                COREUI["tabby-core：welcomeTab、startPage、titleBar、safeModeModal、unlockVaultModal"]
                SETUI["tabby-settings：settingsTab、releaseNotesTab、window/vault/profiles 设置页"]
                TERMUI["tabby-terminal / tabby-ssh / tabby-auto-sudo-password：配色与文案"]
                PMUI["tabby-plugin-manager：pluginsSettingsTab"]
                HOSTAPP["tabby-electron：hostApp.service 接收 cli、hostWindow.service 默认标题"]
            end
            subgraph RSVC["服务与规则层"]
                HB["HomeBaseService：外链、reportBug、清理旧遥测标识"]
                LOC["LocaleService 与 utils/coportLocale.ts：resolveCoportLanguage()"]
                CFG["ConfigService 与 utils/coportConfigCompat.ts：兼容归一化"]
                RN["tabby-settings utils/releaseNotes.ts：parseReleasesResponse()"]
                PMS["PluginManagerService：listAvailable()、installPlugin()"]
                LINKS["tabby-core/src/coportLinks.ts：COPORT_LINKS"]
            end
        end
        CONF[("userData/config.yaml：version 8")]
        ASSET[("app/assets：logo.svg、tray-darwinTemplate*.png")]
    end

    subgraph EXT["外部系统"]
        LSVC["macOS LaunchServices：CFBundleURLTypes coport"]
        GH["GitHub UberPrinz/coport：Releases、Issues、REST API"]
        NPM["registry.npmjs.com：keywords tabby-plugin / terminus-plugin"]
        AIC["MCP 客户端：Contents/MacOS/coport-mcp 经 mcp.sock"]
    end

    EB -->|"写入 Info.plist：CFBundleURLTypes coport、NSHumanReadableCopyright"| LSVC
    RELJOB -->|"gh release create vX.Y.Z：dmg、zip、SHA256SUMS.txt"| GH
    LSVC -->|"app.on open-url，coport://..."| IDX
    IDX -->|"setAsDefaultProtocolClient(coport)"| LSVC
    IDX -->|"isCoportURL(arg)"| URLH
    IDX -->|"parseArgs(argv)"| CLIP
    IDX -->|"handleSecondInstance(argv, cwd)"| WINM
    WINM -->|"parseCoportURL(url)"| URLH
    WINM -->|"webContents.send cli"| HOSTAPP
    HOSTAPP -->|"ipcRenderer.send cli:handled"| WINM
    MENU -->|"shell.openExternal(COPORT_LINKS.website)"| GH
    MENU -->|"import COPORT_LINKS"| LINKS
    AIC -->|"MCP JSON-RPC initialize / tools/list / tools/call"| MCPH
    COREUI -->|"homeBase.openGitHub() / reportBug()"| HB
    SETUI -->|"homeBase.* / showReleaseNotes()"| HB
    SETUI -->|"parseReleasesResponse(status, body)"| RN
    SETUI -->|"fetch GET COPORT_LINKS.releasesApi?page=N"| GH
    TERMUI -->|"platform.openExternal(COPORT_LINKS.cwdDetectionDoc)"| GH
    HB -->|"platform.openExternal(COPORT_LINKS.*)"| GH
    HB -->|"import"| LINKS
    PMUI -->|"listAvailable(query)"| PMS
    PMS -->|"fetch GET /-/v1/search?text=keywords:tabby-plugin"| NPM
    CFG -->|"读写 config.yaml"| CONF
    LOC -->|"读取 config.store.language"| CFG
    PRE -->|"background url(../assets/logo.svg)"| ASSET
    MENU -->|"new Tray(assets/tray-darwinTemplate.png)"| ASSET
```

源码定位与设计提议：现有模块均已从源码核实。本方案拟新增的模块（设计提议）为：`scripts/coport/version.mjs`、`scripts/coport/verify-release.mjs`、`scripts/coport/generate-brand-assets.mjs`、`app/lib/coport/helpMenu.ts`、`tabby-core/src/coportLinks.ts`、`tabby-core/src/utils/coportLocale.ts`、`tabby-core/src/utils/coportConfigCompat.ts`、`tabby-settings/src/utils/releaseNotes.ts`，以及测试与夹具 `scripts/coport/sim/standalone.test.mjs`、`scripts/coport/sim/standalone_app.mjs`、`tabby-core/test/coportStandalone.test.ts`、`tabby-settings/test/releaseNotes.test.ts`、`scripts/coport/fixtures/plugins/tabby-coport-fixture/`。

跨进程边界说明：URL 解析、CLI 帮助、应用菜单与 MCP 运行在 Electron 主进程；品牌 UI、语言选择、配置加载与外链调用运行在渲染进程。主进程不依赖 Angular DI，因此通过源码相对路径引用 `tabby-core/src/coportLinks.ts` 共享外链单一事实源（与仓库既有 `app/lib/coport/filePanelStateIpc.ts` 引用 `tabby-ssh/src/utils` 的模式一致）。

### 方案取舍

| 取舍维度 | 最小改动方案（未采用） | 架构优化方案（采用） |
|---|---|---|
| 需求覆盖 | 仅就地替换文案/URL、保留 `mixpanel` 依赖与空 Sentry preload；旧配置 `enableAnalytics: true` 需额外打补丁，品牌残留缺乏自动防回潮手段 | 完整覆盖 R1–R8：彻底移除遥测代码与死配置、建立版本/协议/外链/语言单一事实源，并以 L0 品牌扫描＋L2 产物端点扫描替代退役的白名单门禁 |
| 架构收益 | 仓库地址与协议散落 20+ 处，未来修改易漏改 | 关键规则各归单一事实源；旧配置通过幂等兼容归一化无缝衔接，不递增 `config.version`（避免与上游未来 `version: 9` 冲突） |
| 改动范围与成本 | 约 30 个文件 | 约 45 个文件修改 + 8 个零 DOM 纯函数小模块 + 4 个测试入口 + 删除约 60 个冗余文件/目录 |
| 风险与验证 | 残留依赖人工目测，回归风险高 | 纯函数 L0 单测 + 产物静态端点扫描 + L2 CDP 真实应用网络与 DOM 校验 |

采用依据：R3/R4/R7 要求“零上游请求、无品牌残留且具备独立 CI 门禁”，采用架构优化方案成本适中且可彻底自动化回归。

### 关键规则与单一事实源

| 规则 | 单一事实源 | 消费方 | 防漂移手段 |
|---|---|---|---|
| 应用版本 | `app/package.json` 的 `version`（`0.1.0`） | `scripts/vars.mjs` → `extraMetadata.version` → `app.getVersion()`；`McpHost` `serverInfo.version` | `version.mjs` 拒绝 tag 与 version 不一致；`verify-release.mjs` 校验 `Info.plist` |
| URL 协议名 | `app/lib/urlHandler.ts` 的 `COPORT_URL_SCHEME = 'coport'` | `app/lib/index.ts`、`urlHandler.ts`、`electron-builder.yml` | `standalone.test.mjs` 断言 `electron-builder.yml` `protocols.schemes` 为 `['coport']`；`verify-release.mjs` 校验 `Info.plist` |
| 公开外链 | `tabby-core/src/coportLinks.ts` 的 `COPORT_LINKS` | `HomeBaseService`、`ReleaseNotesComponent`、`tabby-ssh`、`ElectronUpdaterService`、`helpMenu.ts` | L0 扫描禁止 `eugeny`、`tabby.sh`、`discord.gg` 等上游端点字面量 |
| 支持语言 | `tabby-core/src/utils/coportLocale.ts` 的 `COPORT_LANGUAGES` | `LocaleService.allLanguages`、欢迎页/设置页语言下拉框 | L0 断言 `locale/` 仅含 `en-US.po`、`zh-CN.po`、`app.pot` 且与常量一致 |
| 内置插件清单 | `scripts/vars.mjs` 的 `builtinPlugins` | `build-typings`、`build-modules`、`prepackage-plugins`、`install-deps` | L0 断言不含 `tabby-web` 且各目录存在 |

### 有意保留的内部 Tabby 兼容标识

| 保留项 | 保留依据 | 用户可见性 |
|---|---|---|
| `tabby-*` 目录、包名、版本号（`1.0.231-nightly.0`）、`tabby-plugin` / `terminus-plugin` 关键字、`TabbyCorePlugin` 导出名 | 第三方 Tabby 插件加载契约与 `peerDependencies: { "tabby-core": "^1.0.0" }` 兼容 | 插件页内置条目显示去前缀短名（如 `core`、`ssh`） |
| `TABBY_DEV`、`TABBY_CONFIG_DIRECTORY`、`TABBY_PLUGINS` 环境变量 | 开发与插件生态约定 | 不可见 |
| `TERM_PROGRAM=Tabby`（`tabby-local/src/session.ts`） | 避免破坏用户 shell rc 中对终端类型的判断；变更留待后续独立决策 | 仅 `echo $TERM_PROGRAM` 可见 |
| CSS 类 `.tabby-logo`、`.tabby-title`、`html.tabby` | 第三方主题样式钩子兼容 | 不可见 |
| `coport-mcp --tabby` 启动参数 | 兼容已有 AI 客户端配置 | 仅存在于用户既有配置中 |
| `tabby-plugin-manager` 官方标识账号 `eugenepankov` | 与 npm Tabby 插件市场官方徽标一致 | 插件商店第三方条目官方标记 |
| `tabby-electron/src/services/shellIntegration.service.ts` Windows 注册表旧键清理 | Windows 专用逻辑，本轮不涉及 Windows 构建 | macOS 不可见 |
| 旧 `config.yaml` 中的 `enableAnalytics` / `configSync` 字段 | 不静默删用户既有配置数据，且已无任何代码读取 | 不可见 |

### 影响范围

| 区域／模块 | 变更内容 |
|---|---|
| 构建与发布脚本（`scripts/`） | 新增 `scripts/coport/version.mjs`、`scripts/coport/verify-release.mjs`、`scripts/coport/generate-brand-assets.mjs`；修改 `scripts/vars.mjs`（切至 `resolveCoportVersion`、删 `keygenConfig` 与平台抛错、`builtinPlugins` 移除 `tabby-web`、`allPackages = builtinPlugins`）；修改 `scripts/build-macos.mjs`（删 Keygen/publish、构建后生成 `SHA256SUMS.txt`）；`scripts/build-{linux,windows}.mjs` 移除 `keygenConfig` 引用；`scripts/install-deps.mjs` 移除 `web` 步骤；`scripts/prepackage-plugins.mjs` 与 `webpack.config.mjs` 移除 `tabby-web`/`web` 残留；删除 `scripts/coport/check-upstream-diff.mjs`、`scripts/sentry-upload.mjs`、`scripts/publish-plugins.mjs`、`scripts/build-docs.mjs` |
| 包配置与打包（根目录、`app/`） | `app/package.json`：`version: "0.1.0"`、`name: "coport"`、`description: "All-in-one shell for embedded engineers"`、`repository: "https://github.com/UberPrinz/coport"`、`author: { "name": "Coport contributors" }`；`electron-builder.yml`：`protocols` 改为 `Coport URL` / `['coport']`、`copyright: "Copyright © 2026 Coport contributors"`、`extraResources` 改为 `builtin-plugins`、`{from: extras, to: extras, filter: ['**/*', '!clink/**']}`、`LICENSE`、`THIRD_PARTY_NOTICES.md`（`win.extraResources` 单独保留 `extras/clink`）、删除 `snap:` 段、win/nsis/linux 产物名与 `MimeType` 改为 `coport`；根 `package.json` 删除 `@sentry/cli`、`@sentry/electron`、`typedoc` 及 `docs`/`i18n:pull`/`i18n:push` 脚本，`test:unit` 扩展覆盖 `tabby-{core,terminal,electron,serial,settings}/test/*.test.ts`；删除 `app/dev-app-update.yml`、`app/lib/sentry.ts`、`app/webpack.config.mjs` 中的 `sentry` 入口 |
| 主进程（`app/lib/`） | `urlHandler.ts` 导出 `COPORT_URL_SCHEME`、`isCoportURL`、`parseCoportURL`；`index.ts` 注册 `coport` 协议、尽力释放历史 `tabby` 默认处理器、移除 `import './sentry'`；`window.ts` 移除 `sentry.js` preload、忽略遗留 `tabby://` 参数并记日志；`cli.ts` 用法改为 `coport [command] [arguments]` + `.scriptName('coport')` 并导出 `renderCliHelp`；新增 `app/lib/coport/helpMenu.ts` 供 `app.ts` 接入 Help → Website；`mcpHost.ts` `serverInfo.version` 改取 `app.getVersion()`；`mcpTools.ts` 更新 `write_serial`/`open_serial` 描述与 `channelLost` 提示为 Coport |
| 品牌资源与启动屏（`app/`、`build/`） | `app/index.pug` 改为 `Coport` 并去掉 `sup α`；基于 `build/mac/icon.icns` 生成矢量 `app/assets/logo.svg`、`build/icons/icon.svg`、macOS 单色模板托盘图 `app/assets/tray-darwinTemplate*.png`、`tray-darwinHighlightTemplate*.png` 及 `app/assets/tray.png`、`build/icons/*.png` |
| 前端内置插件（`tabby-*`） | `tabby-core`：新增 `coportLinks.ts`（经 `api/index.ts` 导出）、`utils/coportLocale.ts`、`utils/coportConfigCompat.ts`；移除 `package.json` 中的 `mixpanel` 依赖及 `configDefaults.yaml` 中的 `enableAnalytics`；改造 `HomeBaseService`（删 Mixpanel、外链改用 `COPORT_LINKS`、清理 `localStorage` 旧遥测键、保留兼容废弃空壳）、`LocaleService`（仅保留 `en-US`/`zh-CN` 与安全回退、删除愚人节改名逻辑）、`ConfigService`（加载时幂等归一化配色名，保持 `version: 8`）；更新 `welcomeTab`/`startPage`/`titleBar`/`safeModeModal`/`unlockVaultModal` 品牌文案与去掉遥测开关。<br/>`tabby-settings`：删除 `configSync.service.ts`、`configSyncSettingsTab.component.{ts,pug}`、`ConfigSyncSettingsTabProvider` 与 `config.ts` 中 `configSync` 默认值；`settingsTab.component.pug` 删除 Discord/翻译/遥测项；`releaseNotesTab` 改用 `COPORT_LINKS.releasesApi` 与新增 `utils/releaseNotes.ts` 支持空态/错误态；更新 `window`/`vault`/`profiles` 设置页文案。<br/>`tabby-electron`：`hostWindow.service.ts` 默认标题改为 `Coport`；`updater.service.ts` 常量改用 `COPORT_LINKS.latestReleaseApi` 且提示文案改为 Coport（保持休眠）。<br/>`tabby-terminal`：`colorSchemes.ts` 默认配色更名为 `Coport Default` / `Coport Default Light`；更新 `terminalSettingsTab` `%COMSPEC%` 文案。<br/>`tabby-ssh` / `tabby-auto-sudo-password`：更新工作目录检测链接（`COPORT_LINKS.cwdDetectionDoc`）与文案、空密码/X11 服务文案、粘贴提示徽标 ` Coport `。<br/>`tabby-plugin-manager`：`FORCE_ENABLE` 移除 `tabby-web` |
| 多语言（`locale/`） | 删除其余 22 份 `.po` 文件与 `STOP.txt`，仅保留 `en-US.po`、`zh-CN.po`、`app.pot`；同步更新 `zh-CN.po` 中所有被修改的 msgid/msgstr，清零残留 “Tabby” 品牌译文并补齐 Coport 新增文案中文翻译 |
| 冗余裁剪与仓库文档 | 删除 `web/`、`tabby-web/`、`tabby-web-demo/`、`firebase.json`、`snap/`、`extras/automator-workflows/`、9 份非目标语言 `README.*.md`、`.all-contributorsrc`、`.github/FUNDING.yml`、`.well-known/funding-manifest-urls`、`.mergify.yml`、`.github/stale.yml`、`.github/workflows/{docs,release,codeql-analysis}.yml`、`docs/{kofi,readme,readme-ssh,readme-terminal}.png`、`typedoc.mjs`；更新 `.github/workflows/build.yml`（移除白名单门禁、接入 `standalone.test.mjs` 与 `verify-release.mjs`）；重写 `README.md`、`README.zh-CN.md`、`THIRD_PARTY_NOTICES.md`、`LICENSE`、`HACKING.md`、`CODE_OF_CONDUCT.md`、`.github/ISSUE_TEMPLATE/*`、`.github/dependabot.yml`、`.gitignore`；在 `docs/coport/upstream-changes.md` 与 `docs/specs/coport-fork.md` 顶部/对应节注明自 `33c9177b` 起冻结并由本方案取代 |

### 根因日志与可观测设计

| 关键节点 | 必带定位上下文 | 级别与脱敏约束 |
|---|---|---|
| 构建版本解析（`scripts/coport/version.mjs`） | `[coport-version] base=0.1.0 ref=<GITHUB_REF> tagsAtHead=[...] sha=<8 位> -> version=<结果> channel=release\|dev`；失败时输出 `COPORT_TAG_MISMATCH` 或 `COPORT_VERSION_INVALID` | stdout/stderr；不含密钥 |
| 协议注册与历史协议释放（`app/lib/index.ts`） | `[coport-protocol] register scheme=coport ok=<bool>`；`[coport-protocol] legacy scheme=tabby wasDefault=<bool> removed=<bool>`；隔离运行时记录 `skipped=isolated` | INFO；无敏感信息 |
| URL 进入与解析（`app/lib/urlHandler.ts`、`window.ts`） | `[coport-url] source=open-url\|argv\|second-instance command=<cmd> directoryCount=<n> newTab=<bool> split=<bool>`；失败或遗留协议记录 `reason=unknown_command\|invalid_url\|legacy_scheme` | INFO/WARN；不打印本地目录全路径 |
| 旧配置兼容归一化（`tabby-core/src/utils/coportConfigCompat.ts`） | `[coport-config] normalize colorScheme=<renamed\|unchanged> lightColorScheme=<renamed\|unchanged>` | INFO；禁止打印 `configSync.token` 或密钥 |
| 语言解析（`tabby-core/src/services/locale.service.ts`） | `[coport-locale] configured=<值或 null> navigator=[前 3 项] resolved=<code> reason=configured\|auto\|fallback` | 回退记 WARN，其余记 DEBUG |
| 旧遥测标识清理与废弃调用（`HomeBaseService`） | `[coport-homebase] cleared legacy analytics keys count=<0-2>`；废弃方法记 `deprecated <method>()` | INFO/WARN；不打印 UUID 值 |
| 版本说明拉取（`releaseNotesTab.component.ts`） | `[coport-release-notes] page=<n> status=<HTTP 码> count=<n> outcome=ok\|empty\|error errorClass=<network\|http\|parse>` | 失败记 WARN；无鉴权头 |
| 产物验收校验（`scripts/coport/verify-release.mjs`） | 逐项 `[verify] <检查名> PASS\|FAIL <期望>/<实际>`；端点扫描命中时输出相对文件、命中端点与偏移 | 退出码非 0 即失败 |

## 交互过程

### 维护者推送 `v0.1.0` tag 发布独立版本

触发条件：维护者在 `app/package.json` 版本为 `0.1.0` 的提交上推送 `v0.1.0` tag。覆盖版本解析、打包签名、校验、GitHub Release 发布，以及 tag 与版本不一致时的失败路径；PR/main 构建使用显式非 tag 引用，固定为 `channel=dev` 并跳过 Release 作业，即使 HEAD 同时带有对应的发行 tag。

```mermaid
sequenceDiagram
    actor Dev as 维护者
    participant GHA as GitHub Actions/build.yml
    participant BM as CI macOS/scripts/build-macos.mjs
    participant VARS as 构建脚本/scripts/vars.mjs
    participant VER as 构建脚本/scripts/coport/version.mjs
    participant EB as 打包器/electron-builder
    participant VR as 校验脚本/scripts/coport/verify-release.mjs
    participant REL as CI Release/gh CLI
    Dev->>GHA: git push origin v0.1.0
    GHA->>GHA: Lint 作业（lint、typings、单测、standalone.test.mjs）
    GHA->>BM: node scripts/build-macos.mjs（GITHUB_REF=refs/tags/v0.1.0）
    BM->>VARS: import version
    VARS->>VER: resolveCoportVersion(base="0.1.0", ref, tagsAtHead, shortSha)
    alt tag 等于 v + baseVersion
        VER-->>VARS: { version: "0.1.0", channel: "release", tag: "v0.1.0" }
        BM->>EB: builder(extraMetadata.version="0.1.0", mac.identity="-", publish="never")
        EB-->>BM: Coport.app、dmg、zip
        BM->>BM: 生成 dist/SHA256SUMS.txt
        GHA->>VR: node scripts/coport/verify-release.mjs dist
        alt 全部检查通过
            VR-->>GHA: exit 0
            GHA->>REL: 下载 Coport-macOS-arm64 产物
            REL->>REL: gh release create/upload v0.1.0（dmg、zip、SHA256SUMS.txt）
        else 任一项检查失败
            VR-->>GHA: exit 1（打印 [verify] FAIL 明细）
            Note over GHA: 中止流水线，不发布 Release
        end
    else tag 与 baseVersion 不一致
        VER-->>VARS: throw Error(COPORT_TAG_MISMATCH)
        VARS-->>BM: 进程 exit 1
        Note over GHA: macOS-Build 失败，阻断错误发版
    end
```

### 用户打开 `coport://open` 深链拉起本地目录终端

触发条件：用户通过系统或命令行打开 `coport://open?directory=%2FUsers%2Fme%2Fproj`。覆盖冷启动、已运行实例、首次启动协议注册与历史 `tabby` 释放，以及非法/遗留 URL 处理。

```mermaid
sequenceDiagram
    actor U as 用户
    participant LS as macOS/LaunchServices
    participant IDX as 主进程/app/lib/index.ts
    participant URLH as 主进程/app/lib/urlHandler.ts
    participant WIN as 主进程/app/lib/window.ts
    participant HA as 渲染进程/tabby-electron hostApp.service
    participant LD as 渲染进程/tabby-local 目录处理器
    U->>LS: open coport://open?directory=...
    LS->>IDX: app.on("open-url", url)
    alt 冷启动（首窗尚未派发 CLI）
        IDX->>IDX: process.argv.push(url)
        IDX->>LS: setAsDefaultProtocolClient("coport")
        IDX->>LS: 若 isDefaultProtocolClient("tabby") 则 removeAsDefaultProtocolClient("tabby")
        IDX->>WIN: ready 后 dispatchCliArguments(process.argv, cwd)
    else 应用已运行
        IDX->>WIN: await startupComplete，handleSecondInstance([url], cwd)
    end
    WIN->>URLH: isCoportURL(arg) 与 parseCoportURL(url)
    alt 合法命令（如 open）
        URLH-->>WIN: { _: ["open"], directory, newTab, split }
        WIN->>HA: webContents.send("cli", parsed, cwd, secondInstance, deliveryId)
        HA->>LD: 打开对应目录本地终端标签
        HA->>WIN: ipcRenderer.send("cli:handled", deliveryId)
    else 未知命令或非法 URL
        URLH-->>WIN: null（记录 [coport-url] reason=unknown_command|invalid_url）
        WIN->>WIN: 仅聚焦窗口，不新建标签
    else 遗留 tabby:// 链接
        WIN->>WIN: 视为空命令（记录 [coport-url] reason=legacy_scheme），仅聚焦窗口
    end
```

### 携带旧配置的用户首次启动 Coport 0.1.0

触发条件：旧 `config.yaml`（`version: 8`）含 `enableAnalytics: true`、`configSync: { host: "https://api.tabby.sh", token: "...", auto: true }`、`language: "ja-JP"` 以及 `terminal.colorScheme.name: "Tabby Default"`。覆盖幂等兼容归一化、语言回退与旧遥测键清理。

```mermaid
sequenceDiagram
    participant CS as 渲染进程/tabby-core ConfigService
    participant NORM as 渲染进程/tabby-core utils/coportConfigCompat.ts
    participant LOC as 渲染进程/tabby-core LocaleService
    participant RES as 渲染进程/tabby-core utils/coportLocale.ts
    participant HB as 渲染进程/tabby-core HomeBaseService
    participant FS as 磁盘/userData config.yaml
    CS->>FS: 读取并按需解密 config.yaml（version: 8）
    CS->>NORM: normalizeCoportConfig(config)
    NORM-->>CS: Tabby Default -> Coport Default（幂等，保持 version: 8；enableAnalytics/configSync 不改动且无人读取）
    CS-->>LOC: config.ready$
    LOC->>RES: resolveCoportLanguage("ja-JP", navigator.languages)
    RES-->>LOC: { code: "en-US", reason: "fallback" }
    Note over LOC: 记录 WARN 日志，安全加载 locale/en-US.po，不会触发模块缺失异常
    HB->>HB: 构造时移除 localStorage.analyticsUserID 与 installEventSent
    Note over HB: 无 Mixpanel/Sentry/ConfigSync 代码，零上游网络请求
```

### 用户在设置页查看版本说明与外链

触发条件：用户在“设置 → 应用”点击 What's new、GitHub、Report a problem，或在菜单栏点击 Help → Website。覆盖有发布、无发布空态与异常失败三种路径。

```mermaid
sequenceDiagram
    actor U as 用户
    participant ST as 渲染进程/tabby-settings settingsTab
    participant RNT as 渲染进程/tabby-settings releaseNotesTab
    participant RNU as 渲染进程/tabby-settings utils/releaseNotes.ts
    participant HB as 渲染进程/tabby-core HomeBaseService
    participant PS as 渲染进程/tabby-electron PlatformService
    participant MENU as 主进程/app/lib/coport/helpMenu.ts
    participant GH as GitHub/UberPrinz/coport
    U->>ST: 点击 What's new
    ST->>RNT: openNewTabRaw(ReleaseNotesComponent)
    RNT->>GH: GET COPORT_LINKS.releasesApi?page=1
    GH-->>RNT: HTTP status + body
    RNT->>RNU: parseReleasesResponse(status, body)
    alt status=200 且非空数组
        RNU-->>RNT: { kind: "ok", releases }
        Note over RNT: 渲染列表，后续页空数组时停止分页
    else status=200 且第 1 页为空数组
        RNU-->>RNT: { kind: "empty" }
        Note over RNT: 显示“暂无版本说明”与“在 GitHub 查看”按钮（COPORT_LINKS.releases）
    else 网络失败、非 200 或非数组响应
        RNU-->>RNT: { kind: "error", errorClass }
        Note over RNT: 显示“无法加载版本说明”与“在 GitHub 查看”按钮并记录 WARN
    end
    U->>ST: 点击 GitHub 或 Report a problem
    ST->>HB: openGitHub() / reportBug()
    HB->>PS: openExternal(COPORT_LINKS.repository / newIssue?body=...)
    PS->>GH: shell.openExternal(url)
    U->>MENU: 点击菜单 Help → Website
    MENU->>GH: shell.openExternal(COPORT_LINKS.website)
```

### 用户使用插件商店并加载第三方 Tabby 插件

触发条件：用户在“设置 → 插件”搜索插件，或在 `userData/plugins` 安装第三方 `tabby-*` 插件后重启。

```mermaid
sequenceDiagram
    actor U as 用户
    participant PMUI as 渲染进程/tabby-plugin-manager pluginsSettingsTab
    participant PMS as 渲染进程/tabby-plugin-manager PluginManagerService
    participant NPM as 外部/registry.npmjs.com
    participant PL as 渲染进程/app/src/plugins.ts
    participant ENTRY as 渲染进程/app/src/entry.ts
    U->>PMUI: 输入关键词 serial
    PMUI->>PMS: listAvailable("serial")
    PMS->>NPM: GET /-/v1/search?text=keywords:tabby-plugin serial&size=250
    PMS->>NPM: GET /-/v1/search?text=keywords:terminus-plugin serial&size=250
    alt 请求成功
        NPM-->>PMS: 插件条目列表
        PMS-->>PMUI: 去重与黑名单过滤后的 PluginInfo[]
    else 网络异常
        NPM-->>PMS: reject
        PMS-->>PMUI: 错误流（保留既有错误提示）
    end
    Note over PL: 应用启动扫描内置与第三方插件
    PL->>PL: findPlugins()（13 个内置插件，不含 tabby-web；加载 userData/plugins/node_modules/tabby-*）
    PL-->>ENTRY: plugins[]
    ENTRY->>ENTRY: bootstrap(plugins)
    alt 第三方插件引导抛错
        ENTRY->>ENTRY: 写入 safeModeReason 并以 safeMode 重启，展示 Coport 安全模式弹窗
    end
```

### MCP 客户端以旧参数 `--tabby` 接入并遇到断连

触发条件：已有 AI 客户端配置沿用 `coport-mcp --tabby` 连接 `mcp.sock`。

```mermaid
sequenceDiagram
    participant AI as AI 客户端
    participant SHIM as Coport.app/Contents/MacOS/coport-mcp
    participant HOST as 主进程/app/lib/coport/mcpHost.ts
    participant TOOLS as 主进程/app/lib/coport/mcpTools.ts
    AI->>SHIM: 启动 coport-mcp --tabby（stdio）
    Note over SHIM: 忽略旧参数，连接 mcp.sock（未运行时 --coport-background 后台拉起）
    AI->>HOST: initialize
    HOST-->>AI: serverInfo { name: "Coport", version: app.getVersion() }
    AI->>HOST: tools/list
    HOST->>TOOLS: 读取 6 个工具定义
    TOOLS-->>AI: write_serial / open_serial 等 6 个工具（Coport 文案，schema 不变）
    AI->>TOOLS: tools/call read_terminal
    alt 终端不可用
        TOOLS-->>AI: isError=true, error { code: "channel_lost", message: "Coport terminal is unavailable", retryable: true }
    else 正常
        TOOLS-->>AI: structuredContent 响应
    end
```

## 交互协议

公共约定：以下内部接口均为同仓 TypeScript/Node 模块；外部 HTTP 仅 GitHub REST（版本说明）与 npm registry（插件商店），均为匿名只读请求。

### 功能：版本解析 `resolveCoportVersion`

构建脚本在打包时决定写入应用的语义化版本号。

| 项目 | 定义 |
|---|---|
| 发送方／接收方 | `scripts/vars.mjs` → `scripts/coport/version.mjs`（设计提议） |
| 协议入口 | `export function resolveCoportVersion(input: { baseVersion: string, ref?: string, tagsAtHead: string[], shortSha?: string }): { version: string, channel: 'release' \| 'dev', tag: string \| null }` |
| 前提 | `baseVersion` 读自 `app/package.json`；`ref` 取 `process.env.GITHUB_REF`；`tagsAtHead` 取 `git tag --points-at HEAD`；`shortSha` 取 `git rev-parse --short=8 HEAD`（无 git 时为 `undefined`） |
| 成功结果 | 同步纯函数返回版本对象，无文件副作用 |

#### 请求字段

| 字段路径 | 类型 | 必填 | 含义 | 约束 |
|---|---|---|---|---|
| `input.baseVersion` | string | 是 | 基础版本 | 严格匹配 `/^\d+\.\d+\.\d+$/`（无预发布或构建元数据），否则抛错 |
| `input.ref` | string | 否 | CI Git 引用 | 如 `refs/tags/v0.1.0`、`refs/heads/main`、`refs/pull/7/merge`；显式非空时以该引用为准，缺省或空串时使用本地 HEAD tag |
| `input.tagsAtHead` | string[] | 是 | 指向 HEAD 的 tag 列表 | 可为空数组。仅当 `ref` 缺省或为空串时使用，只匹配 `v${baseVersion}` |
| `input.shortSha` | string | 否 | 8 位小写十六进制提交哈希 | 缺省时开发后缀回退为 `dev.local` |

#### 成功响应与错误处理

| 字段／错误码 | 类型／条件 | 含义与调用方处理 |
|---|---|---|
| `version` | string | `release` 为 `0.1.0`；`dev` 为 `0.1.0-dev.g<shortSha>`（前缀 `g` 避免纯数字前导零违反 SemVer）或 `0.1.0-dev.local`，保证 `semver.valid(version)` 非空 |
| `channel` | `'release' \| 'dev'` | 显式非空 `ref` 仅在等于 `refs/tags/v` + `baseVersion` 时为 `'release'`。其他 tag 引用报错，非 tag 引用固定为 `'dev'`。仅在 `ref` 缺省或为空串时按 `tagsAtHead` 是否包含 `v` + `baseVersion` 选择频道 |
| `tag` | `string \| null` | `release` 时为 `'v' + baseVersion`，否则 `null` |
| `COPORT_VERSION_INVALID` | `baseVersion` 非严格 `X.Y.Z` | `vars.mjs` 不吞错，构建进程 exit 1 |
| `COPORT_TAG_MISMATCH` | `ref` 以 `refs/tags/` 开头但与 `v${baseVersion}` 不等 | 同上，CI 阻断错误 tag 发布 |

```js
resolveCoportVersion({ baseVersion: '0.1.0', ref: 'refs/tags/v0.1.0', tagsAtHead: ['v0.1.0'], shortSha: '33c9177b' })
// => { version: '0.1.0', channel: 'release', tag: 'v0.1.0' }
resolveCoportVersion({ baseVersion: '0.1.0', ref: 'refs/heads/main', tagsAtHead: ['v0.1.0'], shortSha: '33c9177b' })
// => { version: '0.1.0-dev.g33c9177b', channel: 'dev', tag: null }
```

### 功能：发布产物与校验契约（`verify-release.mjs`）

本机或 CI 打包后统一验证 macOS 产物完整性与零上游端点残留。

| 项目 | 定义 |
|---|---|
| 发送方／接收方 | `scripts/build-macos.mjs` → `scripts/coport/verify-release.mjs`（设计提议）→ CI Release 作业 |
| 入口 | `node scripts/coport/verify-release.mjs <distDir>`（默认 `dist`） |
| 失败语义 | 任一项不满足即打印 `[verify] <检查名> FAIL ...` 并以 exit 1 退出，CI 不上传不发版 |

| 校验项 | 必须满足的约束 |
|---|---|
| 产物文件 | 存在 `mac-arm64/Coport.app`、`coport-<version>-macos-arm64.dmg`、`coport-<version>-macos-arm64.zip`、`SHA256SUMS.txt` |
| 校验和 | `SHA256SUMS.txt` 仅含按文件名排序的 dmg 与 zip 两行（`<64位小写hex>  <文件名>`，LF），`shasum -a 256 -c` 全部 OK |
| ad-hoc 签名 | `codesign --verify --deep --strict Coport.app` 与 `codesign --verify --strict Coport.app/Contents/MacOS/coport-mcp` 均退出码 0 |
| `Info.plist` | `CFBundleIdentifier === 'io.github.uberprinz.coport'`、`CFBundleShortVersionString === <version>`、`CFBundleURLTypes` 合并后的 schemes 恰为 `['coport']`、`NSHumanReadableCopyright === 'Copyright © 2026 Coport contributors'` |
| 随包资源 | 存在 `Contents/Resources/LICENSE` 与 `Contents/Resources/THIRD_PARTY_NOTICES.md`；不存在 `Contents/Resources/extras/clink` 与 `Contents/Resources/extras/automator-workflows`；`Contents/Resources/builtin-plugins/` 不含 `tabby-web` |
| 第一方端点扫描 | 经 `@electron/asar` 扫描 `app.asar` 内 `dist/*.js` 及 `builtin-plugins/tabby-*/dist/*.js`，以下禁用端点命中数为 0：`api.mixpanel.com`、`sentry.io`、`api.tabby.sh`、`app.tabby.sh`、`translate.tabby.sh`、`tabby.sh/go`、`discord.gg`、`api.keygen.sh`、`eugeny.github.io`、`repos/eugeny/tabby`、`github.com/Eugeny/tabby` |

### 功能：`coport://` URL 协议

用户或外部工具通过自定义 URL 协议向 Coport 派发 CLI 等价命令。

| 项目 | 定义 |
|---|---|
| 发送方／接收方 | macOS LaunchServices（`open-url`）或 CLI/second-instance 参数 → `app/lib/urlHandler.ts`（`isCoportURL` / `parseCoportURL`）→ `app/lib/window.ts` |
| 协议入口 | `coport://<command>?<query>` 或 `coport:///<command>?<query>` |
| 常量定义 | `export const COPORT_URL_SCHEME = 'coport'` |

| 字段／场景 | 约束与处理规则 |
|---|---|
| scheme | 不区分大小写，必须为 `coport`；`isCoportURL` 对 `tabby://` 返回 `false` |
| command（host 或首 path 段） | 不区分大小写，匹配 `createParserConfig().commands`（`open`、`run`、`profile`、`paste`、`recent`、`quickConnect`）；未知命令返回 `null` 并记 `[coport-url] reason=unknown_command` |
| `open` 的 query 参数 | `directory`（可重复，UTF-8 百分号编码，单值返回 string，多值返回 string[]）；`new-tab`（同时写 `newTab`）与 `split` 按 boolean（`true` 或空串为 true）解析；其他命令参数按 `options`/`positionals` 定义的 `type` 解析 |
| 遗留 `tabby://` 参数 | `window.ts` 检测到 `tabby://` 参数时视为空命令 `{ _: [] }`，仅聚焦窗口并记录 `reason=legacy_scheme` |
| 非隔离首启注册 | `index.ts` 调用 `app.setAsDefaultProtocolClient('coport', ...)`；若 `app.isDefaultProtocolClient('tabby')` 为真，尽力调用 `app.removeAsDefaultProtocolClient('tabby')` 并记日志（失败不阻断启动）。隔离目录（`--user-data-dir`）跳过系统注册 |

```text
coport://open?directory=%2FUsers%2Fme%2Fboard-a&directory=%2FUsers%2Fme%2Fboard-b&new-tab=true
=> { _: ['open'], directory: ['/Users/me/board-a', '/Users/me/board-b'], 'new-tab': true, newTab: true }
```

### 功能：CLI 帮助与参数解析（`app/lib/cli.ts`）

- 现有命令集与选项（`open`、`run`、`profile`、`paste`、`recent`、`quickConnect`、`--debug`、`--hidden`、`--version`、`--help`）全部保留不变。
- `ParserConfig.usage` 改为 `'coport [command] [arguments]'`，yargs 调用 `.scriptName('coport')`。
- 新增导出 `renderCliHelp(version?: string): Promise<string>`，使用 yargs 回调收集 `--help` 输出供 L0 单测断言，不退出进程。

### 功能：外链单一事实源 `COPORT_LINKS`

定义于 `tabby-core/src/coportLinks.ts`（设计提议），并由 `tabby-core/src/api/index.ts` 导出：

| 键 | 固定值（`as const`） | 消费方 |
|---|---|---|
| `repository` | `https://github.com/UberPrinz/coport` | `HomeBaseService.openGitHub()`、废弃方法兜底 |
| `newIssue` | `https://github.com/UberPrinz/coport/issues/new` | `HomeBaseService.reportBug()` |
| `releases` | `https://github.com/UberPrinz/coport/releases` | `ReleaseNotesComponent` 空态/错误态“在 GitHub 查看” |
| `releasesApi` | `https://api.github.com/repos/UberPrinz/coport/releases` | `ReleaseNotesComponent.loadReleases()` |
| `latestReleaseApi` | `https://api.github.com/repos/UberPrinz/coport/releases/latest` | `ElectronUpdaterService`（保持休眠） |
| `website` | `https://github.com/UberPrinz/coport` | `app/lib/coport/helpMenu.ts`（Help → Website） |
| `cwdDetectionDoc` | `https://github.com/UberPrinz/coport#remote-working-directory-detection` | `tabby-ssh` 工作目录检测提示（对应 README 同名章节） |

### 功能：`HomeBaseService` 公共 API 兼容

保留 `tabby-core` 导出的 `HomeBaseService` 类与签名以兼容第三方插件，彻底移除 `mixpanel` 导入与依赖：
- `openGitHub()`：打开 `COPORT_LINKS.repository`。
- `reportBug()`：打开 `COPORT_LINKS.newIssue?body=...`（沿用 Version/Platform/Plugins/Frontend 诊断字段）。
- `openDiscord()` / `openTranslations()`（`@deprecated`）：重定向打开 `COPORT_LINKS.repository` 并记 WARN；内置 UI 不再调用。
- `enableAnalytics()`（`@deprecated`）：空操作并记 WARN，零网络请求、不写 `localStorage`。
- `getAnalyticsProperties()`（`@deprecated`）：返回 `{}`；`mixpanel` 恒为 `null`。
- 构造时幂等清理 `window.localStorage` 中遗留的 `analyticsUserID` 与 `installEventSent`。

### 功能：旧配置兼容归一化（`coportConfigCompat.ts`）

- 保持 `config.yaml` 的 `version: 8` 不变，避免引入持久化 schema 版本号迁移或与上游未来 `version: 9` 冲突。
- 新增纯函数 `normalizeCoportConfig(config: any): { colorSchemeRenamed: boolean, lightColorSchemeRenamed: boolean }`，在 `ConfigService.migrate()` 末尾幂等调用：
  - 若 `config.terminal?.colorScheme?.name === 'Tabby Default'`，改写为 `'Coport Default'`（仅改名，保留颜色数组）；
  - 若 `config.terminal?.lightColorScheme?.name === 'Tabby Default Light'`，改写为 `'Coport Default Light'`；
  - 对残留的 `enableAnalytics`、`configSync.*` 与不受支持的 `language` 不作破坏性删除（语言由运行时安全回退，降级到旧版无数据丢失）。

### 功能：语言解析 `resolveCoportLanguage`（`coportLocale.ts`）

- 常量 `COPORT_LANGUAGES = [{ code: 'en-US', name: 'English' }, { code: 'zh-CN', name: '简体中文' }] as const`；`LocaleService.allLanguages` 指向该列表；移除原愚人节改名分支（引用已删除的 `en-GB`）；`registerLocaleData` 仅保留 `en` 与 `zh`。
- `resolveCoportLanguage(configured: string | null | undefined, navigatorLanguages: readonly string[]): { code: 'en-US' | 'zh-CN', reason: 'configured' | 'auto' | 'fallback' }`：
  - `configured` 属于支持列表 → 返回 `{ code: configured, reason: 'configured' }`；
  - `configured` 非空但不受支持（如旧配置 `ja-JP`、`zh-TW`、`en-GB`）→ 返回 `{ code: 'en-US', reason: 'fallback' }` 并记 WARN；
  - `configured` 为空（自动模式）→ 依次扫描 `navigatorLanguages`，精确匹配或 `zh*` 映射 `zh-CN`、`en*` 映射 `en-US`，首个命中返回 `{ code, reason: 'auto' }`；无命中返回 `{ code: 'en-US', reason: 'auto' }`。
- `LocaleService.setLocale(lang)` 额外对入参白名单校验，非法值强制回退 `'en-US'`，确保 `require('../../../locale/${lang}.po')` 永不抛模块缺失异常。

### 功能：版本说明拉取与空/错误态处理（`releaseNotes.ts`）

- 请求：`GET https://api.github.com/repos/UberPrinz/coport/releases?page={page}`，Header `Accept: application/vnd.github.v3+json`，无 body。
- 纯函数 `parseReleasesResponse(status: number, body: unknown): { kind: 'ok', releases: Release[] } | { kind: 'empty' } | { kind: 'error', errorClass: 'http' | 'parse' }`：
  - `status === 200` 且 `Array.isArray(body)` 且非空 → `kind: 'ok'`（`name` 为空时回退 `tag_name`，`body` 为空时视为空串，经 `marked` + `DomSanitizer.sanitize(SecurityContext.HTML, ...)` 渲染）；
  - `status === 200` 且 `Array.isArray(body)` 且为空 → `kind: 'empty'`（第 1 页显示“No release notes yet”与“Open on GitHub”按钮；后续页停止分页请求）；
  - 非 200 → `kind: 'error', errorClass: 'http'`；非数组 → `kind: 'error', errorClass: 'parse'`；网络异常由调用方捕获为 `errorClass: 'network'`，均显示“Could not load release notes”与“Open on GitHub”按钮（打开 `COPORT_LINKS.releases`）并记 WARN。

### 功能：MCP 握手版本与文案增量

- 工具名称、数量（6 个）、`inputSchema`、`structuredContent`、`error.code` 与 `retryable` 保持 100% 不变；`coport-mcp --tabby` 继续兼容。
- 变更项：
  - `mcpHost.ts`：`serverInfo.version` 从硬编码 `'1.0.0'` 改为 `app.getVersion()`；
  - `mcpTools.ts` `write_serial` 描述：`... Coport shared sessions reject conflicting input. ...`；
  - `mcpTools.ts` `open_serial` 描述：`Open or join a Coport shared serial profile and bind this MCP connection to its session.`；
  - `mcpTools.ts` `channelLost` 提示：`Coport terminal is unavailable`。

### 功能：品牌视觉资源与文案规范

- `app/assets/logo.svg` 与 `build/icons/icon.svg`：按 `build/mac/icon.icns` 视觉手工绘制纯矢量 SVG（`viewBox="0 0 1024 1024"`，深蓝圆角方形 `#232B4A`→`#151A30` + 薄荷绿 `#7BE3C8` 圆头 `>_`，无位图嵌入）。
- `app/assets/tray-darwinTemplate.png`（16×16）、`@2x`（32×32）、`tray-darwinHighlightTemplate*.png`：纯黑＋透明单色 `>_` 模板图，由 `scripts/coport/generate-brand-assets.mjs` 通过系统 `sips` 生成并提交入库；`app/assets/tray.png`（32×32）与 `build/icons/{16..512}.png` 从 `icon.icns` 导出缩放生成。
- 所有用户可见界面文案（`app/index.pug`、欢迎页、空启动页、标题栏、默认窗口标题、设置页、安全模式/保险库弹窗、`tabby-terminal` 默认配色与 `%COMSPEC%`、`tabby-ssh` 工作目录检测/空密码/X11、`tabby-auto-sudo-password` 粘贴徽标、`tabby-electron` 更新提示）全面改为 Coport，去除启动屏/欢迎页/空启动页的 `sup α`；`locale/zh-CN.po` 同步更新并清零 Tabby 品牌译文。

## 对外协议变更

比较基线：`UberPrinz/product_able` 提交 `33c9177b`（与 `origin/main` 相同）。

| 接口／字段／行为 | 变更类型 | 变更前 | 变更后 | 适配与兼容 |
|---|---|---|---|---|
| 系统 URL 协议 | 修改 | `Info.plist` 与运行时注册 `tabby://` | 仅声明与注册 `coport://`；非隔离首启尽力释放历史 `tabby` 默认处理器 | 用户脚本将 `tabby://` 改为 `coport://`，命令与 query 语义不变；README 说明 |
| `urlHandler.ts` 导出 | 修改 | `isTabbyURL` / `parseTabbyURL` | `COPORT_URL_SCHEME`、`isCoportURL`、`parseCoportURL` | 仓库内调用方与测试同步更新 |
| 应用版本号推导 | 修改 | `git describe --tags`（输出 `1.0.239-nightly.0`） | `app/package.json` 单一事实源（`0.1.0` / `0.1.0-dev.g<sha8>`） | 维护者按 `v<version>` 打 tag；不再依赖上游 tag |
| `scripts/vars.mjs` 导出与构建发布 | 删除/修改 | 导出 `keygenConfig`；`builtinPlugins`/`allPackages` 含 `tabby-web`/`web`/`tabby-web-demo`；存在 Keygen/publish 路径 | 删除 `keygenConfig` 与 web 包；统一由 `build-macos.mjs` 生成 `SHA256SUMS.txt` 并由 CI Release 上传 | 仓库构建脚本与 CI 同步更新 |
| `HomeBaseService`（`tabby-core` 公共 API） | 修改 | `enableAnalytics` 启动 Mixpanel；`openDiscord`/`openTranslations` 打开上游站点 | 移除 Mixpanel；废弃方法保留为无害兼容空壳/重定向至 `COPORT_LINKS.repository` | 第三方 Tabby 插件无需改代码即可编译运行 |
| `COPORT_LINKS`（`tabby-core` 公共 API） | 新增 | 此前不存在 | 导出只读外链对象 | 内置与第三方插件可选引用 |
| `LocaleService.allLanguages` | 修改 | 24 项（含 26 份 `.po`） | 2 项（`en-US`、`zh-CN`） | 旧配置中其他语言运行时平滑回退 `en-US` |
| `tabby-settings` 云同步页签（`config-sync`） | 删除 | 注册 `ConfigSyncSettingsTabProvider` 与后台服务 | 彻底移除，无替代；旧配置 `configSync` 字段静默忽略 | `ConfigSyncService` 从未导出，无外部插件破坏 |
| 内置默认配色名 | 修改 | `Tabby Default` / `Tabby Default Light` | `Coport Default` / `Coport Default Light` | 启动加载时幂等归一化（保持 `config.version: 8`） |
| MCP `serverInfo.version` 与文案 | 修改 | `1.0.0`；2 条工具描述与 `channel_lost.message` 含 Tabby | `app.getVersion()`；统一为 Coport | 工具名/schema/错误码不变；仓库快照与回归断言同步更新 |
| CLI 帮助用法行 | 修改 | `tabby [command] [arguments]` | `coport [command] [arguments]` | 纯展示文案变更 |
| CI 门禁 | 删除/新增 | `check-upstream-diff.mjs` 上游白名单校验 | 移除白名单门禁；改用 `standalone.test.mjs` 品牌扫描与 `verify-release.mjs` 产物端点扫描 | 上游修复改为按需 cherry-pick；冻结 `upstream-changes.md` |
| macOS 随包资源与版权行 | 修改 | 含 `extras/clink` 与 `extras/automator-workflows`；版权为 `Tabby Developers` | 排除上述两目录，新增 `Resources/LICENSE` 与 `THIRD_PARTY_NOTICES.md`；版权为 `Copyright © 2026 Coport contributors` | 未来 Windows 构建通过 `win.extraResources` 保留 clink |

回退说明：本变更无远端服务状态耦合，回退只需重装旧版 `Coport.app`；因未升级 `config.version` 且未删除旧配置字段，回退不会导致配置不可读（仅旧版不识别 `coport://`）。

## 验收矩阵

以下为计划验证，尚未执行。级别：L0 静态与单元／L1 主机集成／L2 仿真环境／L3 真实设备·脚本驱动／L4 真实设备·人工操作。`$APP` 指打包产物 `dist/mac-arm64/Coport.app`（或 `COPORT_BUILD_OUTPUT` 下对应路径）。

| 用户场景／验收项 | 级别 | 自动化入口（L0–L3）／验收方式 | 用户视角通过标准与证据 |
|---|---|---|---|
| 打包产出独立身份的 Coport 安装包、签名与校验文件 | L2 `[重测·收尾]` | `ARCH=arm64 node scripts/build-macos.mjs && node scripts/coport/verify-release.mjs dist`（`verify-release.mjs` 为提议新增） | 产出 `Coport.app`、`coport-<version>-macos-arm64.{dmg,zip}` 与 `SHA256SUMS.txt`；`shasum -a 256 -c` 全通过；`CFBundleIdentifier=io.github.uberprinz.coport`；app 与 `coport-mcp` 均通过 `codesign --verify --strict`；随包有 LICENSE/NOTICES 且无 clink/automator；退出码 0 |
| 版本号按发布 tag 与开发构建正确生成且 tag 错配阻断发布 | L0 | `node --experimental-strip-types --test scripts/coport/sim/standalone.test.mjs`（提议新增，`version` 组） | 覆盖：匹配 tag 输出 `0.1.0`；显式非 tag 引用即使遇到匹配的 HEAD tag 仍输出 `0.1.0-dev.g<sha8>`；本地 HEAD 上历史 `v1.0.238` 被忽略；无 git 回退 `dev.local`；错配 tag 抛 `COPORT_TAG_MISMATCH`；非法基础版本抛 `COPORT_VERSION_INVALID`；退出码 0 |
| 应用内各处展示版本 0.1.0 且无 1.0.238 残留 | L2 `[重测·收尾]` | `node scripts/coport/sim/standalone_app.mjs "$APP" --scenario brand-ui`（提议新增） | 设置页、空启动页 `Version:` 与托盘 tooltip 均等于 `Info.plist` `CFBundleShortVersionString` 且匹配由 `app/package.json` 的 `version` 推导的发行版或 `-dev.g<sha8>` 开发版，页面不含 `1.0.2`；保留报告 JSON 与截图 |
| 应用包仅向系统声明 coport:// 协议 | L1 | `verify-release.mjs`（`Info.plist` 检查）+ `standalone.test.mjs`（`electron-builder.yml` 一致性组） | `CFBundleURLTypes` 协议列表恰为 `['coport']`；源码不含 `setAsDefaultProtocolClient('tabby')`；退出码 0 |
| 通过 coport://open 链接在冷启动和已运行时打开目标目录标签 | L1 + L2 | L1：`node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs`（扩展 `coport://` 与拒绝 `tabby://` 用例）；L2：`standalone_app.mjs "$APP" --scenario url`（提议新增） | 冷启动与 second-instance 两种方式均打开 cwd 等于目标目录的本地终端标签；`tabby://` 参数不新建标签并记录 `reason=legacy_scheme`；保留测试输出与主进程日志 |
| 安装 0.1.0 后 Coport 接管 coport:// 且不占用 tabby:// | L3 | 维护者主机安装打包版并首启后，通过 JXA 查询 `LSCopyDefaultHandlerForURLScheme('coport')` 与 `'tabby'`（`standalone_app.mjs --scenario launchservices`，提议） | `coport` 默认处理器为 `io.github.uberprinz.coport`；`tabby` 不指向 `io.github.uberprinz.coport`（若历史测试包注册未能经 API 释放，记录日志与已知边界不阻塞） |
| 欢迎页与设置页不再出现遥测、Discord、翻译站与云同步入口 | L2 | `standalone_app.mjs "$APP" --scenario brand-ui` | 欢迎页与设置页 DOM 不含 Enable analytics、Discord、Help translate、Config sync 元素，设置导航不含 `config-sync`；保留 DOM 快照与截图 |
| 旧配置残留遥测与云同步字段时正常启动且零上游请求 | L1 + L2 | L1：`verify-release.mjs` 第一方 JS 端点扫描；L2：`standalone_app.mjs "$APP" --scenario legacy-config`（CDP 持续监听 `Network.requestWillBeSent` 30s，含打开设置与版本说明） | 产物扫描禁用端点命中为 0；运行无安全模式弹窗；捕获的外部请求不含 mixpanel/sentry/`*.tabby.sh`/keygen/`repos/eugeny`，仅允许 `api.github.com/repos/UberPrinz/coport/releases`；`localStorage.analyticsUserID` 已清除，旧配色归一化为 `Coport Default` 且 `config.version` 保持 8；保留请求清单 JSON |
| GitHub、反馈问题、版本说明与菜单 Website 均指向 UberPrinz/coport | L1 + L2 | L1：`npm run test:unit`（新增 `tabby-core/test/coportStandalone.test.ts` 覆写 `COPORT_LINKS`/`HomeBaseService` 与 `buildHelpMenu`）；L2：`standalone_app.mjs "$APP" --scenario links`（拦截 `openExternal` 点击各按钮） | 捕获的全部 URL 均以 `https://github.com/UberPrinz/coport` 开头；反馈问题 body 含当前版本号；退出码 0 |
| 版本说明在暂无发布或网络失败时给出明确提示且不死循环 | L0 + L2 | L0：`npm run test:unit`（新增 `tabby-settings/test/releaseNotes.test.ts`）；L2：`standalone_app.mjs "$APP" --scenario links` | L0 覆盖 200 非空/200 空/403/404/非数组/末页停止；L2 在当前 0 Release 下显示空态提示与“在 GitHub 查看”按钮且最多请求 1 次；保留截图 |
| 启动屏、欢迎页、空启动页、窗口标题、设置页与安全模式/保险库弹窗品牌统一 | L0 + L2 | L0：`standalone.test.mjs`（`brand` 组扫描模板、文案与 `en-US`/`zh-CN` po）；L2：`standalone_app.mjs "$APP" --scenario brand-ui`（中/英双语，损坏夹具触发安全模式，加密配置触发保险库弹窗） | L0 未登记的 Tabby 命中数为 0；L2 各界面文本不含 `Tabby`、默认窗口标题为 `Coport`、Logo 匹配新 `logo.svg`；保留截图与断言报告 |
| CLI 帮助显示 coport 品牌 | L0 + L2 | L0：`standalone.test.mjs` 调用 `renderCliHelp('0.1.0')`；L2：`"$APP/Contents/MacOS/Coport" --help --user-data-dir="$(mktemp -d)"` | 首行为 `coport [command] [arguments]`，输出不含 `tabby`（不区分大小写），退出码 0 |
| MCP 工具描述、握手版本与断连提示使用 Coport | L1 + L2 | `python3 -B scripts/coport/sim/wire_test.py "$APP"`（更新 `swift-mcp.json` 快照并断言 `serverInfo.version`）；`node scripts/coport/smoke.mjs "$APP"`（更新 `channel_lost` 断言） | 6 个工具 schema 与快照一致、描述不含 Tabby、`channel_lost.message === 'Coport terminal is unavailable'`、`serverInfo.name === 'Coport'`；退出码 0 |
| 语言列表仅含自动/英文/简体中文，旧语言配置平滑回退英文 | L0 + L2 | L0：`tabby-core/test/coportStandalone.test.ts`（`resolveCoportLanguage` 全分支）+ `standalone.test.mjs`（`locale/` 文件校验）；L2：`--scenario legacy-config`（`language: ja-JP`）与 `brand-ui` | 下拉选项仅 Automatic/English/简体中文；`ja-JP` 配置平滑以英文显示无报错；系统 `zh-Hans-CN` 自动模式显示中文；退出码 0 |
| 设置页插件入口可用并可检索 Tabby 插件市场 | L2（需联网） | `standalone_app.mjs "$APP" --scenario plugins-search`（打开插件页搜索 `serial`） | 15s 内返回至少 1 条 npm `tabby-plugin` 结果；已安装列表不含 `web`；无网时明确失败不伪装通过；保留条目与截图 |
| 第三方 `tabby-*` 插件加载机制保持兼容 | L0 + L2 | L0：`standalone.test.mjs`（`builtinPlugins` 与 `FORCE_ENABLE` 不含 `tabby-web`）；L2：`standalone_app.mjs "$APP" --scenario plugins-load`（`build-fixtures.mjs` 构建夹具 `tabby-coport-fixture` 放入隔离目录 `plugins/node_modules`） | 重启后已安装列表出现 `coport-fixture` 且其注册的 UI 能力生效，无安全模式弹窗；可离线验证；保留报告与截图 |
| 裁剪冗余后全量静态检查与单元测试零回归 | L0 | `npm run lint`、`npm run build:typings`、`npm run test:ssh-term`、`npm run test:unit`、`node --experimental-strip-types --test scripts/coport/sim/serial-profiles.test.mjs scripts/coport/sim/local-folder-shell.test.mjs tabby-local/test/localDirectoryQuickOpen.test.ts` | 全部退出码 0，用例总数不少于基线；保留命令输出与计数 |
| 共享串口、MCP（含 `--tabby`）、ADB、串口文件浏览器与目录速开打包回归 | L2 `[重测·收尾]` | `node scripts/coport/sim/build-fixtures.mjs && node --test scripts/coport/sim/{serial-arbitration,mcp-peer-uid,serial-fs-protocol,serial-fs-demux,serial-fs-mcp}.test.cjs`；`python3 -B scripts/coport/sim/wire_test.py "$APP"`；`python3 -B scripts/coport/sim/shim_autostart.py "$APP"`；`python3 -B scripts/coport/sim/coport_shells.py "$APP"`；`python3 -B scripts/coport/sim/serial_exec.py "$APP" all`；`node scripts/coport/sim/coport_serial_fs.mjs "$APP" --scenario browse,fallback,filter,coexist,env-intact,probe,busy,deferred-input,transfer,cancel,degrade,fault,disconnect,restart --rate 11520`；`node scripts/coport/sim/local_folder_shell.mjs "$APP"`；`node scripts/coport/smoke.mjs "$APP"` | 全部退出码 0，通过数不少于基线；保留命令、耗时与通过计数 |
| 根目录开源文档、合规声明、冗余清理与 CI 流水线配置 | L0 + L2 `[重测·收尾]` | L0：`standalone.test.mjs`（`docs`、`cleanup`、`ci` 组）；L2：PR 推送后的 GitHub Actions 运行 | 中英文 README 互链且覆盖核心嵌入式能力、安装（ad-hoc 说明）、MCP 配置、`coport://`、插件兼容、零遥测与开源致谢；`LICENSE` 与 `THIRD_PARTY_NOTICES.md` 合规；冗余目录/文件已清除；`build.yml` 无白名单门禁且 PR 运行 Lint + macOS-Build 绿灯 |

### 人工验收项（L4 · 用户视角）

| 用户场景 | 无法脚本化原因 | 用户动作 | 预期体验与 agent 判定依据 |
|---|---|---|---|
| macOS 实机打包版 Coport 品牌观感与插件商店体验 | Dock 图标、菜单栏浅/深色外观下的模板托盘图清晰度以及整体品牌视觉观感需人眼主观确认 | 在 macOS 实机打开打包版 `Coport.app`，依次查看 Dock 图标、菜单栏托盘图标（切换一次系统浅/深外观）、启动屏、欢迎页/空启动页与设置页（中/英文各切换一次），并打开「设置 → 插件」确认插件列表可见 | 用户确认各处均为 Coport 品牌与清晰图标且插件列表可见；agent 核对被测包 `CFBundleShortVersionString`、构建 commit SHA、L2 截图集及主进程日志无异常错误 |

## 编排方低风险代选决定记录

以下细节不改变 G1 确认的范围、对外协议与验收标准，合成两份方案时择优确定并记录依据：
1. **删除死文件 `app/dev-app-update.yml`**：当前无任何代码或打包配置引用它且自动更新已移除，直接删除优于重写维护死配置。
2. **保持 `config.version = 8` + 幂等运行时兼容归一化**：不升级 `config.version` 至 9，避免与未来可能 cherry-pick 的上游 Tabby 迁移号冲突，且用户降级无 schema 不兼容风险；旧 `Tabby Default` 配色在加载时自动归一化为 `Coport Default`，不支持的旧语言由 `resolveCoportLanguage` 运行时平滑回退 `en-US`。
3. **开发构建版本格式 `0.1.0-dev.g<sha8>`**：遵循 SemVer 且已有本仓 `extraMetadata.version` 在 macOS ad-hoc 打包的实测验证；无 git 环境回退 `0.1.0-dev.local`。
4. **macOS 包排除 Windows 专用 GPL-3.0 `extras/clink`**：降低开源许可分发义务，保留仓库源码与 `win.extraResources` 供未来 Windows 构建使用。
5. **自动语言模式下繁体中文系统映射 `zh-CN`**：相比回退英文对中文用户更友好，且为可逆细节。
6. **删除从未触发的 `.github/workflows/codeql-analysis.yml`**（监听废弃的 `master` 分支），仅保留统一维护的 `build.yml`。
7. **实际待删除多语言 README 为 9 份**（除 `README.md` 与 `README.zh-CN.md` 外实际为 `de-DE/es-ES/id-ID/it-IT/ja-JP/ko-KR/pl-PL/pt-BR/ru-RU`），按仓库实情清理。
8. **Mermaid 渲染限制**：当前环境未安装 `mmdc`，本文全部 Mermaid 图已完成静态语法核对，未执行 CLI 渲染。
