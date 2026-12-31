import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeFundamentals,
  MIN_AMOUNT_YI,
  REFERENCES,
  REF_BY_ID,
  FACTORS,
  WEIGHT_FIELDS,
  DEFAULT_STRATEGY,
  PRESETS,
  piecewise,
  scoreRow,
  buildTags,
  cashRatio,
  passesThresholds,
  screenRows,
  mergeRows,
  listYears,
  isST,
  normalizeStrategy,
  weightSum,
  strategyToQuery,
  strategyFromQuery,
  qualityScore,
  valueScore,
} from '../src/lib/screen.js'

const NOW = new Date(2026, 11, 31).getTime()

function row(over = {}) {
  return {
    symbol: 'sh600519',
    code: '600519',
    name: '贵州茅台',
    industry: '白酒',
    price: 1500,
    changePct: 0.5,
    pe: 22,
    peTTM: 22.76,
    pb: 6,
    marketCap: 1.9e12,
    chg60: 5,
    chgYTD: 10,
    listDate: 20010827,
    roe: 24.47,
    grossMargin: 89.58,
    revenueGrowth: 1.8,
    profitGrowth: -0.2,
    ocfPerShare: 60,
    eps: 65,
    bps: 190,
    netProfit: 8e10,
    revenue: 1.3e11,
    divPerShare10: 250,
    divYield: 1.67,
    reportDate: '2026-09-30',
    ...over,
  }
}

test('分段线性映射：区间内线性插值，区间外取端点', () => {
  const pts = [[0, 0], [10, 100]]
  assert.equal(piecewise(0, pts), 0)
  assert.equal(piecewise(5, pts), 50)
  assert.equal(piecewise(-5, pts), 0)
  assert.equal(piecewise(20, pts), 100)
  assert.equal(piecewise(null, pts), null)
  assert.equal(piecewise(NaN, pts), null)
  // 单调不减
  const roe = [[0, 0], [6, 15], [10, 45], [12, 60], [15, 75], [20, 90], [25, 100]]
  let prev = -1
  for (let v = -5; v <= 30; v += 0.5) {
    const s = piecewise(v, roe)
    assert.ok(s >= prev - 1e-9, `ROE 分数应单调不减，v=${v}`)
    prev = s
  }
})

test('评分：好公司（高 ROE / 高毛利 / 现金流扎实）分数高于烂公司', () => {
  const good = scoreRow(row(), DEFAULT_STRATEGY.weights)
  const bad = scoreRow(
    row({ roe: 3, grossMargin: 8, ocfPerShare: -0.5, eps: 0.2, revenueGrowth: -20, profitGrowth: -40, peTTM: 80, pb: 9, chg60: -35, divYield: 0 }),
    DEFAULT_STRATEGY.weights
  )
  assert.ok(good.total > 65, `好公司总分应 > 65，实际 ${good.total}`)
  assert.ok(bad.total < 30, `烂公司总分应 < 30，实际 ${bad.total}`)
  assert.ok(good.total > bad.total)
  for (const k of ['quality', 'growth', 'value', 'dividend', 'trend']) {
    assert.ok(good.parts[k] >= 0 && good.parts[k] <= 100, `parts.${k} 应在 0–100`)
  }
  assert.ok(good.total >= 0 && good.total <= 100)
})

test('评分：权重按比例归一（权重改了排序也会变）', () => {
  const r = row()
  const valueHeavy = scoreRow(r, { quality: 0, growth: 0, value: 100, dividend: 0, trend: 0 })
  const qualityHeavy = scoreRow(r, { quality: 100, growth: 0, value: 0, dividend: 0, trend: 0 })
  assert.equal(valueHeavy.total, valueHeavy.parts.value)
  assert.equal(qualityHeavy.total, qualityHeavy.parts.quality)
  assert.notEqual(valueHeavy.total, qualityHeavy.total)
})

test('毛利率缺失（金融股）不惩罚：给中性 60', () => {
  const bank = row({ name: '工商银行', grossMargin: null, roe: 7, eps: 1.1, ocfPerShare: 0.78 })
  const withNull = qualityScore(bank)
  const withZero = qualityScore({ ...bank, grossMargin: 0 })
  assert.ok(withNull > withZero, '缺毛利率应比毛利率 0 分高')
})

test('估值分：亏损（PE ≤ 0）拿 0 分 PE 段', () => {
  const loss = valueScore({ peTTM: -10, pb: 3 })
  const cheap = valueScore({ peTTM: 10, pb: 1.2 })
  assert.ok(cheap > loss)
  assert.equal(valueScore({ peTTM: 0, pb: 0 }), 0.4 * 100) // pb 0 → 端点 100
})

test('现金流质量：ocf / eps', () => {
  assert.equal(cashRatio({ eps: 2, ocfPerShare: 1.6 }), 0.8)
  assert.equal(cashRatio({ eps: -1, ocfPerShare: 2 }), null)
  assert.equal(cashRatio({ eps: 2 }), null)
})

test('标签：key 稳定（同因子不同数值归到同一个 key），label 带数值', () => {
  const a = buildTags(row({ roe: 18.2 }))
  const b = buildTags(row({ roe: 25.9 }))
  assert.ok(a.strengths.some((t) => t.key === 'roe15'))
  assert.ok(b.strengths.some((t) => t.key === 'roe15'))
  assert.notEqual(a.strengths.find((t) => t.key === 'roe15').label, b.strengths.find((t) => t.key === 'roe15').label)
  assert.ok(a.strengths.some((t) => t.key === 'gross40'))
  assert.ok(a.strengths.some((t) => t.key === 'cash08'))
  // 茅台 PB 6 > 5 → 风险标签
  assert.ok(a.risks.some((t) => t.key === 'pb5'))
  const hot = buildTags(row({ chg60: 66 }))
  assert.ok(hot.risks.some((t) => t.key === 'heat50'))
})

test('硬门槛：合格行通过；逐条不合格都能报出原因', () => {
  const t = DEFAULT_STRATEGY.thresholds
  assert.equal(passesThresholds(row(), t, { now: NOW }).ok, true)

  const cases = [
    [{ name: '*ST 某某' }, /ST/],
    [{ eps: -0.5 }, /EPS/],
    [{ netProfit: -1 }, /净利润/],
    [{ roe: null }, /缺 ROE/],
    [{ roe: 8 }, /ROE/],
    [{ peTTM: 50 }, /PE/],
    [{ peTTM: -5 }, /PE/],
    [{ pb: 9.5 }, /PB/],
    [{ divYield: 0.3 }, /股息率/],
    [{ marketCap: 50e8 }, /市值/],
    [{ listDate: 20230601 }, /上市/],
    [{ price: 0 }, /停牌/],
    [{ symbol: '' }, /数据缺失/],
  ]
  for (const [over, pattern] of cases) {
    const res = passesThresholds(row(over), t, { now: NOW })
    assert.equal(res.ok, false, `${JSON.stringify(over)} 不该通过`)
    assert.ok(res.reasons.some((r) => pattern.test(r)), `期望原因匹配 ${pattern}，实际 ${JSON.stringify(res.reasons)}`)
  }
})

test('ST 识别', () => {
  assert.equal(isST('*ST 英飞'), true)
  assert.equal(isST('ST 某某'), true)
  assert.equal(isST('某某退'), true)
  assert.equal(isST('贵州茅台'), false)
})

test('上市年限', () => {
  const y = listYears(20010827, NOW)
  assert.ok(y > 25 && y < 26, `2001-08-27 到 2026-12-31 约 25.3 年，实际 ${y}`)
  assert.equal(listYears(null, NOW), null)
  assert.equal(listYears('2026', NOW), null)
})

test('全市场筛选：过滤 + 按总分排序 + limit', () => {
  const rows = [
    row({ symbol: 'sh600519', code: '600519', name: '贵州茅台' }),
    row({ symbol: 'sh601398', code: '601398', name: '案例银行A', roe: 18, peTTM: 8.5, pb: 0.8, divYield: 4.5, chg60: 8, grossMargin: null, eps: 1.05, ocfPerShare: 3, profitGrowth: 1, revenueGrowth: 2, marketCap: 3.2e12 }),
    row({ symbol: 'sh600000', code: '600000', name: '案例银行B', roe: 13, peTTM: 7.5, pb: 0.6, divYield: 3.2, chg60: 12, grossMargin: null, eps: 1.4, ocfPerShare: 1.6, profitGrowth: 5, revenueGrowth: 1, marketCap: 3e11 }),
    row({ symbol: 'sz000001', code: '000001', name: '某垃圾股', roe: 2, peTTM: 90, pb: 9, divYield: 0, chg60: -40, grossMargin: 5, eps: 0.01, ocfPerShare: -1 }),
  ]
  const res = screenRows(rows, DEFAULT_STRATEGY, { now: NOW, limit: 2 })
  assert.equal(res.matched, 3, '3 只通过门槛（垃圾股被筛掉）')
  assert.equal(res.rows.length, 2, 'limit 生效')
  assert.ok(res.rows.every((r) => r.score && r.score.total > 0))
  assert.ok(res.rows[0].score.total >= res.rows[1].score.total)
  assert.ok(!res.rows.some((r) => r.code === '000001'))
})

test('参数序列化：strategy → 查询串 → strategy 往返一致', () => {
  const s = normalizeStrategy({ ...DEFAULT_STRATEGY, version: 3, weights: { quality: 40, growth: 10, value: 20, dividend: 20, trend: 10 }, thresholds: { minRoe: 15, maxPe: 30, maxPb: 5, minDivYield: 2, minMarketCap: 200, minListYears: 8 } })
  const qs = strategyToQuery(s)
  const back = strategyFromQuery(qs)
  assert.deepEqual(back.weights, s.weights)
  assert.deepEqual(back.thresholds, s.thresholds)
  assert.equal(strategyFromQuery('?minRoe=9').thresholds.minRoe, 9)
  // 没有 w 参数时不能把权重覆盖成 0（''.split(',') 会得到 [''] → Number('') = 0 的坑）
  assert.equal(strategyFromQuery('').weights.quality, DEFAULT_STRATEGY.weights.quality)
  assert.equal(strategyFromQuery('?symbol=sh600519').weights.quality, 30)
  assert.deepEqual(strategyFromQuery('symbol=sh600519').weights, DEFAULT_STRATEGY.weights)
  assert.equal(weightSum({ quality: 30, growth: 20, value: 20, dividend: 15, trend: 15 }), 100)
})

test('normalizeStrategy：超界值被夹住、缺字段取默认', () => {
  const s = normalizeStrategy({ weights: { quality: 999, growth: -5 }, thresholds: { minRoe: 500, maxPe: -3 }, version: 0 })
  assert.equal(s.weights.quality, 100)
  assert.equal(s.weights.growth, 0)
  assert.equal(s.thresholds.minRoe, 60)
  assert.equal(s.thresholds.maxPe, 0)
  assert.equal(s.version, 1)
  assert.equal(s.name, DEFAULT_STRATEGY.name)
})

test('mergeRows：把快照 + 财报 + 分红并成一行，并算股息率', () => {
  const snaps = [
    { code: '600519', symbol: 'sh600519', name: '贵州茅台', price: 1500, industry: '旧行业', pe: 22, peTTM: 22.76, pb: 6, marketCap: 1.9e12, chg60: 5, listDate: 20010827, roeSnapshot: 20, reportDate: 20260930 },
    { code: '600000', symbol: 'sh600000', name: '浦发银行', price: 10, pe: 8, pb: 0.6, marketCap: 3e11 },
  ]
  const funds = { '600519': { roe: 24.47, grossMargin: 89.58, revenueGrowth: 1.8, profitGrowth: -0.2, ocfPerShare: 60, eps: 65, bps: 190, industry: '白酒', reportDate: '2026-09-30' } }
  const divs = { '600519': { divPerShare10: 250 } }
  const rows = mergeRows(snaps, funds, divs)
  assert.equal(rows.length, 2)
  const mt = rows[0]
  assert.equal(mt.roe, 24.47, '财报 ROE 优先于快照 f37')
  assert.equal(mt.industry, '白酒')
  assert.equal(mt.peTTM, 22.76)
  assert.equal(mt.divPerShare10, 250)
  assert.equal(mt.divYield, 1.67, '(250/10)/1500*100 = 1.67%')
  const pf = rows[1]
  assert.equal(pf.roe, null)
  assert.equal(pf.divYield, null)
  assert.equal(pf.peTTM, 8, '没有 peTTM 时退回动态 PE')
})

test('文献表完整性：每条有出处（DOI 或 URL），因子的引用都存在于文献表', () => {
  assert.ok(REFERENCES.length >= 36, `参考文献应 ≥ 36 条（论文 + 教材 + 规则），实际 ${REFERENCES.length}`)
  const dois = REFERENCES.map((r) => r.doi).filter(Boolean)
  assert.equal(new Set(dois).size, dois.length, 'DOI 不重复')
  for (const r of REFERENCES) {
    assert.ok(r.cite && r.cite.length > 20, `文献 ${r.id} 缺少完整出处`)
    assert.ok(r.doi || r.url || r.isbn || r.publisher, `文献 ${r.id} 既没有 DOI、URL、ISBN 也没有出版社`)
    if (r.doi) assert.match(r.doi, /^10\.\d{4,9}\//, `${r.id} 的 DOI 格式不对`)
    assert.ok(r.use, `${r.id} 缺少「怎么用」说明`)
  }
  // 关键文献（论文 + 教材 + 规则）必须在
  for (const id of ['ff1993', 'ff2015', 'novymarx2013', 'sloan1996', 'piotroski2000', 'basu1977', 'lsy2019', 'jt1993', 'amp2013', 'qmj2019', 'nmv2016', 'csiDividend']) {
    assert.ok(REF_BY_ID[id], `缺少文献 ${id}`)
  }
  for (const id of ['odean1998', 'barber2000', 'bali2011', 'ang2006', 'kang2002', 'hou2020', 'jensen2023', 'asness2017', 'markowitz1952', 'carhart1997', 'hurst2017']) {
    assert.ok(REF_BY_ID[id], `缺少论文 ${id}`)
  }
  for (const id of ['grahamdodd1934', 'lynch1989', 'fisher1958', 'oneil1988', 'dorsey2004', 'marks2011', 'damodaran2012', 'penman2013', 'greenblatt2005', 'ilmanen2011', 'ang2014', 'grinold2000', 'bogle2007', 'tang2015']) {
    assert.ok(REF_BY_ID[id], `缺少教材 ${id}`)
  }
  // 三类参考文献都要有：论文 / 教材 / 规则
  const kinds = new Set(REFERENCES.map((r) => r.kind))
  for (const k of ['paper', 'book', 'rule']) assert.ok(kinds.has(k), `参考文献缺少类别 ${k}`)
  assert.ok(REFERENCES.filter((r) => r.kind === 'paper').length >= 20, '论文 ≥ 20 篇')
  assert.ok(REFERENCES.filter((r) => r.kind === 'book').length >= 14, '教材 ≥ 14 本')
  // 教材要有出版社
  for (const r of REFERENCES.filter((x) => x.kind === 'book')) assert.ok(r.publisher, `教材 ${r.id} 缺出版社`)
  // 因子 → 文献引用都要能解析
  for (const f of FACTORS) {
    assert.ok(f.refs.length > 0, `因子 ${f.id} 没有文献依据`)
    for (const rid of f.refs) assert.ok(REF_BY_ID[rid], `因子 ${f.id} 引用了不存在的文献 ${rid}`)
  }
  // 权重字段与因子一一对应
  assert.deepEqual(WEIGHT_FIELDS.map((f) => f.key), FACTORS.map((f) => f.weightKey))
  for (const p of PRESETS) {
    for (const f of WEIGHT_FIELDS) assert.ok(Number.isFinite(p.weights[f.key]), `模板 ${p.id} 缺权重 ${f.key}`)
    for (const k of Object.keys(DEFAULT_STRATEGY.thresholds)) assert.ok(Number.isFinite(p.thresholds[k]), `模板 ${p.id} 缺门槛 ${k}`)
  }
})


test('上市日期缺失（降级模式）：不剔除，只打「上市年限未知」风险标签', () => {
  const r = row({ listDate: null })
  const res = passesThresholds(r, DEFAULT_STRATEGY.thresholds, { now: NOW })
  assert.equal(res.ok, true, '缺上市日期不该把整只股票剔掉')
  const tags = buildTags(r)
  assert.ok(tags.risks.some((t) => t.key === 'no_listdate'))
  // 有上市日期但不满年限 → 仍然剔除
  const young = passesThresholds(row({ listDate: 20230601 }), DEFAULT_STRATEGY.thresholds, { now: NOW })
  assert.equal(young.ok, false)
})


test('逐支基本面分析 analyzeFundamentals：逐项达标/警示 + A~D 评级 + 亮点/风险', () => {
  assert.equal(MIN_AMOUNT_YI, 1, '成交额流动性下限 1 亿')
  const good = analyzeFundamentals({
    roe: 15.2,
    grossMargin: 32.1,
    ocfPerShare: 2.1,
    eps: 1.8,
    revenueGrowth: 12.3,
    profitGrowth: 15.6,
    peTTM: 18.4,
    pb: 3.1,
    divYield: 2.4,
    marketCap: 800e8, // 800 亿（单位：元）
    listDate: 20080101,
    amount: 3.2e8,
    turnover: 1.8,
    chg60: 12.5,
  })
  assert.equal(good.grade, 'A', '全部达标 → A')
  assert.equal(good.items.length, 13, '逐项：ROE/毛利率/现金流/营收/净利/PE/PB/股息/市值/上市年限/成交额/换手率/60日涨幅')
  assert.ok(good.items.every((i) => i.verdict === 'good'))
  assert.ok(good.strengths.length >= 10)
  assert.equal(good.risks.length, 0)
  assert.match(good.summary, /基本面 A/)

  const mixed = analyzeFundamentals({
    roe: 8.2, // < 12 → 警示
    grossMargin: 20, // < 25 → 警示
    ocfPerShare: 0.5,
    eps: 1.2, // 现金流 < EPS → 警示
    revenueGrowth: -3,
    profitGrowth: 5,
    peTTM: 40, // > 35 → 警示
    pb: 2,
    divYield: 0, // < 1 → 警示
    marketCap: 60e8, // 60 亿 < 100 亿 → 警示
    listDate: 20230101,
    amount: 4e7, // 0.4 亿 < 1 亿 → 警示（流动性）
    turnover: 22, // > 15 → 警示（过热）
    chg60: 85, // > 60 → 警示（追高）
  })
  assert.equal(mixed.grade, 'D', '多项警示 → D')
  assert.ok(mixed.risks.length >= 5)
  assert.ok(mixed.risks.some((x) => /成交额/.test(x)), '流动性不足要标出来')
  assert.ok(mixed.risks.some((x) => /换手率/.test(x)), '换手率过热要标出来')
  assert.equal(mixed.items.find((i) => i.key === 'amount').verdict, 'warn')

  // 缺数据 → 无数据不硬判；不足 3 项 → 评级「—」
  const sparse = analyzeFundamentals({ roe: 14 })
  assert.equal(sparse.grade, '—')
  assert.equal(sparse.items.find((i) => i.key === 'pe').verdict, 'na')
  assert.equal(sparse.items.find((i) => i.key === 'turnover').verdict, 'na')
  assert.match(sparse.summary, /参数不足 3 项/)
  // 亏损股 PE 为负 → 警示
  const loss = analyzeFundamentals({ peTTM: -12, pb: 1.5, divYield: 0, revenueGrowth: 5, profitGrowth: -8, roe: -3, amount: 2e8, turnover: 2, marketCap: 200e8, listDate: 20100101 })
  assert.equal(loss.items.find((i) => i.key === 'pe').verdict, 'warn')
  assert.equal(analyzeFundamentals(null).grade, '—')
})

test('仓位管理文献：1/N / 分散化 / 风险平价 / 波动率缩放 / Percent Risk 都在参考文献里', () => {
  for (const id of ['demiguel2009', 'choueifaty2008', 'maillard2010', 'moreira2017', 'tharp2008']) {
    assert.ok(REF_BY_ID[id], `缺少仓位管理文献 ${id}`)
    assert.ok(REF_BY_ID[id].use.length > 10)
  }
  assert.match(REF_BY_ID.demiguel2009.doi, /^10\.1093\/rfs\//)
  assert.match(REF_BY_ID.maillard2010.doi, /^10\.3905\/jpm\./)
  assert.match(REF_BY_ID.moreira2017.doi, /^10\.1111\/jofi\./)
})
