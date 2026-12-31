/**
 * AI 助手的前端请求层：
 * - fetchAiStatus(token)：GET /api/ai/status → ready / locked / nopass / missing / offline
 * - unlockAi(password)：POST /api/ai/auth → 用访问密码换访问令牌
 * - streamChat()：POST /api/ai/chat（带访问令牌），读 SSE（sources / delta / error）回调给界面
 * 密钥只在服务端（blog/.env），这里只跟本地 /api/ai/* 打交道。
 */
import { aiStateFromStatus, describeAiError, extractSseEvents } from './lib/ai.js'

export async function fetchAiStatus(token = '') {
  try {
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch('/api/ai/status', { cache: 'no-store', headers })
    if (!res.ok) return { state: 'offline', model: '', passwordRequired: false, unlocked: false }
    const data = await res.json()
    const model = (data && data.model) || 'deepseek-flash'
    return { ...aiStateFromStatus(data), model }
  } catch {
    return { state: 'offline', model: '', passwordRequired: false, unlocked: false }
  }
}

/**
 * 用访问密码换访问令牌。
 * @returns {Promise<{ ok: true, token: string, expiresAt: string } | { ok: false, error: string }>}
 */
export async function unlockAi(password) {
  let res
  try {
    res = await fetch('/api/ai/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ password: String(password ?? '') }),
    })
  } catch {
    return { ok: false, error: '连不上本地服务：确认用 npm run dev 或 npm start 启动' }
  }
  let data = null
  try {
    data = await res.json()
  } catch {
    /* 不是 JSON 就用状态码的兜底文案 */
  }
  if (res.ok && data && typeof data.token === 'string' && data.token) {
    return { ok: true, token: data.token, expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : '' }
  }
  const fallback =
    res.status === 401
      ? '访问密码不对'
      : res.status === 429
        ? '密码输错太多次了，稍后再试'
        : describeAiError(res.status)
  return { ok: false, error: (data && data.error) || fallback }
}

/**
 * 流式对话。
 * @param {object} payload buildChatPayload() 的结果
 * @param {{ onSources?: (data: { sources?: any[], web?: { query: string, count: number } | null }) => void, onDelta?: (text: string) => void, onError?: (message: string) => void, signal?: AbortSignal, token?: string }} handlers
 * @returns {Promise<{ aborted: boolean, text: string, error?: boolean, message?: string, unauthorized?: boolean }>}
 */
export async function streamChat(payload, handlers = {}) {
  const { onSources, onDelta, onError, signal, token } = handlers
  let res
  try {
    const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
    if (token) headers.Authorization = `Bearer ${token}`
    res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    })
  } catch (err) {
    if (err && err.name === 'AbortError') return { aborted: true, text: '' }
    const message = '连不上本地服务：确认用 npm run dev 或 npm start 启动'
    onError?.(message)
    return { aborted: false, text: '', error: true, message }
  }

  const contentType = (res.headers && res.headers.get && res.headers.get('content-type')) || ''
  if (!res.ok || !contentType.includes('text/event-stream')) {
    let message = describeAiError(res.status)
    try {
      const data = await res.json()
      if (data && data.error) message = data.error
    } catch {
      /* 不是 JSON 就用状态码的兜底文案 */
    }
    onError?.(message)
    return { aborted: false, text: '', error: true, message, unauthorized: res.status === 401 }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const message = '浏览器不支持流式读取，换 Chrome / Edge 再试'
    onError?.(message)
    return { aborted: false, text: '', error: true, message }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let failed = false
  let errorMessage = ''

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      const parsed = extractSseEvents(buffer)
      buffer = parsed.rest
      for (const ev of parsed.events) {
        if (ev.event === 'sources') {
          const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
          onSources?.({
            sources: Array.isArray(data.sources) ? data.sources : [],
            web: data.web && typeof data.web === 'object' ? data.web : null,
          })
        } else if (ev.event === 'delta') {
          const piece = (ev.data && ev.data.text) || ''
          if (piece) {
            text += piece
            onDelta?.(piece)
          }
        } else if (ev.event === 'error') {
          failed = true
          errorMessage = (ev.data && ev.data.message) || 'AI 回复出错了'
          onError?.(errorMessage)
        }
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return { aborted: true, text }
    const message = 'AI 回复中断了：' + ((err && err.message) || '网络错误')
    onError?.(message)
    return { aborted: false, text, error: true, message }
  }
  return { aborted: false, text, error: failed, message: errorMessage }
}
