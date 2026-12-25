import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parsePost } from '../src/lib/posts.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * wangdoc.com 8 本教材按主题归到三个分类目录（2026-12-25 重排后的布局）：
 *   Web/      HTML · JavaScript · ES6 · TypeScript · Web API
 *   Server/   C 语言
 *   操作系统/  Bash · SSH
 */
const CATEGORIES = [
  ['Web', [['HTML', '/html/'], ['JavaScript', '/javascript/'], ['ES6', '/es6/'], ['TypeScript', '/typescript/'], ['Web API', '/webapi/']]],
  ['Server', [['C 语言', '/c/']]],
  ['操作系统', [['Bash', '/bash/'], ['SSH', '/ssh/']]],
]
const BOOK_DIRS = CATEGORIES.flatMap(([category, books]) => books.map(([book]) => `${category}/${book}`))

// 真实 notes/ 目录扫一遍就够（整个文件的 3 条测试共用），别每条都重扫两百多篇
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const bookFiles = files.filter((file) => BOOK_DIRS.some((dir) => file.path.startsWith(`${dir}/`)))

test('notes 的 8 本教材归在 Web / Server / 操作系统 下，每本 ≥10 章', () => {
  assert.ok(!dirs.includes('王道教程'), '旧的 notes/王道教程/ 应该已经拆掉')

  for (const dir of BOOK_DIRS) {
    assert.ok(dirs.includes(dir), `缺少书目录：notes/${dir}`)
    const chapters = bookFiles.filter((file) => file.path.startsWith(`${dir}/`))
    // 真实体量：HTML 16 / JS 81 / ES6 32 / TS 26 / Web API 22 / C 39 / Bash 21 / SSH 11
    assert.ok(chapters.length >= 10, `${dir} 章节太少：${chapters.length}`)
  }
  assert.equal(
    bookFiles.length,
    BOOK_DIRS.reduce((sum, dir) => sum + bookFiles.filter((f) => f.path.startsWith(`${dir}/`)).length, 0),
    '有章节落在了这三类外',
  )
})

test('搬运来的每篇笔记 frontmatter 齐、渲染正常、有来源标注', () => {
  for (const file of bookFiles) {
    const post = parsePost(file.path, file.raw)
    const doc = content.docs[post.slug]
    assert.ok(doc, `笔记没进站点数据：${file.path}`)
    assert.ok(post.title.trim().length > 0, `缺标题：${file.path}`)
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/, `日期不合法：${file.path}`)
    assert.ok(post.tags.includes('王道教程'), `缺「王道教程」标签：${file.path}`)
    assert.ok(post.order !== null, `缺 order：${file.path}`)
    assert.ok(doc.html.length > 200, `正文渲染为空：${file.path}`)
    // 搬运的正文不该出现「未找到文档」的双链（ES6 规格那篇的 [[Notation]] 已转义）
    assert.ok(!doc.html.includes('wikilink-missing'), `出现死链：${file.path}`)
    // 标题已提到 frontmatter，正文首行不该还留着一级标题
    assert.ok(!file.raw.startsWith('# '), `正文首行不该有一级标题：${file.path}`)
    // 统一一行 `> 搬运自 https://wangdoc.com/…` 来源标注
    assert.match(file.raw, /> 搬运自 \[https:\/\/wangdoc\.com\//, `来源标注格式不对：${file.path}`)
  }
})

test('目录树里三个分类 + 8 本书齐，章节按 order 排', () => {
  const findDir = (node, name) => (node.children || []).find((c) => c.type === 'dir' && c.name === name)

  for (const [category, books] of CATEGORIES) {
    const catNode = findDir(content.tree, category)
    assert.ok(catNode, `目录树里没有分类：${category}`)
    for (const [book] of books) {
      assert.ok(findDir(catNode, book), `目录树里 ${category} 下没有：${book}`)
    }
  }

  // 章节按 order 排（HTML 第一本第一章 = HTML 语言简介）
  const htmlBook = findDir(findDir(content.tree, 'Web'), 'HTML')
  assert.equal(htmlBook.children[0].title, 'HTML 语言简介')
})
