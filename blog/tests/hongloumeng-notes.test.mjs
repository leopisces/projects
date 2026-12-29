import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parsePost } from '../src/lib/posts.js'
import { readSiteContent, scanNotesDir } from '../server/content.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const notesDir = path.join(projectRoot, 'notes')

/**
 * 《红楼梦》读书笔记（2026-12-29 新增，全书 120 回）：
 *   notes/文学/红楼梦/红楼梦.md                导读 + 程乙本 120 回回目总览
 *   notes/文学/红楼梦/第N回 回目.md             每回一篇：分节「原文 → 白话译文」逐段对照
 * 原文取程乙本（程高本）简体电子本（已对校维基文库补缺字/标点），白话译文自译 + AI 辅助。
 */
const DIR = '文学/红楼梦'
const INDEX = `${DIR}/红楼梦.md`
const FIRST = `${DIR}/第一回 甄士隐梦幻识通灵 贾雨村风尘怀闺秀.md`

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

// 真实 notes/ 目录扫一遍就够（这个文件的几条测试共用）
const { files, dirs } = scanNotesDir(notesDir)
const content = readSiteContent(notesDir)
const hlmFiles = files.filter((f) => f.path.startsWith(`${DIR}/`))
const numOf = (file) => cnToNum(path.basename(file.path).match(/^第(.+?)回/)[1])
// 按回次数字排序（按文件名字符串排会变成 第一、第一百、第七…）
const chapterFiles = hlmFiles
  .filter((f) => path.basename(f.path).startsWith('第'))
  .sort((a, b) => numOf(a) - numOf(b))
const byPath = new Map(files.map((file) => [file.path, file]))

const balanced = (t) =>
  (t.match(/“/g) || []).length === (t.match(/”/g) || []).length &&
  (t.match(/‘/g) || []).length === (t.match(/’/g) || []).length

test('notes/文学/红楼梦：导读 + 全书 120 回各一篇，回次 1..120 连续', () => {
  assert.ok(dirs.includes('文学'), '缺少目录：notes/文学')
  assert.ok(dirs.includes(DIR), '缺少目录：notes/文学/红楼梦')
  assert.ok(byPath.has(INDEX), `缺导读：${INDEX}`)
  assert.ok(byPath.has(FIRST), `缺第一回：${FIRST}`)
  assert.equal(chapterFiles.length, 120, `应有 120 篇回目笔记，实际 ${chapterFiles.length}`)
  assert.equal(hlmFiles.length, 121, '目录下应只有 120 篇回目 + 1 篇导读')

  const nums = chapterFiles.map((f) => cnToNum(path.basename(f.path).match(/^第(.+?)回/)[1]))
  assert.deepEqual(
    nums,
    Array.from({ length: 120 }, (_, i) => i + 1),
    '回次应从第一回连续到第一百二十回',
  )
  assert.ok(chapterFiles.some((f) => path.basename(f.path) === '第九十七回 林黛玉焚稿断痴情 薛宝钗出闺成大礼.md'))
  assert.ok(chapterFiles.some((f) => path.basename(f.path) === '第一百二十回 甄士隐详说太虚情 贾雨村归结红楼梦.md'))
})

test('每回：frontmatter 齐、分节「原文 → 白话译文」逐段对齐、整回引号成对、无死链、无原生 HTML', () => {
  const problems = []
  let sectionsTotal = 0
  for (const file of chapterFiles) {
    const base = path.basename(file.path, '.md')
    const post = parsePost(file.path, file.raw)
    const doc = content.docs[post.slug]
    const n = cnToNum(base.match(/^第(.+?)回/)[1])
    if (!doc) {
      problems.push(`${base}：没进站点数据`)
      continue
    }
    if (post.title !== base) problems.push(`${base}：title 与文件名不一致「${post.title}」`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(post.date)) problems.push(`${base}：date 不合法 ${post.date}`)
    if (!post.tags.includes('红楼梦') || !post.tags.includes('古典文学')) problems.push(`${base}：标签不全`)
    if (!post.summary || post.summary.length < 8) problems.push(`${base}：summary 太短`)
    if (post.order !== n) problems.push(`${base}：order=${post.order} ≠ 回次 ${n}`)
    if (/<(p|blockquote|br)\b[^>]*>/.test(file.raw)) problems.push(`${base}：残留原生 HTML`)
    if (doc.html.includes('wikilink-missing')) problems.push(`${base}：出现死链`)

    let allOrig = ''
    let allTr = ''
    const sections = file.raw.split(/^## /m).slice(1)
    if (!sections.length) problems.push(`${base}：没有小节`)
    sectionsTotal += sections.length
    for (const sec of sections) {
      const head = sec.split('\n')[0]
      const hasMark = sec.includes('**原文**') && sec.includes('**白话译文**')
      if (!hasMark) {
        // 第一回末尾的「读后小记」「词语小注」不是原文/译文对照节
        if (n !== 1) problems.push(`${base}「${head}」：缺原文/译文标记`)
        continue
      }
      const [before, after] = sec.split('**白话译文**')
      const origParas = (before.match(/^> .+$/gm) || []).map((l) => l.slice(2))
      const transParas = after
        .split(/\n\s*\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (!origParas.length) problems.push(`${base}「${head}」：没有原文引用块`)
      if (origParas.length !== transParas.length) {
        problems.push(`${base}「${head}」：原文 ${origParas.length} 段 vs 译文 ${transParas.length} 段`)
      }
      allOrig += origParas.join('')
      allTr += transParas.join('')
    }
    // 引号按整回核对：引语会跨段、跨小节（例如回末「要知端的，且听下回分解」）
    if (!balanced(allOrig)) problems.push(`${base}：原文整回引号不成对`)
    if (!balanced(allTr)) problems.push(`${base}：译文整回引号不成对`)
    if (allOrig.length < 800) problems.push(`${base}：原文过短 ${allOrig.length}`)
    if (allTr.length < 800) problems.push(`${base}：译文过短 ${allTr.length}`)
  }
  assert.deepEqual(problems.slice(0, 20), [], `逐回检查有 ${problems.length} 项问题`)
  assert.ok(sectionsTotal >= 120, `小节总数 ${sectionsTotal}`)
})

test('导读：程乙本 120 回回目全部带双链且可达、反向链接成立、无死链', () => {
  const file = byPath.get(INDEX)
  const post = parsePost(INDEX, file.raw)
  const doc = content.docs[post.slug]
  assert.ok(doc, `导读没进站点数据：${post.slug}`)
  assert.equal(post.title, '红楼梦 · 导读与回目')
  assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(post.tags.includes('红楼梦'))
  assert.equal(post.order, 0)

  const rows = file.raw.split('\n').filter((line) => /^\| \d+ \| /.test(line))
  assert.equal(rows.length, 120, '回目表应有 120 行')
  assert.deepEqual(
    rows.map((row) => Number(row.split('|')[1].trim())),
    Array.from({ length: 120 }, (_, i) => i + 1),
    '回次应为 1..120 连续',
  )
  assert.ok(rows[0].includes('甄士隐梦幻识通灵 贾雨村风尘怀闺秀'))
  assert.ok(rows[119].includes('甄士隐详说太虚情 贾雨村归结红楼梦'))
  assert.ok(
    rows.every((row) => /\[\*\[?\[?第.+回/.test(row) || row.includes(`[[第`)),
    '每一行回目都应带 [[双链]]',
  )
  const decode = (html) => [...html.matchAll(/class="wikilink" href="([^"]+)"/g)].map((m) => decodeURIComponent(m[1]))
  const hrefs = new Set(decode(doc.html))
  for (const c of chapterFiles) {
    const slug = parsePost(c.path, c.raw).slug
    assert.ok(hrefs.has(`#/doc/${slug}`), `导读写丢了双链：${slug}`)
  }
  assert.ok(!doc.html.includes('wikilink-missing'), '导读出现死链')
  assert.equal(
    doc.backlinks.filter((b) => b.slug.startsWith(`${DIR}/第`)).length,
    120,
    '每回都链回导读，导读应有 120 条反向链接',
  )
})
