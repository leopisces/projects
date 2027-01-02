<script setup>
import Icon from './Icon.vue'
import { computed } from 'vue'
import SectionHead from './SectionHead.vue'
import TweenNum from './TweenNum.vue'
import InfoTip from './InfoTip.vue'
import { state, reviews, paperSummary, paperValidation, backtestState, failureInsight } from '../store.js'
import { SYSTEM, SYSTEM_STEPS, SYSTEM_DISCIPLINE, maxLossPerTradePct } from '../lib/system.js'
import { FACTORS, REFERENCES, REF_BY_ID, THRESHOLD_FIELDS, WEIGHT_FIELDS } from '../lib/screen.js'
import { fmtNumber, fmtPct, fmtSignedMoney, pnlTone } from '../lib/format.js'

const strategy = computed(() => state.strategy)
const papers = computed(() => REFERENCES.filter((r) => r.kind === 'paper'))
const books = computed(() => REFERENCES.filter((r) => r.kind === 'book' || r.kind === 'rule'))
const weightTotal = computed(() => WEIGHT_FIELDS.reduce((n, f) => n + (Number(strategy.value.weights[f.key]) || 0), 0))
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
</script>

<template>
  <section class="view ed-page">
    <SectionHead no="02" label="体系" icon="system" :title="`${SYSTEM.name} · v${SYSTEM.version}`">
      <template #right>
        <a class="sec-link" href="#sec-screen">选股</a>
        <a class="sec-link" href="#sec-paper">模拟账户</a>
        <a class="sec-link" href="#sec-review">复盘校准</a>
      </template>
      <p class="sec-lede">{{ SYSTEM.tagline }}</p>
      <p class="fineprint">{{ SYSTEM.disclaimer }}</p>
    </SectionHead>

    <!-- 当前生效的参数（和策略面板同一份） -->
    <section class="blk">
      <header class="blk-head">
        <h3>当前生效的参数 <span class="chip">策略 v{{ strategy.version }}</span></h3>
        <span class="blk-note">改参数去「05 复盘校准 → 策略校准」，每次只改一个变量并存新版本</span>
      </header>
      <div class="sys-params">
        <div class="sys-weights">
          <h4>因子权重 <span class="blk-note">合计 {{ weightTotal }}</span></h4>
          <ul class="w-bars">
            <li v-for="f in WEIGHT_FIELDS" :key="f.key">
              <span class="w-name">{{ f.label }}</span>
              <span class="w-track" aria-hidden="true"><i :style="{ '--w': Math.max(0, Math.min(1, (Number(strategy.weights[f.key]) || 0) / 40)) }"></i></span>
              <b class="w-val num">{{ strategy.weights[f.key] }}</b>
            </li>
          </ul>
        </div>
        <div class="sys-gates">
          <h4>准入门槛</h4>
          <ul class="gate-grid num">
            <li v-for="f in THRESHOLD_FIELDS" :key="f.key">
              <b>{{ strategy.thresholds[f.key] }}<small>{{ f.unit }}</small></b>
              <span>{{ f.label }}</span>
            </li>
          </ul>
        </div>
        <div class="sys-budget">
          <h4>资金与风险预算</h4>
          <ul class="sys-list num">
            <li><span>模拟总资金</span><b>{{ fmtNumber(state.paperSim.capitalTotal, 0) }} 元</b></li>
            <li><span>单只上限</span><b>{{ state.paperSim.maxWeightPct }}%</b></li>
            <li><span>预留现金</span><b>{{ state.paperSim.cashReservePct }}%</b></li>
            <li><span>最多持仓</span><b>{{ state.paperSim.maxPositions }} 只</b></li>
            <li><span>单笔最大亏损</span><b>≈ {{ riskPct }}%（上限 {{ SYSTEM.trade.maxRiskPerTradePct }}%）</b></li>
            <li><span>观察期 / 挂单期</span><b>{{ SYSTEM.trade.horizonDays }} / {{ SYSTEM.trade.pendingDays }} 交易日</b></li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 体系五步：编号阶梯（本栏目签名细节） -->
    <section class="blk">
      <header class="blk-head">
        <h3>体系五步</h3>
        <span class="blk-note">从选股到复盘的顺序，跳一步都不行</span>
      </header>
      <ol class="sys-steps">
        <li class="sys-step" v-for="(step, i) in SYSTEM_STEPS" :key="step.id">
          <span class="sys-step-no num" aria-hidden="true">{{ String(i + 1).padStart(2, '0') }}</span>
          <div class="sys-step-body">
            <h3>{{ step.title }} <small class="muted">{{ step.subtitle }}</small></h3>
            <details class="sys-step-points">
              <summary>要点 <span class="num">{{ step.points.length }}</span> 条</summary>
              <ul class="sys-points">
                <li v-for="(p, j) in step.points" :key="j">{{ p }}</li>
              </ul>
            </details>
          </div>
        </li>
      </ol>
    </section>

    <!-- 体系体检：三本账 + 失败样本 -->
    <section class="blk">
      <header class="blk-head">
        <h3>体系体检</h3>
        <span class="blk-note">
          三本账 + 失败样本：策略现在还灵不灵、有没有在重复犯错
          <InfoTip
            align="right"
            text="三本账 = 预测台账（系统决策对账）+ 模拟账户（策略真金模拟）+ 历史回测（过去一年日 K 回放），再加一本失败案例库。哪本账都不好看，就说明该改策略了 —— 去「05 复盘校准」。"
            label="体系体检口径"
          />
        </span>
      </header>
      <div class="kpi-strip">
        <div class="kpi-cell">
          <span class="k-label">① 预测台账</span>
          <b class="k-val num"><TweenNum :value="health.predClosed" :delay="80" /> 笔已结算</b>
          <span class="k-sub">胜率 {{ health.predWinRate == null ? '—' : health.predWinRate + '%' }} · 平均 {{ reviews.stats?.avgRet == null ? '—' : fmtPct(reviews.stats.avgRet) }}</span>
        </div>
        <div class="kpi-cell">
          <span class="k-label">② 模拟账户</span>
          <b class="k-val num" :class="pnlTone(health.paperReturn)"><TweenNum kind="pct" :digits="2" :value="health.paperReturn" :delay="150" /></b>
          <span class="k-sub">已成交 {{ health.paperFilled }} 只 · 总资产 {{ fmtNumber(health.paperAssets, 0) }} / 总资金 {{ fmtNumber(paperSummary.capitalTotal, 0) }}（{{ fmtSignedMoney(paperSummary.totalPnl) }}）</span>
        </div>
        <div class="kpi-cell">
          <span class="k-label">③ 历史回测</span>
          <b class="k-val num">{{ health.btCount == null ? '还没跑' : `${health.btCount} 笔` }}<template v-if="health.btCount != null"> · 胜率 {{ health.btWinRate ?? '—' }}%</template></b>
          <span class="k-sub" v-if="health.btCount != null">同期上证指数 {{ fmtPct(health.btBench) }} · 去「05 复盘校准」跑回测</span>
          <span class="k-sub" v-else>到「05 复盘校准 → 历史回测」用过去一年日 K 回放同一套规则</span>
        </div>
        <div class="kpi-cell">
          <span class="k-label">④ 失败案例库</span>
          <b class="k-val num down"><TweenNum :value="health.failures" :delay="270" /> 笔失败</b>
          <span class="k-sub">{{ health.lessons }} 条教训 · 看「05 复盘校准 → 失败案例与教训」</span>
        </div>
      </div>
    </section>

    <!-- 纪律清单 -->
    <section class="blk">
      <header class="blk-head">
        <h3>纪律清单</h3>
        <span class="blk-note">照做就避开了大部分亏损来源</span>
      </header>
      <div class="sys-discipline">
        <div>
          <h4>要做</h4>
          <ul class="sys-points sys-do"><li v-for="(d, i) in SYSTEM_DISCIPLINE.do" :key="'d' + i">{{ d }}</li></ul>
        </div>
        <div>
          <h4>不要做</h4>
          <ul class="sys-points sys-dont"><li v-for="(d, i) in SYSTEM_DISCIPLINE.dont" :key="'x' + i">{{ d }}</li></ul>
        </div>
      </div>
    </section>

    <!-- 文献与教材依据（默认收起：一屏只留结论，依据想看再展开） -->
    <section class="blk">
      <details class="ed-details">
        <summary>
          文献与教材依据
          <span class="muted num">{{ papers.length }} 篇论文 + {{ books.length }} 本教材 / 规则</span>
          <span class="blk-note">每条都对应体系里的一条规则</span>
        </summary>

        <h4>因子 → 依据</h4>
        <ul class="factor-list refs-box-plain">
          <li v-for="f in FACTORS" :key="f.id">
            <div class="factor-head"><b>{{ f.label }}</b><span class="muted">{{ f.note }}</span></div>
            <div class="factor-refs">
              <span v-for="rid in f.refs" :key="rid" class="ref-link" :title="REF_BY_ID[rid]?.cite">{{ REF_BY_ID[rid]?.short || rid }}</span>
            </div>
          </li>
        </ul>

        <details class="book-details">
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
          「用在哪」一栏就是这条文献 / 教材经验对应到体系的哪条规则 —— 规则不是拍脑袋定的。
        </p>
      </details>
    </section>
  </section>
</template>
