# 串口文件浏览器 M2 交付记录

## 交付范围

M2 仅涉及渲染进程代码、前端 L0 单测与上游白名单登记，未修改 `app/lib/coport/*` 主进程代码：

- `tabby-ssh` 共享文件面板最小增量扩展（对 `SFTPSession` 与 `AdbFileBackend` 保持 100% 向后兼容）：
  - 在 `tabby-ssh/src/utils/filePanelState.ts` 与 `tabby-ssh/src/index.ts` 新增并导出 `SERIAL_FILE_PANEL_SCOPE = 'serial:shared'`（非 `ssh:` 前缀，不参与 50 个 SSH 作用域 LRU 淘汰，路径规范化语义与 `adb:shared` 一致）。
  - 在 `tabby-ssh/src/api/fileBackend.ts` 新增 3 个可选成员：`closedMessage`、`sequentialFolderDownload`、`confirmLargeTransfer`。
  - 在 `tabby-ssh/src/components/sftpPanel.component.ts` 适配 `closedMessage` 回退展示、单文件/目录下载及多文件/目录上传的 > 5 MB 前置确认与顺序单车道调度（取消时 0 次远端 IPC、不弹保存框、不建本地临时文件且取消对应 `FileUpload`），并在 `tabby-ssh/src/utils/filePanelFallback.ts` 将 `code === 'channel_lost'` 识别为通道关闭，同时确保 `busy`/`not_ready` 在已有列表时保留列表并提示错误条、无列表初始打开时进入 `loadError` 显示重试按钮。
- `tabby-serial` 共享文件面板与后端接入：
  - 更新 `tabby-serial/package.json`（新增 `"tabby-ssh": "*"` peerDependency）、`tabby-serial/tsconfig.json`（排除 `"test"`）与 `tabby-serial/src/index.ts`（导入 `TabbySSHModule`）。
  - 在 `tabby-serial/src/api.ts` 公开 `generationId`、`currentBaudrate`、`closed$`，并监听 `coport-serial-fs:state` 暴露按 `generation` 过滤的 `fileState$`（销毁时注销监听）。
  - 新增 `tabby-serial/src/serialFileBackend.ts`：导出零 Electron/DOM 依赖的 `SERIAL_LARGE_TRANSFER_THRESHOLD`（5 MiB）、`estimateSerialTransferSeconds`（上传 `w=1.01, eta=0.80`；下载按 M1 修订 `w=1.49, eta=0.85`）与 `formatSerialTransferEta`；实现 `SerialFileBackend`，完整对接 `coport-serial-fs:{open,list,stat,readlink,realpath,mkdir,rmdir,unlink,pull,read,push,write,finish,close}`、> 5 MB 动态波特率估算确认弹窗、串行上传队列与 `setPendingCommit(true)`、流式下载与取消 `close` 清理以及保留 `code`/`reason`/`retryable`/`details` 的错误映射。
  - 更新 `tabby-serial/src/components/serialTab.component.{ts,pug,scss}`：默认 `showFiles = false`（0 字节探测）；工具栏新增 `Files` 开关与租约占用指示（`fileState.lease !== 'idle'` 时提示「文件操作占用中，键入将稍后发送」及暂存字节数）；挂载共享 `<sftp-panel class="coport-serial-files bg-dark">`，每次 `initializeSession()` 成功后刷新 `files` 句柄引用以绑定新代次并调用 `coport-serial-fs:open({ generation, probe: true })`。
- L0 单测与配置登记：
  - 扩展 `tabby-ssh/test/filePanelNavigation.test.ts`，覆盖 `serial:shared` 永不淘汰、20/50 上限、跨重启持久化和错误分类，保留 1,000 条目过滤性能断言。
  - 新增 `tabby-serial/test/serialFileBackend.test.ts`，并将 `tabby-serial/test/*.test.ts` 纳入 `package.json` 的 `test:unit` 脚本；同步更新 `docs/coport/upstream-changes.md` 白名单登记。

分支为 `UberPrinz/serial_file_browser`，最终汇总 MR 目标分支为 `main`。起点为 `11b225ed004a7cd165bad9044745bf79761bf21d`（M1 提交）。终点是首次加入本记录的 M2 提交，可用 `git log -1 --diff-filter=A --format=%H -- docs/delivery/serial-file-browser-M2.md` 取得完整 SHA。

## 方案偏差

无方案偏差；下载耗时估算已采用定版规格与 M1 修订后的 1.49 倍线长公式。

## 验证证据

2026-12-04，在仓库根目录顺序运行全部 M2 静态检查、插件构建、定向 L0 单测与上游白名单门禁并记录墙钟耗时（同时复核 `tabby-adb` 兼容打包）：

| 命令 | 退出码 | 耗时 | 结果 |
|---|---:|---:|---|
| `./node_modules/.bin/tsc --project tabby-ssh/tsconfig.typings.json && ./node_modules/.bin/tsc --project tabby-serial/tsconfig.typings.json` | 0 | 1.682 s | `tabby-ssh` 与 `tabby-serial` typings 生成通过 |
| `./node_modules/.bin/webpack --config tabby-ssh/webpack.config.mjs && ./node_modules/.bin/webpack --config tabby-serial/webpack.config.mjs` | 0 | 4.726 s | `tabby-ssh`（458 KiB）与 `tabby-serial`（157 KiB）编译通过 |
| `./node_modules/.bin/eslint --ext ts tabby-ssh/src tabby-serial/src` | 0 | 4.447 s | 0 错误、0 警告 |
| `npm run test:ssh-term` | 0 | 0.576 s | 48/48 通过（含 `serial:shared` 永不淘汰/20-50 上限及 1,000 项过滤 P95=0.37 ms、max=0.88 ms ≤ 16 ms） |
| `node --import ./scripts/test-register.mjs --test "tabby-{terminal,electron,serial}/test/*.test.ts"`（亦经 `npm run test:unit` 验证） | 0 | 0.417 s | 21/21 通过（含 `serialFileBackend.test.ts` 10 项：5 MiB 阈值、921600/115200 估算、取消 0 IPC、错误区分、14 个 IPC op 及流式收发/取消契约） |
| `node scripts/coport/check-upstream-diff.mjs` | 0 | 0.105 s | 相对 `54869e10` 的 148 个变更路径全部已登记 |
| `./node_modules/.bin/webpack --config tabby-adb/webpack.config.mjs`（兼容性抽检） | 0 | ~2.1 s | `tabby-adb`（50.9 KiB）编译通过，无向后兼容破坏 |

## 审查与收尾说明

按 `dev-flow` 编排声明，M2 为中间里程碑，跳过内部独立审查、打包应用 L2/L3 验证、`[重测·收尾]`、MR 创建与远端推送；由编排方交接 M3 完成端到端仿真、实机基准与收尾全量门禁后再统一进入独立审查（R1）与 G3/G4。
