/** 文件名 / 锚点用的 slug 规则（标题 → 文件名、标题 → 目录锚点 共用）。 */

/** 标题 / 文件名片段 → slug：保留中英文与数字，其它字符折成连字符。 */
export function slugify(input) {
  const slug = String(input ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/['"’‘“”]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return slug || 'post'
}

/** 自然排序：`第2章` 排在 `第10章` 前面（按数字段比较）。 */
export function naturalCompare(a, b) {
  const left = String(a ?? '').match(/\d+|\D+/g) || []
  const right = String(b ?? '').match(/\d+|\D+/g) || []
  const len = Math.min(left.length, right.length)
  for (let i = 0; i < len; i++) {
    const x = left[i]
    const y = right[i]
    if (x === y) continue
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff
      if (x !== y) return x.length - y.length
      continue
    }
    return x < y ? -1 : 1
  }
  return left.length - right.length
}

/** 今天的本地日期（YYYY-MM-DD）。 */
export function todayKey(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 新文章的落盘文件名：`<YYYY-MM-DD>-<slug>.md`。 */
export function buildPostFileName(title, date, slugOverride = '') {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? date : todayKey()
  const slug = slugify(slugOverride || title)
  return `${day}-${slug}.md`
}

/** 从文件名里取日期前缀（`2026-12-24-xxx.md` → `2026-12-24`），没有则返回 null。 */
export function dateFromFileName(fileName) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[-_.]|$)/.exec(String(fileName ?? ''))
  return match ? match[1] : null
}
