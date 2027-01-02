import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 部署文件与部署记录都在 stock/deploy/（用户 2027-01-02：「部署文件记录下放本项目的 deploy 文件夹」）。
// 测试守着：这些文件在正确的位置 + 关键参数没被改回去（端口 / 入口 / 计划任务拉起 serve.ps1 / 记录带 commit）。

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(projectRoot, rel), 'utf8')

test('deploy/ 目录：部署文件齐全，旧的 scripts/ 不再存在', () => {
  for (const f of ['deploy/deploy.ps1', 'deploy/serve.ps1', 'deploy/install-autostart.ps1', 'deploy/DEPLOYMENTS.md', 'deploy/README.md']) {
    assert.ok(fs.existsSync(path.join(projectRoot, f)), `缺少 ${f}`)
  }
  assert.equal(fs.existsSync(path.join(projectRoot, 'scripts')), false, '部署文件已统一到 deploy/，不该再有 scripts/')
})

test('deploy/serve.ps1：默认 5190、缺 dist 先 build、入口 server/index.mjs；日志转录 logs\\serve.log', () => {
  const s = read('deploy/serve.ps1')
  assert.match(s, /PORT\s*=\s*'5190'/)
  assert.match(s, /if \(-not \(Test-Path -LiteralPath \(Join-Path \$root 'dist\\index\.html'\)\)\)/)
  assert.match(s, /npm run build/)
  assert.match(s, /node server\/index\.mjs/)
  assert.match(s, /logs\\serve\.log/)
})

test('deploy/install-autostart.ps1：计划任务拉起同目录的 deploy\\serve.ps1（用 $PSScriptRoot，不写死路径）', () => {
  const s = read('deploy/install-autostart.ps1')
  assert.match(s, /\$serve = Join-Path \$PSScriptRoot 'serve\.ps1'/)
  assert.match(s, /\$root\s*=\s*Split-Path -Parent \$PSScriptRoot/)
  assert.match(s, /TaskName = 'STOCK'/)
  assert.match(s, /New-ScheduledTaskTrigger -AtLogOn/)
})

test('deploy/deploy.ps1：一键部署流程（pull → install → build → 停旧进程 → 起计划任务 → 健康检查 → 写记录）', () => {
  const s = read('deploy/deploy.ps1')
  for (const step of [
    /git pull --ff-only/,
    /npm install/,
    /npm run build/,
    /Get-NetTCPConnection -LocalPort \$Port/,
    /Start-ScheduledTask -TaskName \$TaskName/,
    /\/api\/state/,
    /DEPLOYMENTS\.md/,
  ]) {
    assert.match(s, step)
  }
  // 换端口/跳过步骤的开关都在
  assert.match(s, /\[switch\]\$SkipPull/)
  assert.match(s, /\[switch\]\$SkipInstall/)
  assert.match(s, /\[int\]\$Port = 5190/)
})

test('deploy/DEPLOYMENTS.md：有部署记录表头，且至少一条带 commit 的记录', () => {
  const md = read('deploy/DEPLOYMENTS.md')
  assert.match(md, /\| 时间 \| commit \| 分支 \| 端口 \| 构建 \| 健康检查 \| 操作人 \|/)
  const rows = md.split(/\r?\n/).filter((l) => /^\|\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}\s*\|/.test(l))
  assert.ok(rows.length >= 1, '至少要有一条部署记录（时间 + commit）')
  assert.match(rows[0], /\|\s*[0-9a-f]{7,40}\s*\|/)
})

test('端口分工：dev 5191（不和常驻生产服务 5190 撞端口），preview/生产 5190', () => {
  const cfg = read('vite.config.js')
  assert.match(cfg, /server:\s*\{\s*host:\s*true,\s*port:\s*5191\s*\}/)
  assert.match(cfg, /preview:\s*\{\s*host:\s*true,\s*port:\s*5190\s*\}/)
  const idx = read('server/index.mjs')
  assert.match(idx, /DEFAULT_PORT = 5190/)
})
