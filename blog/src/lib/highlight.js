/** 搜索结果高亮（输出可直接 v-html 的安全 HTML）。 */
import { escapeHtml } from './markdown.js'

/**
 * 把 text 里命中 query 关键词的片段包上 `<mark>`。
 * 先整体做 HTML 转义，再匹配（关键词也转义后匹配），因此结果可以安全 v-html。
 */
export function highlightHtml(text, query) {
  const escaped = escapeHtml(text)
  const tokens = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => escapeHtml(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (tokens.length === 0) return escaped
  const pattern = new RegExp(`(${tokens.join('|')})`, 'gi')
  return escaped.replace(pattern, '<mark>$1</mark>')
}
