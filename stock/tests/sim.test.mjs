import test from 'node:test'
import assert from 'node:assert/strict'
import {
  planSimOrders,
  matchSimOrders,
  checkAutoSell,
  summarizeSimByStrategy,
  simStrategyAdvice,
  orderDistance,
  simAllocated,
  summarizeSim,
  todaySkippedOrders,
  simFillToTrade,
  simSellToTrade,
  buildCashLedger,
  makeSnapshot,
  mergeSnapshots,
  dayPnl,
  SIM_DEFAULTS,
} from '../src/lib/sim.js'
import { buildPaperBook, summarizePaper } from '../src/lib/paper.js'
import { todayStr } from '../src/lib/format.js'

function row(over = {}) {
  const plan = {
    stance: 'buy_now',
    label: '回踩到位 · 可分批',
    buyZone: [9.8, 10.15],
    trigger: '可分批',
    stopLoss: 9.2,
    targets: [11, 11.8],
    sellRules: ['到 11.00 减半止盈', '跌破 9.20 止损'],
    ...(over.plan || {}),
  }
  return {
    symbol: over.symbol || 'sh600000',
    code: '600000',
    name: over.name || '案例银行',
    industry: over.industry || '银行',
    price: over.price ?? 10,
    score: { total: over.score ?? 80 },
    tech: over.tech === null ? null : { ok: true, plan, levels: { resistance: [11, 11.8] } },
  }
}

test('默认口径：总资金 100 万、最多 10 只、留 5% 现金、单只上限 20%', () => {
  assert.equal(SIM_DEFAULTS.capitalTotal, 1000000)
  assert.equal(SIM_DEFAULTS.maxPositions, 10)
  assert.equal(SIM_DEFAULTS.cashReservePct, 5)
  assert.equal(SIM_DEFAULTS.maxWeightPct, 20)
})

test('planSimOrders：资金自适应（1 手铺底 → 余钱按 评分×波动率倒数 加权加仓，单只 20% / 单笔风险 2% 上限）+ stance 定委托类型', () => {
  const rows = [
    row({ symbol: 'sh600000', name: '回踩到位股', price: 10, score: 80, industry: '银行' }),
    row({ symbol: 'sh600001', name: '等回踩股', price: 12, score: 60, industry: '白酒', plan: { stance: 'wait_pullback', label: '等回踩', buyZone: [10.5, 11.0], targets: [14, 15] } }),
    row({ symbol: 'sh600002', name: '等突破股', price: 9.5, score: 20, industry: '电力', plan: { stance: 'breakout_watch', label: '等突破', buyZone: null, targets: [10.4, 11] } }),
    row({ symbol: 'sh600003', name: '观望股', price: 8, score: 90, plan: { stance: 'avoid', label: '观望（趋势走坏）' } }),
    row({ symbol: 'sh600004', name: '无数据', price: 20, score: 70, tech: null }),
  ]
  const { orders, capitalTotal, investable, allocated, smallCapital } = planSimOrders(rows, { now: 1000 })
  assert.equal(orders.length, 5)
  assert.equal(capitalTotal, 1000000)
  assert.equal(investable, 950000, '可投 = 100 万 × 95%')
  assert.equal(smallCapital, false)

  const mkt = orders[0]
  assert.equal(mkt.orderType, 'market')
  assert.equal(mkt.status, 'pending')
  assert.equal(mkt.triggerPrice, 10)
  assert.equal(mkt.qty % 100, 0)
  assert.ok(mkt.budget <= 200000, '单只不超过 20% 上限')
  assert.ok(mkt.qty >= 19900 && mkt.qty <= 20000, '评分最高 → 加仓到接近 20 万上限')
  assert.ok(mkt.weightPct <= 20)
  assert.equal(mkt.stopLoss, 9.2)
  assert.deepEqual(mkt.targets, [11, 11.8])
  assert.match(mkt.reason, /1 手铺底.*按现价模拟买入/)

  const lim = orders[1]
  assert.equal(lim.orderType, 'limit')
  assert.equal(lim.triggerPrice, 11)
  assert.equal(lim.qty, 11100, '止损距离 16.4% → 单笔风险 ≤ 2% 总资金（2 万）封顶：11100 × (11−9.2) ≤ 20000')
  assert.equal(lim.budget, 122136.47)
  assert.match(lim.reason, /挂限价 11/)

  const stop = orders[2]
  assert.equal(stop.orderType, 'stop')
  assert.equal(stop.triggerPrice, 10.4)
  assert.equal(stop.qty, 10200)
  assert.equal(stop.budget, 106112.32)
  assert.match(stop.reason, /等突破/)

  assert.equal(orders[3].status, 'skipped')
  assert.match(orders[3].reason, /观望/)
  assert.equal(orders[4].status, 'skipped')
  assert.match(orders[4].reason, /数据不足/)

  assert.equal(allocated, 427305.28, '1 手铺底 + 余钱按 评分×波动率倒数 加仓（受单只 20% / 单笔风险 2% 约束）')
  assert.equal(simAllocated(orders), 427305.28)
})

test('planSimOrders：不固定只数 / 不硬摊——小资金按推荐优先级买到买得起为止', () => {
  // 1000 元：5% 缓冲后 950 买不起最便宜的一手（桂冠 9.75 → 980.01）→ 让出缓冲，1000 元刚好买 1 手
  const cheap = [
    row({ symbol: 'sh603444', name: '吉比特', price: 338.42, score: 81.2 }),
    row({ symbol: 'sh600900', name: '桂冠电力', price: 9.75, score: 74.2 }),
  ]
  const r1 = planSimOrders(cheap, { capitalTotal: 1000 })
  const on1 = r1.orders.filter((o) => o.status === 'pending')
  assert.equal(on1.length, 1, '1000 元只买得起 1 只')
  assert.equal(on1[0].name, '桂冠电力')
  assert.equal(on1[0].qty, 100)
  assert.equal(on1[0].budget, 980.01)
  assert.equal(r1.smallCapital, true, '小资金让出了 5% 现金缓冲')
  assert.equal(r1.orders.find((o) => o.name === '吉比特').status, 'skipped')
  assert.match(r1.orders.find((o) => o.name === '吉比特').reason, /买不起/)

  // 2 万：逐只 1 手，能买 2 只（美的 9444 + 桂冠 980），不硬摊
  const r2 = planSimOrders([
    row({ symbol: 'sh600900', name: '贵', price: 94.39, score: 77.7, industry: '家电', plan: { stopLoss: 86.84, targets: [99, 105] } }),
    row({ symbol: 'sh600901', name: '中', price: 47.13, score: 77.5, industry: '白酒', plan: { stopLoss: 43.25, targets: [49, 52] } }),
    row({ symbol: 'sh600902', name: '便宜', price: 9.75, score: 74.2, industry: '电力', plan: { stopLoss: 8.97, targets: [10.2, 10.9] } }),
  ], { capitalTotal: 20000 })
  const on2 = r2.orders.filter((o) => o.status === 'pending')
  assert.deepEqual(on2.map((o) => [o.name, o.qty]), [['贵', 100], ['中', 100], ['便宜', 200]], '2 万 → 3 只（各 1 手铺底，余钱给便宜的多加 1 手）')
  assert.equal(on2[2].budget <= 4000, true, '单只 20% 上限（2 万 × 20% = 4000）')
  assert.equal(r2.allocated, 9444.09 + 4718.05 + 1960.02)

  // 100 元：任何 1 手都买不起 → 明确说出最便宜的一手多少钱、总资金调到多少
  const r3 = planSimOrders(cheap, { capitalTotal: 100 })
  assert.equal(r3.orders.every((o) => o.status === 'skipped'), true)
  assert.match(r3.orders[0].reason, /买不起任何 1 手/)
  assert.match(r3.orders[0].reason, /桂冠电力 约 980.01 元/)
  assert.match(r3.orders[0].reason, /≥ 981 元/)
  assert.equal(r3.allocated, 0)
})

test('仓位管理：同行业最多 2 只（蛋不能放一个篮子），超出的候选直接不买并说明', () => {
  const bank = (i, price, score) => row({ symbol: `sh60000${i}`, name: `银行${i}`, price, score, industry: '银行' })
  const rows = [
    bank(1, 10, 80),
    bank(2, 10.2, 78),
    bank(3, 10.4, 76),
    bank(4, 10.6, 74),
    row({ symbol: 'sh600011', name: '电力1', price: 10, score: 70, industry: '电力' }),
  ]
  const { orders } = planSimOrders(rows, { capitalTotal: 100000, accountTotal: 100000, maxPerIndustry: 2 })
  const pending = orders.filter((o) => o.status === 'pending')
  assert.deepEqual(pending.map((o) => o.name).sort(), ['电力1', '银行1', '银行2'].sort(), '银行最多 2 只 + 别的行业 1 只')
  const blocked = orders.filter((o) => o.name === '银行3' || o.name === '银行4').map((o) => o.reason)
  assert.equal(blocked.length, 2)
  assert.match(blocked[0], /同行业名额已满/)
  // 已持仓同类行业 2 只 → 该行业再便宜也不买
  const r2 = planSimOrders(rows, { capitalTotal: 100000, accountTotal: 100000, maxPerIndustry: 2, heldIndustries: { 银行: 2 } })
  assert.equal(r2.orders.some((o) => o.status === 'pending' && o.industry === '银行'), false, '已持有 2 只银行的行业不再买')
  assert.equal(r2.orders.some((o) => o.status === 'pending' && o.name === '电力1'), true, '买别的行业')
})

test('仓位管理：单笔最大亏损 ≤ 2% 总资金（Van Tharp percent risk model）封顶股数', () => {
  // 10 元 → 止损 6 元（每股风险 4 元）：100 万总资金单笔风险额度 2 万 → 最多 5000 股（而不是 20 万上限的 19900 股）
  const risky = row({ symbol: 'sh600000', name: '高波动股', price: 10, score: 80, plan: { stopLoss: 6, targets: [13, 15] } })
  const { orders } = planSimOrders([risky], { capitalTotal: 1000000, accountTotal: 1000000 })
  const o = orders[0]
  assert.equal(o.status, 'pending')
  assert.equal(o.qty, 5000, '5000 × (10−6) = 20000 = 2% × 100 万')
  assert.ok(o.budget < 60000, `单笔风险约束后只花 ${o.budget} 元，而不是 20 万上限`)
  // 止损近（每股风险 0.5 元）→ 风险不约束，20% 单只上限约束
  const steady = row({ symbol: 'sh600000', name: '低波动股', price: 10, score: 80, plan: { stopLoss: 9.5, targets: [11, 12] } })
  const o2 = planSimOrders([steady], { capitalTotal: 1000000, accountTotal: 1000000 }).orders[0]
  assert.ok(o2.qty > 10000, `低波动股仓位大得多：${o2.qty} 股`)
  assert.ok(o2.budget <= 200000, '单只 ≤ 20% 总资金')
})

test('仓位管理：加仓按 评分×波动率倒数（风险平价）+ 单只上限按账户总资金', () => {
  // 同分两只：A 止损距离 4%（低波动）B 止损距离 20%（高波动）→ A 配得多
  const rows = [
    row({ symbol: 'sh600000', name: '低波', price: 10, score: 60, industry: '银行', plan: { stopLoss: 9.6, targets: [11, 12] } }),
    row({ symbol: 'sh600001', name: '高波', price: 10, score: 60, industry: '电力', plan: { stopLoss: 8, targets: [12, 14] } }),
  ]
  const { orders } = planSimOrders(rows, { capitalTotal: 1000000, accountTotal: 1000000 })
  const low = orders.find((o) => o.name === '低波')
  const high = orders.find((o) => o.name === '高波')
  assert.ok(low.qty > high.qty, `低波动配得多：${low.qty} > ${high.qty}`)
  assert.equal(high.qty, 10000, '高波动股受单笔风险 2% 封顶：10000 × (10−8) = 20000')

  // 已持仓 98 万、本轮只有 3 万可用：单只上限按总资金 100 万算 = 20 万（不是 3 万 × 20% = 6000）
  const r2 = planSimOrders([row({ symbol: 'sh600002', name: '新票', price: 10, score: 80, industry: '医药', plan: { stopLoss: 9.2, targets: [11, 12] } })], {
    capitalTotal: 30000,
    accountTotal: 1000000,
  })
  const o = r2.orders[0]
  assert.equal(o.status, 'pending')
  assert.ok(o.budget > 6000, `单只上限按总资金（20 万），不按本轮 3 万：花 ${o.budget} 元`)
  assert.ok(o.budget <= 30000, '但只能花本轮可用资金')
})

test('planSimOrders：分到 1 手钱够就买 1 手；maxPositions 是上限不是目标；空输入', () => {
  // 10 万只有 1 只 900 元的股票：铺底预算 95000 ≥ 1 手 90023.4 → 直接买 1 手（不再因为「分配额 < 1 手」被跳过）
  const rows = [row({ symbol: 'sh600519', name: '贵股', price: 900, score: 1 })]
  const { orders } = planSimOrders(rows, { capitalTotal: 100000 })
  assert.equal(orders[0].status, 'pending')
  assert.equal(orders[0].qty, 100)
  assert.equal(orders[0].budget, 90023.4)

  // maxPositions = 3 是「最多」，只给 3 只建仓（整个候选池都进计划，没排上的带原因）
  const many = Array.from({ length: 5 }, (_, i) => row({ symbol: `sh60000${i}`, name: `票${i}`, industry: `行业${i}` }))
  const r2 = planSimOrders(many, { maxPositions: 3 })
  assert.equal(r2.orders.length, 5, '候选池整份进计划（没排上也带原因）')
  assert.equal(r2.orders.filter((o) => o.status === 'pending').length, 3, '最多 3 只')
  assert.equal(r2.orders.filter((o) => o.status === 'pending').every((o) => o.qty >= 100), true)
  assert.deepEqual(planSimOrders([]).orders, [])
  assert.equal(planSimOrders(null).allocated, 0)
})

test('matchSimOrders：限价单要跌到挂单价才成交；突破单要涨到触发价；市价单直接成交', () => {
  const { orders } = planSimOrders(
    [
      row({ symbol: 'sh600000', price: 10, score: 80, industry: '银行' }),
      row({ symbol: 'sh600001', price: 12, score: 60, industry: '白酒', plan: { stance: 'wait_pullback', buyZone: [10.5, 11], targets: [14, 15] } }),
      row({ symbol: 'sh600002', price: 9.5, score: 40, industry: '电力', plan: { stance: 'breakout_watch', buyZone: null, targets: [10.4, 11] } }),
    ],
    { now: 1000 }
  )
  const r1 = matchSimOrders(orders, { sh600000: { price: 10.5 }, sh600001: { price: 12 }, sh600002: { price: 9.5 } })
  assert.deepEqual(r1.triggered.map((t) => t.order.symbol), ['sh600000'], '只有市价单成交')
  assert.equal(r1.triggered[0].fillPrice, 10, '市价单按委托价（下单时的现价）成交')
  assert.equal(r1.pending.length, 2)

  const r2 = matchSimOrders(orders, { sh600000: { price: 10.5 }, sh600001: { price: 10.9 }, sh600002: { price: 10.6 } })
  assert.equal(r2.triggered.length, 3)
  assert.equal(r2.triggered.find((t) => t.order.symbol === 'sh600001').fillPrice, 10.9, '限价单取更优价')
  assert.equal(r2.triggered.find((t) => t.order.symbol === 'sh600002').fillPrice, 10.6, '突破单按触发的现价')

  const r3 = matchSimOrders(orders, {})
  assert.equal(r3.triggered.length, 0)
  assert.equal(r3.pending.length, 3)
  assert.equal(matchSimOrders([{ ...orders[0], status: 'filled' }], { sh600000: { price: 10 } }).triggered.length, 0)
})

test('orderDistance：挂单离触发还差多少 %', () => {
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, 12), 8.33)
  assert.equal(orderDistance({ orderType: 'stop', triggerPrice: 10.4 }, 10), 4)
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, 11), 0)
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, null), null)
})

test('checkAutoSell：止损清仓 / 到目标 1 减半 / 到目标 2 清仓 / 已减半过不再卖', () => {
  const orders = [{ id: 'o1', symbol: 'sh600000', name: '甲', status: 'filled', orderType: 'market', stopLoss: 9, targets: [11, 12] }]
  const holdings = [{ symbol: 'sh600000', name: '甲', shares: 1000 }]
  const sellAt = (price, extra = {}) => checkAutoSell({ holdings: [{ ...holdings[0], ...extra }], quotes: { sh600000: { price } }, orders: [{ ...orders[0], ...extra.order }] })

  assert.deepEqual(sellAt(10), [], '正常波动不卖')
  const stop = sellAt(8.5)
  assert.equal(stop.length, 1)
  assert.equal(stop[0].kind, 'stop')
  assert.equal(stop[0].shares, 1000, '止损清仓')
  assert.match(stop[0].reason, /触发止损/)

  const t1 = sellAt(11.5)
  assert.equal(t1.length, 1)
  assert.equal(t1[0].kind, 'target1')
  assert.equal(t1[0].shares, 500, '到目标 1 卖一半（100 股整数倍）')
  assert.match(t1[0].reason, /减半止盈/)

  const t2 = sellAt(12.5)
  assert.equal(t2[0].kind, 'target2')
  assert.equal(t2[0].shares, 1000, '到目标 2 清仓')

  assert.deepEqual(sellAt(11.5, { order: { target1Done: true } }), [], '已经减半过就不再重复卖')

  const small = checkAutoSell({ holdings: [{ symbol: 'sh600000', name: '甲', shares: 100 }], quotes: { sh600000: { price: 11.5 } }, orders })
  assert.equal(small[0].shares, 100, '不足 200 股 → 全部止盈')
  assert.match(small[0].reason, /不足 200 股/)

  // 没有对应买单 / 没有行情 → 不卖
  assert.deepEqual(checkAutoSell({ holdings, quotes: { sh600000: { price: 8 } }, orders: [] }), [])
  assert.deepEqual(checkAutoSell({ holdings, quotes: {}, orders }), [])
  assert.deepEqual(checkAutoSell({}), [])
})

test('simFillToTrade / simSellToTrade：费用口径（买：佣金最低 5 + 过户费；卖：再加印花税）', () => {
  const { orders } = planSimOrders([row({ symbol: 'sh600000', price: 10, score: 80 })], { capitalTotal: 100000, maxPositions: 1 })
  // 1 手铺底 100 股 + 余钱加仓 1800 股 = 1900 股 @10（预算贴到 20% 上限，实际花 19010.19）
  const o = orders[0]
  assert.equal(o.budget, 19010.19)
  assert.equal(o.qty, 1900)
  const buy = simFillToTrade(o, 10, { now: 2000 })
  assert.equal(buy.side, 'buy')
  assert.equal(buy.price, 10)
  assert.equal(buy.fee, 5.19) // 佣金 19000×0.00025=4.75 → 最低 5；过户费 0.19
  assert.match(buy.note, /模拟组合/)

  const sell = simSellToTrade({ symbol: 'sh600000', code: '600000', name: '甲', shares: 4500, price: 11, reason: '到第一目标：减半止盈' }, { now: 3000, seq: 2 })
  assert.equal(sell.side, 'sell')
  assert.equal(sell.qty, 4500)
  assert.equal(sell.fee, 37.63) // 佣金 49500×0.00025=12.38 + 印花税 24.75 + 过户费 0.5
  assert.match(sell.note, /减半止盈/)
})

test('summarizeSim / buildCashLedger：100 万账户的资金流水 + 总资产口径', () => {
  const { orders } = planSimOrders([row({ symbol: 'sh600000', price: 10, score: 80 })], { capitalTotal: 1000000, maxPositions: 1 })
  const o = orders[0]
  assert.ok(o.budget <= 200000 && o.budget === 199056.49, '单只不超过 20 万上限（实花 199056.49）')
  const buy = simFillToTrade(o, 10, { now: 2000 })
  assert.equal(buy.qty, 19900)
  const filled = [{ ...o, status: 'filled', filledPrice: 10, filledAt: 2000, tradeId: buy.id }]

  const quotes = { sh600000: { price: 11 } }
  const view = summarizePaper(buildPaperBook([buy]), quotes)
  const s = summarizeSim({ capitalTotal: 1000000, orders: filled, trades: [buy], view })

  const buyCost = 19900 * 10 + buy.fee // 199000 + 51.74
  assert.equal(buy.fee, 51.74)
  assert.equal(s.capitalTotal, 1000000)
  assert.equal(s.allocated, 199056.49)
  assert.equal(s.cash, Math.round((1000000 - buyCost) * 100) / 100)
  assert.equal(s.marketValue, 218900, '19900 股 × 11')
  assert.equal(s.unrealized, 19848.26) // 218900 - 199051.74（19900 股 × 10 + 费用 51.74）
  assert.equal(s.totalAssets, 218900 + s.cash)
  assert.equal(s.totalPnl, 19848.26) // 218900 + 800948.26 - 1000000
  assert.ok(s.pendingCount === 0 && s.positionCount === 1)

  const ledger = buildCashLedger({ capitalTotal: 1000000, trades: [buy] })
  assert.equal(ledger.length, 2)
  assert.equal(ledger[0].type, 'buy')
  assert.equal(ledger[0].amount, 199000)
  assert.equal(ledger[0].fee, 51.74)
  assert.equal(ledger[0].change, -199051.74)
  assert.equal(ledger[1].type, 'in')
  assert.equal(ledger[1].change, 1000000)
  assert.equal(ledger[1].balance, 1000000)
  const asc = [...ledger].reverse()
  assert.equal(asc[asc.length - 1].balance, s.cash, '最后一笔余额 = 当前可用资金')
})

test('buildCashLedger：卖出回款 / 无成交 / 兼容旧参数名 budgetTotal', () => {
  const trades = [
    { id: 'b1', symbol: 'sh600000', name: '甲', side: 'buy', price: 10, qty: 1000, fee: 5.1, date: '2026-12-01', createdAt: 100, seq: 1 },
    { id: 's1', symbol: 'sh600000', name: '甲', side: 'sell', price: 11, qty: 500, fee: 6.05, date: '2026-12-02', createdAt: 200, seq: 2 },
  ]
  const ledger = buildCashLedger({ capitalTotal: 10000, trades })
  assert.equal(ledger.length, 3)
  const sell = ledger[0]
  assert.equal(sell.type, 'sell')
  assert.equal(sell.amount, 5500)
  assert.equal(sell.change, 5493.95)
  assert.equal(sell.balance, 5488.85)
  assert.deepEqual(buildCashLedger({ capitalTotal: 0, trades: [] }), [])
  // 旧参数名仍可用
  assert.equal(buildCashLedger({ budgetTotal: 5000, trades: [] })[0].balance, 5000)
})

test('资产快照：mergeSnapshots 按天去重（保留当天最后一条）+ dayPnl 算当日盈亏', () => {
  const snap1 = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1000000, cash: 1000000, marketValue: 0, totalPnl: 0, returnPct: 0 }, { now: new Date(2026, 11, 30, 15).getTime() })
  const snap2 = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1005000, cash: 0, marketValue: 1005000, totalPnl: 5000, returnPct: 0.5 }, { now: new Date(2026, 11, 31, 10).getTime() })
  const snap2b = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1008000, cash: 0, marketValue: 1008000, totalPnl: 8000, returnPct: 0.8 }, { now: new Date(2026, 11, 31, 14).getTime() })

  const merged = mergeSnapshots([snap1, snap2], snap2b)
  assert.equal(merged.length, 2, '同一天只留一条')
  assert.equal(merged[1].totalAssets, 1008000)
  assert.equal(merged[0].date, '2026-12-30')
  assert.equal(merged[1].date, '2026-12-31')
  assert.equal(merged[1].capitalTotal, 1000000)

  const dp = dayPnl(merged)
  assert.equal(dp.pnl, 8000)
  assert.equal(dp.pct, 0.8)
  assert.equal(dp.prevDate, '2026-12-30')
  assert.equal(dayPnl([snap1]), null)
  assert.equal(dayPnl([]), null)
  assert.equal(makeSnapshot({}).totalAssets, 0)
})


test('策略验证归因：按买入时机 / 策略版本统计模拟盈亏与胜率', () => {
  // 3 只买单：甲（buy_now, v1）涨了还拿着；乙（wait_pullback, v1）已止损清仓；丙（buy_now, v2）已止盈清仓
  const orders = [
    { id: 'o1', symbol: 'sh600000', name: '甲', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 },
    { id: 'o2', symbol: 'sh600001', name: '乙', status: 'filled', orderType: 'limit', stance: 'wait_pullback', stanceLabel: '等回踩', strategyVersion: 1 },
    { id: 'o3', symbol: 'sh600002', name: '丙', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 2 },
    { id: 'o4', symbol: 'sh600003', name: '丁', status: 'pending', orderType: 'limit', stance: 'wait_pullback', strategyVersion: 1 },
    { id: 'o5', symbol: 'sh600004', name: '戊', status: 'skipped', orderType: 'none', stance: 'avoid', strategyVersion: 1 },
  ]
  const view = {
    rows: [
      { symbol: 'sh600000', shares: 1000, realized: 0, unrealized: 500 }, // 还拿着，浮盈 500
      { symbol: 'sh600001', shares: 0, realized: -300, unrealized: 0 }, // 止损清仓，亏 300
      { symbol: 'sh600002', shares: 0, realized: 800, unrealized: 0 }, // 止盈清仓，赚 800
    ],
  }
  const v = summarizeSimByStrategy({ orders, view })
  assert.equal(v.filledCount, 3, '只统计已成交的买单（pending / skipped 不算）')

  const buyNow = v.byStance.find((g) => g.key === 'buy_now')
  assert.equal(buyNow.count, 2)
  assert.equal(buyNow.realized, 800)
  assert.equal(buyNow.unrealized, 500)
  assert.equal(buyNow.totalPnl, 1300)
  assert.equal(buyNow.closed, 1)
  assert.equal(buyNow.wins, 1)
  assert.equal(buyNow.winRate, 100)

  const wait = v.byStance.find((g) => g.key === 'wait_pullback')
  assert.equal(wait.count, 1)
  assert.equal(wait.realized, -300)
  assert.equal(wait.totalPnl, -300)
  assert.equal(wait.closed, 1)
  assert.equal(wait.losses, 1)
  assert.equal(wait.winRate, 0)
  assert.equal(v.byStance[0].key, 'buy_now', '按合计盈亏降序')

  const v1 = v.byVersion.find((g) => g.key === '1')
  const v2 = v.byVersion.find((g) => g.key === '2')
  assert.equal(v1.count, 2)
  assert.equal(v1.totalPnl, 200) // 500 - 300
  assert.equal(v1.closed, 1)
  assert.equal(v2.totalPnl, 800)
  assert.equal(v.byVersion[0].key, '2', 'v2 目前更好 → 排前面')

  // 空数据不炸
  const empty = summarizeSimByStrategy({ orders: [], view: { rows: [] } })
  assert.deepEqual(empty.byStance, [])
  assert.equal(empty.filledCount, 0)
  assert.deepEqual(summarizeSimByStrategy({}).byStance, [])
})

test('策略校准建议（来自模拟盘）：样本少先积累；亏钱的时机提示收紧；胜率低提示提高门槛；按版本对比', () => {
  // 没有成交
  assert.match(simStrategyAdvice(summarizeSimByStrategy({ orders: [], view: {} }))[0], /还没有成交/)

  // 只有 1 只成交 → 提示样本少，但也会给出分组结论（count < 2 的组不出结论）
  const one = summarizeSimByStrategy({
    orders: [{ id: 'o1', symbol: 'sh600000', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 }],
    view: { rows: [{ symbol: 'sh600000', shares: 100, realized: 0, unrealized: 50 }] },
  })
  const tips1 = simStrategyAdvice(one)
  assert.ok(tips1.some((t) => /样本还少/.test(t)), JSON.stringify(tips1))

  // 等突破组 3 只都亏 → 提示收紧；buy_now 组 2 只赚 → 保持
  const orders = [
    ...Array.from({ length: 2 }, (_, i) => ({ id: 'b' + i, symbol: `sh60001${i}`, name: `赚${i}`, status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: 's' + i, symbol: `sh60002${i}`, name: `亏${i}`, status: 'filled', orderType: 'stop', stance: 'breakout_watch', stanceLabel: '等突破', strategyVersion: 2 })),
  ]
  const rows = [
    ...Array.from({ length: 2 }, (_, i) => ({ symbol: `sh60001${i}`, shares: 100, realized: 0, unrealized: 200 })),
    ...Array.from({ length: 3 }, (_, i) => ({ symbol: `sh60002${i}`, shares: 0, realized: -150, unrealized: 0 })),
  ]
  const v = summarizeSimByStrategy({ orders, view: { rows } })
  const tips = simStrategyAdvice(v)
  assert.ok(tips.some((t) => /等突破/.test(t) && /不赚钱/.test(t) && /收紧/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /回踩到位/.test(t) && /目前有效/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /已平仓 3 只，胜率 0%/.test(t) && /提高/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /按策略版本看/.test(t) && /v1/.test(t)), JSON.stringify(tips))

  // 全赚钱 → 不出「收紧」类建议
  const goodOrders = [{ id: 'g1', symbol: 'sh600000', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 }]
  const goodTips = simStrategyAdvice(summarizeSimByStrategy({ orders: goodOrders, view: { rows: [{ symbol: 'sh600000', shares: 100, realized: 0, unrealized: 300 }] } }))
  assert.equal(goodTips.some((t) => /收紧/.test(t)), false)
})

test('todaySkippedOrders：老数据里多轮/多天的 skipped 去重，只留今天的、同一只留最近一轮的原因', () => {
  const today = new Date(2026, 11, 31, 10, 0).getTime() // 2026-12-31
  const yesterday = today - 24 * 3600 * 1000
  const orders = [
    // 昨天：美的 / 伟星（旧数据）
    { id: 'a1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '昨日原因', createdAt: yesterday },
    { id: 'a2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '昨日原因', createdAt: yesterday },
    // 今天第 1 轮：美的 / 伟星 / 大参林
    { id: 'b1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '第1轮原因', createdAt: today },
    { id: 'b2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '第1轮原因', createdAt: today + 1 },
    { id: 'b3', symbol: 'sh603233', name: '大参林', status: 'skipped', reason: '第1轮原因', createdAt: today + 2 },
    // 今天第 2 轮：美的 / 伟星（同样两只又列了一次）
    { id: 'c1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '第2轮原因', createdAt: today + 100 },
    { id: 'c2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '第2轮原因', createdAt: today + 100 },
    // 非 skipped 的不算
    { id: 'd1', symbol: 'sh600236', name: '桂冠电力', status: 'filled', reason: '1 手铺底', createdAt: today + 200 },
    { id: 'd2', symbol: 'sh600237', name: '别的', status: 'pending', reason: '', createdAt: today + 200 },
  ]
  const list = todaySkippedOrders(orders, { today: todayStr(today) })
  assert.deepEqual(list.map((o) => o.symbol), ['sz000333', 'sz002003', 'sh603233'], '每只只出现一次，不显示昨天的')
  assert.equal(list.find((o) => o.symbol === 'sz000333').reason, '第2轮原因', '同一只保留最近一轮的原因')
  assert.equal(list.find((o) => o.symbol === 'sh603233').reason, '第1轮原因', '只在第 1 轮出现过的保留原原因')
  assert.equal(todaySkippedOrders([]).length, 0)
  assert.equal(todaySkippedOrders(null).length, 0)
})

test('最多只数最大 100：100 只候选 × 最多 100 只 → 100 只都能 1 手铺底（不再卡在 20 / 30）', () => {
  const rows = Array.from({ length: 100 }, (_, i) =>
    row({ symbol: `sh${600000 + i}`, name: `股${i}`, price: 10, score: 90 - i * 0.5, industry: `行业${i % 50}` })
  )
  const { orders } = planSimOrders(rows, { capitalTotal: 1000000, maxPositions: 100 })
  const pending = orders.filter((o) => o.status === 'pending')
  assert.equal(orders.length, 100, '100 只候选全部进计划')
  assert.equal(pending.length, 100, '最多 100 只 → 100 只都买上（同行业 2 只 × 50 个行业）')
  assert.ok(pending.every((o) => Number(o.qty) >= 100), '每只至少 1 手')

  // 最多只数 100 依然是「上限不是目标」：只给 3 只候选就只买 3 只
  const few = planSimOrders(rows.slice(0, 3), { capitalTotal: 1000000, maxPositions: 100 })
  assert.equal(few.orders.filter((o) => o.status === 'pending').length, 3)
})

test('按可支配额度选股：前面买不起的再好也跳过（不占名额），从整个候选池里挑买得起的最优', () => {
  // 1000 元：前 3 只价格 60 / 40 / 20 都买不起 1 手 → 跳过；第 4 只 9.75 买得起 → 选它（不是报「买不起任何 1 手」）
  const rows = [
    row({ symbol: 'sh600001', name: '贵1', price: 60.5, score: 90, industry: '家电' }),
    row({ symbol: 'sh600002', name: '贵2', price: 40.2, score: 88, industry: '白酒' }),
    row({ symbol: 'sh600003', name: '贵3', price: 20.1, score: 86, industry: '医药' }),
    row({ symbol: 'sh600004', name: '买得起A', price: 9.75, score: 70, industry: '电力' }),
    row({ symbol: 'sh600005', name: '买得起B', price: 9.5, score: 65, industry: '钢铁' }),
  ]
  const r = planSimOrders(rows, { capitalTotal: 1000, maxPositions: 10 })
  const on = r.orders.filter((o) => o.status === 'pending')
  assert.equal(on.length, 1, '1000 元只买得起 1 只')
  assert.equal(on[0].name, '买得起A', '买得起的里面取推荐优先级最高的（不是最便宜的）')
  assert.equal(on[0].qty, 100)
  assert.equal(on[0].budget, 980.01)
  assert.equal(r.smallCapital, true)
  for (const nm of ['贵1', '贵2', '贵3']) {
    const o = r.orders.find((x) => x.name === nm)
    assert.equal(o.status, 'skipped')
    assert.match(o.reason, /买不起（跳过，名额留给买得起的）/)
  }
  // 买得起B 没排上：1 手 955.01 ≤ 1000（不是买不起），原因说「没排上」
  const b = r.orders.find((x) => x.name === '买得起B')
  assert.equal(b.status, 'skipped')
  assert.match(b.reason, /1 手铺底没排上/)

  // 候选池 30 只、可支配只有 2000 元：前 25 只都买不起（75 元），后 5 只里挑推荐优先级最高的 2 只（各 1 手）
  const pool = [
    ...Array.from({ length: 25 }, (_, i) => row({ symbol: `sh${600100 + i}`, name: `贵${i}`, price: 75, score: 95 - i * 0.1, industry: `行业贵${i}` })),
    ...Array.from({ length: 5 }, (_, i) => row({ symbol: `sh${600200 + i}`, name: `便宜${i}`, price: 9.5, score: 70 - i, industry: `行业便宜${i}` })),
  ]
  const r2 = planSimOrders(pool, { capitalTotal: 2000, maxPositions: 10 })
  const on2 = r2.orders.filter((o) => o.status === 'pending').map((o) => o.name)
  assert.deepEqual(on2, ['便宜0', '便宜1'], '2000 元 → 2 只买得起的、优先级最高的（每只 1 手 955.01）')

  // 一只都买不起时才报「最便宜的一手多少钱」（按整个候选池算，不是只看前 10 只）
  const r3 = planSimOrders(pool.slice(0, 27), { capitalTotal: 500, maxPositions: 10 })
  assert.equal(r3.allocated, 0)
  assert.match(r3.orders[0].reason, /买不起任何 1 手/)
  assert.match(r3.orders[0].reason, /便宜0 约 955\.01 元/)
  assert.match(r3.orders[0].reason, /≥ 956 元/)
})

test('资金冻结口径（真实规则）：1000 元只够铺底 1 手，其它买得起 1 手的候选靠边（不再有共享资金的备选挂单）', () => {
  const f2 = (v) => Math.round(v * 100) / 100
  const bk = (symbol, name, price, triggerPrice, industry, stance = 'breakout_watch') =>
    row({
      symbol, name, price, industry, score: 75,
      plan: { stance, label: stance === 'avoid' ? '观望' : '等突破', triggerPrice, stopLoss: f2(price * 0.92), targets: [f2(triggerPrice * 1.05), f2(triggerPrice * 1.15)], buyZone: null },
    })
  const rows = [
    bk('sz002027', '分众传媒', 5.53, 5.74, '广告营销'),
    bk('sh600236', '桂冠电力', 9.75, 9.88, '电力'),
    bk('sh601600', '中国铝业', 7.76, 7.9, '有色金属'),
  ]
  const r = planSimOrders(rows, { capitalTotal: 1000, maxPositions: 10 })
  const pend = r.orders.filter((o) => o.status === 'pending')
  assert.equal(pend.length, 1, '1000 元只挂得起分众传媒 1 手（579.01）')
  assert.equal(pend[0].name, '分众传媒')
  assert.equal(r.allocated, 579.01)
  assert.equal(r.orders.some((o) => o.backup), false, '没有共享资金的备选挂单')
  assert.match(r.orders.find((o) => o.name === '桂冠电力').reason, /1 手铺底没排上/, '其它候选没排上')

  // 资金冻结：挂单预算计入 frozen，可用 = 总资金 − 冻结；总资产含冻结不变
  const s = summarizeSim({ capitalTotal: 1000, orders: r.orders, trades: [], view: { totals: { marketValue: 0 } } })
  assert.equal(s.frozen, 579.01)
  assert.equal(s.cash, 420.99)
  assert.equal(s.totalAssets, 1000, '总资产 = 可用 + 冻结 + 持仓市值')
})

test('matchSimOrders：限价单要跌到挂单价才成交；突破单要涨到触发价；市价单直接成交', () => {
  const { orders } = planSimOrders(
    [
      row({ symbol: 'sh600000', price: 10, score: 80, industry: '银行' }),
      row({ symbol: 'sh600001', price: 12, score: 60, industry: '白酒', plan: { stance: 'wait_pullback', buyZone: [10.5, 11], targets: [14, 15] } }),
      row({ symbol: 'sh600002', price: 9.5, score: 40, industry: '电力', plan: { stance: 'breakout_watch', buyZone: null, targets: [10.4, 11] } }),
    ],
    { now: 1000 }
  )
  const r1 = matchSimOrders(orders, { sh600000: { price: 10.5 }, sh600001: { price: 12 }, sh600002: { price: 9.5 } })
  assert.deepEqual(r1.triggered.map((t) => t.order.symbol), ['sh600000'], '只有市价单成交')
  assert.equal(r1.triggered[0].fillPrice, 10, '市价单按委托价（下单时的现价）成交')
  assert.equal(r1.pending.length, 2)

  const r2 = matchSimOrders(orders, { sh600000: { price: 10.5 }, sh600001: { price: 10.9 }, sh600002: { price: 10.6 } })
  assert.equal(r2.triggered.length, 3)
  assert.equal(r2.triggered.find((t) => t.order.symbol === 'sh600001').fillPrice, 10.9, '限价单取更优价')
  assert.equal(r2.triggered.find((t) => t.order.symbol === 'sh600002').fillPrice, 10.6, '突破单按触发的现价')

  const r3 = matchSimOrders(orders, {})
  assert.equal(r3.triggered.length, 0)
  assert.equal(r3.pending.length, 3)
  assert.equal(matchSimOrders([{ ...orders[0], status: 'filled' }], { sh600000: { price: 10 } }).triggered.length, 0)
})

test('orderDistance：挂单离触发还差多少 %', () => {
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, 12), 8.33)
  assert.equal(orderDistance({ orderType: 'stop', triggerPrice: 10.4 }, 10), 4)
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, 11), 0)
  assert.equal(orderDistance({ orderType: 'limit', triggerPrice: 11 }, null), null)
})

test('checkAutoSell：止损清仓 / 到目标 1 减半 / 到目标 2 清仓 / 已减半过不再卖', () => {
  const orders = [{ id: 'o1', symbol: 'sh600000', name: '甲', status: 'filled', orderType: 'market', stopLoss: 9, targets: [11, 12] }]
  const holdings = [{ symbol: 'sh600000', name: '甲', shares: 1000 }]
  const sellAt = (price, extra = {}) => checkAutoSell({ holdings: [{ ...holdings[0], ...extra }], quotes: { sh600000: { price } }, orders: [{ ...orders[0], ...extra.order }] })

  assert.deepEqual(sellAt(10), [], '正常波动不卖')
  const stop = sellAt(8.5)
  assert.equal(stop.length, 1)
  assert.equal(stop[0].kind, 'stop')
  assert.equal(stop[0].shares, 1000, '止损清仓')
  assert.match(stop[0].reason, /触发止损/)

  const t1 = sellAt(11.5)
  assert.equal(t1.length, 1)
  assert.equal(t1[0].kind, 'target1')
  assert.equal(t1[0].shares, 500, '到目标 1 卖一半（100 股整数倍）')
  assert.match(t1[0].reason, /减半止盈/)

  const t2 = sellAt(12.5)
  assert.equal(t2[0].kind, 'target2')
  assert.equal(t2[0].shares, 1000, '到目标 2 清仓')

  assert.deepEqual(sellAt(11.5, { order: { target1Done: true } }), [], '已经减半过就不再重复卖')

  const small = checkAutoSell({ holdings: [{ symbol: 'sh600000', name: '甲', shares: 100 }], quotes: { sh600000: { price: 11.5 } }, orders })
  assert.equal(small[0].shares, 100, '不足 200 股 → 全部止盈')
  assert.match(small[0].reason, /不足 200 股/)

  // 没有对应买单 / 没有行情 → 不卖
  assert.deepEqual(checkAutoSell({ holdings, quotes: { sh600000: { price: 8 } }, orders: [] }), [])
  assert.deepEqual(checkAutoSell({ holdings, quotes: {}, orders }), [])
  assert.deepEqual(checkAutoSell({}), [])
})

test('simFillToTrade / simSellToTrade：费用口径（买：佣金最低 5 + 过户费；卖：再加印花税）', () => {
  const { orders } = planSimOrders([row({ symbol: 'sh600000', price: 10, score: 80 })], { capitalTotal: 100000, maxPositions: 1 })
  // 1 手铺底 100 股 + 余钱加仓 1800 股 = 1900 股 @10（预算贴到 20% 上限，实际花 19010.19）
  const o = orders[0]
  assert.equal(o.budget, 19010.19)
  assert.equal(o.qty, 1900)
  const buy = simFillToTrade(o, 10, { now: 2000 })
  assert.equal(buy.side, 'buy')
  assert.equal(buy.price, 10)
  assert.equal(buy.fee, 5.19) // 佣金 19000×0.00025=4.75 → 最低 5；过户费 0.19
  assert.match(buy.note, /模拟组合/)

  const sell = simSellToTrade({ symbol: 'sh600000', code: '600000', name: '甲', shares: 4500, price: 11, reason: '到第一目标：减半止盈' }, { now: 3000, seq: 2 })
  assert.equal(sell.side, 'sell')
  assert.equal(sell.qty, 4500)
  assert.equal(sell.fee, 37.63) // 佣金 49500×0.00025=12.38 + 印花税 24.75 + 过户费 0.5
  assert.match(sell.note, /减半止盈/)
})

test('summarizeSim / buildCashLedger：100 万账户的资金流水 + 总资产口径', () => {
  const { orders } = planSimOrders([row({ symbol: 'sh600000', price: 10, score: 80 })], { capitalTotal: 1000000, maxPositions: 1 })
  const o = orders[0]
  assert.ok(o.budget <= 200000 && o.budget === 199056.49, '单只不超过 20 万上限（实花 199056.49）')
  const buy = simFillToTrade(o, 10, { now: 2000 })
  assert.equal(buy.qty, 19900)
  const filled = [{ ...o, status: 'filled', filledPrice: 10, filledAt: 2000, tradeId: buy.id }]

  const quotes = { sh600000: { price: 11 } }
  const view = summarizePaper(buildPaperBook([buy]), quotes)
  const s = summarizeSim({ capitalTotal: 1000000, orders: filled, trades: [buy], view })

  const buyCost = 19900 * 10 + buy.fee // 199000 + 51.74
  assert.equal(buy.fee, 51.74)
  assert.equal(s.capitalTotal, 1000000)
  assert.equal(s.allocated, 199056.49)
  assert.equal(s.cash, Math.round((1000000 - buyCost) * 100) / 100)
  assert.equal(s.marketValue, 218900, '19900 股 × 11')
  assert.equal(s.unrealized, 19848.26) // 218900 - 199051.74（19900 股 × 10 + 费用 51.74）
  assert.equal(s.totalAssets, 218900 + s.cash)
  assert.equal(s.totalPnl, 19848.26) // 218900 + 800948.26 - 1000000
  assert.ok(s.pendingCount === 0 && s.positionCount === 1)

  const ledger = buildCashLedger({ capitalTotal: 1000000, trades: [buy] })
  assert.equal(ledger.length, 2)
  assert.equal(ledger[0].type, 'buy')
  assert.equal(ledger[0].amount, 199000)
  assert.equal(ledger[0].fee, 51.74)
  assert.equal(ledger[0].change, -199051.74)
  assert.equal(ledger[1].type, 'in')
  assert.equal(ledger[1].change, 1000000)
  assert.equal(ledger[1].balance, 1000000)
  const asc = [...ledger].reverse()
  assert.equal(asc[asc.length - 1].balance, s.cash, '最后一笔余额 = 当前可用资金')
})

test('buildCashLedger：卖出回款 / 无成交 / 兼容旧参数名 budgetTotal', () => {
  const trades = [
    { id: 'b1', symbol: 'sh600000', name: '甲', side: 'buy', price: 10, qty: 1000, fee: 5.1, date: '2026-12-01', createdAt: 100, seq: 1 },
    { id: 's1', symbol: 'sh600000', name: '甲', side: 'sell', price: 11, qty: 500, fee: 6.05, date: '2026-12-02', createdAt: 200, seq: 2 },
  ]
  const ledger = buildCashLedger({ capitalTotal: 10000, trades })
  assert.equal(ledger.length, 3)
  const sell = ledger[0]
  assert.equal(sell.type, 'sell')
  assert.equal(sell.amount, 5500)
  assert.equal(sell.change, 5493.95)
  assert.equal(sell.balance, 5488.85)
  assert.deepEqual(buildCashLedger({ capitalTotal: 0, trades: [] }), [])
  // 旧参数名仍可用
  assert.equal(buildCashLedger({ budgetTotal: 5000, trades: [] })[0].balance, 5000)
})

test('资产快照：mergeSnapshots 按天去重（保留当天最后一条）+ dayPnl 算当日盈亏', () => {
  const snap1 = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1000000, cash: 1000000, marketValue: 0, totalPnl: 0, returnPct: 0 }, { now: new Date(2026, 11, 30, 15).getTime() })
  const snap2 = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1005000, cash: 0, marketValue: 1005000, totalPnl: 5000, returnPct: 0.5 }, { now: new Date(2026, 11, 31, 10).getTime() })
  const snap2b = makeSnapshot({ capitalTotal: 1000000, totalAssets: 1008000, cash: 0, marketValue: 1008000, totalPnl: 8000, returnPct: 0.8 }, { now: new Date(2026, 11, 31, 14).getTime() })

  const merged = mergeSnapshots([snap1, snap2], snap2b)
  assert.equal(merged.length, 2, '同一天只留一条')
  assert.equal(merged[1].totalAssets, 1008000)
  assert.equal(merged[0].date, '2026-12-30')
  assert.equal(merged[1].date, '2026-12-31')
  assert.equal(merged[1].capitalTotal, 1000000)

  const dp = dayPnl(merged)
  assert.equal(dp.pnl, 8000)
  assert.equal(dp.pct, 0.8)
  assert.equal(dp.prevDate, '2026-12-30')
  assert.equal(dayPnl([snap1]), null)
  assert.equal(dayPnl([]), null)
  assert.equal(makeSnapshot({}).totalAssets, 0)
})


test('策略验证归因：按买入时机 / 策略版本统计模拟盈亏与胜率', () => {
  // 3 只买单：甲（buy_now, v1）涨了还拿着；乙（wait_pullback, v1）已止损清仓；丙（buy_now, v2）已止盈清仓
  const orders = [
    { id: 'o1', symbol: 'sh600000', name: '甲', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 },
    { id: 'o2', symbol: 'sh600001', name: '乙', status: 'filled', orderType: 'limit', stance: 'wait_pullback', stanceLabel: '等回踩', strategyVersion: 1 },
    { id: 'o3', symbol: 'sh600002', name: '丙', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 2 },
    { id: 'o4', symbol: 'sh600003', name: '丁', status: 'pending', orderType: 'limit', stance: 'wait_pullback', strategyVersion: 1 },
    { id: 'o5', symbol: 'sh600004', name: '戊', status: 'skipped', orderType: 'none', stance: 'avoid', strategyVersion: 1 },
  ]
  const view = {
    rows: [
      { symbol: 'sh600000', shares: 1000, realized: 0, unrealized: 500 }, // 还拿着，浮盈 500
      { symbol: 'sh600001', shares: 0, realized: -300, unrealized: 0 }, // 止损清仓，亏 300
      { symbol: 'sh600002', shares: 0, realized: 800, unrealized: 0 }, // 止盈清仓，赚 800
    ],
  }
  const v = summarizeSimByStrategy({ orders, view })
  assert.equal(v.filledCount, 3, '只统计已成交的买单（pending / skipped 不算）')

  const buyNow = v.byStance.find((g) => g.key === 'buy_now')
  assert.equal(buyNow.count, 2)
  assert.equal(buyNow.realized, 800)
  assert.equal(buyNow.unrealized, 500)
  assert.equal(buyNow.totalPnl, 1300)
  assert.equal(buyNow.closed, 1)
  assert.equal(buyNow.wins, 1)
  assert.equal(buyNow.winRate, 100)

  const wait = v.byStance.find((g) => g.key === 'wait_pullback')
  assert.equal(wait.count, 1)
  assert.equal(wait.realized, -300)
  assert.equal(wait.totalPnl, -300)
  assert.equal(wait.closed, 1)
  assert.equal(wait.losses, 1)
  assert.equal(wait.winRate, 0)
  assert.equal(v.byStance[0].key, 'buy_now', '按合计盈亏降序')

  const v1 = v.byVersion.find((g) => g.key === '1')
  const v2 = v.byVersion.find((g) => g.key === '2')
  assert.equal(v1.count, 2)
  assert.equal(v1.totalPnl, 200) // 500 - 300
  assert.equal(v1.closed, 1)
  assert.equal(v2.totalPnl, 800)
  assert.equal(v.byVersion[0].key, '2', 'v2 目前更好 → 排前面')

  // 空数据不炸
  const empty = summarizeSimByStrategy({ orders: [], view: { rows: [] } })
  assert.deepEqual(empty.byStance, [])
  assert.equal(empty.filledCount, 0)
  assert.deepEqual(summarizeSimByStrategy({}).byStance, [])
})

test('策略校准建议（来自模拟盘）：样本少先积累；亏钱的时机提示收紧；胜率低提示提高门槛；按版本对比', () => {
  // 没有成交
  assert.match(simStrategyAdvice(summarizeSimByStrategy({ orders: [], view: {} }))[0], /还没有成交/)

  // 只有 1 只成交 → 提示样本少，但也会给出分组结论（count < 2 的组不出结论）
  const one = summarizeSimByStrategy({
    orders: [{ id: 'o1', symbol: 'sh600000', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 }],
    view: { rows: [{ symbol: 'sh600000', shares: 100, realized: 0, unrealized: 50 }] },
  })
  const tips1 = simStrategyAdvice(one)
  assert.ok(tips1.some((t) => /样本还少/.test(t)), JSON.stringify(tips1))

  // 等突破组 3 只都亏 → 提示收紧；buy_now 组 2 只赚 → 保持
  const orders = [
    ...Array.from({ length: 2 }, (_, i) => ({ id: 'b' + i, symbol: `sh60001${i}`, name: `赚${i}`, status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: 's' + i, symbol: `sh60002${i}`, name: `亏${i}`, status: 'filled', orderType: 'stop', stance: 'breakout_watch', stanceLabel: '等突破', strategyVersion: 2 })),
  ]
  const rows = [
    ...Array.from({ length: 2 }, (_, i) => ({ symbol: `sh60001${i}`, shares: 100, realized: 0, unrealized: 200 })),
    ...Array.from({ length: 3 }, (_, i) => ({ symbol: `sh60002${i}`, shares: 0, realized: -150, unrealized: 0 })),
  ]
  const v = summarizeSimByStrategy({ orders, view: { rows } })
  const tips = simStrategyAdvice(v)
  assert.ok(tips.some((t) => /等突破/.test(t) && /不赚钱/.test(t) && /收紧/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /回踩到位/.test(t) && /目前有效/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /已平仓 3 只，胜率 0%/.test(t) && /提高/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /按策略版本看/.test(t) && /v1/.test(t)), JSON.stringify(tips))

  // 全赚钱 → 不出「收紧」类建议
  const goodOrders = [{ id: 'g1', symbol: 'sh600000', status: 'filled', orderType: 'market', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', strategyVersion: 1 }]
  const goodTips = simStrategyAdvice(summarizeSimByStrategy({ orders: goodOrders, view: { rows: [{ symbol: 'sh600000', shares: 100, realized: 0, unrealized: 300 }] } }))
  assert.equal(goodTips.some((t) => /收紧/.test(t)), false)
})

test('todaySkippedOrders：老数据里多轮/多天的 skipped 去重，只留今天的、同一只留最近一轮的原因', () => {
  const today = new Date(2026, 11, 31, 10, 0).getTime() // 2026-12-31
  const yesterday = today - 24 * 3600 * 1000
  const orders = [
    // 昨天：美的 / 伟星（旧数据）
    { id: 'a1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '昨日原因', createdAt: yesterday },
    { id: 'a2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '昨日原因', createdAt: yesterday },
    // 今天第 1 轮：美的 / 伟星 / 大参林
    { id: 'b1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '第1轮原因', createdAt: today },
    { id: 'b2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '第1轮原因', createdAt: today + 1 },
    { id: 'b3', symbol: 'sh603233', name: '大参林', status: 'skipped', reason: '第1轮原因', createdAt: today + 2 },
    // 今天第 2 轮：美的 / 伟星（同样两只又列了一次）
    { id: 'c1', symbol: 'sz000333', name: '美的集团', status: 'skipped', reason: '第2轮原因', createdAt: today + 100 },
    { id: 'c2', symbol: 'sz002003', name: '伟星股份', status: 'skipped', reason: '第2轮原因', createdAt: today + 100 },
    // 非 skipped 的不算
    { id: 'd1', symbol: 'sh600236', name: '桂冠电力', status: 'filled', reason: '1 手铺底', createdAt: today + 200 },
    { id: 'd2', symbol: 'sh600237', name: '别的', status: 'pending', reason: '', createdAt: today + 200 },
  ]
  const list = todaySkippedOrders(orders, { today: todayStr(today) })
  assert.deepEqual(list.map((o) => o.symbol), ['sz000333', 'sz002003', 'sh603233'], '每只只出现一次，不显示昨天的')
  assert.equal(list.find((o) => o.symbol === 'sz000333').reason, '第2轮原因', '同一只保留最近一轮的原因')
  assert.equal(list.find((o) => o.symbol === 'sh603233').reason, '第1轮原因', '只在第 1 轮出现过的保留原原因')
  assert.equal(todaySkippedOrders([]).length, 0)
  assert.equal(todaySkippedOrders(null).length, 0)
})

test('最多只数最大 100：100 只候选 × 最多 100 只 → 100 只都能 1 手铺底（不再卡在 20 / 30）', () => {
  const rows = Array.from({ length: 100 }, (_, i) =>
    row({ symbol: `sh${600000 + i}`, name: `股${i}`, price: 10, score: 90 - i * 0.5, industry: `行业${i % 50}` })
  )
  const { orders } = planSimOrders(rows, { capitalTotal: 1000000, maxPositions: 100 })
  const pending = orders.filter((o) => o.status === 'pending')
  assert.equal(orders.length, 100, '100 只候选全部进计划')
  assert.equal(pending.length, 100, '最多 100 只 → 100 只都买上（同行业 2 只 × 50 个行业）')
  assert.ok(pending.every((o) => Number(o.qty) >= 100), '每只至少 1 手')

  // 最多只数 100 依然是「上限不是目标」：只给 3 只候选就只买 3 只
  const few = planSimOrders(rows.slice(0, 3), { capitalTotal: 1000000, maxPositions: 100 })
  assert.equal(few.orders.filter((o) => o.status === 'pending').length, 3)
})

test('按可支配额度选股：前面买不起的再好也跳过（不占名额），从整个候选池里挑买得起的最优', () => {
  // 1000 元：前 3 只价格 60 / 40 / 20 都买不起 1 手 → 跳过；第 4 只 9.75 买得起 → 选它（不是报「买不起任何 1 手」）
  const rows = [
    row({ symbol: 'sh600001', name: '贵1', price: 60.5, score: 90, industry: '家电' }),
    row({ symbol: 'sh600002', name: '贵2', price: 40.2, score: 88, industry: '白酒' }),
    row({ symbol: 'sh600003', name: '贵3', price: 20.1, score: 86, industry: '医药' }),
    row({ symbol: 'sh600004', name: '买得起A', price: 9.75, score: 70, industry: '电力' }),
    row({ symbol: 'sh600005', name: '买得起B', price: 9.5, score: 65, industry: '钢铁' }),
  ]
  const r = planSimOrders(rows, { capitalTotal: 1000, maxPositions: 10 })
  const on = r.orders.filter((o) => o.status === 'pending')
  assert.equal(on.length, 1, '1000 元只买得起 1 只')
  assert.equal(on[0].name, '买得起A', '买得起的里面取推荐优先级最高的（不是最便宜的）')
  assert.equal(on[0].qty, 100)
  assert.equal(on[0].budget, 980.01)
  assert.equal(r.smallCapital, true)
  for (const nm of ['贵1', '贵2', '贵3']) {
    const o = r.orders.find((x) => x.name === nm)
    assert.equal(o.status, 'skipped')
    assert.match(o.reason, /买不起（跳过，名额留给买得起的）/)
  }
  // 买得起B 没排上：1 手 955.01 ≤ 1000（不是买不起），原因说「没排上」
  const b = r.orders.find((x) => x.name === '买得起B')
  assert.equal(b.status, 'skipped')
  assert.match(b.reason, /1 手铺底没排上/)

  // 候选池 30 只、可支配只有 2000 元：前 25 只都买不起（75 元），后 5 只里挑推荐优先级最高的 2 只（各 1 手）
  const pool = [
    ...Array.from({ length: 25 }, (_, i) => row({ symbol: `sh${600100 + i}`, name: `贵${i}`, price: 75, score: 95 - i * 0.1, industry: `行业贵${i}` })),
    ...Array.from({ length: 5 }, (_, i) => row({ symbol: `sh${600200 + i}`, name: `便宜${i}`, price: 9.5, score: 70 - i, industry: `行业便宜${i}` })),
  ]
  const r2 = planSimOrders(pool, { capitalTotal: 2000, maxPositions: 10 })
  const on2 = r2.orders.filter((o) => o.status === 'pending').map((o) => o.name)
  assert.deepEqual(on2, ['便宜0', '便宜1'], '2000 元 → 2 只买得起的、优先级最高的（每只 1 手 955.01）')

  // 一只都买不起时才报「最便宜的一手多少钱」（按整个候选池算，不是只看前 10 只）
  const r3 = planSimOrders(pool.slice(0, 27), { capitalTotal: 500, maxPositions: 10 })
  assert.equal(r3.allocated, 0)
  assert.match(r3.orders[0].reason, /买不起任何 1 手/)
  assert.match(r3.orders[0].reason, /便宜0 约 955\.01 元/)
  assert.match(r3.orders[0].reason, /≥ 956 元/)
})
