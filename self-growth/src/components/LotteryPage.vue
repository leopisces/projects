<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { state, dayKey, uid } from '../store.js'
import {
  GAMES,
  WINDOWS,
  STRATEGIES,
  computeStats,
  modelScores,
  generateGroups,
  localNotes,
  analyzeWithLLM,
  nextDrawInfo,
  pickGameForDay,
  todayHint,
  hitInfo,
  formatBalls,
  pad2,
  evaluateTicket,
  summarizeTickets,
  fetchLatestDraws,
  registerDraws,
  cachedDraws,
  drawsOf,
} from '../lottery.js'
import PixelIcon from './PixelIcon.vue'

const STRATEGY_LIST = Object.entries(STRATEGIES).map(([id, s]) => ({ id, ...s }))
const GAME_LIST = Object.values(GAMES).map((g) => ({ id: g.id, name: g.name, price: g.price }))

const gameId = computed(() => state.lottery.game)
const gameCfg = computed(() => GAMES[gameId.value])
const groups = computed(() => state.lottery.groups[gameId.value] || [])

const stats = computed(() => computeStats(gameId.value, state.lottery.windowSize))
const aiToday = computed(() => state.lottery.ai)

const aiActive = computed(
  () => aiToday.value && aiToday.value.day === dayKey() && aiToday.value.game === gameId.value,
)

const model = computed(() =>
  modelScores(stats.value, {
    strategy: state.lottery.strategy,
    aiScores: aiActive.value ? { ...aiToday.value.main, ...aiToday.value.extra } : null,
  }),
)

const topRows = computed(() => model.value.main.slice(0, 8))
const coldRows = computed(() =>
  [...stats.value.main.rows].sort((a, b) => b.omit - a.omit).slice(0, 3),
)
const topShare = computed(() => Math.max(...topRows.value.map((r) => r.share), 0.0001))
const notes = computed(() => localNotes(stats.value, model.value, groups.value, gameId.value))
const drawInfo = computed(() => nextDrawInfo(gameId.value))
const autoPick = computed(() => pickGameForDay())
const dayHint = computed(() => todayHint())
// 周五两彩都不开：整页只显示「今日无百万」
const isDrawDay = computed(() => dayHint.value.open)
const upcomingGame = computed(() => GAMES[dayHint.value.id])
// 非开奖日：上期开奖卡片看「下一场」那个玩法的最近一期
const displayGame = computed(() => (isDrawDay.value ? gameCfg.value : upcomingGame.value))
const displayLast = computed(() =>
  isDrawDay.value ? lastDraw.value : computeStats(upcomingGame.value.id, 30).last,
)
const lastDraw = computed(() => stats.value.last)
const nextIssue = computed(() => {
  const issue = Number(lastDraw.value?.issue || 0)
  return issue ? issue + 1 : ''
})

const hasKey = computed(() => Boolean(String(state.settings.apiKey || '').trim()))

// ---------------- 已买 / 结算 ----------------
const todayBet = computed(() =>
  state.lottery.bets.find((b) => b.day === dayKey() && b.game === gameId.value),
)
const betList = computed(() => [...state.lottery.bets].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 20))
const syncing = ref('')
const syncMsg = ref('')

function hitLabel(item) {
  if (!item) return ''
  const hit = `${item.mainHit}+${item.extraHit}`
  return item.won ? `${hit} ${item.prize}` : `${hit} 未中`
}

function payoutText(bet) {
  const sum = summarizeTickets(bet.result?.items)
  if (!sum.won) return '未中奖'
  const money = sum.amount ? `¥${sum.amount}` : ''
  const float = sum.floating ? `${sum.floating} 注浮动大奖` : ''
  return [money, float].filter(Boolean).join(' + ')
}

function winSum(bet) {
  return summarizeTickets(bet.result?.items)
}

function confirmBet() {
  if (!groups.value.length) return
  const bet = {
    id: uid(),
    day: dayKey(),
    game: gameId.value,
    issue: String(nextIssue.value || ''),
    price: gameCfg.value.price,
    sets: groups.value.map((g) => ({ main: [...g.main], extra: [...g.extra] })),
    confirmedAt: Date.now(),
    ai: aiActive.value ? { model: aiToday.value.model } : null,
    result: null,
  }
  state.lottery.bets = [bet, ...state.lottery.bets].slice(0, 60)
  flash('已记账，明天自动算奖')
}

function cancelTodayBet() {
  const bet = todayBet.value
  if (!bet) return
  state.lottery.bets = state.lottery.bets.filter((b) => b.id !== bet.id)
  flash('已撤销确认')
}

/** 把某玩法从 since 期起的新开奖同步进来，并写回持久化缓存 */
async function syncGame(game, sinceIssue) {
  syncing.value = game
  try {
    const rows = await fetchLatestDraws(game, sinceIssue)
    registerDraws(game, rows)
    state.lottery.drawCache[game] = cachedDraws(game)
    return rows
  } finally {
    syncing.value = ''
  }
}

/** 给已确认但还没结算的记录对开奖 */
function settlePending() {
  let settled = 0
  for (const bet of state.lottery.bets) {
    if (bet.result) continue
    const draws = drawsOf(bet.game)
    const draw =
      draws.find((d) => d.issue === bet.issue) || draws.find((d) => d.date === bet.day) || null
    if (!draw) continue
    bet.result = {
      issue: draw.issue,
      date: draw.date,
      main: draw.main,
      extra: draw.extra,
      at: Date.now(),
      items: bet.sets.map((set) => evaluateTicket(set, draw, bet.game)),
    }
    settled += 1
  }
  return settled
}
const aiBusy = ref(false)
const aiError = ref('')
const toast = ref('')
const busy = ref(false)
let dayTimer = null

function flash(msg) {
  toast.value = msg
  setTimeout(() => {
    if (toast.value === msg) toast.value = ''
  }, 1600)
}

function ensureToday() {
  const today = dayKey()
  if (state.lottery.day !== today) {
    state.lottery.day = today
    // 每天默认只推荐一组；用户当天加到多注不影响别的日子
    state.lottery.count = 1
    // 每天自动选玩法：今天开哪个就选哪个
    if (isDrawDay.value) state.lottery.game = autoPick.value.id
    state.lottery.groups = { ssq: [], dlt: [] }
    state.lottery.ai = null
    return true
  }
  return false
}

function regenerate() {
  if (!isDrawDay.value) return
  busy.value = true
  try {
    state.lottery.day = dayKey()
    state.lottery.groups[gameId.value] = generateGroups(stats.value, model.value, {
      count: state.lottery.count,
      gameId: gameId.value,
    })
  } finally {
    busy.value = false
  }
}

function switchGame(id) {
  if (id === gameId.value) return
  aiError.value = ''
  state.lottery.game = id
  if (!state.lottery.groups[id]?.length) regenerate()
}

function setCount(delta) {
  const next = Math.min(10, Math.max(1, state.lottery.count + delta))
  if (next === state.lottery.count) return
  state.lottery.count = next
  regenerate()
}

function setStrategy(id) {
  if (id === state.lottery.strategy) return
  state.lottery.strategy = id
  regenerate()
}

function setWindow(v) {
  if (v === state.lottery.windowSize) return
  state.lottery.windowSize = v
  regenerate()
}

async function runAI() {
  if (!hasKey.value) {
    aiError.value = '未配置 API Key：在 src/config.local.js 写 apiKey，或到「我的」页填写模型配置。'
    return
  }
  aiBusy.value = true
  aiError.value = ''
  try {
    const res = await analyzeWithLLM({
      gameId: gameId.value,
      stats: stats.value,
      model: model.value,
      settings: state.settings,
    })
    state.lottery.ai = {
      day: dayKey(),
      game: gameId.value,
      summary: res.summary,
      main: res.main,
      extra: res.extra,
      model: res.model,
      at: Date.now(),
    }
    regenerate()
    flash('AI 评分已混入模型')
  } catch (err) {
    aiError.value = err?.message || 'AI 分析失败'
  } finally {
    aiBusy.value = false
  }
}

function clearAI() {
  state.lottery.ai = null
  aiError.value = ''
  regenerate()
}

async function copyAll() {
  if (!groups.value.length) return
  const title = `${gameCfg.value.name} · ${dayKey()} · ${groups.value.length} 注`
  const body = groups.value
    .map((g) => `第${g.index}注 ${formatBalls(g, gameCfg.value)}`)
    .join('\n')
  const text = `${title}\n${body}`
  try {
    await navigator.clipboard.writeText(text)
    flash('已复制')
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand('copy')
      flash('已复制')
    } catch {
      flash('复制失败')
    }
    document.body.removeChild(ta)
  }
}

function hitText(g) {
  const info = hitInfo(g, lastDraw.value, gameCfg.value)
  if (!info) return ''
  const parts = []
  if (info.mainHit) parts.push(`中 ${info.mainHit}`)
  const extraTotal = gameCfg.value.extra.count
  parts.push(`${gameCfg.value.extra.label} ${info.extraHit}/${extraTotal}`)
  return parts.join(' · ')
}

async function syncAll({ silent = false } = {}) {
  const games = new Set(state.lottery.bets.filter((b) => !b.result).map((b) => b.game))
  if (isDrawDay.value) games.add(gameId.value)
  if (!games.size) games.add(gameId.value)
  let ok = 0
  try {
    for (const game of games) {
      const lastIssue = drawsOf(game)[0]?.issue || '00001'
      // 从「最后已买期号」或「快照最新期」里更早的那个开始抓，保证不漏
      const pendingIssues = state.lottery.bets
        .filter((b) => b.game === game && !b.result && b.issue)
        .map((b) => Number(b.issue))
        .filter(Number.isFinite)
      const since = Math.min(Number(lastIssue) || 0, ...pendingIssues) || Number(lastIssue)
      try {
        await syncGame(game, since - 1)
        ok += 1
      } catch (err) {
        if (!silent) syncMsg.value = `同步失败：${err?.message || err}`
      }
    }
    const settled = settlePending()
    if (ok || settled) {
      syncMsg.value = settled ? `已结算 ${settled} 条` : '已是最新开奖'
    }
  } finally {
    if (silent) setTimeout(() => (syncMsg.value = ''), 3000)
  }
}

onMounted(() => {
  ensureToday()
  if (isDrawDay.value && !groups.value.length) regenerate()
  // 跨零点 / 后台放了一夜：每分钟对一次日期，换天自动重出
  dayTimer = setInterval(() => {
    if (ensureToday() && isDrawDay.value) regenerate()
  }, 60000)

  // 上次同步到的新开奖先灌回引擎（统计与结算都用合并后的数据）
  for (const g of ['ssq', 'dlt']) {
    const cached = state.lottery.drawCache?.[g] || []
    if (cached.length) registerDraws(g, cached)
  }
  // 静默同步一次：既补上「上期开奖」，也让期号推断保持最新
  syncMsg.value = ''
  syncAll({ silent: true }).catch(() => {})
})

// SQLite 回灌（hydrateNative）会整体替换 state，可能把号码冲掉：空就补一组
watch(
  () => groups.value.length,
  (n) => {
    if (n === 0 && isDrawDay.value) regenerate()
  },
)

onUnmounted(() => {
  if (dayTimer) clearInterval(dayTimer)
})
</script>

<template>
  <div class="lot-page">
    <div class="lot-draw-line">
      <span :class="{ 'lot-open': dayHint.open }">
        <PixelIcon name="clock" :size="11" />
        {{ dayHint.text }}
      </span>
      <span v-if="displayLast" class="mini">
        上期 {{ displayLast.issue }}
      </span>
    </div>

    <template v-if="isDrawDay">
    <div class="card lot-setup">
      <div class="seg">
        <button
          v-for="g in GAME_LIST"
          :key="g.id"
          class="seg-btn"
          :class="{ active: gameId === g.id }"
          @click="switchGame(g.id)"
        >
          {{ g.name }}
          <i v-if="autoPick.id === g.id" class="lot-auto-dot" />
        </button>
      </div>

      <div class="lot-row">
        <span class="lot-label">组数</span>
        <div class="lot-stepper">
          <button class="btn ghost lot-step" :disabled="state.lottery.count <= 1" @click="setCount(-1)">−</button>
          <b class="lot-count">{{ state.lottery.count }}</b>
          <button class="btn ghost lot-step" :disabled="state.lottery.count >= 10" @click="setCount(1)">+</button>
        </div>
        <span class="mini">{{ state.lottery.count * gameCfg.price }} 元 · 每注 {{ gameCfg.price }} 元</span>
      </div>

      <div class="lot-row">
        <span class="lot-label">策略</span>
        <div class="seg lot-seg-sm">
          <button
            v-for="s in STRATEGY_LIST"
            :key="s.id"
            class="seg-btn"
            :class="{ active: state.lottery.strategy === s.id }"
            @click="setStrategy(s.id)"
          >
            {{ s.label }}
          </button>
        </div>
      </div>

      <div class="lot-row">
        <span class="lot-label">窗口</span>
        <div class="seg lot-seg-sm">
          <button
            v-for="w in WINDOWS"
            :key="w.value"
            class="seg-btn"
            :class="{ active: state.lottery.windowSize === w.value }"
            @click="setWindow(w.value)"
          >
            {{ w.label }}
          </button>
        </div>
      </div>

      <div class="lot-actions">
        <button class="btn primary" :disabled="busy" @click="regenerate">
          <PixelIcon name="ball" :size="12" /> 重新生成
        </button>
        <button class="btn" :disabled="aiBusy" @click="aiActive ? clearAI() : runAI()">
          <PixelIcon name="spark" :size="12" />
          {{ aiBusy ? '分析中…' : aiActive ? '取消 AI' : 'AI 分析' }}
        </button>
        <button class="btn ghost" :disabled="!groups.length" @click="copyAll">
          <PixelIcon name="upload" :size="12" /> 复制
        </button>
      </div>

      <div class="lot-meta">
        <span>{{ STRATEGIES[state.lottery.strategy].desc }}</span>
        <span class="mini">{{ stats.window }} 期样本 · 共 {{ stats.total }} 期</span>
      </div>

      <div v-if="!hasKey" class="weak-hint">
        未配置模型 → 当前为<b>纯统计模型</b>（频次 + 遗漏 + 走势）。要接入 AI 评分，在
        <b>src/config.local.js</b> 填写 apiKey，或到「我的」页配置。
      </div>
      <div v-if="aiError" class="notice warn">{{ aiError }}</div>
      <div v-if="toast" class="lot-toast">{{ toast }}</div>
    </div>

      <div class="section-title">
        <span class="tt"><PixelIcon name="ball" :size="12" class="ic" />本期号码</span>
        <span class="mini">第 {{ nextIssue }} 期 · {{ aiActive ? 'AI + 统计' : '统计' }}模型</span>
      </div>

    <div v-for="g in groups" :key="`${g.index}-${g.main.join('-')}`" class="card lot-group">
      <div class="lot-group-head">
        <span class="lot-idx">
          <i v-if="state.lottery.count === 1" class="lot-rec">推荐</i>
          {{ state.lottery.count === 1 ? '今日一组' : `第 ${g.index} 注` }}
        </span>
        <span class="mini">
          和值 {{ g.shape?.sum ?? '—' }} · 奇偶 {{ g.shape?.odd ?? '—' }}
        </span>
      </div>
      <div class="lot-balls">
        <span v-for="n in g.main" :key="`m${n}`" class="ball ball-red">{{ pad2(n) }}</span>
        <span class="lot-ball-sep" />
        <span v-for="n in g.extra" :key="`e${n}`" class="ball ball-blue">{{ pad2(n) }}</span>
      </div>
      <div class="lot-tags">
        <span class="tag">三区 {{ g.shape?.zones ?? '—' }}</span>
        <span class="tag">连号 {{ g.shape?.pairs ?? 0 }}</span>
        <span class="tag" :class="{ mute: !g.shape?.repeat }">上期重号 {{ g.shape?.repeat ?? 0 }}</span>
        <span class="tag" :class="{ warn: g.shape && !g.shape.inRange }">
          和值{{ g.shape?.inRange === false ? '偏离' : '正常' }}
        </span>
        <span v-if="lastDraw" class="tag mute">对照上期 {{ hitText(g) }}</span>
      </div>
    </div>

      <div class="card lot-confirm">
        <template v-if="!todayBet">
          <div class="lot-confirm-line">
            <span>今天这 {{ groups.length }} 注要买吗？</span>
            <span class="mini">确认后记入「已买」</span>
          </div>
          <div class="mini lot-confirm-sub">{{ gameCfg.name }} · 第 {{ nextIssue }} 期 · 合 {{ groups.length * gameCfg.price }} 元</div>
          <button class="btn primary lot-confirm-btn" @click="confirmBet">
            <PixelIcon name="check" :size="12" /> 确认已买
          </button>
        </template>
        <template v-else>
          <div class="lot-confirm-line">
            <span class="lot-confirmed">
              <PixelIcon name="check" :size="11" />
              已确认 {{ todayBet.sets.length }} 注 · 第 {{ todayBet.issue }} 期
            </span>
            <button class="mini-btn" @click="cancelTodayBet">撤销</button>
          </div>
          <div class="mini lot-confirm-sub">
            {{ dayKey() }} · {{ todayBet.sets.length * todayBet.price }} 元 · 明天自动算奖
          </div>
        </template>
      </div>

    <div class="section-title">
      <span class="tt"><PixelIcon name="target" :size="12" class="ic" />模型概率</span>
      <span class="mini">份额归一化 · 估计值</span>
    </div>
    <div class="card lot-prob">
      <div v-for="r in topRows" :key="r.n" class="lot-bar">
        <span class="lot-bar-n">{{ pad2(r.n) }}</span>
        <span class="lot-bar-track">
          <i :style="{ width: `${Math.max(4, (r.share / topShare) * 100)}%` }" />
        </span>
        <span class="lot-bar-v">{{ (r.share * 100).toFixed(1) }}%</span>
      </div>
      <div class="lot-cold">
        <span class="mini">遗漏最久</span>
        <span v-for="r in coldRows" :key="`c${r.n}`" class="tag">{{ pad2(r.n) }} · {{ r.omit }} 期</span>
      </div>
      <div class="weak-hint">
        <div v-for="(n, i) in notes" :key="i">{{ n }}</div>
      </div>
    </div>

      <div v-if="aiActive && aiToday.summary" class="card lot-ai">
        <div class="lot-ai-head">
          <span class="lot-ai-tag"><PixelIcon name="spark" :size="10" />AI 解读</span>
          <span class="mini">{{ aiToday.model }}</span>
        </div>
        <p class="lot-ai-text">{{ aiToday.summary }}</p>
      </div>
    </template>

    <template v-else>
      <div class="card lot-empty">
        <div class="lot-empty-title">今日无百万</div>
        <div class="lot-empty-sub">周五两彩都不开奖，号码下一场再出</div>
        <div class="lot-empty-next">
          <PixelIcon name="clock" :size="11" />
          下一场 {{ upcomingGame.name }} {{ dayHint.info ? `${dayHint.info.days === 1 ? '明天' : `周${'日一二三四五六'[dayHint.info.weekday]}`} ${dayHint.info.time}` : '' }}
        </div>
      </div>
      <div class="card lot-empty tip">
        今天可以先把想记的事写在「记录」里，周六再来挑号码。
      </div>
    </template>

    <div class="section-title">
      <span class="tt"><PixelIcon name="history" :size="12" class="ic" />上期开奖</span>
      <span class="mini">{{ displayGame.name }} · 对照用</span>
    </div>
    <div v-if="displayLast" :key="displayGame.id" class="card lot-last">
      <div class="lot-balls">
        <span v-for="n in displayLast.main" :key="`lm${n}`" class="ball ball-red dim">{{ pad2(n) }}</span>
        <span class="lot-ball-sep" />
        <span v-for="n in displayLast.extra" :key="`le${n}`" class="ball ball-blue dim">{{ pad2(n) }}</span>
      </div>
      <div class="lot-tags">
        <span class="tag mute">期号 {{ displayLast.issue }}</span>
        <span class="tag mute">{{ displayLast.date }}</span>
      </div>
    </div>
    <div v-else class="card empty">还没有开奖数据</div>

    <div class="section-title">
      <span class="tt"><PixelIcon name="book" :size="12" class="ic" />已买</span>
      <button class="mini-btn" :disabled="Boolean(syncing)" @click="syncAll()">
        {{ syncing ? '同步中…' : '同步开奖' }}
      </button>
    </div>
    <div v-if="syncMsg" class="lot-sync-msg">{{ syncMsg }}</div>
    <div v-if="!betList.length" class="card empty">还没有确认过号码</div>
    <div v-for="b in betList" :key="b.id" class="card lot-bet">
      <div class="lot-bet-head">
        <span>{{ b.day }} · {{ GAMES[b.game].name }} {{ b.issue }} 期</span>
        <span class="mini">{{ b.sets.length }} 注 · {{ b.sets.length * b.price }} 元</span>
      </div>
      <div v-for="(set, si) in b.sets" :key="si" class="lot-bet-row">
        <span v-for="n in set.main" :key="`m${n}`" class="ball ball-red sm">{{ pad2(n) }}</span>
        <span v-for="n in set.extra" :key="`e${n}`" class="ball ball-blue sm">{{ pad2(n) }}</span>
        <span v-if="b.result" class="lot-bet-hit" :class="{ win: b.result.items[si]?.won }">
          {{ hitLabel(b.result.items[si]) }}
        </span>
      </div>
      <div class="lot-bet-foot">
        <template v-if="b.result">
          <span class="mini">
            开奖 {{ b.result.issue }} · {{ b.result.main.map(pad2).join(' ') }} + {{ b.result.extra.map(pad2).join(' ') }}
          </span>
          <b :class="{ 'lot-win': winSum(b).won > 0 }">{{ payoutText(b) }}</b>
        </template>
        <span v-else class="mini">待开奖 · 同步后自动结算</span>
      </div>
    </div>

    <div class="foot-note">
      头奖概率 {{ displayGame.jackpotOdds }}，每一注都相同，选号方式不改变它<br />
      模型概率是历史统计的估计值 · 仅供娱乐，理性购彩
    </div>
  </div>
</template>
