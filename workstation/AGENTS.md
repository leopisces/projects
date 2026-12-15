# AGENTS.md — workstation

**是什么**：本地终端壳子（C/S 桌面客户端）。Electron 窗口里管理多个终端**会话**，每个会话背后是一个真实 `cmd.exe`（node-pty / ConPTY），目录绑定工作区，可联动本机 pi agent 的历史会话目录。可打包为单文件 `release/Workstation.exe` 直接运行。

## 技术栈 / 结构

- **客户端**：Electron 45（`electron/main.cjs` + `electron/launch.cjs`，CJS；注意项目 `"type": "module"`，所以用 `.cjs`）。打包用 electron-builder 26（配置在 `package.json` → `build`，`scripts/build-exe.mjs` 调用）。
- **后端**：Node ≥ 20（本机 24）+ `node-pty@1.1.0`（N-API 预编译，**不要升级到无 `prebuilds/win32-x64` 的版本**，本机没有 VS Build Tools）+ `ws`，ESM。
- **前端**：Vue 3 + Vite 6 + `@xterm/xterm` + addon-fit / addon-web-links，构建产物 `web/dist/`。

| 想改什么 | 去哪 |
|---|---|
| Electron 窗口 / 退出回收 / `--smoke` / preload 接线 | `electron/main.cjs` |
| 拖文件取真实路径（`webUtils.getPathForFile`） | `electron/preload.cjs`（挂 `window.workstation.getPathForFile`） |
| 起服务 & 解析 `[workstation] url=` | `electron/launch.cjs`（单测 `test/electron-launch.test.js`） |
| 打包配置（extraResources / portable） | `package.json` → `build`、`scripts/build-exe.mjs` |
| WS 协议 / 鉴权 / 静态托管 / pi 目录扫描 / 主题观察器 | `server/index.js` |
| PTY 生命周期、缓冲、resize、kill、launch=pi 启动命令 | `server/pty.js` |
| 会话持久化（`sessions.json`，含 `launch` / `autoTitle`） | `server/sessions.js` |
| pi 会话目录定位 / 读首条用户消息 / `session_info.name` | `server/pi-sessions.js` |
| 调 pi 生成会话标题 | `server/pi-title.js` |
| 前端状态、WS 重连、终端调度、一键新建 | `web/src/client.js` |
| xterm 实例 / 剪贴板快捷键 / 过滤颜色回复 | `web/src/TerminalPane.vue` + `web/src/terminal-replies.js` |
| 拖文件插入路径（主区 drop） | `web/src/App.vue` + `web/src/drop.js` |
| 侧栏按天分组 / 折叠 / 一键新建按钮 | `web/src/App.vue`（`groups` computed）+ `style.css` |
| 选目录弹窗（含「创建后启动 pi」勾选） | `web/src/NewSessionDialog.vue` |

## 关键约束

- **不自动 commit / push**；**不自动起服务 / build**（除非用户要求）。
- 只监听 `127.0.0.1`，`/ws`、`/api/pi-dirs` 必须带 token，不要放开成 `0.0.0.0` 或无鉴权。
- **协议两端同步**：`server/index.js` 的 `handleMessage` 与 `web/src/client.js` 的 `handleMessage` / actions；新增消息类型同时补 `test/server.test.js`。
- **启动契约**：`server/index.js` 必须保留机器可读行 `[workstation] url=<url>`（`electron/launch.cjs` 靠它拿地址）。
- **dev vs packaged 路径**：
  - dev：客户端用系统 `node` 跑 `<project>/server/index.js`，数据落 `<project>/data/sessions.json`。
  - packaged：客户端用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 跑 `resources/server/index.js`；`server/`、`web/dist/`、`node_modules/{ws,node-pty}`、`web/dist` 由 `extraResources` 提供；数据目录由 `WORKSTATION_DATA_DIR=%APPDATA%\Workstation\data` 指定（resources 不可写，**不要**往 resources 里写数据）。
- **`npmRebuild: false` 必须保留**：否则 electron-builder 会尝试用 node-gyp 重建 node-pty（本机无 VS Build Tools，必失败）；node-pty 是 N-API 预编译，可直接用。
- 会话只是「定义」；进程不持久化，attach 时按需拉起。删除/重启前先 `suppressExit = true` 再 `kill()`。
- **新建会话默认起 pi**：create 带 `autostart:'pi'` → `defaultShell('pi')` 启动命令为 `cmd /k "chcp 65001>nul & pi"`；不填名称时名子为「新会话」且 `autoTitle:true`（落盘在 sessions.json，重启后仍有效）。
- **主题自动总结约束**：watcher 只对 `launch==='pi' && autoTitle` 的会话生效（每 2s 轮询，`titlePollMs` 可被 startServer 选项覆盖）；读 pi 会话目录用 `encodeCwdDirName`（与 pi 源码一致：`--${cwd 去掉开头分隔符、[/\\:] 换 -}--`），不能用目录名猜时用 jsonl 首行 cwd 兜底；pi `/name`（`session_info.name`）优先；手动 `rename` / `delete` / `restart` / pty 退出 都要停 watcher。总结调 `pi --no-session --no-extensions --no-tools -p` 且 prompt 走 stdin（不要塞命令行参数，Windows 转义会炸），失败/30s 超时回退消息前 20 字。
- 测试注入：`startServer({ homeDir, piLaunchCommand, titlePollMs, summarizeTitle })` 可覆盖真实 pi / 真实模型（单测不要真调模型）。
- **`PI_HARDWARE_CURSOR=1` 必须保留**（`server/pty.js` 的 spawn env）：pi 默认画假光标、隐藏真光标，而 xterm 的 IME 组合框（`.composition-view`）与 textarea 跟真光标定位 → 中文输入法会弹到输入行最右端。注入后 pi 用真光标，IME 才能在输入位置。
- **拖文件不用 `File.path`**（Electron 32+ 已移除）：在 `preload.cjs` 用 `webUtils.getPathForFile`；沙箱下 `contextIsolation/sandbox` 不要关。drop/dragover 挂在 `App.vue` 的 `<main>`（整块主区：终端/顶栏/空态都能接），用 activeId 插入当前会话；`App.vue` 的 window 级 `dragover/drop` preventDefault 只是阻止 Electron 拖到侧栏等区域时直接导航到文件。
- **不要删 `stripTerminalColorReplies`**（`TerminalPane.vue` 的 term.onData 里调用）：xterm.js 会自动回复 pi 的 OSC 颜色查询（10/11/4;n），这些 OSC 回复经 ConPTY 进入 pi 的键盘输入解析器时会漏出 `6` 这种残余字符留在输入框。过滤后 pi 走超时回退用默认深色主题。
- 终端容器一律用 `overflow: clip`（不要改回 `hidden`）：xterm 的隐藏 IME textarea 组合输入时会变宽，`hidden` 仍是可滚动容器，会被浏览器滚动造成整个终端内容偏移。
- 退出 Electron 时要 `killServer(child)`（Windows 下 `taskkill /T /F`）把服务及其 cmd 进程树带走。
- `.npmrc` 里 `electron_mirror` / `electron_builder_binaries_mirror` 指 npmmirror（npm 会提示 Unknown project config，可忽略）；首次装 electron 后若 `node_modules/electron/dist` 为空，跑 `node node_modules/electron/install.js`。
- `data/`、`web/dist/`、`node_modules/`、`release/` 不入库。
- 改完跑 `npm test` 并贴输出；前端改动跑 `npm run build`；打包改动跑 `npm run build:exe` 并用 `release\win-unpacked\Workstation.exe --smoke --smoke-out=<file>` 自检（结果应为 `OK`、退出码 0）。
