# 目录速开终端交付记录

## 阶段 1 · 非前端底座与 macOS 集成

- [目录速开终端与 macOS Finder 接管](../specs/local-folder-shell.md)
- `feat/local-folder-shell` 从 `ffb875f58890a5f874af9a07600e870a516f3114` 开始交付。
- 阶段 1 验证完成。本记录随阶段 1 提交，验证在提交前从同一份源码执行。
- 当前审查及 CI 修复轮次均为 0。统一审查随三阶段功能与全量验证收尾。

### 范围与交接

- Finder、Dock 与 CLI 路径统一投递至就绪窗口。启动时缓冲 Finder 的原始路径，运行期间使用 40 ms 归并。显式启动命令保留为首条命令，缓冲的 Finder 路径紧随其后投递。
- 主窗口主 frame 可通过 `coport-local-dir:resolve-paths` 获取 `directories`、`truncatedCount` 和 `errors`，通过 `coport-local-dir:list-downloads` 获取单层扫描结果。仅隔离启动支持 `COPORT_TEST_DOWNLOADS_DIR` 与 `COPORT_TEST_SERVICES_DIR` 夹具。
- CLI 投递 `directory: string[]`，现有单值 `tabby://open` 仍投递 `directory: string`，重复目录参数按顺序形成数组。`--new-tab` CLI 暴露 `newTab`。阶段 2 接入渲染器并按方案处理两个打开方式标志的优先级。
- macOS 注册候选 `public.folder` 查看器。Shell 集成和安装脚本共用同一套 Coport 快速操作生成逻辑。普通文件父目录在 shell 里通过参数展开提取，保留路径末尾换行。标签栏可调用 `PlatformService.getPathForFile?.(file)`。
- 阶段 2 接入目录速开、标签栏拖放和智能分屏，随后阶段 3 验证真实打包应用的 Finder、后台唤醒与串口保活，并记录全量 L0–L2 及统一审查结果。

### 验证证据

环境为本机 macOS 27.0.1（26A434，arm64），Node 22.23.5，Yarn 1.22.22。以下命令均退出 0。

| 命令 | 结果 |
|---|---|
| `node --experimental-strip-types --test scripts/coport/sim/local-folder-shell.test.mjs` | 9 项通过。覆盖路径去重与截断、权限拒绝、40 ms 归并与冷启动缓冲、Downloads 扫描、生成 plist 与真实 shell 参数传递、CLI / URL 和 `public.folder`。500 条混合条目扫描耗时 **6.93 ms**，返回最新 20 项。 |
| `npm run test:ssh-term` | 47 项通过。 |
| `npm run test:unit` | 11 项通过。 |
| `npm run build:typings` | 内置插件声明文件生成完成。 |
| `npm run lint` | 通过。 |
| `node scripts/coport/check-upstream-diff.mjs` | 相对 `54869e10` 的 139 个差异路径均已登记。 |
| `node_modules/.bin/tsc -p app/tsconfig.main.json --noEmit` | 主进程 TypeScript 检查通过。 |
| `node scripts/coport/install-macos.mjs --help` | 安装脚本在 Node 22 加载共享生成逻辑并展示 `--skip-shell-integration`。 |

L2 打包、真实窗口投递及串口保活测试留待阶段 3。Finder 菜单和实际拖放体验属于最终 L4 验收。
