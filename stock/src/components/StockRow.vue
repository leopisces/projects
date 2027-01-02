<script setup>
import Icon from './Icon.vue'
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
  watched: { type: Boolean, default: false },
  mode: { type: String, default: 'a' }, // 'a' = A 股（因子评分）；'etf' = ETF（无财报，按时机 + 成交额）
})
const emit = defineEmits(['select', 'predict', 'watch'])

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
// 因子指纹：5 根小柱（质量 / 成长 / 估值 / 分红 / 趋势，来自 score.parts）
const FINGER = [
  { key: 'quality', label: '质量' },
  { key: 'growth', label: '成长' },
  { key: 'value', label: '估值' },
  { key: 'dividend', label: '分红' },
  { key: 'trend', label: '趋势' },
]
</script>

<template>
  <li class="sp-row" :class="'st-' + (row.tech?.plan?.tone || 'flat')">
    <span class="sp-rank num">{{ rank || '' }}</span>
    <div class="sp-body" role="button" tabindex="0" @click="emit('select', row)" @keydown.enter="emit('select', row)">
      <div class="sp-titles">
        <b class="sp-name">{{ row.name }}</b>
        <span class="sp-code num">{{ row.code }}</span>
        <span class="sp-ind">{{ row.industry || (mode === 'etf' ? 'ETF' : '') }}</span>
        <span class="sp-timing" v-if="plan" :class="plan.tone">{{ plan.label }}</span>
      </div>
      <div class="sp-data num">
        <template v-if="mode !== 'etf'">
          <span><i>ROE</i><b>{{ row.roe == null ? '—' : fmtNumber(row.roe, 1) + '%' }}</b></span>
          <span><i>PE</i><b>{{ pe == null ? '—' : fmtNumber(pe, 1) }}</b></span>
          <span><i>息</i><b>{{ row.divYield == null ? '—' : fmtNumber(row.divYield, 2) + '%' }}</b></span>
          <span><i>市值</i><b>{{ fmtBigMoney(row.marketCap) }}</b></span>
        </template>
        <template v-else>
          <span><i>成交额</i><b>{{ fmtBigMoney(row.amount) }}</b></span>
          <span><i>60日</i><b :class="pnlTone(row.chg60)">{{ row.chg60 == null ? '—' : fmtPct(row.chg60) }}</b></span>
        </template>
        <span v-if="plan?.stopLoss != null"><i>止</i><b class="down">{{ f2(plan.stopLoss) }}</b></span>
        <span v-if="plan?.targets?.[0]"><i>目</i><b class="up">{{ f2(plan.targets[0]) }}</b></span>
      </div>
      <div class="sp-marks">
        <span class="sp-fingers" v-if="score?.parts" aria-hidden="true">
          <i
            v-for="f in FINGER"
            :key="f.key"
            :style="{ height: Math.max(3, Math.round(((Number(score.parts[f.key]) || 0) / 100) * 14)) + 'px' }"
            :title="f.label + ' ' + Math.round(Number(score.parts[f.key]) || 0)"
          ></i>
        </span>
        <span class="sp-prob num" v-if="forecast.ok" :title="`未来 ${forecast.horizonDays} 日上涨概率 ${forecast.upProb}%（预期 ${signedPct(forecast.expectedReturnPct)}%）`">▲ {{ forecast.upProb }}%</span>
        <span class="sp-verdict" :class="valueTone(buyValue.verdict)" v-if="buyValue.ok" :title="buyValue.reason">{{ buyValue.verdictLabel }}</span>
      </div>
    </div>
    <div class="sp-quote">
      <b class="sp-price num">{{ fmtNumber(row.price, 2) }}</b>
      <span class="sp-chg num" :class="pnlTone(row.changePct)">{{ fmtPct(row.changePct) }}</span>
    </div>
    <!-- 评分列：没有评分（ETF）也占位，保证每行 5 列严格对齐 -->
    <div class="sp-score num">
      <template v-if="score">
        <b>{{ score.total.toFixed(1) }}</b>
        <span class="sp-scorebar" aria-hidden="true"><i :style="{ transform: 'scaleX(' + Math.max(0, Math.min(100, score.total)) / 100 + ')' }"></i></span>
      </template>
    </div>
    <div class="sp-actions">
      <button
        class="sp-watch"
        :class="{ on: watched }"
        type="button"
        :aria-pressed="watched"
        :title="watched ? '已在自选，点一下移出' : '加入自选（在「06 自选」里看）'"
        :aria-label="watched ? `移出自选：${row.name || row.code}` : `加入自选：${row.name || row.code}`"
        @click.stop="emit('watch', row)"
      ><Icon name="watch" :size="15" /></button>
      <button
        v-if="showPredict"
        class="sp-btn"
        :class="{ done: predicted }"
        type="button"
        :title="predicted ? '已记入预测' : '记入预测'"
        :aria-label="predicted ? '已记入预测' : '记入预测'"
        :aria-pressed="predicted"
        @click.stop="emit('predict', row)"
      ><Icon :name="predicted ? 'predicted' : 'predict'" :size="15" /></button>
      <span v-else class="sp-btn-holder" aria-hidden="true"></span>
    </div>
  </li>
</template>
