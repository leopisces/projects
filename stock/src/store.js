// 前端状态：账本在服务端 PostgreSQL（/api/state）+ 行情/选股/个股/复盘回填数据

import { computed, reactive } from 'vue'
import {
  emptyState,
  takeLegacyState,
  newStrategyVersion,
  applyPreset,
  normalizePrediction,
  normalizePaperOrder,
  normalizePaperTrade,
  normalizeState,
  snapshotState,
  exportState,
  importState,
} from './lib/persist.js'
import { buildPaperBook, summarizePaper, estimateFee, validateQty, simulateTrade, maxQty } from './lib/paper.js'
import {
  SIM_DEFAULTS,
  planSimOrders,
  matchSimOrders,
  checkAutoSell,
  simFillToTrade,
  simSellToTrade,
  summarizeSim,
  summarizeSimByStrategy,
  simStrategyAdvice,
  makeSnapshot,
  mergeSnapshots,
  dayPnl,
  simAllocated,
  buildCashLedger,
  canAffordBuy,
} from './lib/sim.js'
import { strategyToQuery } from './lib/screen.js'
import { evaluatePrediction, summarizeReviews, suggestAdjustments, buildEquityCurve } from './lib/review.js'
import { forecastTrend, judgeBuyValue } from './lib/forecast.js'
import { buildTradePlan } from './lib/plan.js'
import { evolveStrategy } from './lib/evolve.js'
import { isSymbol, normalizeSymbol, codeOf } from './lib/codes.js'
import { todayStr, round2 } from './lib/format.js'
import { isMarketOpen, isTradingDay, afterTradingOpen, marketSession, cancelBlockReason, priceLimitOf, orderBlockReason } from './lib/market.js'
import { failureDigest } from './lib/lessons.js'

// ---------- 账本：只存 PostgreSQL（/api/state ↔ stock 库）----------
//
// 用户 2027-01-02 定调：「把需要存储的都给搞下，数据不要放在前端或者本地存储」。
// 所以账本（策略 / 预测台账 / 自选 / 模拟账户 / 自进化）只在服务端 PG 里，浏览器不写 localStorage / 不存本地副本：
// 页面每次启动从 /api/state 拉；改动就 PUT /api/state；PG 连不上就只留在内存里并明确报错（不静默落本地）。
// 唯一还会碰 localStorage 的地方：旧版本存过的 `stock.v1` → 首次接 PG 时读一次搬进库，读完立刻删掉。

export const state = reactive(emptyState())

// ---------- 账本同步（PostgreSQL）----------

export const syncState = reactive({ available: null, rev: 0, updatedAt: 0, at: 0, saving: false, error: '' })

const SYNC_DEBOUNCE = 500
const SYNC_RETRY_MS = 5000 // 写库失败后 5 秒重试（PG 临时挂了 / 启起来了就自动补上）
let syncTimer = null
let syncInflight = null
let syncQueued = false
let syncRetry = null
let lastSentBody = ''

function stateBody() {
  return JSON.stringify({ state: snapshotState(state) })
}

/** 有没有东西的账本（空账本不写库） */
function hasLedger(s) {
  return !!(
    s.predictions.length ||
    s.watchlist.length ||
    s.paperTrades.length ||
    s.paperOrders.length ||
    s.paperSnapshots.length ||
    s.paperCapitalLog.length ||
    s.strategyHistory.length > 1 ||
    s.autoEvolve.log.length
  )
}

function withTimeout(promise, ms, message) {
  let timer = null
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

async function pushState() {
  if (!syncState.available) return
  const body = stateBody()
  if (body === lastSentBody) return // 没变就不写库（5 秒 tick 不会白白刷版本号）
  if (syncInflight) {
    syncQueued = true
    return
  }
  syncState.saving = true
  syncInflight = (async () => {
    try {
      const res = await fetch('/api/state', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body,
      })
      let data = null
      try {
        data = await res.json()
      } catch {
        /* 非 JSON */
      }
      if (!res.ok || !data || data.ok === false) throw new Error(data?.error || `保存失败（${res.status}）`)
      lastSentBody = body
      syncState.rev = data.rev || syncState.rev
      syncState.updatedAt = data.updatedAt || Date.now()
      syncState.at = Date.now()
      syncState.error = ''
    } catch (e) {
      syncState.error = e?.message || '保存到 PostgreSQL 失败'
      // 不落本地：定好时间自动重试（PG 临时挂了 / 晚点启起来也能补上）
      if (typeof window !== 'undefined' && !syncRetry) {
        syncRetry = setTimeout(() => {
          syncRetry = null
          pushState()
        }, SYNC_RETRY_MS)
      }
    } finally {
      syncState.saving = false
      syncInflight = null
      if (syncQueued) {
        syncQueued = false
        schedulePush()
      }
    }
  })()
  await syncInflight
}

function schedulePush() {
  if (typeof window === 'undefined') return // node 单测里没有浏览器（也不该发请求）
  if (!syncState.available) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    pushState()
  }, SYNC_DEBOUNCE)
}

/**
 * 启动时从 PostgreSQL 拉账本（账本只存在 PG 里，浏览器不留副本）：
 *   - 库里已有账本 → 直接当页面状态
 *   - 库里还没有 → 旧版本存过 localStorage['stock.v1'] 的话读一次搬进库，读完立刻删掉本地那份
 *   - PG 连不上 → 保持空账本 + 报错（不把数据写到浏览器；旧 localStorage 也不动，等 PG 好了再迁）
 */
export async function initPersistence({ timeoutMs = 3000 } = {}) {
  if (syncState.available !== null) return syncState
  syncState.available = false
  try {
    const data = await withTimeout(fetchJson('/api/state'), timeoutMs, '连接 PostgreSQL 超时')
    if (!data.available) {
      syncState.error = data.error || 'PostgreSQL 未配置或连不上'
      showToast(`PostgreSQL 未连接：账本读写不可用（${syncState.error}）`, 'warn', 4500)
      return syncState
    }
    syncState.available = true
    syncState.rev = data.rev || 0
    syncState.updatedAt = data.updatedAt || 0
    syncState.at = Date.now()
    syncState.error = ''
    if (data.state) {
      Object.assign(state, normalizeState(data.state))
      lastSentBody = stateBody()
      takeLegacyState() // 浏览器里不留账本副本（旧 localStorage 账本直接删掉）
      showToast('已从 PostgreSQL 加载账本数据')
    } else {
      // 库里还没账本：旧版本存在浏览器里的账本读一次搬进库，搬完立刻删掉本地那份
      const legacy = takeLegacyState()
      if (legacy && hasLedger(legacy)) {
        Object.assign(state, legacy)
        await pushState()
        if (!syncState.error) showToast('浏览器里的旧账本已迁到 PostgreSQL')
      } else {
        lastSentBody = stateBody()
      }
    }
  } catch (e) {
    syncState.error = e?.message || 'PostgreSQL 未连接'
    showToast(`PostgreSQL 未连接：账本读写不可用（${syncState.error}）`, 'warn', 4500)
  }
  return syncState
}

/** 账本改动 → 写库（只写 PostgreSQL，不写任何浏览器本地存储） */
export function persist() {
  schedulePush()
}

// ---------- Toast ----------

export const toast = reactive({ text: '', kind: 'info' })
let toastTimer = null
export function showToast(text, kind = 'info', ms = 2600) {
  toast.text = text
  toast.kind = kind
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.text = ''
  }, ms)
}

// ---------- 通用请求 ----------

export async function fetchJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  let data = null
  try {
    data = await res.json()
  } catch {
    /* 非 JSON */
  }
  if (!res.ok || !data || data.ok === false) throw new Error(data?.error || `接口返回 ${res.status}`)
  return data
}

async function pool(items, limit, worker) {
  const list = [...items]
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) await worker(list[cursor++])
  })
  await Promise.all(runners)
}

function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

// ---------- 界面状态 ----------

export const ui = reactive({ tab: 'screen', symbol: '' })

// ---------- 市场概览 ----------

export const marketState = reactive({ loading: false, error: '', data: null })

export async function loadMarket() {
  marketState.loading = true
  marketState.error = ''
  try {
    marketState.data = await fetchJson('/api/market')
  } catch (e) {
    marketState.error = e?.message || '市场数据获取失败'
  } finally {
    marketState.loading = false
  }
}

// ---------- 选股 ----------

export const screenState = reactive({ loading: false, error: '', data: null, rows: [], limit: 0 })

/** 候选池要拉多少只：默认 60，最多只数调大（上限 100）时按最多只数拉（/api/screen limit 上限 200） */
export function screenLimitFor(maxPositions = 60) {
  return Math.min(200, Math.max(60, Math.round(Number(maxPositions) || 0)))
}

export async function loadScreen() {
  screenState.loading = true
  screenState.error = ''
  try {
    const limit = screenLimitFor(state.paperSim?.maxPositions)
    const data = await fetchJson(`/api/screen?${strategyToQuery(state.strategy)}&limit=${limit}`)
    screenState.data = data
    screenState.rows = data.rows || []
    screenState.limit = limit
  } catch (e) {
    screenState.error = e?.message || '选股数据获取失败'
  } finally {
    screenState.loading = false
  }
}

// ---------- ETF 池（按成交额取活跃 ETF → 技术面 / 买卖点 → 推荐优先级）----------

export const etfState = reactive({ loading: false, error: '', rows: [], total: 0, degraded: false, updatedAt: 0 })

export async function loadEtf() {
  etfState.loading = true
  etfState.error = ''
  try {
    const data = await fetchJson('/api/etf?limit=30')
    etfState.rows = data.rows || []
    etfState.total = data.total || 0
    etfState.degraded = !!data.degraded
    etfState.updatedAt = data.updatedAt || Date.now()
  } catch (e) {
    etfState.error = e?.message || 'ETF 数据获取失败'
  } finally {
    etfState.loading = false
  }
}

// ---------- 综合推荐（A 股 + ETF 合并，按推荐优先级） ----------

export const recommendState = reactive({ loading: false, error: '', rows: [], data: null })

export async function loadRecommend() {
  recommendState.loading = true
  recommendState.error = ''
  try {
    const limit = screenLimitFor(state.paperSim?.maxPositions)
    const data = await fetchJson(`/api/recommend?${strategyToQuery(state.strategy)}&limit=${limit}`)
    recommendState.data = data
    recommendState.rows = data.rows || []
  } catch (e) {
    recommendState.error = e?.message || '综合推荐获取失败'
  } finally {
    recommendState.loading = false
  }
}

// ---------- 自选 ----------

export const watchState = reactive({ loading: false, error: '', rows: [], updatedAt: 0 })

export async function loadWatch() {
  if (!state.watchlist.length) {
    watchState.rows = []
    watchState.error = ''
    return
  }
  watchState.loading = true
  watchState.error = ''
  try {
    const data = await fetchJson(`/api/quotes?symbols=${state.watchlist.join(',')}&${strategyToQuery(state.strategy)}`)
    watchState.rows = data.rows || []
    watchState.updatedAt = data.updatedAt || Date.now()
  } catch (e) {
    watchState.error = e?.message || '自选行情获取失败'
  } finally {
    watchState.loading = false
  }
}

export function inWatchlist(symbol) {
  const s = normalizeSymbol(symbol)
  return !!s && state.watchlist.includes(s)
}

export function toggleWatch(symbol) {
  const s = normalizeSymbol(symbol)
  if (!isSymbol(s)) return
  if (state.watchlist.includes(s)) {
    state.watchlist = state.watchlist.filter((x) => x !== s)
    showToast('已移出自选')
  } else {
    state.watchlist = [...state.watchlist, s]
    showToast('已加入自选')
  }
  persist()
  loadWatch()
}

// ---------- 个股详情 ----------

export const detailState = reactive({ loading: false, error: '', data: null, symbol: '' })

export async function loadDetail(symbol) {
  const s = normalizeSymbol(symbol)
  if (!isSymbol(s)) return
  detailState.symbol = s
  detailState.loading = true
  detailState.error = ''
  detailState.data = null
  try {
    const data = await fetchJson(`/api/stock?symbol=${s}&${strategyToQuery(state.strategy)}`)
    if (detailState.symbol === s) detailState.data = data
  } catch (e) {
    if (detailState.symbol === s) detailState.error = e?.message || '个股数据获取失败'
  } finally {
    if (detailState.symbol === s) detailState.loading = false
  }
}

export function openDetail(symbol) {
  const s = normalizeSymbol(symbol)
  if (!isSymbol(s)) {
    showToast('股票代码格式不对', 'warn')
    return
  }
  ui.symbol = s
  loadDetail(s)
}

export function closeDetail() {
  ui.symbol = ''
}

// ---------- 搜索 ----------

export async function searchStocks(q) {
  const query = String(q || '').trim()
  if (!query) return []
  // 直接输入 6 位代码：不用等搜索接口
  const direct = normalizeSymbol(query)
  if (isSymbol(direct)) return [{ symbol: direct, code: codeOf(direct), name: '', direct: true }]
  const data = await fetchJson(`/api/search?q=${encodeURIComponent(query)}`)
  return data.rows || []
}

// ---------- 策略 ----------

export function loadPresetStrategy(presetId) {
  return applyPreset(presetId, state.strategy)
}

export function saveStrategy(next, note = '') {
  const { strategy, entry } = newStrategyVersion(state.strategy, next, note)
  state.strategy = strategy
  state.strategyHistory = [...state.strategyHistory.filter((h) => h.version !== entry.version), entry].sort((a, b) => a.version - b.version)
  persist()
  showToast(`策略已保存为 v${strategy.version}`)
  loadScreen()
  loadRecommend() // 综合推荐（A 股 + ETF）也跟着策略重拉
  if (state.watchlist.length) loadWatch()
  return strategy
}

// ---------- 系统自进化（模拟反馈 → 自动微调策略 → 新版本）----------

/**
 * 系统自进化：把「预测台账复盘 + 模拟账户验证」的反馈转成策略微调（evolveStrategy），
 * 真的变了就自动升一个版本（写原因 + 记进 autoEvolve.log）并重算选股；默认每天自动最多跑 1 次。
 * 反馈来源：reviews.stats（胜率/收益/盈亏比/回撤/标签归因/预测偏差 forecast）+ paperValidation（模拟账户按买入时机归因）。
 */
export function maybeAutoEvolve({ now = Date.now(), manual = false } = {}) {
  const st = state.autoEvolve || { enabled: true, lastRunDate: '', log: [] }
  if (!manual && !st.enabled) return { ran: false, reason: 'off' }
  const stats = reviews.stats
  if (!stats) return { ran: false, reason: 'no-stats' }
  const today = todayStr(now)
  if (!manual && st.lastRunDate === today) return { ran: false, reason: 'done-today' }
  const res = evolveStrategy(state.strategy, { reviews: stats, paper: paperValidation.value })
  if (!res.changed) {
    state.autoEvolve = { ...st, lastRunDate: today }
    persist()
    if (manual) showToast('系统自进化：本次反馈没有触发调整（样本/偏差还不够）', 'info', 3600)
    return { ran: false, reason: 'no-change' }
  }
  const { strategy, entry } = newStrategyVersion(state.strategy, res.strategy, res.note, now)
  state.strategy = strategy
  state.strategyHistory = [...state.strategyHistory.filter((h) => h.version !== entry.version), entry].sort((a, b) => a.version - b.version)
  const log = [...(st.log || []), { version: strategy.version, at: now, source: manual ? 'manual' : 'auto', note: res.note, changes: res.changes }].slice(-30)
  state.autoEvolve = { ...st, lastRunDate: today, log }
  persist()
  showToast(`系统自进化：策略自动升级 v${strategy.version}（${res.changes.length} 项调整）`, 'info', 4600)
  loadScreen()
  if (state.watchlist.length) loadWatch()
  reviews.suggestions = suggestAdjustments(stats, state.strategy)
  return { ran: true, strategy, changes: res.changes }
}

export function setAutoEvolve(enabled) {
  state.autoEvolve = { ...(state.autoEvolve || { enabled: true, lastRunDate: '', log: [] }), enabled: !!enabled }
  persist()
  showToast(enabled ? '系统自进化已开启：复盘出偏差就自动微调策略' : '系统自进化已关闭：只给校准建议，手动改', 'info', 3600)
  if (enabled) maybeAutoEvolve()
}

/** 手动立刻用当前反馈进化一次 */
export function runEvolutionNow() {
  return maybeAutoEvolve({ manual: true })
}

// ---------- 预测台账 ----------

export function hasPredictionToday(symbol) {
  const s = normalizeSymbol(symbol)
  const today = todayStr()
  return state.predictions.some((p) => p.symbol === s && p.date === today)
}

export function recordPrediction(input) {
  const symbol = normalizeSymbol(input?.symbol)
  if (!isSymbol(symbol)) throw new Error('股票代码无效')
  const pred = normalizePrediction({
    id: uid(),
    symbol,
    code: codeOf(symbol),
    name: input.name || '',
    industry: input.industry || '',
    date: todayStr(),
    createdAt: Date.now(),
    action: input.action === 'buy' ? 'buy' : 'watch',
    entryPrice: Number(input.price ?? input.entryPrice),
    horizonDays: input.horizonDays || 20,
    targetPrice: input.targetPrice ?? null,
    stopPrice: input.stopPrice ?? null,
    score: input.score ?? null,
    strategyVersion: state.strategy.version,
    bias: input.bias || 'neutral',
    signals: input.signals || [],
    tags: input.tags || { strengths: [], risks: [] },
    // 未来走势判断（预测）+ 购买价值判断：记录时定下来，到期用偏差（实际 − 预测）复盘校准
    forecast: input.forecast || null,
    buyValue: input.buyValue || null,
    note: input.note || '',
    reviewNote: '',
  })
  if (!pred) throw new Error('记录失败：价格无效')
  state.predictions = [pred, ...state.predictions]
  persist()
  return pred
}

/** 从选股列表的一行记录预测：顺手拉一次个股详情，把止损/目标/技术信号补上 */
export async function recordFromRow(row) {
  let detail = null
  try {
    detail = await fetchJson(`/api/stock?symbol=${row.symbol}&${strategyToQuery(state.strategy)}`)
  } catch {
    /* 详情拿不到就只记基础信息 */
  }
  const tech = detail?.tech
  const mergedRow = detail?.row || row
  const plan = tech?.ok ? tech.plan || buildTradePlan(tech) : null
  const forecast = forecastTrend({ row: mergedRow, tech, calibration: state.strategy.calibration })
  const buyValue = judgeBuyValue({ forecast, plan, price: row.price ?? mergedRow?.price })
  const pred = recordPrediction({
    symbol: row.symbol,
    name: row.name || detail?.name || '',
    industry: row.industry || '',
    price: row.price,
    score: row.score?.total ?? null,
    tags: { strengths: row.score?.strengths || [], risks: row.score?.risks || [] },
    bias: tech?.ok ? tech.bias : 'neutral',
    signals: tech?.ok ? tech.signals.map((s) => s.title).slice(0, 6) : [],
    targetPrice: tech?.ok ? tech.levels?.takeProfit?.[0] ?? null : null,
    stopPrice: tech?.ok ? tech.levels?.stopLoss ?? null : null,
    horizonDays: 20,
    action: 'buy',
    forecast: forecast.ok ? forecast : null,
    buyValue: buyValue.ok ? buyValue : null,
  })
  showToast(`已记入预测台账：${pred.name || pred.code} · ${pred.entryPrice}`)
  loadReviews()
  return pred
}

/** 从个股详情页记录预测（带技术面参考位 + 未来走势判断 / 购买价值） */
export function recordFromDetail(detail, { horizonDays = 20 } = {}) {
  const tech = detail?.tech
  const row = detail?.row || {}
  const quote = detail?.quote || {}
  const price = quote.price ?? row.price
  const plan = tech?.ok ? tech.plan || buildTradePlan(tech) : null
  const forecast = forecastTrend({ row: detail?.row || detail, tech, horizonDays, calibration: state.strategy.calibration })
  const buyValue = judgeBuyValue({ forecast, plan, price })
  const pred = recordPrediction({
    symbol: detail.symbol,
    name: detail.name || quote.name || row.name || '',
    industry: row.industry || '',
    price,
    score: detail.score?.total ?? null,
    tags: { strengths: detail.score?.strengths || [], risks: detail.score?.risks || [] },
    bias: tech?.ok ? tech.bias : 'neutral',
    signals: tech?.ok ? tech.signals.map((s) => s.title).slice(0, 6) : [],
    targetPrice: tech?.ok ? tech.levels?.takeProfit?.[0] ?? null : null,
    stopPrice: tech?.ok ? tech.levels?.stopLoss ?? null : null,
    horizonDays,
    action: 'buy',
    forecast: forecast.ok ? forecast : null,
    buyValue: buyValue.ok ? buyValue : null,
  })
  showToast(`已记入预测台账：${pred.name || pred.code} · ${pred.entryPrice}`)
  loadReviews()
  return pred
}

export function removePrediction(id) {
  state.predictions = state.predictions.filter((p) => p.id !== id)
  persist()
  loadReviews()
}

export function updatePredictionNote(id, field, value) {
  const p = state.predictions.find((x) => x.id === id)
  if (!p) return
  if (field === 'reviewNote') p.reviewNote = String(value || '').slice(0, 400)
  if (field === 'horizonDays') p.horizonDays = Math.min(250, Math.max(1, Math.round(Number(value) || 20)))
  persist()
  loadReviews()
}

// ---------- 复盘（真实走势回填） ----------

const klineCache = new Map()

async function fetchKline(symbol, { force = false } = {}) {
  const hit = klineCache.get(symbol)
  if (!force && hit && Date.now() - hit.at < 60_000) return hit.bars
  const data = await fetchJson(`/api/kline?symbol=${symbol}&limit=250`)
  const bars = data.bars || []
  klineCache.set(symbol, { at: Date.now(), bars })
  return bars
}

export const reviews = reactive({ loading: false, error: '', items: [], stats: null, curve: [], suggestions: [], updatedAt: 0 })

export async function loadReviews({ force = false } = {}) {
  const preds = state.predictions
  if (!preds.length) {
    reviews.items = []
    reviews.stats = summarizeReviews([])
    reviews.curve = []
    reviews.suggestions = suggestAdjustments(reviews.stats, state.strategy)
    reviews.error = ''
    reviews.updatedAt = Date.now()
    return
  }
  reviews.loading = true
  reviews.error = ''
  try {
    const symbols = [...new Set(preds.map((p) => p.symbol))]
    await pool(symbols, 4, async (sym) => {
      try {
        await fetchKline(sym, { force })
      } catch {
        /* 单只取不到不影响其它 */
      }
    })
    const items = preds.map((p) => evaluatePrediction(p, klineCache.get(p.symbol)?.bars || []))
    items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(b.id).localeCompare(String(a.id))))
    reviews.items = items
    reviews.stats = summarizeReviews(items)
    reviews.curve = buildEquityCurve(items)
    reviews.suggestions = suggestAdjustments(reviews.stats, state.strategy)
    reviews.updatedAt = Date.now()
    maybeAutoEvolve()
  } catch (e) {
    reviews.error = e?.message || '复盘数据获取失败'
  } finally {
    reviews.loading = false
  }
}

// ---------- 数据导入导出 ----------

export function downloadBackup() {
  const text = exportState(state)
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `stock-backup-${todayStr()}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  showToast('已导出 JSON 备份')
}

export function importBackup(text) {
  const merged = importState(text, state)
  state.strategy = merged.strategy
  state.strategyHistory = merged.strategyHistory
  state.predictions = merged.predictions
  state.watchlist = merged.watchlist
  state.paperTrades = merged.paperTrades
  state.paperOrders = merged.paperOrders
  state.paperSnapshots = merged.paperSnapshots
  state.paperSim = merged.paperSim
  persist()
  showToast(`已导入：预测 ${merged.predictions.length} 条、自选 ${merged.watchlist.length} 只、模拟成交 ${merged.paperTrades.length} 笔`)
  loadScreen()
  loadWatch()
  loadReviews()
  return merged
}


// ================= 模拟账户（模拟组合 / 模拟持仓 / 盈亏测算）=================
//
// 同花顺式口径：资金注入 → 委托（市价 / 限价回踩 / 突破）→ 成交 → 持仓 → 资金流水
// 全在服务端 PostgreSQL（/api/state）；纯模拟，不接券商。

export const paperQuotes = reactive({}) // symbol → { price, name, changePct }
export const paperState = reactive({ loading: false, error: '', updatedAt: 0, dataTime: 0, autoAt: 0 })

export const paperBook = computed(() => buildPaperBook(state.paperTrades))
export const paperView = computed(() => summarizePaper(paperBook.value, paperQuotes))
export const paperSummary = computed(() =>
  summarizeSim({ capitalTotal: state.paperSim.capitalTotal, orders: state.paperOrders, trades: state.paperTrades, view: paperView.value })
)
export const paperLedger = computed(() =>
  buildCashLedger({ capitalTotal: state.paperSim.capitalTotal, trades: state.paperTrades, deposits: state.paperCapitalLog || [] })
)
// 策略验证（复盘校准用）：按买入时机 / 策略版本归因 + 校准建议
export const paperValidation = computed(() => summarizeSimByStrategy({ orders: state.paperOrders, view: paperView.value }))
export const paperAdvice = computed(() => simStrategyAdvice(paperValidation.value))
export const paperDayPnl = computed(() => dayPnl(state.paperSnapshots))

/** 实时行情状态（模拟账户 5 秒轮询）：at = 最近一次拿到实时价的时间，marketOpen = 是否在交易时段 */
export const paperLive = reactive({ at: 0, marketOpen: false, error: '' })

/**
 * 轮询实时行情（/api/live：腾讯/新浪批量，2 秒缓存）→ 更新 paperQuotes 的价格（响应式重算总资产/浮盈）
 * 顺带检查挂单触发与自动止损/止盈（没触发时不写库）
 */
export async function pollPaperLive() {
  const symbols = paperSymbols()
  if (!symbols.length) return
  try {
    const data = await fetchJson(`/api/live?symbols=${symbols.join(',')}`)
    const now = Date.now()
    for (const [sym, q] of Object.entries(data.quotes || {})) {
      const old = paperQuotes[sym] || {}
      if (!(Number(q.price) > 0)) continue
      paperQuotes[sym] = { ...old, price: Number(q.price), changePct: q.changePct ?? old.changePct ?? null, name: q.name || old.name || '', at: now }
    }
    paperLive.at = data.updatedAt || now
    paperLive.marketOpen = !!data.marketOpen
    paperLive.error = ''
    await applyPaperFills()
    applyAutoSells()
  } catch (e) {
    paperLive.error = e?.message || '实时行情获取失败'
    // 降级：/api/live 不可用（例如 dev 服务还是旧代码、或上游都挂了）→ 退回 /api/quotes 刷一次（走缓存行情，至少能动）
    try {
      const data = await fetchJson(`/api/quotes?symbols=${symbols.join(',')}&tech=0`)
      const now = Date.now()
      paperState.updatedAt = now
      paperState.dataTime = Number(data.dataTime) > 0 ? Number(data.dataTime) : Number(data.snapshotAt) > 0 ? Number(data.snapshotAt) : now
      for (const row of data.rows || []) {
        if (!row || !row.symbol || row.missing || !(Number(row.price) > 0)) continue
        const old = paperQuotes[row.symbol] || {}
        paperQuotes[row.symbol] = { ...old, price: Number(row.price), changePct: row.changePct ?? old.changePct ?? null, name: row.name || old.name || '', at: now }
      }
      paperLive.at = now
    } catch {
      /* 降级也失败：保留错误信息，下个 tick 再试 */
    }
  }
}

/** 顶部指数条实时状态 + 轮询（sh000001 上证指数 / sz399001 / sz399006 / sh000688） */
export const marketLive = reactive({ at: 0, marketOpen: false, error: '' })
const IDX_SYMBOLS = ['sh000001', 'sz399001', 'sz399006', 'sh000688']

function idxSymbolOf(code) {
  return code === '399001' || code === '399006' ? 'sz' + code : 'sh' + code
}

export async function pollMarketLive() {
  try {
    const data = await fetchJson(`/api/live?symbols=${IDX_SYMBOLS.join(',')}`)
    const indices = marketState.data?.indices || []
    for (const idx of indices) {
      const q = data.quotes?.[idxSymbolOf(idx.code)]
      if (!q || !(Number(q.price) > 0)) continue
      idx.price = Number(q.price)
      if (q.change != null) idx.change = q.change
      if (q.changePct != null) idx.changePct = q.changePct
    }
    marketLive.at = data.updatedAt || Date.now()
    marketLive.marketOpen = !!data.marketOpen
    marketLive.error = ''
  } catch (e) {
    marketLive.error = e?.message || '实时行情获取失败'
  }
}

/** 当前模拟账户需要的行情代码（持仓 + 挂单） */
function paperSymbols() {
  const set = new Set()
  for (const p of paperBook.value.positions) if (p.shares > 0) set.add(p.symbol)
  for (const o of state.paperOrders) if (o.status === 'pending') set.add(o.symbol)
  return [...set]
}

export async function loadPaperQuotes({ force = false } = {}) {
  const symbols = paperSymbols()
  paperState.error = ''
  if (!symbols.length) {
    paperState.updatedAt = Date.now()
    return
  }
  paperState.loading = true
  try {
    const data = await fetchJson(`/api/quotes?symbols=${symbols.join(',')}&tech=0`)
    for (const row of data.rows || []) {
      if (row && row.symbol && !row.missing) paperQuotes[row.symbol] = { price: row.price, name: row.name, changePct: row.changePct, at: Date.now() }
    }
    paperState.updatedAt = Date.now()
    // 行情数据时间：服务端给的快照时间（snapshotAt，陈旧时展示价已用实时行情刷新）/ 没给就按抓取时间
    paperState.dataTime = Number(data.dataTime) > 0 ? Number(data.dataTime) : Number(data.snapshotAt) > 0 ? Number(data.snapshotAt) : paperState.updatedAt
    paperLive.at = paperState.updatedAt
    paperLive.marketOpen = isMarketOpen()
    // 不清 paperLive.error：错误只由 /api/live 轮询成功时清除（否则一次慢请求会把「实时不可用」的提示抹掉）
    await applyPaperFills()
    applyAutoSells()
    snapshotPaper()
    if (force) showToast('模拟账户行情已刷新')
  } catch (e) {
    paperState.error = e?.message || '模拟账户行情获取失败'
  } finally {
    paperState.loading = false
  }
}

/**
 * 委托所属交易日 00:00：交易时段（含 9:15 前）下的算当天；收盘后（≥15:00）或周末下的算下一个交易日（预埋）
 * A 股真实规则：委托当日有效 —— 归属日 15:00 收盘未成交 → 自动失效
 */
export function orderTradingDay(createdAt = Date.now()) {
  const ts = Number(createdAt) > 0 ? Number(createdAt) : Date.now()
  const d = new Date(ts)
  const base = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  if (d.getHours() * 60 + d.getMinutes() >= 15 * 60) base.setDate(base.getDate() + 1)
  while (base.getDay() === 0 || base.getDay() === 6) base.setDate(base.getDate() + 1)
  return base.getTime()
}

/**
 * 当日委托失效（A 股真实规则：委托当日有效，15:00 收盘未成交自动失效，不会留到下一个交易日）
 * @returns 本次失效的委托列表
 */
export function expireDayOrders(now = Date.now()) {
  const stale = state.paperOrders.filter((o) => {
    if (!o || o.status !== 'pending') return false
    const closeAt = orderTradingDay(o.createdAt) + 15 * 3600 * 1000
    return now >= closeAt
  })
  if (!stale.length) return []
  const ids = new Set(stale.map((o) => o.id))
  state.paperOrders = state.paperOrders.map((o) =>
    ids.has(o.id)
      ? normalizePaperOrder({ ...o, status: 'expired', reason: '当日委托已失效（A 股委托当日有效，15:00 收盘未成交自动失效）' }) || o
      : o
  )
  persist()
  snapshotPaper()
  showToast(`${stale.length} 笔挂单已失效：${stale.map((o) => o.name || o.code).join('、')}（A 股委托当日有效，收盘未成交自动失效）`, 'info', 5200)
  return state.paperOrders.filter((o) => ids.has(o.id))
}

/** 用最新行情检查挂单是否触发：触发就生成模拟成交（市价单立即成交，限价单等回踩，突破单等突破） */
export async function applyPaperFills({ now = Date.now(), ignoreSession = false } = {}) {
  // ① 当日委托失效：已过归属交易日 15:00 的挂单全部失效，不会再成交
  expireDayOrders(now)
  // ② 真实规则：只在可撮合时段成交（9:30–11:30、13:00–14:57、14:57–15:00 收盘集合竞价；盘前 / 集合竞价 / 午休 / 收盘后不成交）
  if (!ignoreSession && !marketSession(now).canFill) return []
  const { triggered } = matchSimOrders(state.paperOrders, paperQuotes)
  if (!triggered.length) return []
  const fills = []
  const rejected = []
  const nextOrders = [...state.paperOrders]
  const nextTrades = [...state.paperTrades]
  // 真实规则（资金冻结）：可用 = 总资金 − 已买入 + 已回款 − 冻结；成交时先释放本单冻结再扣成交额（委托金额 + 费用）
  // freeCash = 没花掉也没冻结的钱 = 可用 + 冻结（含本批每笔自己的冻结）
  let freeCash = round2(round2(Number(paperSummary.value.cash) || 0) + round2(Number(paperSummary.value.frozen) || 0))
  // 最多只数：已持仓的 + 本批成交的 一起算（超上限的成交 → 自动撤单）
  const maxPos = Math.max(0, Math.round(Number(state.paperSim?.maxPositions) || 0))
  const heldSyms = new Set(paperBook.value.positions.filter((p) => Number(p.shares) > 0).map((p) => p.symbol))
  for (const { order, fillPrice } of triggered) {
    const trade = simFillToTrade(order, fillPrice, { now, date: todayStr(now) })
    if (!trade) continue
    const idx = nextOrders.findIndex((o) => o.id === order.id)
    if (order.backup && maxPos > 0 && !heldSyms.has(order.symbol) && heldSyms.size >= maxPos) {
      rejected.push({ order, cost: round2(Number(order.budget) || 0), cash: freeCash, reason: `已达最多只数 ${maxPos} 只上限` })
      if (idx >= 0) {
        nextOrders[idx] = normalizePaperOrder({ ...order, status: 'cancelled', reason: `已达最多只数 ${maxPos} 只上限，备选挂单已自动撤单` })
      }
      continue
    }
    const afford = canAffordBuy({ cash: freeCash, price: trade.price, qty: trade.qty })
    if (!afford.ok) {
      rejected.push({ order, cost: afford.cost, cash: afford.cash })
      if (idx >= 0) {
        nextOrders[idx] = normalizePaperOrder({
          ...order,
          status: 'cancelled',
          reason: `资金不足没成交，已自动撤单（本单需 ${afford.cost} 元，可用 ${afford.cash} 元）`,
        })
      }
      continue
    }
    freeCash = round2(freeCash - afford.cost)
    heldSyms.add(order.symbol)
    fills.push({ order, trade })
    if (idx >= 0) {
      nextOrders[idx] = normalizePaperOrder({ ...order, status: 'filled', filledAt: now, filledPrice: trade.price, tradeId: trade.id })
    }
    nextTrades.push(normalizePaperTrade(trade))
  }
  // 成交后没花掉的钱变少（如突破单跳空高开，成交价高于冻结的触发价）→ 剩余挂单冻结不够的，从后往前自动撤单
  // 真实规则：冻结资金必须 ≤ 没花掉的钱（同一笔钱不能同时被多张挂单占用）
  let autoCancelled = 0
  if (fills.length) {
    const pendingNeed = round2(
      nextOrders.filter((o) => o && o.status === 'pending').reduce((a, o) => a + (Number(o.budget) || 0), 0)
    )
    if (pendingNeed > freeCash + 0.005) {
      let over = round2(pendingNeed - freeCash)
      for (let i = nextOrders.length - 1; i >= 0 && over > 0.005; i--) {
        const o = nextOrders[i]
        if (!o || o.status !== 'pending') continue
        const need = round2(Number(o.budget) || 0)
        nextOrders[i] = normalizePaperOrder({
          ...o,
          status: 'cancelled',
          reason: `资金不足，挂单已自动撤单（冻结需 ${pendingNeed} 元，可用 ${freeCash} 元）`,
        })
        over = round2(over - need)
        autoCancelled += 1
      }
    }
  }
  state.paperOrders = nextOrders
  state.paperTrades = nextTrades
  persist()
  if (fills.length) {
    showToast(`模拟成交 ${fills.length} 笔：${fills.map((f) => `${f.order.name || f.order.code} ${f.order.qty} 股 @${f.trade.price}`).join('、')}`, 'info', 4200)
  }
  if (rejected.length || autoCancelled) {
    const parts = []
    if (rejected.length) parts.push(...rejected.map((r) => `${r.order.name || r.order.code} ${r.reason ? r.reason : `需 ${r.cost} 元 / 可用 ${r.cash} 元`}`))
    if (autoCancelled) parts.push(`另 ${autoCancelled} 笔未成交挂单资金不足已自动撤单`)
    showToast(`资金不足 / 超上限，${rejected.length + autoCancelled} 笔挂单已自动撤单：${parts.join('、')}`, 'warn', 5600)
  }
  snapshotPaper()
  return fills
}

/**
 * 自动卖出（策略自由买卖里的「卖」）：按已成交买单上记的止损 / 两档目标判断
 *   现价 ≤ 止损 → 清仓；≥ 目标 2 → 清仓；≥ 目标 1 且未减半过 → 卖出一半（不足 200 股全卖）
 */
export function applyAutoSells() {
  const holdings = paperView.value.holdings
  if (!holdings.length) return []
  const sells = checkAutoSell({ holdings, quotes: paperQuotes, orders: state.paperOrders })
  if (!sells.length) return []
  const now = Date.now()
  const date = todayStr(now)
  let seq = state.paperTrades.reduce((m, t) => Math.max(m, Number(t.seq) || 0), 0)
  const newTrades = []
  let nextOrders = [...state.paperOrders]
  for (const s of sells) {
    seq += 1
    const trade = normalizePaperTrade(simSellToTrade(s, { now: now + newTrades.length, date, seq, id: uid() }))
    if (!trade) continue
    newTrades.push(trade)
    const idx = nextOrders.findIndex((o) => o.id === s.orderId)
    if (idx >= 0) {
      nextOrders[idx] = normalizePaperOrder({
        ...nextOrders[idx],
        target1Done: s.kind === 'target1' ? true : nextOrders[idx].target1Done,
      })
    }
  }
  if (!newTrades.length) return []
  state.paperTrades = [...state.paperTrades, ...newTrades]
  state.paperOrders = nextOrders
  persist()
  snapshotPaper()
  showToast(`模拟自动卖出 ${newTrades.length} 笔：${sells.map((s) => `${s.name || s.symbol} ${s.shares} 股 · ${s.reason}`).join('；')}`, 'info', 5200)
  return sells
}

/** 把当前资产状态写成当天快照（同日只留最后一条） */
export function snapshotPaper() {
  if (!state.paperOrders.length && !state.paperTrades.length) return
  const snap = makeSnapshot(paperSummary.value, { now: Date.now(), date: todayStr() })
  state.paperSnapshots = mergeSnapshots(state.paperSnapshots, snap)
  persist()
}

/**
 * 按今日选股行生成模拟组合（总资金 capitalTotal，默认 100 万）：
 *   资金自适应分配（按推荐优先级逐只 1 手铺底 → 余钱按评分加权加仓，单只上限 maxWeightPct%、尽量留 cashReservePct% 现金），再按买卖点下市价 / 限价 / 突破单。
 * @returns { orders, capitalTotal, allocated }
 */
export async function generateSimPortfolio({ capitalTotal = state.paperSim.capitalTotal, maxPositions = state.paperSim.maxPositions, auto = false, excludeSymbols = [], now = Date.now() } = {}) {
  // 真实规则：闭市 / 午休 / 盘前 / 周末不能下单（券商提示「已闭市，无法下单」；可申报时段：交易日 9:15–11:30、13:00–15:00）
  const session = marketSession(now)
  if (!session.canOrder) {
    const reason = orderBlockReason(session)
    if (auto) return { noOrder: true, reason, orders: [], allocated: 0, closed: true, cashAvailable: Math.max(0, round2(Number(paperSummary.value.cash) || 0)), capitalTotal: round2(capitalTotal) }
    showToast(reason, 'warn', 4800)
    return null
  }
  // 候选池够不够：最多只数调到 > 60 时需要更大的候选池（拉过 60 只就不再重复拉；测试里直接塞 rows 不受影响）
  const wantRows = screenLimitFor(maxPositions)
  if (!screenState.rows.length || (screenState.limit > 0 && screenState.limit < wantRows)) {
    await loadScreen()
  }
  const sim = { ...state.paperSim, capitalTotal, maxPositions }
  // 生成的这一轮会清掉旧的未成交挂单 → 它们的冻结资金先释放，再算本轮可用
  const releasedFrozen = round2(
    state.paperOrders.filter((o) => o.status === 'pending').reduce((a, o) => a + (Number(o.budget) || 0), 0)
  )
  const cashAvailable = Math.max(0, round2(Number(paperSummary.value.cash || 0) + releasedFrozen))
  // 已持仓的股票不再重复买（追加资金 / 卖出回款后的新一轮买的是「还没持有」的候选，不往同一只堆）
  const held = paperBook.value.positions.filter((p) => Number(p.shares) > 0)
  const heldCount = held.length
  const exclude = new Set([...(Array.isArray(excludeSymbols) ? excludeSymbols : []), ...held.map((p) => p.symbol)])
  // 最多只数 = 最多持有几只（按总持仓只数算，不是每轮各算一次）
  const slots = Math.max(0, Math.round(Number(maxPositions) || 0) - heldCount)
  const rows = screenState.rows.filter((r) => r && !exclude.has(r.symbol))
  if (slots <= 0) {
    const reason = `已持有 ${heldCount} 只，达到最多只数 ${maxPositions} 只上限（先卖出 / 调大最多只数）`
    if (auto) return { noOrder: true, reason, orders: [], allocated: 0, cashAvailable, capitalTotal: round2(capitalTotal) }
    showToast(reason, 'warn', 4200)
    return null
  }
  if (!rows.length) {
    const empty = screenState.rows.length ? `没有新候选可买（候选里的都持有 / 观望 / 数据不足）` : '先在「选股」页拿到候选（当前没数据）'
    if (auto) return { noOrder: true, reason: empty, orders: [], allocated: 0, cashAvailable, capitalTotal: round2(capitalTotal) }
    showToast(empty, 'warn')
    return null
  }
  if (cashAvailable < 1) {
    if (auto) return { noOrder: true, reason: `可用资金 ${cashAvailable} 元（已满仓）`, orders: [], allocated: 0, cashAvailable, capitalTotal: round2(sim.capitalTotal) }
    showToast(`可用资金 ${cashAvailable} 元（总资金 ${round2(sim.capitalTotal)} 元已全部投入）—— 不能再买；先卖出持仓 / 调大总资金 / 清空模拟账户`, 'warn', 4800)
    return null
  }
  // 已持仓的行业分布（只数 / 成本）→ 传给 planner：同行业最多几只、同行业权重上限、同行业排后面
  const heldIndustries = {}
  const heldIndustryWeight = {}
  const industryBySym = new Map(state.paperOrders.map((o) => [o.symbol, o.industry]).filter(([, ind]) => ind))
  const screenBySym = new Map(screenState.rows.map((r) => [r.symbol, r.industry]))
  const viewBySym = new Map(paperView.value.holdings.map((h) => [h.symbol, h]))
  for (const p of held) {
    const ind = String(industryBySym.get(p.symbol) || screenBySym.get(p.symbol) || '').trim()
    if (!ind) continue
    heldIndustries[ind] = (heldIndustries[ind] || 0) + 1
    const h = viewBySym.get(p.symbol)
    const cost = round2(Number(h?.cost ?? p.cost ?? 0) || 0)
    heldIndustryWeight[ind] = round2((heldIndustryWeight[ind] || 0) + cost)
  }
  // 清掉旧的未成交挂单（已成交的留作历史；冻结资金已在上面的 releasedFrozen 里释放）；旧的 skipped 也一起清
  const kept = state.paperOrders.filter((o) => o.status !== 'pending' && o.status !== 'skipped')
  const plan = planSimOrders(rows, {
    capitalTotal: cashAvailable,
    accountTotal: sim.capitalTotal, // 单只上限 / 同行业上限 / 单笔风险上限 都按「总资金」算
    maxPositions: slots,
    cashReservePct: sim.cashReservePct,
    maxWeightPct: sim.maxWeightPct,
    maxPerIndustry: SIM_DEFAULTS.maxPerIndustry,
    maxIndustryWeightPct: SIM_DEFAULTS.maxIndustryWeightPct,
    riskPerTradePct: SIM_DEFAULTS.riskPerTradePct,
    heldIndustries,
    heldIndustryWeight,
    now,
    strategyVersion: state.strategy.version,
  })
  // 涨跌停校验（真实规则）：买入委托价超出当日涨跌停价 → 交易所拒单（撤单 + 写原因）
  const prevCloseOf = (r) => {
    const p = Number(r?.price)
    const chg = Number(r?.changePct)
    if (!(p > 0) || !Number.isFinite(chg) || chg <= -100) return null
    return round2(p / (1 + chg / 100))
  }
  const limitBlocked = []
  for (const o of plan.orders) {
    if (o.status !== 'pending') continue
    const row = rows.find((r) => r.symbol === o.symbol)
    const lim = priceLimitOf({ code: o.code, name: o.name, prevClose: prevCloseOf(row) })
    const tp = Number(o.triggerPrice)
    if (!lim || !(tp > 0)) continue
    if (tp > lim.up + 1e-9 || tp < lim.down - 1e-9) {
      limitBlocked.push(o)
      Object.assign(o, {
        status: 'cancelled',
        reason: `委托价 ${round2(tp)} 超出当日涨跌停 ${lim.down} ~ ${lim.up}（涨跌幅限制 ±${lim.pct}%），交易所拒单`,
      })
    }
  }
  if (limitBlocked.length) {
    plan.allocated = round2(plan.orders.filter((o) => o.status === 'pending' && !o.backup).reduce((a, o) => a + (Number(o.budget) || 0), 0))
    showToast(`${limitBlocked.length} 笔委托价超出当日涨跌停被拒单：${limitBlocked.map((o) => `${o.name || o.code} ${o.triggerPrice}`).join('、')}`, 'warn', 5200)
  }
  if (auto && !plan.orders.some((o) => o.status === 'pending')) {
    // 自动模式：买不起任何 1 手 → 不动现有委托，只回报原因
    return { noOrder: true, reason: plan.orders[0]?.reason || '没有可买的候选', orders: plan.orders, allocated: 0, cashAvailable, capitalTotal: plan.capitalTotal }
  }
  state.paperSim = sim
  state.paperOrders = [...kept, ...plan.orders.map(normalizePaperOrder).filter(Boolean)]
  persist()
  // 市价单（回踩到位）立刻用当前价成交
  const marketSymbols = plan.orders.filter((o) => o.status === 'pending' && o.orderType === 'market').map((o) => o.symbol)
  for (const row of rows) {
    if (marketSymbols.includes(row.symbol) && Number(row.price) > 0) {
      paperQuotes[row.symbol] = { price: row.price, name: row.name, changePct: row.changePct, at: Date.now() }
    }
  }
  const fills = await applyPaperFills({ now })
  snapshotPaper()
  await loadPaperQuotes()
  const pending = state.paperOrders.filter((o) => o.status === 'pending').length
  const participating = plan.orders.filter((o) => o.status === 'pending').length
  if (!auto) {
    // 手动点生成也算「今天已建仓」（自动买卖当天不再重复买，但卖出回款后仍可触发自动再买）
    const today = todayStr()
    const sameDay = state.paperSim.autoDate === today
    state.paperSim = {
      ...state.paperSim,
      autoDate: today,
      autoRounds: sameDay ? Math.max(1, Number(state.paperSim.autoRounds) || 1) : 1,
      autoCash: round2(Number(paperSummary.value.cash) || 0),
    }
    persist()
  }
  showToast(
    `模拟组合已生成${plan.smallCapital ? '（小资金：不留现金缓冲，按优先级买得起几只买几只）' : ''}：总资金 ${sim.capitalTotal} 元${
      cashAvailable < sim.capitalTotal - 0.005 ? `（本次可用 ${cashAvailable} 元）` : ''
    }，${participating} 只参与（${fills.length} 只已成交，${pending} 只挂单等待），本次计划投入 ${plan.allocated} 元`,
    'info',
    5200
  )
  return { orders: plan.orders, capitalTotal: plan.capitalTotal, allocated: plan.allocated, cashAvailable }
}

/**
 * 自动买卖状态（界面展示用）：lastDate = 最近一次自动买入日期，note = 最近一次自动执行说明
 * 追加资金 / 卖出回款后的新一轮：只买「还没持有」的候选（已持仓的不重复买），且总持仓只数 ≤ 最多只数
 */
export const autoTradeState = reactive({ running: false, lastDate: '', lastAt: 0, note: '' })

/**
 * 自动买卖（自动找买卖点，全程不用手动点）：
 *   - 自动买入：交易日 9:15 后，自动按今日选股的买卖点生成委托（市价单立即成交；等回踩限价单 / 等突破突破单 由行情 tick 自动触发成交）
 *     · 每个交易日第一轮：今天还没建仓（autoDate ≠ 今天、也没有今天的委托）→ 用可用资金买
 *     · 卖出回款后再买：当天卖出腾出的现金 > 上次自动买入后的 baseline（autoCash）→ 再找一轮买点（当天最多 3 轮，排除今天刚卖掉的股票防追跌）
 *   - 自动卖出：pollPaperLive 每次 tick 里的 applyAutoSells —— 现价 ≤ 止损清仓 / ≥ 目标1 减半 / ≥ 目标2 清仓
 *   - 关掉 state.paperSim.autoTrade 就回到纯手动
 */
export async function autoPaperTick({ now = Date.now() } = {}) {
  if (!state.paperSim.autoTrade) return { ran: false, reason: 'off' }
  if (autoTradeState.running) return { ran: false, reason: 'busy' }
  const today = todayStr(now)
  if (!isTradingDay(now)) return { ran: false, reason: 'weekend' }
  if (!afterTradingOpen(now)) return { ran: false, reason: 'before-open' }
  // 真实规则：闭市后（15:00 之后）/ 午休 不再自动下单，等下一个可申报时段
  if (!marketSession(now).canOrder) return { ran: false, reason: 'closed' }
  if (paperState.loading || screenState.loading) return { ran: false, reason: 'loading' }

  const sameDay = state.paperSim.autoDate === today
  const rounds = sameDay ? Number(state.paperSim.autoRounds) || 0 : 0
  const baseline = sameDay ? Number(state.paperSim.autoCash) || 0 : 0
  const cashNow = round2(Number(paperSummary.value.cash) || 0)

  // 今天已有委托（手动生成过）→ 记成第 1 轮，不重复买；等卖出回款后的下一轮
  const startOfDay = new Date(now)
  startOfDay.setHours(0, 0, 0, 0)
  const plannedToday = state.paperOrders.some(
    (o) => Number(o.createdAt) >= startOfDay.getTime() && (o.status === 'pending' || o.status === 'filled')
  )
  if (rounds === 0 && plannedToday) {
    setPaperSim({ autoDate: today, autoRounds: 1, autoCash: cashNow })
    autoTradeState.lastDate = today
    autoTradeState.note = '今日已有委托，等卖出回款后再自动找买点'
    return { ran: false, reason: 'already-planned' }
  }
  // 当天第一轮：随便买（现金够就行）；后续轮：必须比上次自动买入后的现金多（有卖出回款），且当天 ≤ 3 轮
  if (rounds > 0) {
    if (rounds >= 3) return { ran: false, reason: 'rounds-cap' }
    if (!(cashNow > baseline + 1)) return { ran: false, reason: 'no-new-cash' }
  }
  if (cashNow < 1) {
    if (rounds === 0) {
      setPaperSim({ autoDate: today, autoRounds: 1, autoCash: cashNow })
      autoTradeState.lastDate = today
      autoTradeState.note = `可用资金 ${cashNow} 元（已满仓）—— 等自动卖出回款后再自动找买点`
    }
    return { ran: false, reason: 'no-cash', note: autoTradeState.note }
  }

  autoTradeState.running = true
  try {
    // 排除今天刚自动卖出（止损/止盈）的股票，避免止损后立刻又追回去
    const soldToday = state.paperTrades
      .filter((t) => t.side === 'sell' && t.date === today)
      .map((t) => t.symbol)
    const res = await generateSimPortfolio({
      capitalTotal: state.paperSim.capitalTotal,
      maxPositions: state.paperSim.maxPositions,
      auto: true,
      excludeSymbols: soldToday,
      now,
    })
    setPaperSim({
      autoDate: today,
      autoRounds: rounds + 1,
      autoCash: round2(Number(paperSummary.value.cash) || 0),
    })
    autoTradeState.lastDate = today
    autoTradeState.lastAt = now
    if (!res || res.noOrder) {
      const heldCount = paperBook.value.positions.filter((p) => Number(p.shares) > 0).length
      const heldNote = heldCount > 0 ? `（已持有的 ${heldCount} 只不重复买）` : ''
      autoTradeState.note = `今日自动买入第 ${rounds + 1} 轮没买：${res?.reason || '没有可买的候选'}${heldNote}`
      showToast(`自动买卖：${autoTradeState.note}`, 'info', 4800)
      return { ran: false, reason: 'no-order', note: autoTradeState.note }
    }
    autoTradeState.note = `今日已自动买入（第 ${rounds + 1} 轮）：按今日选股找买卖点下单，持仓到止损/目标自动卖出`
    return { ran: true, result: res, round: rounds + 1 }
  } catch (e) {
    autoTradeState.note = `自动买入失败：${e?.message || e}`
    return { ran: false, reason: 'error', note: autoTradeState.note }
  } finally {
    autoTradeState.running = false
  }
}

/** 撤单（未成交的挂单） */
/**
 * 撤单（按 A 股真实规则）：
 *   - 只有未成交挂单（pending）能撤；已成交不可撤
 *   - 可撤单时段：9:15–9:20、9:30–11:30、13:00–14:57
 *   - 不可撤：9:20–9:25 集合竞价锁单、9:25–9:30 静默期、午休 11:30–13:00、14:57–15:00 收盘集合竞价、非交易时段
 * @returns { ok, error? }
 */
export function cancelPaperOrder(id, { now = Date.now() } = {}) {
  const o = state.paperOrders.find((x) => x.id === id)
  if (!o) {
    showToast('找不到这笔委托', 'warn')
    return { ok: false, error: '找不到这笔委托' }
  }
  if (o.status === 'filled') {
    showToast('该委托已成交，不能撤单', 'warn', 3600)
    return { ok: false, error: '已成交，不能撤单' }
  }
  if (o.status !== 'pending') {
    showToast('该委托已不在挂单中（已撤单 / 已失效）', 'warn', 3600)
    return { ok: false, error: '非挂单状态' }
  }
  const session = marketSession(now)
  if (!session.canCancel) {
    const msg = `当前不能撤单：${cancelBlockReason(session)}（真实规则：可撤单时段 9:15–9:20、9:30–11:30、13:00–14:57）`
    showToast(msg, 'warn', 5600)
    return { ok: false, error: msg, session: session.key }
  }
  state.paperOrders = state.paperOrders.map((o2) =>
    o2.id === id
      ? normalizePaperOrder({ ...o2, status: 'cancelled', reason: `手动撤单（原委托：${o2.reason || ''}）`.slice(0, 120) }) || { ...o2, status: 'cancelled' }
      : o2
  )
  persist()
  snapshotPaper()
  showToast('已撤单')
  return { ok: true }
}

/** 手动模拟买入（个股页的测算器用）：返回 { ok, trade | errors } */
export function addPaperTrade({ symbol, name, side = 'buy', price, qty, date, note = '', now = Date.now() }) {
  const sym = normalizeSymbol(symbol)
  if (!isSymbol(sym)) return { ok: false, errors: ['股票代码无效'] }
  // 真实规则：闭市 / 午休 / 盘前 / 周末不能下单（买入卖出都不行）
  const session = marketSession(now)
  if (!session.canOrder) {
    const msg = orderBlockReason(session)
    showToast(msg, 'warn', 4200)
    return { ok: false, errors: [msg] }
  }
  const p = Number(price)
  const q = Number(qty)
  const held = paperBook.value.positions.find((x) => x.symbol === sym)?.shares || 0
  const errors = validateQty({ side, qty: q, held })
  if (!(p > 0)) errors.push('价格要大于 0')
  if (side === 'buy' && p > 0 && q > 0) {
    // 买入必须考虑总资金：本单（成交额 + 费用）不能超过当前可用资金，不许透支
    const afford = canAffordBuy({ cash: paperSummary.value.cash, price: p, qty: q })
    if (!afford.ok) {
      errors.push(
        `可用资金不足：本单需 ${afford.cost} 元（含费用 ${afford.fee} 元），当前可用 ${afford.cash} 元${
          afford.cash <= 0 ? '（总资金已全部投入）' : `（还差 ${afford.shortfall} 元）`
        } → 减数量 / 调大总资金 / 先卖出`
      )
    }
  }
  if (errors.length) return { ok: false, errors }
  const fee = estimateFee({ side, price: p, qty: q }).total
  const seq = state.paperTrades.reduce((m, t) => Math.max(m, Number(t.seq) || 0), 0) + 1
  const trade = normalizePaperTrade({
    id: uid(),
    symbol: sym,
    name: name || paperQuotes[sym]?.name || '',
    side,
    price: p,
    qty: q,
    fee,
    date: date || todayStr(),
    seq,
    createdAt: Date.now(),
    note,
  })
  if (!trade) return { ok: false, errors: ['成交记录无效'] }
  state.paperTrades = [...state.paperTrades, trade]
  persist()
  loadPaperQuotes()
  showToast(`模拟${side === 'buy' ? '买入' : '卖出'}：${trade.name || trade.code} ${trade.qty} 股 @${trade.price}（费用 ${trade.fee} 元）`)
  return { ok: true, trade }
}

/** 按现价一键卖出某只的全部持仓 */
export function sellPaperPosition(symbol, price) {
  const pos = paperBook.value.positions.find((x) => x.symbol === symbol)
  if (!pos || !(pos.shares > 0)) {
    showToast('没有持仓可卖', 'warn')
    return
  }
  const px = Number(price) || Number(paperQuotes[symbol]?.price)
  if (!(px > 0)) {
    showToast('没有现价，先刷新行情', 'warn')
    return
  }
  const res = addPaperTrade({ symbol, name: pos.name, side: 'sell', price: px, qty: pos.shares, note: '模拟持仓：一键卖出' })
  if (!res.ok) showToast(res.errors[0] || '卖出失败', 'warn')
}

export function removePaperTrade(id) {
  state.paperTrades = state.paperTrades.filter((t) => t.id !== id)
  persist()
  loadPaperQuotes()
}

export function clearPaperAccount() {
  state.paperTrades = []
  state.paperOrders = []
  state.paperSnapshots = []
  state.paperCapitalLog = []
  persist()
  showToast('模拟账户已清空')
}

/**
 * 清空资金流水：成交记录 + 追加资金记录 + 挂单 + 资产快照全清（总资金 / 最多只数 / 自动买卖开关等设置保留）
 * → 流水回到「期初资金注入 = 总资金」一条；持仓也是成交算出来的，所以一并清零
 */
export function clearPaperLedger() {
  state.paperTrades = []
  state.paperOrders = []
  state.paperSnapshots = []
  state.paperCapitalLog = []
  persist()
  showToast('资金流水已清空（成交 / 追加资金 / 挂单 / 资产快照已清除；总资金等设置保留）', 'info', 4200)
}

/** 导出模拟账户（给脚本 / 备份用） */
export function paperAccountSnapshot() {
  return {
    quotes: { ...paperQuotes },
    view: paperView.value,
    summary: paperSummary.value,
    ledger: paperLedger.value,
    orders: state.paperOrders,
    trades: state.paperTrades,
  }
}

/** 个股页模拟测算器：直接算（不落库） */
export function calcSimTrade({ price, qty, currentPrice, targetPrice, stopPrice }) {
  return simulateTrade({ price, qty, currentPrice, targetPrice, stopPrice })
}

/**
 * 追加资金（入金）：总资金 + amount、可用资金同步 + amount，并在资金流水记一笔「追加资金」（真实记录，不伪造）
 * 自动买卖开着时，会立刻把新资金按今日选股再找一轮买点（当天已跑满 3 轮也放行一次）
 * @returns { ok, flow, capitalTotal, cash } | { ok:false, errors }
 */
export function addPaperCapital(amount, { note = '', now = Date.now(), skipAuto = false } = {}) {
  const amt = round2(Number(amount))
  if (!Number.isFinite(amt) || !(amt > 0)) {
    const msg = '追加金额要大于 0'
    showToast(msg, 'warn')
    return { ok: false, errors: [msg] }
  }
  const cur = round2(Number(state.paperSim.capitalTotal) || 0)
  const next = round2(cur + amt)
  if (next > 100000000) {
    const msg = `追加后总资金 ${next} 元超过上限 100,000,000 元（当前 ${cur} 元）`
    showToast(msg, 'warn', 4000)
    return { ok: false, errors: [msg] }
  }
  const flow = {
    id: uid(),
    date: todayStr(now),
    amount: amt,
    note: String(note || `追加资金 +${amt}`).slice(0, 60),
    at: now,
  }
  state.paperCapitalLog = [...(state.paperCapitalLog || []), flow]
  const today = todayStr(now)
  const sameDay = state.paperSim.autoDate === today
  state.paperSim = {
    ...state.paperSim,
    capitalTotal: next,
    // 自动买卖：追加资金 = 有新钱 → 允许当天再自动买一轮（原本 0 轮的抬到 1，已满 3 轮的降到 2）
    ...(state.paperSim.autoTrade && sameDay
      ? { autoRounds: Math.max(1, Math.min(Number(state.paperSim.autoRounds) || 0, 2)) }
      : {}),
  }
  persist()
  const cashNow = round2(Number(paperSummary.value.cash) || 0)
  showToast(
    `已追加资金 ${amt} 元：总资金 ${next} 元，可用 ${cashNow} 元${state.paperSim.autoTrade ? ' —— 自动买卖会把新资金按今日选股买进去' : ''}`,
    'info',
    4400
  )
  if (state.paperSim.autoTrade && !skipAuto) autoPaperTick({ now })
  return { ok: true, flow, capitalTotal: next, cash: cashNow }
}

/** 修改模拟组合设置（总资金 / 最多只数 / 权重上限…）：总资金不能低于已投入金额，否则可用资金会变负 */
export function setPaperSim(patch = {}) {
  if (patch && patch.capitalTotal != null) {
    const next = Number(patch.capitalTotal)
    const tied = round2(Math.max(0, (Number(paperSummary.value.spent) || 0) - (Number(paperSummary.value.received) || 0)))
    if (Number.isFinite(next) && next < tied) {
      const msg = `总资金不能低于已投入 ${tied} 元（否则可用资金为负）→ 先卖出持仓 / 清空模拟账户`
      showToast(msg, 'warn', 4200)
      return { ok: false, errors: [msg] }
    }
  }
  state.paperSim = { ...state.paperSim, ...patch }
  persist()
  return { ok: true }
}

export function simCapitalTotal() {
  return state.paperSim?.capitalTotal ?? 1000000
}

export function simMaxQty(capital, price) {
  return maxQty({ capital, price })
}


// ================= 历史回测 & 失败案例库 =================

export const backtestState = reactive({ loading: false, error: '', data: null })

/** 用历史日 K 回测（默认用「选股」页当前候选的前 N 只） */
export async function runBacktestNow({ symbols, horizon = 20, pending = 5 } = {}) {
  let syms = Array.isArray(symbols) ? symbols.filter(Boolean) : []
  if (!syms.length) {
    if (!screenState.rows.length) await loadScreen()
    syms = screenState.rows.slice(0, 10).map((r) => r.symbol)
  }
  if (!syms.length) {
    showToast('先在「选股」页拿到候选，再回来回测', 'warn')
    return null
  }
  backtestState.loading = true
  backtestState.error = ''
  try {
    backtestState.data = await fetchJson(`/api/backtest?symbols=${syms.slice(0, 10).join(',')}&horizon=${horizon}&pending=${pending}`)
    return backtestState.data
  } catch (e) {
    backtestState.error = e?.message || '回测失败'
    return null
  } finally {
    backtestState.loading = false
  }
}

/** 失败案例库：预测台账亏损 + 模拟账户已清仓亏损 + 回测亏损交易 → 归因 → 教训 */
export const failureInsight = computed(() =>
  failureDigest({
    predictions: reviews.items,
    paperView: paperView.value,
    paperLedger: paperLedger.value,
    backtestTrades: backtestState.data?.trades || [],
    // 回测各时机总体表现：整体赚钱的时机不因亏损单被判「不赚钱」
    stanceOverall: backtestState.data?.summary?.byStance || [],
  })
)
