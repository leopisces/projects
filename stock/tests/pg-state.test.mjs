import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createStockApi } from '../server/api.mjs'
import { createPgStateStore, loadEnvFile, parseEnvFile, pgConfig } from '../server/pg.mjs'

// 真实 PostgreSQL 落库测试：连的是 stock/.env 里配的本机 PG（127.0.0.1:5434 / 库 stock）。
// 每个用例用独立 state_id（selftest-…）隔离，跑完 DELETE 清掉，不碰真账（id = 'default'）。
// 本机 PG 没起 / 没配口令 → 用例 skip，npm test 不依赖 PG。

loadEnvFile()

const stateId = `selftest-${process.pid}-${Date.now().toString(36)}`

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

async function cleanup(store) {
  try {
    await store.pool.query('DELETE FROM stock_state WHERE id = $1', [stateId])
    await store.pool.query('DELETE FROM stock_state_history WHERE state_id = $1', [stateId])
  } catch {
    /* 清理失败不影响结论 */
  }
  await store.close()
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

const ledger = {
  strategy: { name: '测试策略' },
  predictions: [
    { id: 'p1', symbol: '600519', name: '贵州茅台', date: '2026-12-30', entryPrice: 1500, horizonDays: 20, strategyVersion: 1 },
    { id: 'p1', symbol: '600519', date: '2026-12-30', entryPrice: 1500 },
  ],
  watchlist: ['600519', '000001'],
  paperSim: { capitalTotal: 500000 },
  junk: '不该进库',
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

test('PostgreSQL 账本：PUT /api/state 真实落库 → GET 读回 → 版本递增 + 上一版留档', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过真实落库用例：${store.error.message}`)
    return
  }
  try {
    const api = createStockApi({ stateStore: store, diskCache: false })

    const empty = await callApi(api, '/api/state')
    assert.equal(empty.json.available, true)
    assert.equal(empty.json.state, null)
    assert.equal(empty.json.rev, 0)

    const saved = await callApi(api, '/api/state', 'PUT', { state: ledger })
    assert.equal(saved.status, 200)
    assert.equal(saved.json.ok, true)
    assert.equal(saved.json.rev, 1)

    // 直接查表确认真的进库了（jsonb 已是归一化后的账本）
    const row = (await store.pool.query('SELECT id, rev, doc, updated_at FROM stock_state WHERE id = $1', [stateId])).rows[0]
    assert.ok(row, 'stock_state 里应有这一行')
    assert.equal(Number(row.rev), 1)
    assert.deepEqual(row.doc.watchlist, ['sh600519', 'sz000001'])
    assert.equal(row.doc.predictions.length, 1)
    assert.equal(row.doc.junk, undefined)
    assert.equal(row.doc.paperSim.capitalTotal, 500000)

    // 读回
    const got = await callApi(api, '/api/state')
    assert.equal(got.json.available, true)
    assert.equal(got.json.rev, 1)
    assert.deepEqual(got.json.state.watchlist, ['sh600519', 'sz000001'])

    // 第二次保存 → rev 2，上一版进 stock_state_history（写坏了能回滚）
    const second = await callApi(api, '/api/state', 'PUT', {
      state: { ...ledger, predictions: [{ id: 'p2', symbol: '000001', date: '2026-12-31', entryPrice: 11.5 }] },
    })
    assert.equal(second.status, 200)
    assert.equal(second.json.rev, 2)
    const hist = (await store.pool.query('SELECT rev, doc FROM stock_state_history WHERE state_id = $1 ORDER BY rev ASC', [stateId])).rows
    assert.equal(hist.length, 1)
    assert.equal(Number(hist[0].rev), 1)
    assert.equal(hist[0].doc.predictions[0].id, 'p1')

    const after = await callApi(api, '/api/state')
    assert.equal(after.json.rev, 2)
    assert.equal(after.json.state.predictions[0].id, 'p2')
    assert.equal(after.json.state.predictions[0].symbol, 'sz000001')
  } finally {
    await cleanup(store)
  }
})

test('PostgreSQL 建表幂等：重复 init 不报错，表结构（stock_state / stock_state_history）在', async (t) => {
  const store = await connect()
  if (store.error) {
    t.skip(`本机 PostgreSQL 连不上，跳过：${store.error.message}`)
    return
  }
  try {
    await store.init()
    await store.init()
    const { rows } = await store.pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('stock_state','stock_state_history') ORDER BY table_name"
    )
    assert.deepEqual(rows.map((r) => r.table_name), ['stock_state', 'stock_state_history'])
  } finally {
    await cleanup(store)
  }
})
