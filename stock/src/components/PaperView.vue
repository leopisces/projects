<script setup>
import Icon from './Icon.vue'
import { computed, onMounted, ref } from 'vue'
import CurveChart from './CurveChart.vue'
import SectionHead from './SectionHead.vue'
import TweenNum from './TweenNum.vue'
import InfoTip from './InfoTip.vue'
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
  autoTradeState,
  autoPaperTick,
  generateSimPortfolio,
  cancelPaperOrder,
  sellPaperPosition,
  removePaperTrade,
  clearPaperAccount,
  clearPaperLedger,
  orderTradingDay,
  setPaperSim,
  addPaperCapital,
  openDetail,
  screenState,
  loadScreen,
  showToast,
} from '../store.js'
import { orderDistance, todaySkippedOrders } from '../lib/sim.js'
import { FEE_RULES, feeBurden } from '../lib/paper.js'
import { fmtNumber, fmtMoney, fmtSignedMoney, fmtPct, pnlTone, fmtTime, fmtClock, round2 } from '../lib/format.js'
import { isMarketOpen, marketSession } from '../lib/market.js'
import { todayStr } from '../lib/format.js'

const view = computed(() => paperView.value)
const summary = computed(() => paperSummary.value)
const ledger = computed(() => paperLedger.value)
const day = computed(() => paperDayPnl.value)
const pendingOrders = computed(() => state.paperOrders.filter((o) => o.status === 'pending'))
/** 行情数据时间：/api/quotes 返回的快照/行情时间（localStorage 里没存的旧数据退回抓取时间） */
const quoteDataTime = computed(() => paperState.dataTime || paperState.updatedAt || 0)
/** 资金流水里除了期初注入还有没有别的记录（有才显示「清空流水」） */
const hasLedgerRecords = computed(() => (state.paperTrades?.length || 0) > 0 || (state.paperCapitalLog?.length || 0) > 0)
/** 收盘后 / 周末下的单算下一交易日生效（预埋单）—— 提示用 */
function preOrderTag(o) {
  const at = Number(o.createdAt) || 0
  if (!(at > 0)) return ''
  const d = new Date(at)
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return orderTradingDay(at) > dayStart ? '，预埋（下一交易日生效）' : ''
}
/** 今日未参与的候选：按代码去重（同一只多轮重新生成过只留最近一轮的原因）+ 只留今天的 —— 旧 localStorage 攒下来的重复 skipped 也不再多列 */
const skippedOrders = computed(() => todaySkippedOrders(state.paperOrders))
/** 候选池大（最多 100 只）时未参与列表会很长：只列推荐优先级最高的前 24 只，其余给总数 */
const SKIP_SHOW = 24
const skippedShown = computed(() => skippedOrders.value.slice(0, SKIP_SHOW))
const skippedRest = computed(() => Math.max(0, skippedOrders.value.length - skippedShown.value.length))
/** 小资金提示：佣金最低 5 元/笔 × 2 = 10 元，占本金 ≥ 1% 时点出来（1000 元 → 1%：费用门槛会把大部分机会拦掉） */
const feeBurdenNote = computed(() => {
  const b = feeBurden({ capitalTotal: state.paperSim.capitalTotal })
  if (!b || !b.warn) return ''
  return `本金 ${fmtNumber(state.paperSim.capitalTotal, 0)} 元偏小：佣金最低 ${FEE_RULES.minCommission} 元/笔，一买一卖光最低佣金就要 ${b.minRoundTrip} 元 = 本金的 ${b.pct}%（还没算印花税 0.05%、过户费 0.001%）→ 费用门槛会拦掉大部分机会；想认真验证策略，总资金建议 ≥ ${fmtNumber(b.suggestCapital, 0)} 元（最低佣金占本金 ≤ 0.5%）`
})
const filledCount = computed(() => state.paperOrders.filter((o) => o.status === 'filled').length)
const curvePoints = computed(() => state.paperSnapshots.map((s) => ({ date: s.date, retPct: s.returnPct })))
const hasAccount = computed(() => state.paperOrders.length > 0 || state.paperTrades.length > 0)

const capitalOptions = [100000, 500000, 1000000, 2000000, 5000000, 10000000]
const CAPITAL_MIN = 1000
const CAPITAL_MAX = 100000000
const capitalChip = (c) => (c >= 10000 ? `${fmtNumber(c / 10000, 0)} 万` : `${fmtNumber(c, 0)} 元`)
const MAX_POS_MIN = 1
const MAX_POS_MAX = 100
const typeLabel = { market: '市价，立即成交', limit: '限价（等回踩）', stop: '突破（等站上）' }

function priceOf(symbol) {
  return paperQuotes[symbol]?.price ?? null
}

function distText(o) {
  const d = orderDistance(o, priceOf(o.symbol))
  if (d == null) return '—'
  if (d <= 0) return '已到价'
  return `${o.orderType === 'stop' ? '还差 +' : '还等 -'}${d.toFixed(2)}%`
}

/**
 * 挂单为什么还没成交（一句话说清触发方向，避免把「现价低于触发价」误解成「应然现在买」）：
 *   突破单 stop：现价 < 触发价 = 还没站上压力位（右侧确认，不抄底）
 *   限价单 limit：现价 > 挂单价 = 还没回踩到买区
 */
function triggerHint(o) {
  const p = priceOf(o.symbol)
  const t = Number(o.triggerPrice)
  if (!(p > 0) || !(t > 0)) return ''
  if (o.orderType === 'stop' && p < t) {
    return `现价 ${fmtNumber(p, 2)} 还没站上 ${t.toFixed(2)} → 未触发；突破单是等价格站上确认突破的右侧买点，不是抄底。想现价买：先撤单 → 到个股页手动买入`
  }
  if (o.orderType === 'limit' && p > t) {
    return `现价 ${fmtNumber(p, 2)} 还没回踩到 ${t.toFixed(2)} → 未触发；限价单等跌到挂单价才买`
  }
  return ''
}

/** 最多只数：手输 1 ~ 100 只（默认 10）；调大超过当前候选池（默认 60 只）时重新拉选股（按新上限拉更多候选） */
function onMaxPositionsChange(event) {
  const raw = Number(event.target.value)
  if (!Number.isFinite(raw) || raw < MAX_POS_MIN || raw > MAX_POS_MAX) {
    showToast(`最多只数要在 ${MAX_POS_MIN} ~ ${MAX_POS_MAX} 只之间`, 'warn')
    event.target.value = state.paperSim.maxPositions
    return
  }
  const v = Math.round(raw)
  const prev = state.paperSim.maxPositions
  const res = setPaperSim({ maxPositions: v })
  if (res && res.ok === false) {
    event.target.value = prev
    return
  }
  if (v !== prev) {
    showToast(`最多只数已设为 ${v} 只`)
    if (v > screenState.rows.length) loadScreen()
  }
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
  const prev = state.paperSim.capitalTotal
  const res = setPaperSim({ capitalTotal: v })
  if (res && res.ok === false) {
    event.target.value = state.paperSim.capitalTotal
    return
  }
  if (v !== prev) showToast(`模拟总资金已设为 ${fmtNumber(v, 0)} 元（改成别 = 入金 / 出金）`)
}

function pickCapital(c) {
  const prev = state.paperSim.capitalTotal
  const res = setPaperSim({ capitalTotal: c })
  if (res && res.ok === false) return
  if (c !== prev) showToast(`模拟总资金已设为 ${fmtNumber(c, 0)} 元`)
}

// 追加资金（入金）：总资金 + 可用资金一起加，资金流水记真实一笔「追加资金」；自动买卖会把新资金买进去
const addAmount = ref(null)
function onAddCapital() {
  const amt = Number(addAmount.value)
  if (!(amt > 0)) {
    showToast('先填要追加的金额（元）', 'warn')
    return
  }
  const res = addPaperCapital(amt)
  if (res && res.ok) addAmount.value = null
}

async function onGenerate() {
  if (paperState.loading || screenState.loading) return
  await generateSimPortfolio({ capitalTotal: state.paperSim.capitalTotal, maxPositions: state.paperSim.maxPositions })
}

function onClear() {
  if (!window.confirm('清空模拟账户（所有成交、挂单、快照、追加资金记录）？')) return
  clearPaperAccount()
}

/** 清空资金流水：成交记录 + 追加资金记录 + 挂单 + 资产快照全清（总资金 / 最多只数 / 自动买卖开关等设置保留）→ 流水回到「期初资金注入 = 总资金」 */
function onClearLedger() {
  if (!window.confirm('清空资金流水（成交记录 + 追加资金记录 + 挂单 + 资产快照）？将与总资金一起重置为「期初资金注入 = 总资金」；总资金、最多只数、自动买卖开关等设置保留。')) return
  clearPaperLedger()
}

// 实时行情：交易时段每 5 秒轮询 /api/live；非交易时段每 30 秒（拿到的还是收盘价，标「已收盘」）
const liveOpen = computed(() => paperLive.marketOpen || isMarketOpen())
const liveAt = computed(() => paperLive.at || paperState.updatedAt)
/** 当前市况（盘前 / 集合竞价 / 上午交易中 / 午间休市 / 下午交易中 / 尾盘集合竞价 / 已收盘 / 周末休市） */
const session = computed(() => marketSession(liveAt.value || Date.now()))

// 自动买卖：默认开 —— 全局轮询（App.vue）每 5 秒刷行情、自动触发挂单、自动止损止盈、交易日自动找买点；这里只展示状态
const autoNote = computed(() => {
  const sim = state.paperSim
  if (!sim.autoTrade) return '已关闭（纯手动：要自己点「生成模拟组合」/「按现价卖出」）'
  if (autoTradeState.running) return '自动买卖执行中…'
  if (sim.autoDate === todayStr()) {
    return autoTradeState.note || `今日已自动买入（第 ${sim.autoRounds || 1} 轮）· 卖出回款后会自动再找买点（每天最多 3 轮）`
  }
  return '交易日 9:15 后自动按今日选股找买卖点买入；持仓到止损 / 目标自动卖出（保持页面开着就行，不用点任何按钮）'
})

function onAutoToggle(event) {
  const on = !!event.target.checked
  if (on) {
    // 重新打开：清掉今日已跑标记 → 下一个 tick 立即自动找买点
    setPaperSim({ autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 })
    showToast('自动买卖已打开：交易日 9:15 后自动找买卖点买入，持仓到止损/目标自动卖出', 'info', 3800)
    autoPaperTick()
  } else {
    setPaperSim({ autoTrade: false })
    showToast('自动买卖已关闭：改为手动点「按今日选股生成模拟组合」/「按现价卖出」', 'info', 3600)
  }
}

onMounted(() => {
  loadPaperQuotes()
  autoPaperTick()
})
</script>

<template>
  <section class="view ed-page">
    <SectionHead no="03" label="模拟账户" icon="paper">
      <template #right>
        <span class="live-tag warn" v-if="hasAccount && paperLive.error" :title="paperLive.error">
          <i class="live-dot" />实时行情不可用：{{ paperLive.error }}（已降级到缓存行情）
        </span>
        <span class="live-tag" :class="session.tone" v-else-if="hasAccount" :title="`当前市况：${session.label}${session.next ? `，下一节点 ${session.next.at} ${session.next.label}` : ''}（A 股交易时间表；下个交易日按跳周末推算，未接节假日日历）`">
          <i class="live-dot" />{{ session.label }}，{{ liveOpen ? '实时行情每 5 秒' : '收盘价（每 30 秒检查一次）' }}<template v-if="liveAt">，{{ fmtClock(liveAt) }}</template>
        </span>
        <button class="sp-refresh" :disabled="paperState.loading" @click="loadPaperQuotes({ force: true })"><Icon name="refresh" :size="14" />{{ paperState.loading ? '刷新中…' : '刷新行情' }}</button>
      </template>

      <template #title>
        <template v-if="hasAccount">总资产 <TweenNum class="sec-num" :value="summary.totalAssets" :digits="2" :duration="1100" /> 元</template>
        <template v-else>模拟账户还是空的</template>
      </template>

      <p class="sec-facts num" v-if="hasAccount">
        <span>总盈亏 <TweenNum kind="signed" :digits="2" :value="summary.totalPnl" /></span>
        <span>总收益率 <TweenNum kind="pct" :digits="2" :value="summary.returnPct" /></span>
        <span v-if="day">当日盈亏 <LiveNum kind="signed" :value="day.pnl" :tone="pnlTone(day.pnl)" />（{{ day.date }} vs {{ day.prevDate }}）</span>
      </p>

      <p class="sec-lede">
        用 {{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元模拟盘验证策略：买法资金自适应、默认全自动买卖、到目标 1 净赚不到本金 1% 的不做。
        <InfoTip
          align="right"
          :text="`资金自适应：按推荐优先级逐只先买 1 手铺底（买得起才买，不固定只数），剩余资金再按评分加权加仓（单只上限 ${state.paperSim.maxWeightPct}%、尽量留 ${state.paperSim.cashReservePct}% 现金；小资金自动让出缓冲）。
全自动：交易日 9:15 后自动按今日选股找买卖点下单（回踩到位→市价买；等回踩→挂限价；等突破→挂突破单；观望→不参与），挂单由行情自动触发成交，持仓按规则自动卖出（现价≤止损→清仓，≥目标1→减半止盈，≥目标2→清仓），卖出回款当天自动再找买点（最多 3 轮）。
费用门槛：到目标 1 扣掉往返手续费（佣金最低 5 元/笔 × 2 + 印花税 + 过户费）后净赚不到本金 1% 的，不买也不卖。
保持页面开着即可，不用点任何按钮；纯模拟，不接券商、不下单；交易时段每 5 秒自动刷新行情。`"
          label="模拟账户玩法"
        />
      </p>
      <p class="degrade-note" v-if="feeBurdenNote">{{ feeBurdenNote }}</p>
    </SectionHead>

    <!-- 工具条：总资金 / 最多只数 / 追加资金 / 自动买卖（细线一行，不占版面） -->
    <div class="pp-tools">
      <div class="pp-tools-row">
        <span class="pp-label">总资金</span>
        <input
          class="capital-input num"
          type="number"
          :value="state.paperSim.capitalTotal"
          :min="CAPITAL_MIN"
          :max="CAPITAL_MAX"
          step="10000"
          inputmode="numeric"
          aria-label="模拟总资金（元）"
          title="手动输入任意金额，或点右边常用金额；改总资金 = 入金 / 出金（会影响可用资金与总收益率）"
          @change="onCapitalChange"
          @keyup.enter="$event.target.blur()"
        />
        <span class="capital-chips" role="group" aria-label="常用总资金">
          <button
            v-for="c in capitalOptions"
            :key="c"
            class="sp-chip"
            :class="{ on: state.paperSim.capitalTotal === c }"
            @click="pickCapital(c)"
          >{{ capitalChip(c) }}</button>
        </span>
        <span class="pp-label">最多</span>
        <input
          class="capital-input num pp-narrow"
          type="number"
          :value="state.paperSim.maxPositions"
          :min="MAX_POS_MIN"
          :max="MAX_POS_MAX"
          step="1"
          inputmode="numeric"
          aria-label="最多只数（1~100）"
          title="只是「最多买几只」的上限（1~100）；实际买几只由资金和每只 1 手的价格自动决定"
          @change="onMaxPositionsChange"
          @keyup.enter="$event.target.blur()"
        />
        <span class="pp-label">只</span>
        <span class="capital-add" title="追加资金 = 入金：总资金和可用资金一起加，资金流水里记一笔「追加资金」（真实记录）；自动买卖会把新资金按今日选股买进去">
          <input
            class="capital-input num pp-narrow"
            type="number"
            min="1"
            step="1000"
            v-model.number="addAmount"
            placeholder="追加金额"
            aria-label="追加资金（元）"
            @keyup.enter="onAddCapital"
          />
          <button class="sp-chip" @click="onAddCapital">追加资金</button>
        </span>
      </div>
      <div class="pp-tools-row">
        <label class="auto-trade-field" title="开（默认）：一键都不用点 —— 交易日 9:15 后自动按今日选股找买卖点买入、行情自动触发挂单、持仓到止损/目标自动卖出、卖出回款后自动再找买点（当天最多 3 轮）。保持页面开着即可">
          <input type="checkbox" :checked="state.paperSim.autoTrade" @change="onAutoToggle" aria-label="自动买卖" />
          <span>自动买卖<b v-if="state.paperSim.autoTrade">：开</b><b v-else class="muted">：关</b></span>
        </label>
        <button
          class="sp-chip"
          :disabled="paperState.loading || screenState.loading"
          @click="onGenerate"
          title="自动买卖是默认开着的；这个按钮只是立即手动跑一次（等价于自动那一轮）"
        >{{ paperState.loading || screenState.loading ? '生成中…' : '立即按今日选股生成' }}</button>
        <button class="sp-clear" v-if="hasAccount" @click="onClear">清空模拟账户</button>
        <span class="auto-note" :class="{ on: state.paperSim.autoTrade }">{{ autoNote }}</span>
        <span class="muted num pp-meta" v-if="paperState.updatedAt" :title="`行情数据时间 ${fmtTime(quoteDataTime)}；本页最近一次抓取 ${fmtTime(paperState.updatedAt)}`">行情数据时间 {{ fmtTime(quoteDataTime) }}<template v-if="quoteDataTime && quoteDataTime !== paperState.updatedAt">（刷新 {{ fmtTime(paperState.updatedAt) }}）</template></span>
        <span class="muted pp-meta" v-if="filledCount">已成交 {{ filledCount }} 笔</span>
      </div>
    </div>

    <p class="error-box" v-if="paperState.error">模拟账户行情获取失败：{{ paperState.error }}</p>

    <!-- 资产总览（同花顺口径）：平铺细线数字带 -->
    <dl class="asset-facts num pp-facts" v-if="hasAccount">
      <div><dt>持仓市值</dt><dd><TweenNum :value="summary.marketValue" :digits="2" /></dd></div>
      <div><dt>可用资金</dt><dd><TweenNum :value="summary.cash" :digits="2" /></dd></div>
      <div><dt>持仓成本</dt><dd><TweenNum :value="summary.cost" :digits="2" /></dd></div>
      <div><dt>浮动盈亏</dt><dd><TweenNum kind="signed" :digits="2" :value="summary.unrealized" /></dd></div>
      <div><dt>已实现盈亏</dt><dd><TweenNum kind="signed" :digits="2" :value="summary.realized" /></dd></div>
      <div><dt>手续费合计</dt><dd>{{ fmtMoney(summary.fees) }}</dd></div>
      <div><dt>总资金</dt><dd>{{ fmtNumber(summary.capitalTotal) }}</dd></div>
      <div><dt>冻结资金 / 可用</dt><dd>{{ fmtNumber(summary.frozen) }} / {{ fmtNumber(summary.cash) }}</dd></div>
      <div><dt>持仓 / 挂单</dt><dd>{{ summary.positionCount }} 只 / {{ summary.pendingCount }} 笔</dd></div>
    </dl>

    <div v-else class="empty">
      <p>还没有成交：自动买卖默认开着，交易日 9:15 后会按今日选股用 {{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元找买卖点买入（先 1 手铺底，余钱按评分加权加仓）。</p>
      <p class="muted">也可以手动跑一次，或先「追加资金」把本金加上去。</p>
      <button class="btn btn-primary btn-sm" :disabled="paperState.loading || screenState.loading" @click="onGenerate">{{ paperState.loading || screenState.loading ? '生成中…' : '立即按今日选股生成' }}</button>
    </div>

    <!-- 持仓 -->
    <section class="blk" v-if="view.holdings.length">
      <header class="blk-head">
        <h3>持仓 <span class="chip">{{ view.holdings.length }} 只</span></h3>
        <span class="blk-note">成本为移动加权平均（含买入费用），浮动盈亏按最新价</span>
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
                <br /><small class="num muted">{{ h.code }}{{ h.hasQuote ? '' : '（无行情按成本价）' }}</small>
              </td>
              <td class="r num">{{ fmtNumber(h.shares, 0) }}</td>
              <td class="r num">{{ h.avgCost.toFixed(3) }}</td>
              <td class="r"><LiveNum :value="h.price" :digits="2" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r"><LiveNum :value="h.marketValue" :digits="2" /></td>
              <td class="r"><LiveNum kind="signed" :value="h.unrealized" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r"><LiveNum kind="pct" :value="h.unrealizedPct" :tone="pnlTone(h.unrealized)" /></td>
              <td class="r num">{{ h.weight.toFixed(1) }}%</td>
              <td class="r"><button class="sp-chip" @click="sellPaperPosition(h.symbol)">按现价卖出</button></td>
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
    <section class="blk" v-if="pendingOrders.length">
      <header class="blk-head">
        <h3>委托挂单 <span class="chip">{{ pendingOrders.length }} 笔</span><span class="chip" v-if="summary.frozen > 0" :title="`冻结资金 = 挂单预算合计（委托金额 + 手续费）；撤单 / 失效 / 成交后释放`">冻结 {{ fmtNumber(summary.frozen) }} 元</span></h3>
        <span class="blk-note">
          买入挂单冻结资金，当日有效，仅交易时段撮合
          <InfoTip
            align="right"
            text="真实规则：买入挂单冻结资金（委托金额 + 手续费，同一笔钱不能同时挂多单）；委托当日有效（15:00 收盘未成交自动失效）；仅 9:30–11:30 / 13:00–15:00 撮合成交；可撤单 9:15–9:20、9:30–11:30、13:00–14:57（9:20–9:30 锁单 / 静默期、午休、14:57–15:00 收盘竞价、非交易时段不可撤）；收盘后下的单为预埋，下一交易日生效。"
            label="挂单规则"
          />
        </span>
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
              <th>条件 / 止损 / 目标</th>
              <th class="r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in pendingOrders" :key="o.id">
              <td>
                <button class="link-btn" @click="openDetail(o.symbol)">{{ o.name || o.code }}</button>
                <br /><small class="num muted">{{ o.code }}，委托 {{ fmtClock(o.createdAt) }}{{ preOrderTag(o) }}</small>
              </td>
              <td>{{ typeLabel[o.orderType] || o.orderType }}<br /><small class="muted">{{ o.stanceLabel }}</small></td>
              <td class="r num">{{ Number(o.triggerPrice).toFixed(2) }}</td>
              <td class="r"><LiveNum v-if="priceOf(o.symbol) != null" :value="priceOf(o.symbol)" :digits="2" /><span v-else class="num">—</span></td>
              <td class="r num">{{ distText(o) }}</td>
              <td class="r num">{{ fmtNumber(o.qty, 0) }}</td>
              <td class="r num">{{ fmtNumber(o.budget, 0) }}</td>
              <td>
                <small class="muted">
                  {{ o.reason }}<template v-if="o.stopLoss">，止损 {{ o.stopLoss }}</template>
                  <template v-if="o.targets?.length">，目标 {{ o.targets.join(' / ') }}</template>
                </small>
                <br v-if="triggerHint(o)" />
                <small class="muted" v-if="triggerHint(o)">{{ triggerHint(o) }}</small>
              </td>
              <td class="r">
                <button
                  class="sp-chip"
                  @click="cancelPaperOrder(o.id)"
                  :title="session.canCancel ? '撤单（当前时段可撤）' : `当前不可撤单：${session.label}（可撤时段 9:15–9:20、9:30–11:30、13:00–14:57）`"
                >撤单</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 资金流水（含成交流水） -->
    <section class="blk" v-if="ledger.length">
      <header class="blk-head">
        <h3>资金流水</h3>
        <span class="blk-note">
          期初资金 → 追加资金 → 每笔买入 / 卖出的资金变动与余额（同花顺「资金流水」口径；最后一行余额 = 可用资金）
          <button class="sp-clear" v-if="hasLedgerRecords" @click="onClearLedger" title="清空资金流水：成交记录 + 追加资金记录 + 挂单 + 资产快照；总资金等设置保留">清空流水</button>
        </span>
      </header>
      <div class="table-wrap">
        <table class="data-table ledger-table">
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
              <td class="note-cell"><small class="muted">{{ e.note }}</small></td>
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

    <!-- 资产变动曲线 -->
    <section class="blk" v-if="curvePoints.length >= 2">
      <header class="blk-head">
        <h3>资产变动曲线</h3>
        <span class="blk-note">按日快照的总资产收益率（同花顺「资产分析」口径）</span>
      </header>
      <CurveChart :points="curvePoints" />
    </section>

    <!-- 未参与 -->
    <details class="blk ed-details" v-if="skippedOrders.length">
      <summary>今日未参与的候选 <span class="muted num">{{ skippedOrders.length }} 只</span> <span class="blk-note">为什么没买</span></summary>
      <ul class="skip-list">
        <li v-for="o in skippedShown" :key="o.id">
          <b>{{ o.name || o.code }}</b> <span class="muted">{{ o.reason }}</span>
        </li>
        <li v-if="skippedRest" class="skip-more muted">…还有 {{ skippedRest }} 只未参与（原因同类：1 手买不起 / 观望 / 同行业已满 / 没排上 / 费用门槛没过）</li>
      </ul>
    </details>
  </section>
</template>
