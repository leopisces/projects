import test from 'node:test'
import assert from 'node:assert/strict'
import { sma, ema, macd, rsi, kdj, boll, atr, analyzeTechnicals } from '../src/lib/indicators.js'

const close = (a, b) => Math.abs(a - b) < 1e-6

function barsFromCloses(closes, { volume = 100000 } = {}) {
  const base = Date.UTC(2026, 0, 1)
  return closes.map((c, i) => {
    const date = new Date(base + i * 86400000).toISOString().slice(0, 10)
    const open = i ? closes[i - 1] : c
    return {
      date,
      open,
      close: c,
      high: Math.max(open, c) * 1.005,
      low: Math.min(open, c) * 0.995,
      volume,
      amount: c * volume,
      turnover: 1,
    }
  })
}

function uptrend(n = 90) {
  const a = []
  for (let i = 0; i < n; i++) a.push(10 + i * 0.08 + Math.sin(i / 3) * 0.25)
  return a
}
function downtrend(n = 90) {
  const a = []
  for (let i = 0; i < n; i++) a.push(20 - i * 0.08 + Math.sin(i / 3) * 0.25)
  return a
}
function fallThenRise() {
  const a = []
  let p = 20
  for (let i = 0; i < 60; i++) {
    a.push(p)
    p -= 0.1
  }
  for (let i = 0; i < 20; i++) {
    p += 0.2
    a.push(p)
  }
  return a
}

test('SMA：前 period-1 个为 null，之后是窗口均值', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4])
  assert.deepEqual(sma([1, 2], 5), [null, null])
  assert.deepEqual(sma([], 3), [])
})

test('EMA：按 k = 2/(n+1) 递推', () => {
  const e = ema([1, 2, 3], 2)
  assert.equal(e[0], 1)
  assert.ok(close(e[1], 1 + (2 - 1) * (2 / 3)))
  assert.ok(close(e[2], e[1] + (3 - e[1]) * (2 / 3)))
  assert.deepEqual(ema([], 3), [])
})

test('RSI：单边上涨 → 100，单边下跌 → 0，且在 0–100 之间', () => {
  const up = rsi(Array.from({ length: 40 }, (_, i) => 10 + i), 14)
  const dn = rsi(Array.from({ length: 40 }, (_, i) => 30 - i), 14)
  assert.equal(up[up.length - 1], 100)
  assert.equal(dn[dn.length - 1], 0)
  const mixed = rsi(Array.from({ length: 60 }, (_, i) => 10 + Math.sin(i / 2) * 2 + i * 0.05), 14)
  for (const v of mixed.filter((x) => x != null)) assert.ok(v >= 0 && v <= 100)
})

test('MACD：HIST = (DIF - DEA) × 2，长度与输入一致', () => {
  const closes = uptrend(80)
  const m = macd(closes)
  assert.equal(m.dif.length, 80)
  assert.equal(m.dea.length, 80)
  assert.equal(m.hist.length, 80)
  for (let i = 0; i < 80; i++) assert.ok(close(m.hist[i], (m.dif[i] - m.dea[i]) * 2))
  assert.ok(m.dif[79] > m.dif[0], '上涨趋势里 DIF 应该抬高')
})

test('KDJ：K/D 在 0–100，J = 3K − 2D', () => {
  const closes = uptrend(60)
  const highs = closes.map((c) => c * 1.01)
  const lows = closes.map((c) => c * 0.99)
  const kd = kdj(highs, lows, closes)
  assert.equal(kd.k.length, 60)
  assert.ok(kd.k[8] != null, '第 9 根开始有值')
  for (let i = 8; i < 60; i++) {
    assert.ok(kd.k[i] >= 0 && kd.k[i] <= 100)
    assert.ok(kd.d[i] >= 0 && kd.d[i] <= 100)
    assert.ok(close(kd.j[i], 3 * kd.k[i] - 2 * kd.d[i]))
  }
})

test('BOLL：中轨等于 MA20，上轨 > 中轨 > 下轨', () => {
  const closes = uptrend(60)
  const b = boll(closes, 20, 2)
  const mid = sma(closes, 20)
  for (let i = 19; i < 60; i++) {
    assert.ok(close(b.mid[i], mid[i]))
    assert.ok(b.upper[i] > b.mid[i])
    assert.ok(b.lower[i] < b.mid[i])
  }
  assert.equal(b.upper[18], null)
})

test('ATR：前 period-1 根为 null，之后为正', () => {
  const closes = uptrend(40)
  const a = atr(closes.map((c) => c * 1.01), closes.map((c) => c * 0.99), closes, 14)
  assert.equal(a[12], null)
  assert.ok(a[13] > 0)
  assert.ok(a[39] > 0)
})

test('K 线不足 30 根：明确返回 ok:false 与原因', () => {
  const t = analyzeTechnicals(barsFromCloses(uptrend(20)))
  assert.equal(t.ok, false)
  assert.match(t.reason, /30/)
  assert.equal(analyzeTechnicals([]).ok, false)
})

test('上升趋势：均线多头 + 支撑/压力位夹住现价 + 偏多倾向', () => {
  const bars = barsFromCloses(uptrend(90))
  const t = analyzeTechnicals(bars)
  assert.equal(t.ok, true)
  assert.equal(t.trend, 'up')
  assert.ok(t.ma.ma20 > t.ma.ma60)
  assert.ok(t.biasScore > 0)
  const bull = t.signals.find((s) => s.title === '均线多头排列')
  assert.ok(bull, '应有「均线多头排列」信号')
  assert.equal(bull.level, 'buy')
  assert.ok(t.levels.support.length > 0)
  for (const s of t.levels.support) assert.ok(s < t.price, `支撑位 ${s} 应低于现价 ${t.price}`)
  for (const r of t.levels.resistance) assert.ok(r > t.price, `压力位 ${r} 应高于现价 ${t.price}`)
  assert.ok(t.levels.stopLoss < t.price)
  assert.ok(t.levels.buyZone, '上升趋势应给出回踩观察区')
  assert.ok(t.levels.buyZone[0] < t.levels.buyZone[1])
  assert.ok(Math.abs(t.levels.buyZone[0] - t.ma.ma20 * 0.98) < 0.02)
  assert.equal(t.atr > 0, true)
  assert.ok(t.atrPct > 0)
  assert.equal(t.volumeRatio, 1, '成交量恒定 → 量比 1')
})

test('下降趋势：均线空头 + 偏空倾向', () => {
  const t = analyzeTechnicals(barsFromCloses(downtrend(90)))
  assert.equal(t.trend, 'down')
  assert.ok(t.ma.ma20 < t.ma.ma60)
  assert.equal(t.bias, 'bear')
  assert.ok(t.biasScore <= -25)
  const bear = t.signals.find((s) => s.title === '均线空头排列')
  assert.ok(bear)
  assert.equal(bear.level, 'sell')
  assert.equal(t.levels.buyZone, null, '下降趋势不给回踩观察区')
})

test('单边下跌到 RSI 极低：给出「RSI 超卖」信号', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 30 - i * 0.3)
  const t = analyzeTechnicals(barsFromCloses(closes))
  const rsiSig = t.signals.find((s) => /RSI 超卖/.test(s.title))
  assert.ok(rsiSig, '应有超卖信号')
  assert.equal(rsiSig.level, 'buy')
  assert.ok(t.rsi < 30)
})

test('MA20 上穿 MA60（金叉）：能识别出金叉信号', () => {
  const bars = barsFromCloses(fallThenRise())
  const t = analyzeTechnicals(bars)
  assert.equal(t.ok, true)
  const cross = t.signals.find((s) => /MA20 上穿 MA60/.test(s.title))
  assert.ok(cross, '应识别出金叉')
  assert.equal(cross.level, 'buy')
  assert.match(cross.detail, /当日/)
})

test('60 日涨幅过大：给出偏热（warn）提示', () => {
  const closes = Array.from({ length: 90 }, (_, i) => 10 + i * 0.167)
  const t = analyzeTechnicals(barsFromCloses(closes))
  assert.ok(t.chg60 >= 50, `chg60=${t.chg60}`)
  const hot = t.signals.find((s) => /60 日涨幅/.test(s.title))
  assert.ok(hot)
  assert.equal(hot.level, 'warn')
})
