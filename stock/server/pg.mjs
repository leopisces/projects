// 账本持久化：本机 PostgreSQL（stock 库）—— 按业务实体分表，不是一坨 JSON
//
// 账本 = 策略（含版本历史）/ 预测台账 / 自选 / 模拟账户（设置、成交、委托、快照、入金流水）/ 自进化记录。
// 账本只存 PG：浏览器不保存副本（不用 localStorage / IndexedDB）；旧版本存过 localStorage['stock.v1'] 的，
// 首次打开页面时前端读一次搬进库并立刻删掉本地那份（见 src/lib/persist.js 的 takeLegacyState）。
//
// 连接参数优先级：进程环境变量 → stock/.env（gitignored，模板 .env.example）→ 默认值（本机 PG 16）
//   STOCK_PG_URL                                postgres://user:pass@host:port/db（给了就整条用）
//   STOCK_PGHOST / STOCK_PGPORT / STOCK_PGUSER / STOCK_PGPASSWORD / STOCK_PGDATABASE
//   （也认 PG* 同名变量；默认 127.0.0.1:5434 / fortoo-ee / stock）
//
// 表（13 张；**每张实体表都带 `state_id`（默认 'default'）并进主键** —— 这样测试用独立 state_id 隔离时
// 绝不会碰到真账（2027-01-03 踩过：测试清理全表 DELETE 把已迁进库的真账清掉了，所以做成按 state_id 隔离））：
//   meta      账本版本号（rev）+ 最后保存时间（id = state_id）
//   history   每次保存把上一版整本账留档（jsonb，保留最近 HISTORY_KEEP 条，可回滚）
//   strategy         策略版本历史（每个版本一行）
//   strategy_now 当前在用的策略（和版本历史里的那行可能不完全一样，分开存才无损）
//   forecasts      预测台账（记录价 / 观察期 / 目标止损 / 评分 / 走势判断 / 买卖价值 / 理由标签）
//   watchlist        自选股（ord 保序）
//   paper_cfg        模拟账户设置（总资金 / 最多只数 / 现金缓冲% / 单只上限% / 自动买卖状态）
//   trades     模拟成交（买/卖、价、量、费用、日期）
//   orders     模拟委托（市场/限价/突破、状态、触发价、预算、止损、目标、买入区…）
//   snapshots  每日资产快照（总资产 / 现金 / 市值 / 盈亏 / 收益率）
//   capital_log 追加资金（入金）流水
//   evolve_cfg      自进化开关 + 最近运行日期
//   evolve_runs      自进化记录（每次调整的字段 / 原值 / 新值 / 原因）
//
// API 形状没变（server/api.mjs 只认 load / save）：save(doc) 把整本账拆进各表（一个事务里），
// load() 再把各表拼回整本账 → 和前端 normalizeState 的形状一模一样（有往返 deepEqual 测试守着）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ENV_FILE = path.join(PROJECT_ROOT, '.env')

export const DEFAULT_PG = { host: '127.0.0.1', port: 5434, user: 'fortoo-ee', password: '', database: 'stock' }

export const HISTORY_KEEP = 50

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  id text PRIMARY KEY,
  rev bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS history (
  seq bigserial PRIMARY KEY,
  state_id text NOT NULL,
  rev bigint NOT NULL,
  doc jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS history_state_idx ON history (state_id, rev DESC, seq DESC);

CREATE TABLE IF NOT EXISTS strategy (
  state_id text NOT NULL DEFAULT 'default',
  version int NOT NULL,
  name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  weights jsonb NOT NULL DEFAULT '{}'::jsonb,
  thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  calibration jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at bigint NOT NULL DEFAULT 0,
  at bigint NOT NULL DEFAULT 0,
  ord int NOT NULL DEFAULT 0,
  PRIMARY KEY (state_id, version)
);

CREATE TABLE IF NOT EXISTS strategy_now (
  id text PRIMARY KEY,
  version int NOT NULL DEFAULT 1,
  name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  weights jsonb NOT NULL DEFAULT '{}'::jsonb,
  thresholds jsonb NOT NULL DEFAULT '{}'::jsonb,
  calibration jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at bigint NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS forecasts (
  state_id text NOT NULL DEFAULT 'default',
  id text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  symbol text NOT NULL,
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  date text NOT NULL,
  created_at bigint NOT NULL DEFAULT 0,
  action text NOT NULL DEFAULT 'watch',
  entry_price double precision NOT NULL DEFAULT 0,
  horizon_days int NOT NULL DEFAULT 20,
  target_price double precision,
  stop_price double precision,
  score double precision,
  strategy_version int NOT NULL DEFAULT 1,
  bias text NOT NULL DEFAULT 'neutral',
  signals jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags jsonb NOT NULL DEFAULT '{}'::jsonb,
  forecast jsonb,
  buy_value jsonb,
  note text NOT NULL DEFAULT '',
  review_note text NOT NULL DEFAULT '',
  PRIMARY KEY (state_id, id)
);

CREATE TABLE IF NOT EXISTS watchlist (
  state_id text NOT NULL DEFAULT 'default',
  symbol text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  PRIMARY KEY (state_id, symbol)
);

CREATE TABLE IF NOT EXISTS paper_cfg (
  id text PRIMARY KEY,
  capital_total double precision NOT NULL DEFAULT 1000000,
  max_positions int NOT NULL DEFAULT 10,
  cash_reserve_pct double precision NOT NULL DEFAULT 5,
  max_weight_pct double precision NOT NULL DEFAULT 20,
  auto_trade boolean NOT NULL DEFAULT true,
  auto_date text NOT NULL DEFAULT '',
  auto_rounds int NOT NULL DEFAULT 0,
  auto_cash double precision NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS trades (
  state_id text NOT NULL DEFAULT 'default',
  id text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  symbol text NOT NULL,
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  side text NOT NULL,
  price double precision NOT NULL DEFAULT 0,
  qty int NOT NULL DEFAULT 0,
  fee double precision NOT NULL DEFAULT 0,
  date text NOT NULL DEFAULT '',
  seq int NOT NULL DEFAULT 0,
  created_at bigint NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  PRIMARY KEY (state_id, id)
);

CREATE TABLE IF NOT EXISTS orders (
  state_id text NOT NULL DEFAULT 'default',
  id text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  symbol text NOT NULL,
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  order_type text NOT NULL,
  status text NOT NULL,
  qty int NOT NULL DEFAULT 0,
  trigger_price double precision,
  budget double precision NOT NULL DEFAULT 0,
  weight_pct double precision,
  stance text NOT NULL DEFAULT '',
  stance_label text NOT NULL DEFAULT '',
  score double precision,
  strategy_version int NOT NULL DEFAULT 1,
  stop_loss double precision,
  targets jsonb NOT NULL DEFAULT '[]'::jsonb,
  buy_zone jsonb,
  reason text NOT NULL DEFAULT '',
  created_at bigint NOT NULL DEFAULT 0,
  filled_at bigint,
  filled_price double precision,
  trade_id text NOT NULL DEFAULT '',
  target1_done boolean NOT NULL DEFAULT false,
  backup boolean NOT NULL DEFAULT false,
  PRIMARY KEY (state_id, id)
);

CREATE TABLE IF NOT EXISTS snapshots (
  state_id text NOT NULL DEFAULT 'default',
  date text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  at bigint NOT NULL DEFAULT 0,
  budget_total double precision NOT NULL DEFAULT 0,
  total_assets double precision NOT NULL DEFAULT 0,
  cash double precision NOT NULL DEFAULT 0,
  market_value double precision NOT NULL DEFAULT 0,
  total_pnl double precision NOT NULL DEFAULT 0,
  return_pct double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (state_id, date)
);

CREATE TABLE IF NOT EXISTS capital_log (
  state_id text NOT NULL DEFAULT 'default',
  id text NOT NULL,
  ord int NOT NULL DEFAULT 0,
  date text NOT NULL DEFAULT '',
  amount double precision NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  at bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (state_id, id)
);

CREATE TABLE IF NOT EXISTS evolve_cfg (
  id text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  last_run_date text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS evolve_runs (
  state_id text NOT NULL DEFAULT 'default',
  ord int NOT NULL,
  version int NOT NULL DEFAULT 1,
  at bigint NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'auto',
  note text NOT NULL DEFAULT '',
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (state_id, ord)
);

-- 登录账号（2027-01-03 用户：「登录这块要建表用户信息密码什么的要入库」）
-- 密码只存 scrypt 派生值（格式 scrypt$<salt hex>$<hash hex>），不存明文；单用户工作台但表按 username 主键，能放多个账号
CREATE TABLE IF NOT EXISTS users (
  username text PRIMARY KEY,
  password_hash text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  login_count int NOT NULL DEFAULT 0
);

-- 鉴权元信息（会话签名密钥等；一个 key 一行）
CREATE TABLE IF NOT EXISTS auth_meta (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`

/** 账本里每个列表实体 → 表名 / 列 / 行映射（插入与拼回用同一份定义，避免两处漏字段） */
const ENTITIES = [
  {
    table: 'forecasts',
    cols: [
      'state_id', 'id', 'ord', 'symbol', 'code', 'name', 'industry', 'date', 'created_at', 'action', 'entry_price',
      'horizon_days', 'target_price', 'stop_price', 'score', 'strategy_version', 'bias', 'signals', 'tags',
      'forecast', 'buy_value', 'note', 'review_note',
    ],
    row: (p, i, sid) => [
      sid, p.id, i, p.symbol, p.code ?? '', p.name ?? '', p.industry ?? '', p.date, p.createdAt ?? 0, p.action ?? 'watch',
      p.entryPrice ?? 0, p.horizonDays ?? 20, p.targetPrice ?? null, p.stopPrice ?? null, p.score ?? null,
      p.strategyVersion ?? 1, p.bias ?? 'neutral', JSON.stringify(p.signals || []), JSON.stringify(p.tags || {}),
      p.forecast == null ? null : JSON.stringify(p.forecast), p.buyValue == null ? null : JSON.stringify(p.buyValue),
      p.note ?? '', p.reviewNote ?? '',
    ],
    obj: (r) => ({
      id: r.id,
      symbol: r.symbol,
      code: r.code,
      name: r.name,
      industry: r.industry,
      date: r.date,
      createdAt: Number(r.created_at),
      action: r.action,
      entryPrice: Number(r.entry_price),
      horizonDays: Number(r.horizon_days),
      targetPrice: r.target_price == null ? null : Number(r.target_price),
      stopPrice: r.stop_price == null ? null : Number(r.stop_price),
      score: r.score == null ? null : Number(r.score),
      strategyVersion: Number(r.strategy_version),
      bias: r.bias,
      signals: r.signals || [],
      tags: r.tags || {},
      forecast: r.forecast ?? null,
      buyValue: r.buy_value ?? null,
      note: r.note,
      reviewNote: r.review_note,
    }),
  },
  {
    table: 'watchlist',
    cols: ['state_id', 'symbol', 'ord'],
    row: (s, i, sid) => [sid, s, i],
    obj: (r) => r.symbol,
  },
  {
    table: 'trades',
    cols: ['state_id', 'id', 'ord', 'symbol', 'code', 'name', 'side', 'price', 'qty', 'fee', 'date', 'seq', 'created_at', 'note'],
    row: (t, i, sid) => [
      sid, t.id, i, t.symbol, t.code ?? '', t.name ?? '', t.side, t.price ?? 0, t.qty ?? 0, t.fee ?? 0,
      t.date ?? '', t.seq ?? 0, t.createdAt ?? 0, t.note ?? '',
    ],
    obj: (r) => ({
      id: r.id,
      symbol: r.symbol,
      code: r.code,
      name: r.name,
      side: r.side,
      price: Number(r.price),
      qty: Number(r.qty),
      fee: Number(r.fee),
      date: r.date,
      seq: Number(r.seq),
      createdAt: Number(r.created_at),
      note: r.note,
    }),
  },
  {
    table: 'orders',
    cols: [
      'state_id', 'id', 'ord', 'symbol', 'code', 'name', 'industry', 'order_type', 'status', 'qty', 'trigger_price', 'budget',
      'weight_pct', 'stance', 'stance_label', 'score', 'strategy_version', 'stop_loss', 'targets', 'buy_zone',
      'reason', 'created_at', 'filled_at', 'filled_price', 'trade_id', 'target1_done', 'backup',
    ],
    row: (o, i, sid) => [
      sid, o.id, i, o.symbol, o.code ?? '', o.name ?? '', o.industry ?? '', o.orderType, o.status, o.qty ?? 0,
      o.triggerPrice ?? null, o.budget ?? 0, o.weightPct ?? null, o.stance ?? '', o.stanceLabel ?? '',
      o.score ?? null, o.strategyVersion ?? 1, o.stopLoss ?? null, JSON.stringify(o.targets || []),
      o.buyZone == null ? null : JSON.stringify(o.buyZone), o.reason ?? '', o.createdAt ?? 0,
      o.filledAt ?? null, o.filledPrice ?? null, o.tradeId ?? '', !!o.target1Done, !!o.backup,
    ],
    obj: (r) => ({
      id: r.id,
      symbol: r.symbol,
      code: r.code,
      name: r.name,
      industry: r.industry,
      orderType: r.order_type,
      status: r.status,
      qty: Number(r.qty),
      triggerPrice: r.trigger_price == null ? null : Number(r.trigger_price),
      budget: Number(r.budget),
      weightPct: r.weight_pct == null ? null : Number(r.weight_pct),
      stance: r.stance,
      stanceLabel: r.stance_label,
      score: r.score == null ? null : Number(r.score),
      strategyVersion: Number(r.strategy_version),
      stopLoss: r.stop_loss == null ? null : Number(r.stop_loss),
      targets: r.targets || [],
      buyZone: r.buy_zone ?? null,
      reason: r.reason,
      createdAt: Number(r.created_at),
      filledAt: r.filled_at == null ? null : Number(r.filled_at),
      filledPrice: r.filled_price == null ? null : Number(r.filled_price),
      tradeId: r.trade_id,
      target1Done: !!r.target1_done,
      backup: !!r.backup,
    }),
  },
  {
    table: 'snapshots',
    cols: ['state_id', 'date', 'ord', 'at', 'budget_total', 'total_assets', 'cash', 'market_value', 'total_pnl', 'return_pct'],
    row: (s, i, sid) => [
      sid, s.date, i, s.at ?? 0, s.budgetTotal ?? 0, s.totalAssets ?? 0, s.cash ?? 0, s.marketValue ?? 0,
      s.totalPnl ?? 0, s.returnPct ?? 0,
    ],
    obj: (r) => ({
      date: r.date,
      at: Number(r.at),
      budgetTotal: Number(r.budget_total),
      totalAssets: Number(r.total_assets),
      cash: Number(r.cash),
      marketValue: Number(r.market_value),
      totalPnl: Number(r.total_pnl),
      returnPct: Number(r.return_pct),
    }),
  },
  {
    table: 'capital_log',
    cols: ['state_id', 'id', 'ord', 'date', 'amount', 'note', 'at'],
    row: (c, i, sid) => [sid, c.id, i, c.date ?? '', c.amount ?? 0, c.note ?? '', c.at ?? 0],
    obj: (r) => ({ id: r.id, date: r.date, amount: Number(r.amount), note: r.note, at: Number(r.at) }),
  },
  {
    table: 'evolve_runs',
    cols: ['state_id', 'ord', 'version', 'at', 'source', 'note', 'changes'],
    row: (e, i, sid) => [sid, i, e.version ?? 1, e.at ?? 0, e.source ?? 'auto', e.note ?? '', JSON.stringify(e.changes || [])],
    obj: (r) => ({
      version: Number(r.version),
      at: Number(r.at),
      source: r.source,
      note: r.note,
      changes: r.changes || [],
    }),
  },
]

/** 解析 .env 文本（KEY=VALUE，忽略 # 注释，去掉成对引号） */
export function parseEnvFile(text) {
  const out = {}
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf('=')
    if (i <= 0) continue
    const key = s.slice(0, i).trim()
    let val = s.slice(i + 1).trim()
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

/** 把 .env 里的键灌进 process.env（已有的环境变量优先，不覆盖） */
export function loadEnvFile(file = ENV_FILE, env = process.env) {
  try {
    const kv = parseEnvFile(fs.readFileSync(file, 'utf8'))
    for (const [k, v] of Object.entries(kv)) if (env[k] === undefined) env[k] = v
    return kv
  } catch {
    return {}
  }
}

/** 从环境变量拼连接配置（不含默认密码：没配就留给 PG 报认证失败 → /api/state 返回 available:false） */
export function pgConfig(env = process.env) {
  const base = { max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000 }
  if (env.STOCK_PG_URL) return { ...base, connectionString: env.STOCK_PG_URL }
  return {
    ...base,
    host: env.STOCK_PGHOST || env.PGHOST || DEFAULT_PG.host,
    port: Number(env.STOCK_PGPORT || env.PGPORT || DEFAULT_PG.port),
    user: env.STOCK_PGUSER || env.PGUSER || DEFAULT_PG.user,
    password: env.STOCK_PGPASSWORD || env.PGPASSWORD || DEFAULT_PG.password,
    database: env.STOCK_PGDATABASE || env.PGDATABASE || DEFAULT_PG.database,
  }
}

/** 策略版本历史 → strategy 行（当前策略单独存 strategy_now：两者内容可能不同，分开才无损） */
function strategyRows(doc, stateId) {
  const hist = Array.isArray(doc.strategyHistory) ? doc.strategyHistory : []
  return hist.map((h, i) => ({
    state_id: stateId,
    version: h.version,
    name: h.name ?? '',
    note: h.note ?? '',
    weights: h.weights || {},
    thresholds: h.thresholds || {},
    calibration: h.calibration || {},
    updated_at: h.updatedAt ?? 0,
    at: h.at ?? 0,
    ord: i,
  }))
}

/**
 * 账本仓库：load() / save(doc) / init() / close()
 * 传 pool 可以复用连接池（测试）；不传自己建（关的时候 close() 收掉）。
 * stateId 默认 'default' = 真账；测试传 `selftest-…` 隔离（所有读写都按 state_id 过滤，碰不到真账）。
 */
export function createPgStateStore({ config = null, stateId = 'default', pool = null, historyKeep = HISTORY_KEEP } = {}) {
  const ownPool = !pool
  const p = pool || new pg.Pool(config || (loadEnvFile(), pgConfig()))
  let ready = null

  function init() {
    if (!ready) {
      ready = p.query(SCHEMA_SQL).then(() => true).catch((e) => {
        ready = null // 失败不缓存：PG 后来起来了还能连
        throw e
      })
    }
    return ready
  }

  /** 把各表拼回整本账（形状 = 前端 normalizeState 的输出）；只读这个 state_id 的行 */
  async function assembleDoc(client = p) {
    const q = (sql, params) => client.query(sql, params)

    const sRows = (await q('SELECT * FROM strategy WHERE state_id = $1 ORDER BY ord ASC, version ASC', [stateId])).rows
    const curRow = (await q('SELECT * FROM strategy_now WHERE id = $1', [stateId])).rows[0] || null
    const strategyFromRow = (r) => ({
      version: Number(r.version),
      name: r.name,
      weights: r.weights,
      thresholds: r.thresholds,
      calibration: r.calibration,
      note: r.note,
      updatedAt: Number(r.updated_at),
    })
    const strategy = curRow ? strategyFromRow(curRow) : null
    const strategyHistory = sRows
      .slice()
      .sort((a, b) => Number(a.version) - Number(b.version))
      .map((r) => ({ ...strategyFromRow(r), at: Number(r.at) }))

    // 顺序查（save 里拿的是事务里的单个 client，不能并发 query）
    const ent = async (table) => (await q(`SELECT * FROM ${table} WHERE state_id = $1 ORDER BY ord ASC`, [stateId])).rows
    const preds = await ent('forecasts')
    const trades = await ent('trades')
    const orders = await ent('orders')
    const snaps = await ent('snapshots')
    const caps = await ent('capital_log')
    const runs = await ent('evolve_runs')
    const watchRows = await ent('watchlist')
    const byTable = {
      forecasts: preds,
      watchlist: watchRows,
      trades: trades,
      orders: orders,
      snapshots: snaps,
      capital_log: caps,
      evolve_runs: runs,
    }
    const mapped = {}
    for (const def of ENTITIES) mapped[def.table] = (byTable[def.table] || []).map(def.obj)

    const simRow = (await q('SELECT * FROM paper_cfg WHERE id = $1', [stateId])).rows[0] || null
    const evoRow = (await q('SELECT * FROM evolve_cfg WHERE id = $1', [stateId])).rows[0] || null

    return {
      version: 1,
      strategy,
      strategyHistory,
      predictions: mapped.forecasts,
      watchlist: mapped.watchlist,
      paperTrades: mapped.trades,
      paperOrders: mapped.orders,
      paperSnapshots: mapped.snapshots,
      paperCapitalLog: mapped.capital_log,
      paperSim: simRow
        ? {
            capitalTotal: Number(simRow.capital_total),
            maxPositions: Number(simRow.max_positions),
            cashReservePct: Number(simRow.cash_reserve_pct),
            maxWeightPct: Number(simRow.max_weight_pct),
            autoTrade: !!simRow.auto_trade,
            autoDate: simRow.auto_date,
            autoRounds: Number(simRow.auto_rounds),
            autoCash: Number(simRow.auto_cash),
          }
        : null,
      autoEvolve: {
        enabled: evoRow ? !!evoRow.enabled : true,
        lastRunDate: evoRow ? evoRow.last_run_date : '',
        log: mapped.evolve_runs,
      },
    }
  }

  /** 账本 → 各实体列表（和 ENTITIES 的表名对上；watchlist 是字符串数组也当一列） */
  function entityLists(doc) {
    return [
      ['forecasts', Array.isArray(doc.predictions) ? doc.predictions : []],
      ['watchlist', Array.isArray(doc.watchlist) ? doc.watchlist : []],
      ['trades', Array.isArray(doc.paperTrades) ? doc.paperTrades : []],
      ['orders', Array.isArray(doc.paperOrders) ? doc.paperOrders : []],
      ['snapshots', Array.isArray(doc.paperSnapshots) ? doc.paperSnapshots : []],
      ['capital_log', Array.isArray(doc.paperCapitalLog) ? doc.paperCapitalLog : []],
      ['evolve_runs', Array.isArray(doc.autoEvolve?.log) ? doc.autoEvolve.log : []],
    ]
  }

  /** 把整本账拆进各表（调用方负责事务）；只动这个 state_id 的行 */
  async function writeDoc(client, doc) {
    for (const def of ENTITIES) await client.query(`DELETE FROM ${def.table} WHERE state_id = $1`, [stateId])
    await client.query('DELETE FROM strategy WHERE state_id = $1', [stateId])
    await client.query('DELETE FROM strategy_now WHERE id = $1', [stateId])
    await client.query('DELETE FROM paper_cfg WHERE id = $1', [stateId])
    await client.query('DELETE FROM evolve_cfg WHERE id = $1', [stateId])

    const lists = new Map(entityLists(doc))
    for (const def of ENTITIES) {
      const insertSql = `INSERT INTO ${def.table} (${def.cols.join(', ')}) VALUES (${def.cols.map((_, i) => `$${i + 1}`).join(', ')})`
      const list = lists.get(def.table) || []
      for (let i = 0; i < list.length; i++) await client.query(insertSql, def.row(list[i], i, stateId))
    }

    for (const s of strategyRows(doc, stateId)) {
      await client.query(
        `INSERT INTO strategy (state_id, version, name, note, weights, thresholds, calibration, updated_at, at, ord)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [s.state_id, s.version, s.name, s.note, JSON.stringify(s.weights), JSON.stringify(s.thresholds), JSON.stringify(s.calibration), s.updated_at, s.at, s.ord]
      )
    }

    const cur = doc.strategy || null
    if (cur) {
      await client.query(
        `INSERT INTO strategy_now (id, version, name, note, weights, thresholds, calibration, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [stateId, cur.version ?? 1, cur.name ?? '', cur.note ?? '', JSON.stringify(cur.weights || {}), JSON.stringify(cur.thresholds || {}), JSON.stringify(cur.calibration || {}), cur.updatedAt ?? 0]
      )
    }

    const sim = doc.paperSim || {}
    await client.query(
      `INSERT INTO paper_cfg (id, capital_total, max_positions, cash_reserve_pct, max_weight_pct, auto_trade, auto_date, auto_rounds, auto_cash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [stateId, sim.capitalTotal ?? 1000000, sim.maxPositions ?? 10, sim.cashReservePct ?? 5, sim.maxWeightPct ?? 20, sim.autoTrade !== false, sim.autoDate ?? '', sim.autoRounds ?? 0, sim.autoCash ?? 0]
    )

    const evo = doc.autoEvolve || {}
    await client.query('INSERT INTO evolve_cfg (id, enabled, last_run_date) VALUES ($1,$2,$3)', [stateId, evo.enabled !== false, evo.lastRunDate ?? ''])
  }

  async function load() {
    await init()
    const meta = (await p.query('SELECT rev, updated_at FROM meta WHERE id = $1', [stateId])).rows[0]
    if (!meta) return null
    const doc = await assembleDoc(p)
    return { rev: Number(meta.rev), doc, updatedAt: new Date(meta.updated_at).getTime() }
  }

  async function save(doc) {
    await init()
    const client = await p.connect()
    try {
      await client.query('BEGIN')
      const cur = await client.query('SELECT rev FROM meta WHERE id = $1 FOR UPDATE', [stateId])
      const prevRev = cur.rows.length ? Number(cur.rows[0].rev) : 0
      if (prevRev > 0) {
        // 上一版整本账留档（写坏了能回滚）：只留最近 historyKeep 条
        const prevDoc = await assembleDoc(client)
        await client.query('INSERT INTO history (state_id, rev, doc) VALUES ($1, $2, $3)', [stateId, prevRev, JSON.stringify(prevDoc)])
        await client.query(
          `DELETE FROM history
            WHERE state_id = $1
              AND seq NOT IN (SELECT seq FROM history WHERE state_id = $1 ORDER BY rev DESC, seq DESC LIMIT $2)`,
          [stateId, historyKeep]
        )
      }
      await writeDoc(client, doc)
      const rev = prevRev + 1
      if (prevRev > 0) {
        await client.query('UPDATE meta SET rev = $2, updated_at = now() WHERE id = $1', [stateId, rev])
      } else {
        await client.query('INSERT INTO meta (id, rev, updated_at) VALUES ($1, $2, now())', [stateId, rev])
      }
      await client.query('COMMIT')
      const { rows } = await p.query('SELECT updated_at FROM meta WHERE id = $1', [stateId])
      return { rev, updatedAt: rows[0] ? new Date(rows[0].updated_at).getTime() : Date.now() }
    } catch (e) {
      try {
        await client.query('ROLLBACK')
      } catch {
        /* 回滚失败就按原错抛 */
      }
      throw e
    } finally {
      client.release()
    }
  }

  async function close() {
    if (!ownPool) return
    try {
      await p.end()
    } catch {
      /* 关池失败无所谓 */
    }
  }

  return { init, load, save, close, stateId, pool: p }
}

/**
 * 登录账号仓库（users / auth_meta）：账号信息 + 密码 hash 入库，不再写在 .env 里。
 * 用法（server/auth.mjs）：init() → ensureUser() 播种默认账号 → login 时 findByUsername + 校验 hash。
 * 传 pool 可复用连接池（测试）；不传自己建。
 */
export function createPgUserStore({ config = null, pool = null } = {}) {
  const ownPool = !pool
  const p = pool || new pg.Pool(config || (loadEnvFile(), pgConfig()))
  let ready = null

  function init() {
    if (!ready) {
      ready = p.query(SCHEMA_SQL).then(() => true).catch((e) => {
        ready = null // PG 没起来时不缓存失败，之后还能连
        throw e
      })
    }
    return ready
  }

  const rowToUser = (r) =>
    r
      ? {
          username: r.username,
          passwordHash: r.password_hash,
          displayName: r.display_name || '',
          note: r.note || '',
          createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
          updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : 0,
          lastLoginAt: r.last_login_at ? new Date(r.last_login_at).getTime() : 0,
          loginCount: Number(r.login_count) || 0,
        }
      : null

  return {
    pool: p,
    init,

    async count() {
      await init()
      const { rows } = await p.query('SELECT count(*)::int AS n FROM users')
      return rows[0] ? rows[0].n : 0
    },

    async list() {
      await init()
      const { rows } = await p.query(
        'SELECT username, display_name, note, created_at, updated_at, last_login_at, login_count FROM users ORDER BY created_at ASC'
      )
      return rows.map((r) => ({ ...rowToUser(r), passwordHash: undefined }))
    },

    async findByUsername(username) {
      await init()
      const { rows } = await p.query('SELECT * FROM users WHERE username = $1', [String(username || '')])
      return rowToUser(rows[0])
    },

    /** 插入账号（已存在会报错；幂等播种用 ensureUser） */
    async insertUser({ username, passwordHash, displayName = '', note = '' }) {
      await init()
      await p.query(
        'INSERT INTO users (username, password_hash, display_name, note) VALUES ($1, $2, $3, $4)',
        [String(username), String(passwordHash), String(displayName || ''), String(note || '')]
      )
      return this.findByUsername(username)
    },

    /** 没有就建（已存在不动密码）→ 返回 { user, created } */
    async ensureUser({ username, passwordHash, displayName = '', note = '' }) {
      await init()
      const existing = await this.findByUsername(username)
      if (existing) return { user: existing, created: false }
      const user = await this.insertUser({ username, passwordHash, displayName, note })
      return { user, created: true }
    },

    /** 改密码（同时更新 updated_at） */
    async setPassword(username, passwordHash) {
      await init()
      const { rowCount } = await p.query(
        'UPDATE users SET password_hash = $2, updated_at = now() WHERE username = $1',
        [String(username), String(passwordHash)]
      )
      return rowCount > 0
    },

    /** 登录成功后记一笔（时间 + 次数） */
    async touchLogin(username) {
      await init()
      await p.query('UPDATE users SET last_login_at = now(), login_count = login_count + 1 WHERE username = $1', [String(username)])
    },

    async getMeta(key) {
      await init()
      const { rows } = await p.query('SELECT value FROM auth_meta WHERE key = $1', [String(key)])
      return rows[0] ? rows[0].value : ''
    },

    async setMeta(key, value) {
      await init()
      await p.query(
        `INSERT INTO auth_meta (key, value, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [String(key), String(value)]
      )
      return value
    },

    async close() {
      if (!ownPool) return
      try {
        await p.end()
      } catch {
        /* ignore */
      }
    },
  }
}
