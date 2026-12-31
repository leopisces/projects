/**
 * AI 助手的纯函数（浏览器与 node:test 共用）：
 * - 拼请求体（问题 / 引用片段 / 当前笔记 / 最近几轮对话）；
 * - 解析服务端 SSE（event: sources / delta / done / error）；
 * - 把 AI 回答的 Markdown 渲染成安全 HTML（走 markdown.js，html:false 已转义原始 HTML）；
 * - 会话记录缓存到 localStorage（刷新 / 关抽屉不丢）；
 * - 界面文案的默认提问与快捷指令。
 */
import { renderMarkdown } from './markdown.js'

export const AI_MAX_QUESTION = 4000
export const AI_MAX_QUOTE = 8000
export const AI_HISTORY_TURNS = 6
export const AI_HISTORY_CHARS = 1500
export const AI_HISTORY_QUOTE_CHARS = 1200
export const AI_CHAT_STORAGE_KEY = 'blog-ai-chat'
export const AI_TOKEN_STORAGE_KEY = 'blog-ai-token'
export const AI_STORED_MAX = 40
const AI_STORED_CONTENT_CHARS = 20000

/** 一键快捷指令：点了填进提问框，不直接发（免得误触发计费） */
export const AI_QUICK_PROMPTS = [
  { label: '总结', prompt: '请总结这段内容，分点提炼要点。' },
  { label: '解释', prompt: '请用通俗的话解释这段内容，必要时举个例子。' },
  { label: '出题', prompt: '请根据这段内容出 3 道自测题，先不要给答案。' },
]

export const AI_DEFAULT_QUESTION = {
  quote: '请总结这段内容，提炼要点。',
  note: '请总结当前这篇笔记，提炼要点。',
}

/** 去首尾空白并截断到 max 个字符。 */
export function clipText(text, max) {
  const s = String(text ?? '').trim()
  return s.length > max ? s.slice(0, max) : s
}

/**
 * 把界面消息收成发给服务端的历史（最近 N 条、去掉出错 / 空消息、每条截断）。
 * 用户消息当时带着「引用片段」时一并放进历史，后头的追问才能接上（「上面那段…」）。
 */
export function buildHistory(messages, { maxTurns = AI_HISTORY_TURNS, maxChars = AI_HISTORY_CHARS } = {}) {
  if (!Array.isArray(messages)) return []
  return messages
    .filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim() &&
        !m.error,
    )
    .map((m) => {
      const text = clipText(m.content, maxChars)
      const quote = m.role === 'user' && typeof m.quote === 'string' ? clipText(m.quote, AI_HISTORY_QUOTE_CHARS) : ''
      return {
        role: m.role,
        content: quote ? `【当时粘贴的笔记片段】\n${quote}\n\n【问题】\n${text}` : text,
      }
    })
    .slice(-maxTurns)
}

/** 组装 POST /api/ai/chat 的请求体。 */
export function buildChatPayload({ question, quote, docSlug, searchNotes = true, webSearch = true, messages = [] } = {}) {
  return {
    question: clipText(question, AI_MAX_QUESTION),
    quote: clipText(quote, AI_MAX_QUOTE),
    docSlug: typeof docSlug === 'string' ? docSlug : '',
    searchNotes: searchNotes !== false,
    webSearch: webSearch !== false,
    history: buildHistory(messages),
  }
}

/** 这次能不能发：有提问 / 有引用片段 / 勾了当前笔记且有当前笔记。 */
export function canAsk({ question = '', quote = '', docSlug = '', useCurrentNote = true } = {}) {
  if (String(question).trim() || String(quote).trim()) return true
  return Boolean(docSlug && useCurrentNote)
}

/** 实际发给模型的问题：没写问题时，按「总结片段 → 总结当前笔记」补默认指令。 */
export function effectiveQuestion({ question = '', quote = '', docSlug = '', useCurrentNote = true } = {}) {
  const q = String(question).trim()
  if (q) return q
  if (String(quote).trim()) return AI_DEFAULT_QUESTION.quote
  if (docSlug && useCurrentNote) return AI_DEFAULT_QUESTION.note
  return ''
}

/**
 * 从 SSE 缓冲区里切出完整事件（以空行分隔），返回剩余不完整的一段。
 * @param {string} buffer
 * @returns {{ events: Array<{ event: string, data: any }>, rest: string }}
 */
export function extractSseEvents(buffer) {
  const events = []
  let rest = String(buffer ?? '')
  let cut = rest.indexOf('\n\n')
  while (cut >= 0) {
    const raw = rest.slice(0, cut)
    rest = rest.slice(cut + 2)
    let event = 'message'
    const dataLines = []
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (dataLines.length > 0) {
      const text = dataLines.join('\n')
      let data
      try {
        data = JSON.parse(text)
      } catch {
        data = { text }
      }
      events.push({ event, data })
    }
    cut = rest.indexOf('\n\n')
  }
  return { events, rest }
}

/** 给用户看的错误提示（按 HTTP 状态码兜底）。 */
export function describeAiError(status) {
  if (status === 401) return '需要访问密码：在 AI 助手面板里输入访问密码'
  if (status === 404) return 'AI 助手需要本地服务（npm run dev / npm start），静态快照模式不可用'
  if (status === 503) return 'AI 助手还没配置好：检查 blog/.env 的 DEEPSEEK_API_KEY / AI_ACCESS_PASSWORD'
  if (status === 429) return '请求太频繁了，等几秒再问'
  if (status >= 500) return `AI 服务暂时不可用（HTTP ${status}），稍后再试`
  return `请求失败（HTTP ${status}）`
}

/** 解析 /api/ai/status 响应 → 面板状态：missing（未配密钥）/ nopass（服务端没设访问密码）/ locked（要密码）/ ready（可用）。 */
export function aiStateFromStatus(data) {
  const available = Boolean(data && data.available)
  const passwordRequired = Boolean(data && data.passwordRequired)
  const unlocked = Boolean(data && data.unlocked)
  if (!available) return { state: 'missing', passwordRequired, unlocked: false }
  if (!passwordRequired) return { state: 'nopass', passwordRequired: false, unlocked: false }
  return { state: unlocked ? 'ready' : 'locked', passwordRequired: true, unlocked }
}

/* ---------------- 访问令牌本地缓存（localStorage['blog-ai-token']） ---------------- */

/** 读回访问令牌（没存 / 坏数据 / 隐私模式都返回 ''）。 */
export function loadStoredToken(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return ''
    const raw = storage.getItem(AI_TOKEN_STORAGE_KEY)
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

/** 记住访问令牌（写不了返回 false，不抛错）。 */
export function saveStoredToken(storage, token) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false
    const value = typeof token === 'string' ? token.trim() : ''
    if (!value) {
      clearStoredToken(storage)
      return false
    }
    storage.setItem(AI_TOKEN_STORAGE_KEY, value)
    return true
  } catch {
    return false
  }
}

/** 清掉访问令牌（锁定 / 失效时用）。 */
export function clearStoredToken(storage) {
  try {
    if (storage && typeof storage.removeItem === 'function') storage.removeItem(AI_TOKEN_STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

/* ---------------- AI 回答的 Markdown 渲染 ---------------- */

const answerHtmlCache = new Map()

/**
 * 把 AI 回答的 Markdown 渲染成 HTML（仅此一处可供 v-html）：
 * - 走 `markdown.js`（`html: false`，回答里的原始 HTML 一律按文本显示，不会执行）；
 * - `javascript:` 这类链接 markdown-it 自带校验会拦；外链自动加 target=_blank + noopener；
 * - 浅缓存：流式输出时同一段反复渲染不重复解析。
 */
export function renderAnswerHtml(markdownText) {
  const source = String(markdownText ?? '')
  if (!source.trim()) return ''
  const hit = answerHtmlCache.get(source)
  if (hit !== undefined) return hit
  const html = renderMarkdown(source).html
  if (answerHtmlCache.size >= 80) answerHtmlCache.clear()
  answerHtmlCache.set(source, html)
  return html
}

/* ---------------- 会话记录本地缓存（localStorage） ---------------- */

/** 裁剪待存储的消息：去掉出错 / 空白消息，限制条数与单条长度。 */
export function pruneStoredMessages(messages, max = AI_STORED_MAX) {
  if (!Array.isArray(messages)) return []
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim() && !m.error)
    .slice(-max)
    .map((m) => ({
      role: m.role,
      content: m.content.length > AI_STORED_CONTENT_CHARS ? m.content.slice(0, AI_STORED_CONTENT_CHARS) : m.content,
      quote: typeof m.quote === 'string' ? clipText(m.quote, AI_MAX_QUOTE) : '',
      sources: Array.isArray(m.sources)
        ? m.sources
            .filter((s) => s && typeof s === 'object' && typeof s.title === 'string' && s.title)
            .slice(0, 12)
            .map((s) => ({
              slug: typeof s.slug === 'string' ? s.slug : '',
              title: s.title,
              path: typeof s.path === 'string' ? s.path : '',
              url: typeof s.url === 'string' ? s.url : '',
              site: typeof s.site === 'string' ? s.site : '',
              role: typeof s.role === 'string' ? s.role : '',
            }))
        : [],
      web: m.web && typeof m.web === 'object' && typeof m.web.query === 'string' ? { query: m.web.query, count: Number(m.web.count) || 0 } : null,
    }))
}

/** 从 localStorage 读回会话（键 `blog-ai-chat`）；坏数据 / 读不了都返回 []。 */
export function loadStoredMessages(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return []
    const raw = storage.getItem(AI_CHAT_STORAGE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw)
    const list = Array.isArray(data) ? data : Array.isArray(data && data.messages) ? data.messages : []
    return pruneStoredMessages(list)
  } catch {
    return []
  }
}

/** 把会话写进 localStorage（空会话就把键删掉）；写不了（隐私模式 / 配额满）返回 false。 */
export function saveStoredMessages(storage, messages) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false
    const list = pruneStoredMessages(messages)
    if (list.length === 0) {
      if (typeof storage.removeItem === 'function') storage.removeItem(AI_CHAT_STORAGE_KEY)
      return true
    }
    storage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify({ at: new Date().toISOString(), messages: list }))
    return true
  } catch {
    return false
  }
}

/** 清空本地缓存的会话。 */
export function clearStoredMessages(storage) {
  try {
    if (storage && typeof storage.removeItem === 'function') storage.removeItem(AI_CHAT_STORAGE_KEY)
  } catch {
    /* ignore */
  }
}
