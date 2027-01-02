// 「买股票要考虑总资金」——手动买入 / 挂单成交 / 重新生成组合 / 调总资金 都不能透支可用资金
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.fetch = async () => {
  throw new Error('offline（单测不联网）')
}

const { canAffordBuy } = await import('../src/lib/sim.js')
const {
  state,
  paperSummary,
  paperQuotes,
  screenState,
  screenLimitFor,
  cancelPaperOrder,
  orderTradingDay,
  addPaperTrade,
  applyPaperFills,
  generateSimPortfolio,
  setPaperSim,
} = await import('../src/store.js')

function reset(capitalTotal = 1000) {
  state.paperTrades = []
  state.paperOrders = []
  state.paperSnapshots = []
  state.paperSim = { ...state.paperSim, capitalTotal, maxPositions: 10, cashReservePct: 5, maxWeightPct: 20 }
  for (const k of Object.keys(paperQuotes)) delete paperQuotes[k]
  screenState.rows = []
}

const THU = new Date(2026, 11, 31, 10, 0).getTime() // 2026-12-31 周四 10:00（交易时段）

const pendingBuy = (over = {}) => ({
  id: `o-${Math.random().toString(16).slice(2)}`,
  symbol: 'sh600236',
  code: '600236',
  name: '桂冠电力',
  orderType: 'market',
  status: 'pending',
  qty: 100,
  triggerPrice: 9.75,
  budget: 980.01,
  stopLoss: 9.2,
  targets: [9.96, 10.19],
  reason: '1 手铺底',
  createdAt: THU,
  ...over,
})

const screenRow = (symbol, name, price, score = 75, industry = '测试') => ({
  symbol,
  code: symbol.slice(2),
  name,
  industry,
  price,
  score: { total: score },
  tech: {
    ok: true,
    plan: { stance: 'buy_now', label: '回踩到位', stopLoss: Math.round(price * 92) / 100, targets: [Math.round(price * 105) / 100, Math.round(price * 112) / 100], buyZone: [price, price] },
  },
})

test('canAffordBuy：成交额 + 买入费用 一起算，可用资金不够就不让买', () => {
  const ok = canAffordBuy({ cash: 1000, price: 9.75, qty: 100 })
  assert.equal(ok.ok, true)
  assert.equal(ok.fee, 5.01)
  assert.equal(ok.cost, 980.01, '975 + 5.01')
  assert.equal(ok.shortfall, 0)

  const no = canAffordBuy({ cash: 19.99, price: 9.75, qty: 100 })
  assert.equal(no.ok, false)
  assert.equal(no.cash, 19.99)
  assert.equal(no.shortfall, 960.02, '980.01 − 19.99')

  // 费用也要算：正好 1000 元买 100 股 × 10 元 = 1000 元 → 加费用 1005.01 > 1000，不让买
  assert.equal(canAffordBuy({ cash: 1000, price: 10, qty: 100 }).ok, false)

  assert.equal(canAffordBuy({ cash: 1000, price: 0, qty: 100 }).ok, false)
  assert.equal(canAffordBuy({ cash: 1000, price: 10, qty: 0 }).ok, false)
  assert.equal(canAffordBuy({ cash: -50, price: 10, qty: 100 }).ok, false)
})

test('addPaperTrade（个股页模拟买入）：超过可用资金直接拒绝，不产生成交', () => {
  reset(1000)
  const r1 = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100, now: THU })
  assert.equal(r1.ok, true)
  assert.equal(paperSummary.value.cash, 19.99, '1000 − 980.01')

  // 总资金 1000 已经花掉 980.01 → 再买 1 手必须被拒
  const r2 = addPaperTrade({ symbol: 'sz000333', name: '美的集团', side: 'buy', price: 94.39, qty: 100, now: THU })
  assert.equal(r2.ok, false)
  assert.match(r2.errors[0], /可用资金不足/)
  assert.match(r2.errors[0], /当前可用 19\.99 元/)
  assert.equal(state.paperTrades.length, 1, '拒绝后不能多出成交')
  assert.equal(paperSummary.value.cash, 19.99, '可用资金不变')

  // 一开始就超额（200 股 × 9.75 = 1950 + 费用 > 1000）→ 拒绝
  reset(1000)
  const r3 = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 200, now: THU })
  assert.equal(r3.ok, false)
  assert.match(r3.errors[0], /可用资金不足/)
  assert.equal(state.paperTrades.length, 0)
  assert.equal(paperSummary.value.cash, 1000)

  // 够钱才放行：100 股 × 5 元 = 500 + 5.01 → 可用 494.99
  reset(1000)
  const r4 = addPaperTrade({ symbol: 'sh600000', name: '甲', side: 'buy', price: 5, qty: 100, now: THU })
  assert.equal(r4.ok, true)
  assert.equal(paperSummary.value.cash, 494.99)
})

test('applyPaperFills：挂单触发时可用资金不够 → 自动撤单、不成交、不透支', () => {
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'a', symbol: 'sh600236', name: '桂冠电力' }), pendingBuy({ id: 'b', symbol: 'sh600237', name: '第二只' })]
  paperQuotes.sh600236 = { price: 9.75, name: '桂冠电力' }
  paperQuotes.sh600237 = { price: 9.75, name: '第二只' }
  return applyPaperFills({ now: THU }).then((fills) => {
    assert.equal(fills.length, 1, '只成交得起的第 1 笔')
    assert.equal(state.paperTrades.length, 1)
    const o2 = state.paperOrders.find((o) => o.id === 'b')
    assert.equal(o2.status, 'cancelled', '钱不够的第 2 笔自动撤单')
    assert.match(o2.reason, /资金不足没成交，已自动撤单/)
    const o1 = state.paperOrders.find((o) => o.id === 'a')
    assert.equal(o1.status, 'filled')
    assert.equal(paperSummary.value.cash, 19.99, '可用资金 = 19.99，没有变负')
    assert.ok(paperSummary.value.cash >= 0)
  })
})

test('generateSimPortfolio：只用可用资金；买满后再点生成不再买、不能透支', async () => {
  reset(1000)
  screenState.rows = [screenRow('sh600236', '桂冠电力', 9.75, 74.2, '电力'), screenRow('sh603444', '吉比特', 338.42, 81.2, '游戏Ⅱ')]
  const first = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  assert.ok(first)
  assert.equal(first.cashAvailable, 1000)
  assert.equal(state.paperTrades.length, 1)
  assert.equal(state.paperTrades[0].symbol, 'sh600236')
  assert.equal(state.paperTrades[0].qty, 100)
  assert.equal(paperSummary.value.cash, 19.99, '买 1 手桂冠电力后只剩 19.99')

  // 再点一次「按今日选股生成模拟组合」：可用只剩 19.99，买不起任何 1 手 → 不产生新成交、不透支
  const second = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  assert.ok(second)
  assert.equal(second.cashAvailable, 19.99)
  assert.equal(state.paperTrades.length, 1, '不能重复买')
  assert.equal(paperSummary.value.cash, 19.99)
  const pending = state.paperOrders.filter((o) => o.status === 'pending')
  assert.equal(pending.length, 0)
  const skipped = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.ok(skipped.some((o) => /买不起任何 1 手/.test(o.reason)), '新计划的跳过原因：19.99 元买不起任何 1 手')
  assert.ok(state.paperOrders.some((o) => o.status === 'filled'), '已成交的保留')

  // 把总资金调到正好等于已投入（980.01）→ 可用资金 = 0 → 生成直接拒绝
  assert.equal(setPaperSim({ capitalTotal: 980.01 }).ok, true)
  assert.equal(paperSummary.value.cash, 0)
  const third = await generateSimPortfolio({ capitalTotal: 980.01, maxPositions: 10, now: THU })
  assert.equal(third, null, '可用资金为 0 不能再生成买入')
  assert.equal(state.paperTrades.length, 1)
  assert.equal(paperSummary.value.cash, 0)
})

test('最多只数最大 100：候选池 limit 随最多只数放大（默认 60，上限 200）', () => {
  assert.equal(screenLimitFor(), 60, '默认最多只数 10 → 候选池 60 只')
  assert.equal(screenLimitFor(20), 60)
  assert.equal(screenLimitFor(60), 60)
  assert.equal(screenLimitFor(80), 80, '最多只数 > 60 时按最多只数拉候选')
  assert.equal(screenLimitFor(100), 100, '最多 100 只 → 候选池 100 只')
  assert.equal(screenLimitFor(300), 200, '不超过 /api/screen 的 limit 上限 200')
  assert.equal(screenLimitFor('abc'), 60, '非法值回退默认 60')
})

test('「今日未参与的候选」不重复累积：多轮重新生成只留最近一轮、同一只不重复列', async () => {
  reset(1000)
  // 1000 元买不起这两只的一手（美的 60.5 → 6055；伟星 13.4 → 1345.01）
  screenState.rows = [screenRow('sz000333', '美的集团', 60.5, 80.1), screenRow('sz002003', '伟星股份', 13.4, 77.4)]
  for (let i = 0; i < 3; i++) {
    await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  }
  assert.equal(state.paperTrades.length, 0, '买不起 → 没有成交')
  const skipped = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.deepEqual(skipped.map((o) => o.symbol), ['sz000333', 'sz002003'], '3 轮生成后每只只留 1 条，不重复累积')
  assert.equal(new Set(skipped.map((o) => o.symbol)).size, skipped.length, 'skipped 里没有重复的股票')
  assert.ok(skipped.every((o) => /买不起任何 1 手/.test(o.reason)), '原因来自最近一轮')

  // 换一批更贵的候选再生成：上一轮的 skipped 也被替换掉，不残留
  screenState.rows = [screenRow('sh600519', '贵州茅台', 1500, 81.2)]
  await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  const after = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.deepEqual(after.map((o) => o.symbol), ['sh600519'], '只保留最近一轮的未参与候选')
})

test('按可支配额度择优买入：前面买不起的跳过，买得起里取最优；一只都买不起就不买', async () => {
  reset(1000)
  // 推荐优先级排前面的 2 只买不起 1 手（13.4 元 → 1345.01；60.5 元 → 6055.06），第 3 只 9.75 元买得起 → 买它
  screenState.rows = [
    screenRow('sz002003', '伟星股份', 13.4, 77.4, '纺织制造'),
    screenRow('sz000333', '美的集团', 60.5, 80.1, '家电'),
    screenRow('sh600236', '桂冠电力', 9.75, 74.2, '电力'),
  ]
  const r = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  assert.ok(r)
  assert.equal(state.paperTrades.length, 1, '买 1 只')
  assert.equal(state.paperTrades[0].symbol, 'sh600236', '买得起里推荐优先级最高的（桂冠电力）')
  assert.equal(state.paperTrades[0].qty, 100)
  assert.equal(paperSummary.value.cash, 19.99)
  const skipped = state.paperOrders.filter((o) => o.status === 'skipped')
  const wx = skipped.find((o) => o.symbol === 'sz002003')
  assert.ok(wx && /买不起（跳过，名额留给买得起的）/.test(wx.reason), '买不起的写清原因（1 手约 1345.01 元 > 可用 1000 元）')

  // 实在没有买得起的（全是 60 元以上的票）→ 不买，现金留着，说清最便宜的一手多少钱
  reset(1000)
  screenState.rows = [screenRow('sz000333', '美的集团', 60.5, 80.1, '家电'), screenRow('sh600600', '青岛啤酒', 72.3, 78.2, '饮料')]
  await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  assert.equal(state.paperTrades.length, 0, '一只都买不起 → 不买')
  assert.equal(paperSummary.value.cash, 1000, '钱留着')
  const sk2 = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.ok(sk2.length > 0 && sk2.every((o) => /买不起任何 1 手/.test(o.reason)))
  assert.ok(sk2.some((o) => /美的集团 约 6055\.06 元/.test(o.reason)), '说清最便宜的一手多少钱')
})

test('setPaperSim：总资金不能调到低于已投入（否则可用资金为负）', () => {
  reset(1000)
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100, now: THU })
  const bad = setPaperSim({ capitalTotal: 500 })
  assert.equal(bad.ok, false)
  assert.match(bad.errors[0], /总资金不能低于已投入 980\.01 元/)
  assert.equal(state.paperSim.capitalTotal, 1000, '拒绝后总资金不变')
  assert.equal(paperSummary.value.cash, 19.99)

  const good = setPaperSim({ capitalTotal: 2000 })
  assert.equal(good.ok, true)
  assert.equal(state.paperSim.capitalTotal, 2000)
  assert.equal(paperSummary.value.cash, 1019.99, '2000 − 980.01')

  // 卖出回款后「已投入」下降，总资金可以调得更低
  const s = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'sell', price: 10, qty: 100, now: THU })
  assert.equal(s.ok, true)
  // spent 980.01, received = 1000 − 费用(5+0.5+0.1=5.6? 见 paper.js 费用口径) → tied 变小
  const tied = Math.round((paperSummary.value.spent - paperSummary.value.received) * 100) / 100
  assert.ok(tied < 980.01)
  assert.equal(setPaperSim({ capitalTotal: Math.max(1000, tied) }).ok, true)
  assert.ok(paperSummary.value.cash >= 0)
})

test('撤单按真实规则：9:15–9:20 / 9:30–11:30 / 13:00–14:57 可撤；锁单、午休、收盘竞价、非交易时段不可撤；已成交不可撤', () => {
  const at = (h, mi) => new Date(2026, 11, 31, h, mi).getTime() // 2026-12-31 周四
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'c1', createdAt: at(10, 0) })]

  const r1 = cancelPaperOrder('c1', { now: at(9, 22) })
  assert.equal(r1.ok, false, '9:20–9:25 集合竞价锁单不可撤')
  assert.match(r1.error, /集合竞价锁单/)
  assert.equal(state.paperOrders[0].status, 'pending', '被拒后挂单还在')

  const lunch = cancelPaperOrder('c1', { now: at(12, 0) })
  assert.equal(lunch.ok, false)
  assert.match(lunch.error, /午间休市/)

  const tail = cancelPaperOrder('c1', { now: at(14, 58) })
  assert.equal(tail.ok, false, '14:57–15:00 收盘集合竞价不可撤')
  assert.match(tail.error, /收盘集合竞价/)

  const closed = cancelPaperOrder('c1', { now: at(19, 0) })
  assert.equal(closed.ok, false, '收盘后不可撤')
  assert.match(closed.error, /非交易时段/)

  const wkd = cancelPaperOrder('c1', { now: new Date(2026, 11, 26, 10, 0).getTime() })
  assert.equal(wkd.ok, false, '周末不可撤')

  assert.equal(state.paperOrders[0].status, 'pending', '一直没撤掉')

  // 9:16（开盘集合竞价可撤单）→ 撤单成功
  const ok = cancelPaperOrder('c1', { now: at(9, 16) })
  assert.equal(ok.ok, true)
  assert.equal(state.paperOrders[0].status, 'cancelled')
  assert.match(state.paperOrders[0].reason, /手动撤单/)

  // 已成交不可撤
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'c2', status: 'filled', createdAt: at(10, 0) })]
  const filled = cancelPaperOrder('c2', { now: at(10, 30) })
  assert.equal(filled.ok, false)
  assert.match(filled.error, /已成交/)
  assert.equal(state.paperOrders[0].status, 'filled')
})

test('当日委托有效（真实规则）：15:00 收盘未成交自动失效；盘后/周末下的单归下一交易日；非撮合时段不成交', async () => {
  const at = (d, h, mi) => new Date(2026, 11, d, h, mi).getTime()
  // 交易日 10:00 挂单 → 15:01 已失效，价格到了也不成交
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'e1', createdAt: at(31, 10, 0) })]
  paperQuotes.sh600236 = { price: 9.75, name: '桂冠电力' }
  const f = await applyPaperFills({ now: at(31, 15, 1) })
  assert.equal(f.length, 0, '收盘后不成交')
  assert.equal(state.paperOrders[0].status, 'expired')
  assert.match(state.paperOrders[0].reason, /当日委托已失效/)
  assert.equal(paperSummary.value.cash, 1000, '没扣钱')

  // 9:22 集合竞价 / 12:00 午休：不撮合、也不失效（还没到 15:00）
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'e2', createdAt: at(31, 9, 15) })]
  paperQuotes.sh600236 = { price: 9.75, name: '桂冠电力' }
  assert.equal((await applyPaperFills({ now: at(31, 9, 22) })).length, 0, '开盘集合竞价期间不按现价撮合')
  assert.equal((await applyPaperFills({ now: at(31, 12, 0) })).length, 0, '午休不成交')
  assert.equal(state.paperOrders[0].status, 'pending')
  const fills = await applyPaperFills({ now: at(31, 13, 30) })
  assert.equal(fills.length, 1, '下午连续竞价时段才成交')

  // 盘后 17:00 下的单 → 归属下一个交易日（2027-01-01 周五）；当晚 20:00 不失效也不成交
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'e3', createdAt: at(31, 17, 0) })]
  assert.equal(orderTradingDay(at(31, 17, 0)), new Date(2027, 0, 1, 0, 0, 0).getTime(), '周四 17:00 的单归属周五')
  assert.equal(orderTradingDay(at(26, 10, 0)), new Date(2026, 11, 28, 0, 0, 0).getTime(), '周六的单归属周一 12-28')
  assert.equal(orderTradingDay(at(31, 10, 0)), new Date(2026, 11, 31, 0, 0, 0).getTime(), '交易时段下的算当天')
  paperQuotes.sh600236 = { price: 9.75, name: '桂冠电力' }
  assert.equal((await applyPaperFills({ now: at(31, 20, 0) })).length, 0, '收盘后不成交')
  assert.equal(state.paperOrders[0].status, 'pending', '预埋单当晚不失效')
  const f2 = await applyPaperFills({ now: new Date(2027, 0, 1, 10, 0).getTime() })
  assert.equal(f2.length, 1, '下一交易日 10:00 成交')
})

test('涨跌停规则：买入委托价超出当日涨跌停 → 交易所拒单（撤单 + 写原因）', async () => {
  reset(1000)
  // 分众传媒 5.53、跌 0.36% → 昨收 5.55 → 主板 ±10% → 涨停 6.11 / 跌停 5.00；突破挂 6.50 超出涨停
  screenState.rows = [
    {
      symbol: 'sz002027', code: '002027', name: '分众传媒', industry: '广告营销', price: 5.53, changePct: -0.36,
      score: { total: 75 },
      tech: { ok: true, plan: { stance: 'breakout_watch', label: '等突破', stopLoss: 5.1, targets: [6.9, 7.2], buyZone: null, triggerPrice: 6.5 } },
    },
  ]
  await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10, now: THU })
  const o = state.paperOrders.find((x) => x.symbol === 'sz002027')
  assert.equal(o.status, 'cancelled', '超涨停的委托被拒')
  assert.match(o.reason, /超出当日涨跌停/)
  assert.match(o.reason, /交易所拒单/)
  assert.equal(state.paperTrades.length, 0)
  assert.equal(state.paperOrders.filter((x) => x.status === 'pending').length, 0)
  assert.equal(paperSummary.value.cash, 1000)
})
