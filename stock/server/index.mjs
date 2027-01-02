#!/usr/bin/env node
/**
 * 生产模式入口：单进程 Node http 服务，托管 dist/（npm run build 产物）+ 同一个进程里的 /api/* 数据接口。
 * 用法：npm run build && npm start   （默认 http://localhost:5190，PORT 可改）
 * 本地部署：scripts/serve.ps1（计划任务/手动）→ frp 子域名 stock → http://stock.yaowoo.top
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStockApi } from './api.mjs'
import { createAuth, isPublicApi } from './auth.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_DIST_DIR = path.join(projectRoot, 'dist')
const DEFAULT_PORT = 5190

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

function writeJson(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/** 托管 dist/：命中文件就回文件，否则回 index.html（单页应用，无路由也能兜住） */
export function serveStatic(req, res, distDir = DEFAULT_DIST_DIR) {
  let pathname = '/'
  try {
    pathname = decodeURIComponent((req.url || '/').split('?')[0])
  } catch {
    pathname = '/'
  }
  let filePath = path.resolve(distDir, '.' + pathname)
  // 防目录穿越：必须落在 dist/ 内，否则按首页处理
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) filePath = path.join(distDir, 'index.html')
  let stat = null
  try {
    stat = fs.statSync(filePath)
  } catch {
    stat = null
  }
  if (!stat || stat.isDirectory()) filePath = path.join(distDir, 'index.html')

  const ext = path.extname(filePath).toLowerCase()
  res.statusCode = 200
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')
  if (pathname.startsWith('/assets/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  } else {
    res.setHeader('Cache-Control', 'no-cache')
  }
  if (req.method === 'HEAD') return res.end()
  const stream = fs.createReadStream(filePath)
  stream.on('error', () => {
    // 文件在 stat 之后被删 / 权限问题：别把进程带崩
    if (!res.headersSent) writeJson(res, 500, { ok: false, error: '静态文件读取失败' })
    else res.end()
  })
  stream.pipe(res)
}

/**
 * 请求入口：先给 /api/* 数据接口（createStockApi 中间件），不是 API 才落到 dist/ 静态文件。
 * 未知 /api/* 返回 404 JSON（不能掉回 index.html，否则前端拿到 HTML 解析失败）。
 */
export function createHandler({ api = createStockApi(), distDir = DEFAULT_DIST_DIR, auth = createAuth() } = {}) {
  return (req, res) => {
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname
    } catch {
      pathname = '/'
    }
    // 登录鉴权：公开的只有 /api/login /api/logout /api/session /api/alerts；其余 /api/* 必须带有效会话
    if (auth) {
      if (pathname === '/api/login') return auth.handleLogin(req, res)
      if (pathname === '/api/logout') return auth.handleLogout(req, res)
      if (pathname === '/api/session') return auth.handleSession(req, res)
      if (pathname.startsWith('/api/') && !isPublicApi(pathname) && !auth.isAuthed(req)) return auth.reject(res)
    }
    api(req, res, () => {
      if (pathname.startsWith('/api/')) return writeJson(res, 404, { ok: false, error: `未知接口：${pathname}` })
      return serveStatic(req, res, distDir)
    })
  }
}

export function createServer(opts = {}) {
  return http.createServer(createHandler(opts))
}

/**
 * 判断是不是「直接被 node 执行」的入口。
 * 不能直接比 path.resolve(process.argv[1]) 与 fileURLToPath(import.meta.url)：
 * 部署目录 D:\Deployed\stock 是指向 D:\Codes\projects\stock 的目录联接（junction），
 * node 会把 import.meta.url 解析成真实路径，argv[1] 还是联接路径 → 直接比较会不相等、
 * 入口静默不启动。所以两边都取 realpath（Windows 还要忽略大小写）。
 */
export function isMainModule(entryPath, selfUrl) {
  if (!entryPath) return false
  try {
    const entry = fs.realpathSync(path.resolve(entryPath))
    const self = fs.realpathSync(fileURLToPath(selfUrl))
    return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self
  } catch {
    return false
  }
}

const isMain = isMainModule(process.argv[1], import.meta.url)
if (isMain) {
  const distDir = process.env.STOCK_DIST_DIR || DEFAULT_DIST_DIR
  const port = Number(process.env.PORT || DEFAULT_PORT)
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.error('还没有 dist/，先执行 npm run build')
    process.exit(1)
  }
  const server = createServer({ distDir })
  server.listen(port, () => {
    console.log(`工作台已启动：http://localhost:${port}`)
    console.log(`静态目录：${distDir}`)
  })
  const shutdown = () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 1000).unref()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
