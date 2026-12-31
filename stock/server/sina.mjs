// 新浪行情（备用数据源）：东财 push2 / push2his 被 IP 限流时的兜底
//
// 只支持沪深 6 位代码（sh/sz + 6 位：A 股 / ETF / LOF / 指数）；上金所现货、港股、美股等仍只走东财。
//   hq.sinajs.cn/list=sh518880,sh510300            → 实时行情（GBK 文本）
//   quotes.sina.cn/.../getKLineData?symbol=...     → 日 K（JSON：day/open/high/low/close/volume）

import { normalizeSymbol } from '../src/lib/codes.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const HEADERS = { Referer: 'https://finance.sina.com.cn', 'User-Agent': UA, Accept: '*/*' }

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
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: HEADERS })
    if (!res || !res.ok) throw new Error(`新浪接口返回 ${res?.status ?? '空响应'}`)
    return res
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('新浪请求超时')
    throw e instanceof Error ? e : new Error(String(e))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 解析 hq.sinajs.cn 的文本（GBK 解码后）
 *   var hq_str_sh518880="黄金ETF华安,7.213,7.277,7.297,7.303,7.200,7.296,7.297,545408599,3958377261.000,...,2026-12-31,15:07:38,00";
 * 字段：0 名称, 1 今开, 2 昨收, 3 现价, 4 最高, 5 最低, 6 买一, 7 卖一, 8 成交量(股), 9 成交额(元), 30 日期, 31 时间
 */
export function parseSinaHq(text) {
  const out = {}
  const re = /var hq_str_((?:sh|sz)\d{6})="([^"]*)"/g
  let m
  while ((m = re.exec(String(text || '')))) {
    const symbol = m[1]
    const f = m[2].split(',')
    if (f.length < 10) continue
    const name = String(f[0] || '').trim()
    const open = Number(f[1])
    const prevClose = Number(f[2])
    const price = Number(f[3])
    const high = Number(f[4])
    const low = Number(f[5])
    const volume = Number(f[8])
    const amount = Number(f[9])
    if (!name || !(price > 0)) continue
    out[symbol] = {
      symbol,
      code: symbol.slice(2),
      name,
      price,
      open: open > 0 ? open : null,
      prevClose: prevClose > 0 ? prevClose : null,
      high: high > 0 ? high : null,
      low: low > 0 ? low : null,
      volume: Number.isFinite(volume) ? volume : null,
      amount: Number.isFinite(amount) ? amount : null,
      change: prevClose > 0 ? Number((price - prevClose).toFixed(2)) : null,
      changePct: prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : null,
      time: String(f[31] || '').trim(),
      date: String(f[30] || '').trim(),
    }
  }
  return out
}

/** 批量取新浪实时行情（只取 sh/sz 6 位代码） */
export async function fetchSinaQuotes(symbols, { fetchImpl, timeoutMs = 8000 } = {}) {
  const list = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => /^(sh|sz)\d{6}$/.test(String(s || ''))))]
  if (!list.length) return {}
  const res = await fetchRaw(`https://hq.sinajs.cn/list=${list.join(',')}`, { fetchImpl, timeoutMs })
  const buf = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : await res.text()
  return parseSinaHq(decodeGbk(buf))
}

export async function fetchSinaQuote(symbol, opts = {}) {
  const map = await fetchSinaQuotes([symbol], opts)
  return map[symbol] || null
}

/** 解析新浪日 K JSON → 我们的 bar 结构（amount 没有，changePct 用前一根收盘算） */
export function parseSinaKline(json) {
  const list = Array.isArray(json) ? json : []
  const bars = []
  for (const b of list) {
    const date = String(b?.day || '').slice(0, 10)
    const open = Number(b?.open)
    const close = Number(b?.close)
    const high = Number(b?.high)
    const low = Number(b?.low)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![open, close, high, low].every(Number.isFinite)) continue
    const prev = bars.length ? bars[bars.length - 1].close : null
    bars.push({
      date,
      open,
      close,
      high,
      low,
      volume: Number(b?.volume) || 0,
      amount: 0,
      amplitude: prev > 0 ? Number((((high - low) / prev) * 100).toFixed(2)) : 0,
      changePct: prev > 0 ? Number((((close - prev) / prev) * 100).toFixed(2)) : 0,
      change: prev > 0 ? Number((close - prev).toFixed(3)) : 0,
      turnover: 0,
    })
  }
  return bars
}

export async function fetchSinaKline(symbol, { fetchImpl, limit = 250, timeoutMs = 8000 } = {}) {
  const s = String(symbol || '')
  if (!/^(sh|sz)\d{6}$/.test(s)) throw new Error('新浪行情只支持沪深 6 位代码')
  const n = Math.max(30, Math.min(1000, Number(limit) || 250))
  const url = `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${s}&scale=240&ma=no&datalen=${n}`
  const res = await fetchRaw(url, { fetchImpl, timeoutMs })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('新浪日 K 返回的不是 JSON')
  }
  return { symbol: s, name: '', bars: parseSinaKline(json) }
}


// ---------- 上金所现货（黄金9999 等）：新浪 SGE_<Code> ----------
//
// var hq_str_SGE_AU9999="AU9999,沪  金99,Au99.99,768.00,763.75,765.53,760.10,770.00,753.60,765.51,767.70,767.99,1710.00,300.00,739658.00,564913600000.00,2026-12-31 15:11:29,0.33%";
//   [0] 代码 [1] 名称 [2] 合约 [3] 现价 [5] 今开 [7] 最高 [8] 最低 [9] 昨收 [14] 成交量 [15] 成交额(×1000) [16] 时间 [17] 涨跌幅%
export function parseSinaSgeHq(text) {
  const out = {}
  const re = /var hq_str_SGE_([A-Za-z0-9]+)="([^"]*)"/g
  let m
  const num = (v) => {
    const s = String(v ?? '').trim().replace('%', '')
    if (!s) return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }
  while ((m = re.exec(String(text || '')))) {
    const code = m[1]
    const f = m[2].split(',')
    if (f.length < 18) continue
    const price = num(f[3])
    if (!(price > 0)) continue
    const prevClose = num(f[9])
    const amountRaw = num(f[15])
    out['sge' + code] = {
      symbol: 'sge' + code,
      code,
      name: String(f[1] || f[2] || code).replace(/\s+/g, ' ').trim(),
      price,
      prevClose: prevClose > 0 ? prevClose : null,
      open: num(f[5]),
      high: num(f[7]),
      low: num(f[8]),
      volume: num(f[14]),
      amount: amountRaw != null ? Math.round(amountRaw / 1000) : null,
      change: prevClose > 0 ? Number((price - prevClose).toFixed(2)) : null,
      changePct: num(f[17]),
      time: String(f[16] || '').trim(),
    }
  }
  return out
}

/** 上金所现货实时行情（新浪 SGE_<Code>，如黄金9999 = sgeAU9999 → SGE_AU9999） */
export async function fetchSinaSgeQuote(symbol, { fetchImpl, timeoutMs = 8000 } = {}) {
  const s = normalizeSymbol(symbol)
  if (!s.startsWith('sge')) throw new Error('不是上金所现货代码')
  const res = await fetchRaw(`https://hq.sinajs.cn/list=SGE_${s.slice(3)}`, { fetchImpl, timeoutMs })
  const buf = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : await res.text()
  const q = parseSinaSgeHq(decodeGbk(buf))[s]
  if (!q) throw new Error('新浪没有这只上金所现货')
  return {
    ...q,
    symbol: s,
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
    source: 'sina-sge',
  }
}
