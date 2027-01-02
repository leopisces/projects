import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createStockApi } from '../server/api.mjs'
import { createPgStateStore, loadEnvFile, parseEnvFile, pgConfig, SCHEMA_SQL } from '../server/pg.mjs'
import { normalizeState } from '../src/lib/persist.js'

// 真实 PostgreSQL 落库测试：连的是 stock/.env 里配的本机 PG（127.0.0.1:5434 / 库 stock）。
// 每个用例用独立 state_id（selftest-…）隔离，跑完 DELETE 清掉，不碰真账（id = 'default'）。
// 本机 PG 没起 / 没配口令 → 用例 skip，npm test 不依赖 PG。

loadEnvFile()

const stateId = `selftest-${process.pid}-${Date.now().toString(36)}`

const TABLES = [
  'stock_auto_evolve',
  'stock_evolve_runs',
  'stock_ledger_history',
  'stock_ledger_meta',
  'stock_paper_capital_log',
  'stock_paper_orders',
  'stock_paper_sim',
  'stock_paper_snapshots',
  'stock_paper_trades',
  'stock_predictions',
  'stock_strategy',
  'stock_strategy_current',
  'stock_watchlist',
]

async function connect() {
  const store = createPgStateStore({ stateId, config: { ...pgConfig(), connectionTimeoutMillis: 3000 } })
  try {
    await store.init()
    return store
  } catch (e) {
    await store.close().catch(() => {})
    return { error: e }
  }
}

async function cleanup(store, { close = true } = {}) {
  // 所有读写都按 state_id 隔离（每张表都有 state_id / 或以 id = state_id 为键）—— 绝不能整表 DELETE：
  // 2027-01-03 踩过：旧版清理时整表 DELETE，把已迁进库的真账（state_id = 'default'）清空了。
  for (const t of TABLES) {
    try {
      if (['stock_ledger_meta', 'stock_strategy_current', 'stock_paper_sim', 'stock_auto_evolve'].includes(t)) {
        await store.pool.query(`DELETE FROM ${t} WHERE id = $1`, [stateId])
      } else {
        await store.pool.query(`DELETE FROM ${t} WHERE state_id = $1`, [stateId])
      }
    } catch {
      /* 表可能不存在 / 清理失败不影响结论 */
    }
  }
  if (close) await store.close()
}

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

/** 一份「什么类型的数据都有」的账本：每个实体至少一行（含重嵌套 / null 字段），用来测往返 */
function richLedger() {
  return {
    strategy: { name: '验证策略', weights: { quality: 35, growth: 20, value: 20, dividend: 15, trend: 10 }, thresholds: { minRoe: 14 } },
    strategyHistory: [
      { version: 1, name: '默认', note: 'v1', at: 1700000000000 },
      { version: 2, name: '验证策略', note: '提高 ROE 门槛', at: 1700000100000, weights: { quality: 35 }, thresholds: { minRoe: 14 } },
    ],
    predictions: [
      {
        id: 'p1',
        symbol: '600519',
        name: '贵州茅台',
        industry: '白酒',
        date: '2026-12-30',
        entryPrice: 1500,
        horizonDays: 20,
        targetPrice: 1650,
        stopPrice: 1400,
        score: 81.2,
        strategyVersion: 2,
        action: 'buy',
        bias: 'bull',
        signals: ['站上 MA20', 'MACD 金叉'],
        tags: { strengths: [{ key: 'roe15', label: 'ROE 26.7%' }], risks: [{ key: 'heat50', label: '60日涨幅偏高' }] },
        forecast: { horizonDays: 20, direction: 'up', expectedReturnPct: 5, volPct: 4, upProb: 62.5, confidence: 'mid', price: 1500, expectedPrice: 1575 },
        buyValue: { verdict: 'worth', evPct: 3.2, rewardRisk: 1.8, upsidePct: 10, downsidePct: 6, targetPrice: 1650, stopPrice: 1400, reason: '期望值为正' },
        note: '回调到位',
        reviewNote: '',
      },
      { id: 'p2', symbol: '000001', name: '平安银行', date: '2026-12-31', entryPrice: 11.5, horizonDays: 20, action: 'watch' },
    ],
    watchlist: ['600519', '000001'],
    paperTrades: [
      { id: 't1', symbol: '600519', name: '贵州茅台', side: 'buy', price: 1500, qty: 100, fee: 5, date: '2026-12-30', seq: 1, createdAt: 1700000200000, note: '首笔' },
      { id: 't2', symbol: '600519', name: '贵州茅台', side: 'sell', price: 1600, qty: 100, fee: 6, date: '2026-12-31', seq: 2, createdAt: 1700000300000 },
    ],
    paperOrders: [
      {
        id: 'o1',
        symbol: 'sz000001',
        name: '平安银行',
        industry: '银行',
        orderType: 'limit',
        status: 'filled',
        qty: 200,
        triggerPrice: 11.5,
        budget: 2300.5,
        weightPct: 12.5,
        stance: 'wait_pullback',
        stanceLabel: '等回踩',
        score: 70.5,
        strategyVersion: 2,
        stopLoss: 10.8,
        targets: [12.6, 13.8],
        buyZone: [11.2, 11.6],
        reason: '回踩买入区上沿',
        createdAt: 1700000400000,
        filledAt: 1700000500000,
        filledPrice: 11.48,
        tradeId: 't3',
        target1Done: true,
        backup: false,
      },
      { id: 'o2', symbol: 'sh600236', name: '桂冠电力', orderType: 'stop', status: 'cancelled', qty: 0, budget: 0, reason: '资金不足' },
    ],
    paperSnapshots: [
      { date: '2026-12-30', at: 1700000600000, budgetTotal: 1000000, totalAssets: 1000500, cash: 980000, marketValue: 20500, totalPnl: 500, returnPct: 0.05 },
      { date: '2026-12-31', at: 1700000700000, budgetTotal: 1000000, totalAssets: 1010000, cash: 980000, marketValue: 30000, totalPnl: 10000, returnPct: 1 },
    ],
    paperCapitalLog: [{ id: 'cap1', date: '2026-12-31', amount: 50000, note: '追加资金', at: 1700000800000 }],
    paperSim: { capitalTotal: 1050000, maxPositions: 8, cashReservePct: 5, maxWeightPct: 20, autoTrade: false, autoDate: '2026-12-31', autoRounds: 2, autoCash: 12345.67 },
    autoEvolve: {
      enabled: true,
      lastRunDate: '2026-12-31',
      log: [
        {
          version: 2,
          at: 1700000900000,
          source: 'auto',
          note: '胜率偏低 → 提高 ROE 门槛',
          changes: [{ field: 'minRoe', label: 'ROE 下限', from: '12', to: '14', reason: '胜率 < 45%' }],
        },
      ],
    },
    junk: '不该进库',
  }
}

test('parseEnvFile：KEY=VALUE / 注释 / 引号 / 空行', () => {
  const kv = parseEnvFile(['# 注释', '', 'A=1', 'B="x y"', "C='z'", 'D=a=b'].join('\n'))
  assert.deepEqual(kv, { A: '1', B: 'x y', C: 'z', D: 'a=b' })
})

test('pgConfig：默认本机 PG（127.0.0.1:5434 / stock 库），环境变量优先', () => {
  const d = pgConfig({})
  assert.equal(d.host, '127.0.0.1')
  assert.equal(d.port, 5434)
  assert.equal(d.user, 'fortoo-ee')
  assert.equal(d.database, 'stock')
  const c = pgConfig({ STOCK_PGHOST: 'h', STOCK_PGPORT: '6000', STOCK_PGUSER: 'u', STOCK_PGPASSWORD: 'p', STOCK_PGDATABASE: 'db' })
  assert.deepEqual([c.host, c.port, c.user, c.password, c.database], ['h', 6000, 'u', 'p', 'db'])
  assert.equal(pgConfig({ STOCK_PG_URL: 'postgres://a:b@h:1/d' }).connectionString, 'postgres://a:b@h:1/d')
})

test('SCHEMA_SQL：按业务实体分表（13 张），不再是「整本账一坨 JSON」', () => {
  for (const t of TABLES) assert.match(SCHEMA_SQL, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`))
  assert.equal((SCHEMA_SQL.match(/CREATE TABLE IF NOT EXISTS/g) || []).length, TABLES.length)
  // 关键业务字段有真列（不是全塞 jsonb）
  for (const col of ['entry_price', 'horizon_days', 'strategy_version']) assert.match(SCHEMA_SQL, new RegExp(`\\b${col}\\b`))
  for (const col of ['order_type', 'trigger_price', 'filled_price']) assert.match(SCHEMA_SQL, new RegExp(`\\b${col}\\b`))
  for (const col of ['capital_total', 'max_positions', 'auto_trade']) assert.match(SCHEMA_SQL, new RegExp(`\\b${col}\\b`))
  for (const col of ['total_assets', 'market_value', 'return_pct']) assert.match(SCHEMA_SQL, new RegExp(`\\b${col}\\b`))
})

test('PostgreSQL 账本：整本账拆进各表 → 拼回来和原账本完全一致（deepEqual）', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过真实落库用例：${store.error.message}`)
    return
  }
  try {
    const api = createStockApi({ stateStore: store, diskCache: false })
    const doc = normalizeState(richLedger())

    const empty = await callApi(api, '/api/state')
    assert.equal(empty.json.available, true)
    assert.equal(empty.json.state, null)
    assert.equal(empty.json.rev, 0)

    const saved = await callApi(api, '/api/state', 'PUT', { state: richLedger() })
    assert.equal(saved.status, 200)
    assert.equal(saved.json.ok, true)
    assert.equal(saved.json.rev, 1)
    assert.deepEqual(saved.json.counts, {
      predictions: 2,
      watchlist: 2,
      paperTrades: 2,
      paperOrders: 2,
      paperSnapshots: 2,
      strategyVersion: doc.strategy.version,
    })

    // 每张表都真的有行（按业务实体分散存好了）
    const q = (sql, params) => store.pool.query(sql, params).then((r) => r.rows)
    const counts = {}
    for (const t of ['stock_strategy', 'stock_strategy_current', 'stock_predictions', 'stock_watchlist', 'stock_paper_sim', 'stock_paper_trades', 'stock_paper_orders', 'stock_paper_snapshots', 'stock_paper_capital_log', 'stock_auto_evolve', 'stock_evolve_runs']) {
      const keyed = ['stock_strategy_current', 'stock_paper_sim', 'stock_auto_evolve'].includes(t) ? 'id' : 'state_id'
      counts[t] = Number((await q(`SELECT count(*)::int AS n FROM ${t} WHERE ${keyed} = $1`, [stateId]))[0].n)
    }
    assert.deepEqual(counts, {
      stock_strategy: 2,
      stock_strategy_current: 1,
      stock_predictions: 2,
      stock_watchlist: 2,
      stock_paper_sim: 1,
      stock_paper_trades: 2,
      stock_paper_orders: 2,
      stock_paper_snapshots: 2,
      stock_paper_capital_log: 1,
      stock_auto_evolve: 1,
      stock_evolve_runs: 1,
    })
    // 关键列可以直接 SELECT 出来查（不是只能看 jsonb）
    const pred = (await q("SELECT symbol, date, action, entry_price, horizon_days, target_price, score, strategy_version, buy_value->>'verdict' AS verdict FROM stock_predictions WHERE state_id = $1 AND id = 'p1'", [stateId]))[0]
    assert.equal(pred.symbol, 'sh600519')
    assert.equal(pred.date, '2026-12-30')
    assert.equal(pred.action, 'buy')
    assert.equal(Number(pred.entry_price), 1500)
    assert.equal(Number(pred.horizon_days), 20)
    assert.equal(Number(pred.target_price), 1650)
    assert.equal(Number(pred.score), 81.2)
    assert.equal(Number(pred.strategy_version), 2)
    assert.equal(pred.verdict, 'worth')
    const cur = (await q("SELECT version, name, weights->>'quality' AS q FROM stock_strategy_current WHERE id = $1", [stateId]))[0]
    assert.equal(Number(cur.version), doc.strategy.version) // 当前策略自己一行（丰例里它和 version=2 的历史行内容不一样，分开存才无损）
    assert.equal(cur.name, '验证策略')
    assert.equal(Number(cur.q), 35)
    // 当前策略与版本历史分开存：历史 2 个版本、当前 1 行
    assert.equal(Number((await q('SELECT count(*)::int AS n FROM stock_strategy WHERE state_id = $1', [stateId]))[0].n), 2)
    const left = (await q('SELECT capital_total, max_positions, auto_trade, auto_cash FROM stock_paper_sim WHERE id = $1', [stateId]))[0]
    assert.equal(Number(left.capital_total), 1050000)
    assert.equal(Number(left.max_positions), 8)
    assert.equal(left.auto_trade, false)
    assert.equal(Number(left.auto_cash), 12345.67)

    // 读回：和 normalizeState 出来的整本账一模一样
    const got = await callApi(api, '/api/state')
    assert.equal(got.json.available, true)
    assert.equal(got.json.rev, 1)
    assert.deepEqual(got.json.state, doc)
    assert.equal(got.json.state.junk, undefined)
  } finally {
    await cleanup(store)
  }
})

test('PostgreSQL 账本：连存两次 → rev 递增，上一版整本账进 stock_ledger_history（可回滚）', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过：${store.error.message}`)
    return
  }
  try {
    const api = createStockApi({ stateStore: store, diskCache: false })
    await callApi(api, '/api/state', 'PUT', { state: richLedger() })
    const second = await callApi(api, '/api/state', 'PUT', {
      state: { ...richLedger(), predictions: [{ id: 'p9', symbol: '000001', date: '2026-12-31', entryPrice: 11.5 }] },
    })
    assert.equal(second.status, 200)
    assert.equal(second.json.rev, 2)

    const hist = (await store.pool.query('SELECT rev, doc FROM stock_ledger_history WHERE state_id = $1 ORDER BY rev ASC', [stateId])).rows
    assert.equal(hist.length, 1)
    assert.equal(Number(hist[0].rev), 1)
    assert.equal(hist[0].doc.predictions.length, 2) // 上一版留档（2 条预测）
    // 表里的数据已经换成新账本（不是追加，是整本替换）
    const preds = (await store.pool.query('SELECT id FROM stock_predictions WHERE state_id = $1 ORDER BY ord', [stateId])).rows
    assert.deepEqual(preds.map((r) => r.id), ['p9'])
    const meta = (await store.pool.query('SELECT rev FROM stock_ledger_meta WHERE id = $1', [stateId])).rows[0]
    assert.equal(Number(meta.rev), 2)
  } finally {
    await cleanup(store)
  }
})

test('库里就是这 13 张业务表（旧的 stock_state / stock_state_history 已退役）', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过：${store.error.message}`)
    return
  }
  try {
    const rows = (await store.pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name")).rows
    const names = rows.map((r) => r.table_name)
    for (const tn of TABLES) assert.ok(names.includes(tn), `缺少表 ${tn}`)
    assert.equal(names.includes('stock_state'), false, '旧的 stock_state 表应该已经退役（按实体分表了）')
    assert.equal(names.includes('stock_state_history'), false)
    for (const tn of TABLES) {
      const cols = (await store.pool.query('SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2', ['public', tn])).rows.map((r) => r.column_name)
      assert.ok(cols.length >= 2, `${tn} 至少要有两列`)
    }
  } finally {
    await cleanup(store)
  }
})

test('测试隔离：selftest state 的读写 + 清理都不碰 default 真账（每张表按 state_id 过滤）', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过：${store.error.message}`)
    return
  }
  const counts = async () => {
    const out = {}
    for (const tn of ['stock_strategy', 'stock_predictions', 'stock_watchlist', 'stock_paper_trades', 'stock_paper_orders', 'stock_paper_snapshots', 'stock_paper_capital_log', 'stock_evolve_runs']) {
      out[tn] = Number((await store.pool.query(`SELECT count(*)::int AS n FROM ${tn} WHERE state_id = 'default'`)).rows[0].n)
    }
    for (const tn of ['stock_ledger_meta', 'stock_strategy_current', 'stock_paper_sim', 'stock_auto_evolve']) {
      out[tn] = Number((await store.pool.query(`SELECT count(*)::int AS n FROM ${tn} WHERE id = 'default'`)).rows[0].n)
    }
    return out
  }
  try {
    const before = await counts()
    // selftest state 存一份「id 和真账可能重名」的账本（p1 等），再清理
    const api = createStockApi({ stateStore: store, diskCache: false })
    const saved = await callApi(api, '/api/state', 'PUT', { state: richLedger() })
    assert.equal(saved.status, 200)
    assert.equal(saved.json.rev, 1, 'selftest state 自己的 rev 从 1 开始，不受 default 的 rev 影响')
    await cleanup(store, { close: false })
    const after = await counts()
    assert.deepEqual(after, before, 'default 真账的行数一行都不能变')
  } finally {
    try {
      await cleanup(store)
    } catch {
      /* ignore */
    }
  }
})
