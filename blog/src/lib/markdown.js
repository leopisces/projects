/**
 * Markdown → HTML（带目录提取、代码高亮、纯文本抽取）。
 * 纯函数模块，浏览器与 node:test 都能直接 import。
 */
import MarkdownIt from 'markdown-it'
import taskLists from 'markdown-it-task-lists'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import plaintext from 'highlight.js/lib/languages/plaintext'
import python from 'highlight.js/lib/languages/python'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { slugify } from './naming.js'
import { buildDocHref } from './router.js'

const LANGUAGES = {
  bash,
  csharp,
  css,
  go,
  javascript,
  json,
  markdown,
  plaintext,
  python,
  sql,
  typescript,
  xml,
  yaml,
}

for (const [name, lang] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, lang)
// 常见别名（```js / ```sh / ```html / ```ts 等）
hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' })
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' })
hljs.registerAliases(['sh', 'shell', 'zsh', 'console'], { languageName: 'bash' })
hljs.registerAliases(['html', 'svg'], { languageName: 'xml' })
hljs.registerAliases(['py'], { languageName: 'python' })
hljs.registerAliases(['yml'], { languageName: 'yaml' })
hljs.registerAliases(['md'], { languageName: 'markdown' })
hljs.registerAliases(['cs'], { languageName: 'csharp' })
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' })

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** `[[文档]]` / `[[文档|别名]]` / `[[文档#小标题]]` 的行内规则。 */
function parseWikiInner(inner) {
  const raw = String(inner ?? '').trim()
  if (!raw) return null
  const pipeIndex = raw.indexOf('|')
  const left = (pipeIndex >= 0 ? raw.slice(0, pipeIndex) : raw).trim()
  const alias = (pipeIndex >= 0 ? raw.slice(pipeIndex + 1) : '').trim()
  const hashIndex = left.indexOf('#')
  const target = (hashIndex >= 0 ? left.slice(0, hashIndex) : left).trim()
  const anchor = (hashIndex >= 0 ? left.slice(hashIndex + 1) : '').trim()
  if (!target) return null
  return { target, alias, anchor }
}

function wikilinkPlugin(md) {
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const src = state.src
    const pos = state.pos
    if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false
    const end = src.indexOf(']]', pos + 2)
    if (end < 0) return false
    const inner = src.slice(pos + 2, end)
    if (!inner.trim() || inner.includes('\n') || inner.includes('[') || inner.includes(']')) return false
    const meta = parseWikiInner(inner)
    if (!meta) return false
    if (!silent) {
      const token = state.push('wikilink', '', 0)
      token.meta = meta
      token.content = inner
    }
    state.pos = end + 2
    return true
  })

  md.renderer.rules.wikilink = (tokens, idx, options, env) => {
    const meta = tokens[idx].meta || {}
    const { target, alias, anchor } = meta
    const label = alias || (anchor ? `${target}#${anchor}` : target)
    const resolve = env && typeof env.resolveWikiLink === 'function' ? env.resolveWikiLink : null
    const slug = resolve ? resolve(target) : null
    if (!slug) {
      return `<span class="wikilink wikilink-missing" title="未找到文档：${escapeHtml(target)}">${escapeHtml(label)}</span>`
    }
    const href = buildDocHref(slug, anchor ? slugify(anchor) : '')
    return `<a class="wikilink" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`
  }
}

let cachedMd = null

function getMd() {
  if (cachedMd) return cachedMd
  const md = new MarkdownIt({
    html: false, // 文章里写 HTML 一律按文本显示，避免手滑把页面搞乱
    linkify: true,
    breaks: false,
    typographer: false,
    highlight(code, lang) {
      const name = (lang || '').trim().toLowerCase()
      const language = name && hljs.getLanguage(name) ? name : ''
      if (!language) {
        return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`
      }
      const result = hljs.highlight(code, { language, ignoreIllegals: true })
      return `<pre class="hljs"><code class="language-${escapeHtml(name)}">${result.value}</code></pre>`
    },
  })

  md.use(taskLists, { enabled: false, label: false })
  wikilinkPlugin(md)

  // 外链新窗口打开
  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = tokens[idx].attrGet('href') || ''
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet('target', '_blank')
      tokens[idx].attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen(tokens, idx, options, env, self)
  }

  // 代码块包一层容器，方便放「语言标签」
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]
    const lang = (token.info || '').trim().split(/\s+/)[0]
    const rendered = token.type === 'fence' && md.options.highlight
      ? md.options.highlight(token.content, lang)
      : ''
    const codeHtml = rendered || `<pre class="hljs"><code>${escapeHtml(token.content)}</code></pre>`
    const label = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : ''
    return `<div class="code-block">${label}${codeHtml}</div>\n`
  }

  // 表格包一层滚动容器：窄屏里宽表横向滚动，不把单元格挤成一列字；
  // 表头 ≥ 4 列再加 table-wrap-wide（窄屏给最小宽度）。
  const renderTableOpen =
    md.renderer.rules.table_open ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options))
  const renderTableClose =
    md.renderer.rules.table_close ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options))
  const countHeadCells = (tokens, idx) => {
    let cols = 0
    for (let i = idx + 1; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type === 'th_open') cols += 1
      else if (token.type === 'tr_close' || token.type === 'table_close') break
    }
    return cols
  }
  md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
    const wide = countHeadCells(tokens, idx) >= 4 ? ' table-wrap-wide' : ''
    return `<div class="table-wrap${wide}">\n${renderTableOpen(tokens, idx, options, env, self)}`
  }
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${renderTableClose(tokens, idx, options, env, self)}</div>\n`

  cachedMd = md
  return md
}

/** 行内 token → 纯文本（标题锚点、目录、搜索共用）。 */
function inlineText(inline) {
  if (!inline || !Array.isArray(inline.children)) return (inline && inline.content) || ''
  let out = ''
  for (const child of inline.children) {
    if (child.type === 'text' || child.type === 'code_inline') out += child.content
    else if (child.type === 'image') out += child.content || ''
    else if (child.type === 'wikilink' && child.meta) {
      const meta = child.meta
      out += meta.alias || (meta.anchor ? `${meta.target}#${meta.anchor}` : meta.target)
    } else if (child.children) out += inlineText(child)
  }
  return out
}

/** 给每个标题加 id，并抽出目录。重复标题自动加 `-1`、`-2` 后缀。 */
export function extractToc(tokens) {
  const toc = []
  const used = new Map()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type !== 'heading_open') continue
    const text = inlineText(tokens[i + 1]).trim()
    if (!text) continue
    const base = slugify(text)
    const count = used.get(base) || 0
    used.set(base, count + 1)
    const id = count === 0 ? base : `${base}-${count}`
    token.attrSet('id', id)
    toc.push({ level: Number(token.tag.slice(1)), text, id })
  }
  return toc
}

/** 抽出行内 token 树里所有 `[[...]]` 引用（不含代码块里的）。 */
export function extractWikiLinks(tokens) {
  const links = []
  const walk = (list) => {
    for (const token of list || []) {
      if (token.type === 'wikilink' && token.meta) links.push({ ...token.meta })
      if (token.children) walk(token.children)
    }
  }
  walk(tokens)
  return links
}

/** 抽取可检索的纯文本（去掉 Markdown 标记，保留正文与代码内容）。 */
export function extractPlainText(tokens) {
  const parts = []
  for (const token of tokens) {
    if (token.type === 'inline') parts.push(inlineText(token))
    else if (token.type === 'fence' || token.type === 'code_block') parts.push(token.content)
  }
  return parts.join('\n').replace(/\s+/g, ' ').trim()
}

/** 阅读时长（分钟）：中文按 400 字/分，英文按 220 词/分。 */
export function readingMinutes(plainText) {
  const text = String(plainText ?? '')
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length
  const minutes = cjk / 400 + words / 220
  return Math.max(1, Math.round(minutes))
}

/**
 * 渲染一篇 Markdown。
 * @param {string} source
 * @param {{ resolveWikiLink?: (target: string) => string | null }} [options]
 *        resolveWikiLink 把 `[[文档名]]` 解析成文档 slug（不传则显示为未找到）
 * @returns {{
 *   html: string,
 *   toc: Array<{level:number,text:string,id:string}>,
 *   plainText: string,
 *   wikiLinks: Array<{target:string,alias:string,anchor:string}>,
 * }}
 */
export function renderMarkdown(source, options = {}) {
  const md = getMd()
  const env = { resolveWikiLink: options.resolveWikiLink }
  const tokens = md.parse(String(source ?? ''), env)
  const toc = extractToc(tokens)
  const wikiLinks = extractWikiLinks(tokens)
  const html = md.renderer.render(tokens, md.options, env)
  const plainText = extractPlainText(tokens)
  return { html, toc, plainText, wikiLinks }
}
