import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createSiteApi } from '../server/api.mjs'
import {
  AI_TOKEN_TTL_MS,
  AUTH_MAX_ATTEMPTS,
  createAiToken,
  passwordMatches,
  readBearerToken,
  resolveAiConfig,
  verifyAiToken,
} from '../server/ai.mjs'
import {
  AI_TOKEN_STORAGE_KEY,
  aiStateFromStatus,
  clearStoredToken,
  describeAiError,
  loadStoredToken,
  saveStoredToken,
} from '../src/lib/ai.js'

/**
 * AI 助手访问密码（2026-12-31）：
 * - 服务端：AI_ACCESS_PASSWORD → POST /api/ai/auth 换无状态 HMAC 令牌；/api/ai/chat 只认令牌；
 *   没配密码 / 没令牌 / 令牌过期或被改密码 → 一律拒绝；同一 IP 连续输错多次 → 429 限流；
 * - 前端：令牌存 localStorage['blog-ai-token']，状态映射 missing / nopass / locked / ready。
 */

const TEST_PASSWORD = 'open-sesame-2026'

function makeTempNotes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-ai-auth-'))
  const abs = path.join(dir, 'SaaS/示例.md')
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, '---\ntitle: 示例笔记\ndate: 2026-12-31\n---\n\n这是一篇示例笔记，用来给假上游当上下文。\n', 'utf8')
  return dir
}

function fakeUpstream() {
  const calls = []
  const encoder = new TextEncoder()
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"好的"}}]}\n\n'))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetchImpl, calls }
}

function startTestServer(options = {}) {
  const given = options.env
  const env = given && 'AI_ACCESS_PASSWORD' in given ? given : { AI_ACCESS_PASSWORD: TEST_PASSWORD, ...(given || {}) }
  const api = createSiteApi({
    rootName: 'notes',
    debounceMs: 80,
    searchImpl: async () => [],
    ...options,
    env,
  })
  const server = http.createServer((req, res) => {
    api.middleware(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            api.close()
            server.close(() => done())
          }),
      })
    })
  })
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  let data = null
  try {
    data = await res.json()
  } catch {
    /* 有些响应不是 JSON */
  }
  return { status: res.status, data, headers: res.headers }
}

/* ---------------- 配置 / 令牌纯函数 ---------------- */

test('resolveAiConfig：AI_ACCESS_PASSWORD 从 env / .env 读，env 优先，缺省为空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-auth-cfg-'))
  try {
    const envFile = path.join(dir, '.env')
    fs.writeFileSync(envFile, 'DEEPSEEK_API_KEY=file-key\nAI_ACCESS_PASSWORD=file-pass\n', 'utf8')
    const fromFile = resolveAiConfig({ env: {}, envFile })
    assert.equal(fromFile.apiKey, 'file-key')
    assert.equal(fromFile.accessPassword, 'file-pass')

    const fromEnv = resolveAiConfig({ env: { AI_ACCESS_PASSWORD: ' env-pass ' }, envFile })
    assert.equal(fromEnv.accessPassword, 'env-pass')

    const empty = resolveAiConfig({ env: {}, envFile: null })
    assert.equal(empty.accessPassword, '')

    const explicit = resolveAiConfig({ env: { AI_ACCESS_PASSWORD: 'env-pass' }, envFile: null, accessPassword: 'opt-pass' })
    assert.equal(explicit.accessPassword, 'opt-pass')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('passwordMatches：相等才通过，空密码永不通过', () => {
  assert.equal(passwordMatches('abc123', 'abc123'), true)
  assert.equal(passwordMatches('abc123', 'abc124'), false)
  assert.equal(passwordMatches('abc123', 'abc1234'), false)
  assert.equal(passwordMatches('', ''), false)
  assert.equal(passwordMatches('abc', ''), false)
  assert.equal(passwordMatches('', 'abc'), false)
})

test('createAiToken / verifyAiToken：签名有效 7 天；篡改 / 过期 / 改密码都失效', () => {
  const now = 1_800_000_000_000
  const token = createAiToken('pw-1', now)
  assert.match(token, /^\d+\.[A-Za-z0-9_-]+$/)
  assert.equal(verifyAiToken('pw-1', token, now), true)
  assert.equal(verifyAiToken('pw-1', token, now + AI_TOKEN_TTL_MS - 1), true)
  assert.equal(verifyAiToken('pw-1', token, now + AI_TOKEN_TTL_MS + 1), false, '过期令牌不认')
  assert.equal(verifyAiToken('pw-2', token, now), false, '改密码后旧令牌失效')
  assert.equal(verifyAiToken('pw-1', `${token}x`, now), false, '签名被篡改')
  assert.equal(verifyAiToken('pw-1', token.replace(/^(\d+)/, (m) => String(Number(m) + 1)), now), false, '过期时间被篡改')
  assert.equal(verifyAiToken('pw-1', 'not-a-token', now), false)
  assert.equal(verifyAiToken('pw-1', '', now), false)
  assert.equal(verifyAiToken('', token, now), false)
  assert.equal(createAiToken(''), '')
  assert.equal(verifyAiToken('pw-1', null, now), false)
})

test('readBearerToken：只认 Authorization: Bearer <token>，大小写 / 空白宽容', () => {
  assert.equal(readBearerToken({ headers: { authorization: 'Bearer abc.def' } }), 'abc.def')
  assert.equal(readBearerToken({ headers: { authorization: 'bearer   abc.def  ' } }), 'abc.def')
  assert.equal(readBearerToken({ headers: { authorization: 'Basic abc' } }), '')
  assert.equal(readBearerToken({ headers: {} }), '')
  assert.equal(readBearerToken(null), '')
})

/* ---------------- 接口：/api/ai/auth + 受保护的 /api/ai/chat ---------------- */

test('POST /api/ai/auth：密码对 → 发令牌；密码错 → 401；非 POST → 405；响应不泄露密码', async () => {
  const dir = makeTempNotes()
  const server = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key' }, fetchImpl: fakeUpstream().fetchImpl })
  try {
    const wrong = await postJson(`${server.baseUrl}/api/ai/auth`, { password: 'nope' })
    assert.equal(wrong.status, 401)
    assert.match(wrong.data.error, /访问密码不对/)
    assert.doesNotMatch(JSON.stringify(wrong.data), new RegExp(TEST_PASSWORD))

    const good = await postJson(`${server.baseUrl}/api/ai/auth`, { password: TEST_PASSWORD })
    assert.equal(good.status, 200)
    assert.equal(good.data.ok, true)
    assert.equal(verifyAiToken(TEST_PASSWORD, good.data.token), true)
    assert.ok(Date.parse(good.data.expiresAt) > Date.now())
    assert.doesNotMatch(JSON.stringify(good.data), new RegExp(TEST_PASSWORD), '响应里不能回传密码')

    const wrongMethod = await fetch(`${server.baseUrl}/api/ai/auth`)
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.get('allow'), 'POST')

    const badJson = await fetch(`${server.baseUrl}/api/ai/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })
    assert.equal(badJson.status, 400)

    const empty = await postJson(`${server.baseUrl}/api/ai/auth`, {})
    assert.equal(empty.status, 401)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /api/ai/chat：没令牌 / 令牌无效 → 401，不调用上游；带有效令牌 → 200 SSE', async () => {
  const dir = makeTempNotes()
  const upstream = fakeUpstream()
  const server = await startTestServer({
    rootDir: dir,
    env: { DEEPSEEK_API_KEY: 'test-key' },
    fetchImpl: upstream.fetchImpl,
  })
  try {
    const noToken = await postJson(`${server.baseUrl}/api/ai/chat`, { question: '你好' })
    assert.equal(noToken.status, 401)
    assert.match(noToken.data.error, /需要访问密码/)
    assert.equal(noToken.data.code, 'ai_password_required')
    assert.equal(upstream.calls.length, 0, '未解锁的请求不能花掉 DeepSeek 额度')

    const badToken = await postJson(`${server.baseUrl}/api/ai/chat`, { question: '你好' }, { Authorization: 'Bearer fake.token' })
    assert.equal(badToken.status, 401)
    assert.equal(upstream.calls.length, 0)

    const good = await postJson(`${server.baseUrl}/api/ai/auth`, { password: TEST_PASSWORD })
    const res = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${good.data.token}` },
      body: JSON.stringify({ question: '这篇笔记讲什么？' }),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/event-stream/)
    const raw = await res.text()
    assert.match(raw, /event: delta/)
    assert.match(raw, /好的/)
    assert.equal(upstream.calls.length, 1)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('密码 / 令牌随配置变化：改密码后旧令牌立即失效；没设访问密码时 AI 锁定（503）', async () => {
  const dir = makeTempNotes()
  const env = { DEEPSEEK_API_KEY: 'test-key', AI_ACCESS_PASSWORD: 'pass-v1' }
  const server = await startTestServer({ rootDir: dir, env, fetchImpl: fakeUpstream().fetchImpl })
  const noPass = await startTestServer({
    rootDir: dir,
    env: { DEEPSEEK_API_KEY: 'test-key', AI_ACCESS_PASSWORD: '' },
    fetchImpl: fakeUpstream().fetchImpl,
  })
  try {
    const oldToken = createAiToken('pass-v1')
    const ok = await postJson(`${server.baseUrl}/api/ai/chat`, { question: '你好' }, { Authorization: `Bearer ${oldToken}` })
    assert.equal(ok.status, 200)

    env.AI_ACCESS_PASSWORD = 'pass-v2'
    const stale = await postJson(`${server.baseUrl}/api/ai/chat`, { question: '你好' }, { Authorization: `Bearer ${oldToken}` })
    assert.equal(stale.status, 401, '服务端改了密码，旧令牌必须失效')

    const status = await (await fetch(`${server.baseUrl}/api/ai/status`)).json()
    assert.equal(status.passwordRequired, true)
    assert.equal(status.unlocked, false)

    const noPassStatus = await (await fetch(`${noPass.baseUrl}/api/ai/status`)).json()
    assert.equal(noPassStatus.available, true)
    assert.equal(noPassStatus.passwordRequired, false)
    assert.equal(noPassStatus.unlocked, false)

    const chat = await postJson(
      `${noPass.baseUrl}/api/ai/chat`,
      { question: '你好' },
      { Authorization: `Bearer ${createAiToken('anything')}` },
    )
    assert.equal(chat.status, 503)
    assert.match(chat.data.error, /AI_ACCESS_PASSWORD/)

    const auth = await postJson(`${noPass.baseUrl}/api/ai/auth`, { password: 'anything' })
    assert.equal(auth.status, 503)
    assert.match(auth.data.error, /AI_ACCESS_PASSWORD/)
  } finally {
    await server.close()
    await noPass.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('防暴力猜密码：同一 IP 连续输错达到上限 → 429 并带 Retry-After（对正确密码也先拦住）', async () => {
  const dir = makeTempNotes()
  const server = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key' } })
  try {
    for (let i = 1; i <= AUTH_MAX_ATTEMPTS; i += 1) {
      const res = await postJson(`${server.baseUrl}/api/ai/auth`, { password: `wrong-${i}` })
      assert.equal(res.status, 401, `第 ${i} 次输错应该是 401`)
      assert.match(res.data.error, /访问密码不对/)
    }
    const blocked = await postJson(`${server.baseUrl}/api/ai/auth`, { password: TEST_PASSWORD })
    assert.equal(blocked.status, 429)
    assert.match(blocked.data.error, /分钟后再试/)
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('输错几次后输对：计数清零，可以正常拿令牌', async () => {
  const dir = makeTempNotes()
  const server = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key' } })
  try {
    for (let i = 0; i < 3; i += 1) {
      const wrong = await postJson(`${server.baseUrl}/api/ai/auth`, { password: 'wrong' })
      assert.equal(wrong.status, 401)
      assert.match(wrong.data.error, /还可以再试/)
    }
    const good = await postJson(`${server.baseUrl}/api/ai/auth`, { password: TEST_PASSWORD })
    assert.equal(good.status, 200)
    assert.equal(verifyAiToken(TEST_PASSWORD, good.data.token), true)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------- 前端纯函数：状态映射 / 令牌本地缓存 ---------------- */

test('aiStateFromStatus：missing / nopass / locked / ready 四种状态', () => {
  assert.deepEqual(aiStateFromStatus({ available: false, passwordRequired: true, unlocked: false }), {
    state: 'missing',
    passwordRequired: true,
    unlocked: false,
  })
  assert.deepEqual(aiStateFromStatus({ available: true, passwordRequired: false, unlocked: false }), {
    state: 'nopass',
    passwordRequired: false,
    unlocked: false,
  })
  assert.deepEqual(aiStateFromStatus({ available: true, passwordRequired: true, unlocked: false }), {
    state: 'locked',
    passwordRequired: true,
    unlocked: false,
  })
  assert.deepEqual(aiStateFromStatus({ available: true, passwordRequired: true, unlocked: true }), {
    state: 'ready',
    passwordRequired: true,
    unlocked: true,
  })
  assert.equal(aiStateFromStatus(null).state, 'missing')
  assert.match(describeAiError(401), /访问密码/)
})
test('访问令牌本地缓存：localStorage["blog-ai-token"] 存 / 读 / 清，坏数据 / 写不了不抛错', () => {
  assert.equal(AI_TOKEN_STORAGE_KEY, 'blog-ai-token')
  const data = {}
  const storage = {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v)
    },
    removeItem: (k) => {
      delete data[k]
    },
  }
  assert.equal(loadStoredToken(storage), '')
  assert.equal(saveStoredToken(storage, '  abc.def  '), true)
  assert.equal(data[AI_TOKEN_STORAGE_KEY], 'abc.def')
  assert.equal(loadStoredToken(storage), 'abc.def')
  clearStoredToken(storage)
  assert.equal(loadStoredToken(storage), '')
  assert.equal(saveStoredToken(storage, ''), false, '空令牌不存')
  assert.equal(AI_TOKEN_STORAGE_KEY in data, false)
  assert.equal(saveStoredToken(null, 'abc'), false)
  assert.equal(loadStoredToken(null), '')
  assert.doesNotThrow(() => clearStoredToken(null))
  const broken = {
    getItem: () => {
      throw new Error('nope')
    },
    setItem: () => {
      throw new Error('nope')
    },
    removeItem: () => {
      throw new Error('nope')
    },
  }
  assert.equal(loadStoredToken(broken), '')
  assert.equal(saveStoredToken(broken, 'abc'), false)
  assert.doesNotThrow(() => clearStoredToken(broken))
  storage.setItem(AI_TOKEN_STORAGE_KEY, JSON.stringify({ nested: true }))
  assert.equal(typeof loadStoredToken(storage), 'string')
})
