import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { petCountFor } from '../src/lib/pet-device.js'
import {
  PET_DND_EVENT,
  PET_DND_KEY,
  browserStorage,
  petDnd,
  readPetDnd,
  setPetDnd,
  storePetDnd,
} from '../src/lib/pet-zone.js'

/**
 * 宠物「勿扰」守卫（2026-12-30 立，2026-12-31 改成**直接隐藏**）：
 * - 右下角那枚带斜杠的铃铛一点 → 小恐龙**直接不显示**（不再限制到右下角小块区域）
 * - 开关状态 / localStorage（blog-pet-dnd）/ pet:dnd 广播
 * - 组件接线：App 的 dndOn 听 pet:dnd → visiblePets 变成 0 只（<PetDino> 不渲染）；PetDnd 按钮一直在
 * - 样式：叠在 AI 按钮上面（bottom 134）、开着变强调色、窄屏缩小、减弱动效不显
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const dino = read('src/components/PetDino.vue')
const dnd = read('src/components/PetDnd.vue')
const app = read('src/App.vue')
const zone = read('src/lib/pet-zone.js')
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

test('勿扰 = 直接不显示：pet-zone 去掉角落活动区（dndBounds / PET_DND_ZONE / isInsideBounds），PetDino 不再管勿扰', () => {
  // 旧做法（限制到右下角 236×160）整套删掉，不留历史沉积
  assert.doesNotMatch(zone, /dndBounds|PET_DND_ZONE|isInsideBounds/)
  // PetDino 还是整个可视窗口里溜达，不认勿扰（勿扰时 App 直接不渲染它）
  assert.doesNotMatch(dino, /pet-zone/)
  assert.doesNotMatch(dino, /pet:dnd/)
  assert.match(dino, /function bounds\(\) \{\s*return viewportBounds\(window\.innerWidth, window\.innerHeight, DINO_W, DINO_H\)\s*\}/)
})

test('petCountFor 带勿扰：开着勿扰 → 0 只（手机 / 桌面都一样），关着还是手机 1 / 桌面 3', () => {
  assert.equal(petCountFor(false, true), 0, '桌面 + 勿扰 → 一只都不显示')
  assert.equal(petCountFor(true, true), 0, '手机 + 勿扰 → 一只都不显示')
  assert.equal(petCountFor(false, false), 3)
  assert.equal(petCountFor(true, false), 1)
  assert.equal(petCountFor(false), 3)
  assert.equal(petCountFor(true), 1)
})

test('readPetDnd / storePetDnd：localStorage 记住开关（blog-pet-dnd），坏数据 / 写不了都不炸', () => {
  assert.equal(PET_DND_KEY, 'blog-pet-dnd')
  const st = fakeStorage()
  assert.equal(readPetDnd(st), false, '没存过就是关（小恐龙照常显示）')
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
  // browserStorage：拿不到 localStorage 也不抛错
  const bs = browserStorage()
  assert.ok(bs === null || typeof bs === 'object')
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

test('App 接线：dndOn 听 pet:dnd → visiblePets 归零（<PetDino> 不渲染）；刷新按 localStorage 读回', () => {
  assert.match(app, /import \{ browserStorage, petDnd, readPetDnd \} from '\.\/lib\/pet-zone\.js'/)
  // 挂载前先按 localStorage 读回（刷新后一上来就隐藏，不会闪一下）
  assert.match(app, /const dndOn = ref\(readPetDnd\(browserStorage\(\)\)\)/)
  // 放几只走纯函数：勿扰 → 0 只，手机 1 只，桌面 3 只
  assert.match(
    app,
    /const visiblePets = computed\(\(\) => PET_DINOS\.slice\(0, petCountFor\(mobileDevice\.value, dndOn\.value\)\)\)/,
  )
  // 听窗口上的 pet:dnd（按钮一点就广播）
  assert.match(
    app,
    /function onPetDndChange\(event\) \{\s*dndOn\.value = Boolean\(event && event\.detail && event\.detail\.on\)\s*\}/,
  )
  assert.match(app, /window\.addEventListener\('pet:dnd', onPetDndChange\)/)
  assert.match(app, /window\.removeEventListener\('pet:dnd', onPetDndChange\)/, '卸载要收干净')
  assert.match(app, /onMounted\(async \(\) => \{[\s\S]*window\.addEventListener\('pet:dnd', onPetDndChange\)[\s\S]*dndOn\.value = petDnd\.on/s)
  // 模板：一份 <PetDino> + v-for 铺 visiblePets（0 只就是一只都不渲染）
  assert.match(app, /<PetDino\s+v-for="pet in visiblePets"/)
  // 勿扰按钮一直在（隐藏了还得能点回来），而且在 <PetDino> 前面
  assert.match(app, /<PetDnd \/>/)
  assert.ok(app.indexOf('<PetDnd />') < app.indexOf('<PetDino'))
  assert.equal((app.match(/<PetDino\b/g) || []).length, 1, '模板只有一份 <PetDino>，v-for 铺开')
  assert.equal((app.match(/<PetDnd\b/g) || []).length, 1, '勿扰按钮永远是那一个（不跟着小恐龙一起消失）')
})

test('PetDnd 按钮：AI 按钮上面一枚方形纯图标按钮，点一下开关 + 记住 + 无障碍', () => {
  assert.match(dnd, /import \{ browserStorage, petDnd, readPetDnd, setPetDnd, storePetDnd \} from '\.\.\/lib\/pet-zone\.js'/)
  assert.match(dnd, /class="pet-dnd"/)
  assert.match(dnd, /:class="\{ on \}"/)
  assert.match(dnd, /type="button"/)
  assert.match(dnd, /:aria-pressed="on \? 'true' : 'false'"/)
  assert.match(dnd, /aria-label="勿扰：隐藏小恐龙"/)
  assert.match(dnd, /:title="on \? '勿扰中：小恐龙已隐藏（点一下放出来）' : '勿扰：点一下，小恐龙就不显示了'"/)
  // 点一下：切共享状态（广播 pet:dnd）+ 记住
  assert.match(dnd, /function toggle\(\) \{[\s\S]*on\.value = setPetDnd\(!on\.value, window\)[\s\S]*storePetDnd\(browserStorage\(\), on\.value\)/s)
  // 挂载时读回上次的选择
  assert.match(dnd, /onMounted\(\(\) => \{[\s\S]*const stored = readPetDnd\(browserStorage\(\)\)[\s\S]*setPetDnd\(stored, window\)/s)
  // 图标：内联 SVG（stroke 1.7），不是 img / emoji
  assert.match(dnd, /<svg[^>]*class="pet-dnd-icon"[^>]*stroke-width="1\.7"/)
  assert.doesNotMatch(dnd, /<img/)
  assert.doesNotMatch(dnd, /stroke-width="(?!1\.[789]|2")/)
  assert.doesNotMatch(dnd, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, '不用 emoji 当图标')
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
  // AI 按钮 bottom 82 + 高 38 + 缝 14 = 134 → 正好叠在它上面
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
