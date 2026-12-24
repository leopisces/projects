/**
 * 知识库的双向链接：`[[文档名]]`、`[[文档名|显示文字]]`、`[[文档名#小标题]]`。
 * 纯函数，测试直接 import。
 */

/** 归一化查找 key：去后缀、统一斜杠、全角转半角、小写。 */
export function normalizeKey(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/\.(md|markdown)$/i, '')
    .trim()
    .normalize('NFKC')
    .toLowerCase()
}

/**
 * 建立「名字 → 文档 slug」索引。
 * 支持三种引用写法（按优先级）：
 *   1. 完整相对路径：`技术/前端/Vite 笔记`
 *   2. 路径后缀：`前端/Vite 笔记`
 *   3. 文件名（不含 .md）：`Vite 笔记`
 *   4. 标题：`Vite 笔记（顺手示例）`
 * 同名文件有多个时取树顺序里靠前的那个（按路径排序，结果稳定）。
 *
 * @param {Array<{slug:string, path?:string, title?:string}>} posts
 * @returns {{ resolve: (target: string) => string | null, size: number }}
 */
export function buildWikiIndex(posts) {
  const byPath = new Map()
  const byName = new Map()
  const byTitle = new Map()

  const ordered = [...posts].sort((a, b) => {
    const pa = a.path || a.slug
    const pb = b.path || b.slug
    return pa < pb ? -1 : pa > pb ? 1 : 0
  })

  for (const post of ordered) {
    const pathKey = normalizeKey(post.path || post.slug)
    if (!pathKey) continue
    if (!byPath.has(pathKey)) byPath.set(pathKey, post.slug)
    const nameKey = pathKey.split('/').pop()
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, post.slug)
    if (post.title) {
      const titleKey = normalizeKey(post.title)
      if (titleKey && !byTitle.has(titleKey)) byTitle.set(titleKey, post.slug)
    }
  }

  const resolve = (target) => {
    const key = normalizeKey(target)
    if (!key) return null
    if (byPath.has(key)) return byPath.get(key)
    if (key.includes('/')) {
      for (const [pathKey, slug] of byPath) {
        if (pathKey.endsWith('/' + key)) return slug
      }
      return null
    }
    if (byName.has(key)) return byName.get(key)
    if (byTitle.has(key)) return byTitle.get(key)
    return null
  }

  return { resolve, size: byPath.size }
}

/**
 * 汇总反向链接：哪些文档用 `[[...]]` 引用了它。
 * @returns {Record<string, Array<{slug: string, title: string}>>}
 */
export function collectBacklinks(posts, index) {
  const backlinks = {}
  for (const post of posts) {
    const targets = new Set()
    for (const link of post.wikiLinks || []) {
      const slug = index.resolve(link.target)
      if (slug && slug !== post.slug) targets.add(slug)
    }
    for (const slug of targets) {
      if (!backlinks[slug]) backlinks[slug] = []
      backlinks[slug].push({ slug: post.slug, title: post.title })
    }
  }
  for (const slug of Object.keys(backlinks)) {
    backlinks[slug].sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
  }
  return backlinks
}

/** 清点没被解析到的引用（用于测试 / 以后做「待创建文档」清单）。 */
export function findUnresolvedLinks(posts, index) {
  const missing = []
  for (const post of posts) {
    for (const link of post.wikiLinks || []) {
      if (!index.resolve(link.target)) missing.push({ from: post.slug, target: link.target })
    }
  }
  return missing
}
