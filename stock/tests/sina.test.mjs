import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSinaHq, parseSinaKline, fetchSinaQuotes, fetchSinaQuote, fetchSinaKline } from '../server/sina.mjs'
import { createFallbackLoaders } from '../server/api.mjs'
import { ETF_SEED } from '../server/fallback.mjs'

const HQ_TEXT = [
  'var hq_str_sh518880="黄金ETF华安,7.213,7.277,7.297,7.303,7.200,7.296,7.297,545408599,3958377261.000,242500,7.297,0,0,0,0,0,0,0,0,0,0.000,0,0,0,0,0,0,0,0,2026-12-31,15:07:38,00,H|166200|1212761.40";',
  'var hq_str_sh510300="沪深300ETF华泰柏瑞,4.023,4.032,4.067,4.074,4.022,4.067,4.068,5084142514,20628505058.000,1027800,4.067,0,0,0,0,0,0,0,0,0,0.000,0,0,0,0,0,0,0,0,2026-12-31,15:07:38,00,H|195300|794285.10";',
  'var hq_str_sh999999="";',
].join("\n")

test('parseSinaHq：名称/现价/今开/昨收/最高最低/成交量额/涨跌幅', () => {
  const map = parseSinaHq(HQ_TEXT)
  assert.deepEqual(Object.keys(map).sort(), ['sh510300', 'sh518880'], '空数据的行丢掉')
  const etf = map.sh518880
  assert.equal(etf.name, '黄金ETF华安')
  assert.equal(etf.price, 7.297)
  assert.equal(etf.open, 7.213)
  assert.equal(etf.prevClose, 7.277)
  assert.equal(etf.high, 7.303)
  assert.equal(etf.low, 7.2)
  assert.equal(etf.volume, 545408599)
  assert.equal(etf.amount, 3958377261)
  assert.equal(etf.change, 0.02)
  assert.ok(Math.abs(etf.changePct - 0.27) < 0.02)
  assert.equal(etf.date, '2026-12-31')
  assert.equal(etf.time, '15:07:38')
  assert.deepEqual(parseSinaHq(''), {})
  assert.deepEqual(parseSinaHq(null), {})
})

test('parseSinaKline：day/open/high/low/close/volume → bar（changePct 用前收算）', () => {
  const bars = parseSinaKline([
    { day: '2026-12-28', open: '7.416', high: '7.419', low: '7.344', close: '7.372', volume: '348518000' },
    { day: '2026-12-29', open: '7.377', high: '7.394', low: '7.343', close: '7.386', volume: '356437370' },
    { day: '2026-12-31', open: '7.2', high: '7.3', low: '7.19', close: '7.297', volume: '1' },
  ])
  assert.equal(bars.length, 3)
  assert.equal(bars[0].date, '2026-12-28')
  assert.equal(bars[0].close, 7.372)
  assert.equal(bars[0].changePct, 0, '第一根没有前收 → 0')
  assert.ok(bars[1].changePct > 0)
  assert.equal(bars[2].date, '2026-12-31')
  assert.equal(bars[2].high, 7.3)
  assert.deepEqual(parseSinaKline(null), [])
  assert.deepEqual(parseSinaKline([{ day: 'bad' }]), [])
})

function fakeSina() {
  return async (url) => {
    if (String(url).includes('hq.sinajs.cn')) return { ok: true, status: 200, text: async () => HQ_TEXT }
    if (String(url).includes('getKLineData')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ day: '2026-12-28', open: '7.416', high: '7.419', low: '7.344', close: '7.372', volume: '348518000' }, { day: '2026-12-31', open: '7.2', high: '7.3', low: '7.19', close: '7.297', volume: '1' }]) }
    }
    throw new TypeError('fetch failed')
  }
}

test('fetchSinaQuotes / fetchSinaKline：只接 sh/sz 6 位；空列表不请求', async () => {
  const calls = []
  const ff = async (url, opts) => { calls.push(String(url)); return fakeSina()(url, opts) }
  const map = await fetchSinaQuotes(['sh518880', 'bad', 'sgeAU9999'], { fetchImpl: ff })
  assert.ok(map.sh518880, '沪深 6 位代码保留')
  assert.equal(map.bad, undefined)
  assert.equal(map.sgeAU9999, undefined, 'sge 符号不进新浪行情')
  assert.ok(calls[0].includes('list=sh518880'))
  const none = await fetchSinaQuotes([], { fetchImpl: ff })
  assert.deepEqual(none, {})
  assert.equal(calls.length, 1)

  const q = await fetchSinaQuote('sh510300', { fetchImpl: ff })
  assert.equal(q.name, '沪深300ETF华泰柏瑞')
  assert.equal(await fetchSinaQuote('sh600000', { fetchImpl: ff }), null, '新浪没这只 → null')

  const k = await fetchSinaKline('sh518880', { fetchImpl: ff, limit: 250 })
  assert.equal(k.symbol, 'sh518880')
  assert.equal(k.bars.length, 2)
  await assert.rejects(fetchSinaKline('sgeAU9999', { fetchImpl: ff }), /只支持沪深 6 位代码/)
})

test('兜底 loaders：东财全挂时 sh/sz 走新浪（行情 + 日 K），etfList 走内置池 + 新浪行情', async () => {
  const ff = async (url, opts) => {
    const u = String(url)
    if (u.includes('eastmoney.com')) throw new TypeError('fetch failed')
    return fakeSina()(u, opts)
  }
  const L = createFallbackLoaders({ fetchImpl: ff })

  const q = await L.quote('sh518880')
  assert.equal(q.name, '黄金ETF华安')
  assert.equal(q.price, 7.297)
  assert.equal(q.source, 'sina')
  assert.equal(q.pe, null)
  // 非沪深（上金所现货 / 港股）新浪不覆盖 → 抛错
  await assert.rejects(L.quote('sgeAU9999'), /fetch failed/)
  await assert.rejects(L.quote('em116.00700'), /fetch failed/)

  const k = await L.kline('sh518880', 250)
  assert.equal(k.bars.length, 2)
  assert.equal(k.bars[1].close, 7.297)
  await assert.rejects(L.kline('sgeAU9999', 250), /fetch failed/)

  // ETF 池兜底：内置清单 + 新浪行情（fake 里只有 518880 / 510300 有价格 → 只留这两只）
  const etfs = await L.etfList()
  assert.ok(Array.isArray(etfs))
  assert.ok(etfs.length >= 2)
  const gold = etfs.find((x) => x.code === '518880')
  assert.equal(gold.symbol, 'sh518880')
  assert.equal(gold.price, 7.297)
  assert.equal(gold.changePct > 0, true)
  assert.equal(gold.kind, 'ETF')
  assert.ok(ETF_SEED.length >= 25, '内置 ETF 观察池要够用')
  for (const x of ETF_SEED) assert.match(x.symbol, /^(sh|sz)\d{6}$/, '内置池全是沪深 6 位 ETF')
})

test('兜底 loaders：东财正常时优先用东财（不会走新浪）', async () => {
  const calls = []
  const ff = async (url) => {
    calls.push(String(url))
    const u = String(url)
    if (u.includes('stock/get')) return { ok: true, status: 200, text: async () => JSON.stringify({ data: { f57: '518880', f58: '黄金ETF华安', f43: 7.31, f60: 7.277, f170: 0.45 } }) }
    if (u.includes('kline/get')) return { ok: true, status: 200, text: async () => JSON.stringify({ data: { name: '黄金ETF华安', klines: ['2026-12-31,7.2,7.31,7.32,7.19,100,2000,1.8,0.45,0.03,0.5'] } }) }
    throw new TypeError('fetch failed')
  }
  const L = createFallbackLoaders({ fetchImpl: ff })
  const q = await L.quote('sh518880')
  assert.equal(q.price, 7.31)
  assert.equal(q.source, undefined, '东财正常时不标 sina')
  const k = await L.kline('sh518880', 250)
  assert.equal(k.bars.length, 1)
  assert.equal(calls.some((u) => u.includes('sinajs') || u.includes('sina.cn')), false, '没打新浪')
})
