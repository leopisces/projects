import test from 'node:test'
import assert from 'node:assert/strict'
import { computeBreadth, median } from '../src/lib/market.js'

test('市场宽度：涨跌家数 / 大涨大跌 / 成交额 / 中位与平均涨幅', () => {
  const rows = [
    { price: 10, changePct: 2, amount: 100 },
    { price: 11, changePct: -1, amount: 200 },
    { price: 12, changePct: 0, amount: 300 },
    { price: 13, changePct: 5.5, amount: 400 },
    { price: 14, changePct: -6, amount: 500 },
    { price: 15, changePct: null, amount: 900 }, // 无涨跌幅 → 剔除
    { price: 0, changePct: 3, amount: 900 }, // 停牌 → 剔除
    null,
  ]
  const b = computeBreadth(rows)
  assert.equal(b.count, 5)
  assert.equal(b.up, 2)
  assert.equal(b.down, 2)
  assert.equal(b.flat, 1)
  assert.equal(b.bigUp, 1)
  assert.equal(b.bigDown, 1)
  assert.equal(b.amount, 1500)
  assert.equal(b.medianChange, 0)
  assert.equal(b.avgChange, 0.1)
  assert.equal(b.upRatio, 40)
})

test('市场宽度：空数据不炸', () => {
  const b = computeBreadth([])
  assert.equal(b.count, 0)
  assert.equal(b.avgChange, null)
  assert.equal(b.medianChange, null)
  assert.equal(b.upRatio, null)
  assert.equal(computeBreadth(null).count, 0)
})

test('median', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([]), null)
  assert.equal(median([NaN, 5, 7]), 6)
})
