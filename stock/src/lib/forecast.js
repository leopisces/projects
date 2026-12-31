// 未来走势判断（预测）+ 购买价值判断（是否值得买入）—— 纯函数，浏览器与 node:test 共用
//
// 用户 2026-12-31 定调：判断一只股票有没有购买价值，先得对它「未来的走势」有判断，
// 才能决定值不值得买；判断和实际之间必然有偏差，这个偏差就是复盘校准、调整策略的依据。
//
// 所以这里输出两样东西：
//   ① forecastTrend()  未来 N（默认 20）个交易日的走势判断：方向（偏多 / 中性 / 偏空）+ 预期收益 +
//      预期区间（≈68% 概率）+ 上涨概率 + 判断依据 —— 是「概率化的基准情形」，不是保证。
//   ② judgeBuyValue()  购买价值：把走势判断换算成期望值（胜率 × 上涨空间 − 败率 × 止损距离）
//      + 盈亏比 → 值得买入 / 观察 / 不值得。
//
// 走势判断口径（可复核、可复盘；不许写成「必涨/必跌」保证）：
//   expectedReturnPct = 因子项 + 趋势项 + 技术倾向项 + 动量项 − 过热惩罚
//     因子项   = (综合评分 − 50) / 50 × 6           质量/成长/估值/分红/趋势 长期溢价的代理（缺评分按 0）
//     趋势项   = 上升 +2.5 / 震荡 0 / 下降 −4.0      均线排列（tech.trend）
//     技术倾向 = biasScore / 100 × 3                MACD/RSI/BOLL 规则打分（见 indicators.js）
//     动量项   = clamp(chg60, −40, 40) / 40 × 2      60 日动量（温和动量，过热另罚）
//     过热惩罚 = RSI>70 或 60日涨幅≥50 → −3；RSI<30 → +1.5（超跌反弹赔率）
//   波动 σ_h = ATR%(日) × 0.7 × √观察期（ATR 当日波幅近似日波动；缺失按 2.2%）
//   预期区间 = [预期 − σ_h, 预期 + σ_h]（正态近似 ≈68% 概率区间）
//   上涨概率 = Φ(预期 / σ_h)（正态 CDF 近似）
//   方向     = z = 预期/σ_h：z ≥ 0.15 偏多；z ≤ −0.15 偏空；其余中性
//
// 实际 vs 预测的偏差在 review.js 里算（deviation：实际 − 预测、方向是否命中、是否落在区间内），
// 再进 summarizeReviews 的 forecast 汇总 → suggestAdjustments 给出「预测偏乐观/偏保守、方向命中率低、区间太窄」等改策略建议。

import { round2, roundTo } from './format.js'

export const FORECAST_HORIZON = 20

const num = (v) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const signed = (v) => `${v > 0 ? '+' : ''}${round2(v)}`

// 正态分布 CDF（Abramowitz & Stegun 7.1.26 误差函数近似，精度 1e-7 足够）
function erf(x) {
  const s = x < 0 ? -1 : 1
  const a = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * a)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a)
  return s * y
}
const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2))

/**
 * 未来走势判断（默认 20 个交易日）
 * @param args.row /api/screen|/api/stock 的行（score.total / price）
 * @param args.tech analyzeTechnicals 的输出（trend / biasScore / chg60 / rsi / atrPct）
 * @returns { ok, horizonDays, direction, directionLabel, expectedReturnPct, volPct, lowPct, highPct,
 *            upProb, confidence, confidenceLabel, expectedPrice, bandLow, bandHigh, price, drivers, summary, method }
 */
export function forecastTrend({ row, tech, horizonDays = FORECAST_HORIZON, calibration = null } = {}) {
  const price = num(tech?.price) ?? num(row?.price)
  if (!(price > 0)) return { ok: false, reason: '没有价格，无法判断未来走势' }
  const h = Math.max(1, Math.round(Number(horizonDays) || FORECAST_HORIZON))
  // 预测校准（系统自进化按「实际 − 预测」的偏差改，见 evolve.js / screen.js calibration）
  const biasPct = clamp(num(calibration?.biasPct) ?? 0, -15, 15)
  const rangeScale = clamp(num(calibration?.rangeScale) ?? 1, 0.6, 2.5)
  const drivers = []

  const scoreTotal = num(row?.score?.total)
  const factorPart = scoreTotal == null ? 0 : round2(((scoreTotal - 50) / 50) * 6)
  drivers.push({
    key: 'factor',
    label: '综合评分',
    value: scoreTotal == null ? '—' : scoreTotal.toFixed(1),
    contribPct: factorPart,
    note: scoreTotal == null ? '缺评分 → 按 0 计' : `(评分 − 50) / 50 × 6 = ${signed(factorPart)}%`,
  })

  const trend = tech?.trend || null
  const trendPart = trend === 'up' ? 2.5 : trend === 'down' ? -4 : 0
  drivers.push({
    key: 'trend',
    label: '趋势（均线排列）',
    value: trend === 'up' ? '上升趋势' : trend === 'down' ? '下降趋势' : trend === 'range' ? '震荡' : '—',
    contribPct: trendPart,
    note: trend === 'up' ? '价格 > MA20 > MA60：中期趋势偏强 +2.5%' : trend === 'down' ? '空头排列：不接飞刀 −4%' : trend === 'range' ? '均线缠绕：不加不减 0%' : '缺技术面 → 按 0 计',
  })

  const biasScore = num(tech?.biasScore)
  const biasPart = biasScore == null ? 0 : round2((clamp(biasScore, -100, 100) / 100) * 3)
  drivers.push({
    key: 'bias',
    label: '技术倾向（bias）',
    value: biasScore == null ? '—' : String(biasScore),
    contribPct: biasPart,
    note: `biasScore / 100 × 3 = ${signed(biasPart)}%`,
  })

  const chg60 = num(tech?.chg60)
  const momPart = chg60 == null ? 0 : round2((clamp(chg60, -40, 40) / 40) * 2)
  drivers.push({
    key: 'momentum',
    label: '60 日动量',
    value: chg60 == null ? '—' : `${signed(chg60)}%`,
    contribPct: momPart,
    note: `clamp(60日涨幅, ±40) / 40 × 2 = ${signed(momPart)}%`,
  })

  const rsi = num(tech?.rsi)
  let heatPart = 0
  let heatNote = '无过热 / 超跌'
  if ((rsi != null && rsi > 70) || (chg60 != null && chg60 >= 50)) {
    heatPart = -3
    heatNote = `短期偏热（RSI ${rsi == null ? '—' : round2(rsi)}、60 日 ${chg60 == null ? '—' : signed(chg60) + '%'}）→ 均值回归风险 −3%`
  } else if (rsi != null && rsi < 30) {
    heatPart = 1.5
    heatNote = `RSI ${round2(rsi)} 超跌 → 反弹赔率 +1.5%`
  }
  drivers.push({ key: 'heat', label: '过热 / 超跌', value: rsi == null ? '—' : `RSI ${round2(rsi)}`, contribPct: heatPart, note: heatNote })

  const rawExpected = factorPart + trendPart + biasPart + momPart + heatPart
  if (biasPct !== 0) {
    drivers.push({
      key: 'calibration',
      label: '预测校准（系统自进化）',
      value: `${biasPct > 0 ? '+' : ''}${biasPct}%`,
      contribPct: biasPct,
      note: `按「实际 − 预测」的历史偏差自动修正预期收益 ${biasPct > 0 ? '+' : ''}${biasPct}%`,
    })
  }
  const expectedReturnPct = round2(clamp(rawExpected + biasPct, -30, 40))

  const atrPct = num(tech?.atrPct)
  const dailyVol = atrPct != null && atrPct > 0 ? atrPct * 0.7 : 2.2 // 缺 ATR 按 2.2%/日
  const volPct = round2(clamp(dailyVol * Math.sqrt(h) * rangeScale, 3, 60))
  if (rangeScale !== 1) {
    drivers.push({
      key: 'rangeScale',
      label: '区间校准（系统自进化）',
      value: `×${rangeScale}`,
      contribPct: 0,
      note: `预期区间放大倍数 ×${rangeScale}（按实际走势是否落在区间内自动调）`,
    })
  }
  const lowPct = round2(expectedReturnPct - volPct)
  const highPct = round2(expectedReturnPct + volPct)
  const z = volPct > 0 ? expectedReturnPct / volPct : 0
  const upProb = roundTo(clamp(normCdf(z), 0.05, 0.95) * 100, 1)
  const direction = z >= 0.15 ? 'up' : z <= -0.15 ? 'down' : 'flat'
  const directionLabel = direction === 'up' ? '偏多' : direction === 'down' ? '偏空' : '中性'
  const confidence = tech?.ok && scoreTotal != null && Math.abs(z) >= 0.5 ? 'high' : Math.abs(z) >= 0.25 ? 'mid' : 'low'
  const confidenceLabel = confidence === 'high' ? '较高' : confidence === 'mid' ? '中等' : '偏低'

  return {
    ok: true,
    horizonDays: h,
    direction,
    directionLabel,
    expectedReturnPct,
    volPct,
    lowPct,
    highPct,
    upProb,
    confidence,
    confidenceLabel,
    price: round2(price),
    expectedPrice: round2(price * (1 + expectedReturnPct / 100)),
    bandLow: round2(price * (1 + lowPct / 100)),
    bandHigh: round2(price * (1 + highPct / 100)),
    drivers,
    calibration: { biasPct, rangeScale },
    summary: `未来 ${h} 个交易日${directionLabel}：预期 ${signed(expectedReturnPct)}%（区间 ${signed(lowPct)}% ~ ${signed(highPct)}%），上涨概率 ${upProb}%`,
    method: '预期 = 因子项 + 趋势项 + 技术倾向 + 动量 − 过热；区间 = ±ATR%×0.7×√观察期',
  }
}

/**
 * 购买价值判断：未来走势判断 × 盈亏比 → 值得买入 / 观察 / 不值得
 *   上涨空间 = (目标价 − 现价) / 现价（目标取买卖点计划第一目标，没有就用预测目标价）
 *   下跌风险 = (现价 − 止损价) / 现价
 *   期望值 EV = 上涨概率 × 上涨空间 − (1 − 上涨概率) × 下跌风险
 *   盈亏比 R  = 上涨空间 / 下跌风险
 *   → 方向偏空 或 EV ≤ 0：不值得；方向偏多 且 EV ≥ 2% 且 R ≥ 1.5：值得买入；其余：观察
 */
export function judgeBuyValue({ forecast, plan, price } = {}) {
  if (!forecast || !forecast.ok) return { ok: false, verdict: 'unknown', verdictLabel: '数据不足', reason: '没有走势判断', evPct: null, rewardRisk: null, upsidePct: null, downsidePct: null }
  const px = num(price) ?? num(forecast.price)
  const target = num(plan?.targets?.[0]) ?? num(forecast.expectedPrice)
  const stop = num(plan?.stopLoss)
  const upsidePct = px > 0 && target > 0 ? round2(((target - px) / px) * 100) : null
  const downsidePct = px > 0 && stop > 0 && stop < px ? round2(((px - stop) / px) * 100) : null
  const p = clamp(Number(forecast.upProb) / 100, 0, 1)
  const evPct =
    upsidePct != null && downsidePct != null && downsidePct > 0
      ? round2(p * Math.max(0, upsidePct) - (1 - p) * downsidePct)
      : round2(forecast.expectedReturnPct)
  const rewardRisk = upsidePct != null && downsidePct != null && downsidePct > 0 ? round2(upsidePct / downsidePct) : null

  let verdict = 'watch'
  let reason = ''
  if (forecast.direction === 'down') {
    verdict = 'avoid'
    reason = `未来 ${forecast.horizonDays} 日走势判断偏空（预期 ${signed(forecast.expectedReturnPct)}%）→ 不值得买入`
  } else if (evPct <= 0) {
    verdict = 'avoid'
    reason = `期望值 ${signed(evPct)}% ≤ 0（胜率 ${forecast.upProb}% × 上涨空间 ${upsidePct == null ? '—' : upsidePct + '%'} − 败率 × 止损 ${downsidePct == null ? '—' : downsidePct + '%'}）→ 不值得买入`
  } else if (forecast.direction === 'up' && evPct >= 2 && (rewardRisk == null || rewardRisk >= 1.5)) {
    verdict = 'worth'
    reason = `方向偏多、期望值 ${signed(evPct)}%${rewardRisk != null ? `、盈亏比 ${rewardRisk}` : ''} → 值得买入`
  } else {
    verdict = 'watch'
    reason = `期望值 ${signed(evPct)}% 但方向/赔率还不够（${forecast.directionLabel}${rewardRisk != null ? `，盈亏比 ${rewardRisk}` : ''}）→ 观察，等更好的位置`
  }
  return {
    ok: true,
    verdict,
    verdictLabel: verdict === 'worth' ? '值得买入' : verdict === 'avoid' ? '不值得' : '观察',
    evPct,
    rewardRisk,
    upsidePct,
    downsidePct,
    upProb: forecast.upProb,
    direction: forecast.direction,
    directionLabel: forecast.directionLabel,
    targetPrice: target ?? null,
    stopPrice: stop ?? null,
    reason,
  }
}

/** 持久化归一：走势判断（坏数据丢字段返回 null，不抛错） */
export function normalizeForecast(raw) {
  if (!raw || typeof raw !== 'object') return null
  const direction = ['up', 'flat', 'down'].includes(raw.direction) ? raw.direction : ''
  const expected = num(raw.expectedReturnPct)
  if (!direction || expected == null) return null
  const x = round2(clamp(expected, -100, 200))
  const vol = round2(clamp(num(raw.volPct) ?? 0, 0, 200))
  const lowRaw = num(raw.lowPct)
  const highRaw = num(raw.highPct)
  const upProb = roundTo(clamp(num(raw.upProb) ?? 50, 0, 100), 1)
  const price = num(raw.price)
  const expectedPrice = num(raw.expectedPrice)
  return {
    horizonDays: Math.max(1, Math.round(num(raw.horizonDays) ?? FORECAST_HORIZON)),
    direction,
    directionLabel: direction === 'up' ? '偏多' : direction === 'down' ? '偏空' : '中性',
    expectedReturnPct: x,
    volPct: vol,
    lowPct: round2(lowRaw == null ? x - vol : lowRaw),
    highPct: round2(highRaw == null ? x + vol : highRaw),
    upProb,
    confidence: ['high', 'mid', 'low'].includes(raw.confidence) ? raw.confidence : 'low',
    price: price > 0 ? round2(price) : null,
    expectedPrice: expectedPrice > 0 ? round2(expectedPrice) : null,
  }
}

/** 持久化归一：购买价值判断 */
export function normalizeBuyValue(raw) {
  if (!raw || typeof raw !== 'object') return null
  const verdict = ['worth', 'watch', 'avoid'].includes(raw.verdict) ? raw.verdict : ''
  if (!verdict) return null
  const r2 = (v) => (num(v) == null ? null : round2(num(v)))
  return {
    verdict,
    verdictLabel: verdict === 'worth' ? '值得买入' : verdict === 'avoid' ? '不值得' : '观察',
    evPct: r2(raw.evPct),
    rewardRisk: r2(raw.rewardRisk),
    upsidePct: r2(raw.upsidePct),
    downsidePct: r2(raw.downsidePct),
    targetPrice: num(raw.targetPrice) > 0 ? round2(num(raw.targetPrice)) : null,
    stopPrice: num(raw.stopPrice) > 0 ? round2(num(raw.stopPrice)) : null,
    reason: String(raw.reason || '').slice(0, 200),
  }
}
