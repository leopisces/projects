<script setup>
import { computed, ref } from 'vue'
import { state, reviews, loadReviews, removePrediction, updatePredictionNote, openDetail } from '../store.js'
import { fmtNumber, fmtPct, fmtDateShort, pnlTone, fmtTime } from '../lib/format.js'

const expanded = ref('')

const items = computed(() => {
  const map = new Map(reviews.items.map((i) => [i.id, i]))
  return state.predictions
    .map((p) => ({ pred: p, ev: map.get(p.id) || null }))
    .sort((a, b) =>
      a.pred.date < b.pred.date ? 1 : a.pred.date > b.pred.date ? -1 : (b.pred.createdAt || 0) - (a.pred.createdAt || 0)
    )
})

const stats = computed(() => reviews.stats || null)

function toggle(id) {
  expanded.value = expanded.value === id ? '' : id
}

function statusText(ev) {
  if (!ev) return '待回填'
  if (ev.status === 'nodata') return '缺少 K 线'
  if (ev.status === 'closed') return ev.verdict === 'win' ? '到期 · 盈利' : ev.verdict === 'loss' ? '到期 · 亏损' : '到期 · 持平'
  return `跟踪中 ${ev.days}/${ev.horizonDays} 交易日`
}

function statusClass(ev) {
  if (!ev || ev.status === 'nodata') return 'flat'
  if (ev.status === 'closed') return ev.verdict === 'win' ? 'win' : ev.verdict === 'loss' ? 'loss' : 'flat'
  return 'open'
}

function biasLabel(bias) {
  return bias === 'bull' ? '技术面偏多' : bias === 'bear' ? '技术面偏空' : '技术面中性'
}

function onNote(pred, value) {
  updatePredictionNote(pred.id, 'reviewNote', value)
}

function onHorizon(pred, value) {
  updatePredictionNote(pred.id, 'horizonDays', value)
}

const signedPct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2)) // 不带 %：模板里自己写
const valueTone = (v) => (v === 'worth' ? 'bull' : v === 'avoid' ? 'bear' : 'flat')
</script>

<template>
  <section class="view">
    <header class="view-head">
      <div>
        <h2>预测台账 <span class="chip">{{ state.predictions.length }} 条</span></h2>
        <p class="view-sub">
          每条记录都是「当时的系统决策」：记录价、评分、理由、观察期。到期（交易日数 ≥ 观察期）自动结算，未到期按最新收盘价跟踪。
        </p>
      </div>
      <div class="view-actions">
        <button class="btn btn-ghost" :disabled="reviews.loading" @click="loadReviews({ force: true })">
          {{ reviews.loading ? '回填中…' : '刷新回填' }}
        </button>
      </div>
    </header>

    <div class="kpi-row" v-if="state.predictions.length">
      <div class="kpi"><span>已结算</span><b class="num">{{ stats?.closed ?? 0 }}</b></div>
      <div class="kpi"><span>胜率</span><b class="num">{{ stats?.winRate == null ? '—' : stats.winRate + '%' }}</b></div>
      <div class="kpi"><span>平均收益</span><b class="num" :class="pnlTone(stats?.avgRet)">{{ stats?.avgRet == null ? '—' : fmtPct(stats.avgRet) }}</b></div>
      <div class="kpi"><span>跟踪中</span><b class="num">{{ stats?.open ?? 0 }}</b></div>
    </div>

    <div v-if="reviews.error" class="error-box">复盘回填失败：{{ reviews.error }} <button class="link-btn" @click="loadReviews()">重试</button></div>

    <ul class="pred-list" v-if="items.length">
      <li class="pred" v-for="{ pred, ev } in items" :key="pred.id" :class="{ open: expanded === pred.id }">
        <div class="pred-head">
          <button class="pred-toggle" :aria-expanded="expanded === pred.id" @click="toggle(pred.id)">
            <span class="pred-date num">{{ fmtDateShort(pred.date) }}</span>
            <span class="pred-name">
              <strong>{{ pred.name || pred.code }}</strong>
              <small class="num">{{ pred.code }} · 记录价 {{ fmtNumber(pred.entryPrice, 2) }}</small>
            </span>
            <span class="pred-ret num" :class="pnlTone(ev?.retPct)">{{ ev && ev.status !== 'nodata' ? fmtPct(ev.retPct) : '—' }}</span>
            <span class="pred-status" :class="statusClass(ev)">{{ statusText(ev) }}</span>
          </button>
          <span class="pred-actions">
            <button class="icon-btn" :aria-label="expanded === pred.id ? '收起' : '展开'" @click="toggle(pred.id)">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" :class="{ flip: expanded === pred.id }">
                <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <button class="icon-btn danger" aria-label="删除这条预测" @click="removePrediction(pred.id)">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                <path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </span>
        </div>

        <div class="pred-body" v-if="expanded === pred.id">
          <dl class="pred-grid">
            <div><dt>方向</dt><dd>{{ pred.action === 'buy' ? '买入观察' : '观察' }}</dd></div>
            <div><dt>系统评分</dt><dd class="num">{{ pred.score ?? '—' }}</dd></div>
            <div><dt>策略版本</dt><dd class="num">v{{ pred.strategyVersion }}</dd></div>
            <div><dt>技术倾向</dt><dd>{{ biasLabel(pred.bias) }}</dd></div>
            <div><dt>目标参考</dt><dd class="num">{{ pred.targetPrice ?? '—' }}</dd></div>
            <div><dt>止损参考</dt><dd class="num">{{ pred.stopPrice ?? '—' }}</dd></div>
            <div>
              <dt>观察期</dt>
              <dd class="num"><input class="tiny-input" type="number" min="1" max="250" :value="pred.horizonDays" @change="onHorizon(pred, $event.target.value)" /> 交易日</dd>
            </div>
            <div><dt>记录时信号</dt><dd>{{ pred.signals?.length ? pred.signals.join(' · ') : '—' }}</dd></div>
            <div v-if="pred.forecast">
              <dt>未来走势判断</dt>
              <dd class="num">
                {{ pred.forecast.horizonDays }} 日{{ pred.forecast.directionLabel }} · 预期 {{ signedPct(pred.forecast.expectedReturnPct) }}%（区间
                {{ signedPct(pred.forecast.lowPct) }}% ~ {{ signedPct(pred.forecast.highPct) }}% · 上涨概率 {{ pred.forecast.upProb }}%）
              </dd>
            </div>
            <div v-if="pred.buyValue">
              <dt>购买价值</dt>
              <dd>
                <span class="chip" :class="valueTone(pred.buyValue.verdict)">{{ pred.buyValue.verdictLabel }}</span>
                <span class="num muted"> 期望值 {{ signedPct(pred.buyValue.evPct) }}%</span>
              </dd>
            </div>
          </dl>

          <div class="pred-tags" v-if="pred.tags?.strengths?.length || pred.tags?.risks?.length">
            <span v-for="t in pred.tags.strengths" :key="'s-' + t.key" class="tag up">{{ t.label }}</span>
            <span v-for="t in pred.tags.risks" :key="'r-' + t.key" class="tag warn">{{ t.label }}</span>
          </div>

          <p class="pred-result num" v-if="ev && ev.status !== 'nodata'">
            记录价 {{ fmtNumber(ev.entry, 2) }} → 最新 {{ fmtNumber(ev.lastPrice, 2) }}（{{ ev.lastDate }}）· 收益
            <b :class="pnlTone(ev.retPct)">{{ fmtPct(ev.retPct) }}</b> · 期间最高 {{ fmtPct(ev.maxGainPct) }} / 最大回撤
            {{ fmtPct(ev.maxDrawdownPct) }}<template v-if="ev.hitTarget"> · 已触目标价</template><template v-if="ev.hitStop"> · 已触止损价</template>
            <template v-if="ev.deviation">
              <br />预测 {{ signedPct(ev.deviation.expectedRetPct) }}% vs 实际 {{ signedPct(ev.deviation.actualRetPct) }}% → 偏差
              <b :class="pnlTone(ev.deviation.errPct)">{{ signedPct(ev.deviation.errPct) }}%</b>
              （方向{{ ev.deviation.directionHit ? '命中' : '看错' }} · {{ ev.deviation.inRange ? '落在预期区间内' : '超出预期区间' }}）
            </template>
          </p>
          <p class="muted" v-else-if="ev?.status === 'nodata'">{{ ev.reason || '没有取到 K 线' }}</p>

          <label class="note-label">
            复盘笔记
            <textarea rows="2" :value="pred.reviewNote" placeholder="当时为什么记它？现在看，逻辑对还是错？下次怎么改？" @change="onNote(pred, $event.target.value)" />
          </label>

          <button class="link-btn" @click="openDetail(pred.symbol)">打开 {{ pred.name || pred.code }} 个股页 →</button>
        </div>
      </li>
    </ul>

    <div v-else class="empty">
      <p>还没有预测记录。</p>
      <p class="muted">到「选股」页挑一只系统评分靠前的股票，点「记入预测」——之后系统会用真实 K 线自动回填收益，并在复盘页统计胜率。</p>
    </div>

    <p class="fineprint" v-if="reviews.updatedAt">回填时间 {{ fmtTime(reviews.updatedAt) }}</p>
  </section>
</template>
