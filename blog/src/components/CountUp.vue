<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { countAt } from '../lib/countup.js'

/**
 * 数字滚动：从当前值数到 value（刊头统计用）。
 * 减弱动效 / 没有 requestAnimationFrame 时直接显示最终值。
 */
const props = defineProps({
  value: { type: Number, default: 0 },
  /** 起跳前等多久（等首屏墨幕揭起再开始数） */
  delay: { type: Number, default: 0 },
  duration: { type: Number, default: 860 },
})

const shown = ref(0)
let raf = 0

function reduced() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function animate(from, to, delay = 0) {
  cancelAnimationFrame(raf)
  if (typeof requestAnimationFrame !== 'function' || reduced()) {
    shown.value = to
    return
  }
  const startAt = performance.now() + delay
  const tick = (now) => {
    const t = Math.min(1, Math.max(0, (now - startAt) / props.duration))
    shown.value = countAt(from, to, t)
    if (t < 1) raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
}

onMounted(() => {
  const to = props.value
  if (reduced() || typeof requestAnimationFrame !== 'function') {
    shown.value = to
    return
  }
  shown.value = 0
  animate(0, to, props.delay)
})

watch(
  () => props.value,
  (to) => animate(shown.value, to),
)

onBeforeUnmount(() => cancelAnimationFrame(raf))
</script>

<template>
  <span class="count-up">{{ shown }}</span>
</template>
