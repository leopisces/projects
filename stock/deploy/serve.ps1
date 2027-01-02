# stock 工作台 生产模式启动脚本（本地部署 + frp 内网穿透）
#
# 单进程 Node http 服务：托管 dist/ 静态产物 + /api/* 数据接口（server/index.mjs）。
# 默认监听 :5190（PORT 可改），frp 子域名 stock -> http://stock.yaowoo.top。
#
# 手动跑：  powershell -ExecutionPolicy Bypass -File deploy\serve.ps1
# 自启动：  见 deploy\install-autostart.ps1（登录计划任务 STOCK）
# 一键部署： deploy\deploy.ps1（拉代码 → 装依赖 → 构建 → 重启 → 健康检查）

$ErrorActionPreference = 'Stop'

# 脚本在 deploy/ 下，项目根是上一级。用脚本自身位置定位，
# 这样计划任务以任意工作目录拉起时都不会找错路径。
# 如果是从目录联接（junction，D:\Deployed\stock）进来的 → 换成真实路径：
# vite 构建会拿真实路径和 cwd 算相对路径，junction 路径下 npm run build 会直接报错。
$root = Split-Path -Parent $PSScriptRoot
$rootItem = Get-Item -LiteralPath $root -ErrorAction SilentlyContinue
if ($rootItem -and $rootItem.Target) {
    $realRoot = @($rootItem.Target)[0]
    if ($realRoot) { $root = $realRoot }
}
Set-Location -LiteralPath $root

$env:NODE_ENV = 'production'
if (-not $env:PORT) { $env:PORT = '5190' }

# 隐藏窗口启动时 console 输出直接消失，失败等于无迹可查。
# 全程转录到 logs\serve.log，超过 2MB 滚一份 .1（*.log 已被 .gitignore 忽略）。
$logDir = Join-Path $root 'logs'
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
    Write-Host "[stock] 日志转录未启用（$($_.Exception.Message)），继续" -ForegroundColor Yellow
}

# dist/ 不存在时 server/index.mjs 会直接退出（页面打不开）——先在这里构建。
if (-not (Test-Path -LiteralPath (Join-Path $root 'dist\index.html'))) {
    Write-Host '[stock] dist/ 缺失，先执行 npm run build ...' -ForegroundColor Yellow
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "构建失败（exit $LASTEXITCODE）" }
}

Write-Host "[stock] 启动中 -> http://localhost:$($env:PORT)" -ForegroundColor Cyan
try {
    node server/index.mjs
} finally {
    if ($transcribing) { try { Stop-Transcript | Out-Null } catch { } }
}
