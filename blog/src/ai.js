/**
 * AI 助手的前端请求层：
 * - fetchAiStatus()：GET /api/ai/status → ready / missing / offline
 * - streamChat()：POST /api/ai/chat，读 SSE（sources / delta / error）回调给界面
 * 密钥只在服务端（blog/.env），这里只跟本地 /api/ai/* 打交道。
 */
import { describeAiError, extractSseEvents } from './lib/ai.js'

export async function fetchAiStatus() {
  try {
    const res = await fetch('/api/ai/status', { cache: 'no-store', headers: { Accept: 'application/json' } })
    if (!res.ok) return { state: 'offline', model: '' }
    const data = await res.json()
    const model = (data && data.model) || 'deepseek-flash'
    return data && data.available ? { state: 'ready', model } : { state: 'missing', model }
  } catch {
    return { state: 'offline', model: '' }
  }
}

/**
 * 流式对话。
 * @param {object} payload buildChatPayload() 的结果
 * @param {{ onSources?: (data: { sources?: any[], web?: { query: string, count: number } | null }) => void, onDelta?: (text: string) => void, onError?: (message: string) => void, signal?: AbortSignal }} handlers
 * @returns {Promise<{ aborted: boolean, text: string, error?: boolean, message?: string }>}
 */
export async function streamChat(payload, handlers = {}) {
  const { onSources, onDelta, onError, signal } = handlers
  let res
  try {
    res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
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
    return { aborted: false, text: '', error: true, message }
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
