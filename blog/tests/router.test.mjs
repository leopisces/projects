import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDirHref, buildDocHref, buildTagHref, parseHash } from '../src/lib/router.js'

test('parseHash: 首页', () => {
  assert.deepEqual(parseHash(''), { name: 'home' })
  assert.deepEqual(parseHash('#'), { name: 'home' })
  assert.deepEqual(parseHash('#/'), { name: 'home' })
})

test('parseHash: 文档页（含多级目录）', () => {
  assert.deepEqual(parseHash('#/doc/2026-12-24-hello-blog'), {
    name: 'doc',
    slug: '2026-12-24-hello-blog',
    anchor: '',
  })
  assert.deepEqual(parseHash('#/doc/技术/前端/Vite 笔记'), {
    name: 'doc',
    slug: '技术/前端/Vite 笔记',
    anchor: '',
  })
  assert.deepEqual(parseHash(`#/doc/${encodeURIComponent('技术')}/${encodeURIComponent('Vite 笔记')}`), {
    name: 'doc',
    slug: '技术/Vite 笔记',
    anchor: '',
  })
  assert.deepEqual(parseHash('#/doc/人月神话?to=brooks-定律'), {
    name: 'doc',
    slug: '人月神话',
    anchor: 'brooks-定律',
  })
})

test('parseHash: 文件夹页（含多级目录）', () => {
  assert.deepEqual(parseHash('#/dir/技术'), { name: 'dir', path: '技术' })
  assert.deepEqual(parseHash('#/dir/技术/前端'), { name: 'dir', path: '技术/前端' })
  assert.deepEqual(parseHash(`#/dir/${encodeURIComponent('读书笔记')}`), { name: 'dir', path: '读书笔记' })
})

test('parseHash: 标签页', () => {
  assert.deepEqual(parseHash('#/tag/随笔'), { name: 'tag', tag: '随笔' })
  assert.deepEqual(parseHash(`#/tag/${encodeURIComponent('读书笔记')}`), { name: 'tag', tag: '读书笔记' })
})

test('parseHash: 未知路径归为 notfound', () => {
  assert.deepEqual(parseHash('#/whatever'), { name: 'notfound', path: '/whatever' })
  assert.deepEqual(parseHash('#/doc'), { name: 'notfound', path: '/doc' })
  assert.deepEqual(parseHash('#/dir'), { name: 'notfound', path: '/dir' })
})

test('parseHash: 忽略查询串，容忍错误转义', () => {
  assert.deepEqual(parseHash('#/doc/a?x=1'), { name: 'doc', slug: 'a', anchor: '' })
  assert.deepEqual(parseHash('#/doc/%E0%A4%A'), { name: 'doc', slug: '%E0%A4%A', anchor: '' })
})

test('buildDocHref / buildDirHref: 中文与空格逐段编码，且能被 parseHash 还原', () => {
  const href = buildDocHref('技术/前端/Vite 笔记')
  assert.equal(href, '#/doc/%E6%8A%80%E6%9C%AF/%E5%89%8D%E7%AB%AF/Vite%20%E7%AC%94%E8%AE%B0')
  assert.deepEqual(parseHash(href), { name: 'doc', slug: '技术/前端/Vite 笔记', anchor: '' })
  assert.equal(buildDocHref('技术/前端/Vite 笔记', '开发-环境'), `${href}?to=%E5%BC%80%E5%8F%91-%E7%8E%AF%E5%A2%83`)
  assert.deepEqual(parseHash(buildDocHref('技术/前端/Vite 笔记', '开发-环境')), {
    name: 'doc',
    slug: '技术/前端/Vite 笔记',
    anchor: '开发-环境',
  })

  const dirHref = buildDirHref('技术/前端')
  assert.deepEqual(parseHash(dirHref), { name: 'dir', path: '技术/前端' })
  assert.equal(buildDirHref(''), '#/')

  assert.deepEqual(parseHash(buildTagHref('读书笔记')), { name: 'tag', tag: '读书笔记' })
})
