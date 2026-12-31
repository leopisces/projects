# blog 生产模式启动脚本（本地部署 + frp 内网穿透）
#
# 单进程 Node http 服务：托管 dist/ 静态文件 + 实时读取 notes/ 的 API（/api/site、/api/events、/api/asset、/api/ai/*）。
# 默认监听 127.0.0.1:5180（PORT 可改），frp 子域名 blog -> http://blog.yaowoo.top。
#
# 手动跑：  powershell -ExecutionPolicy Bypass -File scripts\serve.ps1
# 自启动：  见 scripts\install-autostart.ps1

$ErrorActionPreference = 'Stop'

# 脚本在 scripts/ 下，项目根是上一级。用脚本自身位置定位，
# 这样计划任务以任意工作目录拉起时都不会找错路径。
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$env:NODE_ENV = 'production'
if (-not $env:PORT) { $env:PORT = '5180' }

# 隐藏窗口启动时 console 输出直接消失，失败等于无迹可查。
# 全程转录到 data\logs\serve.log，超过 2MB 滚一份 .1（*.log 已被 .gitignore 忽略）。
$logDir = Join-Path $root 'data\logs'
$logFile = Join-Path $logDir 'serve.log'
$transcribing = $false
try {
    if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    if ((Test-Path -LiteralPath $logFile) -and ((Get-Item -LiteralPath $logFile).Length -gt 2MB)) {
        Move-Item -LiteralPath $logFile -Destination "$logFile.1" -Force
    }
    Start-Transcript -Path $logFile -Append | Out-Null
    $transcribing = $true
} catch {
    Write-Host "[blog] 日志转录未启用（$($_.Exception.Message)），继续" -ForegroundColor Yellow
}

# dist/ 不存在时 server/index.mjs 会直接退出（页面打不开）——先在这里构建。
if (-not (Test-Path -LiteralPath (Join-Path $root 'dist\index.html'))) {
    Write-Host '[blog] dist/ 缺失，先执行 npm run build ...' -ForegroundColor Yellow
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "构建失败（exit $LASTEXITCODE）" }
}

Write-Host "[blog] 内容目录（实时读取）: $(Join-Path $root 'notes')" -ForegroundColor Gray
Write-Host "[blog] 启动中 -> http://localhost:$($env:PORT)" -ForegroundColor Cyan
try {
    node server/index.mjs
} finally {
    if ($transcribing) { try { Stop-Transcript | Out-Null } catch { } }
}
