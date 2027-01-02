# stock 工作台 本地一键部署脚本（拉最新代码 → 装依赖 → 构建 → 重启常驻服务 → 健康检查）
#
# 前置：
#   - 本地部署目录 D:\Deployed\stock 是指向 D:\Codes\projects\stock 的目录联接（junction）
#   - 计划任务 STOCK 已注册： powershell -ExecutionPolicy Bypass -File deploy\install-autostart.ps1
#   - 账本用的本机 PostgreSQL（库 stock）在跑；连接参数在 stock\.env（gitignored，模板 .env.example）
#
# 用法：
#   cd D:\Deployed\stock
#   powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1                # 全流程
#   powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -SkipPull      # 不拉代码（本地改完先上）
#   powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -SkipInstall   # 依赖没变，跳过 npm install
#   powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -Port 5199     # 换端口（默认 5190）
#
# 每成功部署一次，脚本会往 deploy\DEPLOYMENTS.md 追加一行记录（时间 / commit / 构建 / 健康检查）。

param(
    [switch]$SkipPull,
    [switch]$SkipInstall,
    [switch]$SkipRecord,
    [int]$Port = 5190,
    [string]$TaskName = 'STOCK',
    [int]$HealthTimeoutSec = 30
)

$ErrorActionPreference = 'Stop'

# 脚本在 deploy/ 下，项目根是上一级；若从目录联接（junction，D:\Deployed\stock）进来 → 用真实路径
# （vite 构建会拿真实路径和 cwd 算相对路径，junction 路径下 npm run build 会报 "must be strings that are neither absolute nor relative paths"）
$root = Split-Path -Parent $PSScriptRoot
$rootItem = Get-Item -LiteralPath $root -ErrorAction SilentlyContinue
if ($rootItem -and $rootItem.Target) {
    $realRoot = @($rootItem.Target)[0]
    if ($realRoot) { $root = $realRoot }
}
Set-Location -LiteralPath $root
Write-Host "[stock] 项目根（真实路径）：$root" -ForegroundColor DarkGray

function Write-Step([string]$text) { Write-Host "`n[stock] $text" -ForegroundColor Cyan }

# ---------- 1) 拉最新代码 ----------
if (-not $SkipPull) {
    Write-Step '1/6 拉最新代码（git pull --ff-only）'
    git pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw "git pull 失败（exit $LASTEXITCODE），先在 $root 里手动处理" }
} else {
    Write-Step '1/6 跳过 git pull（-SkipPull）'
}
$commit = (git rev-parse --short HEAD 2>$null)
$branch = (git rev-parse --abbrev-ref HEAD 2>$null)
Write-Host "[stock] 当前版本：$branch @ $commit"

# ---------- 2) 装依赖 ----------
if (-not $SkipInstall) {
    Write-Step '2/6 安装依赖（npm install）'
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install 失败（exit $LASTEXITCODE）" }
} else {
    Write-Step '2/6 跳过 npm install（-SkipInstall）'
}

# ---------- 3) 构建 ----------
Write-Step '3/6 构建（npm run build → dist/）'
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build 失败（exit $LASTEXITCODE）" }
if (-not (Test-Path -LiteralPath (Join-Path $root 'dist\index.html'))) { throw '构建后没有 dist\index.html' }

# ---------- 4) 停掉跑在这个端口上的旧进程 ----------
Write-Step "4/6 停旧服务（端口 $Port）"
$old = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($procId in $old) {
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($p) {
        Write-Host "[stock] 结束旧进程 PID $procId（$($p.ProcessName)）" -ForegroundColor Yellow
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    }
}
if ($old.Count -gt 0) { Start-Sleep -Seconds 1 }

# ---------- 5) 启动服务（计划任务 STOCK → deploy\serve.ps1） ----------
Write-Step "5/6 启动服务（计划任务 $TaskName）"
if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    throw "计划任务 $TaskName 不存在：先跑 powershell -ExecutionPolicy Bypass -File deploy\install-autostart.ps1"
}
Start-ScheduledTask -TaskName $TaskName

# ---------- 6) 健康检查 ----------
Write-Step "6/6 健康检查（http://127.0.0.1:$Port）"
$base = "http://127.0.0.1:$Port"
$deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
$pageOk = $false
$stateText = ''
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 700
    try {
        $r = Invoke-WebRequest -Uri "$base/" -UseBasicParsing -TimeoutSec 5
        if ($r.StatusCode -eq 200) {
            $s = Invoke-WebRequest -Uri "$base/api/state" -UseBasicParsing -TimeoutSec 8
            $stateText = [string]$s.Content
            if (-not $stateText) {
                try { $stateText = [System.Text.Encoding]::UTF8.GetString($s.RawContentStream.ToArray()) } catch { $stateText = '' }
            }
            $pageOk = $true
            break
        }
    } catch {
        # 服务还没起来，继续等
    }
}
if (-not $pageOk) { throw "健康检查失败：$HealthTimeoutSec 秒内 $base/ 没起来（看 logs\serve.log）" }

$pgOk = $false
try { $pgOk = ($stateText | ConvertFrom-Json).available -eq $true } catch { $pgOk = $false }
Write-Host "[stock] 页面 200；/api/state：$stateText" -ForegroundColor Green
if (-not $pgOk) {
    Write-Host '[stock] 注意：/api/state 不是 available=true —— 本机 PostgreSQL（库 stock）或 .env 没配好，前端会降级只存 localStorage' -ForegroundColor Yellow
}

# ---------- 部署记录 ----------
if (-not $SkipRecord) {
    $rec = Join-Path $PSScriptRoot 'DEPLOYMENTS.md'
    if (-not (Test-Path -LiteralPath $rec)) {
        @('# stock 部署记录', '', '| 时间 | commit | 分支 | 端口 | 构建 | 健康检查 | 操作人 |', '|---|---|---|---|---|---|---|') | Set-Content -LiteralPath $rec -Encoding UTF8
    }
    $row = '| {0} | {1} | {2} | {3} | npm run build 成功 | 页面 200，/api/state available={4} | {5} |' -f (Get-Date -Format 'yyyy-MM-dd HH:mm'), $commit, $branch, $Port, $pgOk.ToString().ToLower(), $env:USERNAME
    Add-Content -LiteralPath $rec -Value $row -Encoding UTF8
    Write-Host "[stock] 部署记录已追加：$rec" -ForegroundColor Green
}

Write-Host "`n[stock] 部署完成：$branch @ $commit → $base" -ForegroundColor Green
