// 费用门槛（2027-01-03 用户反馈：「5.74 入 5.78 出 100 股才赚 4 块，手续费都 10 块了」）
//
// 规则：一笔交易「到目标 1 卖」扣掉往返费用（佣金最低 5 元/笔 × 2 + 印花税 0.05% + 过户费 0.001%）后，
//   净收益必须 ≥ 本金的 MIN_NET_PROFIT_PCT%（默认 1%）：
//   - 入场前：不达标 → planSimOrders 直接 skipped（原因写明毛收益 / 往返费用 / 净收益 / 门槛价）；
//   - 已持仓：到目标 1 也要过同一道门槛，不够就等到价格站上含费用的止盈价再卖（checkAutoSell）；
//   - 止损照旧（风控优先，不看费用）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateFee, roundTripFee, breakevenPrice, tradeEconomics, feeBurden, MIN_NET_PROFIT_PCT, FEE_RULES } from '../src/lib/paper.js'
import { planSimOrders, checkAutoSell } from '../src/lib/sim.js'

function row(over = {}) {
  // 复刻用户那笔：分众传媒 现价 5.53，等突破挂 5.74（压力位），止损 5.1，目标 5.78 / 6.6
  const plan = {
    stance: 'breakout_watch',
    label: '等突破',
    buyZone: null,
    triggerPrice: 5.74,
    stopLoss: 5.1,
    targets: [5.78, 6.6],
    ...(over.plan || {}),
  }
  return {
    symbol: over.symbol || 'sz002027',
    code: '002027',
    name: over.name || '分众传媒',
    industry: over.industry || '广告营销',
    price: over.price ?? 5.53,
    score: { total: over.score ?? 75 },
    tech: { ok: true, plan, levels: { resistance: [5.74] } },
  }
}

test('费用口径：5.74 × 100 股，买入 5.01 元、卖出 5.30 元，往返 10.31 元；保本价 5.843', () => {
  const buy = estimateFee({ side: 'buy', price: 5.74, qty: 100 })
  assert.equal(buy.commission, 5, '佣金最低 5 元')
  assert.equal(buy.total, 5.01, '5 + 过户费 0.01')
  const sell = estimateFee({ side: 'sell', price: 5.78, qty: 100 })
  assert.equal(sell.commission, 5)
  assert.equal(sell.stampTax, 0.29, '印花税 0.05%')
  assert.equal(sell.total, 5.3)
  assert.equal(roundTripFee({ price: 5.74, qty: 100, exitPrice: 5.78 }), 10.31)
  assert.equal(breakevenPrice({ price: 5.74, qty: 100 }), 5.843, '含往返费用：卖到 5.843 才刚好不亏')
})

test('tradeEconomics：5.74 → 5.78 是倒亏（毛 4 元 − 费用 10.31 = 净 −6.31 元），门槛价 5.91', () => {
  const e = tradeEconomics({ entryPrice: 5.74, qty: 100, targetPrice: 5.78 })
  assert.equal(e.amount, 574)
  assert.equal(e.gross, 4)
  assert.equal(e.fee, 10.31)
  assert.equal(e.net, -6.31)
  assert.equal(e.netPct, -1.1)
  assert.equal(e.feePct, 1.8, '小资金最痛：往返费用占本金 1.8%')
  assert.equal(e.ok, false, '净亏 → 不做')
  assert.equal(e.minTargetPrice, 5.91, '要过 1% 门槛，目标价至少 5.91（+2.96%）')

  // 5.95：毛 21 元 − 费用 10.32 = 净 10.68 元（1.86% ≥ 1%）→ 可以做
  const good = tradeEconomics({ entryPrice: 5.74, qty: 100, targetPrice: 5.95 })
  assert.equal(good.gross, 21)
  assert.equal(good.net, 10.68)
  assert.equal(good.ok, true)

  // 别的价位：不是「只卡 5.78 这一只」，而是统一按本金 1% 门槛
  assert.equal(MIN_NET_PROFIT_PCT, 1)
  // 大资金不受影响：10 万仓位 +1.2% 目标 → 净 1187 元（1.19%）→ 通过
  const big = tradeEconomics({ entryPrice: 100, qty: 1000, targetPrice: 101.2 })
  assert.equal(big.feePct < 0.2, true, '大资金费用占比很低')
  assert.equal(big.ok, true)
  // 没有目标价 / 数量无效 → null（不参与判定）
  assert.equal(tradeEconomics({ entryPrice: 5.74, qty: 100, targetPrice: 0 }), null)
})

test('planSimOrders：5.74 入 5.78 出（用户那笔）→ 费用门槛没过，直接不做，原因写清账', () => {
  const res = planSimOrders([row()], { capitalTotal: 1000, maxPositions: 10 })
  assert.equal(res.allocated, 0, '一分钱都不投')
  assert.equal(res.orders.length, 1)
  const o = res.orders[0]
  assert.equal(o.status, 'skipped')
  assert.equal(o.orderType, 'none')
  assert.equal(o.qty, 0)
  assert.ok(o.triggerPrice == null)
  assert.match(o.reason, /费用门槛没过/)
  assert.match(o.reason, /目标1 5\.78 只涨 0\.7%/)
  assert.match(o.reason, /毛收益 4 元/)
  assert.match(o.reason, /往返费用 10\.31 元/)
  assert.match(o.reason, /净 -6\.31 元/)
  assert.match(o.reason, /目标价 ≥ 5\.91/)
})

test('planSimOrders：目标 1 够远（5.95，净赚 1.86%）→ 正常挂单；1000 元买 100 股', () => {
  const res = planSimOrders([row({ plan: { targets: [5.95, 6.6] } })], { capitalTotal: 1000, maxPositions: 10 })
  assert.equal(res.allocated, 579.01, '5.74 × 100 + 买入费 5.01')
  const o = res.orders[0]
  assert.equal(o.status, 'pending')
  assert.equal(o.qty, 100)
  assert.equal(o.triggerPrice, 5.74)
})

test('planSimOrders：没有目标位（近期无压力位）→ 按 +8% 估，正常通过费用门槛', () => {
  const res = planSimOrders([row({ plan: { targets: [] } })], { capitalTotal: 1000, maxPositions: 10 })
  assert.equal(res.orders[0].status, 'pending', '没目标位不算「不划算」，按 +8% 估一个目标')
})

test('checkAutoSell：旧委托目标 1 = 5.78（费用门槛拦不住以前的单）→ 5.78 不卖；5.91 才止盈', () => {
  const order = {
    id: 'o1',
    symbol: 'sz002027',
    name: '分众传媒',
    orderType: 'stop',
    status: 'filled',
    qty: 100,
    triggerPrice: 5.74,
    filledPrice: 5.74,
    stopLoss: 5.1,
    targets: [5.78, 6.6],
  }
  const holdings = [{ symbol: 'sz002027', name: '分众传媒', shares: 100, avgCost: 5.7901 }]

  // 到目标 1 但扣费后倒亏 → 不卖
  let sells = checkAutoSell({ holdings, quotes: { sz002027: { price: 5.78 } }, orders: [order] })
  assert.equal(sells.length, 0, '5.78 卖出是净亏 6.31 元 → 不卖')

  // 价格站上含费用的门槛价（5.91）→ 正常止盈（不足 200 股全卖）
  sells = checkAutoSell({ holdings, quotes: { sz002027: { price: 5.91 } }, orders: [order] })
  assert.equal(sells.length, 1)
  assert.equal(sells[0].kind, 'target1')
  assert.equal(sells[0].shares, 100)
  assert.match(sells[0].reason, /不足 200 股，全部止盈/)
})

test('checkAutoSell：止损照旧（风控优先，不看费用门槛）', () => {
  const order = {
    id: 'o1', symbol: 'sz002027', name: '分众传媒', orderType: 'stop', status: 'filled', qty: 100,
    triggerPrice: 5.74, filledPrice: 5.74, stopLoss: 5.1, targets: [5.78, 6.6],
  }
  const holdings = [{ symbol: 'sz002027', name: '分众传媒', shares: 100, avgCost: 5.7901 }]
  const sells = checkAutoSell({ holdings, quotes: { sz002027: { price: 5.05 } }, orders: [order] })
  assert.equal(sells.length, 1)
  assert.equal(sells[0].kind, 'stop')
  assert.equal(sells[0].shares, 100)
})

test('FEE_RULES 口径没被改：佣金万 2.5（最低 5 元）· 印花税 0.05% 仅卖出 · 过户费 0.001%', () => {
  assert.deepEqual(FEE_RULES, { commissionRate: 0.00025, minCommission: 5, stampTaxRate: 0.0005, transferFeeRate: 0.00001 })
  // 大额（100 万）走费率而非最低佣金
  assert.equal(estimateFee({ side: 'buy', price: 100, qty: 10000 }).commission, 250)
})

test('feeBurden：1000 元本金光最低佣金就占 1% → 提示本金偏小（建议 ≥ 2000 元）；10 万不提示', () => {
  const small = feeBurden({ capitalTotal: 1000 })
  assert.equal(small.minRoundTrip, 10, '佣金最低 5 元/笔 × 2')
  assert.equal(small.pct, 1)
  assert.equal(small.warn, true)
  assert.equal(small.suggestCapital, 2000, '最低佣金占本金 ≤ 0.5% 需要 2000 元')
  const big = feeBurden({ capitalTotal: 100000 })
  assert.equal(big.pct, 0.01)
  assert.equal(big.warn, false)
  assert.equal(feeBurden({ capitalTotal: 0 }), null)
})
