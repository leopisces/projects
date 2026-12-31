# 把 blog 注册为自动启动的计划任务（与 OMPCB 同一套模式）。
#
# 两种启动时机，按权限区分：
#   默认（无需管理员）  -AtLogOn   ：当前用户登录后自动启动
#   -AtStartup（需管理员）：开机即启动（不登录也跑），同时保留登录启动
#
# 安装：  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# 开机启动（管理员 PowerShell）：
#         powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -AtStartup
# 卸载：  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Uninstall
#
# 注意：项目目录搬过家之后必须重新跑本脚本（计划任务里存的是绝对路径）。

param(
    [switch]$Uninstall,
    [switch]$AtStartup,
    [string]$TaskName = 'BLOG'
)

$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$serve = Join-Path $PSScriptRoot 'serve.ps1'

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "[blog] 已移除计划任务 '$TaskName'" -ForegroundColor Yellow
    } else {
        Write-Host "[blog] 计划任务 '$TaskName' 不存在，无需移除"
    }
    return
}

if (-not (Test-Path -LiteralPath $serve)) { throw "找不到 $serve" }

# -WindowStyle Hidden 让 node 在后台跑，不弹黑框
$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$serve`"" `
    -WorkingDirectory $root

$triggers = @()

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -DontStopOnIdleEnd `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

if ($AtStartup) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) {
        throw '注册「开机启动」需要管理员权限：请用管理员 PowerShell 重跑本脚本，或去掉 -AtStartup 只做「登录时启动」。'
    }

    $boot = New-ScheduledTaskTrigger -AtStartup
    try { $boot.Delay = 'PT20S' } catch { }
    $triggers += $boot
    $triggers += New-ScheduledTaskTrigger -AtLogOn
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
} else {
    $triggers += New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $principal = $null
}

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

$registerArgs = @{
    TaskName    = $TaskName
    Action      = $action
    Trigger     = $triggers
    Settings    = $settings
    Description = 'blog 个人知识库 - Node 生产服务 (localhost:5180)'
}
if ($principal) { $registerArgs['Principal'] = $principal }

Register-ScheduledTask @registerArgs | Out-Null

$saved = Get-ScheduledTask -TaskName $TaskName
$mode = if ($AtStartup) { '开机即启动（SYSTEM，无需登录）+ 登录时启动' } else { '登录时自动启动' }
Write-Host "[blog] 已注册计划任务 '$TaskName'（$mode）" -ForegroundColor Green
Write-Host "[blog] 执行动作： $($saved.Actions.Execute) $($saved.Actions.Arguments)"
Write-Host "[blog] 工作目录： $($saved.Actions.WorkingDirectory)"
Write-Host "[blog] 立即启动： Start-ScheduledTask -TaskName $TaskName"
Write-Host "[blog] 查看状态： Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo"
Write-Host "[blog] 停止服务： Stop-ScheduledTask -TaskName $TaskName"
Write-Host "[blog] 运行日志： $(Join-Path $root 'data\logs\serve.log')"
