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
| 项目自动发现 / 启停 / 日志 / 端口探测 | `server/projects.js`（`discoverProjects` + `createProjectManager`，`reloadRoots` 切根重扫） |
| 需求自动调度（任务存储 / 队列 / 提示词 / 子会话） | `server/tasks.js` + `server/task-queue.js` + `server/task-prompt.js` + `server/pi-ext/workstation-auto-task.js` + `server/index.js`（task_* WS 消息 + `POST /api/task-event`） |
| 需求调度 UI（输入框 / 卡片 / 筛选 / 右下角提醒） | `web/src/TaskPane.vue` + `web/src/task-input.js` + `web/src/client.js`（`state.tasks` / `state.toasts`） |
| 工作区根目录（新建会话弹窗的「工作目录」） | `server/index.js` `setWorkspaceRoot` + `dataDir/workspace.json` + `web/src/client.js` `state.workspaceRoot` / `NewSessionDialog.vue` |
| 项目配置（可选极简覆盖） | `projects.config.json`（exclude / overrides / extra） |
| 项目 UI / 页签切换 | `web/src/App.vue` + `web/src/client.js` + `web/src/ProjectPane.vue` |
| 终端本地路径可点击（ConPTY 洗掉 OSC 8） | `web/src/file-links.js` + `TerminalPane.vue` / `ProjectPane.vue` + `electron/{preload,main}.cjs` |
| 改动文件点击看 diff（右侧内联 DiffPane） | `web/src/DiffPane.vue` + `web/src/client.js`（`fetchProjectDiff`）+ `server/index.js` 的 `/api/project-diff` + `server/projects.js` 的 `gitDiffAsync` |
| 项目文件浏览（左侧文件树 + 右侧内联预览） | `web/src/ProjectFiles.vue` + `web/src/FilePreviewPane.vue` + `server/index.js` 的 `/api/project-tree` / `/api/project-file` + `client.js`（`fetchProjectTree` / `fetchProjectFile`） |
| 图标 / 主题 | `web/src/Icon.vue`、`web/src/xterm-theme.js` |
| 前端状态、WS 重连、终端调度、一键新建 | `web/src/client.js` |
| xterm 实例 / 剪贴板快捷键 / 滚轮转 F9/F10 / 过滤颜色回复 | `web/src/TerminalPane.vue` + `web/src/terminal-replies.js` |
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
- **新建会话默认起 pi**：create 带 `autostart:'pi'` → `defaultShell('pi')` 启动命令为 `cmd /k "chcp 65001>nul & pi --use-theme dark"`（`piCommandLine()` 统一拼，续聊时为 `pi --session <id> --use-theme dark`）；不填名称时名子为「新会话」且 `autoTitle:true`（落盘在 sessions.json，重启后仍有效）。
- **主题自动总结约束**：watcher 只对 `launch==='pi' && autoTitle` 的会话生效（每 2s 轮询，`titlePollMs` 可被 startServer 选项覆盖）；读 pi 会话目录用 `encodeCwdDirName`（与 pi 源码一致：`--${cwd 去掉开头分隔符、[/\\:] 换 -}--`），不能用目录名猜时用 jsonl 首行 cwd 兜底；pi `/name`（`session_info.name`）优先；手动 `rename` / `delete` / `restart` / pty 退出 都要停 watcher。总结调 `pi --no-session --no-extensions --no-tools -p` 且 prompt 走 stdin（不要塞命令行参数，Windows 转义会炸），失败/30s 超时回退消息前 20 字。
- **需求自动调度（2026-12-17 新增；同日改为「验收证据 + 人工确认后提交推送」）**：侧栏「需求」页签提交一条/多条需求 → 服务端 `TaskStore(dataDir/tasks.json)` 建任务 → `TaskQueue`（同时执行上限默认 **9**，可传 `options.autoTaskMax` / env `WORKSTATION_AUTO_TASKS_MAX` 覆盖，0/非法回退 9；**同目录串行**）→ `startTask()` 用 `store.create({name:'需求：…', cwd, launch:'pi'})` 建会话并**立即 spawn**（不用等 attach），启动参数走 `piCommandLine(..., extraArgs)`：`-a -e <server/pi-ext/workstation-auto-task.js> @<dataDir>/auto-tasks/<taskId>.md --use-theme dark`；提示词写文件由 pi 的 `@file` 作为初始消息发送（中文长文本不要上 cmd 命令行），同时建好证据目录 `<dataDir>/auto-tasks/<taskId>/evidence/`；`-a` 必须留（避免项目信任弹窗卡住自动会话）。**验收闸门**：状态机 `queued → running → review(待验收) → committing(提交中) → done`，另有 `needs_human/interrupted/failed`；子会话首次完成只能报 `review`（附 `evidence` 文件名），不能自行 commit/push；用户在卡片点「确认并提交推送」→ WS `task_confirm`（要求 `review` 且该会话 pty 存活）→ 转 `committing` 并向该 pi 会话 PTY 写入确认消息 → 子 agent 按项目规范 commit+push → 报 `done`；**服务端强制**：任务不在 `committing` 时上报 `done` 一律降级为 `review`（`settled` 兜底同理），`needs_human` 原样；`agent_start` 时 `review/needs_human → running` 并清空 summary/evidence；`resolveTaskEvidence()` 只接受证据目录内真实存在的文件（传绝对路径/带目录取基名后校验），`GET /api/task-evidence?token=&id=&file=` 读证据（basename 防穿越）。扩展通过 `workstation_report(status: review|done|needs_human, summary, evidence[])` 或 `agent_settled` 兜底 POST 到 `POST /api/task-event?token=`（事件：`report`/`settled`/`agent_start`/`ui_prompt`/`ui_prompt_end`/`error`）。`finishTask()` 统一 `taskQueue.release(id)` + 写状态 + 广播 + 续派（`review/needs_human/done/interrupted/failed` 都释放槽位）；`done` 后异步只读核对 `git status` + 最近一次提交写入 `task.git`；`running/committing` 在进程退出/会话删除/重启/服务关闭时转 `interrupted`，`queued` 重启后自动续派；`tasks.json` 载入时残留 `running` 自动转 `interrupted`。前端 `TaskPane.vue` 解析规则在 `task-input.js`（空行分段；单段且每行都是列表项才一行一条；其余整段一条；`@项目名` 前缀覆盖目标目录），卡片展示验收证据（截图缩略图 + 文件链接）、`待验收` 卡片带「确认并提交推送」按钮（已去掉旧的「自动提交推送」勾选）；`client.js` 的 `notifyTaskChange` 在 `review/needs_human/failed/interrupted/done` 时弹右下角 toast + 系统 `Notification`（堵点/待验收通知用户）；`tasks`/`task`/`task_removed`/`task_submitted` 消息两侧协议同步。**不要绕过 `finishTask` 直接改任务状态**（会漏释放队列槽位）；**不要去掉「done 必须处于 committing」闸门**。
- **pi 会话续聊**：`sessions.json` 可选字段 `piSessionId`（`store.update` 白名单）；所有 `launch==='pi'` 的会话都起 watcher（`ensureTitleWatcher`），从 `findSessionFile` 得到的 jsonl 文件名 `parsePiSessionIdFromFile` 取 uuid 并写回会话 + 广播；`spawnSessionPty` 有这个 id 且 `findPiSessionFileById` 找到文件 → `defaultShell(launch, piCommand, id)` 拼 `pi --session <id>`（不用 `-r` / `-c`）；找不到 → 开新 pi + notice「历史 pi 会话未找到」；watcher 在续聊时用 `findPiSessionFileById` 兑底找回旧文件（否则按 startedAt 找不到）。
- 测试注入：`startServer({ homeDir, piLaunchCommand, titlePollMs, summarizeTitle })` 可覆盖真实 pi / 真实模型（单测不要真调模型）。
- **`PI_HARDWARE_CURSOR=1` 必须保留**（`server/pty.js` 的 spawn env）：pi 默认画假光标、隐藏真光标，而 xterm 的 IME 组合框（`.composition-view`）与 textarea 跟真光标定位 → 中文输入法会弹到输入行最右端。注入后 pi 用真光标，IME 才能在输入位置。
- **拖文件不用 `File.path`**（Electron 32+ 已移除）：在 `preload.cjs` 用 `webUtils.getPathForFile`；沙箱下 `contextIsolation/sandbox` 不要关。drop/dragover 挂在 `App.vue` 的 `<main>`（整块主区：终端/顶栏/空态都能接），用 activeId 插入当前会话；`App.vue` 的 window 级 `dragover/drop` preventDefault 只是阻止 Electron 拖到侧栏等区域时直接导航到文件。
- **不要删 `stripTerminalColorReplies`**（`TerminalPane.vue` 的 term.onData 里调用）：xterm.js 会自动回复 pi 的 OSC 颜色查询（10/11/4;n），这些 OSC 回复经 ConPTY 进入 pi 的键盘输入解析器时会漏出 `6` 这种残余字符留在输入框。
- **pi 用 fullscreen（默认）——不要加 `--tui-mode regular`**：regular 模式把整篇会话放进一个文档，长会话时只要靠前行一变（高亮/控件/异步更新）pi 就 `fullRender(true)`：写 `ESC[2J ESC[H ESC[3J` 清屏+清滚动历史+整篇重印，表现就是「内容突然跳回最前面然后疯狂往下翻页、反复来回」。fullscreen 只重绘可见屏（实测 9KB 级 vs regular 6MB 级）。
- **滚轮逐行滚（fullscreen 下）**：`TerminalPane.vue` 的 `onWheel` → 对 `isPiSession()` 且 `baseY===0`（ConPTY 浇掉 `?1049h`，xterm 停在普通屏无滚动历史）拦 wheel，每 100px 发 3× F9（`[20~`）/ F10（`[21~`）。**依赖用户 pi 的 `~/.pi/agent/keybindings.json` 里配好 `tui.altScreen.lineUp:["f9"]` / `lineDown:["f10"]`**（本机 2026-12-16 已配，原文件备份在 `Sessions/2026-12-15/1707_workstation UI 美化/artifacts/keybindings.json.bak-153649`）——ConPTY 输入侧只放行普通 CSI 按键序列（`[5~`/`[20~` 能到），会吃掉 `[5$`/`[57421;2u` 这类修饰键/kitty 序列，所以不能用 shift+pageUp 等修饰组合。备用屏+鼠标上报的场景仍兑底转 PageUp/PageDown。
- **pi 固定 `--use-theme dark` 不要去掉**：pi 设置是 `theme: system`，靠终端回复 OSC 10/11/4 颜色查询来生成彩色主题；ConPTY 会把写回去的 OSC 回复吃掉（实测只放行 DA1，`\x1b]…` 全丢），pi 拿到空颜色→系统主题无饱和度（灰白），`$` 工具块/代码块的块状背景就没了。固定 `dark` 主题不依赖颜色回复（`piCommandLine()` in `server/pty.js`，（`piCommandLine()` 只拼这一项 + 可选 `--session`），启动与「启动 pi」按钮都走它）。
- **终端链接可点击**：Windows 10 的 ConPTY 在输出侧也会把 OSC 8 超链接属性洗掉（只剩文字），所以 pi 的 `read <path>` 等链接不能靠 xterm 的 OSC 8 支持 → `web/src/file-links.js` 的 `createFileLinkProvider` 扫 buffer 文本里的本地路径（`D:/…` / `C:\…` / `~\…`，含空格与中文宽字符，跨 isWrapped 行）注册为 LinkProvider；点击 → `window.workstation.openPath(path, cwd)` → `ipcRenderer.invoke('ws:open-path')` → 主进程解析 `~` / 相对路径（按会话 cwd 或项目 dir）→ 存在才 `shell.openPath`。同时 Terminal 仍设 `linkHandler`（`allowNonHttpProtocols: true`）把 OSC 8 的 `file://` 链接交给 `ws:open-link`（http/https/mailto → `shell.openExternal`）。浏览器开发模式无 preload 时退回 `window.open`。
- 终端容器一律用 `overflow: clip`（不要改回 `hidden`）：xterm 的隐藏 IME textarea 组合输入时会变宽，`hidden` 仍是可滚动容器，会被浏览器滚动造成整个终端内容偏移。
- **工作区根目录 = 「新建会话」弹窗的「工作目录」**（全局，不只管该会话）：持久化在 `dataDir/workspace.json`（`{root}`，打包版 `%APPDATA%\Workstation\data`）；`create` 时 `setWorkspaceRoot(cwd)`（目录存在才切）→ `projectManager.reloadRoots({baseDir})` 重扫（不在新根里的运行中项目会被 stop）→ 关闭旧 fs.watch 重建 → 清空 `projectChanges` 重扫 → 广播 `projects`（带 `workspaceRoot`）。项目扫描范围 = 根目录 + 根目录\projects（`discoverProjects` 默认 roots）。初始根优先级：`options.codesDir`（测试注入）> `workspace.json` > `DEFAULT_CODES_DIR`（`WORKSTATION_CODES_DIR` env / Electron 自动推的兜底）；所有 `projects` 消息都带 `workspaceRoot`，前端 `state.workspaceRoot` 用于弹窗默认值、一键新建的 cwd。
- **项目文件浏览**：项目页下半区 = 左侧文件树（`ProjectFiles.vue`，宽 262px，顶栏「文件」按钮切换，`localStorage workstation.filesOpen` 默认开）+ 右侧日志终端（`ProjectPane`），外层 `.projects-body`。`GET /api/project-tree?token&id&path=<relDir>`（一级条目、目录在前按名排序、忽略 `TREE_IGNORE` 目录如 node_modules/.git/dist/release/data…；带改动标记：文件 `code/label`，目录 `changed`——`gitPrefixAsync` 把仓库根相对路径换算成项目相对，嵌套仓库项目才能对）；`GET /api/project-file?token&id&path=<relFile>`（读文本，1MB 截断、NUL 判二进制、路径必须 resolve 在项目目录内）。前端懒加载目录（展开时才请求）。**项目页右侧区域三态**（`App.vue` 的单个 `preview` ref：`null`=日志终端 `ProjectPane`（`v-show` 隐藏不卸载）；`{kind:'diff'}`=`DiffPane`（点「改动文件」行）；`{kind:'file'}`=`FilePreviewPane`（点文件树文件））——两者共用 `.file-preview-pane` 面板样式（`.files-head preview-head` 头部 + `.preview-body` 正文，`+增/−删`、复制路径/打开文件/返回日志、Esc 返回日志），**不再用弹窗**；切项目时 `preview=null`。
- **项目管理的约束**：不要写死项目清单（全靠 `discoverProjects` 的通用规则：package.json scripts / csproj / go.mod / docker-compose / python 标记）；`projects.config.json` 默认为空壳，只支持 `exclude` / `overrides` / `extra` 三个键（override 可写 `nodeVersion`）。Windows 启动子进程必须用 `spawn(ComSpec, ['/d','/s','/c', `"${cmd}"`], { windowsVerbatimArguments: true })`（否则 cmd 引号会被转义坏，命令含引号时静默失败）。停止用 `taskkill /T /F`；端口优先配置值，未知时从输出嗅探 `http://localhost:NNNN`。`startServer` 的 `codesDir / projectRoots / projectsConfig` 选项用于测试注入。
- **Node 版本切换不要用 `nvm use`**（会改全局 + 影响 pi/其它项目）：只在本项目子进程 env 里把 `resolveNodeBinDir(version)` 前置到 PATH（`NVM_HOME\installs\v<ver>` 或 `NVM_HOME\v<ver>`，兼容两种 nvm 布局）。默认 Node 取 `projects.config.json` 的 `defaultNodeVersion`：普通项目与**所有会话（PtySession 的 nodeBinDir）**都前置它（本机 24.14.1）；单个项目 `overrides.<id>.nodeVersion` 可覆盖（fortoo-web → 14.16.1）。找不到目录时项目 start 报错；会话则在终端写 notice。
- **多命令计划（`overrides.<id>.commands`）**：`normalizeCommands` 归一化步骤 `{name,command,cwd,env,port,once,whenMissing}`；`startPlan` 按序 spawn：`once`/`whenMissing` 阻塞等退出（非 0 中止 + `killPlanChildren`），其余常驻；日志每行加 `[name]` 前缀；`stop/stopAll` 对每个 step child `taskkill /T /F`（不要额外 child.kill()，会先杀 cmd 父进程导致 taskkill 找不到子进程）。UI 侧用 `canRun(p)`/`projectSummary(p)` 判断与展示。
- **启动/停止脚本项目**（`detectStartScript`）：识别 `scripts/start-all.bat` / `scripts/start*.bat|cmd`；同名 `stop-*.bat` 存为 `stopCommand`。命令以 `.bat`/`.cmd` 结尾且子进程 exit 0 时视为 detached 运行（`state` 仍 running、pid=null）；stop/stopAll 时先 `spawnSync` 跑 `stopCommand /q`（windowsVerbatimArguments + 双层引号），再 taskkill。无端口配置时 sniffPort 额外匹配 ` :NNNN`（仅 scriptDetached 项目）。
- `projects.config.json` 里已有环境相关 override：fortoo-web（node 14.16.1）、FortooSIS-EE（commands 计划）、fortoosis-ee-pro（python run.py --env dev :4568）、haituo-saas-new（IIS Express `?ProgramFiles(x86)?""` + `%CD%\MonitorManager` :3627）、huni（uni-app vue3，HBuilderX 根布局：`node_modules\.bin\uni.cmd`，env `UNI_PLATFORM=h5` + `UNI_INPUT_DIR=.`，端口 9890 来自 manifest.json h5.devServer.port；huni/package.json 必须直接列 `@dcloudio/uni-h5` 等依赖，否则 uni 平台插件不加载→空白页；huni/vite.config.js 的 `uniPreScanPlugin` 给 vite 依赖预扫描补条件编译 `preJs`，删了会报 main.js `App` 重复声明；sass 钉 1.77.8 防弃用警告刷屏）。IIS Express 那条命令靠 cmd 展开 `%ProgramFiles(x86)%` 与 `%CD%`，不要改成写死绝对路径。
- **项目改动标注**：`server/projects.js` 的 `parseGitStatus` / `gitStatusAsync`（异步 spawn git，`-- .` 限本目录）+ `server/index.js` 的 `requestChangesRefresh(ids)`（排队刷新：无 ids = 全量，并发上限 4；有 ids = 只重扫这几个项目，保留其它项目条目；变化才广播 `project_changes`，回复 `projects_list` 时带 `changes`）；触发源有两个：① `fs.watch(p.dir, { recursive: true })`，300ms 防抖（`changesWatchDebounceMs`），**必须忽略 `WATCH_IGNORE` 里的目录（尤其 `.git`：git status 自己会刷 `.git/index`，监听了会自激）**；② 慢速兜底轮询 `changesPollMs`（默认 10000，补 `git add/commit` 这类只动 `.git` 的改动与平台无 recursive watch 的情况）。前端 `state.projectChanges`、`App.vue` 的 `changeCount/changeTitle`、`totalChanges`（项目页签琥珀徽标）、`.changes-panel`；只读 `git status`，非 git 项目 `isRepo:false` 不显示。**点改动行** → `DiffDialog.vue` 弹窗审阅 diff（`GET /api/project-diff?token&id&path`，只读：已跟踪文件走 `gitDiffAsync`（`git diff HEAD -- <path>`，已暂存+未暂存都在，无 HEAD 时退回 `git diff -- <path>`）；untracked 文件读文本当全部 `+` 行；含 NUL 标 `binary`；路径必须 resolve 在项目目录内（越界 400）；512KB 截断；弹窗头部「复制路径 / 打开文件 / 关闭」+ Esc）。
- **启动前环境预检**（`preflight` in `server/projects.js`）：start 前检查 Node 目录存在、命令首词可执行（`where`，带 `&|<>;%^` 的自定义命令跳过）、端口空闲（重试 10×150ms 等刚停的进程释放）；失败写红字日志并抛错不拉起进程，通过则写 `[preflight]` 青字日志。改启动逻辑时不要绕过 preflight。
- **UI 图标用 `Icon.vue`**（内联 SVG，name 取 ICONS 表的键），不要用 emoji/生僻字符；动效在 `style.css` 末尾的 keyframes（dotPulse / dotBlink / barIn / popIn / toastIn / floaty / tabPop）。
- 退出 Electron 时要 `killServer(child)`（Windows 下 `taskkill /T /F`）把服务及其 cmd 进程树带走。
- `.npmrc` 里 `electron_mirror` / `electron_builder_binaries_mirror` 指 npmmirror（npm 会提示 Unknown project config，可忽略）；首次装 electron 后若 `node_modules/electron/dist` 为空，跑 `node node_modules/electron/install.js`。
- `data/`、`web/dist/`、`node_modules/`、`release/` 不入库。
- 改完跑 `npm test` 并贴输出；前端改动跑 `npm run build`；打包改动跑 `npm run build:exe` 并用 `release\win-unpacked\Workstation.exe --smoke --smoke-out=<file>` 自检（结果应为 `OK`、退出码 0）。
