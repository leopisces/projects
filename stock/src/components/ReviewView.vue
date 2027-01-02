<script setup>
import Icon from './Icon.vue'
import { computed } from 'vue'
import CurveChart from './CurveChart.vue'
import SectionHead from './SectionHead.vue'
import TweenNum from './TweenNum.vue'
import InfoTip from './InfoTip.vue'
import StrategyPanel from './StrategyPanel.vue'
import BacktestPanel from './BacktestPanel.vue'
import FailuresPanel from './FailuresPanel.vue'
import { state, reviews, loadReviews, downloadBackup, importBackup, showToast, paperSummary as paperAcct, paperValidation, paperAdvice, setAutoEvolve, runEvolutionNow } from '../store.js'
import { fmtPct, fmtTime, pnlTone, fmtSignedMoney, fmtNumber } from '../lib/format.js'

const stats = computed(() => reviews.stats || {})
const fc = computed(() => reviews.stats?.forecast || { n: 0 })
const evo = computed(() => state.autoEvolve || { enabled: true, lastRunDate: '', log: [] })
const evoLog = computed(() => evo.value.log || [])
const evoLast = computed(() => evoLog.value[evoLog.value.length - 1] || null)
const signedPct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2)) // 不带 %：模板里自己写
function onEvolveToggle(e) {
  setAutoEvolve(!!e.target.checked)
}
function onEvolveNow() {
  runEvolutionNow()
}
const tags = computed(() => (reviews.stats?.byTag || []).filter((t) => t.closed > 0 || t.total > 0))
const versions = computed(() => [...(reviews.stats?.byVersion || [])].sort((a, b) => b.version - a.version))
const historyNote = (v) => state.strategyHistory.find((h) => h.version === v)?.note || ''

async function onImport(e) {
  const file = e.target.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    importBackup(text)
  } catch (err) {
    showToast(err?.message || '导入失败', 'warn', 3200)
  } finally {
    e.target.value = ''
  }
}
</script>

<template>
  <section class="view ed-page">
    <SectionHead no="05" label="复盘校准" icon="review">
      <template #right>
        <span class="num muted" v-if="reviews.updatedAt">回填 {{ fmtTime(reviews.updatedAt) }}</span>
        <button class="sp-refresh" :disabled="reviews.loading" @click="loadReviews({ force: true })"><Icon name="refresh" :size="14" />{{ reviews.loading ? '回填中…' : '用最新行情回填' }}</button>
      </template>
      <template #title>
        <template v-if="stats.closed">
          胜率 <b class="sec-num">{{ stats.winRate == null ? '—' : stats.winRate + '%' }}</b>，平均收益
          <b class="sec-num" :class="pnlTone(stats.avgRet)">{{ stats.avgRet == null ? '—' : fmtPct(stats.avgRet) }}</b>
        </template>
        <template v-else>还没有已结算样本<template v-if="stats.open">，跟踪中 {{ stats.open }} 条</template></template>
      </template>
      <p class="sec-lede">
        系统决策（预测台账）× 真实走势（日 K 线）逐条对账：胜率、平均收益、回撤、因子归因，再据此改策略并记版本。
        <InfoTip align="right" text="等权跟投曲线 = 把所有预测按记录日等权买入、按后续收盘价算的平均收益（不是你的真实账户收益）。样本量很小时统计噪声很大，别急着据此大改权重（过拟合风险）。" label="复盘口径" />
      </p>
    </SectionHead>

    <div v-if="reviews.error" class="error-box">复盘回填失败：{{ reviews.error }}</div>

    <div class="kpi-strip" v-if="reviews.loading && !reviews.stats?.total" aria-hidden="true">
      <div class="kpi-cell" v-for="i in 6" :key="'rk' + i">
        <span class="skel skel-label"></span>
        <b class="skel skel-big"></b>
        <span class="skel skel-meta"></span>
      </div>
    </div>
    <div class="kpi-strip" v-else>
      <div class="kpi-cell">
        <span class="k-label">已结算样本</span>
        <b class="k-val num"><TweenNum :value="stats.closed ?? 0" :delay="60" /></b>
        <span class="k-sub">跟踪中 {{ stats.open ?? 0 }} 条 · 共 {{ stats.total ?? 0 }} 条</span>
      </div>
      <div class="kpi-cell">
        <span class="k-label">胜率</span>
        <b class="k-val num"><TweenNum v-if="stats.winRate != null" :value="stats.winRate" suffix="%" :delay="110" /><template v-else>—</template></b>
        <span class="k-sub">赢 {{ stats.wins ?? 0 }} · 亏 {{ stats.losses ?? 0 }} · 平 {{ stats.flats ?? 0 }}</span>
      </div>
      <div class="kpi-cell">
        <span class="k-label">平均收益（已结算）</span>
        <b class="k-val num" :class="pnlTone(stats.avgRet)"><TweenNum v-if="stats.avgRet != null" kind="pct" :digits="2" :value="stats.avgRet" :delay="160" /><template v-else>—</template></b>
        <span class="k-sub">中位 {{ stats.medianRet == null ? '—' : fmtPct(stats.medianRet) }} · 最好 {{ stats.best == null ? '—' : fmtPct(stats.best) }} / 最差 {{ stats.worst == null ? '—' : fmtPct(stats.worst) }}</span>
      </div>
      <div class="kpi-cell">
        <span class="k-label">盈亏比</span>
        <b class="k-val num"><TweenNum v-if="stats.payoff != null" :digits="2" :value="stats.payoff" :delay="210" /><template v-else>—</template></b>
        <span class="k-sub">平均盈利 {{ stats.avgWin == null ? '—' : fmtPct(stats.avgWin) }} / 平均亏损 {{ stats.avgLoss == null ? '—' : fmtPct(stats.avgLoss) }}</span>
      </div>
      <div class="kpi-cell">
        <span class="k-label">平均最大回撤</span>
        <b class="k-val num" :class="pnlTone(stats.avgMaxDrawdown)"><TweenNum v-if="stats.avgMaxDrawdown != null" kind="pct" :digits="2" :value="stats.avgMaxDrawdown" :delay="260" /><template v-else>—</template></b>
        <span class="k-sub">平均期间最高 {{ stats.avgMaxGain == null ? '—' : fmtPct(stats.avgMaxGain) }} · 触目标 {{ stats.hitTargetRate == null ? '—' : stats.hitTargetRate + '%' }} / 触止损 {{ stats.hitStopRate == null ? '—' : stats.hitStopRate + '%' }}</span>
      </div>
      <div class="kpi-cell">
        <span class="k-label">跟踪中平均收益</span>
        <b class="k-val num" :class="pnlTone(stats.openAvgRet)"><TweenNum v-if="stats.openAvgRet != null" kind="pct" :digits="2" :value="stats.openAvgRet" :delay="310" /><template v-else>—</template></b>
        <span class="k-sub">{{ stats.open ?? 0 }} 条尚未到期（观察期默认 20 交易日）</span>
      </div>
    </div>

    <section class="blk">
      <header class="blk-head">
        <h3>等权跟投净值曲线</h3>
        <span class="blk-note">把所有预测按记录日等权买入、按后续收盘价算的平均收益（不是你的真实账户收益）</span>
      </header>
      <CurveChart :points="reviews.curve" />
      <p class="fineprint" v-if="reviews.curve.length">最新一天平均收益 {{ fmtPct(reviews.curve[reviews.curve.length - 1].retPct) }}，参与 {{ reviews.curve[reviews.curve.length - 1].active }} 条预测。</p>
    </section>

    <section class="blk">
      <header class="blk-head">
        <h3>策略校准建议</h3>
        <span class="blk-note">由归因统计自动生成；开者「系统自进化」会据此自动微调策略（可关）</span>
      </header>
      <ul class="suggest-list">
        <li v-for="(s, i) in reviews.suggestions" :key="i">{{ s }}</li>
      </ul>
    </section>

    <!-- 预测偏差（实际 − 预测）→ 喂给系统自进化 -->
    <section class="blk">
      <header class="blk-head">
        <h3>预测偏差校准 <span class="blk-note">（实际 − 预测；偏差就是调策略的依据）</span></h3>
        <span class="blk-note">{{ fc.n || 0 }} 个带走势判断的已结算样本</span>
      </header>
      <dl class="levels-grid num" v-if="fc.n">
        <div><dt>平均预测收益</dt><dd>{{ signedPct(fc.avgExpected) }}%</dd></div>
        <div><dt>平均实际收益</dt><dd>{{ signedPct(fc.avgActual) }}%</dd></div>
        <div><dt>平均偏差（实际−预测）</dt><dd :class="pnlTone(fc.avgErr)">{{ signedPct(fc.avgErr) }}%</dd></div>
        <div><dt>平均绝对偏差</dt><dd>{{ fmtNumber(fc.avgAbsErr, 2) }}%</dd></div>
        <div><dt>方向命中率</dt><dd>{{ fc.directionHitRate }}%</dd></div>
        <div><dt>区间覆盖率（≈68% 区间）</dt><dd>{{ fc.rangeCoverRate }}%</dd></div>
      </dl>
      <p v-if="fc.n">
        结论：<b>{{ fc.biasLabel }}</b> —— 偏差会喂给下面的系统自进化：偏乐观就把下次预测的预期收益打折（calibration.biasPct），
        实际总超出区间就把区间放宽（calibration.rangeScale），方向命中率低 / 盈亏比差就调权重与门槛。
      </p>
      <p class="muted" v-else>还没有带走势判断的已结算样本：先在「选股」或个股页点「记入预测」，等观察期走完自动结算就有偏差了。</p>
    </section>

    <!-- 系统自进化：反馈 → 自动微调策略 → 新版本 -->
    <section class="blk">
      <header class="blk-head">
        <h3>系统自进化 <span class="chip" :class="evo.enabled ? 'bull' : 'flat'">{{ evo.enabled ? '开 · 自动升级' : '关 · 只给建议' }}</span></h3>
        <label class="auto-trade-field" title="开：复盘出反馈就自动微调策略（预测校准 / 权重 / 门槛）并升版本；关：只给校准建议，手动改">
          <input type="checkbox" :checked="evo.enabled" @change="onEvolveToggle" aria-label="系统自进化" />
          <span>自动进化</span>
        </label>
      </header>
      <p class="view-sub">
        反馈源：预测台账（胜率 / 收益 / 盈亏比 / 回撤 / 因子标签归因 / 预测偏差）+ 模拟账户（按买入时机的已成交与盈亏）。
        触发后自动微调 <b>预测校准</b>（biasPct / rangeScale）、<b>因子权重</b>（±2）与 <b>准入门槛</b>（一次一格），存为新版本并重算选股 —— 可随时回退到历史版本。
      </p>
      <div class="view-actions">
        <button class="btn btn-ghost btn-sm" :disabled="reviews.loading" @click="onEvolveNow">立即按反馈进化一次</button>
      </div>
      <div v-if="evoLast">
        <h4>最近一次调整：v{{ evoLast.version }} <small class="muted">{{ fmtTime(evoLast.at) }} · {{ evoLast.source === 'manual' ? '手动触发' : '自动触发' }}</small></h4>
        <ul class="suggest-list">
          <li v-for="(c, i) in evoLast.changes" :key="i"><b>{{ c.label }}</b>：{{ c.from }} → {{ c.to }} —— {{ c.reason }}</li>
        </ul>
      </div>
      <p class="muted" v-else>还没有自动进化记录：预测样本到 5 个已结算，或模拟账户有 3 笔以上成交后，复盘时会自动触发。</p>
      <details v-if="evoLog.length > 1">
        <summary>进化历史（{{ evoLog.length }} 次）</summary>
        <ul class="suggest-list">
          <li v-for="r in [...evoLog].reverse()" :key="r.version + '-' + r.at">
            v{{ r.version }} · {{ fmtTime(r.at) }} · {{ r.source === 'manual' ? '手动' : '自动' }} · {{ r.changes.map((c) => c.label).join(' / ') }}
          </li>
        </ul>
      </details>
    </section>

    <section class="blk">
      <header class="blk-head">
        <h3>因子归因 <span class="blk-note">（带某个理由的预测，后来表现如何）</span></h3>
      </header>
      <div class="table-wrap" v-if="tags.length">
        <table class="data-table">
          <thead>
            <tr><th>标签</th><th>类型</th><th class="r">样本</th><th class="r">已结算</th><th class="r">胜率</th><th class="r">平均收益</th></tr>
          </thead>
          <tbody>
            <tr v-for="t in tags" :key="t.kind + t.key">
              <td>{{ t.label }}</td>
              <td><span class="tag" :class="t.kind === 'risk' ? 'warn' : 'up'">{{ t.kind === 'risk' ? '风险' : '优势' }}</span></td>
              <td class="r num">{{ t.total }}</td>
              <td class="r num">{{ t.closed }}</td>
              <td class="r num">{{ t.winRate == null ? '—' : t.winRate + '%' }}</td>
              <td class="r num" :class="pnlTone(t.avgRet)">{{ t.avgRet == null ? '—' : fmtPct(t.avgRet) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted" v-else>还没有可归因的样本：先在「选股」里记几条预测，等它们有后续走势。</p>
      <p class="fineprint">样本量很小时（&lt; 5 个）统计噪声很大，别急着据此大改权重 —— 这也是文献里反复提醒的过拟合风险（Novy-Marx &amp; Velikov, 2016）。</p>
    </section>

    <section class="blk">
      <header class="blk-head">
        <h3>按策略版本表现</h3>
        <span class="blk-note">改了策略之后，新版预测的表现能直接对比</span>
      </header>
      <div class="table-wrap" v-if="versions.length">
        <table class="data-table">
          <thead>
            <tr><th>版本</th><th>改动说明</th><th class="r">条数</th><th class="r">已结算</th><th class="r">胜率</th><th class="r">平均收益</th><th class="r">跟踪中平均</th></tr>
          </thead>
          <tbody>
            <tr v-for="v in versions" :key="v.version">
              <td class="num">v{{ v.version }}</td>
              <td>{{ historyNote(v.version) || '—' }}</td>
              <td class="r num">{{ v.total }}</td>
              <td class="r num">{{ v.closed }}</td>
              <td class="r num">{{ v.winRate == null ? '—' : v.winRate + '%' }}</td>
              <td class="r num" :class="pnlTone(v.avgRet)">{{ v.avgRet == null ? '—' : fmtPct(v.avgRet) }}</td>
              <td class="r num" :class="pnlTone(v.openAvgRet)">{{ v.openAvgRet == null ? '—' : fmtPct(v.openAvgRet) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted" v-else>还没有预测记录。</p>
    </section>

    <!-- 模拟账户验证：100 万模拟盘按买入时机 / 策略版本归因 → 策略改得对不对看这里 -->
    <section class="blk">
      <header class="blk-head">
        <h3>模拟账户验证 <span class="blk-note">（模拟盘按买入时机 / 策略版本归因 —— 验证策略、及时调整）</span></h3>
        <span class="muted num" v-if="paperAcct.capitalTotal">
          总资金 {{ fmtNumber(paperAcct.capitalTotal, 0) }} · 总资产 {{ fmtNumber(paperAcct.totalAssets) }} · 总收益率
          <b :class="pnlTone(paperAcct.returnPct)">{{ fmtPct(paperAcct.returnPct) }}</b>
        </span>
      </header>

      <p class="muted" v-if="!paperValidation.filledCount">
        模拟账户还没有成交 —— 去「模拟账户」点「按今日选股生成模拟组合」：按推荐优先级逐只 1 手铺底、余钱按评分加权加仓（资金少时买得起几只买几只），按买卖点下单，之后挂单触发 / 自动止损止盈都会记进这里。
      </p>

      <template v-else>
        <h4>按买入时机 <span class="muted">（哪种时机真的赚钱）</span></h4>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>买入时机</th><th class="r">已成交</th><th class="r">已清仓</th><th class="r">胜率</th><th class="r">已实现</th><th class="r">浮动</th><th class="r">合计盈亏</th></tr>
            </thead>
            <tbody>
              <tr v-for="g in paperValidation.byStance" :key="g.key">
                <td>{{ g.label }}</td>
                <td class="r num">{{ g.count }}</td>
                <td class="r num">{{ g.closed }}</td>
                <td class="r num">{{ g.winRate == null ? '—' : g.winRate + '%' }}</td>
                <td class="r num" :class="pnlTone(g.realized)">{{ fmtSignedMoney(g.realized) }}</td>
                <td class="r num" :class="pnlTone(g.unrealized)">{{ fmtSignedMoney(g.unrealized) }}</td>
                <td class="r num" :class="pnlTone(g.totalPnl)"><b>{{ fmtSignedMoney(g.totalPnl) }}</b></td>
              </tr>
            </tbody>
          </table>
        </div>

        <template v-if="paperValidation.byVersion.length > 1">
          <h4>按策略版本 <span class="muted">（改完策略之后，新版赚得更多还是更少）</span></h4>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>版本</th><th class="r">已成交</th><th class="r">已清仓</th><th class="r">胜率</th><th class="r">已实现</th><th class="r">浮动</th><th class="r">合计盈亏</th></tr>
              </thead>
              <tbody>
                <tr v-for="g in paperValidation.byVersion" :key="g.key">
                  <td class="num">{{ g.label }}</td>
                  <td class="r num">{{ g.count }}</td>
                  <td class="r num">{{ g.closed }}</td>
                  <td class="r num">{{ g.winRate == null ? '—' : g.winRate + '%' }}</td>
                  <td class="r num" :class="pnlTone(g.realized)">{{ fmtSignedMoney(g.realized) }}</td>
                  <td class="r num" :class="pnlTone(g.unrealized)">{{ fmtSignedMoney(g.unrealized) }}</td>
                  <td class="r num" :class="pnlTone(g.totalPnl)"><b>{{ fmtSignedMoney(g.totalPnl) }}</b></td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </template>

      <h4>来自模拟盘的校准建议</h4>
      <ul class="suggest-list">
        <li v-for="(s, i) in paperAdvice" :key="i">{{ s }}</li>
      </ul>
      <p class="fineprint">
        模拟盘口径：资金自适应（按推荐优先级逐只 1 手铺底 → 余钱按评分加权加仓，单只上限 20%、尽量留 5% 现金，小资金让出缓冲）；买入按买卖点（回踩到位市价 / 等回踩限价 / 等突破突破单）；卖出按规则自动执行（现价≤止损清仓 / ≥目标1 减半 / ≥目标2 清仓）；
        费用含佣金万 2.5（最低 5 元）、卖出印花税 0.05%、过户费 0.001%。归因只统计已成交的买单。
      </p>
    </section>

    <details class="blk ed-details">
      <summary>历史回测 <span class="blk-note">用过去一年日 K 回放同一套规则</span></summary>
      <BacktestPanel />
    </details>

    <details class="blk ed-details">
      <summary>失败案例与教训 <span class="blk-note">亏在哪、下次怎么避开</span></summary>
      <FailuresPanel />
    </details>

    <details class="blk ed-details">
      <summary>策略校准 <span class="blk-note">改权重 / 门槛 / 模板，存为新版本再对比</span></summary>
      <StrategyPanel />
    </details>

    <section class="blk">
      <header class="blk-head">
        <h3>数据备份</h3>
        <span class="blk-note">策略、预测台账、自选股、模拟账户只存在 PostgreSQL（stock 库），浏览器不留副本；换机器 / 重装前也可导出 JSON 备份</span>
      </header>
      <div class="backup-row">
        <button class="btn btn-ghost" @click="downloadBackup()">导出 JSON 备份</button>
        <label class="btn btn-ghost file-btn">
          导入 JSON
          <input type="file" accept="application/json,.json" @change="onImport" />
        </label>
        <span class="muted num">{{ state.predictions.length }} 条预测 · {{ state.watchlist.length }} 只自选 · 策略 v{{ state.strategy.version }}</span>
      </div>
      <p class="fineprint">导入是合并：预测按 id 去重、自选取并集、策略以文件里的为准。</p>
    </section>

    <p class="fineprint" v-if="reviews.updatedAt">回填时间 {{ fmtTime(reviews.updatedAt) }} · 价格数据：东方财富日 K（前复权）</p>
  </section>
</template>
