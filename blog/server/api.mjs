/**
 * 站内 API（Vite dev / preview 中间件与生产静态服务器共用）：
 *   GET  /api/site        整站数据（目录树 + 所有文章），每次请求都重新扫描 notes/
 *   GET  /api/events      SSE：notes/ 有文件变动时推送 event: change，前端收到后重新拉 /api/site
 *   GET  /api/ai/status   AI 助手状态（有没有配密钥 / 要不要访问密码 / 令牌是否解锁，不返回密钥）
 *   POST /api/ai/auth    用访问密码换访问令牌（见 server/ai.mjs）
 *   POST /api/ai/chat     AI 助手对话（SSE 流式，需要访问令牌），见 server/ai.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { createAiHandler } from './ai.mjs'
import { ASSET_MIME, readSiteContent, watchNotesDir } from './content.mjs'
import { sendMaybeGzip } from './compress.mjs'

export function createSiteApi(options) {
  const rootDir = options.rootDir
  const rootName = options.rootName
  const debounceMs = options.debounceMs ?? 250
  const ai = createAiHandler({
    rootDir,
    projectRoot: options.projectRoot,
    envFile: options.envFile,
    env: options.env,
    apiKey: options.apiKey,
    accessPassword: options.accessPassword,
    apiBase: options.apiBase,
    model: options.model,
    fetchImpl: options.fetchImpl,
    searchImpl: options.searchImpl,
    loadNotes: options.loadNotes,
  })

  /** @type {Set<import('node:http').ServerResponse>} */
  const clients = new Set()
  let unwatch = null
  let keepAlive = null

  const sendEvent = (res, event, payload) => {
    res.write(`event: ${event}\n`)
    res.write(`data: ${JSON.stringify(payload ?? {})}\n\n`)
  }

  const broadcastChange = () => {
    const payload = { at: new Date().toISOString() }
    for (const res of clients) {
      try {
        sendEvent(res, 'change', payload)
      } catch {
        clients.delete(res)
      }
    }
  }

  const ensureWatch = () => {
    if (unwatch) return
    unwatch = watchNotesDir(rootDir, broadcastChange, { debounceMs })
    keepAlive = setInterval(() => {
      for (const res of clients) {
        try {
          res.write(': ping\n\n')
        } catch {
          clients.delete(res)
        }
      }
    }, 25000)
    if (typeof keepAlive.unref === 'function') keepAlive.unref()
  }

  const releaseWatch = () => {
    if (clients.size > 0) return
    if (unwatch) {
      unwatch()
      unwatch = null
    }
    if (keepAlive) {
      clearInterval(keepAlive)
      keepAlive = null
    }
  }

  const handleSite = (req, res) => {
    try {
      const content = readSiteContent(rootDir, { rootName })
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      // 整站数据很大（989 篇 ≈ 45 MB）：客户端支持就 gzip（约 11 MB）；不压缩语义不变
      sendMaybeGzip(req, res, JSON.stringify(content))
    } catch (err) {
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: String((err && err.message) || err) }))
    }
  }

  const handleEvents = (req, res) => {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    if (typeof res.flushHeaders === 'function') res.flushHeaders()
    res.write('retry: 2000\n\n')
    sendEvent(res, 'ready', { at: new Date().toISOString() })

    clients.add(res)
    ensureWatch()

    const cleanup = () => {
      clients.delete(res)
      releaseWatch()
    }
    req.on('close', cleanup)
    req.on('error', cleanup)
  }

  /** 文章里内嵌的图片等资源：/api/asset?path=<相对 notes/ 的路径> */
  const handleAsset = (req, res) => {
    let relPath = ''
    try {
      relPath = new URL(req.url || '/', 'http://local').searchParams.get('path') || ''
    } catch {
      relPath = ''
    }
    const rootAbs = path.resolve(rootDir)
    const absPath = path.resolve(rootAbs, relPath)
    const ext = path.extname(absPath).toLowerCase()
    const inside = absPath.startsWith(rootAbs + path.sep)
    if (!inside || !ASSET_MIME[ext]) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    let stat
    try {
      stat = fs.statSync(absPath)
    } catch {
      stat = null
    }
    if (!stat || !stat.isFile()) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', ASSET_MIME[ext])
    res.setHeader('Content-Length', stat.size)
    res.setHeader('Cache-Control', 'no-cache')
    fs.createReadStream(absPath).pipe(res)
  }

  const middleware = (req, res, next) => {
    const url = (req.url || '').split('?')[0]
    if (url === '/api/site') return handleSite(req, res)
    if (url === '/api/events') return handleEvents(req, res)
    if (url === '/api/asset') return handleAsset(req, res)
    if (url === '/api/ai/status') return ai.handleStatus(req, res)
    if (url === '/api/ai/auth') {
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        res.statusCode = 405
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Allow', 'POST')
        res.end(JSON.stringify({ error: 'AI 解锁接口请用 POST' }))
        return
      }
      return ai.handleAuth(req, res)
    }
    if (url === '/api/ai/chat') {
      if ((req.method || 'GET').toUpperCase() !== 'POST') {
        res.statusCode = 405
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Allow', 'POST')
        res.end(JSON.stringify({ error: 'AI 对话接口请用 POST' }))
        return
      }
      return ai.handleChat(req, res)
    }
    if (url.startsWith('/api/')) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: 'not found' }))
      return
    }
    if (typeof next === 'function') return next()
    res.statusCode = 404
    res.end('not found')
  }

  const close = () => {
    ai.close()
    for (const res of clients) {
      try {
        res.end()
      } catch {
        /* ignore */
      }
    }
    clients.clear()
    releaseWatch()
  }

  return { middleware, close, clientCount: () => clients.size, ai }
}
