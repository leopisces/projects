import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { test } from 'node:test'
import { createSiteApi } from '../server/api.mjs'
import { acceptsGzip, isCompressibleType, sendMaybeGzip, GZIP_MIN_BYTES } from '../server/compress.mjs'

/* ---------------- 纯函数：Accept-Encoding 判定 ---------------- */

test('acceptsGzip：识别 gzip / q=0 / 通配 / 缺失', () => {
  assert.equal(acceptsGzip({ headers: {} }), false)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': '' } }), false)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': 'gzip, deflate, br' } }), true)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': 'GZIP' } }), true)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': 'gzip;q=0' } }), false)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': 'deflate, gzip;q=0.5' } }), true)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': '*' } }), true)
  assert.equal(acceptsGzip({ headers: { 'accept-encoding': 'br, deflate' } }), false)
})

test('isCompressibleType：只压文本类', () => {
  assert.equal(isCompressibleType('application/json; charset=utf-8'), true)
  assert.equal(isCompressibleType('text/javascript; charset=utf-8'), true)
  assert.equal(isCompressibleType('text/html; charset=utf-8'), true)
  assert.equal(isCompressibleType('image/svg+xml'), true)
  assert.equal(isCompressibleType('font/woff2'), false)
  assert.equal(isCompressibleType('image/png'), false)
  assert.equal(isCompressibleType('application/octet-stream'), false)
})

/* ---------------- sendMaybeGzip：真的压 / 该不压就不压 ---------------- */

function runServer(handler) {
  const server = http.createServer(handler)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        port,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

function rawGet(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
  })
}

test('sendMaybeGzip：大文本 + 客户端要 gzip → 压；解压后与原文一致', async () => {
  const payload = JSON.stringify({ text: '中文笔记内容'.repeat(400) })
  assert.ok(Buffer.byteLength(payload) >= GZIP_MIN_BYTES)
  const srv = await runServer((req, res) => {
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    sendMaybeGzip(req, res, payload)
  })
  try {
    const zipped = await rawGet(srv.port, '/', { 'accept-encoding': 'gzip' })
    assert.equal(zipped.status, 200)
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.equal(zipped.headers.vary, 'Accept-Encoding')
    assert.equal(Number(zipped.headers['content-length']), zipped.body.length)
    assert.ok(zipped.body.length < Buffer.byteLength(payload))
    assert.equal(zlib.gunzipSync(zipped.body).toString('utf8'), payload)

    // 不要压缩的客户端（没带 Accept-Encoding）拿到原文
    const plain = await rawGet(srv.port, '/')
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(plain.body.toString('utf8'), payload)

    // 显式 q=0 也不压
    const denied = await rawGet(srv.port, '/', { 'accept-encoding': 'gzip;q=0' })
    assert.equal(denied.headers['content-encoding'], undefined)
  } finally {
    await srv.close()
  }
})

test('sendMaybeGzip：小文本 / 二进制不压', async () => {
  const srv = await runServer((req, res) => {
    res.statusCode = 200
    if (req.url === '/small') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      sendMaybeGzip(req, res, '{"ok":true}')
      return
    }
    res.setHeader('Content-Type', 'image/png')
    sendMaybeGzip(req, res, Buffer.alloc(4096, 1))
  })
  try {
    const small = await rawGet(srv.port, '/small', { 'accept-encoding': 'gzip' })
    assert.equal(small.headers['content-encoding'], undefined)

    const binary = await rawGet(srv.port, '/bin', { 'accept-encoding': 'gzip' })
    assert.equal(binary.headers['content-encoding'], undefined)
    assert.equal(binary.body.length, 4096)
  } finally {
    await srv.close()
  }
})

/* ---------------- /api/site 走 gzip（真实 API 中间件） ---------------- */

test('GET /api/site：Accept-Encoding: gzip 时压缩，内容仍是实时扫盘的整站数据', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-gzip-'))
  fs.mkdirSync(path.join(dir, '说明'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '说明/开始使用.md'),
    '---\ntitle: 开始使用\ndate: 2026-12-24\n---\n\n' + '正文内容，重复填充。'.repeat(300) + '\n',
    'utf8',
  )
  const api = createSiteApi({ rootDir: dir, rootName: 'notes', debounceMs: 80 })
  const srv = await runServer((req, res) => api.middleware(req, res, () => res.end('not found')))
  try {
    const zipped = await rawGet(srv.port, '/api/site', { 'accept-encoding': 'gzip' })
    assert.equal(zipped.status, 200)
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.equal(zipped.headers['cache-control'], 'no-store')
    const data = JSON.parse(zlib.gunzipSync(zipped.body).toString('utf8'))
    assert.equal(data.rootName, 'notes')
    assert.ok(data.docs['说明/开始使用'].html.length > 0)

    const plain = await rawGet(srv.port, '/api/site')
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.ok(plain.body.length > zipped.body.length)
    assert.equal(JSON.parse(plain.body.toString('utf8')).total, data.total)
  } finally {
    await srv.close()
    api.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
