import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHandler, createServer, isMainModule } from '../server/index.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function mkDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-dist-'))
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="zh-CN"><head><title>工作台</title></head><body>工作台</body></html>')
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("stock")')
  fs.writeFileSync(path.join(dir, 'assets', 'app.css'), 'body{margin:0}')
  return dir
}

const passthrough = (req, res, next) => next()

// 起一个只监听回环临时端口的测试服务；api 中间件默认什么都不干（直接 next() 落到静态托管）
async function withServer(opts, fn) {
  // 这些用例只测静态托管 / api 中间件顺序：auth: null 关掉登录鉴权（登录鉴权在 tests/auth.test.mjs / auth-db.test.mjs 里测）
  const server = createServer({ distDir: mkDist(), api: passthrough, auth: null, ...opts })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    return await fn(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('生产入口：/ 返回 dist/index.html，标题是「工作台」', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(base + '/')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/html/)
    assert.equal(res.headers.get('cache-control'), 'no-cache')
    assert.match(await res.text(), /<title>工作台<\/title>/)
  })
})

test('生产入口：assets 静态文件带长期缓存头，未知路径回落 index.html（单页兜底）', async () => {
  await withServer({}, async (base) => {
    const js = await fetch(base + '/assets/app.js')
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type'), /text\/javascript/)
    assert.match(js.headers.get('cache-control'), /immutable/)
    assert.equal(await js.text(), 'console.log("stock")')

    const css = await fetch(base + '/assets/app.css')
    assert.match(css.headers.get('content-type'), /text\/css/)

    const fallback = await fetch(base + '/some/spa/path')
    assert.equal(fallback.status, 200)
    assert.match(await fallback.text(), /<title>工作台<\/title>/)
  })
})

test('生产入口：目录穿越拿不到 dist/ 之外的文件', async () => {
  await withServer({}, async (base) => {
    for (const p of ['/%2e%2e/package.json', '/../package.json', '/..%2fpackage.json', '/assets/../../package.json']) {
      const res = await fetch(base + p)
      assert.equal(res.status, 200, p)
      const body = await res.text()
      assert.ok(!body.includes('"name": "stock"'), `不能读到 package.json：${p}`)
      assert.match(body, /<title>工作台<\/title>/, p)
    }
  })
})

test('生产入口：/api/* 先交给 api 中间件，静态文件不抢', async () => {
  const api = (req, res, next) => {
    if ((req.url || '').startsWith('/api/market')) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: true, indices: [] }))
      return
    }
    return next()
  }
  await withServer({ api }, async (base) => {
    const apiRes = await fetch(base + '/api/market')
    assert.equal(apiRes.status, 200)
    assert.deepEqual(await apiRes.json(), { ok: true, indices: [] })

    const page = await fetch(base + '/')
    assert.match(await page.text(), /<title>工作台<\/title>/)
  })
})

test('生产入口：未知 /api/* 返回 404 JSON，不掉回 index.html', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(base + '/api/not-exist')
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type'), /application\/json/)
    const body = await res.json()
    assert.equal(body.ok, false)
    assert.match(body.error, /未知接口/)
  })
})

test('生产入口：HEAD / 返回 200 且无响应体', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(base + '/', { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(await res.text(), '')
  })
})

test('生产入口：dist 缺 index.html 时静态请求返回 500 JSON，不崩进程', async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-empty-'))
  await withServer({ distDir: emptyDir }, async (base) => {
    const res = await fetch(base + '/')
    assert.equal(res.status, 500)
    assert.equal((await res.json()).ok, false)
  })
})

test('createHandler：非 /api/* 请求会先经过 api 中间件，next() 后落到静态托管', async () => {
  let called = 0
  const handler = createHandler({
    distDir: mkDist(),
    api: (req, res, next) => {
      called++
      return next()
    },
  })
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const res = await fetch(base + '/assets/app.js')
    assert.equal(await res.text(), 'console.log("stock")')
    assert.equal(called, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

// 部署目录 D:\Deployed\stock 是指向 D:\Codes\projects\stock 的目录联接（junction）：
// node 会把 import.meta.url 解析成真实路径，argv[1] 还是联接路径 → 入口判定必须两边取 realpath
function mkJunction() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-link-'))
  const linkPath = path.join(tmp, 'stock-link')
  fs.symlinkSync(projectRoot, linkPath, 'junction')
  return linkPath
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

test('isMainModule：真实路径、目录联接路径、大小写不同都能认成入口；空/无关路径不算', () => {
  const selfUrl = pathToFileURL(path.join(projectRoot, 'server', 'index.mjs')).href
  assert.equal(isMainModule(path.join(projectRoot, 'server', 'index.mjs'), selfUrl), true)
  assert.equal(isMainModule(undefined, selfUrl), false)
  assert.equal(isMainModule(path.join(projectRoot, 'server', 'api.mjs'), selfUrl), false)
  const link = mkJunction()
  assert.equal(isMainModule(path.join(link, 'server', 'index.mjs'), selfUrl), true, '联接路径应与真实路径等价')
  assert.equal(isMainModule(path.join(projectRoot, 'server', 'index.mjs').toUpperCase(), selfUrl), process.platform === 'win32')
})

test('生产入口：从目录联接路径启动（部署目录 D:\\Deployed\\<name>）也能正常监听并响应', async () => {
  const link = mkJunction()
  const distDir = mkDist()
  const port = await freePort()
  const child = spawn(process.execPath, [path.join(link, 'server', 'index.mjs')], {
    cwd: link,
    env: { ...process.env, PORT: String(port), STOCK_DIST_DIR: distDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => { out += String(d) })
  child.stderr.on('data', (d) => { err += String(d) })
  try {
    const base = `http://127.0.0.1:${port}`
    let ok = false
    for (let i = 0; i < 60 && !ok; i++) {
      if (child.exitCode !== null) break
      try {
        const res = await fetch(base + '/')
        if (res.status === 200) ok = true
      } catch { /* 还没起来 */ }
      if (!ok) await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(child.exitCode, null, `入口应该持续运行，不该退出（stdout=${out} stderr=${err}）`)
    assert.match(out, /工作台已启动/, `stdout=${out} stderr=${err}`)
    assert.equal(ok, true, '联接路径启动后应能访问首页')
    const res = await fetch(base + '/')
    assert.match(await res.text(), /<title>工作台<\/title>/)
  } finally {
    if (child.exitCode === null) child.kill()
    await new Promise((r) => child.once('exit', r))
  }
})
