import test from 'node:test'
import assert from 'node:assert/strict'
import { runBacktest, summarizeBacktest, benchmarkReturn, backtestVerdict, defaultPlanOf, BACKTEST_DEFAULTS } from '../src/lib/backtest.js'

/** 造日 K：按 [date, open, high, low, close] 顺序 */
function mk(rows) {
  return rows.map(([date, open, high, low, close]) => ({ date, open, high, low, close, volume: 1000 }))
}

/** 生成 n 根平盘 K（open=close=price，high/low ±1%），用于占位 warmup */
function flat(n, price = 10, startDay = 0) {
  const out = []
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + (startDay + i) * 86400000).toISOString().slice(0, 10)
    out.push([d, price, price * 1.01, price * 0.99, price])
  }
  return out
}

const day = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)

test('回测：buy_now → 次日开盘买入；到目标1 减半、到目标2 清仓（含费用）', () => {
  // 索引 0,1 是 warmup；信号在 i=2；i=3 开盘 10 买入；i=4 冲 11（目标1）→ 卖一半；i=5 冲 12（目标2）→ 清仓
  const bars = mk([
    [day(0), 10, 10.1, 9.9, 10],
    [day(1), 10, 10.1, 9.9, 10],
    [day(2), 10, 10.2, 9.9, 10],
    [day(3), 10, 10.4, 9.9, 10.2], // 买入日（open 10）
    [day(4), 10.3, 11.2, 10.2, 11], // 摸到目标1 11 → 卖一半
    [day(5), 11.2, 12.3, 11, 12], // 摸到目标2 12 → 清仓
    [day(6), 12, 12.1, 11.8, 12],
  ])
  const planOf = (bars, i) => (i === 2 ? { stance: 'buy_now', label: '回踩到位 · 可分批', stopLoss: 9, targets: [11, 12], buyZone: [9.8, 10.1] } : null)
  const { trades, summary } = runBacktest(bars, { warmup: 2, horizonDays: 20, planOf })
  assert.equal(trades.length, 1)
  const t = trades[0]
  assert.equal(t.signalDate, day(2))
  assert.equal(t.entryDate, day(3), '信号次日才买（无未来函数）')
  assert.equal(t.entryPrice, 10)
  assert.equal(t.exitDate, day(5))
  assert.equal(t.exitReason, '到目标2')
  assert.equal(t.days, 3)
  assert.equal(t.halfDone, true)
  assert.equal(t.legs.length, 2, '两段卖出：目标1 一半 + 目标2 剩下一半')
  assert.equal(t.legs[0].price, 11)
  assert.equal(t.legs[1].price, 12)
  // 收益：本金 10 万，买 1 万股（费用 25.1? → 佣金 25 + 过户 1 = 26）；卖 5000@11（佣金 13.75 + 印花 27.5 + 过户 0.55 = 41.8）；卖 5000@12（佣金 15 + 印花 30 + 过户 0.6 = 45.6）
  // 粗算：收入 55000 + 60000 - 87.4 = 114912.6，成本 100026 → +14.88%
  assert.ok(t.retPct > 14.5 && t.retPct < 15.2, `retPct=${t.retPct}`)
  assert.equal(summary.count, 1)
  assert.equal(summary.winRate, 100)
  assert.equal(summary.byStance[0].stance, 'buy_now')
  assert.equal(summary.byExit['到目标2'], 1)
})

test('回测：跳空低开破止损 → 按开盘价清仓；盘中破止损 → 按止损价', () => {
  const base = [
    [day(0), 10, 10.1, 9.9, 10],
    [day(1), 10, 10.1, 9.9, 10],
    [day(2), 10, 10.2, 9.9, 10],
    [day(3), 10, 10.2, 9.95, 10], // 买入 10
  ]
  const plan = (bars, i) => (i === 2 ? { stance: 'buy_now', stopLoss: 9.5, targets: [11, 12], label: 'x' } : null)

  // 跳空低开 9.2 < 止损 9.5 → 按开盘 9.2 卖
  const gap = mk([...base, [day(4), 9.2, 9.3, 9.0, 9.1]])
  const t1 = runBacktest(gap, { warmup: 2, planOf: plan }).trades[0]
  assert.equal(t1.exitReason, '止损')
  assert.deepEqual(t1.legs[0].price, 9.2)
  assert.ok(t1.retPct < -8)

  // 盘中最低 9.4 < 止损 9.5（开盘 9.8 未破）→ 按止损价 9.5 卖
  const intra = mk([...base, [day(4), 9.8, 9.9, 9.4, 9.6]])
  const t2 = runBacktest(intra, { warmup: 2, planOf: plan }).trades[0]
  assert.equal(t2.exitReason, '止损')
  assert.deepEqual(t2.legs[0].price, 9.5)
})

test('回测：没到止损/目标，持有满 horizonDays → 到期按收盘价清仓', () => {
  const rows = [...flat(2), [day(2), 10, 10.2, 9.9, 10], [day(3), 10, 10.2, 9.9, 10.1]]
  for (let i = 4; i <= 10; i++) rows.push([day(i), 10.1, 10.3, 10.0, 10.2])
  const plan = (bars, i) => (i === 2 ? { stance: 'buy_now', stopLoss: 8, targets: [20, 30], label: 'x' } : null)
  const { trades } = runBacktest(mk(rows), { warmup: 2, horizonDays: 5, planOf: plan })
  assert.equal(trades.length, 1)
  const t = trades[0]
  assert.equal(t.exitReason, '到期')
  assert.equal(t.days, 5, '含成交日算 5 个交易日')
  assert.equal(t.exitDate, day(7))
  assert.equal(t.legs[t.legs.length - 1].price, 10.2, '到期按当日收盘价')
})

test('回测：等回踩限价单（未到价不成交；到价按 min(开盘, 限价) 成交；过期作废）', () => {
  const plan = (bars, i) => (i === 2 ? { stance: 'wait_pullback', label: '等回踩', stopLoss: 8.5, targets: [14, 15], buyZone: [10, 10.5] } : null)

  // 挂单价 10.5；i=3 最低 10.8 → 不成交；i=4 开盘 10.9、最低 10.4 → 按 10.5 成交
  const hit = mk([
    [day(0), 11, 11.1, 10.9, 11],
    [day(1), 11, 11.1, 10.9, 11],
    [day(2), 11, 11.2, 10.9, 11],
    [day(3), 11, 11.1, 10.8, 11],
    [day(4), 10.9, 11.0, 10.4, 10.8],
    [day(5), 10.6, 11.0, 10.5, 10.9],
  ])
  const t = runBacktest(hit, { warmup: 2, pendingDays: 5, horizonDays: 20, planOf: plan }).trades[0]
  assert.equal(t.entryDate, day(4))
  assert.equal(t.entryPrice, 10.5, '盘中触及限价 → 按限价成交')

  // 开盘就低于限价 → 按开盘（更优价）
  const gapDown = mk([
    [day(0), 11, 11.1, 10.9, 11],
    [day(1), 11, 11.1, 10.9, 11],
    [day(2), 11, 11.2, 10.9, 11],
    [day(3), 10.4, 10.5, 10.3, 10.4],
    [day(4), 10.4, 10.5, 10.3, 10.4],
  ])
  const t2 = runBacktest(gapDown, { warmup: 2, pendingDays: 5, horizonDays: 20, planOf: plan }).trades[0]
  assert.equal(t2.entryPrice, 10.4, '跳空低于限价 → 开盘价成交')

  // 一直不到价 → pendingDays 过期，无成交
  const never = mk([...flat(2), [day(2), 11, 11.2, 10.9, 11], ...flat(8, 11, 3)])
  const r3 = runBacktest(never, { warmup: 2, pendingDays: 3, horizonDays: 20, planOf: plan })
  assert.equal(r3.trades.length, 0)
})

test('回测：等突破（挂在压力位，盘中 high ≥ 触发价 → 触发价成交；跳空高开 → 开盘价）', () => {
  const plan = (bars, i) => (i === 2 ? { stance: 'breakout_watch', label: '等突破', stopLoss: 9, targets: [10.5, 11.5] } : null)
  const bars = mk([
    [day(0), 10, 10.1, 9.9, 10],
    [day(1), 10, 10.1, 9.9, 10],
    [day(2), 10, 10.2, 9.9, 10],
    [day(3), 10.1, 10.6, 10, 10.4], // high 10.6 ≥ 10.5 → 按 10.5 成交
    [day(4), 10.4, 10.7, 10.3, 10.6],
  ])
  const t = runBacktest(bars, { warmup: 2, pendingDays: 5, horizonDays: 20, planOf: plan }).trades[0]
  assert.equal(t.entryDate, day(3))
  assert.equal(t.entryPrice, 10.5)
  assert.equal(t.stance, 'breakout_watch')

  // 跳空高开 10.8 > 10.5 → 开盘价成交
  const gapUp = mk([
    [day(0), 10, 10.1, 9.9, 10],
    [day(1), 10, 10.1, 9.9, 10],
    [day(2), 10, 10.2, 9.9, 10],
    [day(3), 10.8, 10.9, 10.7, 10.8],
    [day(4), 10.8, 10.9, 10.7, 10.8],
  ])
  assert.equal(runBacktest(gapUp, { warmup: 2, planOf: plan }).trades[0].entryPrice, 10.8)
})

test('回测：观望不买；平仓后才看下一个信号（不重叠持仓）', () => {
  const bars = mk([
    [day(0), 10, 10.1, 9.9, 10],
    [day(1), 10, 10.1, 9.9, 10],
    [day(2), 10, 10.2, 9.9, 10],
    [day(3), 10, 10.3, 9.95, 10.2],
    [day(4), 10.2, 10.4, 10.1, 10.3],
    [day(5), 10.3, 10.5, 10.2, 10.4],
    [day(6), 10.4, 10.5, 10.2, 10.3],
  ])
  // 第 2 天观望 → 不买；第 3 天 buy_now → 第 4 天买；持仓期间（4、5）即便有信号也不重复开仓
  let calls = 0
  const planOf = (b, i) => {
    calls += 1
    if (i === 2) return { stance: 'avoid', label: '观望', stopLoss: 9, targets: [] }
    if (i === 3) return { stance: 'buy_now', label: '回踩到位', stopLoss: 8, targets: [20, 30] }
    if (i >= 4) return { stance: 'buy_now', label: '回踩到位', stopLoss: 8, targets: [20, 30] }
    return null
  }
  const { trades } = runBacktest(bars, { warmup: 2, horizonDays: 20, planOf })
  assert.equal(trades.length, 1, '观望日不买，且不重叠开仓')
  assert.equal(trades[0].entryDate, day(4))
  assert.equal(trades[0].exitReason, '数据末尾', '数据结束还没平仓 → 按最后收盘价了结')
  assert.ok(calls < 10, '不会对同一段持仓反复算信号')
})

test('回测：数据不够 / 全观望 → 0 笔不报错', () => {
  assert.equal(runBacktest([]).trades.length, 0)
  assert.equal(runBacktest(flat(20)).summary.count, 0)
  assert.equal(runBacktest(null).trades.length, 0)
  const allAvoid = runBacktest(mk([...flat(2), ...flat(10, 10, 2)]), { warmup: 2, planOf: (b, i) => (i >= 2 ? { stance: 'avoid', label: '观望' } : null) })
  assert.equal(allAvoid.trades.length, 0)
  assert.match(backtestVerdict(allAvoid.summary, null), /没有触发/)
})

test('summarizeBacktest：胜率 / 平均收益 / 盈亏比 / 复利 / 按时机归因', () => {
  const trades = [
    { stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', retPct: 10, days: 10, exitReason: '到目标2' },
    { stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', retPct: -5, days: 4, exitReason: '止损' },
    { stance: 'wait_pullback', stanceLabel: '等回踩', retPct: 6, days: 15, exitReason: '到期' },
    { stance: 'wait_pullback', stanceLabel: '等回踩', retPct: 0, days: 20, exitReason: '到期' },
  ]
  const s = summarizeBacktest(trades)
  assert.equal(s.count, 4)
  assert.equal(s.wins, 2)
  assert.equal(s.losses, 1)
  assert.equal(s.flats, 1)
  assert.equal(s.winRate, 66.7, '平局不计入胜率分母')
  assert.equal(s.avgRet, 2.75)
  assert.equal(s.avgWin, 8)
  assert.equal(s.avgLoss, -5)
  assert.equal(s.payoff, 3.2) // (10+6)/5
  assert.equal(s.avgDays, 12.3)
  assert.equal(s.best, 10)
  assert.equal(s.worst, -5)
  assert.equal(s.compoundPct, 10.77) // 1.10 × 0.95 × 1.06 × 1.00 − 1 = 10.77%
  assert.equal(s.byStance[0].stance, 'wait_pullback', '按区间合计收益排序：等回踩 6% > 回踩到位 5%')
  const bn = s.byStance.find((g) => g.stance === 'buy_now')
  assert.equal(bn.count, 2)
  assert.equal(bn.winRate, 50)
  assert.equal(bn.avgRet, 2.5)
  assert.equal(s.byExit['到期'], 2)
  // 空数据
  const e = summarizeBacktest([])
  assert.equal(e.count, 0)
  assert.equal(e.winRate, null)
  assert.equal(e.avgRet, null)
  assert.deepEqual(e.byStance, [])
  assert.equal(summarizeBacktest(null).count, 0)
})

test('benchmarkReturn：指数同区间涨跌幅；backtestVerdict 结论句', () => {
  const idx = [
    { date: '2026-12-01', close: 100 },
    { date: '2026-12-15', close: 105 },
    { date: '2026-12-31', close: 110 },
  ]
  const b = benchmarkReturn(idx, '2026-12-02', '2026-12-30')
  assert.equal(b.symbol, 'sh000001')
  assert.equal(b.fromDate, '2026-12-01', '取 ≤ 起始日的最近一根')
  assert.equal(b.toDate, '2026-12-31', '取 ≥ 结束日的最近一根')
  assert.equal(b.retPct, 10)
  assert.equal(benchmarkReturn([], '2026-12-01', '2026-12-31'), null)
  assert.equal(benchmarkReturn(idx, '', '').retPct, 10)

  const verdict = backtestVerdict({ count: 5, winRate: 60, avgRet: 3.5, payoff: 1.8, avgDays: 9.5 }, b)
  assert.match(verdict, /历史回测 5 笔：胜率 60%/)
  assert.match(verdict, /同期上证指数 \+10\.00%/)
  assert.match(verdict, /不代表未来/)
})

test('默认信号函数：真实指标能在合成上升趋势上产出计划（与实时页面同一套规则）', () => {
  const base = Date.UTC(2026, 0, 1)
  const bars = Array.from({ length: 130 }, (_, i) => {
    const close = 10 + i * 0.06 + Math.sin(i / 3) * 0.3
    const open = i ? 10 + (i - 1) * 0.06 + Math.sin((i - 1) / 3) * 0.3 : close
    return {
      date: new Date(base + i * 86400000).toISOString().slice(0, 10),
      open,
      close,
      high: Math.max(open, close) * 1.01,
      low: Math.min(open, close) * 0.99,
      volume: 100000,
    }
  })
  const plan = defaultPlanOf(bars, 80)
  assert.ok(plan, '第 80 根处应能算出计划')
  assert.ok(['buy_now', 'wait_pullback', 'left_watch', 'breakout_watch', 'avoid'].includes(plan.stance))
  const { trades, summary } = runBacktest(bars, { warmup: 60 })
  assert.ok(Array.isArray(trades))
  assert.equal(summary.count, trades.length)
  for (const t of trades) {
    assert.ok(t.entryIdx > t.signalIdx, '买入必须在信号日之后（无未来函数）')
    assert.ok(t.exitIdx >= t.entryIdx)
    assert.ok(Number.isFinite(t.retPct))
  }
  assert.equal(BACKTEST_DEFAULTS.horizonDays, 20)
})
