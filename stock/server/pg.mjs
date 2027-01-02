// 账本持久化：本机 PostgreSQL（stock 库）
//
// 账本 = 策略（含版本历史）/ 预测台账 / 自选 / 模拟账户（委托、成交、快照、入金流水、设置）/ 自进化记录。
// 前端 localStorage 退化为「离线缓存」，PG 是共享的一份真账（换浏览器 / 清缓存不丢）。
//
// 连接参数优先级：进程环境变量 → stock/.env（gitignored，模板 .env.example）→ 默认值（本机 PG 16）
//   STOCK_PG_URL                                postgres://user:pass@host:port/db（给了就整条用）
//   STOCK_PGHOST / STOCK_PGPORT / STOCK_PGUSER / STOCK_PGPASSWORD / STOCK_PGDATABASE
//   （也认 PG* 同名变量；默认 127.0.0.1:5434 / fortoo-ee / stock）
//
// 表：
//   stock_state(id text pk, rev bigint, doc jsonb, updated_at timestamptz)
//     当前账本；单用户 → id = 'default'（测试用独立 state_id 隔离，不动真账）
//   stock_state_history(seq bigserial pk, state_id text, rev bigint, doc jsonb, saved_at timestamptz)
//     每次保存把「上一版」留一份（每个 state_id 保留最近 HISTORY_KEEP 条）→ 写坏了能回滚

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ENV_FILE = path.join(PROJECT_ROOT, '.env')

export const DEFAULT_PG = { host: '127.0.0.1', port: 5434, user: 'fortoo-ee', password: '', database: 'stock' }

export const HISTORY_KEEP = 50

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS stock_state (
  id text PRIMARY KEY,
  rev bigint NOT NULL DEFAULT 0,
  doc jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stock_state_history (
  seq bigserial PRIMARY KEY,
  state_id text NOT NULL,
  rev bigint NOT NULL,
  doc jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_state_history_state_idx ON stock_state_history (state_id, rev DESC, seq DESC);
`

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

/** 从环境变量拼连接配置（不含默认密码：没配就留给 PG 报认证失败 → 上游降级为 localStorage） */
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

/**
 * 账本仓库：load() / save(doc) / init() / close()
 * 传 pool 可以复用连接池（测试）；不传自己建（关的时候 close() 收掉）。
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

  async function load() {
    await init()
    const { rows } = await p.query('SELECT rev, doc, updated_at FROM stock_state WHERE id = $1', [stateId])
    const r = rows[0]
    if (!r) return null
    return { rev: Number(r.rev), doc: r.doc, updatedAt: new Date(r.updated_at).getTime() }
  }

  async function save(doc) {
    await init()
    const client = await p.connect()
    try {
      await client.query('BEGIN')
      const cur = await client.query('SELECT rev, doc FROM stock_state WHERE id = $1 FOR UPDATE', [stateId])
      let rev = 1
      if (cur.rows.length) {
        const prev = cur.rows[0]
        rev = Number(prev.rev) + 1
        // 上一版留档（写坏了能回滚）：history 里只留最近 historyKeep 条
        await client.query('INSERT INTO stock_state_history (state_id, rev, doc) VALUES ($1, $2, $3)', [stateId, Number(prev.rev), JSON.stringify(prev.doc)])
        await client.query(
          `DELETE FROM stock_state_history
            WHERE state_id = $1
              AND seq NOT IN (SELECT seq FROM stock_state_history WHERE state_id = $1 ORDER BY rev DESC, seq DESC LIMIT $2)`,
          [stateId, historyKeep]
        )
        await client.query('UPDATE stock_state SET rev = $2, doc = $3, updated_at = now() WHERE id = $1', [stateId, rev, JSON.stringify(doc)])
      } else {
        await client.query('INSERT INTO stock_state (id, rev, doc, updated_at) VALUES ($1, $2, $3, now())', [stateId, rev, JSON.stringify(doc)])
      }
      await client.query('COMMIT')
      const { rows } = await p.query('SELECT updated_at FROM stock_state WHERE id = $1', [stateId])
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
