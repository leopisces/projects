// 技术指标 + 买卖参考位（纯函数，浏览器与 node:test 共用）
//
// 所有指标都是对历史价格/成交量的规则化计算，输出的是「当前状态」，
// 不是对未来价格的预测。信号只作为观察与纪律依据（见 docs/策略方法论.md）。

import { round2 } from './format.js'

// ---------- 基础指标 ----------

export function sma(values, period) {
  const n = values.length
  const out = new Array(n).fill(null)
  if (!(period > 0)) return out
  let sum = 0
  for (let i = 0; i < n; i++) {
    sum += values[i]
    if (i >= period) sum -= values[i - period]
    if (i >= period - 1) out[i] = sum / period
  }
  return out
}

export function ema(values, period) {
  const n = values.length
  const out = new Array(n).fill(null)
  if (!n || !(period > 0)) return out
  const k = 2 / (period + 1)
  let prev = values[0]
  out[0] = prev
  for (let i = 1; i < n; i++) {
    prev = values[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

/** MACD：DIF=EMA12-EMA26，DEA=EMA9(DIF)，HIST=(DIF-DEA)×2（A 股习惯） */
export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast)
  const es = ema(closes, slow)
  const dif = closes.map((_, i) => ef[i] - es[i])
  const dea = ema(dif, signal)
  const hist = dif.map((v, i) => (v - dea[i]) * 2)
  return { dif, dea, hist }
}

/** RSI（Wilder 平滑） */
export function rsi(closes, period = 14) {
  const n = closes.length
  const out = new Array(n).fill(null)
  if (n <= period) return out
  let gain = 0
  let loss = 0
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1]
    if (d >= 0) gain += d
    else loss -= d
  }
  let avgGain = gain / period
  let avgLoss = loss / period
  const calc = () => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss))
  out[period] = calc()
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1]
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period
    out[i] = calc()
  }
  return out
}

export function kdj(highs, lows, closes, period = 9, kPeriod = 3, dPeriod = 3) {
  const n = closes.length
  const K = new Array(n).fill(null)
  const D = new Array(n).fill(null)
  const J = new Array(n).fill(null)
  let k = 50
  let d = 50
  for (let i = period - 1; i < n; i++) {
    let hh = -Infinity
    let ll = Infinity
    for (let j = i - period + 1; j <= i; j++) {
      if (highs[j] > hh) hh = highs[j]
      if (lows[j] < ll) ll = lows[j]
    }
    const rsv = hh === ll ? 50 : ((closes[i] - ll) / (hh - ll)) * 100
    k = (k * (kPeriod - 1) + rsv) / kPeriod
    d = (d * (dPeriod - 1) + k) / dPeriod
    K[i] = k
    D[i] = d
    J[i] = 3 * k - 2 * d
  }
  return { k: K, d: D, j: J }
}

export function boll(closes, period = 20, mult = 2) {
  const n = closes.length
  const mid = sma(closes, period)
  const upper = new Array(n).fill(null)
  const lower = new Array(n).fill(null)
  for (let i = period - 1; i < n; i++) {
    const mean = mid[i]
    let v = 0
    for (let j = i - period + 1; j <= i; j++) v += (closes[j] - mean) ** 2
    const sd = Math.sqrt(v / period)
    upper[i] = mean + mult * sd
    lower[i] = mean - mult * sd
  }
  return { mid, upper, lower }
}

/** ATR（Wilder 平滑） */
export function atr(highs, lows, closes, period = 14) {
  const n = closes.length
  const out = new Array(n).fill(null)
  if (n < period) return out
  const tr = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    if (i === 0) tr[i] = highs[i] - lows[i]
    else {
      const pc = closes[i - 1]
      tr[i] = Math.max(highs[i] - lows[i], Math.abs(highs[i] - pc), Math.abs(lows[i] - pc))
    }
  }
  let sum = 0
  for (let i = 0; i < period; i++) sum += tr[i]
  out[period - 1] = sum / period
  for (let i = period; i < n; i++) out[i] = (out[i - 1] * (period - 1) + tr[i]) / period
  return out
}

// ---------- 小工具 ----------

const lastOf = (arr) => (arr && arr.length ? arr[arr.length - 1] : null)
const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const p2 = (v) => (finite(v) ? round2(v) : null)

function lastCross(fastArr, slowArr, lookback = 5) {
  // 返回最近一次「fast 上穿(1) / 下穿(-1) slow」的 { dir, index, bars: 距今几根 }
  const n = fastArr.length
  for (let back = 0; back < lookback; back++) {
    const i = n - 1 - back
    if (i < 1) break
    const f1 = fastArr[i]
    const s1 = slowArr[i]
    const f0 = fastArr[i - 1]
    const s0 = slowArr[i - 1]
    if (![f1, s1, f0, s0].every(finite)) continue
    if (f0 <= s0 && f1 > s1) return { dir: 1, index: i, bars: back }
    if (f0 >= s0 && f1 < s1) return { dir: -1, index: i, bars: back }
  }
  return null
}

// ---------- 技术面研判 ----------

/**
 * 输入日 K（升序，每根 { date, open, close, high, low, volume, amount, turnover }）
 * 输出：均线 / MACD / RSI / KDJ / BOLL / ATR + 信号列表 + 买卖参考位 + 综合倾向
 */
export function analyzeTechnicals(bars) {
  const n = Array.isArray(bars) ? bars.length : 0
  if (n < 30) return { ok: false, reason: `K 线只有 ${n} 根，至少要 30 根才能算指标` }

  const closes = bars.map((b) => Number(b.close))
  const highs = bars.map((b) => Number(b.high))
  const lows = bars.map((b) => Number(b.low))
  const vols = bars.map((b) => Number(b.volume) || 0)
  const last = n - 1
  const price = closes[last]

  const ma5Arr = sma(closes, 5)
  const ma10Arr = sma(closes, 10)
  const ma20Arr = sma(closes, 20)
  const ma60Arr = n >= 60 ? sma(closes, 60) : null

  const ma = {
    ma5: p2(lastOf(ma5Arr)),
    ma10: p2(lastOf(ma10Arr)),
    ma20: p2(lastOf(ma20Arr)),
    ma60: ma60Arr ? p2(lastOf(ma60Arr)) : null,
  }

  const m = macd(closes)
  const rsiArr = rsi(closes, 14)
  const kd = kdj(highs, lows, closes)
  const bb = boll(closes, 20, 2)
  const atrArr = atr(highs, lows, closes, 14)

  const dif = m.dif[last]
  const dea = m.dea[last]
  const hist = m.hist[last]
  const prevHist = last > 0 ? m.hist[last - 1] : hist
  const rsiV = rsiArr[last]
  const kdjK = kd.k[last]
  const kdjD = kd.d[last]
  const kdjJ = kd.j[last]
  const bollUpper = bb.upper[last]
  const bollMid = bb.mid[last]
  const bollLower = bb.lower[last]
  const atrV = atrArr[last]

  const technicals = {
    ma,
    macd: { dif: p2(dif), dea: p2(dea), hist: p2(hist), histRising: finite(hist) && finite(prevHist) ? hist > prevHist : null },
    rsi: p2(rsiV),
    kdj: { k: p2(kdjK), d: p2(kdjD), j: p2(kdjJ) },
    boll: { upper: p2(bollUpper), mid: p2(bollMid), lower: p2(bollLower) },
    atr: p2(atrV),
    atrPct: finite(atrV) && price > 0 ? round2((atrV / price) * 100) : null,
  }

  // ---- 趋势（均线排列）----
  let trend = 'range'
  if (finite(ma.ma20) && finite(ma.ma60)) {
    if (price > ma.ma20 && ma.ma20 > ma.ma60) trend = 'up'
    else if (price < ma.ma20 && ma.ma20 < ma.ma60) trend = 'down'
  } else if (finite(ma.ma20)) {
    trend = price > ma.ma20 ? 'up' : 'down'
  }

  // ---- 60 日涨幅 / 量能 ----
  const chg60 = n > 60 && closes[n - 61] > 0 ? round2((price / closes[n - 61] - 1) * 100) : null
  const avgVol5 = avg(vols.slice(-5))
  const avgVol20 = avg(vols.slice(-20))
  const volumeRatio = avgVol20 > 0 ? round2(avgVol5 / avgVol20) : null

  // ---- 信号 ----
  const signals = []
  const add = (level, title, detail) => signals.push({ level, title, detail })

  if (trend === 'up') {
    add('buy', '均线多头排列', `收盘 ${p2(price)} 站上 MA20（${ma.ma20}），MA20 高于 MA60（${ma.ma60}）`)
  } else if (trend === 'down') {
    add('sell', '均线空头排列', `收盘 ${p2(price)} 跌破 MA20（${ma.ma20}），MA20 低于 MA60（${ma.ma60}）`)
  } else {
    add('info', '均线缠绕', 'MA20 与 MA60 尚未走出明确方向，趋势票宜等突破确认')
  }

  if (ma60Arr) {
    const cross = lastCross(ma20Arr, ma60Arr, 5)
    if (cross?.dir === 1) add('buy', 'MA20 上穿 MA60（金叉）', `发生在 ${bars[cross.index].date}（${cross.bars === 0 ? '当日' : `${cross.bars} 个交易日前`}），中期趋势转强信号`)
    if (cross?.dir === -1) add('sell', 'MA20 下穿 MA60（死叉）', `发生在 ${bars[cross.index].date}，中期趋势转弱信号`)
  }

  const macdCross = lastCross(m.dif, m.dea, 3)
  if (macdCross?.dir === 1) add('buy', 'MACD 金叉', `DIF ${p2(dif)} 上穿 DEA ${p2(dea)}${dif > 0 ? '，且在 0 轴上方（强势）' : '，仍在 0 轴下方（反弹性质）'}`)
  else if (macdCross?.dir === -1) add('sell', 'MACD 死叉', `DIF ${p2(dif)} 下穿 DEA ${p2(dea)}`)
  else if (finite(dif) && finite(dea)) {
    add('info', dif > dea ? 'MACD 多头区' : 'MACD 空头区', `DIF ${p2(dif)} ${dif > dea ? '>' : '<'} DEA ${p2(dea)}，柱体 ${p2(hist)} ${technicals.macd.histRising ? '放大' : '收敛'}`)
  }

  if (finite(rsiV)) {
    if (rsiV < 30) add('buy', `RSI 超卖（${p2(rsiV)}）`, 'RSI(14) 低于 30，短期超跌，可列入左侧观察')
    else if (rsiV > 70) add('warn', `RSI 超买（${p2(rsiV)}）`, 'RSI(14) 高于 70，短期偏热，不宜追高')
    else add('info', `RSI ${p2(rsiV)}`, rsiV >= 50 ? '处于 50 上方的强势区' : '处于 50 下方的弱势区')
  }

  const kdjCross = lastCross(kd.k, kd.d, 2)
  if (kdjCross?.dir === 1) add('buy', 'KDJ 金叉', `K ${p2(kdjK)} 上穿 D ${p2(kdjD)}`)
  else if (kdjCross?.dir === -1) add('sell', 'KDJ 死叉', `K ${p2(kdjK)} 下穿 D ${p2(kdjD)}`)
  if (finite(kdjJ) && kdjJ > 100) add('warn', 'KDJ 高位钝化', `J 值 ${p2(kdjJ)}，短线情绪过热`)
  else if (finite(kdjJ) && kdjJ < 0) add('info', 'KDJ 低位钝化', `J 值 ${p2(kdjJ)}，短线超跌`)

  if (finite(bollLower) && finite(bollUpper) && bollUpper > bollLower) {
    const bollPos = round2(((price - bollLower) / (bollUpper - bollLower)) * 100)
    if (price <= bollLower) add('buy', '触及布林下轨', `收盘 ${p2(price)} ≤ 下轨 ${p2(bollLower)}，超卖区（下轨 ${p2(bollLower)} / 中轨 ${p2(bollMid)} / 上轨 ${p2(bollUpper)}）`)
    else if (price >= bollUpper) add('warn', '触及布林上轨', `收盘 ${p2(price)} ≥ 上轨 ${p2(bollUpper)}，超买区（通道位置 ${bollPos}%）`)
    else add('info', '布林通道内运行', `通道位置 ${bollPos}%（下轨 ${p2(bollLower)} / 中轨 ${p2(bollMid)} / 上轨 ${p2(bollUpper)}）`)
  }

  if (trend === 'up' && finite(ma.ma20) && Math.abs(price - ma.ma20) / ma.ma20 <= 0.03) {
    add('buy', '回踩 MA20 附近', `现价距 MA20（${ma.ma20}）不到 3%，上升趋势中的回踩观察区`)
  }

  if (volumeRatio != null) {
    const chg5 = n > 5 && closes[n - 6] > 0 ? (price / closes[n - 6] - 1) * 100 : 0
    if (volumeRatio >= 1.5) {
      if (chg5 > 0) add('buy', `放量上涨（量比 ${volumeRatio}）`, '5 日均量为 20 日均量的 1.5 倍以上，且近 5 日收涨')
      else add('warn', `放量下跌（量比 ${volumeRatio}）`, '5 日均量为 20 日均量的 1.5 倍以上，且近 5 日收跌，注意出货风险')
    } else if (volumeRatio <= 0.6) {
      add('info', `缩量（量比 ${volumeRatio}）`, '5 日均量不足 20 日均量的 0.6 倍，观望情绪浓')
    }
  }

  if (chg60 != null) {
    if (chg60 >= 50) add('warn', `60 日涨幅 ${chg60}%`, '短期涨幅偏大，追高风险上升，等回调再评估')
    else if (chg60 <= -30) add('warn', `60 日跌幅 ${chg60}%`, '处于下跌趋势，左侧接货需要更强的估值/基本面理由')
    else add('info', `60 日涨幅 ${chg60}%`, '波动区间尚属温和')
  }

  // ---- 综合倾向（规则打分，-100 ~ +100）----
  let biasScore = 0
  if (trend === 'up') biasScore += 30
  else if (trend === 'down') biasScore -= 30
  if (finite(dif) && finite(dea)) {
    biasScore += dif > dea ? 15 : -15
    biasScore += hist > prevHist ? 5 : -5
    biasScore += dif > 0 ? 5 : -5
  }
  if (finite(rsiV)) {
    if (rsiV < 30) biasScore += 10
    else if (rsiV > 70) biasScore -= 10
  }
  if (finite(bollLower) && finite(bollUpper)) {
    if (price <= bollLower) biasScore += 5
    else if (price >= bollUpper) biasScore -= 5
  }
  if (chg60 != null && chg60 >= 50) biasScore -= 10
  biasScore = Math.max(-100, Math.min(100, biasScore))
  const bias = biasScore >= 25 ? 'bull' : biasScore <= -25 ? 'bear' : 'neutral'

  // ---- 参考位 ----
  const recent = bars.slice(-Math.min(60, n))
  const low20 = Math.min(...bars.slice(-Math.min(20, n)).map((b) => Number(b.low)))
  const high20 = Math.max(...bars.slice(-Math.min(20, n)).map((b) => Number(b.high)))
  const low60 = Math.min(...recent.map((b) => Number(b.low)))
  const high60 = Math.max(...recent.map((b) => Number(b.high)))

  const support = uniqueSorted([ma.ma20, ma.ma60, bollLower, low20, low60].filter((v) => finite(v) && v < price), 'desc').slice(0, 3).map(round2)
  const resistance = uniqueSorted([bollUpper, high20, high60].filter((v) => finite(v) && v > price), 'asc').slice(0, 3).map(round2)

  let buyZone = null
  if (trend === 'up' && finite(ma.ma20)) buyZone = [round2(ma.ma20 * 0.98), round2(ma.ma20 * 1.015)]
  else if (trend === 'range' && finite(rsiV) && rsiV < 32 && finite(bollLower)) buyZone = [round2(bollLower * 0.99), round2(bollLower * 1.03)]
  // 下降趋势不给「买入区」：不鼓励接飞刀（见 docs/策略方法论.md §纪律）

  const stopAnchor = support.length ? support[Math.min(1, support.length - 1)] : null
  const stopLoss = stopAnchor != null ? round2(stopAnchor * 0.97) : null
  const takeProfit = resistance.slice(0, 2)

  return {
    ok: true,
    price: p2(price),
    bars: n,
    lastDate: bars[last].date,
    ma,
    macd: technicals.macd,
    rsi: technicals.rsi,
    kdj: technicals.kdj,
    boll: technicals.boll,
    atr: technicals.atr,
    atrPct: technicals.atrPct,
    chg60,
    volumeRatio,
    trend,
    trendLabel: trend === 'up' ? '上升趋势' : trend === 'down' ? '下降趋势' : '震荡',
    bias,
    biasScore,
    biasLabel: bias === 'bull' ? '技术面偏多' : bias === 'bear' ? '技术面偏空' : '技术面中性',
    signals,
    levels: { support, resistance, buyZone, stopLoss, takeProfit },
  }
}

function avg(values) {
  if (!values.length) return 0
  return values.reduce((a, b) => a + (Number(b) || 0), 0) / values.length
}

function uniqueSorted(values, dir = 'desc') {
  const uniq = [...new Set(values.map((v) => round2(v)))]
  return uniq.sort((a, b) => (dir === 'desc' ? b - a : a - b))
}
