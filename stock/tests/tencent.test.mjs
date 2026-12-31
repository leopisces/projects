import test from 'node:test'
import assert from 'node:assert/strict'
import { tencentCodeOf, parseTencentQuotes, fetchTencentQuote, fetchTencentQuotes, parseTencentKline, fetchTencentKline } from '../server/tencent.mjs'
import { parseSinaSgeHq, fetchSinaSgeQuote } from '../server/sina.mjs'
import { createFallbackLoaders } from '../server/api.mjs'

// 真实字段布局（qt.gtimg.cn，按 ~ 分隔）：[1] 名称 [3] 现价 [4] 昨收 [5] 今开 [6] 量 [30] 时间 [31] 涨跌 [32] 涨跌幅 [33] 最高 [34] 最低
const mkTq = (key, fields) => `v_${key}="${fields.join('~')}";`
const pad = (n) => Array(n).fill('0')
const TQ = [
  mkTq('sh000001', ['1', '上证指数', '000001', '3610.97', '3583.57', '3578.37', '449202503', ...pad(23), '20261231151300', '27.40', '0.76', '3616.71', '3577.32', '3610.97/449202503/604121509221', '449202503', '60412151']),
  mkTq('hk00700', ['100', '腾讯控股', '00700', '350.600', '352.800', '350.000', '11393768.0', ...pad(23), '2026/12/31 11:59:59', '-2.200', '-0.62', '354.400', '346.400', '350.600', '11393768.0', '3980608732.420']),
  mkTq('usAAPL', ['200', '苹果', 'AAPL.OQ', '339.98', '343.40', '342.28', '27782067', ...pad(23), '2026-12-30 16:00:01', '-3.42', '-1.00', '343.18', '338.12', 'USD', '27782067', '9445310983']),
].join(String.fromCharCode(10))

const TK = {
  code: 0,
  msg: '',
  data: {
    sh000001: { day: [['2026-12-29', '3554.260', '3562.500', '3568.850', '3547.260', '400978698.000'], ['2026-12-30', '3553.100', '3583.570', '3591.590', '3552.050', '441883803.000'], ['2026-12-31', '3578.37', '3610.97', '3616.71', '3577.32', '449202503.000']] },
    hk00700: { day: [['2026-12-30', '347.000', '352.800', '357.400', '345.800', '17828244.000'], ['2026-12-31', '350.000', '350.600', '354.400', '346.400', '11393768.000']] },
    usAAPL: { day: [['2026-12-30', '342.28', '339.98', '343.18', '338.12', '27782067']] },
  },
}

test('tencentCodeOf：em 符号 → 腾讯代码（指数 / 港股 / 美股 / 北交所）；sh/sz 原样', () => {
  assert.equal(tencentCodeOf('em1.000001'), 'sh000001', '上证指数')
  assert.equal(tencentCodeOf('em0.399001'), 'sz399001', '深证成指')
  assert.equal(tencentCodeOf('em0.399006'), 'sz399006', '创业板指')
  assert.equal(tencentCodeOf('em116.00700'), 'hk00700', '腾讯控股')
  assert.equal(tencentCodeOf('em105.AAPL'), 'usAAPL', '苹果')
  assert.equal(tencentCodeOf('em0.920185'), 'bj920185', '北交所')
  assert.equal(tencentCodeOf('sh600519'), 'sh600519')
  assert.equal(tencentCodeOf('sgeAU9999'), '', '上金所现货腾讯不覆盖')
  assert.equal(tencentCodeOf('bad'), '')
})

test('parseTencentQuotes：名称 / 现价 / 昨收 / 今开 / 高低 / 涨跌 / 涨跌幅 / 时间', () => {
  const map = parseTencentQuotes(TQ)
  assert.deepEqual(Object.keys(map).sort(), ['hk00700', 'sh000001', 'usAAPL'])
  const idx = map.sh000001
  assert.equal(idx.name, '上证指数')
  assert.equal(idx.price, 3610.97)
  assert.equal(idx.prevClose, 3583.57)
  assert.equal(idx.open, 3578.37)
  assert.equal(idx.change, 27.4)
  assert.equal(idx.changePct, 0.76)
  assert.equal(idx.high, 3616.71)
  assert.equal(idx.low, 3577.32)
  assert.equal(idx.time, '20261231151300')
  const hk = map.hk00700
  assert.equal(hk.name, '腾讯控股')
  assert.equal(hk.price, 350.6)
  assert.equal(hk.changePct, -0.62)
  assert.equal(hk.high, 354.4)
  assert.equal(hk.low, 346.4)
  const us = map.usAAPL
  assert.equal(us.name, '苹果')
  assert.equal(us.price, 339.98)
  assert.equal(us.changePct, -1)
  assert.deepEqual(parseTencentQuotes(''), {})
})

test('fetchTencentQuote：请求 qt.gtimg.cn；不支持/无数据抛错', async () => {
  const calls = []
  const ff = async (url) => { calls.push(String(url)); return { ok: true, status: 200, text: async () => TQ } }
  const q = await fetchTencentQuote('em116.00700', { fetchImpl: ff })
  assert.equal(q.symbol, 'em116.00700')
  assert.equal(q.code, '00700')
  assert.equal(q.name, '腾讯控股')
  assert.equal(q.price, 350.6)
  assert.equal(q.source, 'tencent')
  assert.equal(q.pe, null)
  assert.ok(calls[0].includes('qt.gtimg.cn/q=hk00700'))
  await assert.rejects(fetchTencentQuote('sgeAU9999', { fetchImpl: ff }), /不支持/)
  const empty = async () => ({ ok: true, status: 200, text: async () => '' })
  await assert.rejects(fetchTencentQuote('em1.000001', { fetchImpl: empty }), /没有这只标的/)
})

test('parseTencentKline / fetchTencentKline：日 K（开收高低量）→ bar，changePct 用前收算', async () => {
  const bars = parseTencentKline(TK, 'sh000001')
  assert.equal(bars.length, 3)
  assert.equal(bars[0].date, '2026-12-29')
  assert.equal(bars[0].close, 3562.5)
  assert.equal(bars[0].high, 3568.85)
  assert.equal(bars[0].low, 3547.26)
  assert.equal(bars[2].close, 3610.97)
  assert.ok(bars[2].changePct > 0)
  assert.deepEqual(parseTencentKline(null, 'sh000001'), [])
  assert.deepEqual(parseTencentKline(TK, 'nope'), [])

  const calls = []
  const ff = async (url) => { calls.push(String(url)); return { ok: true, status: 200, text: async () => JSON.stringify(TK) } }
  const k = await fetchTencentKline('em1.000001', { fetchImpl: ff, limit: 120 })
  assert.equal(k.symbol, 'em1.000001')
  assert.equal(k.bars.length, 3)
  assert.ok(calls[0].includes('param=sh000001,day,,,120,qfq'))
  await assert.rejects(fetchTencentKline('sgeAU9999', { fetchImpl: ff }), /不支持/)
  await assert.rejects(fetchTencentKline('em116.00700', { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{"data":{}}' }) }), /没有数据/)
})

test('新浪 SGE_AU9999（黄金9999）实时行情解析', async () => {
  const text = 'var hq_str_SGE_AU9999="AU9999,沪  金99,Au99.99,768.00,763.75,765.53,760.10,770.00,753.60,765.51,767.70,767.99,1710.00,300.00,739658.00,564913600000.00,2026-12-31 15:11:29,0.33%";'
  const map = parseSinaSgeHq(text)
  const q = map.sgeAU9999
  assert.equal(q.name, '沪 金99')
  assert.equal(q.price, 768)
  assert.equal(q.prevClose, 765.51)
  assert.equal(q.open, 765.53)
  assert.equal(q.high, 770)
  assert.equal(q.low, 753.6)
  assert.equal(q.change, 2.49)
  assert.equal(q.changePct, 0.33)
  assert.equal(q.amount, 564913600, '成交额 [15] ÷ 1000')
  assert.equal(q.time, '2026-12-31 15:11:29')
  assert.deepEqual(parseSinaSgeHq(''), {})

  const calls = []
  const ff = async (url) => { calls.push(String(url)); return { ok: true, status: 200, text: async () => text } }
  const live = await fetchSinaSgeQuote('sgeAU9999', { fetchImpl: ff })
  assert.equal(live.symbol, 'sgeAU9999')
  assert.equal(live.source, 'sina-sge')
  assert.equal(live.price, 768)
  assert.ok(calls[0].includes('hq.sinajs.cn/list=SGE_AU9999'))
  await assert.rejects(fetchSinaSgeQuote('sh600519', { fetchImpl: ff }), /不是上金所现货/)
})

test('兜底 loaders 扩展：sge → 新浪 SGE；em（指数/港股/美股）→ 腾讯；两者都有行情', async () => {
  const ff = async (url) => {
    const u = String(url)
    if (u.includes('eastmoney.com')) throw new TypeError('fetch failed')
    if (u.includes('hq.sinajs.cn/list=SGE_')) return { ok: true, status: 200, text: async () => 'var hq_str_SGE_AU9999="AU9999,沪  金99,Au99.99,768.00,763.75,765.53,760.10,770.00,753.60,765.51,767.70,767.99,1710.00,300.00,739658.00,564913600000.00,2026-12-31 15:11:29,0.33%";' }
    if (u.includes('qt.gtimg.cn')) return { ok: true, status: 200, text: async () => TQ }
    if (u.includes('ifzq.gtimg.cn')) return { ok: true, status: 200, text: async () => JSON.stringify(TK) }
    throw new TypeError('fetch failed')
  }
  const L = createFallbackLoaders({ fetchImpl: ff })

  const gold = await L.quote('sgeAU9999')
  assert.equal(gold.name, '沪 金99')
  assert.equal(gold.price, 768)
  assert.equal(gold.changePct, 0.33)
  assert.equal(gold.source, 'sina-sge')

  const idx = await L.quote('em1.000001')
  assert.equal(idx.name, '上证指数')
  assert.equal(idx.price, 3610.97)
  assert.equal(idx.source, 'tencent')

  const hk = await L.quote('em116.00700')
  assert.equal(hk.name, '腾讯控股')

  const k = await L.kline('em1.000001', 120)
  assert.equal(k.bars.length, 3)
  assert.equal(k.bars[2].close, 3610.97)

  // 黄金9999 没有备用日 K → 抛错（/api/stock 会降级为只展示行情）
  await assert.rejects(L.kline('sgeAU9999', 250), /fetch failed/)
})


test('fetchTencentQuotes：批量一次请求（sh/sz/em 混合），不支持的代码跳过', async () => {
  const calls = []
  const ff = async (url) => { calls.push(String(url)); return { ok: true, status: 200, text: async () => TQ } }
  const map = await fetchTencentQuotes(['em1.000001', 'em116.00700', 'em105.AAPL', 'sgeAU9999', 'bad'], { fetchImpl: ff })
  assert.deepEqual(Object.keys(map).sort(), ['em1.000001', 'em105.AAPL', 'em116.00700'], 'sge / 非法代码不进腾讯')
  assert.equal(calls.length, 1, '一次请求拿全部')
  assert.ok(calls[0].includes('q=sh000001,hk00700,usAAPL'))
  const idx = map['em1.000001']
  assert.equal(idx.price, 3610.97)
  assert.equal(idx.changePct, 0.76)
  assert.equal(idx.change, 27.4)
  assert.equal(idx.high, 3616.71)
  assert.equal(idx.low, 3577.32)
  assert.equal(idx.open, 3578.37)
  assert.equal(idx.prevClose, 3583.57)
  assert.equal(map['em116.00700'].name, '腾讯控股')
  assert.deepEqual(await fetchTencentQuotes([], { fetchImpl: ff }), {})
  assert.equal(calls.length, 1, '空列表不发请求')
})
