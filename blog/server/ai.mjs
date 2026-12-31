/**
 * AI 助手后端（DeepSeek / OpenAI 兼容接口）：
 *   GET  /api/ai/status  → { available, passwordRequired, unlocked, model, apiBase }（密钥只看有没有，不外泄）
 *   POST /api/ai/auth    → { ok, token, expiresAt }（用 blog/.env 的 AI_ACCESS_PASSWORD 换访问令牌）
 *   POST /api/ai/chat    → SSE：event: sources → delta… → done（出错发 event: error；需要访问令牌）
 *
 * 约定：
 * - 密钥只从服务端读（进程环境变量 → blog/.env 的 DEEPSEEK_API_KEY），前端永远拿不到；
 * - 开放公网防别人蹭用：必须配 AI_ACCESS_PASSWORD（没配 = AI 助手锁定不可用），
 *   前端拿密码换无状态 HMAC 令牌（有效期 7 天），/api/ai/chat 只认令牌；
 *   同一 IP 连续输错多次会被临时限流，避免暴力猜密码；

 * - 每次请求都现扫 notes/（和 /api/site 一样不缓存），挑出「当前笔记 + 相关笔记片段」当上下文；
 * - 用户粘贴 / 选中的片段、最近几轮对话一并带给模型；流式返回，客户端断开就中止上游请求。
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { scanNotesDir } from './content.mjs'
import { readDotEnvFile } from './env.mjs'
import { webSearch } from './search.mjs'
import { parsePost } from '../src/lib/posts.js'

export const DEFAULT_AI_MODEL = 'deepseek-flash'
export const DEFAULT_AI_BASE = 'https://api.deepseek.com'
export const MAX_BODY_BYTES = 256 * 1024
export const AI_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const AUTH_MAX_ATTEMPTS = 8
export const AUTH_WINDOW_MS = 10 * 60 * 1000
const AUTH_BODY_LIMIT = 4 * 1024

const MAX_QUESTION_CHARS = 4000
const MAX_QUOTE_CHARS = 8000
const MAX_HISTORY_MESSAGES = 8
const MAX_HISTORY_CHARS = 2000
const MAX_CURRENT_CHARS = 6000
const MAX_SNIPPET_CHARS = 1400
const MAX_RELATED_NOTES = 3
const MAX_WEB_RESULTS = 5
const REQUEST_TIMEOUT_MS = 120000
const AI_TIME_ZONE = 'Asia/Shanghai'
const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

export const AI_SYSTEM_PROMPT = `你是个人知识库「notes」里的 AI 助手，帮用户读笔记、答疑。
规则：
1. 下面会给你用户笔记里的内容（当前笔记 / 相关笔记 / 用户粘贴的片段），优先依据这些内容回答；引用时写清出自哪篇笔记（用《标题》）。
2. 笔记里没有的内容，可以用下面的【联网搜索结果】（如果有）回答，并说明来自网络 / 哪个网站；不要编造链接、数字或结论，不确定就说不确定。
3. 涉及「今天 / 现在 / 最近 / 星期几 / 几号」的问题，一律以系统给的「当前时间」为准。
4. 用户让你总结、解释、出题、检查逻辑时照着做；回答用中文，简洁、分点，不要堆废话。
5. 用户只贴了一段内容让你总结时，以那段内容为核心，不要硬扯笔记里的其它东西。`

/**
 * 当前时间（默认北京时间）→ `2026-12-29 星期二 15:13（北京时间）`。
 * 模型不知道「今天」是哪天，必须把服务器时间带给它，才能回答星期几 / 今天几号。
 */
export function describeNow(now = new Date(), timeZone = AI_TIME_ZONE) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return ''
  let parts
  try {
    parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date)
  } catch {
    return ''
  }
  const get = (type) => {
    const hit = parts.find((part) => part.type === type)
    return hit ? hit.value : ''
  }
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const hour = get('hour')
  const minute = get('minute')
  const weekday = WEEKDAY_NAMES[new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay()] || ''
  const label = timeZone === AI_TIME_ZONE ? '北京时间' : timeZone
  return `${year}-${month}-${day} ${weekday} ${hour}:${minute}（${label}）`
}

/** 读 AI 配置：进程环境变量优先，其次 blog/.env；都读不到 apiKey 时 available=false。 */
export function resolveAiConfig(options = {}) {
  const env = options.env ?? process.env
  const fileEnv = options.envFile ? readDotEnvFile(options.envFile) : {}
  const pick = (name) => {
    const fromEnv = env[name]
    if (fromEnv !== undefined && String(fromEnv).trim()) return String(fromEnv).trim()
    const fromFile = fileEnv[name]
    return fromFile !== undefined ? String(fromFile).trim() : ''
  }
  const apiKey = options.apiKey !== undefined ? String(options.apiKey ?? '').trim() : pick('DEEPSEEK_API_KEY')
  const apiBase = String(options.apiBase ?? pick('DEEPSEEK_API_BASE') ?? '').trim()
  const model = String(options.model ?? pick('DEEPSEEK_MODEL') ?? '').trim()
  const accessPassword =
    options.accessPassword !== undefined ? String(options.accessPassword ?? '').trim() : pick('AI_ACCESS_PASSWORD')
  return {
    apiKey,
    accessPassword,
    apiBase: (apiBase || DEFAULT_AI_BASE).replace(/\/+$/, ''),
    model: model || DEFAULT_AI_MODEL,
    temperature: 0.3,
    maxTokens: 2048,
    timeoutMs: REQUEST_TIMEOUT_MS,
  }
}

/* ---------------- 访问密码 / 访问令牌（无状态，改密码即全部失效） ---------------- */

function sha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest()
}

/** 恒定时间比较访问密码（空密码永远不算匹配）。 */
export function passwordMatches(expected, candidate) {
  const a = String(expected ?? '')
  const b = String(candidate ?? '')
  if (!a || !b) return false
  return crypto.timingSafeEqual(sha256(a), sha256(b))
}

function tokenSignature(password, expiresAt) {
  return crypto.createHmac('sha256', String(password)).update(`blog-ai-auth:v1:${expiresAt}`).digest('base64url')
}

/** 生成访问令牌：`<过期毫秒时间戳>.<HMAC 签名>`（HMAC 的 key 就是访问密码，改密码旧令牌自动失效）。 */
export function createAiToken(password, now = Date.now(), ttlMs = AI_TOKEN_TTL_MS) {
  const secret = String(password ?? '')
  if (!secret) return ''
  const expiresAt = now + ttlMs
  return `${expiresAt}.${tokenSignature(secret, expiresAt)}`
}

/** 校验访问令牌：格式 / 签名 / 是否过期。 */
export function verifyAiToken(password, token, now = Date.now()) {
  const secret = String(password ?? '')
  if (!secret || typeof token !== 'string') return false
  const dot = token.indexOf('.')
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return false
  const expiresAt = Number(token.slice(0, dot))
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return false
  const given = Buffer.from(token.slice(dot + 1))
  const expected = Buffer.from(tokenSignature(secret, expiresAt))
  if (given.length !== expected.length) return false
  return crypto.timingSafeEqual(given, expected)
}

/** 从请求头取 `Authorization: Bearer <token>`。 */
export function readBearerToken(req) {
  const raw = (req && req.headers && req.headers.authorization) || ''
  const match = /^Bearer\s+(.+)$/i.exec(String(raw).trim())
  return match ? match[1].trim() : ''
}

/** 扫 notes/ → 每条笔记的纯文本索引（只给 AI 用，不做 HTML 渲染缓存）。 */
export function loadNotesIndex(rootDir) {
  const { files } = scanNotesDir(rootDir)
  return files
    .map((file) => parsePost(file.path, file.raw, { fallbackDate: file.mtime }))
    .filter((post) => !post.draft)
    .map((post) => ({
      slug: post.slug,
      path: post.path,
      title: post.title,
      date: post.date,
      tags: post.tags,
      summary: post.summary,
      plainText: post.plainText,
    }))
}

/** 截断文本（保留开头 max 个字符）。 */
export function clipText(text, max) {
  const s = String(text ?? '').trim()
  return s.length > max ? s.slice(0, max) : s
}

/** 把问题拆成检索词：英文 / 数字按词，中文按二元组（单字保留）。 */
export function extractTerms(text) {
  const clean = String(text ?? '').toLowerCase()
  const terms = new Set()
  for (const word of clean.match(/[a-z0-9][a-z0-9._-]*/g) || []) {
    if (word.length >= 2) terms.add(word)
  }
  for (const run of clean.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) {
      terms.add(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) terms.add(run.slice(i, i + 2))
  }
  return [...terms]
}

/** 笔记与问题的相关度：标题 > 标签 > 目录路径 > 正文。 */
export function scoreNote(note, terms) {
  if (!terms.length) return 0
  const title = String(note.title ?? '').toLowerCase()
  const tags = (note.tags || []).join(' ').toLowerCase()
  const pathText = String(note.path ?? '').toLowerCase()
  const body = String(note.plainText ?? '').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 6
    if (tags.includes(term)) score += 3
    if (pathText.includes(term)) score += 2
    if (body.includes(term)) score += 1
  }
  return score
}

/** 取正文里围绕命中词的片段（找不到命中就取开头）。 */
export function buildSnippet(plainText, terms, maxChars = MAX_SNIPPET_CHARS) {
  const text = String(plainText ?? '')
  if (text.length <= maxChars) return text.trim()
  const lower = text.toLowerCase()
  let index = -1
  for (const term of terms) {
    const at = lower.indexOf(term)
    if (at >= 0 && (index < 0 || at < index)) index = at
  }
  if (index < 0) return `${text.slice(0, maxChars).trim()}…`
  const start = Math.max(0, index - Math.floor(maxChars * 0.2))
  const end = Math.min(text.length, start + maxChars)
  const head = start > 0 ? '…' : ''
  const tail = end < text.length ? '…' : ''
  return `${head}${text.slice(start, end).trim()}${tail}`
}

/**
 * 挑上下文：当前笔记（整篇节选）+ 与问题最相关的几篇笔记片段。
 * @returns {{ sources: Array<{slug:string,title:string,path:string,role:string}>, blocks: Array<{heading:string,text:string}> }}
 */
export function selectContext({ notes = [], question = '', quote = '', docSlug = '', searchNotes = true } = {}) {
  const list = Array.isArray(notes) ? notes : []
  const current = docSlug ? list.find((note) => note.slug === docSlug) || null : null
  const terms = extractTerms(`${question}\n${quote}`)
  const sources = []
  const blocks = []

  if (current) {
    sources.push({ slug: current.slug, title: current.title, path: current.path, role: 'current' })
    blocks.push({
      heading: `【当前笔记】《${current.title}》（${current.path}）`,
      text: clipText(current.plainText, MAX_CURRENT_CHARS),
    })
  }

  if (searchNotes !== false) {
    const ranked = list
      .filter((note) => !current || note.slug !== current.slug)
      .map((note) => ({ note, score: scoreNote(note, terms) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (a.note.title < b.note.title ? -1 : a.note.title > b.note.title ? 1 : 0))
      .slice(0, MAX_RELATED_NOTES)
    for (const { note } of ranked) {
      sources.push({ slug: note.slug, title: note.title, path: note.path, role: 'related' })
      blocks.push({
        heading: `【相关笔记】《${note.title}》（${note.path}）`,
        text: buildSnippet(note.plainText, terms, MAX_SNIPPET_CHARS),
      })
    }
  }

  return { sources, blocks }
}

/** 问题归一：没写问题但有片段 / 当前笔记时，给一个默认的「总结」指令。 */
export function normalizeQuestion({ question, quote, docSlug } = {}) {
  const q = clipText(question, MAX_QUESTION_CHARS)
  if (q) return q
  if (String(quote ?? '').trim()) return '请总结这段内容，提炼要点。'
  if (String(docSlug ?? '').trim()) return '请总结当前这篇笔记，提炼要点。'
  return ''
}

/** 裁剪历史对话：只留 user / assistant，最近 8 条、每条最多 2000 字。 */
export function normalizeHistory(history) {
  if (!Array.isArray(history)) return []
  return history
    .filter(
      (item) =>
        item &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string' &&
        item.content.trim() &&
        !item.error,
    )
    .slice(-MAX_HISTORY_MESSAGES)
    .map((item) => ({ role: item.role, content: clipText(item.content, MAX_HISTORY_CHARS) }))
}

/** 任务指令词（总结 / 解释 / 出题…）：带这些词又很短的问题，更像是对着片段下指令 */
const TASK_WORD_RE = /总结|概括|提炼|解释|讲解|翻译|出题|自测题|检查|润色|改写|整理|什么意思|怎么理解/
/** 「今天星期几 / 现在几点」这类问题靠系统时间就能答，不用搜网 */
const TIME_ONLY_RE = /^(请问)?\s*(今天|现在|目前|此刻|这会儿)\s*(是)?\s*(星期几|周几|礼拜几|几号|几月几号|几月几日|什么日子|哪天|几点|什么时间|多少号)/

/**
 * 本轮的联网搜索词：
 * - 「今天星期几」这种问日期的 → 不搜（系统时间已经给了）；
 * - 只贴了片段 + 短短一句「总结 / 解释 / 出题」指令 → 搜贴的那段；
 * - 其它情况 → 直接搜问题本身；都没东西可搜 → ''。
 */
export function buildSearchQuery({ question, quote } = {}) {
  const q = String(question ?? '')
    .trim()
    .replace(/\s+/g, ' ')
  const pasted = String(quote ?? '')
    .trim()
    .replace(/\s+/g, ' ')
  if (q && TIME_ONLY_RE.test(q)) return ''
  if (q && pasted && q.length <= 24 && TASK_WORD_RE.test(q)) return clipText(pasted, 80)
  if (q) return clipText(q, 100)
  return pasted ? clipText(pasted, 80) : ''
}

/** 清洗 / 裁剪搜索结果（限制长度、只留 http(s) 链接）。 */
export function normalizeWebResults(results, limit = MAX_WEB_RESULTS) {
  if (!Array.isArray(results)) return []
  const out = []
  const seen = new Set()
  for (const item of results) {
    if (!item || typeof item !== 'object') continue
    const url = String(item.url ?? '').trim().slice(0, 500)
    const title = String(item.title ?? '').trim().slice(0, 200)
    if (!title || !/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    let site = String(item.site ?? '').trim().slice(0, 80)
    if (!site) {
      try {
        site = new URL(url).hostname.replace(/^www\./i, '')
      } catch {
        site = ''
      }
    }
    out.push({ title, url, snippet: String(item.snippet ?? '').trim().slice(0, 400), site })
    if (out.length >= limit) break
  }
  return out
}

/** 把搜索结果拼成 prompt 里的一段（编号 + 标题 + 站点 + 摘要 + 链接）。 */
export function formatWebResults(results) {
  const list = normalizeWebResults(results)
  if (list.length === 0) return ''
  const lines = list.map((item, index) => {
    const head = `[${index + 1}] ${item.title}${item.site ? `（${item.site}）` : ''}`
    const snippet = item.snippet ? `\n    ${item.snippet}` : ''
    return `${head}${snippet}\n    ${item.url}`
  })
  return `【联网搜索结果】（来自网络搜索，不是笔记原文；引用时注明来自网络 / 来源网站）\n${lines.join('\n')}`
}

/** 组装发给模型的 messages（system（含当前时间）+ 历史 + 带上下文的当前提问）。 */
export function buildMessages(input = {}) {
  const question = normalizeQuestion(input)
  if (!question) return { error: '缺少问题：写一个想问的问题，或粘贴一段笔记内容' }
  const quote = clipText(input.quote, MAX_QUOTE_CHARS)
  const { sources: noteSources, blocks } = selectContext({
    notes: input.notes || [],
    question,
    quote,
    docSlug: input.docSlug || '',
    searchNotes: input.searchNotes !== false,
  })
  const webResults = normalizeWebResults(input.webResults)
  const webSources = webResults.map((item) => ({
    slug: '',
    title: item.title,
    path: '',
    url: item.url,
    site: item.site,
    role: 'web',
  }))

  const parts = []
  if (blocks.length) {
    parts.push(
      ['以下是来自用户笔记的内容（过长会截断）：', ...blocks.map((block) => `${block.heading}\n${block.text}`)].join('\n\n'),
    )
  }
  const webBlock = formatWebResults(webResults)
  if (webBlock) parts.push(webBlock)
  if (quote) parts.push(`【用户粘贴的笔记片段】\n${quote}`)
  parts.push(`【问题】\n${question}`)

  const nowLine = describeNow(input.now || new Date())
  const systemContent = nowLine
    ? `${AI_SYSTEM_PROMPT}\n\n当前时间：${nowLine}（涉及日期 / 星期 / 时间的问题一律以它为准）`
    : AI_SYSTEM_PROMPT
  const messages = [
    { role: 'system', content: systemContent },
    ...normalizeHistory(input.history),
    { role: 'user', content: parts.join('\n\n') },
  ]
  return { messages, sources: [...noteSources, ...webSources], webResults, question }
}

/** 上游错误 → 给用户看的中文提示。 */
export function describeUpstreamError(status, bodyText = '') {
  if (status === 401 || status === 403) return 'AI 密钥无效或没权限（检查 blog/.env 里的 DEEPSEEK_API_KEY）'
  if (status === 402) return 'DeepSeek 账户余额不足'
  if (status === 429) return '请求太频繁了，等几秒再问'
  if (status >= 500) return `模型服务暂时不可用（HTTP ${status}），稍后再试`
  const detail = String(bodyText || '').replace(/\s+/g, ' ').slice(0, 160)
  return `模型接口返回 HTTP ${status}${detail ? `：${detail}` : ''}`
}

/**
 * 读 OpenAI 兼容的流式响应（data: {...}\n\n），每段文本回调一次。
 * @param {ReadableStream} readable
 * @param {(text: string) => void} onDelta
 * @returns {Promise<string>} 完整文本
 */
export async function readDeltaStream(readable, onDelta) {
  const reader = readable.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let cut = buffer.indexOf('\n\n')
      while (cut >= 0) {
        const raw = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          let data
          try {
            data = JSON.parse(payload)
          } catch {
            continue
          }
          const delta = data && data.choices && data.choices[0] && data.choices[0].delta
          const text = delta && typeof delta.content === 'string' ? delta.content : ''
          if (text) {
            full += text
            onDelta(text)
          }
        }
        cut = buffer.indexOf('\n\n')
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }
  return full
}

/** 读请求体并解析 JSON（超过 limit 直接报错）。 */
export function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (message, status) => {
      if (settled) return
      settled = true
      const err = new Error(message)
      err.status = status
      reject(err)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        fail(`请求内容太大了（上限 ${Math.round(limit / 1024)}KB）`, 413)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        const err = new Error('请求体不是合法的 JSON')
        err.status = 400
        reject(err)
      }
    })
    req.on('error', (err) => fail(err && err.message ? err.message : '读取请求失败', 400))
  })
}

function sendJson(res, status, body) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * 创建 AI 助手处理器：返回 { handleStatus, handleAuth, handleChat, close }，由 server/api.mjs 挂到 /api/ai/*。
 */
export function createAiHandler(options = {}) {
  const rootDir = options.rootDir
  const projectRoot = options.projectRoot || path.dirname(rootDir || '.')
  // 显式传了 env（测试 / 调用方自带配置）就不去读磁盘上的 blog/.env，避免串到真密钥
  const envFile = options.envFile !== undefined ? options.envFile : options.env ? null : path.join(projectRoot, '.env')
  const fetchImpl = options.fetchImpl || ((url, init) => fetch(url, init))
  // 联网搜索单独一个入口（真实环境走 Bing RSS；测试可注假实现，不碰外网）
  const searchImpl = options.searchImpl || ((query, opts) => webSearch(query, opts))
  const loadNotes = options.loadNotes || (() => loadNotesIndex(rootDir))
  const active = new Set()
  /** 密码输错记录：key = 客户端 IP，value = { count, firstAt }（内存里，重启清零） */
  const authFailures = new Map()

  const config = () =>
    resolveAiConfig({
      env: options.env,
      envFile,
      apiKey: options.apiKey,
      accessPassword: options.accessPassword,
      apiBase: options.apiBase,
      model: options.model,
    })

  const status = () => {
    const cfg = config()
    return {
      available: !!cfg.apiKey,
      passwordRequired: !!cfg.accessPassword,
      model: cfg.model,
      apiBase: cfg.apiBase,
    }
  }

  const handleStatus = (req, res) => {
    const cfg = config()
    const passwordRequired = !!cfg.accessPassword
    const unlocked = passwordRequired && verifyAiToken(cfg.accessPassword, readBearerToken(req))
    sendJson(res, 200, {
      available: !!cfg.apiKey,
      passwordRequired,
      unlocked,
      model: cfg.model,
      apiBase: cfg.apiBase,
    })
  }

  const clientKey = (req) => String((req && req.socket && req.socket.remoteAddress) || 'unknown')

  const pruneAuthFailures = (now) => {
    if (authFailures.size < 200) return
    for (const [key, hit] of authFailures) {
      if (now - hit.firstAt > AUTH_WINDOW_MS) authFailures.delete(key)
    }
  }

  /** POST /api/ai/auth：用访问密码换访问令牌（同一 IP 短时间输错太多次 → 429）。 */
  const handleAuth = async (req, res) => {
    const cfg = config()
    if (!cfg.apiKey) {
      sendJson(res, 503, { error: 'AI 助手还没配置密钥：在 blog/.env 里写 DEEPSEEK_API_KEY=... 后再试' })
      return
    }
    if (!cfg.accessPassword) {
      sendJson(res, 503, {
        error: 'AI 助手还没设置访问密码：在 blog/.env 里写 AI_ACCESS_PASSWORD=你的密码（保存即生效，不用重启）',
      })
      return
    }

    const key = clientKey(req)
    const now = Date.now()
    const hit = authFailures.get(key)
    const failure = hit && now - hit.firstAt <= AUTH_WINDOW_MS ? hit : null
    if (hit && !failure) authFailures.delete(key)
    if (failure && failure.count >= AUTH_MAX_ATTEMPTS) {
      const waitSec = Math.max(1, Math.ceil((failure.firstAt + AUTH_WINDOW_MS - now) / 1000))
      res.setHeader('Retry-After', String(waitSec))
      sendJson(res, 429, { error: `密码错太多次了，${Math.max(1, Math.ceil(waitSec / 60))} 分钟后再试` })
      return
    }

    let payload
    try {
      payload = await readJsonBody(req, AUTH_BODY_LIMIT)
    } catch (err) {
      sendJson(res, err.status || 400, { error: err.message || '请求体不合法' })
      return
    }
    const candidate = payload && typeof payload.password === 'string' ? payload.password.trim() : ''
    if (!candidate || !passwordMatches(cfg.accessPassword, candidate)) {
      const next = failure ? { count: failure.count + 1, firstAt: failure.firstAt } : { count: 1, firstAt: now }
      authFailures.set(key, next)
      pruneAuthFailures(now)
      const left = AUTH_MAX_ATTEMPTS - next.count
      sendJson(res, 401, {
        error: left > 0 ? `访问密码不对（还可以再试 ${left} 次）` : '访问密码不对，输错太多次了，10 分钟后再试',
      })
      return
    }

    authFailures.delete(key)
    sendJson(res, 200, {
      ok: true,
      token: createAiToken(cfg.accessPassword),
      expiresAt: new Date(now + AI_TOKEN_TTL_MS).toISOString(),
    })
  }

  const handleChat = async (req, res) => {
    const cfg = config()
    if (!cfg.apiKey) {
      sendJson(res, 503, {
        error: 'AI 助手还没配置密钥：在 blog/.env 里写 DEEPSEEK_API_KEY=... 后重启服务',
      })
      return
    }
    if (!cfg.accessPassword) {
      sendJson(res, 503, {
        error: 'AI 助手还没设置访问密码：在 blog/.env 里写 AI_ACCESS_PASSWORD=你的密码（保存即生效，不用重启）',
      })
      return
    }
    if (!verifyAiToken(cfg.accessPassword, readBearerToken(req))) {
      sendJson(res, 401, { error: '需要访问密码：请先在 AI 助手面板里输入访问密码', code: 'ai_password_required' })
      return
    }

    let payload
    try {
      payload = await readJsonBody(req, MAX_BODY_BYTES)
    } catch (err) {
      sendJson(res, err.status || 400, { error: err.message || '请求体不合法' })
      return
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      sendJson(res, 400, { error: '请求体必须是 JSON 对象' })
      return
    }

    let notes = []
    try {
      notes = loadNotes()
    } catch {
      notes = []
    }

    // 联网搜索：默认开（payload.webSearch === false 时关），失败不影响回答
    let webQuery = ''
    let webResults = []
    if (payload.webSearch !== false) {
      webQuery = buildSearchQuery({ question: payload.question, quote: payload.quote })
      if (webQuery) {
        try {
          webResults = normalizeWebResults(await searchImpl(webQuery, { limit: MAX_WEB_RESULTS }))
        } catch {
          webResults = []
        }
      }
    }

    const built = buildMessages({
      question: payload.question,
      quote: payload.quote,
      docSlug: payload.docSlug,
      history: payload.history,
      searchNotes: payload.searchNotes,
      notes,
      webResults,
    })
    if (built.error) {
      sendJson(res, 400, { error: built.error })
      return
    }

    const controller = new AbortController()
    active.add(controller)
    let clientGone = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, cfg.timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    const onResClose = () => {
      if (!res.writableEnded) {
        clientGone = true
        controller.abort()
      }
    }
    res.on('close', onResClose)

    try {
      const upstream = await fetchImpl(`${cfg.apiBase}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: cfg.temperature,
          max_tokens: cfg.maxTokens,
          stream: true,
          thinking: { type: 'disabled' },
          messages: built.messages,
        }),
      })

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '')
        sendJson(res, upstream.status === 429 ? 429 : 502, { error: describeUpstreamError(upstream.status, detail) })
        return
      }
      if (clientGone || res.writableEnded) return

      res.statusCode = 200
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache, no-transform')
      res.setHeader('Connection', 'keep-alive')
      res.setHeader('X-Accel-Buffering', 'no')
      if (typeof res.flushHeaders === 'function') res.flushHeaders()
      res.write(
        `event: sources\ndata: ${JSON.stringify({
          sources: built.sources,
          web: webQuery ? { query: webQuery, count: built.webResults.length } : null,
        })}\n\n`,
      )

      const writeDelta = (text) => {
        if (res.writableEnded) return
        res.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`)
      }

      if (upstream.body && typeof upstream.body.getReader === 'function') {
        await readDeltaStream(upstream.body, writeDelta)
      } else {
        const data = await upstream.json()
        const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
        if (text) writeDelta(text)
      }

      if (!res.writableEnded) {
        res.write(`event: done\ndata: ${JSON.stringify({ model: cfg.model })}\n\n`)
        res.end()
      }
    } catch (err) {
      const aborted = err && err.name === 'AbortError'
      const reason = timedOut ? '模型响应超时了，稍后再试' : aborted ? '已停止' : (err && err.message) || '请求失败'
      if (res.headersSent) {
        if (!res.writableEnded) {
          if (!clientGone && !aborted) {
            res.write(`event: error\ndata: ${JSON.stringify({ message: reason })}\n\n`)
          }
          res.end()
        }
      } else if (clientGone || (aborted && !timedOut)) {
        if (!res.writableEnded) {
          res.statusCode = 499
          res.end()
        }
      } else {
        sendJson(res, timedOut ? 504 : 502, { error: reason })
      }
    } finally {
      clearTimeout(timer)
      active.delete(controller)
      res.off('close', onResClose)
    }
  }

  const close = () => {
    for (const controller of active) {
      try {
        controller.abort()
      } catch {
        /* ignore */
      }
    }
    active.clear()
  }

  return { handleStatus, handleAuth, handleChat, close, status }
}
