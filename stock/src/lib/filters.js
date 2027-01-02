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

/** 数值型条件：值为 0 表示「不限」 */
export const QUICK_FILTERS = [
  { key: 'minGrossMargin', label: '毛利率 ≥', unit: '%', step: 1, max: 100, hint: '高毛利 = 定价权（Novy-Marx 2013 毛利因子）' },
  { key: 'minOcfToEps', label: '现金流 ÷ EPS ≥', unit: '倍', step: 0.1, max: 10, hint: '经营现金流 ≥ 净利润，利润有现金撑腰（Sloan 1996 应计异象）' },
  { key: 'minRevenueGrowth', label: '营收增速 ≥', unit: '%', step: 1, max: 200, hint: '成长性：营收同比' },
  { key: 'minProfitGrowth', label: '净利增速 ≥', unit: '%', step: 1, max: 300, hint: '成长性：净利润同比' },
  { key: 'maxChg60', label: '60 日涨幅 ≤', unit: '%', step: 5, max: 300, hint: '不追高（Bali 2011 MAX 效应：近期暴涨的接下来往往跑输）' },
  { key: 'minAmountYi', label: '成交额 ≥', unit: '亿', step: 0.5, max: 500, hint: '流动性：成交额太小买卖都不方便（Amihud 2002）' },
  { key: 'maxLot', label: '1 手 ≤', unit: '元', step: 100, max: 1000000, hint: '1 手 = 100 股 + 买入费 ≤ 这个数（小资金只筛买得起的）' },
]

/** 开关型条件 */
export const QUICK_TOGGLES = [
  { key: 'feeGate', label: '过费用门槛', hint: '1 手到目标 1 卖，扣掉往返手续费净赚 ≥ 本金 1%（和模拟账户 / 手机提醒同一道门槛）' },
  { key: 'trendUp', label: '只看上升趋势', hint: '技术面 trend = up（站上 MA20 且 MA20 > MA60）' },
]

export const QUICK_INDUSTRY_KEY = 'industry'

/** 全关的初始态 */
export function defaultFilters() {
  const out = { [QUICK_INDUSTRY_KEY]: '' }
  for (const f of QUICK_FILTERS) out[f.key] = 0
  for (const t of QUICK_TOGGLES) out[t.key] = false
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
  return out
}

/** 生效了几个条件（给按钮上的计数） */
export function activeFilterCount(raw) {
  const f = normalizeFilters(raw)
  let n = f[QUICK_INDUSTRY_KEY] ? 1 : 0
  for (const d of QUICK_FILTERS) if (f[d.key] > 0) n += 1
  for (const t of QUICK_TOGGLES) if (f[t.key]) n += 1
  return n
}

/**
 * 单只候选过不过这些条件
 * @returns { ok, reasons[] }（reasons 写清哪条没过 + 实际值，方便「没筛上」时知道为什么）
 */
export function passQuickFilters(row, rawFilters, { now = Date.now() } = {}) {
  const f = normalizeFilters(rawFilters)
  const reasons = []
  if (!row || typeof row !== 'object') return { ok: false, reasons: ['数据缺失'] }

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
