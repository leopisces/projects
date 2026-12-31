import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')

function token(name) {
  const m = css.match(new RegExp(`--${name}:\\s*([^;]+);`))
  assert.ok(m, `styles.css 缺少令牌 --${name}`)
  return m[1].trim()
}

function rgb(hex) {
  let h = String(hex).replace('#', '').trim()
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  assert.match(h, /^[0-9a-f]{6}$/i, `不是合法的十六进制颜色：${hex}`)
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function lum(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test('设计令牌齐全（都是十六进制色）', () => {
  for (const name of ['paper', 'paper-2', 'sheet', 'ink', 'ink-2', 'ink-3', 'rule', 'rule-strong', 'accent', 'accent-wash', 'up', 'up-wash', 'down', 'down-wash', 'warn', 'warn-wash']) {
    const v = token(name)
    assert.match(v, /^#[0-9a-fA-F]{3,6}$/, `--${name} = ${v} 不是十六进制色`)
  }
  for (const name of ['r-xs', 'r-sm', 'r-md', 'r-lg', 'font-sans', 'font-num']) assert.ok(token(name).length > 0)
})

test('文字对比度 ≥ 4.5:1（正文、次要文字、涨跌色、强调色、警示色）', () => {
  const paper = token('paper')
  const sheet = token('sheet')
  const pairs = [
    ['ink', 'sheet'],
    ['ink', 'paper'],
    ['ink-2', 'sheet'],
    ['ink-2', 'paper'],
    ['ink-3', 'sheet'],
    ['ink-3', 'paper'],
    ['accent', 'sheet'],
    ['up', 'sheet'],
    ['up', 'paper'],
    ['down', 'sheet'],
    ['down', 'paper'],
    ['warn', 'sheet'],
  ]
  for (const [fg, bg] of pairs) {
    const ratio = contrast(token(fg), token(bg))
    assert.ok(ratio >= 4.5, `${fg} on ${bg} 对比度只有 ${ratio.toFixed(2)}`)
  }
  // 彩色底上的同色文字（标签 / chip）
  for (const [fg, bg] of [['up', 'up-wash'], ['down', 'down-wash'], ['warn', 'warn-wash'], ['accent', 'accent-wash']]) {
    const ratio = contrast(token(fg), token(bg))
    assert.ok(ratio >= 4.2, `${fg} on ${bg} 对比度 ${ratio.toFixed(2)} 太低`)
  }
})

test('A 股红涨绿跌：up 是红系、down 是绿系', () => {
  const [ur, ug, ub] = rgb(token('up'))
  assert.ok(ur > ug + 80 && ur > ub + 80, `--up 应为红色系：${token('up')}`)
  const [dr, dg, db] = rgb(token('down'))
  assert.ok(dg > dr + 40 && dg > db, `--down 应为绿色系：${token('down')}`)
  assert.match(css, /\.up\s*\{\s*color:\s*var\(--up\);/)
  assert.match(css, /\.down\s*\{\s*color:\s*var\(--down\);/)
})

test('数字用等宽 + tabular-nums（列对齐不跳动）', () => {
  assert.match(token('font-num'), /monospace|Consolas|SF Mono|Cascadia/)
  assert.match(css, /\.num\s*\{[^}]*font-variant-numeric:\s*tabular-nums/)
})

test('没有玻璃拟态残留；没有 !important；有 reduced-motion 与 focus-visible', () => {
  const glass = css.match(/backdrop-filter:\s*(?!none)/)
  assert.equal(glass, null, '不应使用 backdrop-filter 玻璃效果')
  assert.equal(/-webkit-backdrop-filter/.test(css), false)
  // 只允许在 reduced-motion 兜底块里用 !important（覆盖动画/过渡是必须的）
  const withoutReduced = css.replace(/@media\s*\(prefers-reduced-motion:[\s\S]*$/m, '')
  assert.equal(/!important/.test(withoutReduced), false, 'reduced-motion 之外不用 !important')
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(css, /:focus-visible\s*\{/)
})

test('index.html：中文 lang、主题色、图标、标题', () => {
  assert.match(indexHtml, /<html lang="zh-CN">/)
  assert.match(indexHtml, /name="viewport"/)
  assert.match(indexHtml, /name="theme-color" href|name="theme-color" content/)
  assert.match(indexHtml, /rel="icon"/)
  assert.match(indexHtml, /<title>[^<]*工作台[^<]*<\/title>/)
})
