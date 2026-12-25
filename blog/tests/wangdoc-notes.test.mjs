import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parsePost } from '../src/lib/posts.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')
const ROOT = '王道教程/'

/** wangdoc.com 8 本教材 → [笔记里的书目录名, 原站链接片段] */
const BOOKS = [
  ['HTML', '/html/'],
  ['JavaScript', '/javascript/'],
  ['ES6', '/es6/'],
  ['TypeScript', '/typescript/'],
  ['Web API', '/webapi/'],
  ['C 语言', '/c/'],
  ['Bash', '/bash/'],
  ['SSH', '/ssh/'],
]

// 真实 notes/ 目录扫一遍就够（整个文件的 3 条测试共用），别每条都重扫 256 篇
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const bookFiles = files.filter((file) => file.path.startsWith(ROOT))

test('notes/王道教程：8 本教材都在，且每本书章节不为空', () => {
  assert.ok(bookFiles.length > 0, 'notes/王道教程/ 下应该有笔记')

  for (const [book] of BOOKS) {
    const bookDir = `${ROOT}${book}`
    assert.ok(dirs.includes(bookDir), `缺少书目录：${bookDir}`)
    const chapters = bookFiles.filter((file) => file.path.startsWith(`${bookDir}/`))
    // 每本书至少 10 章（真实体量：HTML 16 / JS 81 / ES6 32 / TS 26 / Web API 22 / C 39 / Bash 21 / SSH 11）
    assert.ok(chapters.length >= 10, `${book} 章节太少：${chapters.length}`)
  }
})

test('notes/王道教程：每篇笔记 frontmatter 齐、渲染正常、有来源标注', () => {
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
    // 来源标注：总览指回 wangdoc.com / github.com/wangdoc，章节统一是 `> 搬运自 https://wangdoc.com/…`
    if (file.path === `${ROOT}王道教程总览.md`) {
      assert.ok(file.raw.includes('wangdoc.com'), `缺来源标注：${file.path}`)
    } else {
      assert.match(file.raw, /> 搬运自 \[https:\/\/wangdoc\.com\//, `来源标注格式不对：${file.path}`)
    }
  }
})

test('notes/王道教程：总览一篇 + 目录树里 8 本书齐', () => {
  const overview = content.docs[`${ROOT}王道教程总览`]
  assert.ok(overview, '缺少总览笔记 notes/王道教程/王道教程总览.md')

  for (const [, sitePath] of BOOKS) {
    assert.ok(
      overview.html.includes(`https://wangdoc.com${sitePath}`),
      `总览没列到原站链接：${sitePath}`,
    )
  }

  const node = content.tree.children.find((child) => child.type === 'dir' && child.name === '王道教程')
  assert.ok(node, '目录树里没有「王道教程」')
  const dirNames = node.children.filter((child) => child.type === 'dir').map((child) => child.name)
  for (const [book] of BOOKS) assert.ok(dirNames.includes(book), `目录树缺少：${book}`)
  // 章节按 order 排（HTML 第一本的第一章 = HTML 语言简介）
  const htmlBook = node.children.find((child) => child.name === 'HTML')
  assert.equal(htmlBook.children[0].title, 'HTML 语言简介')
})
