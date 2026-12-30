import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parsePost } from '../src/lib/posts.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * 四大名著笔记（2026-12-30 新增《三国演义》《水浒传》《西游记》；《红楼梦》见 hongloumeng-notes.test.mjs）：
 *   notes/文学/<书名>/<书名>.md              导读 + 全书回目总览（每行带双链）
 *   notes/文学/<书名>/第N回 回目.md           每回一篇：分节「原文 → 白话译文」逐段对照
 * 原文取中文维基文库简体本（三国演义=毛宗岗本 120 回、水浒传=120 回本、西游记=100 回），
 * 已清掉页头页脚/校订引号笔误并转简体；白话译文由 AI 辅助翻译（DeepSeek）。
 */
const BOOKS = [
  {
    name: '三国演义',
    total: 120,
    first: '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功',
    last: '第一百二十回 荐杜预老将献新谋 降孙皓三分归一统',
  },
  {
    name: '水浒传',
    total: 120,
    first: '第一回 张天师祈禳瘟疫 洪太尉误走妖魔',
    last: '第一百二十回 宋公明神聚蓼儿洼 徽宗帝梦游梁山泊',
  },
  {
    name: '西游记',
    total: 100,
    first: '第一回 灵根育孕源流出 心性修持大道生',
    last: '第一百回 径回东土 五圣成真',
  },
]

const CN = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
function cnToNum(s) {
  if (s === '十') return 10
  let total = 0
  let cur = 0
  for (const ch of s) {
    if (ch === '十') {
      total += (cur || 1) * 10
      cur = 0
    } else if (ch === '百') {
      total += (cur || 1) * 100
      cur = 0
    } else if (CN[ch] !== undefined) cur = CN[ch]
    else return NaN
  }
  return total + cur
}

// 真实 notes/ 目录扫一遍就够（几条测试共用）
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const byPath = new Map(files.map((file) => [file.path, file]))

const decodeHref = (html) => [...html.matchAll(/class="wikilink" href="([^"]+)"/g)].map((m) => decodeURIComponent(m[1]))
const balanced = (t) =>
  (t.match(/“/g) || []).length === (t.match(/”/g) || []).length &&
  (t.match(/‘/g) || []).length === (t.match(/’/g) || []).length

const chapterFilesOf = (book) =>
  files
    .filter((f) => f.path.startsWith(`文学/${book.name}/`) && path.basename(f.path).startsWith('第'))
    .sort((a, b) => {
      const num = (f) => cnToNum(path.basename(f.path).match(/^第(.+?)回/)[1])
      return num(a) - num(b)
    })

test('notes/文学：三本书各有一篇导读 + 全书每回一篇，回次连续齐全', () => {
  assert.ok(dirs.includes('文学'), '缺少目录：notes/文学')
  for (const book of BOOKS) {
    const dir = `文学/${book.name}`
    assert.ok(dirs.includes(dir), `缺少目录：notes/${dir}`)
    assert.ok(byPath.has(`${dir}/${book.name}.md`), `缺导读：${dir}/${book.name}.md`)

    const chapters = chapterFilesOf(book)
    assert.equal(chapters.length, book.total, `${book.name} 应有 ${book.total} 篇回目笔记，实际 ${chapters.length}`)
    const inDir = files.filter((f) => f.path.startsWith(`${dir}/`))
    assert.equal(inDir.length, book.total + 1, `${book.name} 目录下应只有 ${book.total} 回 + 1 篇导读`)

    const nums = chapters.map((f) => cnToNum(path.basename(f.path).match(/^第(.+?)回/)[1]))
    assert.deepEqual(
      nums,
      Array.from({ length: book.total }, (_, i) => i + 1),
      `${book.name} 回次应从第一回连续到最后一回`,
    )
    assert.ok(
      chapters.some((f) => path.basename(f.path) === `${book.first}.md`),
      `${book.name} 缺第一回「${book.first}」`,
    )
    assert.ok(
      chapters.some((f) => path.basename(f.path) === `${book.last}.md`),
      `${book.name} 缺末回「${book.last}」`,
    )
  }
})

test('三本书每回：frontmatter 齐、分节「原文 → 白话译文」逐段对齐、整回引号成对、无死链、无原生 HTML', () => {
  const problems = []
  let sectionsTotal = 0
  for (const book of BOOKS) {
    const dir = `文学/${book.name}`
    for (const file of chapterFilesOf(book)) {
      const base = path.basename(file.path, '.md')
      const tag = `${book.name}/${base}`
      const post = parsePost(file.path, file.raw)
      const doc = content.docs[post.slug]
      const n = cnToNum(base.match(/^第(.+?)回/)[1])
      if (!doc) {
        problems.push(`${tag}：没进站点数据`)
        continue
      }
      if (post.title !== base) problems.push(`${tag}：title 与文件名不一致「${post.title}」`)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(post.date)) problems.push(`${tag}：date 不合法 ${post.date}`)
      if (!post.tags.includes(book.name) || !post.tags.includes('古典文学')) problems.push(`${tag}：标签不全`)
      if (!post.summary || post.summary.length < 8) problems.push(`${tag}：summary 太短`)
      if (post.order !== n) problems.push(`${tag}：order=${post.order} ≠ 回次 ${n}`)
      if (/<(p|blockquote|br)\b[^>]*>/.test(file.raw)) problems.push(`${tag}：残留原生 HTML`)
      if (doc.html.includes('wikilink-missing')) problems.push(`${tag}：出现死链`)
      if (!decodeHref(doc.html).includes(`#/doc/${dir}/${book.name}`)) problems.push(`${tag}：没链回导读`)

      let allOrig = ''
      let allTr = ''
      const sections = file.raw.split(/^## /m).slice(1)
      if (!sections.length) problems.push(`${tag}：没有小节`)
      sectionsTotal += sections.length
      for (const sec of sections) {
        const head = sec.split('\n')[0]
        if (!sec.includes('**原文**') || !sec.includes('**白话译文**')) {
          problems.push(`${tag}「${head}」：缺原文/译文标记`)
          continue
        }
        const [before, after] = sec.split('**白话译文**')
        const origParas = (before.match(/^> .+$/gm) || []).map((l) => l.slice(2))
        const transParas = after
          .split(/\n\s*\n/)
          .map((s) => s.trim())
          .filter(Boolean)
        if (!origParas.length) problems.push(`${tag}「${head}」：没有原文引用块`)
        if (origParas.length !== transParas.length) {
          problems.push(`${tag}「${head}」：原文 ${origParas.length} 段 vs 译文 ${transParas.length} 段`)
        }
        allOrig += origParas.join('')
        allTr += transParas.join('')
      }
      // 引号按整回核对：引语会跨段、跨小节
      if (!balanced(allOrig)) problems.push(`${tag}：原文整回引号不成对`)
      if (!balanced(allTr)) problems.push(`${tag}：译文整回引号不成对`)
      if (allOrig.length < 800) problems.push(`${tag}：原文过短 ${allOrig.length}`)
      if (allTr.length < 800) problems.push(`${tag}：译文过短 ${allTr.length}`)
    }
  }
  assert.deepEqual(problems.slice(0, 20), [], `逐回检查有 ${problems.length} 项问题`)
  assert.ok(sectionsTotal >= 340, `小节总数 ${sectionsTotal}`)
})

test('三本书导读：回目表逐回带双链且可达、反向链接齐全、无死链', () => {
  const decode = (html) => [...html.matchAll(/class="wikilink" href="([^"]+)"/g)].map((m) => decodeURIComponent(m[1]))
  for (const book of BOOKS) {
    const dir = `文学/${book.name}`
    const indexPath = `${dir}/${book.name}.md`
    const file = byPath.get(indexPath)
    assert.ok(file, `缺导读：${indexPath}`)
    const post = parsePost(indexPath, file.raw)
    const doc = content.docs[post.slug]
    assert.ok(doc, `导读没进站点数据：${post.slug}`)
    assert.equal(post.title, `${book.name} · 导读与回目`)
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(post.tags.includes(book.name) && post.tags.includes('古典文学'), `${book.name} 导读标签不全`)
    assert.equal(post.order, 0)

    const rows = file.raw.split('\n').filter((line) => /^\| \d+ \| /.test(line))
    assert.equal(rows.length, book.total, `${book.name} 回目表应有 ${book.total} 行`)
    assert.deepEqual(
      rows.map((row) => Number(row.split('|')[1].trim())),
      Array.from({ length: book.total }, (_, i) => i + 1),
      `${book.name} 回次应为 1..${book.total} 连续`,
    )
    assert.ok(rows[0].includes(book.first.replace(/^第.+?回\s*/, '')), `${book.name} 回目表首行不对`)
    assert.ok(rows[book.total - 1].includes(book.last.replace(/^第.+?回\s*/, '')), `${book.name} 回目表末行不对`)
    assert.ok(
      rows.every((row) => row.includes('[[') && row.includes(']]')),
      `${book.name} 每一行回目都应带 [[双链]]`,
    )

    const hrefs = new Set(decode(doc.html))
    for (const c of chapterFilesOf(book)) {
      const slug = parsePost(c.path, c.raw).slug
      assert.ok(hrefs.has(`#/doc/${slug}`), `${book.name} 导读写丢了双链：${slug}`)
    }
    assert.ok(!doc.html.includes('wikilink-missing'), `${book.name} 导读出现死链`)
    assert.equal(
      doc.backlinks.filter((b) => b.slug.startsWith(`${dir}/第`)).length,
      book.total,
      `${book.name} 每回都链回导读，导读应有 ${book.total} 条反向链接`,
    )
  }
})

test('notes/文学/四大名著.md：总目录链到四本书的导读，无死链', () => {
  const file = byPath.get('文学/四大名著.md')
  assert.ok(file, '缺总目录：notes/文学/四大名著.md')
  const post = parsePost('文学/四大名著.md', file.raw)
  const doc = content.docs[post.slug]
  assert.ok(doc, '四大名著.md 没进站点数据')
  assert.equal(post.order, 0)
  assert.match(post.title, /四大名著/)
  assert.ok(!doc.html.includes('wikilink-missing'), '四大名著.md 出现死链')
  const hrefs = new Set(
    [...doc.html.matchAll(/class="wikilink" href="([^"]+)"/g)].map((m) => decodeURIComponent(m[1])),
  )
  for (const name of ['三国演义', '水浒传', '西游记', '红楼梦']) {
    assert.ok(hrefs.has(`#/doc/文学/${name}/${name}`), `四大名著.md 没链到《${name}》导读`)
  }
})
