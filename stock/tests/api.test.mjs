import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStockApi } from '../server/api.mjs'

// 测试不写磁盘缓存（除非用例专门测磁盘缓存）
const mkApi = (opts = {}) => createStockApi({ diskCache: false, ...opts })
import { DEFAULT_STRATEGY, strategyToQuery } from '../src/lib/screen.js'

function callApi(api, url, method = 'GET') {
  return new Promise((resolve) => {
    const req = { url, method }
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
        resolve({ status: this.statusCode, json, headers: this.headers })
      },
    }
    let nextCalled = false
    api(req, res, () => {
      nextCalled = true
      resolve({ next: true, nextCalled })
    })
  })
}

function mkBars(n = 70) {
  const base = Date.UTC(2026, 9, 1)
  const out = []
  for (let i = 0; i < n; i++) {
    const close = 10 + i * 0.08 + Math.sin(i / 3) * 0.25
    const open = i ? out[i - 1].close : close
    out.push({
      date: new Date(base + i * 86400000).toISOString().slice(0, 10),
      open,
      close,
      high: Math.max(open, close) * 1.005,
      low: Math.min(open, close) * 0.995,
      volume: 100000,
      amount: close * 100000,
      turnover: 1,
    })
  }
  return out
}

function makeLoaders(overrides = {}) {
  const calls = { universe: 0, fundamentals: 0, dividends: 0, indices: 0, quote: 0, kline: 0, announcements: 0 }
  const seen = { universeSymbols: [] }
  const BARS = mkBars(70)
  const loaders = {
    universe: async (symbols) => {
      calls.universe++
      seen.universeSymbols = symbols
      return [
        { code: '600519', symbol: 'sh600519', name: '贵州茅台', price: 1500, changePct: 0.5, amount: 1.5e9, turnover: 0.22, pe: 22, peTTM: 22.76, peStatic: 25, pb: 6, marketCap: 1.9e12, floatCap: 1.9e12, chg60: 5, chgYTD: 10, listDate: 20010827, roeSnapshot: 24.5, mainNet: 1e7, industry: '白酒', bpsSnapshot: 190, reportDate: 20260930 },
        { code: '000001', symbol: 'sz000001', name: '平安银行', price: 11, changePct: -0.5, amount: 8e8, pe: 5, pb: 0.5, marketCap: 2e11, chg60: 3, listDate: 19910403 },
        { code: '600001', symbol: 'sh600001', name: '某垃圾股', price: 3, changePct: 0.1, pe: 90, pb: 9, marketCap: 2e9, chg60: -40, listDate: 20240101 },
      ]
    },
    fundamentals: async () => {
      calls.fundamentals++
      return {
        reportDate: '2026-09-30',
        map: { '600519': { roe: 24.47, grossMargin: 89.58, revenueGrowth: 1.8, profitGrowth: -0.2, ocfPerShare: 60, eps: 65, bps: 190, netProfit: 8e10, revenue: 1.3e11, industry: '白酒', reportDate: '2026-09-30' } },
      }
    },
    dividends: async () => {
      calls.dividends++
      return { year: 2025, map: { '600519': { divPerShare10: 250 } } }
    },
    indices: async () => {
      calls.indices++
      return [{ code: '000001', name: '上证指数', price: 3591.05, changePct: 0.21, change: 7.48, amount: 4.1e11 }]
    },
    quote: async (symbol) => {
      calls.quote++
      if (symbol !== 'sh600519') return null // 非 A 股兜底用；测试里只给茅台
      return { symbol, code: symbol.slice(2), name: '贵州茅台', price: 1501.5, changePct: 0.6, change: 9, high: 1510, low: 1490, open: 1495, prevClose: 1492.5, turnover: 0.23, amount: 1.6e9, marketCap: 1.9e12, floatCap: 1.9e12, pe: 22.8, pb: 6.01, roe: 24.47, grossMargin: 89.58, netMargin: 50.9, debtRatio: 11.9, revenue: 1.3e11, revenueGrowth: 1.8, profitGrowth: -0.2, listDate: 20010827 }
    },
    kline: async (symbol, limit) => {
      calls.kline++
      return { symbol, name: '贵州茅台', bars: BARS.slice(-limit) }
    },
    suggest: async () => [],
    announcements: async () => {
      calls.announcements++
      return [{ id: 'AN1', title: '贵州茅台:董事会决议公告', date: '2026-12-30', type: '董事会决议公告', url: 'https://data.eastmoney.com/notices/detail/600519/AN1.html' }]
    },
    ...overrides,
  }
  return { loaders, calls, seen }
}

test('路由：非 /api 与未知 /api 交给下一个中间件；非 GET → 405', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  assert.equal((await callApi(api, '/index.html')).next, true)
  assert.equal((await callApi(api, '/api/unknown')).next, true)
  const r = await callApi(api, '/api/market', 'POST')
  assert.equal(r.status, 405)
  assert.equal(r.json.ok, false)
})

test('/api/market：指数 + 市场宽度', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/market')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.indices.length, 1)
  assert.equal(r.json.indices[0].name, '上证指数')
  assert.equal(r.json.breadth.count, 3)
  assert.equal(r.json.breadth.up, 2)
  assert.equal(r.json.breadth.down, 1)
  assert.equal(r.json.breadth.amount, 1.5e9 + 8e8)
  assert.equal(r.json.reportDate, '2026-09-30')
  assert.ok(r.json.updatedAt > 0)
})

test('/api/screen：按策略筛选打分；参数化门槛生效', async () => {
  const { loaders, calls, seen } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=10`)
  assert.deepEqual(seen.universeSymbols, ['sh600519'], '快照只拉财报里出现的沪深代码（北交所/非法代码剔除）')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.total, 3)
  assert.equal(r.json.matched, 1, '只有贵州茅台通过默认门槛')
  assert.equal(r.json.rows.length, 1)
  const row = r.json.rows[0]
  assert.equal(row.symbol, 'sh600519')
  assert.equal(row.divYield, 1.67)
  assert.ok(row.score.total > 60)
  assert.ok(row.score.strengths.some((t) => t.key === 'roe15'))
  assert.equal(r.json.reportDate, '2026-09-30')
  assert.equal(r.json.dividendYear, 2025)

  const strict = await callApi(api, '/api/screen?minRoe=99&w=30,20,20,15,15')
  assert.equal(strict.json.matched, 0)

  // 放宽 ROE 门槛 → 平安银行也能进来（它没有财报数据，roe 为 null 仍然被剔除）
  const loose = await callApi(api, '/api/screen?minRoe=0&maxPe=200&maxPb=20&minDivYield=0&minMarketCap=10&minListYears=1')
  assert.equal(loose.json.matched, 1, '缺 EPS/ROE 的行仍被硬门槛剔除')

  // 推荐优先级：每行带 recommendRank / recommendBucket / stancePriority，按优先级排（越小越推荐）
  assert.equal(r.json.sort, 'recommendation-priority')
  assert.equal(r.json.rows[0].recommendRank, 1)
  for (let i = 0; i < r.json.rows.length; i++) {
    assert.equal(r.json.rows[i].recommendRank, i + 1)
    if (i > 0) assert.ok(r.json.rows[i].recommendBucket >= r.json.rows[i - 1].recommendBucket, '分档必须单调不降')
  }

  // 买卖点：/api/screen 会给命中行补 tech + plan（K 线只拉一次，第二次走缓存）
  const tech = r.json.rows[0].tech
  assert.equal(tech.ok, true, '命中行应带技术面摘要')
  assert.ok(tech.levels && tech.levels.stopLoss > 0, '要带买卖参考位')
  assert.ok(tech.plan && ['buy_now', 'wait_pullback', 'left_watch', 'breakout_watch', 'avoid'].includes(tech.plan.stance))
  assert.ok(tech.plan.buyZone && tech.plan.buyZone.length === 2, '要带买入参考区')
  assert.ok(tech.plan.trigger.length > 0 && tech.plan.sellRules.length >= 2, '要带什么时候买 + 卖出规则')
  assert.ok(tech.plan.targets.length >= 1)

  // 缓存命中：第二次请求不该再打上游
  assert.deepEqual(calls, { universe: 1, fundamentals: 1, dividends: 1, indices: 0, quote: 0, kline: 1, announcements: 0 })
})

test('/api/quotes：自选股批量快照 + 打分；不存在的代码标记 missing', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/quotes?symbols=sh600519,sz000001,sh600002&${strategyToQuery(DEFAULT_STRATEGY)}`)
  assert.equal(r.status, 200)
  assert.equal(r.json.rows.length, 3)
  assert.equal(r.json.rows[0].symbol, 'sh600519')
  assert.ok(r.json.rows[0].score)
  assert.equal(r.json.rows[0].divYield, 1.67)
  assert.equal(r.json.rows[1].symbol, 'sz000001')
  assert.ok(r.json.rows[1].score, '没有财报数据的票也照样返回（分数低）')
  assert.equal(r.json.rows[2].missing, true)
  // 自选股也带买卖点（tech + plan）
  assert.equal(r.json.rows[0].tech.ok, true)
  assert.ok(r.json.rows[0].tech.plan.stance, '自选行要带时机判断')
  assert.ok(r.json.rows[0].tech.plan.stopLoss > 0)

  const empty = await callApi(api, '/api/quotes?symbols=')
  assert.deepEqual(empty.json.rows, [])
})

test('/api/stock：个股行情 + K 线 + 技术面 + 基本面 + 公告', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/stock?symbol=sh600519&${strategyToQuery(DEFAULT_STRATEGY)}`)
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.symbol, 'sh600519')
  assert.equal(r.json.name, '贵州茅台')
  assert.equal(r.json.quote.price, 1501.5)
  assert.equal(r.json.row.roe, 24.47)
  assert.equal(r.json.row.divYield, 1.67)
  assert.ok(r.json.score.total > 60)
  assert.equal(r.json.tech.ok, true)
  assert.equal(r.json.tech.trend, 'up')
  assert.ok(r.json.tech.signals.length > 0)
  assert.ok(r.json.tech.levels.stopLoss > 0)
  assert.equal(r.json.kline.length, 70)
  assert.equal(r.json.announcements.length, 1)
  assert.equal(r.json.reportDate, '2026-09-30')

  const bad = await callApi(api, '/api/stock?symbol=nope')
  assert.equal(bad.status, 400)
  assert.equal(bad.json.ok, false)

  // 上游全挂：返回 502
  const broken = mkApi({
    loaders: makeLoaders({
      quote: async () => {
        throw new Error('quote 挂了')
      },
      kline: async () => {
        throw new Error('kline 挂了')
      },
      universe: async () => {
        throw new Error('universe 挂了')
      },
      fundamentals: async () => {
        throw new Error('fund 挂了')
      },
      dividends: async () => {
        throw new Error('div 挂了')
      },
    }).loaders,
  })
  const err = await callApi(broken, '/api/stock?symbol=sh600519')
  assert.equal(err.status, 502)
  assert.equal(err.json.ok, false)
  assert.match(err.json.error, /挂了/)
})

test('/api/kline：复盘回填用的日 K', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/kline?symbol=sh600519&limit=30')
  assert.equal(r.status, 200)
  assert.equal(r.json.bars.length, 30)
  assert.equal(r.json.symbol, 'sh600519')
  assert.equal(r.json.name, '贵州茅台')
  const bad = await callApi(api, '/api/kline?symbol=xxx')
  assert.equal(bad.status, 400)
})

test('/api/search：代码前缀优先、名称模糊匹配', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const byName = await callApi(api, '/api/search?q=' + encodeURIComponent('茅台'))
  assert.equal(byName.status, 200)
  assert.equal(byName.json.rows.length, 1)
  assert.equal(byName.json.rows[0].symbol, 'sh600519')
  assert.equal(byName.json.rows[0].industry, '白酒')

  const byCode = await callApi(api, '/api/search?q=600')
  assert.deepEqual(byCode.json.rows.map((r) => r.code).sort(), ['600001', '600519'])

  const empty = await callApi(api, '/api/search?q=')
  assert.deepEqual(empty.json.rows, [])
})

test('上游临时失败：退回旧缓存；没有旧缓存就 502', async () => {
  let now = 1000
  let fail = false
  const { loaders } = makeLoaders({
    indices: async () => {
      if (fail) throw new Error('上游炸了')
      return [{ code: '000001', name: '上证指数', price: 3591.05, changePct: 0.21, change: 7.48, amount: 4.1e11 }]
    },
  })
  const api = mkApi({ loaders, now: () => now, ttl: { indices: 10 } })
  const first = await callApi(api, '/api/market')
  assert.equal(first.status, 200)
  assert.equal(first.json.indices.length, 1)

  fail = true
  now += 1000 // 缓存过期
  const second = await callApi(api, '/api/market')
  assert.equal(second.status, 200, '过期后上游失败 → 用旧缓存兜底')
  assert.equal(second.json.indices.length, 1)

  // 完全没有缓存时 → 502（快照和估值表兜底都挂，且没有磁盘缓存）
  const fresh = mkApi({
    loaders: makeLoaders({
      indices: async () => {
        throw new Error('指数挂了')
      },
      universe: async () => {
        throw new Error('快照挂了')
      },
      valuations: async () => {
        throw new Error('估值表挂了')
      },
    }).loaders,
  })
  const r = await callApi(fresh, '/api/market')
  assert.equal(r.status, 502)
  assert.match(r.json.error, /挂了/)
})


test('push2 快照不可用：退回 datacenter 估值表（降级但选股照常）', async () => {
  const { loaders, calls } = makeLoaders({
    universe: async () => {
      throw new Error('push2 被限流了')
    },
    valuations: async () => ({
      tradeDate: '2026-12-30',
      rows: [
        { code: '600519', symbol: 'sh600519', name: '贵州茅台', price: 1500, changePct: 0.5, pe: 22.76, peTTM: 22.76, peStatic: null, pb: 6, marketCap: 1.9e12, floatCap: 1.9e12, industry: '白酒', chg60: null, chgYTD: null, listDate: null, turnover: null, amount: null, tradeDate: '2026-12-30' },
        { code: '600001', symbol: 'sh600001', name: '某垃圾股', price: 3, changePct: 0.1, pe: 90, peTTM: 90, pb: 9, marketCap: 2e9, floatCap: 2e9, industry: '', chg60: null, chgYTD: null, listDate: null, turnover: null, amount: null, tradeDate: '2026-12-30' },
      ],
    }),
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=10`)
  assert.equal(r.status, 200)
  assert.equal(r.json.degraded, true)
  assert.equal(r.json.matched, 1)
  assert.equal(r.json.rows[0].symbol, 'sh600519')
  assert.equal(r.json.rows[0].chg60, null)
  assert.equal(r.json.rows[0].divYield, 1.67)
  assert.ok(r.json.rows[0].score.risks.some((t) => t.key === 'no_listdate'), '上市年限缺失 → 风险标签提示')
  assert.equal(calls.fundamentals, 1, '财报照常加载（被缓存复用）')
})

test('磁盘缓存：重启（新实例）后直接读磁盘，不再打上游', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-cache-'))
  let calls = 0
  const loaders = makeLoaders({
    fundamentals: async () => {
      calls++
      return { reportDate: '2026-09-30', map: { '600519': { roe: 24.47, grossMargin: 89.58, revenueGrowth: 1.8, profitGrowth: -0.2, ocfPerShare: 60, eps: 65, bps: 190, netProfit: 8e10, revenue: 1.3e11, industry: '白酒', reportDate: '2026-09-30' } } }
    },
  }).loaders
  const a1 = createStockApi({ loaders, cacheDir: dir })
  const first = await callApi(a1, '/api/screen?minRoe=10&maxPe=200&maxPb=20&minDivYield=0&minMarketCap=1&minListYears=0')
  assert.equal(first.status, 200)
  assert.equal(calls, 1)
  assert.ok(fs.existsSync(path.join(dir, 'fundamentals.json')), '应写出磁盘缓存')
  assert.ok(fs.existsSync(path.join(dir, 'universe.json')))
  assert.ok(fs.existsSync(path.join(dir, 'dividends.json')))

  const a2 = createStockApi({ loaders, cacheDir: dir })
  const second = await callApi(a2, '/api/screen?minRoe=10&maxPe=200&maxPb=20&minDivYield=0&minMarketCap=1&minListYears=0')
  assert.equal(second.status, 200)
  assert.equal(calls, 1, '新实例走磁盘缓存，不再调用上游')
  assert.equal(second.json.matched, first.json.matched)
  fs.rmSync(dir, { recursive: true, force: true })
})


test('指数接口挂了（push2 限流）不拖垮 /api/market：宽度照常，indices 为空', async () => {
  const { loaders } = makeLoaders({
    indices: async () => {
      throw new Error('fetch failed')
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/market')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.deepEqual(r.json.indices, [])
  assert.equal(r.json.breadth.count, 3)
})


test('/api/screen：某只股票 K 线拉不到 → 该行 tech 为 null，整页照常返回', async () => {
  const { loaders } = makeLoaders({
    kline: async (symbol) => {
      if (symbol === 'sh600519') throw new Error('K 线挂了')
      return { symbol, name: '', bars: [] }
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=10`)
  assert.equal(r.status, 200)
  assert.equal(r.json.matched, 1)
  assert.equal(r.json.rows[0].tech, null, '单只 K 线失败 → tech 为 null，不影响其它行')
  assert.equal(r.json.rows[0].tech?.plan ?? null, null)
})

test('/api/stock：tech 里直接带 plan（买卖点），供个股页「交易计划」用', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, `/api/stock?symbol=sh600519&${strategyToQuery(DEFAULT_STRATEGY)}`)
  assert.equal(r.status, 200)
  assert.equal(r.json.tech.ok, true)
  assert.ok(r.json.tech.plan, '个股详情要带交易计划')
  assert.ok(typeof r.json.tech.plan.trigger === 'string' && r.json.tech.plan.trigger.length > 0)
  assert.ok(Array.isArray(r.json.tech.plan.sellRules) && r.json.tech.plan.sellRules.length >= 2)
})


test('/api/backtest：用历史日 K 回放买卖点规则，返回汇总 + 基准 + 结论句', async () => {
  const { loaders } = makeLoaders()
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/backtest?symbols=sh600519&horizon=20&pending=5')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.horizonDays, 20)
  assert.equal(r.json.perSymbol.length, 1)
  assert.equal(r.json.perSymbol[0].symbol, 'sh600519')
  assert.ok(r.json.summary && typeof r.json.summary.count === 'number')
  assert.equal(r.json.summary.count, r.json.trades.length === 0 ? 0 : r.json.summary.count)
  assert.ok(r.json.benchmark, '要有上证指数同期基准')
  assert.equal(r.json.benchmark.symbol, 'sh000001')
  assert.match(r.json.verdict, /历史回测|没有触发/)
  for (const t of r.json.trades) {
    assert.ok(t.stance && t.entryDate >= t.signalDate)
    assert.ok(Number.isFinite(t.retPct))
  }
  const bad = await callApi(api, '/api/backtest?symbols=nope')
  assert.equal(bad.status, 400)
})


test('/api/search：A 股命中 + 东财 suggest（黄金9999 → sgeAU9999、黄金ETF → sh518880）', async () => {
  const { loaders } = makeLoaders({
    suggest: async (q) => {
      if (q.includes('黄金')) {
        return [
          { symbol: 'sgeAU9999', code: 'AU9999', name: '黄金9999', kind: '现货', quoteId: '118.AU9999' },
          { symbol: 'sh518880', code: '518880', name: '黄金ETF华安', kind: '基金', quoteId: '1.518880' },
        ]
      }
      return []
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/search?q=' + encodeURIComponent('黄金9999'))
  assert.equal(r.status, 200)
  const syms = r.json.rows.map((x) => x.symbol)
  assert.ok(syms.includes('sgeAU9999'), '黄金9999 要能搜到（上金所现货）')
  const gold = r.json.rows.find((x) => x.symbol === 'sgeAU9999')
  assert.equal(gold.name, '黄金9999')
  assert.equal(gold.kind, '现货')
  assert.equal(gold.code, 'AU9999')

  const r2 = await callApi(api, '/api/search?q=' + encodeURIComponent('黄金'))
  assert.ok(r2.json.rows.some((x) => x.symbol === 'sh518880' && x.kind === '基金'), '黄金ETF 也要能搜到')
  const r3 = await callApi(api, '/api/search?q=' + encodeURIComponent('茅台'))
  assert.equal(r3.json.rows[0].symbol, 'sh600519')
  assert.equal(r3.json.rows[0].kind, 'A股')
  assert.equal(r3.json.rows.filter((x) => x.symbol === 'sh600519').length, 1)
})

test('/api/quotes：非 A 股（sgeAU9999 / sh518880）走单只行情兜底，不出因子评分但带买卖点', async () => {
  const { loaders } = makeLoaders({
    quote: async (symbol) => {
      if (symbol === 'sgeAU9999') return { symbol, code: 'AU9999', name: '黄金9999', price: 612.5, changePct: 0.62, pe: null, pb: null, marketCap: null, floatCap: null, listDate: null }
      if (symbol === 'sh518880') return { symbol, code: '518880', name: '黄金ETF华安', price: 1.234, changePct: -0.4, pe: null, pb: null, marketCap: null, floatCap: null, listDate: null }
      return null
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/quotes?symbols=sgeAU9999,sh518880,sh600002')
  assert.equal(r.status, 200)
  const gold = r.json.rows.find((x) => x.symbol === 'sgeAU9999')
  assert.equal(gold.name, '黄金9999')
  assert.equal(gold.price, 612.5)
  assert.equal(gold.score, null, '非 A 股不出因子评分')
  assert.equal(gold.kind, '现货')
  assert.equal(gold.nonStock, true)
  assert.ok(gold.tech && gold.tech.plan && gold.tech.plan.stance, '非 A 股也要有技术面与买卖点')
  const etf = r.json.rows.find((x) => x.symbol === 'sh518880')
  assert.equal(etf.kind, '基金')
  assert.equal(etf.score, null)
  assert.equal(etf.tech.ok, true)
  assert.equal(r.json.rows.find((x) => x.symbol === 'sh600002').missing, true, '兜底也拿不到才 missing')
})

test('/api/stock：sgeAU9999（黄金9999）→ 行情 + K 线 + 技术面/买卖点，无财报评分', async () => {
  const { loaders } = makeLoaders({
    quote: async (symbol) => ({ symbol, code: 'AU9999', name: '黄金9999', price: 612.5, changePct: 0.62, change: 3.8, high: 615, low: 608, open: 609, prevClose: 608.7, turnover: null, amount: 1.2e9, marketCap: null, floatCap: null, pe: null, pb: null, roe: null, grossMargin: null, netMargin: null, debtRatio: null, revenue: null, revenueGrowth: null, profitGrowth: null, listDate: null }),
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/stock?symbol=sgeAU9999')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.symbol, 'sgeAU9999')
  assert.equal(r.json.name, '黄金9999')
  assert.equal(r.json.quote.price, 612.5)
  assert.equal(r.json.nonStock, true)
  assert.equal(r.json.kind, '现货')
  assert.equal(r.json.score, null, '非 A 股没有因子评分')
  assert.equal(r.json.tech.ok, true)
  assert.ok(r.json.tech.plan && r.json.tech.plan.buyZone, '黄金9999 也要有买卖点计划')
  assert.ok(r.json.kline.length > 0)
  const a = await callApi(api, '/api/stock?symbol=sh600519')
  assert.equal(a.json.nonStock, false)
  assert.ok(a.json.score.total > 60)
})


test('/api/etf：ETF 池按「推荐优先级（时机分档 → 成交额）」排序，带买卖点，无因子评分', async () => {
  const { loaders, calls } = makeLoaders({
    etfList: async () => [
      { symbol: 'sh518880', code: '518880', name: '黄金ETF华安', price: 1.234, changePct: 0.6, amount: 2.5e9, chg60: 12, kind: 'ETF' },
      { symbol: 'sh510300', code: '510300', name: '沪深300ETF', price: 4.12, changePct: 0.2, amount: 4.2e9, chg60: 3, kind: 'ETF' },
      { symbol: 'sz159934', code: '159934', name: '黄金ETF易方达', price: 5.55, changePct: -0.1, amount: 1.2e8, chg60: 11, kind: 'ETF' },
    ],
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/etf?limit=10')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.sort, 'recommendation-priority')
  assert.equal(r.json.total, 3)
  assert.equal(r.json.rows.length, 3)
  for (let i = 0; i < r.json.rows.length; i++) {
    const row = r.json.rows[i]
    assert.equal(row.recommendRank, i + 1)
    assert.equal(row.kind, 'ETF')
    assert.equal(row.score, null, 'ETF 没有因子评分')
    assert.ok(row.tech && row.tech.plan && row.tech.plan.buyZone, 'ETF 也要有买卖点（买入区/止损/目标）')
    if (i > 0) assert.ok(row.recommendBucket >= r.json.rows[i - 1].recommendBucket, '按时机分档单调')
  }
  assert.equal(calls.kline, 3, '每只 ETF 取一次 K 线（有缓存）')
  const limited = await callApi(api, '/api/etf?limit=2')
  assert.equal(limited.json.rows.length, 2)
  assert.equal(calls.kline, 3, '第二次走缓存，不再拉 K 线')
})

test('/api/stock：指数（em1.000001）→ 行情 / K 线 / 技术面，非 A 股、不取公告、无评分', async () => {
  const { loaders, calls } = makeLoaders({
    quote: async (symbol) => ({ symbol, code: '000001', name: '上证指数', price: 3608.83, changePct: 0.7, change: 25.1, high: 3610, low: 3580, open: 3585, prevClose: 3583.7, turnover: null, amount: 4.5e11, marketCap: null, floatCap: null, pe: null, pb: null, roe: null, grossMargin: null, netMargin: null, debtRatio: null, revenue: null, revenueGrowth: null, profitGrowth: null, listDate: null }),
  })
  const api = mkApi({ loaders })
  const before = calls.announcements
  const r = await callApi(api, '/api/stock?symbol=em1.000001')
  assert.equal(r.status, 200)
  assert.equal(r.json.symbol, 'em1.000001')
  assert.equal(r.json.name, '上证指数')
  assert.equal(r.json.quote.price, 3608.83)
  assert.equal(r.json.nonStock, true)
  assert.equal(r.json.score, null)
  assert.equal(r.json.tech.ok, true)
  assert.ok(r.json.tech.plan, '指数也出技术面买卖点')
  assert.equal(calls.announcements, before, '指数不该去拉 000001 的公告（那是平安银行的）')
  assert.deepEqual(r.json.announcements, [])
})

test('/api/quotes：港股 / 指数（em 符号）走单只行情兜底，kind 正确', async () => {
  const { loaders } = makeLoaders({
    quote: async (symbol) => ({ symbol, code: '00700', name: '腾讯控股', price: 420.5, changePct: 1.2, pe: null, pb: null, marketCap: null, floatCap: null, listDate: null }),
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/quotes?symbols=em116.00700')
  assert.equal(r.status, 200)
  assert.equal(r.json.rows[0].name, '腾讯控股')
  assert.equal(r.json.rows[0].kind, '港股')
  assert.equal(r.json.rows[0].nonStock, true)
  assert.equal(r.json.rows[0].score, null)
})


test('/api/stock：行情拿到但 K 线失败（东财限流 + 黄金9999 无备用日 K）→ 降级为只展示行情，不整页 502', async () => {
  const { loaders } = makeLoaders({
    quote: async (symbol) => ({ symbol, code: 'AU9999', name: '黄金9999', price: 768, changePct: 0.33, change: 2.49, high: 770, low: 753.6, open: 765.53, prevClose: 765.51, turnover: null, amount: 564913600, marketCap: null, floatCap: null, pe: null, pb: null, roe: null, grossMargin: null, netMargin: null, debtRatio: null, revenue: null, revenueGrowth: null, profitGrowth: null, listDate: null, source: 'sina-sge' }),
    kline: async () => {
      throw new Error('fetch failed')
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/stock?symbol=sgeAU9999')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.name, '黄金9999')
  assert.equal(r.json.quote.price, 768)
  assert.equal(r.json.quote.source, 'sina-sge')
  assert.equal(r.json.tech.ok, false, '没有 K 线 → tech.ok=false（页面显示原因）')
  assert.equal(r.json.kline.length, 0)
  assert.equal(r.json.nonStock, true)
})


test('/api/live：批量实时行情（腾讯/新浪兜底 loader）+ 2 秒缓存 + marketOpen 标记', async () => {
  let liveCalls = 0
  const { loaders } = makeLoaders({
    liveQuotes: async (symbols) => {
      liveCalls++
      const out = {}
      for (const sym of symbols) out[sym] = { symbol: sym, name: 'x', price: 10.5, change: 0.1, changePct: 0.96, high: 10.6, low: 10.3, open: 10.4, prevClose: 10.4, time: '20261231103000' }
      return out
    },
  })
  const api = mkApi({ loaders })
  const r = await callApi(api, '/api/live?symbols=sh600519,sz000333,sh600519,bad,sgeAU9999,em1.000001')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.deepEqual(Object.keys(r.json.quotes).sort(), ['em1.000001', 'sgeAU9999', 'sh600519', 'sz000333'], '去重 + 过滤非法代码')
  assert.equal(r.json.quotes.sh600519.price, 10.5)
  assert.equal(r.json.quotes.sh600519.changePct, 0.96)
  assert.equal(typeof r.json.marketOpen, 'boolean')
  assert.ok(r.json.updatedAt > 0)
  assert.equal(liveCalls, 1)
  // 2 秒内再请求 → 走缓存不重复打上游
  const r2 = await callApi(api, '/api/live?symbols=sh600519,sz000333,sh600519,bad,sgeAU9999,em1.000001')
  assert.equal(r2.status, 200)
  assert.equal(liveCalls, 1, '缓存命中')

  const bad = await callApi(api, '/api/live?symbols=bad,nope')
  assert.equal(bad.status, 400)

  const empty = mkApi({ loaders: makeLoaders({ liveQuotes: async () => ({}) }).loaders })
  const e = await callApi(empty, '/api/live?symbols=sh600519')
  assert.equal(e.status, 502)
  assert.match(e.json.error, /实时行情获取失败/)
})

test('快照陈旧（上游失败退回旧缓存）→ 响应标 stale + 展示价用实时行情刷新（收盘价），评分仍基于旧快照', async () => {
  let t = new Date(2026, 11, 31, 14, 23).getTime() // 14:23 抓到快照
  let universeCalls = 0
  const { loaders } = makeLoaders()
  const baseUniverse = loaders.universe
  loaders.universe = async (symbols) => {
    universeCalls++
    if (universeCalls > 1) throw new Error('push2 限流')
    return baseUniverse(symbols)
  }
  const liveCalls = []
  loaders.liveQuotes = async (syms) => {
    liveCalls.push(syms)
    return { sh600519: { symbol: 'sh600519', price: 1501.5, changePct: 0.6, prevClose: 1492.5 } }
  }
  const api = mkApi({ loaders, now: () => t })

  const r1 = await callApi(api, `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=10`)
  assert.equal(r1.json.stale, false, '快照新鲜')
  assert.equal(r1.json.priceRefreshed, false)
  assert.equal(liveCalls.length, 0, '新鲜时不打实时行情')
  assert.equal(r1.json.snapshotAt, new Date(2026, 11, 31, 14, 23).getTime())
  assert.equal(r1.json.rows.find((r) => r.symbol === 'sh600519').price, 1500, '快照价')

  // 17:24：merged(5min) / universe(10min) 都过期 → universe 重拉失败 → 退回 14:23 旧快照（stale）
  t = new Date(2026, 11, 31, 17, 24).getTime()
  const r2 = await callApi(api, `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=10`)
  assert.equal(r2.json.stale, true, '退回旧快照 → stale')
  assert.equal(r2.json.snapshotAt, new Date(2026, 11, 31, 14, 23).getTime(), '快照时间 = 14:23')
  assert.equal(r2.json.priceRefreshed, true, '已用实时行情刷新展示价')
  const row = r2.json.rows.find((r) => r.symbol === 'sh600519')
  assert.equal(row.price, 1501.5, '展示价刷成最新（收盘）价，不再是旧快照的 1500')
  assert.equal(row.changePct, 0.6)
  assert.ok(liveCalls.length >= 1)

  // /api/quotes 同样刷新（模拟账户 / 自选拿到的就是最新价），并带行情数据时间 dataTime
  const r3 = await callApi(api, `/api/quotes?symbols=sh600519&tech=0`)
  assert.equal(r3.json.stale, true)
  assert.equal(r3.json.priceRefreshed, true)
  assert.equal(r3.json.rows[0].price, 1501.5)
  assert.ok(r3.json.dataTime > 0, '带行情数据时间（刷新后 = 当前时间）')
  assert.equal(r3.json.dataTime, t, '陈旧已刷新 → dataTime 为最新行情时间')

  // /api/market 标 stale（市场宽度仍基于旧快照）
  const r4 = await callApi(api, '/api/market')
  assert.equal(r4.json.stale, true)
  assert.equal(r4.json.snapshotAt, new Date(2026, 11, 31, 14, 23).getTime())
})

test('上游失败冷却：退回旧快照后 5 分钟冷却期内不再重复打 push2；冷却结束才重试', async () => {
  let t = new Date(2026, 11, 31, 17, 0).getTime() // 收盘后（TTL 放大，用 ttl 覆盖保证会过期）
  let universeCalls = 0
  let fail = false
  const { loaders } = makeLoaders()
  const baseUniverse = loaders.universe
  loaders.universe = async (symbols) => {
    universeCalls++
    if (fail) throw new Error('push2 限流')
    return baseUniverse(symbols)
  }
  loaders.liveQuotes = async () => ({})
  const api = mkApi({ loaders, now: () => t, ttl: { merged: 10, universe: 10, fundamentals: 10, dividends: 10 } })
  const url = `/api/screen?${strategyToQuery(DEFAULT_STRATEGY)}&limit=5`

  const r1 = await callApi(api, url)
  assert.equal(r1.json.stale, false)
  assert.equal(universeCalls, 1)

  fail = true
  t += 1000 // merged / universe 内存 TTL（放大后 60ms）都过期 → 重建时重拉 universe → 失败退回旧快照
  const r2 = await callApi(api, url)
  assert.equal(r2.status, 200)
  assert.equal(r2.json.stale, true, '上游失败 → 退回旧快照（stale）')
  assert.equal(universeCalls, 2, '失败这一次试过了')

  // 冷却期（5 分钟）内再来请求：merged 过期会重建，但 universe 直接用旧值，不再打上游
  t += 1000
  const r3 = await callApi(api, url)
  assert.equal(r3.status, 200)
  assert.equal(r3.json.stale, true)
  assert.equal(universeCalls, 2, '冷却期内不重复打上游（限流时不再自己续命）')

  // 冷却结束 + 上游恢复 → 重新拉 → 不再 stale
  fail = false
  t += 5 * 60_000 + 1000
  const r4 = await callApi(api, url)
  assert.equal(r4.status, 200)
  assert.equal(universeCalls, 3, '冷却结束才重试')
  assert.equal(r4.json.stale, false, '恢复后不再 stale')
})
