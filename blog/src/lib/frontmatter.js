/**
 * 解析 Markdown 文件头部的 frontmatter（`---` 包裹的 YAML 子集）。
 *
 * 只支持博客用到的写法：
 *   title: 标题
 *   date: 2026-12-24
 *   tags: [随笔, 技术]        # 或 `tags: 随笔, 技术`，或块级列表（每行 `- 标签`）
 *   summary: 一句话摘要
 *   draft: true
 *   pinned: true
 *
 * 写不出来的语法（嵌套对象、多行字符串等）会被忽略，不做报错 —— 博客不该因为
 * 一个字段写错就整站白屏。
 */

/** 把 frontmatter 文本解析成对象。 */
export function parseFrontmatterBlock(text) {
  const data = {}
  let pendingKey = null
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const listItem = /^\s*-\s+(.*)$/.exec(line)
    if (listItem && pendingKey) {
      if (!Array.isArray(data[pendingKey])) data[pendingKey] = []
      data[pendingKey].push(parseScalar(listItem[1]))
      continue
    }

    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!kv) continue
    const [, key, rawValue] = kv
    if (rawValue === '') {
      // 空值：可能是块级列表的开头，先占位，后面遇到 `- item` 再转成数组
      data[key] = ''
      pendingKey = key
      continue
    }
    pendingKey = null
    data[key] = parseScalar(rawValue)
  }
  return data
}

/** 解析单个标量：引号字符串、行内数组、布尔、数字，其余按字符串处理。 */
export function parseScalar(rawValue) {
  const value = String(rawValue ?? '').trim()
  if (value === '') return ''

  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    const inner = value.slice(1, -1)
    return value.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      : inner.replace(/''/g, "'")
  }

  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (!inner) return []
    return splitInlineList(inner).map((item) => parseScalar(item))
  }

  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}

/** 按逗号切分行内数组，忽略引号内的逗号。 */
function splitInlineList(inner) {
  const items = []
  let current = ''
  let quote = null
  for (const ch of inner) {
    if (quote) {
      current += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === ',') {
      items.push(current)
      current = ''
      continue
    }
    current += ch
  }
  items.push(current)
  return items.map((item) => item.trim()).filter(Boolean)
}

/**
 * 从整篇 Markdown 里切出 frontmatter 与正文。
 * @returns {{ data: Record<string, any>, body: string }}
 */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')

  const lines = text.split('\n')
  if (lines[0].trim() !== '---') return { data: {}, body: text }

  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i
      break
    }
  }
  if (end < 0) return { data: {}, body: text }

  const data = parseFrontmatterBlock(lines.slice(1, end).join('\n'))
  const body = lines
    .slice(end + 1)
    .join('\n')
    .replace(/^\n+/, '')

  return { data, body }
}

/** 把 frontmatter 里的 tags 归一成去重的字符串数组（兼容 `a, b` 字符串写法）。 */
export function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，]/)
      : []
  const seen = new Set()
  const tags = []
  for (const item of list) {
    const tag = String(item ?? '').trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}
