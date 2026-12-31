// 标的代码归一：沪深 A 股 / 沪深基金（ETF）+ 上海黄金交易所现货
//
// 统一符号格式：
//   sh600519 / sz000001 / sh518880（6 位数字，沪=sh、深=sz；ETF / LOF 等沪深基金也走这套）
//   sgeAU9999                     （上金所现货，如黄金9999 = AU9999，东财 secid 118.AU9999）
//   em<MktNum>.<Code>             （其它类型，直接按东财 secid：指数 em1.000001 上证指数、港股 em116.00700、
//                                  美股 em105.AAPL、北交所 em0.920185 …）

const SYMBOL_RE = /^(sh|sz)\d{6}$/
const SGE_RE = /^sge[A-Za-z0-9]{2,10}$/
const EM_RE = /^em\d{1,3}\.[A-Za-z0-9._-]{1,16}$/

/** 6 位代码 → 市场：沪 6/9/5、深 0/1/2/3；北交所（4/8/920）不在选股范围 → '' */
export function inferMarket(code) {
  const c = String(code || '')
  if (!/^\d{6}$/.test(c)) return ''
  if (/^(43|83|87|88|920)/.test(c)) return ''
  if (/^[659]/.test(c)) return 'sh'
  if (/^[0123]/.test(c)) return 'sz'
  return ''
}

/** 任意写法 → 'sh600519' / 'sgeAU9999'；非法返回 '' */
export function normalizeSymbol(input) {
  const raw = String(input ?? '').trim().replace(/\s+/g, '')
  if (!raw) return ''
  const lower = raw.toLowerCase()
  // 上金所现货：sgeAU9999 / sge.AU9999 / sge-AU9999（保留代码原有大小写：AU9999、iAu999）
  if (lower.startsWith('sge')) {
    const code = raw.slice(3).replace(/^[.:_-]+/, '')
    return /^[A-Za-z0-9]{2,10}$/.test(code) ? 'sge' + code : ''
  }
  // 通用东财 secid：em1.000001 / em116.00700 / em105.AAPL / em:116.00700
  if (lower.startsWith('em')) {
    const m = raw.match(/^[eE][mM][.:_-]?(\d{1,3})[.:_-]([A-Za-z0-9._-]{1,16})$/)
    return m ? `em${m[1]}.${m[2]}` : ''
  }
  let m = lower.match(/^(sh|sz)[.:_-]?(\d{6})$/)
  if (m) return m[1] + m[2]
  m = lower.match(/^(\d{6})[.:_-]?(sh|sz)$/)
  if (m) return m[2] + m[1]
  if (/^\d{6}$/.test(lower)) {
    const mk = inferMarket(lower)
    return mk ? mk + lower : ''
  }
  return ''
}

export function isSymbol(s) {
  const v = String(s || '')
  return SYMBOL_RE.test(v) || SGE_RE.test(v) || EM_RE.test(v)
}

/** 通用东财符号（em<MktNum>.<Code>：指数 / 港股 / 美股 / 北交所…） */
export function isEmSymbol(s) {
  return EM_RE.test(String(s || ''))
}

/** 上金所现货（黄金9999 / 白银 / 国际版黄金…） */
export function isSgeSymbol(s) {
  return /^sge/.test(String(s || ''))
}

/** 'sgeAU9999' → 'sge'；'sh600519' → 'sh' */
export function marketOf(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  if (s.startsWith('sge')) return 'sge'
  if (s.startsWith('em')) return 'em'
  return s.slice(0, 2)
}

/** 'sgeAU9999' → 'AU9999'；'sh600519' → '600519' */
export function codeOf(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  if (s.startsWith('sge')) return s.slice(3)
  if (s.startsWith('em')) return s.slice(s.indexOf('.') + 1)
  return s.slice(2)
}

/** 'sh600519' → { symbol, market, code }；非法返回 null */
export function parseSymbol(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return null
  return { symbol: s, market: marketOf(s), code: codeOf(s) }
}

/** 东财 secid：沪=1.xxxxxx，深=0.xxxxxx，上金所现货=118.XXXX */
export function secidOf(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  if (s.startsWith('sge')) return `118.${s.slice(3)}`
  if (s.startsWith('em')) return s.slice(2) // em116.00700 → 116.00700
  return `${s.slice(0, 2) === 'sh' ? 1 : 0}.${s.slice(2)}`
}

/** 粗分类型（展示用）：现货 / 港股 / 美股 / 指数或其他(em) / 沪深(6 位 → A股或基金，看是否在 A 股表里) */
export function kindOfSymbol(symbol) {
  const s = normalizeSymbol(symbol)
  if (!s) return ''
  if (s.startsWith('sge')) return '现货'
  const em = s.match(/^em(\d{1,3})\./)
  if (em) {
    const mkt = em[1]
    if (mkt === '116') return '港股'
    if (mkt === '105' || mkt === '106' || mkt === '107') return '美股'
    if (mkt === '1' || mkt === '0') return '指数/其他'
    return '其他'
  }
  return '沪深'
}

export function marketLabel(market) {
  return market === 'sh' ? '沪' : market === 'sz' ? '深' : market === 'sge' ? '上金所' : market === 'em' ? '其他' : ''
}
