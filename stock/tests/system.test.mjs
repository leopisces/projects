import test from 'node:test'
import assert from 'node:assert/strict'
import { SYSTEM, SYSTEM_STEPS, SYSTEM_DISCIPLINE, maxLossPerTradePct, riskWithinLimit } from '../src/lib/system.js'
import { SIM_DEFAULTS } from '../src/lib/sim.js'
import { BACKTEST_DEFAULTS } from '../src/lib/backtest.js'

test('体系常量与模拟盘 / 回测的默认参数一致（只有一份口径）', () => {
  assert.equal(SYSTEM.sizing.capitalTotal, SIM_DEFAULTS.capitalTotal)
  assert.equal(SYSTEM.sizing.cashReservePct, SIM_DEFAULTS.cashReservePct)
  assert.equal(SYSTEM.sizing.maxWeightPct, SIM_DEFAULTS.maxWeightPct)
  assert.equal(SYSTEM.sizing.maxPositions, SIM_DEFAULTS.maxPositions)
  assert.equal(SYSTEM.trade.horizonDays, BACKTEST_DEFAULTS.horizonDays)
  assert.equal(SYSTEM.trade.pendingDays, BACKTEST_DEFAULTS.pendingDays)
  assert.equal(SYSTEM.sizing.capitalTotal, 1000000, '模拟总资金 = 100 万')
  assert.equal(SYSTEM.sizing.maxWeightPct, 20)
  assert.equal(SYSTEM.sizing.cashReservePct, 5)
  assert.equal(SYSTEM.trade.horizonDays, 20)
})

test('风险预算：单只上限 × 止损距离 → 单笔最大亏损 ≤ 总资金 2%', () => {
  assert.equal(maxLossPerTradePct({ maxWeightPct: 20, stopDistancePct: 8 }), 1.6)
  assert.equal(maxLossPerTradePct({ maxWeightPct: 20, stopDistancePct: 10 }), 2)
  assert.equal(maxLossPerTradePct(), 1.6, '默认口径 20% × 8%')
  assert.equal(riskWithinLimit({ maxWeightPct: 20, stopDistancePct: 8 }), true)
  assert.equal(riskWithinLimit({ maxWeightPct: 20, stopDistancePct: 15 }), false, '止损 15% 时单笔亏 3% 超限')
  assert.equal(riskWithinLimit({ maxWeightPct: 50, stopDistancePct: 8 }), false, '单只 50% 重仓超限')
})

test('体系五步齐全：每步都有标题、副标题和 ≥ 3 条可执行规则', () => {
  assert.deepEqual(
    SYSTEM_STEPS.map((s) => s.id),
    ['screen', 'entry', 'sizing', 'exit', 'validate']
  )
  for (const step of SYSTEM_STEPS) {
    assert.ok(step.title && step.title.length > 3, `${step.id} 缺标题`)
    assert.ok(step.subtitle && step.subtitle.length > 4, `${step.id} 缺副标题`)
    assert.ok(step.points.length >= 3, `${step.id} 规则太少`)
    for (const p of step.points) assert.ok(p.length > 8, `${step.id} 有空规则`)
  }
  const text = (id) => SYSTEM_STEPS.find((s) => s.id === id).points.join(' ')
  assert.match(text('screen'), /ROE/, '选股要写门槛')
  assert.match(text('screen'), /PE\(TTM\)/)
  assert.match(text('screen'), /股息率/)
  assert.match(text('entry'), /回踩到位/)
  assert.match(text('entry'), /等回踩/)
  assert.match(text('entry'), /等突破/)
  assert.match(text('entry'), /观望/)
  assert.match(text('sizing'), /20%/, '资金规则要写单只上限')
  assert.match(text('sizing'), /5%/, '资金规则要写现金缓冲')
  assert.match(text('sizing'), /止损/)
  assert.match(text('exit'), /止损/)
  assert.match(text('exit'), /目标 1/)
  assert.match(text('exit'), /20 个交易日/)
  assert.match(text('validate'), /预测台账/)
  assert.match(text('validate'), /模拟账户/)
  assert.match(text('validate'), /历史回测/)
  assert.match(text('validate'), /上证指数/)
})

test('纪律清单与免责声明', () => {
  assert.ok(SYSTEM_DISCIPLINE.do.length >= 4)
  assert.ok(SYSTEM_DISCIPLINE.dont.length >= 4)
  const all = [...SYSTEM_DISCIPLINE.do, ...SYSTEM_DISCIPLINE.dont].join(' ')
  for (const kw of ['不追高', '不接飞刀', '止损', '单只 ≤ 20%', '样本 < 5']) assert.ok(all.includes(kw), `纪律清单缺「${kw}」`)
  assert.match(SYSTEM.disclaimer, /不保证盈利/)
  assert.match(SYSTEM.tagline, /纪律/)
  assert.ok(SYSTEM.name.includes('体系'))
})
