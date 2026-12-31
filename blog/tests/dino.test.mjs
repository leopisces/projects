import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DINO_BITMAPS, DINO_COLS, DINO_PATHS, DINO_ROWS, dinoPath } from '../src/lib/dino.js'
import { clampToBounds, pickWanderTarget, stepToward, viewportBounds } from '../src/lib/pet.js'

/**
 * 宠物（Google 风像素小恐龙）守卫：
 * - 走位纯函数（lib/pet.js）：夹边界 / 挑落点 / 步进 / **可在整个可视窗口活动**（viewportBounds）
 * - 像素点阵（lib/dino.js）：22×24 点阵 → SVG path，躯干 + 三套腿（stand / runA / runB）
 * - 组件（PetDino.vue）：rAF 乱跑（限下方横带）/ 跑动两帧交替腿 / 转身镜像 / 点它跳 / 减弱动效不启动
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const dino = read('src/components/PetDino.vue')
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

function seeded(seed = 1) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

const BOUNDS = { left: 12, top: 92, right: 1200, bottom: 800 }

test('clampToBounds：跑出屏幕会被拉回活动区', () => {
  assert.deepEqual(clampToBounds(-50, 9999, BOUNDS), { x: 12, y: 800 })
  assert.deepEqual(clampToBounds(5000, -20, BOUNDS), { x: 1200, y: 92 })
  assert.deepEqual(clampToBounds(600, 400, BOUNDS), { x: 600, y: 400 })
})

test('viewportBounds：可在整个可视窗口活动（只让开吸顶栏 84px），不再只限下边一条横带', () => {
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
    [1280, 720],
    [390, 844],
    [360, 640],
  ]) {
    const b = viewportBounds(w, h, 22, 24)
    assert.equal(b.left, 12)
    assert.equal(b.top, 84)
    assert.equal(b.right, Math.max(24, w - 22 - 12))
    assert.equal(b.bottom, Math.max(120, h - 24 - 14))
    // 顶边贴到窗口上方（让开吸顶栏就行）、活动区高度覆盖大半屏
    assert.ok(b.top <= h * 0.2, `${w}×${h}：顶边 ${b.top} 没贴到窗口上方`)
    assert.ok(b.bottom - b.top > h * 0.55, `${w}×${h}：活动区高 ${b.bottom - b.top} 太小`)
    assert.ok(b.left < b.right)
  }
})

test('pickWanderTarget：落点永远在活动区里；离当前位置太近会重挑', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const p = pickWanderTarget(seeded(seed), BOUNDS, { x: 600, y: 400 })
    assert.ok(p.x >= BOUNDS.left && p.x <= BOUNDS.right)
    assert.ok(p.y >= BOUNDS.top && p.y <= BOUNDS.bottom)
  }
  assert.deepEqual(pickWanderTarget(() => 0, BOUNDS, { x: 12, y: 92 }), { x: 12, y: 92 })
  assert.ok(pickWanderTarget(() => 0.5, BOUNDS))
})

test('stepToward：一帧最多走 speed×dt；到了就停；朝向跟着横向位移翻', () => {
  const step = stepToward({ x: 100, y: 100, facing: 1 }, { x: 400, y: 100 }, 60, 0.5)
  assert.ok(Math.abs(step.x - 130) < 1e-9, '一秒 60px，半秒走 30px')
  assert.equal(step.y, 100)
  assert.equal(step.facing, 1)
  assert.equal(step.arrived, false)

  assert.equal(stepToward({ x: 400, y: 100, facing: 1 }, { x: 100, y: 100 }, 60, 0.5).facing, -1, '往左走就翻面')
  const done = stepToward({ x: 100, y: 100, facing: 1 }, { x: 110, y: 100 }, 60, 0.5)
  assert.equal(done.arrived, true)
  assert.equal(done.x, 110)
  const diag = stepToward({ x: 0, y: 0, facing: 1 }, { x: 300, y: 400 }, 50, 1)
  assert.ok(Math.abs(Math.hypot(diag.x, diag.y) - 50) < 1e-9)
  const still = stepToward({ x: 5, y: 5, facing: -1 }, { x: 5, y: 5 }, 50, 1)
  assert.equal(still.facing, -1)
  assert.equal(still.arrived, true)
})

test('dinoPath：连续 # 合成一条矩形，空行不产 path', () => {
  assert.equal(dinoPath(['##.', '.#.']), 'M0,0h2v1h-2zM1,1h1v1h-1z')
  assert.equal(dinoPath(['...', '...']), '')
  assert.equal(dinoPath(['#.#']), 'M0,0h1v1h-1zM2,0h1v1h-1z')
})

test('像素点阵：22×24（照参考图逐格扒下来的那版），每格 22 宽 24 高；有眼窝；躯干 + 三套腿齐全', () => {
  assert.equal(DINO_COLS, 22)
  assert.equal(DINO_ROWS, 24)
  for (const [name, rows] of Object.entries(DINO_BITMAPS)) {
    assert.equal(rows.length, DINO_ROWS, `${name} 行数不对`)
    for (const row of rows) assert.equal(row.length, DINO_COLS, `${name} 有行宽不对：${row}`)
  }
  // 参考图那只 Chrome 小恐龙：方头 + 眼窝（头里挖一个白格）+ 嘴豁口
  assert.equal(DINO_BITMAPS.body[2][14], '.', '第 2 行第 14 格是眼窝白格')
  assert.equal(DINO_BITMAPS.body[2][13], '#')
  assert.equal(DINO_BITMAPS.body[2][15], '#')
  assert.ok(DINO_BITMAPS.body[7].endsWith('######.....'), '第 7 行往右短一截，是嘴下面的豁口')
  // 三套腿互不相同：站着两腿都有，跑 A 只留左腿，跑 B 只留右腿
  const legs = (rows) => rows.slice(20).join('')
  assert.notEqual(legs(DINO_BITMAPS.stand), legs(DINO_BITMAPS.runA))
  assert.notEqual(legs(DINO_BITMAPS.runA), legs(DINO_BITMAPS.runB))
  assert.ok(legs(DINO_BITMAPS.runA).includes('......##'), 'runA 左腿在')
  assert.ok(legs(DINO_BITMAPS.runB).includes('...........###'), 'runB 右腿带脚掌')
  // 小短手 / 下颚都从躯干里拆出来单独一条 path（手在 (17..18,12)，下颚在第 7 行右边）
  assert.ok(DINO_BITMAPS.arm[12].includes('##'), '手在点阵里')
  assert.equal(DINO_BITMAPS.body[12].includes('.#.'), false, '躯干里不再留手的像素')
  assert.ok(DINO_BITMAPS.jaw[7].endsWith('#####'), '下颚那一横')
  // 转出来的 path 非空
  for (const key of ['body', 'stand', 'runA', 'runB']) {
    assert.ok(DINO_PATHS[key].length > 20, `${key} path 太短`)
  }
  assert.ok(DINO_PATHS.arm.length > 8, 'arm path 太短')
  assert.ok(DINO_PATHS.jaw.length > 8, 'jaw path 太短')
})

test('PetDino 接线：只在下方横带乱跑 + 两帧交替腿 + 转身镜像 + 点它跳', () => {
  assert.match(dino, /import \{ DINO_COLS, DINO_PATHS, DINO_ROWS \} from '\.\.\/lib\/dino\.js'/)
  assert.match(dino, /import \{ clampToBounds, pickWanderTarget, stepToward, viewportBounds \} from '\.\.\/lib\/pet\.js'/)
  assert.match(dino, /if \(reduced\(\) \|\| typeof requestAnimationFrame !== 'function'\) return/)
  // 活动区只算下方横带
  assert.match(dino, /return viewportBounds\(window\.innerWidth, window\.innerHeight, DINO_W, DINO_H\)/)
  // 个体差异 props：start / tone / delay / pace / rest
  assert.match(dino, /const props = defineProps\(\{/)
  for (const name of ['start', 'tone', 'delay', 'pace', 'rest']) {
    assert.match(dino, new RegExp(`${name}: \\{ type: (Number|String), default:`), `缺 prop ${name}`)
  }
  assert.match(dino, /window\.innerWidth \* props\.start/)
  assert.match(dino, /state\.idle = 1\.4 \+ props\.delay/)
  assert.match(dino, /:class="\[tone \? `tone-\$\{tone\}` : ''\]"/)
  assert.match(dino, /:style="\{ '--pet-rest': rest \+ 'px' \}"/)
  // 逐帧只写 DOM transform + class
  assert.match(dino, /el\.style\.transform = `translate3d\(\$\{state\.x\.toFixed\(1\)\}px, \$\{\(state\.y - lift - bob \+ sink\)\.toFixed\(1\)\}px, 0\)`/)
  assert.match(dino, /inner\.style\.transform = `scaleX\(\$\{state\.facing < 0 \? -1 : 1\}\)`/)
  assert.match(dino, /el\.classList\.toggle\('walking', state\.walking\)/)
  assert.match(dino, /el\.classList\.toggle\('frame-a', state\.walking && state\.phase === 0\)/)
  assert.match(dino, /el\.classList\.toggle\('frame-b', state\.walking && state\.phase === 1\)/)
  // 步频跟着速度走：gait 累积 → phase 二选一
  assert.match(dino, /state\.gait \+= dt \* \(state\.speed \/ 12\)/)
  // 平时慢慢走；被盯上 / 点到才加速跑
  assert.match(dino, /state\.speed = \(10 \+ Math\.random\(\) \* 10\) \* props\.pace/)
  assert.match(dino, /state\.speed = 120 \* props\.pace/)
  assert.match(dino, /state\.phase = Math\.floor\(state\.gait\) % 2/)
  // 点它 → 跳
  assert.match(dino, /function onDinoClick\(\)/)
  assert.match(dino, /@click="onDinoClick"/)
  assert.match(dino, /state\.hop = 1/)
  assert.match(dino, /function onDinoClick\(\) \{[\s\S]*state\.speed = 120 \* props\.pace/s, '点它就加速跑')
  // 模板：内联像素 SVG（4 条 path），不是 <img>
  assert.match(dino, /<svg[\s\S]*class="pet-dino-svg"[\s\S]*:viewBox="`0 0 \$\{DINO_COLS\} \$\{DINO_ROWS\}`"/s)
  assert.match(dino, /shape-rendering="crispEdges"/)
  assert.match(dino, /class="dino-body" :d="DINO_PATHS\.body"/)
  assert.match(dino, /class="dino-jaw" :d="DINO_PATHS\.jaw"/)
  assert.match(dino, /class="dino-arm" :d="DINO_PATHS\.arm"/)
  assert.match(dino, /class="dino-legs-stand" :d="DINO_PATHS\.stand"/)
  assert.match(dino, /class="dino-legs-a" :d="DINO_PATHS\.runA"/)
  assert.match(dino, /class="dino-legs-b" :d="DINO_PATHS\.runB"/)
  assert.doesNotMatch(dino, /<img/, '不引外部图片')
  // 互动：鼠标朝它移动（170px 内越靠越近）或贴太近（70px 内）→ 受惊往反方向撒腿跑；点它跳 + 喊一声
  assert.match(dino, /const LINES = \['嗷呜~', '咔哒咔哒~', '嗷!'\]/)
  assert.doesNotMatch(dino, /别戳我|别追我|别点我/, '不喊「别点我 / 别戳我 / 别追我」这种话')
  assert.match(dino, /const NEAR_RADIUS = 70/)
  assert.match(dino, /const ALERT_RADIUS = 170/)
  assert.match(dino, /window\.addEventListener\('pointermove', onPointerMove, \{ passive: true \}\)/)
  assert.match(dino, /pointer\.vx = event\.clientX - pointer\.x/)
  assert.match(dino, /const approaching = pointer\.vx \* dx \+ pointer\.vy \* dy > 0/)
  assert.match(dino, /if \(dist < NEAR_RADIUS \|\| \(dist < ALERT_RADIUS && approaching\)\)/)
  // 受惊只窜一小段（80~150px），不是跑到屏幕另一头
  assert.match(dino, /function dashTarget\(dir\)/)
  assert.match(dino, /const span = 80 \+ Math\.random\(\) \* 70/)
  assert.match(dino, /state\.target = dashTarget\(pointer\.x < cx \? 1 : -1\)/)
  assert.doesNotMatch(dino, /b\.right : b\.left/, '别往屏幕另一头跑')
  assert.match(dino, /state\.speed = 120 \* props\.pace/)
  assert.match(dino, /state\.fleeCooldown = 2\.2/)
  assert.match(dino, /say\(pick\(LINES\), 900\)/)
  assert.match(dino, /<span v-if="bubble" class="pet-bubble">\{\{ bubble \}\}<\/span>/)
  // 钻洞（慢动作 + 细节 + 使劲的状态）：dig 刨土 → in 沉下去 → hidden → out 蹬腿升上来 → settle 甩土收洞
  assert.match(dino, /const DIG_TIME = 0\.55/)
  assert.match(dino, /const IN_TIME = 0\.72/)
  assert.match(dino, /const HIDDEN_TIME = 0\.55/)
  assert.match(dino, /const OUT_TIME = 0\.72/)
  assert.match(dino, /const SETTLE_TIME = 0\.42/)
  assert.match(dino, /function startBurrow\(\)/)
  assert.match(dino, /stage: 'dig'/)
  for (const stage of ["b.stage === 'dig'", "b.stage === 'in'", "b.stage === 'hidden'", "b.stage === 'out'", "b.stage = 'settle'"]) {
    assert.ok(dino.includes(stage), `缺钻洞阶段：${stage}`)
  }
  // 刨土 / 往上蹬的时候：腿使劲蹬（两帧快切）+ 身体抖 + 顿一顿 + 泥点分三阵甩出来
  assert.match(dino, /state\.gait \+= dt \* 7/)
  assert.match(dino, /state\.sink = Math\.abs\(Math\.sin\(b\.t \* 9\)\) \* 1\.5/)
  assert.match(dino, /if \(b\.puffs < 3 && b\.t >= 0\.17 \* \(b\.puffs \+ 1\)\)/)
  assert.match(dino, /state\.gait \+= dt \* 6/)
  assert.match(dino, /const eased =[\s\S]{0,24}k < 0\.45 \?/, '升到一半顿一下再接着出来')
  assert.match(dino, /function puffDirt\(x, y\)/)
  assert.match(dino, /function showHole\(x, y\)/)
  assert.match(dino, /function hideHole\(\)/)
  assert.match(dino, /state\.hidden = true/)
  assert.match(dino, /el\.classList\.toggle\('hidden', state\.hidden\)/)
  assert.match(dino, /<span ref="holeRef" class="pet-hole" \/>/)
  assert.match(dino, /<span ref="dirtRef" class="pet-dirt">/)
  assert.equal((dino.match(/<i class="dirt d/g) || []).length, 6, '6 颗泥渣')
  // 钻洞别太频繁：冷却 25~55s 起步、12% 概率、钻完再冷却 45~90s
  assert.match(dino, /burrowCooldown: 25 \+ Math\.random\(\) \* 30/)
  assert.match(dino, /state\.burrowCooldown === 0 && Math\.random\(\) < 0\.12/)
  assert.match(dino, /state\.burrowCooldown = 45 \+ Math\.random\(\) \* 45/)
  assert.match(dino, /if \(state\.burrowCooldown > 0\) state\.burrowCooldown = Math\.max\(0, state\.burrowCooldown - dt\)/)
  // 控制台 / 测试可以手动叫它钻一次
  assert.match(dino, /window\.addEventListener\('pet:burrow', startBurrow\)/)
  assert.match(dino, /window\.removeEventListener\('pet:burrow', startBurrow\)/)
  // 卸载要收干净
  assert.match(dino, /onBeforeUnmount\(\(\) => \{[\s\S]*cancelAnimationFrame\(raf\)[\s\S]*window\.removeEventListener\('resize', onResize\)/s)
  assert.match(dino, /window\.removeEventListener\('pointermove', onPointerMove\)/)
  assert.match(dino, /if \(bubbleTimer\) clearTimeout\(bubbleTimer\)/)
  // App 挂上了，旧的那只羊清掉了
  assert.match(app, /import PetDino from '\.\/components\/PetDino\.vue'/)
  // 名册里 3 只：不同起点 / 配色 / 节奏 / 减弱动效让位（模板只有一份 <PetDino>，v-for 铺开；
  // 手机访问只放 1 只 → 见 tests/pet-mobile.test.mjs）
  assert.match(app, /\{ key: 'ink', start: 0\.62, tone: '', delay: 0, pace: 1, rest: 0 \}/)
  assert.match(app, /\{ key: 'blue', start: 0\.24, tone: 'blue', delay: 1\.2, pace: 0\.9, rest: 34 \}/)
  assert.match(app, /\{ key: 'ochre', start: 0\.86, tone: 'ochre', delay: 2\.4, pace: 1\.15, rest: 68 \}/)
  assert.equal((app.match(/<PetDino\b/g) || []).length, 1, 'PetDino 模板只写一份（v-for 铺开名册里的 3 只）')
  assert.doesNotMatch(app, /PetSheep/)
})

test('样式：小恐龙的层级 / 尺寸 / 像素填色走墨色 / 三套腿切换 / 减弱动效站角落', () => {
  assert.match(ruleBody('.pet-layer'), /position:\s*fixed/)
  assert.match(ruleBody('.pet-layer'), /z-index:\s*18/)
  assert.match(ruleBody('.pet-layer'), /pointer-events:\s*none/)
  const box = ruleBody('.pet-dino')
  assert.match(box, /position:\s*absolute/)
  assert.match(box, /width:\s*22px/)
  assert.match(box, /height:\s*24px/)
  assert.match(box, /pointer-events:\s*auto/)
  assert.match(box, /cursor:\s*pointer/)
  assert.match(ruleBody('.pet-dino-svg'), /color:\s*var\(--ink-faint\)/, '不要纯黑，用淡墨灰')
  assert.match(ruleBody('.pet-dino:hover .pet-dino-svg'), /color:\s*var\(--ink-soft\)/)
  // 带头色的几只：按色签上色（写在 hover 之后，悬停也保持自己的颜色）
  for (const tone of ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']) {
    const rule = ruleBody(`.pet-dino.tone-${tone} .pet-dino-svg`)
    assert.match(rule, new RegExp(`color:\\s*var\\(--c-${tone}\\)`), `缺 tone-${tone} 配色`)
    assert.ok(css.indexOf(`.pet-dino.tone-${tone} .pet-dino-svg`) > css.indexOf('.pet-dino:hover .pet-dino-svg'), 'tone 规则要在 hover 之后')
  }
  assert.match(css, /\.pet-dino-svg path\s*\{\s*fill:\s*currentColor;/)
  assert.match(ruleBody('.pet-dino .dino-legs-a'), /opacity:\s*0/)
  assert.match(ruleBody('.pet-dino .dino-legs-b'), /opacity:\s*0/)
  assert.match(css, /\.pet-dino\.walking \.dino-legs-stand\s*\{\s*opacity:\s*0;/)
  assert.match(css, /\.pet-dino\.walking\.frame-a \.dino-legs-a\s*\{\s*opacity:\s*1;/)
  assert.match(css, /\.pet-dino\.walking\.frame-b \.dino-legs-b\s*\{\s*opacity:\s*1;/)
  // 泥渣：6 颗小方渣按 --dx/--dy 四散，只动 transform / opacity
  assert.match(ruleBody('.pet-dirt'), /pointer-events:\s*none/)
  assert.equal((css.match(/\.pet-dirt \.d\d/g) || []).length, 6, '6 个方向')
  assert.match(css, /\.pet-dirt\.on \.dirt\s*\{\s*animation:\s*dirt-fly/s)
  const dirtStart = styles.indexOf('@keyframes dirt-fly')
  const dirtEnd = styles.indexOf(String.fromCharCode(10) + '}', dirtStart)
  const dirtKf = styles.slice(dirtStart, dirtEnd)
  for (const m of dirtKf.matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform', 'from', 'to'].includes(m[1]), `@keyframes dirt-fly 动了别的属性 ${m[1]}`)
  }
  // 小短手 / 下颚动画：只动 translate（像素不糊）
  assert.match(css, /\.pet-dino-svg \.dino-arm\s*\{\s*animation:\s*dino-arm 0\.6s ease-in-out infinite alternate;/s)
  assert.match(css, /\.pet-dino\.walking \.pet-dino-svg \.dino-arm\s*\{\s*animation-duration:\s*0\.3s;/s)
  assert.match(css, /\.pet-dino-svg \.dino-jaw\s*\{\s*animation:\s*dino-jaw 2\.4s var\(--ease\) infinite;/s)
  for (const [name, slice] of [
    ['dino-arm', styles.slice(styles.indexOf('@keyframes dino-arm')).split('@keyframes')[0]],
    ['dino-jaw', styles.slice(styles.indexOf('@keyframes dino-jaw')).split('@keyframes')[0]],
  ]) {
    const body = slice.slice(0, slice.indexOf(String.fromCharCode(10) + '}'))
    for (const m of body.matchAll(/([a-z-]+)\s*:/g)) {
      assert.ok(['translate', 'from', 'to', '0%', '84%', '90%', '94%', '100%'].includes(m[1]) || /^\d/.test(m[1]), `@keyframes ${name} 动了别的属性 ${m[1]}`)
    }
  }
  // 洞口椭圆 + 钻洞时隐身
  const hole = ruleBody('.pet-hole')
  assert.match(hole, /border-radius:\s*50%/)
  assert.match(hole, /opacity:\s*0/)
  assert.match(hole, /background:\s*var\(--ink-faint\)/)
  assert.match(ruleBody('.pet-hole.on'), /opacity:\s*0\.75/)
  assert.match(ruleBody('.pet-hole.on'), /scale:\s*1 1/)
  assert.match(ruleBody('.pet-dino.hidden'), /opacity:\s*0/)
  // 气泡（点它 / 受惊时冒一句）
  assert.match(ruleBody('.pet-bubble'), /border-radius:\s*var\(--r-sm\)/)
  const bubbleKf = styles.slice(styles.indexOf('@keyframes pet-bubble'))
  for (const m of bubbleKf.slice(0, 200).matchAll(/([a-z-]+)\s*:/g)) {
    assert.ok(['opacity', 'transform', 'from', 'to'].includes(m[1]), `@keyframes pet-bubble 动了别的属性 ${m[1]}`)
  }
  // 减弱动效：站在右下角（让开回到顶部按钮）
  const reduced = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(reduced)
  assert.match(reduced[0], /\.pet-dino\s*\{[\s\S]*?right:\s*calc\(78px \+ var\(--pet-rest, 0px\)\);[\s\S]*?bottom:\s*18px;/)
  // 旧羊的样式清干净了
  assert.doesNotMatch(css, /pet-sheep|pet-svg/)
  assert.doesNotMatch(css, /100vw/, '别用 100vw（会撑出横向滚动条）')
})
