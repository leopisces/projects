import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { renderMarkdown } from '../src/lib/markdown.js'

/**
 * 排版（2026-12-31 改造）：
 *   - 版心收紧到 44em（中文约 44 字/行，50em 太长读着累）
 *   - 中文正文一点字距、段尾不出孤字、标题两行均分（text-wrap: pretty / balance）
 *   - 表格：markdown.js 包一层 .table-wrap 横向滚动；首尾列不收边距、首列等宽数字、hover 用令牌色
 *   - 窄屏：≥4 列的宽表给最小宽度横向滚动（不再把每列挤成一两个字宽）；顶栏把宽度让给搜索框
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const markdownSrc = read('src/lib/markdown.js')

/** 取 :root 里某个自定义属性的值 */
function token(name) {
  const match = styles.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return match ? match[1].trim() : ''
}

/** 取一段媒体查询块（从 @media 开头到该块收尾的 \n}） */
function mediaBlock(query) {
  const start = styles.indexOf(query)
  assert.ok(start >= 0, `缺少媒体查询：${query}`)
  return styles.slice(start, styles.indexOf('\n}', start) + 2)
}

test('版心：--measure 收到 40–46em（中文约 40–46 字/行）', () => {
  const value = token('measure')
  const match = /^(\d+(?:\.\d+)?)em$/.exec(value)
  assert.ok(match, `--measure 应以 em 为单位，实际：${value}`)
  const em = Number(match[1])
  assert.ok(em >= 40 && em <= 46, `--measure 应在 40–46em，实际 ${em}em`)
})

test('正文排版：中文一点字距 + 段尾 pretty + 标题 balance + 代码不吃字距', () => {
  const body = styles.match(/\.markdown-body\s*\{[^}]*\}/s)
  assert.ok(body, '找不到 .markdown-body 规则')
  assert.match(body[0], /letter-spacing:\s*0\.01em/)
  assert.match(body[0], /text-wrap:\s*pretty/)

  const headings = styles.match(/\.markdown-body h1,\s*\n\.markdown-body h2,\s*\n\.markdown-body h3,\s*\n\.markdown-body h4\s*\{[^}]*\}/s)
  assert.ok(headings, '找不到标题共用规则')
  assert.match(headings[0], /text-wrap:\s*balance/)

  const code = styles.match(/\.markdown-body code\s*\{[^}]*\}/s)
  assert.ok(code, '找不到 .markdown-body code 规则')
  assert.match(code[0], /letter-spacing:\s*normal/)

  // h4 不能比正文（16.5px）还小
  const h4 = styles.match(/\.markdown-body h4\s*\{[^}]*font-size:[^}]*\}/s)
  assert.ok(h4, '找不到 .markdown-body h4 字号规则')
  const h4px = Number(/font-size:\s*(\d+(?:\.\d+)?)px/.exec(h4[0])[1])
  assert.ok(h4px > 16.5, `h4 字号 ${h4px}px 应大于正文 16.5px`)
})

test('浏览器表面：选中文字用强调色印泥、光标跟强调色、减弱动效时收起跑马灯', () => {
  const sel = styles.match(/::selection\s*\{[^}]*\}/s)
  assert.ok(sel, '缺 ::selection 样式')
  assert.match(sel[0], /background:\s*var\(--accent-line\)/)
  assert.doesNotMatch(sel[0], /#[0-9a-fA-F]{3,6}/, '选中色应走令牌，不写死色值')

  assert.match(styles, /input,\s*\ntextarea\s*\{[^}]*caret-color:\s*var\(--accent\);/s)

  const reduced = styles.slice(styles.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.match(reduced, /\.ticker\s*\{\s*display:\s*none;\s*\}/, '减弱动效时跑马灯应收起（否则重复两排）')
})

test('表格：markdown.js 包一层 .table-wrap（2 列不加 wide，≥4 列加 wide）', () => {
  assert.match(markdownSrc, /md\.renderer\.rules\.table_open/, 'markdown.js 应改了 table_open 渲染器')

  const twoCols = renderMarkdown('| 列 | 值 |\n| --- | --- |\n| a | 1 |').html
  assert.match(twoCols, /<div class="table-wrap">\n<table>/)
  assert.match(twoCols, /<\/table>\n<\/div>/)
  assert.doesNotMatch(twoCols, /table-wrap-wide/, '两列表不该加宽表类')
  assert.match(twoCols, /<th>列<\/th>/) // 单元格内容原样保留

  const fourCols = renderMarkdown('| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |').html
  assert.match(fourCols, /<div class="table-wrap table-wrap-wide">/, '四列以上的表应加 table-wrap-wide')
})

test('表格样式：.table-wrap 滚动 + 首尾列不收边距 + 首列等宽数字 + hover 走令牌色', () => {
  const wrap = styles.match(/\.table-wrap\s*\{[^}]*\}/s)
  assert.ok(wrap, '缺少 .table-wrap 规则')
  assert.match(wrap[0], /overflow-x:\s*auto/)

  const table = styles.match(/\.markdown-body table\s*\{[^}]*\}/s)
  assert.ok(table, '缺少 .markdown-body table 规则')
  assert.doesNotMatch(table[0], /display:\s*block/, '表格自身不再 display:block 当滚动盒（交给 .table-wrap）')
  assert.doesNotMatch(table[0], /overflow-x/, '表格自身不再 overflow-x')
  assert.match(table[0], /width:\s*100%/)

  assert.match(styles, /\.markdown-body th:first-child,\s*\n\.markdown-body td:first-child\s*\{[^}]*padding-left:\s*0;/s)
  assert.match(styles, /\.markdown-body th:last-child,\s*\n\.markdown-body td:last-child\s*\{[^}]*padding-right:\s*0;/s)
  assert.match(styles, /\.markdown-body td:first-child\s*\{[^}]*font-variant-numeric:\s*tabular-nums;[^}]*\}/s)
  assert.match(styles, /\.markdown-body tbody tr:hover td\s*\{[^}]*background:\s*var\(--paper-sunk\);/s)
})

test('窄屏（≤720px）：宽表给最小宽度横向滚动；顶栏把宽度让给搜索框', () => {
  const mobile = mediaBlock('@media (max-width: 720px)')
  assert.match(mobile, /\.table-wrap-wide table\s*\{[^}]*min-width:\s*720px;/s)
  assert.match(mobile, /\.search\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;/s)
  assert.match(mobile, /\.search-input\s*\{[^}]*padding-right:\s*12px;/s)
  assert.match(mobile, /\.search:has\(\.search-clear\) \.search-input\s*\{[^}]*padding-right:\s*32px;/s)
})

test('手机（≤560px）：顶栏收起站名，把宽度让给搜索框', () => {
  const small = mediaBlock('@media (max-width: 560px)')
  assert.match(small, /\.brand-text\s*\{[^}]*display:\s*none;/s)
  // 560 块必须排在 720 块之后（覆盖关系）
  assert.ok(styles.indexOf('@media (max-width: 560px)') > styles.indexOf('@media (max-width: 720px)'))
})
