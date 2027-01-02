// 账本数据模型：策略（带版本历史）+ 预测台账 + 自选股 + 模拟账户 + 自进化记录
//
// 账本只存服务端 PostgreSQL（server/pg.mjs，库 stock，12 张按实体分的表）：
// 浏览器不保存账本副本（不用 localStorage / sessionStorage / IndexedDB），页面每次启动从 /api/state 拉。
// 唯一还会碰到 localStorage 的地方：`takeLegacyState()` —— 旧版本存过 `stock.v1`，首次接 PG 时读一次搬进库，读完立刻删掉。
// 导出的 JSON 由用户自己保存/迁移。

import { DEFAULT_STRATEGY, normalizeStrategy, normalizeWeights, normalizeThresholds, PRESETS } from './screen.js'
import { isSymbol, normalizeSymbol, codeOf } from './codes.js'
import { todayStr, round2, round3, clamp } from './format.js'
import { normalizeForecast, normalizeBuyValue } from './forecast.js'

export const LEGACY_STORAGE_KEY = 'stock.v1'

const num = (v, d = 0) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : d
}

function normalizeTagList(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const t of raw) {
    if (typeof t === 'string' && t.trim()) out.push({ key: t.trim(), label: t.trim() })
    else if (t && typeof t === 'object' && t.label) out.push({ key: String(t.key || t.label), label: String(t.label) })
  }
  return out
}

export function normalizePrediction(raw) {
  if (!raw || typeof raw !== 'object') return null
  const symbol = isSymbol(raw.symbol) ? raw.symbol : normalizeSymbol(raw.symbol)
  if (!symbol) return null
  const entry = num(raw.entryPrice)
  if (!(entry > 0)) return null
  const createdAt = num(raw.createdAt) || Date.parse(raw.date || '') || 0
  let date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? raw.date : ''
  if (!date) date = createdAt ? todayStr(createdAt) : ''
  if (!date) return null
  return {
    id: String(raw.id || `${symbol}-${date}`),
    symbol,
    code: codeOf(symbol),
    name: String(raw.name || '').trim().slice(0, 30),
    industry: String(raw.industry || '').slice(0, 30),
    date,
    createdAt,
    action: raw.action === 'buy' ? 'buy' : 'watch',
    entryPrice: round3(entry),
    horizonDays: Math.round(clamp(num(raw.horizonDays, 20), 1, 250)),
    targetPrice: num(raw.targetPrice) > 0 ? round2(raw.targetPrice) : null,
    stopPrice: num(raw.stopPrice) > 0 ? round2(raw.stopPrice) : null,
    score: num(raw.score) > 0 ? round2(raw.score) : null,
    strategyVersion: Math.max(1, Math.round(num(raw.strategyVersion, 1))),
    bias: raw.bias === 'bull' || raw.bias === 'bear' ? raw.bias : 'neutral',
    signals: Array.isArray(raw.signals) ? raw.signals.filter((s) => typeof s === 'string').slice(0, 8) : [],
    tags: { strengths: normalizeTagList(raw.tags?.strengths), risks: normalizeTagList(raw.tags?.risks) },
    // 记录时的未来走势判断 + 购买价值判断（偏差复盘用；老记录没有就是 null）
    forecast: normalizeForecast(raw.forecast),
    buyValue: normalizeBuyValue(raw.buyValue),
    note: String(raw.note || '').slice(0, 200),
    reviewNote: String(raw.reviewNote || '').slice(0, 400),
  }
}

/** 模拟成交记录（模拟持仓台账用） */
export function normalizePaperTrade(raw) {
  if (!raw || typeof raw !== 'object') return null
  const symbol = isSymbol(raw.symbol) ? raw.symbol : normalizeSymbol(raw.symbol)
  if (!symbol) return null
  const side = raw.side === 'sell' ? 'sell' : raw.side === 'buy' ? 'buy' : ''
  if (!side) return null
  const price = num(raw.price, 0)
  const qty = Math.round(num(raw.qty, 0))
  if (!(price > 0) || !(qty > 0)) return null
  if (side === 'buy' && qty % 100 !== 0) return null
  const createdAt = num(raw.createdAt, 0)
  let date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? raw.date : ''
  if (!date) date = createdAt ? todayStr(createdAt) : ''
  if (!date) return null
  return {
    id: String(raw.id || `${symbol}-${date}-${side}-${qty}`),
    symbol,
    code: codeOf(symbol),
    name: String(raw.name || '').trim().slice(0, 30),
    side,
    price: round3(price),
    qty,
    fee: Math.max(0, round2(num(raw.fee, 0))),
    date,
    seq: Math.round(num(raw.seq, 0)),
    createdAt,
    note: String(raw.note || '').slice(0, 120),
  }
}

/** 模拟组合委托（市场单 / 限价单 / 突破单；带策略上下文：stance、买入区、止损、目标） */
export function normalizePaperOrder(raw) {
  if (!raw || typeof raw !== 'object') return null
  const symbol = isSymbol(raw.symbol) ? raw.symbol : normalizeSymbol(raw.symbol)
  if (!symbol) return null
  const orderType = ['market', 'limit', 'stop', 'none'].includes(raw.orderType) ? raw.orderType : ''
  const status = ['pending', 'filled', 'cancelled', 'skipped', 'expired'].includes(raw.status) ? raw.status : '' // expired = 当日委托已失效（A 股委托当日有效）
  if (!orderType || !status) return null
  const qty = Math.max(0, Math.round(num(raw.qty, 0)))
  const triggerPrice = num(raw.triggerPrice, 0)
  if ((status === 'pending' || status === 'filled') && orderType !== 'none' && (!(qty > 0) || !(triggerPrice > 0))) return null
  const targets = Array.isArray(raw.targets) ? raw.targets.map((v) => num(v, 0)).filter((v) => v > 0).slice(0, 3) : []
  const zone = Array.isArray(raw.buyZone) ? raw.buyZone.map((v) => num(v, 0)).filter((v) => v > 0).slice(0, 2) : []
  return {
    id: String(raw.id || `${symbol}-${num(raw.createdAt, 0)}`),
    symbol,
    code: codeOf(symbol),
    name: String(raw.name || '').trim().slice(0, 30),
    industry: String(raw.industry || '').slice(0, 30),
    orderType,
    status,
    qty,
    triggerPrice: triggerPrice > 0 ? round3(triggerPrice) : null,
    budget: Math.max(0, round2(num(raw.budget, 0))),
    weightPct: num(raw.weightPct, 0) > 0 ? round2(num(raw.weightPct, 0)) : null,
    stance: String(raw.stance || '').slice(0, 20),
    stanceLabel: String(raw.stanceLabel || '').slice(0, 30),
    score: num(raw.score, 0) > 0 ? round2(num(raw.score, 0)) : null,
    strategyVersion: Math.max(1, Math.round(num(raw.strategyVersion, 1))),
    stopLoss: num(raw.stopLoss, 0) > 0 ? round2(num(raw.stopLoss, 0)) : null,
    targets,
    buyZone: zone.length === 2 ? zone : null,
    reason: String(raw.reason || '').slice(0, 120),
    createdAt: num(raw.createdAt, 0),
    filledAt: num(raw.filledAt, 0) || null,
    filledPrice: num(raw.filledPrice, 0) || null,
    tradeId: String(raw.tradeId || ''),
    target1Done: Boolean(raw.target1Done),
    backup: Boolean(raw.backup), // 备选挂单（共享可用资金，先触发先成交；钱不够 / 超最多只数自动撤单）
  }
}

/** 每天一条的资产快照（总资产 / 现金 / 市值 / 总盈亏 / 收益率） */
export function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || ''))) return null
  return {
    date: raw.date,
    at: num(raw.at, 0),
    budgetTotal: round2(num(raw.budgetTotal, 0)),
    totalAssets: round2(num(raw.totalAssets, 0)),
    cash: round2(num(raw.cash, 0)),
    marketValue: round2(num(raw.marketValue, 0)),
    totalPnl: round2(num(raw.totalPnl, 0)),
    returnPct: round2(num(raw.returnPct, 0)),
  }
}

export function normalizeEvolveRun(raw) {
  if (!raw || typeof raw !== 'object') return null
  const at = num(raw.at, 0)
  if (!(at > 0)) return null
  const changes = (Array.isArray(raw.changes) ? raw.changes : [])
    .map((c) => ({
      field: String(c?.field || '').slice(0, 60),
      label: String(c?.label || '').slice(0, 40),
      from: String(c?.from ?? '').slice(0, 60),
      to: String(c?.to ?? '').slice(0, 60),
      reason: String(c?.reason || '').slice(0, 200),
    }))
    .slice(0, 12)
  return {
    version: Math.max(1, Math.round(num(raw.version, 1))),
    at,
    source: raw.source === 'manual' ? 'manual' : 'auto',
    note: String(raw.note || '').slice(0, 200),
    changes,
  }
}

/** 系统自进化状态：开关 + 最近一次运行日期 + 进化记录（自动 / 手动） */
export function normalizeAutoEvolve(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const log = (Array.isArray(src.log) ? src.log : []).map(normalizeEvolveRun).filter(Boolean).slice(-30)
  const lastRunDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.lastRunDate || '')) ? String(src.lastRunDate) : ''
  return { enabled: src.enabled !== false, lastRunDate, log }
}

/** 策略校准字段（normalizeStrategy 里也有，这里导出供 evolve.js 用） */
export { normalizeCalibration } from './screen.js'

/** 模拟账户设置：总资金 / 参与只数 / 预留现金% / 单只上限% */
/** 追加资金记录（入金）：amount > 0 才留 */
export function normalizeCapitalFlow(raw) {
  if (!raw || typeof raw !== 'object') return null
  const amount = round2(num(raw.amount, 0))
  if (!(amount > 0) || amount > 100000000) return null
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? String(raw.date) : ''
  return {
    id: String(raw.id || `cap-${num(raw.at, 0)}-${amount}`),
    date,
    amount,
    note: String(raw.note || '').trim().slice(0, 60),
    at: num(raw.at, 0),
  }
}

export function normalizePaperSim(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const capitalTotal = num(src.capitalTotal, num(src.capitalEach ? src.capitalEach * 10 : 1000000))
  const autoDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.autoDate || '')) ? String(src.autoDate) : ''
  return {
    capitalTotal: Math.round(clamp(capitalTotal, 1000, 100000000)), // 可手动输入任意整数（1,000 ~ 1 亿）
    maxPositions: Math.round(clamp(num(src.maxPositions, 10), 1, 100)), // 最多只数：1 ~ 100（用户 2026-12-31：最多支数最大 100）
    cashReservePct: clamp(num(src.cashReservePct, 5), 0, 50),
    maxWeightPct: clamp(num(src.maxWeightPct, 20), 1, 100),
    autoTrade: src.autoTrade !== false, // 自动买卖（默认开）：交易日自动找买卖点买入 + 持仓到止损/目标自动卖出
    autoDate: autoDate, // 最近一次自动买入的日期
    autoRounds: Math.round(clamp(num(src.autoRounds, 0), 0, 10)), // 当天已自动买入的轮数（≤3）
    autoCash: Math.max(0, round2(num(src.autoCash, 0))), // 上次自动买入后的可用资金（用来判断卖出回款后是否再买）
  }
}

export function normalizeHistory(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const seen = new Set()
  for (const item of list) {
    const s = normalizeStrategy(item)
    if (seen.has(s.version)) continue
    seen.add(s.version)
    out.push({ ...s, at: num(item?.at, 0) })
  }
  return out.sort((a, b) => a.version - b.version)
}

export function normalizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const strategy = normalizeStrategy(src.strategy || DEFAULT_STRATEGY)
  const history = normalizeHistory(src.strategyHistory)
  if (!history.some((h) => h.version === strategy.version)) {
    history.push({ ...strategy, at: strategy.updatedAt })
    history.sort((a, b) => a.version - b.version)
  }
  const predictions = (Array.isArray(src.predictions) ? src.predictions : []).map(normalizePrediction).filter(Boolean)
  const seenPred = new Set()
  const dedupPred = predictions.filter((p) => (seenPred.has(p.id) ? false : (seenPred.add(p.id), true)))
  const watchlist = [...new Set((Array.isArray(src.watchlist) ? src.watchlist : []).map((s) => normalizeSymbol(s)).filter(Boolean))]
  const paperTrades = (Array.isArray(src.paperTrades) ? src.paperTrades : []).map(normalizePaperTrade).filter(Boolean)
  const seenPaper = new Set()
  const dedupPaper = paperTrades.filter((t) => (seenPaper.has(t.id) ? false : (seenPaper.add(t.id), true)))
  const paperOrders = (Array.isArray(src.paperOrders) ? src.paperOrders : []).map(normalizePaperOrder).filter(Boolean)
  const seenOrder = new Set()
  const dedupOrders = paperOrders
    .filter((o) => (seenOrder.has(o.id) ? false : (seenOrder.add(o.id), true)))
    // 2026-12-31 真实规则修正：旧版「备选挂单（共享资金）」取消 —— 买入挂单要冻结资金，同一笔钱不能同时挂多单
    .map((o) =>
      o.backup && o.status === 'pending'
        ? { ...o, backup: false, status: 'cancelled', reason: '旧版共享资金的备选挂单已取消：A 股买入挂单需冻结资金，同一笔钱不能同时挂多单' }
        : o
    )
  const paperSnapshots = (Array.isArray(src.paperSnapshots) ? src.paperSnapshots : []).map(normalizeSnapshot).filter(Boolean)
  const seenSnap = new Set()
  const dedupSnaps = paperSnapshots
    .filter((x) => (seenSnap.has(x.date) ? false : (seenSnap.add(x.date), true)))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .slice(-120)
  const paperCapitalLog = (Array.isArray(src.paperCapitalLog) ? src.paperCapitalLog : [])
    .map(normalizeCapitalFlow)
    .filter(Boolean)
    .sort((a, b) => a.at - b.at)
  const seenCap = new Set()
  const dedupCap = paperCapitalLog.filter((f) => (seenCap.has(f.id) ? false : (seenCap.add(f.id), true)))
  return {
    version: 1,
    strategy,
    strategyHistory: history,
    predictions: dedupPred,
    watchlist,
    paperTrades: dedupPaper,
    paperOrders: dedupOrders,
    paperSnapshots: dedupSnaps,
    paperCapitalLog: dedupCap,
    paperSim: normalizePaperSim(src.paperSim),
    autoEvolve: normalizeAutoEvolve(src.autoEvolve),
  }
}

/** 空账本（默认策略，没有预测 / 自选 / 模拟账户）：PG 还没拉到数据时的初始状态，不写任何本地存储 */
export function emptyState() {
  return normalizeState(null)
}

/**
 * 旧版本把账本存在浏览器 localStorage['stock.v1']：只读一次（迁移到 PG），**读完立刻删掉**——
 * 迁移后浏览器里不留账本数据。没存过 / 数据坏了都返回 null（坏的同样删掉）。
 */
export function takeLegacyState(storage = globalThis.localStorage) {
  let text = null
  try {
    text = storage?.getItem?.(LEGACY_STORAGE_KEY) || null
  } catch {
    return null
  }
  if (!text) return null
  try {
    storage?.removeItem?.(LEGACY_STORAGE_KEY)
  } catch {
    /* 删不掉也不影响后面（下次再试） */
  }
  try {
    return normalizeState(JSON.parse(text))
  } catch {
    return null
  }
}

/** 账本快照：同步到 PostgreSQL（/api/state）、导出备份都用这一份字段，避免两处漏字段 */
export function snapshotState(state) {
  return {
    version: 1,
    strategy: state.strategy,
    strategyHistory: state.strategyHistory,
    predictions: state.predictions,
    watchlist: state.watchlist,
    paperTrades: state.paperTrades,
    paperOrders: state.paperOrders,
    paperSnapshots: state.paperSnapshots,
    paperCapitalLog: state.paperCapitalLog,
    paperSim: state.paperSim,
    autoEvolve: state.autoEvolve,
  }
}

/** 生成新策略版本（version + 1），返回 { strategy, entry }，由调用方写回 state */
export function newStrategyVersion(prev, next, note = '', now = Date.now()) {
  const base = normalizeStrategy(prev)
  const strategy = normalizeStrategy({
    ...next,
    version: base.version + 1,
    note: String(note || next?.note || '').slice(0, 200),
    updatedAt: now,
  })
  return { strategy, entry: { ...strategy, at: now } }
}

/** 用模板填充权重与门槛（不升版本，用户在面板里确认后再保存） */
export function applyPreset(presetId, current) {
  const p = PRESETS.find((x) => x.id === presetId)
  if (!p) return normalizeStrategy(current)
  const base = normalizeStrategy(current)
  return normalizeStrategy({
    ...base,
    name: p.name,
    weights: normalizeWeights(p.weights),
    thresholds: normalizeThresholds(p.thresholds),
    note: p.desc,
  })
}

export function exportState(state) {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      strategy: state.strategy,
      strategyHistory: state.strategyHistory,
      predictions: state.predictions,
      watchlist: state.watchlist,
      paperTrades: state.paperTrades,
      paperOrders: state.paperOrders,
      paperSnapshots: state.paperSnapshots,
      paperCapitalLog: state.paperCapitalLog,
      paperSim: state.paperSim,
      autoEvolve: state.autoEvolve,
    },
    null,
    2
  )
}

/** 导入：宽松解析，坏数据抛错（调用方提示用户） */
export function importState(text, current) {
  let parsed
  try {
    parsed = JSON.parse(String(text || ''))
  } catch {
    throw new Error('不是合法的 JSON 文件')
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('文件内容不是账本数据')
  const next = normalizeState(parsed)
  if (!Array.isArray(parsed.predictions) && !Array.isArray(parsed.strategyHistory) && !parsed.strategy && !Array.isArray(parsed.paperTrades)) {
    throw new Error('文件里没有可识别的账本字段（strategy / predictions / watchlist）')
  }
  // 与当前本地数据合并：预测按 id 去重，自选取并集，策略以导入的为准（若导入带策略）
  const cur = normalizeState(current)
  const ids = new Set(cur.predictions.map((p) => p.id))
  const predictions = [...cur.predictions, ...next.predictions.filter((p) => !ids.has(p.id))]
  const watchlist = [...new Set([...cur.watchlist, ...next.watchlist])]
  const paperIds = new Set(cur.paperTrades.map((t) => t.id))
  const paperTrades = [...cur.paperTrades, ...next.paperTrades.filter((t) => !paperIds.has(t.id))]
  const orderIds = new Set(cur.paperOrders.map((o) => o.id))
  const paperOrders = [...cur.paperOrders, ...next.paperOrders.filter((o) => !orderIds.has(o.id))]
  const snapMap = new Map(cur.paperSnapshots.map((x) => [x.date, x]))
  for (const x of next.paperSnapshots) {
    const prev = snapMap.get(x.date)
    if (!prev || Number(x.at) >= Number(prev.at)) snapMap.set(x.date, x)
  }
  const paperSnapshots = [...snapMap.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-120)
  const capIds = new Set(cur.paperCapitalLog.map((f) => f.id))
  const paperCapitalLog = [...cur.paperCapitalLog, ...next.paperCapitalLog.filter((f) => !capIds.has(f.id))].sort((a, b) => a.at - b.at)
  const strategy = parsed.strategy ? next.strategy : cur.strategy
  const history = normalizeHistory([...cur.strategyHistory, ...next.strategyHistory])
  if (!history.some((h) => h.version === strategy.version)) history.push({ ...strategy, at: strategy.updatedAt })
  const evolveLog = [...cur.autoEvolve.log, ...next.autoEvolve.log].sort((a, b) => a.at - b.at).slice(-30)
  return normalizeState({
    strategy,
    strategyHistory: history,
    predictions,
    watchlist,
    paperTrades,
    paperOrders,
    paperSnapshots,
    paperCapitalLog,
    paperSim: parsed.paperSim ? next.paperSim : cur.paperSim,
    autoEvolve: { ...cur.autoEvolve, ...(parsed.autoEvolve ? next.autoEvolve : {}), log: evolveLog },
  })
}
