<script setup>
import { computed, onMounted, onUnmounted } from 'vue'
import CurveChart from './CurveChart.vue'
import LiveNum from './LiveNum.vue'
import {
  state,
  paperState,
  paperLive,
  paperView,
  paperSummary,
  paperLedger,
  paperDayPnl,
  paperQuotes,
  loadPaperQuotes,
  pollPaperLive,
  generateSimPortfolio,
  cancelPaperOrder,
  sellPaperPosition,
  removePaperTrade,
  clearPaperAccount,
  setPaperSim,
  openDetail,
  screenState,
  showToast,
} from '../store.js'
import { orderDistance } from '../lib/sim.js'
import { fmtNumber, fmtMoney, fmtSignedMoney, fmtPct, pnlTone, fmtTime, fmtClock, round2 } from '../lib/format.js'
import { isMarketOpen } from '../lib/market.js'

const view = computed(() => paperView.value)
const summary = computed(() => paperSummary.value)
const ledger = computed(() => paperLedger.value)
const day = computed(() => paperDayPnl.value)
const pendingOrders = computed(() => state.paperOrders.filter((o) => o.status === 'pending'))
const skippedOrders = computed(() => state.paperOrders.filter((o) => o.status === 'skipped'))
const filledCount = computed(() => state.paperOrders.filter((o) => o.status === 'filled').length)
const curvePoints = computed(() => state.paperSnapshots.map((s) => ({ date: s.date, retPct: s.returnPct })))
const hasAccount = computed(() => state.paperOrders.length > 0 || state.paperTrades.length > 0)

const capitalOptions = [100000, 500000, 1000000, 2000000, 5000000, 10000000]
const CAPITAL_MIN = 1000
const CAPITAL_MAX = 100000000
const capitalChip = (c) => (c >= 10000 ? `${fmtNumber(c / 10000, 0)} 万` : `${fmtNumber(c, 0)} 元`)
const countOptions = [5, 10, 15, 20]
const typeLabel = { market: '市价 · 立即成交', limit: '限价 · 等回踩', stop: '突破 · 等站上' }

function priceOf(symbol) {
  return paperQuotes[symbol]?.price ?? null
}

function distText(o) {
  const d = orderDistance(o, priceOf(o.symbol))
  if (d == null) return '—'
  if (d <= 0) return '已到价'
  return `${o.orderType === 'stop' ? '还差 +' : '还等 -'}${d.toFixed(2)}%`
}

function onSimChange(event, key) {
  setPaperSim({ [key]: Number(event.target.value) })
}

/** 总资金：手动输入（回车 / 失焦生效），或点下面常用金额（选择） */
function onCapitalChange(event) {
  const raw = Number(event.target.value)
  if (!Number.isFinite(raw) || raw < CAPITAL_MIN || raw > CAPITAL_MAX) {
    showToast(`总资金要在 ${fmtNumber(CAPITAL_MIN, 0)} ~ ${fmtNumber(CAPITAL_MAX, 0)} 元之间`, 'warn')
    event.target.value = state.paperSim.capitalTotal
    return
  }
  const v = Math.round(raw)
  if (v !== state.paperSim.capitalTotal) showToast(`模拟总资金已设为 ${fmtNumber(v, 0)} 元（改成别 = 入金 / 出金）`)
  setPaperSim({ capitalTotal: v })
}

function pickCapital(c) {
  if (c !== state.paperSim.capitalTotal) showToast(`模拟总资金已设为 ${fmtNumber(c, 0)} 元`)
  setPaperSim({ capitalTotal: c })
}

async function onGenerate() {
  if (paperState.loading || screenState.loading) return
  await generateSimPortfolio({ capitalTotal: state.paperSim.capitalTotal, maxPositions: state.paperSim.maxPositions })
}

function onClear() {
  if (!window.confirm('清空模拟账户（所有成交、挂单、快照）？')) return
  clearPaperAccount()
}

// 实时行情：交易时段每 5 秒轮询 /api/live；非交易时段每 30 秒（拿到的还是收盘价，标「已收盘」）
const liveOpen = computed(() => paperLive.marketOpen || isMarketOpen())
const liveAt = computed(() => paperLive.at || paperState.updatedAt)

let timer = null
let tick = 0
onMounted(() => {
  loadPaperQuotes()
  pollPaperLive()
  timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    tick += 1
    if (!isMarketOpen() && tick % 6 !== 0) return
    pollPaperLive()
  }, 5000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <section class="view">
    <header class="view-head">
      <div>
        <h2>模拟账户 <span class="chip">总资金 {{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元</span></h2>
        <p class="view-sub">
          用 {{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元模拟盘<b>验证策略</b>：<b>资金自适应</b> —— 按推荐优先级逐只先买 1 手铺底（买得起才买，不固定只数），
          剩余资金再按评分加权加仓（单只上限 {{ state.paperSim.maxWeightPct }}%、尽量留 {{ state.paperSim.cashReservePct }}% 现金；小资金自动让出缓冲）；
          按买卖点下委托（回踩到位→市价买；等回踩→挂限价；等突破→挂突破单；观望→不参与）；
          买入后按规则<b>自动卖出</b>（现价≤止损→清仓，≥目标1→减半止盈，≥目标2→清仓）。
          纯模拟，不接券商、不下单；交易时段每 5 秒自动刷新行情并检查挂单/自动卖出。
        </p>
      </div>
      <div class="view-actions">
        <button class="btn btn-primary" :disabled="paperState.loading || screenState.loading" @click="onGenerate">
          {{ paperState.loading || screenState.loading ? '生成中…' : '按今日选股生成模拟组合' }}
        </button>
        <button class="btn btn-ghost" :disabled="paperState.loading" @click="loadPaperQuotes({ force: true })">
          {{ paperState.loading ? '刷新中…' : '刷新行情' }}
        </button>
      </div>
    </header>

    <div class="sim-config">
      <label class="capital-field" title="手动输入任意金额，或点右边常用金额；改总资金 = 入金 / 出金（会影响可用资金与总收益率）">
        总资金
        <input
          class="capital-input num"
          type="number"
          :value="state.paperSim.capitalTotal"
          :min="CAPITAL_MIN"
          :max="CAPITAL_MAX"
          step="10000"
          inputmode="numeric"
          aria-label="模拟总资金（元）"
          @change="onCapitalChange"
          @keyup.enter="$event.target.blur()"
        />
        元
      </label>
      <span class="capital-chips" role="group" aria-label="常用总资金">
        <button
          v-for="c in capitalOptions"
          :key="c"
          class="preset"
          :class="{ on: state.paperSim.capitalTotal === c }"
          @click="pickCapital(c)"
        >{{ capitalChip(c) }}</button>
      </span>
      <label title="只是「最多买几只」的上限；实际买几只由资金和每只 1 手的价格自动决定">
        最多只数
        <select :value="state.paperSim.maxPositions" @change="onSimChange($event, 'maxPositions')">
          <option v-for="n in countOptions" :key="n" :value="n">{{ n }} 只</option>
        </select>
      </label>
      <button class="link-btn" v-if="hasAccount" @click="onClear">清空模拟账户</button>
      <span class="live-tag warn" v-if="hasAccount && paperLive.error" :title="paperLive.error">
        <i class="live-dot" />实时行情不可用：{{ paperLive.error }}（已降级到缓存行情）
      </span>
      <span class="live-tag" :class="{ on: liveOpen && hasAccount }" v-else-if="hasAccount">
        <i class="live-dot" />
        {{ liveOpen ? '实时行情 · 每 5 秒' : '已收盘 · 收盘价（每 30 秒检查一次）' }}<template v-if="liveAt"> · {{ fmtClock(liveAt) }}</template>
      </span>
      <span class="muted num" v-if="paperState.updatedAt">行情 {{ fmtTime(paperState.updatedAt) }}</span>
      <span class="muted" v-if="filledCount">已成交 {{ filledCount }} 笔</span>
    </div>

    <p class="error-box" v-if="paperState.error">模拟账户行情获取失败：{{ paperState.error }}</p>

    <!-- 资产总览（同花顺式：总资产 / 可用资金 / 持仓市值 / 盈亏） -->
    <div class="asset-card" v-if="hasAccount">
      <div class="asset-main">
        <span class="k-label">总资产（元）</span>
        <LiveNum class="asset-total" :value="summary.totalAssets" :digits="2" />
        <span class="asset-sub">
          <span>总盈亏 <LiveNum kind="signed" :value="summary.totalPnl" :tone="pnlTone(summary.totalPnl)" /></span>
          <span>总收益率 <LiveNum kind="pct" :value="summary.returnPct" :tone="pnlTone(summary.returnPct)" /></span>
          <span v-if="day">当日盈亏 <LiveNum kind="signed" :value="day.pnl" :tone="pnlTone(day.pnl)" />（{{ day.date }} vs {{ day.prevDate }}）</span>
        </span>
      </div>
      <dl class="asset-facts num">
        <div><dt>持仓市值</dt><dd><LiveNum :value="summary.marketValue" /></dd></div>
        <div><dt>可用资金</dt><dd><LiveNum :value="summary.cash" /></dd></div>
        <div><dt>持仓成本</dt><dd><LiveNum :value="summary.cost" /></dd></div>
        <div><dt>浮动盈亏</dt><dd><LiveNum kind="signed" :value="summary.unrealized" :tone="pnlTone(summary.unrealized)" /></dd></div>
        <div><dt>已实现盈亏</dt><dd><LiveNum kind="signed" :value="summary.realized" :tone="pnlTone(summary.realized)" /></dd></div>
        <div><dt>手续费合计</dt><dd>{{ fmtMoney(summary.fees) }}</dd></div>
        <div><dt>总资金</dt><dd>{{ fmtNumber(summary.capitalTotal) }}</dd></div>
        <div><dt>计划投入 / 现金</dt><dd>{{ fmtNumber(summary.allocated) }} / 留 {{ fmtNumber(round2(summary.capitalTotal - summary.allocated)) }}</dd></div>
        <div><dt>持仓 / 挂单</dt><dd>{{ summary.positionCount }} 只 / {{ summary.pendingCount }} 笔</dd></div>
      </dl>
    </div>

    <div v-else class="empty">
      <p>模拟账户还是空的。</p>
      <p class="muted">
        点右上角「按今日选股生成模拟组合」：按当前策略的选股结果，用 {{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元总资金 —— 按推荐优先级逐只先买 1 手铺底（钱够就买、不固定只数），剩余按评分加权加仓（单只上限 {{ state.paperSim.maxWeightPct }}%、尽量留 {{ state.paperSim.cashReservePct }}% 现金），
        自动生成市价 / 限价 / 突破委托；之后每次刷新都会检查挂单是否触发、自动止损/止盈，并更新总资产、浮动盈亏与资金流水。
      </p>
    </div>

    <section class="card" v-if="curvePoints.length >= 2">
      <header class="card-head">
        <h3>资产变动曲线</h3>
        <span class="muted">按日快照的总资产收益率（同花顺「资产分析」口径）</span>
      </header>
      <CurveChart :points="curvePoints" />
    </section>

    <!-- 持仓 -->
    <section class="card" v-if="view.holdings.length">
      <header class="card-head">
        <h3>持仓 <span class="chip">{{ view.holdings.length }} 只</span></h3>
        <span class="muted">成本 = 移动加权平均（含买入费用）· 浮动盈亏按最新价</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>股票</th>
              <th class="r">持仓（股）</th>
              <th class="r">成本价</th>
              <th class="r">现价</th>
              <th class="r">市值</th>
              <th class="r">浮动盈亏</th>
              <th class="r">盈亏比例</th>
              <th class="r">占比</th>
              <th class="r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="h in view.holdings" :key="h.symbol">
              <td>
                <button class="link-btn" @click="openDetail(h.symbol)">{{ h.name || h.code }}</button>
                <br /><small class="num muted">{{ h.code }}{{ h.hasQuote ? '' : ' · 无行情按成本价' }}</small>
              </td>
              <td class="r num">{{ fmtNumber(h.shares, 0) }}</td>
              <td class="r num">{{ h.avgCost.toFixed(3) }}</td>
              <td class="r"><LiveNum :value="h.price" :digits="2" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r"><LiveNum :value="h.marketValue" :digits="2" /></td>
              <td class="r"><LiveNum kind="signed" :value="h.unrealized" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r"><LiveNum kind="pct" :value="h.unrealizedPct" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r num">{{ h.weight.toFixed(1) }}%</td>
              <td class="r"><button class="btn btn-ghost btn-sm" @click="sellPaperPosition(h.symbol)">按现价卖出</button></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="closed-row" v-if="view.closed.length">
        <span class="muted">已清仓：</span>
        <span v-for="c in view.closed" :key="c.symbol" class="closed-item">
          {{ c.name || c.code }} <b class="num" :class="pnlTone(c.realized)">{{ fmtSignedMoney(c.realized) }}</b>
        </span>
      </div>
    </section>

    <!-- 委托挂单 -->
    <section class="card" v-if="pendingOrders.length">
      <header class="card-head">
        <h3>委托挂单 <span class="chip">{{ pendingOrders.length }} 笔</span></h3>
        <span class="muted">刷新行情时自动检查：限价单「现价 ≤ 挂单价」成交，突破单「现价 ≥ 触发价」成交</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>股票</th>
              <th>委托</th>
              <th class="r">触发价</th>
              <th class="r">现价</th>
              <th class="r">距触发</th>
              <th class="r">数量</th>
              <th class="r">预算</th>
              <th>条件 · 止损 · 目标</th>
              <th class="r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in pendingOrders" :key="o.id">
              <td>
                <button class="link-btn" @click="openDetail(o.symbol)">{{ o.name || o.code }}</button>
                <br /><small class="num muted">{{ o.code }}</small>
              </td>
              <td>{{ typeLabel[o.orderType] || o.orderType }}<br /><small class="muted">{{ o.stanceLabel }}</small></td>
              <td class="r num">{{ Number(o.triggerPrice).toFixed(2) }}</td>
              <td class="r"><LiveNum v-if="priceOf(o.symbol) != null" :value="priceOf(o.symbol)" :digits="2" /><span v-else class="num">—</span></td>
              <td class="r num">{{ distText(o) }}</td>
              <td class="r num">{{ fmtNumber(o.qty, 0) }}</td>
              <td class="r num">{{ fmtNumber(o.budget, 0) }}</td>
              <td>
                <small class="muted">
                  {{ o.reason }}<template v-if="o.stopLoss"> · 止损 {{ o.stopLoss }}</template>
                  <template v-if="o.targets?.length"> · 目标 {{ o.targets.join(' / ') }}</template>
                </small>
              </td>
              <td class="r"><button class="btn btn-ghost btn-sm" @click="cancelPaperOrder(o.id)">撤单</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 资金流水（含成交流水） -->
    <section class="card" v-if="ledger.length">
      <header class="card-head">
        <h3>资金流水</h3>
        <span class="muted">期初资金 → 每笔成交的资金变动与余额（同花顺「资金流水」口径）</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>业务</th>
              <th>股票</th>
              <th class="r">成交价 × 数量</th>
              <th class="r">成交金额</th>
              <th class="r">手续费</th>
              <th class="r">资金变动</th>
              <th class="r">余额</th>
              <th>备注</th>
              <th class="r"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in ledger" :key="e.key">
              <td class="num">{{ e.date || '—' }}</td>
              <td>{{ e.label }}</td>
              <td>{{ e.name || e.symbol || '—' }}</td>
              <td class="r num">{{ e.price == null ? '—' : `${e.price.toFixed(2)} × ${fmtNumber(e.qty, 0)}` }}</td>
              <td class="r num">{{ e.price == null ? '—' : fmtNumber(e.amount) }}</td>
              <td class="r num">{{ e.fee ? fmtNumber(e.fee) : '—' }}</td>
              <td class="r num" :class="pnlTone(e.change)">{{ fmtSignedMoney(e.change) }}</td>
              <td class="r num">{{ fmtNumber(e.balance) }}</td>
              <td><small class="muted">{{ e.note }}</small></td>
              <td class="r">
                <button v-if="e.type !== 'in'" class="icon-btn danger" aria-label="删除这条模拟成交" @click="removePaperTrade(e.key)">
                  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                    <path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="fineprint">费用口径：佣金万 2.5（双向，最低 5 元）+ 印花税 0.05%（仅卖出）+ 过户费 0.001%（双向）；买入资金变动 = −(成交金额 + 手续费)，卖出 = 成交金额 − 手续费。</p>
    </section>

    <!-- 未参与 -->
    <details class="card" v-if="skippedOrders.length">
      <summary>今日未参与的候选（{{ skippedOrders.length }} 只）：为什么没买</summary>
      <ul class="skip-list">
        <li v-for="o in skippedOrders" :key="o.id">
          <b>{{ o.name || o.code }}</b> <span class="muted">{{ o.reason }}</span>
        </li>
      </ul>
    </details>
  </section>
</template>
