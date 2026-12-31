// 数字 / 日期格式化（纯函数，浏览器与 node:test 共用）

/** null / undefined / '' / 非数字 一律当缺失（Number(null) 会变成 0，不能直接用） */
export function toNum(n) {
  if (n === null || n === undefined || n === '' || typeof n === 'boolean') return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}

export function roundTo(n, digits = 2) {
  const x = toNum(n) ?? 0
  if (!Number.isFinite(x)) return 0
  const f = 10 ** digits
  const sign = x < 0 ? -1 : 1
  return (sign * Math.round(Math.abs(x) * f + 1e-9)) / f
}

export const round2 = (n) => roundTo(n, 2)
export const round3 = (n) => roundTo(n, 3)

/** 1,234.56（不带货币符号，负数带 -） */
export function fmtNumber(n, digits = 2) {
  const x = toNum(n)
  if (x === null) return '—'
  const fixed = Math.abs(x).toFixed(digits)
  const [int, frac] = fixed.split('.')
  const withSep = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const body = frac ? `${withSep}.${frac}` : withSep
  const neg = x < 0 && Number(fixed) !== 0
  return (neg ? '-' : '') + body
}

export function fmtMoney(n, digits = 2) {
  const x = toNum(n)
  if (x === null) return '—'
  const body = fmtNumber(x, digits)
  return body.startsWith('-') ? `-¥${body.slice(1)}` : `¥${body}`
}

/** 带符号金额：+¥120.00 / -¥3.10 / ¥0.00 */
export function fmtSignedMoney(n, digits = 2) {
  const x = toNum(n)
  if (x === null) return '—'
  const s = fmtNumber(Math.abs(x), digits)
  if (roundTo(x, digits) === 0) return `¥${s}`
  return `${x > 0 ? '+' : '-'}¥${s}`
}

/** 带符号百分比：+2.04% / -1.30% / 0.00% */
export function fmtPct(n, digits = 2) {
  const x = toNum(n)
  if (x === null) return '—'
  const s = Math.abs(x).toFixed(digits)
  if (Number(s) === 0) return `${s}%`
  return `${x > 0 ? '+' : '-'}${s}%`
}

export function fmtPlainPct(n, digits = 2) {
  const x = toNum(n)
  if (x === null) return '—'
  return `${x.toFixed(digits)}%`
}

/** 市值 / 金额（元）→ 1.23 万亿 / 456.7 亿 / 3200 万 */
export function fmtBigMoney(n) {
  const x = toNum(n)
  if (x === null) return '—'
  const abs = Math.abs(x)
  const sign = x < 0 ? '-' : ''
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)} 万亿`
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(abs >= 1e11 ? 0 : 1)} 亿`
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(0)} 万`
  return `${sign}${Math.round(abs)}`
}

/** 涨跌语义（A 股：红涨绿跌） */
export function pnlTone(n) {
  const x = toNum(n)
  if (x === null || x === 0) return 'flat'
  return x > 0 ? 'up' : 'down'
}

/** '2026-12-31' → '12-31' */
export function fmtDateShort(date) {
  const s = String(date || '')
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.slice(5) : s
}

/** 时间戳 / 毫秒 → '12-31 13:28' */
export function fmtTime(ts) {
  const d = new Date(Number(ts) || 0)
  if (!Number.isFinite(d.getTime()) || !ts) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 毫秒差 → '刚刚 / 3 分钟前 / 2 小时前 / 12-30' */
export function fmtAgo(ts, now = Date.now()) {
  const t = Number(ts) || 0
  if (!t) return '—'
  const diff = Math.max(0, now - t)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return fmtTime(t).slice(0, 5)
}

/** 本地时区 YYYY-MM-DD */
export function todayStr(ts = Date.now()) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function clamp(n, lo, hi) {
  const x = Number(n)
  if (!Number.isFinite(x)) return lo
  return Math.min(hi, Math.max(lo, x))
}


/** 时间戳 → 'HH:MM:SS'（实时行情状态用） */
export function fmtClock(ts) {
  const t = Number(ts)
  if (!t) return '—'
  const d = new Date(t)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
