// 复盘：把「系统决策（预测）」和「真实走势（K 线）」放在一起算账
//
// 闭环：记录预测 → 拉真实 K 线回填 → 统计胜率/收益/回撤 → 归因到因子标签 → 给调参建议
// 注意：所有统计都只是已发生样本的描述，不代表未来表现（见 docs/策略方法论.md §局限）。

import { round2, roundTo } from './format.js'
import { normalizeForecast, normalizeBuyValue } from './forecast.js'

const num = (v) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

/**
 * 偏差 = 实际 − 预测：方向有没有看对、区间有没有盖住实际走势
 * → 回归复盘校准：预测偏乐观/偏保守、方向命中率、区间覆盖率 → 改策略（权重/门槛/区间宽度/观察期）
 */
export function forecastDeviation(forecast, retPct, horizonDays) {
  const fc = normalizeForecast(forecast)
  const actual = Number(retPct)
  if (!fc || !Number.isFinite(actual)) return null
  const errPct = round2(actual - fc.expectedReturnPct)
  const flatBand = Math.max(2, round2((fc.volPct || 0) * 0.5))
  const directionHit =
    fc.direction === 'up' ? actual > 0 : fc.direction === 'down' ? actual < 0 : Math.abs(actual) <= flatBand
  return {
    horizonDays: Math.max(1, Math.round(Number(horizonDays) || fc.horizonDays)),
    direction: fc.direction,
    expectedRetPct: fc.expectedReturnPct,
    actualRetPct: round2(actual),
    errPct, // 正 = 实际好于预测；负 = 预测偏乐观
    directionHit,
    inRange: actual >= fc.lowPct && actual <= fc.highPct,
    lowPct: fc.lowPct,
    highPct: fc.highPct,
  }
}

/**
 * 用真实 K 线评估一条预测
 * @param pred { id, symbol, name, date:'YYYY-MM-DD', entryPrice, horizonDays, targetPrice, stopPrice, action, strategyVersion, score, tags }
 * @param bars 升序日 K：[{ date, open, close, high, low }]
 */
export function evaluatePrediction(pred, bars = []) {
  const base = {
    id: pred?.id || '',
    symbol: pred?.symbol || '',
    name: pred?.name || '',
    date: pred?.date || '',
    action: pred?.action || 'watch',
    horizonDays: Math.max(1, Math.round(num(pred?.horizonDays) ?? 20)),
    targetPrice: num(pred?.targetPrice),
    stopPrice: num(pred?.stopPrice),
    score: num(pred?.score),
    strategyVersion: num(pred?.strategyVersion),
    tags: pred?.tags || { strengths: [], risks: [] },
    note: pred?.note || '',
    reviewNote: pred?.reviewNote || '',
    forecast: normalizeForecast(pred?.forecast), // 记录时的未来走势判断（老记录没有 → null）
    buyValue: normalizeBuyValue(pred?.buyValue), // 记录时的购买价值判断
  }
  if (!pred || !base.symbol || !base.date) return { ...base, status: 'nodata', verdict: 'nodata', reason: '预测记录不完整' }

  const list = (Array.isArray(bars) ? bars : []).filter((b) => b && b.date && Number.isFinite(Number(b.close)))
  if (!list.length) return { ...base, status: 'nodata', verdict: 'nodata', reason: '没有取到 K 线' }

  const onOrBefore = list.filter((b) => b.date <= base.date)
  const after = list.filter((b) => b.date > base.date)
  const entryFallbackBar = after[0] || onOrBefore[onOrBefore.length - 1] || list[0]
  const entry = num(pred.entryPrice) && num(pred.entryPrice) > 0 ? num(pred.entryPrice) : Number(entryFallbackBar.close)
  if (!(entry > 0)) return { ...base, status: 'nodata', verdict: 'nodata', reason: '记录价格无效' }

  if (!after.length) {
    // 记录当天还没有后续交易日：用最后一根（记录日或之前）的收盘价
    const lastBar = onOrBefore[onOrBefore.length - 1] || list[list.length - 1]
    const retPct = round2(((Number(lastBar.close) - entry) / entry) * 100)
    return {
      ...base, entry: round2(entry), status: 'open', verdict: 'tracking', days: 0,
      lastDate: lastBar.date, lastPrice: round2(lastBar.close), retPct,
      maxGainPct: retPct, maxDrawdownPct: retPct, hitTarget: false, hitStop: false,
      deviation: forecastDeviation(base.forecast, retPct, base.horizonDays),
      series: [{ date: base.date, retPct: 0 }],
    }
  }

  const highs = after.map((b) => Number(b.high))
  const lows = after.map((b) => Number(b.low))
  const lastBar = after[after.length - 1]
  const days = after.length
  const retPct = round2(((Number(lastBar.close) - entry) / entry) * 100)
  const maxHigh = Math.max(...highs)
  const minLow = Math.min(...lows)
  const maxGainPct = round2(((maxHigh - entry) / entry) * 100)
  const maxDrawdownPct = round2(((minLow - entry) / entry) * 100)
  const hitTarget = base.targetPrice != null && base.targetPrice > 0 ? maxHigh >= base.targetPrice : false
  const hitStop = base.stopPrice != null && base.stopPrice > 0 ? minLow <= base.stopPrice : false
  const status = days >= base.horizonDays ? 'closed' : 'open'
  const verdict = status === 'closed' ? (retPct > 0 ? 'win' : retPct < 0 ? 'loss' : 'flat') : 'tracking'

  const series = [{ date: base.date, retPct: 0 }, ...after.map((b) => ({ date: b.date, retPct: round2(((Number(b.close) - entry) / entry) * 100) }))]

  return {
    ...base, entry: round2(entry), status, verdict, days,
    lastDate: lastBar.date, lastPrice: round2(lastBar.close), retPct,
    maxGainPct, maxDrawdownPct, hitTarget, hitStop,
    deviation: forecastDeviation(base.forecast, retPct, base.horizonDays),
    series,
  }
}

function avg(arr) {
  if (!arr.length) return 0
  return arr.reduce((a, b) => a + b, 0) / arr.length
}

function median(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** 汇总复盘统计：总览 / 按策略版本 / 按因子标签（归因） */
export function summarizeReviews(evals = []) {
  const list = (Array.isArray(evals) ? evals : []).filter((e) => e && (e.status === 'open' || e.status === 'closed'))
  const closed = list.filter((e) => e.status === 'closed')
  const open = list.filter((e) => e.status === 'open')
  const wins = closed.filter((e) => e.verdict === 'win')
  const losses = closed.filter((e) => e.verdict === 'loss')
  const flats = closed.filter((e) => e.verdict === 'flat')
  const rets = closed.map((e) => e.retPct)
  const decided = wins.length + losses.length
  const grossWin = wins.reduce((a, e) => a + e.retPct, 0)
  const grossLoss = losses.reduce((a, e) => a + Math.abs(e.retPct), 0)

  // 按策略版本
  const versionMap = new Map()
  for (const e of list) {
    const v = e.strategyVersion ?? 0
    if (!versionMap.has(v)) versionMap.set(v, { version: v, total: 0, open: 0, closed: 0, wins: 0, losses: 0, rets: [], openRets: [] })
    const g = versionMap.get(v)
    g.total++
    if (e.status === 'closed') {
      g.closed++
      g.rets.push(e.retPct)
      if (e.verdict === 'win') g.wins++
      if (e.verdict === 'loss') g.losses++
    } else {
      g.open++
      g.openRets.push(e.retPct)
    }
  }
  const byVersion = [...versionMap.values()]
    .map((g) => ({
      version: g.version, total: g.total, open: g.open, closed: g.closed, wins: g.wins, losses: g.losses,
      winRate: g.wins + g.losses > 0 ? roundTo((g.wins / (g.wins + g.losses)) * 100, 1) : null,
      avgRet: g.closed ? round2(avg(g.rets)) : null,
      openAvgRet: g.open ? round2(avg(g.openRets)) : null,
    }))
    .sort((a, b) => a.version - b.version)

  // 按因子标签归因（key 稳定，label 用于展示）
  const tagMap = new Map()
  for (const e of list) {
    const groups = [
      ...((e.tags?.strengths || []).map((t) => ({ ...t, kind: 'strength' }))),
      ...((e.tags?.risks || []).map((t) => ({ ...t, kind: 'risk' }))),
    ]
    for (const t of groups) {
      const key = `${t.kind}:${t.key}`
      if (!tagMap.has(key)) tagMap.set(key, { kind: t.kind, key: t.key, label: t.label, total: 0, closed: 0, wins: 0, losses: 0, rets: [] })
      const g = tagMap.get(key)
      g.total++
      if (e.status === 'closed') {
        g.closed++
        g.rets.push(e.retPct)
        if (e.verdict === 'win') g.wins++
        if (e.verdict === 'loss') g.losses++
      }
    }
  }
  const byTag = [...tagMap.values()]
    .map((g) => ({
      kind: g.kind, key: g.key, label: g.label, total: g.total, closed: g.closed, wins: g.wins, losses: g.losses,
      winRate: g.wins + g.losses > 0 ? roundTo((g.wins / (g.wins + g.losses)) * 100, 1) : null,
      avgRet: g.closed ? round2(avg(g.rets)) : null,
    }))
    .sort((a, b) => b.closed - a.closed || (b.winRate ?? -1) - (a.winRate ?? -1))

  // 预测偏差（实际 − 预测）：只统计带走势判断、且已结算的样本 → 偏差就是调整策略的依据
  const fcs = closed.map((e) => e.deviation).filter(Boolean)
  let forecast = { n: 0, avgExpected: null, avgActual: null, avgErr: null, avgAbsErr: null, directionHitRate: null, rangeCoverRate: null, bias: null, biasLabel: '样本不足' }
  if (fcs.length) {
    const avgErr = round2(avg(fcs.map((d) => d.errPct)))
    const bias = avgErr <= -2 ? 'optimistic' : avgErr >= 2 ? 'conservative' : 'calibrated'
    forecast = {
      n: fcs.length,
      avgExpected: round2(avg(fcs.map((d) => d.expectedRetPct))),
      avgActual: round2(avg(fcs.map((d) => d.actualRetPct))),
      avgErr,
      avgAbsErr: round2(avg(fcs.map((d) => Math.abs(d.errPct)))),
      directionHitRate: roundTo((fcs.filter((d) => d.directionHit).length / fcs.length) * 100, 1),
      rangeCoverRate: roundTo((fcs.filter((d) => d.inRange).length / fcs.length) * 100, 1),
      bias,
      biasLabel:
        bias === 'optimistic' ? '预测偏乐观（实际低于预测）' : bias === 'conservative' ? '预测偏保守（实际高于预测）' : '偏差收敛（基本吻合）',
    }
  }

  return {
    total: list.length,
    open: open.length,
    closed: closed.length,
    wins: wins.length,
    losses: losses.length,
    flats: flats.length,
    winRate: decided ? roundTo((wins.length / decided) * 100, 1) : null,
    avgRet: closed.length ? round2(avg(rets)) : null,
    medianRet: closed.length ? round2(median(rets)) : null,
    avgWin: wins.length ? round2(avg(wins.map((e) => e.retPct))) : null,
    avgLoss: losses.length ? round2(avg(losses.map((e) => e.retPct))) : null,
    payoff: wins.length && losses.length && grossLoss > 0 ? round2(grossWin / grossLoss) : null,
    avgMaxGain: closed.length ? round2(avg(closed.map((e) => e.maxGainPct))) : null,
    avgMaxDrawdown: closed.length ? round2(avg(closed.map((e) => e.maxDrawdownPct))) : null,
    hitTargetRate: closed.length ? roundTo((closed.filter((e) => e.hitTarget).length / closed.length) * 100, 1) : null,
    hitStopRate: closed.length ? roundTo((closed.filter((e) => e.hitStop).length / closed.length) * 100, 1) : null,
    openAvgRet: open.length ? round2(avg(open.map((e) => e.retPct))) : null,
    best: closed.length ? round2(Math.max(...rets)) : null,
    worst: closed.length ? round2(Math.min(...rets)) : null,
    forecast,
    byVersion,
    byTag,
  }
}

/** 策略校准建议：从归因统计里读出的可执行动作（不是自动调参，由人决定是否改） */
export function suggestAdjustments(stats, strategy) {
  const out = []
  const closed = stats?.closed || 0
  if (closed < 5) out.push(`已结算样本只有 ${closed} 个：先按当前策略（v${strategy?.version ?? 1}）继续记录预测，样本到 5 个以上再调参更可靠。`)

  for (const t of stats?.byTag || []) {
    if (t.kind === 'risk' && t.closed >= 3 && t.winRate != null && t.winRate < 45) {
      out.push(`带风险标签「${t.label}」的预测胜率只有 ${t.winRate}%（${t.closed} 个已结算样本，平均 ${t.avgRet}%）：建议在门槛里更严格地排除这类股票。`)
    }
  }
  for (const t of stats?.byTag || []) {
    if (t.kind === 'strength' && t.closed >= 3 && t.winRate != null && t.winRate >= 60 && (t.avgRet ?? 0) > 0) {
      out.push(`优势标签「${t.label}」的预测胜率 ${t.winRate}%、平均收益 ${t.avgRet}%（${t.closed} 个样本）：这个因子目前有效，可保持或小幅提高对应权重。`)
    }
  }
  if (closed >= 5 && stats.winRate != null && stats.winRate < 45) {
    out.push(`整体胜率 ${stats.winRate}% 偏低：提高入选门槛（ROE / 股息率 / 估值上限），或拉长观察期减少噪声决策。`)
  }
  if (closed >= 5 && stats.avgMaxDrawdown != null && stats.avgMaxDrawdown < -15) {
    out.push(`平均最大回撤 ${stats.avgMaxDrawdown}% 偏大：止损参考位可再收紧，或降低「趋势偏热」股票的权重。`)
  }
  if (closed >= 5 && stats.payoff != null && stats.payoff < 1) {
    out.push(`盈亏比 ${stats.payoff} 小于 1：单笔盈利盖不住单笔亏损，检查是否在 60 日涨幅过高时追高（可下调趋势权重或压紧 60 日涨幅）。`)
  }
  // 预测 vs 实际的偏差 → 调整预测口径 / 风控参数（用户定的闭环：偏差就是改策略的依据）
  const fc = stats?.forecast
  if (fc && fc.n >= 5) {
    if (fc.avgErr != null && fc.avgErr <= -3) {
      out.push(`预测偏差 ${fc.avgErr}%（实际 − 预测，${fc.n} 个已结算样本）：预测偏乐观 → 预期收益打折（下调趋势/动量权重），或把目标价压紧、提高入选门槛。`)
    } else if (fc.avgErr != null && fc.avgErr >= 3) {
      out.push(`预测偏差 +${fc.avgErr}%（实际 − 预测，${fc.n} 个样本）：预测偏保守 → 可适度上调目标价 / 放宽趋势项权重。`)
    }
    if (fc.directionHitRate != null && fc.directionHitRate < 55) {
      out.push(`方向命中率 ${fc.directionHitRate}% 偏低（${fc.n} 个样本）：方向判断不可靠 → 下调趋势 / 动量权重，或拉长观察期减少噪声。`)
    }
    if (fc.rangeCoverRate != null && fc.rangeCoverRate < 60) {
      out.push(`实际走势只有 ${fc.rangeCoverRate}% 落在预期区间内：区间估窄了 → 放宽预期区间（调大波动系数）或降低单笔仓位。`)
    }
    if (fc.avgErr != null && Math.abs(fc.avgErr) < 3 && (fc.directionHitRate ?? 0) >= 60 && (fc.rangeCoverRate ?? 0) >= 60) {
      out.push(`偏差校准良好：方向命中率 ${fc.directionHitRate}%、区间覆盖 ${fc.rangeCoverRate}%、平均偏差 ${fc.avgErr > 0 ? '+' : ''}${fc.avgErr}%（${fc.n} 个样本）→ 当前预测口径有效，保持。`)
    }
  }
  if (!out.length) out.push('当前样本没有明显失效信号：保持策略，继续记录并定期回看即可。')
  return out
}

/** 等权跟投净值曲线：每天对所有「仍在观察期内」的预测取收益均值 */
export function buildEquityCurve(evals = []) {
  const live = (Array.isArray(evals) ? evals : []).filter((e) => e && Array.isArray(e.series) && e.series.length > 0)
  if (!live.length) return []
  const prepared = live.map((e) => ({
    start: e.series[0].date,
    end: e.series[e.series.length - 1].date,
    map: new Map(e.series.map((p) => [p.date, p.retPct])),
    dates: e.series.map((p) => p.date),
  }))
  const allDates = [...new Set(live.flatMap((e) => e.series.map((p) => p.date)))].sort()
  const curve = []
  for (const date of allDates) {
    let sum = 0
    let n = 0
    for (const p of prepared) {
      if (date < p.start || date > p.end) continue
      let v = p.map.get(date)
      if (v === undefined) {
        // 停牌等情况：用该日期之前最近一个点
        for (let i = p.dates.length - 1; i >= 0; i--) {
          if (p.dates[i] <= date) { v = p.map.get(p.dates[i]); break }
        }
      }
      if (v === undefined) continue
      sum += v
      n++
    }
    if (n > 0) curve.push({ date, retPct: round2(sum / n), active: n })
  }
  return curve
}
