import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeTags, parseFrontmatter, parseFrontmatterBlock, parseScalar } from '../src/lib/frontmatter.js'

test('parseScalar: 标量类型', () => {
  assert.equal(parseScalar('hello'), 'hello')
  assert.equal(parseScalar('"带 空格 的标题"'), '带 空格 的标题')
  assert.equal(parseScalar("'单引号''转义'"), "单引号'转义")
  assert.equal(parseScalar('true'), true)
  assert.equal(parseScalar('false'), false)
  assert.equal(parseScalar('42'), 42)
  assert.equal(parseScalar('3.5'), 3.5)
  assert.equal(parseScalar('2026-12-24'), '2026-12-24')
  assert.deepEqual(parseScalar('[a, b, c]'), ['a', 'b', 'c'])
  assert.deepEqual(parseScalar('[a, "b, c"]'), ['a', 'b, c'])
  assert.deepEqual(parseScalar('[]'), [])
})

test('parseFrontmatter: 基本字段 + 正文', () => {
  const raw = `---
title: 你好，世界
date: 2026-12-24
tags: [随笔, 技术]
summary: 一句话摘要
pinned: true
---

正文第一段。

## 小标题
`
  const { data, body } = parseFrontmatter(raw)
  assert.equal(data.title, '你好，世界')
  assert.equal(data.date, '2026-12-24')
  assert.deepEqual(data.tags, ['随笔', '技术'])
  assert.equal(data.summary, '一句话摘要')
  assert.equal(data.pinned, true)
  assert.equal(body, '正文第一段。\n\n## 小标题\n')
})

test('parseFrontmatter: 块级列表写法', () => {
  const { data } = parseFrontmatter(`---
title: 测试
tags:
  - 读书笔记
  - 软件工程
---

正文`)
  assert.deepEqual(data.tags, ['读书笔记', '软件工程'])
})

test('parseFrontmatter: 逗号分隔的 tags 字符串也能归一成数组', () => {
  const { data } = parseFrontmatter(`---
title: 测试
tags: 随笔, 技术，生活
---

正文`)
  assert.deepEqual(normalizeTags(data.tags), ['随笔', '技术', '生活'])
})

test('parseFrontmatter: 没有 frontmatter 时整篇当正文', () => {
  const raw = '# 只有正文\n\n没有头部。'
  const { data, body } = parseFrontmatter(raw)
  assert.deepEqual(data, {})
  assert.equal(body, raw)
})

test('parseFrontmatter: 没有闭合分隔线时不当成 frontmatter', () => {
  const raw = '---\ntitle: 半截\n\n正文'
  const { data, body } = parseFrontmatter(raw)
  assert.deepEqual(data, {})
  assert.equal(body, raw)
})

test('parseFrontmatter: CRLF 与 BOM 不影响解析', () => {
  const raw = '\uFEFF---\r\ntitle: 换行测试\r\ndate: 2026-01-02\r\n---\r\n\r\n正文第一行\r\n'
  const { data, body } = parseFrontmatter(raw)
  assert.equal(data.title, '换行测试')
  assert.equal(data.date, '2026-01-02')
  assert.equal(body, '正文第一行\n')
})

test('parseFrontmatterBlock: 忽略注释与空行', () => {
  const data = parseFrontmatterBlock('# 注释\ntitle: A\n\nslug: b\n')
  assert.deepEqual(data, { title: 'A', slug: 'b' })
})

test('normalizeTags: 去重、去空白、忽略空项', () => {
  assert.deepEqual(normalizeTags([' a ', 'a', '', 'b']), ['a', 'b'])
  assert.deepEqual(normalizeTags(undefined), [])
  assert.deepEqual(normalizeTags('a, , b'), ['a', 'b'])
})
