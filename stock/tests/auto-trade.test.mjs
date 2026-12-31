// 自动买卖：打开页面就自动找买卖点买入 / 持仓到止损·目标自动卖出 / 卖出回款后自动找买点（全程不用点按钮）
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.fetch = async () => {
  throw new Error('offline（单测不联网）')
}

const { normalizePaperSim } = await import('../src/lib/persist.js')
const { isTradingDay, afterTradingOpen } = await import('../src/lib/market.js')
const {
  state,
  autoTradeState,
  paperSummary,
  paperQuotes,
  screenState,
  addPaperTrade,
  applyAutoSells,
  autoPaperTick,
  generateSimPortfolio,
  setPaperSim,
} = await import('../src/store.js')

const THU = new Date(2026, 11, 31, 10, 0).getTime() // 2026-12-31 周四 10:00
const THU_EARLY = new Date(2026, 11, 31, 8, 0).getTime() // 周四 8:00（开盘前）
const SAT = new Date(2027, 0, 2, 10, 0).getTime() // 2027-01-02 周六
const MON = new Date(2027, 0, 4, 10, 0).getTime() // 2027-01-04 周一 10:00
const flush = () => new Promise((r) => setTimeout(r, 15))

function reset(capitalTotal = 1000) {
  state.paperTrades = []
  state.paperOrders = []
  state.paperSnapshots = []
  state.paperCapitalLog = []
  state.paperSim = {
    ...state.paperSim,
    capitalTotal,
    maxPositions: 10,
    cashReservePct: 5,
    maxWeightPct: 20,
    autoTrade: true,
    autoDate: '',
    autoRounds: 0,
    autoCash: 0,
  }
  autoTradeState.running = false
  autoTradeState.lastDate = ''
  autoTradeState.lastAt = 0
  autoTradeState.note = ''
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
  tech: {
    ok: true,
    plan: {
      stance: 'buy_now',
      label: '回踩到位',
      stopLoss: Math.round(price * 0.92 * 100) / 100,
      targets: [Math.round(price * 1.04 * 100) / 100, Math.round(price * 1.11 * 100) / 100],
      buyZone: [price, price],
    },
  },
})

// 按推荐优先级排好：吉比特（太贵）→ 桂冠电力 9.75（1 手 980.01，1000 元刚好够）
const expensiveAndGuangguan = () => [screenRow('sh603444', '吉比特', 338.42, 81.2), screenRow('sh600236', '桂冠电力', 9.75, 74.2)]

test('normalizePaperSim：自动买卖默认开；autoDate / autoRounds / autoCash 持久化', () => {
  const def = normalizePaperSim({})
  assert.equal(def.autoTrade, true, '默认自动买卖打开')
  assert.equal(def.autoDate, '')
  assert.equal(def.autoRounds, 0)
  assert.equal(def.autoCash, 0)
  assert.equal(normalizePaperSim({ autoTrade: false }).autoTrade, false, '关掉的保持关')
  const saved = normalizePaperSim({ autoTrade: true, autoDate: '2026-12-31', autoRounds: 2, autoCash: 399.52 })
  assert.equal(saved.autoDate, '2026-12-31')
  assert.equal(saved.autoRounds, 2)
  assert.equal(saved.autoCash, 399.52)
  assert.equal(normalizePaperSim({ autoDate: 'bad-date' }).autoDate, '', '非法日期丢弃')
  assert.equal(normalizePaperSim({ autoRounds: 99 }).autoRounds, 10)
})

test('isTradingDay / afterTradingOpen', () => {
  assert.equal(isTradingDay(THU), true)
  assert.equal(isTradingDay(SAT), false)
  assert.equal(afterTradingOpen(THU), true, '周四 10:00')
  assert.equal(afterTradingOpen(THU_EARLY), false, '周四 8:00 开盘前')
  assert.equal(afterTradingOpen(SAT), false, '周六')
  assert.equal(afterTradingOpen(MON), true)
})

test('自动买卖第一轮：交易日打开页面就自动买入（不用点任何按钮）', async () => {
  reset(1000)
  screenState.rows = expensiveAndGuangguan()
  const r1 = await autoPaperTick({ now: THU })
  assert.equal(r1.ran, true)
  assert.equal(r1.round, 1)
  assert.equal(state.paperTrades.length, 1, '自动成交 1 笔')
  assert.equal(state.paperTrades[0].symbol, 'sh600236', '1000 元买得起的最优候选：1 手桂冠电力（让出 5% 缓冲）')
  assert.equal(state.paperTrades[0].qty, 100)
  assert.equal(paperSummary.value.cash, 19.99, '1000 − 980.01')
  assert.equal(state.paperSim.autoDate, '2026-12-31')
  assert.equal(state.paperSim.autoRounds, 1)
  assert.equal(state.paperSim.autoCash, 19.99)
  assert.equal(autoTradeState.lastDate, '2026-12-31')
  assert.match(autoTradeState.note, /今日已自动买入（第 1 轮）/)

  // 同一交易日再 tick：没有新回款 → 不重复买
  const r2 = await autoPaperTick({ now: THU + 60_000 })
  assert.equal(r2.ran, false)
  assert.equal(r2.reason, 'no-new-cash')
  assert.equal(state.paperTrades.length, 1, '不能重复买')
  assert.equal(paperSummary.value.cash, 19.99)
})

test('自动卖出（目标1 减半→不足 200 股全卖）→ 回款当天自动再找买点；止损也自动卖；当天最多 3 轮', async () => {
  reset(1000)
  screenState.rows = [screenRow('sh600236', '桂冠电力', 9.75, 74.2), screenRow('sz000001', '便宜二', 5.0, 70)]
  // 1000 元：5% 缓冲后 950 买不起桂冠一手（980.01）→ 先买便宜二 1 手（505.01），剩 494.99
  const r1 = await autoPaperTick({ now: THU })
  assert.equal(r1.ran, true)
  assert.equal(state.paperTrades.length, 1)
  assert.equal(state.paperTrades[0].symbol, 'sz000001')
  assert.equal(state.paperTrades[0].qty, 100)
  assert.equal(paperSummary.value.cash, 494.99)

  // 便宜二涨到 5.3 ≥ 目标1（5.2）→ 自动卖出（不足 200 股全卖）
  paperQuotes.sz000001 = { price: 5.3, name: '便宜二' }
  const s1 = applyAutoSells()
  assert.equal(s1.length, 1, '自动止盈卖出 1 笔')
  assert.equal(s1[0].kind, 'target1')
  assert.equal(s1[0].shares, 100)
  const cashAfterT1 = paperSummary.value.cash
  assert.ok(cashAfterT1 > 1000, `回款后可用 > 1000（${cashAfterT1}）`)

  // 下一 tick：回款 > 上次自动买入后的现金 → 自动再找买点（排除刚卖的便宜二 → 买桂冠电力 1 手）
  const r2 = await autoPaperTick({ now: THU + 120_000 })
  assert.equal(r2.ran, true)
  assert.equal(r2.round, 2)
  const buys = state.paperTrades.filter((t) => t.side === 'buy')
  assert.equal(buys.length, 2)
  assert.equal(buys[1].symbol, 'sh600236', '改买桂冠电力 1 手')
  assert.equal(buys[1].qty, 100)
  assert.equal(state.paperSim.autoRounds, 2)
  const cashAfterGuangguan = paperSummary.value.cash
  assert.ok(cashAfterGuangguan >= 0 && cashAfterGuangguan < 50, `买完桂冠一手剩 ${cashAfterGuangguan}`)

  // 桂冠电力跌到 8.9 ≤ 止损（8.97）→ 自动止损清仓
  paperQuotes.sh600236 = { price: 8.9, name: '桂冠电力' }
  const s2 = applyAutoSells()
  assert.equal(s2.length, 1)
  assert.equal(s2[0].kind, 'stop')
  assert.equal(s2[0].shares, 100, '不足 200 股直接清仓')
  assert.ok(paperSummary.value.cash > 890, '止损回款进来了')

  // 第 3 轮：今天能买的两只都刚卖过（排除）→ 不买，轮数记到 3
  const r3 = await autoPaperTick({ now: THU + 180_000 })
  assert.equal(r3.ran, false)
  assert.equal(r3.reason, 'no-order')
  assert.equal(state.paperSim.autoRounds, 3)
  assert.equal(state.paperTrades.filter((t) => t.side === 'buy').length, 2, '没追刚卖掉的')
  assert.match(autoTradeState.note, /没买/)

  // 当天已满 3 轮 → 再调大总资金也不再自动买
  setPaperSim({ capitalTotal: 50000 })
  const r4 = await autoPaperTick({ now: THU + 240_000 })
  assert.equal(r4.ran, false)
  assert.equal(r4.reason, 'rounds-cap')
  assert.equal(state.paperTrades.filter((t) => t.side === 'buy').length, 2)

  // 下一个交易日（周一）→ 重新自动找买点（今天没卖过，不排除）
  const r5 = await autoPaperTick({ now: MON })
  assert.equal(r5.ran, true, '新交易日自动建仓')
  assert.equal(r5.round, 1)
  assert.ok(state.paperTrades.filter((t) => t.side === 'buy').length >= 3)
  assert.ok(paperSummary.value.cash >= 0, '任何时候可用资金不为负')
})

test('自动买卖守卫：周末 / 开盘前 / 关闭开关 / 已满仓 / 今日已有手动委托', async () => {
  reset(1000)
  screenState.rows = [screenRow('sh600236', '桂冠电力', 9.75, 74.2), screenRow('sz000001', '便宜二', 5.0, 70)]
  assert.equal((await autoPaperTick({ now: SAT })).reason, 'weekend')
  assert.equal((await autoPaperTick({ now: THU_EARLY })).reason, 'before-open')
  assert.equal(state.paperTrades.length, 0)

  setPaperSim({ autoTrade: false })
  assert.equal((await autoPaperTick({ now: THU })).reason, 'off')
  assert.equal(state.paperTrades.length, 0)

  // 重新打开（界面开关会清掉今日标记）→ 立即自动买
  setPaperSim({ autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 })
  const on = await autoPaperTick({ now: THU })
  assert.equal(on.ran, true)

  // 已满仓（可用资金 0）→ 不买，等卖出回款
  reset(1000)
  screenState.rows = [screenRow('sh603444', '吉比特', 338.42, 81.2), screenRow('sh600236', '桂冠电力', 9.75, 74.2), screenRow('sz000001', '便宜二', 5.0, 70)]
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'buy', price: 9.75, qty: 100 })
  await flush()
  setPaperSim({ capitalTotal: 980.01 }) // 可用资金变成 0
  assert.equal(paperSummary.value.cash, 0)
  const noCash = await autoPaperTick({ now: THU })
  assert.equal(noCash.ran, false)
  assert.equal(noCash.reason, 'no-cash')
  assert.match(autoTradeState.note, /已满仓/)
  assert.equal(state.paperTrades.length, 1)
  assert.equal(state.paperSim.autoRounds, 1)

  // 卖出回款 → 下一个 tick 自动再买（排除今天卖掉的桂冠电力 → 买便宜二）
  addPaperTrade({ symbol: 'sh600236', name: '桂冠电力', side: 'sell', price: 10, qty: 100 })
  await flush()
  assert.ok(paperSummary.value.cash > 900, '卖回款到账')
  const reBuy = await autoPaperTick({ now: THU + 60_000 })
  assert.equal(reBuy.ran, true)
  assert.equal(reBuy.round, 2)
  const rebought = state.paperTrades.filter((t) => t.side === 'buy' && t.symbol !== 'sh600236')
  assert.equal(rebought.length, 1, '回款后自动买了别的（没追刚卖的）')
  assert.equal(rebought[0].symbol, 'sz000001')

  // 今天已有委托（比如手动点过生成）→ 记成第 1 轮、不重复买
  reset(1000)
  screenState.rows = expensiveAndGuangguan()
  state.paperOrders = [
    {
      id: 'p1',
      symbol: 'sh600236',
      code: '600236',
      name: '桂冠电力',
      orderType: 'market',
      status: 'filled',
      qty: 100,
      triggerPrice: 9.75,
      budget: 980.01,
      reason: '今日已建仓',
      createdAt: THU,
      filledAt: THU,
      filledPrice: 9.75,
      tradeId: 't1',
    },
  ]
  const planned = await autoPaperTick({ now: THU + 1000 })
  assert.equal(planned.ran, false)
  assert.equal(planned.reason, 'already-planned')
  assert.equal(state.paperTrades.length, 0, '不重复买')
  assert.equal(state.paperSim.autoRounds, 1)
})

test('手动点生成也算今日已建仓（自动买卖当天不再重复买）', async () => {
  reset(1000)
  screenState.rows = expensiveAndGuangguan()
  const res = await generateSimPortfolio({ capitalTotal: 1000, maxPositions: 10 })
  assert.ok(res)
  assert.equal(state.paperTrades.length, 1, '手动生成 1 笔')
  assert.equal(state.paperSim.autoRounds, 1, '手动生成记成第 1 轮')
  assert.equal(state.paperSim.autoCash, 19.99)
  assert.ok(state.paperSim.autoDate, '记了日期')
})
