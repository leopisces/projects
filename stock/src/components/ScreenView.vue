<script setup>
import { computed, reactive, ref } from 'vue'
import StockRow from './StockRow.vue'
import { state, screenState, etfState, recommendState, loadScreen, loadEtf, loadRecommend, openDetail, loadPresetStrategy, saveStrategy, recordFromRow, hasPredictionToday, showToast, paperSummary } from '../store.js'
import { PRESETS, FACTORS, REFERENCES, REF_BY_ID } from '../lib/screen.js'
import { lotCost } from '../lib/sim.js'
import { QUICK_FILTERS, QUICK_TOGGLES, QUICK_INDUSTRY_KEY, defaultFilters, activeFilterCount, passQuickFilters, industriesOf } from '../lib/filters.js'
import { fmtTime, fmtNumber } from '../lib/format.js'

const showRefs = ref(false)
const stanceFilter = ref('all')
const budgetOnly = ref(false) // 只看买得起的（1 手 ≤ 模拟账户可用资金）
const market = ref('recommend') // 'recommend' = 综合推荐（A 股 + ETF 合并）；'a' = A 股因子选股；'etf' = ETF 池（技术面买卖点）
const strategy = computed(() => state.strategy)
const isEtf = computed(() => market.value === 'etf')
const isRecommend = computed(() => market.value === 'recommend')
const rows = computed(() => (isRecommend.value ? recommendState.rows : isEtf.value ? etfState.rows : screenState.rows) || [])
const meta = computed(() => (isRecommend.value ? recommendState.data : isEtf.value ? etfState : screenState.data) || {})
const loading = computed(() => (isRecommend.value ? recommendState.loading : isEtf.value ? etfState.loading : screenState.loading))
const errorMsg = computed(() => (isRecommend.value ? recommendState.error : isEtf.value ? etfState.error : screenState.error))

function switchMarket(m) {
  if (market.value === m) return
  market.value = m
  stanceFilter.value = 'all'
  if (m === 'etf' && !etfState.rows.length) loadEtf()
  if (m === 'a' && !screenState.rows.length) loadScreen()
  if (m === 'recommend' && !recommendState.rows.length) loadRecommend()
}

function reload() {
  if (isRecommend.value) loadRecommend()
  else if (isEtf.value) loadEtf()
  else loadScreen()
}

const STANCE_ORDER = ['buy_now', 'wait_pullback', 'left_watch', 'breakout_watch', 'avoid']

// 今日「买卖点时机」分布（回踩到位 / 等回踩 / 震荡超跌 / 等突破 / 观望）
const stanceCounts = computed(() => {
  const map = new Map()
  for (const r of rows.value) {
    const p = r.tech?.plan
    if (!p) continue
    const cur = map.get(p.stance) || { stance: p.stance, label: p.label, tone: p.tone, count: 0 }
    cur.count += 1
    map.set(p.stance, cur)
  }
  return STANCE_ORDER.map((k) => map.get(k)).filter(Boolean)
})

// 可支配额度（模拟账户可用资金）：1 手 = 100 股 + 买入费用；买不起的票再好也买不上 → 可筛「只看买得起的」
const cash = computed(() => Math.max(0, Number(paperSummary.value.cash) || 0))
const lotOf = (row) => lotCost(row?.price)
const affordableCount = computed(() => rows.value.filter((r) => { const c = lotOf(r); return c > 0 && c <= cash.value }).length)
const cheapestLot = computed(() => {
  const list = rows.value.map((r) => ({ row: r, cost: lotOf(r) })).filter((x) => x.cost > 0).sort((a, b) => a.cost - b.cost)
  return list[0] || null
})

// 条件筛选（前端即时筛，不改策略）：质量 / 成长 / 不追高 / 流动性 / 1 手成本 / 费用门槛 / 上升趋势 / 行业
const showFilters = ref(false)
const filters = reactive(defaultFilters())
const industryOptions = computed(() => industriesOf(rows.value))
const filterCount = computed(() => activeFilterCount(filters))
function resetFilters() {
  Object.assign(filters, defaultFilters())
}

// 保留原始排名（分数序），过滤只是隐藏
const visibleRows = computed(() => {
  let list = rows.value.map((row, i) => ({ row, rank: i + 1 }))
  if (budgetOnly.value) list = list.filter((x) => { const c = lotOf(x.row); return c > 0 && c <= cash.value })
  if (stanceFilter.value !== 'all') list = list.filter((x) => x.row.tech?.plan?.stance === stanceFilter.value)
  if (filterCount.value > 0) list = list.filter((x) => passQuickFilters(x.row, filters).ok)
  return list
})

function usePreset(p) {
  const next = loadPresetStrategy(p.id)
  saveStrategy(next, `套用模板：${p.name}`)
}

async function onPredict(row) {
  if (hasPredictionToday(row.symbol)) {
    showToast('这只股票今天已经记录过预测了', 'warn')
    return
  }
  try {
    await recordFromRow(row)
  } catch (e) {
    showToast(e?.message || '记录失败', 'warn')
  }
}
</script>

<template>
  <section class="view">
    <header class="view-head">
      <div>
        <h2>选股 <span class="chip">{{ isEtf ? 'ETF 池 · 技术面买卖点' : '策略 v' + strategy.version }}</span></h2>
        <p class="view-sub" v-if="isRecommend">
          <b>综合推荐 = A 股（因子选股）+ ETF（技术面买卖点）合并</b>：先看买入时机可执行性
          （回踩到位 &gt; 等回踩 &gt; 震荡超跌 &gt; 等突破 &gt; 观望），<b>同一时机档里 A 股（按评分）与 ETF（按成交额）交替排</b> ——
          两类都能进前排，不是只有股票。越靠前越推荐（不是推荐买入）。
        </p>
        <p class="view-sub" v-else-if="!isEtf">
          {{ strategy.name }}：按公开文献里的长期有效因子给全市场 A 股打分排队（不是推荐买入）。
          <b>排序 = 推荐优先级</b>：先看买入时机可执行性（回踩到位 &gt; 等回踩 &gt; 等突破 &gt; 震荡超跌），同档按综合评分降序，观望垫底 —— 越靠前越推荐。
        </p>
        <p class="view-sub" v-else>
          ETF 池（东财 ETF 板块按成交额取前 40 只）：ETF 没有财报与因子评分，改用<b>技术面买卖点</b>（MA20/MA60、布林、RSI、60 日涨幅）给买入区 / 止损 / 目标。
          <b>排序 = 推荐优先级</b>：时机可执行性（回踩到位 &gt; 等回踩 &gt; 等突破 &gt; 震荡超跌）→ 同档按成交额；越靠前越推荐。
        </p>
      </div>
      <div class="view-actions">
        <button class="btn btn-ghost" :disabled="loading" @click="reload()">
          {{ loading ? (isEtf ? '拉取中…' : '筛选中…') : isRecommend ? '刷新推荐' : isEtf ? '刷新 ETF' : '重新筛选' }}
        </button>
      </div>
    </header>

    <div class="market-switch" role="group" aria-label="标的类型">
      <button class="preset" :class="{ on: market === 'recommend' }" @click="switchMarket('recommend')">综合推荐（A 股 + ETF）</button>
      <button class="preset" :class="{ on: market === 'a' }" @click="switchMarket('a')">A 股（因子选股）</button>
      <button class="preset" :class="{ on: market === 'etf' }" @click="switchMarket('etf')">ETF（技术面买卖点）</button>
    </div>

    <div class="preset-row" role="group" aria-label="策略模板" v-if="!isEtf">
      <span class="muted" v-if="isRecommend" style="font-size: 12px; align-self: center">A 股部分的策略模板：</span>
      <button
        v-for="p in PRESETS"
        :key="p.id"
        class="preset"
        :class="{ on: strategy.name === p.name }"
        :title="p.desc"
        @click="usePreset(p)"
      >
        {{ p.name }}
      </button>
    </div>

    <div class="stance-bar" v-if="stanceCounts.length" role="group" aria-label="按买卖点时机筛选">
      <button class="stance-chip" :class="{ on: stanceFilter === 'all' }" @click="stanceFilter = 'all'">
        全部 <b class="num">{{ rows.length }}</b>
      </button>
      <button
        v-for="s in stanceCounts"
        :key="s.stance"
        class="stance-chip"
        :class="[s.tone, { on: stanceFilter === s.stance }]"
        @click="stanceFilter = s.stance"
      >
        {{ s.label }} <b class="num">{{ s.count }}</b>
      </button>
      <span class="stance-hint muted">
        推荐优先级 = 买入时机分档（回踩到位＞等回踩＞等突破＞震荡超跌＞观望）→ 同档按{{ isEtf ? '成交额' : '评分' }}；序号即推荐顺序
      </span>
    </div>

    <div class="budget-bar" v-if="rows.length" title="可支配额度 = 模拟账户可用资金；1 手 = 100 股 + 买入费用。买不起 1 手的票再好也买不上，模拟账户买入时会跳过它、在买得起的里取推荐优先级最高的。">
      <button class="stance-chip" :class="{ on: budgetOnly }" @click="budgetOnly = !budgetOnly" :aria-pressed="budgetOnly">
        只看买得起的 <b class="num">{{ affordableCount }}</b> / {{ rows.length }}
      </button>
      <span class="muted">
        可支配额度（模拟账户可用资金）<b class="num">{{ fmtNumber(cash, 2) }}</b> 元 ——
        1 手（100 股 + 费用）≤ 可用资金才算买得起；买不起 1 手的不占模拟账户的买入名额
      </span>
    </div>

    <div class="quick-filters" v-if="rows.length">
      <div class="qf-head">
        <button class="stance-chip" :class="{ on: showFilters || filterCount > 0 }" @click="showFilters = !showFilters" :aria-expanded="showFilters">
          条件筛选 <b class="num">{{ filterCount }}</b>
        </button>
        <span class="muted" v-if="filterCount > 0">命中 <b class="num">{{ visibleRows.length }}</b> / {{ rows.length }} 只</span>
        <span class="muted" v-else>质量 / 成长 / 不追高 / 流动性 / 1 手成本 / 费用门槛 / 上升趋势 / 行业</span>
        <button class="link-btn" v-if="filterCount > 0" @click="resetFilters">清空条件</button>
      </div>
      <div class="qf-panel" v-if="showFilters">
        <div class="thresholds">
          <label class="field" v-for="f in QUICK_FILTERS" :key="f.key" :title="f.hint">
            <span>{{ f.label }} <small class="muted">{{ f.unit }}</small></span>
            <input type="number" :min="0" :max="f.max" :step="f.step" v-model.number="filters[f.key]" :placeholder="'不限'" :aria-label="f.label + '（' + f.unit + '，0 = 不限）'" />
          </label>
          <label class="field" :title="'只看某个行业（按当前结果里出现过的行业）'">
            <span>行业</span>
            <select v-model="filters[QUICK_INDUSTRY_KEY]" aria-label="按行业筛选">
              <option value="">全部行业</option>
              <option v-for="it in industryOptions" :key="it.name" :value="it.name">{{ it.name }}（{{ it.count }}）</option>
            </select>
          </label>
        </div>
        <div class="qf-toggles">
          <button
            v-for="t in QUICK_TOGGLES"
            :key="t.key"
            class="stance-chip"
            :class="{ on: filters[t.key] }"
            :title="t.hint"
            :aria-pressed="filters[t.key]"
            @click="filters[t.key] = !filters[t.key]"
          >{{ t.label }}</button>
        </div>
        <p class="fineprint">
          这些是<b>临时筛选</b>（只筛当前列表，不改策略、不存策略版本）：数值填 0 = 不限。
          每条的含义 ——
          <template v-for="(f, i) in QUICK_FILTERS" :key="f.key">{{ i ? '；' : '' }}<b>{{ f.label.replace(' ≥', '').replace(' ≤', '') }}</b>：{{ f.hint }}</template>；
          <template v-for="t in QUICK_TOGGLES" :key="t.key"><b>{{ t.label }}</b>：{{ t.hint }}；</template>
          缺数据的会被筛掉（缺什么会写在原因里）。要改「永久门槛」请到「复盘校准 → 策略校准」。
        </p>
      </div>
    </div>

    <div class="screen-meta" v-if="!isEtf && !isRecommend">
      <span>命中 <b class="num">{{ meta.matched ?? '—' }}</b> / 全市场 <span class="num">{{ meta.total ?? '—' }}</span> 只</span>
      <span v-if="meta.reportDate">财报期 <span class="num">{{ meta.reportDate }}</span></span>
      <span v-if="meta.dividendYear">股息按 <span class="num">{{ meta.dividendYear }}</span> 年报</span>
      <span>权重
        <template v-for="(f, i) in FACTORS" :key="f.id">
          {{ f.label }}<b class="num"> {{ strategy.weights[f.weightKey] }}</b><template v-if="i < FACTORS.length - 1"> / </template>
        </template>
      </span>
      <button class="link-btn" @click="showRefs = !showRefs">{{ showRefs ? '收起策略依据' : '策略依据（文献）' }}</button>
    </div>
    <div class="screen-meta" v-if="isRecommend">
      <span>综合推荐 <b class="num">{{ rows.length }}</b> 条（A 股 <span class="num">{{ meta.counts?.stock ?? '—' }}</span> + ETF <span class="num">{{ meta.counts?.etf ?? '—' }}</span>）</span>
      <span>全市场 <span class="num">{{ meta.total ?? '—' }}</span> 只 · 命中 <span class="num">{{ meta.matched ?? '—' }}</span></span>
      <span v-if="meta.snapshotAt">快照 <span class="num">{{ fmtTime(meta.snapshotAt) }}</span></span>
      <span class="muted">同一时机档内 A 股按评分、ETF 按成交额交替排</span>
    </div>
    <div class="screen-meta" v-else-if="isEtf">
      <span>ETF 池 <span class="num">{{ meta.total ?? '—' }}</span> 只（按成交额取前 40 只算技术面）</span>
      <span>ETF 无财报：按技术面买卖点 + 成交额排序</span>
      <span class="muted">想找更多 ETF / 指数 / 黄金（黄金9999）等：直接用右上角搜索框（支持代码 / 名称，非 A 股也能搜到）</span>
    </div>
    <div class="degrade-note" v-if="isRecommend && meta.etfDegraded">
      ETF 池当前走内置观察池（东财 ETF 接口被限流），ETF 部分只覆盖 28 只常见 ETF；A 股部分照常。
    </div>
    <div class="degrade-note" v-if="isEtf && meta.degraded">
      东财 ETF 板块接口暂时被限流：已自动改用<strong>内置 ETF 观察池（28 只）+ 新浪行情</strong>兜底（行情 / 日 K 走新浪），买卖点照常计算；限流解除后自动回到东财全量 ETF 池。
    </div>

    <div class="refs-box" v-if="showRefs && !isEtf">
      <h3>因子 ← 文献依据</h3>
      <ul class="factor-list">
        <li v-for="f in FACTORS" :key="f.id">
          <div class="factor-head"><b>{{ f.label }}</b><span class="muted">{{ f.note }}</span></div>
          <div class="factor-refs">
            <a
              v-for="rid in f.refs"
              :key="rid"
              class="ref-link"
              :href="REF_BY_ID[rid]?.doi ? 'https://doi.org/' + REF_BY_ID[rid].doi : REF_BY_ID[rid]?.url || undefined"
              target="_blank"
              rel="noopener noreferrer"
              :title="REF_BY_ID[rid]?.use"
            >{{ REF_BY_ID[rid]?.short }}</a>
          </div>
        </li>
      </ul>
      <h3>参考文献</h3>
      <ol class="ref-list">
        <li v-for="r in REFERENCES" :key="r.id">
          <span>{{ r.cite }}</span>
          <a v-if="r.doi" :href="'https://doi.org/' + r.doi" target="_blank" rel="noopener noreferrer">DOI: {{ r.doi }}</a>
          <a v-else-if="r.url" :href="r.url" target="_blank" rel="noopener noreferrer">{{ r.url }}</a>
          <em>{{ r.use }}</em>
        </li>
      </ol>
      <p class="fineprint">文献给出的是「长期、平均意义上」的因子溢价，不保证任何单只股票、任何时间段有效；策略详情与局限见项目文档 docs/策略方法论.md。</p>
    </div>

    <div class="degrade-note" v-if="meta.degraded">
      实时行情快照（push2）暂时被限流：本次用东财估值表降级数据 —— 价格 / PE / PB / 市值 / 涨跌幅照常，缺「60 日涨幅」与「上市日期」（趋势分按中性计、上市年限只提示不剔除）。
    </div>

    <div class="degrade-note" v-if="meta.stale && !isEtf">
      行情快照是 <b class="num">{{ meta.snapshotAt ? fmtTime(meta.snapshotAt) : '较早' }}</b> 的旧数据（东财批量快照接口被限流 / 失败，已退回缓存）<template v-if="meta.priceRefreshed">：
      <b>列表里的现价 / 涨跌幅已用实时行情刷新（收盘后即收盘价）</b></template>；
      评分、股息率、排名仍基于旧快照，快照恢复后自动更新（仅供参考）。
    </div>

    <div v-if="errorMsg" class="error-box">
      {{ isEtf ? 'ETF 数据获取失败' : '选股数据获取失败' }}：{{ errorMsg }}
      <button class="link-btn" @click="reload()">重试</button>
    </div>

    <ul class="stock-list" v-else-if="visibleRows.length">
      <StockRow
        v-for="x in visibleRows"
        :key="x.row.symbol"
        :row="x.row"
        :rank="x.rank"
        :mode="isRecommend ? (x.row.kind === 'ETF' ? 'etf' : 'a') : market"
        :predicted="hasPredictionToday(x.row.symbol)"
        @select="openDetail(x.row.symbol)"
        @predict="onPredict"
      />
    </ul>

    <div v-else-if="rows.length" class="empty">
      <template v-if="budgetOnly && !affordableCount">
        <p>可支配资金 {{ fmtNumber(cash, 2) }} 元对哪只都买不起 1 手 —— 不买（买不起就是买不起）。</p>
        <p class="muted" v-if="cheapestLot">
          最便宜的一手是 {{ cheapestLot.row.name }} 约 {{ fmtNumber(cheapestLot.cost, 2) }} 元（100 股 + 费用）→
          把总资金 / 追加资金调到 ≥ {{ Math.ceil(cheapestLot.cost) }} 元，或等更便宜的候选。
        </p>
      </template>
      <template v-else-if="filterCount > 0">
        <p>当前条件筛完没有命中（共 {{ rows.length }} 只候选都被条件筛掉了）。</p>
        <p class="muted">放宽条件或点上面的「清空条件」；条件太严时也会把缺数据的票（如银行缺毛利率）一起筛掉。</p>
      </template>
      <template v-else>
        <p>这个时机下没有股票。</p>
        <p class="muted">切回「全部」，或换一个策略模板再筛。</p>
      </template>
    </div>

    <div v-else-if="loading" class="empty">
      <p>{{ isEtf ? '正在拉取 ETF 池并计算技术面买卖点 …' : '正在拉取全市场行情 + 最新财报 …' }}</p>
      <p class="muted">首次请求约几秒，之后走缓存（行情 5–10 分钟 / 财报 2 小时 / 日 K 2 小时）。</p>
    </div>

    <div v-else class="empty">
      <p>当前门槛下没有命中的股票。</p>
      <p class="muted">到「复盘校准」里放宽 ROE / PE / 股息率门槛，或换一个模板再试。</p>
    </div>

    <p class="fineprint" v-if="meta.updatedAt">
      数据时间 <b class="num">{{ fmtTime(meta.snapshotAt || meta.dataTime || meta.updatedAt) }}</b>（最近抓取 {{ fmtTime(meta.updatedAt) }}<template v-if="meta.priceRefreshed">；现价 / 涨跌幅已用实时行情刷新</template>）· 来源：东方财富公开行情{{ isEtf ? '（ETF 板块）' : ' / 业绩报表 / 分红送配' }}
    </p>
  </section>
</template>
