// 买卖点参考（纪律化的「什么时候买 / 什么时候卖」），纯函数
//
// 输入是 analyzeTechnicals() 的输出（均线 / 布林 / RSI / 60 日涨幅 / 参考位），
// 输出是一条可执行的计划：时机（stance）、买入参考区、触发条件、止损、分档止盈 / 卖出规则。
//
// 重要：这是规则化的纪律工具，不是预测。它只回答「按现在的位置，按规则该怎么做」，
// 不保证涨跌（见 docs/策略方法论.md §2 与 §5）。

import { round2 } from './format.js'

export const STANCES = {
  buy_now: { label: '回踩到位 · 可分批', tone: 'buy', rank: 0 },
  wait_pullback: { label: '等回踩', tone: 'wait', rank: 1 },
  left_watch: { label: '震荡超跌 · 轻仓试探', tone: 'wait', rank: 2 },
  breakout_watch: { label: '等突破', tone: 'wait', rank: 3 },
  avoid: { label: '观望（趋势走坏）', tone: 'avoid', rank: 4 },
}

export function stanceRank(stance) {
  return STANCES[stance]?.rank ?? 9
}

export function stanceLabel(stance) {
  return STANCES[stance]?.label || '观察'
}

const fmt = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : round2(Number(v)).toFixed(2))

/** tech → 买卖点计划；数据不足返回 null */
export function buildTradePlan(tech) {
  if (!tech || !tech.ok) return null

  const price = Number(tech.price)
  const ma = tech.ma || {}
  const ma20 = Number.isFinite(ma.ma20) ? ma.ma20 : null
  const ma60 = Number.isFinite(ma.ma60) ? ma.ma60 : null
  const rsi = Number.isFinite(tech.rsi) ? tech.rsi : null
  const boll = tech.boll || {}
  const levels = tech.levels || {}
  const zone = Array.isArray(levels.buyZone) && levels.buyZone.length === 2 ? levels.buyZone : null
  const stopLoss = Number.isFinite(levels.stopLoss) ? levels.stopLoss : null
  const resistance = Array.isArray(levels.resistance) ? levels.resistance : []
  const chg60 = Number.isFinite(tech.chg60) ? tech.chg60 : null

  const hot =
    (rsi != null && rsi > 70) ||
    (chg60 != null && chg60 >= 50) ||
    (Number.isFinite(boll.upper) && price >= boll.upper)
  const oversold = (rsi != null && rsi < 32) || (Number.isFinite(boll.lower) && price <= boll.lower)

  const buyZone = zone || (ma20 != null ? [round2(ma20 * 0.98), round2(ma20 * 1.015)] : null)
  const zoneText = buyZone ? `${fmt(buyZone[0])}–${fmt(buyZone[1])}` : ma20 != null ? fmt(ma20) : ''

  let stance = 'breakout_watch'
  let trigger = ''
  let triggerPrice = null // 委托触发价：等回踩 = 限价（买入区上沿）；等突破 = 压力位；其余 null
  let targets = Array.isArray(levels.takeProfit) ? levels.takeProfit.slice(0, 2) : []

  if (tech.trend === 'up' && ma20 != null) {
    const gap = (price - ma20) / ma20
    if (gap <= 0.03 && !hot) {
      stance = 'buy_now'
      triggerPrice = null
      trigger = `现价在 MA20（${fmt(ma20)}）上方 3% 以内：可在 ${zoneText || fmt(ma20)} 分批建仓，跌破 ${fmt(stopLoss)} 止损`
    } else if (hot) {
      stance = 'wait_pullback'
      triggerPrice = buyZone ? buyZone[1] : null
      trigger = `短期偏热（RSI ${rsi == null ? '—' : round2(rsi)}、60 日 ${chg60 == null ? '—' : round2(chg60) + '%'}）：不追高，等回落至 ${zoneText || fmt(ma20)} 再分批`
    } else {
      stance = 'wait_pullback'
      triggerPrice = buyZone ? buyZone[1] : null
      trigger = `趋势向上但离 MA20 已有 ${(gap * 100).toFixed(1)}%：不追高，等回踩 ${zoneText || fmt(ma20)} 一带再买`
    }
  } else if (tech.trend === 'range') {
    if (oversold && Number.isFinite(boll.lower)) {
      stance = 'left_watch'
      triggerPrice = buyZone ? buyZone[1] : null
      trigger = `震荡市超跌：布林下轨附近 ${zoneText || fmt(boll.lower)} 轻仓试探，跌破 ${fmt(stopLoss)} 止损`
    } else {
      stance = 'breakout_watch'
      const breakout = Number(resistance[0])
      if (breakout > 0) {
        triggerPrice = round2(breakout)
        // 突破单的目标不能就是触发价：取下一个压力位，没有就按 +8% / +15% 量化
        const t1 = Number(resistance[1]) > breakout ? Number(resistance[1]) : round2(breakout * 1.08)
        const t2 = Number(resistance[2]) > t1 ? Number(resistance[2]) : Math.max(round2(breakout * 1.15), round2(t1 * 1.06))
        targets = [t1, t2]
      }
      trigger = `震荡市：等放量站上 ${fmt(resistance[0])} 再考虑，追突破也要设好止损`
    }
  } else {
    stance = 'avoid'
    trigger = `均线空头排列：不接飞刀，等站回 MA60（${fmt(ma60)}）再评估`
  }

  // 技术面偏空时一律降级为观望（不鼓励逆势）
  if (tech.bias === 'bear' && stance !== 'avoid') {
    stance = 'avoid'
    trigger = `技术面偏空（bias ${tech.biasScore}）：先观望，等站上 ${fmt(ma60 ?? ma20)} 再评估`
  }

  if (stance === 'avoid') triggerPrice = null

  const sellRules = []
  if (targets.length) {
    sellRules.push(`到 ${fmt(targets[0])} 减半止盈${targets[1] ? `；到 ${fmt(targets[1])} 再减或清仓` : ''}`)
  }
  if (stopLoss != null) sellRules.push(`跌破 ${fmt(stopLoss)} 无条件止损`)
  if (ma20 != null) sellRules.push(`跌破 MA20（${fmt(ma20)}）且 3 个交易日不收回 → 减仓一半`)
  if (ma60 != null) sellRules.push(`跌破 MA60（${fmt(ma60)}）→ 清仓离场`)
  if (hot) sellRules.push('已持有且短期超买（RSI > 70 / 触布林上轨 / 60 日涨超 50%）→ 可先止盈一部分')

  const meta = STANCES[stance] || STANCES.breakout_watch
  return {
    stance,
    label: meta.label,
    tone: meta.tone,
    buyZone,
    triggerPrice,
    trigger,
    stopLoss,
    targets,
    sellRules,
    hot,
    oversold,
    horizonDays: 20,
    summary: `${meta.label}：${trigger}`,
  }
}


// ---------- 推荐优先级（"排前面的一般就是最具推荐性的"）----------
//
// 排序口径（两步）：
//   ① 买入时机可执行性：回踩到位 buy_now(0) > 等回踩 wait_pullback(1) > 等突破 breakout_watch(2)
//      > 震荡超跌 left_watch(3) > 观望 avoid(4) / 无计划(5)
//   ② 同一档内按选股综合评分降序（同分看总市值大的在前）
// 所以「推荐列表」第 1 名 = 现在就能按规则分批买、且综合评分最高的那只。

export const STANCE_PRIORITY = { buy_now: 0, wait_pullback: 1, breakout_watch: 2, left_watch: 3, avoid: 4 }

/** 推荐分档：越小越优先 */
export function recommendBucket(row) {
  const stance = row?.tech?.plan?.stance
  if (stance && stance in STANCE_PRIORITY) return STANCE_PRIORITY[stance]
  if (row?.tech && row.tech.ok === false) return 5
  return 5 // 没有技术面 / 没有计划 → 只做观察，不进推荐前排
}

/** 按推荐优先级排序（返回新数组）：时机分档 → 评分降序 → 市值降序 */
/** 综合推荐排序（2027-01-04 用户：「我不仅仅买股票，ETF 也要给我推荐，综合推荐进来」）：
 *  先按时机分档（回踩到位 > 等回踩 > 震荡超跌 > 等突破 > 观望），同一档内 A 股与 ETF 交替出现
 *  （A 股按评分降序、ETF 按成交额降序，各自保持原顺序）→ 两类都能进推荐前排，不会一边把另一边全挤掉。 */
export function mergeRecommendations(stocks = [], etfs = [], { limit = 30 } = {}) {
  const buckets = new Map()
  const put = (row, side) => {
    const b = recommendBucket(row)
    if (!buckets.has(b)) buckets.set(b, { stock: [], etf: [] })
    buckets.get(b)[side].push(row)
  }
  for (const r of Array.isArray(stocks) ? stocks : []) put(r, 'stock')
  for (const r of Array.isArray(etfs) ? etfs : []) put(r, 'etf')
  const out = []
  for (const b of [...buckets.keys()].sort((x, y) => x - y)) {
    const { stock, etf } = buckets.get(b)
    let i = 0
    let j = 0
    while (i < stock.length || j < etf.length) {
      if (i < stock.length) out.push(stock[i++])
      if (j < etf.length) out.push(etf[j++])
    }
  }
  return out.slice(0, Math.max(1, limit))
}

export function sortByRecommendation(rows = []) {
  return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
    const ba = recommendBucket(a)
    const bb = recommendBucket(b)
    if (ba !== bb) return ba - bb
    const sa = Number(a?.score?.total) || 0
    const sb = Number(b?.score?.total) || 0
    if (sb !== sa) return sb - sa
    return (Number(b?.marketCap) || 0) - (Number(a?.marketCap) || 0)
  })
}
