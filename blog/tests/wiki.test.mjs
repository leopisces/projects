import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildWikiIndex, collectBacklinks, findUnresolvedLinks, normalizeKey } from '../src/lib/wiki.js'
import { highlightHtml } from '../src/lib/highlight.js'
import { renderMarkdown } from '../src/lib/markdown.js'

const posts = [
  { slug: '说明/开始使用', path: '说明/开始使用.md', title: '开始使用', wikiLinks: [{ target: 'Markdown 速查' }] },
  {
    slug: '技术/Markdown 速查',
    path: '技术/Markdown 速查.md',
    title: 'Markdown 速查',
    wikiLinks: [{ target: '技术/前端/Vite 笔记' }, { target: '不存在' }],
  },
  { slug: '技术/前端/Vite 笔记', path: '技术/前端/Vite 笔记.md', title: 'Vite 笔记', wikiLinks: [{ target: '开始使用' }] },
  { slug: '读书笔记/人月神话', path: '读书笔记/人月神话.md', title: '人月神话', wikiLinks: [] },
]

test('normalizeKey: 去后缀、统一斜杠、小写、全角转半角', () => {
  assert.equal(normalizeKey('技术\\前端\\Vite 笔记.MD'), '技术/前端/vite 笔记')
  assert.equal(normalizeKey('ＡＢＣ'), 'abc')
  assert.equal(normalizeKey(''), '')
})

test('buildWikiIndex: 按路径 / 路径后缀 / 文件名 / 标题解析', () => {
  const index = buildWikiIndex(posts)
  assert.equal(index.resolve('Markdown 速查'), '技术/Markdown 速查')
  assert.equal(index.resolve('markdown 速查.md'), '技术/Markdown 速查')
  assert.equal(index.resolve('技术/Markdown 速查'), '技术/Markdown 速查')
  assert.equal(index.resolve('前端/Vite 笔记'), '技术/前端/Vite 笔记')
  assert.equal(index.resolve('Vite 笔记'), '技术/前端/Vite 笔记')
  assert.equal(index.resolve('开始使用'), '说明/开始使用')
  assert.equal(index.resolve('人月神话'), '读书笔记/人月神话')
  assert.equal(index.resolve('不存在的东西'), null)
  assert.equal(index.resolve(''), null)
})

test('collectBacklinks: 谁引用了我', () => {
  const index = buildWikiIndex(posts)
  const backlinks = collectBacklinks(posts, index)
  assert.deepEqual(backlinks['技术/Markdown 速查'], [{ slug: '说明/开始使用', title: '开始使用' }])
  assert.deepEqual(backlinks['技术/前端/Vite 笔记'], [{ slug: '技术/Markdown 速查', title: 'Markdown 速查' }])
  assert.deepEqual(backlinks['说明/开始使用'], [{ slug: '技术/前端/Vite 笔记', title: 'Vite 笔记' }])
  assert.equal(backlinks['读书笔记/人月神话'], undefined)
  assert.deepEqual(findUnresolvedLinks(posts, index), [{ from: '技术/Markdown 速查', target: '不存在' }])
})

test('renderMarkdown: [[文档]] 解析成文档链接（有 resolver）', () => {
  const resolveWikiLink = (target) => (target === 'Vite 笔记' ? '技术/前端/Vite 笔记' : null)
  const { html, wikiLinks } = renderMarkdown('看 [[Vite 笔记]] 和 [[不存在的文档]]', { resolveWikiLink })
  assert.deepEqual(wikiLinks, [
    { target: 'Vite 笔记', alias: '', anchor: '' },
    { target: '不存在的文档', alias: '', anchor: '' },
  ])
  assert.match(html, /<a class="wikilink" href="#\/doc\/[^"]*">Vite 笔记<\/a>/)
  assert.match(html, /<span class="wikilink wikilink-missing"[^>]*>不存在的文档<\/span>/)
  assert.match(html, /未找到文档：不存在的文档/)
})

test('renderMarkdown: [[文档|别名]] 与 [[文档#标题]]', () => {
  const { html, wikiLinks } = renderMarkdown('[[Vite 笔记|看这篇]] 与 [[Vite 笔记#开发时的实时链路]]', {
    resolveWikiLink: () => '技术/前端/Vite 笔记',
  })
  assert.equal(wikiLinks[0].alias, '看这篇')
  assert.equal(wikiLinks[1].anchor, '开发时的实时链路')
  assert.match(html, />看这篇<\/a>/)
  assert.match(html, /href="#\/doc\/[^"]*\?to=[^"]*"/)
  assert.match(html, />Vite 笔记#开发时的实时链路<\/a>/)
})

test('renderMarkdown: 没有 resolver 时 wikilink 显示为未找到；代码块里的不算', () => {
  const noResolver = renderMarkdown('[[某文档]]')
  assert.match(noResolver.html, /wikilink-missing/)
  assert.equal(noResolver.wikiLinks.length, 1)

  const inCode = renderMarkdown('```md\n[[不算引用]]\n```\n\n行内 `[[也不算]]` 和 \\[\\[转义的\\]\\]')
  assert.equal(inCode.wikiLinks.length, 0)
  assert.match(inCode.html, /\[\[不算引用\]\]/)
  assert.match(inCode.html, /\[\[转义的\]\]/)
})

test('highlightHtml: 命中词包 mark，且对 HTML 做转义', () => {
  assert.equal(highlightHtml('Markdown 语法速查', 'markdown'), '<mark>Markdown</mark> 语法速查')
  assert.equal(highlightHtml('A 与 B', 'a b'), '<mark>A</mark> 与 <mark>B</mark>')
  assert.equal(highlightHtml('没有命中', 'zzz'), '没有命中')
  assert.equal(highlightHtml('搜索', ''), '搜索')
  assert.equal(
    highlightHtml('<img src=x onerror=alert(1)>', '<img'),
    '<mark>&lt;img</mark> src=x onerror=alert(1)&gt;',
  )
})

test('wikilink 的显示文字进入纯文本（可被搜索）', () => {
  const { plainText } = renderMarkdown('参考 [[Markdown 语法速查]] 与 [[人月神话|那本书]]')
  assert.match(plainText, /参考 Markdown 语法速查 与 那本书/)
})
