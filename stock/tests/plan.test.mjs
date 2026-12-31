import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTradePlan, stanceRank, stanceLabel, STANCES, STANCE_PRIORITY, recommendBucket, sortByRecommendation } from '../src/lib/plan.js'
import { analyzeTechnicals } from '../src/lib/indicators.js'

/** 造一份 analyzeTechnicals 形状的 tech 对象（只给 buildTradePlan 用到的字段） */
function tech(over = {}) {
  return {
    ok: true,
    price: 100,
    trend: 'up',
    bias: 'bull',
    biasScore: 40,
    rsi: 55,
    chg60: 12,
    ma: { ma5: 100, ma10: 99, ma20: 100, ma60: 90 },
    boll: { upper: 110, mid: 100, lower: 90 },
    levels: { support: [100, 95], resistance: [110, 118], buyZone: [98, 101.5], stopLoss: 92, takeProfit: [110, 118] },
    ...over,
  }
}

test('数据不足（tech 无效）→ null', () => {
  assert.equal(buildTradePlan(null), null)
  assert.equal(buildTradePlan({ ok: false, reason: 'K 线不足' }), null)
})

test('上升趋势 + 现价在 MA20 上方 3% 以内 → 「回踩到位 · 可分批」并给买入区/止损/目标', () => {
  const p = buildTradePlan(tech({ price: 101 })) // gap = 1%
  assert.equal(p.stance, 'buy_now')
  assert.equal(p.label, STANCES.buy_now.label)
  assert.equal(p.tone, 'buy')
  assert.deepEqual(p.buyZone, [98, 101.5])
  assert.equal(p.stopLoss, 92)
  assert.deepEqual(p.targets, [110, 118])
  assert.match(p.trigger, /分批建仓/)
  assert.match(p.trigger, /98\.00–101\.50/)
  assert.match(p.trigger, /跌破 92\.00 止损/)
  // 卖出规则包含：止盈 / 止损 / 破 MA20 / 破 MA60
  assert.equal(p.sellRules.length, 4)
  assert.match(p.sellRules[0], /到 110\.00 减半止盈/)
  assert.match(p.sellRules[1], /跌破 92\.00 无条件止损/)
  assert.match(p.sellRules[2], /跌破 MA20（100\.00）/)
  assert.match(p.sellRules[3], /跌破 MA60（90\.00）/)
  assert.match(p.summary, /回踩到位/)
})

test('上升趋势 + 离 MA20 超过 10% → 「等回踩」（不追高）', () => {
  const p = buildTradePlan(tech({ price: 112, rsi: 62, chg60: 25, boll: { upper: 130, mid: 100, lower: 70 }, levels: { support: [100], resistance: [130, 140], buyZone: [98, 101.5], stopLoss: 92, takeProfit: [130, 140] } }))
  assert.equal(p.stance, 'wait_pullback')
  assert.match(p.trigger, /离 MA20 已有 12\.0%/)
  assert.match(p.trigger, /等回踩 98\.00–101\.50/)
})

test('上升趋势但短期偏热（RSI > 70 / 触上轨 / 60 日涨 ≥ 50%）→ 「等回踩」+ 提示已持有可止盈', () => {
  const hotRsi = buildTradePlan(tech({ price: 102, rsi: 78 }))
  assert.equal(hotRsi.stance, 'wait_pullback')
  assert.match(hotRsi.trigger, /短期偏热/)
  assert.ok(hotRsi.sellRules.some((r) => /短期超买/.test(r)))

  const hotChg = buildTradePlan(tech({ price: 102, chg60: 62 }))
  assert.equal(hotChg.stance, 'wait_pullback')

  // gap 在 3% 以内但 RSI 超买 → 不给 buy_now
  const notNow = buildTradePlan(tech({ price: 101, rsi: 71 }))
  assert.equal(notNow.stance, 'wait_pullback')
})

test('上升趋势 + 离 MA20 在 3%~10% 之间 → 「等回踩」', () => {
  const p = buildTradePlan(tech({ price: 106, rsi: 60 })) // gap 6%
  assert.equal(p.stance, 'wait_pullback')
  assert.match(p.trigger, /离 MA20 已有 6\.0%/)
})

test('震荡市超跌（RSI < 32 或 触下轨）→ 「震荡超跌 · 轻仓试探」', () => {
  const p = buildTradePlan(tech({ trend: 'range', bias: 'neutral', price: 91, rsi: 28 }))
  assert.equal(p.stance, 'left_watch')
  assert.match(p.trigger, /震荡市超跌/)
  assert.equal(p.tone, 'wait')
})

test('震荡市不超跌 → 「等突破」并给出压力位', () => {
  const p = buildTradePlan(tech({ trend: 'range', bias: 'neutral', price: 100, rsi: 52 }))
  assert.equal(p.stance, 'breakout_watch')
  assert.match(p.trigger, /等放量站上 110\.00/)
})

test('下降趋势 → 「观望（趋势走坏）」，不接飞刀，等站回 MA60', () => {
  const p = buildTradePlan(tech({ trend: 'down', bias: 'bear', biasScore: -55, price: 85, ma: { ma20: 92, ma60: 99 }, levels: { support: [80], resistance: [92, 99], buyZone: null, stopLoss: 77, takeProfit: [92, 99] } }))
  assert.equal(p.stance, 'avoid')
  assert.equal(p.tone, 'avoid')
  assert.match(p.trigger, /不接飞刀/)
  assert.match(p.trigger, /MA60（99\.00）/)
})

test('技术面偏空（bias bear）时，哪怕均线还是多头也降级为观望', () => {
  const p = buildTradePlan(tech({ price: 101, bias: 'bear', biasScore: -30 }))
  assert.equal(p.stance, 'avoid')
  assert.match(p.trigger, /技术面偏空/)
})

test('没有参考位时也不崩：buyZone 退回 MA20 附近，sellRules 只给已有规则', () => {
  const p = buildTradePlan(tech({ levels: { support: [], resistance: [], buyZone: null, stopLoss: null, takeProfit: [] }, boll: {} }))
  assert.equal(p.stance, 'buy_now')
  assert.deepEqual(p.buyZone, [98, 101.5], '退回 MA20×0.98 ~ MA20×1.015')
  assert.equal(p.stopLoss, null)
  assert.deepEqual(p.targets, [])
  assert.equal(p.sellRules.some((r) => /无条件止损/.test(r)), false)
  assert.ok(p.sellRules.some((r) => /跌破 MA20/.test(r)))
})

test('stance 排序与标签：可分批 < 等回踩 < 超跌 < 等突破 < 观望', () => {
  assert.ok(stanceRank('buy_now') < stanceRank('wait_pullback'))
  assert.ok(stanceRank('wait_pullback') < stanceRank('left_watch'))
  assert.ok(stanceRank('left_watch') < stanceRank('breakout_watch'))
  assert.ok(stanceRank('breakout_watch') < stanceRank('avoid'))
  assert.equal(stanceRank('nope'), 9)
  assert.equal(stanceLabel('avoid'), STANCES.avoid.label)
  assert.equal(stanceLabel('nope'), '观察')
})

test('端到端：真实指标输出能直接喂出计划（上升趋势合成 K 线）', () => {
  const base = Date.UTC(2026, 0, 1)
  const bars = Array.from({ length: 90 }, (_, i) => {
    const close = 10 + i * 0.08 + Math.sin(i / 3) * 0.25
    const open = i ? 10 + (i - 1) * 0.08 + Math.sin((i - 1) / 3) * 0.25 : close
    return {
      date: new Date(base + i * 86400000).toISOString().slice(0, 10),
      open,
      close,
      high: Math.max(open, close) * 1.005,
      low: Math.min(open, close) * 0.995,
      volume: 100000,
    }
  })
  const t = analyzeTechnicals(bars)
  const p = buildTradePlan(t)
  assert.ok(p, '上升趋势应给出计划')
  assert.ok(['buy_now', 'wait_pullback'].includes(p.stance), `实际 ${p.stance}`)
  assert.ok(p.stopLoss > 0 && p.stopLoss < t.price)
  assert.ok(p.targets.length >= 0)
  assert.ok(p.sellRules.length >= 2)
  assert.ok(p.buyZone[0] < p.buyZone[1])
})

test('等突破：触发价 = 最近压力位（triggerPrice），目标价在触发价上方（不能等于触发价）', () => {
  // 用真实 analyzeTechnicals 造震荡市：先涨后跌再收敛 → trend 落回 range
  const price = 100
  const techRange = tech({
    trend: 'range',
    bias: 'neutral',
    price,
    rsi: 52,
    levels: { support: [95], resistance: [104, 112, 125], buyZone: null, stopLoss: 92, takeProfit: [104, 112] },
  })
  const p = buildTradePlan(techRange)
  assert.equal(p.stance, 'breakout_watch')
  assert.equal(p.triggerPrice, 104, '触发价 = 最近压力位')
  assert.deepEqual(p.targets, [112, 125], '目标取后面两个压力位（不是触发价本身）')
  assert.match(p.trigger, /等放量站上 104\.00/)

  // 没有更高压力位 → 量化目标：+8% / +15%
  const techNoRes = tech({
    trend: 'range',
    bias: 'neutral',
    price,
    rsi: 52,
    levels: { support: [95], resistance: [104], buyZone: null, stopLoss: 92, takeProfit: [104] },
  })
  const p2 = buildTradePlan(techNoRes)
  assert.equal(p2.triggerPrice, 104)
  assert.equal(p2.targets[0], 112.32, '104 × 1.08')
  assert.equal(p2.targets[1], 119.6, '104 × 1.15')
  assert.ok(p2.targets[0] > p2.triggerPrice && p2.targets[1] > p2.targets[0])

  // buy_now / wait_pullback：triggerPrice 分别是 null / 买入区上沿
  assert.equal(buildTradePlan(tech({ price: 101 })).triggerPrice, null)
  assert.equal(buildTradePlan(tech({ price: 105, rsi: 60 })).triggerPrice, 101.5, '等回踩触发价 = 买入区上沿')
  assert.equal(buildTradePlan(tech({ trend: 'down', bias: 'bear', biasScore: -60 })).triggerPrice, null)
})


test('推荐优先级：时机分档优先（回踩到位 > 等回踩 > 等突破 > 震荡超跌 > 观望），同档按评分降序', () => {
  assert.deepEqual(STANCE_PRIORITY, { buy_now: 0, wait_pullback: 1, breakout_watch: 2, left_watch: 3, avoid: 4 })
  const mk = (symbol, stance, total, marketCap = 1e11) => ({
    symbol, name: symbol, marketCap, score: { total },
    tech: stance === null ? null : { ok: true, plan: { stance, label: stance } },
  })
  const rows = [
    mk('sh600001', 'avoid', 95),
    mk('sh600002', 'left_watch', 90),
    mk('sh600003', 'breakout_watch', 85),
    mk('sh600004', 'wait_pullback', 60),
    mk('sh600005', 'buy_now', 55),
    mk('sh600006', 'buy_now', 80),
    mk('sh600007', null, 99), // 没有技术面 → 最后
  ]
  const sorted = sortByRecommendation(rows)
  assert.deepEqual(sorted.map((r) => r.symbol), ['sh600006', 'sh600005', 'sh600004', 'sh600003', 'sh600002', 'sh600001', 'sh600007'],
    '回踩到位按评分（80 在 55 前）→ 等回踩 → 等突破 → 震荡超跌 → 观望 → 无技术面')
  assert.equal(recommendBucket(rows[4]), 0)
  assert.equal(recommendBucket(rows[0]), 4)
  assert.equal(recommendBucket(rows[6]), 5)
  // 同档同分看市值
  const tie = sortByRecommendation([mk('sh600010', 'buy_now', 70, 1e10), mk('sh600011', 'buy_now', 70, 5e10)])
  assert.equal(tie[0].symbol, 'sh600011')
  // 空输入 / 不修改原数组
  const orig = [mk('sh600020', 'avoid', 50), mk('sh600021', 'buy_now', 50)]
  const copy = sortByRecommendation(orig)
  assert.equal(orig[0].symbol, 'sh600020', '不改原数组')
  assert.equal(copy[0].symbol, 'sh600021')
  assert.deepEqual(sortByRecommendation([]), [])
  assert.deepEqual(sortByRecommendation(null), [])
})
