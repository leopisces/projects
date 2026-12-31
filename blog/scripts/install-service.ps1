# 把 blog 注册为 Windows 服务（NSSM），开机自动启动（不登录也跑）。
#
# 与宿主机上的 frp 服务同一套做法：NSSM 包一层，LocalSystem 运行 node server/index.mjs。
# 需要管理员权限（注册服务 / 写系统服务表）：
#   powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1
# 卸载：
#   powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1 -Uninstall
#
# 端口默认 5180；frp 侧子域名 blog -> http://blog.yaowoo.top（frpc.toml）。
# 如果机器没有管理员权限，可退回 scripts\install-autostart.ps1（登录时启动的计划任务）。

param(
    [switch]$Uninstall,
    [string]$ServiceName = 'blog',
    [int]$Port = 5180,
    [string]$NssmPath = 'D:\nssm.exe',
    [string]$NodePath = 'C:\Program Files\nodejs\node.exe'
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$distIndex = Join-Path $root 'dist\index.html'
$entry = Join-Path $root 'server\index.mjs'
$logDir = Join-Path $root 'data\logs'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    throw '需要管理员权限：请用管理员 PowerShell 运行本脚本（或让用户确认 UAC 提权）。'
}

if (-not (Test-Path -LiteralPath $NssmPath)) {
    $cmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "找不到 nssm（默认 $NssmPath）；请装 NSSM 或用 -NssmPath 指定" }
    $NssmPath = $cmd.Source
}

function Invoke-Nssm {
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments)
    & $NssmPath @Arguments
    if ($LASTEXITCODE -ne 0) { throw "nssm $($Arguments -join ' ') 失败（exit $LASTEXITCODE）" }
}

if ($Uninstall) {
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc) {
        try { & $NssmPath stop $ServiceName | Out-Null } catch { }
        Invoke-Nssm remove $ServiceName confirm
        Write-Host "[blog] 已移除服务 '$ServiceName'" -ForegroundColor Yellow
    } else {
        Write-Host "[blog] 服务 '$ServiceName' 不存在，无需移除"
    }
    return
}

if (-not (Test-Path -LiteralPath $entry)) { throw "找不到入口 $entry" }
if (-not (Test-Path -LiteralPath $NodePath)) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw '找不到 node.exe' }
    $NodePath = $cmd.Source
}

# 服务运行的是编译产物 dist/，没有就先构建（用系统 node 同目录的 npm.cmd）。
if (-not (Test-Path -LiteralPath $distIndex)) {
    $npm = Join-Path (Split-Path -Parent $NodePath) 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npm)) { throw "dist/ 缺失且找不到 npm.cmd（$npm），请先手动 npm run build" }
    Write-Host '[blog] dist/ 缺失，先执行 npm run build ...' -ForegroundColor Yellow
    Push-Location -LiteralPath $root
    try {
        & $npm run build
        if ($LASTEXITCODE -ne 0) { throw "构建失败（exit $LASTEXITCODE）" }
    } finally { Pop-Location }
}

if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

# 旧的登录时计划任务（install-autostart.ps1）会同时占 5180，装服务时一并停掉并移除。
$task = Get-ScheduledTask -TaskName 'BLOG' -ErrorAction SilentlyContinue
if ($task) {
    try { Stop-ScheduledTask -TaskName 'BLOG' -ErrorAction SilentlyContinue } catch { }
    Start-Sleep -Milliseconds 800
    try { Unregister-ScheduledTask -TaskName 'BLOG' -Confirm:$false } catch { }
    Write-Host "[blog] 已停止并移除旧计划任务 'BLOG'" -ForegroundColor Yellow
}

# 兼容重装：先移除同名旧服务
if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    try { & $NssmPath stop $ServiceName | Out-Null } catch { }
    Invoke-Nssm remove $ServiceName confirm
}

# 清掉仍占用端口的旧 node（例如刚被停掉计划任务的残留进程）
$listeners = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
foreach ($c in $listeners) {
    $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') {
        Stop-Process -Id $p.Id -Force
        Start-Sleep -Milliseconds 500
    }
}

Invoke-Nssm install $ServiceName $NodePath 'server\index.mjs'
Invoke-Nssm set $ServiceName AppDirectory $root
Invoke-Nssm set $ServiceName DisplayName 'blog 个人知识库'
Invoke-Nssm set $ServiceName Description "blog 个人知识库 - Node 生产服务 (localhost:$Port)"
Invoke-Nssm set $ServiceName AppEnvironmentExtra "NODE_ENV=production" "PORT=$Port"
Invoke-Nssm set $ServiceName AppStdout (Join-Path $logDir 'service.log')
Invoke-Nssm set $ServiceName AppStderr (Join-Path $logDir 'service.err.log')
Invoke-Nssm set $ServiceName AppRotateFiles 1
Invoke-Nssm set $ServiceName AppRotateBytes 2097152
Invoke-Nssm set $ServiceName AppExit Default Restart
Invoke-Nssm set $ServiceName AppRestartDelay 5000
Invoke-Nssm set $ServiceName Start SERVICE_AUTO_START
Invoke-Nssm set $ServiceName ObjectName LocalSystem

Start-Service -Name $ServiceName
Start-Sleep -Seconds 2
$svc = Get-Service -Name $ServiceName
Write-Host "[blog] 服务 '$ServiceName' 状态：$($svc.Status) / 启动类型：$($svc.StartType)" -ForegroundColor Green
Write-Host "[blog] 入口：$NodePath server\index.mjs（工作目录 $root）"
Write-Host "[blog] 日志：$(Join-Path $logDir 'service.log')"
