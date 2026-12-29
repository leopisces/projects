---
title: Windows 下 Nginx 常用命令
date: 2026-12-29
tags: [Nginx, Windows, 运维, 命令]
summary: Windows 版 Nginx 是控制台程序不是服务、前缀目录 = 启动时所在目录；启动/停止/重载（-s）、配置检查（-t/-T）、进程与端口排查（tasklist/taskkill/netstat）、日志查看、NSSM 注册服务与报错速查。
order: 1
---

> 整理日期：2026-12-29 ｜ 适用：Windows 10/11 + 官方解压版 nginx for Windows（示例安装目录 `C:\nginx`）
> 官方说明：<https://nginx.org/en/docs/windows.html>

## 0. 先记住三件事（Windows 和 Linux 最大的区别）

1. **Windows 版 nginx 是普通控制台程序，不是系统服务** —— 没有 `systemctl`，也不能 `service nginx restart`。启停靠 `nginx -s xxx` 或 `taskkill`；要开机自启得自己包成服务（NSSM / WinSW）。
2. **前缀目录（prefix）= 启动时所在目录** —— 在哪个目录执行 `nginx`，`conf/`、`logs/`、`logs/nginx.pid` 的相对路径就相对谁。**先 `cd /d C:\nginx` 再执行**；不在 nginx 目录时用 `-p C:\nginx -c conf\nginx.conf` 显式指定。
3. **配置文件里的路径一律用正斜杠** —— `root C:/nginx/html;`、`access_log logs/access.log;`，写 `C:\nginx\html` 反斜杠会被当转义；`nginx.conf` 存成 **UTF-8 无 BOM**（记事本带 BOM 会报 `unknown directive "\xef\xbb\xbf..."`）。

目录速览（后面命令里的相对路径都基于它）：

```plaintext
C:\nginx\
├─ conf\nginx.conf    主配置（改完先 -t 再 -s reload）
├─ html\              默认站点根目录
├─ logs\access.log    访问日志
├─ logs\error.log     错误日志（启动失败第一个看它）
├─ logs\nginx.pid     master 进程号（-s 靠它找进程）
└─ nginx.exe
```

## 1. 速查表（最常用）

| 要做的事 | 命令（cmd，先 `cd /d C:\nginx`） |
|---|---|
| 启动 | `start nginx` |
| 测试配置语法 | `nginx -t` |
| 改完配置生效（热重载） | `nginx -t && nginx -s reload` |
| 优雅停止 | `nginx -s quit` |
| 立刻停止 | `nginx -s stop` |
| 重新打开日志文件（切日志后） | `nginx -s reopen` |
| 看进程 | `tasklist /fi "imagename eq nginx.exe"` |
| 强制杀掉所有 nginx | `taskkill /f /im nginx.exe` |
| 查端口被谁占 | `netstat -ano \| findstr :80`，再 `tasklist /fi "pid eq <PID>"` |
| 看错误日志 | `type logs\error.log` |
| 实时跟错误日志（PowerShell） | `Get-Content logs\error.log -Tail 50 -Wait` |
| 版本 | `nginx -v`；`nginx -V` 带编译参数 |
| 帮助 | `nginx -h` |

> PowerShell 两个小坑：
> - Windows PowerShell 5.1 **不支持 `&&`**，要写 `nginx -t; if ($LASTEXITCODE -eq 0) { nginx -s reload }`（PowerShell 7+ 才支持 `&&`）。
> - PowerShell 不把当前目录加进 PATH，执行要写 `.\nginx.exe -t`、`.\nginx.exe -s reload`。

## 2. 启动

cmd：

```bat
cd /d C:\nginx
start nginx
```

PowerShell：

```powershell
Set-Location C:\nginx
Start-Process -FilePath .\nginx.exe
```

验证是否起来了：

```bat
tasklist /fi "imagename eq nginx.exe"
```

正常是 **两行**（1 个 master + 1 个 worker）：

```plaintext
Image Name                     PID Session Name        Session#    Mem Usage
========================= ======== ================ =========== ============
nginx.exe                     652 Console                    0      2,780 K
nginx.exe                    1332 Console                    0      3,112 K
```

再 `curl.exe -I http://localhost` 看有没有 `HTTP/1.1 200 OK`。

- 启动失败 → 看 `logs\error.log`；如果日志都没生成 → 看「事件查看器 → Windows 日志 → 应用程序」（Windows Event Log）。
- 不要双击 `nginx.exe`，也不要直接敲 `nginx` 长期挂着（前者窗口关了就停，后者占着前台窗口）；长期运行用 `start nginx` 或做成服务（第 9 节）。

## 3. 停止 / 重载 / 切日志（`-s` 信号）

| 命令 | 作用 | 什么时候用 |
|---|---|---|
| `nginx -s stop` | 快速停止，不等现有请求结束 | 卡死、要马上停 |
| `nginx -s quit` | 优雅停止，处理完已有请求再退出 | 正常停机首选 |
| `nginx -s reload` | 平滑重载：起新 worker、老 worker 优雅退出，连接不中断 | 改完配置 / 加站点 |
| `nginx -s reopen` | 重新打开日志文件 | 手动切日志之后 |

要点：

- `-s` 是读 `logs/nginx.pid` 找 master 进程发信号 —— **必须在和启动时相同的目录（prefix）执行**，否则找不到进程。
- 报错 `nginx: [error] OpenEvent("Global\ngx_reload_xxxx") failed (2: The system cannot find the file specified)`：要么 nginx 根本没在跑，要么 pid 对不上。先 `tasklist /fi "imagename eq nginx.exe"` 确认；有残留进程就 `taskkill /f /im nginx.exe` 后重新 `start nginx`。
- **重载前先 `nginx -t`**：`-t` 不通过时 reload 会失败，但老进程仍按旧配置继续跑（看着像「改了没生效」）。

## 4. 配置检查（改完 conf 必做）

```bat
cd /d C:\nginx
rem 默认检查 conf\nginx.conf
nginx -t
rem 指定配置文件 / 只输出错误 / 检查并 dump 完整生效配置
nginx -t -c conf\nginx.conf
nginx -t -q
nginx -T
```

通过时输出：

```plaintext
nginx: the configuration file C:\nginx/conf/nginx.conf syntax is ok
nginx: configuration file C:\nginx/conf/nginx.conf test is successful
```

`-T` 特别好用：怀疑「配置到底生效没 / 改的是不是这份文件」时，直接看它 dump 出来的配置。

## 5. 命令行参数一览（`nginx -h`）

| 参数 | 作用 |
|---|---|
| `-h` / `-?` | 帮助 |
| `-v` | 版本号 |
| `-V` | 版本号 + configure 编译参数（看模块、路径） |
| `-t` | 测试配置语法 |
| `-T` | 测试配置并输出完整配置 |
| `-q` | 配合 `-t`，静默非错误信息 |
| `-s signal` | 给 master 发信号：`stop` / `quit` / `reopen` / `reload` |
| `-p prefix` | 指定前缀目录（默认 = 启动时的当前目录） |
| `-c file` | 指定配置文件（默认 `conf/nginx.conf`） |
| `-g directives` | 命令行直接给全局指令，如 `-g "pid logs/my.pid;"` |
| `-e file` | 指定错误日志文件（1.19.5+） |

不在 nginx 目录时（把路径写死）：

```bat
C:\nginx\nginx.exe -p C:\nginx -c conf\nginx.conf -t
C:\nginx\nginx.exe -p C:\nginx -s reload
```

## 6. 进程查看 / 强制结束

cmd：

```bat
rem 看进程（1 master + N worker）
tasklist /fi "imagename eq nginx.exe"
rem 带内存、命令行等
tasklist /fi "imagename eq nginx.exe" /v
rem 按 PID 强杀
taskkill /pid 1234 /f
rem 强杀所有 nginx
taskkill /im nginx.exe /f
```

PowerShell：

```powershell
Get-Process nginx                                       # 进程列表（Id / CPU / 启动时间）
Get-Process nginx | Stop-Process -Force                 # 全部结束
Get-CimInstance Win32_Process -Filter "Name='nginx.exe'" |
  Select-Object ProcessId, ParentProcessId, CommandLine # 看父子关系与启动命令行
```

- master 的 PID 就是 `logs\nginx.pid` 里那个数；worker 的父进程是 master。
- 能 `nginx -s quit` 就别 `taskkill /f`（强杀会直接掐断正在处理的连接）。
- 在别的目录误起过多个实例时，`taskkill /im nginx.exe /f` 会把它们一次性全干掉，再重新 `start nginx`。

## 7. 端口占用 / 连通性排查

cmd：

```bat
rem 80 端口的所有行（监听 + 连接）
netstat -ano | findstr :80
rem 只看监听
netstat -ano | findstr LISTENING | findstr :80
rem 反查占用端口的进程名
tasklist /fi "pid eq 4321"
```

PowerShell：

```powershell
Get-NetTCPConnection -LocalPort 80 -State Listen |
  Select-Object LocalAddress, LocalPort, OwningProcess
Get-NetTCPConnection -LocalPort 80 -State Listen |
  ForEach-Object { Get-Process -Id $_.OwningProcess }
Test-NetConnection 127.0.0.1 -Port 80              # 端口通不通（看 TcpTestSucceeded）
```

请求验证（Windows 10+ 自带 `curl.exe`；PowerShell 里别写 `curl`，那是 `Invoke-WebRequest` 的别名）：

```bat
curl.exe -I http://localhost
curl.exe -H "Host: a.example.com" http://127.0.0.1/
start http://localhost
```

80 端口被占的常见情况：

- `OwningProcess` 是 `4`（System）→ IIS / HTTP.sys 占着：`net stop w3svc`（管理员）停 IIS，或给 nginx 换端口。
- 另一个 `nginx.exe` 没停干净 → 第 6 节杀掉再起。
- 报错 `bind() to 0.0.0.0:80 failed (10048: ... address already in use)` = 端口被占用（按上面查）。
- 报错 `bind() to 0.0.0.0:80 failed (10013: ... forbidden by its access permissions)` 且端口没人占 → Windows 把这段端口保留了（Hyper-V / WinNAT 动态排除段）：

```bat
netsh interface ipv4 show excludedportrange protocol=tcp
```

看 80 是否落在某个保留段里；是的话换端口，或管理员调整排除段（`netsh int ipv4 add excludedportrange protocol=tcp startport=80 numberOfPorts=1 store=persistent`，重启生效）。

## 8. 日志

默认位置：`logs\access.log`（访问）、`logs\error.log`（错误，**排障第一站**）。

cmd：

```bat
rem 看错误日志全文
type logs\error.log
rem 只筛严重级别
type logs\error.log | findstr /i "error emerg crit"
```

PowerShell：

```powershell
Get-Content logs\error.log -Tail 50                     # 看最后 50 行
Get-Content logs\error.log -Tail 50 -Wait               # 实时跟（≈ tail -f），Ctrl+C 退出
Get-Content logs\access.log -Tail 200 -Wait
Select-String -Path logs\error.log -Pattern 'error|emerg|crit'
```

切日志（Windows 没有 logrotate，手动切完让 nginx 重开文件）：

```bat
cd /d C:\nginx
move logs\access.log logs\access_20261229.log
move logs\error.log  logs\error_20261229.log
nginx -s reopen
```

> 不要「重命名正在写的日志文件」后不 `reopen`：nginx 会继续往旧句柄写，新文件一直是空的。
> 日志级别在 `conf\nginx.conf` 的 `error_log logs/error.log warn;` 里调（`debug | info | notice | warn | error | crit | alert | emerg`，`debug` 需编译时带 `--with-debug`）。

## 9. 做成 Windows 服务（开机自启）

官方 Windows 版**不是服务**（也没有 `nginx -s install` 这种命令），常见用 NSSM 或 WinSW 包一层。

**NSSM（最省事）**

```bat
nssm install nginx C:\nginx\nginx.exe
rem 工作目录 = prefix，不设会找不到 conf / logs
nssm set nginx AppDirectory C:\nginx
nssm set nginx AppParameters -p C:\nginx -c conf\nginx.conf
nssm set nginx AppStdout C:\nginx\logs\service-out.log
nssm set nginx AppStderr C:\nginx\logs\service-err.log
nssm start nginx
nssm status nginx
nssm restart nginx
nssm stop nginx
nssm remove nginx confirm
```

装成服务后也可以用系统命令：`net start nginx` / `net stop nginx` / `sc query nginx`（服务名以 `nssm install` 第一个参数为准）。

**WinSW**：同目录放一个 `nginx-service.xml`（写 `executable` / `arguments` / `workingdirectory`）→ `nginx-service.exe install` → `nginx-service.exe start|stop|restart|uninstall`。

注意：

- 已经做成服务就**别再 `start nginx`**，否则会有两个实例抢 80 端口。
- 改完配置仍然是 `nginx -t` → `nginx -s reload`（或 `nssm restart nginx`）。
- 参数直接写进服务（`-p C:\nginx -c conf\nginx.conf`）比只靠工作目录更稳。

## 10. 改配置 → 生效的标准流程

```bat
cd /d C:\nginx
notepad conf\nginx.conf
rem 语法通过才往下
nginx -t
rem 平滑重载，不中断连接
nginx -s reload
rem 不放心就看最终生效的配置
nginx -T
```

改配置的两条铁律：路径用正斜杠；文件存 UTF-8 无 BOM。

最小改法示例（`conf\nginx.conf` 的 `http { }` 里）：

```nginx
server {
    listen       80;
    server_name  localhost;

    # 静态站点
    root   C:/nginx/html;
    index  index.html index.htm;

    # 反向代理到本机后端
    location /api/ {
        proxy_pass http://127.0.0.1:4567;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

## 11. 报错速查（现象 → 原因 → 处理）

| 报错 / 现象 | 原因 | 处理 |
|---|---|---|
| `bind() to 0.0.0.0:80 failed (10013: ... forbidden by its access permissions)` | 端口落在 Windows 保留段（Hyper-V / WinNAT），或权限不足 | `netsh interface ipv4 show excludedportrange protocol=tcp` 查保留段；换端口 / 管理员运行 / 调整排除段 |
| `bind() to 0.0.0.0:80 failed (10048: ... address already in use)` | 端口被占（IIS / 残留 nginx） | `netstat -ano \| findstr :80` → 按 PID 处理，或换端口 |
| `unknown directive "\xef\xbb\xbf..."` | `nginx.conf` 被存成 UTF-8 **带 BOM** | 另存为 UTF-8 无 BOM |
| `OpenEvent("Global\ngx_reload_xxx") failed (2: The system cannot find the file specified)` | nginx 没在跑，或不是在同一个 prefix 目录执行 | `tasklist` 确认；回 `C:\nginx` 再执行，或 `taskkill /f /im nginx.exe` 后 `start nginx` |
| `open() ".../logs/error.log" failed (3: The system cannot find the path specified)` | 日志目录不存在 / 路径写错 | 建目录；配置路径用正斜杠 |
| `start nginx` 后进程一闪就没了 | 启动失败（配置错 / 端口冲突） | 看 `logs\error.log`，没有就看事件查看器 |
| 改了配置不生效 | 没 reload / `-t` 没过 / 改错了文件 | `nginx -t` → `nginx -s reload` → `nginx -T` 对照 |
| 浏览器打不开但进程在 | 防火墙 / 只监听 127.0.0.1 / 端口不对 | `netstat -ano \| findstr :80` 看监听地址；`curl.exe -I http://127.0.0.1`；放行防火墙：`netsh advfirewall firewall add rule name="nginx 80" dir=in action=allow protocol=TCP localport=80`（管理员） |
| 502 Bad Gateway | 上游后端没起 / `proxy_pass` 地址端口错 | 查上游端口是否在听（第 7 节）、看 `logs\error.log` |
| 403 / 404 | `root` 路径错、`index` 文件不存在、目录权限 | 确认 `root` 用正斜杠且目录存在、文件在 |
| 只有 1 个 worker 在干活 | Windows 版限制（多个 worker 只有一个真正接连接） | 正常现象，`worker_processes 1;` 即可 |

几个容易踩的坑：

- 安装目录尽量别带中文；路径带空格时命令行里要加引号（`"C:\Program Files\nginx\nginx.exe" -t`）。
- 永远先 `cd /d C:\nginx` 再执行 `nginx -s ...`，否则 prefix 不对会找不到 pid / 配置。
- 调试时想前台跑：`nginx -g "daemon off;"`（Ctrl+C 停）。

## 12. Windows 版的已知限制（官方文档）

- 连接处理只用 `select()` / `poll()`（1.15.9 起有 poll），**高并发性能别期待**，官方把 Windows 版标为 **beta**；大流量生产还是放 Linux。
- **不支持 UDP**，所以也没有 QUIC / HTTP/3（写 `listen 443 quic` 之类会失败）。
- 相比 Linux 版缺：XSLT filter、image filter、GeoIP 模块、嵌入式 Perl。
- 可以起多个 worker，但**同一时刻只有一个 worker 真正干活的**（`worker_processes 1;` 就够）。
- 「以服务方式运行」官方列为未来可能，现状必须靠 NSSM / WinSW / 计划任务。

## 13. 三个万能排障步骤

```bat
cd /d C:\nginx
rem 进程在不在？
tasklist /fi "imagename eq nginx.exe"
rem 端口在不在听、被谁占？
netstat -ano | findstr :80
rem 日志说啥？
type logs\error.log
```

改配置的固定三连：`nginx -t` → `nginx -s reload` → `curl.exe -I http://localhost`。
