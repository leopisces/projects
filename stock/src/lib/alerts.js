// 买卖点提醒（手机 APK 推送 / 页面「今日操作指引」共用；纯函数，浏览器 + node:test 共用）
//
// 用户 2027-01-04：「做个手机端 apk 到了买卖点给我发通知」+「可以用来指导我实际操作」
// → 提醒不能只写「某股到了买点」，要写成一句能照着操作的指引：
//   【买入】现价 / 买入区 / 建议买多少股（100 股整数倍 + 预估费用）/ 止损价与最大亏损 / 目标 1、目标 2 / 依据；
//   【卖出】止损清仓 / 到目标 1 减半 / 到目标 2 清仓，写清卖多少股、按现价能拿回多少钱、大概盈亏。
//
// 口径与模拟账户完全一致（不另写一套）：
//   - 买入：复用 plan.stance（回踩到位 / 等回踩 / 等突破 / 观望）+ 费用门槛 tradeEconomics
//     （目标 1 扣掉往返费用净赚不到本金 MIN_NET_PROFIT_PCT% 的，不提醒去买 —— 那种做了就是白忙）；
//   - 卖出：直接复用 sim.js 的 checkAutoSell（止损 / 目标 1 过费用门槛 / 目标 2）；
//   - 每个提醒有稳定的 id（含日期）→ 手机端按 id 去重，同一天同一信号只响一次。

import { round2, round3, roundTo, todayStr } from './format.js'
import { tradeEconomics, estimateFee, MIN_NET_PROFIT_PCT } from './paper.js'
import { checkAutoSell } from './sim.js'
import { stanceLabel } from './plan.js'
import { codeOf } from './codes.js'

/** 目标 1：有目标位用 targets[0]；没有（近期无压力位）按 +8% 估（同 planSimOrders 的费用门槛口径） */
export function target1Of(plan, entryPrice, targets = null) {
  const list = Array.isArray(targets) ? targets : Array.isArray(plan?.targets) ? plan.targets : []
  const t1 = Number(list[0])
  if (t1 > Number(entryPrice)) return round2(t1)
  const t2 = Number(list[1])
  if (t2 > Number(entryPrice)) return round2(t2)
  return round2(Number(entryPrice) * 1.08)
}

/**
 * 一只候选的买入提醒（没到买点 / 费用门槛没过 → null）
 * @returns null | { id, type:'buy', kind:'buy', level:'buy', symbol, code, name, price, triggerPrice, buyZone,
 *   qty, amount, lots, fee, estCost, stopLoss, riskAmount, riskPct, targets, target1, netAtTarget1, netPctAtTarget1,
 *   minTargetPrice, stance, stanceLabel, score, title, body, action, why, at, date }
 */
export function buyAlertFor(row, { capital = 0, now = Date.now() } = {}) {
  const plan = row?.tech?.plan
  const symbol = row?.symbol
  const price = Number(row?.price)
  if (!plan || !symbol || !(price > 0)) return null
  const stance = plan.stance
  if (!stance || stance === 'avoid') return null

  let entry = 0
  let hit = false
  let where = ''

  if (stance === 'buy_now') {
    // 回踩到位：现价就在买入区 / MA20 上方 3% 以内 → 按现价买
    entry = round2(price)
    hit = true
    const zone = Array.isArray(plan.buyZone) && plan.buyZone.length === 2 ? plan.buyZone : null
    where = zone ? `现价 ${price} 已进买入区 ${zone[0]}–${zone[1]}（回踩到位）` : `现价 ${price} 回踩到位（MA20 上方 3% 以内）`
  } else if (stance === 'wait_pullback' || stance === 'left_watch') {
    const limit = Number(plan.buyZone?.[1])
    if (!(limit > 0)) return null
    entry = round2(limit)
    hit = price <= limit
    where = `现价 ${price} 回踩到买入区上沿 ${entry}（${stanceLabel(stance)}）`
  } else if (stance === 'breakout_watch') {
    const trig = Number(plan.triggerPrice ?? plan.targets?.[0] ?? row?.tech?.levels?.resistance?.[0])
    if (!(trig > 0)) return null
    entry = round2(trig)
    hit = price >= entry
    where = `现价 ${price} 站上突破触发价 ${entry}（等突破）`
  } else {
    return null
  }
  if (!hit) return null

  // 费用门槛（与 planSimOrders 同一道）：1 手（100 股）到目标 1 卖，扣掉往返费用净赚 < 本金 1% → 不提醒买
  const t1 = target1Of(plan, entry)
  const econ = tradeEconomics({ entryPrice: entry, qty: 100, targetPrice: t1 })
  if (econ && !econ.ok) return null

  const qty = 100 // 1 手铺底（A 股最小买入单位）
  const amount = round2(entry * qty)
  const buyFee = estimateFee({ side: 'buy', price: entry, qty }).total
  const estCost = round2(amount + buyFee)
  const stopLoss = Number(plan.stopLoss) > 0 ? round2(plan.stopLoss) : null
  const riskAmount = stopLoss && stopLoss < entry ? round2((entry - stopLoss) * qty) : null
  const riskPct = riskAmount && capital > 0 ? roundTo((riskAmount / capital) * 100, 2) : null
  const targets = Array.isArray(plan.targets) ? plan.targets.filter((v) => Number(v) > 0).map((v) => round2(v)).slice(0, 2) : []
  const date = todayStr(now)
  // 买不起 1 手的（1 手成本 > 账本本金）不提醒去买 —— 与 planSimOrders「买不起 1 手就跳过」同口径
  const affordable = !(Number(capital) > 0) || estCost <= Number(capital) + 1e-6
  const isEtf = String(row?.kind || '') === 'ETF'
  const why = `${stanceLabel(stance)}${row?.score?.total ? ` · 评分 ${round2(row.score.total)}` : ''}${row?.industry ? ` · ${row.industry}` : isEtf ? ' · ETF' : ''}`

  const parts = [
    where,
    `建议买 1 手 ${qty} 股（约 ${estCost} 元，含买入费 ${buyFee} 元）`,
    stopLoss ? `止损 ${stopLoss}${riskAmount != null ? `（最多亏约 ${riskAmount} 元${riskPct != null ? `，占本金 ${riskPct}%` : ''}）` : ''}` : '未给止损位（谨慎）',
    `目标 1 ${t1}（扣费净赚约 ${econ ? econ.net : '—'} 元）${targets[1] ? ` · 目标 2 ${targets[1]}` : ''}`,
    `依据：${why}`,
  ]

  return {
    id: `buy:${symbol}:${date}:${stance}`,
    type: 'buy',
    kind: 'buy',
    level: 'buy',
    symbol,
    code: row?.code || codeOf(symbol),
    name: row?.name || '',
    price: round2(price),
    triggerPrice: entry,
    buyZone: Array.isArray(plan.buyZone) ? plan.buyZone : null,
    qty,
    amount,
    buyFee,
    estCost,
    affordable,
    stopLoss,
    riskAmount,
    riskPct,
    targets,
    target1: t1,
    netAtTarget1: econ ? econ.net : null,
    netPctAtTarget1: econ ? econ.netPct : null,
    minTargetPrice: econ ? econ.minTargetPrice : null,
    minNetPct: MIN_NET_PROFIT_PCT,
    stance,
    stanceLabel: stanceLabel(stance),
    score: row?.score?.total ?? null,
    asset: isEtf ? 'ETF' : 'A股',
    title: `买入点：${row?.name || row?.code || symbol} ${row?.code || codeOf(symbol)}`,
    body: parts.join(' · '),
    action: `买入 ${qty} 股（约 ${estCost} 元）`,
    why,
    at: now,
    date,
  }
}

/** 持仓的卖出提醒：直接复用 checkAutoSell（止损 / 目标 1 过费用门槛 / 目标 2），再补上「卖多少、拿回多少、盈亏」 */
export function sellAlerts({ holdings = [], quotes = {}, orders = [], now = Date.now() } = {}) {
  const sells = checkAutoSell({ holdings, quotes, orders })
  const date = todayStr(now)
  const out = []
  for (const s of sells) {
    const order = (orders || []).find((o) => o.id === s.orderId) || null
    const holding = (holdings || []).find((h) => h.symbol === s.symbol) || null
    const shares = Math.round(Number(s.shares) || 0)
    const price = Number(s.price) || 0
    if (!(shares > 0) || !(price > 0)) continue
    const sellFee = estimateFee({ side: 'sell', price, qty: shares }).total
    const proceeds = round2(price * shares - sellFee)
    const avg = Number(holding?.avgCost) || 0
    const pnl = avg > 0 ? round2((price - avg) * shares - sellFee) : null
    const pnlPct = avg > 0 ? roundTo(((price - avg) / avg) * 100, 2) : null
    const held = Number(holding?.shares) || shares
    const all = shares >= held
    const kind = s.kind === 'stop' ? 'sell-stop' : s.kind === 'target1' ? 'sell-target1' : 'sell-target2'
    const tag = s.kind === 'stop' ? '止损' : s.kind === 'target1' ? '目标 1 减半止盈' : '目标 2 清仓'
    const parts = [
      s.reason,
      `${all ? '清仓' : `卖出 ${shares} 股`} ${shares} 股 @ ${round2(price)}（预计到账 ${proceeds} 元，扣卖出费 ${sellFee} 元）`,
      pnl != null ? `预计盈亏 ${pnl >= 0 ? '+' : ''}${pnl} 元${pnlPct != null ? `（${pnlPct >= 0 ? '+' : ''}${pnlPct}%）` : ''}` : '',
    ].filter(Boolean)
    out.push({
      id: `sell:${s.symbol}:${date}:${s.kind}`,
      type: 'sell',
      kind,
      level: 'sell',
      symbol: s.symbol,
      code: codeOf(s.symbol),
      name: s.name || holding?.name || order?.name || '',
      price: round2(price),
      shares,
      qty: shares,
      all,
      stopLoss: Number(order?.stopLoss) > 0 ? round2(order.stopLoss) : null,
      targets: Array.isArray(order?.targets) ? order.targets : [],
      avgCost: avg > 0 ? round3(avg) : null,
      sellFee,
      proceeds,
      pnl,
      pnlPct,
      title: `${tag}：${s.name || holding?.name || s.symbol}`,
      body: parts.join(' · '),
      action: `${all ? '清仓' : '卖出'} ${shares} 股（约 ${proceeds} 元）`,
      why: s.reason,
      at: now,
      date,
    })
  }
  return out
}

/** 汇总：卖出提醒在前（更急），再买入提醒；同 id 去重 */
export function collectAlerts({ rows = [], holdings = [], quotes = {}, orders = [], capital = 0, now = Date.now() } = {}) {
  const sells = sellAlerts({ holdings, quotes, orders, now })
  const buys = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const a = buyAlertFor(row, { capital, now })
    if (a && a.affordable !== false) buys.push(a) // 买不起 1 手的（1 手成本 > 本金）不提醒
  }
  // 买入提醒：评分高的在前
  buys.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
  const seen = new Set()
  const out = []
  for (const item of [...sells, ...buys]) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}
