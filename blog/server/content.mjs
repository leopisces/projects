/**
 * 实时读取 notes/ 文件夹：扫描目录结构、解析所有 .md，产出前端要的整站数据。
 * 只用 Node 内置模块（fs / path）+ src/lib 的纯函数。
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseFrontmatter } from '../src/lib/frontmatter.js'
import { buildPosts, slugFromPath, sortByDate } from '../src/lib/posts.js'
import { buildTree } from '../src/lib/tree.js'
import { naturalCompare } from '../src/lib/naming.js'
import { buildWikiIndex, collectBacklinks } from '../src/lib/wiki.js'

export const NOTES_DIR_NAME = 'notes'
const MD_PATTERN = /\.(md|markdown)$/i
const IGNORED_NAMES = new Set(['node_modules', '.git', '.obsidian', '.trash', '$RECYCLE.BIN'])

/** 可以内嵌到文章里的资源类型（图片 / 简单附件）。 */
export const ASSET_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
}

/** 本地时区的 YYYY-MM-DD（文件 mtime 兜底日期用）。 */
function dateKey(ms) {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 扫描 notes 目录（递归）。
 * @returns {{ files: Array<{path:string, raw:string, mtime:string, mtimeMs:number}>, dirs: string[] }}
 */
export function scanNotesDir(rootDir) {
  const files = []
  const dirs = []

  const walk = (absDir, relDir) => {
    let entries
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => naturalCompare(a.name, b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.') || IGNORED_NAMES.has(entry.name)) continue
      const absPath = path.join(absDir, entry.name)
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        dirs.push(relPath)
        walk(absPath, relPath)
        continue
      }
      if (!entry.isFile() || !MD_PATTERN.test(entry.name)) continue
      try {
        const stat = fs.statSync(absPath)
        files.push({
          path: relPath,
          raw: fs.readFileSync(absPath, 'utf8'),
          mtime: dateKey(stat.mtimeMs),
          mtimeMs: stat.mtimeMs,
        })
      } catch {
        // 单个文件读不了（被占用 / 权限）就跳过，不影响其它文章
      }
    }
  }

  walk(rootDir, '')
  return { files, dirs }
}

/** 轻量 stub（只读 frontmatter 与标题）—— 给双向链接建索引，不做 Markdown 渲染。 */
function collectStubs(files) {
  return files.map((file) => {
    const { data } = parseFrontmatter(file.raw)
    const fileName = file.path.split('/').pop() || ''
    const title =
      typeof data.title === 'string' && data.title.trim()
        ? data.title.trim()
        : fileName.replace(/\.(md|markdown)$/i, '')
    return { slug: slugFromPath(file.path), path: file.path, title }
  })
}

/** 归一化相对路径（解析 `.` / `..`，越界返回 null）。 */
export function resolveRelPath(baseDir, relative) {
  const parts = `${baseDir ? baseDir + '/' : ''}${relative}`.split('/')
  const stack = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return stack.join('/')
}

const IMG_SRC_RE = /(<img\b[^>]*?\ssrc=")([^"]+)(")/g

/**
 * 把文章里的相对图片路径改写成实时资源接口（`/api/asset?path=...`），
 * 这样图片直接放在 md 旁边（`notes/技术/前端/x.png`）就能显示。
 * 外链 / 绝对路径 / data URI 原样保留。
 */
export function rewriteAssetUrls(html, docPath) {
  const docDir = String(docPath ?? '')
    .split('/')
    .slice(0, -1)
    .join('/')
  return String(html ?? '').replace(IMG_SRC_RE, (match, prefix, src, suffix) => {
    const rawSrc = String(src).trim()
    if (/^(https?:|data:|blob:|\/\/|\/)/i.test(rawSrc)) return match
    const rel = resolveRelPath(docDir, rawSrc)
    if (!rel) return match
    return `${prefix}/api/asset?path=${encodeURIComponent(rel)}${suffix}`
  })
}

/**
 * 生成整站数据：目录树 + 每篇文章的完整内容（含 HTML、目录、反向链接）。
 * @param {string} rootDir notes 目录绝对路径
 * @param {{ rootName?: string }} [options]
 */
export function readSiteContent(rootDir, options = {}) {
  const rootName = options.rootName || path.basename(rootDir)
  const { files, dirs } = scanNotesDir(rootDir)

  // 第一遍：轻量 stub → 建 `[[文档名]]` 索引
  const wikiIndex = buildWikiIndex(collectStubs(files))
  const resolveWikiLink = (target) => wikiIndex.resolve(target)

  // 第二遍：完整解析（此时 wikilink 已能解析成真实链接）
  const posts = buildPosts(files, { resolveWikiLink })
  const tree = buildTree(posts, { rootName, dirs })
  const backlinks = collectBacklinks(posts, wikiIndex)

  const docs = {}
  for (const post of posts) {
    docs[post.slug] = {
      slug: post.slug,
      path: post.path,
      title: post.title,
      date: post.date,
      tags: post.tags,
      summary: post.summary,
      readingMinutes: post.readingMinutes,
      toc: post.toc,
      html: rewriteAssetUrls(post.html, post.path),
      backlinks: backlinks[post.slug] || [],
      // 检索用纯文本，截断避免整站 JSON 过大
      plainText: post.plainText.slice(0, 4000),
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    rootName,
    total: posts.length,
    tree,
    docs,
    // 按日期倒序的 slug 列表，客户端「最近更新」直接照这个顺序渲染
    recent: sortByDate(posts).map((post) => post.slug),
  }
}

/**
 * 监听 notes 目录变化（递归），防抖后回调。返回取消监听的函数。
 * @param {string} rootDir
 * @param {() => void} onChange
 * @param {{ debounceMs?: number }} [options]
 */
export function watchNotesDir(rootDir, onChange, options = {}) {
  const { debounceMs = 250 } = options
  fs.mkdirSync(rootDir, { recursive: true })

  let timer = null
  const trigger = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      onChange()
    }, debounceMs)
  }

  let watcher = null
  try {
    watcher = fs.watch(rootDir, { recursive: true }, () => trigger())
    watcher.on('error', () => {})
  } catch {
    watcher = null
  }

  return () => {
    if (timer) clearTimeout(timer)
    if (watcher) watcher.close()
  }
}
