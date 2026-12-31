import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSiteApi } from '../server/api.mjs'
import {
  AI_SYSTEM_PROMPT,
  DEFAULT_AI_BASE,
  DEFAULT_AI_MODEL,
  buildMessages,
  buildSearchQuery,
  buildSnippet,
  clipText,
  createAiHandler,
  createAiToken,
  describeNow,
  describeUpstreamError,
  extractTerms,
  formatWebResults,
  loadNotesIndex,
  normalizeHistory,
  normalizeQuestion,
  normalizeWebResults,
  readDeltaStream,
  resolveAiConfig,
  scoreNote,
  selectContext,
} from '../server/ai.mjs'
import { decodeXmlEntities, parseBingRss, stripHtml, webSearch } from '../server/search.mjs'
import { loadDotEnv, parseDotEnv, readDotEnvFile } from '../server/env.mjs'
import {
  AI_CHAT_STORAGE_KEY,
  AI_DEFAULT_QUESTION,
  AI_QUICK_PROMPTS,
  AI_STORED_MAX,
  buildChatPayload,
  buildHistory,
  canAsk,
  clearStoredMessages,
  effectiveQuestion,
  extractSseEvents,
  loadStoredMessages,
  pruneStoredMessages,
  renderAnswerHtml,
  saveStoredMessages,
} from '../src/lib/ai.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

function makeTempNotes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-ai-'))
  const write = (rel, content) => {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
    return abs
  }
  write(
    'SaaS/出货管理/下面单.md',
    '---\ntitle: 下面单-淮北\ndate: 2026-12-24\ntags: [SaaS, 出货]\n---\n\n## 功能页面讲解\n\n下面单要选分厂、填数量，点提交后生成发货单。\n\n## 业务逻辑\n\n校验库存和额度，额度不够就不能下单。\n',
  )
  write(
    'Web/Vue3/响应式.md',
    '---\ntitle: Vue3 响应式\ndate: 2026-12-20\ntags: [Vue3, 前端]\n---\n\nref 包一层，reactive 用 Proxy，computed 会缓存。\n',
  )
  write('Web/Vue3/草稿.md', '---\ntitle: 草稿\ndraft: true\n---\n\n不该给 AI 看')
  return { dir, write }
}

/* ---------------- .env 读取 ---------------- */

test('parseDotEnv：注释 / 引号 / export 前缀 / 行内注释 / 等号在值里', () => {
  const parsed = parseDotEnv(
    [
      '# 注释行',
      '',
      'DEEPSEEK_API_KEY=sk-abc123',
      'export DEEPSEEK_MODEL="deepseek-flash"',
      "QUOTED='单引号不转义 \\n'",
      'WITH_COMMENT=value # 行内注释',
      'URL=https://api.deepseek.com/v1?x=1',
      'not a valid line',
    ].join('\n'),
  )
  assert.equal(parsed.DEEPSEEK_API_KEY, 'sk-abc123')
  assert.equal(parsed.DEEPSEEK_MODEL, 'deepseek-flash')
  assert.equal(parsed.QUOTED, '单引号不转义 \\n')
  assert.equal(parsed.WITH_COMMENT, 'value')
  assert.equal(parsed.URL, 'https://api.deepseek.com/v1?x=1')
  assert.equal(parseDotEnv('').DEEPSEEK_API_KEY, undefined)
  assert.deepEqual(readDotEnvFile(path.join(os.tmpdir(), 'blog-no-such-env-file')), {})
})

test('loadDotEnv：只补缺失的键，不覆盖已有环境变量', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-env-'))
  try {
    const file = path.join(dir, '.env')
    fs.writeFileSync(file, 'DEEPSEEK_API_KEY=from-file\nDEEPSEEK_MODEL=deepseek-flash\n', 'utf8')
    const env = { DEEPSEEK_API_KEY: 'from-env' }
    const loaded = loadDotEnv(file, env)
    assert.equal(env.DEEPSEEK_API_KEY, 'from-env')
    assert.equal(env.DEEPSEEK_MODEL, 'deepseek-flash')
    assert.deepEqual(Object.keys(loaded), ['DEEPSEEK_MODEL'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAiConfig：默认 deepseek-flash + api.deepseek.com，环境变量优先于 .env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-cfg-'))
  try {
    const envFile = path.join(dir, '.env')
    fs.writeFileSync(envFile, 'DEEPSEEK_API_KEY=file-key\n', 'utf8')
    const fromFile = resolveAiConfig({ env: {}, envFile })
    assert.equal(fromFile.apiKey, 'file-key')
    assert.equal(fromFile.model, DEFAULT_AI_MODEL)
    assert.equal(fromFile.model, 'deepseek-flash')
    assert.equal(fromFile.apiBase, DEFAULT_AI_BASE)
    assert.equal(fromFile.apiBase, 'https://api.deepseek.com')

    const fromEnv = resolveAiConfig({ env: { DEEPSEEK_API_KEY: ' env-key ', DEEPSEEK_MODEL: 'deepseek-v4', DEEPSEEK_API_BASE: 'https://proxy.example.com///' }, envFile })
    assert.equal(fromEnv.apiKey, 'env-key')
    assert.equal(fromEnv.model, 'deepseek-v4')
    assert.equal(fromEnv.apiBase, 'https://proxy.example.com')

    const empty = resolveAiConfig({ env: {}, envFile: null })
    assert.equal(empty.apiKey, '')
    assert.equal(empty.model, 'deepseek-flash')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------- 检索 / 上下文 / 消息 ---------------- */

test('loadNotesIndex：扫盘拿到真实笔记的纯文本，草稿不进去', () => {
  const { dir } = makeTempNotes()
  try {
    const notes = loadNotesIndex(dir)
    assert.deepEqual(notes.map((n) => n.slug).sort(), ['SaaS/出货管理/下面单', 'Web/Vue3/响应式'])
    const note = notes.find((n) => n.slug === 'SaaS/出货管理/下面单')
    assert.equal(note.title, '下面单-淮北')
    assert.match(note.plainText, /提交后生成发货单/)
    assert.ok(note.plainText.length > 20)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('extractTerms / scoreNote / buildSnippet：中文按二元组切，命中标题权重更高', () => {
  const terms = extractTerms('下面单 校验 Vue3')
  assert.ok(terms.includes('下面'))
  assert.ok(terms.includes('面单'))
  assert.ok(terms.includes('vue3'))

  const note = { title: '下面单-淮北', path: 'SaaS/出货管理/下面单.md', tags: ['SaaS', '出货'], plainText: '校验库存和额度，额度不够就不能下单。' }
  const hit = scoreNote(note, terms)
  assert.ok(hit > 0)
  assert.equal(scoreNote(note, ['不存在的词']), 0)
  assert.equal(scoreNote(note, []), 0)

  const long = `开头${'甲'.repeat(2000)}额度校验${'乙'.repeat(2000)}`
  const snippet = buildSnippet(long, ['额度校验'], 200)
  assert.match(snippet, /额度校验/)
  assert.ok(snippet.length < 260)
  assert.match(snippet, /^…/)
  assert.equal(buildSnippet('短文本', ['x'], 200), '短文本')
  assert.equal(clipText('  abc  ', 2), 'ab')
})

test('selectContext：带上当前笔记 + 按问题找相关笔记；关掉检索就只留当前笔记', () => {
  const { dir } = makeTempNotes()
  try {
    const notes = loadNotesIndex(dir)
    const withSearch = selectContext({
      notes,
      question: 'Vue3 的 computed 为什么会缓存？',
      docSlug: 'SaaS/出货管理/下面单',
    })
    assert.equal(withSearch.sources[0].slug, 'SaaS/出货管理/下面单')
    assert.equal(withSearch.sources[0].role, 'current')
    assert.equal(withSearch.sources[1].slug, 'Web/Vue3/响应式')
    assert.equal(withSearch.sources[1].role, 'related')
    assert.match(withSearch.blocks[0].text, /下面单要选分厂/)
    assert.match(withSearch.blocks[1].text, /computed 会缓存/)

    const noSearch = selectContext({ notes, question: 'Vue3', docSlug: 'SaaS/出货管理/下面单', searchNotes: false })
    assert.equal(noSearch.sources.length, 1)
    assert.equal(noSearch.sources[0].slug, 'SaaS/出货管理/下面单')

    const noCurrent = selectContext({ notes, question: 'ref reactive computed', docSlug: '' })
    assert.equal(noCurrent.sources.length, 1)
    assert.equal(noCurrent.sources[0].slug, 'Web/Vue3/响应式')

    // 草稿永远不进上下文；无关问题不给假来源
    const unrelated = selectContext({ notes, question: '今天天气怎么样' })
    assert.deepEqual(unrelated.sources, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('normalizeQuestion / normalizeHistory / buildMessages', () => {
  assert.equal(normalizeQuestion({ question: ' 问题 ' }), '问题')
  assert.equal(normalizeQuestion({ quote: '一段话' }), '请总结这段内容，提炼要点。')
  assert.equal(normalizeQuestion({ docSlug: 'a/b' }), '请总结当前这篇笔记，提炼要点。')
  assert.equal(normalizeQuestion({}), '')

  const history = [
    { role: 'user', content: '第一问' },
    { role: 'assistant', content: '第一答' },
    { role: 'system', content: '不能带进去' },
    { role: 'assistant', content: '出错的回复', error: '超时' },
    { role: 'user', content: '' },
    ...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `第 ${i} 条` })),
  ]
  const trimmed = normalizeHistory(history)
  assert.equal(trimmed.length, 8)
  assert.ok(trimmed.every((m) => m.role === 'user' || m.role === 'assistant'))
  assert.ok(trimmed.every((m) => !m.content.includes('不能带进去') && !m.content.includes('出错')))
  assert.equal(trimmed[trimmed.length - 1].content, '第 9 条')
  assert.deepEqual(normalizeHistory('nope'), [])

  const { dir } = makeTempNotes()
  try {
    const notes = loadNotesIndex(dir)
    const built = buildMessages({
      notes,
      docSlug: 'SaaS/出货管理/下面单',
      question: '额度校验是在哪一步？',
      quote: '校验库存和额度，额度不够就不能下单。',
      history: [{ role: 'user', content: '上一轮' }, { role: 'assistant', content: '上一轮回答' }],
    })
    assert.equal(built.error, undefined)
    assert.equal(built.messages[0].role, 'system')
    assert.ok(built.messages[0].content.startsWith(AI_SYSTEM_PROMPT), 'system 消息应包含助手规则')
    assert.match(built.messages[0].content, /当前时间：\d{4}-\d{2}-\d{2} 星期[日一二三四五六] \d{2}:\d{2}（北京时间）/)
    assert.deepEqual(built.messages.slice(1, 3), [
      { role: 'user', content: '上一轮' },
      { role: 'assistant', content: '上一轮回答' },
    ])
    const last = built.messages[built.messages.length - 1]
    assert.equal(last.role, 'user')
    assert.match(last.content, /【当前笔记】《下面单-淮北》/)
    assert.match(last.content, /下面单要选分厂/)
    assert.match(last.content, /【用户粘贴的笔记片段】\n校验库存和额度/)
    assert.match(last.content, /【问题】\n额度校验是在哪一步？/)
    assert.equal(built.sources[0].slug, 'SaaS/出货管理/下面单')

    const noQuestion = buildMessages({ notes })
    assert.match(noQuestion.error, /缺少问题/)

    const withDefault = buildMessages({ notes, quote: '一段话' })
    assert.match(withDefault.messages[withDefault.messages.length - 1].content, /【问题】\n请总结这段内容/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('describeUpstreamError：常见状态码给中文提示', () => {
  assert.match(describeUpstreamError(401), /密钥无效/)
  assert.match(describeUpstreamError(402), /余额不足/)
  assert.match(describeUpstreamError(429), /太频繁/)
  assert.match(describeUpstreamError(500), /暂时不可用/)
  assert.match(describeUpstreamError(400, 'bad thing'), /HTTP 400：bad thing/)
})

/* ---------------- 流式解析 ---------------- */

test('readDeltaStream：跨 chunk 切分的 SSE 也能拼出完整文本', async () => {
  const encoder = new TextEncoder()
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"，这是"}}]}\n',
    '\ndata: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: [DONE]\n\n',
  ]
  // 故意把每个 chunk 再切碎，模拟 TCP 半包
  const pieces = chunks.join('').match(/[\s\S]{1,17}/g)
  const stream = new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece))
      controller.close()
    },
  })
  const deltas = []
  const full = await readDeltaStream(stream, (text) => deltas.push(text))
  assert.equal(full, '你好，这是回答')
  assert.deepEqual(deltas, ['你好', '，这是', '回答'])
})

/* ---------------- 前端纯函数 ---------------- */

test('extractSseEvents：切出完整事件并把半截留到下次', () => {
  const first = 'event: sources\ndata: {"sources":[{"slug":"a/b","title":"T"}]}\n\nevent: delta\ndata: {"text":"你"}\n\nevent: del'
  const one = extractSseEvents(first)
  assert.equal(one.events.length, 2)
  assert.equal(one.events[0].event, 'sources')
  assert.deepEqual(one.events[0].data.sources, [{ slug: 'a/b', title: 'T' }])
  assert.equal(one.events[1].event, 'delta')
  assert.equal(one.events[1].data.text, '你')
  assert.equal(one.rest, 'event: del')

  const two = extractSseEvents(one.rest + 'ta\ndata: {"text":"好"}\n\nevent: done\ndata: {"model":"deepseek-flash"}\n\n')
  assert.equal(two.events.length, 2)
  assert.deepEqual(two.events[0], { event: 'delta', data: { text: '好' } })
  assert.equal(two.events[1].event, 'done')
  assert.equal(two.rest, '')

  // 只有空白 / 心跳（没有 data）不产生事件
  assert.deepEqual(extractSseEvents(': ping\n\n').events, [])
})

test('buildChatPayload / buildHistory / canAsk / effectiveQuestion', () => {
  const messages = [
    { role: 'user', content: '问一', quote: '被引用的那一段' },
    { role: 'assistant', content: '答一', quote: '助手不该带引用' },
    { role: 'assistant', content: '出错', error: '超时' },
    { role: 'assistant', content: '' },
    { role: 'user', content: '长'.repeat(2000) },
  ]
  const history = buildHistory(messages)
  assert.equal(history.length, 3)
  assert.match(history[0].content, /【当时粘贴的笔记片段】\n被引用的那一段\n\n【问题】\n问一/)
  assert.equal(history[1].content, '答一', '助手消息不带引用片段')
  assert.equal(history[2].content.length, 1500)
  // 之后的追问能接上前面贴的片段（历史里带 quote）
  const payloadWithHistory = buildChatPayload({ question: '追问', messages })
  assert.match(payloadWithHistory.history[0].content, /被引用的那一段/)

  const payload = buildChatPayload({
    question: '  q  '.repeat(2000),
    quote: ' 引用 ',
    docSlug: 'SaaS/下面单',
    searchNotes: false,
    messages,
  })
  assert.equal(payload.question.length, 4000)
  assert.equal(payload.quote, '引用')
  assert.equal(payload.docSlug, 'SaaS/下面单')
  assert.equal(payload.searchNotes, false)
  assert.equal(payload.history.length, 3)
  assert.equal(buildChatPayload({}).docSlug, '')
  assert.equal(buildChatPayload({}).searchNotes, true)
  assert.equal(buildChatPayload({}).webSearch, true)
  assert.equal(buildChatPayload({ webSearch: false }).webSearch, false)

  assert.equal(canAsk({ question: 'q' }), true)
  assert.equal(canAsk({ quote: '片段' }), true)
  assert.equal(canAsk({ docSlug: 'a/b', useCurrentNote: true }), true)
  assert.equal(canAsk({ docSlug: 'a/b', useCurrentNote: false }), false)
  assert.equal(canAsk({}), false)

  assert.equal(effectiveQuestion({ question: ' q ' }), 'q')
  assert.equal(effectiveQuestion({ quote: '片段' }), AI_DEFAULT_QUESTION.quote)
  assert.equal(effectiveQuestion({ docSlug: 'a/b' }), AI_DEFAULT_QUESTION.note)
  assert.equal(effectiveQuestion({ docSlug: 'a/b', useCurrentNote: false }), '')
  assert.equal(AI_QUICK_PROMPTS.length, 3)
  assert.deepEqual(AI_QUICK_PROMPTS.map((q) => q.label), ['总结', '解释', '出题'])
})

/* ---------------- 接口：/api/ai/status、/api/ai/chat（假上游，不花真 token） ---------------- */

function sseResponse(chunks) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function fakeUpstream({ chunks, status = 200, body = '' } = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    if (status !== 200) return new Response(body || '{"error":"boom"}', { status })
    return sseResponse(
      chunks || [
        'data: {"choices":[{"delta":{"content":"额度"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"在业务逻辑那一步校验。"}}]}\n\n',
        'data: [DONE]\n\n',
      ],
    )
  }
  return { fetchImpl, calls }
}

const TEST_AI_PASSWORD = 'test-ai-pass'

function startTestServer(options = {}) {
  const api = createSiteApi({
    rootName: 'notes',
    debounceMs: 80,
    searchImpl: async () => [],
    ...options,
    // 默认开访问密码保护；想试「没设密码」传 env: { AI_ACCESS_PASSWORD: '' } 覆盖
    env: { AI_ACCESS_PASSWORD: TEST_AI_PASSWORD, ...(options.env || {}) },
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

/** 用访问密码换访问令牌 */
async function authToken(baseUrl, password = TEST_AI_PASSWORD) {
  const res = await fetch(`${baseUrl}/api/ai/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  const data = await res.json()
  return data.token
}

function jsonHeaders(token) {
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

test('GET /api/ai/status：有密钥 → available + 模型名（不泄露密钥 / 密码）；没密钥 → available false', async () => {
  const { dir } = makeTempNotes()
  const withKey = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key-123' } })
  const noKey = await startTestServer({ rootDir: dir, env: {} })
  try {
    const res = await fetch(`${withKey.baseUrl}/api/ai/status`)
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.doesNotMatch(text, /test-key-123/, '状态接口不能把密钥带出去')
    assert.doesNotMatch(text, new RegExp(TEST_AI_PASSWORD), '状态接口不能把访问密码带出去')
    const data = JSON.parse(text)
    assert.equal(data.available, true)
    assert.equal(data.model, 'deepseek-flash')
    assert.equal(data.passwordRequired, true)
    assert.equal(data.unlocked, false, '没带令牌就是未解锁')

    const token = await authToken(withKey.baseUrl)
    const unlocked = await (
      await fetch(`${withKey.baseUrl}/api/ai/status`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()
    assert.equal(unlocked.unlocked, true, '带有效令牌 → 已解锁')

    const none = await (await fetch(`${noKey.baseUrl}/api/ai/status`)).json()
    assert.equal(none.available, false)
    assert.equal(none.model, 'deepseek-flash')
  } finally {
    await withKey.close()
    await noKey.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /api/ai/chat：带当前笔记 + 片段 → 假上游收到正确请求，SSE 流回文本与来源', async () => {
  const { dir } = makeTempNotes()
  const upstream = fakeUpstream()
  const server = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key-123' }, fetchImpl: upstream.fetchImpl })
  try {
    const token = await authToken(server.baseUrl)
    const res = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({
        question: '额度校验在哪一步？',
        quote: '校验库存和额度，额度不够就不能下单。',
        docSlug: 'SaaS/出货管理/下面单',
        history: [
          { role: 'user', content: '上一轮问题' },
          { role: 'assistant', content: '上一轮回答' },
        ],
        searchNotes: true,
      }),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/event-stream/)
    const raw = await res.text()

    const { events } = extractSseEvents(raw)
    assert.equal(events[0].event, 'sources')
    assert.equal(events[0].data.sources[0].slug, 'SaaS/出货管理/下面单')
    const deltas = events.filter((ev) => ev.event === 'delta').map((ev) => ev.data.text)
    assert.equal(deltas.join(''), '额度在业务逻辑那一步校验。')
    assert.equal(events[events.length - 1].event, 'done')
    assert.equal(events[events.length - 1].data.model, 'deepseek-flash')

    // 发给 DeepSeek 的请求：地址 / 鉴权 / 模型 / 流式 / 上下文
    assert.equal(upstream.calls.length, 1)
    const call = upstream.calls[0]
    assert.equal(call.url, 'https://api.deepseek.com/chat/completions')
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.headers.Authorization, 'Bearer test-key-123')
    assert.equal(call.body.model, 'deepseek-flash')
    assert.equal(call.body.stream, true)
    assert.deepEqual(call.body.thinking, { type: 'disabled' })
    assert.equal(call.body.messages[0].role, 'system')
    assert.ok(call.body.messages[0].content.startsWith(AI_SYSTEM_PROMPT))
    assert.match(call.body.messages[0].content, /当前时间：/)
    assert.deepEqual(call.body.messages[1], { role: 'user', content: '上一轮问题' })
    const last = call.body.messages[call.body.messages.length - 1].content
    assert.match(last, /【当前笔记】《下面单-淮北》/)
    assert.match(last, /下面单要选分厂/)
    assert.match(last, /【用户粘贴的笔记片段】\n校验库存和额度/)
    assert.match(last, /【问题】\n额度校验在哪一步？/)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /api/ai/chat：参数校验 / 未配密钥 / 上游报错 / 非 POST', async () => {
  const { dir } = makeTempNotes()
  const server = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'test-key-123' }, fetchImpl: fakeUpstream().fetchImpl })
  const noKey = await startTestServer({ rootDir: dir, env: {}, fetchImpl: fakeUpstream().fetchImpl })
  const badUpstream = fakeUpstream({ status: 401, body: '{"error":{"message":"invalid key"}}' })
  const upstreamFails = await startTestServer({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'bad-key' }, fetchImpl: badUpstream.fetchImpl })
  try {
    const token = await authToken(server.baseUrl)
    const badToken = await authToken(upstreamFails.baseUrl)
    const empty = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ question: '   ' }),
    })
    assert.equal(empty.status, 400)
    assert.match((await empty.json()).error, /缺少问题/)

    const badJson = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: 'not json',
    })
    assert.equal(badJson.status, 400)
    assert.match((await badJson.json()).error, /JSON/)

    const wrongMethod = await fetch(`${server.baseUrl}/api/ai/chat`)
    assert.equal(wrongMethod.status, 405)

    const missingKey = await fetch(`${noKey.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '你好' }),
    })
    assert.equal(missingKey.status, 503)
    assert.match((await missingKey.json()).error, /DEEPSEEK_API_KEY/)

    const upstreamError = await fetch(`${upstreamFails.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(badToken),
      body: JSON.stringify({ question: '你好' }),
    })
    assert.equal(upstreamError.status, 502)
    assert.match((await upstreamError.json()).error, /密钥无效/)
    assert.equal(badUpstream.calls[0].body.model, 'deepseek-flash')
  } finally {
    await server.close()
    await noKey.close()
    await upstreamFails.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createAiHandler：客户端断开能中止对话（不泄漏上游连接）', async () => {
  const { dir } = makeTempNotes()
  let aborted = false
  const fetchImpl = (url, init) => {
    init.signal.addEventListener('abort', () => {
      aborted = true
    })
    return new Promise((resolve, reject) => {
      // 迟迟不返回：靠客户端断开触发 abort
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
  }
  const handler = createAiHandler({ rootDir: dir, env: { DEEPSEEK_API_KEY: 'k', AI_ACCESS_PASSWORD: 'pw' }, fetchImpl, searchImpl: async () => [] })
  const server = http.createServer((req, res) => handler.handleChat(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const req = http.request(`http://127.0.0.1:${port}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${createAiToken('pw')}` },
    })
    req.on('error', () => {})
    req.end(JSON.stringify({ question: '会卡住的请求' }))
    await new Promise((resolve) => setTimeout(resolve, 150))
    req.destroy()
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(aborted, true, '客户端断开后应 abort 上游请求')
    assert.equal(handler.status().available, true)
  } finally {
    handler.close()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------- 当前时间 / 联网搜索 ---------------- */

test('describeNow：把服务器时间（北京时间）算成「日期 + 星期 + 时分」，不问模型猜今天', () => {
  // 2026-12-29 12:05 UTC = 北京时间 20:05，星期二
  const line = describeNow(new Date('2026-12-29T12:05:00Z'))
  assert.equal(line, '2026-12-29 星期二 20:05（北京时间）')
  // 跨日：UTC 16:30 = 北京次日 00:30，星期三
  assert.equal(describeNow(new Date('2026-12-29T16:30:00Z')), '2026-12-30 星期三 00:30（北京时间）')
  // 周日
  assert.match(describeNow(new Date('2027-01-03T02:00:00Z')), /2027-01-03 星期日 10:00/)
  assert.equal(describeNow(new Date('not a date')), '')
})

test('buildSearchQuery：问日期不搜网；只让「总结一段」就去搜那段；真问题搜问题本身', () => {
  assert.equal(buildSearchQuery({ question: '今天星期几？' }), '')
  assert.equal(buildSearchQuery({ question: '现在几点了' }), '')
  assert.equal(buildSearchQuery({ question: '请问今天周几' }), '')
  assert.equal(buildSearchQuery({ question: '请总结这段内容，分点提炼要点。', quote: '   分厂提交验收单后……  ' }), '分厂提交验收单后……')
  assert.equal(buildSearchQuery({ question: '请解释这段内容', quote: '' }), '请解释这段内容')
  assert.equal(buildSearchQuery({ question: 'DeepSeek 最近发布了什么新模型？一句话概括，并说明出自哪个网站。' }), 'DeepSeek 最近发布了什么新模型？一句话概括，并说明出自哪个网站。')
  assert.equal(buildSearchQuery({ question: '额度校验在哪一步？', quote: '一段笔记' }), '额度校验在哪一步？')
  assert.equal(buildSearchQuery({ quote: '只有粘贴的一段内容' }), '只有粘贴的一段内容')
  assert.equal(buildSearchQuery({}), '')
  assert.ok(buildSearchQuery({ question: '问'.repeat(300) }).length <= 100)
})

test('parseBingRss / decodeXmlEntities：解出标题、链接、摘要、站点，过滤非法项', () => {
  assert.equal(decodeXmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &#x4e2d;'), 'a & b <c> "d" \'e\' 中')
  assert.equal(decodeXmlEntities('<![CDATA[<b>粗体</b> & 符号]]>'), '<b>粗体</b> & 符号')
  assert.equal(stripHtml('  <strong>标题</strong>\n 内容 '), '标题 内容')

  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>DeepSeek &amp; 模型</title><link>https://www.deepseek.com/news/x</link><description>&lt;p&gt;介绍&lt;/p&gt;</description></item>
    <item><title>没有链接</title><description>跳过</description></item>
    <item><title>坏链接</title><link>javascript:alert(1)</link></item>
    <item><title>第二条</title><link>https://zhuanlan.zhihu.com/p/1</link><description>知乎摘要</description></item>
  </channel></rss>`
  const items = parseBingRss(xml, 5)
  assert.equal(items.length, 2)
  assert.deepEqual(items[0], { title: 'DeepSeek & 模型', url: 'https://www.deepseek.com/news/x', snippet: '介绍', site: 'deepseek.com' })
  assert.equal(items[1].site, 'zhuanlan.zhihu.com')
  assert.deepEqual(parseBingRss('', 5), [])
  assert.equal(parseBingRss(xml, 1).length, 1)
})

test('webSearch：拼 Bing RSS 地址、带浏览器 UA；失败 / 非 2xx 返回空数组不抛错', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, init })
    return new Response('<rss><channel><item><title>T</title><link>https://a.example/x</link><description>D</description></item></channel></rss>', { status: 200 })
  }
  const results = await webSearch('DeepSeek flash', { fetchImpl })
  assert.equal(results.length, 1)
  assert.equal(results[0].url, 'https://a.example/x')
  assert.match(seen[0].url, /^https:\/\/www\.bing\.com\/search\?format=rss&q=DeepSeek%20flash$/)
  assert.match(seen[0].init.headers['User-Agent'], /Mozilla\/5\.0/)
  assert.equal(seen[0].init.signal instanceof AbortSignal, true)

  assert.deepEqual(await webSearch('x', { fetchImpl: async () => new Response('nope', { status: 503 }) }), [])
  assert.deepEqual(
    await webSearch('x', {
      fetchImpl: async () => {
        throw new Error('boom')
      },
    }),
    [],
  )
  assert.deepEqual(await webSearch('   ', { fetchImpl }), [])
})

test('normalizeWebResults / formatWebResults / buildMessages：搜索结果进提示词并成为带 url 的来源', () => {
  const raw = [
    { title: ' 标题一 ', url: 'https://a.example/x', snippet: '摘要一' },
    { title: '重复', url: 'https://a.example/x' },
    { title: '', url: 'https://b.example' },
    { title: '非法', url: 'javascript:alert(1)' },
    { title: '标题二', url: 'https://www.b.example/y', snippet: '摘要二', site: '自定义站' },
    null,
  ]
  const cleaned = normalizeWebResults(raw)
  assert.equal(cleaned.length, 2)
  assert.equal(cleaned[0].site, 'a.example')
  assert.equal(cleaned[1].site, '自定义站')
  assert.equal(normalizeWebResults('nope').length, 0)

  const block = formatWebResults(cleaned)
  assert.match(block, /【联网搜索结果】/)
  assert.match(block, /\[1\] 标题一（a\.example）\n    摘要一\n    https:\/\/a\.example\/x/)
  assert.equal(formatWebResults([]), '')

  const built = buildMessages({
    question: 'DeepSeek 最新模型是什么？',
    webResults: cleaned,
    now: new Date('2026-12-29T07:05:00Z'),
  })
  const last = built.messages[built.messages.length - 1].content
  assert.match(last, /【联网搜索结果】/)
  assert.match(last, /\[2\] 标题二/)
  assert.match(built.messages[0].content, /当前时间：2026-12-29 星期二 15:05（北京时间）/)
  const webSources = built.sources.filter((s) => s.role === 'web')
  assert.equal(webSources.length, 2)
  assert.equal(webSources[0].url, 'https://a.example/x')
  assert.equal(webSources[0].site, 'a.example')
  assert.equal(built.webResults.length, 2)
})

test('POST /api/ai/chat：默认联网搜索 → 搜索结果进提示词、SSE sources 带 web 信息', async () => {
  const { dir } = makeTempNotes()
  const upstream = fakeUpstream()
  const searchCalls = []
  const searchImpl = async (query, opts) => {
    searchCalls.push({ query, opts })
    return [
      { title: 'DeepSeek 官网', url: 'https://www.deepseek.com/news/x', snippet: '最新消息', site: 'deepseek.com' },
      { title: '知乎讨论', url: 'https://zhuanlan.zhihu.com/p/1', snippet: '讨论摘要' },
    ]
  }
  const server = await startTestServer({
    rootDir: dir,
    env: { DEEPSEEK_API_KEY: 'test-key-123' },
    fetchImpl: upstream.fetchImpl,
    searchImpl,
  })
  try {
    const token = await authToken(server.baseUrl)
    const res = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ question: 'DeepSeek 最近发布什么新模型？' }),
    })
    assert.equal(res.status, 200)
    const { events } = extractSseEvents(await res.text())
    const src = events.find((e) => e.event === 'sources')
    assert.deepEqual(src.data.web, { query: 'DeepSeek 最近发布什么新模型？', count: 2 })
    const webSources = src.data.sources.filter((s) => s.role === 'web')
    assert.equal(webSources.length, 2)
    assert.equal(webSources[0].url, 'https://www.deepseek.com/news/x')
    assert.equal(webSources[1].site, 'zhuanlan.zhihu.com')

    assert.equal(searchCalls.length, 1)
    assert.equal(searchCalls[0].query, 'DeepSeek 最近发布什么新模型？')
    const prompt = upstream.calls[0].body.messages[upstream.calls[0].body.messages.length - 1].content
    assert.match(prompt, /【联网搜索结果】/)
    assert.match(prompt, /\[1\] DeepSeek 官网（deepseek\.com）\n    最新消息\n    https:\/\/www\.deepseek\.com\/news\/x/)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /api/ai/chat：webSearch=false 不搜网；搜索抛错不影响回答；问日期不搜网', async () => {
  const { dir } = makeTempNotes()
  const upstream = fakeUpstream()
  let searchCount = 0
  const searchImpl = async () => {
    searchCount += 1
    throw new Error('搜索服务挂了')
  }
  const server = await startTestServer({
    rootDir: dir,
    env: { DEEPSEEK_API_KEY: 'test-key-123' },
    fetchImpl: upstream.fetchImpl,
    searchImpl,
  })
  try {
    const token = await authToken(server.baseUrl)
    const off = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ question: '随便问点', webSearch: false }),
    })
    assert.equal(off.status, 200)
    const offEvents = extractSseEvents(await off.text()).events
    assert.equal(offEvents.find((e) => e.event === 'sources').data.web, null)
    assert.equal(searchCount, 0)
    assert.doesNotMatch(upstream.calls[0].body.messages.at(-1).content, /联网搜索结果/)

    // 搜索抛错：依旧 200 流式回答，web.count=0，提示词里没有搜索结果
    const fail = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ question: '今天的新闻' }),
    })
    assert.equal(fail.status, 200)
    const failEvents = extractSseEvents(await fail.text()).events
    assert.deepEqual(failEvents.find((e) => e.event === 'sources').data.web, { query: '今天的新闻', count: 0 })
    assert.equal(failEvents.some((e) => e.event === 'delta'), true)
    assert.equal(searchCount, 1)
    assert.doesNotMatch(upstream.calls[1].body.messages.at(-1).content, /联网搜索结果/)

    // 问「今天星期几」：不搜网，但 system 里带当前时间
    const timeAsk = await fetch(`${server.baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ question: '今天星期几？' }),
    })
    assert.equal(timeAsk.status, 200)
    const timeEvents = extractSseEvents(await timeAsk.text()).events
    assert.equal(timeEvents.find((e) => e.event === 'sources').data.web, null)
    assert.equal(searchCount, 1, '问日期不需要搜网')
    assert.match(upstream.calls[2].body.messages[0].content, /当前时间：\d{4}-\d{2}-\d{2} 星期[日一二三四五六]/)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------- AI 回答的 Markdown 渲染 / 会话缓存 ---------------- */

test('renderAnswerHtml：回答里的 Markdown 渲成 HTML（粗体 / 列表 / 表格 / 代码），原始 HTML 被转义', () => {
  const html = renderAnswerHtml('**一句话总结**：今天星期二\n\n- 第一点\n- 第二点\n\n### 小标题\n\n| 列 | 值 |\n|---|---|\n| a | 1 |\n\n```js\nconst a = 1\n```')
  assert.match(html, /<strong>一句话总结<\/strong>/)
  assert.match(html, /<ul>[\s\S]*<li>第一点<\/li>/)
  assert.match(html, /<h3[^>]*>小标题<\/h3>/)
  assert.match(html, /<table>/)
  assert.match(html, /<div class="code-block">/)
  assert.doesNotMatch(html, /\*\*一句话总结\*\*/)

  // 原始 HTML 不会当成标签（html:false）→ <script> 被转义
  const danger = renderAnswerHtml('<script>alert(1)</script> <img src=x onerror=alert(1)>')
  assert.doesNotMatch(danger, /<script/i)
  assert.doesNotMatch(danger, /<img/i)
  assert.match(danger, /&lt;script&gt;/)

  // javascript: 链接被 markdown-it 拦（不生成 href="javascript:"）
  const link = renderAnswerHtml('[点我](javascript:alert(1))')
  assert.doesNotMatch(link, /href="javascript:/i)
  // 外链自动新窗口
  assert.match(renderAnswerHtml('[DeepSeek](https://www.deepseek.com/)'), /target="_blank"/)
  // 缓存：同一段文本两次返回同一个字符串；空文本返回 ''
  assert.equal(renderAnswerHtml('**a**'), renderAnswerHtml('**a**'))
  assert.equal(renderAnswerHtml('   '), '')
})

test('会话缓存：存 / 读 localStorage（blog-ai-chat），丢出错与空消息、限条数与长度、坏数据不炸', () => {
  assert.equal(AI_CHAT_STORAGE_KEY, 'blog-ai-chat')
  const mem = () => {
    const data = {}
    return {
      data,
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => {
        data[k] = String(v)
      },
      removeItem: (k) => {
        delete data[k]
      },
    }
  }

  const messages = [
    { id: 'x', role: 'user', content: '今天星期几？', quote: '引用', sources: [], web: null, streaming: true, error: '' },
    {
      id: 'y',
      role: 'assistant',
      content: '今天是 **星期二**。',
      quote: '',
      sources: [
        { slug: 'a/b', title: '笔记', path: 'a/b.md', url: '', site: '', role: 'current' },
        { slug: '', title: '网页', path: '', url: 'https://e.com', site: 'e.com', role: 'web' },
        { bad: true },
      ],
      web: { query: '今天星期几', count: 0 },
      streaming: false,
      error: '',
    },
    { id: 'z', role: 'assistant', content: '', error: '超时了' },
    { id: 'w', role: 'assistant', content: '' },
  ]
  const pruned = pruneStoredMessages(messages)
  assert.equal(pruned.length, 2)
  assert.equal(pruned[0].role, 'user')
  assert.equal('streaming' in pruned[0], false, '不存流式标记')
  assert.equal(pruned[1].sources.length, 2)
  assert.equal(pruned[1].sources[1].url, 'https://e.com')
  assert.deepEqual(pruned[1].web, { query: '今天星期几', count: 0 })

  const storage = mem()
  assert.equal(saveStoredMessages(storage, messages), true)
  assert.ok(AI_CHAT_STORAGE_KEY in storage.data)
  const loaded = loadStoredMessages(storage)
  assert.equal(loaded.length, 2)
  assert.equal(loaded[1].content, '今天是 **星期二**。')

  // 空会话 → 删键
  saveStoredMessages(storage, [])
  assert.equal(AI_CHAT_STORAGE_KEY in storage.data, false)
  assert.deepEqual(loadStoredMessages(storage), [])

  // 坏 JSON / 非法结构 / 无 storage 都不抛错
  storage.setItem(AI_CHAT_STORAGE_KEY, '{not json')
  assert.deepEqual(loadStoredMessages(storage), [])
  storage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify([{ role: 'system', content: 'x' }]))
  assert.deepEqual(loadStoredMessages(storage), [])
  storage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify({ messages: [{ role: 'user', content: '裸数组包裹' }] }))
  assert.equal(loadStoredMessages(storage).length, 1)
  assert.deepEqual(loadStoredMessages(null), [])
  assert.equal(saveStoredMessages(null, messages), false)
  assert.doesNotThrow(() => clearStoredMessages(storage))
  assert.equal(AI_CHAT_STORAGE_KEY in storage.data, false)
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
  assert.deepEqual(loadStoredMessages(broken), [])
  assert.equal(saveStoredMessages(broken, messages), false)
  assert.doesNotThrow(() => clearStoredMessages(broken))

  // 条数上限：只留最后 AI_STORED_MAX 条
  const many = Array.from({ length: AI_STORED_MAX + 15 }, (_, i) => ({ role: 'user', content: `第${i}条` }))
  const kept = pruneStoredMessages(many)
  assert.equal(kept.length, AI_STORED_MAX)
  assert.equal(kept[kept.length - 1].content, `第${AI_STORED_MAX + 14}条`)
})

/* ---------------- 守卫：密钥不进仓库 / 界面接线 ---------------- */

test('密钥只进 gitignored 的 .env：.gitignore 忽略 .env、.env.example 是空模板、源码里没有硬编码 sk-', () => {
  const gitignore = read('.gitignore')
  assert.match(gitignore, /^\.env$/m)
  assert.match(gitignore, /^!\.env\.example$/m)
  const example = read('.env.example')
  assert.match(example, /DEEPSEEK_API_KEY=/)
  assert.match(example, /DEEPSEEK_MODEL=deepseek-flash/)
  assert.match(example, /^AI_ACCESS_PASSWORD=$/m, '.env.example 只给 AI_ACCESS_PASSWORD 空占位')
  assert.doesNotMatch(example, /sk-[A-Za-z0-9]{10,}/, '.env.example 只能是空模板')
  for (const file of ['server/ai.mjs', 'server/env.mjs', 'server/api.mjs', 'src/ai.js', 'src/lib/ai.js', 'src/components/AiAssistant.vue', 'README.md', 'AGENTS.md']) {
    assert.doesNotMatch(read(file), /sk-[A-Za-z0-9]{16,}/, `${file} 里不能出现真实密钥`)
  }
})

test('接线：App 挂上 AiAssistant，api 暴露 /api/ai/*，回答用 markdown.js 渲染 + 会话本地缓存 + 访问密码锁屏', () => {
  const app = read('src/App.vue')
  const api = read('server/api.mjs')
  const component = read('src/components/AiAssistant.vue')
  const frontAi = read('src/ai.js')
  assert.match(app, /import AiAssistant from '\.\/components\/AiAssistant\.vue'/)
  assert.match(app, /<AiAssistant :doc="currentDoc" \/>/)
  assert.match(api, /if \(url === '\/api\/ai\/status'\) return ai\.handleStatus\(req, res\)/)
  assert.match(api, /if \(url === '\/api\/ai\/auth'\)/)
  assert.match(api, /return ai\.handleAuth\(req, res\)/)
  assert.match(api, /if \(url === '\/api\/ai\/chat'\)/)
  assert.match(api, /return ai\.handleChat\(req, res\)/)
  // 访问密码：前端请求带 Bearer 令牌，锁屏用 type="password" 输入框，解锁换令牌存本地
  assert.match(frontAi, /Authorization = `Bearer \$\{token\}`/)
  assert.match(frontAi, /export async function unlockAi\(password\)/)
  assert.match(frontAi, /fetch\('\/api\/ai\/auth'/)
  assert.match(component, /import \{[\s\S]*unlockAi[\s\S]*\} from '\.\.\/ai\.js'/)
  assert.match(component, /type="password"/)
  assert.match(component, /class="ai-lock"/)
  assert.match(component, /输入访问密码/)
  assert.match(component, /AI_ACCESS_PASSWORD/)
  assert.match(component, /saveStoredToken\(tokenStorage\(\), result\.token\)/)
  assert.match(component, /clearStoredToken\(tokenStorage\(\)\)/)
  assert.match(component, /token: readToken\(\)/)
  assert.match(component, /result\.unauthorized/)
  assert.match(component, /@click="lock"/)

  // 回答渲染：只允许这一处 v-html，而且内容必须来自 renderAnswerHtml（markdown.js，html:false）
  assert.equal((component.match(/\sv-html\s*=/g) || []).length, 1, '只允许在 AI 回答的 markdown 渲染上用一次 v-html')
  assert.match(component, /v-html="renderAnswerHtml\(msg\.content\)"/)
  assert.match(component, /class="ai-msg-md ai-md markdown-body"/)
  assert.doesNotMatch(component, /innerHTML/)
  assert.match(component, /import \{[\s\S]*renderAnswerHtml[\s\S]*\} from '\.\.\/lib\/ai\.js'/)
  const libAi = read('src/lib/ai.js')
  assert.match(libAi, /import \{ renderMarkdown \} from '\.\/markdown\.js'/)
  assert.match(libAi, /const html = renderMarkdown\(source\)\.html/)
  // 会话缓存：挂载时读回、变化 / 结束时写入、清空时删掉
  assert.match(component, /loadStoredMessages\(chatStorage\(\)\)/)
  assert.match(component, /saveStoredMessages\(chatStorage\(\), messages\.value\)/)
  assert.match(component, /clearStoredMessages\(chatStorage\(\)\)/)
  assert.match(component, /restoreChat\(\)/)
  assert.match(component, /stored\.map\(\(m\) => \(\{ \.\.\.m, id: nextId\(\)/)
  assert.match(component, /import \{[\s\S]*fetchAiStatus, streamChat[\s\S]*\} from '\.\.\/ai\.js'/)
  assert.match(component, /fetchAiStatus\(readToken\(\)\)/)
  assert.match(component, /streamChat\(payload, \{/)
  assert.match(component, /class="ai-fab"/)
  assert.match(component, /class="ai-panel"/)
  assert.match(component, /aria-label="AI 助手"/)
  assert.match(component, /class="ai-quote-input"/)
  assert.match(component, /读取选中/)
  assert.match(component, /v-model="webSearch"/)
  assert.match(component, /<span>联网搜索<\/span>/)
  assert.match(component, /webSearch: webSearch\.value/)
  assert.match(component, /class="ai-web"/)
  assert.match(component, /联网检索：\{\{ msg\.web\.query \}\}/)
  assert.match(component, /:target="src\.url \? '_blank' : undefined"/)
  assert.match(component, /v-for="src in msg\.sources"/)
  assert.match(component, /buildDocHref\(src\.slug\)/)
  // 图标都是内联 SVG（stroke 1.7 系），不用 emoji
  assert.doesNotMatch(component, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
  assert.doesNotMatch(component, /stroke-width="(?!1\.[789]|2")/)
  assert.match(component, /<svg[\s\S]*stroke-width="1\.7"/s)
  // 样式：浮动按钮与抽屉走令牌，面板右对齐、可滚动；回答区有紧凑的 markdown 排版；锁屏样式走令牌
  const styles = read('src/styles.css')
  assert.match(styles, /\.ai-fab\s*\{[^}]*position:\s*fixed/s)
  assert.match(styles, /\.ai-panel\s*\{[^}]*position:\s*fixed/s)
  assert.match(styles, /\.ai-panel\.open\s*\{[^}]*transform:\s*none/s)
  assert.match(styles, /\.ai-md\s*\{[^}]*font-size:\s*13\.5px/s)
  assert.match(styles, /\.ai-md h2::after\s*\{[^}]*content:\s*none/s)
  assert.match(styles, /\.ai-lock\s*\{[^}]*flex:\s*1/s)
  assert.match(styles, /\.ai-lock-input\s*\{[^}]*border-radius:\s*var\(--r-sm\)/s)
  assert.match(styles, /\.ai-status-locked\s*\{[^}]*color:/s)
})

test('右下角 AI 按钮是纯图标（无文字说明），方形按钮 + 无障碍名称走 aria-label', () => {
  const component = read('src/components/AiAssistant.vue')
  const styles = read('src/styles.css')
  const fab = component.match(/<button[^>]*class="ai-fab"[\s\S]*?<\/button>/)
  assert.ok(fab, '要能找到 .ai-fab 按钮')
  const fabHtml = fab[0]
  // 只画 SVG 图标：没有 <span>/文字节点，也没有「AI 助手」可见文案
  assert.match(fabHtml, /<svg class="ai-fab-icon"/)
  assert.doesNotMatch(fabHtml, /<span[\s>]/, '按钮里不允许再有文字 span')
  assert.doesNotMatch(fabHtml, />\s*AI 助手\s*</, '按钮里不允许出现可见文字「AI 助手」')
  assert.equal(fabHtml.replace(/<[^>]+>/g, '').trim(), '', '按钮内不能有文本节点（纯图标）')
  // 名称留给读屏 / 悬停提示
  assert.match(fabHtml, /aria-label="AI 助手"/)
  assert.match(fabHtml, /title="AI 助手/)
  // 方形图标按钮：宽高相等、内边距 0、图标居中（桌面 38、窄屏 34）
  const base = styles.match(/\.ai-fab\s*\{[^}]*\}/s)
  assert.ok(base, '要能找到 .ai-fab 基础样式')
  assert.match(base[0], /width:\s*38px/)
  assert.match(base[0], /height:\s*38px/)
  assert.match(base[0], /padding:\s*0;/)
  assert.match(base[0], /justify-content:\s*center/)
  assert.doesNotMatch(base[0], /padding:\s*0\s+\d/, '不再是左右留白的文字按钮')
  const mobile = styles.match(/@media \(max-width: 720px\) \{[\s\S]*?\.ai-fab\s*\{[^}]*\}/s)
  assert.ok(mobile, '窄屏要能找到 .ai-fab 覆盖样式')
  const mobileBlock = mobile[0].slice(mobile[0].lastIndexOf('.ai-fab'))
  assert.match(mobileBlock, /width:\s*34px/)
  assert.match(mobileBlock, /height:\s*34px/)
  assert.doesNotMatch(mobileBlock, /padding:\s*0\s+\d/)
})
