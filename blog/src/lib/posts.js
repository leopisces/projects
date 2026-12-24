/**
 * 文章（post）的解析、排序、筛选 —— 纯函数，不依赖 Vite / Node 专属 API，测试直接 import。
 * 目录结构的组织见 `src/lib/tree.js`，文件系统扫描见 `server/content.mjs`。
 */
import { normalizeTags, parseFrontmatter } from './frontmatter.js'
import { dateFromFileName } from './naming.js'
import { readingMinutes, renderMarkdown } from './markdown.js'

/** 把 frontmatter 的 date 归一成 `YYYY-MM-DD`；认不出来返回 null。 */
export function normalizeDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const y = value.getFullYear()
    const m = String(value.getMonth() + 1).padStart(2, '0')
    const d = String(value.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(String(value ?? '').trim())
  if (!match) return null
  const [, y, m, d] = match
  const month = Number(m)
  const day = Number(d)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** 把路径归成 posix 风格相对路径（`技术/前端/Vite 笔记.md`）。 */
export function toPosixPath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

/** 相对路径 → slug（去掉 `.md` 后缀，保留目录部分）。 */
export function slugFromPath(path) {
  return toPosixPath(path).replace(/\.(md|markdown)$/i, '')
}

/**
 * 解析单篇 Markdown。
 * @param {string} path 相对 notes/ 的路径（用于 slug、标题兜底与文件名日期）
 * @param {string} raw 文件原文
 * @param {{
 *   fallbackDate?: string,
 *   resolveWikiLink?: (target: string) => string | null,
 * }} [options] fallbackDate：没写 date 也没日期前缀时用（一般是文件 mtime）；
 *   resolveWikiLink：把 `[[文档名]]` 解析成 slug
 */
export function parsePost(path, raw, options = {}) {
  const relPath = toPosixPath(path)
  const fileName = relPath.split('/').pop() || ''
  const slug = slugFromPath(relPath)
  const { data, body } = parseFrontmatter(raw)
  const { html, toc, plainText, wikiLinks } = renderMarkdown(body, {
    resolveWikiLink: options.resolveWikiLink,
  })

  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : fileName.replace(/\.(md|markdown)$/i, '')
  const date =
    normalizeDate(data.date) ||
    dateFromFileName(fileName) ||
    normalizeDate(options.fallbackDate) ||
    ''
  const summary =
    typeof data.summary === 'string' && data.summary.trim()
      ? data.summary.trim()
      : plainText.slice(0, 80) + (plainText.length > 80 ? '…' : '')

  const order = typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : null

  return {
    slug,
    path: relPath,
    title,
    date,
    tags: normalizeTags(data.tags),
    summary,
    order,
    draft: data.draft === true,
    html,
    toc,
    plainText,
    wikiLinks,
    readingMinutes: readingMinutes(plainText),
  }
}

/** 稳定的字符串比较（不依赖 ICU 语言环境）。 */
function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 按日期倒序（同日期按标题）—— 用于「最近更新」列表。不修改原数组。 */
export function sortByDate(posts) {
  return [...posts].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1
    return compareText(a.title, b.title)
  })
}

/**
 * 批量解析并排序（日期倒序）。
 * @param {Array<{path:string, raw:string, mtime?:string}>} entries
 * @param {{ includeDrafts?: boolean, resolveWikiLink?: (target: string) => string | null }} [options]
 */
export function buildPosts(entries, options = {}) {
  const { includeDrafts = false } = options
  const posts = []
  const seen = new Map()
  for (const entry of entries) {
    const post = parsePost(entry.path, entry.raw, {
      fallbackDate: entry.mtime,
      resolveWikiLink: options.resolveWikiLink,
    })
    if (post.draft && !includeDrafts) continue
    // 同名文档（不同目录）不会撞 slug（slug 含目录），这里只是兜底
    const count = seen.get(post.slug) || 0
    seen.set(post.slug, count + 1)
    if (count > 0) post.slug = `${post.slug}-${count + 1}`
    posts.push(post)
  }
  return sortByDate(posts)
}

/** 关键词检索：空格分词，全部命中才保留（标题 / 摘要 / 标签 / 正文 / 路径）。 */
export function searchPosts(posts, query) {
  const tokens = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return [...posts]
  return posts.filter((post) => {
    const haystack = [post.title, post.summary, post.tags.join(' '), post.path, post.plainText]
      .join(' ')
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

/** 标签筛选。 */
export function filterByTag(posts, tag) {
  if (!tag) return [...posts]
  return posts.filter((post) => post.tags.includes(tag))
}

/** 汇总全部标签：[{ name, count }]，按文章数倒序、名称升序。 */
export function collectTags(posts) {
  const counts = new Map()
  for (const post of posts) {
    for (const tag of post.tags) counts.set(tag, (counts.get(tag) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || compareText(a.name, b.name))
}

/** 按年份分组（保持传入顺序），返回 [{ year, posts }]。 */
export function groupByYear(posts) {
  const groups = []
  for (const post of posts) {
    const year = (post.date || '').slice(0, 4) || '未标日期'
    const last = groups[groups.length - 1]
    if (last && last.year === year) last.posts.push(post)
    else groups.push({ year, posts: [post] })
  }
  return groups
}

/** 上一篇 / 下一篇（按传入列表顺序：newer 在前）。 */
export function neighbors(posts, slug) {
  const index = posts.findIndex((post) => post.slug === slug)
  if (index < 0) return { newer: null, older: null }
  return {
    newer: index > 0 ? posts[index - 1] : null,
    older: index < posts.length - 1 ? posts[index + 1] : null,
  }
}
