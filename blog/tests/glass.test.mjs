import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { specularSpot } from '../src/glass.js'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const app = read('src/App.vue')
const postView = read('src/components/PostView.vue')
const postList = read('src/components/PostList.vue')
const html = read('index.html')

/** 取 :root 里某个自定义属性的值 */
function token(name) {
  const match = styles.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return match ? match[1].trim() : ''
}

/** CSS 里带 glass 材质（backdrop-filter）的规则数 */
function backdropCount() {
  return (styles.match(/(?<!-)\bbackdrop-filter:/g) || []).length
}

test('液态玻璃令牌：材质 / 描边 / 镜面光泽 / 弥散光场都在 :root 定义', () => {
  for (const name of [
    'bg-base',
    'mesh-1',
    'mesh-2',
    'mesh-3',
    'mesh-4',
    'glass-fill',
    'glass-fill-strong',
    'glass-fill-lite',
    'glass-sheen',
    'glass-stroke',
    'glass-blur',
    'glass-shadow',
  ]) {
    assert.notEqual(token(name), '', `缺少令牌 --${name}`)
  }
  assert.match(token('glass-blur'), /blur\(\d+px\)/)
  assert.match(token('glass-fill'), /rgba\(255, 255, 255/)
  assert.match(token('glass-sheen'), /linear-gradient\(132deg/)
})

test('四色光学弥散底板：固定在最底层，body 透明才透得出来', () => {
  assert.match(styles, /\.ambient-mesh\s*\{[^}]*position: fixed;/)
  assert.match(styles, /\.ambient-mesh\s*\{[^}]*z-index: -1;/)
  assert.match(styles, /\.ambient-mesh\s*\{[^}]*filter: blur\(/)
  assert.match(styles, /\.ambient-mesh\s*\{[^}]*radial-gradient/)
  assert.match(styles, /\nbody\s*\{[^}]*background: transparent;/)
  assert.match(app, /class="ambient-mesh"/)
})

test('骨架面板都挂了玻璃材质（blur + 饱和），不再是纯实色卡片', () => {
  for (const sel of ['.site-header', '.sidebar', '.post-main', '.post-list', '.toc-rail', '.hero', '.dir-card', '.tag']) {
    const block = styles.slice(styles.indexOf(`${sel} {`))
    const rule = block.slice(0, block.indexOf('}'))
    assert.match(rule, /background-image:|backdrop-filter:/, `${sel} 不是玻璃材质`)
  }
  assert.ok(backdropCount() >= 10, `玻璃材质规则太少：${backdropCount()}`)
})

test('液态玻璃：指针镜面光斑只在 .glass-specular 上，且不改 sticky 定位', () => {
  assert.match(styles, /\.glass-specular::after/)
  assert.doesNotMatch(styles, /\.glass-specular\s*\{[^}]*position:/)
  assert.match(postView, /class="post-main glass-specular"/)
  assert.match(postView, /class="toc-rail glass-specular"/)
  assert.match(postList, /class="post-list glass-specular"/)
  assert.match(app, /class="hero glass-specular"/)
})

test('降级与无障碍：不支持 backdrop-filter 回退实色，reduced-motion 关掉动效', () => {
  assert.match(styles, /@supports not \(\(backdrop-filter: blur\(1px\)\)/)
  assert.match(styles, /prefers-reduced-motion: reduce[\s\S]*\.glass-specular::after\s*\{[^}]*display: none;/)
  assert.match(styles, /html\s*\{[^}]*overflow-x: clip;/)
  assert.match(styles, /body\s*\{[^}]*overflow-x: clip;/)
})

test('首屏底色与 index.html 防闪色一致', () => {
  const base = token('bg-base')
  assert.match(base, /^#[0-9a-fA-F]{6}$/)
  assert.ok(html.includes(base), `index.html 没跟上 --bg-base（${base}）`)
  assert.ok(html.includes(base), 'theme-color 也应与底色一致')
})

test('specularSpot: 指针坐标相对玻璃卡片取整', () => {
  const rect = { left: 100, top: 40 }
  assert.deepEqual(specularSpot(rect, 250, 140), { x: 150, y: 100 })
  assert.deepEqual(specularSpot(rect, 100.4, 39.6), { x: 0, y: 0 })
  assert.deepEqual(specularSpot({ left: 0, top: 0 }, 12.5, 7.4), { x: 13, y: 7 })
})
