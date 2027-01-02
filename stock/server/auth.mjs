/**
 * 登录鉴权（单用户为主，账号入库）：users 表存账号与口令 hash（scrypt），会话是 HMAC 签名的 HttpOnly Cookie（30 天）。
 *
 *   POST /api/login    { username, password } → 200 { ok, user, exp } + Set-Cookie: stock_sid
 *   POST /api/logout   → 200 { ok } + 清 Cookie
 *   GET  /api/session  → 200 { ok, authed, user? }
 *
 * 约定：
 * - **账号密码在 PostgreSQL 的 users 表**（server/pg.mjs 的 createPgUserStore）：只存 scrypt 派生值
 *   （`scrypt$<salt hex>$<hash hex>`），不存明文；登录成功记 last_login_at / login_count。
 * - 首次启动（表里一个账号都没有）用环境变量 STOCK_USER / STOCK_PASS 播种（默认 leopisces / zqz170170，写进 .env）；
 *   种过之后以库为准 —— 改 .env 不会覆盖库里已有的口令。
 * - 会话签名密钥：优先 STOCK_SESSION_SECRET，否则随机生成一次存进 auth_meta（重启不掉登录）。
 * - 5 次失败锁 60 秒（按 IP，进程内计数，成功即清零）。
 * - 公开接口（不需要登录）：/api/login /api/logout /api/session /api/alerts（手机 APK 盯盘轮询用）。
 */
import crypto from 'node:crypto'
import { loadEnvFile } from './pg.mjs'
import { createPgUserStore } from './pg.mjs'

export const SESSION_COOKIE = 'stock_sid'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_USER = 'leopisces'
export const DEFAULT_PASS = 'zqz170170'
export const PUBLIC_API = ['/api/login', '/api/logout', '/api/session', '/api/alerts']
export const PASSWORD_SCHEME = 'scrypt'

/** 这些接口不需要登录（其余 /api/* 一律要） */
export function isPublicApi(pathname) {
  return PUBLIC_API.includes(pathname)
}

/* ---------------- 口令散列（scrypt，和库里的格式一致） ---------------- */

export function hashPassword(password, salt = crypto.randomBytes(16)) {
  const pwd = String(password ?? '')
  const s = Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt), 'utf8')
  const hash = crypto.scryptSync(pwd, s, 32)
  return `${PASSWORD_SCHEME}$${s.toString('hex')}$${hash.toString('hex')}`
}

export function verifyPassword(password, stored) {
  const pwd = String(password ?? '')
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 3 || parts[0] !== PASSWORD_SCHEME) return false
  let salt
  let expected
  try {
    salt = Buffer.from(parts[1], 'hex')
    expected = Buffer.from(parts[2], 'hex')
  } catch {
    return false
  }
  if (!salt.length || !expected.length) return false
  const actual = crypto.scryptSync(pwd, salt, expected.length)
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8')
  const y = Buffer.from(String(b ?? ''), 'utf8')
  if (x.length !== y.length) return false
  return crypto.timingSafeEqual(x, y)
}

function parseCookies(header) {
  const out = {}
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (!k) continue
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim())
    } catch {
      out[k] = part.slice(i + 1).trim()
    }
  }
  return out
}

function readBody(req, limitBytes = 4096) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limitBytes) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}

/**
 * @param {{
 *   userStore?: object|null,   // createPgUserStore() 的返回值；不传就用默认 PG 账号库
 *   user?: string, pass?: string, // 只用内存单账号（单测 / 无 PG 时）：给了就不碰数据库
 *   ttlMs?: number, maxFails?: number, lockMs?: number,
 *   seed?: boolean,            // 默认 true：库里没有账号时用 STOCK_USER/STOCK_PASS 播种
 * }} [opts]
 */
export function createAuth(opts = {}) {
  try {
    loadEnvFile() // STOCK_USER / STOCK_PASS / STOCK_SESSION_SECRET 可以写在 stock/.env（gitignored）
  } catch {
    /* .env 缺失不影响 */
  }
  const ttlMs = Number(opts.ttlMs ?? SESSION_TTL_MS)
  const maxFails = Number(opts.maxFails ?? 5)
  const lockMs = Number(opts.lockMs ?? 60_000)

  // 内存模式（单测 / 显式传 user+pass）：不碰数据库
  const memoryMode = opts.user != null || opts.pass != null
  const store = memoryMode ? null : opts.userStore || createPgUserStore()
  const memUser = String(opts.user ?? DEFAULT_USER)
  const memHash = hashPassword(String(opts.pass ?? DEFAULT_PASS))

  const seedUser = String(process.env.STOCK_USER ?? DEFAULT_USER)
  const seedPass = String(process.env.STOCK_PASS ?? DEFAULT_PASS)

  /** @type {Buffer|null} 会话签名密钥（异步就绪） */
  let sessionKey = null
  let storeErr = ''
  let lastAuthUser = memoryMode ? memUser : ''

  const resolveKey = async () => {
    const envSecret = String(process.env.STOCK_SESSION_SECRET || '')
    if (envSecret) return Buffer.from(crypto.createHash('sha256').update(envSecret).digest())
    const fromDb = await store.getMeta('session_secret')
    if (fromDb) return Buffer.from(fromDb, 'hex')
    const fresh = crypto.randomBytes(32)
    await store.setMeta('session_secret', fresh.toString('hex'))
    return fresh
  }

  const ready = (async () => {
    if (memoryMode) {
      sessionKey = Buffer.from(crypto.randomBytes(32))
      return
    }
    try {
      await store.init()
      if (opts.seed !== false) {
        const n = await store.count()
        if (n === 0) {
          await store.ensureUser({ username: seedUser, passwordHash: hashPassword(seedPass), displayName: seedUser, note: '默认账号（.env 播种）' })
        }
      }
      sessionKey = await resolveKey()
      lastAuthUser = seedUser
      storeErr = ''
    } catch (e) {
      // 数据库连不上：不静默放行 —— 所有需要登录的接口仍然 401，登录接口回 503 提示
      storeErr = String((e && e.message) || e)
      sessionKey = null
    }
  })()
  ready.catch(() => {})

  const sign = (payload) => crypto.createHmac('sha256', sessionKey || Buffer.alloc(0)).update(payload).digest('base64url')

  function issue(now = Date.now(), username = lastAuthUser) {
    const exp = now + ttlMs
    const payload = Buffer.from(JSON.stringify({ u: username, exp }), 'utf8').toString('base64url')
    return { token: `${payload}.${sign(payload)}`, exp }
  }

  function verify(token, now = Date.now()) {
    if (!sessionKey) return null
    const raw = String(token || '')
    const i = raw.lastIndexOf('.')
    if (i <= 0) return null
    const payload = raw.slice(0, i)
    const sig = raw.slice(i + 1)
    if (!safeEqual(sig, sign(payload))) return null
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      if (!data || typeof data.exp !== 'number' || data.exp <= now) return null
      if (typeof data.u !== 'string' || !data.u) return null
      return data
    } catch {
      return null
    }
  }

  function tokenFromRequest(req) {
    const header = String((req.headers && req.headers.authorization) || '')
    if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim()
    const cookies = parseCookies(req.headers && req.headers.cookie)
    return cookies[SESSION_COOKIE] || ''
  }

  /** 当前请求的会话数据（未登录 / 会话无效 → null） */
  function sessionOf(req) {
    return verify(tokenFromRequest(req))
  }

  function isAuthed(req) {
    if (!sessionKey) {
      ready.catch(() => {})
      return false
    }
    return !!sessionOf(req)
  }

  function cookieHeader(req, value, maxAgeSec) {
    const parts = [`${SESSION_COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`]
    // 走 https 代理（frp + nginx）时加 Secure；本机 http 访问不加，否则 Cookie 不会回传
    const proto = String((req.headers && req.headers['x-forwarded-proto']) || '')
    if (proto.split(',')[0].trim() === 'https') parts.push('Secure')
    return parts.join('; ')
  }

  const writeJson = (res, status, body, extraHeaders) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
    res.end(JSON.stringify(body))
  }

  const ipOf = (req) => String((req.socket && req.socket.remoteAddress) || 'local')

  /** @type {Map<string, {n:number, until:number}>} */
  const fails = new Map()

  async function checkCredentials(username, password) {
    if (memoryMode) {
      const ok = safeEqual(username, memUser) && verifyPassword(password, memHash)
      return { ok, user: ok ? memUser : null, userKnown: safeEqual(username, memUser) }
    }
    await ready
    if (storeErr) return { ok: false, error: '账号库（PostgreSQL）连不上，先把它启动起来', status: 503 }
    const row = await store.findByUsername(username)
    if (!row) return { ok: false, userKnown: false }
    const ok = verifyPassword(password, row.passwordHash)
    return { ok, user: ok ? row.username : null, userKnown: true }
  }

  return {
    get user() {
      return lastAuthUser
    },
    get storeError() {
      return storeErr
    },
    ready,
    store,
    issue,
    verify,
    sessionOf,
    isAuthed,
    resetFails() {
      fails.clear()
    },
    /** 测试/脚本用：直接改库里的口令 */
    async setPassword(username, password) {
      if (memoryMode) return false
      await ready
      return store.setPassword(username, hashPassword(password))
    },
    async listUsers() {
      if (memoryMode) return [{ username: memUser }]
      await ready
      return store.list()
    },

    async handleSession(req, res) {
      const s = sessionOf(req)
      writeJson(res, 200, s ? { ok: true, authed: true, user: s.u, exp: s.exp } : { ok: true, authed: false })
    },

    async handleLogin(req, res) {
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        res.setHeader('Allow', 'POST')
        return writeJson(res, 405, { ok: false, error: '登录请用 POST' })
      }
      const ip = ipOf(req)
      const now = Date.now()
      const rec = fails.get(ip)
      if (rec && rec.n >= maxFails && now < rec.until) {
        const wait = Math.ceil((rec.until - now) / 1000)
        return writeJson(res, 429, { ok: false, error: `尝试次数过多，请 ${wait} 秒后再试` })
      }
      const raw = await readBody(req)
      let body = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        body = null
      }
      const u = String((body && body.username) || '').trim()
      const p = String((body && body.password) || '')
      if (!u || !p) return writeJson(res, 400, { ok: false, error: '请填用户名和密码' })

      let result
      try {
        result = await checkCredentials(u, p)
      } catch (e) {
        return writeJson(res, 503, { ok: false, error: '账号库（PostgreSQL）读写失败' })
      }
      if (result.error) return writeJson(res, result.status || 503, { ok: false, error: result.error })
      if (!result.ok) {
        const prev = rec && now < rec.until ? rec.n : 0
        const n = prev + 1
        fails.set(ip, { n, until: now + lockMs })
        return writeJson(res, 401, {
          ok: false,
          error: result.userKnown === false ? '用户名或密码不对' : '密码不对',
          remaining: Math.max(0, maxFails - n),
        })
      }
      fails.delete(ip)
      lastAuthUser = result.user || u
      if (!memoryMode) {
        try {
          await store.touchLogin(lastAuthUser)
        } catch {
          /* 记不上登录时间不影响登录 */
        }
      }
      const { token, exp } = issue(now, lastAuthUser)
      return writeJson(res, 200, { ok: true, user: lastAuthUser, exp }, { 'Set-Cookie': cookieHeader(req, token, Math.floor(ttlMs / 1000)) })
    },

    async handleLogout(req, res) {
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        res.setHeader('Allow', 'POST')
        return writeJson(res, 405, { ok: false, error: '退出请用 POST' })
      }
      return writeJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) })
    },

    /** 未登录一律 401（错误信息做成前端能识别的形状） */
    reject(res) {
      return writeJson(res, 401, { ok: false, error: '需要先登录', needLogin: true })
    },
  }
}
