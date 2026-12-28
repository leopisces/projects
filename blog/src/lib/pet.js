/** 宠物羊的走位纯函数（夹边界 / 选落点 / 朝目标挪一步），方便 node:test 直接测。 */

export function clampToBounds(x, y, bounds) {
  return {
    x: Math.min(bounds.right, Math.max(bounds.left, x)),
    y: Math.min(bounds.bottom, Math.max(bounds.top, y)),
  }
}

/**
 * 在活动区里挑一个落点；离当前位置太近（< minDistance）就重挑，最多试 6 次（总会落在区内）。
 */
export function pickWanderTarget(rand, bounds, from = null, minDistance = 140) {
  let best = null
  for (let i = 0; i < 6; i += 1) {
    const p = clampToBounds(
      bounds.left + rand() * (bounds.right - bounds.left),
      bounds.top + rand() * (bounds.bottom - bounds.top),
      bounds,
    )
    best = p
    if (!from) break
    if (Math.hypot(p.x - from.x, p.y - from.y) >= minDistance) break
  }
  return best
}

/**
 * 朝目标挪一步（speed 像素/秒，dt 秒）。
 * 到了 arrived: true；朝向按横向位移定（往右 1 / 往左 -1），横向没动就保持原朝向。
 */
export function stepToward(pos, target, speed, dt) {
  const dx = target.x - pos.x
  const dy = target.y - pos.y
  const dist = Math.hypot(dx, dy)
  const facing = Math.abs(dx) > 0.5 ? Math.sign(dx) : pos.facing
  if (dist <= 0.5 || dist <= speed * dt) return { x: target.x, y: target.y, facing, arrived: true }
  const k = (speed * dt) / dist
  return { x: pos.x + dx * k, y: pos.y + dy * k, facing, arrived: false }
}

/**
 * 活动区：整个可视窗口（顶边让开吸顶栏 84px，左右下各留一点余量）。
 * 小恐龙可以满屏溜达。
 */
export function viewportBounds(width, height, petW, petH) {
  return {
    left: 12,
    top: 84,
    right: Math.max(24, width - petW - 12),
    bottom: Math.max(120, height - petH - 14),
  }
}
