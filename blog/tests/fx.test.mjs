import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  FX_TONES,
  makeAmbient,
  makeBurstParticle,
  randomTone,
  repelParticle,
  spawnBurst,
  stepParticle,
} from '../src/lib/particles.js'

/**
 * 「炫酷层」守卫：粒子墨场（lib/particles.js 纯函数 + FxLayer.vue 接线）、
 * 卡片 3D 倾斜、换场墨滴涟漪、打字机标语。
 * 原则：减弱动效时整个炫酷层不启动（canvas 不画、涟漪不荡、卡片不歪）；
 *       不做跟随鼠标的圈（用户说那个圈不好看）；炫彩色板不带绿。
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const fx = read('src/components/FxLayer.vue')
const app = read('src/App.vue')
const styles = read('src/styles.css')
const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')

function ruleBody(selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m = re.exec(css)
  while (m) {
    if (m[1].split(',').map((s) => s.trim()).includes(selector)) return m[2]
    m = re.exec(css)
  }
  return ''
}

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

/** 线性同余的假随机（测试要可复现） */
function seeded(seed = 1) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 炫彩色板用途里不该再出现绿 / 青 */
const GREENISH = /var\(--c-(teal|green)(-line|-wash)?\)/

test('粒子六色 = 炫彩色板六色（蓝 / 靛 / 紫 / 梅 / 玫 / 赭），不含绿', () => {
  assert.deepEqual(FX_TONES, ['#002fa7', '#3a3fb0', '#5b3fbf', '#7a3f9a', '#b03a6a', '#7d6210'])
  const names = ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']
  names.forEach((name, i) => {
    const m = styles.match(new RegExp(`--c-${name}:\\s*(#[0-9a-fA-F]{6});`))
    assert.ok(m, `缺少 --c-${name}`)
    assert.equal(m[1].toLowerCase(), FX_TONES[i], `--c-${name} 与 FX_TONES[${i}] 不一致`)
  })
  assert.equal(FX_TONES.some((hex) => ['#17616b', '#2a6b4a'].includes(hex)), false, '粒子不要青绿')
})

test('randomTone：种子固定就稳定，边界不越界', () => {
  assert.equal(randomTone(() => 0), FX_TONES[0])
  assert.equal(randomTone(() => 0.999999), FX_TONES[FX_TONES.length - 1])
  assert.equal(randomTone(() => 1), FX_TONES[FX_TONES.length - 1], 'rand 返回 1 也不能拿到 undefined')
  const a = randomTone(seeded(7))
  const b = randomTone(seeded(7))
  assert.equal(a, b)
  assert.ok(FX_TONES.includes(a))
})

test('makeAmbient：环境粒子慢慢飘、life 恒为 1、不带 decay', () => {
  const p = makeAmbient(100, 200, seeded(3))
  assert.equal(p.x, 100)
  assert.equal(p.y, 200)
  assert.equal(p.life, 1)
  assert.equal(p.decay, undefined)
  assert.ok(FX_TONES.includes(p.tone))
  const speed = Math.hypot(p.vx, p.vy)
  assert.ok(speed >= 0.06 && speed <= 0.3 + 1e-9, `环境粒子速度应在 0.06~0.3：${speed}`)
  assert.ok(p.r >= 1.2 && p.r <= 3.8)
})

test('spawnBurst：一次点击炸 18 颗，都从落点出发、都在衰减', () => {
  const burst = spawnBurst(320, 240, 18, seeded(11))
  assert.equal(burst.length, 18)
  for (const p of burst) {
    assert.equal(p.x, 320)
    assert.equal(p.y, 240)
    assert.equal(p.life, 1)
    assert.ok(FX_TONES.includes(p.tone))
    assert.ok(p.decay >= 0.012 && p.decay <= 0.032 + 1e-9)
    const speed = Math.hypot(p.vx, p.vy)
    assert.ok(speed >= 1.6 && speed <= 6.0 + 1e-9)
  }
  const dirs = new Set(burst.map((p) => `${Math.sign(p.vx)}/${Math.sign(p.vy)}`))
  assert.ok(dirs.size >= 3, '爆开的粒子不能全往一边飞')
})

test('stepParticle：环境粒子出界回绕；爆开的粒子扣 life 不回绕', () => {
  const ambient = { x: -30, y: 50, vx: 0, vy: 0, r: 2, tone: FX_TONES[0], life: 1 }
  stepParticle(ambient, 1, 800, 600)
  assert.equal(ambient.x, 810)
  ambient.x = 815
  stepParticle(ambient, 1, 800, 600)
  assert.equal(ambient.x, -10)

  const high = { x: 500, y: 700, vx: 0, vy: 0, r: 2, tone: FX_TONES[0], life: 1 }
  stepParticle(high, 1, 800, 600)
  assert.equal(high.y, -10)

  const flying = { x: 10, y: 10, vx: 100, vy: 0, r: 2, tone: FX_TONES[0], life: 1, decay: 0.02 }
  stepParticle(flying, 5, 800, 600)
  assert.equal(flying.x, 510)
  assert.ok(flying.life < 1 && flying.life > 0.8, 'life 应按 decay × dt 衰减')
  for (let i = 0; i < 200; i += 1) stepParticle(flying, 1, 800, 600)
  assert.ok(flying.life < 0, '飞久了 life 会扣到负数（调用方据此回收）')
})

test('repelParticle：指针靠近就把墨点推开，远处不动', () => {
  const near = { x: 110, y: 100, vx: 0, vy: 0, r: 2, tone: FX_TONES[0], life: 1 }
  repelParticle(near, { x: 100, y: 100 }, 120, 1)
  assert.ok(near.x > 110, '在右侧的点应被继续往右推')
  assert.equal(near.y, 100)

  const far = { x: 600, y: 600, vx: 0, vy: 0, r: 2, tone: FX_TONES[0], life: 1 }
  repelParticle(far, { x: 100, y: 100 }, 120, 1)
  assert.equal(far.x, 600)
  assert.equal(far.y, 600)

  const still = { x: 101, y: 100, vx: 0, vy: 0, r: 2, tone: FX_TONES[0], life: 1 }
  repelParticle(still, null)
  assert.equal(still.x, 101)
})

test('FxLayer 接线：canvas 粒子墨场 + 点击炸粒子，全部挂完即拆（不做 3D 倾斜）', () => {
  assert.match(fx, /import \{ FX_TONES, makeAmbient, repelParticle, spawnBurst, stepParticle \} from '\.\.\/lib\/particles\.js'/)
  // 不要跟随鼠标的圈（用户说那个圈不好看）
  assert.doesNotMatch(fx, /fx-cursor|fx-ring|fx-dot|cursorRef|ringRef|dotRef/, '不要跟随鼠标的圈')
  // 减弱动效 / 没 rAF：整个炫酷层不启动
  assert.match(fx, /if \(reduced\(\) \|\| typeof requestAnimationFrame !== 'function'\) return/)
  assert.match(fx, /ctx = canvas && typeof canvas\.getContext === 'function' \? canvas\.getContext\('2d'\) : null/)
  // DOM：只有一块全屏画布
  assert.match(fx, /<canvas ref="canvasRef" class="fx-canvas" \/>/)
  // 事件：移动（倾斜 + 墨点斥力）/ 按下（爆粒子 + 冲击波）/ 离开
  assert.match(fx, /window\.addEventListener\('pointermove', onMove, \{ passive: true \}\)/)
  assert.match(fx, /window\.addEventListener\('pointerdown', onDown, \{ passive: true \}\)/)
  assert.match(fx, /particles\.push\(\.\.\.spawnBurst\(event\.clientX, event\.clientY, 18\)\)/)
  assert.match(fx, /rings\.push\(\{/)
  // 不做 3D 倾斜（旋转会让文字发虚，用户说模糊难看）：FxLayer 只画 canvas，不碰元素样式
  assert.doesNotMatch(fx, /--rx|--ry|--mx|--my|clearTilt|tilted|setProperty/)
  assert.doesNotMatch(fx, /dir-card|post-link/, '粒子层不该再关心卡片 / 文章行')
  // 卸载要收干净
  assert.match(fx, /onBeforeUnmount\(\(\) => \{[\s\S]*cancelAnimationFrame\(raf\)[\s\S]*window\.removeEventListener\('pointermove', onMove\)/s)
})

test('样式：粒子画布 / 打字机都在；跟随光标、换场特效、首字下沉、3D 倾斜都没有', () => {
  const canvas = ruleBody('.fx-canvas')
  assert.match(canvas, /position:\s*fixed/)
  assert.match(canvas, /inset:\s*0/)
  assert.match(canvas, /z-index:\s*0/)
  assert.match(canvas, /pointer-events:\s*none/)

  // 明确不要自定义光标
  assert.equal(ruleBody('.fx-cursor'), '', '不要跟随鼠标的圈')
  assert.equal(ruleBody('.fx-ring'), '', '不要跟随鼠标的圈')
  assert.doesNotMatch(css, /\.fx-(cursor|ring|dot)\b/, '不要跟随鼠标的圈')

  // 用户说不要的两样：换场动效（扇扫 / 涟漪）与首字下沉，都得清干净
  assert.equal(ruleBody('.page-bloom'), '')
  assert.equal(ruleBody('.page-wipe'), '')
  assert.doesNotMatch(css, /page-(bloom|wipe)|ink-bloom/, '换场动效已删')
  assert.equal(ruleBody('.markdown-body > p:first-of-type::first-letter'), '', '首字下沉已删（用户说字变大难看）')
  assert.doesNotMatch(css, /first-letter/, '首字下沉已删')

  // 打字机
  assert.match(ruleBody('.typing-caret'), /background:\s*var\(--accent\)/)
  assert.match(ruleBody('.typing-caret'), /animation:\s*typing-blink 1\.05s steps\(2, start\) infinite/)
  const blink = keyframes('typing-blink')
  const blinkProps = [...new Set([...blink.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))]
  assert.deepEqual(blinkProps, ['opacity'])

  // 不做 3D 透视 / 倾斜（文字一转就发虚）：全站不该再有 perspective / rotateX / rotateY
  assert.doesNotMatch(css, /perspective\(|rotateX\(|rotateY\(|preserve-3d|--rx|--ry/, '不要 3D 透视 / 倾斜')
  // 卡片只留平面位移 + 静态高光（不再跟指针）
  const sheen = ruleBody('.dir-card::after')
  assert.match(sheen, /background:\s*radial-gradient\(220px circle at 50% 50%, rgba\(255, 255, 255, 0\.7\), transparent 68%\)/)
  assert.match(sheen, /border-radius:\s*var\(--r-sm\)/)
  assert.match(sheen, /opacity:\s*0/)
  assert.match(ruleBody('.dir-card:hover::after'), /opacity:\s*1/)
  assert.doesNotMatch(ruleBody('.post-link'), /transform:/, '文章行不加 transform（会糊字）')

  // 霓虹细节：进度条发光 / 回到顶部辉光（不偏绿）
  assert.match(ruleBody('.read-progress-bar'), /filter:\s*drop-shadow\(0 0 6px var\(--accent-line\)\)/)
  assert.match(ruleBody('.to-top:hover'), /box-shadow:\s*0 0 0 3px var\(--accent-wash\), 0 0 18px 0 var\(--accent-line\)/)
  // 不要「错位彩影」虚影（用户说难看）：悬停只换色 + 平移，不加 text-shadow
  assert.doesNotMatch(ruleBody('.post-link:hover .post-title'), /text-shadow/)
  assert.equal(ruleBody('.hero-char:hover .hero-char-inner'), '', '单字悬停不要彩影虚影')

  // 减弱动效：墨滴涟漪不显
  const reduced = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(reduced)
  assert.match(reduced[0], /\.fx-canvas\s*\{\s*display:\s*none;/)
})

test('炫彩色板：动效 / 渐变一律不带绿（蓝 → 靛 → 紫 → 梅 → 玫 → 赭）', () => {
  // 三个新色签 + 令牌齐了
  for (const name of ['indigo', 'violet', 'rose']) {
    assert.notEqual(styles.match(new RegExp(`--c-${name}:\\s*(#[0-9a-fA-F]{6});`)), null, `缺少 --c-${name}`)
    const body = ruleBody(`.tone-${name}`)
    assert.match(body, new RegExp(`--tone:\\s*var\\(--c-${name}\\)`), `.tone-${name} 没接上 --tone`)
    assert.match(body, new RegExp(`--tone-line:\\s*var\\(--c-${name}-line\\)`))
  }
  // 彩字 / 页脚色标 / 指针墨晕都按新色板循环
  assert.match(app, /const TONE_ORDER = \['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre'\]/)
  assert.equal((app.match(/stop-color="var\(--c-/g) || []).length, 6)
  for (const tone of ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']) {
    assert.ok(app.includes(`stop-color="var(--c-${tone})"`), `墨线渐变缺 ${tone}`)
  }
  // 装饰性渐变里不能再出现青 / 绿
  for (const [name, body] of [
    ['顶栏发丝线', ruleBody('.site-header::after')],
    ['页脚发丝线', ruleBody('.site-footer::before')],
    ['h2 墨线', ruleBody('.markdown-body h2::after')],
    ['引文竖条', ruleBody('.markdown-body blockquote::before')],
    ['阅读进度条', ruleBody('.read-progress-bar')],
    ['目录竖进度', ruleBody('.toc-rail-bar')],
    ['印章', ruleBody('.brand-mark')],
    ['收尾方印', ruleBody('.article-end')],
    ['进度条辉光', ruleBody('.to-top:hover')],
  ]) {
    assert.doesNotMatch(body, GREENISH, `${name} 里还留着青 / 绿`)
  }
})

test('App 接线：第二条反向跑马灯、打字机三句轮播（换场特效已删）', () => {
  assert.match(app, /import FxLayer from '\.\/components\/FxLayer\.vue'/)
  assert.match(app, /<FxLayer \/>/)
  // 换场动效已按用户要求删掉：App.vue 里不该再有 bloom / wipe
  assert.doesNotMatch(app, /bloomOn|bloomStyle|page-bloom|page-wipe|wipeOn/, '换场动效已删')

  assert.match(app, /const tickerDirs = computed\(\(\) =>/)
  assert.match(app, /class="ticker ticker-reverse" aria-hidden="true"/)
  assert.match(app, /class="ticker-track ticker-track-reverse"/)
  const reverse = ruleBody('.ticker-track-reverse')
  assert.match(reverse, /animation-direction:\s*reverse/)
  assert.match(reverse, /animation-duration:\s*52s/)

  assert.match(app, /const TYPE_LINES = \[SITE\.tagline, '实时扫盘 · 双链 · 全文搜索', '纸墨 × 索引卡 · 六色色签'\]/)
  assert.match(app, /const typedText = ref\(TYPE_LINES\[0\]\)/)
  assert.match(app, /function typeTick\(\)/)
  assert.match(app, /<span class="hero-typing">\{\{ typedText \}\}<\/span><span class="typing-caret" aria-hidden="true" \/>/)
  // 减弱动效时不启动打字机；卸载时清掉定时器
  assert.match(app, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches\) \{\s*\n?\s*typeTimer = setTimeout\(typeTick, 2600\)/)
  assert.match(app, /if \(typeTimer\) clearTimeout\(typeTimer\)/)
})
