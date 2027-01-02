// 本地数据 API（vite dev / preview 挂载的中间件；测试可直接调用）
//
// 行情的部分只做「取数 + 缓存 + 合并 + 按策略筛选」；
// 账本（策略 / 预测台账 / 自选 / 模拟账户）落本机 PostgreSQL（库 stock，见 server/pg.mjs）：
//   GET /api/state    读账本 { available, state, rev, updatedAt }
//   PUT /api/state    存账本 { state }（服务端 normalizeState 归一后入库，每次保存把上一版留档）
// 连不上 PG 时 /api/state 返回 available:false：账本只在 PG，前端不落本地（页脚报错 + 写入自动重试）。
//
//   GET /api/market                                   指数 + 市场宽度
//   GET /api/screen?w=30,20,20,15,15&minRoe=12&...    全市场按策略筛选打分
//   GET /api/quotes?symbols=sh600519,sz000001&w=...   自选股批量快照（含打分）
//   GET /api/stock?symbol=sh600519                    个股：行情 + K 线 + 技术面 + 基本面 + 公告
//   GET /api/kline?symbol=sh600519&limit=250          日 K（复盘回填用）
//   GET /api/backtest?symbols=sh600519,...&horizon=20 历史回测（同一套买卖点规则逐日回放）
//   GET /api/etf?limit=30                              ETF 池（按成交额取活跃 → 技术面 / 买卖点 → 推荐优先级）
//   GET /api/live?symbols=sh600519,sz000333            实时行情（腾讯/新浪批量，缓存 2 秒；模拟账户 5 秒轮询）
//   GET /api/search?q=茅台                            代码 / 名称搜索
//   GET /api/state | PUT /api/state                   账本读写（PostgreSQL）

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  fetchSnapshots,
  fetchValuations,
  fetchFundamentals,
  fetchDividends,
  fetchIndices,
  fetchQuote,
  fetchKline,
  fetchAnnouncements,
  fetchSuggest,
  fetchEtfList,
} from './eastmoney.mjs'
import { fetchSinaKline, fetchSinaQuote, fetchSinaQuotes, fetchSinaSgeQuote } from './sina.mjs'
import { fetchTencentKline, fetchTencentQuote, fetchTencentQuotes } from './tencent.mjs'
import { seedEtfList } from './fallback.mjs'
import { mergeRows, screenRows, strategyFromQuery, scoreRow } from '../src/lib/screen.js'
import { analyzeTechnicals } from '../src/lib/indicators.js'
import { buildTradePlan, sortByRecommendation, recommendBucket, mergeRecommendations, STANCE_PRIORITY } from '../src/lib/plan.js'
import { runBacktest, summarizeBacktest, benchmarkReturn, backtestVerdict } from '../src/lib/backtest.js'
import { computeBreadth, isMarketOpen, marketSession } from '../src/lib/market.js'
import { isSymbol, normalizeSymbol, codeOf, isSgeSymbol, isEmSymbol, kindOfSymbol } from '../src/lib/codes.js'
import { clamp, round2 } from '../src/lib/format.js'
import { normalizeState } from '../src/lib/persist.js'
import { buildPaperBook } from '../src/lib/paper.js'
import { collectAlerts } from '../src/lib/alerts.js'
import { createPgStateStore } from './pg.mjs'

// 手机端 APK（构建产物，gitignored：stock/apk/stock-watch.apk）→ GET /apk/stock-watch.apk 直接下载
const APK_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apk', 'stock-watch.apk')

// 账本请求体上限：账本 JSON（预测台账 + 委托 + 成交 + 快照 + 策略历史）现在几十 KB，留足到 2MB
const STATE_BODY_LIMIT = 2 * 1024 * 1024

export function readJsonBody(req, limit = STATE_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const fail = (err) => {
      if (done) return
      done = true
      reject(err)
    }
    req.on('data', (chunk) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buf.length
      if (size > limit) {
        fail(Object.assign(new Error('账本数据太大（上限 2MB）'), { status: 413 }))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (done) return
      done = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve(null)
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(Object.assign(new Error('请求体不是合法的 JSON'), { status: 400 }))
      }
    })
    req.on('error', (e) => fail(e))
  })
}

export const TTL = {
  universe: 10 * 60_000,
  valuations: 10 * 60_000,
  fundamentals: 2 * 3600_000,
  dividends: 2 * 3600_000,
  merged: 5 * 60_000,
  indices: 30_000,
  quote: 15_000,
  kline: 60_000,
  klineDisk: 2 * 3600_000, // 日 K 一天只变一次（当日未收盘时会有下影/上影变化，2 小时够新鲜）
  announcements: 10 * 60_000,
}

// 磁盘缓存（默认落在 stock/.cache/，gitignored）：重启 dev 服务不用重新翻一遍上游
const DEFAULT_CACHE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.cache')

/**
 * quote / kline / etfList 带兜底（东财 push2 / push2his 被 IP 限流时）：
 *   sh/sz 6 位（A 股 / ETF / LOF）→ 新浪（hq.sinajs.cn 实时 + quotes.sina.cn 日 K）
 *   sge<Code>（上金所现货）        → 新浪 SGE_<Code> 实时行情（没有备用日 K → 个股页降级为只展示行情）
 *   em 符号（指数 / 港股 / 美股 / 北交所）→ 腾讯（qt.gtimg.cn 实时 + web.ifzq.gtimg.cn 日 K）
 *   ETF 池列表 → 内置 ETF 观察池（28 只）+ 新浪行情
 */
export function createFallbackLoaders({ fetchImpl } = {}) {
  const isHs = (sym) => /^(sh|sz)\d{6}$/.test(String(sym || ''))
  return {
    async quote(symbol) {
      const sym = normalizeSymbol(symbol)
      try {
        const q = await fetchQuote(sym, { fetchImpl })
        if (q && q.price > 0) return q
        throw new Error('行情为空')
      } catch (e) {
        let q = null
        try {
          if (isHs(sym)) q = await fetchSinaQuote(sym, { fetchImpl })
          else if (isSgeSymbol(sym)) q = await fetchSinaSgeQuote(sym, { fetchImpl })
          else if (isEmSymbol(sym)) q = await fetchTencentQuote(sym, { fetchImpl })
        } catch {
          q = null
        }
        if (!q || !(q.price > 0)) throw e
        if (isHs(sym)) {
          return { ...q, turnover: null, marketCap: null, floatCap: null, pe: null, pb: null, roe: null, grossMargin: null, netMargin: null, debtRatio: null, revenue: null, revenueGrowth: null, profitGrowth: null, listDate: null, source: 'sina' }
        }
        return q
      }
    },
    async kline(symbol, limit) {
      const sym = normalizeSymbol(symbol)
      try {
        const k = await fetchKline(sym, { fetchImpl, limit })
        if (k && Array.isArray(k.bars) && k.bars.length) return k
        throw new Error('K 线为空')
      } catch (e) {
        let k = null
        try {
          if (isHs(sym)) k = await fetchSinaKline(sym, { fetchImpl, limit })
          else if (isEmSymbol(sym)) k = await fetchTencentKline(sym, { fetchImpl, limit })
        } catch {
          k = null
        }
        if (!k || !k.bars.length) throw e
        return k
      }
    },
    /** 批量实时行情（模拟账户 / 指数条轮询用）：腾讯批量（sh/sz/em 都行）→ 缺的沪深走新浪批量 → sge 走新浪 SGE */
    async liveQuotes(symbols) {
      const list = [...new Set((Array.isArray(symbols) ? symbols : []).map(normalizeSymbol).filter(isSymbol))]
      const out = {}
      const pick = (q) => ({ symbol: q.symbol, name: q.name, price: q.price, change: q.change ?? null, changePct: q.changePct ?? null, high: q.high ?? null, low: q.low ?? null, open: q.open ?? null, prevClose: q.prevClose ?? null, time: q.time || '' })
      const nonSge = list.filter((s) => !isSgeSymbol(s))
      if (nonSge.length) {
        try {
          const m = await fetchTencentQuotes(nonSge, { fetchImpl })
          for (const [sym, q] of Object.entries(m || {})) out[sym] = pick(q)
        } catch {
          /* 继续走新浪 */
        }
      }
      const missingHs = nonSge.filter((s) => !out[s] && /^(sh|sz)\d{6}$/.test(s))
      if (missingHs.length) {
        try {
          const m = await fetchSinaQuotes(missingHs, { fetchImpl })
          for (const [sym, q] of Object.entries(m || {})) if (!out[sym]) out[sym] = pick({ ...q, symbol: sym })
        } catch {
          /* 忽略 */
        }
      }
      for (const s of list.filter(isSgeSymbol)) {
        if (out[s]) continue
        try {
          const q = await fetchSinaSgeQuote(s, { fetchImpl })
          if (q) out[s] = pick(q)
        } catch {
          /* 忽略 */
        }
      }
      return out
    },
    async etfList() {
      try {
        const list = await fetchEtfList({ fetchImpl })
        if (Array.isArray(list) && list.length) return list
        throw new Error('ETF 列表为空')
      } catch {
        return seedEtfList(async (symbols) => {
          try {
            return await fetchSinaQuotes(symbols, { fetchImpl })
          } catch {
            return {}
          }
        })
      }
    },
  }
}

export const defaultLoaders = {
  universe: (symbols) => fetchSnapshots(symbols),
  valuations: () => fetchValuations(),
  fundamentals: () => fetchFundamentals(),
  dividends: () => fetchDividends(),
  indices: () => fetchIndices(),
  announcements: (code) => fetchAnnouncements(code),
  suggest: (q) => fetchSuggest(q),
  ...createFallbackLoaders(),
}

/**
 * stateStore：账本仓库（{ load, save }）。
 *   不传（默认）→ 懒加载本机 PostgreSQL（server/pg.mjs 的 createPgStateStore）
 *   null        → 禁用 PG（/api/state 返回 available:false）
 *   对象        → 注入（测试用内存假仓库 / 隔离 stateId 的 PG 仓库）
 */
export function createStockApi({ loaders = {}, now = () => Date.now(), ttl = {}, cacheDir = DEFAULT_CACHE_DIR, diskCache = true, stateStore } = {}) {
  const L = { ...defaultLoaders, ...loaders }
  const injectedStore = stateStore ?? null
  const pgDisabled = stateStore === null
  let pgStore = null
  let pgError = ''
  let pgFailedAt = 0

  /** 拿账本仓库：注入的直接用；默认懒建 PG（连不上缓 30 秒再试，不让每次请求都去连） */
  async function getStateStore() {
    if (pgDisabled) return null
    if (injectedStore) return injectedStore
    if (pgStore) return pgStore
    if (pgFailedAt && now() - pgFailedAt < 30_000) return null
    try {
      const s = createPgStateStore()
      await s.init()
      pgStore = s
      pgError = ''
      return s
    } catch (e) {
      pgFailedAt = now()
      pgError = String(e?.message || e || 'PostgreSQL 连接失败')
      return null
    }
  }
  const T = { ...TTL, ...ttl }
  const store = new Map()
  const cacheMeta = new Map() // key → { at: 数据时间, stale: 是否上游失败退回的旧值 }
  const dir = diskCache ? cacheDir : null

  const diskFile = (name) => (dir ? path.join(dir, name) : null)

  function diskRead(file) {
    if (!file) return null
    try {
      const raw = fs.readFileSync(file, 'utf8')
      const j = JSON.parse(raw)
      return j && typeof j === 'object' && j.data !== undefined ? j : null
    } catch {
      return null
    }
  }

  function diskWrite(file, data) {
    if (!file) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ at: now(), data }))
    } catch {
      /* 写不进磁盘不影响内存缓存 */
    }
  }

  /**
   * 缓存：内存 TTL → 磁盘 TTL → 上游 → 失败退回内存旧值 → 失败退回磁盘旧值（任何年龄）
   * opts.disk 给磁盘文件名；opts.diskTtlMs 给磁盘新鲜期（默认同内存 TTL）
   */
  async function cached(key, ms, load, opts = {}) {
    const hit = store.get(key)
    const t = now()
    if (hit && hit.value !== undefined && t - hit.at < ms) return hit.value
    if (hit && hit.pending) return hit.pending
    // 失败冷却：上游刚失败过（限流），冷却期内直接用旧值，不再反复打上游
    const metaNow = cacheMeta.get(key)
    if (hit && hit.value !== undefined && metaNow?.failUntil && t < metaNow.failUntil) return hit.value
    const file = opts.disk ? diskFile(opts.disk) : null
    if (file) {
      const d = diskRead(file)
      if (d && t - Number(d.at || 0) < (opts.diskTtlMs ?? ms)) {
        store.set(key, { at: Number(d.at) || t, value: d.data })
        cacheMeta.set(key, { at: Number(d.at) || t, stale: false })
        return d.data
      }
    }
    const pending = (async () => {
      try {
        const value = await load()
        const at = now()
        store.set(key, { at, value })
        cacheMeta.set(key, { at, stale: false })
        if (file) diskWrite(file, value)
        return value
      } catch (e) {
        const cooldownMs = opts.cooldownMs ?? 2 * 60_000
        const failUntil = now() + cooldownMs
        const stale = store.get(key)
        if (stale && stale.value !== undefined) {
          // 上游临时失败：退回内存旧缓存（记上 stale，下游据此提示「快照陈旧」+ 冷却期内不再重试）
          cacheMeta.set(key, { at: Number(stale.at) || 0, stale: true, failUntil })
          return stale.value
        }
        if (file) {
          const d = diskRead(file)
          if (d && d.data !== undefined) {
            // 再退回磁盘旧缓存（可能是几十分钟前，甚至收盘前）→ 必须标记 stale
            cacheMeta.set(key, { at: Number(d.at) || 0, stale: true, failUntil })
            return d.data
          }
        }
        store.delete(key)
        throw e
      }
    })()
    store.set(key, { ...(hit || {}), pending })
    try {
      return await pending
    } finally {
      const cur = store.get(key)
      if (cur && cur.pending === pending) {
        if (cur.value === undefined) store.delete(key)
        else delete cur.pending
      }
    }
  }

  async function loadMerged() {
    return cached('merged', marketTtl(T.merged, 6), async () => {
      // 先拿财报（同时拿到全部 A 股代码表），再按代码批量拉行情快照
      const [fundamentals, dividends] = await Promise.all([
        cached('fundamentals', marketTtl(T.fundamentals, 2), () => L.fundamentals(), { disk: 'fundamentals.json', diskTtlMs: 12 * 3600_000 }),
        cached('dividends', marketTtl(T.dividends, 2), () => L.dividends(), { disk: 'dividends.json', diskTtlMs: 12 * 3600_000 }),
      ])
      const fmap = fundamentals?.map || {}
      const symbols = Object.keys(fmap).map((code) => normalizeSymbol(code)).filter(isSymbol)

      // 行情快照：优先 push2 批量（含 60 日涨幅 / 上市日期）；push2 被限流时退回 datacenter 估值表（少两个字段，但选股照常能用）
      let universeRows = []
      let degraded = false
      let snapKey = `universe:${symbols.length}`
      try {
        const universe = await cached(snapKey, marketTtl(T.universe, 6), () => L.universe(symbols), {
          disk: 'universe.json',
          diskTtlMs: marketTtl(15 * 60_000, 6),
          cooldownMs: 5 * 60_000, // 快照失败（限流）后 5 分钟内不再重打 push2 批量
        })
        universeRows = universe instanceof Map ? [...universe.values()] : Array.isArray(universe) ? universe : []
        if (!universeRows.length) throw new Error('行情快照为空')
      } catch {
        degraded = true
        snapKey = 'valuations'
        const valuations = await cached('valuations', marketTtl(T.valuations, 6), () => L.valuations(), {
          disk: 'valuations.json',
          diskTtlMs: marketTtl(15 * 60_000, 6),
          cooldownMs: 5 * 60_000,
        })
        universeRows = Array.isArray(valuations?.rows) ? valuations.rows : Array.isArray(valuations) ? valuations : []
      }
      // 快照元信息：数据时间 + 是否是上游失败退回的旧值（如东财 push2 被限流时一直拿旧快照）
      const meta = cacheMeta.get(snapKey) || null
      const rows = mergeRows(universeRows, fmap, dividends?.map || {})
      return {
        rows,
        bySymbol: new Map(rows.map((r) => [r.symbol, r])),
        reportDate: fundamentals?.reportDate || '',
        dividendYear: dividends?.year ?? null,
        degraded,
        snapshotAt: Number(meta?.at) || 0,
        snapshotStale: Boolean(meta?.stale),
      }
    })
  }

  /**
   * 非交易时段（收盘后 / 盘前 / 周末）行情不再变化：行情类缓存 TTL 放大（默认 ×6），
   * 少打上游（尤其 push2 限流时）—— 交易时段仍按原 TTL 刷新
   */
  const marketTtl = (ms, scale = 6) => (isMarketOpen(now()) ? ms : Math.max(ms, ms * scale))

  /** 行情快照是否已陈旧：上游刷新失败退回旧缓存（stale）或快照超过 15 分钟（例如收盘后仍拿不到新快照） */
  /**
   * ETF 池（按成交额取前 40 → 技术面 / 买卖点 → 推荐优先级排序）：/api/etf 与 /api/recommend、/api/alerts 共用
   * 返回 { rows, total, degraded }；拿不到就抛（调用方决定降级）
   */
  async function loadEtfRanked(limit = 40) {
    const pool = await cached('etfList', 30 * 60_000, () => L.etfList(), { disk: 'etf-list.json', diskTtlMs: 12 * 3600_000 })
    const list = (Array.isArray(pool) ? pool : []).filter((r) => r && Number(r.price) > 0)
    if (!list.length) throw new Error('ETF 池为空')
    const degraded = list.length <= 50
    const top = [...list].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, 40)
    await annotateTech(top)
    for (const r of top) {
      if (r.chg60 == null && r.tech?.chg60 != null) r.chg60 = r.tech.chg60 // 内置池没有 f24，用日 K 算的 60 日涨幅补
    }
    const ranked = sortByRecommendation(top).slice(0, limit)
    const rows = ranked.map((r, i) => ({
      ...r,
      score: null, // ETF 没有财报与因子评分，按「时机分档 → 成交额」排
      recommendRank: i + 1,
      recommendBucket: recommendBucket(r),
      stancePriority: r.tech?.plan?.stance ? STANCE_PRIORITY[r.tech.plan.stance] ?? 9 : 9,
      kind: 'ETF',
    }))
    return { rows, total: list.length, degraded }
  }

  function snapshotIsStale(merged) {
    if (!merged) return false
    if (merged.snapshotStale) return true
    const at = Number(merged.snapshotAt) || 0
    return at > 0 && now() - at > 15 * 60_000
  }

  /**
   * 快照陈旧时：用实时批量行情（腾讯→新浪，L.liveQuotes）把「展示用」的现价 / 涨跌幅 刷成最新（收盘后即收盘价）
   * 只改返回给前端的行副本，不动快照本身（评分 / 排名 / 市场宽度仍基于原快照，响应里会带 stale 标明）
   */
  async function refreshPricesWithLive(rows) {
    const list = (Array.isArray(rows) ? rows : []).filter((r) => r && !r.nonStock && /^(sh|sz)\d{6}$/.test(String(r.symbol || '')))
    if (!list.length) return false
    try {
      const quotes = await L.liveQuotes(list.map((r) => r.symbol))
      let updated = 0
      for (const r of list) {
        const q = quotes?.[r.symbol]
        if (!q || !(Number(q.price) > 0)) continue
        r.price = Number(q.price)
        if (Number.isFinite(Number(q.changePct))) r.changePct = Number(q.changePct)
        else if (Number(q.prevClose) > 0) r.changePct = round2((Number(q.price) / Number(q.prevClose) - 1) * 100)
        updated += 1
      }
      return updated > 0
    } catch {
      return false
    }
  }

  /** 日 K（内存 60s + 磁盘 2h），返回 bars 数组 */
  async function klineOf(symbol) {
    const k = await cached(`kline:${symbol}:250`, T.kline, () => L.kline(symbol, 250), {
      disk: `kline-${symbol}.json`,
      diskTtlMs: T.klineDisk,
    })
    return Array.isArray(k?.bars) ? k.bars : []
  }

  /** 一只股票的「买卖点摘要」（列表用：比 /api/stock 轻，只带计划需要的字段） */
  async function techOf(symbol) {
    try {
      const bars = await klineOf(symbol)
      const t = analyzeTechnicals(bars)
      if (!t.ok) return { ok: false, reason: t.reason }
      return {
        ok: true,
        trend: t.trend,
        trendLabel: t.trendLabel,
        bias: t.bias,
        biasLabel: t.biasLabel,
        biasScore: t.biasScore,
        rsi: t.rsi,
        chg60: t.chg60,
        ma: t.ma,
        boll: t.boll,
        levels: t.levels,
        signals: t.signals.slice(0, 5).map((x) => ({ level: x.level, title: x.title })),
        plan: buildTradePlan(t),
      }
    } catch {
      return null
    }
  }

  /**
   * 并发给列表里的每一行补 tech（K 线挂了就把该行的 tech 置 null，不影响整页）
   * 并发压到 2 并留一点间隔：push2his 也有 IP 限流，60 只一次性打完容易被拒连；
   * K 线本身有内存 60s + 磁盘 2h 缓存，第二次筛选不会再打上游。
   */
  async function annotateTech(rows, concurrency = 2) {
    let cursor = 0
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const worker = async () => {
      while (cursor < rows.length) {
        const row = rows[cursor++]
        if (!row || row.missing) continue
        row.tech = await techOf(row.symbol)
        await sleep(60)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, rows.length)) }, worker))
    return rows
  }

  return async function stockApi(req, res, next) {
    let url
    try {
      url = new URL(req.url || '/', 'http://localhost')
    } catch {
      return next ? next() : undefined
    }
    const pathname = url.pathname

    // 手机端 APK 下载（不是 /api/*，所以要在「非 /api 交给下一个中间件」之前处理）
    if (pathname === '/apk' || pathname === '/apk/stock-watch.apk') {
      let stat = null
      try {
        stat = fs.statSync(APK_FILE)
      } catch {
        stat = null
      }
      if (!stat || !stat.isFile()) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: 'APK 还没构建：在 stock 目录执行 node scripts/build-apk.mjs' }))
        return undefined
      }
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/vnd.android.package-archive')
      res.setHeader('Content-Length', String(stat.size))
      res.setHeader('Content-Disposition', 'attachment; filename="stock-watch.apk"')
      res.setHeader('Cache-Control', 'no-store')
      if (String(req.method || 'GET').toUpperCase() === 'HEAD') return res.end()
      return fs.createReadStream(APK_FILE).pipe(res)
    }

    if (!pathname.startsWith('/api/')) return next ? next() : undefined

    const send = (status, body) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(body))
    }
    const method = String(req.method || 'GET').toUpperCase()
    const stateWrite = pathname === '/api/state' && (method === 'PUT' || method === 'POST')
    if (method !== 'GET' && method !== 'HEAD' && !stateWrite) {
      return send(405, { ok: false, error: '只支持 GET' })
    }

    try {
      // ---- 账本持久化（PostgreSQL）----
      if (pathname === '/api/state' && stateWrite) {
        let raw = null
        try {
          raw = await readJsonBody(req, STATE_BODY_LIMIT)
        } catch (e) {
          return send(e?.status || 400, { ok: false, error: e?.message || '请求体读取失败' })
        }
        const incoming = raw && typeof raw === 'object' && raw.state && typeof raw.state === 'object' ? raw.state : raw
        const recognizable =
          incoming && typeof incoming === 'object' &&
          (Array.isArray(incoming.predictions) || Array.isArray(incoming.strategyHistory) || !!incoming.strategy || Array.isArray(incoming.paperTrades) || Array.isArray(incoming.watchlist))
        if (!recognizable) return send(400, { ok: false, error: '请求体里没有可识别的账本字段（strategy / predictions / watchlist / paperTrades…）' })
        const store = await getStateStore()
        if (!store) return send(503, { ok: false, error: pgError || 'PostgreSQL 未配置或连不上，账本无法保存（不会存到浏览器）' })
        const doc = normalizeState(incoming)
        let saved = null
        try {
          saved = await store.save(doc)
        } catch (e) {
          return send(503, { ok: false, error: `账本写入 PostgreSQL 失败：${e?.message || e}` })
        }
        return send(200, {
          ok: true,
          rev: saved.rev,
          updatedAt: saved.updatedAt || now(),
          counts: {
            predictions: doc.predictions.length,
            watchlist: doc.watchlist.length,
            paperTrades: doc.paperTrades.length,
            paperOrders: doc.paperOrders.length,
            paperSnapshots: doc.paperSnapshots.length,
            strategyVersion: doc.strategy.version,
          },
        })
      }

      if (pathname === '/api/state') {
        const store = await getStateStore()
        if (!store) {
          return send(200, { ok: true, available: false, error: pgDisabled ? 'PostgreSQL 已禁用' : pgError || 'PostgreSQL 未配置或连不上', state: null, rev: 0, updatedAt: 0 })
        }
        let row = null
        try {
          row = await store.load()
        } catch (e) {
          pgStore = null
          pgFailedAt = now()
          pgError = String(e?.message || e || 'PostgreSQL 读取失败')
          return send(200, { ok: true, available: false, error: pgError, state: null, rev: 0, updatedAt: 0 })
        }
        return send(200, { ok: true, available: true, state: row ? row.doc : null, rev: row?.rev || 0, updatedAt: row?.updatedAt || 0 })
      }

      if (pathname === '/api/market') {
        const [indices, merged] = await Promise.all([
          // 指数来自 push2：被限流时不该拖垮整个市场概览（宽度统计来自财报/估值表，照常可用）
          cached('indices', marketTtl(T.indices, 10), () => L.indices(), { disk: 'indices.json', diskTtlMs: marketTtl(60_000, 10) }).catch(() => []),
          loadMerged(),
        ])
        return send(200, {
          ok: true,
          indices: Array.isArray(indices) ? indices : [],
          breadth: computeBreadth(merged.rows),
          reportDate: merged.reportDate,
          stale: snapshotIsStale(merged),
          snapshotAt: merged.snapshotAt || 0,
          updatedAt: now(),
        })
      }

      if (pathname === '/api/screen') {
        const strategy = strategyFromQuery(url.searchParams)
        const limit = Math.round(clamp(Number(url.searchParams.get('limit') ?? 60), 1, 200))
        const merged = await loadMerged()
        const { matched, rows: scored } = screenRows(merged.rows, strategy, { limit: Math.max(limit, 60), now: now() })
        await annotateTech(scored)
        // 推荐优先级排序：时机可执行性（回踩到位 > 等回踩 > 等突破 > 震荡超跌 > 观望）→ 同档按评分降序
        const ranked = sortByRecommendation(scored).slice(0, limit)
        const rows = ranked.map((r, i) => ({
          ...r,
          recommendRank: i + 1,
          recommendBucket: recommendBucket(r),
          stancePriority: r.tech?.plan?.stance ? STANCE_PRIORITY[r.tech.plan.stance] ?? 9 : 9,
        }))
        // 快照陈旧（东财批量快照被限流 / 收盘后拿不到新快照）→ 用实时批量行情把展示价格刷成最新
        const stale = snapshotIsStale(merged)
        const priceRefreshed = stale ? await refreshPricesWithLive(rows) : false
        return send(200, {
          ok: true,
          total: merged.rows.length,
          matched,
          rows,
          sort: 'recommendation-priority',
          reportDate: merged.reportDate,
          dividendYear: merged.dividendYear,
          degraded: !!merged.degraded,
          stale,
          snapshotAt: merged.snapshotAt || 0,
          priceRefreshed,
          updatedAt: now(),
        })
      }

      // 综合推荐（2027-01-04 用户：「我不仅仅买股票，ETF 也要给我推荐，综合推荐进来」）
      // A 股候选（因子打分） + ETF 池（技术面买卖点）→ 按推荐优先级合并：先看时机桶，同一桶 A 股（评分）与 ETF（成交额）交替排
      if (pathname === '/api/recommend') {
        const strategy = strategyFromQuery(url.searchParams)
        const limit = Math.round(clamp(Number(url.searchParams.get('limit') ?? 30), 1, 80))
        const stockLimit = Math.round(clamp(Number(url.searchParams.get('stocks') ?? 40), 1, 200))
        const merged = await loadMerged()
        const { rows: scored } = screenRows(merged.rows, strategy, { limit: Math.max(stockLimit, 60), now: now() })
        await annotateTech(scored)
        const rankedStocks = sortByRecommendation(scored).slice(0, stockLimit)
        const stale = snapshotIsStale(merged)
        const priceRefreshed = stale ? await refreshPricesWithLive(rankedStocks) : false
        let etfRes = { rows: [], total: 0, degraded: false, error: '' }
        try {
          etfRes = await loadEtfRanked(20)
        } catch (e) {
          etfRes = { rows: [], total: 0, degraded: false, error: String(e?.message || e || 'ETF 池获取失败') }
        }
        const stocks = rankedStocks.map((r) => ({ ...r, kind: r.kind || 'A股' }))
        const mergedRows = mergeRecommendations(stocks, etfRes.rows, { limit })
        const rows = mergedRows.map((r, i) => ({
          ...r,
          recommendRank: i + 1,
          recommendBucket: recommendBucket(r),
          stancePriority: r.tech?.plan?.stance ? STANCE_PRIORITY[r.tech.plan.stance] ?? 9 : 9,
          kind: String(r.kind || '').includes('ETF') ? 'ETF' : 'A股',
        }))
        return send(200, {
          ok: true,
          total: merged.rows.length,
          matched: scored.length,
          rows,
          counts: { stock: stocks.length, etf: etfRes.rows.length, merged: rows.length },
          etfDegraded: !!etfRes.degraded,
          etfError: etfRes.error || '',
          degraded: !!merged.degraded,
          stale,
          snapshotAt: merged.snapshotAt || 0,
          priceRefreshed,
          strategyVersion: strategy.version,
          updatedAt: now(),
        })
      }

      // 买卖点提醒（手机 APK 轮询 / 页面「今日操作指引」）：写成能照着做的指引
      // 只用账本里的策略（PG）+ 实时价 + 模拟账户持仓，口径与模拟盘完全一致（费用门槛 / checkAutoSell 同一套）
      if (pathname === '/api/alerts') {
        const store = await getStateStore()
        let doc = null
        if (store) {
          try {
            doc = (await store.load())?.doc || null
          } catch {
            doc = null
          }
        }
        const strategy = doc?.strategy || strategyFromQuery(url.searchParams)
        const limit = Math.round(clamp(Number(url.searchParams.get('limit') ?? 60), 1, 200))
        const merged = await loadMerged()
        const { rows: scored } = screenRows(merged.rows, strategy, { limit: Math.max(limit, 60), now: now() })
        await annotateTech(scored)
        const ranked = sortByRecommendation(scored).slice(0, limit)
        // 快照陈旧 → 展示价用实时行情刷成最新（否则“到位了没到位”判不准）
        const stale = snapshotIsStale(merged)
        const priceRefreshed = stale ? await refreshPricesWithLive(ranked) : false
        // ETF 也进「今日操作指引」（用户 2027-01-04：不只买股票，ETF 也要推荐）
        let etfRows = []
        try {
          etfRows = (await loadEtfRanked(20)).rows
        } catch {
          etfRows = []
        }
        const alertRows = [...ranked.map((r) => ({ ...r, kind: 'A股' })), ...etfRows]

        const trades = Array.isArray(doc?.paperTrades) ? doc.paperTrades : []
        const orders = Array.isArray(doc?.paperOrders) ? doc.paperOrders : []
        const book = buildPaperBook(trades)
        const holdings = book.positions.filter((p) => p.shares > 0).map((p) => ({ symbol: p.symbol, name: p.name, shares: p.shares, avgCost: p.avgCost }))
        const capital = Number(doc?.paperSim?.capitalTotal) || 0
        // 持仓用实时批量行情（腾讯→新浪），拿不到就用快照价兜底
        let quotes = {}
        if (holdings.length) {
          const syms = holdings.map((h) => h.symbol)
          try {
            const live = await cached(`live:${[...syms].sort().join(',')}`, 2_000, () => L.liveQuotes(syms))
            quotes = live || {}
          } catch {
            quotes = {}
          }
          for (const h of holdings) {
            if (!(Number(quotes?.[h.symbol]?.price) > 0)) {
              const r = merged.bySymbol.get(h.symbol)
              if (r && Number(r.price) > 0) quotes[h.symbol] = { symbol: h.symbol, name: r.name, price: Number(r.price), changePct: r.changePct ?? null }
            }
          }
        }
        const items = collectAlerts({ rows: alertRows, holdings, quotes, orders, capital, now: now() })
        const session = marketSession(now())
        return send(200, {
          ok: true,
          at: now(),
          marketOpen: isMarketOpen(now()),
          session: session.label,
          canOrder: !!session.canOrder,
          counts: {
            total: items.length,
            buy: items.filter((x) => x.type === 'buy').length,
            sell: items.filter((x) => x.type === 'sell').length,
            etf: items.filter((x) => x.asset === 'ETF').length,
          },
          universe: { stock: ranked.length, etf: etfRows.length },
          holdings: holdings.map((h) => ({ symbol: h.symbol, name: h.name, shares: h.shares, avgCost: h.avgCost, price: Number(quotes?.[h.symbol]?.price) || null })),
          capital,
          items,
          stale,
          priceRefreshed,
          updatedAt: now(),
        })
      }

      if (pathname === '/api/quotes') {
        const symbols = [
          ...new Set(
            String(url.searchParams.get('symbols') || '')
              .split(',')
              .map((s) => normalizeSymbol(s))
              .filter(isSymbol)
          ),
        ]
        if (!symbols.length) return send(200, { ok: true, rows: [], reportDate: '', updatedAt: now() })
        const merged = await loadMerged()
        const strategy = strategyFromQuery(url.searchParams)
        const rows = await Promise.all(
          symbols.map(async (sym) => {
            const row = merged.bySymbol.get(sym)
            if (row) return { ...row, score: scoreRow(row, strategy.weights), kind: 'A股' }
            // 非 A 股（沪深基金 / 上金所现货）：没有财报与因子评分，用单只行情兜底（只做行情 + 技术面 / 买卖点）
            try {
              const q = await cached(`quote:${sym}`, T.quote, () => L.quote(sym))
              if (q && q.price > 0) {
                return {
                  symbol: sym,
                  code: codeOf(sym),
                  name: q.name,
                  price: q.price,
                  changePct: q.changePct,
                  pe: q.pe,
                  peTTM: q.pe,
                  pb: q.pb,
                  marketCap: q.marketCap,
                  floatCap: q.floatCap,
                  industry: '',
                  roe: null,
                  eps: null,
                  ocfPerShare: null,
                  divYield: null,
                  chg60: null,
                  listDate: q.listDate ?? null,
                  score: null,
                  kind: isSgeSymbol(sym) || !/^(sh|sz)/.test(sym) ? kindOfSymbol(sym) : '基金',
                  nonStock: true,
                }
              }
            } catch {
              /* 兜底也失败就走 missing */
            }
            return { symbol: sym, code: codeOf(sym), name: '', missing: true }
          })
        )
        // 模拟账户 / 自选行情只要价格时可带 tech=0 跳过 K 线注释（省请求）
        if (url.searchParams.get('tech') !== '0') await annotateTech(rows)
        // 快照陈旧 → 展示价格用实时批量行情刷新（模拟账户 / 自选拿到的就是最新价 / 收盘价）
        const stale = snapshotIsStale(merged)
        const priceRefreshed = stale ? await refreshPricesWithLive(rows) : false
        // dataTime = 行情数据时间：陈旧时展示价已用实时行情刷新 → 用当前时间；否则用快照时间
        const dataTime = priceRefreshed ? now() : merged.snapshotAt || now()
        return send(200, { ok: true, rows, reportDate: merged.reportDate, stale, snapshotAt: merged.snapshotAt || 0, priceRefreshed, dataTime, updatedAt: now() })
      }

      if (pathname === '/api/stock') {
        const symbol = normalizeSymbol(url.searchParams.get('symbol'))
        if (!symbol || !isSymbol(symbol)) return send(400, { ok: false, error: '股票代码格式不对，例：sh600519' })
        const code = codeOf(symbol)
        const strategy = strategyFromQuery(url.searchParams)
        const merged = await loadMerged().catch(() => null)
        const mergedRow = merged?.bySymbol?.get(symbol) || null
        const [quote, klineRes, announcements] = await Promise.all([
          cached(`quote:${symbol}`, T.quote, () => L.quote(symbol)).catch(() => null),
          cached(`kline:${symbol}:250`, T.kline, () => L.kline(symbol, 250), { disk: `kline-${symbol}.json`, diskTtlMs: T.klineDisk }).catch((e) => ({ error: e })),
          // 公告只对 A 股取（指数 / 基金 / 现货 / 港股 / 美股 的 6 位代码会串到别的公司）
          mergedRow ? cached(`ann:${code}`, T.announcements, () => L.announcements(code)).catch(() => []) : Promise.resolve([]),
        ])
        const bars = Array.isArray(klineRes?.bars) ? klineRes.bars : []
        // 行情拿到了、但 K 线拿不到（东财限流 + 该标的没有备用日 K，如黄金9999）→ 降级为只展示行情，不整页报错
        if (!quote && !bars.length) throw klineRes?.error || new Error('行情与 K 线都取不到')
        const tech = analyzeTechnicals(bars)
        if (tech.ok) tech.plan = buildTradePlan(tech)
        const row = mergedRow
        const base =
          row ||
          (quote
            ? {
                symbol,
                code,
                name: quote.name,
                industry: '',
                price: quote.price,
                changePct: quote.changePct,
                pe: quote.pe,
                peTTM: quote.pe,
                pb: quote.pb,
                marketCap: quote.marketCap,
                chg60: null,
                chgYTD: null,
                listDate: quote.listDate,
                roe: quote.roe,
                grossMargin: quote.grossMargin,
                revenueGrowth: quote.revenueGrowth,
                profitGrowth: quote.profitGrowth,
                eps: null,
                ocfPerShare: null,
                divYield: null,
                netProfit: null,
              }
            : null)
        return send(200, {
          ok: true,
          symbol,
          name: quote?.name || row?.name || klineRes?.name || '',
          quote: quote || null,
          row: base,
          nonStock: !row, // 基金 / 现货 / 指数 / 港股 / 美股：没有财报，不出因子评分
          kind: row ? 'A股' : /^(sh|sz)/.test(symbol) ? '基金' : kindOfSymbol(symbol),
          score: row ? scoreRow(row, strategy.weights) : null,
          tech,
          kline: bars.slice(-120),
          announcements: Array.isArray(announcements) ? announcements : [],
          reportDate: merged?.reportDate || '',
          updatedAt: now(),
        })
      }

      if (pathname === '/api/etf') {
        // ETF 池：东财 ETF 板块按成交额降序取前 40 只，补技术面 / 买卖点，再按推荐优先级排序（时机 → 成交额）
        const limit = Math.round(clamp(Number(url.searchParams.get('limit') ?? 30), 1, 60))
        let res = null
        try {
          res = await loadEtfRanked(limit)
        } catch {
          return send(502, { ok: false, error: 'ETF 池获取失败（东财 ETF 接口与新浪备用行情都不可用）' })
        }
        return send(200, {
          ok: true,
          total: res.total,
          rows: res.rows,
          degraded: res.degraded,
          source: res.degraded ? 'seed+sina' : 'eastmoney',
          sort: 'recommendation-priority',
          updatedAt: now(),
        })
      }

      if (pathname === '/api/live') {
        // 轻量实时行情：模拟账户 / 顶部指数条每 5 秒轮询；内存缓存 2 秒，去重并发
        const symbols = [
          ...new Set(
            String(url.searchParams.get('symbols') || '')
              .split(',')
              .map((s) => normalizeSymbol(s))
              .filter(isSymbol)
          ),
        ].slice(0, 80)
        if (!symbols.length) return send(400, { ok: false, error: '股票代码格式不对' })
        const key = `live:${[...symbols].sort().join(',')}`
        const quotes = await cached(key, 2_000, () => L.liveQuotes(symbols))
        if (!quotes || !Object.keys(quotes).length) return send(502, { ok: false, error: '实时行情获取失败' })
        return send(200, { ok: true, quotes, marketOpen: isMarketOpen(now()), updatedAt: now() })
      }

      if (pathname === '/api/backtest') {
        const symbols = [
          ...new Set(
            String(url.searchParams.get('symbols') || '')
              .split(',')
              .map((s) => normalizeSymbol(s))
              .filter(isSymbol)
          ),
        ].slice(0, 20)
        if (!symbols.length) return send(400, { ok: false, error: '股票代码格式不对' })
        const horizonDays = Math.round(clamp(Number(url.searchParams.get('horizon') ?? 20), 5, 60))
        const pendingDays = Math.round(clamp(Number(url.searchParams.get('pending') ?? 5), 1, 10))
        const merged = await loadMerged().catch(() => null)
        const perSymbol = []
        const allTrades = []
        for (const sym of symbols) {
          const name = merged?.bySymbol?.get(sym)?.name || ''
          try {
            const bars = await klineOf(sym)
            const res = runBacktest(bars, { horizonDays, pendingDays })
            perSymbol.push({ symbol: sym, name, summary: res.summary, trades: res.trades.length })
            for (const t of res.trades) {
              const lastLeg = t.legs[t.legs.length - 1]
              allTrades.push({
                symbol: sym,
                name,
                signalDate: t.signalDate,
                stance: t.stance,
                stanceLabel: t.stanceLabel,
                entryDate: t.entryDate,
                entryPrice: t.entryPrice,
                exitDate: t.exitDate,
                exitPrice: lastLeg?.price ?? t.entryPrice,
                days: t.days,
                exitReason: t.exitReason,
                halfDone: t.halfDone,
                retPct: t.retPct,
                pnl: t.pnl,
              })
            }
          } catch (e) {
            perSymbol.push({ symbol: sym, name, error: e?.message || 'K 线获取失败', summary: summarizeBacktest([]), trades: 0 })
          }
        }
        allTrades.sort((a, b) => (a.entryDate < b.entryDate ? 1 : a.entryDate > b.entryDate ? -1 : 0))
        const summary = summarizeBacktest(allTrades)
        let benchmark = null
        try {
          const idxBars = await klineOf('sh000001')
          if (allTrades.length) {
            const startDate = allTrades.reduce((m, t) => (t.entryDate < m ? t.entryDate : m), allTrades[0].entryDate)
            const endDate = allTrades.reduce((m, t) => (t.exitDate > m ? t.exitDate : m), allTrades[0].exitDate)
            benchmark = benchmarkReturn(idxBars, startDate, endDate)
          } else if (idxBars.length >= 2) {
            benchmark = benchmarkReturn(idxBars, idxBars[0].date, idxBars[idxBars.length - 1].date)
          }
        } catch {
          benchmark = null
        }
        return send(200, {
          ok: true,
          horizonDays,
          pendingDays,
          symbols,
          perSymbol,
          trades: allTrades.slice(0, 120),
          summary,
          benchmark,
          verdict: backtestVerdict(summary, benchmark),
          updatedAt: now(),
        })
      }

      if (pathname === '/api/kline') {
        const symbol = normalizeSymbol(url.searchParams.get('symbol'))
        if (!symbol || !isSymbol(symbol)) return send(400, { ok: false, error: '股票代码格式不对' })
        const limit = Math.round(clamp(Number(url.searchParams.get('limit') ?? 250), 30, 1000))
        const k = await cached(`kline:${symbol}:${limit}`, T.kline, () => L.kline(symbol, limit))
        return send(200, { ok: true, symbol, name: k?.name || '', bars: k?.bars || [], updatedAt: now() })
      }

      if (pathname === '/api/search') {
        const qRaw = String(url.searchParams.get('q') || '').trim()
        const q = qRaw.toLowerCase()
        if (!q) return send(200, { ok: true, rows: [] })
        const merged = await loadMerged().catch(() => null)
        const hits = []
        for (const r of merged?.rows || []) {
          const codeHit = r.code.startsWith(q)
          const nameHit = r.name.toLowerCase().includes(q)
          if (!codeHit && !nameHit) continue
          hits.push({ rank: r.code === q ? 0 : codeHit ? 1 : 2, r })
        }
        hits.sort((a, b) => a.rank - b.rank || (Number(b.r.marketCap) || 0) - (Number(a.r.marketCap) || 0))
        const rows = hits.slice(0, 12).map(({ r }) => ({
          symbol: r.symbol,
          code: r.code,
          name: r.name,
          industry: r.industry,
          price: r.price,
          changePct: r.changePct,
          kind: 'A股',
        }))

        // 东财 suggest：基金（黄金ETF等）/ 上金所现货（黄金9999 = sgeAU9999）/ 指数 —— 非 A 股也能搜到
        const seen = new Set(rows.map((r) => r.symbol))
        try {
          const extra = await cached(`suggest:${q}`, 60_000, () => L.suggest(qRaw))
          for (const s of extra || []) {
            if (!s || !s.symbol || seen.has(s.symbol) || rows.length >= 16) continue
            seen.add(s.symbol)
            rows.push({ symbol: s.symbol, code: s.code, name: s.name, industry: '', price: null, changePct: null, kind: s.kind })
          }
        } catch {
          /* suggest 挂了不影响 A 股搜索 */
        }
        return send(200, { ok: true, rows })
      }

      return next ? next() : undefined
    } catch (e) {
      return send(502, { ok: false, error: e?.message || '上游数据获取失败' })
    }
  }
}
