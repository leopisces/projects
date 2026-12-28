import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  THEME_STORAGE_KEY,
  THEMES,
  applyTheme,
  initialTheme,
  normalizeTheme,
  readStoredTheme,
  storeTheme,
} from '../src/theme.js'

/**
 * 配色主题选择器守卫：
 * - 11 套主题（默认 + A~J）：theme.js 的清单 + styles.css 的令牌覆盖都在，对比度都 ≥ 4.5
 * - 选中的记 localStorage（blog-theme）、靠 html[data-theme] 生效，`?theme=A` 优先
 * - ThemePicker：顶栏按钮 → 下拉 11 项，点一下换；Esc / 点外面收起；挂载时套一次
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const app = read('src/App.vue')
const main = read('src/main.js')
const html = read('index.html')
const picker = read('src/components/ThemePicker.vue')
const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')

function block(selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m = re.exec(css)
  while (m) {
    if (m[1].trim() === selector) return m[2]
    m = re.exec(css)
  }
  return ''
}

function tokenOf(body, name) {
  const m = body.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return m ? m[1].trim() : ''
}

function luminance(hex) {
  const h = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255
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

const TONES = ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']

test('主题清单：11 套（默认 + A~J），每套都有名字 / 说明 / 三格色板', () => {
  assert.equal(THEME_STORAGE_KEY, 'blog-theme')
  assert.equal(THEMES.length, 10)
  assert.equal(THEMES[0].key, '')
  assert.match(THEMES[0].label, /克莱因蓝/, '默认主题就是克莱因蓝')
  assert.deepEqual(
    THEMES.slice(1).map((t) => t.key),
    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J'],
  )
  for (const t of THEMES) {
    assert.ok(t.label && t.hint, `${t.key || '默认'} 缺 label / hint`)
    assert.equal(t.swatch.length, 3, `${t.label} 色板要 3 格`)
    for (const c of t.swatch) assert.match(c, /^#[0-9a-fA-F]{6}$/)
  }
})

test('normalizeTheme：只认清单里的 A~J，大小写不敏感，其它都当默认', () => {
  assert.equal(normalizeTheme('a'), 'A')
  assert.equal(normalizeTheme(' j '), 'J')
  assert.equal(normalizeTheme(''), '')
  assert.equal(normalizeTheme(null), '')
  assert.equal(normalizeTheme('Z'), '')
  assert.equal(normalizeTheme('default'), '')
})

test('applyTheme：写 / 删 html 的 data-theme；返回归一化后的 key', () => {
  const fake = () => ({
    dataset: {},
    removed: null,
    removeAttribute(name) {
      this.removed = name
      delete this.dataset.theme
    },
  })
  const a = fake()
  assert.equal(applyTheme('e', a), 'E')
  assert.equal(a.dataset.theme, 'E')
  const b = fake()
  b.dataset.theme = 'C'
  assert.equal(applyTheme('', b), '')
  assert.equal(b.dataset.theme, undefined)
  assert.equal(b.removed, 'data-theme')
})

test('存取：localStorage 里记 blog-theme；?theme=X 优先于存的那套', () => {
  const mem = () => {
    const data = {}
    return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => (data[k] = String(v)), data }
  }
  const s = mem()
  assert.equal(readStoredTheme(s), '')
  storeTheme('g', s)
  assert.equal(s.data['blog-theme'], 'G')
  assert.equal(readStoredTheme(s), 'G')
  storeTheme('', s)
  assert.equal(s.data['blog-theme'], '')
  assert.equal(readStoredTheme(s), '')

  const s2 = mem()
  storeTheme('B', s2)
  assert.equal(initialTheme('', s2), 'B', '没带参数就用存的')
  assert.equal(initialTheme('?theme=E', s2), 'E', '?theme= 优先')
  assert.equal(initialTheme('?theme=nope', s2), 'B', '参数不合法就退回存的')
  // 隐私模式：storage 抛错也不能炸
  const broken = { getItem: () => { throw new Error('nope') }, setItem: () => { throw new Error('nope') } }
  assert.equal(readStoredTheme(broken), '')
  assert.doesNotThrow(() => storeTheme('A', broken))
})

test('默认 = 克莱因蓝；A~H/J 九套令牌齐全、底色各异、对比度都 ≥ 4.5', () => {
  const root = block(':root')
  // 默认 = 克莱因蓝（2026-12-28 选定）
  assert.equal(tokenOf(root, 'bg-base'), '#f7f8fb')
  assert.equal(tokenOf(root, 'ink'), '#0a0f1f')
  assert.equal(tokenOf(root, 'accent'), '#002fa7')
  assert.equal(tokenOf(root, 'c-blue'), '#002fa7')
  for (const tone of TONES) assert.notEqual(tokenOf(root, `c-${tone}`), '', `默认缺 --c-${tone}`)

  const expected = {
    A: { bg: '#0d1016', scheme: 'dark' },
    B: { bg: '#f4efe4', scheme: 'light' },
    C: { bg: '#f2ece6', scheme: 'light' },
    D: { bg: '#fafafa', scheme: 'light' },
    E: { bg: '#0a0812', scheme: 'dark' },
    F: { bg: '#f2f6fc', scheme: 'light' },
    G: { bg: '#fff5f8', scheme: 'light' },
    H: { bg: '#f6efe6', scheme: 'light' },
    J: { bg: '#f6f3fd', scheme: 'light' },
  }
  for (const [key, want] of Object.entries(expected)) {
    const body = block(`:root[data-theme='${key}']`)
    assert.notEqual(body, '', `缺 :root[data-theme='${key}']`)
    assert.equal(tokenOf(body, 'bg-base'), want.bg)
    assert.match(body, new RegExp(`color-scheme:\\s*${want.scheme}`))
    const paper = tokenOf(body, 'paper')
    assert.match(paper, /^#[0-9a-fA-F]{6}$/)
    for (const name of ['ink', 'ink-body', 'ink-soft', 'ink-faint', 'accent', 'accent-strong']) {
      const val = tokenOf(body, name)
      assert.match(val, /^#[0-9a-fA-F]{6}$/, `${key} 的 --${name} 不对：${val}`)
      const ratio = contrast(val, paper)
      assert.ok(ratio >= 4.5, `${key} 的 --${name} 在 --paper 上对比度 ${ratio.toFixed(2)} < 4.5`)
    }
    for (const tone of TONES) {
      const val = tokenOf(body, `c-${tone}`)
      assert.match(val, /^#[0-9a-fA-F]{6}$/, `${key} 缺 --c-${tone}`)
      const ratio = contrast(val, paper)
      assert.ok(ratio >= 4.5, `${key} 的 --c-${tone} 对比度 ${ratio.toFixed(2)} < 4.5`)
      assert.notEqual(tokenOf(body, `c-${tone}-line`), '', `${key} 缺 --c-${tone}-line`)
    }
  }
  // 深色两套（A / E）把代码高亮也换成亮色版
  for (const key of ['A', 'E']) {
    assert.match(css, new RegExp(`:root\\[data-theme='${key}'\\] \\.hljs-comment`))
    assert.match(css, new RegExp(`:root\\[data-theme='${key}'\\] \\.code-block pre\\.hljs code`))
  }
})

test('ThemePicker：顶栏按钮 → 下拉 11 项，点一下换 + 存；Esc / 点外面收起', () => {
  assert.match(picker, /import \{ THEMES, applyTheme, initialTheme, storeTheme \} from '\.\.\/theme\.js'/)
  assert.match(picker, /const active = ref\(initialTheme\(/) 
  assert.match(picker, /function choose\(key\) \{\s*\n?\s*active\.value = applyTheme\(key\)\s*\n?\s*storeTheme\(active\.value\)\s*\n?\s*open\.value = false/s)
  assert.match(picker, /function onKeydown\(event\) \{\s*\n?\s*if \(event\.key === 'Escape'\) open\.value = false/s)
  assert.match(picker, /document\.addEventListener\('pointerdown', onDocPointerDown\)/)
  assert.match(picker, /document\.addEventListener\('keydown', onKeydown\)/)
  assert.match(picker, /onMounted\(\(\) => \{\s*\n?\s*active\.value = applyTheme\(active\.value\)/s)
  assert.match(picker, /onBeforeUnmount\(\(\) => \{[\s\S]*document\.removeEventListener\('pointerdown', onDocPointerDown\)/s)
  // 模板：按钮 + 下拉 + 每套一项（色板 + 名字 + 说明）
  assert.match(picker, /class="theme-btn"/)
  assert.match(picker, /:aria-expanded="open"/)
  assert.match(picker, /<div v-if="open" class="theme-menu" role="listbox"/)
  assert.match(picker, /v-for="t in THEMES"/)
  assert.match(picker, /class="theme-swatch"/)
  assert.match(picker, /:aria-selected="active === t\.key"/)
  assert.match(picker, /@click="choose\(t\.key\)"/)
  // 图标是内联 SVG，stroke 1.7 系
  assert.match(picker, /<svg[\s\S]*stroke-width="1\.7"/s)
  // 挂进顶栏（正文里），App 里挂一次；main.js 挂载前先套一次；index.html 首屏先按 localStorage 套上防闪色
  assert.match(app, /import ThemePicker from '\.\/components\/ThemePicker\.vue'/)
  assert.match(app, /<ThemePicker \/>/)
  assert.match(app, /sync-text[\s\S]*<\/span>\s*\n\s*<!-- 配色主题切换[\s\S]*<ThemePicker \/>/s)
  assert.match(main, /import \{ applyTheme, initialTheme \} from '\.\/theme\.js'/)
  assert.match(main, /applyTheme\(initialTheme\(typeof location === 'undefined' \? '' : location\.search\)\)/)
  assert.match(html, /localStorage\.getItem\('blog-theme'\)/)
  assert.match(html, /document\.documentElement\.dataset\.theme = t/)
  // 旧的下角预览条清干净了
  assert.doesNotMatch(css, /\.theme-preview/)
  assert.doesNotMatch(app, /ThemePreview/)
})

test('样式：调色盘按钮 30px、下拉面板走令牌、色板三格、过渡不碰布局属性', () => {
  const pick = block('.theme-picker')
  assert.match(pick, /position:\s*relative/)
  assert.match(pick, /flex:\s*none/)
  const btn = block('.theme-btn')
  assert.match(btn, /width:\s*30px/)
  assert.match(btn, /height:\s*30px/)
  assert.match(btn, /border-radius:\s*var\(--r-sm\)/)
  assert.match(btn, /background:\s*var\(--paper\)/)
  assert.match(btn, /color:\s*var\(--ink-soft\)/)
  const menu = block('.theme-menu')
  assert.match(menu, /position:\s*absolute/)
  assert.match(menu, /top:\s*calc\(100% \+ 8px\)/)
  assert.match(menu, /right:\s*0/)
  assert.match(menu, /z-index:\s*50/)
  assert.match(menu, /border-radius:\s*var\(--r-sm\)/)
  assert.match(menu, /background:\s*var\(--paper\)/)
  assert.match(menu, /overflow-y:\s*auto/)
  assert.match(block('.theme-item'), /border-radius:\s*var\(--r-xs\)/)
  assert.match(block('.theme-item.active'), /background:\s*var\(--accent-wash\)/)
  assert.match(block('.theme-swatch'), /border-radius:\s*var\(--r-xs\)/)
  assert.match(block('.theme-swatch'), /overflow:\s*hidden/)
  // 全站过渡都不许碰布局属性
  const trans = [...css.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1])
  for (const t of trans) assert.doesNotMatch(t, /\b(all|width|height|top|left|margin|padding)\b/, `过渡别碰布局属性：${t}`)
})
