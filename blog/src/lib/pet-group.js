/**
 * 小恐龙们的「群聊」：同页面所有 PetDino 共用一份成员表（位置 + 状态），
 * 用来看谁在附近 —— 碰面打招呼、三只凑一块儿还会「密谋」一下。
 * 纯数据 + 纯函数，node:test 直接测。
 */

export const pack = []
export const packState = { lastConspireAt: -Infinity, rallyPoint: null, rallyAt: 0, rallyUntil: 0 }

let seq = 0

export function nextPetId() {
  seq += 1
  return `pet-${seq}`
}

export function joinPack(member) {
  pack.push(member)
  return member
}

export function leavePack(member) {
  const i = pack.indexOf(member)
  if (i >= 0) pack.splice(i, 1)
}

/** 测试用：清空成员表与冷却 */
export function resetPack() {
  pack.length = 0
  packState.lastConspireAt = -Infinity
  packState.rallyPoint = null
  packState.rallyAt = 0
  packState.rallyUntil = 0
  seq = 0
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** 离自己最近、且没钻在洞里的同伴 → { mate, dist } 或 null */
export function nearestMate(self, list = pack) {
  let best = null
  for (const other of list) {
    if (other === self || other.hidden) continue
    const d = distance(self, other)
    if (!best || d < best.dist) best = { mate: other, dist: d }
  }
  return best
}

/** 大家是不是凑一块儿了：两两距离的最大值 ≤ radius（至少 minCount 只） */
export function isHuddled(list, radius, minCount = 2) {
  const visible = list.filter((m) => !m.hidden)
  if (visible.length < minCount) return false
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      if (distance(visible[i], visible[j]) > radius) return false
    }
  }
  return true
}

/** 大家的平均位置（给「集合 / 密谋」当集合点） */
export function centroid(list = pack) {
  if (list.length === 0) return null
  let x = 0
  let y = 0
  for (const m of list) {
    x += m.x
    y += m.y
  }
  return { x: x / list.length, y: y / list.length }
}
