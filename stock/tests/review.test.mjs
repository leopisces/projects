import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluatePrediction, summarizeReviews, suggestAdjustments, buildEquityCurve } from '../src/lib/review.js'

function mkBars(rows) {
  return rows.map(([date, open, close, high, low]) => ({ date, open, close, high, low, volume: 1000 }))
}

const BARS = mkBars([
  ['2026-12-01', 10, 10, 10.1, 9.9],
  ['2026-12-02', 10, 10.2, 10.3, 10.1],
  ['2026-12-03', 10.2, 9.6, 10.25, 9.5],
  ['2026-12-04', 9.6, 10.8, 10.9, 9.6],
  ['2026-12-07', 10.8, 11.4, 11.5, 10.7],
  ['2026-12-08', 11.4, 11.0, 11.45, 10.9],
  ['2026-12-09', 11.0, 11.6, 11.7, 10.95],
])

const PRED = {
  id: 'p1',
  symbol: 'sh600519',
  name: '贵州茅台',
  date: '2026-12-01',
  entryPrice: 10,
  horizonDays: 5,
  targetPrice: 11.5,
  stopPrice: 9.6,
  strategyVersion: 1,
  tags: { strengths: [{ key: 'roe15', label: 'ROE 18%' }], risks: [] },
}

test('到期结算：收益 / 期间最高 / 最大回撤 / 命中目标 / 命中止损 / 胜负', () => {
  const r = evaluatePrediction(PRED, BARS)
  assert.equal(r.status, 'closed')
  assert.equal(r.verdict, 'win')
  assert.equal(r.days, 6)
  assert.equal(r.entry, 10)
  assert.equal(r.lastDate, '2026-12-09')
  assert.equal(r.lastPrice, 11.6)
  assert.equal(r.retPct, 16)
  assert.equal(r.maxGainPct, 17) // 最高 11.7
  assert.equal(r.maxDrawdownPct, -5) // 最低 9.5
  assert.equal(r.hitTarget, true)
  assert.equal(r.hitStop, true)
  assert.equal(r.series.length, 7, '记录日 + 6 个交易日后')
  assert.deepEqual(r.series[0], { date: '2026-12-01', retPct: 0 })
  assert.equal(r.series[r.series.length - 1].retPct, 16)
})

test('未到期：保持 tracking，按最新收盘价算浮动收益', () => {
  const r = evaluatePrediction({ ...PRED, horizonDays: 20 }, BARS)
  assert.equal(r.status, 'open')
  assert.equal(r.verdict, 'tracking')
  assert.equal(r.days, 6)
  assert.equal(r.retPct, 16)
})

test('记录当天还没有后续交易日：days = 0、按最后一根收盘算', () => {
  const r = evaluatePrediction({ ...PRED, date: '2026-12-09', horizonDays: 5 }, BARS)
  assert.equal(r.status, 'open')
  assert.equal(r.days, 0)
  assert.equal(r.lastPrice, 11.6)
  assert.equal(r.retPct, 16)
  assert.deepEqual(r.series, [{ date: '2026-12-09', retPct: 0 }])
})

test('没填记录价：退回记录日之后第一根的收盘价', () => {
  const r = evaluatePrediction({ ...PRED, entryPrice: null }, BARS)
  assert.equal(r.entry, 10.2)
  assert.equal(r.retPct, 13.73)
})

test('没有 K 线 / 记录不完整：status = nodata，不抛错', () => {
  const a = evaluatePrediction(PRED, [])
  assert.equal(a.status, 'nodata')
  assert.equal(a.verdict, 'nodata')
  assert.match(a.reason, /K 线/)
  const b = evaluatePrediction({ ...PRED, symbol: '' }, BARS)
  assert.equal(b.status, 'nodata')
  const c = evaluatePrediction(null, BARS)
  assert.equal(c.status, 'nodata')
})

test('结算判负与持平', () => {
  const loss = evaluatePrediction({ ...PRED, entryPrice: 12 }, BARS)
  assert.equal(loss.verdict, 'loss')
  assert.ok(loss.retPct < 0)
  const flat = evaluatePrediction({ ...PRED, entryPrice: 11.6 }, BARS)
  assert.equal(flat.retPct, 0)
  assert.equal(flat.verdict, 'flat')
})

const ev = (o) => ({
  id: 'x',
  symbol: 'sh600000',
  date: '2026-12-01',
  horizonDays: 5,
  strategyVersion: 1,
  tags: { strengths: [], risks: [] },
  status: 'closed',
  verdict: 'win',
  retPct: 10,
  maxGainPct: 12,
  maxDrawdownPct: -3,
  hitTarget: false,
  hitStop: false,
  series: [],
  ...o,
})

test('汇总：胜率 / 平均收益 / 中位 / 盈亏比 / 回撤 / 按版本 / 按标签归因', () => {
  const evals = [
    ev({ id: 'a', verdict: 'win', retPct: 10, tags: { strengths: [{ key: 'roe15', label: 'ROE 18%' }], risks: [] } }),
    ev({ id: 'b', verdict: 'win', retPct: 5, tags: { strengths: [{ key: 'roe15', label: 'ROE 20%' }], risks: [{ key: 'pe35', label: 'PE 偏高 40' }] } }),
    ev({ id: 'c', verdict: 'loss', retPct: -4, tags: { strengths: [], risks: [{ key: 'pe35', label: 'PE 偏高 50' }] } }),
    ev({ id: 'd', status: 'open', verdict: 'tracking', retPct: 3, strategyVersion: 2, tags: { strengths: [{ key: 'div2', label: '股息 3.1%' }], risks: [] } }),
  ]
  const s = summarizeReviews(evals)
  assert.equal(s.total, 4)
  assert.equal(s.closed, 3)
  assert.equal(s.open, 1)
  assert.equal(s.wins, 2)
  assert.equal(s.losses, 1)
  assert.equal(s.winRate, 66.7)
  assert.equal(s.avgRet, 3.67)
  assert.equal(s.medianRet, 5)
  assert.equal(s.avgWin, 7.5)
  assert.equal(s.avgLoss, -4)
  assert.equal(s.payoff, 3.75)
  assert.equal(s.avgMaxDrawdown, -3)
  assert.equal(s.openAvgRet, 3)
  assert.equal(s.best, 10)
  assert.equal(s.worst, -4)

  const v1 = s.byVersion.find((v) => v.version === 1)
  const v2 = s.byVersion.find((v) => v.version === 2)
  assert.equal(v1.closed, 3)
  assert.equal(v1.winRate, 66.7)
  assert.equal(v1.avgRet, 3.67)
  assert.equal(v2.open, 1)
  assert.equal(v2.closed, 0)
  assert.equal(v2.winRate, null)
  assert.equal(v2.openAvgRet, 3)

  const roe = s.byTag.find((t) => t.key === 'roe15')
  assert.equal(roe.kind, 'strength')
  assert.equal(roe.total, 2)
  assert.equal(roe.closed, 2)
  assert.equal(roe.winRate, 100)
  assert.equal(roe.avgRet, 7.5)
  assert.equal(roe.label, 'ROE 18%', '标签按 key 聚合，label 取第一次出现的')

  const pe = s.byTag.find((t) => t.key === 'pe35')
  assert.equal(pe.kind, 'risk')
  assert.equal(pe.closed, 2)
  assert.equal(pe.winRate, 50)
  assert.equal(pe.avgRet, 0.5)

  const div = s.byTag.find((t) => t.key === 'div2')
  assert.equal(div.closed, 0)
  assert.equal(div.winRate, null)
})

test('汇总空数据不炸', () => {
  const s = summarizeReviews([])
  assert.equal(s.total, 0)
  assert.equal(s.winRate, null)
  assert.equal(s.avgRet, null)
  assert.deepEqual(s.byVersion, [])
  assert.deepEqual(s.byTag, [])
  assert.equal(summarizeReviews(null).total, 0)
})

test('校准建议：样本不足时先提示积累样本', () => {
  const s = summarizeReviews([ev({ id: 'a' })])
  const tips = suggestAdjustments(s, { version: 2 })
  assert.ok(tips.some((t) => /已结算样本只有 1 个/.test(t)))
  assert.ok(tips.some((t) => /v2/.test(t)))
})

test('校准建议：风险标签胜率低 → 建议更严格排除；优势标签有效 → 保持/提高权重', () => {
  const evals = [
    ev({ id: 'a', verdict: 'win', retPct: 8, tags: { strengths: [{ key: 'roe15', label: 'ROE 18%' }], risks: [] } }),
    ev({ id: 'b', verdict: 'win', retPct: 6, tags: { strengths: [{ key: 'roe15', label: 'ROE 20%' }], risks: [] } }),
    ev({ id: 'c', verdict: 'win', retPct: 9, tags: { strengths: [{ key: 'roe15', label: 'ROE 22%' }], risks: [] } }),
    ev({ id: 'd', verdict: 'loss', retPct: -5, tags: { strengths: [], risks: [{ key: 'heat50', label: '60日 +60% 偏热' }] } }),
    ev({ id: 'e', verdict: 'loss', retPct: -3, tags: { strengths: [], risks: [{ key: 'heat50', label: '60日 +55% 偏热' }] } }),
    ev({ id: 'f', verdict: 'loss', retPct: -4, tags: { strengths: [], risks: [{ key: 'heat50', label: '60日 +70% 偏热' }] } }),
  ]
  const stats = summarizeReviews(evals)
  const tips = suggestAdjustments(stats, { version: 1 })
  assert.ok(tips.some((t) => /「60日 \+60% 偏热」/.test(t) && /排除/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /「ROE 18%」/.test(t) && /权重/.test(t)), JSON.stringify(tips))
})

test('校准建议：整体胜率低 / 回撤大 / 盈亏比 < 1 分别出提示', () => {
  const mk = (verdict, retPct, drawdown) => ev({ id: Math.random().toString(16), verdict, retPct, maxDrawdownPct: drawdown })
  const stats = summarizeReviews([
    mk('loss', -2, -20),
    mk('loss', -3, -22),
    mk('loss', -1, -18),
    mk('win', 2, -16),
    mk('win', 1, -17),
    mk('loss', -2, -21),
  ])
  const tips = suggestAdjustments(stats, { version: 1 })
  assert.ok(tips.some((t) => /整体胜率 33.3% 偏低/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /平均最大回撤 -19%|平均最大回撤 -19/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /盈亏比/.test(t)), JSON.stringify(tips))
})

test('校准建议：没有失效信号时给「保持」', () => {
  const evals = Array.from({ length: 6 }, (_, i) => ev({ id: 'ok' + i, verdict: 'win', retPct: 6 + i, maxDrawdownPct: -4 }))
  const tips = suggestAdjustments(summarizeReviews(evals), { version: 1 })
  assert.ok(tips.some((t) => /没有明显失效信号/.test(t)), JSON.stringify(tips))
})

test('等权跟投曲线：按日期取所有在跟踪预测的平均收益', () => {
  const curve = buildEquityCurve([
    { series: [{ date: '2026-12-01', retPct: 0 }, { date: '2026-12-02', retPct: 2 }, { date: '2026-12-03', retPct: 4 }] },
    { series: [{ date: '2026-12-02', retPct: 0 }, { date: '2026-12-03', retPct: -2 }] },
  ])
  assert.deepEqual(curve, [
    { date: '2026-12-01', retPct: 0, active: 1 },
    { date: '2026-12-02', retPct: 1, active: 2 },
    { date: '2026-12-03', retPct: 1, active: 2 },
  ])
  assert.deepEqual(buildEquityCurve([]), [])
  assert.deepEqual(buildEquityCurve([{ series: [] }, {}]), [])
})

test('评估结果能直接喂给汇总：端到端一条预测闭环', () => {
  const e = evaluatePrediction(PRED, BARS)
  const s = summarizeReviews([e])
  assert.equal(s.closed, 1)
  assert.equal(s.winRate, 100)
  assert.equal(s.avgRet, 16)
  assert.equal(s.byTag[0].key, 'roe15')
  const curve = buildEquityCurve([e])
  assert.ok(curve.length >= 2)
  assert.equal(curve[curve.length - 1].retPct, 16)
})
