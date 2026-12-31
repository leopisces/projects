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

/** 单笔交易费用 */
export function estimateFee({ side, price, qty, rules = FEE_RULES }) {
  const amount = round2(Number(price) * Number(qty))
  if (!(amount > 0)) return { commission: 0, stampTax: 0, transferFee: 0, total: 0 }
  const commission = round2(Math.max(amount * rules.commissionRate, rules.minCommission))
  const stampTax = side === 'sell' ? round2(amount * rules.stampTaxRate) : 0
  const transferFee = round2(amount * rules.transferFeeRate)
  return { commission, stampTax, transferFee, total: round2(commission + stampTax + transferFee) }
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
