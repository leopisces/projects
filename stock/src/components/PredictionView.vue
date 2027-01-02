<script setup>
import Icon from './Icon.vue'
import { computed, ref } from 'vue'
import SectionHead from './SectionHead.vue'
import TweenNum from './TweenNum.vue'
import InfoTip from './InfoTip.vue'
import { state, reviews, loadReviews, removePrediction, updatePredictionNote, openDetail } from '../store.js'
import { fmtNumber, fmtPct, fmtDateShort, pnlTone, fmtTime } from '../lib/format.js'

const expanded = ref('')
const statusFilter = ref('all')

const items = computed(() => {
  const map = new Map(reviews.items.map((i) => [i.id, i]))
  return state.predictions
    .map((p) => ({ pred: p, ev: map.get(p.id) || null }))
    .sort((a, b) =>
      a.pred.date < b.pred.date ? 1 : a.pred.date > b.pred.date ? -1 : (b.pred.createdAt || 0) - (a.pred.createdAt || 0)
    )
})

const stats = computed(() => reviews.stats || null)

/** 结算状态分档（本栏目签名细节：一条按条数分段的横条，点一段即筛） */
const BUCKETS = [
  { key: 'open', label: '跟踪中' },
  { key: 'win', label: '到期盈利' },
  { key: 'loss', label: '到期亏损' },
  { key: 'flat', label: '持平 / 缺 K 线' },
]
function bucketOf(ev) {
  if (!ev || ev.status === 'nodata') return 'flat'
  if (ev.status === 'closed') return ev.verdict === 'win' ? 'win' : ev.verdict === 'loss' ? 'loss' : 'flat'
  return 'open'
}
const buckets = computed(() => {
  const map = new Map(BUCKETS.map((b) => [b.key, { ...b, count: 0 }]))
  for (const it of items.value) map.get(bucketOf(it.ev)).count += 1
  return BUCKETS.map((b) => map.get(b.key)).filter((b) => b.count > 0)
})
const visible = computed(() =>
  statusFilter.value === 'all' ? items.value : items.value.filter((it) => bucketOf(it.ev) === statusFilter.value)
)

function toggle(id) {
  expanded.value = expanded.value === id ? '' : id
}
function toggleBucket(key) {
  statusFilter.value = statusFilter.value === key ? 'all' : key
}

function statusText(ev) {
  if (!ev) return '待回填'
  if (ev.status === 'nodata') return '缺少 K 线'
  if (ev.status === 'closed') return ev.verdict === 'win' ? '到期盈利' : ev.verdict === 'loss' ? '到期亏损' : '到期持平'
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
  <section class="view ed-page">
    <SectionHead no="04" label="预测台账" icon="predictions" :title="`${items.length} 条记录，${stats?.closed ?? 0} 条已结算`">
      <template #right>
        <button class="sp-refresh" :disabled="reviews.loading" @click="loadReviews({ force: true })"><Icon name="refresh" :size="14" />{{ reviews.loading ? '回填中…' : '刷新回填' }}</button>
      </template>
      <p class="sec-lede">
        每条记录都是「当时的系统决策」：记录价、评分、理由、观察期；到期（交易日数 ≥ 观察期）自动结算，未到期按最新收盘价跟踪。
        <InfoTip text="台账只存 PostgreSQL（stock 库）。结算用真实日 K（前复权）：记录价 → 到期日收盘价，同时算出期间最高 / 最大回撤 / 是否触过目标价、止损价。" label="台账口径" />
      </p>
    </SectionHead>

    <div class="kpi-strip" v-if="state.predictions.length">
      <div class="kpi-cell"><span class="k-label">已结算</span><b class="k-val num"><TweenNum :value="stats?.closed ?? 0" :delay="60" /></b></div>
      <div class="kpi-cell"><span class="k-label">胜率</span><b class="k-val num"><TweenNum v-if="stats?.winRate != null" :value="stats.winRate" suffix="%" :delay="110" /><template v-else>—</template></b></div>
      <div class="kpi-cell"><span class="k-label">平均收益</span><b class="k-val num" :class="pnlTone(stats?.avgRet)"><TweenNum v-if="stats?.avgRet != null" kind="pct" :digits="2" :value="stats.avgRet" :delay="160" /><template v-else>—</template></b></div>
      <div class="kpi-cell"><span class="k-label">跟踪中</span><b class="k-val num"><TweenNum :value="stats?.open ?? 0" :delay="210" /></b></div>
    </div>

    <!-- 签名细节：结算状态光谱（点一段只看这一档） -->
    <div class="pl-spectrum" v-if="buckets.length" role="group" aria-label="按结算状态筛选">
      <div class="pl-bars">
        <button
          v-for="b in buckets"
          :key="b.key"
          class="pl-seg"
          :class="['b-' + b.key, { on: statusFilter === b.key, dim: statusFilter !== 'all' && statusFilter !== b.key }]"
          :style="{ flexGrow: Math.max(1, b.count) }"
          :title="`${b.label} ${b.count} 条（点一下只看这一档）`"
          :aria-pressed="statusFilter === b.key"
          @click="toggleBucket(b.key)"
        ></button>
      </div>
      <div class="pl-legend">
        <button
          v-for="b in buckets"
          :key="'l-' + b.key"
          class="pl-key"
          :class="['b-' + b.key, { on: statusFilter === b.key }]"
          @click="toggleBucket(b.key)"
        ><i aria-hidden="true"></i>{{ b.label }} <b class="num">{{ b.count }}</b></button>
        <button class="pl-key pl-key-all" :class="{ on: statusFilter === 'all' }" @click="statusFilter = 'all'">全部 <b class="num">{{ items.length }}</b></button>
      </div>
    </div>

    <div v-if="reviews.error" class="error-box">复盘回填失败：{{ reviews.error }} <button class="link-btn" @click="loadReviews()">重试</button></div>

    <div class="skel-list" v-if="reviews.loading && !items.length" aria-hidden="true">
      <div class="skel-row" v-for="i in 5" :key="'pk' + i" :style="{ animationDelay: (i - 1) * 60 + 'ms' }">
        <span class="skel skel-rank"></span>
        <span class="skel-body">
          <i class="skel skel-name" :style="{ width: 90 + ((i * 41) % 60) + 'px' }"></i>
          <i class="skel skel-meta" :style="{ width: 150 + ((i * 47) % 90) + 'px' }"></i>
        </span>
        <span class="skel skel-price"></span>
        <span class="skel skel-score"></span>
      </div>
    </div>
    <ul class="pl-list" v-else-if="visible.length">
      <li class="pl-row" v-for="{ pred, ev } in visible" :key="pred.id" :class="{ open: expanded === pred.id }">
        <div class="pl-head">
          <button class="pl-toggle" :aria-expanded="expanded === pred.id" @click="toggle(pred.id)">
            <span class="pl-date num">{{ fmtDateShort(pred.date) }}</span>
            <span class="pl-name">
              <strong>{{ pred.name || pred.code }}</strong>
              <small class="num">{{ pred.code }}，记录价 {{ fmtNumber(pred.entryPrice, 2) }}</small>
            </span>
            <span class="pl-ret num" :class="pnlTone(ev?.retPct)">{{ ev && ev.status !== 'nodata' ? fmtPct(ev.retPct) : '—' }}</span>
            <span class="pl-status" :class="statusClass(ev)">{{ statusText(ev) }}</span>
          </button>
          <span class="pl-actions">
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

        <div class="pl-body" v-if="expanded === pred.id">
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
            <div><dt>记录时信号</dt><dd>{{ pred.signals?.length ? pred.signals.join(' / ') : '—' }}</dd></div>
            <div v-if="pred.forecast">
              <dt>未来走势判断</dt>
              <dd class="num">
                {{ pred.forecast.horizonDays }} 日{{ pred.forecast.directionLabel }}，预期 {{ signedPct(pred.forecast.expectedReturnPct) }}%（区间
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

    <div v-else-if="items.length" class="empty">
      <p>这一档下没有记录。</p>
      <p class="muted">点状态光谱上的「全部 {{ items.length }}」看全部。</p>
    </div>

    <div v-else class="empty">
      <p>还没有预测记录。</p>
      <p class="muted">到「选股」挑一只系统评分靠前的股票，点「记入预测」——之后系统会用真实 K 线自动回填收益，并在复盘页统计胜率。</p>
      <a class="btn btn-primary btn-sm" href="#sec-screen">去选股</a>
    </div>

    <p class="fineprint" v-if="reviews.updatedAt">回填时间 {{ fmtTime(reviews.updatedAt) }}</p>
  </section>
</template>
