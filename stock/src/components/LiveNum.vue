<script setup>
// 会「闪一下」的数字：值变化时按涨跌方向闪红/绿（reduced-motion 下自动不动画）
import { computed, onUnmounted, ref, watch } from 'vue'
import { fmtNumber, fmtMoney, fmtSignedMoney, fmtPct } from '../lib/format.js'

const props = defineProps({
  value: { type: [Number, String], default: null },
  digits: { type: Number, default: 2 },
  kind: { type: String, default: 'number' }, // number | money | signed | pct
  tone: { type: String, default: '' },
})

const flash = ref('')
let timer = null
watch(
  () => Number(props.value),
  (n, o) => {
    if (!Number.isFinite(n) || !Number.isFinite(o) || n === o) return
    flash.value = n > o ? 'up' : 'down'
    clearTimeout(timer)
    timer = setTimeout(() => {
      flash.value = ''
    }, 700)
  }
)
onUnmounted(() => clearTimeout(timer))

const text = computed(() => {
  switch (props.kind) {
    case 'money':
      return fmtMoney(props.value, props.digits)
    case 'signed':
      return fmtSignedMoney(props.value, props.digits)
    case 'pct':
      return fmtPct(props.value, props.digits)
    default:
      return fmtNumber(props.value, props.digits)
  }
})
</script>

<template>
  <span class="num" :class="[tone, flash ? 'flash-' + flash : '']">{{ text }}</span>
</template>
