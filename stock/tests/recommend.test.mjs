// 综合推荐（A 股 + ETF 合并）：mergeRecommendations + /api/recommend + /api/alerts 含 ETF
// 用户 2027-01-04：「我不仅仅买股票，ETF 也要给我推荐，综合推荐进来」
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createStockApi } from '../server/api.mjs'
import { mergeRecommendations, recommendBucket } from '../src/lib/plan.js'

function callApi(api, url, method = 'GET', body = undefined) {
  return new Promise((resolve) => {
    const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const req = Readable.from(payload)
    req.url = url
    req.method = method
    req.headers = { 'content-type': 'application/json' }
    const res = {
      statusCode: 200,
      headers: {},
      body: '',
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v
      },
      end(chunk) {
        this.body += chunk || ''
        let json = null
        try {
          json = this.body ? JSON.parse(this.body) : null
        } catch {
          /* ignore */
        }
        resolve({ status: this.statusCode, json })
      },
    }
    api(req, res, () => resolve({ next: true }))
  })
}

/** 造一段带波动的上升趋势日 K（振幅 0.2 / 周期 3 / 斜率 0.02 —— 让 plan 落在 buy_now 且目标 1 能过费用门槛） */
function mkBars(n = 70, start = 10) {
  const base = Date.UTC(2026, 9, 1)
  const out = []
  for (let i = 0; i < n; i++) {
    const close = start + i * 0.02 + Math.sin(i / 3) * 0.2
    const open = i ? out[i - 1].close : close
    out.push({ date: new Date(base + i * 86400000).toISOString().slice(0, 10), open, close, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, volume: 1e6, amount: close * 1e6, turnover: 1 })
  }
  return out
}

const lastClose = (start) => {
  const b = mkBars(70, start)
  return Math.round(b[b.length - 1].close * 100) / 100
}
// 各标的的起点价（价格 = 最后收盘价，和 K 线一致）
const START = { sh600236: 9.4, sh510300: 3.5, sh518880: 5.0, sz159915: 2.0 }

function makeLoaders({ etfFail = false } = {}) {
  return {
    universe: async () => [
      { code: '600236', symbol: 'sh600236', name: '桂冠电力', price: lastClose(9.4), changePct: 0.5, amount: 9e8, turnover: 1.2, pe: 18, peTTM: 18, pb: 2.2, marketCap: 6e10, floatCap: 6e10, chg60: 6, listDate: 20000101, industry: '电力' },
    ],
    fundamentals: async () => ({ reportDate: '2026-09-30', map: { '600236': { roe: 16, grossMargin: 40, revenueGrowth: 8, profitGrowth: 9, ocfPerShare: 0.6, eps: 0.4, bps: 5, netProfit: 2e9, revenue: 1.2e10, industry: '电力', reportDate: '2026-09-30' } } }),
    dividends: async () => ({ year: 2025, map: { '600236': { divPerShare10: 3 } } }),
    indices: async () => [],
    quote: async (sym) => ({ symbol: sym, code: sym.slice(2), name: 'X', price: 10, changePct: 0, listDate: 20000101 }),
    kline: async (sym, limit) => ({ symbol: sym, name: 'X', bars: mkBars(70, START[sym] ?? 3.5).slice(-limit) }),
    suggest: async () => [],
    announcements: async () => [],
    liveQuotes: async () => ({}),
    etfList: async () => {
      if (etfFail) throw new Error('ETF 接口限流')
      return [
        { symbol: 'sh510300', code: '510300', name: '沪深300ETF', price: lastClose(3.5), changePct: 0.4, amount: 26e8 },
        { symbol: 'sh518880', code: '518880', name: '黄金ETF', price: lastClose(5.0), changePct: 0.1, amount: 18e8 },
        { symbol: 'sz159915', code: '159915', name: '创业板ETF', price: lastClose(2.0), changePct: 0.8, amount: 15e8 },
      ]
    },
  }
}

// ---------- 纯函数 ----------

test('mergeRecommendations：先按时机桶；同一桶里 A 股与 ETF 交替（评分高的 A 股 / 成交额大的 ETF 各自在前）', () => {
  const st = (bucketStance, score, symbol) => ({ symbol, name: symbol, score: { total: score }, tech: { plan: { stance: bucketStance } } })
  const etf = (bucketStance, symbol) => ({ symbol, name: symbol, kind: 'ETF', score: null, tech: { plan: { stance: bucketStance } } })
  const stocks = [st('buy_now', 80, 'A1'), st('buy_now', 70, 'A2'), st('wait_pullback', 90, 'A3')]
  const etfs = [etf('buy_now', 'E1'), etf('wait_pullback', 'E2'), etf('wait_pullback', 'E3')]
  const merged = mergeRecommendations(stocks, etfs, { limit: 10 })
  assert.deepEqual(merged.map((r) => r.symbol), ['A1', 'E1', 'A2', 'A3', 'E2', 'E3'], 'buy_now 桶先（A1、E1、A2 交替），再 wait_pullback 桶（A3、E2、E3）')
  assert.equal(recommendBucket(merged[0]), recommendBucket(merged[1]), '同一桶'
  )
  // limit 截断
  assert.equal(mergeRecommendations(stocks, etfs, { limit: 3 }).length, 3)
  // 空输入
  assert.deepEqual(mergeRecommendations([], [], {}), [])
})

// ---------- /api/recommend ----------

test('GET /api/recommend：A 股 + ETF 合并成一个列表（kind / recommendRank / counts）', async () => {
  const api = createStockApi({ diskCache: false, stateStore: null, loaders: makeLoaders() })
  const r = await callApi(api, '/api/recommend?limit=10')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(Array.isArray(r.json.rows) && r.json.rows.length > 0)
  const kinds = new Set(r.json.rows.map((x) => x.kind))
  assert.ok(kinds.has('A股'), '有 A 股')
  assert.ok(kinds.has('ETF'), '有 ETF（综合推荐不是只有股票）')
  assert.equal(r.json.counts.stock, r.json.rows.filter((x) => x.kind === 'A股').length)
  assert.equal(r.json.counts.etf, r.json.rows.filter((x) => x.kind === 'ETF').length)
  assert.deepEqual(r.json.rows.map((x) => x.recommendRank), r.json.rows.map((_, i) => i + 1), '推荐序号 1..n')
  // 时机桶必须单调不降（先可下手，后观望）
  const buckets = r.json.rows.map((x) => recommendBucket(x))
  assert.deepEqual(buckets, [...buckets].sort((a, b) => a - b), '按推荐优先级（时机分档）排序')
  // ETF 行没有因子评分，A 股行有
  for (const x of r.json.rows) {
    assert.ok(x.tech?.plan, `${x.symbol} 应有买卖点计划`)
    if (x.kind === 'ETF') assert.equal(x.score, null)
  }
  // 同一桶里 A 股与 ETF 交替：前两个同桶的应是一股一 ETF
  const b0 = buckets[0]
  const same = r.json.rows.filter((x) => recommendBucket(x) === b0)
  if (same.some((x) => x.kind === 'ETF') && same.some((x) => x.kind === 'A股')) {
    assert.notEqual(same[0].kind, same[1].kind, '同一时机档内 A 股 / ETF 交替排')
  }
})

test('GET /api/recommend：ETF 池挂了也照常回 A 股（etfError 写明原因，不整页报错）', async () => {
  const api = createStockApi({ diskCache: false, stateStore: null, loaders: makeLoaders({ etfFail: true }) })
  const r = await callApi(api, '/api/recommend')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.match(r.json.etfError, /ETF 接口限流/)
  assert.equal(r.json.counts.etf, 0)
  assert.ok(r.json.rows.every((x) => x.kind === 'A股'))
  assert.ok(r.json.rows.length > 0, 'A 股部分照常')
})

// ---------- /api/alerts：ETF 也进「今日操作指引」 ----------

test('GET /api/alerts：ETF 到位也进提醒（asset=ETF，why 带 ETF，能过费用门槛、买得起才提醒）', async () => {
  const store = {
    async load() {
      return {
        rev: 1,
        doc: {
          strategy: { version: 1, name: 'v1', weights: { quality: 30, growth: 20, value: 20, dividend: 15, trend: 15 }, thresholds: { minRoe: 12, maxPe: 35, maxPb: 8, minDivYield: 1, minMarketCap: 100, minListYears: 5 }, calibration: { biasPct: 0, rangeScale: 1 }, note: '', updatedAt: 0 },
          paperSim: { capitalTotal: 20000, maxPositions: 10, cashReservePct: 5, maxWeightPct: 20, autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 },
          paperTrades: [],
          paperOrders: [],
        },
      }
    },
  }
  const api = createStockApi({ diskCache: false, stateStore: store, loaders: makeLoaders() })
  const r = await callApi(api, '/api/alerts?limit=20')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  const buyEtf = (r.json.items || []).filter((i) => i.type === 'buy' && i.asset === 'ETF')
  assert.ok(buyEtf.length > 0, 'ETF 到位会进提醒（综合进来）')
  for (const it of buyEtf) {
    assert.match(it.id, /^buy:/)
    assert.ok(it.action.startsWith('买入 100 股'), '动作行仍是「买入 100 股（约 xxx 元）」')
    assert.equal(it.why.includes('ETF'), true, '依据里标出 ETF')
    assert.ok(it.qty === 100 && it.estCost > 0 && it.stopLoss > 0)
  }
  assert.ok(r.json.counts.etf >= buyEtf.length, 'counts.etf 计数')
  assert.ok(r.json.universe && r.json.universe.etf > 0, 'universe 标出 A 股 / ETF 各多少只候选')
  // A 股的提醒照常在
  assert.ok((r.json.items || []).some((i) => i.asset === 'A股'))
})

test('GET /api/alerts：本金很小（买不起 ETF 1 手）时 ETF 不提醒', async () => {
  const store = {
    async load() {
      return { rev: 1, doc: { strategy: null, paperSim: { capitalTotal: 1000, maxPositions: 10, cashReservePct: 5, maxWeightPct: 20, autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 }, paperTrades: [], paperOrders: [] } }
    },
  }
  const api = createStockApi({ diskCache: false, stateStore: store, loaders: makeLoaders() })
  const r = await callApi(api, '/api/alerts?limit=20')
  const etfBuy = (r.json.items || []).filter((i) => i.type === 'buy' && i.asset === 'ETF')
  // 买不起 1 手的不提醒（通用规则，fees/alerts 测试里也覆盖）：ETF 也照此办理
  for (const it of etfBuy) assert.ok(it.estCost <= 1000 + 1e-6, '提醒的一定买得起 1 手')
  const allBuy = (r.json.items || []).filter((i) => i.type === 'buy')
  for (const it of allBuy) assert.ok(it.estCost <= 1000 + 1e-6, 'A 股 / ETF 都一样：本金 1000 元时只提醒买得起的')
})
