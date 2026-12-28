<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { FX_TONES, makeAmbient, repelParticle, spawnBurst, stepParticle } from '../lib/particles.js'

/**
 * 全站「炫酷层」：粒子墨场（canvas，含点击爆粒子 + 冲击波）。
 * - 不开 / 减弱动效：整个组件什么都不做（canvas 空着）。
 * - 全部用原生事件 + rAF，不依赖任何动画库；逐帧只改 canvas，不碰 DOM 样式。
 * - 不做 3D 倾斜 / 跟随光标：文字一转就发虚（用户说模糊难看），所以只做平面动效。
 */
const canvasRef = ref(null)

let ctx = null
let raf = 0
let particles = []
let rings = []
let width = 0
let height = 0
let dpr = 1
let last = 0
let active = false

const pointer = { x: -999, y: -999, inside: false }

function reduced() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function resize() {
  const canvas = canvasRef.value
  if (!canvas) return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  width = window.innerWidth
  height = window.innerHeight
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function seed() {
  const count = Math.max(30, Math.min(88, Math.round((width * height) / 18000)))
  particles = Array.from({ length: count }, () => makeAmbient(Math.random() * width, Math.random() * height))
}

function onResize() {
  resize()
  if (particles.length === 0) seed()
}

function onMove(event) {
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.inside = true
}

function onDown(event) {
  if (event.pointerType === 'touch') return
  particles.push(...spawnBurst(event.clientX, event.clientY, 18))
  rings.push({
    x: event.clientX,
    y: event.clientY,
    r: 8,
    speed: 3.6,
    alpha: 0.8,
    tone: FX_TONES[Math.floor(Math.random() * FX_TONES.length)],
  })
}

function onLeave() {
  pointer.inside = false
}

function frame(now) {
  raf = requestAnimationFrame(frame)
  const dt = Math.min(3, Math.max(0.2, (now - last) / 16.67))
  last = now
  if (!ctx) return

  ctx.clearRect(0, 0, width, height)

  for (const p of particles) {
    if (typeof p.decay === 'number') stepParticle(p, dt, width, height)
    else {
      repelParticle(p, pointer.inside ? pointer : null, 130, 0.9)
      stepParticle(p, dt, width, height)
    }
  }
  particles = particles.filter((p) => typeof p.decay !== 'number' || p.life > 0)

  // 墨点之间的细线（只连环境粒子，近的才连；压得淡一点，别抢正文）
  const ambient = particles.filter((p) => typeof p.decay !== 'number')
  ctx.lineWidth = 1
  for (let i = 0; i < ambient.length; i += 1) {
    const a = ambient[i]
    for (let j = i + 1; j < ambient.length; j += 1) {
      const b = ambient[j]
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      if (d > 116) continue
      ctx.globalAlpha = (1 - d / 116) * 0.11
      ctx.strokeStyle = a.tone
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
  }

  // 墨点
  for (const p of particles) {
    const burst = typeof p.decay === 'number'
    ctx.globalAlpha = burst ? Math.max(0, p.life) * 0.9 : pointer.inside ? 0.46 : 0.38
    ctx.fillStyle = p.tone
    ctx.beginPath()
    ctx.arc(p.x, p.y, burst ? p.r * (0.4 + p.life * 0.6) : p.r, 0, Math.PI * 2)
    ctx.fill()
  }

  // 点击冲击波
  for (const ring of rings) {
    ring.r += ring.speed * dt
    ring.alpha -= 0.035 * dt
  }
  rings = rings.filter((ring) => ring.alpha > 0)
  ctx.lineWidth = 2
  for (const ring of rings) {
    ctx.globalAlpha = Math.max(0, ring.alpha)
    ctx.strokeStyle = ring.tone
    ctx.beginPath()
    ctx.arc(ring.x, ring.y, ring.r, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

onMounted(() => {
  if (reduced() || typeof requestAnimationFrame !== 'function') return
  const canvas = canvasRef.value
  ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
  if (!ctx) return
  active = true
  resize()
  seed()
  window.addEventListener('resize', onResize)
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('pointerdown', onDown, { passive: true })
  document.addEventListener('pointerleave', onLeave)
  last = performance.now()
  raf = requestAnimationFrame(frame)
})

onBeforeUnmount(() => {
  if (!active) return
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerdown', onDown)
  document.removeEventListener('pointerleave', onLeave)
})
</script>

<template>
  <div class="fx-layer" aria-hidden="true">
    <canvas ref="canvasRef" class="fx-canvas" />
  </div>
</template>
