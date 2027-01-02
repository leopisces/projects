<script setup>
import { computed } from 'vue'
import { fmtPct, fmtDateShort, pnlTone, roundTo } from '../lib/format.js'

const props = defineProps({
  points: { type: Array, default: () => [] }, // [{ date, retPct, active }]
})

const chart = computed(() => {
  const pts = (props.points || []).filter((p) => Number.isFinite(Number(p.retPct)))
  if (pts.length < 2) return { ok: false }
  const width = 720
  const height = 150
  const padL = 6
  const padR = 54
  const padT = 10
  const padB = 18
  const vals = pts.map((p) => Number(p.retPct))
  const min = Math.min(0, ...vals)
  const max = Math.max(0, ...vals)
  const span = max - min || 1
  const x = (i) => padL + (i / (pts.length - 1)) * (width - padL - padR)
  const y = (v) => padT + ((max - v) / span) * (height - padT - padB)
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(Number(p.retPct)).toFixed(1)}`).join('')
  const zeroY = roundTo(y(0), 1)
  const area = `${path}L${x(pts.length - 1).toFixed(1)} ${y(min).toFixed(1)}L${x(0).toFixed(1)} ${y(min).toFixed(1)}Z`
  const last = pts[pts.length - 1]
  return {
    ok: true,
    width,
    height,
    path,
    area,
    zeroY,
    minLabel: fmtPct(min),
    maxLabel: fmtPct(max),
    maxY: roundTo(y(max), 1),
    minY: roundTo(y(min), 1),
    xLabels: [
      { x: padL, text: fmtDateShort(pts[0].date), anchor: 'start' },
      { x: roundTo(x((pts.length - 1) / 2), 1), text: fmtDateShort(pts[Math.floor((pts.length - 1) / 2)].date), anchor: 'middle' },
      { x: roundTo(x(pts.length - 1), 1), text: fmtDateShort(last.date), anchor: 'end' },
    ],
    last,
    tone: pnlTone(last.retPct),
  }
})
</script>

<template>
  <div class="curve" v-if="chart.ok">
    <svg :viewBox="`0 0 ${chart.width} ${chart.height}`" class="curve-svg" role="img" aria-label="预测等权净值曲线">
      <line class="c-zero" x1="0" :x2="chart.width - 50" :y1="chart.zeroY" :y2="chart.zeroY" />
      <path class="c-area" :d="chart.area" :class="chart.tone" pathLength="1" />
      <path class="c-line c-draw" :d="chart.path" :class="chart.tone" pathLength="1" />
      <text class="c-y" :x="chart.width - 46" :y="chart.maxY + 4">{{ chart.maxLabel }}</text>
      <text class="c-y" :x="chart.width - 46" :y="chart.zeroY + 4">0.00%</text>
      <text class="c-y" :x="chart.width - 46" :y="chart.minY + 4">{{ chart.minLabel }}</text>
      <text class="c-x" v-for="l in chart.xLabels" :key="l.text + l.anchor" :x="l.x" :y="chart.height - 2" :text-anchor="l.anchor">{{ l.text }}</text>
    </svg>
  </div>
  <p class="muted" v-else>还画不出曲线：至少要有两条有后续走势的预测记录。</p>
</template>
