import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  centroid,
  distance,
  isHuddled,
  joinPack,
  leavePack,
  nearestMate,
  nextPetId,
  pack,
  packState,
  resetPack,
} from '../src/lib/pet-group.js'

/**
 * 三只小恐龙的社交守卫（lib/pet-group.js + PetDino.vue 里的接线）：
 * - 碰面（42px）打招呼：停下来面向对方、蹦一下、冒一句「嗨~」
 * - 三只凑一块儿（两两 ≤ 84px）→ 密谋 2.6s（「密谋中… / 嘘…」），散会各跑各的；全组 26s 冷却
 * - 平时挑落点 35% 概率往同伴那边凑；`pet:rally` 集合令
 */
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const dino = read('src/components/PetDino.vue')
const app = read('src/App.vue')

test('成员表：入群 / 离群 / id 递增 / centroid 平均位置', () => {
  resetPack()
  const a = joinPack({ id: nextPetId(), x: 0, y: 0, hidden: false })
  const b = joinPack({ id: nextPetId(), x: 100, y: 40, hidden: false })
  const c = joinPack({ id: nextPetId(), x: 20, y: 80, hidden: true })
  assert.equal(pack.length, 3)
  assert.deepEqual([a.id, b.id, c.id], ['pet-1', 'pet-2', 'pet-3'])
  assert.deepEqual(centroid(pack), { x: 40, y: 40 })
  leavePack(b)
  assert.equal(pack.length, 2)
  leavePack(b) // 重复离群不炸
  assert.equal(pack.length, 2)
  resetPack()
  assert.equal(pack.length, 0)
  assert.equal(packState.lastConspireAt, -Infinity)
  assert.equal(packState.rallyPoint, null)
  assert.equal(packState.rallyUntil, 0)
  assert.equal(nextPetId(), 'pet-1')
})

test('distance / nearestMate：找最近的、跳过自己和钻洞的', () => {
  resetPack()
  const me = joinPack({ id: nextPetId(), x: 0, y: 0, hidden: false })
  const far = joinPack({ id: nextPetId(), x: 300, y: 0, hidden: false })
  const near = joinPack({ id: nextPetId(), x: 30, y: 10, hidden: false })
  const hidden = joinPack({ id: nextPetId(), x: 5, y: 0, hidden: true })
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5)
  const found = nearestMate(me, pack)
  assert.equal(found.mate, near, '最近的活同伴（钻洞那只不算）')
  assert.equal(Math.round(found.dist), Math.round(Math.hypot(30, 10)))
  assert.equal(nearestMate(me, [me, far, hidden]).mate, far)
  assert.equal(nearestMate(me, [me, hidden]), null, '只剩钻洞的就没有同伴')
})

test('isHuddled：两两都要近（隐藏的不算），少于 minCount 不算', () => {
  const p1 = { x: 0, y: 0, hidden: false }
  const p2 = { x: 60, y: 0, hidden: false }
  const p3 = { x: 30, y: 50, hidden: false }
  const away = { x: 500, y: 500, hidden: false }
  assert.equal(isHuddled([p1, p2], 84, 2), true)
  assert.equal(isHuddled([p1, p2, p3], 84, 3), true, '三只两两 ≤ 84 → 凑一块儿了')
  assert.equal(isHuddled([p1, p2, away], 84, 3), false)
  assert.equal(isHuddled([p1, p2], 84, 3), false, '只有两只不算三只密谋')
  assert.equal(isHuddled([p1, p2, { x: 30, y: 10, hidden: true }], 84, 3), false, '钻洞的不算数')
  assert.equal(isHuddled([p1, { x: 85, y: 0, hidden: false }], 84, 2), false, '85 > 84 就差一点')
})

test('PetDino 接线：碰面打招呼 / 三只密谋 / 凑同伴 / 集合令 / 入群离群', () => {
  assert.match(dino, /import \{ centroid, isHuddled, joinPack, leavePack, nearestMate, nextPetId, pack, packState \} from '\.\.\/lib\/pet-group\.js'/)
  // 常量
  for (const [name, value] of [
    ['GREET_DIST', '42'],
    ['CONSPIRE_RADIUS', '84'],
    ['CONSPIRE_MS', '2600'],
    ['CONSPIRE_COOLDOWN', '26000'],
  ]) {
    assert.match(dino, new RegExp(`const ${name} = ${value}`), `缺常量 ${name}=${value}`)
  }
  assert.match(dino, /const GREET_LINES = \['嗨~', '嗷\?', '哟~', '你也在这儿~', '嗷呜~'\]/)
  assert.match(dino, /const CONSPIRE_LINES = \['密谋中…', '嘘…', '小声点～', '嗯嗯…'\]/)

  // 打招呼：停下来、面向同伴、蹦 + 说一句、进冷却
  assert.match(dino, /const near = nearestMate\(me, pack\)/)
  assert.match(dino, /if \(near && near\.dist < GREET_DIST\) \{/)
  assert.match(dino, /state\.facing = near\.mate\.x >= me\.x \? 1 : -1/)
  assert.match(dino, /state\.greetCooldown = 6 \+ Math\.random\(\) \* 5/)
  assert.match(dino, /say\(pick\(GREET_LINES\), 1000\)/)

  // 密谋：三只凑一块儿 → 全员 conspireUntil；期间站住嘟囔；到点散会跑开；全组冷却
  assert.match(dino, /isHuddled\(pack, CONSPIRE_RADIUS, 3\)/)
  assert.match(dino, /packState\.lastConspireAt = now/)
  assert.match(dino, /for \(const m of pack\) m\.conspireUntil = now \+ CONSPIRE_MS/)
  assert.match(dino, /if \(now < me\.conspireUntil\)/)
  assert.match(dino, /say\(pick\(CONSPIRE_LINES\), 1300\)/)
  assert.match(dino, /const center = centroid\(pack\) \|\| \{ x: me\.x, y: me\.y \}/)
  assert.match(dino, /state\.target = dashTarget\(center\.x >= me\.x \? -1 : 1\)/)
  assert.match(dino, /now - packState\.lastConspireAt > CONSPIRE_COOLDOWN/)

  // 平时挑落点：35% 概率往同伴那边凑
  assert.match(dino, /const mates = pack\.filter\(\(m\) => m !== me && !m\.hidden\)/)
  assert.match(dino, /else if \(pack\.filter\(\(m\) => m !== me && !m\.hidden\)\.length > 0 && Math\.random\(\) < 0\.35\)/)
  assert.match(dino, /state\.target = clampToBounds\(/)

  // 集合令 pet:rally：同一个集合点 + 按 id 错开 26px，命令后 9s 内都往那儿聚（打招呼后还会回来）
  assert.match(dino, /function rallySpot\(\)/)
  assert.match(dino, /packState\.rallyPoint = centroid\(pack\)/)
  assert.match(dino, /packState\.rallyUntil = nowMs \+ 9000/)
  assert.match(dino, /point\.x - DINO_W \/ 2 \+ \(idx - 2\) \* 26/)
  assert.match(dino, /const rally = now < packState\.rallyUntil \? rallySpot\(\) : null/)
  assert.match(dino, /function onRally\(\)/)
  assert.match(dino, /window\.addEventListener\('pet:rally', onRally\)/)
  assert.match(dino, /window\.removeEventListener\('pet:rally', onRally\)/)
  assert.match(dino, /joinPack\(me\)/)
  assert.match(dino, /leavePack\(me\)/)
  assert.match(dino, /const me = \{ id: nextPetId\(\), x: 0, y: 0, hidden: false, conspireUntil: 0 \}/)
  // 三只都在 App 的名册里挂着（v-for 每只一个独立实例，各自入群；手机访问只放 1 只）
  assert.match(app, /const PET_DINOS = \[[\s\S]*?\{ key: 'ink'[\s\S]*?\{ key: 'blue'[\s\S]*?\{ key: 'ochre'[\s\S]*?\]/)
  assert.match(app, /<PetDino\s+v-for="pet in visiblePets"/)
  assert.equal((app.match(/<PetDino\b/g) || []).length, 1)
})
