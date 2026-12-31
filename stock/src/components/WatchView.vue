<script setup>
import { computed } from 'vue'
import StockRow from './StockRow.vue'
import { state, watchState, loadWatch, openDetail, recordFromRow, hasPredictionToday, toggleWatch, showToast } from '../store.js'
import { fmtTime } from '../lib/format.js'

const rows = computed(() => watchState.rows || [])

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
        <h2>自选 <span class="chip">{{ state.watchlist.length }} 只</span></h2>
        <p class="view-sub">手动加入的股票，按当前策略模型打分（评分只代表因子排序，不是买卖信号）。</p>
      </div>
      <div class="view-actions">
        <button class="btn btn-ghost" :disabled="watchState.loading" @click="loadWatch()">
          {{ watchState.loading ? '刷新中…' : '刷新行情' }}
        </button>
      </div>
    </header>

    <div v-if="watchState.error" class="error-box">自选行情获取失败：{{ watchState.error }}</div>

    <ul class="stock-list" v-else-if="rows.length">
      <StockRow
        v-for="(row, i) in rows"
        :key="row.symbol"
        :row="row"
        :rank="i + 1"
        :predicted="hasPredictionToday(row.symbol)"
        @select="openDetail(row.symbol)"
        @predict="onPredict"
      />
    </ul>

    <div v-else-if="watchState.loading" class="empty">正在拉取自选行情…</div>

    <div v-else class="empty">
      <p>还没有自选股。</p>
      <p class="muted">在「选股」列表点开任意一只股票，或搜索结果里打开个股页，点右上角「加自选」。</p>
    </div>

    <div class="watch-tools" v-if="rows.length">
      <button class="link-btn" v-for="r in rows" :key="r.symbol" @click="toggleWatch(r.symbol)">移出 {{ r.name || r.code }}</button>
    </div>

    <p class="fineprint" v-if="watchState.updatedAt">行情更新于 {{ fmtTime(watchState.updatedAt) }}</p>
  </section>
</template>
