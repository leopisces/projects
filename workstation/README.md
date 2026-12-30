# Workstation

本地终端壳子（C/S 桌面客户端）：本地桌面窗口里管理多个终端**会话**，每个会话背后是一个真实 `cmd.exe`（ConPTY 伪终端），工作目录与会话绑定；可从本机 pi agent 的历史会话目录里一键选目录。

## 快速开始

**方式一：直接跑打包好的 exe（推荐）**

```bash
npm run build:exe        # 产出 release/Workstation.exe（便携单文件，约 110MB）
```

双击 `release/Workstation.exe`（或 `scripts/start.bat`，有 exe 时优先跑 exe）即可，无安装、不依赖系统 Node。

**方式二：开发模式（Electron 窗口）**

```bash
npm install
npm start                # 构建前端 + electron 打开客户端窗口
```

**方式三：浏览器模式（备用）**

```bash
npm run start:web        # 构建前端 + 起服务 + 自动开浏览器
npm run serve            # 只起服务（node server/index.js，默认 127.0.0.1:7788，占用时向后找）
```

手机端 APK：`npm run build:apk`（产物 `release/WorkstationMobile.apk`，详见 `mobile/android/README.md`）。

其它命令：`npm run build`（只构建前端到 `web/dist/`）、`npm run dev:web`（Vite dev server 5173，代理到 7788，URL 需带 `?token=`）、`npm test`（node:test 全量：会话存储 / PTY / WS 全流程 / 启动链路；改完只需跑 `node --test test/<本次相关>.test.js …` 定向用例，不必跑全量）。

## 手机端（APK / 远程访问）

- **APK（应用名「工作台」）**：全原生 Android UI 版 `release/WorkstationNative.apk`（`npm run build:apk:native`，纯 Java + 原生控件 + 自绘 Canvas 终端 + OkHttp WebSocket，**不用 WebView**，同包名可覆盖安装旧 WebView 版 `release/WorkstationMobile.apk` 并保留登录令牌）；首次打开**只需输入访问密码**（默认服务器 `http://workstation.yaowoo.top` 已填好，服务器地址 / 配对令牌在「高级设置」），验证通过自动换取访问令牌并加载电脑上的 Workstation 完整界面（提交需求 / 验收确认 / 会话终端 / 附件上传）。
- **电脑端**：侧栏底部「手机访问」→ 开启远程访问（默认 `127.0.0.1:7790` 给 frp 转发，或允许局域网直连）、设置访问密码、查看二维码 / 配对链接 / frpc 配置片段。
- **外网**：`frpc` 把子域名 `workstation` 转发到本机 7790（frps `subDomainHost = yaowoo.top` → `http://workstation.yaowoo.top`；示例配置在弹窗里可直接复制）。
- **授权**：所有静态页 / 接口 / WebSocket 都要令牌或密码登录后的 HttpOnly cookie；登录页输入访问密码（只存 scrypt 哈希）→ `POST /api/login` 换令牌；错误按 IP 限速。
- **多端同看**：手机 / PC 同时打开同一个会话时，最后打开/操作的一端接管 pty 尺寸并广播 `session_size`；其它端**保持自己的终端布局不变**，暂停画面并在顶部显示可点击的提示条（PC：「手机端正在使用此会话 · 切回电脑显示」；手机：「电脑端正在使用此会话 · 用手机接管」），点一下抢回；切走终端 / 手机切后台自动 detach 并交还尺寸。手机端终端支持单指拖动 + 惯性滚动；打开会话不会自动弹输入法（想输入时点一下终端）。

## 架构（C/S）

- **客户端**：Electron（`electron/main.cjs`）开独立窗口，启动时用本机 node 拉起本地服务子进程（`electron/launch.cjs`），解析服务打印的 `[workstation] url=…` 后加载到窗口；关窗/退出时用 `taskkill /T` 结束服务及其 cmd 进程树。
- **打包后的 exe**：不用系统 Node —— 客户端以 `ELECTRON_RUN_AS_NODE=1` 方式把自己当 Node 用，跑 `resources/server/index.js`；`server/`、`web/dist/`、`node_modules/{ws,node-pty}` 作为 extraResources 打进 `resources/`。
- **服务**：默认只监听 `127.0.0.1`（随机端口/7788），`/ws` 与 `/api/pi-dirs` 都要启动时随机生成的 token；手机远程访问是显式开关（侧栏底部「手机访问」），开启后另起 7790 端口（默认只绑定回环给 frp 转发，也可允许局域网），全部页面 / 接口 / WebSocket 都需要授权（访问密码登录换令牌 + HttpOnly cookie，或持久化远程令牌）。
- **数据**：会话列表存 `sessions.json` —— 开发/浏览器模式在 `workstation/data/sessions.json`；打包 exe 在 `%APPDATA%\Workstation\data\sessions.json`（`WORKSTATION_DATA_DIR` 可覆盖）；项目配置文件档位选择存同目录 `project-profiles.json`。

## 功能

- **深色自定义标题栏**：Electron 窗口不再用系统那条白底标题栏（Windows 10 浅色主题下很抢眼）——主进程 `titleBarStyle: 'hidden'` + `titleBarOverlay` 把系统的最小化 / 最大化 / 关闭画成深色（底色 `#15161a`、图标 `#b9bcc4`、高 34px），页面里用 `<header class="winbar">` 自绘同一条深色栏：品牌图标 + `Workstation` + 连接状态（`● 已连接`，仍用 `.brand-sub` 类，`--smoke` 靠 `.brand-sub.online` 判定）+ 当前视图名（需求调度 / 会话 / 项目）。整条 `-webkit-app-region: drag` 可拖窗口（双击最大化 / 贴边吸附由 Windows 自己处理），右边距按 `env(titlebar-area-width)` 让出窗口按钮（普通浏览器回退 0）；侧栏原来的大品牌块已并入标题栏，侧栏从页签开始。底色/高度在 `electron/main.cjs` 的 `TITLEBAR_COLOR` / `TITLEBAR_HEIGHT` 与 `web/src/style.css` 的 `--bg-titlebar` / `--titlebar-h` 两处，`test/titlebar.test.js` 锁住一致性。
- **需求调度（侧栏「需求」页签）**：自动接需求 → 开子会话改代码 → 自测并交验收证据 → 用户确认 → 子会话才 commit + push。
  - **输入**：主区居中单列（max 880px）；一个输入面板里贴需求，**一次可派发多条**——空行分段（每段可多行）；只有一段且每行都是列表项（`1.` / `-` / `*` / `•` / `①` / `（1）`…）时一行一条；其余多行整段算一条（不会把「标题 + 编号列表」误拆）。行首 `@项目名`（匹配 name / id / rel / 目录名）可覆盖批次目标目录；目标下拉默认 = 工作目录 + 已发现项目。`Ctrl+Enter` 派发，输入框高度自适应；**支持拖入文件 / Ctrl+V 粘贴文件 / Alt+V 粘贴截图**（与会话终端一致：插入完整路径、含空格加双引号；Electron 45+ 剪贴板是异步 W3C 风格 API——Ctrl+V 从 `paste` 事件 `clipboardData.files` 取真实路径，截图图片 File 无磁盘路径则字节经 preload `saveClipboardImage()` 落临时 `workstation-clipboard-*.png`；Alt+V 走 preload `readClipboardPaste()` → 主进程 `clipboard.read()`：`text/uri-list` 解析文件路径 → `image/*` Blob 存临时 PNG → 文本，与 pi 会话 `app.clipboard.pasteImage` 一致；普通文本 Ctrl+V 不拦截走原生粘贴；浏览器下退回 `clipboardData.files`/非图片文件名），拖到需求页时输入区域高亮。
  - **固定高度滚动窗口**：需求页整页不再滚——标题 / 输入区 / 暂存队列 / 筛选条固定在顶上（`flex: none`），只有筛选条以下的任务卡片区 `.task-scroll` 占满剩余高度自己滚（`overflow-y: auto`、保底 `min-height: 200px`；窗口矮到连固定区都放不下时退回整列 `.tasks-column` 可滚，页面本身仍不滚）；滚到底自动加载下一页的 `IntersectionObserver` 以 `.task-scroll` 为 root。
  - **自动执行**：需求有两种进法——**派发**（直接进调度，按并行上限排队）和**入队列**（`入队列` 按钮 / Ctrl+Shift+Enter，只暂存到排队池、不执行，等你在暂存队列里勾选或「全部执行」才进调度）。每条需求由服务端建一个任务（`data/tasks.json`）；**全局并行上限（默认 9 条）只是系统限制**（与「进不进队列」无关：派发时槽位满 → 状态 `等待执行`，空出槽位自动开始）（同一工作目录也并行，2026-12-18 按用户决定放开原「同目录串行」；上限改为**动态配置**：`data/task-settings.json` 的 `maxConcurrent`（1~99），在暂存队列底部「并发上限」输入框改、WS `task_settings_set` 落盘并广播到所有窗口 / 所有文案；旧版 `WORKSTATION_AUTO_TASKS_MAX` 或 `startServer({autoTaskMax})` 只作无配置文件时的初始值，0/非法回退 9）；轮到时自动创建一个会话（名称 `需求：<需求正文摘要>`——会跳过需求开头像 `/operation-management/...` 的路由/路径前缀再取 30 字；`launch:'pi'`，出现在左侧会话列表）并立刻拉起 pi：`pi -a -e <server/pi-ext/workstation-auto-task.js> "@<dataDir>/auto-tasks/<taskId>.md" --use-theme dark`，同时建好验收证据目录 `data/auto-tasks/<taskId>/evidence/`。`-a` 避免项目信任弹窗卡住自动会话；需求提示词写进 md 文件走 pi 的 `@file` 初始消息（不走 cmd 命令行，避开 Windows 引号转义）。提示词明确：跳过方案确认与文档询问、直接实现、跑项目规定的验证命令并补充/更新测试用例、把验收证据（`tests.md` = 实际验证命令+输出+测试说明；前端/界面改动必须截图 png/jpg）存入证据目录；**不要自行 `git commit` / `git push`**。提示词内置**数据库操作规则**：先确认目标库是正式库还是测试库（判不准按正式库）；**正式库**未获用户明确授权只能 SELECT，写操作/DDL/DROP/TRUNCATE 一律禁止并停下报 needs_human（写清 SQL/目标库/影响行数请用户授权）；**测试库**无需授权可操作，但任何改数据/改表前必须先备份且可回滚（落盘可直接执行的回滚 SQL/导出，含全字段原值/表结构，校验行数），没备份或不可回滚就不动。遇需求不明/验证修不好/无法取证/缺环境/可能冲突也停下报 needs_human。
  - **验收闸门与状态**：`排队中(暂存池) → 等待执行 → 进行中 → 待验收(review) → 提交中(committing) → 已完成(done)`，另有 `需人工 / 已中断 / 失败`；其中 `排队中` = 用户点「入队列」暂存的需求（默认不自动执行，点「执行」才转 `等待执行`；开启「自动执行」后按间隔自动出队），`等待执行` = 已派发但并行槽位已满（自动开始）。子会话用 pi 扩展的 `workstation_report(status: review|done|needs_human, summary, evidence[])` 上报（另监听 `agent_start / agent_settled / ui_prompt_start / ui_prompt_end` 兜底，`POST /api/task-event?token=`）：首次完成只能报 `review`（待验收，附证据）；服务端**强制**「不在 `committing` 时上报 `done` 一律降级为 `review`」。报 `review` 时服务端先只读核对工作区 git 状态写入 `task.git`（cwd 不是 git 仓库时会扫 1~2 层子仓库，如工作区根 `D:\Codes` 下子项目仓库有改动也能识别为需提交）：**有改动** → 卡片显示**「确认并提交推送」**（WS `task_confirm`，要求会话 pty 存活）→ 转 `committing` 并通过 PTY 往该 pi 会话写入确认消息（明确告知：实现阶段已完成构建/测试并经用户验收，不要重复跑 build/test，先 git pull 拉下最新代码再 git add/commit/push）→ 子 agent 按项目规范先 `git pull` 再 `git add/commit/push` → 报 `done` → 卡片显示 commit 摘要 + 只读核对 `git status` / 最近一次提交；提交失败 → `需人工`。**无改动**（只读盘点任务 / 工作区干净 / 非 git 目录）→ 卡片只显示**「确认验收」**（并标注「本次未修改项目文件，无需提交推送」），点确认直接置 `done`（不进 `committing`、不发会话消息、不要求会话存活）。提示词也要求只读需求不要为了提交而改文件。`needs_human` 卡片黄条写原因；`ui_prompt`（等交互确认）/ 进程退出 / 会话被删 / 会话重启 / 服务关闭 → `interrupted`；启动失败 → `failed`；没调工具时用最后一条助手文本兜底：`【需要人工】`/空文本 → `需人工`，`【已完成】`/普通文本 → `待验收`（提示未显式上报，由用户在需求窗口核对确认）；`settled` 不会把已进 `待验收` 的任务覆盖降级；`report` 在 `interrupted/needs_human` 时仍接收（应用重启后续聊重新上报）。证据文件经 `GET /api/task-evidence?token=&id=&file=` 读取（只允许该任务证据目录内真实存在的文件）。服务重启后残留 `running` → `interrupted`（可打开会话继续），`waiting` 自动续派，`queued`（暂存队列）原样保留等你手动执行。任务会话重新打开 / 重启 / 续聊时仍加载自动任务扩展（不会重发需求），子 agent 开始干活（`agent_start` 或你在会话里回车提交输入）会把「需人工 / 待验收 / 已中断」自动改回「进行中」（`已完成` 不动）。**已完成会话想接着聊 = fork 新会话**（一个会话验收完就算一个，原会话 / 原任务 / 归档记录都不动）：在已完成的会话里直接发消息（扩展 `input` 钩子上报 `reopen`，由服务端把这句话作为新 pi 会话的首条消息 `@file` 发出去），或点已完成卡片 / 会话顶栏的**「继续对话」** → 弹窗里**输入新的需求**（原需求只作参考）→ WS `task_fork{id, text}` → `pi --fork <原 pi 会话 jsonl> --session-id <新 id>` 把原会话历史复制成新 pi 会话 + 新建一条任务（正文 = 新需求、会话话题 = `需求：<新需求摘要>`，`进行中`，绑新会话，原任务仍 `已完成`，新需求作 pi 首条消息，并自动切到新会话终端）→ 新一轮干完照常进「待验收」→ 「确认并提交推送 / 确认验收」按钮回来 → 再次确认 → 再变 `已完成`（再触发一次自动归档）。拿不到原 pi 会话历史时会退回到旧会话里继续并改回「进行中」。
  - **通知与界面**：任务转为 `待验收 / 需人工 / 失败 / 已中断 / 已完成` 时主动通知：右下角 toast（可点击跳转；**需人工接入 / 失败 的 toast 不自动消失**）+ 系统通知——桌面版走 Electron 主进程 `Notification`（同时闪任务栏，点击把窗口拉到前台；无需授权），浏览器走 Web Notification（任务页提供「开启桌面通知」按钮，点「派发」时也会顺手申请权限）+ 提示音 + 窗口失焦时闪烁页面标题；堵点标题「需要人工接入」；任务会话在「会话」页也一眼能认：侧栏会话项直接显示需求正文（两行截断）+ 任务状态，顶栏以完整需求正文为主体（两行截断，点击展开全部，带状态标签与「需求页」按钮）；任务卡片按状态排序（待验收/需处理置顶→进行中/提交中→等待执行→排队中→已完成），左侧色条 + 状态点、需求正文与汇报可点击展开/收起、`验收证据` 区展示截图缩略图（点击看大图）与证据文件链接（`.md / .markdown / .mdx` 证据带 `MD 预览` 标签，点击在应用内弹窗按 Markdown 渲染——标题/表格/代码块高亮/列表/引用/图片，头部可切换源码或新窗口打开原文件，Esc 关闭；非 md 仍新窗口打开）、`待验收` 卡片有改动时带「确认并提交推送」主按钮、无改动时带「确认验收」+「打开会话」、非活跃任务可移除记录（不影响会话）；筛选条（全部 / 进行中 / 排队中 / 待验收 / 需处理 / 已完成带计数）、侧栏「需求」页签徽标与概览（点概览里的「排队中」会跳到暂存队列面板）。**暂存队列**：需求输入区下方的 `.queue-dock` 面板（折叠开关记在 `localStorage workstation.queueOpen`）——列出「入队列」暂存的所有需求：勾选框、正文（2 行截断点击展开）、目标目录、时间，悬停出现「执行 / 编辑（回填输入框并从队列移除）/ 移除」；面板头有 `全选`（半选态）、`执行所选 N`、`全部执行`；池空时给引导文案。
  - **暂存队列「自动执行」**：暂存队列头部有 `自动执行` 开关（`.queue-auto`，开启后高亮为「自动执行中」+ `每 5 分钟扫描 · 下次 HH:MM`）；开启后服务端按 `autoRunIntervalMs`（默认 5 分钟 = 300000ms，可在队列底部「扫描间隔」输入框改）周期扫描暂存队列：按入队顺序把最多「空余槽位数」（`maxConcurrent - 当前并行占用`）条 `queued` 改 `waiting` 并立刻启动（一次最多出 `maxConcurrent` 条）；**当前并行已达上限（默认 9 条）时本轮一条都不出队列**；关闭后不再自动出队（已在等待 / 进行中的不受影响）。配置 `maxConcurrent / autoRun / autoRunIntervalMs` 落盘在 `data/task-settings.json`，重启后保留（`autoRun=true` 会按保存的间隔恢复定时扫描）。侧栏概览五行数字右对齐（「排队中」行的图标已去掉）。
  - **历史记录按需加载（懒加载）**：需求调度页「全部」不再一次性加载 / 渲染所有历史——首屏只取一页 20 条（服务端 `TaskStore.page` 按「待验收/需处理 → 进行中 → 等待 → 排队 → 已完成」再按时间倒序切片），列表底部有「加载更多（已加载 X / 共 Y）」，「全部」筛选滚到底会自动加载下一页，其它筛选点按钮加载（避免为找一个筛选结果把历史全拉回来）；筛选条计数与侧栏概览改为服务端下发的分档计数（`counts`），未加载的历史也算在内。任务变更广播改发轻量 `tasks_meta`（只带计数 / 并发上限 / 自动执行状态，不再反复推全量任务列表）。侧栏「会话」同样按需加载：首屏只拉最近一页 30 条，底部「加载更早的会话（还有 N 条）」再取下一页；没加载进来的历史会话点「打开会话」时用 `session_get` 取这一个（已删除才提示「会话已删除」）。
  - **数据**：`data/tasks.json`（任务定义/状态/摘要/证据/git）；`data/task-settings.json`（并发上限 / 自动执行开关 / 扫描间隔）；`data/auto-tasks/<taskId>.md`（提示词存档）+ `data/auto-tasks/<taskId>/evidence/`（验收证据）；不改 `sessions.json` 结构。
- **项目管理（侧栏「项目」页签）**：**扫描范围 = 「工作目录」+ 它的 `projects` 子目录** ——「工作目录」= 工作区根目录，由侧栏「设置工作目录」按钮（`WorkspaceDialog.vue` → WS `set_workspace_root`）设置（全局设置，不是只管单个会话），持久化在数据目录 `workspace.json`；换成别的目录后项目页就改扫那个目录（旧目录里在运行的项目会先停掉，选中的项目页签会回到空态；目录不存在会报错且不变更）；没配过时默认 `D:\Codes`（打包版按 exe 位置自动找）。不写死项目名，按通用规则推断启动方式与端口：
  - Node：`package.json` 的 `scripts.dev`（否则 `start`）→ `npm run dev` / `pnpm run dev` / `yarn run dev`（看 lockfile）；端口取命令行 `--port N`、`vite.config` 的 `port:`，nuxt 默认 3000
  - .NET：找 `*.csproj`（优先 `*.Api` / Web SDK，跳过 legacy net4x 与 migration/tools 类子目录）→ `dotnet run --project <相对路径>`；端口优先 `appsettings.Development.json` 的顶层 `Port`，再 `launchSettings.json` 的 applicationUrl，再 Kestrel Endpoints
  - 启动/停止脚本：识别 `scripts/start-all.bat`（或 `scripts/start.bat`、根目录 `start*.bat`、`scripts/start-*.bat|cmd` 任意）→ 命令直接跑该脚本；同名 `stop-*.bat`（如 `scripts\stop-all.bat`）作为停止脚本（停止时先跑 `stop-all.bat /q`，再 taskkill 兑底）。这类脚本用 `start` 拉起独立窗口/进程后自己退出 → 仍算运行中（detached），点 ■ 停止时跑 stop 脚本并置为已停止；启动输出里的 `:8090` 这类无主机名端口也会被嗅探。
  - **多命令计划**（`overrides.<id>.commands`）：不跑任何 bat，直接由我们逐条用 cmd 启进程：`{ name, command, cwd?, env?, once?, whenMissing? }`——`once` 为构建步骤（阻塞等退出，非 0 中止后续），`whenMissing` 为安装步骤（目录已存在则跳过），其余为常驻服务（日志按 `[name]` 前缀汇总、停止时逐个 taskkill /T）。`FortooSIS-EE` 默认用这个模式：`go build console/conversation` → `bin\console.exe` / `bin\conversation.exe` → `ui\console`、`ui\pmc` 的 `corepack pnpm install(按需)` + `corepack pnpm dev`（本机 Node 24 的裸 `pnpm` shim 报 CommandNotFound，走 corepack 才可执行），环境变量 `GOFLAGS/GOPROXY/SIS_EE_INITIAL_ROUTE`，端口 5174（PMC 感知工作台；console UI 同起在 5173）；不再弹任何黑窗口。`fortoosis-ee-pro` 用单命令 override：默认 `python run.py --env dev`（测试配置，端口 4568，不跑它的 start-ee.bat），可在项目顶栏「配置文件」切到 `prod`（`python run.py --env prod` 正式配置，端口 4568）；`haituo-saas-new`（老版 .NET WebForms）用 IIS Express 直接跑已编译的 `MonitorManager\bin`：`"%ProgramFiles(x86)%\IIS Express\iisexpress.exe" /path:"%CD%\MonitorManager" /port:3627`、端口 3627；`huni`（uni-app vue3 / HBuilderX 根布局）靠 `node_modules\.bin\uni.cmd` 启动（env `UNI_PLATFORM=h5`、`UNI_INPUT_DIR=.`，端口 **9890** 来自它 `manifest.json` 的 `h5.devServer.port`）；必须用 `uni` CLI 且 huni 的 `package.json` 里要直接列出 `@dcloudio/uni-h5` 等依赖（uni 按 package.json 依赖表加载平台插件，不写就空白页）；`huni/vite.config.js` 里加了 `uniPreScanPlugin`（vite 依赖预扫描 esbuild 不经过 uni:pre 插件，没它 main.js 的 `#ifdef VUE3` 条件编译不生效会报 App 重复声明）；sass 钉在 1.77.8（新版 `@import` 弃用警告刷屏）
  - 其它标记（go.mod / docker-compose / python）无启动脚本时只列出，标「需配置」
  - 每个项目显示：状态圆点（灰=停止、黄=启动中、绿=运行中、红=已退出）、类型标签、命令+端口；右侧 ▶ / ■ 按钮直接启停；选中后主区是只读 xterm 日志（ANSI 颜色、256K 环形缓冲）与顶栅的启动/停止/重启/打开地址
  - 启动：`child_process.spawn` 在项目目录执行命令（Windows 用 `cmd /d /s /c "…"` + `windowsVerbatimArguments`）；停止：`taskkill /pid <pid> /T /F` 杀进程树；端口不固定时从输出里嗅探 `http://localhost:NNNN`；关闭 Workstation 时自动杀光所有由它启动的进程
  - **启动前环境预检**：每次点启动先检查——Node 版本目录存在（`nodeVersion` 或默认 `defaultNodeVersion`）、命令首词可执行（`where npm/dotnet/…`，带 shell 元字符的自定义命令跳过）、端口空闲（刚停的进程会重试等端口释放）；通过的检查以 `[preflight]` 青字写进项目日志，失败则红字写日志 + 弹提示，**不拉起进程**。
  - **per-project Node 版本 + 默认 Node 固定**：`projects.config.json` 顶层 `defaultNodeVersion`（仓库默认 `24.14.1`）作为所有项目与会话（终端/pi）的默认 Node；单个项目可写 `nodeVersion` 覆盖（`fortoo-web` 默认配了 `14.16.1`）。实现方式是**只给对应子进程的 PATH 前置该版本的 nvm 目录**（`NVM_HOME\installs\v<ver>` 或 `v<ver>`），**从不调 `nvm use`**；因此即使全局 node 被切到 14，pi 会话和其他项目仍固定跑 24.14.1（会话 env 在 `PtySession` 里也前置了默认 Node 目录）。
  - **改动文件标注（git status）**：服务端对每个项目跑只读 `git -C <dir> status --porcelain=v1 -uall -- .`（`-- .` 只统计自己目录，不把父仓库改动算进来），汇总变化后 WS 广播 `project_changes`；触发源两个：① `fs.watch` 递归监听项目目录（300ms 防抖，忽略 `node_modules/.git/...` 噪音目录），保存/新增/删除文件约 0.3–1s 刷新；② 10s 兜底轮询（`changesPollMs`，补 `git add/commit` 这类只动 `.git` 的改动）；侧栏项目名后显示琥珀色改动徽标（文件数，悬停看文件清单），「项目」页签上另有所有项目合计的琥珀徽标；选中项目后日志区上方有「改动文件 N」可折叠面板（M 黄/A 绿/?? 蓝/D 红/R 紫/冲突），**点击行在右侧区域（原日志终端位置）显示内联 diff**（+绿/−红 hunk 高亮、行号、右上 +增/−删统计；untracked 文件显示全文、二进制提示不支持预览；头部「复制路径 / 打开文件 / 返回日志」、Esc 返回日志；与文件树预览共用右侧区域、可来回切），右上「刷新」；非 git 项目不显示；`projects_list` 回复也带一份 changes。
  - **文件浏览**：项目页左侧「文件」面板（顶栏「文件」按钮可隐藏/显示）——懒加载目录树（忽略 node_modules/.git/dist 等），带改动标记（M/??，目录显示黄点）；点文件在右侧区域（原日志终端位置）显示内联预览（行号、大小、复制路径/打开文件/返回日志，Esc 回到日志；二进制文件提示不支持预览，>1MB 截断）。**预览里可拖选复制**：预览正文 `user-select: text`（行号列仍不可选），按住左键拖选 + Ctrl+C 即可；**在鼠标处开始编辑**：预览里单击某处再点「编辑」，光标就落在你点的那一行那一列（没点过就从当前视野第一行开始），编辑视口不跳回文件头；保存/取消后预览滚回原位。**预览里可编辑**：预览头部「编辑」→ 变文本框（**编辑时保留语法着色**：`.edit-stage` 叠层——下层 `<pre class="edit-hl hl-code">` 预渲染高亮 HTML，上层透明字 textarea 只露光标，两层字体/行高/内边距一致并随滚动同步；中文输入法组合输入期间临时切 `.composing` 露出 textarea 自己的字；等宽字体、Tab 插 2 空格、底部显示行数/字节数与 `Ctrl + S 保存 · Esc 取消`），头部换成「未保存 / 编辑中」徽标 +「保存」（主按钮，Ctrl+S）+「取消」（Esc）；保存走 `POST /api/project-file-save?token=`（body `{id, path, content, baseMtimeMs}`）：只能改项目目录内已存在文件（越界/目录/不存在都拒）、二进制与 >1MB 拒写、`baseMtimeMs` 对不上（被其它程序改过）回 409 不覆盖；换行符（CRLF/LF）与 BOM 按原样保留；有未保存修改时 取消/返回日志/Esc/关窗口 都会先确认。二进制与被 1MB 截断的文件不显示「编辑」。**代码语法着色**：预览与 diff 都按文件语言上色（highlight.js `lib/common` 36 种语言，按扩展名 / 特例文件名猜：js/ts/json/xml(含 vue/html)/css/scss/less/md/yaml/ini/sql/go/py/cs/java/c/cpp/rust/bash/diff…），配色走 VS Code Dark+（键浅蓝、字符串橙、数字浅绿、关键字蓝、注释绿、函数名黄、类型青）+ 括号按嵌套深度彩虹色（金/紫/蓝）；跨行的块注释 / 模板字符串每行都带色；认不出的扩展名退化成纯文本（只转义 HTML）。实现见 `web/src/syntax.js`（纯函数，`test/syntax.test.js` 覆盖）。
  - **配置文件切换（测试配置 / 正式配置）**：项目的 `overrides.<id>` 可配置 `defaultProfile` + `profiles[]`（`{ key, label, shortLabel?, description?, tone?, command?, commands?, port?, env?, nodeVersion?, stopCommand?, default? }`，也可用对象映射写法）；项目顶栏出现「配置文件」分段选择器（已选档位显示 description，`tone:'warn'|'danger'` 琥珀告警），侧栏项目名旁显示短标签（如「测试 / 正式」）；切换后命令 / 端口 / env 立即生效并持久化在数据目录 `project-profiles.json`（重启仍保留），运行中的项目禁止切换（先停止）；`fortoosis-ee-pro` 默认「测试配置」`python run.py --env dev` :4568，可切「正式配置」`python run.py --env prod` :4568。打包版启动时 `electron/projects-config-seed.cjs` 会把随包默认配置里新增的 `profiles/defaultProfile` 补进 `%APPDATA%` 已有项目的 override（不覆盖用户字段）。
  - **可选极简配置** `projects.config.json`（默认空壳，不配也能用）：`defaultNodeVersion`、`exclude` 隐藏目录、`overrides.<相对路径>` 覆盖 `command / port / env / nodeVersion / name / kind / profiles / defaultProfile`、`extra[]` 手工补一条；打包版在 `%APPDATA%\Workstation\projects.config.json`（首次启动从随包默认配置拷贝）
- **一键新建会话（直接起 pi）**：点侧栏「＋ 新建会话」不弹表单，直接用工作目录（`state.workspaceRoot`，无记录则 `D:\Codes`）建会话，终端里直接跑 `pi`；下方次级入口是「设置工作目录」（只设工作区根目录，不建会话）。
- **pi 会话续聊**：会话会记下它对应的 pi 会话 ID（`piSessionId`，从 `~/.pi/agent/sessions/<cwd>/*_<uuid>.jsonl` 文件名取，所有 pi 会话的 watcher 发现文件即记，不依赖是否自动标题）；重新打开 / 重启终端 / 重启应用后再点开 → 用 **`pi --session <uuid>`** 接着原对话聊（不用 `pi -r`——那是交互选择器；也不用 `-c`——会续错目录里其他会话）；对应 jsonl 被删时回退开新 pi 并在终端写黄字「历史 pi 会话未找到」。旧会话（无 `piSessionId`）仍开新 pi。
- **主题自动总结**：pi 会话先叫「新会话」；服务端每 2s 盯该目录的 `~/.pi/agent/sessions/<cwd>/`，读到第一条用户消息后调一次性 `pi --no-session --no-extensions --no-tools -p`（prompt 走 stdin，复用本机 pi 默认模型/凭据，不产生新 pi 会话文件）生成 ≤12 字标题并写回侧栏；若你在 pi 里用 `/name` 命名过则优先用你的；手动重命名后不再自动改；总结失败/超时（30s）回退为消息前 20 字。
- **会话 = 一个 cmd**：每个会话独立 `cmd.exe`（`chcp 65001` UTF-8）；切换 / 重命名 / 删除（列表项上的 ×）；会话定义持久化（`launch:'pi'` 的会话重启/下次打开仍直接起 pi）。顶栏只留「需求页（任务会话）/ 重命名」，原「启动 pi」「重启终端」「删除」按钮已去掉（WS `launch_pi` / `restart` 服务端仍保留）。
- **左侧会话列表按创建日期分组**：`今天 / 昨天 / MM-DD`（跨年 `YYYY-MM-DD`），组内创建时间倒序；**今天的分组默认展开，其它日期默认折叠**，点组标题可展开/收起（显式状态存 localStorage `workstation.dayCollapsed`，旧版 `workstation.collapsedDays` 自动迁移）。
- **真 PTY**：`pi`、`vim` 等交互程序可用；窗口大小自适应（FitAddon + resize）；256K 字符输出缓冲，切换会话不丢 scrollback，重连后回放。
- **拖文件到窗口主区**：从资源管理器拖一个或多个文件到窗口主区（终端/顶栏/空白处，整块主区会亮蓝色虚线框），自动把文件完整路径插入当前会话的终端输入行；含空格的路径自动加双引号，多个用空格连接；没打开会话时提示先开会话。Electron 端由 `electron/preload.cjs` 用 `webUtils.getPathForFile` 取真实路径（Electron 32+ 已无 `File.path`），浏览器模式回退用文件名；拖到侧栏/窗口外沿会被拦下，不会让窗口导航到文件。
- **终端**：xterm.js 深色主题；`Ctrl+Shift+C/V` 复制粘贴，选中时 `Ctrl+C` 复制；`Ctrl+V` 粘一次（`TerminalPane.vue` 的 `installClipboard` 先 `preventDefault` 再自己 `readText` 发 input——不拦原生 paste 会粘两份，交回 xterm 原生 paste 会把换行改成 `\r` 且 ConPTY 吃掉 bracketed paste 标记导致 pi 把多行粘贴当回车提交）；F12/Ctrl+Shift+I 开发者工具，Ctrl+R/F5 刷新。
- **滚轮**：pi 会话里滚轮 = 逐行滚动（每格 3 行，VSCode 手感）：pi 跑 fullscreen，滚轮转成 F9/F10 按键（`tui.altScreen.lineUp: f9` / `lineDown: f10`，服务端启动时由 `server/pi-keybindings.js` 幂等合并进 `~/.pi/agent/keybindings.json`；SGR 鼠标滚轮序列会被 ConPTY 输入侧丢弃，不要用）；普通 cmd 输出、项目日志仍走终端自带的滚动历史。
- **终端里的链接可点击**：pi 输出里的本地路径（`D:/…` / `C:\…` / `~\…`，允许空格与中文）左键点一下用系统默认程序打开（Windows 10 的 ConPTY 会把 OSC 8 链接属性浇掉，所以按文本扫描识别，`file-links.js`）；`http(s)://` 链接同样点开走系统浏览器；文件不存在时不动作。
- **pi 用默认 fullscreen + `--use-theme dark`**：Workstation 终端是固定深色，`--use-theme dark` 不依赖终端颜色查询（ConPTY 会吃掉 OSC 回复，`theme: system` 会退化成灰白、`$` 块背景消失）；不用 `--tui-mode regular`——regular 在长会话时偶发整篇重印（清屏+清滚动历史），会看到内容突然跳回最前面、疯狂往下翻页。
- **不再有残留字符**：过滤 xterm.js 自动回复的 OSC 颜色查询（`terminal-replies.js`）—— pi 启动时会查终端颜色，回复经 ConPTY 进入 pi 输入解析时会漏出 `6` 之类的字符；不过滤掉后已不再出现。
- **pi agent 联动**：「设置工作目录」弹窗列出 `~/.pi/agent/sessions` 下的历史工作目录（从各目录最新 jsonl 首行读 `cwd`，按最近使用排序），点击填入工作目录。

## 目录结构

```text
workstation/
├── electron/
│   ├── main.cjs       # Electron 主进程：起服务 → 开窗口 → 退出回收；--smoke 自检
│   ├── preload.cjs    # contextBridge 暴露 getPathForFile / readClipboardPaste / readClipboardFiles
│   ├── clipboard-util.cjs # 剪贴板读取（Electron 45+ 异步 API）：text/uri-list 文件路径 → 图片存临时 PNG → 文本
│   ├── projects-config-seed.cjs # 打包版 projects.config.json seed 合并（补 profiles/defaultProfile，不覆盖用户字段）
│   └── launch.cjs     # 起服务并解析 URL（dev 用系统 node；packaged 用 ELECTRON_RUN_AS_NODE）
├── server/
│   ├── index.js       # HTTP 静态 + WS 协议 + 鉴权 + /api/pi-dirs + 主题观察器
│   ├── pty.js         # node-pty 封装（ConPTY、环形缓冲、kill 进程树兜底；launch=pi 时直接起 pi）
│   ├── sessions.js    # sessions.json 读写（原子写、损坏自愈；可选字段 launch / autoTitle）
│   ├── pi-sessions.js # pi 会话目录定位、读首条用户消息 / session_info.name
│   ├── pi-title.js    # 调一次 pi 生成标题（pi --no-session … -p，prompt 走 stdin）
│   ├── projects.js    # 项目自动发现 + 进程管理（启动/停止/重启/日志/端口探测）
│   ├── tasks.js       # 自动需求任务存储（tasks.json，重启时 running→interrupted）
│   ├── task-queue.js  # 自动任务调度队列（并发上限可动态 setMaxConcurrent、同目录也并行；只挑 waiting；pickQueued 只在有空槽位时出队）
│   ├── task-settings.js # 任务配置持久化（data/task-settings.json：并发上限 / 自动执行开关 / 扫描间隔默认 5 分钟）
│   ├── task-prompt.js # 自动任务提示词 + settled 文本兜底分类
│   └── pi-ext/workstation-auto-task.js  # 子会话 pi 扩展（workstation_report 工具 + 生命周期上报）
├── web/
│   ├── vite.config.js / index.html
│   └── src/
│       ├── client.js               # 前端状态 + WS 重连 + 会话/终端/项目调度
│       ├── App.vue                 # 标题栏（.winbar）+ 侧栏（会话/项目页签）+ 顶栏 + 终端/项目日志区
│       ├── TerminalPane.vue        # 单个会话的 xterm 实例
│       ├── ProjectPane.vue         # 项目只读日志的 xterm 实例
│       ├── Icon.vue                # 内联 SVG 图标集
│       ├── xterm-theme.js          # xterm 共用深色主题
│       ├── WorkspaceDialog.vue    # 设置工作目录 / 工作区根目录（最近目录 + pi 历史目录）
│       ├── drop.js                 # 拖入路径格式化（含空格加引号）
│       ├── clipboard-paste.js      # Alt+V 判定 + 剪贴板内容 → 插入文本（纯函数）
│       ├── task-input.js           # 多条需求拆分 + @项目名 解析（纯函数）
│       ├── TaskPane.vue            # 需求调度页（输入面板 + 暂存队列 + 任务卡片 + 筛选）
│       ├── TaskEvidencePreview.vue # 验收证据 .md 弹窗（Markdown 渲染 / 源码切换 / 新窗口）
│       ├── markdown.js             # Markdown → 安全 HTML（标题/表格/列表/代码高亮/链接图片，纯函数）
│       ├── syntax.js               # 代码语法着色（highlight.js + 行切分 + 彩虹括号，纯函数）
│       ├── FilePreviewPane.vue / DiffPane.vue  # 文件预览 / 改动 diff（v-html 上色）
│       ├── terminal-replies.js     # 过滤 xterm 自动回复的 OSC 颜色查询
│       ├── terminal-clipboard.js   # 终端剪贴板快捷键判定（Ctrl+V 粘一次 / Ctrl+C 复制，纯函数）
│       ├── RenameDialog.vue / style.css
├── test/              # node --test
├── scripts/{start.bat, build-exe.mjs}
├── .npmrc             # electron / electron-builder 下载镜像
├── release/           # 打包产物（gitignore）：Workstation.exe、win-unpacked/
└── package.json       # scripts + build（electron-builder 配置）
```

## WS 协议（JSON）

客户端 → 服务端：`list`、`create{reqId,name,cwd,autostart?,autoTitle?}`、`set_workspace_root{reqId,cwd}`、`attach{id,cols,rows}`、`input{id,data}`、`resize{id,cols,rows}`、`rename{id,name}`、`launch_pi{id,autoTitle?}`、`restart{id}`、`delete{id}`、`session_close{id}`（侧栏会话右键菜单「关闭会话」：结束终端进程，会话留在列表里（小点变灰），再点会话重新 attach 拉起）、`session_fork{reqId,id}`（侧栏会话右键菜单「Fork 会话」：`pi --fork` 把原会话的 pi 历史复制成新会话，原会话不动）、`detach{id}`、`projects_list`、`project_logs{id}`、`project_unlogs{id}`、`project_start{id}`、`project_stop{id}`、`project_restart{id}`、`project_set_profile{id,profile}`、`tasks_list`、`task_submit{reqId,items:[{text,cwd}],queue?}`（`queue:true` = 入队列暂存）、`task_run{ids:[…]}` / `task_run{all:true}`、`task_confirm{id}`、`task_dismiss{id}`、`task_settings_set{maxConcurrent?,autoRun?,autoRunIntervalMs?}`（动态改并发上限 / 自动执行开关 / 扫描间隔，服务端校验非法值回 error）

服务端 → 客户端：`list`、`created`、`session`（单条更新）、`deleted`、`session_forked{reqId,ok,session?,fromSessionId?,error?}`、`output{id,data,reset?}`、`reset`、`notice`、`exit{id,exitCode?,closed?}`（`closed:true` = 右键「关闭会话」手动关的）、`error`、`projects`（项目列表含状态）、`project_output{id,data,reset?}`、`tasks{tasks,maxConcurrent,autoRun{enabled,intervalMs,lastScanAt,nextScanAt}}`、`task{task}`、`task_removed{id}`、`task_submitted{reqId,tasks,error?}`、`workspace_root_set{reqId,ok,cwd,error?}`

HTTP：`POST /api/task-event?token=`（自动任务子会话扩展上报：`{taskId, event: report|settled|agent_start|ui_prompt|ui_prompt_end|reopen|error, status?: review|done|needs_human, summary?, evidence?, text?, title?, reason?}`；`reopen` 带用户在已完成会话里发的 `text`，回 `{ok, forked, taskId?, sessionId?}`）、`GET /api/task-evidence?token=&id=&file=`（读取任务验收证据文件）

## 已知边界

- 服务重启后**进程不保活**：只恢复会话定义，首次 attach 时才重新拉起 cmd（目录不存在时落到用户主目录并提示）。自动需求任务同理：重启时运行中的任务标「已中断」，点「打开会话」用 `pi --session <id>` 续上对话继续；`等待执行`（等并行槽位）的任务会自动续派，`排队中`（暂存队列）的保留不动；`data/task-settings.json` 里的并发上限 / 自动执行开关 / 扫描间隔重启后继续生效（开着自动执行时按保存间隔恢复定时扫描）。
- 自动任务的「验证符合预期」由子会话按项目 AGENTS.md 跑验证命令/补测试并交验收证据（`tests.md` + 截图等）；Workstation 只校验证据文件真实存在并做只读 git 核对；是否验收通过由用户点「确认并提交推送」拍板，**确认前不会 commit/push**。
- 会话删除/重启时用 `taskkill /T /F` 结束进程树；node-pty 退出后释放其 worker/socket。
- 单机单用户工具，无多用户/权限设计；只绑 `127.0.0.1`，不要暴露到公网。
- 首次 `npm install` 后若 `node_modules/electron/dist` 为空，执行 `node node_modules/electron/install.js`（走 `.npmrc` 的 npmmirror 镜像）。
- 打包时用 `npmRebuild: false`：node-pty 是 N-API 预编译，本机无 VS Build Tools 不能源码重建。
- 终端子进程固定注入 `PI_HARDWARE_CURSOR=1`：pi 默认画假光标并隐藏真光标，而 xterm 的 IME 组合框/候选窗跟真光标定位，会导致中文输入法弹到输入行最右边；注入后 pi 用真光标，IME 正常跟在输入位置。
