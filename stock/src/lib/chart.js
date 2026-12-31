// 日 K 线图的纯几何计算（SVG 渲染用，浏览器与 node:test 共用）

import { sma } from './indicators.js'
import { fmtNumber, fmtDateShort, roundTo } from './format.js'

const r1 = (n) => roundTo(n, 1)

export function buildChart(bars, opts = {}) {
  const width = opts.width ?? 720
  const height = opts.height ?? 250
  const padLeft = opts.padLeft ?? 6
  const padRight = opts.padRight ?? 56
  const padTop = opts.padTop ?? 10
  const priceH = opts.priceH ?? 168
  const gap = opts.gap ?? 16
  const volH = opts.volH ?? 44

  const list = (Array.isArray(bars) ? bars : []).filter(
    (b) => b && b.date && [b.open, b.close, b.high, b.low].every((v) => Number.isFinite(Number(v)))
  )
  const n = list.length
  if (!n) return { ok: false, width, height }

  const closes = list.map((b) => Number(b.close))
  const highs = list.map((b) => Number(b.high))
  const lows = list.map((b) => Number(b.low))
  const opens = list.map((b) => Number(b.open))
  const vols = list.map((b) => Number(b.volume) || 0)

  const ma20Arr = sma(closes, 20)
  const ma60Arr = n >= 60 ? sma(closes, 60) : new Array(n).fill(null)

  const finiteVals = [...highs, ...lows, ...ma20Arr.filter(Number.isFinite), ...ma60Arr.filter(Number.isFinite)]
  const min = Math.min(...finiteVals)
  const max = Math.max(...finiteVals)
  const span = max - min || Math.max(max, 1) * 0.02
  const lo = min - span * 0.03
  const hi = max + span * 0.03

  const plotW = width - padLeft - padRight
  const step = plotW / n
  const cw = Math.max(1, Math.min(12, step * 0.62))
  const xAt = (i) => padLeft + (i + 0.5) * step
  const yAt = (p) => padTop + ((hi - p) / (hi - lo)) * priceH

  const candles = list.map((b, i) => {
    const o = opens[i]
    const c = closes[i]
    const up = c >= o
    const top = yAt(Math.max(o, c))
    const bot = yAt(Math.min(o, c))
    return {
      i,
      x: r1(xAt(i) - cw / 2),
      w: r1(cw),
      up,
      cx: r1(xAt(i)),
      wickTop: r1(yAt(highs[i])),
      wickBottom: r1(yAt(lows[i])),
      bodyTop: r1(top),
      bodyH: r1(Math.max(1, bot - top)),
    }
  })

  const pathOf = (arr) => {
    let d = ''
    arr.forEach((v, i) => {
      if (!Number.isFinite(v)) return
      d += `${d ? 'L' : 'M'}${r1(xAt(i))} ${r1(yAt(v))}`
    })
    return d
  }

  const grid = [0, 1 / 3, 2 / 3, 1].map((t) => {
    const value = hi - (hi - lo) * t
    return { y: r1(padTop + priceH * t), value: roundTo(value, 2), label: fmtNumber(value, 2) }
  })

  const volTop = padTop + priceH + gap
  const volMax = Math.max(...vols, 0)
  const volBars = vols.map((v, i) => {
    const h = volMax > 0 ? (v / volMax) * volH : 0
    return { i, x: candles[i].x, w: candles[i].w, y: r1(volTop + volH - h), h: r1(h), up: candles[i].up }
  })

  const pick = [0, Math.floor((n - 1) / 2), n - 1]
  const xLabels = [...new Set(pick)].map((i) => ({
    i,
    x: r1(xAt(i)),
    text: fmtDateShort(list[i].date),
    anchor: i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle',
  }))

  return {
    ok: true,
    width,
    height,
    n,
    candles,
    ma20Path: pathOf(ma20Arr),
    ma60Path: pathOf(ma60Arr),
    grid,
    volBars,
    volTop: r1(volTop),
    volH,
    volBottom: r1(volTop + volH),
    xLabels,
    firstDate: list[0].date,
    lastDate: list[n - 1].date,
    lastClose: closes[n - 1],
  }
}
