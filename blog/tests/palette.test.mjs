import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TONES, toneOf, toneOfPath, topFolderOf } from '../src/lib/palette.js'

/**
 * 色签守卫（2026-12-26 起）：
 * 文件夹 / 标签 / 年份按名字稳定取六个低饱和印泥色之一；色值只放 :root 的 --c-* 令牌，
 * 组件里只认 .tone-<名> → var(--tone) / --tone-wash / --tone-line。
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')
const app = read('src/App.vue')
const folderTree = read('src/components/FolderTree.vue')
const dirView = read('src/components/DirView.vue')
const postList = read('src/components/PostList.vue')
const postView = read('src/components/PostView.vue')

function token(name) {
  const match = styles.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return match ? match[1].trim() : ''
}

function ruleBody(selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m = re.exec(css)
  while (m) {
    const prelude = m[1].split(',').map((s) => s.trim())
    if (prelude.includes(selector)) return m[2]
    m = re.exec(css)
  }
  return ''
}

function luminance(hex) {
  const h = hex.trim().replace('#', '')
  const rgb = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

function contrast(a, b) {
  const [hi, lo] = luminance(a) > luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)]
  return (hi + 0.05) / (lo + 0.05)
}

test('色签：同一个名字永远同一个色，六色都能命中，大小写与首尾空格不敏感', () => {
  assert.deepEqual(TONES, ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre'])
  for (const name of ['SaaS', 'AI工具', '公司', '生产管理', '随笔', '2026', '']) {
    assert.ok(TONES.includes(toneOf(name)), `${name} 取到未知色签`)
    assert.equal(toneOf(name), toneOf(name), '同一个名字必须稳定')
  }
  assert.equal(toneOf('SaaS'), toneOf(' saas '))
  assert.ok(TONES.includes(toneOf(undefined)), '空值要有兑底色')
  // 哈希得散得开：200 个名字六色都要用到
  const used = new Set(Array.from({ length: 200 }, (_, i) => toneOf(`笔记-${i}`)))
  assert.equal(used.size, TONES.length, `六色没用全：${[...used].join(',')}`)
})

test('路径取色：同一顶级目录的文章共用一个色签', () => {
  assert.equal(topFolderOf('SaaS/生产管理/成品检查图纸扫码逻辑.md'), 'SaaS')
  assert.equal(topFolderOf('随手记.md'), '随手记')
  assert.equal(topFolderOf(''), '')
  assert.equal(toneOfPath('SaaS/生产管理/a.md'), toneOf('SaaS'))
  assert.equal(toneOfPath('SaaS/财务/b.md'), toneOf('SaaS'))
  assert.equal(toneOfPath('公司/公司使命愿景价值观.md'), toneOf('公司'))
})

test('色签令牌：六色都在 :root 定义，白底对比度 ≥ 4.5，各有 wash / line', () => {
  for (const tone of TONES) {
    const hex = token(`c-${tone}`)
    assert.match(hex, /^#[0-9a-fA-F]{6}$/, `缺少 --c-${tone}`)
    const ratio = contrast(hex, token('paper'))
    assert.ok(ratio >= 4.5, `--c-${tone} 在 --paper 上对比度 ${ratio.toFixed(2)} < 4.5`)
    assert.notEqual(token(`c-${tone}-wash`), '', `缺少 --c-${tone}-wash`)
    assert.notEqual(token(`c-${tone}-line`), '', `缺少 --c-${tone}-line`)
  }
})

test('色签类：.tone-<名> 把 --tone / --tone-wash / --tone-line 指向对应令牌', () => {
  for (const tone of TONES) {
    const body = ruleBody(`.tone-${tone}`)
    assert.match(body, new RegExp(`--tone:\\s*var\\(--c-${tone}\\)`), `.tone-${tone} 没接上 --tone`)
    assert.match(body, new RegExp(`--tone-wash:\\s*var\\(--c-${tone}-wash\\)`))
    assert.match(body, new RegExp(`--tone-line:\\s*var\\(--c-${tone}-line\\)`))
  }
})

test('色签落地：文件夹 / 标签 / 文章行 / 年份都按名字取色', () => {
  assert.match(folderTree, /:class="`tone-\$\{toneOf\(node\.name\)\}`"/)
  assert.match(dirView, /:class="`tone-\$\{toneOf\(child\.name\)\}`"/)
  assert.match(dirView, /class="dir-title" :class="`tone-\$\{toneOf\(dir\.name\)\}`"/)
  assert.match(app, /:class="`tone-\$\{toneOf\(dir\.name\)\}`"/)
  assert.match(app, /`tone-\$\{toneOf\(tag\.name\)\}`/)
  assert.match(app, /class="hero-stat tone-blue"/)
  assert.match(app, /class="section-title tone-blue"/)
  assert.match(app, /class="section-title tone-ochre"/)
  assert.match(postList, /toneOfPath\(post\.path\)/)
  assert.equal((postList.match(/toneOf\(tag\)/g) || []).length, 2, '列表两条分支的标签都要取色')
  assert.match(postList, /toneOf\(group\.year \|\| 'flat'\)/)
  assert.match(postView, /toneOf\(tag\)/)
})

test('色签用到了样式里：目录 / 文件夹卡 / 标签 / 文章行 / 年份', () => {
  assert.match(ruleBody('.tree-link.active'), /color:\s*var\(--tone/)
  assert.match(ruleBody('.tree-link.active'), /background:\s*var\(--tone-wash/)
  assert.match(ruleBody('.tree-link.active::before'), /background:\s*var\(--tone/)
  assert.match(ruleBody('.tree-folder'), /color:\s*var\(--tone, var\(--ink-faint\)\)/)
  assert.match(ruleBody('.dir-card'), /border-left:\s*2px solid var\(--tone/)
  assert.match(ruleBody('.dir-card-icon'), /color:\s*var\(--tone, var\(--ink-faint\)\)/)
  assert.match(ruleBody('.tag'), /color:\s*var\(--tone, var\(--ink-soft\)\)/)
  assert.match(ruleBody('.tag.active'), /border-bottom-color:\s*var\(--tone, var\(--accent\)\)/)
  assert.match(ruleBody('.post-link:hover'), /background:\s*var\(--tone-wash/)
  assert.match(ruleBody('.post-link:hover .post-title'), /color:\s*var\(--tone, var\(--accent-strong\)\)/)
  assert.match(ruleBody('.year-title::before'), /background:\s*var\(--tone, var\(--accent\)\)/)
})

test('点缀色：顶栏发丝渐变 / 印章渐变 / 进度条渐变都用色签令牌', () => {
  const hairline = ruleBody('.site-header::after')
  assert.match(hairline, /linear-gradient\(/)
  assert.match(hairline, /var\(--c-blue\)/)
  assert.match(hairline, /var\(--c-plum\)/)
  assert.doesNotMatch(hairline, /repeating-linear-gradient/, '刻度线是签名细节，顶栏不能再写一条 repeating')
  assert.match(ruleBody('.brand-mark'), /linear-gradient\(140deg, var\(--c-blue\), var\(--c-violet\)\)/)
  assert.match(ruleBody('.read-progress-bar'), /linear-gradient\(90deg, var\(--c-blue\), var\(--c-indigo\)/)
})

test('目录默认折叠：只展开当前文章 / 目录所在的那条分支', () => {
  assert.match(folderTree, /const open = ref\(false\)/, '目录默认应是折叠的')
  assert.doesNotMatch(folderTree, /const open = ref\(true\)/)
  // 当前分支仍由 expandPath 自动展开；不在路径上的保持折叠
  assert.match(folderTree, /path === props\.node\.path \|\| path\.startsWith\(props\.node\.path \+ '\/'\)/)
  assert.match(folderTree, /open\.value = true/)
  assert.match(folderTree, /<ul v-show="open" class="tree-children">/)
})
