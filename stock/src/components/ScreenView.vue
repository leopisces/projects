<script setup>
import { computed, ref } from 'vue'
import StockRow from './StockRow.vue'
import { state, screenState, loadScreen, openDetail, loadPresetStrategy, saveStrategy, recordFromRow, hasPredictionToday, showToast } from '../store.js'
import { PRESETS, FACTORS, REFERENCES, REF_BY_ID } from '../lib/screen.js'
import { fmtTime } from '../lib/format.js'

const showRefs = ref(false)
const stanceFilter = ref('all')
const strategy = computed(() => state.strategy)
const rows = computed(() => screenState.rows || [])
const meta = computed(() => screenState.data || {})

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

// 保留原始排名（分数序），过滤只是隐藏
const visibleRows = computed(() => {
  const list = rows.value.map((row, i) => ({ row, rank: i + 1 }))
  if (stanceFilter.value === 'all') return list
  return list.filter((x) => x.row.tech?.plan?.stance === stanceFilter.value)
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
        <h2>选股 <span class="chip">策略 v{{ strategy.version }}</span></h2>
        <p class="view-sub">
          {{ strategy.name }}：按公开文献里的长期有效因子给全市场 A 股打分排队（不是推荐买入）。
          <b>排序 = 推荐优先级</b>：先看买入时机可执行性（回踩到位 &gt; 等回踩 &gt; 等突破 &gt; 震荡超跌），同档按综合评分降序，观望垫底 —— 越靠前越推荐。
        </p>
      </div>
      <div class="view-actions">
        <button class="btn btn-ghost" :disabled="screenState.loading" @click="loadScreen()">
          {{ screenState.loading ? '筛选中…' : '重新筛选' }}
        </button>
      </div>
    </header>

    <div class="preset-row" role="group" aria-label="策略模板">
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
      <span class="stance-hint muted">推荐优先级 = 买入时机分档（回踩到位＞等回踩＞等突破＞震荡超跌＞观望）→ 同档按评分；序号即推荐顺序</span>
    </div>

    <div class="screen-meta">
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

    <div class="refs-box" v-if="showRefs">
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

    <div v-if="screenState.error" class="error-box">
      选股数据获取失败：{{ screenState.error }}
      <button class="link-btn" @click="loadScreen()">重试</button>
    </div>

    <ul class="stock-list" v-else-if="visibleRows.length">
      <StockRow
        v-for="x in visibleRows"
        :key="x.row.symbol"
        :row="x.row"
        :rank="x.rank"
        :predicted="hasPredictionToday(x.row.symbol)"
        @select="openDetail(x.row.symbol)"
        @predict="onPredict"
      />
    </ul>

    <div v-else-if="rows.length" class="empty">
      <p>这个时机下没有股票。</p>
      <p class="muted">切回「全部」，或换一个策略模板再筛。</p>
    </div>

    <div v-else-if="screenState.loading" class="empty">
      <p>正在拉取全市场行情 + 最新财报 …</p>
      <p class="muted">首次请求要翻几十页上游数据（约 5–15 秒），之后 5 分钟内走缓存。</p>
    </div>

    <div v-else class="empty">
      <p>当前门槛下没有命中的股票。</p>
      <p class="muted">到「复盘校准」里放宽 ROE / PE / 股息率门槛，或换一个模板再试。</p>
    </div>

    <p class="fineprint" v-if="meta.updatedAt">数据更新于 {{ fmtTime(meta.updatedAt) }} · 来源：东方财富公开行情 / 业绩报表 / 分红送配</p>
  </section>
</template>
