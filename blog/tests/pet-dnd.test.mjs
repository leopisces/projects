import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { viewportBounds } from '../src/lib/pet.js'
import {
  PET_DND_EVENT,
  PET_DND_KEY,
  PET_DND_ZONE,
  dndBounds,
  isInsideBounds,
  petDnd,
  readPetDnd,
  setPetDnd,
  storePetDnd,
} from '../src/lib/pet-zone.js'

/**
 * 宠物「勿扰」守卫（2026-12-30）：
 * - 勿扰活动区（lib/pet-zone.js 的 dndBounds）：屏幕右下角一小块（236×160，让开右下角那列浮动按钮）
 * - 开关状态 / localStorage（blog-pet-dnd）/ pet:dnd 广播
 * - 组件接线：PetDnd 按钮（AI 按钮上面一枚方形纯图标按钮）、PetDino 听 pet:dnd 把活动区换成勿扰区
 * - 样式：叠在 AI 按钮上面（bottom 134）、开着变强调色、窄屏缩小、减弱动效不显
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const dino = read('src/components/PetDino.vue')
const dnd = read('src/components/PetDnd.vue')
const app = read('src/App.vue')
const styles = read('src/styles.css')
const css = styles.replace(/\/\*[\s\S]*?\*\//g, '')

/** 选择器（逗号列表里任一项）配到的所有规则体 */
function ruleBodies(selector) {
  const bodies = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m = re.exec(css)
  while (m) {
    if (m[1].split(',').map((s) => s.trim()).includes(selector)) bodies.push(m[2])
    m = re.exec(css)
  }
  return bodies
}

function ruleBody(selector) {
  return ruleBodies(selector)[0] || ''
}

function fakeStorage() {
  const data = new Map()
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  }
}

test('dndBounds：屏幕右下角那一小块（236×160，让开右下角浮动按钮），跟需求截图标的范围对得上', () => {
  const b = dndBounds(1920, 919, 22, 24)
  // 1920×919（需求截图）：红框 1588..1823 × 740..900
  assert.equal(b.left, 1920 - 96 - 236, '左边缘 1588')
  assert.equal(b.top, 919 - 18 - 160, '上边缘 741')
  assert.equal(b.right + 22, 1920 - 96, '活动区右边缘让开 96px（浮动按钮那一列）')
  assert.equal(b.bottom + 24, 919 - 18, '活动区下边缘留 18px')
  // 区域大小就是设定好的 236×160（小恐龙 22×24 能在里面走的最大范围）
  assert.equal(b.right + 22 - b.left, PET_DND_ZONE.width)
  assert.equal(b.bottom + 24 - b.top, PET_DND_ZONE.height)
  // 让开右下角那列浮动按钮（回到顶部 26+38 / AI 26+38 / 勿扰 26+38）
  assert.ok(b.right + 22 <= 1920 - (26 + 38), '勿扰区不能压到右下角那列浮动按钮')
  assert.ok(PET_DND_ZONE.right > 26 + 38, '右边的让位要盖过浮动按钮那一列')
  // 贴着右下角（不是飘在页面中间）
  assert.ok(b.left > 1920 * 0.75 && b.top > 919 * 0.75)

  // 常见视口：都在屏幕里、都落在满屏活动区之内、两个方向都留了边
  for (const [w, h] of [
    [1920, 919],
    [1440, 900],
    [1280, 720],
    [390, 844],
    [360, 640],
  ]) {
    const z = dndBounds(w, h, 22, 24)
    const full = viewportBounds(w, h, 22, 24)
    assert.ok(z.left >= 4 && z.top >= 4, `${w}×${h}：勿扰区左上角跑出屏幕了`)
    assert.ok(z.right + 22 <= w && z.bottom + 24 <= h, `${w}×${h}：勿扰区右下角跑出屏幕了`)
    assert.ok(z.left < z.right && z.top < z.bottom, `${w}×${h}：勿扰区是空的`)
    assert.ok(z.right - z.left <= PET_DND_ZONE.width && z.bottom - z.top <= PET_DND_ZONE.height)
    assert.ok(
      z.left >= full.left && z.top >= full.top && z.right <= full.right && z.bottom <= full.bottom,
      `${w}×${h}：勿扰区应该落在满屏活动区里面`,
    )
  }
  // 大屏上只占一小块角落
  for (const [w, h] of [
    [1920, 919],
    [1440, 900],
    [1280, 720],
  ]) {
    const z = dndBounds(w, h, 22, 24)
    assert.ok(z.left > w * 0.6, `${w}×${h}：勿扰区要贴在右下角`)
    assert.ok(PET_DND_ZONE.width < w * 0.25, `${w}×${h}：勿扰区应该远比满屏小`)
  }
})

test('isInsideBounds：含边界；差一点出界就算外面', () => {
  const b = { left: 10, top: 20, right: 100, bottom: 200 }
  assert.equal(isInsideBounds(10, 20, b), true)
  assert.equal(isInsideBounds(100, 200, b), true)
  assert.equal(isInsideBounds(50, 100, b), true)
  assert.equal(isInsideBounds(9.9, 20, b), false)
  assert.equal(isInsideBounds(50, 200.1, b), false)
  assert.equal(isInsideBounds(100.5, 100, b), false)
})

test('readPetDnd / storePetDnd：localStorage 记住开关（blog-pet-dnd），坏数据 / 写不了都不炸', () => {
  assert.equal(PET_DND_KEY, 'blog-pet-dnd')
  const st = fakeStorage()
  assert.equal(readPetDnd(st), false, '没存过就是关')
  assert.equal(storePetDnd(st, true), true)
  assert.equal(st.getItem('blog-pet-dnd'), '1')
  assert.equal(readPetDnd(st), true)
  assert.equal(storePetDnd(st, false), true)
  assert.equal(st.getItem('blog-pet-dnd'), null, '关掉就把键删掉')
  assert.equal(readPetDnd(st), false)
  st.setItem(PET_DND_KEY, 'yes')
  assert.equal(readPetDnd(st), false, '坏数据按关处理')
  // 读不了 / 写不了（隐私模式 / 配额满）
  const broken = {
    getItem() {
      throw new Error('denied')
    },
    setItem() {
      throw new Error('denied')
    },
  }
  assert.equal(readPetDnd(broken), false)
  assert.equal(storePetDnd(broken, true), false)
  assert.equal(readPetDnd(null), false)
  assert.equal(readPetDnd({}), false)
  assert.equal(storePetDnd(null, true), false)
  // 只有 setItem、没有 removeItem 的简陋 storage：关掉也得写对
  const minimal = { value: '1', getItem: (k) => minimal.value, setItem: (k, v) => { minimal.value = v } }
  assert.equal(storePetDnd(minimal, false), true)
  assert.equal(readPetDnd(minimal), false)
})

test('setPetDnd：改共享状态 + 广播 pet:dnd（detail.on），不传 target 就只改状态', () => {
  const events = []
  const target = { dispatchEvent: (event) => events.push(event) }
  try {
    petDnd.on = false
    assert.equal(setPetDnd(true, target), true)
    assert.equal(petDnd.on, true)
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'pet:dnd')
    assert.equal(events[0].type, PET_DND_EVENT)
    assert.equal(events[0].detail.on, true)
    assert.equal(setPetDnd(false, target), false)
    assert.equal(petDnd.on, false)
    assert.equal(events.length, 2)
    assert.equal(events[1].detail.on, false)
    assert.equal(setPetDnd(0), false)
    assert.equal(events.length, 2, '没传 target 就不广播')
  } finally {
    petDnd.on = false
  }
})

test('PetDino 接线：勿扰时活动区换成右下角那一小块，听 pet:dnd 收洞 / 搬家', () => {
  assert.match(dino, /import \{ dndBounds, petDnd \} from '\.\.\/lib\/pet-zone\.js'/)
  assert.match(dino, /if \(petDnd\.on\) return dndBounds\(window\.innerWidth, window\.innerHeight, DINO_W, DINO_H\)/)
  assert.match(
    dino,
    /return viewportBounds\(window\.innerWidth, window\.innerHeight, DINO_W, DINO_H\)/,
    '平时还是整个可视窗口',
  )
  assert.match(dino, /function onZoneChange\(event\)/)
  assert.match(dino, /const on = Boolean\(event && event\.detail && event\.detail\.on\)/)
  assert.match(dino, /window\.addEventListener\('pet:dnd', onZoneChange\)/)
  assert.match(dino, /window\.removeEventListener\('pet:dnd', onZoneChange\)/)
  // 开着勿扰：手头的事都放下，往角落里跑（speed 260 比平时溜达快得多）
  assert.match(dino, /state\.speed = 260 \* props\.pace/)
  assert.match(dino, /state\.target = pickWanderTarget\(Math\.random, b, \{ x: state\.x, y: state\.y \}, 60\)/)
  // 钻到一半切换：先把洞收了、人放出来，再按新的活动区走
  assert.match(dino, /if \(state\.burrow\) \{[\s\S]*?state\.burrow = null[\s\S]*?hideHole\(\)/s)
  // 密谋中切换：散会
  assert.match(dino, /me\.conspireUntil = 0[\s\S]*?state\.conspireSaid = false/)
  // 受惊乱窜的落点也夹在活动区里（勿扰时不往区外跑）
  assert.match(dino, /return clampToBounds\(tx, state\.y, b\)/)
})

test('PetDnd 按钮：AI 按钮上面一枚方形纯图标按钮，点一下开关 + 记住 + 无障碍', () => {
  assert.match(dnd, /import \{ petDnd, readPetDnd, setPetDnd, storePetDnd \} from '\.\.\/lib\/pet-zone\.js'/)
  assert.match(dnd, /class="pet-dnd"/)
  assert.match(dnd, /:class="\{ on \}"/)
  assert.match(dnd, /type="button"/)
  assert.match(dnd, /:aria-pressed="on \? 'true' : 'false'"/)
  assert.match(dnd, /aria-label="勿扰：小恐龙只在右下角活动"/)
  assert.match(dnd, /:title="on \? '勿扰中：小恐龙只在右下角活动（点一下放它们出来）'/)
  // 点一下：切共享状态（广播 pet:dnd）+ 记住
  assert.match(dnd, /function toggle\(\) \{[\s\S]*on\.value = setPetDnd\(!on\.value, window\)[\s\S]*storePetDnd\(storage\(\), on\.value\)/s)
  // 挂载时读回上次的选择（在 PetDino 之前挂载 → 小恐龙一上来就在对的区域）
  assert.match(dnd, /onMounted\(\(\) => \{[\s\S]*const stored = readPetDnd\(storage\(\)\)[\s\S]*setPetDnd\(stored, window\)/s)
  // 图标：内联 SVG（stroke 1.7），不是 img / emoji
  assert.match(dnd, /<svg[^>]*class="pet-dnd-icon"[^>]*stroke-width="1\.7"/)
  assert.doesNotMatch(dnd, /<img/)
  assert.doesNotMatch(dnd, /stroke-width="(?!1\.[789]|2")/)
  assert.doesNotMatch(dnd, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, '不用 emoji 当图标')
  // App 里挂着，而且排在 3 只小恐龙前面
  assert.match(app, /import PetDnd from '\.\/components\/PetDnd\.vue'/)
  assert.match(app, /<PetDnd \/>/)
  assert.ok(app.indexOf('<PetDnd />') < app.indexOf('<PetDino '), 'PetDnd 要在小恐龙前面挂载')
  assert.equal((app.match(/<PetDino /g) || []).length, 3, '小恐龙还是 3 只')
})

test('样式：勿扰按钮叠在 AI 按钮上面（38×38 方形）、开着变强调色，窄屏跟 AI 按钮一起缩，减弱动效不显', () => {
  const body = ruleBody('.pet-dnd')
  assert.match(body, /position:\s*fixed/)
  assert.match(body, /right:\s*26px/)
  assert.match(body, /bottom:\s*134px/)
  assert.match(body, /z-index:\s*26/)
  assert.match(body, /width:\s*38px/)
  assert.match(body, /height:\s*38px/)
  assert.match(body, /border:\s*1px solid var\(--rule-strong\)/)
  assert.match(body, /border-radius:\s*var\(--r-sm\)/)
  assert.match(body, /background:\s*var\(--paper\)/)
  // AI 按钮 bottom 82 + 高 38 + 缝 14 = 134 → 正好叠在它上面（需求截图里那个小方块）
  const ai = ruleBody('.ai-fab')
  assert.match(ai, /bottom:\s*82px/)
  assert.match(ai, /height:\s*38px/)
  assert.match(ruleBody('.ai-fab-icon'), /color:\s*var\(--accent\)/)
  // 悬停 / 开着：强调色 + 硬边墨影（跟 AI 按钮一个手感）
  const onBodies = ruleBodies('.pet-dnd.on')
  assert.ok(onBodies.length >= 2, '开着要有两段样式（强调色 + 底色）')
  assert.ok(onBodies.some((b) => /color:\s*var\(--accent-strong\)/.test(b)), '开着文字走强调色')
  assert.ok(onBodies.some((b) => /border-color:\s*var\(--accent-line\)/.test(b)))
  assert.ok(onBodies.some((b) => /background:\s*var\(--accent-wash\)/.test(b)), '开着铺一层强调底色')
  assert.ok(onBodies.some((b) => /box-shadow:\s*4px 4px 0 var\(--rule\)/.test(b)))
  // 图标默认墨灰（淡一点），悬停 / 开着变强调色
  assert.match(ruleBody('.pet-dnd-icon'), /color:\s*var\(--ink-soft\)/)
  assert.match(ruleBody('.pet-dnd:hover .pet-dnd-icon'), /color:\s*var\(--accent\)/)
  // 窄屏跟 AI 按钮一起缩（AI bottom 60 + 34 + 缝 10 = 104）
  const mobile = css.slice(css.indexOf('@media (max-width: 720px)'))
  assert.match(
    mobile,
    /\.pet-dnd\s*\{[^}]*right:\s*14px;[^}]*bottom:\s*104px;[^}]*width:\s*34px;[^}]*height:\s*34px;/s,
    '窄屏：跟 AI 按钮同列（right 14）叠在它上面（bottom 104）',
  )
  assert.match(mobile, /\.ai-fab\s*\{[^}]*right:\s*14px;[^}]*bottom:\s*60px;[^}]*width:\s*34px;[^}]*height:\s*34px;/s)
  // 减弱动效：小恐龙本来就蹲在右下角不动，这枚按钮不显
  const reduced = styles.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)
  assert.ok(reduced)
  assert.match(reduced[0], /\.pet-dnd\s*\{\s*display:\s*none;\s*\}/)
  // 颜色只走令牌，不写死色值
  assert.doesNotMatch(body, /#[0-9a-fA-F]{3,6}\b/)
})
