// A 股代码归一（沪深；北交所暂不纳入）
//
// 统一符号格式：sh600519 / sz000001（与腾讯行情、东财 secid 的拼法一致）

const SYMBOL_RE = /^(sh|sz)\d{6}$/

/** 6 位代码 → 市场：沪 6/9/5、深 0/1/2/3；北交所（4/8/920）不在选股范围 → '' */
export function inferMarket(code) {
  const c = String(code || '')
  if (!/^\d{6}$/.test(c)) return ''
  if (/^(43|83|87|88|920)/.test(c)) return ''
  if (/^[659]/.test(c)) return 'sh'
  if (/^[0123]/.test(c)) return 'sz'
  return ''
}

/** 任意写法 → 'sh600519'；非法返回 '' */
export function normalizeSymbol(input) {
  const raw = String(input ?? '').trim().toLowerCase().replace(/\s+/g, '')
  if (!raw) return ''
  let m = raw.match(/^(sh|sz)[.:_-]?(\d{6})$/)
  if (m) return m[1] + m[2]
  m = raw.match(/^(\d{6})[.:_-]?(sh|sz)$/)
  if (m) return m[2] + m[1]
  if (/^\d{6}$/.test(raw)) {
    const mk = inferMarket(raw)
    return mk ? mk + raw : ''
  }
  return ''
}

export function isSymbol(s) {
  return SYMBOL_RE.test(String(s || ''))
}

/** 'sh600519' → { symbol, market, code }；非法返回 null */
export function parseSymbol(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return null
  return { symbol: s, market: s.slice(0, 2), code: s.slice(2) }
}

/** 东财 secid：沪=1.xxxxxx，深=0.xxxxxx */
export function secidOf(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  return `${s.slice(0, 2) === 'sh' ? 1 : 0}.${s.slice(2)}`
}

export function marketLabel(market) {
  return market === 'sh' ? '沪' : market === 'sz' ? '深' : ''
}
