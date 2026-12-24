import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  breadcrumb,
  buildTree,
  countDirs,
  countFiles,
  findDir,
  flattenFiles,
  treeNeighbors,
} from '../src/lib/tree.js'
import { naturalCompare } from '../src/lib/naming.js'

const posts = [
  { slug: '说明/开始使用', path: '说明/开始使用.md', title: '开始使用', date: '2026-12-24', tags: [], summary: '', readingMinutes: 1 },
  { slug: '技术/Markdown 速查', path: '技术/Markdown 速查.md', title: 'Markdown 速查', date: '2026-12-20', tags: [], summary: '', readingMinutes: 2 },
  { slug: '技术/前端/Vite 笔记', path: '技术/前端/Vite 笔记.md', title: 'Vite 笔记', date: '2026-12-20', tags: [], summary: '', readingMinutes: 1, order: 1 },
  { slug: '读书笔记/人月神话', path: '读书笔记/人月神话.md', title: '人月神话', date: '2025-11-02', tags: [], summary: '', readingMinutes: 1 },
]

test('buildTree: 目录树镜像 notes/ 的文件夹结构', () => {
  const tree = buildTree(posts, { rootName: 'notes' })
  assert.equal(tree.type, 'dir')
  assert.equal(tree.name, 'notes')
  assert.equal(tree.path, '')
  assert.deepEqual(
    tree.children.map((child) => `${child.type}:${child.name}`),
    ['dir:技术', 'dir:说明', 'dir:读书笔记'],
  )

  const tech = findDir(tree, '技术')
  assert.deepEqual(
    tech.children.map((child) => `${child.type}:${child.name}`),
    ['dir:前端', 'file:Markdown 速查.md'],
  )

  const frontend = findDir(tree, '技术/前端')
  assert.equal(frontend.children.length, 1)
  const fileNode = frontend.children[0]
  assert.equal(fileNode.type, 'file')
  assert.equal(fileNode.slug, '技术/前端/Vite 笔记')
  assert.equal(fileNode.title, 'Vite 笔记')
  assert.equal(fileNode.path, '技术/前端/Vite 笔记.md')
})

test('buildTree: 空文件夹也要出现在树里', () => {
  const tree = buildTree(posts, { dirs: ['空文件夹', '技术/待整理'] })
  const empty = findDir(tree, '空文件夹')
  assert.ok(empty)
  assert.equal(empty.children.length, 0)
  const todo = findDir(tree, '技术/待整理')
  assert.ok(todo)
  assert.equal(findDir(tree, '技术').children.some((child) => child.name === '待整理'), true)
})

test('buildTree: 同级文件按自然序排，写了 order 的排前面', () => {
  const tree = buildTree(
    [
      ...posts,
      { slug: '技术/第10章', path: '技术/第10章.md', title: '第10章' },
      { slug: '技术/第2章', path: '技术/第2章.md', title: '第2章' },
      { slug: '技术/最先', path: '技术/最先.md', title: '最先', order: 0 },
    ],
    {},
  )
  const files = findDir(tree, '技术').children.filter((c) => c.type === 'file')
  assert.deepEqual(
    files.map((f) => f.name),
    ['最先.md', 'Markdown 速查.md', '第2章.md', '第10章.md'],
  )
})

test('naturalCompare: 数字段按数值比较', () => {
  assert.equal(naturalCompare('第2章', '第10章') < 0, true)
  assert.equal(naturalCompare('a2', 'a10') < 0, true)
  assert.equal(naturalCompare('a', 'a') === 0, true)
  assert.equal(naturalCompare('a10', 'a2') > 0, true)
})

test('findDir: 找到 / 找不到', () => {
  const tree = buildTree(posts, {})
  assert.equal(findDir(tree, '').path, '')
  assert.equal(findDir(tree, '技术').path, '技术')
  assert.equal(findDir(tree, '技术/前端').path, '技术/前端')
  assert.equal(findDir(tree, '不存在'), null)
  assert.equal(findDir(tree, '技术/不存在'), null)
})

test('flattenFiles: 按树的阅读顺序展平文件', () => {
  const tree = buildTree(posts, {})
  const files = flattenFiles(tree)
  assert.deepEqual(
    files.map((f) => f.slug),
    ['技术/前端/Vite 笔记', '技术/Markdown 速查', '说明/开始使用', '读书笔记/人月神话'],
  )
})

test('treeNeighbors: 树顺序里的上一篇 / 下一篇', () => {
  const files = flattenFiles(buildTree(posts, {}))
  const nav = treeNeighbors(files, '说明/开始使用')
  assert.equal(nav.previous.slug, '技术/Markdown 速查')
  assert.equal(nav.next.slug, '读书笔记/人月神话')
  assert.deepEqual(treeNeighbors(files, '不存在'), { previous: null, next: null })
})

test('breadcrumb: 路径分段', () => {
  assert.deepEqual(breadcrumb('技术/前端'), [
    { name: '技术', path: '技术' },
    { name: '前端', path: '技术/前端' },
  ])
  assert.deepEqual(breadcrumb(''), [])
})

test('countFiles / countDirs: 统计含子目录', () => {
  const tree = buildTree(posts, {})
  assert.equal(countFiles(tree), 4)
  assert.equal(countDirs(tree), 4) // 技术 / 技术/前端 / 说明 / 读书笔记
  assert.equal(countFiles(findDir(tree, '技术')), 2)
  assert.equal(countDirs(findDir(tree, '技术')), 1)
})
