import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../server/index.mjs'
import { createAuth, hashPassword, verifyPassword, PASSWORD_SCHEME, SESSION_COOKIE } from '../server/auth.mjs'
import { createPgUserStore, pgConfig, loadEnvFile } from '../server/pg.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/* 真库（本机 PostgreSQL，stock 库）用例：连不上就自动跳过；用 selftest- 前缀的账号，跑完删掉，不碰真账号 */
function makeStore() {
  loadEnvFile()
  let cfg
  try {
    cfg = pgConfig()
  } catch {
    cfg = null
  }
  const store = createPgUserStore({ config: cfg || undefined })
  return store
}

async function canConnect(store) {
  try {
    await store.init()
    await store.count()
    return true
  } catch {
    return false
  }
}

function mkDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-authdb-dist-'))
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="zh-CN"><head><title>工作台</title></head><body>工作台</body></html>')
  return dir
}

function post(base, url, body, headers = {}) {
  return fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function cookieOf(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]
  const hit = raw.filter(Boolean).find((c) => c.startsWith(SESSION_COOKIE + '='))
  return hit ? hit.split(';')[0] : ''
}

test('口令散列：scrypt 格式，不存明文，同口令两次盐不同、都能验过', () => {
  const a = hashPassword('zqz170170')
  const b = hashPassword('zqz170170')
  assert.match(a, new RegExp('^' + PASSWORD_SCHEME + '\\$[0-9a-f]{32}\\$[0-9a-f]{64}$'))
  assert.notEqual(a, b, '每次都要新盐')
  assert.equal(a.includes('zqz170170'), false, '不能含明文')
  assert.equal(verifyPassword('zqz170170', a), true)
  assert.equal(verifyPassword('zqz170170', b), true)
  assert.equal(verifyPassword('错密码', a), false)
  assert.equal(verifyPassword('', a), false)
  assert.equal(verifyPassword('zqz170170', '乱写'), false)
  assert.equal(verifyPassword('zqz170170', ''), false)
})

test('users / auth_meta 建表 + 账号读写（真库，连不上自动跳过）', async (t) => {
  const store = makeStore()
  if (!(await canConnect(store))) {
    await store.close()
    t.skip('本机 PostgreSQL 连不上，跳过真库用例')
    return
  }
  const uname = 'selftest-user-' + Date.now()
  try {
    // 建表成功：能数出行数
    const before = await store.count()
    assert.ok(before >= 0)

    // 没有就建，再调一次不重复建、也不改密码
    const first = await store.ensureUser({ username: uname, passwordHash: hashPassword('pw-one'), displayName: '自测账号', note: 'auth-db.test' })
    assert.equal(first.created, true)
    assert.equal(first.user.username, uname)
    assert.equal(first.user.displayName, '自测账号')

    const again = await store.ensureUser({ username: uname, passwordHash: hashPassword('pw-two') })
    assert.equal(again.created, false, '已存在不重复建')
    assert.equal(verifyPassword('pw-one', again.user.passwordHash), true, '播种逻辑不许覆盖已有口令')

    // 查出来带完整字段
    const row = await store.findByUsername(uname)
    assert.equal(row.username, uname)
    assert.match(row.passwordHash, /^scrypt\$/)
    assert.equal(row.loginCount, 0)

    // 改密码
    assert.equal(await store.setPassword(uname, hashPassword('pw-three')), true)
    const after = await store.findByUsername(uname)
    assert.equal(verifyPassword('pw-three', after.passwordHash), true)
    assert.equal(verifyPassword('pw-one', after.passwordHash), false)

    // 记录登录
    await store.touchLogin(uname)
    const logged = await store.findByUsername(uname)
    assert.equal(logged.loginCount, 1)
    assert.ok(logged.lastLoginAt > 0)

    // 列表不带 hash
    const listed = await store.list()
    const mine = listed.find((x) => x.username === uname)
    assert.ok(mine)
    assert.equal(mine.passwordHash, undefined)

    // meta 读写（会话密钥）
    await store.setMeta('selftest_key', 'abc')
    assert.equal(await store.getMeta('selftest_key'), 'abc')
    await store.setMeta('selftest_key', 'def')
    assert.equal(await store.getMeta('selftest_key'), 'def')
  } finally {
    try {
      await store.pool.query('DELETE FROM users WHERE username = $1', [uname])
      await store.pool.query("DELETE FROM auth_meta WHERE key = 'selftest_key'")
    } catch {
      /* 清理失败不影响用例结论 */
    }
    await store.close()
  }
})

test('登录走库：库里账号能登进（拿 HttpOnly Cookie），错密码 401，登录计数 +1（真库，连不上跳过）', async (t) => {
  const store = makeStore()
  if (!(await canConnect(store))) {
    await store.close()
    t.skip('本机 PostgreSQL 连不上，跳过真库用例')
    return
  }
  const uname = 'selftest-login-' + Date.now()
  await store.ensureUser({ username: uname, passwordHash: hashPassword('pass-123'), displayName: '自测登录' })

  const auth = createAuth({ userStore: store, seed: false })
  const server = createServer({
    distDir: mkDist(),
    api: (req, res, next) => {
      if ((req.url || '').startsWith('/api/market')) {
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        return res.end('{"ok":true}')
      }
      next()
    },
    auth,
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await auth.ready
    assert.equal(auth.storeError, '', '账号库应可用')

    // 未登录：数据接口 401
    assert.equal((await fetch(base + '/api/market')).status, 401)

    // 不存在的账号
    const ghost = await post(base, '/api/login', { username: '不存在的账号', password: 'pass-123' })
    assert.equal(ghost.status, 401)
    assert.equal((await ghost.json()).error, '用户名或密码不对')

    // 口令错
    const bad = await post(base, '/api/login', { username: uname, password: '错的' })
    assert.equal(bad.status, 401)
    assert.equal((await bad.json()).error, '密码不对')

    // 空字段
    const empty = await post(base, '/api/login', { username: '', password: '' })
    assert.equal(empty.status, 400)

    // 正确口令
    const ok = await post(base, '/api/login', { username: uname, password: 'pass-123' })
    assert.equal(ok.status, 200)
    const data = await ok.json()
    assert.equal(data.ok, true)
    assert.equal(data.user, uname)
    const cookie = cookieOf(ok)
    assert.ok(cookie.startsWith(SESSION_COOKIE + '='))

    // 带 Cookie 能读数据
    const market = await fetch(base + '/api/market', { headers: { Cookie: cookie } })
    assert.equal(market.status, 200)

    // session 认这个 Cookie
    const s = await (await fetch(base + '/api/session', { headers: { Cookie: cookie } })).json()
    assert.equal(s.authed, true)
    assert.equal(s.user, uname)

    // 登录次数 +1
    const row = await store.findByUsername(uname)
    assert.equal(row.loginCount, 1)
    assert.ok(row.lastLoginAt > 0)

    // 改密码后旧口令登不进、新口令能进
    await auth.setPassword(uname, 'pass-456')
    assert.equal((await post(base, '/api/login', { username: uname, password: 'pass-123' })).status, 401)
    assert.equal((await post(base, '/api/login', { username: uname, password: 'pass-456' })).status, 200)
  } finally {
    await new Promise((r) => server.close(r))
    try {
      await store.pool.query('DELETE FROM users WHERE username = $1', [uname])
    } catch {
      /* ignore */
    }
    await store.close()
  }
})

test('库里没账号时用 STOCK_USER / STOCK_PASS 播种一次（真库，连不上跳过）', async (t) => {
  const store = makeStore()
  if (!(await canConnect(store))) {
    await store.close()
    t.skip('本机 PostgreSQL 连不上，跳过真库用例')
    return
  }
  const uname = 'selftest-seed-' + Date.now()
  const prevUser = process.env.STOCK_USER
  const prevPass = process.env.STOCK_PASS
  // 临时把库清空成「一个账号都没有」，再看播种
  let moved = []
  try {
    const existing = await store.list()
    // 为了不动真账号：把现有行临时记住（不删），改用「表非空跳过播种」的分支来验证
    if (existing.length > 0) {
      t.skip('users 里已有真账号，跳过「空库播种」用例（避免动真账号）')
      return
    }
    process.env.STOCK_USER = uname
    process.env.STOCK_PASS = 'seed-pass-1'
    const auth = createAuth({ userStore: store })
    await auth.ready
    const row = await store.findByUsername(uname)
    assert.ok(row, '应该播种出默认账号')
    assert.equal(verifyPassword('seed-pass-1', row.passwordHash), true)
    const { token } = auth.issue()
    assert.ok(auth.verify(token))
  } finally {
    process.env.STOCK_USER = prevUser
    process.env.STOCK_PASS = prevPass
    try {
      await store.pool.query('DELETE FROM users WHERE username = $1', [uname])
    } catch {
      /* ignore */
    }
    await store.close()
  }
})
