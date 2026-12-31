// 追加资金（入金）+ 资金流水（买入/卖出/追加逐笔真实，余额 = 可用资金，不伪造）
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.fetch = async () => {
  throw new Error('offline（单测不联网）')
}

const { buildCashLedger } = await import('../src/lib/sim.js')
const { normalizePaperSim, normalizeState, exportState, importState } = await import('../src/lib/persist.js')
const {
  state,
  paperSummary,
  paperLedger,
  paperQuotes,
  screenState,
  addPaperCapital,
  autoPaperTick,
  clearPaperAccount,
  addPaperTrade,
} = await import('../src/store.js')

const THU = new Date(2026, 11, 31, 10, 0).getTime()
const flush = () => new Promise((r) => setTimeout(r, 25))

function reset(capitalTotal = 1000) {
  state.paperTrades = []
  state.paperOrders = []
  state.paperSnapshots = []
  state.paperCapitalLog = []
  state.paperSim = { ...state.paperSim, capitalTotal, maxPositions: 10, cashReservePct: 5, maxWeightPct: 20, autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 }
  for (const k of Object.keys(paperQuotes)) delete paperQuotes[k]
  screenState.rows = []
}

const screenRow = (symbol, name, price, score = 75) => ({
  symbol,
  code: symbol.slice(2),
  name,
  industry: '测试',
  price,
  score: { total: score },
  tech: { ok: true, plan: { stance: 'buy_now', label: '回踩到位', stopLoss: Math.round(price * 0.92 * 100) / 100, targets: [Math.round(price * 1.04 * 100) / 100, Math.round(price * 1.11 * 100) / 100], buyZone: [price, price] } },
})

test('buildCashLedger：期初注入 → 追加资金 → 买入/卖出，逐笔余额 = 可用资金（真实计算，不伪造）', () => {
  const trades = [
    { id: 't1', symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100, fee: 5.01, date: '2026-12-31', createdAt: 2000, seq: 1, note: '买入' },
    { id: 't2', symbol: 'sh600236', name: '桂冠电力', side: 'sell', price: 10, qty: 100, fee: 5.6, date: '2026-12-31', createdAt: 4000, seq: 2, note: '卖出' },
  ]
  const deposits = [{ id: 'd1', date: '2026-12-31', amount: 500, note: '追加资金 +500', at: 3000 }]
  const capitalTotal = 1500 // 期初 1000 + 追加 500
  const ledger = buildCashLedger({ capitalTotal, trades, deposits })
  // 倒序（最新在上）
  assert.deepEqual(ledger.map((e) => e.label), ['卖出', '追加资金', '买入', '模拟资金注入'])
  const asc = [...ledger].reverse()
  assert.equal(asc[0].balance, 1000, '期初 = 总资金 − 追加资金合计 = 1000')
  assert.equal(asc[1].change, -980.01)
  assert.equal(asc[1].balance, 19.99)
  assert.equal(asc[2].label, '追加资金')
  assert.equal(asc[2].change, 500)
  assert.equal(asc[2].balance, 519.99)
  assert.equal(asc[3].change, 1000 - 5.6, '卖出 1000 − 卖费 5.6 = 994.4')
  assert.equal(asc[3].balance, 1514.39)
  assert.equal(asc[3].balance, Math.round((capitalTotal - 980.01 + (1000 - 5.6)) * 100) / 100, '最后一行余额 = 可用资金（1500 − 买入 980.01 + 回款 994.4）')

  // 只有追加资金、没成交：期初 + 追加 两笔，余额 = 总资金
  const l2 = buildCashLedger({ capitalTotal: 5000, trades: [], deposits: [{ id: 'd1', date: '2026-12-31', amount: 2000, note: '', at: 1 }] })
  assert.deepEqual(l2.map((e) => [e.label, e.change, e.balance]), [
    ['追加资金', 2000, 5000],
    ['模拟资金注入', 3000, 3000],
  ])

  // 没有任何追加：与旧口径一致（期初 = capitalTotal）
  const l3 = buildCashLedger({ capitalTotal: 1000, trades: [] })
  assert.equal(l3.length, 1)
  assert.equal(l3[0].label, '模拟资金注入')
  assert.equal(l3[0].balance, 1000)
  assert.deepEqual(buildCashLedger({ capitalTotal: 0, trades: [] }), [])
})

test('追加资金：总资金 & 可用资金一起加，流水记真实一笔；金额不合法 / 超上限 拒绝', async () => {
  reset(1000)
  const r = addPaperCapital(500, { now: THU, skipAuto: true })
  assert.equal(r.ok, true)
  assert.equal(r.capitalTotal, 1500)
  assert.equal(r.cash, 1500, '可用资金跟着加')
  assert.equal(state.paperSim.capitalTotal, 1500)
  assert.equal(state.paperCapitalLog.length, 1)
  assert.equal(state.paperCapitalLog[0].amount, 500)
  assert.equal(state.paperCapitalLog[0].date, '2026-12-31')
  assert.equal(paperSummary.value.cash, 1500)

  // 流水：期初 1000 → 追加 +500 → 余额 1500
  const asc = [...paperLedger.value].reverse()
  assert.deepEqual(asc.map((e) => [e.label, e.change, e.balance]), [
    ['模拟资金注入', 1000, 1000],
    ['追加资金', 500, 1500],
  ])

  // 不合法：0 / 负数 / 超过 1 亿上限
  assert.equal(addPaperCapital(0, { now: THU, skipAuto: true }).ok, false)
  assert.equal(addPaperCapital(-100, { now: THU, skipAuto: true }).ok, false)
  assert.equal(addPaperCapital(1e9, { now: THU, skipAuto: true }).ok, false)
  assert.equal(state.paperSim.capitalTotal, 1500, '被拒后总资金不变')
  assert.equal(state.paperCapitalLog.length, 1, '被拒后不多记流水')
})

test('追加资金 + 手工买入/卖出：流水逐笔真实、余额始终 = 可用资金', async () => {
  reset(1000)
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100 })
  const tBuy = state.paperTrades[0].createdAt
  await flush()
  addPaperCapital(1000, { now: tBuy + 10, skipAuto: true })
  await flush()
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'sell', price: 10, qty: 100 })
  await flush()

  // 1000 期初 − 980.01 买入 + 1000 追加 + (1000 − 卖费) 卖出
  const cash = paperSummary.value.cash
  const asc = [...paperLedger.value].reverse()
  assert.deepEqual(asc.map((e) => e.label), ['模拟资金注入', '买入', '追加资金', '卖出'])
  assert.equal(asc[asc.length - 1].balance, cash, '最后一行余额 === 可用资金')
  // 逐笔连续性：后一笔余额 = 前一笔余额 + 本笔资金变动
  for (let i = 1; i < asc.length; i++) {
    assert.equal(Math.round((asc[i - 1].balance + asc[i].change) * 100) / 100, asc[i].balance, `${asc[i].label} 余额连续`)
  }
  // 总资产 = 可用资金 + 持仓市值；本金 = 2000（1000 期初 + 1000 追加）
  assert.equal(paperSummary.value.capitalTotal, 2000)
  assert.equal(cash, 2014.48, '余额 = 总资金 2000 − 买入 980.01 + 卖出回款 994.49')
})

test('追加资金后自动买卖把新资金买进去（当天已自动买过也会再找一轮）', async () => {
  reset(1000)
  screenState.rows = [screenRow('sh603444', '吉比特', 338.42, 81.2), screenRow('sh600236', '桂冠电力', 9.75, 74.2)]
  const r1 = await autoPaperTick({ now: THU })
  assert.equal(r1.ran, true)
  assert.equal(state.paperTrades.length, 1)
  assert.equal(paperSummary.value.cash, 19.99)

  // 追加 1000 元 → 自动买卖立刻再找一轮（今天第 2 轮）：又买 1 手桂冠电力
  const res = addPaperCapital(1000, { now: THU + 60_000 })
  assert.equal(res.ok, true)
  assert.equal(res.capitalTotal, 2000)
  await flush()
  const buys = state.paperTrades.filter((t) => t.side === 'buy')
  assert.equal(buys.length, 2, '追加资金后被自动买进去了')
  assert.equal(state.paperTrades[1].symbol, 'sh600236')
  assert.equal(state.paperTrades[1].qty, 100)
  assert.equal(state.paperSim.autoRounds, 2)
  const cash = paperSummary.value.cash
  assert.equal(cash, 39.98, '2000 − 两次买入 980.01×2 = 39.98')
  const asc = [...paperLedger.value].reverse()
  assert.deepEqual(asc.map((e) => e.label).sort(), ['买入', '买入', '模拟资金注入', '追加资金'])
  assert.equal(asc[asc.length - 1].balance, cash, '流水最后余额 = 可用资金')
  for (let i = 1; i < asc.length; i++) {
    assert.equal(Math.round((asc[i - 1].balance + asc[i].change) * 100) / 100, asc[i].balance, `${asc[i].label} 余额连续`)
  }
})

test('追加资金记录会持久化 / 导出导入（不丢、不重复）', async () => {
  reset(1000)
  addPaperCapital(500, { now: THU, skipAuto: true })
  const text = exportState(state)
  const parsed = JSON.parse(text)
  assert.equal(parsed.paperCapitalLog.length, 1)
  assert.equal(parsed.paperCapitalLog[0].amount, 500)
  const next = normalizeState(parsed)
  assert.equal(next.paperCapitalLog.length, 1)
  assert.equal(next.paperCapitalLog[0].amount, 500)

  const imported = importState(text, state)
  assert.equal(imported.paperCapitalLog.length, 1, '同一笔追加不重复')
  assert.equal(imported.paperSim.capitalTotal, 1500)

  // 坏数据丢弃
  const bad = normalizeState({ paperCapitalLog: [{ id: 'x', amount: -5 }, { id: 'y', amount: 0 }, null, { id: 'z', amount: 300, date: 'bad' }] })
  assert.equal(bad.paperCapitalLog.length, 1)
  assert.equal(bad.paperCapitalLog[0].amount, 300)
  assert.equal(bad.paperCapitalLog[0].date, '')
  assert.equal(normalizePaperSim({}).autoTrade, true)
  clearPaperAccount()
})
