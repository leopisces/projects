<script setup>
import { computed, reactive, watch } from 'vue'
import KlineChart from './KlineChart.vue'
import { state, detailState, ui, closeDetail, toggleWatch, inWatchlist, recordFromDetail, hasPredictionToday, showToast, addPaperTrade, paperSummary } from '../store.js'
import { FACTORS, REFERENCES, analyzeFundamentals } from '../lib/screen.js'
import { buildTradePlan } from '../lib/plan.js'
import { simulateTrade, maxQty, validateQty, estimateFee } from '../lib/paper.js'
import { canAffordBuy, lotCost } from '../lib/sim.js'
import { forecastTrend, judgeBuyValue } from '../lib/forecast.js'
import { fmtNumber, fmtPct, fmtBigMoney, fmtSignedMoney, pnlTone, round2 } from '../lib/format.js'
import { codeOf } from '../lib/codes.js'

const d = computed(() => detailState.data)
const loading = computed(() => detailState.loading && !d.value)
const symbol = computed(() => ui.symbol || detailState.symbol)
const quote = computed(() => d.value?.quote || null)
const row = computed(() => d.value?.row || null)
const tech = computed(() => d.value?.tech || null)
const score = computed(() => d.value?.score || null)
const bars = computed(() => d.value?.kline || [])
const announcements = computed(() => d.value?.announcements || [])
const inWatch = computed(() => inWatchlist(symbol.value))
// 逐支基本面分析：把这只票的参数逐项对照标准（达标 / 警示 / 无数据）+ 评级
const fundAnalysis = computed(() => (d.value && !d.value.nonStock ? analyzeFundamentals(d.value.row || d.value) : null))
const FUND_VERDICT = { good: '达标', warn: '警示', na: '无数据' }
const predictedToday = computed(() => hasPredictionToday(symbol.value))

const listYear = computed(() => {
  const ld = quote.value?.listDate ?? row.value?.listDate
  return /^\d{8}$/.test(String(ld || '')) ? Number(String(ld).slice(0, 4)) : null
})

const price = computed(() => quote.value?.price ?? row.value?.price ?? null)
const change = computed(() => quote.value?.change ?? null)
const changePct = computed(() => quote.value?.changePct ?? row.value?.changePct ?? null)
const pe = computed(() => row.value?.peTTM ?? quote.value?.pe ?? null)

const fundCells = computed(() => {
  const r = row.value || {}
  const q = quote.value || {}
  const pick = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? '—' : fmtNumber(v, d) + '%')
  return [
    { label: 'ROE(加权)', value: pick(r.roe ?? q.roe) },
    { label: '毛利率', value: pick(r.grossMargin ?? q.grossMargin) },
    { label: '净利率', value: pick(q.netMargin) },
    { label: '资产负债率', value: pick(q.debtRatio) },
    { label: '营收同比', value: pick(r.revenueGrowth ?? q.revenueGrowth) },
    { label: '净利同比', value: pick(r.profitGrowth ?? q.profitGrowth) },
    { label: '每股收益', value: r.eps == null ? '—' : fmtNumber(r.eps, 2) },
    { label: '每股经营现金流', value: r.ocfPerShare == null ? '—' : fmtNumber(r.ocfPerShare, 2) },
    { label: '每股净资产', value: r.bps == null ? '—' : fmtNumber(r.bps, 2) },
    { label: '股息率(最近年报)', value: r.divYield == null ? '—' : fmtNumber(r.divYield, 2) + '%' },
    { label: '总市值', value: fmtBigMoney(r.marketCap ?? q.marketCap) },
    { label: '上市年份', value: listYear.value ?? '—' },
  ]
})

const levelLabel = { buy: '偏多', sell: '偏空', warn: '注意', info: '中性' }

// ---- 交易计划（买卖点参考）：优先用后端算好的 tech.plan，没有就本地算 ----
const plan = computed(() => {
  const t = tech.value
  if (!t || !t.ok) return null
  return t.plan || buildTradePlan(t)
})

// ---- 未来走势判断 + 购买价值（先判断未来走势 → 再决定值不值得买；偏差进复盘校准）----
const forecast = computed(() =>
  forecastTrend({ row: { ...(row.value || {}), score: score.value, price: price.value }, tech: tech.value, calibration: state.strategy?.calibration })
)
const buyValue = computed(() => judgeBuyValue({ forecast: forecast.value, plan: plan.value, price: price.value }))
const signedPct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2)) // 不带 %：模板里自己写
const valueTone = (v) => (v === 'worth' ? 'bull' : v === 'avoid' ? 'bear' : 'flat')

// ---- 模拟测算器（1 万元能买多少、止损/目标各亏赚多少）----
const calc = reactive({ price: 0, qty: 0, capital: 10000 })

function resetCalc() {
  const t = plan.value
  const p = t?.buyZone ? round2((t.buyZone[0] + t.buyZone[1]) / 2) : round2(Number(price.value) || 0)
  const cash = Number(paperSummary.value.cash) || 0
  const budget = cash > 0 ? Math.min(10000, Math.floor(cash)) : 10000
  calc.price = p > 0 ? p : 0
  calc.capital = budget > 0 ? budget : 10000
  calc.qty = p > 0 ? maxQty({ capital: calc.capital, price: p }) : 0
}

watch(
  () => d.value?.symbol,
  () => {
    if (d.value) resetCalc()
  },
  { immediate: true }
)

function qtyFromCapital() {
  const cap = Number(calc.capital)
  const p = Number(calc.price)
  calc.qty = cap > 0 && p > 0 ? maxQty({ capital: cap, price: p }) : 0
}

const calcErrors = computed(() => validateQty({ side: 'buy', qty: Number(calc.qty), held: 0 }))
const sim = computed(() =>
  simulateTrade({
    price: Number(calc.price),
    qty: Number(calc.qty),
    currentPrice: price.value,
    targetPrice: plan.value?.targets?.[0],
    stopPrice: plan.value?.stopLoss,
  })
)
const calcFeePreview = computed(() => estimateFee({ side: 'buy', price: Number(calc.price) || 0, qty: Number(calc.qty) || 0 }).total)
/** 模拟账户可用资金（总资金 − 已投入 + 已回款）；买入不能超过它 */
const availableCash = computed(() => Number(paperSummary.value.cash) || 0)
const afford = computed(() =>
  canAffordBuy({ cash: availableCash.value, price: Number(calc.price) || 0, qty: Number(calc.qty) || 0 })
)
const canSimBuy = computed(() => !calcErrors.value.length && afford.value.ok)
/** 1 手（100 股 + 费用）要多少钱 —— 连 1 手都买不起时说明用 */
const lotNeed = computed(() => lotCost(Number(calc.price) || 0))
/** 数量不合法提示（买不起 1 手时改由「可用资金」框说明，不重复报「至少 100 股」） */
const qtyErrorText = computed(() => {
  if (!calcErrors.value.length) return ''
  if (Number(calc.qty) === 0 && !afford.value.ok) return ''
  return '数量要是 100 股的整数倍（至少 100 股）'
})

function simBuy() {
  if (calcErrors.value.length) {
    showToast(calcErrors.value[0], 'warn')
    return
  }
  if (!afford.value.ok) {
    showToast(`可用资金不足：本单需 ${afford.value.cost} 元，当前可用 ${afford.value.cash} 元（总资金已投入部分不能重复用）`, 'warn')
    return
  }
  const res = addPaperTrade({ symbol: symbol.value, name: d.value?.name, side: 'buy', price: Number(calc.price), qty: Number(calc.qty), note: '个股页模拟测算' })
  if (!res.ok) showToast(res.errors?.[0] || '模拟买入失败', 'warn')
}

function onPredict() {
  if (predictedToday.value) {
    showToast('这只股票今天已经记录过预测了', 'warn')
    return
  }
  if (!d.value) return
  recordFromDetail(d.value)
}
</script>

<template>
  <div class="detail-overlay" role="dialog" aria-modal="true" :aria-label="(d?.name || symbol) + ' 个股详情'">
    <header class="detail-bar">
      <button class="icon-btn" aria-label="返回" @click="closeDetail()">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <div class="detail-title">
        <h2>{{ d?.name || '加载中…' }} <span class="num code">{{ codeOf(symbol) }}</span></h2>
        <p class="muted">
          {{ row?.industry || d?.kind || '—' }}<template v-if="listYear"> · {{ listYear }} 年上市</template>
          <template v-if="d?.nonStock"> · 非 A 股（{{ d?.kind || '基金/现货' }}）</template> · 策略 v{{ state.strategy.version }}
          <template v-if="d?.quote?.source"> · 备用行情源：{{ d.quote.source }}</template>
        </p>
      </div>
      <div class="detail-actions">
        <button class="btn btn-ghost btn-sm" @click="toggleWatch(symbol)">{{ inWatch ? '已自选' : '＋ 自选' }}</button>
        <button class="btn btn-primary btn-sm" :disabled="!d" @click="onPredict">{{ predictedToday ? '今日已记录' : '记入预测' }}</button>
      </div>
    </header>

    <div class="detail-body">
      <div v-if="loading" class="empty">
        <p>正在拉取 {{ symbol }} 的行情、K 线、财报和公告…</p>
      </div>
      <div v-else-if="detailState.error" class="error-box">个股数据获取失败：{{ detailState.error }}</div>

      <template v-else-if="d">
        <!-- 行情 -->
        <section class="quote-band">
          <div class="qb-main">
            <div class="qb-price num" :class="pnlTone(changePct)">{{ price == null ? '—' : fmtNumber(price, 2) }}</div>
            <div class="qb-chg num" :class="pnlTone(changePct)">
              {{ change == null ? '' : (change > 0 ? '+' : '') + fmtNumber(change, 2) }}
              <b>{{ fmtPct(changePct) }}</b>
            </div>
          </div>
          <dl class="qb-facts num">
            <div><dt>今开</dt><dd>{{ quote?.open == null ? '—' : fmtNumber(quote.open, 2) }}</dd></div>
            <div><dt>最高</dt><dd>{{ quote?.high == null ? '—' : fmtNumber(quote.high, 2) }}</dd></div>
            <div><dt>最低</dt><dd>{{ quote?.low == null ? '—' : fmtNumber(quote.low, 2) }}</dd></div>
            <div><dt>换手率</dt><dd>{{ quote?.turnover == null ? '—' : fmtNumber(quote.turnover, 2) + '%' }}</dd></div>
            <div><dt>成交额</dt><dd>{{ fmtBigMoney(quote?.amount) }}</dd></div>
            <div><dt>PE(TTM)</dt><dd>{{ pe == null ? '—' : fmtNumber(pe, 1) }}</dd></div>
            <div><dt>PB</dt><dd>{{ row?.pb == null ? '—' : fmtNumber(row.pb, 2) }}</dd></div>
            <div><dt>60日涨幅</dt><dd :class="pnlTone(row?.chg60)">{{ row?.chg60 == null ? '—' : fmtPct(row.chg60) }}</dd></div>
            <div><dt>行情时间</dt><dd class="num">{{ quote?.date || '' }} {{ quote?.time || '—' }}</dd></div>
          </dl>
        </section>

        <!-- 技术面 -->
        <section class="card">
          <header class="card-head">
            <h3>
              技术面研判
              <template v-if="tech?.ok">
                <span class="chip" :class="tech.bias">{{ tech.biasLabel }} · {{ tech.biasScore }}</span>
                <span class="chip flat">{{ tech.trendLabel }}</span>
              </template>
            </h3>
            <span class="muted">基于日 K 的规则化计算，描述的是当前状态，不是对未来的预测</span>
          </header>

          <template v-if="tech?.ok">
            <KlineChart :bars="bars" />

            <div class="ind-grid num">
              <div><span>MA5</span><b>{{ tech.ma.ma5 ?? '—' }}</b></div>
              <div><span>MA10</span><b>{{ tech.ma.ma10 ?? '—' }}</b></div>
              <div><span>MA20</span><b>{{ tech.ma.ma20 ?? '—' }}</b></div>
              <div><span>MA60</span><b>{{ tech.ma.ma60 ?? '—' }}</b></div>
              <div><span>MACD DIF</span><b>{{ tech.macd.dif ?? '—' }}</b></div>
              <div><span>MACD DEA</span><b>{{ tech.macd.dea ?? '—' }}</b></div>
              <div><span>MACD 柱</span><b :class="pnlTone(tech.macd.hist)">{{ tech.macd.hist ?? '—' }}</b></div>
              <div><span>RSI(14)</span><b>{{ tech.rsi ?? '—' }}</b></div>
              <div><span>KDJ K/D/J</span><b>{{ tech.kdj.k ?? '—' }} / {{ tech.kdj.d ?? '—' }} / {{ tech.kdj.j ?? '—' }}</b></div>
              <div><span>BOLL 上/中/下</span><b>{{ tech.boll.upper ?? '—' }} / {{ tech.boll.mid ?? '—' }} / {{ tech.boll.lower ?? '—' }}</b></div>
              <div><span>ATR(14)</span><b>{{ tech.atr ?? '—' }}（{{ tech.atrPct ?? '—' }}%）</b></div>
              <div><span>量比(5/20日)</span><b>{{ tech.volumeRatio ?? '—' }}</b></div>
            </div>

            <h4>信号</h4>
            <ul class="signals">
              <li v-for="(s, i) in tech.signals" :key="i" class="sig" :class="s.level">
                <span class="sig-tag">{{ levelLabel[s.level] || '中性' }}</span>
                <b>{{ s.title }}</b>
                <span class="sig-detail">{{ s.detail }}</span>
              </li>
            </ul>

            <h4>参考位（纪律用，不是预测目标）</h4>
            <dl class="levels-grid num">
              <div><dt>支撑位</dt><dd>{{ tech.levels.support.length ? tech.levels.support.join(' / ') : '—' }}</dd></div>
              <div><dt>压力位</dt><dd>{{ tech.levels.resistance.length ? tech.levels.resistance.join(' / ') : '—' }}</dd></div>
              <div><dt>回踩观察区</dt><dd>{{ tech.levels.buyZone ? tech.levels.buyZone.join(' ~ ') : '—' }}</dd></div>
              <div><dt>止损参考</dt><dd>{{ tech.levels.stopLoss ?? '—' }}</dd></div>
              <div><dt>目标参考</dt><dd>{{ tech.levels.takeProfit.length ? tech.levels.takeProfit.join(' / ') : '—' }}</dd></div>
            </dl>
            <p class="fineprint">「回踩观察区」= 上升趋势里 MA20 附近 ±2%；「止损参考」= 第二支撑位下方 3%；「目标参考」= 上方最近的压力位（布林上轨 / 20 日高 / 60 日高）。</p>

            <h4>交易计划（买卖点 · 规则化参考）</h4>
            <div class="plan-box" v-if="plan">
              <div class="plan-head">
                <span class="plan-chip" :class="plan.tone">{{ plan.label }}</span>
                <span class="plan-trigger">{{ plan.trigger }}</span>
              </div>
              <dl class="levels-grid num">
                <div><dt>买入参考区</dt><dd>{{ plan.buyZone ? plan.buyZone.join(' ~ ') : '—' }}</dd></div>
                <div><dt>止损参考</dt><dd>{{ plan.stopLoss ?? '—' }}</dd></div>
                <div><dt>目标参考</dt><dd>{{ plan.targets?.length ? plan.targets.join(' / ') : '—' }}</dd></div>
                <div><dt>参考持有期</dt><dd>{{ plan.horizonDays }} 个交易日</dd></div>
                <div><dt>当前状态</dt><dd>{{ plan.hot ? '短期偏热' : plan.oversold ? '短期超跌' : '正常' }}</dd></div>
              </dl>
              <ul class="sell-rules">
                <li v-for="(r, i) in plan.sellRules" :key="i">{{ r }}</li>
              </ul>
            </div>
            <p class="muted" v-else>K 线不足，暂无交易计划。</p>
          </template>
          <p class="muted" v-else>
            {{ tech?.reason || 'K 线不足，算不出技术指标。' }}
            <template v-if="d?.quote">（东财 K 线接口暂不可用 / 该标的没有备用日 K 源：当前只展示行情；等限流解除后自动恢复 K 线与买卖点）</template>
          </p>
        </section>

        <!-- 未来走势判断 + 购买价值（预测 → 复盘偏差 → 调策略） -->
        <section class="card" v-if="forecast.ok">
          <header class="card-head">
            <h3>
              未来走势判断
              <span class="chip" :class="forecast.direction === 'up' ? 'bull' : forecast.direction === 'down' ? 'bear' : 'flat'">{{ forecast.horizonDays }} 日{{ forecast.directionLabel }} · 预期 {{ signedPct(forecast.expectedReturnPct) }}%</span>
              <span v-if="buyValue.ok" class="chip" :class="valueTone(buyValue.verdict)">购买价值：{{ buyValue.verdictLabel }}（期望值 {{ signedPct(buyValue.evPct) }}%）</span>
            </h3>
            <span class="muted">概率化基准情形，不是保证；实际与预测的偏差会记入预测台账复盘，用来校准策略</span>
          </header>
          <p class="forecast-line">{{ forecast.summary }}</p>
          <dl class="levels-grid num">
            <div><dt>方向（置信）</dt><dd>{{ forecast.directionLabel }}（{{ forecast.confidenceLabel }}）</dd></div>
            <div><dt>预期收益（{{ forecast.horizonDays }} 日）</dt><dd>{{ signedPct(forecast.expectedReturnPct) }}%</dd></div>
            <div><dt>预期区间（≈68%）</dt><dd>{{ signedPct(forecast.lowPct) }}% ~ {{ signedPct(forecast.highPct) }}%</dd></div>
            <div><dt>上涨概率</dt><dd>{{ forecast.upProb }}%</dd></div>
            <div><dt>基准目标价</dt><dd>{{ forecast.expectedPrice }}</dd></div>
            <div><dt>区间价</dt><dd>{{ forecast.bandLow }} ~ {{ forecast.bandHigh }}</dd></div>
          </dl>
          <p class="muted" v-if="buyValue.ok">{{ buyValue.reason }}</p>
          <p class="fineprint">
            {{ forecast.method }}。判断依据：
            {{ forecast.drivers.map((x) => `${x.label} ${x.value}（${signedPct(x.contribPct)}%）`).join(' · ') }}
          </p>
        </section>

        <!-- 基本面 -->
        <section class="card">
          <header class="card-head">
            <h3>基本面 <small class="muted num" v-if="d.reportDate">报告期 {{ d.reportDate }}</small></h3>
            <span class="muted" v-if="score">系统评分 <b class="num score-big">{{ score.total }}</b></span>
          </header>
          <p class="muted" v-if="d.nonStock">
            这是<template v-if="d.kind === '现货'">上海黄金交易所现货</template><template v-else>沪深基金 / ETF</template>标的：没有财报与因子评分（选股只筛 A 股），
            页面上只展示行情、K 线、技术面与买卖点参考 —— 可以加自选、记入预测台账、放进模拟账户。
          </p>
          <dl class="fund-grid num" v-if="!d.nonStock">
            <div v-for="c in fundCells" :key="c.label"><dt>{{ c.label }}</dt><dd>{{ c.value }}</dd></div>
          </dl>

          <template v-if="fundAnalysis">
            <h4>逐支基本面分析 <span class="muted">（把这只票的每个参数逐项对照标准 → 基本面 <b class="num">{{ fundAnalysis.grade }}</b> · {{ fundAnalysis.summary }}）</span></h4>
            <div class="table-wrap">
              <table class="data-table fund-table">
                <thead>
                  <tr><th>指标</th><th class="r">这只票</th><th>标准</th><th>判定</th></tr>
                </thead>
                <tbody>
                  <tr v-for="it in fundAnalysis.items" :key="it.key">
                    <td>{{ it.label }}</td>
                    <td class="r num">{{ it.text }}</td>
                    <td><small class="muted">{{ it.rule }}</small></td>
                    <td><span class="tag" :class="it.verdict === 'good' ? 'up' : it.verdict === 'warn' ? 'warn' : ''">{{ FUND_VERDICT[it.verdict] }}</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>

          <template v-if="score">
            <h4>因子得分 <span class="muted">（0–100，按当前策略权重加权）</span></h4>
            <div class="parts">
              <div class="part" v-for="f in FACTORS" :key="f.id">
                <span class="p-label">{{ f.label }} <small class="muted">×{{ state.strategy.weights[f.weightKey] }}</small></span>
                <span class="bar"><i :style="{ width: Math.max(0, Math.min(100, score.parts[f.id])) + '%' }" /></span>
                <b class="num">{{ score.parts[f.id] }}</b>
              </div>
            </div>
            <div class="row-tags" v-if="score.strengths.length || score.risks.length">
              <span v-for="t in score.strengths" :key="'s' + t.key" class="tag up">{{ t.label }}</span>
              <span v-for="t in score.risks" :key="'r' + t.key" class="tag warn">{{ t.label }}</span>
            </div>
          </template>
        </section>

        <!-- 模拟测算 -->
        <section class="card" v-if="d">
          <header class="card-head">
            <h3>模拟测算 <span class="muted">买多少、止损 / 目标各亏赚多少（含费用）</span></h3>
            <button class="btn btn-ghost btn-sm" @click="resetCalc">按 1 万元填</button>
          </header>
          <div class="calc-grid">
            <label class="field">
              <span>买入价（元）</span>
              <input type="number" step="0.01" min="0" v-model.number="calc.price" aria-label="模拟买入价" />
            </label>
            <label class="field">
              <span>预算（元）</span>
              <input type="number" step="1000" min="0" v-model.number="calc.capital" aria-label="模拟预算" @change="qtyFromCapital" />
            </label>
            <label class="field">
              <span>数量（股，100 整数倍）</span>
              <input type="number" step="100" min="0" v-model.number="calc.qty" aria-label="模拟买入数量" />
            </label>
          </div>
          <div class="calc-out" v-if="sim">
            <p class="calc-line num">
              成交金额 <b>¥{{ fmtNumber(sim.amount) }}</b> · 买入费用 <b>¥{{ fmtNumber(sim.buyFee) }}</b> · 实际支出
              <b>¥{{ fmtNumber(sim.cost) }}</b> · 回本价 <b>{{ sim.breakeven.toFixed(3) }}</b>
            </p>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>情形</th><th class="r">价格</th><th class="r">卖出净得</th><th class="r">盈亏金额</th><th class="r">盈亏比例</th></tr>
                </thead>
                <tbody>
                  <tr v-for="sc in sim.scenarios" :key="sc.label">
                    <td>{{ sc.label }}</td>
                    <td class="r num">{{ sc.price.toFixed(2) }}</td>
                    <td class="r num">¥{{ fmtNumber(sc.net) }}</td>
                    <td class="r num" :class="pnlTone(sc.pnl)">{{ fmtSignedMoney(sc.pnl) }}</td>
                    <td class="r num" :class="pnlTone(sc.pnl)">{{ fmtPct(sc.pnlPct) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="fineprint">
              盈亏比（买入价→目标 : 买入价→止损）{{ sim.riskReward == null ? '—' : sim.riskReward }} · 费用假设：佣金万 2.5（最低 5 元）+ 卖出印花税 0.05% + 过户费 0.001%
              <template v-if="calcFeePreview"> · 本单买入费用 ≈ ¥{{ fmtNumber(calcFeePreview) }}</template>
            </p>
          </div>
          <p class="error-box" v-if="qtyErrorText">{{ qtyErrorText }}</p>
          <p class="error-box" v-if="!afford.ok">
            <template v-if="afford.cost > 0">
              可用资金不足：本单需 ¥{{ fmtNumber(afford.cost) }}（含费用），模拟账户可用 ¥{{ fmtNumber(afford.cash) }}，还差 ¥{{ fmtNumber(afford.shortfall) }}
              —— 减少数量 / 调大总资金 / 先卖出持仓
            </template>
            <template v-else>
              可用资金 ¥{{ fmtNumber(afford.cash) }} 买不起 1 手 {{ d?.name || '' }}（100 股约 ¥{{ fmtNumber(lotNeed) }}，含费用）—— 总资金买完了 / 调大总资金 / 换便宜点的
            </template>
          </p>
          <div class="calc-actions">
            <button class="btn btn-primary btn-sm" :disabled="!canSimBuy" @click="simBuy">模拟买入</button>
            <span class="muted">
              模拟账户可用资金 <b class="num">¥{{ fmtNumber(availableCash) }}</b>（总资金 ¥{{ fmtNumber(state.paperSim.capitalTotal, 0) }}；
              买入金额 + 费用不能超过可用资金，总资金买完了不能再买）· 记进「模拟账户」，纯模拟不接券商
            </span>
          </div>
        </section>

        <!-- 公告 -->
        <section class="card">
          <header class="card-head">
            <h3>最新公告</h3>
            <span class="muted">来自交易所披露（东方财富公告接口），点标题跳原文</span>
          </header>
          <ul class="ann-list" v-if="announcements.length">
            <li v-for="a in announcements" :key="a.id">
              <a :href="a.url" target="_blank" rel="noopener noreferrer">{{ a.title }}</a>
              <span class="ann-meta num">{{ a.date }}<template v-if="a.type"> · {{ a.type }}</template></span>
            </li>
          </ul>
          <p class="muted" v-else>暂无公告。</p>
        </section>

        <!-- 文献 -->
        <details class="card refs-details">
          <summary>因子与文献依据</summary>
          <ul class="ref-list">
            <li v-for="r in REFERENCES" :key="r.id">
              <span>{{ r.cite }}</span>
              <a v-if="r.doi" :href="'https://doi.org/' + r.doi" target="_blank" rel="noopener noreferrer">DOI: {{ r.doi }}</a>
              <a v-else-if="r.url" :href="r.url" target="_blank" rel="noopener noreferrer">{{ r.url }}</a>
              <em>{{ r.use }}</em>
            </li>
          </ul>
        </details>
      </template>
    </div>
  </div>
</template>
