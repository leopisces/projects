<script setup>
import { computed } from 'vue'
import { state, reviews, paperSummary, paperValidation, backtestState, failureInsight, ui } from '../store.js'
import { SYSTEM, SYSTEM_STEPS, SYSTEM_DISCIPLINE, maxLossPerTradePct } from '../lib/system.js'
import { FACTORS, REFERENCES, REF_BY_ID, THRESHOLD_FIELDS, WEIGHT_FIELDS } from '../lib/screen.js'
import { fmtNumber, fmtPct, fmtSignedMoney, pnlTone } from '../lib/format.js'

const strategy = computed(() => state.strategy)
const papers = computed(() => REFERENCES.filter((r) => r.kind === 'paper'))
const books = computed(() => REFERENCES.filter((r) => r.kind === 'book' || r.kind === 'rule'))
const riskPct = computed(() => maxLossPerTradePct({ maxWeightPct: state.paperSim.maxWeightPct, stopDistancePct: SYSTEM.trade.stopDistancePct }))

const health = computed(() => ({
  predClosed: reviews.stats?.closed ?? 0,
  predWinRate: reviews.stats?.winRate ?? null,
  paperAssets: paperSummary.value.totalAssets,
  paperReturn: paperSummary.value.returnPct,
  paperFilled: paperValidation.value.filledCount,
  btCount: backtestState.data?.summary?.count ?? null,
  btWinRate: backtestState.data?.summary?.winRate ?? null,
  btBench: backtestState.data?.benchmark?.retPct ?? null,
  failures: failureInsight.value.summary.count,
  lessons: failureInsight.value.lessons.length,
}))

function go(tab) {
  ui.tab = tab
}
</script>

<template>
  <section class="view">
    <header class="view-head">
      <div>
        <h2>{{ SYSTEM.name }} <span class="chip">v{{ SYSTEM.version }}</span></h2>
        <p class="view-sub">{{ SYSTEM.tagline }}</p>
        <p class="fineprint">{{ SYSTEM.disclaimer }}</p>
      </div>
      <div class="view-actions">
        <button class="btn btn-ghost btn-sm" @click="go('screen')">去选股</button>
        <button class="btn btn-ghost btn-sm" @click="go('paper')">模拟账户</button>
        <button class="btn btn-ghost btn-sm" @click="go('review')">复盘校准</button>
      </div>
    </header>

    <!-- 当前生效的参数（和策略面板同一份） -->
    <section class="card">
      <header class="card-head">
        <h3>当前生效的参数 <span class="chip">策略 v{{ strategy.version }}</span></h3>
        <span class="muted">改参数去「复盘校准 → 策略校准」，每次只改一个变量并存新版本</span>
      </header>
      <div class="sys-params">
        <div>
          <h4>因子权重</h4>
          <ul class="sys-list num">
            <li v-for="f in WEIGHT_FIELDS" :key="f.key"><span>{{ f.label }}</span><b>{{ strategy.weights[f.key] }}</b></li>
          </ul>
        </div>
        <div>
          <h4>准入门槛</h4>
          <ul class="sys-list num">
            <li v-for="f in THRESHOLD_FIELDS" :key="f.key"><span>{{ f.label }}</span><b>{{ strategy.thresholds[f.key] }}{{ f.unit }}</b></li>
          </ul>
        </div>
        <div>
          <h4>资金与风险预算</h4>
          <ul class="sys-list num">
            <li><span>模拟总资金</span><b>{{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元</b></li>
            <li><span>单只上限</span><b>{{ state.paperSim.maxWeightPct }}%</b></li>
            <li><span>预留现金</span><b>{{ state.paperSim.cashReservePct }}%</b></li>
            <li><span>最多持仓</span><b>{{ state.paperSim.maxPositions }} 只</b></li>
            <li><span>单笔最大亏损</span><b>≈ {{ riskPct }}% 总资金（上限 {{ SYSTEM.trade.maxRiskPerTradePct }}%）</b></li>
            <li><span>观察期 / 挂单期</span><b>{{ SYSTEM.trade.horizonDays }} / {{ SYSTEM.trade.pendingDays }} 交易日</b></li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 体系五步 -->
    <div class="sys-steps">
      <section class="card sys-step" v-for="step in SYSTEM_STEPS" :key="step.id">
        <h3>{{ step.title }}</h3>
        <p class="muted">{{ step.subtitle }}</p>
        <ul class="sys-points">
          <li v-for="(p, i) in step.points" :key="i">{{ p }}</li>
        </ul>
      </section>
    </div>

    <!-- 体系体检：三本账 + 失败样本 -->
    <section class="card">
      <header class="card-head">
        <h3>体系体检 <span class="muted">（三本账 + 失败样本：策略现在还灵不灵、有没有在重复犯错）</span></h3>
      </header>
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="k-label">① 预测台账</span>
          <b class="k-val num">{{ health.predClosed }} 笔已结算</b>
          <span class="k-sub">胜率 {{ health.predWinRate == null ? '—' : health.predWinRate + '%' }} · 平均 {{ reviews.stats?.avgRet == null ? '—' : fmtPct(reviews.stats.avgRet) }}</span>
        </div>
        <div class="kpi-card">
          <span class="k-label">② 模拟账户（{{ fmtNumber(health.paperAssets, 0) }} 元）</span>
          <b class="k-val num" :class="pnlTone(health.paperReturn)">{{ fmtPct(health.paperReturn) }}</b>
          <span class="k-sub">已成交 {{ health.paperFilled }} 只 · 总资产 {{ fmtNumber(health.paperAssets, 0) }} / 总资金 {{ fmtNumber(paperSummary.capitalTotal, 0) }}（{{ fmtSignedMoney(paperSummary.totalPnl) }}）</span>
        </div>
        <div class="kpi-card">
          <span class="k-label">③ 历史回测</span>
          <b class="k-val num">{{ health.btCount == null ? '还没跑' : `${health.btCount} 笔 · 胜率 ${health.btWinRate ?? '—'}%` }}</b>
          <span class="k-sub" v-if="health.btCount != null">同期上证指数 {{ fmtPct(health.btBench) }} · 去「复盘校准」跑回测</span>
          <span class="k-sub" v-else>到「复盘校准 → 历史回测」用过去一年日 K 回放同一套规则</span>
        </div>
        <div class="kpi-card">
          <span class="k-label">④ 失败案例库</span>
          <b class="k-val num down">{{ health.failures }} 笔失败</b>
          <span class="k-sub">{{ health.lessons }} 条教训 · 看「复盘校准 → 失败案例与教训」</span>
        </div>
      </div>
    </section>

    <!-- 纪律清单 -->
    <section class="card">
      <header class="card-head">
        <h3>纪律清单 <span class="muted">（照做就避开了大部分亏损来源）</span></h3>
      </header>
      <div class="sys-discipline">
        <div>
          <h4>要做</h4>
          <ul class="sys-points"><li v-for="(d, i) in SYSTEM_DISCIPLINE.do" :key="'d' + i">{{ d }}</li></ul>
        </div>
        <div>
          <h4>不要做</h4>
          <ul class="sys-points"><li v-for="(d, i) in SYSTEM_DISCIPLINE.dont" :key="'x' + i">{{ d }}</li></ul>
        </div>
      </div>
    </section>

    <!-- 文献与教材依据 -->
    <section class="card">
      <header class="card-head">
        <h3>文献与教材依据 <span class="muted">（{{ papers.length }} 篇论文 + {{ books.length }} 本教材/规则 —— 每条都对应体系里的一条规则）</span></h3>
      </header>

      <h4>因子 → 依据</h4>
      <ul class="factor-list refs-box-plain">
        <li v-for="f in FACTORS" :key="f.id">
          <div class="factor-head"><b>{{ f.label }}</b><span class="muted">{{ f.note }}</span></div>
          <div class="factor-refs">
            <span v-for="rid in f.refs" :key="rid" class="ref-link" :title="REF_BY_ID[rid]?.cite">{{ REF_BY_ID[rid]?.short || rid }}</span>
          </div>
        </li>
      </ul>

      <details class="book-details" open>
        <summary>教材 / 规则（{{ books.length }}）：经验 → 落到哪条规则</summary>
        <ul class="ref-list">
          <li v-for="r in books" :key="r.id">
            <span><b>{{ r.short }}</b> — {{ r.cite }}</span>
            <em>{{ r.use }}</em>
          </li>
        </ul>
      </details>

      <details class="book-details">
        <summary>论文（{{ papers.length }}）</summary>
        <ul class="ref-list">
          <li v-for="r in papers" :key="r.id">
            <span>{{ r.cite }} <a v-if="r.doi" :href="'https://doi.org/' + r.doi" target="_blank" rel="noopener noreferrer">DOI: {{ r.doi }}</a></span>
            <em>{{ r.use }}</em>
          </li>
        </ul>
      </details>

      <p class="fineprint">
        出处核对：论文 DOI 用 Crossref 书目接口核对；教材以「作者 · 书名 · 出版社」引用（无 DOI）。
        「用在哪」一栏就是这条文献/教材经验对应到体系的哪条规则 —— 规则不是拍脑袋定的。
      </p>
    </section>
  </section>
</template>
