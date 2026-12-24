import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildPosts,
  collectTags,
  filterByTag,
  groupByYear,
  neighbors,
  normalizeDate,
  parsePost,
  searchPosts,
  slugFromPath,
  sortByDate,
  toPosixPath,
} from '../src/lib/posts.js'

const docGuide = `---
title: 开始使用
date: 2026-12-24
tags: [说明]
summary: 使用说明摘要
order: 1
---

说明正文
`

const docSyntax = `---
title: Markdown 速查
date: 2026-12-20
tags: [Markdown, 参考]
summary: 语法清单
---

## 标题

正文里有 **Vue** 这个词。
`

const docNote = `---
title: 去年的读书笔记
date: 2025-11-02
tags: [读书笔记, 参考]
---

> 一句引用
`

const entries = [
  { path: '技术/前端/Vite 笔记.md', raw: '---\ntitle: Vite 笔记\ndate: 2026-12-20\ntags: [前端]\n---\n\n正文' },
  { path: '说明/开始使用.md', raw: docGuide },
  { path: '技术/Markdown 速查.md', raw: docSyntax },
  { path: '读书笔记/人月神话.md', raw: docNote },
]

test('parsePost: 标题、日期、标签、摘要、order、路径', () => {
  const post = parsePost('说明/开始使用.md', docGuide)
  assert.equal(post.slug, '说明/开始使用')
  assert.equal(post.path, '说明/开始使用.md')
  assert.equal(post.title, '开始使用')
  assert.equal(post.date, '2026-12-24')
  assert.deepEqual(post.tags, ['说明'])
  assert.equal(post.summary, '使用说明摘要')
  assert.equal(post.order, 1)
  assert.equal(post.draft, false)
  assert.match(post.html, /说明正文/)
  assert.ok(post.readingMinutes >= 1)
})

test('parsePost: 多级目录的 slug 保留目录路径', () => {
  const post = parsePost('技术/前端/Vite 笔记.md', '---\ntitle: Vite 笔记\n---\n\n正文')
  assert.equal(post.slug, '技术/前端/Vite 笔记')
  assert.equal(post.path, '技术/前端/Vite 笔记.md')
  assert.deepEqual(post.toc, [])
})

test('parsePost: 缺 title 用文件名，缺 date 依次用文件名日期 / 文件 mtime', () => {
  const noMeta = parsePost('技术/无标题.md', '只有一段正文，没有 frontmatter。', { fallbackDate: '2026-05-06' })
  assert.equal(noMeta.title, '无标题')
  assert.equal(noMeta.date, '2026-05-06')
  assert.equal(noMeta.summary, '只有一段正文，没有 frontmatter。')
  assert.deepEqual(noMeta.tags, [])

  const dated = parsePost('技术/2026-01-02-文件名带日期.md', '正文', { fallbackDate: '2026-05-06' })
  assert.equal(dated.date, '2026-01-02')

  const fmWins = parsePost('技术/2026-01-02-文件名带日期.md', '---\ndate: 2024-03-04\n---\n\n正文', {
    fallbackDate: '2026-05-06',
  })
  assert.equal(fmWins.date, '2024-03-04')
})

test('parsePost: draft 标记被识别，summary 过长截断加省略号', () => {
  const draft = parsePost('技术/草稿.md', '---\ndraft: true\ntitle: 草稿\n---\n\n稍后再写')
  assert.equal(draft.draft, true)

  const long = parsePost('技术/长文.md', '字'.repeat(200))
  assert.equal(long.summary.endsWith('…'), true)
  assert.equal(long.summary.length, 81)
})

test('toPosixPath / slugFromPath: 反斜杠、多余斜杠、后缀', () => {
  assert.equal(toPosixPath('技术\\前端\\Vite.md'), '技术/前端/Vite.md')
  assert.equal(toPosixPath('/技术//前端/'), '技术/前端')
  assert.equal(slugFromPath('技术/前端/Vite 笔记.md'), '技术/前端/Vite 笔记')
  assert.equal(slugFromPath('说明\\开始使用.markdown'), '说明/开始使用')
})

test('buildPosts: 过滤草稿并按日期倒序', () => {
  const posts = buildPosts([...entries, { path: '技术/草稿.md', raw: '---\ndraft: true\n---\n\n草稿' }])
  assert.deepEqual(
    posts.map((post) => post.slug),
    ['说明/开始使用', '技术/Markdown 速查', '技术/前端/Vite 笔记', '读书笔记/人月神话'],
  )
  assert.equal(buildPosts([{ path: 'a.md', raw: '---\ndraft: true\n---\n\nx' }]).length, 0)
  assert.equal(
    buildPosts([{ path: 'a.md', raw: '---\ndraft: true\n---\n\nx' }], { includeDrafts: true }).length,
    1,
  )
})

test('sortByDate: 不修改原数组', () => {
  const input = [
    { title: '旧', date: '2025-01-01' },
    { title: '新', date: '2026-01-01' },
  ]
  const sorted = sortByDate(input)
  assert.equal(sorted[0].title, '新')
  assert.equal(input[0].title, '旧')
})

test('searchPosts: 多关键词 AND 匹配（标题 / 摘要 / 标签 / 正文 / 路径）', () => {
  const posts = buildPosts(entries)
  assert.equal(searchPosts(posts, '').length, 4)
  assert.equal(searchPosts(posts, '   ').length, 4)
  assert.deepEqual(
    searchPosts(posts, 'markdown').map((post) => post.title),
    ['Markdown 速查'],
  )
  assert.deepEqual(
    searchPosts(posts, '参考 引用').map((post) => post.title),
    ['去年的读书笔记'],
  )
  assert.deepEqual(
    searchPosts(posts, '速查 vue').map((post) => post.title),
    ['Markdown 速查'],
  )
  // 跨「文件名路径 + 标签」的搜索
  assert.deepEqual(
    searchPosts(posts, '前端 vited').map((post) => post.title),
    [],
  )
  assert.deepEqual(
    searchPosts(posts, '前端 vite').map((post) => post.title),
    ['Vite 笔记'],
  )
  assert.equal(searchPosts(posts, '不存在的词').length, 0)
})

test('filterByTag: 精确匹配标签', () => {
  const posts = buildPosts(entries)
  assert.deepEqual(
    filterByTag(posts, '参考').map((post) => post.title),
    ['Markdown 速查', '去年的读书笔记'],
  )
  assert.equal(filterByTag(posts, '').length, 4)
  assert.equal(filterByTag(posts, '不存在').length, 0)
})

test('collectTags: 统计篇数并按篇数倒序、名称升序', () => {
  const posts = buildPosts(entries)
  assert.deepEqual(collectTags(posts), [
    { name: '参考', count: 2 },
    { name: 'Markdown', count: 1 },
    { name: '前端', count: 1 },
    { name: '说明', count: 1 },
    { name: '读书笔记', count: 1 },
  ])
})

test('groupByYear: 按年份分组且保持顺序', () => {
  const posts = buildPosts(entries)
  const groups = groupByYear(posts)
  assert.deepEqual(
    groups.map((group) => [group.year, group.posts.length]),
    [
      ['2026', 3],
      ['2025', 1],
    ],
  )
})

test('neighbors: 给出更新 / 更早的相邻文章', () => {
  const posts = buildPosts(entries)
  assert.deepEqual(
    posts.map((post) => post.slug),
    ['说明/开始使用', '技术/Markdown 速查', '技术/前端/Vite 笔记', '读书笔记/人月神话'],
  )
  const middle = neighbors(posts, '技术/前端/Vite 笔记')
  assert.equal(middle.newer.title, 'Markdown 速查')
  assert.equal(middle.older.title, '去年的读书笔记')
  assert.deepEqual(neighbors(posts, '说明/开始使用'), { newer: null, older: posts[1] })
  assert.deepEqual(neighbors(posts, '读书笔记/人月神话'), { newer: posts[2], older: null })
  assert.deepEqual(neighbors(posts, '不存在'), { newer: null, older: null })
})

test('normalizeDate: 各种日期写法归一为 YYYY-MM-DD', () => {
  assert.equal(normalizeDate('2026-12-24'), '2026-12-24')
  assert.equal(normalizeDate('2026/1/2'), '2026-01-02')
  assert.equal(normalizeDate('2026.3.5'), '2026-03-05')
  assert.equal(normalizeDate('2026-12-24T08:30:00'), '2026-12-24')
  assert.equal(normalizeDate(new Date(2026, 4, 6)), '2026-05-06')
  assert.equal(normalizeDate('2026-13-40'), null)
  assert.equal(normalizeDate(''), null)
  assert.equal(normalizeDate('不是日期'), null)
})
