import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const app = read('src/App.vue')
const postView = read('src/components/PostView.vue')
const postList = read('src/components/PostList.vue')
const main = read('src/main.js')
const html = read('index.html')

/** 取 :root 里某个自定义属性的值 */
function token(name) {
  const match = styles.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return match ? match[1].trim() : ''
}

function hexToRgb(hex) {
  const h = hex.trim().replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const la = luminance(a)
  const lb = luminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

test('纸墨令牌：纸色 / 墨色 / 发丝线 / 印泥红 / 圆角 / 版心都在 :root 定义', () => {
  for (const name of [
    'bg-base',
    'paper',
    'paper-sunk',
    'ink',
    'ink-body',
    'ink-soft',
    'ink-faint',
    'rule',
    'rule-strong',
    'accent',
    'accent-strong',
    'accent-wash',
    'accent-line',
    'code-bg',
    'mark',
    'r-xs',
    'r-sm',
    'measure',
  ]) {
    assert.notEqual(token(name), '', `缺少令牌 --${name}`)
  }
  assert.match(token('bg-base'), /^#[0-9a-fA-F]{6}$/)
  assert.match(token('paper'), /^#[0-9a-fA-F]{6}$/)
  assert.equal(token('r-sm'), '4px', '圆角应收到 4px（纸是方的）')
  assert.match(token('measure'), /\d+em$/, '版心宽度单位是 em')
})

test('对比度：正文 / 次级 / 弱化 / 印泥红在纸面上都 ≥ 4.5:1', () => {
  const paper = token('paper')
  const cases = [
    ['ink', 7],
    ['ink-body', 7],
    ['ink-soft', 4.5],
    ['ink-faint', 4.5],
    ['accent-strong', 4.5],
    ['accent', 4.5],
  ]
  for (const [name, min] of cases) {
    const ratio = contrast(token(name), paper)
    assert.ok(ratio >= min, `--${name} 在 --paper 上对比度 ${ratio.toFixed(2)} < ${min}`)
  }
})

test('没有玻璃 / 光斑 / 弥散底板的残留', () => {
  assert.equal(existsSync(new URL('../src/glass.js', import.meta.url)), false, 'src/glass.js 应已删除')
  for (const [name, text] of [['styles.css', styles], ['App.vue', app], ['PostView.vue', postView], ['PostList.vue', postList], ['main.js', main]]) {
    assert.doesNotMatch(text, /backdrop-filter/, `${name} 里还有 backdrop-filter`)
    assert.doesNotMatch(text, /glass-specular|glass-fill|glass-sheen|glass-blur|glass-shadow|glass-stroke/, `${name} 里还有玻璃令牌`)
    assert.doesNotMatch(text, /ambient-mesh|--mesh-|attachGlassSpecular/, `${name} 里还有弥散光场 / 镜面光斑`)
  }
})

test('圆角只用令牌 / 50% / 0，没有大圆角与胶囊', () => {
  const values = [...styles.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => m[1].trim())
  for (const v of values) {
    assert.match(v, /^(var\(--r-(xs|sm)\)|50%|0)$/, `出现了计划外的圆角：${v}`)
  }
  assert.ok(values.length > 10)
})

test('版心：正文限宽、图片栅格用 minmax(0, 1fr)、标题可断词', () => {
  assert.match(styles, /\.markdown-body p,\s*\n?.*max-width: var\(--measure\)/s)
  assert.match(styles, /grid-template-columns: 236px minmax\(0, 1fr\)/)
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\) clamp\(/)
  assert.match(styles, /overflow-x: clip/)
  assert.doesNotMatch(styles, /overflow-x:\s*hidden/)
  assert.doesNotMatch(styles, /100vw/)
})

test('镜像：页边日期列 + 右侧 sticky 目录卡仍然在', () => {
  assert.match(postList, /class="post-date"/)
  assert.match(postList, /class="post-body"/)
  assert.match(styles, /\.post-link\s*\{[^}]*grid-template-columns: 92px minmax\(0, 1fr\)/s)
  assert.match(styles, /\.toc-rail\s*\{[^}]*position: sticky;/s)
  assert.match(styles, /@media \(min-width: 1240px\)[\s\S]*\.toc-rail\s*\{[^}]*display: block;/)
})

test('签名细节：版心刻度尺只在首页刊头与文章刊头出现', () => {
  const ruler = styles.match(/repeating-linear-gradient\(/g) || []
  assert.equal(ruler.length, 1, '刻度线只应写一次（hero-rule 与 post-header::after 共用）')
  assert.match(styles, /\.hero-rule,\s*\n\.post-header::after\s*\{[^}]*repeating-linear-gradient\(/s)
  assert.doesNotMatch(styles, /\.hero::before|\.hero::after/)
})

test('无障碍：focus-visible / reduced-motion / 动态过渡只碰颜色类属性', () => {
  assert.match(styles, /:focus-visible\s*\{[^}]*outline: 2px solid var\(--accent\);/s)
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none !important/)
  const transitions = [...styles.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1].trim())
  for (const t of transitions) {
    assert.doesNotMatch(t, /\ball\b/, `禁止 transition: all → ${t}`)
    assert.doesNotMatch(t, /\b(width|height|top|left|margin|padding)\b/, `禁止过渡布局属性 → ${t}`)
  }
})

test('字体只用本地打包，不引 Google Fonts CDN', () => {
  assert.match(main, /@fontsource-variable\/newsreader/)
  assert.doesNotMatch(main + html + styles, /fonts\.googleapis|fonts\.gstatic/)
})

test('首屏底色与 index.html 防闪色一致', () => {
  const base = token('bg-base')
  assert.ok(html.includes(base), `index.html 没跟上 --bg-base（${base}）`)
  assert.match(html, new RegExp(`name="theme-color" content="${base}"`))
})
