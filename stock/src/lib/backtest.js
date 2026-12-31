// 历史回测：用过去一年的日 K，把「买卖点规则」逐日走一遍（纯函数，浏览器与 node:test 共用）
//
// 规则与实时页面完全一致：信号日 i 只用 bars[0..i] 算指标（analyzeTechnicals）→ buildTradePlan 得到 stance / 止损 / 目标，
// 成交放在信号日之后（避免未来函数）：
//   buy_now → 次日开盘价买入
//   wait_pullback / left_watch → 挂限价在买入区上沿，pendingDays 内「开盘 ≤ 限价 → 开盘价成交；盘中 low ≤ 限价 → 限价成交」
//   breakout_watch → 挂在最近压力位，pendingDays 内「开盘 ≥ 触发价 → 开盘价；盘中 high ≥ 触发价 → 触发价」
// 卖出（持仓后逐日检查，先止损后目标，保守顺序）：
//   开盘 ≤ 止损 → 开盘价清仓；盘中 low ≤ 止损 → 止损价清仓；
//   high ≥ 目标2 → 清仓；high ≥ 目标1（未减半过）→ 卖一半；持有满 horizonDays → 收盘价清仓。
//
// 局限：单只单次只持一笔（不叠加）；价格用日线 OHLC 近似（无法判断日内先后顺序，止损优先）；
// 不建模涨跌停买不到 / 停牌 / 滑点；历史表现不代表未来（docs/策略方法论.md §5）。

import { round2, round3, roundTo, fmtPct } from './format.js'
import { estimateFee, FEE_RULES } from './paper.js'
import { analyzeTechnicals } from './indicators.js'
import { buildTradePlan } from './plan.js'

export const BACKTEST_DEFAULTS = { horizonDays: 20, pendingDays: 5, warmup: 60, capital: 100000, maxTrades: 200 }

/** 默认信号函数：只用 bars[0..i] 算技术面 → 交易计划 */
export function defaultPlanOf(bars, i) {
  const tech = analyzeTechnicals(bars.slice(0, i + 1))
  if (!tech.ok) return null
  return tech.plan || buildTradePlan(tech)
}

/**
 * @param bars 升序日 K [{ date, open, close, high, low, ... }]
 * @param opts.planOf 可注入的信号函数 (bars, i) => plan（测试用；默认走真实指标）
 * @returns { trades, summary }
 */
export function runBacktest(bars, opts = {}) {
  const {
    horizonDays = BACKTEST_DEFAULTS.horizonDays,
    pendingDays = BACKTEST_DEFAULTS.pendingDays,
    warmup = BACKTEST_DEFAULTS.warmup,
    capital = BACKTEST_DEFAULTS.capital,
    rules = FEE_RULES,
    planOf = defaultPlanOf,
  } = opts

  const list = (Array.isArray(bars) ? bars : []).filter(
    (b) => b && b.date && [b.open, b.close, b.high, b.low].every((v) => Number.isFinite(Number(v)))
  )
  const n = list.length
  const trades = []
  // 长度只要求「够 warmup + 至少 1 天可成交」；真实指标本身在不足 30 根时会返回 null（defaultPlanOf 兜住）
  if (n < Math.max(2, warmup) + 1) return { trades, summary: summarizeBacktest(trades) }

  let i = Math.max(0, warmup - 1)
  let guard = 0
  while (i < n - 1 && guard++ < 20000) {
    let plan = null
    try {
      plan = planOf(list, i)
    } catch {
      plan = null
    }
    if (!plan || plan.stance === 'avoid') {
      i += 1
      continue
    }

    // ---- 下单与成交（都发生在信号日之后）----
    let entryIdx = -1
    let entryPrice = null
    if (plan.stance === 'buy_now') {
      const j = i + 1
      if (j < n && Number(list[j].open) > 0) {
        entryIdx = j
        entryPrice = Number(list[j].open)
      }
    } else if (plan.stance === 'wait_pullback' || plan.stance === 'left_watch') {
      const limit = Number(plan.buyZone?.[1])
      if (limit > 0) {
        for (let j = i + 1; j <= Math.min(n - 1, i + pendingDays); j++) {
          const b = list[j]
          if (Number(b.open) <= limit) {
            entryIdx = j
            entryPrice = Number(b.open)
            break
          }
          if (Number(b.low) <= limit) {
            entryIdx = j
            entryPrice = limit
            break
          }
        }
      }
    } else if (plan.stance === 'breakout_watch') {
      const trigger = Number(plan.triggerPrice ?? plan.targets?.[0])
      if (trigger > 0) {
        for (let j = i + 1; j <= Math.min(n - 1, i + pendingDays); j++) {
          const b = list[j]
          if (Number(b.open) >= trigger) {
            entryIdx = j
            entryPrice = Number(b.open)
            break
          }
          if (Number(b.high) >= trigger) {
            entryIdx = j
            entryPrice = trigger
            break
          }
        }
      }
    }
    if (entryIdx < 0 || !(entryPrice > 0)) {
      i += 1
      continue
    }

    // ---- 持仓管理 ----
    const stop = Number(plan.stopLoss) > 0 ? Number(plan.stopLoss) : null
    const t1 = Number(plan.targets?.[0]) > 0 ? Number(plan.targets[0]) : null
    const t2 = Number(plan.targets?.[1]) > 0 ? Number(plan.targets[1]) : null

    const qty = capital / entryPrice
    const buyFee = estimateFee({ side: 'buy', price: entryPrice, qty, rules }).total
    const cashOut = entryPrice * qty + buyFee
    let remaining = qty
    let proceeds = 0
    let halfDone = false
    let exitIdx = entryIdx
    let exitReason = ''
    const legs = []

    const sellLeg = (price, portion, reason, idx) => {
      const q = portion === 'all' ? remaining : remaining / 2
      if (!(q > 0)) return
      const fee = estimateFee({ side: 'sell', price, qty: q, rules }).total
      proceeds += price * q - fee
      legs.push({ date: list[idx].date, price: round3(price), qty: round3(q), reason })
      if (portion === 'all') remaining = 0
      else {
        remaining -= q
        halfDone = true
      }
    }

    for (let j = entryIdx; j < n; j++) {
      const b = list[j]
      const days = j - entryIdx + 1
      const o = Number(b.open)
      const hi = Number(b.high)
      const lo = Number(b.low)
      const cl = Number(b.close)

      if (j === entryIdx) {
        // 成交当天只检查止损（保守：不做「同日先到目标再止损」的乐观假设）
        if (stop != null && lo <= stop) {
          sellLeg(Math.min(o, stop), 'all', '止损', j)
          exitIdx = j
          exitReason = '止损'
          break
        }
        if (days >= horizonDays) {
          sellLeg(cl, 'all', '到期', j)
          exitIdx = j
          exitReason = '到期'
          break
        }
        continue
      }

      // 1) 跳空低开破止损 → 开盘价止损；2) 盘中破止损 → 止损价
      if (stop != null && o <= stop) {
        sellLeg(o, 'all', '止损', j)
        exitIdx = j
        exitReason = '止损'
        break
      }
      if (stop != null && lo <= stop) {
        sellLeg(stop, 'all', '止损', j)
        exitIdx = j
        exitReason = '止损'
        break
      }
      // 3) 目标位（先看第二目标，再看第一目标减半）
      if (t2 != null && hi >= t2) {
        sellLeg(o >= t2 ? o : t2, 'all', '到目标2', j)
        exitIdx = j
        exitReason = '到目标2'
        break
      }
      if (t1 != null && !halfDone && hi >= t1) {
        sellLeg(o >= t1 ? o : t1, 'half', '到目标1', j)
        if (remaining <= 0) {
          exitIdx = j
          exitReason = '到目标1'
          break
        }
      }
      // 4) 到期：持有满 horizonDays 个交易日 → 收盘价清仓
      if (days >= horizonDays) {
        sellLeg(cl, 'all', '到期', j)
        exitIdx = j
        exitReason = '到期'
        break
      }
    }
    if (remaining > 0 && !exitReason) {
      const last = n - 1
      sellLeg(Number(list[last].close), 'all', '数据末尾', last)
      exitIdx = last
      exitReason = '数据末尾'
    }

    const finalValue = proceeds
    const retPct = round2(((finalValue - cashOut) / cashOut) * 100)
    trades.push({
      signalDate: list[i].date,
      signalIdx: i,
      stance: plan.stance,
      stanceLabel: plan.label || '',
      entryDate: list[entryIdx].date,
      entryIdx,
      entryPrice: round3(entryPrice),
      exitDate: list[exitIdx].date,
      exitIdx,
      days: exitIdx - entryIdx + 1,
      exitReason,
      halfDone,
      legs,
      retPct,
      pnl: round2(finalValue - cashOut),
      capital: round2(cashOut),
    })
    i = Math.max(i + 1, exitIdx + 1) // 平仓之后才看下一个信号
  }

  return { trades, summary: summarizeBacktest(trades) }
}

function avg(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0
}

/** 回测汇总：胜率 / 平均收益 / 盈亏比 / 平均持有天数 / 复利累计 / 按时机归因 */
export function summarizeBacktest(trades = []) {
  const list = (Array.isArray(trades) ? trades : []).filter((t) => t && Number.isFinite(Number(t.retPct)))
  const wins = list.filter((t) => t.retPct > 0)
  const losses = list.filter((t) => t.retPct < 0)
  const flats = list.filter((t) => t.retPct === 0)
  const rets = list.map((t) => t.retPct)
  const grossWin = wins.reduce((a, t) => a + t.retPct, 0)
  const grossLoss = losses.reduce((a, t) => a + Math.abs(t.retPct), 0)
  const compound = list.reduce((a, t) => a * (1 + t.retPct / 100), 1)

  const map = new Map()
  for (const t of list) {
    const key = t.stance || 'unknown'
    const cur = map.get(key) || { stance: key, label: t.stanceLabel || key, count: 0, wins: 0, losses: 0, sumRet: 0 }
    cur.count += 1
    cur.sumRet = round2(cur.sumRet + t.retPct)
    if (t.retPct > 0) cur.wins += 1
    else if (t.retPct < 0) cur.losses += 1
    map.set(key, cur)
  }
  const byStance = [...map.values()]
    .map((g) => ({
      ...g,
      winRate: g.wins + g.losses > 0 ? roundTo((g.wins / (g.wins + g.losses)) * 100, 1) : null,
      avgRet: g.count ? round2(g.sumRet / g.count) : null,
    }))
    .sort((a, b) => b.sumRet - a.sumRet)

  const byExit = {}
  for (const t of list) byExit[t.exitReason || '其他'] = (byExit[t.exitReason || '其他'] || 0) + 1

  return {
    count: list.length,
    wins: wins.length,
    losses: losses.length,
    flats: flats.length,
    winRate: wins.length + losses.length ? roundTo((wins.length / (wins.length + losses.length)) * 100, 1) : null,
    avgRet: list.length ? round2(avg(rets)) : null,
    avgWin: wins.length ? round2(avg(wins.map((t) => t.retPct))) : null,
    avgLoss: losses.length ? round2(avg(losses.map((t) => t.retPct))) : null,
    payoff: wins.length && losses.length && grossLoss > 0 ? round2(grossWin / grossLoss) : null,
    avgDays: list.length ? roundTo(avg(list.map((t) => t.days)), 1) : null,
    best: list.length ? round2(Math.max(...rets)) : null,
    worst: list.length ? round2(Math.min(...rets)) : null,
    compoundPct: list.length ? round2((compound - 1) * 100) : 0,
    byStance,
    byExit,
  }
}

/** 基准（上证指数）在相同区间的涨跌幅 */
export function benchmarkReturn(indexBars, startDate, endDate) {
  const list = (Array.isArray(indexBars) ? indexBars : []).filter((b) => b && b.date && Number(b.close) > 0)
  if (list.length < 2) return null
  const pick = (date, dir) => {
    if (dir < 0) {
      let hit = null
      for (const b of list) if (b.date <= date) hit = b
      return hit || list[0]
    }
    for (const b of list) if (b.date >= date) return b
    return list[list.length - 1]
  }
  const from = pick(startDate || list[0].date, -1)
  const to = pick(endDate || list[list.length - 1].date, 1)
  if (!from || !to || !(Number(from.close) > 0)) return null
  return {
    symbol: 'sh000001',
    name: '上证指数',
    fromDate: from.date,
    toDate: to.date,
    retPct: round2(((Number(to.close) - Number(from.close)) / Number(from.close)) * 100),
  }
}

/** 回测结论一句话（给界面 / 证据用） */
export function backtestVerdict(summary, benchmark) {
  if (!summary || !summary.count) return '这段时间没有触发任何买卖点信号（可能都在观望 / 等回踩没等到）。'
  const parts = [`历史回测 ${summary.count} 笔：胜率 ${summary.winRate ?? '—'}%，平均 ${fmtPct(summary.avgRet)}，盈亏比 ${summary.payoff ?? '—'}，平均持有 ${summary.avgDays} 天`]
  if (benchmark) parts.push(`同期上证指数 ${fmtPct(benchmark.retPct)}（${benchmark.fromDate} ~ ${benchmark.toDate}）`)
  return parts.join('；') + '。历史表现不代表未来。'
}
