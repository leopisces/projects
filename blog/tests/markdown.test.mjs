import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractPlainText, readingMinutes, renderMarkdown } from '../src/lib/markdown.js'
import MarkdownIt from 'markdown-it'

test('renderMarkdown: 标题生成 id 与目录', () => {
  const { html, toc } = renderMarkdown('## 第一节\n\n正文\n\n### 子标题\n\n## 第二节')
  assert.deepEqual(
    toc.map((item) => [item.level, item.text]),
    [
      [2, '第一节'],
      [3, '子标题'],
      [2, '第二节'],
    ],
  )
  assert.match(html, /<h2 id="第一节">/)
  assert.match(html, /<h3 id="子标题">/)
})

test('renderMarkdown: 重复标题的 id 自动加序号', () => {
  const { toc } = renderMarkdown('## 重复\n\n## 重复\n\n## 重复')
  assert.deepEqual(
    toc.map((item) => item.id),
    ['重复', '重复-1', '重复-2'],
  )
})

test('renderMarkdown: 标题里的行内代码/链接算进目录文字', () => {
  const { toc } = renderMarkdown('## 用 `npm run dev` 启动')
  assert.equal(toc[0].text, '用 npm run dev 启动')
  assert.equal(toc[0].id, '用-npm-run-dev-启动')
})

test('renderMarkdown: fenced code 有高亮与语言标签', () => {
  const { html } = renderMarkdown('```js\nconst a = 1\n```')
  assert.match(html, /class="code-block"/)
  assert.match(html, /class="code-lang">js</)
  assert.match(html, /class="language-js"/)
  assert.match(html, /hljs-keyword/)
})

test('renderMarkdown: 未知语言 / 无语言也能安全渲染', () => {
  const { html } = renderMarkdown('```\n<script>alert(1)</script>\n```')
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert/)

  const unknown = renderMarkdown('```not-a-lang\nx < y\n```')
  assert.match(unknown.html, /x &lt; y/)
})

test('renderMarkdown: GFM 表格', () => {
  const { html } = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')
  assert.match(html, /<table>/)
  assert.match(html, /<th>a<\/th>/)
  assert.match(html, /<td>1<\/td>/)
})

test('renderMarkdown: 任务列表生成勾选框', () => {
  const { html } = renderMarkdown('- [x] 完成\n- [ ] 待办')
  assert.match(html, /type="checkbox"/)
  assert.match(html, /checked/)
  assert.match(html, /task-list-item/)
})

test('renderMarkdown: 外链新窗口打开，站内链接不动', () => {
  const { html } = renderMarkdown('[外链](https://example.com) 与 [站内](posts/a.md)')
  assert.match(html, /href="https:\/\/example\.com"[^>]*target="_blank"/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.match(html, /href="posts\/a\.md">站内<\/a>/)
})

test('renderMarkdown: 原始 HTML 按文本转义（html: false）', () => {
  const { html } = renderMarkdown('前 <div class="x">后</div>')
  assert.doesNotMatch(html, /<div class="x">/)
  assert.match(html, /&lt;div class=&quot;x&quot;&gt;/)
})

test('renderMarkdown: 引用与行内代码', () => {
  const { html } = renderMarkdown('> 引用一句\n\n用 `const x = 1` 赋值')
  assert.match(html, /<blockquote>/)
  assert.match(html, /<code>const x = 1<\/code>/)
})

test('extractPlainText: 去掉 Markdown 标记但保留文字与代码内容', () => {
  const { plainText } = renderMarkdown('# 标题\n\n这是 **正文** 与 `code`。\n\n```js\nconst a = 1\n```')
  assert.match(plainText, /^标题/)
  assert.match(plainText, /这是 正文 与 code。/)
  assert.match(plainText, /const a = 1/)
  assert.doesNotMatch(plainText, /\*\*/)
})

test('extractPlainText: 直接对 token 列表也要能用', () => {
  const md = new MarkdownIt()
  const tokens = md.parse('**粗** 与 *斜*', {})
  assert.equal(extractPlainText(tokens), '粗 与 斜')
})

test('readingMinutes: 中文约 400 字/分钟，英文约 220 词/分钟，至少 1 分钟', () => {
  assert.equal(readingMinutes(''), 1)
  assert.equal(readingMinutes('字'.repeat(400)), 1)
  assert.equal(readingMinutes('字'.repeat(900)), 2)
  assert.equal(readingMinutes(Array.from({ length: 660 }, () => 'word').join(' ')), 3)
})
