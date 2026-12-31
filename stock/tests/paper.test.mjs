import test from 'node:test'
import assert from 'node:assert/strict'
import { FEE_RULES, estimateFee, maxQty, validateQty, simulateTrade, buildPaperBook, summarizePaper, sortPaperTrades } from '../src/lib/paper.js'

test('费用：佣金万 2.5 最低 5 元、卖出印花税 0.05%、过户费 0.001%', () => {
  // 1000 元买入：佣金走最低 5 元，过户费 0.01，印花税 0
  const buy = estimateFee({ side: 'buy', price: 10, qty: 100 })
  assert.equal(buy.commission, 5)
  assert.equal(buy.stampTax, 0)
  assert.equal(buy.transferFee, 0.01)
  assert.equal(buy.total, 5.01)

  // 10 万元卖出：佣金 25、印花税 50、过户费 1
  const sell = estimateFee({ side: 'sell', price: 100, qty: 1000 })
  assert.equal(sell.commission, 25)
  assert.equal(sell.stampTax, 50)
  assert.equal(sell.transferFee, 1)
  assert.equal(sell.total, 76)

  assert.deepEqual(estimateFee({ side: 'buy', price: 0, qty: 100 }), { commission: 0, stampTax: 0, transferFee: 0, total: 0 })
  // 自定义费率
  const custom = estimateFee({ side: 'buy', price: 10, qty: 100, rules: { ...FEE_RULES, minCommission: 0 } })
  assert.equal(custom.commission, 0.25)
})

test('maxQty：本金换算成 100 股整数倍（含费用）', () => {
  assert.equal(maxQty({ capital: 10000, price: 10 }), 900) // 9000 元 + 5.01 费用 ≤ 10000；1000 股要 10005.01 超了
  assert.equal(maxQty({ capital: 10005.1, price: 10 }), 1000) // 10000 元 + 佣金 5 + 过户费 0.1
  assert.equal(maxQty({ capital: 500, price: 10 }), 0)
  assert.equal(maxQty({ capital: 0, price: 10 }), 0)
  assert.equal(maxQty({ capital: 10000, price: 0 }), 0)
})

test('validateQty：买入必须 100 股整数倍，卖出不能超过持仓', () => {
  assert.deepEqual(validateQty({ side: 'buy', qty: 100 }), [])
  assert.match(validateQty({ side: 'buy', qty: 150 })[0], /100 股的整数倍/)
  assert.match(validateQty({ side: 'buy', qty: 0 })[0], /正整数/)
  assert.match(validateQty({ side: 'buy', qty: 100.5 })[0], /正整数/)
  assert.deepEqual(validateQty({ side: 'sell', qty: 50, held: 100 }), []) // 零股卖出允许
  assert.match(validateQty({ side: 'sell', qty: 200, held: 100 })[0], /持仓只有 100 股/)
  assert.match(validateQty({ side: 'sell', qty: 100, held: 0 })[0], /没有持仓/)
})

test('simulateTrade：三种情形盈亏（含双边费用）+ 回本价 + 盈亏比', () => {
  const r = simulateTrade({ price: 20, qty: 1000, currentPrice: 21, targetPrice: 24, stopPrice: 18 })
  assert.equal(r.amount, 20000)
  assert.equal(r.buyFee, 5.2) // 20000×0.00025=5，过户费 0.2 → 5.2
  assert.equal(r.cost, 20005.2)

  const now = r.scenarios.find((s) => s.label === '按现价卖出')
  const stop = r.scenarios.find((s) => s.label === '跌到止损价')
  const target = r.scenarios.find((s) => s.label === '涨到目标价')
  // 现价 21 卖出：净得 21000 - (5.25 + 10.5 + 0.21) = 20984.04 → 盈亏 +978.84
  assert.equal(now.price, 21)
  assert.ok(now.pnl > 900 && now.pnl < 1000, `现价盈亏 ${now.pnl}`)
  assert.ok(now.pnlPct > 4 && now.pnlPct < 5.5)
  assert.ok(stop.pnl < 0 && stop.pnlPct < -9, '止损情形应为亏 ~10%')
  assert.ok(target.pnl > 3800, '目标情形应为赚 ~19%')
  assert.ok(r.breakeven > 20 && r.breakeven < 20.03, `回本价 ${r.breakeven}`)
  // 盈亏比 = (24-20)/(20-18) = 2
  assert.equal(r.riskReward, 2)
})

test('simulateTrade：缺目标/止损时不报错，盈亏比 null', () => {
  const r = simulateTrade({ price: 20, qty: 100, currentPrice: 19 })
  assert.equal(r.scenarios.length, 1)
  assert.equal(r.riskReward, null)
  assert.ok(r.scenarios[0].pnl < 0)
  assert.equal(simulateTrade({ price: 0, qty: 100 }), null)
  assert.equal(simulateTrade({ price: 10, qty: 0 }), null)
})

test('模拟持仓：移动加权平均成本 + 卖出已实现盈亏', () => {
  const trades = [
    { id: '1', symbol: 'sh600519', name: '贵州茅台', side: 'buy', price: 100, qty: 100, fee: 5.01, date: '2026-12-01', seq: 1 },
    { id: '2', symbol: 'sh600519', name: '贵州茅台', side: 'buy', price: 110, qty: 100, fee: 5.03, date: '2026-12-02', seq: 2 },
    { id: '3', symbol: 'sh600519', name: '贵州茅台', side: 'sell', price: 120, qty: 100, fee: 6.61, date: '2026-12-03', seq: 3 },
  ]
  const book = buildPaperBook(trades)
  const p = book.positions[0]
  assert.equal(p.shares, 100)
  // 平均成本 = (10000+5.01+11000+5.03)/200 = 105.05；卖出后剩余成本 100×105.05 = 10505
  assert.ok(Math.abs(p.cost - 10505.02) < 0.05, `剩余成本 ${p.cost}`)
  assert.ok(Math.abs(p.avgCost - 105.05) < 0.01)
  // 已实现 = (120 - 105.05)×100 - 6.61 = 1488.39
  assert.ok(Math.abs(p.realized - 1488.37) < 0.05, `已实现 ${p.realized}`)
  assert.equal(book.sells.length, 1)
  assert.ok(Math.abs(book.sells[0].avgCost - 105.05) < 0.01)
})

test('模拟持仓：清仓后 shares/cost 归零，成本不再残留；乱序输入按日期+seq 排', () => {
  const trades = [
    { id: '3', symbol: 'sz000001', name: '平安银行', side: 'sell', price: 12, qty: 100, fee: 5.01, date: '2026-12-03', seq: 3 },
    { id: '1', symbol: 'sz000001', name: '平安银行', side: 'buy', price: 10, qty: 100, fee: 5.01, date: '2026-12-01', seq: 1 },
  ]
  const book = buildPaperBook(trades)
  const p = book.positions[0]
  assert.equal(p.shares, 0)
  assert.equal(p.cost, 0)
  assert.equal(p.avgCost, 0)
  assert.ok(Math.abs(p.realized - 189.98) < 0.02, `已实现 ${p.realized}`) // (12-10)×100 - 5.01(买) - 5.01(卖)
})

test('sortPaperTrades 稳定排序', () => {
  const list = [
    { id: 'b', date: '2026-12-02', seq: 1 },
    { id: 'a', date: '2026-12-01', seq: 2 },
    { id: 'c', date: '2026-12-01', seq: 1 },
  ]
  assert.deepEqual(sortPaperTrades(list).map((t) => t.id), ['c', 'a', 'b'])
})

test('summarizePaper：市值 / 浮动盈亏 / 已实现 / 权重', () => {
  const trades = [
    { id: '1', symbol: 'sh600519', name: '贵州茅台', side: 'buy', price: 100, qty: 100, fee: 5.01, date: '2026-12-01', seq: 1 },
    { id: '2', symbol: 'sz000001', name: '平安银行', side: 'buy', price: 10, qty: 1000, fee: 5.01, date: '2026-12-01', seq: 2 },
  ]
  const book = buildPaperBook(trades)
  const view = summarizePaper(book, { sh600519: { price: 110 }, sz000001: { price: 9 } })
  assert.equal(view.holdings.length, 2)
  const mt = view.holdings.find((h) => h.symbol === 'sh600519')
  assert.equal(mt.marketValue, 11000)
  assert.ok(Math.abs(mt.unrealized - 994.99) < 0.01) // 11000 - 10005.01
  assert.ok(mt.unrealizedPct > 9 && mt.unrealizedPct < 10)
  const pa = view.holdings.find((h) => h.symbol === 'sz000001')
  assert.ok(pa.unrealized < 0)
  assert.equal(view.totals.marketValue, 11000 + 9000)
  assert.ok(Math.abs(view.totals.cost - (10005.01 + 10005.01)) < 0.01)
  assert.equal(view.holdings[0].symbol, 'sh600519', '按市值降序')
  assert.ok(Math.abs(view.holdings[0].weight + view.holdings[1].weight - 100) < 0.2)
  assert.equal(view.totals.unrealizedPct == null, false)

  // 没有行情时按成本价计（浮盈 0）
  const noQuote = summarizePaper(book, {})
  assert.equal(noQuote.totals.unrealized, 0)
  assert.equal(noQuote.holdings[0].hasQuote, false)
})

test('summarizePaper 空数据不炸', () => {
  const view = summarizePaper(buildPaperBook([]), {})
  assert.deepEqual(view.holdings, [])
  assert.equal(view.totals.marketValue, 0)
  assert.equal(view.totals.totalPnl, 0)
  assert.equal(summarizePaper(null, null).holdings.length, 0)
})
