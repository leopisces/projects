/**
 * 粒子墨场（canvas）的纯函数部分：生成 / 推进 / 边界回绕。
 * 逻辑全在这里，方便 node:test 直接测；画布与事件在 components/FxLayer.vue。
 */

/** 炫彩色板六色（与 styles.css 的 --c-blue / --c-indigo / --c-violet / --c-plum / --c-rose / --c-ochre 一致，不带绿） */
export const FX_TONES = ['#002fa7', '#3a3fb0', '#5b3fbf', '#7a3f9a', '#b03a6a', '#7d6210']

export function randomTone(rand = Math.random, tones = FX_TONES) {
  const i = Math.min(tones.length - 1, Math.floor(rand() * tones.length))
  return tones[Math.max(0, i)]
}

/** 一颗环境粒子：慢慢飘，出界会回绕（没有 decay） */
export function makeAmbient(x, y, rand = Math.random, tones = FX_TONES) {
  const angle = rand() * Math.PI * 2
  const speed = 0.06 + rand() * 0.24
  return {
    x,
    y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    r: 1.2 + rand() * 2.6,
    tone: randomTone(rand, tones),
    life: 1,
  }
}

/** 点击爆开的一颗：向外飞、会衰减（life 1 → 0） */
export function makeBurstParticle(x, y, rand = Math.random, tones = FX_TONES) {
  const angle = rand() * Math.PI * 2
  const speed = 1.6 + rand() * 4.4
  return {
    x,
    y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    r: 1.6 + rand() * 3.2,
    tone: randomTone(rand, tones),
    life: 1,
    decay: 0.012 + rand() * 0.02,
  }
}

/** 一次点击炸开的粒子（默认 18 颗） */
export function spawnBurst(x, y, count = 18, rand = Math.random, tones = FX_TONES) {
  return Array.from({ length: count }, () => makeBurstParticle(x, y, rand, tones))
}

/**
 * 推进一帧（dt = 相对 60fps 的倍数）。
 * - 带 decay 的（点击炸开的）：扣 life，飞出去不管边界；
 * - 不带的（环境粒子）：出界回绕，保证屏幕里一直有墨点在漂。
 */
export function stepParticle(p, dt, width, height) {
  p.x += p.vx * dt
  p.y += p.vy * dt
  if (typeof p.decay === 'number') {
    p.life -= p.decay * dt
  } else {
    if (p.x < -10) p.x = width + 10
    else if (p.x > width + 10) p.x = -10
    if (p.y < -10) p.y = height + 10
    else if (p.y > height + 10) p.y = -10
  }
  return p
}

/** 指针把附近的墨点推开一点（返回推力后的坐标，不改原对象之外的副作用） */
export function repelParticle(p, pointer, radius = 120, strength = 0.9) {
  if (!pointer) return p
  const dx = p.x - pointer.x
  const dy = p.y - pointer.y
  const dist = Math.hypot(dx, dy)
  if (dist === 0 || dist > radius) return p
  const push = ((radius - dist) / radius) * strength
  p.x += (dx / dist) * push
  p.y += (dy / dist) * push
  return p
}
