<script setup>
import { computed } from 'vue'
import { buildChart } from '../lib/chart.js'

const props = defineProps({
  bars: { type: Array, default: () => [] },
})

const chart = computed(() => buildChart(props.bars, { width: 720, height: 250 }))
</script>

<template>
  <div class="kline" v-if="chart.ok">
    <svg :viewBox="`0 0 ${chart.width} ${chart.height}`" class="kline-svg" role="img" aria-label="日 K 线图（含 MA20 / MA60 与成交量）">
      <g class="k-grid">
        <template v-for="g in chart.grid" :key="g.y">
          <line x1="0" :x2="chart.width - 54" :y1="g.y" :y2="g.y" />
          <text :x="chart.width - 48" :y="g.y + 3.5">{{ g.label }}</text>
        </template>
        <line x1="0" :x2="chart.width - 54" :y1="chart.volTop" :y2="chart.volTop" />
      </g>
      <g class="k-vol">
        <rect v-for="v in chart.volBars" :key="v.i" :x="v.x" :y="v.y" :width="v.w" :height="v.h" :class="v.up ? 'up' : 'down'" />
      </g>
      <g class="k-candles">
        <template v-for="c in chart.candles" :key="c.i">
          <line :x1="c.cx" :x2="c.cx" :y1="c.wickTop" :y2="c.wickBottom" :class="c.up ? 'up' : 'down'" />
          <rect :x="c.x" :y="c.bodyTop" :width="c.w" :height="c.bodyH" :class="c.up ? 'up' : 'down'" />
        </template>
      </g>
      <path class="k-ma20" :d="chart.ma20Path" />
      <path class="k-ma60" :d="chart.ma60Path" />
      <g class="k-x">
        <text v-for="l in chart.xLabels" :key="l.i" :x="l.x" :y="chart.height - 2" :text-anchor="l.anchor">{{ l.text }}</text>
      </g>
    </svg>
    <div class="k-legend">
      <span><i class="sw up" />阳线</span>
      <span><i class="sw down" />阴线</span>
      <span><i class="ln ma20" />MA20</span>
      <span><i class="ln ma60" />MA60</span>
      <span class="muted num">{{ chart.firstDate }} ~ {{ chart.lastDate }} · {{ chart.n }} 根</span>
    </div>
  </div>
  <p class="muted" v-else>K 线数据不足，画不出图。</p>
</template>
