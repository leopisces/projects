import test from 'node:test'
import assert from 'node:assert/strict'
import {
  roundTo,
  round2,
  round3,
  fmtNumber,
  fmtMoney,
  fmtSignedMoney,
  fmtPct,
  fmtBigMoney,
  pnlTone,
  fmtDateShort,
  fmtTime,
  fmtAgo,
  todayStr,
  clamp,
} from '../src/lib/format.js'

test('四舍五入：避免 1.005 变成 1.00 的浮点坑', () => {
  assert.equal(round2(1.005), 1.01)
  assert.equal(round2(2.675), 2.68)
  assert.equal(round2(-1.005), -1.01)
  assert.equal(round3(1.0005), 1.001)
  assert.equal(roundTo(NaN, 2), 0)
})

test('千分位数字：负数、补零、-0 不出负号、非法值给破折号', () => {
  assert.equal(fmtNumber(1234567.891, 2), '1,234,567.89')
  assert.equal(fmtNumber(-1234.5, 1), '-1,234.5')
  assert.equal(fmtNumber(0, 2), '0.00')
  assert.equal(fmtNumber(-0.001, 2), '0.00')
  assert.equal(fmtNumber(null), '—')
  assert.equal(fmtNumber(undefined), '—')
})

test('金额 / 带符号金额 / 百分比', () => {
  assert.equal(fmtMoney(1234.5), '¥1,234.50')
  assert.equal(fmtMoney(-1234.5), '-¥1,234.50')
  assert.equal(fmtSignedMoney(1234.5), '+¥1,234.50')
  assert.equal(fmtSignedMoney(-3.1), '-¥3.10')
  assert.equal(fmtSignedMoney(0), '¥0.00')
  assert.equal(fmtPct(2.346), '+2.35%')
  assert.equal(fmtPct(-1.2), '-1.20%')
  assert.equal(fmtPct(0), '0.00%')
  assert.equal(fmtPct(-0.0001), '0.00%')
  assert.equal(fmtPct(NaN), '—')
})

test('市值口径：万亿 / 亿 / 万', () => {
  assert.equal(fmtBigMoney(3254888901199), '3.25 万亿')
  assert.equal(fmtBigMoney(123456789000), '1235 亿')
  assert.equal(fmtBigMoney(4567000000), '45.7 亿')
  assert.equal(fmtBigMoney(9500000), '950 万')
  assert.equal(fmtBigMoney(-200000000), '-2.0 亿')
  assert.equal(fmtBigMoney(null), '—')
})

test('A 股红涨绿跌语义', () => {
  assert.equal(pnlTone(0.1), 'up')
  assert.equal(pnlTone(-0.1), 'down')
  assert.equal(pnlTone(0), 'flat')
  assert.equal(pnlTone(NaN), 'flat')
  assert.equal(pnlTone(null), 'flat')
})

test('日期 / 时间 / clamp', () => {
  assert.equal(fmtDateShort('2026-12-31'), '12-31')
  assert.equal(fmtDateShort('bad'), 'bad')
  const ts = new Date(2026, 11, 31, 13, 28).getTime()
  assert.equal(fmtTime(ts), '12-31 13:28')
  assert.equal(fmtTime(0), '—')
  assert.equal(fmtAgo(ts - 30_000, ts), '刚刚')
  assert.equal(fmtAgo(ts - 5 * 60_000, ts), '5 分钟前')
  assert.equal(fmtAgo(ts - 2 * 3600_000, ts), '2 小时前')
  assert.equal(todayStr(ts), '2026-12-31')
  assert.equal(clamp(5, 0, 3), 3)
  assert.equal(clamp(-1, 0, 3), 0)
  assert.equal(clamp('x', 2, 3), 2)
})
