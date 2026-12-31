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
