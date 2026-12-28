import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

/**
 * 动效 / 图标守卫（2026-12-26 起）：
 * 换场动画、列表错落入场、阅读进度、回到顶部、图标，全部只动 opacity / transform，
 * 时长与缓动走 :root 令牌，reduced-motion 下一律关闭。
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const styles = read('src/styles.css')
const css = styles.replace(/\/\*[\s\S]*?\*\//g, '') // 去注释的 CSS，规则前导符才好切
const app = read('src/App.vue')
const postView = read('src/components/PostView.vue')
const postList = read('src/components/PostList.vue')
const dirView = read('src/components/DirView.vue')

/** 取 :root 里某个自定义属性的值 */
function token(name) {
  const match = styles.match(new RegExp(`--${name}:\\s*([^;]+);`))
  return match ? match[1].trim() : ''
}

/** 逐个规则扫描：prelude { body }；prelude 按逗号拆开算（支持 a, b{} 这种合并写法） */
function allBodies(selector) {
  const bodies = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m = re.exec(css)
  while (m) {
    const prelude = m[1].split(',').map((s) => s.trim())
    if (prelude.includes(selector)) bodies.push(m[2])
    m = re.exec(css)
  }
  return bodies
}

/** 选择器所在第一条规则的声明体 */
function ruleBody(selector) {
  const bodies = allBodies(selector)
  return bodies.length ? bodies[0] : ''
}

/** 逗号列表里的某一项（例如 `.fade-enter-active,\n.fade-leave-active {}`） */
function ruleBodyInList(selector) {
  return ruleBody(selector)
}

/** 一条规则里所有 transition / animation 的值 */
function motionValues(body) {
  return [...body.matchAll(/(?:transition|animation)(?:-delay)?:\s*([^;]+);/g)].map((m) => m[1].trim())
}

/** 取一个 @keyframes 的完整文本（含嵌套大括号，不能用 [^}] 硬切） */
function keyframes(name) {
  const start = css.indexOf(`@keyframes ${name} {`)
  assert.notEqual(start, -1, `缺少 @keyframes ${name}`)
  let depth = 0
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(start, i + 1)
    }
  }
  return ''
}

const LAYOUT_PROPS = /\b(all|width|height|top|left|margin|padding)\b/

/** 过渡 / 动画值里不许出现布局属性（只允许 opacity / transform 这类合成属性） */
function assertNoLayoutMotion(selector, body) {
  const values = motionValues(body)
  assert.ok(values.length > 0, `${selector} 应该有 transition / animation`)
  for (const value of values) {
    assert.doesNotMatch(value, LAYOUT_PROPS, `${selector} 的动效碰了布局属性 → ${value}`)
  }
}

test('换场动画：路由视图包在 <Transition name="page" mode="out-in"> 里，key 跟随路由', () => {
  assert.match(app, /<Transition name="page" mode="out-in">/)
  assert.match(app, /<div :key="viewKey" class="view">/)
  assert.match(app, /const viewKey = computed\(/)
  // doc / dir / tag 各自成 key：换文章、换目录、换标签都会换场
  assert.match(app, /return `doc:\$\{currentDoc\.value\.slug\}`/)
  assert.match(app, /return `dir:\$\{currentDir\.value\.path\}`/)
  assert.match(app, /return `tag:\$\{route\.value\.tag\}`/)
  // 搜索输入不换场（否则每敲一个字都闪一下）
  assert.doesNotMatch(app, /return `search/)
})

test('换场样式：进入淡入上浮、离开淡出，只动 opacity / transform', () => {
  for (const cls of [
    '.page-enter-active',
    '.page-leave-active',
    '.page-enter-from',
    '.page-leave-to',
    '.fade-enter-active',
    '.fade-leave-active',
    '.fade-enter-from',
    '.fade-leave-to',
  ]) {
    assert.notEqual(ruleBodyInList(cls), '', `缺少换场样式 ${cls}`)
  }
  const enter = ruleBodyInList('.page-enter-active')
  assert.match(enter, /transition:\s*opacity/)
  assert.match(enter, /transform/)
  assertNoLayoutMotion('.page-enter-active', enter)
  assertNoLayoutMotion('.page-leave-active', ruleBodyInList('.page-leave-active'))
  assertNoLayoutMotion('.fade-enter-active', ruleBodyInList('.fade-enter-active'))
  assert.match(ruleBodyInList('.page-enter-from'), /opacity:\s*0/)
  assert.match(ruleBodyInList('.page-enter-from'), /translate3d\(/)
  assert.match(ruleBodyInList('.page-leave-to'), /opacity:\s*0/)
  // 视图包一层 .view 时不能把栅格撑破
  assert.match(ruleBody('.view'), /min-width:\s*0/)
})

test('列表错落入场：按序号延迟，搜索态不闪，延迟封顶', () => {
  assert.match(postList, /:style="\{ '--i': stagger\(index\) \}"/)
  assert.match(postList, /:class="\[`tone-\$\{toneOfPath\(post\.path\)\}`, \{ 'post-card-in': !query \}\]"/)
  assert.match(postList, /Math\.min\(index, 14\)/, '序号要封顶，长列表不能一直等')
  assert.equal((postList.match(/post-card-in/g) || []).length, 2, '分组 / 平铺两条分支都要错落')
  const body = ruleBody('.post-card-in')
  assert.match(body, /animation:\s*rise-in/)
  assert.match(body, /animation-delay:\s*calc\(var\(--i, 0\) \* \d+ms\)/)
  assertNoLayoutMotion('.post-card-in', body)
})

test('图标：新增的都是内联 SVG（stroke 1.7 系 / currentColor），不用 emoji', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
  for (const [name, text] of [
    ['App.vue', app],
    ['PostView.vue', postView],
    ['PostList.vue', postList],
    ['DirView.vue', dirView],
  ]) {
    assert.doesNotMatch(text, emoji, `${name} 里不能用 emoji 当图标`)
    assert.doesNotMatch(text, /stroke-width="(?!1\.[789]|2")/, `${name} 的 SVG 线宽应为 1.7 系`)
  }
  // 文章页：日期 / 时长 / 标签三枚 meta 图标
  assert.equal((postView.match(/class="meta-icon"/g) || []).length, 3)
  assert.match(postView, /class="meta-item meta-tags"/)
  // 列表行：尾箭头 + 阅读时长图标（分组、平铺两条分支）
  assert.equal((postList.match(/class="post-arrow"/g) || []).length, 2)
  assert.equal((postList.match(/class="post-reading"/g) || []).length, 2)
  // 首页：刊头统计 3 个 + 文件夹卡尾箭头 + 回到顶部
  assert.equal((app.match(/class="hero-stat/g) || []).length, 3)
  assert.equal((app.match(/class="dir-card-arrow"/g) || []).length, 1)
  assert.equal((app.match(/class="meta-icon"/g) || []).length, 3)
  // 文件夹页的卡片也有尾箭头
  assert.match(dirView, /class="dir-card-arrow"/)
  // 图标颜色走令牌，不写死色值（有色签时用 --tone，否则回退 --ink-faint）
  assert.match(ruleBody('.meta-icon'), /color:\s*var\(--tone, var\(--ink-faint\)\)/)
  assert.match(ruleBody('.dir-card-arrow'), /color:\s*var\(--ink-faint\)/)
  assert.match(ruleBody('.post-arrow'), /color:\s*var\(--ink-faint\)/)
})

test('图标微交互：悬停时尾箭头右移变色，标题轻移', () => {
  assert.match(
    css,
    /\.dir-card:hover \.dir-card-arrow,\s*\.dir-card:focus-visible \.dir-card-arrow\s*\{[^}]*transform: translateX\(2px\)/s,
  )
  assert.match(
    css,
    /\.post-link:hover \.post-arrow,\s*\.post-link:focus-visible \.post-arrow\s*\{[^}]*transform: translateX\(3px\)/s,
  )
  assert.match(ruleBody('.post-link:hover .post-title'), /transform:\s*translateX\(2px\)/)
  assertNoLayoutMotion('.dir-card-arrow', ruleBody('.dir-card-arrow'))
  assertNoLayoutMotion('.post-arrow', ruleBody('.post-arrow'))
})

test('阅读进度条：滚动驱动 scaleX，只过渡 transform', () => {
  assert.match(postView, /class="read-progress-bar"/)
  assert.match(postView, /:style="\{ transform: `scaleX\(\$\{progress\}\)` \}"/)
  assert.match(postView, /function updateProgress\(\)/)
  assert.match(postView, /window\.addEventListener\('scroll', onScroll/)
  const rail = ruleBody('.read-progress')
  assert.match(rail, /position:\s*fixed/)
  assert.match(rail, /height:\s*2px/)
  const bar = ruleBody('.read-progress-bar')
  assert.match(bar, /transform-origin:\s*0 50%/)
  assert.match(bar, /transform:\s*scaleX\(0\)/)
  assert.match(bar, /transition:\s*transform/)
  assertNoLayoutMotion('.read-progress-bar', bar)
})

test('回到顶部：滚过阈值才浮现，点击回顶', () => {
  assert.match(app, /const showTop = ref\(false\)/)
  assert.match(app, /window\.scrollY > 520/)
  assert.match(app, /function toTop\(\)/)
  assert.match(app, /class="to-top"/)
  assert.match(app, /<Transition name="fade">/)
  const body = ruleBody('.to-top')
  assert.match(body, /position:\s*fixed/)
  assert.match(body, /border-radius:\s*var\(--r-sm\)/)
  assertNoLayoutMotion('.to-top', body)
  assert.doesNotMatch(body, /box-shadow/, '纸墨主题不用浮动阴影')
})

test('入场动画：keyframes 只动 opacity / transform，刻度尺与目录树也有动画', () => {
  for (const name of ['rise-in', 'rule-draw', 'tree-open']) {
    const text = keyframes(name)
    const props = [...text.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1])
    for (const prop of props) {
      assert.ok(['opacity', 'transform'].includes(prop), `@keyframes ${name} 动了非合成属性 ${prop}`)
    }
  }
  // 版心刻度尺从左向右展开（与 post-header::after 共用一处）
  const ruler = ruleBodyInList('.hero-rule')
  assert.match(ruler, /animation:\s*rule-draw/)
  assert.match(css, /\.hero-rule\s*\{\s*animation-delay:\s*160ms;/)
  // 侧栏目录展开（v-show 恢复时重放）
  assert.match(allBodies('.tree-children').join('\n'), /animation:\s*tree-open/)
  // 刊头 / 文章页头依次入场
  for (const selector of [
    '.hero h1',
    '.hero-meta',
    '.post-view .post-header .post-title',
    '.post-view .post-meta',
  ]) {
    const bodies = allBodies(selector).join('\n')
    assert.match(bodies, /animation:\s*rise-in/, `${selector} 缺入场动画`)
  }
})

test('动效令牌：时长 / 缓动都在 :root 定义，换场样式引用令牌不写裸值', () => {
  for (const name of ['ease', 'ease-out', 'dur-quick', 'dur-base', 'dur-slow', 'dur-leave']) {
    assert.notEqual(token(name), '', `缺少动效令牌 --${name}`)
  }
  assert.match(ruleBodyInList('.page-enter-active'), /var\(--dur-base\)/)
  assert.match(ruleBodyInList('.page-leave-active'), /var\(--dur-leave\)/)
  assert.match(ruleBody('.post-card-in'), /rise-in var\(--dur-slow\) var\(--ease-out\)/)
})

test('reduced-motion：动画与过渡都关掉', () => {
  const block = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(block, '缺少 prefers-reduced-motion 媒体查询')
  assert.match(block[0], /transition: none !important/)
  assert.match(block[0], /animation: none !important/)
  assert.match(block[0], /scroll-behavior: auto/)
})

/* ---------- 2026-12-28 补的一批动效（滚动入场见 tests/reveal.test.mjs） ---------- */

test('刊头六色发丝线：载入时从左向右画出来（复用 rule-draw）', () => {
  const head = ruleBody('.site-header::after')
  assert.match(head, /animation:\s*rule-draw var\(--dur-slow\) var\(--ease-out\)/)
  assert.match(head, /transform-origin:\s*0 50%/)
  assertNoLayoutMotion('.site-header::after', head)
})

test('文件夹卡：首页 / 文件夹页错落入场，悬停轻抬 1px', () => {
  assert.match(app, /v-for="\(dir, index\) in rootDirs"/)
  assert.match(app, /class="dir-card dir-card-in"/)
  assert.match(app, /:style="\{ '--i': stagger\(index\) \}"/)
  assert.match(app, /function stagger\(index\) \{\s*\n?\s*return Math\.min\(index, 8\)/)
  assert.match(dirView, /v-for="\(child, index\) in subDirs"/)
  assert.match(dirView, /class="dir-card dir-card-in"/)
  assert.match(dirView, /function stagger\(index\)/)

  const body = ruleBody('.dir-card-in')
  // backwards 而非 both：动画放完不再占着 transform，悬停位移才能生效
  assert.match(body, /animation:\s*rise-in var\(--dur-slow\) var\(--ease-out\) backwards/)
  assert.match(body, /animation-delay:\s*calc\(var\(--i, 0\) \* \d+ms\)/)
  assertNoLayoutMotion('.dir-card-in', body)

  assert.match(ruleBody('.dir-card'), /transform var\(--dur-quick\) var\(--ease-out\)/)
  assert.match(ruleBody('.dir-card:hover'), /transform:\s*translateY\(-1px\)/)
})

test('目录：右侧竖进度条随阅读进度长下去，选中项描边过渡，窄屏展开有入场', () => {
  assert.match(postView, /class="toc-rail-bar"/)
  assert.match(postView, /class="toc-rail-bar"[^>]*:style="\{ transform: `scaleY\(\$\{progress\}\)` \}"/)
  const bar = ruleBody('.toc-rail-bar')
  assert.match(bar, /position:\s*absolute/)
  assert.match(bar, /transform-origin:\s*50% 0/)
  assert.match(bar, /transform:\s*scaleY\(0\)/)
  assert.match(bar, /transition:\s*transform var\(--dur-leave\) linear/)
  assertNoLayoutMotion('.toc-rail-bar', bar)
  // 目录容器仍是 sticky（竖进度条靠它定位）
  assert.match(ruleBody('.toc-rail'), /position:\s*sticky/)

  assert.match(ruleBody('.toc-rail .toc-list li'), /transition:\s*border-color var\(--dur-quick\) var\(--ease\)/)
  assert.match(allBodies('.toc[open] .toc-list').join('\n'), /animation:\s*tree-open var\(--dur-base\) var\(--ease-out\)/)
})

test('目录树选中竖线：切换时从中间长出来（bar-grow 只动 transform）', () => {
  const bar = ruleBody('.tree-link.active::before')
  assert.match(bar, /background:\s*var\(--tone, var\(--accent\)\)/)
  assert.match(bar, /animation:\s*bar-grow var\(--dur-base\) var\(--ease-out\)/)
  assertNoLayoutMotion('.tree-link.active::before', bar)
  const text = keyframes('bar-grow')
  const props = [...text.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1])
  for (const prop of props) {
    assert.ok(['opacity', 'transform'].includes(prop), `@keyframes bar-grow 动了非合成属性 ${prop}`)
  }
})

test('文章行：悬停时行首色签竖线长出来（scaleY 0 → 1）', () => {
  const tick = ruleBody('.post-link::before')
  assert.match(tick, /background:\s*var\(--tone, var\(--accent\)\)/)
  assert.match(tick, /transform:\s*scaleY\(0\)/)
  assert.match(tick, /transition:\s*transform var\(--dur-quick\) var\(--ease-out\)/)
  assertNoLayoutMotion('.post-link::before', tick)
  const hover = ruleBody('.post-link:hover::before')
  assert.match(hover, /transform:\s*scaleY\(1\)/)
})

test('上一篇 / 下一篇：悬停时箭头往前推（左 / 右各一指）', () => {
  assert.match(ruleBody('.post-nav-label svg'), /transition:\s*transform var\(--dur-quick\) var\(--ease-out\)/)
  assert.match(ruleBody('.post-nav-item:hover .post-nav-label svg'), /transform:\s*translateX\(-3px\)/)
  assert.match(ruleBody('.post-nav-next:hover .post-nav-label svg'), /transform:\s*translateX\(3px\)/)
})

test('代码块复制：右上角交叉淡入的「复制」按钮，点了变「已复制」', () => {
  assert.match(postView, /button\.className = 'code-copy'/)
  assert.match(postView, /button\.textContent = COPY_LABEL/)
  assert.match(postView, /navigator\.clipboard\.writeText/)
  assert.match(postView, /document\.execCommand\('copy'\)/, '非安全上下文要有兜底')
  assert.match(postView, /classList\.toggle\('is-copied', ok\)/)
  assert.match(postView, /const COPIED_LABEL = '已复制'/)
  assert.match(postView, /if \(block\.querySelector\('\.code-copy'\)\) continue/, '挂按钮要幂等')

  const lang = ruleBody('.code-lang')
  assert.match(lang, /transition:\s*opacity var\(--dur-quick\) var\(--ease\)/)
  const btn = ruleBody('.code-copy')
  assert.match(btn, /opacity:\s*0/)
  assert.match(btn, /border-radius:\s*var\(--r-xs\)/)
  assertNoLayoutMotion('.code-copy', btn)
  assert.match(ruleBody('.code-block:hover .code-copy'), /opacity:\s*1/)
  assert.match(ruleBody('.code-block:hover .code-lang'), /opacity:\s*0/)
  assert.match(allBodies('.code-copy.is-copied').join('\n'), /color:\s*var\(--ok\)/)
  // 触屏没有悬停：按钮常显、语言标签让位
  assert.match(styles, /@media \(hover: none\)\s*\{[\s\S]*?\.code-copy\s*\{[^}]*opacity:\s*1/)
})

test('文章收尾方印：只占位不挡内容，颜色走色签令牌', () => {
  assert.match(postView, /<span class="article-end" aria-hidden="true" \/>/)
  const end = ruleBody('.article-end')
  assert.match(end, /width:\s*9px/)
  assert.match(end, /height:\s*9px/)
  assert.match(end, /background:\s*linear-gradient\(140deg, var\(--c-blue\), var\(--c-teal\)\)/)
})
