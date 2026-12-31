// 部署守卫：本地 NSSM 服务 + frp 子域名 blog 的脚本/文档不能被改坏
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('scripts/serve.ps1：默认 5180、缺 dist 先 build、入口 server/index.mjs', () => {
  const s = read('scripts/serve.ps1')
  assert.match(s, /PORT = '5180'/)
  assert.match(s, /dist\\index\.html/)
  assert.match(s, /npm run build/)
  assert.match(s, /node server\/index\.mjs/)
  assert.match(s, /data\\logs\\serve\.log/)
})

test('scripts/install-service.ps1：NSSM 服务 blog 开机自启 + 环境变量 + 清理旧计划任务', () => {
  const s = read('scripts/install-service.ps1')
  assert.match(s, /ServiceName = 'blog'/)
  assert.match(s, /\[int\]\$Port = 5180/)
  assert.match(s, /NssmPath = 'D:\\nssm\.exe'/)
  assert.match(s, /\$NodePath = 'C:\\Program Files\\nodejs\\node\.exe'/)
  assert.match(s, /Invoke-Nssm install \$ServiceName \$NodePath 'server\\index\.mjs'/)
  assert.match(s, /AppDirectory \$root/)
  assert.match(s, /"NODE_ENV=production"/)
  assert.match(s, /"PORT=\$Port"/)
  assert.match(s, /AppExit Default Restart/)
  assert.match(s, /Start SERVICE_AUTO_START/)
  assert.match(s, /ObjectName LocalSystem/)
  assert.match(s, /Remove.*BLOG|TaskName 'BLOG'/)
  assert.match(s, /管理员权限/)
})

test('scripts/install-autostart.ps1：登录时计划任务 BLOG 兜底', () => {
  const s = read('scripts/install-autostart.ps1')
  assert.match(s, /TaskName = 'BLOG'/)
  assert.match(s, /install-service\.ps1|serve\.ps1/)
  assert.match(s, /AtLogOn/)
})

test('README / AGENTS / 部署笔记：均写清服务、frp 子域名 blog 与公网地址', () => {
  const readme = read('README.md')
  assert.match(readme, /install-service\.ps1/)
  assert.match(readme, /subdomain = "blog"/)
  assert.match(readme, /blog\.yaowoo\.top/)

  const agents = read('AGENTS.md')
  assert.match(agents, /install-service\.ps1/)
  assert.match(agents, /blog\.yaowoo\.top/)

  const note = read('notes/Server/部署/blog 本地部署与 frp 内网穿透.md')
  assert.match(note, /^---\r?\n[\s\S]*title: blog 本地部署与 frp 内网穿透/)
  for (const key of ['npm run build', 'install-service.ps1', 'nssm', 'SERVICE_AUTO_START', 'subdomain = "blog"', 'blog.yaowoo.top', 'frpc.exe reload', '5180', '排障']) {
    assert.ok(note.includes(key), `部署笔记缺少关键步骤：${key}`)
  }
})
