// 腾讯行情（备用数据源）：指数 / 港股 / 美股 / 北交所（东财 push2 / push2his 被 IP 限流时用）
//
//   实时：https://qt.gtimg.cn/q=sh000001,hk00700,usAAPL（GBK 文本，按 ~ 分隔）
//         [1] 名称 [3] 现价 [4] 昨收 [5] 今开 [6] 成交量 [30] 时间 [31] 涨跌 [32] 涨跌幅 [33] 最高 [34] 最低
//   日 K：https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=<code>,day,,,<n>,qfq
//         数组顺序 [日期, 开, 收, 高, 低, 量]

import { normalizeSymbol } from '../src/lib/codes.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 我们的 symbol → 腾讯代码；不支持的返回 '' */
export function tencentCodeOf(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  if (/^(sh|sz)\d{6}$/.test(s)) return s
  const m = s.match(/^em(\d{1,3})\.([A-Za-z0-9._-]+)$/)
  if (!m) return ''
  const [, mkt, code] = m
  if (mkt === '1') return /^\d{6}$/.test(code) ? 'sh' + code : '' // 沪市指数 / 沪市
  if (mkt === '0') {
    if (/^(39\d{4}|0\d{5})$/.test(code)) return 'sz' + code // 深市指数（399001 深成指 399006 创业板指 000…）
    return /^\d{6}$/.test(code) ? 'bj' + code : '' // 北交所（920185 等）
  }
  if (mkt === '116') return 'hk' + code // 港股
  if (mkt === '105' || mkt === '106' || mkt === '107') return 'us' + code.toUpperCase() // 美股
  return ''
}

function decodeGbk(body) {
  if (typeof body === 'string') return body
  try {
    return new TextDecoder('gbk').decode(body instanceof Uint8Array ? body : new Uint8Array(body))
  } catch {
    return new TextDecoder('utf-8').decode(body instanceof Uint8Array ? body : new Uint8Array(body))
  }
}

async function fetchRaw(url, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('没有可用的 fetch')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/', Accept: '*/*' } })
    if (!res || !res.ok) throw new Error(`腾讯接口返回 ${res?.status ?? '空响应'}`)
    return res
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('腾讯请求超时')
    throw e instanceof Error ? e : new Error(String(e))
  } finally {
    clearTimeout(timer)
  }
}

/** 解析 qt.gtimg.cn 的文本（GBK 解码后）→ { [tcode]: quote } */
export function parseTencentQuotes(text) {
  const out = {}
  const re = /v_([a-zA-Z]{2}[A-Za-z0-9.]+)="([^"]*)"/g
  let m
  while ((m = re.exec(String(text || '')))) {
    const tcode = m[1]
    const f = m[2].split('~')
    if (f.length < 35) continue
    const price = Number(f[3])
    if (!(price > 0)) continue
    const num = (v) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : null)
    out[tcode] = {
      name: String(f[1] || '').trim(),
      price,
      prevClose: num(f[4]),
      open: num(f[5]),
      volume: num(f[6]),
      time: String(f[30] || '').trim(),
      change: num(f[31]),
      changePct: num(f[32]),
      high: num(f[33]),
      low: num(f[34]),
    }
  }
  return out
}

/** 腾讯实时行情（单只）→ 我们的 quote 形状 */
export async function fetchTencentQuote(symbol, { fetchImpl, timeoutMs = 8000 } = {}) {
  const tcode = tencentCodeOf(symbol)
  if (!tcode) throw new Error('腾讯行情不支持该代码')
  const res = await fetchRaw(`https://qt.gtimg.cn/q=${tcode}`, { fetchImpl, timeoutMs })
  const body = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : await res.text()
  const q = parseTencentQuotes(decodeGbk(body))[tcode]
  if (!q) throw new Error('腾讯行情没有这只标的')
  const s = normalizeSymbol(symbol)
  return {
    symbol: s,
    code: s.startsWith('em') ? s.slice(s.indexOf('.') + 1) : s.slice(2),
    name: q.name,
    price: q.price,
    high: q.high,
    low: q.low,
    open: q.open,
    prevClose: q.prevClose,
    volume: q.volume,
    amount: null,
    change: q.change,
    changePct: q.changePct,
    turnover: null,
    marketCap: null,
    floatCap: null,
    pe: null,
    pb: null,
    roe: null,
    grossMargin: null,
    netMargin: null,
    debtRatio: null,
    revenue: null,
    revenueGrowth: null,
    profitGrowth: null,
    listDate: null,
    time: q.time,
    source: 'tencent',
  }
}

/** 解析腾讯日 K JSON → 我们的 bar 结构 */
export function parseTencentKline(json, tcode) {
  const d = json?.data?.[tcode] || {}
  const arr = Array.isArray(d.qfqday) && d.qfqday.length ? d.qfqday : Array.isArray(d.day) ? d.day : []
  const bars = []
  for (const row of arr) {
    if (!Array.isArray(row) || row.length < 6) continue
    const date = String(row[0]).slice(0, 10)
    const open = Number(row[1])
    const close = Number(row[2])
    const high = Number(row[3])
    const low = Number(row[4])
    const volume = Number(row[5]) || 0
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![open, close, high, low].every(Number.isFinite)) continue
    const prev = bars.length ? bars[bars.length - 1].close : null
    bars.push({
      date,
      open,
      close,
      high,
      low,
      volume,
      amount: 0,
      amplitude: prev > 0 ? Number((((high - low) / prev) * 100).toFixed(2)) : 0,
      changePct: prev > 0 ? Number((((close - prev) / prev) * 100).toFixed(2)) : 0,
      change: prev > 0 ? Number((close - prev).toFixed(3)) : 0,
      turnover: 0,
    })
  }
  return bars
}

/** 腾讯日 K */
export async function fetchTencentKline(symbol, { fetchImpl, limit = 250, timeoutMs = 8000 } = {}) {
  const tcode = tencentCodeOf(symbol)
  if (!tcode) throw new Error('腾讯 K 线不支持该代码')
  const n = Math.max(30, Math.min(1000, Number(limit) || 250))
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${tcode},day,,,${n},qfq`
  const res = await fetchRaw(url, { fetchImpl, timeoutMs })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('腾讯日 K 返回的不是 JSON')
  }
  const bars = parseTencentKline(json, tcode)
  if (!bars.length) throw new Error('腾讯日 K 没有数据')
  return { symbol: normalizeSymbol(symbol), name: '', bars }
}


/** 批量实时行情（只打一次 qt.gtimg.cn）：返回 { [我们的 symbol]: quote } */
export async function fetchTencentQuotes(symbols, { fetchImpl, timeoutMs = 6000 } = {}) {
  const pairs = []
  for (const s of Array.isArray(symbols) ? symbols : []) {
    const sym = normalizeSymbol(s)
    const tcode = tencentCodeOf(sym)
    if (sym && tcode) pairs.push([sym, tcode])
  }
  if (!pairs.length) return {}
  const codes = [...new Set(pairs.map((p) => p[1]))]
  const res = await fetchRaw(`https://qt.gtimg.cn/q=${codes.join(',')}`, { fetchImpl, timeoutMs })
  const body = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : await res.text()
  const map = parseTencentQuotes(decodeGbk(body))
  const out = {}
  for (const [sym, tcode] of pairs) {
    const q = map[tcode]
    if (!q) continue
    out[sym] = {
      symbol: sym,
      name: q.name,
      price: q.price,
      change: q.change,
      changePct: q.changePct,
      high: q.high,
      low: q.low,
      open: q.open,
      prevClose: q.prevClose,
      time: q.time,
    }
  }
  return out
}
