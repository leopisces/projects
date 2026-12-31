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
