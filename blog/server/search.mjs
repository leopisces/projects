/**
 * 极简联网搜索：抓 Bing 的 RSS 结果（`/search?format=rss&q=...`，纯 XML、好解析、国内可达）。
 * 只做「把标题 / 链接 / 摘要拿回来」，不依赖任何第三方 Key；失败一律返回 []，不抛错。
 */
export const BING_RSS_ENDPOINT = 'https://www.bing.com/search'

const SEARCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
  Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
}

function fromCodePointSafe(code) {
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/** 解 XML 实体（含数字实体与 CDATA），`&amp;` 放最后避免二次解码。 */
export function decodeXmlEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => fromCodePointSafe(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => fromCodePointSafe(Number(num)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

/** 去掉摘要里夹带的 HTML 标签并压缩空白。 */
export function stripHtml(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 解析 Bing RSS：`<item><title><link><description>` → [{ title, url, snippet, site }]。 */
export function parseBingRss(xml, limit = 5) {
  const items = []
  const blocks = String(xml ?? '').match(/<item\b[\s\S]*?<\/item>/gi) || []
  for (const block of blocks) {
    const pick = (tag) => {
      const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block)
      return match ? stripHtml(decodeXmlEntities(match[1])) : ''
    }
    const title = pick('title').slice(0, 200)
    const url = pick('link').slice(0, 500)
    const snippet = pick('description').slice(0, 400)
    if (!title || !/^https?:\/\//i.test(url)) continue
    let site = ''
    try {
      site = new URL(url).hostname.replace(/^www\./i, '')
    } catch {
      site = ''
    }
    items.push({ title, url, snippet, site })
    if (items.length >= limit) break
  }
  return items
}

/**
 * 联网搜索（Bing RSS）。
 * @param {string} query
 * @param {{ fetchImpl?: Function, limit?: number, timeoutMs?: number, endpoint?: string }} [options]
 * @returns {Promise<Array<{ title: string, url: string, snippet: string, site: string }>>}
 */
export async function webSearch(query, options = {}) {
  const q = String(query ?? '').trim()
  if (!q) return []
  const fetchImpl = options.fetchImpl || ((url, init) => fetch(url, init))
  const limit = options.limit ?? 5
  const timeoutMs = options.timeoutMs ?? 8000
  const endpoint = options.endpoint || BING_RSS_ENDPOINT
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const url = `${endpoint}?format=rss&q=${encodeURIComponent(q)}`
    const res = await fetchImpl(url, { signal: controller.signal, headers: SEARCH_HEADERS })
    if (!res || !res.ok) return []
    const xml = await res.text()
    return parseBingRss(xml, limit)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}
