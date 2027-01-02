#!/usr/bin/env node
/**
 * 生产模式入口：托管 dist/ 静态文件 + 实时读取 notes/ 的 API。
 * 用法：npm run build && npm start   （默认 http://localhost:5180，PORT 可改）
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSiteApi } from './api.mjs'
import { NOTES_DIR_NAME } from './content.mjs'
import { sendMaybeGzip, isCompressibleType } from './compress.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(projectRoot, 'dist')
const notesDir = path.join(projectRoot, NOTES_DIR_NAME)
const port = Number(process.env.PORT || 5180)

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('还没有 dist/，先执行 npm run build')
  process.exit(1)
}

const api = createSiteApi({ rootDir: notesDir, rootName: NOTES_DIR_NAME })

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

function serveStatic(req, res) {
  let pathname = '/'
  try {
    pathname = decodeURIComponent((req.url || '/').split('?')[0])
  } catch {
    pathname = '/'
  }
  let filePath = path.resolve(distDir, '.' + pathname)
  // 防目录穿越：必须落在 dist/ 内
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) filePath = path.join(distDir, 'index.html')
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html')
  }
  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME[ext] || 'application/octet-stream'
  res.statusCode = 200
  res.setHeader('Content-Type', contentType)
  if (pathname.startsWith('/assets/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  } else {
    res.setHeader('Cache-Control', 'no-cache')
  }
  // 文本类静态文件（含 dist/content.json 离线快照 ≈ 45 MB）走 gzip
  if (isCompressibleType(contentType)) {
    sendMaybeGzip(req, res, fs.readFileSync(filePath), { contentType })
    return
  }
  fs.createReadStream(filePath).pipe(res)
}

const server = http.createServer((req, res) => {
  api.middleware(req, res, () => serveStatic(req, res))
})

server.listen(port, () => {
  console.log(`博客已启动：http://localhost:${port}`)
  console.log(`内容目录（实时读取）：${notesDir}`)
})

const shutdown = () => {
  api.close()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
