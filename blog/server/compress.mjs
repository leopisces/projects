/**
 * 响应压缩（gzip）：只压文本类响应，浏览器自己会解。
 *
 * 为什么需要：`/api/site` 会把全部笔记的 html + plainText 一起发出去（989 篇 ≈ 45 MB），
 * 不压缩时公网 / 手机要下几十秒，页面一直停在「正在读取内容…」（看起来就像断了）。
 * 中文 JSON 的 gzip 压缩率约 4 倍（45 MB → 11 MB），耗时约 0.3 s（level 4）。
 *
 * 注意：只改传输编码，不改「每次请求都重新扫盘、不缓存」的语义（Cache-Control 仍是 no-store）。
 */
import zlib from 'node:zlib'

/** 小于这个字节数就不压（压缩/解压开销不值得，省不了几个字节） */
export const GZIP_MIN_BYTES = 1024

/** 只对这些 Content-Type 压缩（二进制 / 字体 / 图片本来就压过） */
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i

/** 客户端是否接受 gzip（Accept-Encoding 里含 gzip，且 q 不为 0） */
export function acceptsGzip(req) {
  const raw = String((req && req.headers && req.headers['accept-encoding']) || '')
  if (!raw) return false
  return raw.split(',').some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (name.trim() !== 'gzip' && name.trim() !== '*') return false
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    if (!q) return true
    const value = Number(q.slice(2))
    return !Number.isFinite(value) || value > 0
  })
}

/** 这个 Content-Type 值不值得压 */
export function isCompressibleType(contentType) {
  return COMPRESSIBLE.test(String(contentType || ''))
}

/**
 * 按需 gzip 后写响应。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {Buffer|string} body
 * @param {{ contentType?: string, level?: number }} [options]
 */
export function sendMaybeGzip(req, res, body, options = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  const contentType = options.contentType || String(res.getHeader('Content-Type') || '')
  res.setHeader('Vary', 'Accept-Encoding')
  const shouldZip = buf.length >= GZIP_MIN_BYTES && isCompressibleType(contentType) && acceptsGzip(req)
  if (!shouldZip) {
    res.setHeader('Content-Length', buf.length)
    res.end(buf)
    return
  }
  const level = options.level ?? 4
  zlib.gzip(buf, { level }, (err, zipped) => {
    if (err) {
      res.setHeader('Content-Length', buf.length)
      res.end(buf)
      return
    }
    res.setHeader('Content-Encoding', 'gzip')
    res.setHeader('Content-Length', zipped.length)
    res.end(zipped)
  })
}
