import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  REVEAL_CLASS,
  REVEAL_SELECTOR,
  VISIBLE_CLASS,
  isInView,
  setupReveal,
} from '../src/reveal.js'

/**
 * 滚动入场（src/reveal.js）：
 * 视口外的正文块由 JS 自己加 .reveal 藏起来，滚进视口再加 .is-visible 显形。
 * 这里用假元素 + 假 IntersectionObserver 测行为（node 里没有 DOM），再守卫样式与接线。
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const postView = read('src/components/PostView.vue')

class FakeObserver {
  static instances = []

  constructor(callback, options) {
    this.callback = callback
    this.options = options
    this.observed = []
    this.disconnected = false
    FakeObserver.instances.push(this)
  }

  observe(el) {
    this.observed.push(el)
  }

  unobserve(el) {
    this.observed = this.observed.filter((item) => item !== el)
  }

  disconnect() {
    this.disconnected = true
    this.observed = []
  }

  emit(entries) {
    this.callback(entries)
  }
}

/** 极简假元素：只要有 getBoundingClientRect + classList 就够 reveal 用 */
function fakeEl(top, height = 40) {
  const classes = new Set()
  return {
    top,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    getBoundingClientRect: () => ({ top, bottom: top + height }),
  }
}

function fakeRoot(elements) {
  return {
    selector: '',
    querySelectorAll(selector) {
      this.selector = selector
      return elements
    },
  }
}

test('isInView：视口内的算在内（底部留 8% 提前量），缺 rect 时保守算在内', () => {
  assert.equal(isInView({ top: 100 }, 900), true)
  assert.equal(isInView({ top: 900 * 0.9 }, 900), true)
  assert.equal(isInView({ top: 900 * 0.95 }, 900), false)
  assert.equal(isInView({ top: 1500 }, 900), false)
  assert.equal(isInView(null, 900), true)
})

test('setupReveal：首屏的块不动，视口外的先藏起来等滚进来', () => {
  FakeObserver.instances = []
  const inView = fakeEl(120)
  const below1 = fakeEl(1200)
  const below2 = fakeEl(1800)
  const root = fakeRoot([inView, below1, below2])

  const stop = setupReveal(root, { Observer: FakeObserver, viewportHeight: 900, reducedMotion: false })

  assert.equal(root.selector, REVEAL_SELECTOR)
  assert.equal(FakeObserver.instances.length, 1)
  const observer = FakeObserver.instances[0]
  // 首屏已经在视口里的块不加隐藏类、也不进观察队列
  assert.equal(inView.classList.contains(REVEAL_CLASS), false)
  assert.equal(observer.observed.includes(inView), false)
  // 视口外的块：先加 .reveal，再交给 observer
  for (const el of [below1, below2]) {
    assert.equal(el.classList.contains(REVEAL_CLASS), true)
    assert.equal(observer.observed.includes(el), true)
  }
  assert.match(observer.options.rootMargin, /-10%/)
  assert.equal(observer.options.threshold, 0)

  // 滚进视口 → 显形并从队列里摘掉（不再回收，滚回去不闪）
  observer.emit([{ target: below1, isIntersecting: true }])
  assert.equal(below1.classList.contains(VISIBLE_CLASS), true)
  assert.equal(observer.observed.includes(below1), false)
  assert.equal(below2.classList.contains(VISIBLE_CLASS), false)

  // 还没滚到 → 什么都不做
  observer.emit([{ target: below2, isIntersecting: false }])
  assert.equal(below2.classList.contains(VISIBLE_CLASS), false)

  stop()
  assert.equal(observer.disconnected, true)
})

test('setupReveal：没 IntersectionObserver / 减弱动效 / 没容器 → 一个字都不藏', () => {
  const below = fakeEl(1600)
  const root = fakeRoot([below])

  // node 环境没有 IntersectionObserver，走默认参数就该直接退出
  assert.equal(typeof globalThis.IntersectionObserver, 'undefined')
  const stopDefault = setupReveal(root, { viewportHeight: 900, reducedMotion: false })
  assert.equal(below.classList.contains(REVEAL_CLASS), false)
  assert.doesNotThrow(() => stopDefault())

  // 开了减弱动效：内容保持原样可见
  FakeObserver.instances = []
  const stopReduced = setupReveal(root, {
    Observer: FakeObserver,
    viewportHeight: 900,
    reducedMotion: true,
  })
  assert.equal(below.classList.contains(REVEAL_CLASS), false)
  assert.equal(FakeObserver.instances.length, 0)
  assert.doesNotThrow(() => stopReduced())

  // 容器还没挂上（null）也不该炸
  assert.doesNotThrow(() => setupReveal(null, { Observer: FakeObserver }))
})

test('setupReveal：元素全在首屏里就不建 observer', () => {
  FakeObserver.instances = []
  const root = fakeRoot([fakeEl(60), fakeEl(300)])
  const stop = setupReveal(root, { Observer: FakeObserver, viewportHeight: 900, reducedMotion: false })
  assert.equal(FakeObserver.instances.length, 0)
  assert.doesNotThrow(() => stop())
})

test('接线：PostView 把滚动入场挂在正文容器上，并在卸载 / 重渲染时收回', () => {
  assert.match(postView, /import \{ setupReveal \} from '\.\.\/reveal\.js'/)
  assert.match(postView, /<div ref="bodyEl" class="markdown-body" v-html="doc\.html" \/>/)
  assert.match(postView, /const bodyEl = ref\(null\)/)
  assert.match(postView, /stopReveal = setupReveal\(bodyEl\.value\)/)
  assert.match(postView, /function enhanceBody\(\)/)
  // 卸载时断开 observer
  assert.match(postView, /onBeforeUnmount\([\s\S]*stopReveal\(\)/s)
  // 实时同步（v-html 重渲染）后重挂
  assert.match(postView, /watch\(\s*\n?\s*\(\) => \[props\.doc\.slug, props\.doc\.html\]/)
})

test('样式：.reveal 只动 opacity / transform，减弱动效时直接显形', () => {
  const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')
  const reveal = css.match(/\.reveal\s*\{([^}]*)\}/)
  assert.ok(reveal, '缺少 .reveal 样式')
  assert.match(reveal[0], /opacity:\s*0/)
  assert.match(reveal[0], /transform:\s*translate3d\(/)
  assert.match(reveal[0], /transition:\s*opacity var\(--dur-slow\) var\(--ease-out\),\s*transform var\(--dur-slow\) var\(--ease-out\)/)
  assert.doesNotMatch(reveal[0], /\b(width|height|top|left|margin|padding|all)\b/)

  const visible = css.match(/\.reveal\.is-visible\s*\{([^}]*)\}/)
  assert.ok(visible, '缺少 .reveal.is-visible 样式')
  assert.match(visible[0], /opacity:\s*1/)
  assert.match(visible[0], /transform:\s*none/)

  // 隐藏态起点是 opacity: 0 → 减弱动效必须显式解除，否则内容会消失
  const reduced = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(reduced, '缺少 prefers-reduced-motion 媒体查询')
  assert.match(reduced[0], /\.reveal\s*\{[^}]*opacity:\s*1 !important/s)
  assert.match(reduced[0], /\.reveal\s*\{[^}]*transform:\s*none !important/s)
})
