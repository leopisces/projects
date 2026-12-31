<script setup>
import { computed } from 'vue'
import { fmtNumber, fmtPct, fmtBigMoney, pnlTone } from '../lib/format.js'
import { analyzeFundamentals } from '../lib/screen.js'
import { forecastTrend, judgeBuyValue } from '../lib/forecast.js'
import { state } from '../store.js'

const props = defineProps({
  row: { type: Object, required: true },
  rank: { type: Number, default: 0 },
  predicted: { type: Boolean, default: false },
  showScore: { type: Boolean, default: true },
  showPredict: { type: Boolean, default: true },
  mode: { type: String, default: 'a' }, // 'a' = A 股（因子评分）；'etf' = ETF（无财报，按时机 + 成交额）
})
const emit = defineEmits(['select', 'predict'])

const score = computed(() => props.row.score || null)
const plan = computed(() => props.row.tech?.plan || null)
const pe = computed(() => props.row.peTTM ?? props.row.pe)
const f2 = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(2))
const buyZoneText = computed(() => (plan.value?.buyZone ? `${f2(plan.value.buyZone[0])}–${f2(plan.value.buyZone[1])}` : ''))
const targetsText = computed(() => (plan.value?.targets?.length ? plan.value.targets.map(f2).join(' / ') : ''))
const strengths = computed(() => score.value?.strengths || [])
const risks = computed(() => score.value?.risks || [])
// 逐支基本面分析：每只票逐个参数对照标准 → 评级 A/B/C/D（悬停看总结）
const fund = computed(() => (props.mode === 'etf' ? null : analyzeFundamentals(props.row)))
const fundLabel = { A: 'A · 全达标', B: 'B · 1 项警示', C: 'C · 2 项警示', D: 'D · 多项警示' }
// 未来走势判断 + 购买价值（按可支配额度、按反馈进化中的策略）
const forecast = computed(() => forecastTrend({ row: props.row, tech: props.row.tech, calibration: state.strategy?.calibration }))
const buyValue = computed(() => judgeBuyValue({ forecast: forecast.value, plan: plan.value, price: props.row.price }))
const signedPct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2)) // 不带 %：模板里自己写
const valueTone = (v) => (v === 'worth' ? 'bull' : v === 'avoid' ? 'bear' : 'flat')
</script>

<template>
  <li class="stock-row">
    <div class="row-top" role="button" tabindex="0" @click="emit('select', row)" @keydown.enter="emit('select', row)">
      <span class="rank num">{{ rank || '·' }}</span>
      <span class="cell-name">
        <strong>{{ row.name }}</strong>
        <small class="num">{{ row.code }}<template v-if="row.industry"> · {{ row.industry }}</template><template v-else-if="mode === 'etf'"> · ETF</template></small>
      </span>
      <span class="cell-price">
        <b class="num">{{ fmtNumber(row.price, 2) }}</b>
        <small class="num" :class="pnlTone(row.changePct)">{{ fmtPct(row.changePct) }}</small>
      </span>
      <span class="cell-score" v-if="showScore && mode !== 'etf'">
        <template v-if="score">
          <b class="num">{{ score.total.toFixed(1) }}</b>
          <span class="bar" aria-hidden="true"><i :style="{ width: Math.max(0, Math.min(100, score.total)) + '%' }" /></span>
        </template>
        <span v-else class="num muted">—</span>
      </span>
      <span class="cell-facts num" v-if="mode === 'etf'">
        <span>成交额 <b>{{ fmtBigMoney(row.amount) }}</b></span>
        <span>60日 <b :class="pnlTone(row.chg60)">{{ row.chg60 == null ? '—' : fmtPct(row.chg60) }}</b></span>
        <span>时机 <b>{{ row.tech?.plan?.label || '—' }}</b></span>
      </span>
      <span class="cell-facts num" v-else>
        <span class="fund-badge" :class="'f-' + fund.grade" :title="fund.summary">基本面 <b>{{ fund.grade }}</b><!-- {{ fundLabel[fund.grade] || '数据不足' }} --></span>
        <span>ROE <b>{{ row.roe == null ? '—' : fmtNumber(row.roe, 1) + '%' }}</b></span>
        <span>PE <b>{{ pe == null ? '—' : fmtNumber(pe, 1) }}</b></span>
        <span>股息 <b>{{ row.divYield == null ? '—' : fmtNumber(row.divYield, 2) + '%' }}</b></span>
        <span>市值 <b>{{ fmtBigMoney(row.marketCap) }}</b></span>
      </span>
    </div>
    <div class="row-bottom">
      <div class="row-meta">
        <div class="row-tags">
          <span v-for="t in strengths" :key="'s-' + t.key" class="tag up">{{ t.label }}</span>
          <span v-for="t in risks" :key="'r-' + t.key" class="tag warn">{{ t.label }}</span>
        </div>
        <div class="row-plan" v-if="plan">
          <span class="plan-chip" :class="plan.tone">{{ plan.label }}</span>
          <span class="plan-item" v-if="buyZoneText">买入区 <b class="num">{{ buyZoneText }}</b></span>
          <span class="plan-item" v-if="plan.stopLoss != null">止损 <b class="num">{{ f2(plan.stopLoss) }}</b></span>
          <span class="plan-item" v-if="targetsText">目标 <b class="num">{{ targetsText }}</b></span>
          <span class="plan-item" v-if="forecast.ok">走势 <b class="num">{{ forecast.horizonDays }}日{{ forecast.directionLabel }} {{ signedPct(forecast.expectedReturnPct) }}%（上涨概率 {{ forecast.upProb }}%）</b></span>
          <span class="plan-item" v-if="buyValue.ok">购买价值 <b class="chip" :class="valueTone(buyValue.verdict)">{{ buyValue.verdictLabel }}</b><span class="num muted"> 期望 {{ signedPct(buyValue.evPct) }}%</span></span>
        </div>
      </div>
      <button v-if="showPredict" class="btn btn-ghost btn-sm" :class="{ done: predicted }" @click="emit('predict', row)">
        {{ predicted ? '今日已记录' : '记入预测' }}
      </button>
    </div>
  </li>
</template>
