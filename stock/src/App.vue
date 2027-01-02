<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import MarketStrip from './components/MarketStrip.vue'
import ScreenView from './components/ScreenView.vue'
import PredictionView from './components/PredictionView.vue'
import ReviewView from './components/ReviewView.vue'
import WatchView from './components/WatchView.vue'
import StockDetail from './components/StockDetail.vue'
import PaperView from './components/PaperView.vue'
import SystemView from './components/SystemView.vue'
import CloakView from './components/CloakView.vue'
import Icon from './components/Icon.vue'
import LoginView from './components/LoginView.vue'
import BrandMark from './components/BrandMark.vue'
import { state, ui, loadMarket, loadScreen, loadRecommend, loadWatch, loadReviews, toast, searchStocks, openDetail, closeDetail, paperView, pollPaperLive, autoPaperTick, initPersistence, syncState } from './store.js'
import { isMarketOpen } from './lib/market.js'
import { auth, checkSession, logout } from './auth.js'

// 分模块查看（不再用 tab 条）：左侧「栏目目录」当导航，右侧一次只渲染一个模块。
// 地址栏 hash 记当前栏目（#sec-screen / #sec-system …），刷新 / 后退 / 手机返回键都能用。
const sections = computed(() => [
  { key: 'screen', id: 'sec-screen', no: '01', label: '选股' },
  { key: 'system', id: 'sec-system', no: '02', label: '体系' },
  { key: 'paper', id: 'sec-paper', no: '03', label: '模拟账户', count: paperView.value.holdings.length },
  { key: 'predictions', id: 'sec-predictions', no: '04', label: '预测台账', count: state.predictions.length },
  { key: 'review', id: 'sec-review', no: '05', label: '复盘校准' },
  { key: 'watch', id: 'sec-watch', no: '06', label: '自选', count: state.watchlist.length },
])

const sectionFromHash = () => {
  const raw = String((typeof location !== 'undefined' && location.hash) || '').replace(/^#/, '')
  const hit = sections.value.find((s) => s.id === raw || s.key === raw)
  return hit ? hit.key : 'screen'
}
const activeSection = ref(sectionFromHash())
// 目录活动条：跟着当前模块滑动（translateY，纯 transform）
const activeIndex = computed(() => Math.max(0, sections.value.findIndex((x) => x.key === activeSection.value)))

function applySection(key) {
  activeSection.value = key
  ui.tab = key
}

/** 目录点击：换模块（写 hash，浏览器后退也能回到上一个模块），并回到页顶 */
function goSection(key) {
  const hit = sections.value.find((s) => s.key === key)
  if (!hit) return
  applySection(key)
  try {
    history.pushState(null, '', '#' + hit.id)
  } catch {
    /* 沙箱 / file:// 下没有 history，忽略 */
  }
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'auto' })
}

const onHashChange = () => applySection(sectionFromHash())

const cloaked = ref(false) // 工作台视图（老板键 Alt+Q）

// 账本存哪儿（页脚展示）：PostgreSQL（stock 库）已同步 / 连不上就只存本地浏览器
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const todayText = computed(() => {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${WEEK[d.getDay()]}`
})
const pad2 = (n) => String(n).padStart(2, '0')
const clockOf = (ms) => {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}
const storageNote = computed(() => {
  if (syncState.available === null) return '账本存储：正在连接 PostgreSQL…'
  if (!syncState.available) {
    return `账本存储：PostgreSQL 未连接${syncState.error ? `（${syncState.error}）` : ''}，账本不会存到浏览器，读写暂不可用`
  }
  const rev = `第 ${syncState.rev} 版`
  if (syncState.error) return `账本存储：PostgreSQL（stock 库）${rev}，保存失败（${syncState.error}），正在重试`
  if (syncState.saving) return `账本存储：PostgreSQL（stock 库）${rev}，保存中…`
  return `账本存储：PostgreSQL（stock 库）${rev}${syncState.at ? `，已同步 ${clockOf(syncState.at)}` : ''}，浏览器不留副本`
})

const query = ref('')
const results = ref([])
const searching = ref(false)
const searchError = ref('')

async function onSearch() {
  searchError.value = ''
  if (!String(query.value || '').trim()) return
  searching.value = true
  try {
    results.value = await searchStocks(query.value)
    if (!results.value.length) searchError.value = '没有找到匹配的股票'
  } catch (e) {
    searchError.value = e?.message || '搜索失败'
  } finally {
    searching.value = false
  }
}

function pick(r) {
  results.value = []
  query.value = ''
  searchError.value = ''
  openDetail(r.symbol)
}

function onKeydown(e) {
  // 老板键：Alt+Q 一键切到「工作台」看板；再按一次或 Esc 返回
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'q' || e.key === 'Q')) {
    e.preventDefault()
    cloaked.value = !cloaked.value
    return
  }
  if (e.key !== 'Escape') return
  if (cloaked.value) {
    cloaked.value = false
    return
  }
  if (results.value.length) {
    results.value = []
    return
  }
  if (ui.symbol) closeDetail()
}

// 自动买卖（默认开，不用点任何按钮）：全局每 5 秒 tick（收盘后 30 秒）——
// pollPaperLive 刷实时行情 + 自动检查挂单触发 + 自动止损/止盈；autoPaperTick 交易日 9:15 后自动按今日选股找买卖点买入
let autoTimer = null
let autoTick = 0
let appStarted = false

/** 登录之后才拉数据（未登录时服务端把 /api/* 全挡在 401，拉也白拉） */
async function startApp() {
  if (appStarted) return
  appStarted = true
  loadMarket()
  // 先把 PostgreSQL 里的账本拉下来（账本只在 PG 里，浏览器不存副本；连不上/超时就报错，不落本地）
  await initPersistence()
  loadScreen().finally(() => autoPaperTick())
  loadRecommend() // 选股页默认「综合推荐」（A 股 + ETF 合并）
  if (state.watchlist.length) loadWatch()
  loadReviews()
  pollPaperLive()
  autoPaperTick()
  autoTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    autoTick += 1
    if (!isMarketOpen() && autoTick % 6 !== 0) return
    pollPaperLive()
    autoPaperTick()
  }, 5000)
}

async function onLogout() {
  await logout()
  appStarted = false
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = null
  }
  if (ui.symbol) closeDetail()
}

// 登录页那边登录成功后（auth.authed 由 false 变 true）才拉数据 —— 之前只挂在 onMounted 上，点登录按钮不会触发
watch(
  () => auth.authed,
  (ok) => {
    if (ok) startApp()
  }
)

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('hashchange', onHashChange)
  applySection(sectionFromHash())
  // 先问服务端有没有会话：没登录就只显示登录页
  if (await checkSession()) await startApp()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('hashchange', onHashChange)
  if (autoTimer) clearInterval(autoTimer)
})
</script>

<template>
  <!-- 没登录：只渲染登录页（服务端同时把 /api/* 全挡在 401） -->
  <LoginView v-if="auth.checked && !auth.authed" />
  <div v-else-if="!auth.checked" class="boot" aria-hidden="true">
    <span class="boot-mark"><BrandMark :size="40" /></span>
    <span class="skel skel-label"></span>
    <span class="skel skel-big"></span>
  </div>
  <div v-else class="app">
    <header class="masthead">
      <div class="brand">
        <span class="logo" aria-hidden="true"><BrandMark :size="34" /></span>
        <div>
          <h1>工作台</h1>
          <p>研究与复盘工作台</p>
        </div>
      </div>

      <div class="masthead-meta num">
        <span class="mh-date">{{ todayText }}</span>
        <span class="mh-ed">第 {{ state.strategy.version }} 版策略</span>
      </div>

      <form class="search" role="search" @submit.prevent="onSearch">
        <input
          v-model="query"
          type="search"
          placeholder="代码 / 名称：600519、茅台"
          aria-label="搜索股票"
          @input="results = []; searchError = ''"
        />
        <button class="btn btn-ghost btn-sm" type="submit" :disabled="searching"><Icon name="search" :size="14" />{{ searching ? '搜索中' : '搜索' }}</button>
        <ul class="search-drop" v-if="results.length">
          <li v-for="r in results" :key="r.symbol">
            <button type="button" @click="pick(r)">
              <b>{{ r.name || r.code }}</b>
              <span class="num">{{ r.code }}</span>
              <small class="muted">{{ r.industry || r.kind || (r.direct ? '打开个股页' : '') }}</small>
            </button>
          </li>
        </ul>
        <p class="search-err" v-if="searchError">{{ searchError }}</p>
      </form>
    </header>

    <MarketStrip />

    <div class="shell">
      <nav class="index" aria-label="栏目目录">
        <p class="index-title">栏目</p>
        <div class="index-track">
          <span class="index-thumb" aria-hidden="true" :style="{ transform: 'translateY(' + activeIndex * 44 + 'px)' }"></span>
          <ul class="index-list">
            <li v-for="s in sections" :key="s.key">
              <a
                class="index-item"
                :class="{ on: activeSection === s.key }"
                :href="'#' + s.id"
                :aria-current="activeSection === s.key ? 'page' : undefined"
                @click.prevent="goSection(s.key)"
              ><span class="index-ic"><Icon :name="s.key" :size="16" /></span><span class="index-no num">{{ s.no }}</span><span class="index-label">{{ s.label }}</span><span class="index-count num" v-if="s.count != null">{{ s.count }}</span></a>
            </li>
          </ul>
        </div>
      </nav>

      <main class="main">
        <Transition name="page" mode="out-in">
          <ScreenView v-if="activeSection === 'screen'" key="screen" :id="'sec-screen'" />
          <SystemView v-else-if="activeSection === 'system'" key="system" id="sec-system" />
          <PaperView v-else-if="activeSection === 'paper'" key="paper" id="sec-paper" />
          <PredictionView v-else-if="activeSection === 'predictions'" key="predictions" id="sec-predictions" />
          <ReviewView v-else-if="activeSection === 'review'" key="review" id="sec-review" />
          <WatchView v-else key="watch" id="sec-watch" />
        </Transition>
      </main>
    </div>

    <footer class="foot">
      <p>
        <b>免责声明：</b>数据来自东方财富公开接口，因子与规则来自公开学术文献。所有评分、信号、参考位都是基于历史数据的规则化计算，
        <b>不是投资建议，也不能预测未来涨跌</b>。股市有风险，决策与盈亏自负。
      </p>
      <p class="muted">策略、预测台账、自选股、模拟账户只存在 PostgreSQL（stock 库），浏览器不留副本（不用 localStorage / IndexedDB）；「复盘校准」页可导出 JSON 备份。</p>
      <p class="muted" id="storage-note">{{ storageNote }}</p>
      <p class="muted">已登录：<b>{{ auth.user }}</b> · <button class="link-btn" type="button" @click="onLogout">退出登录</button></p>
      <p class="muted">快捷键：<kbd>Alt</kbd>+<kbd>Q</kbd> 切换工作台视图（再按一次或 Esc 返回）。</p>
    </footer>

    <StockDetail v-if="ui.symbol" />

    <CloakView v-if="cloaked" @close="cloaked = false" />

    <Transition name="toast">
      <div class="toast" v-if="toast.text" :class="toast.kind" role="status">{{ toast.text }}</div>
    </Transition>
  </div>
</template>
