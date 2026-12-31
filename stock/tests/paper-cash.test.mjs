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
  createdAt: 1,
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
  const r1 = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100 })
  assert.equal(r1.ok, true)
  assert.equal(paperSummary.value.cash, 19.99, '1000 − 980.01')

  // 总资金 1000 已经花掉 980.01 → 再买 1 手必须被拒
  const r2 = addPaperTrade({ symbol: 'sz000333', name: '美的集团', side: 'buy', price: 94.39, qty: 100 })
  assert.equal(r2.ok, false)
  assert.match(r2.errors[0], /可用资金不足/)
  assert.match(r2.errors[0], /当前可用 19\.99 元/)
  assert.equal(state.paperTrades.length, 1, '拒绝后不能多出成交')
  assert.equal(paperSummary.value.cash, 19.99, '可用资金不变')

  // 一开始就超额（200 股 × 9.75 = 1950 + 费用 > 1000）→ 拒绝
  reset(1000)
  const r3 = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 200 })
  assert.equal(r3.ok, false)
  assert.match(r3.errors[0], /可用资金不足/)
  assert.equal(state.paperTrades.length, 0)
  assert.equal(paperSummary.value.cash, 1000)

  // 够钱才放行：100 股 × 5 元 = 500 + 5.01 → 可用 494.99
  reset(1000)
  const r4 = addPaperTrade({ symbol: 'sh600000', name: '甲', side: 'buy', price: 5, qty: 100 })
  assert.equal(r4.ok, true)
  assert.equal(paperSummary.value.cash, 494.99)
})

test('applyPaperFills：挂单触发时可用资金不够 → 自动撤单、不成交、不透支', () => {
  reset(1000)
  state.paperOrders = [pendingBuy({ id: 'a', symbol: 'sh600236', name: '桂冠电力' }), pendingBuy({ id: 'b', symbol: 'sh600237', name: '第二只' })]
  paperQuotes.sh600236 = { price: 9.75, name: '桂冠电力' }
  paperQuotes.sh600237 = { price: 9.75, name: '第二只' }
  return applyPaperFills().then((fills) => {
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
  const first = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
  assert.ok(first)
  assert.equal(first.cashAvailable, 1000)
  assert.equal(state.paperTrades.length, 1)
  assert.equal(state.paperTrades[0].symbol, 'sh600236')
  assert.equal(state.paperTrades[0].qty, 100)
  assert.equal(paperSummary.value.cash, 19.99, '买 1 手桂冠电力后只剩 19.99')

  // 再点一次「按今日选股生成模拟组合」：可用只剩 19.99，买不起任何 1 手 → 不产生新成交、不透支
  const second = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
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
  const third = await generateSimPortfolio({ capitalTotal: 980.01, maxPositions: 10 })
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
    await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
  }
  assert.equal(state.paperTrades.length, 0, '买不起 → 没有成交')
  const skipped = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.deepEqual(skipped.map((o) => o.symbol), ['sz000333', 'sz002003'], '3 轮生成后每只只留 1 条，不重复累积')
  assert.equal(new Set(skipped.map((o) => o.symbol)).size, skipped.length, 'skipped 里没有重复的股票')
  assert.ok(skipped.every((o) => /买不起任何 1 手/.test(o.reason)), '原因来自最近一轮')

  // 换一批更贵的候选再生成：上一轮的 skipped 也被替换掉，不残留
  screenState.rows = [screenRow('sh600519', '贵州茅台', 1500, 81.2)]
  await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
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
  const r = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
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
  await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
  assert.equal(state.paperTrades.length, 0, '一只都买不起 → 不买')
  assert.equal(paperSummary.value.cash, 1000, '钱留着')
  const sk2 = state.paperOrders.filter((o) => o.status === 'skipped')
  assert.ok(sk2.length > 0 && sk2.every((o) => /买不起任何 1 手/.test(o.reason)))
  assert.ok(sk2.some((o) => /美的集团 约 6055\.06 元/.test(o.reason)), '说清最便宜的一手多少钱')
})

test('setPaperSim：总资金不能调到低于已投入（否则可用资金为负）', () => {
  reset(1000)
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100 })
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
  const s = addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'sell', price: 10, qty: 100 })
  assert.equal(s.ok, true)
  // spent 980.01, received = 1000 − 费用(5+0.5+0.1=5.6? 见 paper.js 费用口径) → tied 变小
  const tied = Math.round((paperSummary.value.spent - paperSummary.value.received) * 100) / 100
  assert.ok(tied < 980.01)
  assert.equal(setPaperSim({ capitalTotal: Math.max(1000, tied) }).ok, true)
  assert.ok(paperSummary.value.cash >= 0)
})
