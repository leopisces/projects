import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  MOBILE_MAX_WIDTH,
  MOBILE_UA_RE,
  PET_COUNT_DESKTOP,
  PET_COUNT_MOBILE,
  isMobileDevice,
  petCountFor,
  readDeviceEnv,
} from '../src/lib/pet-device.js'

/**
 * 手机访问小恐龙限 1 只（2026-12-31）：
 * - 识别：UA 特征词 / iPadOS 触点数 / 视口窄到手机宽度（≤ 720，跟 styles.css 的窄屏断点同一条线）
 * - 只数：手机 1 只、桌面还是 3 只（lib/pet-device.js 的 petCountFor）
 * - 组件接线：App.vue 名册 3 只，按只数 slice 后 v-for 铺开；视口宽窄变了重判
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const app = read('src/App.vue')
const dino = read('src/components/PetDino.vue')
const styles = read('src/styles.css')

const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  android:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  harmony:
    'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile',
  ipadDesktopMode:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  winChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
}

test('isMobileDevice：手机 UA 认得出（iPhone / Android / 鸿蒙），桌面 UA 不误判', () => {
  assert.equal(isMobileDevice({ userAgent: UA.iphone, viewportWidth: 390 }), true)
  assert.equal(isMobileDevice({ userAgent: UA.android, viewportWidth: 412 }), true)
  assert.equal(isMobileDevice({ userAgent: UA.harmony, viewportWidth: 360 }), true)
  assert.equal(MOBILE_UA_RE.test(UA.iphone), true)
  assert.equal(MOBILE_UA_RE.test(UA.android), true)
  // 桌面浏览器（哪怕只给 UA、不给视口宽）不算手机
  assert.equal(isMobileDevice({ userAgent: UA.winChrome }), false)
  assert.equal(isMobileDevice({ userAgent: UA.macChrome }), false)
  assert.equal(MOBILE_UA_RE.test(UA.winChrome), false)
  assert.equal(MOBILE_UA_RE.test(UA.macChrome), false)
  // 宽的桌面视口 + 桌面 UA → 不是手机
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 1440 }), false)
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 1920, maxTouchPoints: 0 }), false)
})

test('isMobileDevice：iPadOS 13+ 伪装成 Mac，靠触点数认出来；真 Mac（没触点）不算', () => {
  assert.equal(isMobileDevice({ userAgent: UA.ipadDesktopMode, viewportWidth: 1024, maxTouchPoints: 5 }), true)
  assert.equal(isMobileDevice({ userAgent: UA.ipadDesktopMode, viewportWidth: 1024, maxTouchPoints: 0 }), false)
  assert.equal(isMobileDevice({ userAgent: UA.macChrome, viewportWidth: 1440, maxTouchPoints: 0 }), false)
})

test('isMobileDevice：视口窄到手机宽度（≤ 720）也算手机访问，跟 styles.css 的窄屏断点同一条线', () => {
  assert.equal(MOBILE_MAX_WIDTH, 720)
  assert.match(styles, /@media \(max-width: 720px\)/, 'styles.css 的窄屏断点要跟 MOBILE_MAX_WIDTH 对齐')
  // 桌面 UA，但窗口只有手机那么宽 → 按手机处理（只放 1 只）
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 720 }), true, '边界值 720 也算手机')
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 390 }), true)
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 721 }), false, '721 就是桌面了')
  assert.equal(isMobileDevice({ userAgent: UA.winChrome, viewportWidth: 1440 }), false)
})

test('isMobileDevice：缺字段 / 空对象 / null 都不炸，默认按桌面算（宁可多放一只，也不误判手机）', () => {
  assert.equal(isMobileDevice(), false)
  assert.equal(isMobileDevice({}), false)
  assert.equal(isMobileDevice(null), false)
  assert.equal(isMobileDevice({ viewportWidth: 0 }), false)
  assert.equal(isMobileDevice({ viewportWidth: 'abc' }), false)
  assert.equal(isMobileDevice({ userAgent: null, viewportWidth: undefined }), false)
})

test('petCountFor：手机限 1 只，桌面 3 只；勿扰时不显示（0 只，见 tests/pet-dnd.test.mjs）', () => {
  assert.equal(PET_COUNT_DESKTOP, 3)
  assert.equal(PET_COUNT_MOBILE, 1)
  assert.equal(petCountFor(true), 1)
  assert.equal(petCountFor(false), 3)
  assert.equal(petCountFor(undefined), 3, '判不准就按桌面（多两只总比少两只好）')
  assert.equal(petCountFor(true, true), 0, '勿扰开着：手机也一只不显')
  assert.equal(petCountFor(false, true), 0, '勿扰开着：桌面也一只不显')
})

test('readDeviceEnv：从 window / navigator 取 UA + 视口宽 + 触点数；没有 window 也不炸', () => {
  const env = readDeviceEnv({ navigator: { userAgent: UA.iphone, maxTouchPoints: 5 }, innerWidth: 390 })
  assert.deepEqual(env, { userAgent: UA.iphone, maxTouchPoints: 5, viewportWidth: 390 })
  assert.equal(isMobileDevice(env), true)
  assert.equal(isMobileDevice(readDeviceEnv({ navigator: { userAgent: UA.winChrome }, innerWidth: 1440 })), false)
  assert.deepEqual(readDeviceEnv(null), {})
  assert.deepEqual(readDeviceEnv({}), { userAgent: '', maxTouchPoints: 0, viewportWidth: 0 })
  assert.deepEqual(readDeviceEnv({ navigator: {}, innerWidth: 'x' }), { userAgent: '', maxTouchPoints: 0, viewportWidth: 0 })
})

test('App 接线：名册 3 只按只数 slice，v-for 铺开；视口宽窄变了重判', () => {
  // 名册：还是 3 只（起点 / 配色 / 错峰延迟 / 快慢 / 减弱动效让位都在）
  assert.match(
    app,
    /const PET_DINOS = \[\s*\{ key: 'ink', start: 0\.62, tone: '', delay: 0, pace: 1, rest: 0 \},\s*\{ key: 'blue', start: 0\.24, tone: 'blue', delay: 1\.2, pace: 0\.9, rest: 34 \},\s*\{ key: 'ochre', start: 0\.86, tone: 'ochre', delay: 2\.4, pace: 1\.15, rest: 68 \},\s*\]/,
  )
  assert.match(app, /import \{ isMobileDevice, petCountFor, readDeviceEnv \} from '\.\/lib\/pet-device\.js'/)
  // 判定走纯函数：setup 时先判一次，resize 再重判（转了手机宽度/拉宽窗口都跟着变）
  assert.match(app, /const mobileDevice = ref\(isMobileDevice\(readDeviceEnv\(\)\)\)/)
  assert.match(
    app,
    /const visiblePets = computed\(\(\) => PET_DINOS\.slice\(0, petCountFor\(mobileDevice\.value, dndOn\.value\)\)\)/,
  )
  assert.match(app, /function onDeviceChange\(\) \{\s*mobileDevice\.value = isMobileDevice\(readDeviceEnv\(\)\)\s*\}/)
  assert.match(app, /window\.addEventListener\('resize', onDeviceChange\)/)
  assert.match(app, /window\.removeEventListener\('resize', onDeviceChange\)/, '卸载要收干净')
  assert.match(app, /onMounted\(async \(\) => \{[\s\S]*window\.addEventListener\('resize', onDeviceChange\)[\s\S]*onDeviceChange\(\)/s)
  // 模板：一份 <PetDino> + v-for 铺 visiblePets，参数逐个绑下去
  assert.match(app, /<PetDino\s+v-for="pet in visiblePets"\s+:key="pet\.key"/)
  for (const prop of ['start', 'tone', 'delay', 'pace', 'rest']) {
    assert.match(app, new RegExp(`:${prop}="pet\\.${prop}"`), `pet.${prop} 要绑到 PetDino 上`)
  }
  assert.equal((app.match(/<PetDino\b/g) || []).length, 1, '模板只写一份 <PetDino>，不再写死 3 个标签')
  // 勿扰按钮还是排在小恐龙前面挂载（手机限 1 只时也在）
  assert.ok(app.indexOf('<PetDnd />') < app.indexOf('<PetDino'))
  // 只有 1 只时社交自然停掉：密谋要求 pack 里 ≥ 3 只
  assert.match(dino, /if \(!me\.conspireUntil && pack\.length >= 3\)/)
  assert.doesNotMatch(app, /PET_COUNT_MOBILE/, 'App 不自己写死只数，走 petCountFor')
})
