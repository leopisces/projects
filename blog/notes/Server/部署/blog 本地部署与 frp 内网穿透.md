---
title: blog 本地部署与 frp 内网穿透
date: 2026-12-31
tags: [部署, frp, Windows服务, blog]
summary: 把 blog 以 Windows 服务（NSSM）跑在本机 :5180，再用 frp 子域名 blog 暴露成 http://blog.yaowoo.top 的完整步骤与排障。
order: 1
---

# blog 本地部署与 frp 内网穿透

## 1. 部署架构

```text
notes/（Markdown 唯一内容源）
   ↓ node server/index.mjs（生产模式，默认监听 :5180）
本机 127.0.0.1:5180  ── NSSM Windows 服务 blog（LocalSystem，开机自启）
   ↓ frpc 代理（frp 服务，开机自启）
frps（8.216.52.134:7000，subDomainHost = yaowoo.top）
   ↓ HTTP Host: blog.yaowoo.top
http://blog.yaowoo.top
```

- 本地服务：`node server/index.mjs`，单进程同时托管 `dist/` 静态文件 + `/api/*` 实时接口（`/api/site`、`/api/events`、`/api/asset`、`/api/ai/*`）。
- `notes/` 每次请求现扫盘，改笔记不用重启、不用重新 build；只有改了前端代码才需要重新 `npm run build`。
- frp 侧走子域名 `blog`（不是 `customDomains`），因为 frps 配了 `subDomainHost = yaowoo.top`。

## 2. 前置条件

| 项 | 位置 / 要求 |
|---|---|
| Node.js | `C:\Program Files\nodejs\node.exe`（v24.14.1，系统 PATH 可见；服务里用绝对路径） |
| 项目目录 | `D:\Codes\projects\blog` |
| 依赖 | 首次需要 `npm install`（`node_modules/` 不入库） |
| NSSM | `D:\nssm.exe`（宿主机已用同款把 frp 装成服务） |
| frpc | `D:\Software\frp_0.52.1_windows_amd64\frpc.exe` + `frpc.toml` |
| 权限 | 注册 Windows 服务需要管理员（UAC 提权） |

## 3. 本地构建与试运行

```powershell
cd D:\Codes\projects\blog
npm install          # 首次
npm test             # node:test 全量单元测试
npm run build        # 生成 dist/（含 content.json 快照）
npm start            # 前台试跑：http://localhost:5180（PORT 可改）
```

确认 `dist/index.html` 已生成、`http://localhost:5180/` 返回 200 后，Ctrl+C 停掉前台进程，再装成服务。

## 4. 注册为 Windows 服务（开机自启）

### 4.1 一键脚本（推荐）

用**管理员 PowerShell** 执行：

```powershell
cd D:\Codes\projects\blog
powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1
```

脚本做的事（NSSM 安装服务）：

1. 检查 `dist/index.html`，缺失则先用系统 npm 构建；
2. 停掉并移除旧的登录计划任务 `BLOG`（`install-autostart.ps1` 装的），清掉占用 5180 的残留 node；
3. `nssm install blog <node.exe> server\index.mjs`；
4. 设置工作目录 `D:\Codes\projects\blog`、环境变量 `NODE_ENV=production` / `PORT=5180`、日志 `data\logs\service.log` 与 `service.err.log`（2MB 轮转）；
5. 设置 `Start=SERVICE_AUTO_START`、异常退出自动重启（`AppExit Default Restart`、5 秒间隔）、运行账户 `LocalSystem`；
6. 启动服务并打印状态。

等价的手工命令（了解原理用）：

```powershell
D:\nssm.exe install blog "C:\Program Files\nodejs\node.exe" "server\index.mjs"
D:\nssm.exe set blog AppDirectory "D:\Codes\projects\blog"
D:\nssm.exe set blog AppEnvironmentExtra "NODE_ENV=production" "PORT=5180"
D:\nssm.exe set blog AppStdout "D:\Codes\projects\blog\data\logs\service.log"
D:\nssm.exe set blog AppStderr "D:\Codes\projects\blog\data\logs\service.err.log"
D:\nssm.exe set blog AppRotateFiles 1
D:\nssm.exe set blog AppRotateBytes 2097152
D:\nssm.exe set blog AppExit Default Restart
D:\nssm.exe set blog AppRestartDelay 5000
D:\nssm.exe set blog Start SERVICE_AUTO_START
D:\nssm.exe set blog ObjectName LocalSystem
Start-Service blog
```

### 4.2 无管理员权限时的备选：登录计划任务

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
Start-ScheduledTask -TaskName BLOG
```

特点：不用管理员，但**只在当前用户登录后启动**，不满足「系统启动即启动」。装上 Windows 服务后应使用 4.1，不用这套。

### 4.3 服务启动脚本（日志 / 兜底构建）

`scripts/serve.ps1` 是给计划任务或手动启动用的包装：定位项目根、转录日志到 `data\logs\serve.log`、缺 `dist/` 时自动 `npm run build`，再 `node server/index.mjs`。直接装 NSSM 服务时入口是 `node server/index.mjs`，不走这个包装。

## 5. frp 配置（子域名 blog）

frps 端已经配好 `subDomainHost = yaowoo.top`，本机只需在 frpc 增加一条 HTTP 代理：

编辑 `D:\Software\frp_0.52.1_windows_amd64\frpc.toml`，追加：

```toml
[[proxies]]
name = "blog"
type = "http"
localIP = "127.0.0.1"
localPort = 5180
subdomain = "blog"
```

改前先备份，改完热重载（不用重启 frp 服务）：

```powershell
cd D:\Software\frp_0.52.1_windows_amd64
Copy-Item frpc.toml "frpc.toml.bak_$(Get-Date -Format yyyyMMdd_HHmmss)"
# 追加 [[proxies]] 后：
.\frpc.exe reload -c frpc.toml
```

> 注意：这里必须写 `subdomain = "blog"`。写 `customDomains = ["blog.yaowoo.top"]` 会被 frps 拒绝（`custom domain should not belong to subdomain host`）。
> frp 本身是名为 `frp` 的 Windows 服务（`D:\nssm.exe`，LocalSystem，自动启动），所以开机后 frp 与 blog 都会自动起来。

## 6. 验证清单

```powershell
# 1) 服务与开机自启
Get-Service blog | Select-Object Name,Status,StartType        # Running / Automatic
sc.exe qc blog

# 2) 本机端口与接口
curl.exe -s -o NUL -w "local=%{http_code}`n" http://127.0.0.1:5180/
curl.exe -s -o NUL -w "site=%{http_code}`n"  http://127.0.0.1:5180/api/site
curl.exe -s http://127.0.0.1:5180/api/ai/status

# 3) frp 日志
Get-Content D:\Software\frp_0.52.1_windows_amd64\frpc.log -Tail 10   # [blog] start proxy success

# 4) 公网域名
curl.exe -s -o NUL -w "public=%{http_code}`n" http://blog.yaowoo.top/

# 5) 不影响已有代理
curl.exe -s http://pcb.yaowoo.top/api/health                  # {"ok":true}
```

完整验收标准：

- `Get-Service blog` 为 `Running`，`StartType = Automatic`；
- `http://127.0.0.1:5180/` 与 `http://blog.yaowoo.top/` 返回 200，页面标题为「Leopisces 的博客」；
- `http://blog.yaowoo.top/api/site` 返回 200（JSON，实时扫盘）；
- `frpc.log` 出现 `[blog] start proxy success`；
- 重启电脑（不登录）后 `blog` 服务仍应自动运行（NSSM + LocalSystem）。

## 7. 常用运维

| 操作 | 命令 |
|---|---|
| 启动 / 停止 / 重启服务 | `Start-Service blog` / `Stop-Service blog` / `Restart-Service blog` |
| 查看服务状态 | `Get-Service blog`、`sc.exe query blog` |
| 查看 stdout 日志 | `Get-Content D:\Codes\projects\blog\data\logs\service.log -Tail 50` |
| 查看错误日志 | `Get-Content D:\Codes\projects\blog\data\logs\service.err.log -Tail 50` |
| 改了前端后更新 | `cd D:\Codes\projects\blog; npm run build`（静态产物更新，无需重启也可生效） |
| 卸载服务 | 管理员 PowerShell：`powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1 -Uninstall` |
| frp 配置重载 | `cd D:\Software\frp_0.52.1_windows_amd64; .\frpc.exe reload -c frpc.toml` |

## 8. 常见问题排查

| 现象 | 原因 / 解决 |
|---|---|
| `http://blog.yaowoo.top/` 返回 frp 自带 404 页 | 流量到了 frps 但后端不通：先查 `blog` 服务是否 Running、5180 是否有 node 监听、`frpc.log` 是否 `connect to local service [127.0.0.1:5180] error` |
| frp 报 `proxy [blog] already exists` | frpc.toml 里重复定义了 `name = "blog"`，删掉多余的一段再 reload |
| frp 报 `custom domain should not belong to subdomain host` | 用 `subdomain = "blog"`，不要用 `customDomains` |
| 服务启动秒退 | 看 `data\logs\service.err.log`：多为 `还没有 dist/，先执行 npm run build`，重新 `npm run build` 后 `Restart-Service blog` |
| 端口 5180 被占用 | `Get-NetTCPConnection -LocalPort 5180 -State Listen` 找到进程；旧计划任务 `BLOG` 与 `blog` 服务不要同时启用 |
| 注册服务提示「拒绝访问」/ 需要管理员 | `install-service.ps1` 必须管理员 PowerShell 运行（UAC 确认）；无管理员时只能退回登录计划任务 `install-autostart.ps1` |
| 改完笔记页面不更新 | 页面依赖服务端 `/api/site` 实时扫盘；确认访问的是 `http://blog.yaowoo.top` 而不是静态快照、服务在跑；硬刷新清缓存 |
| AI 助手不可用 | `http://blog.yaowoo.top/api/ai/status` 返回 `available:false`：把 `DEEPSEEK_API_KEY` 写进 `D:\Codes\projects\blog\.env`（该文件不入库，`/api/ai/*` 每次请求现读，不用重启） |

## 9. 本次部署记录（2026-12-31）

- 本机新增脚本：`scripts/serve.ps1`、`scripts/install-autostart.ps1`、`scripts/install-service.ps1`。
- frpc.toml 备份：`frpc.toml.bak_20261231_112630`，追加 `name = "blog"` 代理并 `reload success`。
- 本地依赖安装、`npm run build` 与 `npm test` 已执行；`http://blog.yaowoo.top/`、`/api/site`、`/api/ai/status` 均已验证可达。
