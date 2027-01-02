// 买卖点提醒（手机 APK 推送 / 「今日操作指引」）：/api/alerts + src/lib/alerts.js
// 提醒 = 能照着做的一句话：买/卖方向、多少股、大概多少钱、止损、目标、最多亏多少、依据
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { createStockApi } from '../server/api.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
import { buyAlertFor, sellAlerts, collectAlerts } from '../src/lib/alerts.js'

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
        this.headers[k] = v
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

const NOW = new Date(2027, 0, 5, 10, 30).getTime() // 2027-01-05 周二 10:30

/** 一行候选（行情 + 买卖点计划） */
function row({ symbol = 'sz002027', code = '002027', name = '分众传媒', price = 5.74, score = 81.2, industry = '广告营销', plan, tech = true } = {}) {
  const base = {
    symbol,
    code,
    name,
    industry,
    price,
    changePct: 1.2,
    score: { total: score },
  }
  if (!tech) return base
  return {
    ...base,
    tech: {
      ok: true,
      plan: plan || {
        stance: 'buy_now',
        label: '回踩到位 · 可分批',
        buyZone: [5.62, 5.80],
        stopLoss: 5.1,
        targets: [5.95, 6.6],
        triggerPrice: null,
      },
      levels: { resistance: [5.95, 6.6] },
    },
  }
}

// ---------- 纯函数 ----------

test('buyAlertFor：回踩到位 → 一份能照着做的买入指引（100 股 / 约多少钱 / 止损 / 最多亏多少 / 目标 / 依据）', () => {
  const a = buyAlertFor(row(), { capital: 1000, now: NOW })
  assert.ok(a)
  assert.equal(a.type, 'buy')
  assert.equal(a.kind, 'buy')
  assert.equal(a.symbol, 'sz002027')
  assert.equal(a.name, '分众传媒')
  assert.equal(a.code, '002027')
  assert.equal(a.qty, 100, '1 手铺底 100 股')
  assert.equal(a.triggerPrice, 5.74)
  assert.equal(a.amount, 574)
  assert.equal(a.buyFee, 5.01)
  assert.equal(a.estCost, 579.01, '含买入费')
  assert.equal(a.stopLoss, 5.1)
  assert.equal(a.riskAmount, 64, '(5.74 - 5.10) × 100 = 64 元最多亏')
  assert.equal(a.riskPct, 6.4, '占 1000 元本金的 6.4%')
  assert.equal(a.target1, 5.95)
  assert.equal(a.targets[1], 6.6)
  assert.equal(a.netAtTarget1, 10.68, '到目标 1 扣往返费用净赚 10.68 元')
  assert.equal(a.action, '买入 100 股（约 579.01 元）')
  assert.equal(a.id, 'buy:sz002027:2027-01-05:buy_now', '同一天同一信号 id 稳定（手机端按 id 去重）')
  assert.match(a.title, /^买入点：分众传媒 002027$/)
  assert.match(a.body, /回踩到位|已进买入区/)
  assert.match(a.body, /建议买 1 手 100 股（约 579\.01 元，含买入费 5\.01 元）/)
  assert.match(a.body, /止损 5\.1（最多亏约 64 元，占本金 6\.4%）/)
  assert.match(a.body, /目标 1 5\.95（扣费净赚约 10\.68 元） · 目标 2 6\.6/)
  assert.match(a.body, /依据：回踩到位/)
})

test('buyAlertFor：没到买点不提醒（等回踩/等突破的价格还没到）', () => {
  // 等回踩：买入区上沿 5.80，现价 5.90 > 5.80 → 还没回踩到
  const waitPull = buyAlertFor(row({ price: 5.9, plan: { stance: 'wait_pullback', buyZone: [5.6, 5.8], stopLoss: 5.1, targets: [6.3, 6.9] } }), { now: NOW })
  assert.equal(waitPull, null)
  // 回踩到了（现价 5.78 ≤ 5.80）→ 提醒
  const hitPull = buyAlertFor(row({ price: 5.78, plan: { stance: 'wait_pullback', buyZone: [5.6, 5.8], stopLoss: 5.1, targets: [6.3, 6.9] } }), { now: NOW })
  assert.ok(hitPull)
  assert.equal(hitPull.triggerPrice, 5.8, '按买入区上沿挂限价')
  assert.match(hitPull.body, /回踩到买入区上沿 5\.8/)

  // 等突破：触发价 6.0，现价 5.9 < 6.0 → 没到
  const waitBreak = buyAlertFor(row({ price: 5.9, plan: { stance: 'breakout_watch', triggerPrice: 6, stopLoss: 5.5, targets: [6.5, 7] } }), { now: NOW })
  assert.equal(waitBreak, null)
  // 站上 6.0 → 提醒
  const hitBreak = buyAlertFor(row({ price: 6.02, plan: { stance: 'breakout_watch', triggerPrice: 6, stopLoss: 5.5, targets: [6.5, 7] } }), { now: NOW })
  assert.ok(hitBreak)
  assert.equal(hitBreak.stance, 'breakout_watch')
  assert.match(hitBreak.body, /站上突破触发价 6/)
})

test('buyAlertFor：观望（avoid）/ 数据不足 不提醒', () => {
  assert.equal(buyAlertFor(row({ plan: { stance: 'avoid', targets: [6, 6.5] } }), { now: NOW }), null)
  assert.equal(buyAlertFor(row({ tech: false }), { now: NOW }), null)
  assert.equal(buyAlertFor(null, { now: NOW }), null)
})

test('buyAlertFor：费用门槛没过就不提醒去买（5.74 → 5.78 那种毛赚 4 元、手续费 10.31 元的）', () => {
  const bad = row({ price: 5.74, plan: { stance: 'buy_now', buyZone: [5.6, 5.8], stopLoss: 5.1, targets: [5.78, 6.6] } })
  assert.equal(buyAlertFor(bad, { capital: 1000, now: NOW }), null, '不够手续费门槛 → 不提醒')
  // 没有目标位：按 +8% 估，能过门槛 → 提醒（并写出目标 1 = 6.20）
  const none = row({ price: 5.74, plan: { stance: 'buy_now', buyZone: [5.6, 5.8], stopLoss: 5.1, targets: [] } })
  const a = buyAlertFor(none, { capital: 1000, now: NOW })
  assert.ok(a)
  assert.equal(a.target1, 6.2, '5.74 × 1.08 = 6.1992 → 6.2')
})

test('sellAlerts：止损 / 目标 1 过门槛 / 目标 2 —— 写清卖多少股、到账多少、预计盈亏', () => {
  const order = {
    id: 'o1',
    symbol: 'sz002027',
    name: '分众传媒',
    orderType: 'stop',
    status: 'filled',
    qty: 200,
    triggerPrice: 5.74,
    filledPrice: 5.74,
    stopLoss: 5.1,
    targets: [5.95, 6.6],
  }
  const holdings = [{ symbol: 'sz002027', name: '分众传媒', shares: 200, avgCost: 5.79 }]

  // 止损
  const stop = sellAlerts({ holdings, quotes: { sz002027: { price: 5.05 } }, orders: [order], now: NOW })
  assert.equal(stop.length, 1)
  assert.equal(stop[0].kind, 'sell-stop')
  assert.equal(stop[0].shares, 200)
  assert.equal(stop[0].all, true, '止损清仓')
  assert.match(stop[0].title, /^止损：分众传媒$/)
  assert.match(stop[0].body, /清仓 200 股 @ 5\.05/)
  assert.ok(stop[0].pnl < 0, '止损是亏的，如实写出')
  assert.equal(stop[0].id, 'sell:sz002027:2027-01-05:stop')

  // 目标 1 → 减半（200 股 → 100 股）
  const t1 = sellAlerts({ holdings, quotes: { sz002027: { price: 5.96 } }, orders: [order], now: NOW })
  assert.equal(t1.length, 1)
  assert.equal(t1[0].kind, 'sell-target1')
  assert.equal(t1[0].shares, 100)
  assert.equal(t1[0].all, false)
  assert.match(t1[0].action, /卖出 100 股/)
  assert.ok(t1[0].pnl > 0)

  // 目标 2 → 清仓
  const t2 = sellAlerts({ holdings, quotes: { sz002027: { price: 6.62 } }, orders: [order], now: NOW })
  assert.equal(t2.length, 1)
  assert.equal(t2[0].kind, 'sell-target2')
  assert.equal(t2[0].all, true)
  assert.match(t2[0].title, /^目标 2 清仓：分众传媒$/)
})

test('collectAlerts：买不起 1 手的不提醒（本金 2000 元买不起 15 万的茅台、9 千的美的；本金 2 万就能提醒美的）', () => {
  const rows = [
    row({ symbol: 'sh600519', code: '600519', name: '贵州茅台', price: 1500, score: 90, plan: { stance: 'buy_now', buyZone: [1480, 1510], stopLoss: 1400, targets: [1650, 1780] } }),
    row({ symbol: 'sz000333', code: '000333', name: '美的集团', price: 94.12, score: 77, plan: { stance: 'buy_now', buyZone: [91.9, 95.2], stopLoss: 88.98, targets: [96.2, 99] } }),
  ]
  assert.equal(collectAlerts({ rows, capital: 2000, now: NOW }).length, 0, '本金 2000 元：两只都买不起 1 手 → 不提醒')
  const big = collectAlerts({ rows, capital: 20000, now: NOW })
  assert.equal(big.length, 1, '本金 2 万：只提醒买得起的美的（茅台 1 手 15 万买不起）')
  assert.equal(big[0].symbol, 'sz000333')
  assert.equal(big[0].affordable, true)
  assert.equal(buyAlertFor(rows[0], { capital: 20000, now: NOW }).affordable, false)
  // 没有本金信息（capital 0 / PG 没连上）→ 不做买不起判定，照常提醒
  assert.equal(collectAlerts({ rows, capital: 0, now: NOW }).length, 2)
})

test('collectAlerts：卖出在前（更急）→ 买入按评分从高到低；同 id 去重', () => {
  const rows = [
    row({ symbol: 'sh600519', code: '600519', name: '贵州茅台', price: 1500, score: 70, plan: { stance: 'buy_now', buyZone: [1480, 1510], stopLoss: 1400, targets: [1600, 1700] } }),
    row({ symbol: 'sz002027', code: '002027', name: '分众传媒', price: 5.74, score: 90 }),
    row({ symbol: 'sz002027', code: '002027', name: '分众传媒', price: 5.74, score: 90 }), // 重复
  ]
  const order = { id: 'o1', symbol: 'sh600000', name: '浦发银行', orderType: 'market', status: 'filled', qty: 100, triggerPrice: 9.4, filledPrice: 9.4, stopLoss: 9.0, targets: [10.2, 11] }
  const holdings = [{ symbol: 'sh600000', name: '浦发银行', shares: 100, avgCost: 9.45 }]
  const items = collectAlerts({ rows, holdings, orders: [order], quotes: { sh600000: { price: 8.95 } }, capital: 500000, now: NOW })
  assert.equal(items.length, 3, '1 条卖出 + 2 条买入（重复的去掉）')
  assert.equal(items[0].type, 'sell', '卖出排最前')
  assert.equal(items[1].score, 90, '买入按评分降序')
  assert.equal(items[2].score, 70)
  assert.equal(new Set(items.map((i) => i.id)).size, items.length, 'id 不重复')
})

// ---------- API：GET /api/alerts ----------

function makeLoaders(quotesForLive) {
  const bars = []
  const base = Date.UTC(2026, 9, 1)
  for (let i = 0; i < 70; i++) {
    const close = 5.4 + i * 0.006 + Math.sin(i / 3) * 0.04
    const open = i ? bars[i - 1].close : close
    bars.push({ date: new Date(base + i * 86400000).toISOString().slice(0, 10), open, close, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, volume: 1e6, amount: close * 1e6, turnover: 1 })
  }
  return {
    universe: async () => [
      { code: '002027', symbol: 'sz002027', name: '分众传媒', price: 5.74, changePct: 1.2, amount: 9e8, turnover: 2.1, pe: 18, peTTM: 18.2, pb: 2.4, marketCap: 8.5e10, floatCap: 8e10, chg60: 6, listDate: 20070901, industry: '广告营销' },
    ],
    fundamentals: async () => ({ reportDate: '2026-09-30', map: { '002027': { roe: 18.5, grossMargin: 60, revenueGrowth: 8, profitGrowth: 9, ocfPerShare: 0.5, eps: 0.32, bps: 2.1, netProfit: 4.5e9, revenue: 1.2e10, industry: '广告营销', reportDate: '2026-09-30' } } }),
    dividends: async () => ({ year: 2025, map: { '002027': { divPerShare10: 2.3 } } }),
    indices: async () => [],
    quote: async (sym) => ({ symbol: sym, code: sym.slice(2), name: '分众传媒', price: 5.74, changePct: 1.2, listDate: 20070901 }),
    kline: async (sym, limit) => ({ symbol: sym, name: '分众传媒', bars: bars.slice(-limit) }),
    suggest: async () => [],
    announcements: async () => [],
    liveQuotes: async (syms) => quotesForLive || {},
  }
}

test('GET /api/alerts：用账本里的策略 + 持仓算出提醒（含字段齐全的 items / counts / holdings / session）', async () => {
  const store = {
    async load() {
      return {
        rev: 3,
        doc: {
          strategy: { version: 1, name: 'v1', weights: { quality: 30, growth: 20, value: 20, dividend: 15, trend: 15 }, thresholds: { minRoe: 12, maxPe: 35, maxPb: 8, minDivYield: 1, minMarketCap: 100, minListYears: 5 }, calibration: { biasPct: 0, rangeScale: 1 }, note: '', updatedAt: 0 },
          paperSim: { capitalTotal: 10000, maxPositions: 10, cashReservePct: 5, maxWeightPct: 20, autoTrade: true, autoDate: '', autoRounds: 0, autoCash: 0 },
          paperTrades: [
            { id: 't1', symbol: 'sh600000', name: '浦发银行', side: 'buy', price: 9.4, qty: 100, fee: 5.01, date: '2027-01-05', seq: 1, createdAt: NOW },
          ],
          paperOrders: [
            { id: 'o1', symbol: 'sh600000', name: '浦发银行', orderType: 'market', status: 'filled', qty: 100, triggerPrice: 9.4, filledPrice: 9.4, budget: 945.01, stopLoss: 9.0, targets: [10.2, 11], createdAt: NOW, tradeId: 't1' },
          ],
        },
      }
    },
  }
  const api = createStockApi({ diskCache: false, stateStore: store, loaders: makeLoaders({ sh600000: { symbol: 'sh600000', name: '浦发银行', price: 8.95, changePct: -1.2 } }) })
  const r = await callApi(api, '/api/alerts?limit=60')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(r.json.at > 0)
  assert.equal(typeof r.json.marketOpen, 'boolean')
  assert.equal(typeof r.json.session, 'string')
  assert.equal(typeof r.json.canOrder, 'boolean')
  assert.equal(r.json.capital, 10000)
  assert.equal(r.json.holdings.length, 1)
  assert.equal(r.json.holdings[0].symbol, 'sh600000')
  assert.equal(r.json.holdings[0].shares, 100)
  assert.equal(r.json.holdings[0].price, 8.95)
  // 持仓 8.95 ≤ 止损 9.0 → 一条止损提醒
  const hasStop = r.json.items.some((i) => i.type === 'sell' && i.kind === 'sell-stop' && i.symbol === 'sh600000')
  assert.ok(hasStop, '持仓跌破止损 → 有止损提醒')
  assert.equal(r.json.counts.total, r.json.items.length)
  assert.equal(r.json.counts.buy + r.json.counts.sell, r.json.items.length)
  // 每条 item 都能直接读出来当通知用
  for (const it of r.json.items) {
    assert.ok(it.id && it.type && it.title && it.body && it.action && it.symbol)
    assert.ok(it.at > 0)
  }
})

test('GET /api/alerts：PG 连不上也照常回（只是没有持仓/资金那部分，不报错）', async () => {
  const api = createStockApi({ diskCache: false, stateStore: null, loaders: makeLoaders({}) })
  const r = await callApi(api, '/api/alerts')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.capital, 0)
  assert.deepEqual(r.json.holdings, [])
  assert.ok(Array.isArray(r.json.items))
})

test('GET /apk/stock-watch.apk：构建过就直发 APK（不回落 index.html），没构建就 404 JSON', async () => {
  const api = createStockApi({ diskCache: false, stateStore: null, loaders: makeLoaders({}) })
  const apk = path.join(projectRoot, 'apk', 'stock-watch.apk')
  const r = await new Promise((resolve) => {
    const chunks = []
    const req = { url: '/apk/stock-watch.apk', method: 'GET', headers: {} }
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v
      },
      write(c) {
        chunks.push(Buffer.from(c))
        return true
      },
      end(c) {
        if (c) chunks.push(Buffer.from(c))
        resolve({ status: this.statusCode, headers: this.headers, body: Buffer.concat(chunks) })
      },
      on() {
        return this
      },
      once() {
        return this
      },
      emit() {
        return true
      },
      removeListener() {
        return this
      },
    }
    let nexted = false
    api(req, res, () => {
      nexted = true
    })
    setTimeout(() => {
      if (nexted) resolve({ next: true })
    }, 800)
  })
  assert.equal(r.next, undefined, '不交给下一个中间件（不能回落 index.html）')
  if (fs.existsSync(apk)) {
    assert.equal(r.status, 200)
    assert.equal(r.headers['content-type'], 'application/vnd.android.package-archive')
    assert.ok(r.body.length > 5000, 'APK 内容非空')
    assert.equal(r.body.slice(0, 2).toString(), 'PK', '是个 zip/APK')
  } else {
    assert.equal(r.status, 404)
    assert.match(r.body.toString('utf8'), /APK 还没构建/)
  }
})
