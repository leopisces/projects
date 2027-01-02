<script setup>
import Icon from './Icon.vue'
import { computed } from 'vue'
import SectionHead from './SectionHead.vue'
import InfoTip from './InfoTip.vue'
import StockRow from './StockRow.vue'
import { state, watchState, loadWatch, openDetail, recordFromRow, hasPredictionToday, toggleWatch, showToast } from '../store.js'
import { fmtTime } from '../lib/format.js'

const rows = computed(() => watchState.rows || [])
const upCount = computed(() => rows.value.filter((r) => Number(r.changePct) > 0).length)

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
  <section class="view ed-page">
    <SectionHead no="06" label="自选" icon="watch" :title="`自选 ${rows.length} 只，${upCount} 只上涨`">
      <template #right>
        <span class="num muted" v-if="watchState.updatedAt">行情更新 {{ fmtTime(watchState.updatedAt) }}</span>
        <button class="sp-refresh" :disabled="watchState.loading" @click="loadWatch()"><Icon name="refresh" :size="14" />{{ watchState.loading ? '刷新中…' : '刷新行情' }}</button>
      </template>
      <p class="sec-lede">
        手动加入的股票，按当前策略模型打分。
        <InfoTip text="评分只代表因子排序（质量 / 成长 / 估值 / 分红 / 趋势），不是买卖信号；点和选股页同一套 StockRow，点名称看个股页。" label="自选口径" />
      </p>
    </SectionHead>

    <div v-if="watchState.error" class="error-box">自选行情获取失败：{{ watchState.error }}</div>

    <ul class="sp-list" v-else-if="rows.length">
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
      <a class="btn btn-primary btn-sm" href="#sec-screen">去选股</a>
    </div>

    <details class="ed-details" v-if="rows.length">
      <summary>管理自选 <span class="muted num">{{ rows.length }} 只</span></summary>
      <ul class="watch-remove">
        <li v-for="r in rows" :key="r.symbol">
          <span>{{ r.name || r.code }} <small class="num muted">{{ r.code }}</small></span>
          <button class="link-btn" @click="toggleWatch(r.symbol)">移出</button>
        </li>
      </ul>
    </details>
  </section>
</template>
