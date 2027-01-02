// 选股页「条件筛选」（前端即时筛，不改策略 / 不刷服务器 / 不存策略版本）
//
// 用户 2027-01-04：「选股那里多加下有意义的条件筛选」
// 这里只放「有意义」的条件 —— 每条都能解释为什么：质量（毛利率、现金流含金量）、成长（营收/净利增速）、
// 纪律（不追高：60 日涨幅上限）、流动性（成交额）、小资金（1 手成本）、费用门槛（1 手到目标 1 扣费后净赚 ≥ 本金 1%）、
// 时机（上升趋势）。**默认全部关着**（0 / '' / false）—— 打开才有用，关掉恢复原样。
//
// 口径复用（不另写一套）：
//   1 手成本 = sim.js 的 lotCost（100 股 + 买入费）
//   现金流 ÷ EPS = screen.js 的 cashRatio
//   费用门槛 = paper.js 的 tradeEconomics + alerts.js 的 target1Of（和模拟账户 / 手机提醒同一道门槛）

import { round2 } from './format.js'
import { lotCost } from './sim.js'
import { cashRatio } from './screen.js'
import { tradeEconomics } from './paper.js'
import { target1Of } from './alerts.js'
import { forecastTrend, judgeBuyValue } from './forecast.js'

/** 数值型条件：值为 0 表示「不限」 */
export const QUICK_FILTERS = [
  { key: 'minGrossMargin', label: '毛利率 ≥', unit: '%', step: 1, max: 100, hint: '高毛利 = 定价权（Novy-Marx 2013 毛利因子）' },
  { key: 'minOcfToEps', label: '现金流 ÷ EPS ≥', unit: '倍', step: 0.1, max: 10, hint: '经营现金流 ≥ 净利润，利润有现金撑腰（Sloan 1996 应计异象）' },
  { key: 'minRevenueGrowth', label: '营收增速 ≥', unit: '%', step: 1, max: 200, hint: '成长性：营收同比' },
  { key: 'minProfitGrowth', label: '净利增速 ≥', unit: '%', step: 1, max: 300, hint: '成长性：净利润同比' },
  { key: 'maxChg60', label: '60 日涨幅 ≤', unit: '%', step: 5, max: 300, hint: '不追高（Bali 2011 MAX 效应：近期暴涨的接下来往往跑输）' },
  { key: 'minAmountYi', label: '成交额 ≥', unit: '亿', step: 0.5, max: 500, hint: '流动性：成交额太小买卖都不方便（Amihud 2002）' },
  { key: 'maxLot', label: '1 手 ≤', unit: '元', step: 100, max: 1000000, hint: '1 手 = 100 股 + 买入费 ≤ 这个数（小资金只筛买得起的）' },
  { key: 'maxMarketCapYi', label: '市值 ≤', unit: '亿', step: 50, max: 100000, hint: '挑中小市值（大盘股弹性小）；0 = 不限' },
  { key: 'minUpsidePct', label: '距目标空间 ≥', unit: '%', step: 1, max: 200, hint: '上涨空间 = (目标 1 − 现价) ÷ 现价（空间太小不值得做）' },
  { key: 'minRewardRisk', label: '盈亏比 ≥', unit: '倍', step: 0.1, max: 20, hint: '上涨空间 ÷ 止损距离（赔率；< 1 风险大于收益）' },
  { key: 'minUpProb', label: '上涨概率 ≥', unit: '%', step: 5, max: 100, hint: '未来 20 日走势判断的上涨概率（forecast.upProb）' },
  { key: 'maxRsi', label: 'RSI ≤', unit: '0–100', step: 5, max: 100, hint: 'RSI(14) ≤ 这个数（越低越偏超卖；常见的低吸位在 30~40）' },
]

/** 选项型条件（下拉）：'verdict' 购买价值 · 'direction' 未来走势判断 */
export const QUICK_SELECTS = [
  {
    key: 'verdict',
    label: '购买价值',
    hint: '系统判断：值得买入 / 观察 / 不值得（方向偏空或期望值 ≤ 0 判「不值得」）',
    options: [
      { value: '', label: '全部' },
      { value: 'worth', label: '值得买入' },
      { value: 'watch', label: '观察' },
      { value: 'avoid', label: '不值得' },
    ],
  },
  {
    key: 'direction',
    label: '未来 20 日走势',
    hint: '走势判断：偏多 / 中性 / 偏空（概率化口径：方向 + 预期区间 + 上涨概率）',
    options: [
      { value: '', label: '全部' },
      { value: 'up', label: '偏多' },
      { value: 'flat', label: '中性' },
      { value: 'down', label: '偏空' },
    ],
  },
]

/** 开关型条件 */
export const QUICK_TOGGLES = [
  { key: 'feeGate', label: '过费用门槛', hint: '1 手到目标 1 卖，扣掉往返手续费净赚 ≥ 本金 1%（和模拟账户 / 手机提醒同一道门槛）' },
  { key: 'trendUp', label: '只看上升趋势', hint: '技术面 trend = up（站上 MA20 且 MA20 > MA60）' },
]

export const QUICK_INDUSTRY_KEY = 'industry'

/**
 * 页面上的「快捷筛选」按钮（点一下就生效、再点取消 —— 不用在面板里填数字）
 * group：value=购买价值 / direction=走势 / quality=质量 / discipline=纪律 / size=规模·资金 / toggle=开关
 * value=null 表示开关型（key 对应 QUICK_TOGGLES）
 */
export const QUICK_CHIPS = [
  { group: 'value', key: 'verdict', value: 'worth', label: '值得买入', hint: '购买价值 = 值得买入（方向偏多 + 期望值 ≥ 2% + 盈亏比 ≥ 1.5）' },
  { group: 'value', key: 'verdict', value: 'watch', label: '观察', hint: '购买价值 = 观察（期望值为正但还不够）' },
  { group: 'value', key: 'verdict', value: 'avoid', label: '不值得', hint: '购买价值 = 不值得（偏空或期望值 ≤ 0）' },
  { group: 'direction', key: 'direction', value: 'up', label: '走势偏多', hint: '未来 20 日走势判断 = 偏多' },
  { group: 'direction', key: 'direction', value: 'flat', label: '走势中性', hint: '未来 20 日走势判断 = 中性' },
  { group: 'direction', key: 'direction', value: 'down', label: '走势偏空', hint: '未来 20 日走势判断 = 偏空' },
  { group: 'quality', key: 'minGrossMargin', value: 40, label: '毛利率 ≥ 40%', hint: '高毛利 = 定价权（Novy-Marx 2013）' },
  { group: 'quality', key: 'minOcfToEps', value: 1, label: '现金流 ≥ EPS', hint: '经营现金流 ≥ 净利润，利润有现金撑腰（Sloan 1996）' },
  { group: 'quality', key: 'minRevenueGrowth', value: 10, label: '营收增速 ≥ 10%', hint: '成长性：营收同比 ≥ 10%' },
  { group: 'quality', key: 'minProfitGrowth', value: 10, label: '净利增速 ≥ 10%', hint: '成长性：净利润同比 ≥ 10%' },
  { group: 'discipline', key: 'maxChg60', value: 20, label: '60 日涨幅 ≤ 20%', hint: '不追高（Bali 2011 MAX 效应）' },
  { group: 'discipline', key: 'maxRsi', value: 40, label: 'RSI ≤ 40', hint: 'RSI(14) ≤ 40：偏超卖的低吸位' },
  { group: 'discipline', key: 'minRewardRisk', value: 1.5, label: '盈亏比 ≥ 1.5', hint: '上涨空间 ÷ 止损距离 ≥ 1.5（赔率够）' },
  { group: 'discipline', key: 'minUpProb', value: 60, label: '上涨概率 ≥ 60%', hint: '未来 20 日走势判断的上涨概率 ≥ 60%' },
  { group: 'size', key: 'minUpsidePct', value: 10, label: '距目标 ≥ 10%', hint: '(目标 1 − 现价) ÷ 现价 ≥ 10%（空间够）' },
  { group: 'size', key: 'minAmountYi', value: 5, label: '成交额 ≥ 5 亿', hint: '流动性（Amihud 2002）' },
  { group: 'size', key: 'maxLot', value: 1000, label: '1 手 ≤ 1000 元', hint: '1 手 = 100 股 + 买入费 ≤ 1000 元（小资金买得起）' },
  { group: 'size', key: 'maxMarketCapYi', value: 500, label: '市值 ≤ 500 亿', hint: '中小市值（大盘股弹性小）' },
  { group: 'toggle', key: 'feeGate', value: null, label: '过费用门槛', hint: '1 手到目标 1 扣往返手续费净赚 ≥ 本金 1%（和模拟账户 / 手机提醒同一道门槛）' },
  { group: 'toggle', key: 'trendUp', value: null, label: '只看上升趋势', hint: '技术面 trend = up（站上 MA20 且 MA20 > MA60）' },
]

/** 点一下 chip：选中（同组单选：购买价值 / 走势 会换掉组内其它值）/ 再点取消 */
export function toggleChip(rawFilters, chip) {
  const f = normalizeFilters(rawFilters)
  if (!chip) return f
  if (chip.value === null) {
    f[chip.key] = !f[chip.key]
    return f
  }
  const isOn = f[chip.key] === chip.value
  if (isOn) {
    f[chip.key] = typeof chip.value === 'number' ? 0 : ''
    return f
  }
  // 同组单选：把同组里其它 key 的值清掉（value / direction 是下拉型）
  for (const c of QUICK_CHIPS) {
    if (c.group === chip.group && c.key !== chip.key && typeof c.value === 'string') f[c.key] = ''
  }
  f[chip.key] = chip.value
  return f
}

/** 这个 chip 当前是不是开着 */
export function chipActive(rawFilters, chip) {
  const f = normalizeFilters(rawFilters)
  if (!chip) return false
  if (chip.value === null) return !!f[chip.key]
  return f[chip.key] === chip.value
}

/** 全关的初始态 */
export function defaultFilters() {
  const out = { [QUICK_INDUSTRY_KEY]: '' }
  for (const f of QUICK_FILTERS) out[f.key] = 0
  for (const t of QUICK_TOGGLES) out[t.key] = false
  for (const x of QUICK_SELECTS) out[x.key] = ''
  return out
}

/** 归一（夹取范围，坏值当「不限」） */
export function normalizeFilters(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = { [QUICK_INDUSTRY_KEY]: String(src[QUICK_INDUSTRY_KEY] || '').trim().slice(0, 30) }
  for (const f of QUICK_FILTERS) {
    const v = Number(src[f.key])
    out[f.key] = Number.isFinite(v) && v > 0 ? Math.min(f.max, v) : 0
  }
  for (const t of QUICK_TOGGLES) out[t.key] = !!src[t.key]
  for (const x of QUICK_SELECTS) {
    const v = String(src[x.key] || '').trim()
    out[x.key] = x.options.some((o) => o.value === v) ? v : ''
  }
  return out
}

/** 生效了几个条件（给按钮上的计数） */
export function activeFilterCount(raw) {
  const f = normalizeFilters(raw)
  let n = f[QUICK_INDUSTRY_KEY] ? 1 : 0
  for (const d of QUICK_FILTERS) if (f[d.key] > 0) n += 1
  for (const t of QUICK_TOGGLES) if (f[t.key]) n += 1
  for (const x of QUICK_SELECTS) if (f[x.key]) n += 1
  return n
}

/** 某只候选的走势判断 + 购买价值（和 StockRow 展示用的是同一套 forecast.js 口径） */
export function rowInsight(row, calibration = null) {
  const tech = row?.tech || null
  const forecast = forecastTrend({ row, tech, calibration })
  const buyValue = judgeBuyValue({ forecast, plan: tech?.plan || null, price: Number(row?.price) })
  return { forecast, buyValue }
}

/**
 * 单只候选过不过这些条件
 * @returns { ok, reasons[] }（reasons 写清哪条没过 + 实际值，方便「没筛上」时知道为什么）
 */
export function passQuickFilters(row, rawFilters, { now = Date.now(), calibration = null } = {}) {
  const f = normalizeFilters(rawFilters)
  const reasons = []
  if (!row || typeof row !== 'object') return { ok: false, reasons: ['数据缺失'] }
  // 需要走势判断 / 购买价值那几条时才去算（forecast.js 不便宜）
  const needInsight = !!(f.verdict || f.direction || f.minUpProb > 0 || f.minRewardRisk > 0 || f.minUpsidePct > 0)
  const insight = needInsight ? rowInsight(row, calibration) : null
  const forecast = insight ? insight.forecast : null
  const buyValue = insight ? insight.buyValue : null

  if (f[QUICK_INDUSTRY_KEY]) {
    if (String(row.industry || '') !== f[QUICK_INDUSTRY_KEY]) reasons.push(`行业 ${row.industry || '—'} ≠ ${f[QUICK_INDUSTRY_KEY]}`)
  }

  const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

  if (f.minGrossMargin > 0) {
    const g = numOrNull(row.grossMargin)
    if (g == null) reasons.push('缺毛利率')
    else if (g < f.minGrossMargin) reasons.push(`毛利率 ${g.toFixed(1)}% < ${f.minGrossMargin}%`)
  }
  if (f.minOcfToEps > 0) {
    const cr = cashRatio(row)
    if (cr == null) reasons.push('缺现金流/EPS')
    else if (cr < f.minOcfToEps) reasons.push(`现金流÷EPS ${cr.toFixed(2)} < ${f.minOcfToEps}`)
  }
  if (f.minRevenueGrowth > 0) {
    const v = numOrNull(row.revenueGrowth)
    if (v == null) reasons.push('缺营收增速')
    else if (v < f.minRevenueGrowth) reasons.push(`营收增速 ${v.toFixed(1)}% < ${f.minRevenueGrowth}%`)
  }
  if (f.minProfitGrowth > 0) {
    const v = numOrNull(row.profitGrowth)
    if (v == null) reasons.push('缺净利增速')
    else if (v < f.minProfitGrowth) reasons.push(`净利增速 ${v.toFixed(1)}% < ${f.minProfitGrowth}%`)
  }
  if (f.maxChg60 > 0) {
    const v = numOrNull(row.chg60)
    if (v == null) reasons.push('缺 60 日涨幅')
    else if (v > f.maxChg60) reasons.push(`60 日涨幅 ${v.toFixed(1)}% > ${f.maxChg60}%`)
  }
  if (f.minAmountYi > 0) {
    const amt = numOrNull(row.amount)
    const yi = amt == null ? null : amt / 1e8
    if (yi == null) reasons.push('缺成交额')
    else if (yi < f.minAmountYi) reasons.push(`成交额 ${yi.toFixed(2)} 亿 < ${f.minAmountYi} 亿`)
  }
  if (f.maxLot > 0) {
    const lot = lotCost(row.price)
    if (!(lot > 0)) reasons.push('无现价（算不出 1 手成本）')
    else if (lot > f.maxLot) reasons.push(`1 手 ${round2(lot)} 元 > ${f.maxLot} 元`)
  }
  if (f.trendUp) {
    const trend = row.tech?.trend || ''
    if (trend !== 'up') reasons.push(`趋势 ${row.tech?.trendLabel || trend || '未知'}（不是上升趋势）`)
  }
  if (f.maxMarketCapYi > 0) {
    const capYi = numOrNull(row.marketCap) == null ? null : Number(row.marketCap) / 1e8
    if (capYi == null) reasons.push('缺市值')
    else if (capYi > f.maxMarketCapYi) reasons.push(`市值 ${capYi.toFixed(0)} 亿 > ${f.maxMarketCapYi} 亿`)
  }
  if (f.maxRsi > 0) {
    const rsi = numOrNull(row.tech?.rsi)
    if (rsi == null) reasons.push('缺 RSI')
    else if (rsi > f.maxRsi) reasons.push(`RSI ${rsi.toFixed(0)} > ${f.maxRsi}`)
  }
  if (f.verdict) {
    const v = buyValue?.verdict || 'unknown'
    if (v !== f.verdict) {
      const label = buyValue?.verdictLabel || '数据不足'
      reasons.push(`购买价值 ${label}（要的是 ${QUICK_SELECTS.find((x) => x.key === 'verdict').options.find((o) => o.value === f.verdict).label}）`)
    }
  }
  if (f.direction) {
    const dir = forecast?.ok ? forecast.direction : ''
    if (dir !== f.direction) {
      const label = forecast?.ok ? forecast.directionLabel : '数据不足'
      reasons.push(`走势判断 ${label}（要的是 ${QUICK_SELECTS.find((x) => x.key === 'direction').options.find((o) => o.value === f.direction).label}）`)
    }
  }
  if (f.minUpsidePct > 0) {
    const up = buyValue?.upsidePct
    if (up == null) reasons.push('缺上涨空间（没有目标位 / 止损）')
    else if (up < f.minUpsidePct) reasons.push(`距目标空间 ${up}% < ${f.minUpsidePct}%`)
  }
  if (f.minRewardRisk > 0) {
    const rr = buyValue?.rewardRisk
    if (rr == null) reasons.push('缺盈亏比（没有目标位 / 止损）')
    else if (rr < f.minRewardRisk) reasons.push(`盈亏比 ${rr} < ${f.minRewardRisk}`)
  }
  if (f.minUpProb > 0) {
    const up = forecast?.ok ? forecast.upProb : null
    if (up == null) reasons.push('缺上涨概率（没有走势判断）')
    else if (up < f.minUpProb) reasons.push(`上涨概率 ${up}% < ${f.minUpProb}%`)
  }
  if (f.feeGate) {
    const plan = row.tech?.plan
    if (!plan) reasons.push('无买卖点计划（观望 / 数据不足）')
    else if (plan.stance === 'avoid') reasons.push('无买卖点计划（观望 / 数据不足）')
    else {
      const entry = Number(plan.triggerPrice) > 0 ? Number(plan.triggerPrice) : Number(row.price)
      const t1 = target1Of(plan, entry)
      const econ = tradeEconomics({ entryPrice: entry, qty: 100, targetPrice: t1 })
      if (!econ) reasons.push('算不出费用门槛')
      else if (!econ.ok) reasons.push(`费用门槛没过（目标1 ${t1} 扣费净赚 ${econ.net} 元 < 本金 1%）`)
    }
  }

  return { ok: reasons.length === 0, reasons }
}

/** 批量筛（保持原顺序） */
export function filterRows(rows, rawFilters, opts = {}) {
  const list = Array.isArray(rows) ? rows : []
  if (activeFilterCount(rawFilters) === 0) return list
  return list.filter((row) => passQuickFilters(row, rawFilters, opts).ok)
}

/** 当前结果里出现过的行业（给「行业」下拉用，按候选数从多到少） */
export function industriesOf(rows) {
  const map = new Map()
  for (const r of Array.isArray(rows) ? rows : []) {
    const k = String(r?.industry || '').trim()
    if (!k) continue
    map.set(k, (map.get(k) || 0) + 1)
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }))
}
