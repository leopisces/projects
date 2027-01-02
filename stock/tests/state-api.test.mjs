import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createStockApi, readJsonBody } from '../server/api.mjs'

// 账本接口（/api/state）测试：全部离线（store 注入内存假仓库）。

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

/** 内存假仓库（和 server/pg.mjs 的 createPgStateStore 同接口：load / save / init） */
function makeMemStore() {
  let cur = null
  const history = []
  return {
    history,
    failOnSave: false,
    failOnLoad: false,
    async init() {
      return true
    },
    async load() {
      if (this.failOnLoad) throw new Error('connection refused')
      return cur ? { ...cur } : null
    },
    async save(doc) {
      if (this.failOnSave) throw new Error('磁盘写满')
      const rev = cur ? cur.rev + 1 : 1
      if (cur) history.push({ rev: cur.rev, doc: cur.doc })
      cur = { rev, doc, updatedAt: Date.now() }
      return { rev, updatedAt: cur.updatedAt }
    },
  }
}

const sampleLedger = {
  strategy: { name: '测试策略' },
  predictions: [
    { id: 'p1', symbol: '600519', name: '贵州茅台', date: '2026-12-30', entryPrice: 1500, horizonDays: 20, strategyVersion: 1 },
    { id: 'p1', symbol: '600519', date: '2026-12-30', entryPrice: 1500 }, // 重复 id → 归一化去重
  ],
  watchlist: ['600519', '000001', '600519'],
  paperSim: { capitalTotal: 500000 },
  junk: '不该进库',
}

test('/api/state：PG 禁用（stateStore: null）→ available:false，账本留在本地，不报错', async () => {
  const api = createStockApi({ diskCache: false, stateStore: null })
  const r = await callApi(api, '/api/state')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.available, false)
  assert.equal(r.json.state, null)
  assert.equal(r.json.rev, 0)
  assert.ok(r.json.error)

  const w = await callApi(api, '/api/state', 'PUT', { state: sampleLedger })
  assert.equal(w.status, 503)
  assert.equal(w.json.ok, false)
})

test('/api/state：空库 GET → available:true + state:null；PUT 后才拿得到', async () => {
  const store = makeMemStore()
  const api = createStockApi({ diskCache: false, stateStore: store })
  const empty = await callApi(api, '/api/state')
  assert.equal(empty.status, 200)
  assert.equal(empty.json.available, true)
  assert.equal(empty.json.state, null)
  assert.equal(empty.json.rev, 0)

  const saved = await callApi(api, '/api/state', 'PUT', { state: sampleLedger })
  assert.equal(saved.status, 200)
  assert.equal(saved.json.ok, true)
  assert.equal(saved.json.rev, 1)
  assert.ok(saved.json.updatedAt > 0)
  assert.deepEqual(saved.json.counts, {
    predictions: 1,
    watchlist: 2,
    paperTrades: 0,
    paperOrders: 0,
    paperSnapshots: 0,
    strategyVersion: 1,
  })

  const got = await callApi(api, '/api/state')
  assert.equal(got.json.available, true)
  assert.equal(got.json.rev, 1)
  // 服务端用 normalizeState 归一：代码归一成 sh/sz、重复去重、乱七八糟的字段不进库
  assert.deepEqual(got.json.state.watchlist, ['sh600519', 'sz000001'])
  assert.equal(got.json.state.predictions.length, 1)
  assert.equal(got.json.state.predictions[0].symbol, 'sh600519')
  assert.equal(got.json.state.paperSim.capitalTotal, 500000)
  assert.equal(got.json.state.junk, undefined)
  // 也是合法账本：再塞回 normalizeState 不会掉字段
  assert.deepEqual(Object.keys(got.json.state).sort(), [
    'autoEvolve',
    'paperCapitalLog',
    'paperOrders',
    'paperSim',
    'paperSnapshots',
    'paperTrades',
    'predictions',
    'strategy',
    'strategyHistory',
    'version',
    'watchlist',
  ])
})

test('/api/state：连存两次 → 版本递增，上一版留档（可回滚）', async () => {
  const store = makeMemStore()
  const api = createStockApi({ diskCache: false, stateStore: store })
  await callApi(api, '/api/state', 'PUT', { state: sampleLedger })
  const second = await callApi(api, '/api/state', 'PUT', {
    state: { ...sampleLedger, predictions: [{ id: 'p2', symbol: '000001', date: '2026-12-31', entryPrice: 11.5 }] },
  })
  assert.equal(second.status, 200)
  assert.equal(second.json.rev, 2)
  assert.equal(store.history.length, 1)
  assert.equal(store.history[0].rev, 1)
  assert.equal(store.history[0].doc.predictions[0].id, 'p1')

  const got = await callApi(api, '/api/state')
  assert.equal(got.json.rev, 2)
  assert.equal(got.json.state.predictions[0].id, 'p2')
})

test('/api/state：请求体校验（坏 JSON / 没账本字段 / 太大）→ 400 / 413，不写库', async () => {
  const store = makeMemStore()
  const api = createStockApi({ diskCache: false, stateStore: store })

  const bad = await callApi(api, '/api/state', 'PUT', '{not json')
  assert.equal(bad.status, 400)
  assert.match(bad.json.error, /JSON/)

  const empty = await callApi(api, '/api/state', 'PUT', {})
  assert.equal(empty.status, 400)
  assert.match(empty.json.error, /账本字段/)

  const junk = await callApi(api, '/api/state', 'PUT', { hello: 'world' })
  assert.equal(junk.status, 400)

  const huge = await callApi(api, '/api/state', 'PUT', { state: { ...sampleLedger, note: 'x'.repeat(3 * 1024 * 1024) } })
  assert.equal(huge.status, 413)
  assert.match(huge.json.error, /太大/)

  const got = await callApi(api, '/api/state')
  assert.equal(got.json.state, null) // 一次都没写进去
})

test('/api/state：方法限制 —— 只允许 GET / PUT / POST，DELETE 仍 405；其它接口 POST 仍 405', async () => {
  const store = makeMemStore()
  const api = createStockApi({ diskCache: false, stateStore: store })
  const del = await callApi(api, '/api/state', 'DELETE')
  assert.equal(del.status, 405)
  const post = await callApi(api, '/api/market', 'POST', {})
  assert.equal(post.status, 405)
  // POST 也能存（和 PUT 等价）
  const ok = await callApi(api, '/api/state', 'POST', { state: sampleLedger })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.rev, 1)
})

test('/api/state：PG 写失败 → 503 + 中文原因；读失败 → available:false 降级本地', async () => {
  const store = makeMemStore()
  const api = createStockApi({ diskCache: false, stateStore: store })
  store.failOnSave = true
  const bad = await callApi(api, '/api/state', 'PUT', { state: sampleLedger })
  assert.equal(bad.status, 503)
  assert.equal(bad.json.ok, false)
  assert.match(bad.json.error, /PostgreSQL/)

  store.failOnSave = false
  store.failOnLoad = true
  const down = await callApi(api, '/api/state')
  assert.equal(down.status, 200)
  assert.equal(down.json.available, false)
  assert.match(down.json.error, /connection refused/)
})

test('readJsonBody：空请求体 → null；超过上限 → 413', async () => {
  const emptyReq = Readable.from([])
  assert.equal(await readJsonBody(emptyReq, 1024), null)

  const big = Readable.from([Buffer.alloc(2048, 65)])
  await assert.rejects(() => readJsonBody(big, 1024), (e) => e.status === 413)
})
