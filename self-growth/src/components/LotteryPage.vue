<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { state, dayKey, uid } from '../store.js'
import { mergeSameIssueBets, undoLatestBatch, unboughtDrawRecords } from '../bets.js'
import {
  GAMES,
  WINDOWS,
  STRATEGIES,
  computeStats,
  modelScores,
  generateGroups,
  localNotes,
  explainGroupWithLLM,
  groupSignature,
  nextDrawInfo,
  pickGameForDay,
  todayHint,
  hitInfo,
  formatBalls,
  pad2,
  evaluateTicket,
  settleSets,
  summarizeTickets,
  RULES_VERSION,
  highPoolFor,
  fetchLatestDraws,
  registerDraws,
  cachedDraws,
  drawsOf,
  drawRevision,
  candidatePool,
  upcomingPeriods,
  weekPlan,
} from '../lottery.js'
import PixelIcon from './PixelIcon.vue'

const STRATEGY_LIST = Object.entries(STRATEGIES).map(([id, s]) => ({ id, ...s }))
const GAME_LIST = Object.values(GAMES).map((g) => ({ id: g.id, name: g.name, price: g.price }))

/**
 * 「今天」的反应式时钟。
 * dayHint / autoPick 里读的是 new Date()，那不是响应式依赖 —— Vue 3 的 computed
 * 在没有任何依赖时会永久冻结在首次求值那一刻（实测）。App 在后台放一夜后，
 * 页面仍然认为「今天是昨天那个玩法开奖」：自动切错票种、已买卡片还会拿
 * 另一个票种同期号的开奖号码去显示（2026-12-02 用户反馈）。
 * 下面的定时器 / 切回前台会推进这个时钟，所有「今天」口径都从它取值。
 */
const nowTick = ref(new Date())

const gameId = computed(() => state.lottery.game)
const gameCfg = computed(() => GAMES[gameId.value])
/**
 * 已经买过的期次（每期各自号码后，从 bets[].periods 里取）。
 * 只给「本周常规」算剩余期数用；本期号码列表不再跳过它们。
 */
const boughtIssues = computed(() => {
  const out = { ssq: new Set(), dlt: new Set() }
  for (const b of state.lottery.bets) {
    const issues = Array.isArray(b.periods) && b.periods.length ? b.periods.map((p) => p.issue) : [b.issue]
    const set = out[b.game] || out.ssq
    for (const i of issues) if (i) set.add(String(i))
  }
  return out
})

/** 已买期次 → 那期实际买的号码（本期号码碰上已买期次要显示票上的那组） */
const boughtSets = computed(() => {
  const out = { ssq: new Map(), dlt: new Map() }
  for (const b of state.lottery.bets) {
    const m = out[b.game] || out.ssq
    const periods = Array.isArray(b.periods) && b.periods.length ? b.periods : [{ issue: b.issue, sets: b.sets }]
    for (const p of periods) {
      const issue = String(p.issue || '')
      const sets = Array.isArray(p.sets) && p.sets.length ? p.sets : b.sets || []
      if (issue && sets.length) m.set(issue, sets)
    }
  }
  return out
})
const boughtOfGame = computed(() => boughtSets.value[gameId.value] || new Map())

/**
 * 本期号码的期次：永远从「今天这期」开始，按设置期数连续排。
 * 原来会跳过已买期次 —— 12-02 当天买过 12-02/12-05 后，「本期」直接顺延到 12-07
 * （2026-12-02 用户反馈：今天明明是 12-02，本期却推荐 12-07）。
 */
const periodList = computed(() => {
  // 开奖同步（drawRevision）/ 换天都会推后期号：不接这两个依赖，列表会停在旧期次上
  void drawRevision.value
  void state.lottery.day
  return upcomingPeriods(gameId.value, state.lottery.periods)
})

/**
 * 多期：`groups[game]` 存的是「每期推荐（还没买）的号码」[{ issue, date, label, sets }]。
 * 已买的票不在这里——它们只在「已买」里看，本期号码只放推荐/待买。
 */
const periodData = computed(() => {
  const list = periodList.value
  if (!list.length) return []
  const raw = state.lottery.groups[gameId.value]
  const arr = Array.isArray(raw) ? raw : []
  // 老数据（纯数组、没有按期存）：整体当成列表第一期的号码
  const legacy = arr.length > 0 && !(arr[0] && Array.isArray(arr[0].sets))
  const byIssue = new Map(arr.filter((p) => p && Array.isArray(p.sets)).map((p) => [String(p.issue), p]))
  return list.map((p, i) => {
    const issue = String(p.issue)
    // 旧版本把已买号码也存进过 groups：和票上相同的丢掉，否则会多出一注重复号码
    const sets = draftSetsOf(
      byIssue.get(issue)?.sets || (legacy && i === 0 ? arr : []),
      boughtOfGame.value.get(issue) || [],
    )
    return { issue: p.issue, date: p.date, label: p.label, sets }
  })
})
const activePeriodIndex = computed(() =>
  Math.min(Math.max(0, Number(state.lottery.periodIndex) || 0), Math.max(0, periodData.value.length - 1)),
)
const activePeriod = computed(() => periodData.value[activePeriodIndex.value] || null)
const groups = computed(() => activePeriod.value?.sets || [])

// 同步进来的新开奖在 lottery.js 里是模块级缓存 → 用它导出的版本号接进 computed 依赖，
// 保证「同步到新开奖」后 统计/模型概率/上期开奖/解读 一起刷新（否则会和号码对不上）
const stats = computed(() => {
  void drawRevision.value
  return computeStats(gameId.value, state.lottery.windowSize)
})
const aiToday = computed(() => state.lottery.ai)

const aiActive = computed(() => {
  void nowTick.value // 「今天」也是依赖：跨天后昨天的解读要自动失效
  return Boolean(aiToday.value && aiToday.value.day === dayKey() && aiToday.value.game === gameId.value)
})

// AI 评分是「那一刻的参数 + 那一刻的数据」算出来的：窗口/策略变了就不再混入，
// 否则号码按新模型出、解读还按旧参数讲，两边对不上（用户 2026-11-30 反馈的现象）。
const aiStale = computed(() => {
  if (!aiActive.value) return false
  const ai = aiToday.value
  if (Number(ai.window) !== Number(state.lottery.windowSize)) return true
  if (String(ai.strategy || '') !== String(state.lottery.strategy)) return true
  // 解读是「针对某一注」的：号码或选中注变了就过期
  if (ai.signature && selectedGroup.value && ai.signature !== groupSignature(selectedGroup.value)) return true
  return false
})
const aiUsable = computed(() => aiActive.value && !aiStale.value)

// AI 只解读「选中的那一注」，不再混进评分改号码（那会让解读与号码对不上）
const model = computed(() =>
  modelScores(stats.value, { strategy: state.lottery.strategy }),
)

// 多注时「当前分析的那一注」：点号码卡切换
const selectedIndex = computed(() =>
  Math.min(Math.max(0, Number(state.lottery.selectedIndex) || 0), Math.max(0, groups.value.length - 1)),
)
const selectedGroup = computed(() => groups.value[selectedIndex.value] || null)

/* ---------- 号码卡里的「本注概率 / AI 解读」面板（同时只开一块） ---------- */
const panel = ref('')
const panelKey = (pi, gi, kind) => `${periodData.value[pi]?.issue || pi}|${gi}|${kind}`
const panelOpen = (pi, gi, kind) => panel.value === panelKey(pi, gi, kind)
function toggleProb(gi, pi) {
  selectGroup(gi, pi)
  const key = panelKey(pi, gi, 'prob')
  panel.value = panel.value === key ? '' : key
}
async function toggleAI(gi, pi) {
  selectGroup(gi, pi)
  const key = panelKey(pi, gi, 'ai')
  if (panel.value === key) {
    panel.value = ''
    return
  }
  panel.value = key
  aiError.value = ''
  // 已有这注的有效解读就直接显示；换了注 / 参数变了就地重算
  if (hasKey.value && !aiUsable.value) await runAI()
}

/** 选中那一注每个号的模型份额与排名（模型概率区就展示这些） */
const groupPicks = computed(() => {
  const g = selectedGroup.value
  const mainRank = new Map(model.value.main.map((r, i) => [r.n, i + 1]))
  const mainShare = new Map(model.value.main.map((r) => [r.n, r.share]))
  const extraRank = new Map(model.value.extra.map((r, i) => [r.n, i + 1]))
  const extraShare = new Map(model.value.extra.map((r) => [r.n, r.share]))
  if (!g) return { main: [], extra: [], sumShare: 0, avgRank: 0, mainTotal: 0, extraTotal: 0 }
  const main = g.main.map((n) => {
    const row = stats.value.main.rows.find((r) => r.n === n)
    return {
      n,
      share: mainShare.get(n) || 0,
      rank: mainRank.get(n) || 0,
      heat: row?.heat || 'warm',
      omit: row?.omit ?? 0,
      freq: row?.freq ?? 0,
    }
  })
  const extra = g.extra.map((n) => ({ n, share: extraShare.get(n) || 0, rank: extraRank.get(n) || 0 }))
  const sumShare = [...main, ...extra].reduce((a, x) => a + x.share, 0)
  const avgRank = main.length ? main.reduce((a, x) => a + x.rank, 0) / main.length : 0
  return { main, extra, sumShare, avgRank, mainTotal: stats.value.main.rows.length, extraTotal: stats.value.extra.rows.length }
})

const coldRows = computed(() =>
  [...stats.value.main.rows].sort((a, b) => b.omit - a.omit).slice(0, 3),
)
// 前 8 名是随模型走的：展示时现算，不用生成时存下的旧值（那会在同步新开奖后过期）
const top8Set = computed(() => new Set(model.value.main.slice(0, 8).map((r) => r.n)))
const topHitsOf = (g) => (g?.main || []).filter((n) => top8Set.value.has(n)).length

const maxShare = computed(() =>
  Math.max(...model.value.main.map((r) => r.share), ...model.value.extra.map((r) => r.share), 0.0001),
)
// 推荐注只从「份额前 N」里抽（见 lottery.js candidatePool），页面把这个口径写出来
const poolSize = computed(() => candidatePool(gameCfg.value, model.value.main.length))
// 单价：基本 2 元；大乐透开追加就是 3 元（用户习惯「一注加倍」）
const unitPrice = computed(
  () => gameCfg.value.price + (gameCfg.value.append && state.lottery.append ? gameCfg.value.append.price : 0),
)
/* ---------- 待买（推荐）注数 ---------- */
/** 还有推荐号码的期次：价格与「确认已买」只算这些 */
const toBuyPeriods = computed(() => periodData.value.filter((p) => (p.sets || []).length > 0))
const toBuyTickets = computed(() => periodData.value.reduce((a, p) => a + (p.sets || []).length, 0))
const totalCost = computed(() => toBuyTickets.value * unitPrice.value)

const week = computed(() => {
  // 同步到新开奖后「未来几期」的期号会变（26137→26138），不接 drawRevision 会一直显示旧口径
  void drawRevision.value
  void state.lottery.day
  return weekPlan(new Date(), {
    append: state.lottery.append,
    skip: { ssq: [...boughtIssues.value.ssq], dlt: [...boughtIssues.value.dlt] },
  })
})
const weekTotal = computed(() => Object.values(week.value).reduce((a, x) => a + x.cost, 0))

/** 本周已买了几期（当前玩法），用来说明「期数为什么少了」 */
const boughtThisWeek = computed(() => {
  const now = new Date(nowTick.value)
  const start = new Date(now)
  start.setDate(start.getDate() - ((now.getDay() + 6) % 7))
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  end.setHours(23, 59, 59, 999)
  let n = 0
  for (const b of state.lottery.bets) {
    if (b.game !== gameId.value) continue
    const ps = Array.isArray(b.periods) && b.periods.length ? b.periods : [{ issue: b.issue, date: b.day }]
    for (const p of ps) {
      const d = new Date(`${p.date || b.day}T12:00:00`)
      if (!Number.isNaN(d.getTime()) && d >= start && d <= end) n += 1
    }
  }
  return n
})

/**
 * 从今天到本周日还有几期（含已买的）。
 * 本期号码列表是连续排的，套用时不能只算未买期数，否则会少一期（列表被已买期次占掉）。
 */
function periodsThroughSunday(now = new Date()) {
  const end = new Date(now)
  end.setDate(end.getDate() + (7 - ((now.getDay() + 6) % 7) - 1))
  end.setHours(23, 59, 59, 999)
  return upcomingPeriods(gameId.value, 10, now).filter((p) => new Date(`${p.date}T23:59:59`) <= end).length
}

/** 一键套用「本周常规」：1 注 × 本周剩余期数 ×（大乐透含追加） */
function applyWeek() {
  const w = week.value[gameId.value]
  if (!w?.periods) {
    flash('本周没有剩余期次了')
    return
  }
  const span = Math.min(10, Math.max(1, periodsThroughSunday()))
  state.lottery.count = 1
  state.lottery.periods = span
  state.lottery.periodIndex = 0
  if (gameCfg.value.append) state.lottery.append = true
  ensurePeriods()
  flash(`已套用本周 ${span} 期（已买的期显示为已买）`)
}

const weekSpent = computed(() => {
  const now = new Date(nowTick.value)
  const start = new Date(now)
  start.setDate(start.getDate() - ((now.getDay() + 6) % 7))
  start.setHours(0, 0, 0, 0)
  const out = { ssq: 0, dlt: 0, total: 0 }
  for (const b of state.lottery.bets) {
    // 按「每注自己的购买日」算周消费：预买与当天补买合并后也不丢归属
    for (const p of betPeriods(b)) {
      for (const s of setsOfPeriod(b, p)) {
        const d = new Date(`${s.day || b.day || '1970-01-01'}T12:00:00`)
        if (Number.isNaN(d.getTime()) || d < start) continue
        const amount = setPrice(s, b)
        if (out[b.game] !== undefined) out[b.game] += amount
        out.total += amount
      }
    }
  }
  return out
})

function setPeriods(delta) {
  const next = Math.min(10, Math.max(1, state.lottery.periods + delta))
  if (next === state.lottery.periods) return
  state.lottery.periods = next
  ensurePeriods()
}

function toggleAppend() {
  if (!gameCfg.value.append) return
  state.lottery.append = !state.lottery.append
}

/** 大乐透已结算的票是否用了「奖池 ≥ 8 亿」档（已买卡片上标一下） */
function betHighPool(bet) {
  return Object.values(bet?.results || {}).some((r) => (r?.items || []).some((it) => it.highPool))
}
const notes = computed(() => localNotes(stats.value, model.value, groups.value, gameId.value))
const drawInfo = computed(() => nextDrawInfo(gameId.value, nowTick.value))
const autoPick = computed(() => pickGameForDay(nowTick.value))
const dayHint = computed(() => todayHint(nowTick.value))
// 周五两彩都不开：整页只显示「今日无百万」
const isDrawDay = computed(() => dayHint.value.open)
const upcomingGame = computed(() => GAMES[dayHint.value.id])
// 底部「头奖概率」文案跟着当天玩法走（周五看下一场）
const displayGame = computed(() => (isDrawDay.value ? gameCfg.value : upcomingGame.value))
const lastDraw = computed(() => stats.value.last)
/**
 * 各票种最近 60 期开奖（按期号索引）。
 * 两个票种的期号是同一套 YYnnn 编号、会撞在一起（比如 26138 期两个都有），
 * 所以必须按票种分开建表，不能只建「当前玩法」一张。
 */
const drawMaps = computed(() => {
  void drawRevision.value
  const out = {}
  for (const id of Object.keys(GAMES)) {
    const m = new Map()
    for (const d of drawsOf(id).slice(0, 60)) m.set(String(d.issue), d)
    out[id] = m
  }
  return out
})
const periodDrawOf = (issue, game = gameId.value) => drawMaps.value[game]?.get(String(issue || '')) || null
const nextIssue = computed(() => {
  const issue = Number(lastDraw.value?.issue || 0)
  return issue ? issue + 1 : ''
})

const hasKey = computed(() => Boolean(String(state.settings.apiKey || '').trim()))

const windowLabel = (v) => WINDOWS.find((w) => w.value === Number(v))?.label || '—'
const aiWindowLabel = computed(() => windowLabel(aiToday.value?.window))
const currentParamsLabel = computed(
  () => `${windowLabel(state.lottery.windowSize)} · ${STRATEGIES[state.lottery.strategy]?.label || '—'}`,
)

// ---------------- 已买 / 结算 ----------------
/** 本期（今天这期）的期号 —— 「本期号码」列表的第一条 */
const todayPeriodIssue = computed(() => String(periodList.value[0]?.issue || ''))
/**
 * 今天这期的已买单子：按期号找，不看记账日。
 * 多期票可能是前几天记的账（11-30 买的 12-02 这期），按 day 找会漏，导致重复提示购买。
 */
const todayBet = computed(() => {
  const issue = todayPeriodIssue.value
  if (!issue) return null
  const list = state.lottery.bets.filter(
    (b) => b.game === gameId.value && betPeriods(b).some((p) => String(p.issue) === issue),
  )
  // 同一期可能有多张单（先买 1 注、后来又追加了 2 注）：优先今天记的账
  return list.find((b) => b.day === dayKey()) || list[0] || null
})
/** 这一期所有已买单里的注（同一期多张单也汇总） */
const todayBetSets = computed(() => {
  const issue = todayPeriodIssue.value
  const out = []
  for (const b of state.lottery.bets) {
    if (b.game !== gameId.value) continue
    const p = betPeriods(b).find((x) => String(x.issue) === issue)
    if (p) out.push(...setsOfPeriod(b, p))
  }
  return out
})
/** 本期已确认金额：每注按自己的单价算（可能混着基本/追加） */
const todayBetCost = computed(() => {
  const issue = todayPeriodIssue.value
  let sum = 0
  for (const b of state.lottery.bets) {
    if (b.game !== gameId.value) continue
    const p = betPeriods(b).find((x) => String(x.issue) === issue)
    if (!p) continue
    for (const s of setsOfPeriod(b, p)) sum += setPrice(s, b)
  }
  return sum
})
/** 这一期有没有「刚确认、还没撤」的批次：没有就不显示撤销，避免一路撤到老票 */
const todayUndoable = computed(() => {
  const issue = todayPeriodIssue.value
  if (!issue) return false
  return state.lottery.bets.some(
    (b) =>
      b.game === gameId.value &&
      betPeriods(b).some(
        (p) =>
          String(p.issue) === issue &&
          p.lastBatch &&
          (p.sets || []).some((s) => String(s.batch || '') === String(p.lastBatch)),
      ),
  )
})
/**
 * 一笔单子的「开奖日期」：多期取最后一期（卡片头显示的期次区间里最晚那期）。
 * 老数据没有 periods.date 时回落到购买日，再没有就空串（排到最后）。
 */
function betDrawDate(bet) {
  const dates = betPeriods(bet)
    .map((p) => String(p.date || ''))
    .filter(Boolean)
    .sort()
  return dates.length ? dates[dates.length - 1] : String(bet.day || '')
}

/** 按期号升序（合并后的期次可能不是顺序写入的） */
function sortedPeriods(bet) {
  return [...betPeriods(bet)].sort((a, b) => Number(a.issue) - Number(b.issue))
}

function periodLabel(p) {
  return String(p?.label || (p?.date ? p.date.slice(5) : '') || '')
}

/** 卡片主标题：期号（多期给区间），不再把购买日放主位 */
function betIssueText(bet) {
  const ps = sortedPeriods(bet)
  if (!ps.length) return `${bet.issue} 期`
  return ps.length > 1
    ? `${ps[0].issue}–${ps[ps.length - 1].issue} 期（${ps.length} 期）`
    : `${ps[0].issue} 期`
}

/** 开奖日 + 星期，给 only-draw 记录用 */
function drawDateText(date) {
  const d = new Date(`${date}T12:00:00`)
  if (Number.isNaN(d.getTime())) return String(date || '')
  return `${date.slice(5)} 周${'日一二三四五六'[d.getDay()]}`
}

/** 副标题：开奖日（预买 11-30、开奖 12-02 这种情况一眼能分开） */
function betDrawText(bet) {
  const ps = sortedPeriods(bet)
  if (!ps.length) return ''
  return ps.length > 1
    ? `开奖 ${periodLabel(ps[0])}–${periodLabel(ps[ps.length - 1])}`
    : `开奖 ${periodLabel(ps[0])}`
}

/** 每注单价：新数据每注自描述；老数据回落到单子的 price */
function setPrice(set, bet) {
  const p = Number(set?.price)
  return p > 0 ? p : Number(bet?.price) > 0 ? Number(bet.price) : 2
}

/** 每注是否追加：新数据每注自描述；老数据回落到单子的 append */
function setAppend(set, bet) {
  return set?.append === undefined ? Boolean(bet?.append) : Boolean(set.append)
}

/** 一张卡的总金额 = 每注单价求和（同一期可混着 2 元基本 / 3 元追加） */
function betCost(bet) {
  let sum = 0
  for (const p of betPeriods(bet)) for (const s of setsOfPeriod(bet, p)) sum += setPrice(s, bet)
  return sum
}

/** 追加标记：全追加 / 部分追加 / 无 */
function betAppendText(bet) {
  const sets = betPeriods(bet).flatMap((p) => setsOfPeriod(bet, p))
  if (!sets.length) return ''
  const n = sets.filter((s) => setAppend(s, bet)).length
  if (!n) return ''
  return n === sets.length ? '追加' : `含追加 ${n}/${sets.length}`
}

/**
 * 每种彩票的全部开奖（嵌入的历史快照 + 运行时同步的新开奖）。
 * 没买的每一期都要在「已买」列表里补一条只有开奖号码的记录（从最早一期到现在都补齐）。
 */
const allDrawsByGame = computed(() => {
  void drawRevision.value
  const out = {}
  for (const id of Object.keys(GAMES)) out[id] = drawsOf(id)
  return out
})
const unboughtDraws = computed(() => unboughtDrawRecords(state.lottery.bets, allDrawsByGame.value))

/**
 * 已买 + 未买开奖记录，按开奖时间倒序（最新一期在最上面）。
 * 同一天的多笔（用户常一次买双色球+大乐透好几期）再按确认时间倒序 ——
 * 原来只比 `a.day < b.day ? 1 : -1`，same-day 时恒返回 -1，等于把顺序整体倒过来。
 * 全量历史有几千期，默认只渲染前 20 条，底部「加载更多」分页追加，避免 WebView 卡死。
 */
const betListAll = computed(() =>
  [...state.lottery.bets, ...unboughtDraws.value].sort((a, b) => {
    const da = betDrawDate(a)
    const db = betDrawDate(b)
    if (da !== db) return da < db ? 1 : -1
    const ca = Number(a.confirmedAt) || 0
    const cb = Number(b.confirmedAt) || 0
    if (ca !== cb) return cb - ca
    return String(b.id || '') < String(a.id || '') ? -1 : 1
  }),
)
const BET_PAGE_SIZE = 50
const betLimit = ref(20)
const betList = computed(() => betListAll.value.slice(0, betLimit.value))
const betListRest = computed(() => Math.max(0, betListAll.value.length - betList.value.length))
function loadMoreBets() {
  betLimit.value += BET_PAGE_SIZE
}
const syncing = ref('')
const syncMsg = ref('')

function setsOfPeriod(bet, p) {
  if (Array.isArray(p.sets) && p.sets.length) return p.sets
  return bet.sets || []
}

function totalTickets(bet) {
  return betPeriods(bet).reduce((a, p) => a + setsOfPeriod(bet, p).length, 0)
}

function settledPeriods(bet) {
  return betPeriods(bet).filter((p) => periodResult(bet, p.issue)).length
}

function periodHasPrize(bet, p) {
  const r = periodResult(bet, p.issue)
  return Boolean(r && summarizeTickets(r.items).won)
}

/** 这一期是否已结算（有开奖结果） */
function periodSettled(bet, p) {
  return Boolean(periodResult(bet, p.issue))
}

function hitLabel(item) {
  if (!item) return ''
  const hit = `${item.mainHit}+${item.extraHit}`
  return item.won ? `${hit} ${item.prize}` : `${hit} 未中`
}

function payoutText(bet) {
  const sum = summarizeTickets(betAllItems(bet))
  if (!sum.won) return '未中奖'
  const money = sum.amount ? `¥${sum.amount}` : ''
  const float = sum.floating
    ? `${sum.floating} 注浮动大奖${sum.appendFloating ? `（其中 ${sum.appendFloating} 注含追加 80%）` : ''}`
    : ''
  return [money, float].filter(Boolean).join(' + ')
}

/** 卡片底部结论：未开奖不要写「未中奖」 */
function betResultText(bet) {
  const total = betPeriods(bet).length
  const settled = settledPeriods(bet)
  if (!settled) return '待开奖'
  if (settled < total) return `${payoutText(bet)}（还有 ${total - settled} 期待开奖）`
  return payoutText(bet)
}

function winSum(bet) {
  return summarizeTickets(betAllItems(bet))
}

function confirmBet() {
  const list = toBuyPeriods.value
  if (!list.length) return
  const today = dayKey()
  const price = unitPrice.value
  const append = Boolean(gameCfg.value.append && state.lottery.append)
  // 一次确认 = 一个批次（撤销时只回退这一批）
  const batch = uid()
  const at = Date.now()
  // 每注带自己的单价/追加/购买日/批次：合并成一张卡也能按注算钱、按批撤销
  const mk = (g) => ({ main: [...g.main], extra: [...g.extra], price, append, day: today, batch, at })
  // 一期一张单：12-02 和 12-05 是两期，分开记；同一期多注再合并
  const fresh = list.map((p) => {
    const sets = (p.sets || []).map(mk)
    return {
      id: uid(),
      day: today,
      days: [today],
      game: gameId.value,
      issue: String(p.issue),
      periods: [{ issue: p.issue, date: p.date, label: p.label, sets }],
      price,
      append,
      sets,
      confirmedAt: at,
      ai: aiActive.value ? { model: aiToday.value.model } : null,
      result: null,
    }
  })
  const merged = mergeSameIssueBets([...state.lottery.bets, ...fresh])
    .sort((a, b) => (Number(b.confirmedAt) || 0) - (Number(a.confirmedAt) || 0))
    .slice(0, 60)
  // 这次确认的期次标成「可撤销」；更早确认的不受影响
  for (const b of fresh) {
    const target = merged.find(
      (x) => x.game === b.game && (x.periods || []).some((p) => String(p.issue) === b.issue),
    )
    const tp = target?.periods?.find((p) => String(p.issue) === b.issue)
    if (tp) tp.lastBatch = batch
  }
  state.lottery.bets = merged
  // 被合并的期次结算作废了 → 立刻按合并后的号码重算（没开奖就跳过）
  settlePending()
  // 已确认的推荐从「本期号码」拿掉（买过的只在「已买」看），下一期号码重新生成
  const entries = (state.lottery.groups[gameId.value] || []).slice()
  for (const p of list) {
    const j = entries.findIndex((e) => String(e.issue) === String(p.issue))
    if (j >= 0) entries[j] = { ...entries[j], sets: [] }
  }
  state.lottery.groups[gameId.value] = entries
  flash('已记账，明天自动算奖')
}

/** 撤销：只回退「这一期刚确认」的那一批，原来买的注不动；撤完按钮就消失 */
function cancelTodayBet() {
  const issue = todayPeriodIssue.value
  if (!issue) return
  const { bets, removed } = undoLatestBatch(state.lottery.bets, gameId.value, issue)
  if (!removed) {
    flash('当前这期没有刚确认的注')
    return
  }
  state.lottery.bets = bets
  // 这批号码撤掉后，这一期的结算要按剩下的注重算
  settlePending()
  flash(`已撤销最近一次确认（${removed} 注）`)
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
/** 这笔单子的期次列表（老数据只有 issue/day 一期） */
function betPeriods(bet) {
  if (Array.isArray(bet.periods) && bet.periods.length) return bet.periods
  // 老记录没存 periods：日期优先按该期开奖日推，退不回来再用已结算结果的开奖日，最后才用记账日
  const draw = drawsOf(bet.game).find((d) => String(d.issue) === String(bet.issue))
  const date =
    draw?.date || (bet.result && bet.result.issue === bet.issue && bet.result.date) || bet.day
  return [{ issue: bet.issue, date, label: '' }]
}

function periodResult(bet, issue) {
  if (bet.results && bet.results[issue]) return bet.results[issue]
  if (bet.result && bet.result.issue === issue) return bet.result
  return null
}

/** 这一期的开奖号码：优先用结算结果里存的开奖号，没结算但已抓到开奖也有 */
function periodDraw(bet, p) {
  const r = periodResult(bet, p.issue)
  if (r && Array.isArray(r.main) && r.main.length) return r
  // 只能按这张票自己的票种查：26138 期双色球已经开奖、大乐透还没开，
  // 用页面当前玩法去查就会把双色球的号显示到「大乐透 26138 期」那张卡上
  return periodDrawOf(p.issue, bet.game)
}

/** 这笔单子所有已结算期的中奖明细 */
function betAllItems(bet) {
  const out = []
  for (const p of betPeriods(bet)) {
    const r = periodResult(bet, p.issue)
    if (r?.items) out.push(...r.items)
  }
  return out
}

function periodText(bet, p) {
  const r = periodResult(bet, p.issue)
  if (!r) return '待开奖'
  const sum = summarizeTickets(r.items)
  if (!sum.won) return '未中'
  return [sum.amount ? `¥${sum.amount}` : '', sum.floating ? `${sum.floating} 注浮动` : '']
    .filter(Boolean)
    .join(' + ')
}

function settlePending() {
  let settled = 0
  for (const bet of state.lottery.bets) {
    const periods = betPeriods(bet)
    const draws = drawsOf(bet.game)
    if (!bet.results || typeof bet.results !== 'object') bet.results = {}
    if (bet.result && bet.result.issue && !bet.results[bet.result.issue]) {
      bet.results[bet.result.issue] = bet.result
    }
    for (const p of periods) {
      const sets = Array.isArray(p.sets) && p.sets.length ? p.sets : bet.sets
      const cached = bet.results[p.issue]
      // 已结算：奖级表版本一致 **且** items 注数与当前注数一致
      // （合并新增注后 items 会变短，必须重算，不能只看「有没有 items」）
      if (
        cached?.items &&
        cached.items.length === (sets || []).length &&
        Number(cached.rulesVersion) === RULES_VERSION
      ) {
        continue
      }
      const draw =
        draws.find((d) => d.issue === p.issue) ||
        (p.date ? draws.find((d) => d.date === p.date) : null) ||
        null
      if (!draw) continue
      bet.results[p.issue] = {
        issue: draw.issue,
        date: draw.date,
        main: draw.main,
        extra: draw.extra,
        at: Date.now(),
        rulesVersion: RULES_VERSION,
        // 逐注结算：这一期有几注就出几条 items，顺序与 sets 一致
        items: settleSets(sets, draw, bet.game, {
          // 合并后同一期可能混着基本/追加，按每注自己的标记结算
          appendOf: (set) => setAppend(set, bet),
          // 奖池从开奖数据里自动判定（上一期开奖后的奖池 ≥ 8 亿 → 新规上浮档）
          highPool: highPoolFor(bet.game, draw),
        }),
      }
      settled += 1
    }
    bet.done = periods.every((p) => {
      const sets = Array.isArray(p.sets) && p.sets.length ? p.sets : bet.sets || []
      const r = bet.results[p.issue]
      return Boolean(r?.items && r.items.length === sets.length)
    })
  }
  return settled
}
const aiBusy = ref(false)
const aiError = ref('')
const toast = ref('')
const busy = ref(false)
let dayTimer = null
let lastAutoSyncAt = 0

/* ---------- 开奖信息：下拉刷新 + 到点自动抓 ---------- */
const pageRef = ref(null)
const pullDist = ref(0)
const refreshing = ref(false)
const PULL_FIRE = 46
let pageEl = null
let touchY = 0
let dragging = false
let refreshStartedAt = 0

/** 页面滚动容器（App.vue 的 .main，body 不滚） */
function scroller() {
  return document.querySelector('.main')
}

function onTouchStart(e) {
  if (e.touches.length !== 1) return
  // 上一次手势被系统打断（来电话/切后台）可能留下半截状态，先归一
  if (!refreshing.value && pullDist.value) pullDist.value = 0
  if (refreshing.value) return
  const sc = scroller()
  if (sc && sc.scrollTop > 0) return
  touchY = e.touches[0].clientY
  dragging = true
}

function onTouchMove(e) {
  if (!dragging || refreshing.value) return
  const dy = e.touches[0].clientY - touchY
  const sc = scroller()
  if (dy <= 0 || (sc && sc.scrollTop > 0)) {
    if (pullDist.value) pullDist.value = 0
    return
  }
  // 阻尼：手指拉 ~110px 才到触发线，避免滑动页面时误刷
  pullDist.value = Math.min(84, dy * 0.42)
  if (pullDist.value > 6 && e.cancelable) e.preventDefault()
}

async function onTouchEnd() {
  if (!dragging) return
  dragging = false
  if (refreshing.value) return
  if (pullDist.value < PULL_FIRE) {
    pullDist.value = 0
    return
  }
  refreshing.value = true
  refreshStartedAt = Date.now()
  pullDist.value = PULL_FIRE
  try {
    await refreshDraws()
  } catch (err) {
    syncMsg.value = `刷新失败：${err?.message || err}`
  } finally {
    refreshing.value = false
    pullDist.value = 0
  }
}

/** 下拉/自动刷新共用：缓存灌回引擎 → 联网抓最新 → 结算已买 */
async function refreshDraws({ quiet = false } = {}) {
  for (const g of ['ssq', 'dlt']) {
    const cached = state.lottery.drawCache?.[g] || []
    if (cached.length) registerDraws(g, cached)
  }
  if (isDrawDay.value && !state.lottery.groups[gameId.value]?.length) ensurePeriods()
  await syncAll({ silent: true, quiet: true })
  const settled = settlePending()
  if (!quiet) {
    syncMsg.value = settled ? `已结算 ${settled} 条` : '已是最新开奖'
    setTimeout(() => {
      if (syncMsg.value) syncMsg.value = ''
    }, 2200)
  }
}

/** 该玩法的开奖时间（当天分钟数） */
function drawMinutes(game) {
  const [h, m] = String(GAMES[game]?.drawTime || '21:25')
    .split(':')
    .map(Number)
  return (h || 21) * 60 + (m || 25)
}

/** 过了今天的开奖点，但最新开奖日期还不是今天 → 该抓了 */
function awaitingDraw(now) {
  if (!isDrawDay.value) return false
  if (now.getHours() * 60 + now.getMinutes() < drawMinutes(gameId.value)) return false
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  return String(drawsOf(gameId.value)[0]?.date || '') !== today
}

/** 已买未结算、且该期开奖时间已过（数据源延迟 / 当天错过同步） */
function overduePending(now) {
  // 日期一律从 now 推，不用 dayKey()，否则这个函数没法用别的日期验
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  const nowMin = now.getHours() * 60 + now.getMinutes()
  return state.lottery.bets.some((b) => {
    if (b.result || b.done) return false
    const periods = Array.isArray(b.periods) && b.periods.length ? b.periods : [{ date: '' }]
    return periods.some((p) => {
      const d = String(p.date || '')
      if (!d) return false
      if (d < today) return true
      return d === today && nowMin >= drawMinutes(b.game)
    })
  })
}

/** 每分钟跑一次：开奖点后每分钟抓（500.com 出号会晚几分钟），老账降频到 10 分钟；仅前台 */
function maybeAutoSync() {
  if (document.hidden || refreshing.value || syncing.value) return
  const now = new Date()
  const hot = awaitingDraw(now)
  const warm = !hot && overduePending(now)
  const gap = hot ? 60000 : warm ? 600000 : 0
  if (!gap || Date.now() - lastAutoSyncAt < gap) return
  lastAutoSyncAt = Date.now()
  refreshDraws({ quiet: true }).catch(() => {})
}

/** 从后台切回前台：先对日期，再补抓开奖 */
function onVisible() {
  if (document.hidden) {
    // 切后台时手势必然被打断，别把半截下拉或「刷新中」带到前台
    dragging = false
    pullDist.value = 0
    refreshing.value = false
    return
  }
  lastAutoSyncAt = 0
  nowTick.value = new Date()
  if (ensureToday() && isDrawDay.value) regenerate()
  maybeAutoSync()
}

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
    // 每天默认：未来 1 期 · 每期 1 注
    state.lottery.count = 1
    state.lottery.periods = 1
    // 每天自动选玩法：今天开哪个就选哪个（当场算，不用可能已过时的 computed）
    const hint = todayHint()
    if (hint.open) state.lottery.game = hint.id
    state.lottery.groups = { ssq: [], dlt: [] }
    state.lottery.ai = null
    return true
  }
  return false
}

/** 旧版本把已买号码也存进过 groups：和票上相同的直接丢掉（否则会多出一注重复号码） */
function draftSetsOf(sets, bought) {
  const keys = new Set((bought || []).map((s) => `${s.main}|${s.extra}`))
  return (Array.isArray(sets) ? sets : []).filter(
    (s) => s && Array.isArray(s.main) && Array.isArray(s.extra) && !keys.has(`${s.main}|${s.extra}`),
  )
}

/**
 * 保证「每一期」都有号码：
 * - 每期注数 = 设置注数（已买的票不占名额，只额外显示）；
 * - 不改已有待买注的号码（用户可能已经看过）；
 * - 已买期次一张票都不动。
 */
function ensurePeriods({ force = false } = {}) {
  if (!isDrawDay.value) return
  const list = periodList.value
  if (!list.length) return
  const stored = Array.isArray(state.lottery.groups[gameId.value]) ? state.lottery.groups[gameId.value] : []
  const byIssue = new Map(
    stored.filter((p) => p && Array.isArray(p.sets)).map((p) => [String(p.issue), p]),
  )
  const want = Math.min(10, Math.max(0, Math.round(Number(state.lottery.count) || 0)))
  const entries = list.map((p) => {
    const issue = String(p.issue)
    const bought = boughtOfGame.value.get(issue) || []
    let sets = force ? [] : draftSetsOf(byIssue.get(issue)?.sets, bought)
    if (sets.length > want) sets = sets.slice(0, want)
    if (sets.length < want) {
      const extra = generateGroups(stats.value, model.value, { count: want - sets.length, gameId: gameId.value })
      sets = [...sets, ...extra]
    }
    return { issue, date: p.date, label: p.label, sets }
  })
  state.lottery.day = dayKey()
  state.lottery.groups[gameId.value] = entries
  state.lottery.periodIndex = Math.min(state.lottery.periodIndex, entries.length - 1)
}

/** 重新生成：按「每期注数」重出当前期的待买注（已买的票不动、不占名额） */
function regenerate() {
  if (!isDrawDay.value) return
  busy.value = true
  try {
    ensurePeriods()
    const current = activePeriod.value
    if (!current) return
    const issue = String(current.issue)
    const want = Math.min(10, Math.max(0, Math.round(Number(state.lottery.count) || 0)))
    if (!want) return
    const entries = (state.lottery.groups[gameId.value] || []).slice()
    const j = entries.findIndex((e) => String(e.issue) === issue)
    if (j < 0) return
    entries[j] = { ...entries[j], sets: generateGroups(stats.value, model.value, { count: want, gameId: gameId.value }) }
    state.lottery.groups[gameId.value] = entries
    state.lottery.day = dayKey()
  } finally {
    busy.value = false
  }
}

function selectPeriod(i) {
  if (i === activePeriodIndex.value) return
  state.lottery.periodIndex = i
  state.lottery.selectedIndex = 0
}

function switchGame(id) {
  if (id === gameId.value) return
  aiError.value = ''
  state.lottery.game = id
  state.lottery.periodIndex = 0
  ensurePeriods()
}

function setCount(delta) {
  const next = Math.min(10, Math.max(1, state.lottery.count + delta))
  if (next === state.lottery.count) return
  state.lottery.count = next
  // 只补/裁「待买」注；已买的注不动，也不无谓换号
  ensurePeriods()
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
  const group = selectedGroup.value
  if (!group) {
    aiError.value = '还没有生成号码'
    return
  }
  aiBusy.value = true
  aiError.value = ''
  try {
    const res = await explainGroupWithLLM({
      gameId: gameId.value,
      stats: stats.value,
      model: model.value,
      group,
      settings: state.settings,
    })
    state.lottery.ai = {
      day: dayKey(),
      game: gameId.value,
      // 快照：参数 + 期号 + 这一注的号码签名，任一变了就视为过期
      window: state.lottery.windowSize,
      strategy: state.lottery.strategy,
      issue: String(lastDraw.value?.issue || ''),
      mode: 'explain',
      index: selectedIndex.value,
      signature: groupSignature(group),
      summary: res.summary,
      model: res.model,
      at: Date.now(),
    }
    flash('已解读第 ' + (selectedIndex.value + 1) + ' 注')
  } catch (err) {
    aiError.value = err?.message || 'AI 分析失败'
  } finally {
    aiBusy.value = false
  }
}

function selectGroup(idx, periodIdx = activePeriodIndex.value) {
  if (periodIdx !== activePeriodIndex.value) {
    state.lottery.periodIndex = periodIdx
    state.lottery.selectedIndex = idx
    aiError.value = ''
    return
  }
  if (idx === selectedIndex.value) return
  state.lottery.selectedIndex = idx
  aiError.value = ''
}

async function copyAll() {
  if (!groups.value.length) return
  const title = `${gameCfg.value.name} · ${dayKey()} · ${groups.value.length} 注`
  const body = groups.value
    .map((g, i) => `第${i + 1}注 ${formatBalls(g, gameCfg.value)}`)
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

function hitText(g, draw = lastDraw.value) {
  const info = hitInfo(g, draw, gameCfg.value)
  if (!info) return ''
  const parts = []
  if (info.mainHit) parts.push(`中 ${info.mainHit}`)
  const extraTotal = gameCfg.value.extra.count
  parts.push(`${gameCfg.value.extra.label} ${info.extraHit}/${extraTotal}`)
  return parts.join(' · ')
}

async function syncAll({ silent = false, quiet = false } = {}) {
  // 每一期都要同步（不管买没买、今天开哪种）：两种彩票都抓
  const games = new Set(Object.keys(GAMES))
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
        if (!silent && !quiet) syncMsg.value = `同步失败：${err?.message || err}`
      }
    }
    const settled = settlePending()
    if (!quiet && (ok || settled)) {
      syncMsg.value = settled ? `已结算 ${settled} 条` : '已是最新开奖'
    }
  } finally {
    if (silent && !quiet) setTimeout(() => (syncMsg.value = ''), 3000)
  }
}

onMounted(() => {
  ensureToday()
  if (isDrawDay.value) ensurePeriods()
  // 加载时合并了同期多笔（results 已作废）→ 立刻按合并后的号码重算
  settlePending()
  // 跨零点 / 后台放了一夜：每分钟对一次日期，换天自动重出；顺便看开奖该不该抓
  dayTimer = setInterval(() => {
    // 推进「今天」的时钟：跨零点 / 放了一夜后 dayHint、autoPick 才会跟着换
    nowTick.value = new Date()
    if (ensureToday() && isDrawDay.value) regenerate()
    // 兵得：同步卡死（断网/插件挂起）时别把下拉指示器永久转下去
    if (refreshing.value && Date.now() - refreshStartedAt > 45000) {
      refreshing.value = false
      pullDist.value = 0
    }
    maybeAutoSync()
  }, 60000)

  // 下拉刷新：挂到页面根节点，因为滚动交给 App.vue 的 .main
  pageEl = pageRef.value
  if (pageEl) {
    pageEl.addEventListener('touchstart', onTouchStart, { passive: true })
    pageEl.addEventListener('touchmove', onTouchMove, { passive: false })
    pageEl.addEventListener('touchend', onTouchEnd)
    pageEl.addEventListener('touchcancel', onTouchEnd)
  }
  document.addEventListener('visibilitychange', onVisible)

  // 调试钩子：手机端没控制台，用 CDP（chrome://inspect / adb forward 9222）
  // 调 __lottery.awaitingDraw(new Date('2026-12-03T22:00')) 之类验轮询条件
  if (typeof window !== 'undefined') {
    window.__lottery = {
      awaitingDraw,
      overduePending,
      refreshDraws,
      maybeAutoSync,
      drawsOf,
      dayKey,
      state,
      // 本期期次 / 待买期次：控制台直接核「本期是不是今天这期」
      get periodList() {
        return periodList.value
      },
      get toBuyPeriods() {
        return toBuyPeriods.value.map((p) => ({ issue: p.issue, date: p.date, sets: (p.sets || []).length }))
      },
      // 没买的历史/当期开奖记录（已买列表里补的只有开奖号码的那些）
      get unboughtCount() {
        return unboughtDraws.value.length
      },
      get unboughtDraws() {
        return unboughtDraws.value.map((x) => ({
          game: x.game,
          issue: x.issue,
          date: x.date,
          main: x.draw.main,
          extra: x.draw.extra,
          drawOnly: x.drawOnly,
        }))
      },
      get betList() {
        return betListAll.value.map((x) => ({
          id: x.id,
          game: x.game,
          issue: x.issue,
          date: x.date,
          drawOnly: Boolean(x.drawOnly),
        }))
      },
      // 手势状态（排查「下拉没反应」：多半是 refreshing 卡住或 pageEl 被换掉）
      get gesture() {
        return { dragging, refreshing: refreshing.value, pullDist: pullDist.value, pageElLive: Boolean(pageEl?.isConnected) }
      },
    }
  }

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
  () => (state.lottery.groups[gameId.value] || []).length,
  (n) => {
    if (n === 0 && isDrawDay.value) ensurePeriods()
  },
)

// 同步到新开奖后，期号会往后推（如 26136 → 26137）：本期号码要重新从「今天这期」对齐
watch(
  () => drawRevision.value,
  () => {
    if (isDrawDay.value) ensurePeriods()
  },
)

onUnmounted(() => {
  if (dayTimer) clearInterval(dayTimer)
  if (pageEl) {
    pageEl.removeEventListener('touchstart', onTouchStart)
    pageEl.removeEventListener('touchmove', onTouchMove)
    pageEl.removeEventListener('touchend', onTouchEnd)
    pageEl.removeEventListener('touchcancel', onTouchEnd)
    pageEl = null
  }
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<template>
  <div ref="pageRef" class="lot-page">
    <!-- 下拉刷新开奖：收起高度 0，拉多少给多少 -->
    <div
      class="lot-pull"
      :class="{ ready: pullDist >= PULL_FIRE, dragging: pullDist > 0 && !refreshing }"
      :style="{ height: `${pullDist}px` }"
    >
      <span v-if="refreshing">正在同步开奖…</span>
      <span v-else-if="pullDist >= PULL_FIRE">松开刷新开奖</span>
      <span v-else>下拉刷新开奖</span>
    </div>
    <div class="lot-draw-line">
      <span :class="{ 'lot-open': dayHint.open }">
        <PixelIcon name="clock" :size="11" />
        {{ dayHint.text }}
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

      <div class="lot-row lot-gen-row">
        <span class="lot-label">生成</span>
        <div class="lot-gen-opts">
          <span>未来</span>
          <div class="lot-stepper">
            <button class="btn ghost lot-step" :disabled="state.lottery.periods <= 1" @click="setPeriods(-1)">−</button>
            <b class="lot-count">{{ state.lottery.periods }}</b>
            <button class="btn ghost lot-step" :disabled="state.lottery.periods >= 10" @click="setPeriods(1)">+</button>
          </div>
          <span>期 · 每期</span>
          <div class="lot-stepper">
            <button class="btn ghost lot-step" :disabled="state.lottery.count <= 1" @click="setCount(-1)">−</button>
            <b class="lot-count">{{ state.lottery.count }}</b>
            <button class="btn ghost lot-step" :disabled="state.lottery.count >= 10" @click="setCount(1)">+</button>
          </div>
          <span>注</span>
        </div>
      </div>
      <div class="lot-gen-sum">
        待买 {{ toBuyPeriods.length }} 期 · {{ toBuyTickets }} 注 × {{ unitPrice }} 元 =
        <b>{{ totalCost }} 元</b>
        <span v-if="gameCfg.append && state.lottery.append" class="mini">
          （含追加 {{ toBuyTickets }} 元）
        </span>
      </div>

      <div class="lot-week">
        <span class="lot-week-main">本周常规 <b>¥{{ weekTotal }}</b></span>
        <span class="mini">
          双色球 {{ week.ssq.periods }} 期 ¥{{ week.ssq.cost }} + 大乐透 {{ week.dlt.periods }} 期 ¥{{ week.dlt.cost }}
        </span>
        <span v-if="boughtThisWeek" class="lot-week-bought">已买 {{ boughtThisWeek }} 期</span>
        <button class="mini-btn" @click="applyWeek">套用</button>
      </div>

      <div class="lot-periods">
        <button
          v-for="(p, i) in periodData"
          :key="p.issue"
          class="lot-period-chip"
          :class="{ on: i === activePeriodIndex }"
          @click="selectPeriod(i)"
        >
          {{ i === 0 ? '本期 ' : `＋${i} 期 ` }}{{ p.issue }} · {{ p.label }}
          <em v-if="(p.sets || []).length">{{ p.sets.length }} 注</em>
        </button>
      </div>

      <div v-if="gameCfg.append" class="lot-row">
        <span class="lot-label">追加</span>
        <button class="lot-switch" :class="{ on: state.lottery.append }" @click="toggleAppend">
          <i />
          <span>{{ state.lottery.append ? '开 +1 元' : '关' }}</span>
        </button>
        <span class="mini">{{ state.lottery.append ? gameCfg.append.note : '不追加，只中基本奖金' }}</span>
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
      <div v-if="toast" class="lot-toast">{{ toast }}</div>
    </div>

      <div class="section-title">
        <span class="tt"><PixelIcon name="ball" :size="12" class="ic" />本期号码</span>
        <span class="mini">
          第 {{ activePeriod?.issue || todayPeriodIssue || nextIssue }} 期（{{ activePeriodIndex + 1 }}/{{ periodData.length }}）· 统计模型
          <template v-if="aiActive && !aiStale"> · 第 {{ selectedIndex + 1 }} 注已解读</template>
        </span>
      </div>

    <!-- 每一期一组（或多组）号码：未来 N 期就显示 N 组，点哪组就分析哪组 -->
    <div
      v-for="(p, pi) in periodData"
      :key="`p-${p.issue}`"
      class="lot-period-block"
      :class="{ active: pi === activePeriodIndex }"
    >
      <div class="lot-period-title" @click="selectPeriod(pi)">
        <span class="lot-idx">第 {{ p.issue }} 期 · {{ p.label }}</span>
        <span class="mini">{{ (p.sets || []).length }} 注{{ pi === activePeriodIndex ? ' · 分析中' : '' }}</span>
      </div>
      <div v-if="!(p.sets || []).length" class="mini lot-period-none">还没有推荐号码 · 点「重新生成」出一组</div>
      <div
        v-for="(g, gi) in p.sets || []"
        :key="`${p.issue}-${gi}-${g.main.join('-')}`"
        class="card lot-group"
        :class="{ selected: pi === activePeriodIndex && selectedIndex === gi }"
        @click="selectGroup(gi, pi)"
      >
        <div class="lot-group-head">
          <span class="lot-idx">
            <i v-if="(p.sets || []).length === 1" class="lot-rec">推荐</i>
            <i v-else-if="pi === activePeriodIndex && selectedIndex === gi" class="lot-rec">当前</i>
            {{ (p.sets || []).length === 1 ? `${p.issue} 一组` : `${p.issue} 第 ${gi + 1} 注` }}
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
          <span class="tag" :class="{ hit: topHitsOf(g) > 0 }">前8命中 {{ topHitsOf(g) }}</span>
          <span v-if="lastDraw" class="tag mute">对照上期 {{ hitText(g) }}</span>
        </div>

        <div class="lot-card-actions">
          <button
            class="mini-btn lot-icon-btn"
            :class="{ on: panelOpen(pi, gi, 'prob') }"
            title="本注概率"
            aria-label="本注概率"
            @click.stop="toggleProb(gi, pi)"
          >
            <PixelIcon name="target" :size="14" />
          </button>
          <button
            class="mini-btn lot-icon-btn"
            :class="{ on: panelOpen(pi, gi, 'ai') }"
            :disabled="aiBusy"
            title="AI 解读"
            aria-label="AI 解读"
            @click.stop="toggleAI(gi, pi)"
          >
            <PixelIcon name="spark" :size="14" />
          </button>
        </div>

        <!-- 本注概率（就地展开） -->
        <div v-if="panelOpen(pi, gi, 'prob')" class="lot-prob-inline">
          <div v-for="x in groupPicks.main" :key="`bm${x.n}`" class="lot-bar">
            <span class="lot-bar-n">{{ pad2(x.n) }}</span>
            <span class="lot-bar-track"><i :style="{ width: `${Math.max(6, (x.share / maxShare) * 100)}%` }" /></span>
            <span class="lot-bar-v">{{ (x.share * 100).toFixed(1) }}% <em class="lot-rank">#{{ x.rank }}/{{ groupPicks.mainTotal }}</em></span>
          </div>
          <div v-for="x in groupPicks.extra" :key="`be${x.n}`" class="lot-bar">
            <span class="lot-bar-n blue">{{ pad2(x.n) }}</span>
            <span class="lot-bar-track"><i class="blue" :style="{ width: `${Math.max(6, (x.share / maxShare) * 100)}%` }" /></span>
            <span class="lot-bar-v">{{ (x.share * 100).toFixed(1) }}% <em class="lot-rank">#{{ x.rank }}/{{ groupPicks.extraTotal }}</em></span>
          </div>
          <div class="lot-sum">
            <span>份额合计 <b>{{ (groupPicks.sumShare * 100).toFixed(1) }}%</b></span>
            <span>平均排名 <b>#{{ groupPicks.avgRank.toFixed(1) }}</b></span>
            <span>前8命中 <b>{{ topHitsOf(g) }}</b></span>
          </div>
          <div class="lot-cold">
            <span class="mini">遗漏最久</span>
            <span v-for="r in coldRows" :key="`c${r.n}`" class="tag">{{ pad2(r.n) }} · {{ r.omit }} 期</span>
          </div>
          <div class="lot-pool-note">
            <PixelIcon name="target" :size="10" />
            <span>推荐注只从份额前 <b>{{ poolSize }}</b> 号里抽（再按份额加权 + 形态过滤），所以「前8命中」通常 2–4 个，不是前 8 号直接拼一注。</span>
          </div>
          <div class="lot-pool-note">
            <PixelIcon name="target" :size="10" />
            <span>份额是历史描述统计，<b>不含预测信息</b>；头奖概率恒为 {{ gameCfg.jackpotOdds }}，选号方式不改变它。</span>
          </div>
          <div class="weak-hint">
            <div v-for="(n, i) in notes" :key="i">{{ n }}</div>
          </div>
        </div>

        <!-- AI 解读（就地展开）：有这注的有效解读就直接显示 -->
        <div v-if="panelOpen(pi, gi, 'ai')" class="lot-ai-inline" :class="{ stale: aiStale }">
          <div v-if="!hasKey" class="weak-hint">
            未配置模型：在 <b>src/config.local.js</b> 填 apiKey，或到「我的」页配好
          </div>
          <template v-else>
            <div v-if="aiBusy" class="mini">解读中…</div>
            <template v-else-if="aiActive && aiToday.summary">
              <div class="lot-ai-head">
                <span class="lot-ai-tag"><PixelIcon name="spark" :size="10" />AI 解读</span>
                <span class="mini">{{ aiWindowLabel }} · {{ STRATEGIES[aiToday.strategy]?.label || '—' }} · {{ aiToday.model }}</span>
              </div>
              <p class="lot-ai-text">{{ aiToday.summary }}</p>
              <div v-if="aiStale" class="lot-ai-stale">
                <template v-if="aiToday.signature && aiToday.signature !== groupSignature(g)">
                  这一段是针对另一注（或这注已重新生成）写的 —— 号码变了，解读就作废。
                </template>
                <template v-else>
                  这一段是「{{ aiWindowLabel }} · {{ STRATEGIES[aiToday.strategy]?.label || '—' }}」下算的，当前设置已变（{{ currentParamsLabel }}）。
                </template>
                <button class="mini-btn" :disabled="aiBusy" @click.stop="runAI">重新解读</button>
              </div>
            </template>
            <div v-else class="mini">这段号码还没有解读，点「AI 解读」生成</div>
          </template>
          <div v-if="aiError" class="notice warn">{{ aiError }}</div>
        </div>
      </div>
    </div>

    <div class="card lot-confirm">
        <template v-if="toBuyPeriods.length">
          <div class="lot-confirm-line">
            <span>待买 {{ toBuyPeriods.length }} 期 · {{ toBuyTickets }} 注，确认吗？</span>
            <span class="mini">确认后记入「已买」</span>
          </div>
          <div class="mini lot-confirm-sub">
            {{ gameCfg.name }} · 第 {{ toBuyPeriods[0]?.issue }}–{{ toBuyPeriods[toBuyPeriods.length - 1]?.issue }} 期
            （共 {{ toBuyPeriods.length }} 期）·
            <template v-if="gameCfg.append && state.lottery.append">已追加</template>
            <template v-else>未追加</template>
          </div>
          <div class="lot-confirm-cost">
            {{ toBuyPeriods.length }} 期 · {{ toBuyTickets }} 注 × {{ unitPrice }} 元
            <span v-if="gameCfg.append && state.lottery.append" class="dim1">（基本 2 + 追加 1）</span>
            = <b>{{ totalCost }} 元</b>
          </div>
          <div v-if="gameCfg.append && state.lottery.append" class="mini lot-confirm-hint">
            中一/二等奖时多拿基本奖金的 80%（{{ gameCfg.id === 'dlt' ? '三至七等奖' : '三至六等奖' }}固定奖不追加）
          </div>
          <button class="btn primary lot-confirm-btn" @click="confirmBet">
            <PixelIcon name="check" :size="12" /> 确认已买
          </button>
        </template>
        <template v-else-if="todayBet">
          <div class="lot-confirm-line">
            <span class="lot-confirmed">
              <PixelIcon name="check" :size="11" />
              已确认 {{ todayBetSets.length }} 注 · 第 {{ todayPeriodIssue }} 期
              <template v-if="betAppendText(todayBet)">· {{ betAppendText(todayBet) }}</template>
            </span>
            <button v-if="todayUndoable" class="mini-btn" title="撤销最近一次确认，不影响更早买的注" @click="cancelTodayBet">撤销</button>
          </div>
          <div class="mini lot-confirm-sub">
            {{ todayBetSets.length }} 注 · 合计 {{ todayBetCost }} 元 · 开奖后自动算奖
          </div>
        </template>
        <template v-else>
          <div class="lot-confirm-line">
            <span class="mini">本期号码未生成</span>
          </div>
        </template>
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
      <span class="tt"><PixelIcon name="book" :size="12" class="ic" />已买</span>
      <span class="mini">
        本周 ¥{{ weekSpent.total }}
        <template v-if="weekSpent.ssq || weekSpent.dlt">（双色球 {{ weekSpent.ssq }} / 大乐透 {{ weekSpent.dlt }}）</template>
      </span>
      <button class="mini-btn" :disabled="Boolean(syncing)" @click="syncAll()">
        {{ syncing ? '同步中…' : '同步开奖' }}
      </button>
    </div>
    <div v-if="syncMsg" class="lot-sync-msg">{{ syncMsg }}</div>
    <div v-if="!betList.length" class="card empty">还没有确认过号码</div>
    <div v-for="b in betList" :key="b.id" class="card lot-bet" :class="{ 'lot-bet-drawonly': b.drawOnly }">
      <!-- 没买的那一期：只显示当期开奖号码（没有号码/金额/中奖） -->
      <template v-if="b.drawOnly">
        <div class="lot-bet-head">
          <span class="lot-bet-head-when">{{ GAMES[b.game].name }} · {{ b.issue }} 期</span>
          <span class="mini lot-bet-head-cost">未买 · 仅开奖号码</span>
        </div>
        <div class="lot-bet-sub mini">
          <span>{{ b.date ? `开奖 ${drawDateText(b.date)}` : '' }}</span>
        </div>
        <div class="lot-bet-period-block">
          <div class="lot-bet-period-head">
            <span>{{ b.issue }}{{ b.date ? ` · ${b.date.slice(5)}` : '' }}</span>
            <span class="lot-bet-state-wrap">
              <i class="lot-bet-state settled">已开奖</i>
            </span>
          </div>
          <div class="lot-bet-row">
            <span class="lot-bet-tag">开奖</span>
            <span v-for="n in b.draw.main" :key="`om${n}`" class="ball ball-red sm dim">{{ pad2(n) }}</span>
            <span class="lot-ball-sep" />
            <span v-for="n in b.draw.extra" :key="`oe${n}`" class="ball ball-blue sm dim">{{ pad2(n) }}</span>
          </div>
        </div>
      </template>
      <template v-else>
      <div class="lot-bet-head">
        <span class="lot-bet-head-when">
          {{ GAMES[b.game].name }} · {{ betIssueText(b) }}
        </span>
        <span class="mini lot-bet-head-cost">
          {{ totalTickets(b) }} 注 · {{ betCost(b) }} 元<template v-if="betAppendText(b)"> · {{ betAppendText(b) }}</template>{{ b.game === 'dlt' && betHighPool(b) ? ' · 奖池≥8亿' : '' }}
        </span>
      </div>
      <div class="lot-bet-sub mini">
        <span>{{ betDrawText(b) }}</span>
      </div>
      <!-- 每期各自的号码（用户口径：每个号码对应一期） -->
      <div v-for="p in sortedPeriods(b)" :key="p.issue" class="lot-bet-period-block">
        <div class="lot-bet-period-head">
          <span>{{ p.issue }}{{ p.label ? ` · ${p.label}` : p.date ? ` · ${p.date.slice(5)}` : '' }}</span>
          <span class="lot-bet-state-wrap">
            <i class="lot-bet-state" :class="periodSettled(b, p) ? 'settled' : 'pending'">
              {{ periodSettled(b, p) ? '已结算' : '待开奖' }}
            </i>
            <span v-if="periodSettled(b, p)" :class="{ 'lot-win': periodHasPrize(b, p) }">
              {{ periodText(b, p) }}
            </span>
          </span>
        </div>
        <!-- 这一期的开奖号码：优先用结算结果里存的，没结算但已抓到开奖也有 -->
        <div v-if="periodDraw(b, p)" class="lot-bet-row">
          <span class="lot-bet-tag">开奖</span>
          <span v-for="n in periodDraw(b, p).main" :key="`dm${n}`" class="ball ball-red sm dim">{{ pad2(n) }}</span>
          <span class="lot-ball-sep" />
          <span v-for="n in periodDraw(b, p).extra" :key="`de${n}`" class="ball ball-blue sm dim">{{ pad2(n) }}</span>
        </div>
        <div v-for="(set, si) in setsOfPeriod(b, p)" :key="si" class="lot-bet-row">
          <span class="lot-bet-tag">{{ si === 0 ? '号码' : '' }}</span>
          <span v-for="n in set.main" :key="`m${n}`" class="ball ball-red sm">{{ pad2(n) }}</span>
          <span class="lot-ball-sep" />
          <span v-for="n in set.extra" :key="`e${n}`" class="ball ball-blue sm">{{ pad2(n) }}</span>
          <span
            v-if="periodResult(b, p.issue)"
            class="lot-bet-hit"
            :class="{ win: periodResult(b, p.issue).items[si]?.won }"
          >
            {{ hitLabel(periodResult(b, p.issue).items[si]) }}
          </span>
        </div>
      </div>
      <div class="lot-bet-foot">
        <template v-if="settledPeriods(b) > 0">
          <span class="mini">共 {{ betPeriods(b).length }} 期 · 已结算 {{ settledPeriods(b) }} 期</span>
          <b :class="{ 'lot-win': winSum(b).won > 0 }">{{ betResultText(b) }}</b>
        </template>
        <span v-else class="mini">待开奖 · 同步后自动结算</span>
      </div>
      </template>
    </div>
    <div v-if="betListRest > 0" class="lot-more">
      <button class="btn ghost lot-more-btn" @click="loadMoreBets">
        加载更多（还有 {{ betListRest }} 期）
      </button>
      <span class="mini">已显示 {{ betList.length }} / 共 {{ betListAll.length }} 期</span>
    </div>

    <div class="foot-note">
      头奖概率 {{ displayGame.jackpotOdds }}，每一注都相同，选号方式不改变它<br />
      模型概率是历史统计的估计值 · 仅供娱乐，理性购彩
    </div>
  </div>
</template>
