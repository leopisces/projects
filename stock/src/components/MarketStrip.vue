<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import LiveNum from './LiveNum.vue'
import { fmtNumber, fmtPct, fmtBigMoney, pnlTone, fmtTime, fmtClock } from '../lib/format.js'
import { loadMarket, marketState, marketLive, pollMarketLive } from '../store.js'
import { isMarketOpen, marketSession } from '../lib/market.js'

let timer = null
let tick = 0
const now = ref(Date.now())
const session = computed(() => marketSession(now.value))
onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now()
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    tick += 1
    if (!isMarketOpen(now.value) && tick % 6 !== 0) return
    if (marketState.data?.indices?.length) pollMarketLive()
  }, 5000)
})
onUnmounted(() => clearInterval(timer))

const liveOpen = computed(() => marketLive.marketOpen || isMarketOpen())
const liveAt = computed(() => marketLive.at)

const data = computed(() => marketState.data)
const indices = computed(() => data.value?.indices || [])
const breadth = computed(() => data.value?.breadth || null)
</script>

<template>
  <section class="tape" aria-label="市场概览">
    <div class="tape-row">
      <div class="tape-idx" v-for="idx in indices" :key="idx.code">
        <span class="idx-name">{{ idx.name }}</span>
        <LiveNum class="idx-px" :value="idx.price" :digits="2" />
        <LiveNum class="idx-chg" kind="pct" :value="idx.changePct" :tone="pnlTone(idx.changePct)" />
      </div>
      <span
        class="live-tag session-tag"
        :class="[session.tone, indices.length ? '' : 'muted']"
        :title="`当前市况：${session.label}${session.next ? ` · 下一节点 ${session.next.at} ${session.next.label}` : ''}（A 股交易时间表；下个交易日按跳周末推算，未接节假日日历）`"
      >
        <i class="live-dot" />{{ session.label }}<template v-if="session.next"> · 下一节点 {{ session.next.at }} {{ session.next.label }}</template><template v-if="liveAt"> · {{ fmtClock(liveAt) }}</template>
      </span>
      <div class="tape-skeleton num" v-if="!indices.length">{{ marketState.loading ? '指数加载中…' : '指数暂无数据' }}</div>
      <button class="tape-refresh" :disabled="marketState.loading" @click="loadMarket()">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" :class="{ spin: marketState.loading }">
          <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        {{ marketState.loading ? '刷新中' : '刷新' }}
      </button>
    </div>
    <div class="tape-breadth num" v-if="breadth && breadth.count">
      <span>上涨 <b class="up">{{ fmtNumber(breadth.up, 0) }}</b></span>
      <span>下跌 <b class="down">{{ fmtNumber(breadth.down, 0) }}</b></span>
      <span>平盘 <b>{{ fmtNumber(breadth.flat, 0) }}</b></span>
      <span>大涨(≥5%) <b class="up">{{ breadth.bigUp }}</b></span>
      <span>大跌(≤-5%) <b class="down">{{ breadth.bigDown }}</b></span>
      <span>成交额 <b>{{ breadth.amount > 0 ? fmtBigMoney(breadth.amount) : '—' }}</b></span>
      <span>中位涨幅 <b :class="pnlTone(breadth.medianChange)">{{ fmtPct(breadth.medianChange) }}</b></span>
      <span class="muted" v-if="data?.updatedAt" :title="`行情快照时间 ${fmtTime(data.snapshotAt || data.updatedAt)}；本页抓取时间 ${fmtTime(data.updatedAt)}`">数据时间 {{ fmtTime(data.snapshotAt || data.updatedAt) }}<template v-if="data.snapshotAt && data.updatedAt && data.snapshotAt !== data.updatedAt"> · 抓取 {{ fmtTime(data.updatedAt) }}</template></span>
      <span class="muted" v-if="data?.stale" :title="`行情快照是 ${data.snapshotAt ? fmtTime(data.snapshotAt) : '较早'} 的旧数据（东财批量快照接口被限流/失败）；市场宽度基于旧快照，仅供参考`">⚠ 宽度基于旧快照{{ data.snapshotAt ? ' ' + fmtTime(data.snapshotAt) : '' }}</span>
    </div>
    <div class="tape-error" v-if="marketState.error">
      市场概览获取失败：{{ marketState.error }}
      <button class="link-btn" @click="loadMarket()">重试</button>
    </div>
  </section>
</template>
