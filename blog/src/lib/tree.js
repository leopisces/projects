/**
 * 目录树：把文章列表按 notes/ 下的真实目录结构组织成树，页面的导航结构 = 磁盘上的文件夹结构。
 * 纯函数（前后端共用，测试直接 import）。
 */
import { naturalCompare } from './naming.js'

/**
 * 由文章列表构建目录树。
 *
 * 目录节点：{ type:'dir', name, path, children: [] }
 * 文件节点：{ type:'file', name, path, slug, title, date, tags, summary, readingMinutes }
 *
 * 排序：文件夹在前、文件在后；同级按自然序（`第2章` 在 `第10章` 前），
 * 文件若写了 frontmatter `order` 则按 order 升序优先。
 *
 * @param {Array<any>} posts 文章列表（至少含 path / slug / title）
 * @param {{ rootName?: string, dirs?: string[] }} [options] dirs 是磁盘上额外的目录路径
 *        （包括空文件夹 —— 空文件夹也要在页面上显示出来）
 */
export function buildTree(posts, options = {}) {
  const { rootName = '笔记', dirs: extraDirs = [] } = options
  const root = { type: 'dir', name: rootName, path: '', children: [] }
  const dirNodes = new Map([['', root]])

  const ensureDir = (dirPath) => {
    if (dirNodes.has(dirPath)) return dirNodes.get(dirPath)
    const segments = dirPath.split('/').filter(Boolean)
    const name = segments[segments.length - 1]
    const parentPath = segments.slice(0, -1).join('/')
    const parent = ensureDir(parentPath)
    const node = { type: 'dir', name, path: dirPath, children: [] }
    dirNodes.set(dirPath, node)
    parent.children.push(node)
    return node
  }

  for (const dirPath of extraDirs || []) ensureDir(dirPath)

  for (const post of posts) {
    const segments = String(post.path || post.slug)
      .split('/')
      .filter(Boolean)
    const fileName = segments.pop() || post.slug
    const parent = ensureDir(segments.join('/'))
    parent.children.push({
      type: 'file',
      name: fileName,
      path: post.path,
      slug: post.slug,
      title: post.title,
      date: post.date,
      tags: post.tags || [],
      summary: post.summary || '',
      readingMinutes: post.readingMinutes || 1,
      order: post.order ?? null,
    })
  }

  sortTree(root)
  return root
}

function sortTree(node) {
  if (node.type !== 'dir') return
  node.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    if (a.type === 'file') {
      const ao = a.order
      const bo = b.order
      if (ao !== null && bo !== null && ao !== bo) return ao - bo
      if (ao !== null && bo === null) return -1
      if (ao === null && bo !== null) return 1
    }
    return naturalCompare(a.name, b.name)
  })
  for (const child of node.children) sortTree(child)
}

/** 按路径找目录节点（'' 或 '/' 返回根）；找不到返回 null。 */
export function findDir(tree, dirPath) {
  const segments = String(dirPath ?? '')
    .split('/')
    .filter(Boolean)
  let current = tree
  for (const segment of segments) {
    if (!current || current.type !== 'dir') return null
    current = current.children.find((child) => child.type === 'dir' && child.name === segment) || null
  }
  return current || null
}

/** 深度优先展平所有文件节点（顺序 = 树里从上到下的阅读顺序）。 */
export function flattenFiles(node) {
  const files = []
  const walk = (current) => {
    if (current.type === 'file') {
      files.push(current)
      return
    }
    for (const child of current.children || []) walk(child)
  }
  walk(node)
  return files
}

/** 目录（或文件）的路径分段 → 面包屑：[{ name, path }]，不含根节点。 */
export function breadcrumb(dirPath) {
  const segments = String(dirPath ?? '')
    .split('/')
    .filter(Boolean)
  const crumbs = []
  let current = ''
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment
    crumbs.push({ name: segment, path: current })
  }
  return crumbs
}

/** 统计目录下（含子目录）的 .md 文件数。 */
export function countFiles(node) {
  if (!node) return 0
  if (node.type === 'file') return 1
  return (node.children || []).reduce((sum, child) => sum + countFiles(child), 0)
}

/** 统计目录下的子目录数（含子目录）。 */
export function countDirs(node) {
  if (!node || node.type !== 'dir') return 0
  return (node.children || []).reduce(
    (sum, child) => sum + (child.type === 'dir' ? 1 + countDirs(child) : 0),
    0,
  )
}

/** 文件在树顺序里的上一篇 / 下一篇。 */
export function treeNeighbors(files, slug) {
  const index = files.findIndex((file) => file.slug === slug)
  if (index < 0) return { previous: null, next: null }
  return {
    previous: index > 0 ? files[index - 1] : null,
    next: index < files.length - 1 ? files[index + 1] : null,
  }
}
