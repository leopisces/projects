import test from 'node:test'
import assert from 'node:assert/strict'
import { inferMarket, normalizeSymbol, isSymbol, parseSymbol, secidOf, marketLabel } from '../src/lib/codes.js'

test('6 位代码推断市场：只做沪深，北交所不在范围', () => {
  assert.equal(inferMarket('600519'), 'sh')
  assert.equal(inferMarket('601398'), 'sh')
  assert.equal(inferMarket('688981'), 'sh')
  assert.equal(inferMarket('000001'), 'sz')
  assert.equal(inferMarket('002594'), 'sz')
  assert.equal(inferMarket('300750'), 'sz')
  assert.equal(inferMarket('510300'), 'sh')
  assert.equal(inferMarket('159915'), 'sz')
  assert.equal(inferMarket('920819'), '')
  assert.equal(inferMarket('430047'), '')
  assert.equal(inferMarket('830799'), '')
  assert.equal(inferMarket('12345'), '')
  assert.equal(inferMarket(''), '')
})

test('各种写法都能归一成 sh/sz + 6 位', () => {
  assert.equal(normalizeSymbol('600519'), 'sh600519')
  assert.equal(normalizeSymbol('SH600519'), 'sh600519')
  assert.equal(normalizeSymbol('600519.SH'), 'sh600519')
  assert.equal(normalizeSymbol('600519.sh'), 'sh600519')
  assert.equal(normalizeSymbol('sz:000001'), 'sz000001')
  assert.equal(normalizeSymbol(' 000001 '), 'sz000001')
  assert.equal(normalizeSymbol('000001.sz'), 'sz000001')
  assert.equal(normalizeSymbol('12345'), '')
  assert.equal(normalizeSymbol('abcdef'), '')
  assert.equal(normalizeSymbol(''), '')
  assert.equal(normalizeSymbol(null), '')
  assert.equal(normalizeSymbol('bj830799'), '')
})

test('parseSymbol / secidOf / isSymbol / marketLabel', () => {
  assert.deepEqual(parseSymbol('600519'), { symbol: 'sh600519', market: 'sh', code: '600519' })
  assert.equal(parseSymbol('abc'), null)
  assert.equal(secidOf('sh600519'), '1.600519')
  assert.equal(secidOf('sz000001'), '0.000001')
  assert.equal(secidOf('600519'), '1.600519')
  assert.equal(secidOf('nope'), '')
  assert.equal(isSymbol('sh600519'), true)
  assert.equal(isSymbol('sh60051'), false)
  assert.equal(isSymbol('bj830799'), false)
  assert.equal(marketLabel('sh'), '沪')
  assert.equal(marketLabel('sz'), '深')
  assert.equal(marketLabel('bj'), '')
})
