// 选股页「条件筛选」（src/lib/filters.js）：质量 / 成长 / 不追高 / 流动性 / 1 手成本 / 费用门槛 / 上升趋势 / 行业
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  QUICK_FILTERS,
  QUICK_TOGGLES,
  QUICK_INDUSTRY_KEY,
  defaultFilters,
  normalizeFilters,
  activeFilterCount,
  passQuickFilters,
  filterRows,
  industriesOf,
} from '../src/lib/filters.js'

function row(over = {}) {
  const base = {
    symbol: 'sz002027',
    code: '002027',
    name: '分众传媒',
    industry: '广告营销',
    price: 5.74,
    grossMargin: 65.2,
    eps: 0.32,
    ocfPerShare: 0.48,
    revenueGrowth: 8.5,
    profitGrowth: 12.1,
    chg60: 6.4,
    amount: 9e8,
    tech: {
      trend: 'up',
      trendLabel: '上升趋势',
      plan: { stance: 'buy_now', label: '回踩到位 · 可分批', buyZone: [5.62, 5.8], stopLoss: 5.1, targets: [5.95, 6.6], triggerPrice: null },
    },
  }
  return { ...base, ...over }
}

test('默认全关：0 / 空行业 / false —— 不筛任何东西', () => {
  const f = defaultFilters()
  assert.equal(activeFilterCount(f), 0)
  for (const d of QUICK_FILTERS) assert.equal(f[d.key], 0)
  for (const t of QUICK_TOGGLES) assert.equal(f[t.key], false)
  assert.equal(f[QUICK_INDUSTRY_KEY], '')
  assert.deepEqual(filterRows([row()], f), [row()])
  assert.equal(passQuickFilters(row(), f).ok, true)
})

test('normalizeFilters：负数/超上限/坏值 → 0 或夹取；开关归一成布尔', () => {
  const n = normalizeFilters({ minGrossMargin: -5, minOcfToEps: 'abc', maxChg60: 999, maxLot: 300, trendUp: 1, industry: '  白酒  ' })
  assert.equal(n.minGrossMargin, 0)
  assert.equal(n.minOcfToEps, 0)
  assert.equal(n.maxChg60, 300, '夹到 max')
  assert.equal(n.maxLot, 300)
  assert.equal(n.trendUp, true)
  assert.equal(n.industry, '白酒')
  assert.equal(activeFilterCount(n), 4)
})

test('质量条件：毛利率 / 现金流 ÷ EPS', () => {
  // 毛利率 ≥ 60 → 65.2 过；≥ 70 → 不过（原因写实际值）
  assert.equal(passQuickFilters(row(), { minGrossMargin: 60 }).ok, true)
  const g = passQuickFilters(row(), { minGrossMargin: 70 })
  assert.equal(g.ok, false)
  assert.match(g.reasons[0], /毛利率 65\.2% < 70%/)
  // 银行/金融没有毛利率 → 缺数据被筛掉
  const bank = passQuickFilters(row({ grossMargin: null }), { minGrossMargin: 30 })
  assert.equal(bank.ok, false)
  assert.match(bank.reasons[0], /缺毛利率/)

  // 现金流 ÷ EPS = 0.48 / 0.32 = 1.5 → ≥ 1 过；≥ 2 不过
  assert.equal(passQuickFilters(row(), { minOcfToEps: 1 }).ok, true)
  const cr = passQuickFilters(row(), { minOcfToEps: 2 })
  assert.equal(cr.ok, false)
  assert.match(cr.reasons[0], /现金流÷EPS 1\.50 < 2/)
  // EPS ≤ 0（亏损）→ cashRatio 返回 null → 缺数据
  const loss = passQuickFilters(row({ eps: -0.1 }), { minOcfToEps: 1 })
  assert.equal(loss.ok, false)
  assert.match(loss.reasons[0], /缺现金流\/EPS/)
})

test('成长条件：营收增速 / 净利增速（缺数据 → 筛掉）', () => {
  assert.equal(passQuickFilters(row(), { minRevenueGrowth: 5 }).ok, true)
  const r = passQuickFilters(row(), { minRevenueGrowth: 10 })
  assert.equal(r.ok, false)
  assert.match(r.reasons[0], /营收增速 8\.5% < 10%/)
  assert.equal(passQuickFilters(row({ revenueGrowth: null }), { minRevenueGrowth: 1 }).ok, false)
  assert.equal(passQuickFilters(row(), { minProfitGrowth: 10 }).ok, true)
  const p = passQuickFilters(row(), { minProfitGrowth: 20 })
  assert.equal(p.ok, false)
  assert.match(p.reasons[0], /净利增速 12\.1% < 20%/)
})

test('纪律条件：60 日涨幅上限（不追高）+ 缺数据筛掉', () => {
  assert.equal(passQuickFilters(row(), { maxChg60: 20 }).ok, true)
  const h = passQuickFilters(row({ chg60: 55 }), { maxChg60: 20 })
  assert.equal(h.ok, false)
  assert.match(h.reasons[0], /60 日涨幅 55\.0% > 20%/)
  const miss = passQuickFilters(row({ chg60: null }), { maxChg60: 20 })
  assert.equal(miss.ok, false)
  assert.match(miss.reasons[0], /缺 60 日涨幅/)
})

test('流动性条件：成交额 ≥ 亿', () => {
  assert.equal(passQuickFilters(row({ amount: 9e8 }), { minAmountYi: 5 }).ok, true)
  const t = passQuickFilters(row({ amount: 3e8 }), { minAmountYi: 5 })
  assert.equal(t.ok, false)
  assert.match(t.reasons[0], /成交额 3\.00 亿 < 5 亿/)
  assert.equal(passQuickFilters(row({ amount: null }), { minAmountYi: 1 }).ok, false)
})

test('小资金条件：1 手（100 股 + 买入费）≤ 元', () => {
  // 5.74 × 100 + 5.01 = 579.01
  assert.equal(passQuickFilters(row(), { maxLot: 600 }).ok, true)
  const big = passQuickFilters(row({ price: 94.12 }), { maxLot: 6000 }) // 9417.09
  assert.equal(big.ok, false)
  assert.match(big.reasons[0], /1 手 9417\.09 元 > 6000 元/)
  assert.equal(passQuickFilters(row({ price: 0 }), { maxLot: 600 }).ok, false)
})

test('费用门槛：1 手到目标 1 扣往返手续费净赚 ≥ 本金 1%（和模拟账户 / 提醒同一道门槛）', () => {
  // 5.74 → 5.95：毛 21 − 费用 10.32 = 净 10.68（1.86%）→ 过
  assert.equal(passQuickFilters(row(), { feeGate: true }).ok, true)
  // 5.74 → 5.78：毛 4 − 费用 10.31 = 净 −6.31 → 不过
  const bad = row({ tech: { trend: 'up', plan: { stance: 'buy_now', buyZone: [5.62, 5.8], stopLoss: 5.1, targets: [5.78, 6.6], triggerPrice: null } } })
  const r = passQuickFilters(bad, { feeGate: true })
  assert.equal(r.ok, false)
  assert.match(r.reasons[0], /费用门槛没过/)
  // 观望（avoid）没有买入计划 → 不算过
  const avoid = row({ tech: { trend: 'down', plan: { stance: 'avoid', targets: [6, 6.5] } } })
  assert.equal(passQuickFilters(avoid, { feeGate: true }).ok, false)
  assert.match(passQuickFilters(avoid, { feeGate: true }).reasons[0], /无买卖点计划/)
  // 没有技术面数据（plan 缺失）→ 不算过
  assert.equal(passQuickFilters(row({ tech: null }), { feeGate: true }).ok, false)
  // 等回踩按「买入区上沿」算：5.80 入 → 目标 6.30（毛 50 − 费 10.42 = 净 39.58，2.7%）→ 过
  const pull = row({ tech: { trend: 'up', plan: { stance: 'wait_pullback', buyZone: [5.6, 5.8], stopLoss: 5.1, targets: [6.3, 6.9], triggerPrice: 5.8 } } })
  assert.equal(passQuickFilters(pull, { feeGate: true }).ok, true)
})

test('趋势 + 行业 + 多条件叠加（原因逐条写清）', () => {
  assert.equal(passQuickFilters(row(), { trendUp: true }).ok, true)
  const down = row({ tech: { trend: 'down', trendLabel: '下降趋势', plan: null } })
  const d = passQuickFilters(down, { trendUp: true })
  assert.equal(d.ok, false)
  assert.match(d.reasons[0], /下降趋势/)

  assert.equal(passQuickFilters(row(), { industry: '广告营销' }).ok, true)
  const ind = passQuickFilters(row(), { industry: '白酒' })
  assert.equal(ind.ok, false)
  assert.match(ind.reasons[0], /行业 广告营销 ≠ 白酒/)

  // 三条一起：毛利率 70（不过）+ 60 日涨幅 20（过）+ 费用门槛（过）→ ok=false，只列出没过的
  const multi = passQuickFilters(row(), { minGrossMargin: 70, maxChg60: 20, feeGate: true })
  assert.equal(multi.ok, false)
  assert.equal(multi.reasons.length, 1)
  assert.match(multi.reasons[0], /毛利率/)
})

test('filterRows：保持原顺序；industriesOf 按数量排', () => {
  const rows = [
    row({ symbol: 'sh600000', name: '甲', industry: '银行', grossMargin: 40, price: 8.5 }),
    row({ symbol: 'sz000001', name: '乙', industry: '银行', grossMargin: 55, price: 11.2 }),
    row({ symbol: 'sz002027', name: '丙', industry: '广告营销', grossMargin: 65, price: 5.74 }),
  ]
  const kept = filterRows(rows, { minGrossMargin: 50 })
  assert.deepEqual(kept.map((r) => r.symbol), ['sz000001', 'sz002027'], '顺序不变，只留下达标的')
  const cheap = filterRows(rows, { maxLot: 1000 })
  assert.deepEqual(cheap.map((r) => r.symbol), ['sh600000', 'sz002027'], '8.5×100+5.01=855.01 / 5.74×100+5.01=579.01 ≤ 1000；11.2 的那只 1125 超了')
  assert.deepEqual(industriesOf(rows), [
    { name: '银行', count: 2 },
    { name: '广告营销', count: 1 },
  ])
})

test('条件定义齐全：每条都有 label / unit / hint（说明意义）', () => {
  for (const f of QUICK_FILTERS) {
    assert.ok(f.key && f.label && f.unit && f.hint.length > 6, `${f.key} 缺说明`)
  }
  for (const t of QUICK_TOGGLES) assert.ok(t.key && t.label && t.hint.length > 6)
})
