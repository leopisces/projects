// 东方财富公开数据接口：抓取 + 解析（服务端用，node:test 用注入的 fetchImpl 测试）
//
// 全部是公开的网页接口（行情、业绩报表、分红送配、公告），不需要 Key；
// 上游随时可能改字段，所以解析一律「缺字段给 null，不抛错」，只有拿不到数据才报错。

import { inferMarket, normalizeSymbol, secidOf, codeOf, marketOf } from '../src/lib/codes.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const HEADERS = {
  'User-Agent': UA,
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://quote.eastmoney.com/',
}

export const A_SHARE_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23' // 深主板 / 创业板 / 沪主板 / 科创板

const SNAPSHOT_FIELDS =
  'f2,f3,f5,f6,f8,f9,f12,f13,f14,f20,f21,f23,f24,f25,f26,f37,f62,f100,f113,f114,f115,f221'

const KLINE_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'

// ---------- 基础工具 ----------

export async function fetchJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 8000, headers = {} } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('没有可用的 fetch')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: { ...HEADERS, ...headers } })
    if (!res || !res.ok) throw new Error(`上游返回 ${res?.status ?? '空响应'}`)
    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('上游返回的不是 JSON')
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('上游请求超时')
    throw e instanceof Error ? e : new Error(String(e))
  } finally {
    clearTimeout(timer)
  }
}

export async function runPool(items, limit, worker) {
  const list = [...items]
  const size = Math.max(1, Math.min(limit, list.length || 1))
  let cursor = 0
  const runners = Array.from({ length: Math.min(size, list.length) }, async () => {
    while (cursor < list.length) {
      const i = cursor++
      await worker(list[i], i)
    }
  })
  await Promise.all(runners)
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// push2 系列接口有几个镜像域名：主站被限流/拒连时换一个（模块级记住上次成功的 host）
export const PUSH2_HOSTS = ['push2.eastmoney.com', '82.push2.eastmoney.com', 'push2delay.eastmoney.com']
export const PUSH2HIS_HOSTS = ['push2his.eastmoney.com', '1.push2his.eastmoney.com', '82.push2his.eastmoney.com']
let preferredPush2Host = PUSH2_HOSTS[0]
let preferredPush2HisHost = PUSH2HIS_HOSTS[0]

function isClientError(e) {
  return /^上游返回 4\d\d/.test(String(e?.message || ''))
}

async function fetchWithHosts(pathAndQuery, { hosts, preferred, setPreferred, fetchImpl, timeoutMs, rounds = 2, pauseMs = 300 }) {
  let lastErr
  for (let round = 0; round < rounds; round++) {
    const order = [preferred, ...hosts.filter((h) => h !== preferred)]
    for (const host of order) {
      try {
        const json = await fetchJson(`https://${host}${pathAndQuery}`, { fetchImpl, timeoutMs })
        setPreferred(host)
        return json
      } catch (e) {
        lastErr = e
        if (isClientError(e)) throw e
      }
    }
    if (round + 1 < rounds) await delay(pauseMs * (round + 1))
  }
  throw lastErr
}

/** push2 实时行情类接口（自动换 host + 重试） */
export function fetchPush2(pathAndQuery, opts = {}) {
  return fetchWithHosts(pathAndQuery, {
    hosts: opts.hosts || PUSH2_HOSTS,
    preferred: preferredPush2Host,
    setPreferred: (h) => {
      preferredPush2Host = h
    },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  })
}

/** push2his 历史 K 线接口（自动换 host + 重试） */
export function fetchPush2His(pathAndQuery, opts = {}) {
  return fetchWithHosts(pathAndQuery, {
    hosts: opts.hosts || PUSH2HIS_HOSTS,
    preferred: preferredPush2HisHost,
    setPreferred: (h) => {
      preferredPush2HisHost = h
    },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  })
}

/** 东财数据中心接口（单 host，网络失败重试 3 次） */
export async function fetchDatacenter(pathAndQuery, { fetchImpl, timeoutMs = 15000, attempts = 3 } = {}) {
  let lastErr
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchJson(`https://datacenter-web.eastmoney.com${pathAndQuery}`, {
        fetchImpl,
        timeoutMs,
        headers: { Referer: 'https://data.eastmoney.com/' },
      })
    } catch (e) {
      lastErr = e
      if (isClientError(e)) throw e
      if (i + 1 < attempts) await delay(400 * (i + 1))
    }
  }
  throw lastErr
}

function numOrNull(v) {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim()
  if (!s || s === '-' || s === '--') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function cleanText(v) {
  const s = String(v ?? '').trim()
  return s === '-' || s === '--' ? '' : s
}

function diffList(json) {
  const diff = json?.data?.diff
  if (Array.isArray(diff)) return diff
  if (diff && typeof diff === 'object') return Object.values(diff)
  return []
}

// ---------- 全市场快照（行情 + 估值 + 市值 + 上市日期） ----------

export function parseClistRow(raw) {
  const code = String(raw?.f12 ?? '').trim()
  if (!/^\d{6}$/.test(code)) return null
  const market = inferMarket(code)
  if (!market) return null // 北交所（4/8/920）不在选股范围内
  return {
    code,
    symbol: market + code,
    market,
    name: cleanText(raw.f14),
    price: numOrNull(raw.f2),
    changePct: numOrNull(raw.f3),
    volume: numOrNull(raw.f5),
    amount: numOrNull(raw.f6),
    turnover: numOrNull(raw.f8),
    pe: numOrNull(raw.f9),
    peTTM: numOrNull(raw.f114),
    peStatic: numOrNull(raw.f115),
    pb: numOrNull(raw.f23),
    marketCap: numOrNull(raw.f20),
    floatCap: numOrNull(raw.f21),
    chg60: numOrNull(raw.f24),
    chgYTD: numOrNull(raw.f25),
    listDate: numOrNull(raw.f26),
    roeSnapshot: numOrNull(raw.f37),
    mainNet: numOrNull(raw.f62),
    industry: cleanText(raw.f100),
    bpsSnapshot: numOrNull(raw.f113),
    reportDate: numOrNull(raw.f221),
  }
}

/**
 * 批量拉全市场快照（行情 + 估值 + 市值 + 上市日期）
 * 用 ulist.np/get 按 secid 分批（每批 400 只，约 15 次请求），比 clist 翻 56 页稳得多、也不容易被限流。
 */
export async function fetchSnapshots(symbols, { fetchImpl, chunkSize = 400, concurrency = 2, delayMs = 120, timeoutMs = 12000 } = {}) {
  const list = [...new Set((Array.isArray(symbols) ? symbols : []).map((s) => normalizeSymbol(s)).filter(Boolean))]
  if (!list.length) return []
  const chunks = []
  for (let i = 0; i < list.length; i += chunkSize) chunks.push(list.slice(i, i + chunkSize))
  const rows = []
  let cursor = 0
  let aborted = false // 第一个分片失败就停（限流时别把剩余分片再打一遍：13 片 × 3 镜像 × 2 轮 = 78 次会把自己越限越死）
  let firstErr = null
  const worker = async () => {
    while (cursor < chunks.length && !aborted) {
      const chunk = chunks[cursor++]
      const secids = chunk.map((s) => `${s.startsWith('sh') ? 1 : 0}.${s.slice(2)}`).join(',')
      try {
        const json = await fetchPush2(`/api/qt/ulist.np/get?fltt=2&invt=2&secids=${secids}&fields=${SNAPSHOT_FIELDS}`, { fetchImpl, timeoutMs })
        for (const raw of diffList(json)) {
          const row = parseClistRow(raw)
          if (row) rows.push(row)
        }
      } catch (e) {
        aborted = true
        if (!firstErr) firstErr = e
        return
      }
      if (delayMs > 0) await delay(delayMs)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker))
  if (firstErr) throw firstErr
  const map = new Map()
  for (const r of rows) if (!map.has(r.code)) map.set(r.code, r)
  return [...map.values()]
}

// ---------- 全市场估值表（datacenter，push2 被限流时的兜底数据源） ----------

/** 最近 7 个工作日（倒序）—— 估值表按交易日发布，从今天往回试 */
export function marketDateCandidates(now = new Date()) {
  const out = []
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const pad = (n) => String(n).padStart(2, '0')
  while (out.length < 7) {
    const day = d.getDay()
    if (day !== 0 && day !== 6) out.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
    d.setDate(d.getDate() - 1)
  }
  return out
}

export function parseValuationRow(r) {
  const code = String(r?.SECURITY_CODE ?? '').trim()
  if (!/^\d{6}$/.test(code)) return null
  const market = inferMarket(code)
  if (!market) return null
  // 估值表的 PE_TTM 列与行情接口的口径不一致（实测会明显偏低，疑似年化），PE_LAR 与行情接口的 PE(TTM) 吻合
  const pe = numOrNull(r.PE_LAR) ?? numOrNull(r.PE_TTM)
  return {
    code,
    symbol: market + code,
    market,
    name: cleanText(r.SECURITY_NAME_ABBR),
    price: numOrNull(r.CLOSE_PRICE),
    changePct: numOrNull(r.CHANGE_RATE),
    pe,
    peTTM: pe,
    peStatic: null,
    pb: numOrNull(r.PB_MRQ),
    marketCap: numOrNull(r.TOTAL_MARKET_CAP),
    floatCap: numOrNull(r.NOTLIMITED_MARKETCAP_A),
    industry: cleanText(r.BOARD_NAME),
    chg60: null,
    chgYTD: null,
    listDate: null,
    turnover: null,
    amount: null,
    tradeDate: String(r.TRADE_DATE || '').slice(0, 10),
  }
}

/**
 * 全市场估值快照（收盘价 / 涨跌幅 / PE_TTM / PB / 市值 / 行业）
 * 只有 datacenter-web 一个 host，不会被 push2 的限流影响；缺「60 日涨幅」「上市日期」。
 */
export async function fetchValuations({ fetchImpl, pageSize = 500, concurrency = 4, timeoutMs = 20000 } = {}) {
  const cols = 'SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_NAME,TRADE_DATE,CLOSE_PRICE,CHANGE_RATE,TOTAL_MARKET_CAP,NOTLIMITED_MARKETCAP_A,PE_TTM,PE_LAR,PB_MRQ'
  const pathFor = (date, pn) =>
    `/api/data/v1/get?reportName=RPT_VALUEANALYSIS_DET&columns=${cols}&pageNumber=${pn}&pageSize=${pageSize}&sortColumns=TRADE_DATE&sortTypes=-1&filter=${encodeURIComponent(`(TRADE_DATE='${date}')`)}`

  let tradeDate = ''
  let first = null
  for (const date of marketDateCandidates()) {
    const j = await fetchDatacenter(pathFor(date, 1), { fetchImpl, timeoutMs })
    if (Number(j?.result?.count || 0) > 1000) {
      tradeDate = date
      first = j
      break
    }
  }
  if (!tradeDate) throw new Error('取不到最新估值表（可能连着几天没有新数据）')

  const pages = Math.min(40, Math.max(1, Number(first?.result?.pages) || 1))
  const rows = [...(first?.result?.data || [])]
  const rest = []
  for (let pn = 2; pn <= pages; pn++) rest.push(pn)
  await runPool(rest, concurrency, async (pn) => {
    const j = await fetchDatacenter(pathFor(tradeDate, pn), { fetchImpl, timeoutMs })
    rows.push(...(j?.result?.data || []))
  })
  const map = new Map()
  for (const r of rows) {
    const row = parseValuationRow(r)
    if (row && !map.has(row.code)) map.set(row.code, row)
  }
  return { tradeDate, rows: [...map.values()] }
}

// ---------- 财报主要指标（业绩报表：ROE / 毛利率 / 增速 / 每股经营现金流） ----------

export function parseFundamentalRow(r) {
  const code = String(r?.SECURITY_CODE ?? '').trim()
  if (!/^\d{6}$/.test(code)) return null
  return {
    code,
    reportDate: String(r.REPORTDATE || '').slice(0, 10),
    noticeDate: String(r.NOTICE_DATE || '').slice(0, 10),
    roe: numOrNull(r.WEIGHTAVG_ROE),
    revenueGrowth: numOrNull(r.YSTZ),
    profitGrowth: numOrNull(r.SJLTZ),
    ocfPerShare: numOrNull(r.MGJYXJJE),
    grossMargin: numOrNull(r.XSMLL),
    eps: numOrNull(r.BASIC_EPS),
    bps: numOrNull(r.BPS),
    netProfit: numOrNull(r.PARENT_NETPROFIT),
    revenue: numOrNull(r.TOTAL_OPERATE_INCOME),
    industry: cleanText(r.BOARD_NAME),
  }
}

export async function fetchFundamentals({ fetchImpl, pageSize = 500, maxPages = 30, concurrency = 4, timeoutMs = 15000 } = {}) {
  const cols =
    'SECURITY_CODE,SECURITY_NAME_ABBR,REPORTDATE,NOTICE_DATE,WEIGHTAVG_ROE,YSTZ,SJLTZ,MGJYXJJE,XSMLL,BASIC_EPS,BPS,PARENT_NETPROFIT,TOTAL_OPERATE_INCOME,BOARD_NAME'

  // 1) 最新报告期
  const probe = await fetchDatacenter(
    `/api/data/v1/get?reportName=RPT_LICO_FN_CPD&columns=REPORTDATE&pageNumber=1&pageSize=1&sortColumns=REPORTDATE&sortTypes=-1`,
    { fetchImpl, timeoutMs }
  )
  const reportDate = String(probe?.result?.data?.[0]?.REPORTDATE || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportDate)) throw new Error('取不到最新报告期')

  const filter = encodeURIComponent(`(REPORTDATE='${reportDate}')`)
  const pathFor = (pn) =>
    `/api/data/v1/get?reportName=RPT_LICO_FN_CPD&columns=${cols}&pageNumber=${pn}&pageSize=${pageSize}&sortColumns=REPORTDATE&sortTypes=-1&filter=${filter}`

  const first = await fetchDatacenter(pathFor(1), { fetchImpl, timeoutMs })
  const pages = Math.min(maxPages, Math.max(1, Number(first?.result?.pages) || 1))
  const rows = [...(first?.result?.data || [])]
  const rest = []
  for (let pn = 2; pn <= pages; pn++) rest.push(pn)
  await runPool(rest, concurrency, async (pn) => {
    const j = await fetchDatacenter(pathFor(pn), { fetchImpl, timeoutMs })
    rows.push(...(j?.result?.data || []))
  })

  const map = {}
  for (const r of rows) {
    const f = parseFundamentalRow(r)
    if (f && !map[f.code]) map[f.code] = f
  }
  return { reportDate, map }
}

// ---------- 分红送配（最近年报的每股现金分红） ----------

/**
 * 最近一个「已经披露完年报」的自然年：5 月起用上一年，1–4 月用前两年
 * （年报披露截止 4 月 30 日，4 月里很多公司还没披露完，所以保守取前两年）
 */
export function annualReportYear(now = new Date()) {
  const year = now.getFullYear()
  return now.getMonth() + 1 >= 5 ? year - 1 : year - 2
}

export function parseDividendRow(r) {
  const code = String(r?.SECURITY_CODE ?? '').trim()
  if (!/^\d{6}$/.test(code)) return null
  const per10 = numOrNull(r.PRETAX_BONUS_RMB)
  return {
    code,
    reportDate: String(r.REPORT_DATE || '').slice(0, 10),
    divPerShare10: per10 != null && per10 > 0 ? per10 : null, // 每 10 股税前现金分红（元）
    bonusRatio: numOrNull(r.BONUS_IT_RATIO),
    status: cleanText(r.ASSIGN_PROGRESS),
    exDate: String(r.EX_DIVIDEND_DATE || '').slice(0, 10),
  }
}

export async function fetchDividends({ fetchImpl, year, pageSize = 500, concurrency = 4, timeoutMs = 15000 } = {}) {
  const y = year || annualReportYear()
  const reportDate = `${y}-12-31`
  const cols = 'SECURITY_CODE,SECURITY_NAME_ABBR,REPORT_DATE,PRETAX_BONUS_RMB,BONUS_IT_RATIO,ASSIGN_PROGRESS,EX_DIVIDEND_DATE'
  const filter = encodeURIComponent(`(REPORT_DATE='${reportDate}')`)
  const pathFor = (pn) =>
    `/api/data/v1/get?reportName=RPT_SHAREBONUS_DET&columns=${cols}&pageNumber=${pn}&pageSize=${pageSize}&sortColumns=REPORT_DATE&sortTypes=-1&filter=${filter}`

  const first = await fetchDatacenter(pathFor(1), { fetchImpl, timeoutMs })
  const pages = Math.min(40, Math.max(1, Number(first?.result?.pages) || 1))
  const rows = [...(first?.result?.data || [])]
  const rest = []
  for (let pn = 2; pn <= pages; pn++) rest.push(pn)
  await runPool(rest, concurrency, async (pn) => {
    const j = await fetchDatacenter(pathFor(pn), { fetchImpl, timeoutMs })
    rows.push(...(j?.result?.data || []))
  })

  const map = {}
  for (const r of rows) {
    const d = parseDividendRow(r)
    if (!d) continue
    const prev = map[d.code]
    // 同一股票同一年报期理论上只有一条；若有多条，取每股分红最大的那条
    if (!prev || (d.divPerShare10 || 0) > (prev.divPerShare10 || 0)) map[d.code] = d
  }
  return { year: y, reportDate, map }
}

// ---------- 日 K 线 ----------

export function parseKlineBar(raw) {
  const p = String(raw || '').split(',')
  if (p.length < 11) return null
  const bar = {
    date: p[0],
    open: Number(p[1]),
    close: Number(p[2]),
    high: Number(p[3]),
    low: Number(p[4]),
    volume: Number(p[5]),
    amount: Number(p[6]),
    amplitude: Number(p[7]),
    changePct: Number(p[8]),
    change: Number(p[9]),
    turnover: Number(p[10]),
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date)) return null
  if (![bar.open, bar.close, bar.high, bar.low].every(Number.isFinite)) return null
  return bar
}

export function parseKlineResponse(json) {
  const data = json?.data || null
  if (!data) return { name: '', bars: [] }
  const bars = (Array.isArray(data.klines) ? data.klines : []).map(parseKlineBar).filter(Boolean)
  return { name: cleanText(data.name), bars }
}

export async function fetchKline(symbol, { fetchImpl, limit = 250, fqt = 1, timeoutMs = 8000 } = {}) {
  const s = normalizeSymbol(symbol)
  if (!s) throw new Error('股票代码格式不对')
  const secid = secidOf(s)
  const qfq = s.startsWith('sh') || s.startsWith('sz') ? fqt : 0 // 非沪深（上金所现货 / 指数 / 港股 / 美股）不复权
  const path =
    `/api/qt/stock/kline/get?secid=${secid}` +
    `&fields1=f1,f2,f3,f4,f5,f6&fields2=${KLINE_FIELDS2}&klt=101&fqt=${qfq}&end=20500101&lmt=${Math.max(1, Math.min(1000, limit))}`
  const json = await fetchPush2His(path, { fetchImpl, timeoutMs })
  const { name, bars } = parseKlineResponse(json)
  return { symbol: s, name, bars }
}

// ---------- 单只行情快照（含 ROE / 毛利率 / 负债率等） ----------

/**
 * 单只行情（东财 stock/get）
 * @param opts.symbol 已知的归一符号（sh518880 / sgeAU9999）—— 非 A 股的代码 f57 推断不出市场时必须传
 */
export function parseQuote(json, { symbol } = {}) {
  const d = json?.data
  if (!d) return null
  const asked = symbol ? normalizeSymbol(symbol) : ''
  const code = asked ? codeOf(asked) : String(d.f57 ?? '').trim()
  const market = asked ? marketOf(asked) : inferMarket(code)
  const price = numOrNull(d.f43)
  if (!market || price == null) return null
  return {
    symbol: asked || market + code,
    code,
    name: cleanText(d.f58),
    price,
    high: numOrNull(d.f44),
    low: numOrNull(d.f45),
    open: numOrNull(d.f46),
    prevClose: numOrNull(d.f60),
    volume: numOrNull(d.f47),
    amount: numOrNull(d.f48),
    change: numOrNull(d.f169),
    changePct: numOrNull(d.f170),
    turnover: numOrNull(d.f168),
    marketCap: numOrNull(d.f117),
    floatCap: numOrNull(d.f116),
    pe: numOrNull(d.f162),
    pb: numOrNull(d.f167),
    roe: numOrNull(d.f173),
    grossMargin: numOrNull(d.f186),
    netMargin: numOrNull(d.f187),
    debtRatio: numOrNull(d.f188),
    revenue: numOrNull(d.f183),
    revenueGrowth: numOrNull(d.f184),
    profitGrowth: numOrNull(d.f185),
    listDate: numOrNull(d.f189),
  }
}

export async function fetchQuote(symbol, { fetchImpl, timeoutMs = 8000 } = {}) {
  const s = normalizeSymbol(symbol)
  if (!s) throw new Error('股票代码格式不对')
  const secid = secidOf(s) // sh→1. / sz→0. / sge→118.
  const fields =
    'f43,f44,f45,f46,f47,f48,f57,f58,f60,f116,f117,f162,f167,f168,f169,f170,f173,f183,f184,f185,f186,f187,f188,f189'
  const json = await fetchPush2(`/api/qt/stock/get?secid=${secid}&fltt=2&invt=2&fields=${fields}`, { fetchImpl, timeoutMs })
  return parseQuote(json, { symbol: s })
}

// ---------- 指数 / 批量行情 ----------

export const INDEX_SECIDS = ['1.000001', '0.399001', '0.399006', '1.000688']

export function parseUlist(json) {
  return diffList(json).map((d) => ({
    code: String(d.f12 ?? ''),
    name: cleanText(d.f14),
    price: numOrNull(d.f2),
    change: numOrNull(d.f4),
    changePct: numOrNull(d.f3),
    amount: numOrNull(d.f6),
  }))
}

export async function fetchIndices({ fetchImpl, timeoutMs = 8000 } = {}) {
  const json = await fetchPush2(`/api/qt/ulist.np/get?fltt=2&invt=2&secids=${INDEX_SECIDS.join(',')}&fields=f2,f3,f4,f6,f12,f13,f14`, { fetchImpl, timeoutMs })
  return parseUlist(json)
}

export async function fetchQuoteList(symbols, { fetchImpl, timeoutMs = 8000 } = {}) {
  const list = [...new Set((Array.isArray(symbols) ? symbols : []).map((s) => normalizeSymbol(s)).filter(Boolean))]
  if (!list.length) return []
  const rows = []
  for (let i = 0; i < list.length; i += 400) {
    const chunk = list.slice(i, i + 400)
    const secids = chunk.map((s) => `${s.startsWith('sh') ? 1 : 0}.${s.slice(2)}`).join(',')
    const json = await fetchPush2(`/api/qt/ulist.np/get?fltt=2&invt=2&secids=${secids}&fields=${SNAPSHOT_FIELDS}`, { fetchImpl, timeoutMs })
    rows.push(...diffList(json).map(parseClistRow).filter(Boolean))
  }
  return rows
}

// ---------- 东财搜索建议（基金 / 上金所现货 / 指数 等非 A 股也能搜到） ----------

export const SUGGEST_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8'

/** 东财 suggest 的 MktNum / Code → 我们的 symbol 格式 */
export function suggestToSymbol(d) {
  const mkt = String(d?.MktNum ?? '')
  const code = String(d?.Code ?? '').trim()
  const classify = String(d?.Classify || '')
  const okCode = /^[A-Za-z0-9._-]{1,16}$/.test(code)

  if (mkt === '118' && /^[A-Za-z0-9]{2,10}$/.test(code)) return 'sge' + code // 上金所现货：黄金9999 = 118.AU9999
  if ((mkt === '1' || mkt === '0') && /^\d{6}$/.test(code)) {
    const want = mkt === '1' ? 'sh' : 'sz'
    const stockOrFund = classify === 'AStock' || classify === 'Fund' || classify === ''
    // A 股 / 沪深基金：inferMarket 对得上才用 sh/sz 前缀（北交所 43/83/87/88/920 对不上）
    if (stockOrFund && inferMarket(code) === want) return want + code
    if (classify === 'AStock') return '' // 北交所 A 股不进选股池
    // 指数 / 债券 等：用通用东财符号（上证指数 = em1.000001，与 sz000001 平安银行不冲突）
    return okCode ? `em${mkt}.${code}` : ''
  }
  // 港股（116）/ 美股（105-107）/ 北交所（NEEQ，MktNum 0）/ 指数：直接 em<MktNum>.<Code>；外汇等其它市场不收
  if (['0', '1', '105', '106', '107', '116'].includes(mkt) && okCode) return `em${mkt}.${code}`
  return ''
}

export function suggestKind(d) {
  const c = String(d?.Classify || '')
  if (c === 'AStock') return 'A股'
  if (c === 'Fund') return '基金'
  if (c === 'SGE') return '现货'
  if (c === 'Index') return '指数'
  if (c === 'Bond') return '债券'
  if (c === 'HK') return '港股'
  if (c === 'US') return '美股'
  if (c === 'NEEQ') return '北交所'
  return String(d?.SecurityTypeName || c || '其他')
}

export function parseSuggest(json) {
  const list = json?.QuotationCodeTable?.Data
  if (!Array.isArray(list)) return []
  const out = []
  for (const d of list) {
    const symbol = suggestToSymbol(d)
    if (!symbol) continue
    out.push({
      symbol,
      code: String(d.Code || '').trim(),
      name: cleanText(d.Name),
      kind: suggestKind(d),
      quoteId: String(d.QuoteID || ''),
    })
  }
  return out
}

export async function fetchSuggest(q, { fetchImpl, timeoutMs = 6000, count = 8 } = {}) {
  const keyword = String(q || '').trim()
  if (!keyword) return []
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(keyword)}&type=14&token=${SUGGEST_TOKEN}&count=${count}`
  const json = await fetchJson(url, { fetchImpl, timeoutMs })
  return parseSuggest(json)
}

// ---------- ETF 池（东财 ETF 板块：按成交额取活跃的） ----------

export const ETF_FS = 'b:MK0021' // 东财 ETF 板块
const ETF_FIELDS = 'f2,f3,f6,f8,f12,f14,f24,f25,f26'

export function parseEtfRow(raw) {
  const code = String(raw?.f12 ?? '').trim()
  if (!/^\d{6}$/.test(code)) return null
  const market = inferMarket(code)
  if (!market) return null
  const price = numOrNull(raw.f2)
  if (price == null) return null
  return {
    code,
    symbol: market + code,
    name: cleanText(raw.f14),
    price,
    changePct: numOrNull(raw.f3),
    amount: numOrNull(raw.f6), // 成交额（元）
    turnover: numOrNull(raw.f8),
    chg60: numOrNull(raw.f24),
    chgYTD: numOrNull(raw.f25),
    listDate: numOrNull(raw.f26),
    kind: 'ETF',
  }
}

/** ETF 池快照（东财 clist：ETF 板块按成交额降序，取前 maxPages 页） */
export async function fetchEtfList({ fetchImpl, pageSize = 100, maxPages = 4, timeoutMs = 10000 } = {}) {
  const pathFor = (pn) =>
    `/api/qt/clist/get?pn=${pn}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2&fid=f6&fs=${ETF_FS}&fields=${ETF_FIELDS}`
  const first = await fetchPush2(pathFor(1), { fetchImpl, timeoutMs })
  const total = Number(first?.data?.total) || 0
  const pages = Math.min(maxPages, Math.max(1, Math.ceil(total / pageSize)))
  const raw = [...diffList(first)]
  const rest = []
  for (let pn = 2; pn <= pages; pn++) rest.push(pn)
  await runPool(rest, 2, async (pn) => {
    const j = await fetchPush2(pathFor(pn), { fetchImpl, timeoutMs })
    raw.push(...diffList(j))
  })
  const map = new Map()
  for (const r of raw) {
    const row = parseEtfRow(r)
    if (row && !map.has(row.code)) map.set(row.code, row)
  }
  return [...map.values()]
}

// ---------- 公告 ----------

export function parseAnnouncements(json, code = '') {
  const list = json?.data?.list
  if (!Array.isArray(list)) return []
  return list
    .map((it) => {
      const c = Array.isArray(it.codes) && it.codes[0]?.stock_code ? it.codes[0].stock_code : code
      return {
        id: String(it.art_code || ''),
        title: cleanText(it.title_ch || it.title),
        date: String(it.notice_date || '').slice(0, 10),
        type: cleanText(it.columns?.[0]?.column_name || ''),
        url: `https://data.eastmoney.com/notices/detail/${c}/${it.art_code}.html`,
      }
    })
    .filter((x) => x.title)
}

export async function fetchAnnouncements(code, { fetchImpl, pageSize = 10, timeoutMs = 8000 } = {}) {
  const c = String(code || '').replace(/\D/g, '').slice(0, 6)
  if (c.length !== 6) return []
  const url = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=${pageSize}&page_index=1&ann_type=A&client_source=web&stock_list=${c}`
  const json = await fetchJson(url, { fetchImpl, timeoutMs, headers: { Referer: 'https://data.eastmoney.com/' } })
  return parseAnnouncements(json, c)
}
