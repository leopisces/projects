<script setup>
import { computed } from 'vue'
import { backtestState, runBacktestNow, screenState, state, paperValidation, openDetail, showToast } from '../store.js'
import { fmtPct, fmtSignedMoney, fmtTime, pnlTone, fmtNumber } from '../lib/format.js'

const data = computed(() => backtestState.data)
const summary = computed(() => data.value?.summary || null)
const trades = computed(() => (data.value?.trades || []).slice(0, 12))

async function run() {
  const symbols = (screenState.rows || []).slice(0, 10).map((r) => r.symbol)
  if (!symbols.length) {
    showToast('先在「选股」页拿到候选，再回来回测', 'warn')
    return
  }
  await runBacktestNow({ symbols, horizon: 20, pending: 5 })
}
</script>

<template>
  <section class="card">
    <header class="card-head">
      <h3>历史回测 <span class="muted">（过去一年日 K 逐日回放同一套买卖点规则，无未来数据）</span></h3>
      <div class="view-actions">
        <button class="btn btn-primary btn-sm" :disabled="backtestState.loading" @click="run">
          {{ backtestState.loading ? '回测中…' : '回测今日候选（前 10 只）' }}
        </button>
      </div>
    </header>

    <p class="muted" v-if="!data">
      回测会用每只候选近一年（约 250 根）日 K：信号日只用当日及之前的 K 线算买卖点（回踩到位→次日开盘买；等回踩→挂限价 5 天；等突破→挂压力位 5 天），
      持仓按「止损清仓 / 到目标 1 减半 / 到目标 2 清仓 / 满 20 交易日到期」退出，含双边费用；最后与上证指数同期涨跌对比。
    </p>
    <p class="error-box" v-if="backtestState.error">回测失败：{{ backtestState.error }}</p>

    <template v-if="data && summary">
      <p class="bt-verdict">{{ data.verdict }}</p>
      <div class="kpi-row">
        <div class="kpi"><span>交易笔数</span><b class="num">{{ summary.count }}</b></div>
        <div class="kpi"><span>胜率</span><b class="num">{{ summary.winRate == null ? '—' : summary.winRate + '%' }}</b></div>
        <div class="kpi"><span>平均收益 / 笔</span><b class="num" :class="pnlTone(summary.avgRet)">{{ summary.avgRet == null ? '—' : fmtPct(summary.avgRet) }}</b></div>
        <div class="kpi"><span>盈亏比</span><b class="num">{{ summary.payoff ?? '—' }}</b></div>
        <div class="kpi"><span>平均持有</span><b class="num">{{ summary.avgDays ?? '—' }} 天</b></div>
        <div class="kpi"><span>按笔复利累计</span><b class="num" :class="pnlTone(summary.compoundPct)">{{ fmtPct(summary.compoundPct) }}</b></div>
        <div class="kpi"><span>最好 / 最差</span><b class="num">{{ fmtPct(summary.best) }} / {{ fmtPct(summary.worst) }}</b></div>
        <div class="kpi" v-if="data.benchmark">
          <span>同期 {{ data.benchmark.name }}</span>
          <b class="num" :class="pnlTone(data.benchmark.retPct)">{{ fmtPct(data.benchmark.retPct) }}</b>
        </div>
      </div>

      <h4>按买入时机</h4>
      <div class="table-wrap" v-if="summary.byStance.length">
        <table class="data-table">
          <thead>
            <tr><th>买入时机</th><th class="r">笔数</th><th class="r">胜</th><th class="r">负</th><th class="r">胜率</th><th class="r">平均收益</th><th class="r">区间合计</th></tr>
          </thead>
          <tbody>
            <tr v-for="g in summary.byStance" :key="g.stance">
              <td>{{ g.label }}</td>
              <td class="r num">{{ g.count }}</td>
              <td class="r num">{{ g.wins }}</td>
              <td class="r num">{{ g.losses }}</td>
              <td class="r num">{{ g.winRate == null ? '—' : g.winRate + '%' }}</td>
              <td class="r num" :class="pnlTone(g.avgRet)">{{ g.avgRet == null ? '—' : fmtPct(g.avgRet) }}</td>
              <td class="r num" :class="pnlTone(g.sumRet)">{{ fmtPct(g.sumRet) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h4>最近 {{ trades.length }} 笔（共 {{ summary.count }} 笔）</h4>
      <div class="table-wrap" v-if="trades.length">
        <table class="data-table">
          <thead>
            <tr><th>股票</th><th>信号日</th><th>买入（次日）</th><th>卖出</th><th class="r">持有</th><th>退出</th><th class="r">收益</th></tr>
          </thead>
          <tbody>
            <tr v-for="(t, i) in trades" :key="t.symbol + t.entryDate + i">
              <td><button class="link-btn" @click="openDetail(t.symbol)">{{ t.name || t.symbol }}</button><br /><small class="muted">{{ t.stanceLabel }}</small></td>
              <td class="num">{{ t.signalDate }}</td>
              <td class="num">{{ t.entryDate }} · {{ Number(t.entryPrice).toFixed(2) }}</td>
              <td class="num">{{ t.exitDate }} · {{ Number(t.exitPrice).toFixed(2) }}</td>
              <td class="r num">{{ t.days }} 天</td>
              <td>{{ t.exitReason }}<small class="muted" v-if="t.halfDone"> · 已减半</small></td>
              <td class="r num" :class="pnlTone(t.retPct)"><b>{{ fmtPct(t.retPct) }}</b></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted" v-else>这段时间没有触发买卖点信号。</p>

      <p class="fineprint">
        回测口径：单只单笔（不叠加）；OHLC 日线近似（同日既破止损又到目标 → 保守按止损）；不计涨跌停买不到 / 停牌 / 滑点；费用 = 佣金万 2.5（最低 5 元）+ 卖出印花税 0.05% + 过户费 0.001%。
        历史表现不代表未来 —— 回测是用来「否掉明显不行的规则」的，不是用来预测收益的。{{ data.updatedAt ? ` 回测时间 ${fmtTime(data.updatedAt)}。` : '' }}
      </p>
    </template>
  </section>
</template>
