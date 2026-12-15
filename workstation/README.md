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

其它命令：`npm run build`（只构建前端到 `web/dist/`）、`npm run dev:web`（Vite dev server 5173，代理到 7788，URL 需带 `?token=`）、`npm test`（node:test：会话存储 / PTY / WS 全流程 / 启动链路）。

## 架构（C/S）

- **客户端**：Electron（`electron/main.cjs`）开独立窗口，启动时用本机 node 拉起本地服务子进程（`electron/launch.cjs`），解析服务打印的 `[workstation] url=…` 后加载到窗口；关窗/退出时用 `taskkill /T` 结束服务及其 cmd 进程树。
- **打包后的 exe**：不用系统 Node —— 客户端以 `ELECTRON_RUN_AS_NODE=1` 方式把自己当 Node 用，跑 `resources/server/index.js`；`server/`、`web/dist/`、`node_modules/{ws,node-pty}` 作为 extraResources 打进 `resources/`。
- **服务**：只监听 `127.0.0.1`（随机端口/7788），`/ws` 与 `/api/pi-dirs` 都要启动时随机生成的 token。
- **数据**：会话列表存 `sessions.json` —— 开发/浏览器模式在 `workstation/data/sessions.json`；打包 exe 在 `%APPDATA%\Workstation\data\sessions.json`（`WORKSTATION_DATA_DIR` 可覆盖）。

## 功能

- **一键新建会话（直接起 pi）**：点侧栏「＋ 新建会话」不弹表单，直接用上次目录（无记录则 `D:\Codes`）建会话，终端里直接跑 `pi`；原弹窗收为次级入口「选目录 / 自定义…」（里面可勾选是否创建后启动 pi，记住上次选择）。
- **主题自动总结**：pi 会话先叫「新会话」；服务端每 2s 盯该目录的 `~/.pi/agent/sessions/<cwd>/`，读到第一条用户消息后调一次性 `pi --no-session --no-extensions --no-tools -p`（prompt 走 stdin，复用本机 pi 默认模型/凭据，不产生新 pi 会话文件）生成 ≤12 字标题并写回侧栏；若你在 pi 里用 `/name` 命名过则优先用你的；手动重命名后不再自动改；总结失败/超时（30s）回退为消息前 20 字。
- **会话 = 一个 cmd**：每个会话独立 `cmd.exe`（`chcp 65001` UTF-8）；切换 / 重命名 / 删除 / 重启终端；会话定义持久化（`launch:'pi'` 的会话重启/下次打开仍直接起 pi）。
- **左侧会话列表按创建日期分组**：`今天 / 昨天 / MM-DD`（跨年 `YYYY-MM-DD`），组内创建时间倒序，组标题可折叠（状态存 localStorage）。
- **真 PTY**：`pi`、`vim` 等交互程序可用；窗口大小自适应（FitAddon + resize）；256K 字符输出缓冲，切换会话不丢 scrollback，重连后回放。
- **拖文件到窗口主区**：从资源管理器拖一个或多个文件到窗口主区（终端/顶栏/空白处，整块主区会亮蓝色虚线框），自动把文件完整路径插入当前会话的终端输入行；含空格的路径自动加双引号，多个用空格连接；没打开会话时提示先开会话。Electron 端由 `electron/preload.cjs` 用 `webUtils.getPathForFile` 取真实路径（Electron 32+ 已无 `File.path`），浏览器模式回退用文件名；拖到侧栏/窗口外沿会被拦下，不会让窗口导航到文件。
- **终端**：xterm.js 深色主题；`Ctrl+Shift+C/V` 复制粘贴，选中时 `Ctrl+C` 复制；F12/Ctrl+Shift+I 开发者工具，Ctrl+R/F5 刷新。
- **不再有残留字符**：过滤 xterm.js 自动回复的 OSC 颜色查询（`terminal-replies.js`）—— pi 启动时会查终端颜色，回复经 ConPTY 进入 pi 输入解析时会漏出 `6` 之类的字符；不过滤掉后已不再出现。
- **pi agent 联动**：新建弹窗列出 `~/.pi/agent/sessions` 下的历史工作目录（从各目录最新 jsonl 首行读 `cwd`，按最近使用排序），点击填入工作目录；顶栏「启动 pi」在当前终端输入 `pi` 并回车（名为「新会话」时同样触发自动主题）。

## 目录结构

```text
workstation/
├── electron/
│   ├── main.cjs       # Electron 主进程：起服务 → 开窗口 → 退出回收；--smoke 自检
│   ├── preload.cjs    # contextBridge 暴露 webUtils.getPathForFile（拖文件取真实路径）
│   └── launch.cjs     # 起服务并解析 URL（dev 用系统 node；packaged 用 ELECTRON_RUN_AS_NODE）
├── server/
│   ├── index.js       # HTTP 静态 + WS 协议 + 鉴权 + /api/pi-dirs + 主题观察器
│   ├── pty.js         # node-pty 封装（ConPTY、环形缓冲、kill 进程树兜底；launch=pi 时直接起 pi）
│   ├── sessions.js    # sessions.json 读写（原子写、损坏自愈；可选字段 launch / autoTitle）
│   ├── pi-sessions.js # pi 会话目录定位、读首条用户消息 / session_info.name
│   └── pi-title.js    # 调一次 pi 生成标题（pi --no-session … -p，prompt 走 stdin）
├── web/
│   ├── vite.config.js / index.html
│   └── src/
│       ├── client.js               # 前端状态 + WS 重连 + 会话/终端调度
│       ├── App.vue                 # 侧栏分组会话列表 + 顶栏 + 终端区
│       ├── TerminalPane.vue        # 单个会话的 xterm 实例
│       ├── NewSessionDialog.vue    # 新建会话（最近目录 + pi 历史目录）
│       ├── drop.js                 # 拖入路径格式化（含空格加引号）
│       ├── terminal-replies.js     # 过滤 xterm 自动回复的 OSC 颜色查询
│       ├── RenameDialog.vue / style.css
├── test/              # node --test
├── scripts/{start.bat, build-exe.mjs}
├── .npmrc             # electron / electron-builder 下载镜像
├── release/           # 打包产物（gitignore）：Workstation.exe、win-unpacked/
└── package.json       # scripts + build（electron-builder 配置）
```

## WS 协议（JSON）

客户端 → 服务端：`list`、`create{reqId,name,cwd,autostart?,autoTitle?}`、`attach{id,cols,rows}`、`input{id,data}`、`resize{id,cols,rows}`、`rename{id,name}`、`launch_pi{id,autoTitle?}`、`restart{id}`、`delete{id}`、`detach{id}`

服务端 → 客户端：`list`、`created`、`session`（单条更新）、`deleted`、`output{id,data,reset?}`、`reset`、`notice`、`exit`、`error`

## 已知边界

- 服务重启后**进程不保活**：只恢复会话定义，首次 attach 时才重新拉起 cmd（目录不存在时落到用户主目录并提示）。
- 会话删除/重启时用 `taskkill /T /F` 结束进程树；node-pty 退出后释放其 worker/socket。
- 单机单用户工具，无多用户/权限设计；只绑 `127.0.0.1`，不要暴露到公网。
- 首次 `npm install` 后若 `node_modules/electron/dist` 为空，执行 `node node_modules/electron/install.js`（走 `.npmrc` 的 npmmirror 镜像）。
- 打包时用 `npmRebuild: false`：node-pty 是 N-API 预编译，本机无 VS Build Tools 不能源码重建。
- 终端子进程固定注入 `PI_HARDWARE_CURSOR=1`：pi 默认画假光标并隐藏真光标，而 xterm 的 IME 组合框/候选窗跟真光标定位，会导致中文输入法弹到输入行最右边；注入后 pi 用真光标，IME 正常跟在输入位置。
