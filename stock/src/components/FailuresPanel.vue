<script setup>
import { computed } from 'vue'
import { failureInsight, openDetail } from '../store.js'
import { fmtPct, fmtSignedMoney, pnlTone } from '../lib/format.js'

const digest = computed(() => failureInsight.value)
const failures = computed(() => digest.value.failures)
const summary = computed(() => digest.value.summary)
const lessons = computed(() => digest.value.lessons)
const top = computed(() => failures.value.slice(0, 12))
</script>

<template>
  <section class="card">
    <header class="card-head">
      <h3>失败案例与教训 <span class="muted">（三本账里的亏损样本 → 归类 → 提炼教训）</span></h3>
      <span class="muted num" v-if="summary.count">
        共 {{ summary.count }} 笔失败 · 平均 {{ fmtPct(summary.avgLossPct) }}
      </span>
    </header>

    <p class="muted" v-if="!summary.count">
      还没有失败样本（预测台账亏损 / 模拟账户已清仓亏损 / 回测亏损交易）。这本身是好事 —— 但要记住：没有失败样本往往只是样本还少，继续记、继续跑。
    </p>

    <template v-else>
      <div class="kpi-row">
        <div class="kpi"><span>失败笔数</span><b class="num">{{ summary.count }}</b></div>
        <div class="kpi"><span>平均亏损</span><b class="num down">{{ fmtPct(summary.avgLossPct) }}</b></div>
        <div class="kpi"><span>最大单笔亏损</span><b class="num down">{{ fmtPct(summary.worst?.lossPct) }}</b></div>
        <div class="kpi"><span>来源</span><b class="num small">{{ Object.entries(summary.bySource).map(([k, v]) => `${k} ${v}`).join(' · ') }}</b></div>
      </div>

      <h4>教训（规则化提炼，样本 ≥ 3 才下结论）</h4>
      <ul class="suggest-list lesson-list">
        <li v-for="(t, i) in lessons" :key="i">{{ t }}</li>
      </ul>

      <h4>按买入时机 / 退出原因 / 风险标签</h4>
      <div class="table-wrap" v-if="summary.byStance.length || summary.byTag.length">
        <table class="data-table">
          <thead><tr><th>维度</th><th>类别</th><th class="r">笔数</th><th class="r">合计</th><th class="r">平均</th></tr></thead>
          <tbody>
            <tr v-for="g in summary.byStance" :key="'s' + g.stance">
              <td>买入时机</td>
              <td>{{ g.label }}</td>
              <td class="r num">{{ g.count }}</td>
              <td class="r num down">{{ fmtPct(g.sumPct) }}</td>
              <td class="r num down">{{ fmtPct(g.avgPct) }}</td>
            </tr>
            <tr v-for="g in summary.byTag" :key="'t' + g.label">
              <td>标签</td>
              <td>{{ g.label }}</td>
              <td class="r num">{{ g.count }}</td>
              <td class="r num down">{{ fmtPct(g.sumPct) }}</td>
              <td class="r num down">{{ fmtPct(g.avgPct) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h4>失败案例（亏得最多的前 {{ top.length }} 笔）</h4>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>来源</th><th>股票</th><th>日期</th><th class="r">亏损</th><th>原因</th><th>标签 / 时机</th></tr>
          </thead>
          <tbody>
            <tr v-for="(f, i) in top" :key="i">
              <td><span class="tag">{{ f.source }}</span></td>
              <td>
                <button class="link-btn" v-if="f.symbol" @click="openDetail(f.symbol)">{{ f.name || f.symbol }}</button>
                <span v-else>{{ f.name }}</span>
              </td>
              <td class="num">{{ f.date || '—' }}</td>
              <td class="r num down">
                <b>{{ fmtPct(f.lossPct) }}</b>
                <small class="muted" v-if="f.pnl != null"><br />{{ fmtSignedMoney(f.pnl) }}</small>
              </td>
              <td>{{ f.reason }}</td>
              <td><small class="muted">{{ f.stanceLabel || f.tags?.join(' · ') || '—' }}</small></td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="fineprint">
        口径：预测台账取「到期结算亏损」与「跟踪中浮亏 ≥ 5%」；模拟账户取「已清仓且已实现亏损」；历史回测取「亏损交易」（回测在「历史回测」卡片里跑一次后才会出现）。
        教训来自规则化归因（按买入时机、退出原因、风险标签计数），只作提示，不代替你的判断。
      </p>
    </template>
  </section>
</template>
