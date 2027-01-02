// 模拟买入 / 模拟持仓 / 盈亏测算（纯函数，浏览器与 node:test 共用）
//
// 费用口径（A 股常见费率，可在界面里说明，不做成暗箱）：
//   佣金 万 2.5（双向，最低 5 元）· 印花税 0.05%（仅卖出）· 过户费 0.001%（双向）
// 全部是「纸上模拟」，不接券商、不下单；目的是把「买多少 / 亏多少 / 赚多少」提前算清楚。

import { round2, round3, roundTo } from './format.js'
import { codeOf } from './codes.js'

export const FEE_RULES = {
  commissionRate: 0.00025,
  minCommission: 5,
  stampTaxRate: 0.0005,
  transferFeeRate: 0.00001,
}

// 费用门槛（2027-01-03 用户反馈：「5.74 入 5.78 出 100 股才 4 块，手续费都 10 块」）：
// 一笔交易「到目标 1 卖」扣掉往返费用后，净收益必须 ≥ 本金的 MIN_NET_PROFIT_PCT%（默认 1%），
// 否则做了也是白忙（甚至倒亏）—— 不买（planSimOrders 直接 skipped，写明毛收益 / 费用 / 净收益）；
// 已经持仓的，到目标 1 也要过同一道门槛：价格不够高就不卖，等站上「含费用的止盈价」再止盈（checkAutoSell）。
// 注：小资金最痛 —— 佣金最低 5 元/笔，买 574 元来回就要 10.3 元（占本金 1.8%）。
export const MIN_NET_PROFIT_PCT = 1

/** 单笔交易费用 */
export function estimateFee({ side, price, qty, rules = FEE_RULES }) {
  const amount = round2(Number(price) * Number(qty))
  if (!(amount > 0)) return { commission: 0, stampTax: 0, transferFee: 0, total: 0 }
  const commission = round2(Math.max(amount * rules.commissionRate, rules.minCommission))
  const stampTax = side === 'sell' ? round2(amount * rules.stampTaxRate) : 0
  const transferFee = round2(amount * rules.transferFeeRate)
  return { commission, stampTax, transferFee, total: round2(commission + stampTax + transferFee) }
}

/** 往返费用（买入费 + 卖出费，含最低佣金 5 元/笔；exitPrice 缺省按 entryPrice 估） */
export function roundTripFee({ price, qty, exitPrice = null, rules = FEE_RULES }) {
  const exit = Number(exitPrice) > 0 ? Number(exitPrice) : Number(price)
  const buy = estimateFee({ side: 'buy', price, qty, rules }).total
  const sell = estimateFee({ side: 'sell', price: exit, qty, rules }).total
  return round2(buy + sell)
}

/** 保本卖出价（含往返费用）：卖到这个价才不亏（迭代两次就收敛） */
export function breakevenPrice({ price, qty, rules = FEE_RULES }) {
  const p = Number(price)
  const q = Number(qty)
  if (!(p > 0) || !(q > 0)) return 0
  const cost = p * q + estimateFee({ side: 'buy', price: p, qty: q, rules }).total
  let exit = cost / q
  for (let i = 0; i < 3; i++) {
    const sellFee = estimateFee({ side: 'sell', price: exit, qty: q, rules }).total
    exit = (cost + sellFee) / q
  }
  return round3(exit)
}

/**
 * 账户的「最低费用负担」：佣金最低 5 元/笔 → 一买一卖光最低佣金就要 10 元，
 * 占本金的比例 = 10 / 本金（本金越小越痛：1000 元 → 1%，2 万 → 0.05%）。
 * warn = 光最低佣金就占本金 ≥ 1%（费用门槛会拦掉大部分机会，小资金很难验证策略）。
 */
export function feeBurden({ capitalTotal, rules = FEE_RULES } = {}) {
  const cap = Number(capitalTotal)
  if (!(cap > 0)) return null
  const minRoundTrip = round2(rules.minCommission * 2)
  const pct = roundTo((minRoundTrip / cap) * 100, 2)
  return {
    minRoundTrip,
    pct,
    warn: pct >= 1,
    suggestCapital: Math.ceil(minRoundTrip / 0.005), // 想让最低佣金占本金 ≤ 0.5%，本金至少要这么多（10 元 → 2000 元）
  }
}

/**
 * 一笔交易的经济性（按 entryPrice 买 qty 股、到 targetPrice 卖）：
 *   gross 毛收益 · fee 往返费用 · net 净收益（元）· netPct 净收益率% · feePct 费用占本金%
 *   minNet 要达到门槛至少要净赚多少元
 *   ok = 净收益 ≥ 本金 × minNetPct%（默认 1%）
 *   minTargetPrice = 要达到门槛，卖出价至少要多少（含费用的止盈价，向上取到分）
 */
export function tradeEconomics({ entryPrice, qty, targetPrice, rules = FEE_RULES, minNetPct = MIN_NET_PROFIT_PCT }) {
  const p = Number(entryPrice)
  const q = Number(qty)
  const t = Number(targetPrice)
  if (!(p > 0) || !(q > 0) || !(t > 0)) return null
  const amount = round2(p * q)
  const gross = round2(t * q - amount)
  const fee = roundTripFee({ price: p, qty: q, exitPrice: t, rules })
  const net = round2(gross - fee)
  const netPct = amount > 0 ? roundTo((net / amount) * 100, 2) : 0
  const feePct = amount > 0 ? roundTo((fee / amount) * 100, 2) : 0
  const minNet = round2((amount * minNetPct) / 100)
  const ok = net > 0 && net + 1e-9 >= minNet
  const minTargetPrice = Math.ceil(((amount + minNet + fee) / q) * 100) / 100
  return { amount, gross, fee, net, netPct, feePct, minNet, minNetPct, ok, minTargetPrice }
}

/** 给定本金能买多少股（100 股整数倍，含费用） */
export function maxQty({ capital, price, rules = FEE_RULES }) {
  const cap = Number(capital)
  const p = Number(price)
  if (!(cap > 0) || !(p > 0)) return 0
  let lots = Math.floor(cap / (p * 100))
  while (lots > 0) {
    const qty = lots * 100
    const fee = estimateFee({ side: 'buy', price: p, qty, rules }).total
    if (p * qty + fee <= cap + 1e-6) return qty
    lots--
  }
  return 0
}

/** 数量校验（买入 100 股整数倍；卖出不能超过持仓） */
export function validateQty({ side, qty, held = 0 }) {
  const errors = []
  const n = Number(qty)
  if (!Number.isInteger(n) || n <= 0) errors.push('数量要是正整数')
  if (side === 'buy' && Number.isInteger(n) && n > 0 && n % 100 !== 0) errors.push('买入数量要是 100 股的整数倍')
  if (side === 'sell') {
    if (held <= 0) errors.push('没有持仓，不能卖出')
    else if (n > held) errors.push(`持仓只有 ${held} 股，卖不了 ${n} 股`)
  }
  return errors
}

/**
 * 盈亏测算：按买入价 / 数量，给出「按现价卖出 / 跌到止损 / 涨到目标」三种情形的盈亏（含双边费用）
 * @returns { null | { price, qty, amount, buyFee, cost, breakeven, scenarios[], riskReward } }
 */
export function simulateTrade({ price, qty, currentPrice, targetPrice, stopPrice, rules = FEE_RULES }) {
  const p = Number(price)
  const q = Number(qty)
  if (!(p > 0) || !(q > 0)) return null
  const buyFee = estimateFee({ side: 'buy', price: p, qty: q, rules }).total
  const amount = round2(p * q)
  const cost = round2(amount + buyFee)

  const scenarios = []
  const push = (label, sellPrice) => {
    const sp = Number(sellPrice)
    if (!(sp > 0)) return
    const sellFee = estimateFee({ side: 'sell', price: sp, qty: q, rules }).total
    const net = round2(sp * q - sellFee)
    const pnl = round2(net - cost)
    scenarios.push({ label, price: round2(sp), sellFee, net, pnl, pnlPct: round2((pnl / cost) * 100) })
  }
  push('按现价卖出', currentPrice)
  push('跌到止损价', stopPrice)
  push('涨到目标价', targetPrice)

  // 回本价：卖出净得 = 成本（费用随价格变化，迭代几次即可收敛）
  let breakeven = p
  for (let i = 0; i < 8; i++) {
    const sellFee = estimateFee({ side: 'sell', price: breakeven, qty: q, rules }).total
    breakeven = (cost + sellFee) / q
  }

  const t = Number(targetPrice)
  const s = Number(stopPrice)
  const riskReward = t > 0 && s > 0 && p > s ? round2((t - p) / (p - s)) : null

  return { price: round2(p), qty: q, amount, buyFee, cost, breakeven: round2(breakeven), scenarios, riskReward }
}

// ---------- 模拟持仓台账（移动加权平均成本） ----------

function tradeOrder(t) {
  return `${t.date || ''}|${String(Number(t.seq) || 0).padStart(8, '0')}|${String(Number(t.createdAt) || 0).padStart(15, '0')}`
}

export function sortPaperTrades(trades = []) {
  return [...trades].sort((a, b) => (tradeOrder(a) < tradeOrder(b) ? -1 : tradeOrder(a) > tradeOrder(b) ? 1 : 0))
}

/** 模拟成交记录 → 持仓（按股票汇总，移动加权平均成本，卖出记已实现盈亏） */
export function buildPaperBook(trades = []) {
  const sorted = sortPaperTrades(Array.isArray(trades) ? trades : [])
  const map = new Map()
  const sells = []
  for (const t of sorted) {
    if (!t || !t.symbol || (t.side !== 'buy' && t.side !== 'sell')) continue
    const qty = Math.round(Number(t.qty) || 0)
    const price = Number(t.price) || 0
    const fee = Number(t.fee) || 0
    if (!(qty > 0) || !(price > 0)) continue
    let p = map.get(t.symbol)
    if (!p) {
      p = { symbol: t.symbol, code: codeOf(t.symbol), name: '', shares: 0, cost: 0, realized: 0, fees: 0, buys: 0, sells: 0, lastDate: '' }
      map.set(t.symbol, p)
    }
    if (t.name && t.name.trim()) p.name = t.name.trim()
    p.fees = round2(p.fees + fee)
    if (t.date && t.date > p.lastDate) p.lastDate = t.date

    if (t.side === 'buy') {
      p.shares += qty
      p.cost += price * qty + fee
      p.buys += 1
    } else {
      const avg = p.shares > 0 ? p.cost / p.shares : 0
      const realized = round2((price - avg) * qty - fee)
      p.shares -= qty
      p.cost -= avg * qty
      if (p.shares <= 0) {
        p.shares = 0
        p.cost = 0
      }
      p.realized = round2(p.realized + realized)
      p.sells += 1
      sells.push({ id: t.id, symbol: t.symbol, code: p.code, name: p.name, date: t.date, price, qty, fee, avgCost: round3(avg), realized })
    }
  }
  const positions = [...map.values()].map((p) => ({
    ...p,
    avgCost: p.shares > 0 ? round3(p.cost / p.shares) : 0,
    cost: round2(p.cost),
    realized: round2(p.realized),
    fees: round2(p.fees),
  }))
  return { positions, sells }
}

/** 持仓 + 最新价 → 市值 / 浮动盈亏 / 已实现 / 合计 */
export function summarizePaper(book, quotes = {}) {
  const positions = book?.positions || []
  const rows = positions.map((p) => {
    const q = quotes?.[p.symbol] || null
    const live = q && Number(q.price) > 0 ? Number(q.price) : null
    // 没行情就按（未取整的）成本价兜底，浮盈记 0，不留四舍五入的残差
    const price = live != null ? live : p.shares > 0 ? p.cost / p.shares : 0
    const marketValue = p.shares > 0 ? round2(price * p.shares) : 0
    const cost = p.shares > 0 ? p.cost : 0
    const unrealized = p.shares > 0 ? round2(marketValue - cost) : 0
    return {
      ...p,
      price: round3(price),
      hasQuote: live != null,
      marketValue,
      unrealized,
      unrealizedPct: cost > 0 ? round2((unrealized / cost) * 100) : 0,
      totalPnl: round2(unrealized + p.realized),
      weight: 0,
    }
  })
  const holdings = rows.filter((r) => r.shares > 0).sort((a, b) => b.marketValue - a.marketValue)
  const closed = rows.filter((r) => r.shares <= 0)
  const sum = (list, key) => round2(list.reduce((a, x) => a + (Number(x[key]) || 0), 0))
  const marketValue = sum(holdings, 'marketValue')
  const cost = sum(holdings, 'cost')
  const unrealized = sum(holdings, 'unrealized')
  for (const r of holdings) r.weight = marketValue > 0 ? roundTo((r.marketValue / marketValue) * 100, 1) : 0
  const realized = sum(rows, 'realized')
  const fees = sum(rows, 'fees')
  return {
    rows,
    holdings,
    closed: closed.sort((a, b) => b.realized - a.realized),
    totals: {
      count: holdings.length,
      marketValue,
      cost,
      unrealized,
      unrealizedPct: cost > 0 ? round2((unrealized / cost) * 100) : 0,
      realized,
      fees,
      totalPnl: round2(unrealized + realized),
    },
  }
}
