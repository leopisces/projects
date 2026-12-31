// 市场宽度（涨跌家数 / 成交额 / 涨跌分布）—— 纯函数

import { round2, roundTo, toNum } from './format.js'

export function median(values = []) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!list.length) return null
  const m = Math.floor(list.length / 2)
  return list.length % 2 ? list[m] : (list[m - 1] + list[m]) / 2
}

/** 全市场快照 → 市场宽度统计（停牌/无涨跌幅的剔除） */
export function computeBreadth(rows = []) {
  let up = 0
  let down = 0
  let flat = 0
  let bigUp = 0
  let bigDown = 0
  let amount = 0
  let sum = 0
  const chgs = []
  for (const r of Array.isArray(rows) ? rows : []) {
    const chg = toNum(r?.changePct)
    const price = toNum(r?.price)
    if (chg === null || price === null || !(price > 0)) continue
    chgs.push(chg)
    sum += chg
    amount += toNum(r?.amount) ?? 0
    if (chg > 0) up++
    else if (chg < 0) down++
    else flat++
    if (chg >= 5) bigUp++
    if (chg <= -5) bigDown++
  }
  const count = chgs.length
  return {
    count,
    up,
    down,
    flat,
    bigUp,
    bigDown,
    amount: round2(amount),
    avgChange: count ? round2(sum / count) : null,
    medianChange: count ? round2(median(chgs)) : null,
    upRatio: count ? roundTo((up / count) * 100, 1) : null,
  }
}


/**
 * A 股是否在交易时段（粗略，含集合竞价与尾盘）：周一~周五 9:15–11:30、13:00–15:05
 * 只用来决定前端轮询频率 / 显示「实时 / 已收盘」，不参与任何计算。
 */
/** 是否交易日（周一~周五；不含节假日日历，节假日按休市行情处理即可） */
export function isTradingDay(ts = Date.now()) {
  const day = new Date(ts).getDay()
  return day !== 0 && day !== 6
}

/** 交易日是否已到开盘时间（9:15 后；盘后也算 —— 自动买卖用收盘价模拟） */
export function afterTradingOpen(ts = Date.now()) {
  if (!isTradingDay(ts)) return false
  const d = new Date(ts)
  return d.getHours() * 60 + d.getMinutes() >= 9 * 60 + 15
}

export function isMarketOpen(ts = Date.now()) {
  const d = new Date(ts)
  const day = d.getDay()
  if (day === 0 || day === 6) return false
  const m = d.getHours() * 60 + d.getMinutes()
  return (m >= 9 * 60 + 15 && m <= 11 * 60 + 30) || (m >= 13 * 60 && m <= 15 * 60 + 5)
}

/**
 * 当前 A 股处于哪个状态 + 真实交易规则下的可操作位（纯函数）
 *   盘前 → 开盘集合竞价（可撤单 9:15–9:20 / 不可撤单 9:20–9:25）→ 已出开盘价等开盘（9:25–9:30 静默期，可报不可撤）
 *   → 上午交易（9:30–11:30）→ 午间休市（11:30–13:00）→ 下午交易（13:00–14:57）
 *   → 收盘集合竞价（14:57–15:00，可报不可撤、15:00 竞价成交）→ 已收盘（15:00 后；15:05–15:30 科创板盘后固定价格交易）
 *   → 周末休市；**未接法定节假日日历**（节假日也按交易日时间表显示，仅作提示）
 * 真实规则（沪深简化统一口径）：
 *   可申报 canOrder：9:15–11:30、13:00–15:00（盘前 / 午休 / 盘后不接受申报，可预埋算下个交易日）
 *   可撤单 canCancel：9:15–9:20、9:30–11:30、13:00–14:57（9:20–9:30 集合竞价锁单 + 静默期、午休、
 *     14:57–15:00 收盘集合竞价、非交易时段均不可撤）
 *   可撮合成交 canFill：9:30–11:30、13:00–14:57、14:57–15:00（集合竞价 9:25 出开盘价、9:25–9:30 无撮合）
 * @returns { key, label, short, tone, open, next, canOrder, canCancel, canFill }
 */
export function marketSession(ts = Date.now()) {
  const d = new Date(ts)
  const day = d.getDay()
  const m = d.getHours() * 60 + d.getMinutes()
  const hm = (h, mi) => h * 60 + mi
  const mk = (o) => ({ canOrder: false, canCancel: false, canFill: false, ...o })
  if (day === 0 || day === 6) {
    const nt = nextTradingDate(ts)
    return mk({ key: 'weekend', label: '周末休市', short: '休市', tone: 'off', open: false, next: { at: `下个交易日 ${fmtTradingDay(nt)} 09:15`, label: '开盘集合竞价', date: `${nt.getFullYear()}-${p2(nt.getMonth() + 1)}-${p2(nt.getDate())}` } })
  }
  if (m < hm(9, 15)) return mk({ key: 'pre', label: '盘前', short: '盘前', tone: 'off', open: false, next: { at: '09:15', label: '开盘集合竞价' } })
  if (m < hm(9, 20)) {
    return mk({ key: 'auction_open', label: '开盘集合竞价（可撤单）', short: '集合竞价', tone: 'warn', open: true, canOrder: true, canCancel: true, next: { at: '09:20', label: '不可撤单' } })
  }
  if (m < hm(9, 25)) {
    return mk({ key: 'auction_lock', label: '开盘集合竞价（不可撤单）', short: '集合竞价', tone: 'warn', open: true, canOrder: true, next: { at: '09:25', label: '出开盘价' } })
  }
  if (m < hm(9, 30)) {
    return mk({ key: 'pre_open', label: '已出开盘价 · 等连续竞价', short: '等开盘', tone: 'warn', open: true, canOrder: true, next: { at: '09:30', label: '正式开盘' } })
  }
  if (m <= hm(11, 30)) {
    return mk({ key: 'morning', label: '上午交易中', short: '交易中', tone: 'on', open: true, canOrder: true, canCancel: true, canFill: true, next: { at: '11:30', label: '午间休市' } })
  }
  if (m < hm(13, 0)) return mk({ key: 'lunch', label: '午间休市', short: '午休', tone: 'wait', open: false, next: { at: '13:00', label: '下午交易' } })
  if (m < hm(14, 57)) {
    return mk({ key: 'afternoon', label: '下午交易中', short: '交易中', tone: 'on', open: true, canOrder: true, canCancel: true, canFill: true, next: { at: '14:57', label: '收盘集合竞价' } })
  }
  if (m < hm(15, 0)) {
    return mk({ key: 'auction_close', label: '收盘集合竞价', short: '尾盘竞价', tone: 'warn', open: true, canOrder: true, canFill: true, next: { at: '15:00', label: '收盘' } })
  }
  // 收盘后：下一节点直接写「下个交易日 MM-DD（周X）09:15」（未接节假日日历，只跳周末）
  const nt = nextTradingDate(ts)
  const nextOpen = { at: `下个交易日 ${fmtTradingDay(nt)} 09:15`, label: '开盘集合竞价', date: `${nt.getFullYear()}-${p2(nt.getMonth() + 1)}-${p2(nt.getDate())}` }
  if (m >= hm(15, 5) && m < hm(15, 30)) {
    return mk({ key: 'after_hours', label: '已收盘 · 盘后固定价格交易（科创板）', short: '已收盘', tone: 'off', open: false, next: nextOpen })
  }
  return mk({ key: 'closed', label: '已收盘', short: '已收盘', tone: 'off', open: false, next: nextOpen })
}

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const p2 = (n) => String(n).padStart(2, '0')

/** 下一个交易日日期（严格晚于 ts 当天；只跳周末 —— 未接法定节假日日历） */
export function nextTradingDate(ts = Date.now()) {
  const d = new Date(ts)
  const n = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  do {
    n.setDate(n.getDate() + 1)
  } while (n.getDay() === 0 || n.getDay() === 6)
  return n
}

/** 日期直观点：MM-DD（周X） */
export function fmtTradingDay(d) {
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())}（${WEEKDAY_CN[d.getDay()]}）`
}

/** 当前不能撤单的原因（能撤返回空串）；用于拒绝撤单时的提示 */
export function cancelBlockReason(session) {
  if (!session) return '市况未知'
  if (session.canCancel) return ''
  switch (session.key) {
    case 'auction_lock':
    case 'pre_open':
      return '集合竞价锁单 / 开盘前静默期（9:20–9:30）不可撤单'
    case 'lunch':
      return '午间休市（11:30–13:00）不处理撤单'
    case 'auction_close':
      return '收盘集合竞价（14:57–15:00）不可撤单'
    case 'pre':
      return '还没开盘（9:15 才开始接受申报 / 撤单）'
    case 'weekend':
      return '周末休市，不可撤单'
    default:
      return '非交易时段不可撤单'
  }
}

/** 当前不能下单的原因（能报单返回空串）：真实券商口径 —— 闭市 / 午休 / 盘前 / 周末都不能申报（可申报：交易日 9:15–11:30、13:00–15:00） */
export function orderBlockReason(session) {
  if (!session) return '市况未知，无法下单'
  if (session.canOrder) return ''
  switch (session.key) {
    case 'pre':
      return '还没开盘（交易日 9:15 开始接受申报），无法下单'
    case 'lunch':
      return '午间休市（11:30–13:00），无法下单'
    case 'weekend':
      return '周末休市，无法下单'
    default:
      return '已闭市，无法下单（可申报时段：交易日 9:15–11:30、13:00–15:00）'
  }
}

/** 涨跌幅限制（%）：主板 ±10、创业板/科创板 ±20、北交所 ±30；ST / *ST 主板 ±5 */
export function priceLimitPct({ code = '', name = '' } = {}) {
  if (/ST/i.test(String(name || ''))) return 5
  const c = String(code || '').replace(/^(sh|sz|bj)/i, '')
  if (c.startsWith('300') || c.startsWith('301') || c.startsWith('688') || c.startsWith('689')) return 20
  if (c.startsWith('8') || c.startsWith('4') || c.startsWith('92')) return 30
  return 10
}

/** 当日涨跌停价（需昨收）；没有昨收返回 null */
export function priceLimitOf({ code = '', name = '', prevClose } = {}) {
  const p = Number(prevClose)
  if (!(p > 0)) return null
  const pct = priceLimitPct({ code, name })
  return { pct, up: round2(p * (1 + pct / 100)), down: round2(p * (1 - pct / 100)) }
}
