import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from '../server/index.mjs'
import { createAuth, isPublicApi, SESSION_COOKIE, DEFAULT_USER, DEFAULT_PASS } from '../server/auth.mjs'

/** 这一份用「内存单账号」模式（createAuth({ user, pass })）测登录逻辑，不依赖 PostgreSQL；真库用例在 auth-db.test.mjs */

function mkDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-auth-dist-'))
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="zh-CN"><head><title>工作台</title></head><body>工作台</body></html>')
  return dir
}

async function withAuthServer(authOpts, fn) {
  const auth = createAuth({ user: 'leopisces', pass: 'zqz170170', ...authOpts })
  const api = (req, res, next) => {
    const url = req.url || ''
    if (url.startsWith('/api/market')) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      return res.end(JSON.stringify({ ok: true, secret: '数据' }))
    }
    if (url.startsWith('/api/alerts')) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      return res.end(JSON.stringify({ ok: true, alerts: [] }))
    }
    return next()
  }
  const server = createServer({ distDir: mkDist(), api, auth })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    return await fn(base, auth)
  } finally {
    await new Promise((r) => server.close(r))
  }
}

const login = (base, username, password) =>
  fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })

function cookieOf(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]
  const hit = raw.filter(Boolean).find((c) => c.startsWith(SESSION_COOKIE + '='))
  return hit ? hit.split(';')[0] : ''
}

test('默认账号常量：leopisces / zqz170170', () => {
  assert.equal(DEFAULT_USER, 'leopisces')
  assert.equal(DEFAULT_PASS, 'zqz170170')
})

test('公开接口白名单：login / logout / session / alerts；其余 /api/* 都要登录', () => {
  for (const p of ['/api/login', '/api/logout', '/api/session', '/api/alerts']) assert.equal(isPublicApi(p), true, p)
  for (const p of ['/api/market', '/api/state', '/api/screen', '/api/recommend', '/api/stock']) assert.equal(isPublicApi(p), false, p)
})

test('未登录：数据接口 401 JSON（带 needLogin），静态页仍可打开（前端据此显示登录页）', async () => {
  await withAuthServer({}, async (base) => {
    const api = await fetch(base + '/api/market')
    assert.equal(api.status, 401)
    const body = await api.json()
    assert.equal(body.ok, false)
    assert.equal(body.needLogin, true)

    const html = await fetch(base + '/')
    assert.equal(html.status, 200)
    assert.match(await html.text(), /<title>工作台<\/title>/)
  })
})

test('公开接口不拦：/api/alerts（手机 APK 盯盘）、/api/session 未登录也能读', async () => {
  await withAuthServer({}, async (base) => {
    const alerts = await fetch(base + '/api/alerts')
    assert.equal(alerts.status, 200)
    assert.deepEqual(await alerts.json(), { ok: true, alerts: [] })
    const s = await fetch(base + '/api/session')
    assert.deepEqual(await s.json(), { ok: true, authed: false })
  })
})

test('登录成功：发 HttpOnly 会话 Cookie（30 天）→ 带 Cookie 能读数据接口', async () => {
  await withAuthServer({}, async (base) => {
    const res = await login(base, 'leopisces', 'zqz170170')
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(data.user, 'leopisces')
    assert.ok(data.exp > Date.now())
    const setCookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]).join(';')
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Lax/i)
    assert.match(setCookie, /Max-Age=2592000/)
    const cookie = cookieOf(res)
    assert.ok(cookie.startsWith('stock_sid='))

    const market = await fetch(base + '/api/market', { headers: { Cookie: cookie } })
    assert.equal(market.status, 200)
    assert.deepEqual(await market.json(), { ok: true, secret: '数据' })

    const s = await (await fetch(base + '/api/session', { headers: { Cookie: cookie } })).json()
    assert.equal(s.authed, true)
    assert.equal(s.user, 'leopisces')
  })
})

test('登录失败：400 空字段 / 401 错用户名或密码 / 连错 5 次锁 60 秒（429）', async () => {
  await withAuthServer({ maxFails: 5, lockMs: 60000 }, async (base) => {
    assert.equal((await login(base, '', '')).status, 400)

    const wrongUser = await login(base, 'someone', 'zqz170170')
    assert.equal(wrongUser.status, 401)
    assert.equal((await wrongUser.json()).error, '用户名或密码不对')
    assert.equal(cookieOf(wrongUser), '')

    const wrongPass = await login(base, 'leopisces', 'nope')
    assert.equal(wrongPass.status, 401)
    const wp = await wrongPass.json()
    assert.equal(wp.error, '密码不对')
    assert.equal(wp.remaining, 3)

    for (let i = 0; i < 3; i += 1) await login(base, 'leopisces', 'nope')
    const locked = await login(base, 'leopisces', 'zqz170170')
    assert.equal(locked.status, 429)
    assert.match((await locked.json()).error, /尝试次数过多/)
  })
})

test('退出登录：清 Cookie（Max-Age=0）', async () => {
  await withAuthServer({}, async (base) => {
    const res = await fetch(base + '/api/logout', { method: 'POST' })
    assert.equal(res.status, 200)
    const setCookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]).join(';')
    assert.match(setCookie, /stock_sid=;/)
    assert.match(setCookie, /Max-Age=0/)
  })
})

test('会话校验：伪造 / 篡改 / 过期 Cookie 一律无效', async () => {
  const auth = createAuth({ user: 'leopisces', pass: 'zqz170170' })
  const { token } = auth.issue()
  assert.ok(auth.verify(token))
  assert.equal(auth.verify(token + 'x'), null, '签名被改 → 无效')
  assert.equal(auth.verify('abc.def'), null, '乱写 → 无效')
  assert.equal(auth.verify(''), null)
  const short = createAuth({ user: 'leopisces', pass: 'zqz170170', ttlMs: 1 })
  assert.equal(short.verify(short.issue(Date.now() - 10_000).token), null, '过期 → 无效')
})

test('Bearer 令牌也能用（脚本 / APK 备用）', async () => {
  const auth = createAuth({ user: 'leopisces', pass: 'zqz170170' })
  const { token } = auth.issue()
  assert.ok(auth.sessionOf({ headers: { authorization: `Bearer ${token}` } }))
  assert.equal(auth.isAuthed({ headers: { authorization: 'Bearer 乱写' } }), false)
})

test('登录 / 退出只收 POST；其它方法 405', async () => {
  await withAuthServer({}, async (base) => {
    assert.equal((await fetch(base + '/api/login')).status, 405)
    assert.equal((await fetch(base + '/api/logout')).status, 405)
  })
})
