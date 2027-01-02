<script setup>
import Icon from './Icon.vue'
import { computed, reactive, ref } from 'vue'
import StockRow from './StockRow.vue'
import TweenNum from './TweenNum.vue'
import InfoTip from './InfoTip.vue'
import { state, screenState, etfState, recommendState, loadScreen, loadEtf, loadRecommend, openDetail, loadPresetStrategy, saveStrategy, recordFromRow, hasPredictionToday, showToast, paperSummary } from '../store.js'
import { PRESETS, FACTORS, REFERENCES, REF_BY_ID } from '../lib/screen.js'
import { lotCost } from '../lib/sim.js'
import { QUICK_CHIPS, QUICK_SELECTS, QUICK_INDUSTRY_KEY, defaultFilters, activeFilterCount, passQuickFilters, industriesOf, toggleChip, chipActive } from '../lib/filters.js'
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
const filters = reactive(defaultFilters())
const industryOptions = computed(() => industriesOf(rows.value))
const filterCount = computed(() => activeFilterCount(filters))
const buyNowCount = computed(() => stanceCounts.value.find((s) => s.stance === 'buy_now')?.count || 0)
const dateText = computed(() => {
  const d = new Date()
  const p = (n) => (n < 10 ? '0' : '') + n
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
})
function onChip(chip) {
  Object.assign(filters, toggleChip(filters, chip))
}
const CHIP_GROUPS = ['value', 'direction', 'quality', 'discipline', 'size', 'toggle']
const chipGroups = CHIP_GROUPS.map((g) => ({ id: g, chips: QUICK_CHIPS.filter((c) => c.group === g) }))
// 筛选条默认只露前 8 个（首屏能看到列表），其余收进「更多筛选」
const CHIP_FOLD = 8
const showAllChips = ref(false)
const allChips = computed(() => chipGroups.flatMap((g) => g.chips))
const visibleChips = computed(() => (showAllChips.value ? allChips.value : allChips.value.slice(0, CHIP_FOLD)))
const hiddenChipCount = computed(() => Math.max(0, allChips.value.length - CHIP_FOLD))
function resetFilters() {
  Object.assign(filters, defaultFilters())
}

// 保留原始排名（分数序），过滤只是隐藏
const visibleRows = computed(() => {
  let list = rows.value.map((row, i) => ({ row, rank: i + 1 }))
  if (budgetOnly.value) list = list.filter((x) => { const c = lotOf(x.row); return c > 0 && c <= cash.value })
  if (stanceFilter.value !== 'all') list = list.filter((x) => x.row.tech?.plan?.stance === stanceFilter.value)
  if (filterCount.value > 0) list = list.filter((x) => passQuickFilters(x.row, filters, { calibration: state.strategy?.calibration }).ok)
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
  <section class="view ed-page screen-page">
    <div class="sp-top">
      <div class="sp-bar">
        <div>
          <h2 class="sp-title"><Icon name="screen" :size="22" class="sp-title-ic" />选股</h2>
          <p class="sp-sub">
            {{ isRecommend ? '综合推荐（A 股 + ETF）' : isEtf ? 'ETF 池（技术面买卖点）' : 'A 股（因子选股）' }}，策略 v{{ strategy.version }} {{ strategy.name }}
            <InfoTip
              :text="isRecommend
                ? '综合推荐 = A 股（因子选股）+ ETF（技术面买卖点）。排序先看买入时机（回踩到位 > 等回踩 > 震荡超跌 > 等突破 > 观望），同一档里 A 股按评分、ETF 按成交额交替排。越靠前越推荐，不是推荐买入。'
                : isEtf
                  ? 'ETF 池：东财 ETF 按成交额取前 40 只，按技术面（MA20/MA60、布林、RSI、60 日涨幅）给买入区 / 止损 / 目标；排序 = 时机分档 → 成交额。'
                  : 'A 股：公开文献里的长期因子（质量 30 / 成长 20 / 估值 20 / 分红 15 / 趋势 15）打分排队；排序 = 买入时机分档 → 同档按评分，观望垫底。'"
              label="选股口径"
            />
          </p>
        </div>
        <div class="sp-bar-r">
          <div class="sp-switch" role="group" aria-label="标的类型">
            <button :class="{ on: market === 'recommend' }" @click="switchMarket('recommend')">综合</button>
            <button :class="{ on: market === 'a' }" @click="switchMarket('a')">A 股</button>
            <button :class="{ on: market === 'etf' }" @click="switchMarket('etf')">ETF</button>
          </div>
          <button class="sp-refresh" :disabled="loading" @click="reload()"><Icon name="refresh" :size="14" />{{ loading ? '筛选中…' : '刷新' }}</button>
        </div>
      </div>

      <!-- 骨架数字带：第一屏还在拉数据时占位 -->
      <div class="sp-stats sp-stats-skel" v-if="loading && !rows.length" aria-hidden="true">
        <div class="sp-stat" v-for="i in 4" :key="'ss' + i">
          <span class="skel skel-label"></span>
          <b class="skel skel-big"></b>
        </div>
      </div>

      <!-- 数字带：候选 + 各买入时机只数（点一格即筛该时机） -->
      <div class="sp-stats" v-if="rows.length" role="group" aria-label="按买入时机筛选">
        <button class="sp-stat" :class="{ on: stanceFilter === 'all' }" :aria-pressed="stanceFilter === 'all'" @click="stanceFilter = 'all'">
          <span>候选</span><b class="num"><TweenNum :value="rows.length" :delay="60" /><em class="sp-unit">只</em></b>
          <span class="sp-statbar" aria-hidden="true"><i :style="{ transform: 'scaleX(1)' }"></i></span>
        </button>
        <button
          v-for="s in stanceCounts"
          :key="s.stance"
          class="sp-stat"
          :class="['s-' + s.stance, { on: stanceFilter === s.stance }]"
          :title="`${s.label} ${s.count} 只（点一下只看这一档）`"
          :aria-pressed="stanceFilter === s.stance"
          @click="stanceFilter = stanceFilter === s.stance ? 'all' : s.stance"
        >
          <span><i aria-hidden="true"></i>{{ s.label }}</span><b class="num"><TweenNum :value="s.count" :delay="120" /><em class="sp-unit">只</em></b>
          <span class="sp-statbar" aria-hidden="true"><i :style="{ transform: 'scaleX(' + (rows.length ? s.count / rows.length : 0) + ')' }"></i></span>
        </button>
      </div>

      <!-- 时机光谱：按只数分段的细条（点一段也筛） -->
      <div class="sp-spectrum" v-if="stanceCounts.length && rows.length" role="group" aria-label="时机占比">
        <div class="sp-bars">
          <button
            v-for="s in stanceCounts"
            :key="'bar-' + s.stance"
            class="sp-seg"
            :class="['s-' + s.stance, { on: stanceFilter === s.stance, dim: stanceFilter !== 'all' && stanceFilter !== s.stance }]"
            :style="{ flexGrow: Math.max(1, s.count) }"
            :title="`${s.label} ${s.count} 只`"
            :aria-label="`${s.label} ${s.count} 只`"
            :aria-pressed="stanceFilter === s.stance"
            @click="stanceFilter = stanceFilter === s.stance ? 'all' : s.stance"
          ></button>
        </div>
      </div>
    </div>

    <!-- 工具条：模板 + 快捷筛选（chips）+ 行业 -->
    <div class="sp-tools" v-if="rows.length">
      <div class="sp-tools-row" v-if="!isEtf">
        <span class="sp-tools-label">模板</span>
        <button v-for="p in PRESETS" :key="p.id" class="sp-chip" :class="{ on: strategy.name === p.name }" :title="p.desc" @click="usePreset(p)">{{ p.name }}</button>
      </div>
      <div class="sp-tools-row">
        <span class="sp-tools-label">筛选</span>
        <button class="sp-chip" :class="{ on: budgetOnly }" @click="budgetOnly = !budgetOnly" aria-pressed="budgetOnly">买得起 <b class="num">{{ affordableCount }}</b></button>
        <button
          v-for="c in visibleChips"
          :key="c.key + ':' + c.value"
          class="sp-chip"
          :class="{ on: chipActive(filters, c) }"
          :title="c.hint"
          :aria-pressed="chipActive(filters, c)"
          @click="onChip(c)"
        >{{ c.label }}</button>
        <button v-if="hiddenChipCount" class="sp-chip sp-chip-more" :aria-expanded="showAllChips" @click="showAllChips = !showAllChips">
          {{ showAllChips ? '收起筛选' : `更多筛选 +${hiddenChipCount}` }}
        </button>
        <select class="sp-select" v-model="filters[QUICK_INDUSTRY_KEY]" aria-label="按行业筛选">
          <option value="">全部行业</option>
          <option v-for="it in industryOptions" :key="it.name" :value="it.name">{{ it.name }}（{{ it.count }}）</option>
        </select>
        <button class="sp-clear" v-if="filterCount > 0" @click="resetFilters">清空 {{ filterCount }}</button>
        <InfoTip
          align="right"
          text="快捷筛选：点一下生效、再点取消；只筛当前列表，不改策略、不存版本；缺数据的会被筛掉。价值 / 走势 / 空间 / 盈亏比 / 上涨概率 / RSI 都来自同一套 forecast.js（和列表里显示的一致）。要改永久门槛（ROE / PE / PB / 股息率 / 市值 / 上市年限）去「复盘校准 → 策略校准」。"
          label="筛选说明"
        />
      </div>
      <p class="sp-meta">
        命中 <b class="num">{{ visibleRows.length }}</b> / {{ rows.length }}
        <template v-if="meta.snapshotAt"> · 快照 <span class="num">{{ fmtTime(meta.snapshotAt) }}</span></template>
        <button class="link-btn" v-if="!isEtf" @click="showRefs = !showRefs">{{ showRefs ? '收起依据' : '策略依据' }}</button>
      </p>
    </div>

    <div class="degrade-note" v-if="(isRecommend && meta.etfDegraded) || (isEtf && meta.degraded)">ETF 走内置观察池（接口限流）</div>
    <div class="degrade-note" v-if="meta.degraded && (isRecommend || !isEtf)">行情快照被限流，用估值表降级（缺 60 日涨幅 / 上市日期）</div>
    <div class="degrade-note" v-if="meta.stale && !isEtf">快照 {{ meta.snapshotAt ? fmtTime(meta.snapshotAt) : '较早' }} 较旧<template v-if="meta.priceRefreshed">，现价已用实时行情刷新</template></div>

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
    </div>

    <div v-if="errorMsg" class="error-box">
      {{ isEtf ? 'ETF 数据获取失败' : '选股数据获取失败' }}：{{ errorMsg }}
      <button class="link-btn" @click="reload()">重试</button>
    </div>

    <ul class="sp-list" v-else-if="visibleRows.length">
      <StockRow
        v-for="x in visibleRows"
        :key="x.row.symbol"
        :row="x.row"
        :rank="x.rank"
        :mode="isRecommend ? (x.row.kind === 'ETF' ? 'etf' : 'a') : market"
        :predicted="hasPredictionToday(x.row.symbol)"
        @select="openDetail(x.row.symbol)"
        @predict="onPredict(x.row)"
      />
    </ul>

    <div v-else-if="rows.length" class="empty">
      <template v-if="budgetOnly && !affordableCount">
        <p>可支配资金 {{ fmtNumber(cash, 2) }} 元对哪只都买不起 1 手。</p>
        <p class="muted" v-if="cheapestLot">最便宜的一手是 {{ cheapestLot.row.name }} 约 {{ fmtNumber(cheapestLot.cost, 2) }} 元。</p>
      </template>
      <template v-else-if="filterCount > 0">
        <p>当前条件筛完没有命中（{{ rows.length }} 只候选都被条件筛掉了）。</p>
        <p class="muted">点「清空 {{ filterCount }}」放宽条件。</p>
      </template>
      <template v-else>
        <p>这个时机下没有股票。</p>
      </template>
    </div>

    <div v-else-if="loading" class="skel-list" aria-hidden="true">
      <div class="skel-row" v-for="i in 7" :key="'sk' + i" :style="{ animationDelay: (i - 1) * 60 + 'ms' }">
        <span class="skel skel-rank"></span>
        <span class="skel-body">
          <i class="skel skel-name" :style="{ width: 96 + ((i * 37) % 70) + 'px' }"></i>
          <i class="skel skel-meta" :style="{ width: 160 + ((i * 53) % 120) + 'px' }"></i>
        </span>
        <span class="skel skel-price"></span>
        <span class="skel skel-score"></span>
        <span class="skel skel-btn"></span>
      </div>
    </div>
    <div v-else class="empty"><p>当前门槛下没有命中的股票。</p></div>

    <p class="fineprint" v-if="meta.updatedAt">数据时间 {{ fmtTime(meta.snapshotAt || meta.dataTime || meta.updatedAt) }} · 来源：东方财富</p>
  </section>
</template>
