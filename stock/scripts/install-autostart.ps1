# 把 stock 工作台注册为「登录后自动启动」的计划任务（无需管理员权限）。
#
# 与 OMPCB / BLOG 同一套做法：计划任务以当前用户身份拉起 scripts\serve.ps1，
# 隐藏窗口后台跑 node server/index.mjs（生产模式，默认 :5190）。
# 装机上已有 frp 服务（NSSM，开机自启），frpc.toml 里子域名 stock -> http://stock.yaowoo.top。
#
# 安装：  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# 卸载：  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Uninstall
#
# 注意：项目目录搬过家之后必须重新跑本脚本（计划任务里存的是绝对路径）。

param(
    [switch]$Uninstall,
    [string]$TaskName = 'STOCK'
)

$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$serve = Join-Path $PSScriptRoot 'serve.ps1'

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "[stock] 已移除计划任务 '$TaskName'" -ForegroundColor Yellow
    } else {
        Write-Host "[stock] 计划任务 '$TaskName' 不存在，无需移除"
    }
    return
}

if (-not (Test-Path -LiteralPath $serve)) { throw "找不到 $serve" }

# -WindowStyle Hidden 让 node 在后台跑，不弹黑框
$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$serve`"" `
    -WorkingDirectory $root

$triggers = @(New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -DontStopOnIdleEnd `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $triggers `
    -Settings $settings `
    -Description 'stock 工作台 - Node 生产服务 (localhost:5190)' | Out-Null

$saved = Get-ScheduledTask -TaskName $TaskName
Write-Host "[stock] 已注册计划任务 '$TaskName'（登录时自动启动）" -ForegroundColor Green
Write-Host "[stock] 执行动作： $($saved.Actions.Execute) $($saved.Actions.Arguments)"
Write-Host "[stock] 工作目录： $($saved.Actions.WorkingDirectory)"
Write-Host "[stock] 立即启动： Start-ScheduledTask -TaskName $TaskName"
Write-Host "[stock] 查看状态： Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo"
Write-Host "[stock] 停止服务： Stop-ScheduledTask -TaskName $TaskName"
Write-Host "[stock] 运行日志： $(Join-Path $root 'logs\serve.log')"
