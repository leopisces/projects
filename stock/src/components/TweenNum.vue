<script setup>
/**
 * 数字递增（Ease Out）：
 *  · 挂载时从 0 平滑递增到目标值（easeOutCubic，默认 900ms）
 *  · 之后数值变化再用 420ms 追过去（不用重新挂载，不闪）
 *  · `prefers-reduced-motion: reduce` 时直接显示目标值
 *  · 用 rAF 时间戳算进度，不依赖定时器次数 → 掉帧也不会漂
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { fmtNumber, fmtPct, fmtSignedMoney } from '../lib/format.js'

const props = defineProps({
  value: { type: Number, default: 0 },
  digits: { type: Number, default: 0 },
  kind: { type: String, default: 'number' }, // number | pct | signed
  duration: { type: Number, default: 900 },
  delay: { type: Number, default: 0 },
  prefix: { type: String, default: '' },
  suffix: { type: String, default: '' },
})

const shown = ref(0)
let raf = 0
let timer = 0

const reduceMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

function easeOut(t) {
  return 1 - Math.pow(1 - t, 3)
}

function run(to, ms, delay = 0) {
  cancelAnimationFrame(raf)
  clearTimeout(timer)
  const target = Number(to)
  if (!Number.isFinite(target)) {
    shown.value = 0
    return
  }
  if (reduceMotion() || ms <= 0) {
    shown.value = target
    return
  }
  const from = shown.value
  const start = () => {
    const t0 = performance.now()
    const step = (now) => {
      const p = Math.min(1, (now - t0) / ms)
      shown.value = from + (target - from) * easeOut(p)
      if (p < 1) raf = requestAnimationFrame(step)
      else shown.value = target
    }
    raf = requestAnimationFrame(step)
  }
  if (delay > 0) timer = setTimeout(start, delay)
  else start()
}

onMounted(() => run(props.value, props.duration, props.delay))
watch(
  () => props.value,
  (v) => run(v, 420, 0)
)
onUnmounted(() => {
  cancelAnimationFrame(raf)
  clearTimeout(timer)
})

const text = computed(() => {
  if (props.kind === 'pct') return fmtPct(shown.value, props.digits)
  if (props.kind === 'signed') return fmtSignedMoney(shown.value, props.digits)
  return fmtNumber(shown.value, props.digits)
})
</script>

<template>
  <span class="num">{{ prefix }}{{ text }}{{ suffix }}</span>
</template>
