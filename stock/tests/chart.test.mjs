import test from 'node:test'
import assert from 'node:assert/strict'
import { buildChart } from '../src/lib/chart.js'

function mkBars(n) {
  const base = Date.UTC(2026, 0, 1)
  const out = []
  for (let i = 0; i < n; i++) {
    const open = 10 + i * 0.1
    const close = open + (i % 3 === 0 ? -0.15 : 0.12)
    out.push({
      date: new Date(base + i * 86400000).toISOString().slice(0, 10),
      open,
      close,
      high: Math.max(open, close) + 0.1,
      low: Math.min(open, close) - 0.1,
      volume: 1000 + i * 10,
    })
  }
  return out
}

test('没有数据：返回 ok:false，不抛错', () => {
  assert.equal(buildChart([]).ok, false)
  assert.equal(buildChart(null).ok, false)
  assert.equal(buildChart([{ date: '2026-01-01' }]).ok, false)
})

test('30 根 K 线：蜡烛 / 成交量 / 网格 / 坐标标签齐全', () => {
  const bars = mkBars(30)
  const chart = buildChart(bars)
  assert.equal(chart.ok, true)
  assert.equal(chart.candles.length, 30)
  assert.equal(chart.volBars.length, 30)
  assert.equal(chart.grid.length, 4)
  assert.equal(chart.xLabels.length, 3)
  assert.equal(chart.firstDate, bars[0].date)
  assert.equal(chart.lastDate, bars[29].date)
  assert.equal(chart.lastClose, bars[29].close)
  assert.ok(chart.ma20Path.startsWith('M'), 'MA20 路径从第一根有值的 K 线开始')
  assert.equal(chart.ma60Path, '', '30 根不够算 MA60')
})

test('蜡烛几何：影线覆盖实体、阳线红（up）阴线绿（down）、宽度合法', () => {
  const chart = buildChart(mkBars(30))
  for (const c of chart.candles) {
    assert.ok(c.wickTop <= c.bodyTop + 0.11, '上影线顶端不高于实体顶')
    assert.ok(c.wickBottom >= c.bodyTop + c.bodyH - 0.11, '下影线底端不低于实体底')
    assert.ok(c.bodyH >= 1, '实体至少 1px 高，不会消失')
    assert.ok(c.w > 0 && c.w <= 12)
    assert.ok(c.x >= 0 && c.x + c.w <= chart.width - 50)
  }
  assert.equal(chart.candles[0].up, false, '第 0 根 close < open → 阴线')
  assert.equal(chart.candles[1].up, true, '第 1 根 close > open → 阳线')
})

test('网格价格自上而下递减，成交量柱高度按最大值归一', () => {
  const chart = buildChart(mkBars(40))
  assert.ok(chart.grid[0].value > chart.grid[3].value)
  for (let i = 1; i < chart.grid.length; i++) assert.ok(chart.grid[i].y > chart.grid[i - 1].y)
  const maxH = Math.max(...chart.volBars.map((v) => v.h))
  assert.ok(Math.abs(maxH - chart.volH) < 0.2, `最大成交量柱高度应等于 volH=${chart.volH}，实际 ${maxH}`)
  for (const v of chart.volBars) assert.ok(v.y >= chart.volTop - 0.2)
})

test('70 根 K 线：MA60 路径非空（60 根之后才有值）', () => {
  const chart = buildChart(mkBars(70))
  assert.ok(chart.ma60Path.startsWith('M'))
  const segments60 = chart.ma60Path.split('L').length
  assert.equal(segments60, 70 - 60 + 1, 'MA60 从第 60 根开始，共 11 个点')
})

test('自定义尺寸参数生效', () => {
  const chart = buildChart(mkBars(20), { width: 360, height: 160, priceH: 100, volH: 24 })
  assert.equal(chart.width, 360)
  assert.equal(chart.height, 160)
  for (const c of chart.candles) assert.ok(c.x < 360)
})
