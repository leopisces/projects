// 未来走势判断（预测）+ 购买价值判断 + 偏差复盘 + 系统自进化
import test from 'node:test'
import assert from 'node:assert/strict'

const { forecastTrend, judgeBuyValue, normalizeForecast, normalizeBuyValue } = await import('../src/lib/forecast.js')
const { evolveStrategy, EVOLVE_DEFAULTS } = await import('../src/lib/evolve.js')
const { evaluatePrediction, summarizeReviews, suggestAdjustments } = await import('../src/lib/review.js')
const { DEFAULT_STRATEGY, normalizeStrategy } = await import('../src/lib/screen.js')
const { normalizePrediction, normalizeState } = await import('../src/lib/persist.js')

const techOf = (over = {}) => ({ ok: true, price: 10, trend: 'up', biasScore: 40, chg60: 12, rsi: 55, atrPct: 2, ...over })
const rowOf = (score = 80, price = 10) => ({ price, score: { total: score } })

test('未来走势判断：评分高 + 上升趋势 + 技术偏多 → 偏多，预期收益 = 各项之和；区间 ≈ ±ATR×0.7×√20', () => {
  const f = forecastTrend({ row: rowOf(80), tech: techOf() })
  assert.equal(f.ok, true)
  // 因子 3.6 + 趋势 2.5 + 技术倾向 1.2 + 动量 0.6 + 过热 0 = 7.9
  assert.equal(f.expectedReturnPct, 7.9)
  assert.equal(f.volPct, 6.26) // round2(2 × 0.7 × √20) = 6.26
  assert.equal(f.lowPct, 1.64)
  assert.equal(f.highPct, 14.16)
  assert.equal(f.direction, 'up')
  assert.equal(f.directionLabel, '偏多')
  assert.ok(f.upProb > 85 && f.upProb < 95, `上涨概率 ${f.upProb}`)
  assert.equal(f.horizonDays, 20)
  assert.equal(f.drivers.length, 5, '5 个判断项：评分 / 趋势 / 技术倾向 / 动量 / 过热')
  assert.match(f.summary, /未来 20 个交易日偏多/)
})

test('未来走势判断：评分低 + 空头排列 + 技术偏空 → 偏空；短期偏热扣分；缺价格返回 ok:false', () => {
  const bear = forecastTrend({ row: rowOf(30), tech: techOf({ trend: 'down', biasScore: -40, chg60: -20, rsi: 45 }) })
  assert.equal(bear.direction, 'down')
  assert.equal(bear.expectedReturnPct, -8.6) // −2.4 − 4 − 1.2 − 1
  assert.ok(bear.upProb < 15, `上涨概率 ${bear.upProb}`)
  assert.equal(bear.directionLabel, '偏空')

  const hot = forecastTrend({ row: rowOf(80), tech: techOf({ rsi: 75 }) })
  assert.equal(hot.drivers.find((d) => d.key === 'heat').contribPct, -3, 'RSI 75 过热 → −3%')
  assert.equal(hot.expectedReturnPct, 4.9)

  const none = forecastTrend({ row: {}, tech: null })
  assert.equal(none.ok, false)
  assert.match(none.reason, /没有价格/)
})

test('走势判断的预测校准（自进化）：biasPct 直接修正预期收益，rangeScale 放大区间', () => {
  const base = forecastTrend({ row: rowOf(80), tech: techOf() })
  const cal = forecastTrend({ row: rowOf(80), tech: techOf(), calibration: { biasPct: -5, rangeScale: 1.5 } })
  assert.equal(cal.expectedReturnPct, 2.9, '7.9 − 5')
  assert.equal(cal.volPct, 9.39, '6.26 × 1.5')
  assert.ok(cal.drivers.some((d) => d.key === 'calibration' && d.contribPct === -5))
  assert.ok(cal.drivers.some((d) => d.key === 'rangeScale'))
  assert.notEqual(cal.expectedReturnPct, base.expectedReturnPct)
  // 校准值夹在 ±15 / 0.6~2.5
  const extreme = forecastTrend({ row: rowOf(80), tech: techOf(), calibration: { biasPct: -999, rangeScale: 99 } })
  assert.equal(extreme.expectedReturnPct, 7.9 - 15)
  assert.equal(extreme.volPct, Math.round(6.261 * 2.5 * 100) / 100)
})

test('购买价值：方向偏多 + 期望值 ≥ 2% + 盈亏比 ≥ 1.5 → 值得买入；偏空 / 期望值 ≤ 0 → 不值得；其余观察', () => {
  const f = { ok: true, direction: 'up', directionLabel: '偏多', horizonDays: 20, upProb: 70, expectedReturnPct: 8, price: 10, expectedPrice: 10.8 }
  const plan = { targets: [11.5], stopLoss: 9.2 }
  const worth = judgeBuyValue({ forecast: f, plan, price: 10 })
  assert.equal(worth.verdict, 'worth')
  assert.equal(worth.upsidePct, 15)
  assert.equal(worth.downsidePct, 8)
  assert.equal(worth.evPct, 8.1) // 0.7×15 − 0.3×8
  assert.equal(worth.rewardRisk, 1.88)
  assert.match(worth.reason, /值得买入/)

  const down = judgeBuyValue({ forecast: { ...f, direction: 'down', directionLabel: '偏空', expectedReturnPct: -6 }, plan, price: 10 })
  assert.equal(down.verdict, 'avoid')
  assert.match(down.reason, /偏空/)

  const badOdds = judgeBuyValue({ forecast: { ...f, upProb: 20, expectedReturnPct: 1 }, plan: { targets: [10.3], stopLoss: 9 }, price: 10 })
  assert.equal(badOdds.verdict, 'avoid', '期望值 ≤ 0 → 不值得')
  assert.ok(badOdds.evPct <= 0)

  const watch = judgeBuyValue({ forecast: { ...f, upProb: 55, expectedReturnPct: 2 }, plan: { targets: [10.2], stopLoss: 9.9 }, price: 10 })
  assert.equal(watch.verdict, 'watch', '期望值正但赔率不够 → 观察')
})

test('持久化归一：走势判断 / 购买价值坏数据丢字段不抛错', () => {
  assert.equal(normalizeForecast(null), null)
  assert.equal(normalizeForecast({ direction: 'up' }), null, '缺预期收益 → null')
  const f = normalizeForecast({ direction: 'up', expectedReturnPct: 8.123, volPct: 6, upProb: 75.55, horizonDays: 20 })
  assert.equal(f.expectedReturnPct, 8.12)
  assert.equal(f.lowPct, 2.12, '缺 lowPct → 用 预期 − 波动')
  assert.equal(f.highPct, 14.12)
  assert.equal(f.upProb, 75.6)
  assert.equal(normalizeBuyValue({ verdict: 'nope' }), null)
  assert.equal(normalizeBuyValue({ verdict: 'worth', evPct: 8.1 }).verdictLabel, '值得买入')

  const pred = normalizePrediction({
    symbol: 'sh600519', entryPrice: 10, date: '2026-12-31', forecast: f, buyValue: { verdict: 'worth', evPct: 8.1 },
  })
  assert.equal(pred.forecast.direction, 'up')
  assert.equal(pred.buyValue.verdict, 'worth')
  // 老记录没有 forecast / buyValue → null
  const old = normalizePrediction({ symbol: 'sh600519', entryPrice: 10, date: '2026-12-31' })
  assert.equal(old.forecast, null)
  assert.equal(old.buyValue, null)
})

test('偏差（实际 − 预测）：到期结算算 errPct / 方向是否命中 / 是否落在预期区间', () => {
  const bars = [
    ['2026-12-01', 10], ['2026-12-02', 10.2], ['2026-12-03', 9.6], ['2026-12-04', 10.8],
    ['2026-12-07', 11.4], ['2026-12-08', 11.0], ['2026-12-09', 11.6],
  ].map(([date, close]) => ({ date, open: close, close, high: close + 0.1, low: close - 0.1, volume: 1000 }))
  const pred = {
    id: 'p1', symbol: 'sh600519', date: '2026-12-01', entryPrice: 10, horizonDays: 5, strategyVersion: 1,
    forecast: { direction: 'up', expectedReturnPct: 8, volPct: 6, lowPct: 2, highPct: 14, upProb: 75, horizonDays: 20 },
  }
  const ev = evaluatePrediction(pred, bars)
  assert.equal(ev.status, 'closed')
  assert.equal(ev.retPct, 16)
  assert.equal(ev.deviation.expectedRetPct, 8)
  assert.equal(ev.deviation.actualRetPct, 16)
  assert.equal(ev.deviation.errPct, 8, '实际 16% − 预测 8% = +8%')
  assert.equal(ev.deviation.directionHit, true, '预测偏多、实际涨 → 方向命中')
  assert.equal(ev.deviation.inRange, false, '16% 超出 [2%, 14%] 区间')

  // 预测偏空但实际大涨 → 方向看错
  const wrong = evaluatePrediction({ ...pred, forecast: { direction: 'down', expectedReturnPct: -5, volPct: 6, lowPct: -11, highPct: 1, upProb: 20, horizonDays: 20 } }, bars)
  assert.equal(wrong.deviation.directionHit, false)
  assert.equal(wrong.deviation.errPct, 21)
  assert.equal(wrong.deviation.inRange, false)

  // 没有走势判断的老预测 → deviation null
  const plain = evaluatePrediction({ ...pred, forecast: null }, bars)
  assert.equal(plain.deviation, null)
})

test('偏差汇总 + 校准建议：预测偏乐观 / 方向命中率低 / 区间太窄 各出对应建议', () => {
  const mk = (id, expected, actual, direction = 'up') => ({
    id, status: 'closed', verdict: actual > 0 ? 'win' : 'loss', retPct: actual, maxDrawdownPct: -5, strategyVersion: 1,
    forecast: { direction, expectedReturnPct: expected, volPct: 5, lowPct: expected - 5, highPct: expected + 5, upProb: 70, horizonDays: 20 },
    deviation: { expectedRetPct: expected, actualRetPct: actual, errPct: Math.round((actual - expected) * 100) / 100, directionHit: direction === 'up' ? actual > 0 : actual < 0, inRange: actual >= expected - 5 && actual <= expected + 5 },
  })
  const evals = [1, 2, 3, 4, 5].map((i) => mk('o' + i, 8, 2)) // 预测 +8%，实际都只有 +2% → 偏差 −6%，全在预测区间 [3,13] 之外但方向都对
  const s = summarizeReviews(evals)
  assert.equal(s.forecast.n, 5)
  assert.equal(s.forecast.avgExpected, 8)
  assert.equal(s.forecast.avgActual, 2)
  assert.equal(s.forecast.avgErr, -6, '平均偏差 −6%（实际低于预测）')
  assert.equal(s.forecast.bias, 'optimistic')
  assert.match(s.forecast.biasLabel, /偏乐观/)
  assert.equal(s.forecast.directionHitRate, 100)
  assert.equal(s.forecast.rangeCoverRate, 0, '实际 2% 在 [3, 13] 之外 → 区间覆盖率 0%')

  const tips = suggestAdjustments(s, { version: 1 })
  assert.ok(tips.some((t) => /预测偏差 -6%/.test(t) && /偏乐观/.test(t) && /打折/.test(t)), JSON.stringify(tips))

  // 方向命中率低 + 区间覆盖率低
  const bad = summarizeReviews([
    { ...mk('a', 8, -3), deviation: { expectedRetPct: 8, actualRetPct: -3, errPct: -11, directionHit: false, inRange: false } },
    { ...mk('b', 8, -4), deviation: { expectedRetPct: 8, actualRetPct: -4, errPct: -12, directionHit: false, inRange: false } },
    { ...mk('c', 8, -2), deviation: { expectedRetPct: 8, actualRetPct: -2, errPct: -10, directionHit: false, inRange: false } },
    { ...mk('d', 8, 1), deviation: { expectedRetPct: 8, actualRetPct: 1, errPct: -7, directionHit: true, inRange: false } },
    { ...mk('e', 8, 0), deviation: { expectedRetPct: 8, actualRetPct: 0, errPct: -8, directionHit: false, inRange: false } },
  ])
  const tips2 = suggestAdjustments(bad, { version: 1 })
  assert.ok(tips2.some((t) => /方向命中率 20% 偏低/.test(t)), JSON.stringify(tips2))
  assert.ok(tips2.some((t) => /实际走势只有 0% 落在预期区间内/.test(t)), JSON.stringify(tips2))
})

test('系统自进化：没有样本 / 没有触发 → changed:false（不升版本）', () => {
  const none = evolveStrategy(DEFAULT_STRATEGY, { reviews: summarizeReviews([]), paper: { filledCount: 0, byStance: [] } })
  assert.equal(none.changed, false)
  assert.equal(none.note, '')
  assert.deepEqual(none.changes, [])

  // 有 5 个样本但一切正常 → 不改
  const good = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 8, winRate: 60, payoff: 1.6, avgMaxDrawdown: -6, byTag: [], forecast: { n: 8, avgErr: 0.5, directionHitRate: 68, rangeCoverRate: 72 } },
    paper: { filledCount: 5, byStance: [{ closed: 4, wins: 2, losses: 2, totalPnl: 50 }] },
  })
  assert.equal(good.changed, false)
})

test('系统自进化：预测偏差 → 校准 biasPct（阻尼 50%），区间不够 → 放大 rangeScale，偏保守 → 放宽 PE', () => {
  // 预测偏乐观：平均偏差 −6 → biasPct = −3
  const r1 = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8, byTag: [], forecast: { n: 6, avgErr: -6, directionHitRate: 65, rangeCoverRate: 70 } },
  })
  assert.equal(r1.changed, true)
  const biasChange = r1.changes.find((c) => c.field === 'calibration.biasPct')
  assert.equal(biasChange.from, 0)
  assert.equal(biasChange.to, -3)
  assert.equal(r1.strategy.calibration.biasPct, -3)
  assert.match(r1.note, /系统自进化/)

  // 区间覆盖率 50% < 60 → rangeScale ×1.2
  const r2 = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8, byTag: [], forecast: { n: 6, avgErr: 0, directionHitRate: 65, rangeCoverRate: 50 } },
  })
  assert.equal(r2.strategy.calibration.rangeScale, 1.2)
  assert.ok(r2.changes.some((c) => c.field === 'calibration.rangeScale' && c.to === 1.2))

  // 预测偏保守（+6%）+ 方向命中率高 → maxPe 35 → 37
  const r3 = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8, byTag: [], forecast: { n: 6, avgErr: 6, directionHitRate: 70, rangeCoverRate: 70 } },
  })
  assert.equal(r3.strategy.thresholds.maxPe, 37)
  assert.ok(r3.changes.some((c) => c.field === 'thresholds.maxPe' && /偏保守/.test(c.reason)))

  // 多次进化：biasPct 不会超过 ±15，rangeScale 不会超过 2.5
  let s = { ...DEFAULT_STRATEGY, calibration: { biasPct: 14, rangeScale: 2.4 } }
  const extreme = evolveStrategy(s, {
    reviews: { closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8, byTag: [], forecast: { n: 6, avgErr: 10, directionHitRate: 70, rangeCoverRate: 50 } },
  })
  assert.equal(extreme.strategy.calibration.biasPct, 15)
  assert.equal(extreme.strategy.calibration.rangeScale, 2.5)
})

test('系统自进化：方向命中率低 / 盈亏比 < 1 → 趋势权重降（挪给质量 / 红利）；胜率低 / 回撤大 → 门槛收紧', () => {
  const r1 = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 6, winRate: 55, payoff: 0.8, avgMaxDrawdown: -8, byTag: [], forecast: { n: 6, avgErr: 0, directionHitRate: 40, rangeCoverRate: 70 } },
  })
  assert.equal(r1.strategy.weights.trend, 11, '趋势 15 − 2（方向命中率低）− 2（盈亏比 < 1）= 11')
  assert.equal(r1.strategy.weights.quality, 32)
  assert.equal(r1.strategy.weights.dividend, 17)
  const total = Object.values(r1.strategy.weights).reduce((a, b) => a + b, 0)
  assert.equal(total, 100, '权重总和守恒 100')

  const r2 = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 6, winRate: 30, payoff: 1.5, avgMaxDrawdown: -20, byTag: [], forecast: { n: 0, avgErr: null, directionHitRate: null, rangeCoverRate: null } },
  })
  assert.equal(r2.strategy.thresholds.minRoe, 13, '胜率 30% → ROE 门槛 +1')
  assert.equal(r2.strategy.thresholds.maxPe, 33, '胜率 30% → PE 上限 −2')
  assert.equal(r2.strategy.thresholds.minDivYield, 1.5, '回撤 −20% → 股息率门槛 +0.5')

  // 每次最多 4 项改动
  const capped = evolveStrategy({ ...DEFAULT_STRATEGY, weights: { quality: 20, growth: 10, value: 20, dividend: 10, trend: 40 } }, {
    reviews: {
      closed: 8, winRate: 30, payoff: 0.5, avgMaxDrawdown: -25,
      byTag: [
        { kind: 'strength', key: 'roe15', label: 'ROE 18%', closed: 4, winRate: 70, avgRet: 6 },
        { kind: 'risk', key: 'pb5', label: 'PB 偏高 6', closed: 4, winRate: 20, avgRet: -4 },
      ],
      forecast: { n: 8, avgErr: -6, directionHitRate: 40, rangeCoverRate: 50 },
    },
  })
  assert.equal(capped.changes.length, EVOLVE_DEFAULTS.maxChanges, '触发一堆规则也只改 4 项')
})

test('系统自进化：因子的优势标签 → 对应权重 +2；风险标签 → 权重 −2 或收紧对应门槛', () => {
  const strong = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: {
      closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8,
      byTag: [{ kind: 'strength', key: 'div2', label: '股息 3.2%', closed: 4, winRate: 75, avgRet: 5 }],
      forecast: { n: 0, avgErr: null, directionHitRate: null, rangeCoverRate: null },
    },
  })
  assert.ok(strong.changes.some((c) => c.field === 'weights.dividend' && /优势标签/.test(c.reason)), JSON.stringify(strong.changes))
  assert.equal(strong.strategy.weights.dividend, 17, '红利 15 + 2')

  const risky = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: {
      closed: 6, winRate: 55, payoff: 1.5, avgMaxDrawdown: -8,
      byTag: [{ kind: 'risk', key: 'pb5', label: 'PB 偏高 6', closed: 4, winRate: 20, avgRet: -4 }],
      forecast: { n: 0, avgErr: null, directionHitRate: null, rangeCoverRate: null },
    },
  })
  assert.equal(risky.strategy.thresholds.maxPb, 7.5, '风险标签 PB 偏高 → maxPb 8 → 7.5')
  assert.ok(risky.changes.some((c) => c.field === 'thresholds.maxPb'))
})

test('系统自进化：模拟账户反馈（亏钱 → 门槛再收紧；赚钱且胜率 ≥ 60% → 小幅放宽股息门槛）', () => {
  const lose = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 0, byTag: [], forecast: { n: 0 } },
    paper: { filledCount: 4, byStance: [{ closed: 3, wins: 1, losses: 2, totalPnl: -500 }] },
  })
  assert.equal(lose.strategy.thresholds.minRoe, 13, '模拟账户亏钱 → ROE 门槛 +1')
  assert.ok(lose.changes.some((c) => /模拟反馈亏钱/.test(c.reason)))

  const win = evolveStrategy(DEFAULT_STRATEGY, {
    reviews: { closed: 0, byTag: [], forecast: { n: 0 } },
    paper: { filledCount: 4, byStance: [{ closed: 3, wins: 2, losses: 1, totalPnl: 800 }] },
  })
  assert.equal(win.strategy.thresholds.minDivYield, 0.5, '模拟账户赚钱 → 股息门槛 1 → 0.5')
})

test('策略校准字段：normalizeStrategy 带默认 calibration（biasPct 0 / rangeScale 1），越界被夹住', () => {
  const s = normalizeStrategy({})
  assert.deepEqual(s.calibration, { biasPct: 0, rangeScale: 1 })
  const clamped = normalizeStrategy({ calibration: { biasPct: 99, rangeScale: 9 } })
  assert.equal(clamped.calibration.biasPct, 15)
  assert.equal(clamped.calibration.rangeScale, 2.5)
  // 自进化状态：默认开
  const st = normalizeState({})
  assert.equal(st.autoEvolve.enabled, true)
  assert.deepEqual(st.autoEvolve.log, [])
  assert.equal(normalizeState({ autoEvolve: { enabled: false, lastRunDate: '2026-12-31' } }).autoEvolve.enabled, false)
})
