/** 极简 hash 路由：无需 vue-router。 */

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** 路径分段 → 编码后的 hash 片段（中文 / 空格都能还原）。 */
function encodePath(value) {
  return String(value ?? '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/**
 * 解析 location.hash。
 *   #/                      → { name: 'home' }
 *   #/doc/<slug>[?to=锚点]  → { name: 'doc', slug, anchor }   （slug 可含目录：技术/前端/Vite 笔记）
 *   #/dir/<path>            → { name: 'dir', path }           （目录页，path 可多级）
 *   #/tag/<tag>             → { name: 'tag', tag }
 *   其它                    → { name: 'notfound', path }
 */
export function parseHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '')
  const [pathPart, queryPart = ''] = raw.split('?')
  const segments = pathPart.split('/').filter(Boolean).map(safeDecode)
  if (segments.length === 0) return { name: 'home' }
  if (segments[0] === 'doc' && segments.length >= 2) {
    let anchor = ''
    try {
      anchor = new URLSearchParams(queryPart).get('to') || ''
    } catch {
      anchor = ''
    }
    return { name: 'doc', slug: segments.slice(1).join('/'), anchor }
  }
  if (segments[0] === 'dir' && segments.length >= 2) {
    return { name: 'dir', path: segments.slice(1).join('/') }
  }
  if (segments[0] === 'tag' && segments[1]) return { name: 'tag', tag: segments[1] }
  return { name: 'notfound', path: pathPart }
}

/** 文章链接（slug 含目录时逐段编码；anchor 用于跳到文档内某个标题）。 */
export function buildDocHref(slug, anchor = '') {
  const base = `#/doc/${encodePath(slug)}`
  return anchor ? `${base}?to=${encodeURIComponent(anchor)}` : base
}

/** 目录链接（空路径 = 首页）。 */
export function buildDirHref(dirPath) {
  const encoded = encodePath(dirPath)
  return encoded ? `#/dir/${encoded}` : '#/'
}

export function buildTagHref(tag) {
  return `#/tag/${encodeURIComponent(tag)}`
}
