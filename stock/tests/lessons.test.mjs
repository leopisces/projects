import test from 'node:test'
import assert from 'node:assert/strict'
import { collectFailures, summarizeFailures, deriveLessons, failureDigest, failureRate } from '../src/lib/lessons.js'

const predLoss = { symbol: 'sh600000', name: '甲', status: 'closed', verdict: 'loss', retPct: -6.5, lastDate: '2026-12-20', days: 20, tags: { strengths: [{ key: 'roe15', label: 'ROE 18%' }], risks: [{ key: 'heat50', label: '60日 +60% 偏热' }] } }
const predOpenRed = { symbol: 'sh600001', name: '乙', status: 'open', verdict: 'tracking', retPct: -7.2, date: '2026-12-25', lastDate: '2026-12-31', days: 5, tags: { strengths: [], risks: [] } }
const predWin = { symbol: 'sh600002', name: '丙', status: 'closed', verdict: 'win', retPct: 12, days: 20, tags: { strengths: [], risks: [] } }
const predSmallOpen = { symbol: 'sh600003', name: '丁', status: 'open', verdict: 'tracking', retPct: -2, days: 3, tags: { strengths: [], risks: [] } }

test('collectFailures：预测台账取「到期亏损」和「跟踪浮亏 ≥ 5%」，不取盈利/小浮亏', () => {
  const list = collectFailures({ predictions: [predLoss, predOpenRed, predWin, predSmallOpen] })
  assert.equal(list.length, 2)
  assert.equal(list[0].symbol, 'sh600001', '按亏损幅度升序：-7.2 排在 -6.5 前面')
  const syms = list.map((f) => f.symbol)
  assert.ok(syms.includes('sh600000') && syms.includes('sh600001'))
  assert.ok(!syms.includes('sh600002') && !syms.includes('sh600003'))
  const a = list.find((f) => f.symbol === 'sh600001')
  assert.equal(a.reason, '跟踪中浮亏 ≥ 5%')
  assert.equal(a.source, '预测台账')
  const b = list.find((f) => f.symbol === 'sh600000')
  assert.equal(b.reason, '到期结算亏损')
  assert.ok(b.tags.includes('60日 +60% 偏热'), '要把风险标签带出来')
})

test('collectFailures：模拟账户已清仓亏损 + 历史回测亏损交易（带退出原因/时机）', () => {
  const list = collectFailures({
    paperView: { rows: [{ symbol: 'sh600010', name: '戊', realized: -520.5, cost: 50000, lastDate: '2026-12-28' }, { symbol: 'sh600011', name: '己', realized: 800, cost: 50000 }] },
    backtestTrades: [
      { symbol: 'sh600020', name: '庚', retPct: -8.2, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破', days: 4, exitDate: '2026-11-10' },
      { symbol: 'sh600021', name: '辛', retPct: -3.1, exitReason: '到期', stance: 'wait_pullback', stanceLabel: '等回踩', days: 20, exitDate: '2026-11-20' },
      { symbol: 'sh600022', name: '壬', retPct: 9.5, exitReason: '到目标2', stance: 'buy_now', stanceLabel: '回踩到位 · 可分批', days: 8, exitDate: '2026-11-30' },
    ],
  })
  assert.equal(list.length, 3, '模拟 1 亏 + 回测 2 亏；盈利的不算')
  const paper = list.find((f) => f.source === '模拟账户')
  assert.equal(paper.pnl, -520.5)
  assert.ok(paper.lossPct < 0)
  assert.ok(paper.reason.includes('已清仓亏损'))
  const bt = list.filter((f) => f.source === '历史回测')
  assert.equal(bt.length, 2)
  assert.equal(bt.find((f) => f.symbol === 'sh600020').reason, '退出：止损')
  assert.equal(bt.find((f) => f.symbol === 'sh600020').stanceLabel, '等突破')
  assert.equal(bt.find((f) => f.symbol === 'sh600021').days, 20)
  // 按亏损幅度升序（最亏的在前）
  const pcts = list.map((f) => f.lossPct)
  assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b))
})

test('summarizeFailures：按来源 / 退出原因 / 时机 / 标签归因', () => {
  const failures = collectFailures({
    predictions: [predLoss],
    backtestTrades: [
      { symbol: 'sh600020', name: '庚', retPct: -8.2, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破', days: 4, exitDate: '2026-11-10' },
      { symbol: 'sh600021', name: '辛', retPct: -4.1, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破', days: 6, exitDate: '2026-11-20' },
      { symbol: 'sh600022', name: '壬', retPct: -3.1, exitReason: '到期', stance: 'wait_pullback', stanceLabel: '等回踩', days: 20, exitDate: '2026-11-30' },
    ],
  })
  const s = summarizeFailures(failures)
  assert.equal(s.count, 4)
  assert.equal(s.bySource['预测台账'], 1)
  assert.equal(s.bySource['历史回测'], 3)
  assert.equal(s.byReason['退出：止损'], 2)
  assert.equal(s.byReason['退出：到期'], 1)
  assert.equal(s.worst.lossPct, -8.2)
  assert.ok(Math.abs(s.avgLossPct - (-6.5 - 8.2 - 4.1 - 3.1) / 4) < 0.01)
  assert.equal(s.byStance[0].stance, 'breakout_watch', '亏得最多的时机排最前')
  assert.equal(s.byStance[0].count, 2)
  assert.equal(s.byStance[0].sumPct, -12.3)
  const tag = s.byTag.find((t) => t.label === '60日 +60% 偏热')
  assert.equal(tag.count, 1)
  assert.equal(tag.sumPct, -6.5)
  // 空
  const empty = summarizeFailures([])
  assert.equal(empty.count, 0)
  assert.equal(empty.worst, null)
  assert.equal(empty.avgLossPct, null)
  assert.equal(summarizeFailures(null).count, 0)
})

test('deriveLessons：无失败 / 样本不足 / 归因结论（时机、止损、到期、标签）', () => {
  // 无失败
  assert.match(deriveLessons(summarizeFailures([]))[0], /没有失败样本/)

  // 样本不足
  const few = deriveLessons(summarizeFailures(collectFailures({ predictions: [predLoss] })))
  assert.ok(few.some((t) => /< 3/.test(t)), JSON.stringify(few))
  assert.ok(few.some((t) => /亏得最多的一笔/.test(t) && /甲/.test(t)), JSON.stringify(few))

  // 足够样本：等突破 2 笔亏损 + 2 笔止损 + 偏热标签（2 笔）
  const predLoss2 = { ...predLoss, symbol: 'sh600003', name: '子', retPct: -5.5 }
  const failures = collectFailures({
    predictions: [predLoss, predLoss2],
    backtestTrades: [
      { symbol: 'sh600020', name: '庚', retPct: -8.2, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破', days: 4, exitDate: '2026-11-10' },
      { symbol: 'sh600021', name: '辛', retPct: -4.1, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破', days: 6, exitDate: '2026-11-20' },
      { symbol: 'sh600022', name: '壬', retPct: -3.1, exitReason: '到期', stance: 'wait_pullback', stanceLabel: '等回踩', days: 20, exitDate: '2026-11-30' },
      { symbol: 'sh600023', name: '癸', retPct: -3.5, exitReason: '到期', stance: 'wait_pullback', stanceLabel: '等回踩', days: 20, exitDate: '2026-12-02' },
    ],
  })
  const tips = deriveLessons(summarizeFailures(failures))
  assert.ok(tips.some((t) => /「等突破」出了 2 笔亏损/.test(t) && /收紧/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /2 笔亏损是「止损」出局/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /笔亏损是「到期」离场/.test(t)), JSON.stringify(tips))
  assert.ok(tips.some((t) => /带「60日 \+60% 偏热」标签的失败 2 笔/.test(t)), JSON.stringify(tips))
  for (const t of tips) assert.ok(typeof t === 'string' && t.length > 10)
})

test('failureDigest 一步到位 + failureRate', () => {
  const digest = failureDigest({ predictions: [predLoss], backtestTrades: [{ symbol: 'sh600020', name: '庚', retPct: -8.2, exitReason: '止损', stance: 'breakout_watch', stanceLabel: '等突破' }] })
  assert.equal(digest.failures.length, 2)
  assert.equal(digest.summary.count, 2)
  assert.ok(Array.isArray(digest.lessons) && digest.lessons.length >= 1)
  assert.equal(failureDigest().summary.count, 0)
  assert.equal(failureRate(2, 10), 20)
  assert.equal(failureRate(0, 0), null)
})


test('教训不冤杀：某时机「总体」还是赚钱的（stanceOverall.sumRet > 0）→ 不因亏损单说它不赚钱', () => {
  const failures = collectFailures({
    backtestTrades: [
      { symbol: 'sh600020', name: '庚', retPct: -8.2, exitReason: '止损', stance: 'wait_pullback', stanceLabel: '等回踩', days: 4, exitDate: '2026-11-10' },
      { symbol: 'sh600021', name: '辛', retPct: -4.1, exitReason: '到期', stance: 'wait_pullback', stanceLabel: '等回踩', days: 20, exitDate: '2026-11-20' },
      { symbol: 'sh600022', name: '壬', retPct: -6.1, exitReason: '止损', stance: 'left_watch', stanceLabel: '震荡超跌 · 轻仓试探', days: 3, exitDate: '2026-11-25' },
      { symbol: 'sh600023', name: '癸', retPct: -5.2, exitReason: '止损', stance: 'left_watch', stanceLabel: '震荡超跌 · 轻仓试探', days: 5, exitDate: '2026-11-28' },
    ],
  })
  const summary = summarizeFailures(failures)
  const tips = deriveLessons(summary, {
    stanceOverall: [
      { stance: 'wait_pullback', sumRet: 34.5, count: 23 }, // 总体赚 34.5%
      { stance: 'left_watch', sumRet: -27.0, count: 10 }, // 总体亏 27%
    ],
  })
  assert.equal(tips.some((t) => /「等回踩」出了/.test(t)), false, '等回踩总体赚钱 → 不该被判「不赚钱」')
  assert.ok(tips.some((t) => /震荡超跌.*不赚钱/.test(t)), '震荡超跌总体在亏 → 该提示')
  // 不传 stanceOverall 时保持旧行为（只按亏损样本判断）
  const raw = deriveLessons(summary)
  assert.ok(raw.some((t) => /「等回踩」出了/.test(t)))
})
