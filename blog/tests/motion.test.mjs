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
  assert.match(rail, /height:\s*3px/)
  const bar = ruleBody('.read-progress-bar')
  assert.match(bar, /transform-origin:\s*0 50%/)
  assert.match(bar, /transform:\s*scaleX\(0\)/)
  assert.match(bar, /transition:\s*transform/)
  assertNoLayoutMotion('.read-progress-bar', bar)
})

test('回到顶部：滚过阈值才浮现，点击回顶', () => {
  assert.match(app, /const showTop = ref\(false\)/)
  assert.match(app, /const y = window\.scrollY/)
  assert.match(app, /showTop\.value = y > 520/)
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
  assert.match(css, /\.hero-rule\s*\{\s*animation-delay:\s*760ms;/)
  // 侧栏目录展开（v-show 恢复时重放）
  assert.match(allBodies('.tree-children').join('\n'), /animation:\s*tree-open/)
  // 刊头（刊名逐字揭幕另见“特效套装”那几条）/ 文章页头依次入场
  for (const selector of [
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

test('文件夹卡：首页 / 文件夹页错落入场，悬停抬起 + 硬边墨影', () => {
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
  assert.match(ruleBody('.dir-card'), /box-shadow var\(--dur-quick\) var\(--ease-out\)/)
  // 悬停：3D 歪一下 + 向左上抬 2px + 硬边墨影 + 一圈彩色辉光
  assert.match(ruleBody('.dir-card:hover'), /transform:\s*translate\(-2px, -2px\)/, '只做整数位移，不做 3D 倾斜')
  assert.match(ruleBody('.dir-card:hover'), /box-shadow:\s*6px 6px 0 var\(--tone-line, var\(--rule-strong\)\), 0 0 26px 0/)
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
  assert.match(end, /background:\s*linear-gradient\(140deg, var\(--c-blue\), var\(--c-violet\)\)/)
})

/* ============================================================
   第二轮大特效（2026-12-28 晚）：墨幕揭幕 / 刊名逐字揭幕 / 手绘墨线 /
   巨型水印视差 / 跑马灯 / 鼠标墨晕 / 数字滚动 / 章节墨线
   ============================================================ */

test('首屏墨幕：整幅纸面往上揭起（一次性，放完停在屏外）', () => {
  assert.match(app, /<div class="curtain" aria-hidden="true">/)
  assert.match(app, /class="curtain-title">\{\{ SITE\.title \}\}/)
  assert.match(app, /class="curtain-rule"/)
  const curtain = ruleBody('.curtain')
  assert.match(curtain, /position:\s*fixed/)
  assert.match(curtain, /inset:\s*0/)
  assert.match(curtain, /z-index:\s*100/)
  assert.match(curtain, /pointer-events:\s*none/)
  assert.match(curtain, /animation:\s*curtain-lift var\(--dur-curtain\) var\(--ease-in-out\) forwards/)
  assertNoLayoutMotion('.curtain', curtain)
  const lift = keyframes('curtain-lift')
  for (const m of lift.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform'].includes(m[1]), `@keyframes curtain-lift 动了非合成属性 ${m[1]}`)
  }
  assert.match(lift, /translate3d\(0, -101%, 0\)/)
  // 减弱动效：墨幕不能把页面一直盖着
  const reduced = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(reduced)
  assert.match(reduced[0], /\.curtain\s*\{\s*display:\s*none;/)
})

test('刊名逐字揭幕 + 六色逐个上色：一个字一个遮罩盒，从下方滑上来，悬停会跳', () => {
  assert.match(app, /const TONE_ORDER = \['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre'\]/)
  assert.match(app, /const heroChars = computed\(\(\) =>/)
  assert.match(app, /tone: TONE_ORDER\[i % TONE_ORDER\.length\]/)
  assert.match(app, /v-for="\(item, i\) in heroChars"/)
  assert.match(app, /class="hero-char"/)
  assert.match(app, /:class="`tone-\$\{item\.tone\}`"/)
  assert.match(app, /:style="\{ '--ci': i \}"/)
  assert.match(app, /class="hero-char-inner"/)
  assert.match(app, /<h1 class="hero-title" :aria-label="SITE\.title">/)
  const box = ruleBody('.hero-char')
  assert.match(box, /overflow:\s*hidden/)
  assert.match(box, /transition:\s*transform var\(--dur-quick\) var\(--ease-out\)/)
  // 悬停单字：按自己的色签跳起来并歪一点
  assert.match(ruleBody('.hero-char:hover'), /transform:\s*translateY\(-5px\)/, '只往上跳，不转（转了就糊）')
  const inner = ruleBody('.hero-char-inner')
  assert.match(inner, /color:\s*var\(--tone, var\(--ink\)\)/, '每个字用自己的色签上色')
  assert.match(inner, /animation:\s*char-rise 0\.56s var\(--ease-out\) both/)
  assert.match(inner, /animation-delay:\s*calc\(620ms \+ var\(--ci, 0\) \* 22ms\)/)
  // 垫底态不写 transform：reduced-motion 把 animation 关掉时字也得看得见
  assert.doesNotMatch(inner, /transform:/)
  const rise = keyframes('char-rise')
  for (const m of rise.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform'].includes(m[1]), `@keyframes char-rise 动了非合成属性 ${m[1]}`)
  }
})

test('刊名下一笔手绘墨线：六色渐变笔触 + pathLength=1 的描边动画（唯一碰非合成属性的 keyframes）', () => {
  assert.match(app, /class="hero-swash"/)
  assert.match(app, /<linearGradient id="swash-ink"/)
  assert.equal((app.match(/stop-color="var\(--c-/g) || []).length, 6, '渐变要六色色签齐全')
  assert.match(app, /<path pathLength="1" d="M3 11 C/)
  const swash = ruleBody('.hero-swash path')
  assert.match(swash, /stroke:\s*url\(#swash-ink\)/)
  assert.match(swash, /stroke-dasharray:\s*1/)
  assert.match(swash, /stroke-dashoffset:\s*1/)
  assert.match(swash, /animation:\s*ink-draw 0\.7s var\(--ease-out\) 1020ms forwards/)
  const draw = keyframes('ink-draw')
  const props = [...new Set([...draw.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))]
  assert.deepEqual(props, ['stroke-dashoffset'], 'ink-draw 只该动描边偏移（一小段 SVG 路径）')
})

test('刊头巨型水印 + 滚动视差：transform 直接写 DOM，不走响应式', () => {
  assert.match(
    app,
    /<span ref="watermarkEl" class="hero-watermark" aria-hidden="true">\{\{ site\.rootName \}\}<\/span>/,
  )
  assert.match(app, /const watermarkEl = ref\(null\)/)
  assert.match(
    app,
    /function onWindowScroll\(\)[\s\S]*const el = watermarkEl\.value[\s\S]*el\.style\.transform = `translate3d\(0, \$\{Math\.min\(y, 1200\) \* 0\.18\}px, 0\)`/s,
  )
  const wm = ruleBody('.hero-watermark')
  assert.match(wm, /position:\s*absolute/)
  assert.match(wm, /font-family:\s*var\(--font-serif\)/)
  assert.match(wm, /font-size:\s*clamp\(/)
  assert.match(wm, /-webkit-text-stroke:\s*1px var\(--rule-strong\)/)
  assert.match(wm, /color:\s*transparent/)
  assert.match(wm, /pointer-events:\s*none/)
  assert.match(ruleBody('.hero'), /isolation:\s*isolate/)
})

test('刊头跑马灯：常用标签横着走，两遍无缝循环，悬停暂停，两侧渐隐', () => {
  assert.match(app, /const tickerTags = computed\(/)
  assert.match(app, /tags\.value\.slice\(0, 22\)/)
  assert.match(app, /return \[\.\.\.half, \.\.\.half\]/)
  assert.match(app, /class="ticker" aria-hidden="true"/)
  assert.match(app, /class="ticker-track"/)
  assert.match(app, /class="ticker-item"/)
  const ticker = ruleBody('.ticker')
  assert.match(ticker, /overflow:\s*hidden/)
  assert.match(ticker, /mask-image:\s*linear-gradient\(90deg, transparent 0, #000 7%/)
  const track = ruleBody('.ticker-track')
  assert.match(track, /width:\s*max-content/)
  assert.match(track, /animation:\s*ticker-run 64s linear infinite/)
  assertNoLayoutMotion('.ticker-track', track)
  assert.match(ruleBody('.ticker:hover .ticker-track'), /animation-play-state:\s*paused/)
  const run = keyframes('ticker-run')
  assert.match(run, /translate3d\(-50%, 0, 0\)/)
  for (const m of run.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform'].includes(m[1]), `@keyframes ticker-run 动了非合成属性 ${m[1]}`)
  }
})

test('鼠标墨晕：跟着指针晕开、颜色随横向位置在六色里走（触屏不响应）', () => {
  assert.match(app, /@pointermove="onHeroMove"/)
  assert.match(app, /@pointerleave="onHeroLeave"/)
  assert.match(app, /function onHeroMove\(event\)/)
  assert.match(app, /if \(event\.pointerType === 'touch'\) return/)
  assert.match(app, /class="hero-ink-wash"/)
  assert.match(app, /const washTone = ref\(TONE_ORDER\[0\]\)/)
  assert.match(app, /:class="\[`tone-\$\{washTone\}`, \{ on: washOn \}\]"/)
  assert.match(app, /washTone\.value = TONE_ORDER\[Math\.min\(TONE_ORDER\.length - 1/)
  const wash = ruleBody('.hero-ink-wash')
  assert.match(wash, /border-radius:\s*50%/)
  assert.match(wash, /background:\s*radial-gradient\(circle, var\(--tone-line, var\(--ink-wash\)\) 0, transparent 62%\)/)
  assert.match(wash, /opacity:\s*0/)
  assert.match(wash, /pointer-events:\s*none/)
  assertNoLayoutMotion('.hero-ink-wash', wash)
  assert.match(ruleBody('.hero-ink-wash.on'), /opacity:\s*1/)
  assert.notEqual(token('ink-wash'), '', '缺少 --ink-wash 令牌（做降级底色）')
})

test('数字滚动：刊头统计从 0 数到目标值（减弱动效直接给结果）', () => {
  assert.match(app, /import CountUp from '\.\/components\/CountUp\.vue'/)
  assert.match(app, /<CountUp :value="site\.total" :delay="820" \/> 篇文章/)
  assert.match(app, /<CountUp :value="countDirs\(tree\)" :delay="900" \/> 个文件夹/)
  const countUp = read('src/components/CountUp.vue')
  assert.match(countUp, /countAt\(from, to, t\)/)
  assert.match(countUp, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/)
  assert.match(countUp, /if \(typeof requestAnimationFrame !== 'function' \|\| reduced\(\)\)/)
  assert.match(ruleBody('.count-up'), /font-variant-numeric:\s*tabular-nums/)
})

test('不再有首字下沉：文章第一段首字和正文一样大（用户说字变大难看）', () => {
  assert.equal(ruleBody('.markdown-body > p:first-of-type::first-letter'), '')
  assert.doesNotMatch(css, /first-letter/)
})

test('章节墨线：h2 下划线入场时从左画出来（默认就在，只有还没入场的才收起来）', () => {
  const line = ruleBody('.markdown-body h2::after')
  assert.match(line, /position:\s*absolute/)
  assert.match(line, /height:\s*2px/)
  assert.match(line, /linear-gradient\(/)
  assert.match(line, /transform-origin:\s*0 50%/)
  assert.match(line, /transition:\s*transform 0\.62s var\(--ease-out\)/)
  assertNoLayoutMotion('.markdown-body h2::after', line)
  assert.match(ruleBody('.markdown-body h2.reveal:not(.is-visible)::after'), /transform:\s*scaleX\(0\)/)
})

test('目录当前章节：左侧竖条从头长下来', () => {
  const bar = ruleBody('.toc-rail .toc-list li.active::before')
  assert.match(bar, /position:\s*absolute/)
  assert.match(bar, /background:\s*var\(--accent\)/)
  assert.match(bar, /animation:\s*bar-grow var\(--dur-base\) var\(--ease-out\)/)
  assertNoLayoutMotion('.toc-rail .toc-list li.active::before', bar)
  assert.match(ruleBody('.toc-rail .toc-list li'), /position:\s*relative/)
})

test('换场更大：进入上浮 26px + 缩放，离开反向', () => {
  assert.match(ruleBody('.page-enter-from'), /translate3d\(0, 26px, 0\) scale\(0\.985\)/)
  assert.match(ruleBody('.page-leave-to'), /translate3d\(0, -10px, 0\) scale\(0\.992\)/)
})

/* ============================================================
   第三轮（2026-12-28 夜）：多加点色彩 + 常驻动效 + 灵动微交互
   顶栏/页脚六色流线、刊头三团彩墨、六色笔触与墨晕、页脚色标、
   进度条流动、引文六色竖条、年份/日期/图标按色签上色
   ============================================================ */

test('顶栏六色发丝线：两遍循环的渐变，画完后背景一直往左流', () => {
  const head = ruleBody('.site-header::after')
  assert.match(head, /background-size:\s*200% 100%/)
  // 两遍循环：0% / 50% / 100% 都是蓝色 → 循环点看不出来
  assert.match(head, /var\(--c-blue\) 0%,/)
  assert.match(head, /var\(--c-blue\) 50%,/)
  assert.match(head, /var\(--c-blue\) 100%/)
  assert.match(head, /animation:\s*rule-draw var\(--dur-slow\) var\(--ease-out\) both, header-flow 18s linear infinite/)
  const flow = keyframes('header-flow')
  const props = [...new Set([...flow.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))]
  assert.deepEqual(props, ['background-position'], 'header-flow 只该动背景位置')
  assert.match(flow, /background-position:\s*100% 0/)
})

test('刊头三团彩色墨晕：蓝 / 赭 / 紫缓慢漂移（只动 transform）', () => {
  assert.equal((app.match(/class="hero-blob /g) || []).length, 3)
  assert.match(app, /class="hero-blob hero-blob-a tone-blue"/)
  assert.match(app, /class="hero-blob hero-blob-b tone-ochre"/)
  assert.match(app, /class="hero-blob hero-blob-c tone-plum"/)
  const blob = ruleBody('.hero-blob')
  assert.match(blob, /position:\s*absolute/)
  assert.match(blob, /border-radius:\s*50%/)
  assert.match(blob, /pointer-events:\s*none/)
  assert.match(blob, /animation:\s*blob-drift 26s var\(--ease-in-out\) infinite alternate/)
  for (const cls of ['a', 'b', 'c']) {
    const body = ruleBody(`.hero-blob-${cls}`)
    assert.match(body, /background:\s*radial-gradient\(circle, var\(--tone-line\) 0, transparent \d+%\)/)
    assert.match(body, /opacity:\s*0\.\d+/)
  }
  // 三团不同步：错开时长 / 相位，免得一起呼吸
  assert.match(ruleBody('.hero-blob-b'), /animation-duration:\s*31s/)
  assert.match(ruleBody('.hero-blob-b'), /animation-delay:\s*-6s/)
  assert.match(ruleBody('.hero-blob-c'), /animation-duration:\s*36s/)
  const drift = keyframes('blob-drift')
  for (const m of drift.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform'].includes(m[1]), `@keyframes blob-drift 动了非合成属性 ${m[1]}`)
  }
})

test('页脚：六色印刷色标一个个弹出 + 顶边六色流线（与顶栏呼应）', () => {
  assert.match(app, /class="footer-strip" aria-hidden="true"/)
  assert.match(app, /v-for="tone in TONE_ORDER"/)
  assert.match(app, /class="footer-chip"/)
  assert.match(app, /:class="`tone-\$\{tone\}`"/)
  const chip = ruleBody('.footer-chip')
  assert.match(chip, /width:\s*9px/)
  assert.match(chip, /height:\s*9px/)
  assert.match(chip, /background:\s*var\(--tone, var\(--accent\)\)/)
  assert.match(chip, /animation:\s*chip-pop 0\.5s var\(--ease-out\) both/)
  assert.match(ruleBody('.footer-chip:nth-child(6)'), /animation-delay:\s*450ms/)
  const pop = keyframes('chip-pop')
  for (const m of pop.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform'].includes(m[1]), `@keyframes chip-pop 动了非合成属性 ${m[1]}`)
  }
  const line = ruleBody('.site-footer::before')
  assert.match(line, /position:\s*absolute/)
  assert.match(line, /height:\s*2px/)
  assert.match(line, /background-size:\s*200% 100%/)
  assert.match(line, /var\(--c-blue\) 0%/)
  assert.match(line, /var\(--c-ochre\) 91\.667%/)
  assert.match(line, /var\(--c-rose\) 33\.333%/)
  assert.match(line, /animation:\s*header-flow 22s linear infinite/)
})

test('阅读进度条 / 目录竖条：六色渐变动起来', () => {
  const bar = ruleBody('.read-progress-bar')
  assert.match(bar, /background-size:\s*200% 100%/)
  assert.match(bar, /animation:\s*progress-flow 6s linear infinite/)
  const flow = keyframes('progress-flow')
  const props = [...new Set([...flow.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))]
  assert.deepEqual(props, ['background-position'])
  const rail = ruleBody('.toc-rail-bar')
  for (const tone of ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']) {
    assert.ok(rail.includes(`var(--c-${tone})`), `目录竖进度缺色签 ${tone}`)
  }
  assert.match(rail, /linear-gradient\(\s*\n?\s*180deg/s)
})

test('文章里的色彩：引文六色竖条、h2 墨线淡彩尾巴', () => {
  assert.ok(allBodies('.markdown-body blockquote').some((body) => /border-left:\s*none/.test(body)))
  const quote = ruleBody('.markdown-body blockquote::before')
  assert.match(quote, /position:\s*absolute/)
  assert.match(quote, /width:\s*2px/)
  for (const tone of ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']) {
    assert.ok(quote.includes(`var(--c-${tone})`), `引文竖条缺色签 ${tone}`)
  }
  const h2line = ruleBody('.markdown-body h2::after')
  assert.match(h2line, /var\(--c-violet-line\)/)
  assert.match(h2line, /var\(--c-rose-line\)/)
})

test('色签下放：年份 / 悬停日期 / 分区尾巴 / 图标悬停各用各的色', () => {
  assert.match(ruleBody('.year-title > span:first-child'), /color:\s*var\(--tone, var\(--ink-soft\)\)/)
  assert.match(ruleBody('.post-link:hover .post-date'), /color:\s*var\(--tone, var\(--accent-strong\)\)/)
  assert.match(ruleBody('.post-date'), /transition:\s*color var\(--dur-quick\) var\(--ease\)/)
  assert.match(ruleBody('.section-title::after'), /linear-gradient\(\s*\n?\s*90deg, var\(--tone-line, var\(--rule\)\)/s)
  // 图标悬停：按色签染色 + 歪一点 / 放大一点
  const dirIcon = ruleBody('.dir-card:hover .dir-card-icon')
  assert.match(dirIcon, /color:\s*var\(--tone, var\(--accent\)\)/)
  assert.doesNotMatch(dirIcon, /transform:/, '图标只换色，不缩放 / 旋转（会发虚）')
  const metaIcon = ruleBody('.hero-stat:hover .meta-icon')
  assert.doesNotMatch(metaIcon, /transform:/, '图标只换色，不缩放 / 旋转（会发虚）')
  assert.match(ruleBody('.tag:hover'), /transform:\s*translateY\(-1px\)/)
  // 印章 hover：只换底色（不转不放大）
  const mark = ruleBody('.brand:hover .brand-mark')
  assert.doesNotMatch(mark, /transform:/, '印章不转不放大')
  assert.match(mark, /background:\s*var\(--c-blue\)/)
})
