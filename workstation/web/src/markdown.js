/**
 * Markdown → HTML 渲染（验收证据 .md 预览用）。
 * 纯函数、无 DOM 依赖，便于单测：test/markdown.test.js。
 *
 * 支持（够验收证据 tests.md / 报告用的 GitHub 风格子集）：
 * - 标题（# / 下划线式）、段落（单换行保留为 <br>）、分隔线、引用
 * - 代码围栏 ``` / ~~~（复用 syntax.js 的 highlight.js 上色，认不出的语言只转义）
 * - 有序 / 无序列表（可嵌套、可带 checkbox 任务项）
 * - GFM 表格（:--- / :---: / ---: 对齐）
 * - 行内：`code`、**粗体**、*斜体*、~~删除线~~、[链接](url)、![图片](url)、自动链接
 *
 * 安全：原文 HTML 一律转义（只放行 <br>），链接/图片 URL 做协议白名单
 * （http/https/mailto/tel/相对地址；图片额外允许 data:image/*），不产生可执行 HTML。
 */
import { escapeHtml, highlightHtml } from './syntax.js';

/** 后缀判断：哪些证据文件走 Markdown 渲染预览 */
export function isMarkdownFile(name) {
  return /\.(md|markdown|mdx)$/i.test(String(name || '').trim());
}

/** HTML 属性值转义（比 escapeHtml 多转引号） */
function escapeAttr(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** URL 协议白名单：过滤 javascript: / vbscript: / file: 等，返回 '' 表示不允许 */
export function safeUrl(raw, kind = 'link') {
  const u = String(raw ?? '').trim();
  if (!u) return '';
  if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
  if (kind === 'image' && /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(u)) return u;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u)) return '';
  if (u.startsWith('//')) return '';
  return u;
}

function resolveUrl(ctx, raw, kind) {
  let u = String(raw ?? '').trim();
  if (!u) return '';
  // 去掉尖括号包裹的 <url>
  if (u.startsWith('<') && u.endsWith('>')) u = u.slice(1, -1).trim();
  try {
    const mapped = ctx.resolveUrl(u, kind);
    if (mapped != null) u = String(mapped).trim();
  } catch {}
  return safeUrl(u, kind);
}

/* ---------------- 行内 ---------------- */

/** 还原占位符（代码 span / 链接 / 自动链接），支持嵌套（链接文字里有行内代码等） */
function restoreTokens(s, ctx) {
  let out = s;
  for (let pass = 0; pass < 10; pass += 1) {
    if (!out.includes('\u0001')) break;
    out = out.replace(/\u0001(\d+)\u0002/g, (whole, id) => {
      const v = ctx.tokens[Number(id)];
      return v == null ? '' : v;
    });
  }
  return out;
}

/** 从 URL / 链接文字里去掉内联标记，生成 alt 文本 */
function altText(raw) {
  return String(raw ?? '')
    .replace(/\u0001\d+\u0002/g, '')
    .replace(/[*_`~]/g, '')
    .trim();
}

function inline(src, ctx, depth = 0) {
  const addToken = (html) => {
    const id = ctx.tokens.length;
    ctx.tokens.push(html);
    return `\u0001${id}\u0002`;
  };
  let s = String(src ?? '');

  // 1) 行内代码：`code`（多个反引号也可，内容不再解析）
  s = s.replace(/(`+)([\s\S]*?)\1(?!`)/g, (whole, ticks, code) => {
    let c = code;
    if (c.length > 1 && c.startsWith(' ') && c.endsWith(' ') && c.trim()) c = c.slice(1, -1);
    return addToken(`<code>${escapeHtml(c)}</code>`);
  });

  if (depth === 0) {
    // 2) 图片 ![alt](url "title")
    s = s.replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"([^"]*)")?\s*\)/g, (whole, alt, url, title) => {
      const u = resolveUrl(ctx, url, 'image');
      if (!u) return whole;
      const t = title ? ` title="${escapeAttr(title)}"` : '';
      return addToken(
        `<img class="md-img" src="${escapeAttr(u)}" alt="${escapeAttr(altText(alt))}"${t} loading="lazy" />`
      );
    });

    // 3) 链接 [text](url "title")
    s = s.replace(/\[([^\]]+)\]\(\s*<?([^\s)>]+)>?(?:\s+"([^"]*)")?\s*\)/g, (whole, text, url, title) => {
      const u = resolveUrl(ctx, url, 'link');
      if (!u) return whole;
      const t = title ? ` title="${escapeAttr(title)}"` : '';
      const inner = inline(text, ctx, depth + 1);
      return addToken(`<a href="${escapeAttr(u)}" target="_blank" rel="noopener noreferrer"${t}>${inner}</a>`);
    });

    // 4) 尖括号自动链接 <https://…> / <mailto:…>
    s = s.replace(/<(https?:\/\/[^>\s]+|mailto:[^>\s]+)>/gi, (whole, url) => {
      const u = resolveUrl(ctx, url, 'link');
      if (!u) return whole;
      return addToken(`<a href="${escapeAttr(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`);
    });

    // 5) 裸 URL 自动链接（尾部句读 / 配不平的右括号留给正文）
    s = s.replace(/(^|[\s(（[【])((?:https?:\/\/)[^\s<>"'）)\]】]+)/g, (whole, lead, raw) => {
      let url = raw;
      let tail = '';
      for (;;) {
        if (/[.,;:!?，。；：！？、]$/.test(url)) {
          tail = url.slice(-1) + tail;
          url = url.slice(0, -1);
          continue;
        }
        const open = (url.match(/\(/g) || []).length;
        const close = (url.match(/\)/g) || []).length;
        if (close > open && url.endsWith(')')) {
          tail = ')' + tail;
          url = url.slice(0, -1);
          continue;
        }
        break;
      }
      if (!url) return whole;
      const u = resolveUrl(ctx, url, 'link');
      if (!u) return whole;
      return `${lead}${addToken(
        `<a href="${escapeAttr(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
      )}${tail}`;
    });
  }

  // 6) 普通文本：先转义 HTML（只放行 <br>），再做强调 / 换行
  s = escapeHtml(s).replace(/&lt;br\s*\/?&gt;/gi, '<br>');

  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  s = s.replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, '<strong><em>$2</em></strong>');
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(
    /(^|[\s(（[{>，。；：、])__(?=\S)([\s\S]*?\S)__(?=$|[\s)）\]}<!.,;:，。；：、])/g,
    '$1<strong>$2</strong>'
  );
  s = s.replace(/\*(?=\S)([\s\S]*?\S)\*/g, '<em>$1</em>');
  s = s.replace(
    /(^|[\s(（[{>，。；：、])_(?=\S)([\s\S]*?\S)_(?=$|[\s)）\]}<!.,;:，。；：、])/g,
    '$1<em>$2</em>'
  );

  s = s.replace(/\n/g, '<br>');
  return restoreTokens(s, ctx);
}

/* ---------------- 块级 ---------------- */

const RE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`]*)$/;
const RE_ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RE_HR = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const RE_QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const RE_ITEM = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const RE_DELIM_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

function isBlank(line) {
  return /^\s*$/.test(line);
}

function countIndent(line) {
  return (/^ */.exec(line) || [''])[0].length;
}

function matchItem(line) {
  const m = RE_ITEM.exec(line);
  if (!m) return null;
  const indent = m[1].length;
  const marker = m[2];
  const ordered = /\d/.test(marker);
  const afterMarker = line.slice(indent + marker.length);
  const spaces = (/^[ \t]*/.exec(afterMarker) || [''])[0].length;
  const contentStart = indent + marker.length + Math.max(1, spaces);
  return {
    indent,
    ordered,
    marker,
    start: ordered ? parseInt(marker, 10) : null,
    contentIndent: contentStart,
    content: line.slice(contentStart),
  };
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

function alignOf(cell) {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return '';
}

function isTableStart(lines, i) {
  const head = lines[i];
  const delim = lines[i + 1];
  if (!head || !delim) return false;
  if (!head.includes('|')) return false;
  if (!RE_DELIM_ROW.test(delim)) return false;
  const hCells = splitTableRow(head);
  const dCells = splitTableRow(delim);
  if (!hCells.length || dCells.length !== hCells.length) return false;
  return dCells.every((c) => /^:?-+:?$/.test(c));
}

function startsBlockAt(lines, i) {
  const line = lines[i];
  if (RE_FENCE.test(line) || RE_ATX.test(line) || RE_HR.test(line) || RE_QUOTE.test(line)) return true;
  if (matchItem(line)) return true;
  if (isTableStart(lines, i)) return true;
  return false;
}

function renderTable(lines, start, ctx) {
  const headCells = splitTableRow(lines[start]);
  const aligns = splitTableRow(lines[start + 1]).map(alignOf);
  const w = headCells.length;
  const cellTag = (tag, content, col) => {
    const align = aligns[col] || '';
    const style = align ? ` style="text-align:${align}"` : '';
    return `<${tag}${style}>${inline(content, ctx)}</${tag}>`;
  };
  let html = '<div class="md-table-wrap"><table class="md-table"><thead><tr>';
  for (let c = 0; c < w; c += 1) html += cellTag('th', headCells[c] ?? '', c);
  html += '</tr></thead><tbody>';
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line) || !line.includes('|')) break;
    if (RE_FENCE.test(line) || RE_ATX.test(line) || RE_QUOTE.test(line)) break;
    const cells = splitTableRow(line);
    html += '<tr>';
    for (let c = 0; c < w; c += 1) html += cellTag('td', cells[c] ?? '', c);
    html += '</tr>';
    i += 1;
  }
  html += '</tbody></table></div>';
  return { html, next: i };
}

function fenceBlock(lines, start, ctx) {
  const m = RE_FENCE.exec(lines[start]);
  const fence = m[1];
  const ch = fence[0];
  const info = String(m[2] || '').trim();
  const lang = (info.split(/\s+/)[0] || '').toLowerCase();
  const closeRe = new RegExp(`^ {0,3}${ch === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
  const body = [];
  let i = start + 1;
  while (i < lines.length && !closeRe.test(lines[i])) {
    body.push(lines[i]);
    i += 1;
  }
  if (i < lines.length) i += 1; // 跳过收尾围栏
  const code = body.join('\n');
  const highlighted = highlightHtml(code, lang || '');
  const label = lang ? `<span class="md-code-lang">${escapeHtml(lang)}</span>` : '';
  const html = `<div class="md-code">${label}<pre><code class="hl-code">${highlighted}</code></pre></div>`;
  return { html, next: i };
}

function parseList(lines, start, ctx) {
  const first = matchItem(lines[start]);
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const items = [];
  let cur = null;
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j])) j += 1;
      if (j >= lines.length) break;
      const next = lines[j];
      const nm = matchItem(next);
      const nextIndent = countIndent(next);
      if (nm && nm.indent === baseIndent && nm.ordered === ordered) {
        i = j;
        continue;
      }
      if (cur && nextIndent > baseIndent) {
        cur.lines.push('');
        i += 1;
        continue;
      }
      break;
    }
    const m = matchItem(line);
    if (m && m.indent === baseIndent && m.ordered === ordered) {
      cur = { start: m.start, lines: [m.content], contentIndent: m.contentIndent };
      items.push(cur);
      i += 1;
      continue;
    }
    if (m && m.indent <= baseIndent) break;
    if (!cur) break;
    const ind = countIndent(line);
    if (ind > baseIndent) {
      const strip = Math.min(ind, cur.contentIndent);
      cur.lines.push(line.slice(strip));
      i += 1;
      continue;
    }
    if (!startsBlockAt(lines, i)) {
      cur.lines.push(line.trim());
      i += 1;
      continue;
    }
    break;
  }

  const tag = ordered ? 'ol' : 'ul';
  const startAttr = ordered && first.start !== 1 ? ` start="${first.start}"` : '';
  const parts = [`<${tag}${startAttr}>`];
  for (const item of items) {
    let task = null;
    const tm = /^\[([ xX])\]\s+(.*)$/.exec(item.lines[0]);
    if (tm) {
      task = tm[1].toLowerCase() === 'x';
      item.lines[0] = tm[2];
    }
    const tight = !item.lines.includes('');
    const inner = parseBlocks(item.lines, ctx, { tight }).trim();
    const cls = task === null ? '' : ' class="md-task"';
    const box = task === null ? '' : `<input type="checkbox" disabled${task ? ' checked' : ''} />`;
    parts.push(`<li${cls}>${box}${inner}</li>`);
  }
  parts.push(`</${tag}>`);
  return { html: parts.join(''), next: i };
}

function parseBlocks(lines, ctx, opts = {}) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }
    if (RE_FENCE.test(line)) {
      const r = fenceBlock(lines, i, ctx);
      out.push(r.html);
      i = r.next;
      continue;
    }
    const hm = RE_ATX.exec(line);
    if (hm) {
      const level = hm[1].length;
      const content = String(hm[2] || '')
        .replace(/[ \t]+#+[ \t]*$/, '')
        .trim();
      out.push(`<h${level}>${inline(content, ctx)}</h${level}>`);
      i += 1;
      continue;
    }
    if (RE_HR.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }
    if (RE_QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        inner.push(RE_QUOTE.exec(lines[i])[1]);
        i += 1;
      }
      out.push(`<blockquote>${parseBlocks(inner, ctx, {})}</blockquote>`);
      continue;
    }
    if (isTableStart(lines, i)) {
      const r = renderTable(lines, i, ctx);
      out.push(r.html);
      i = r.next;
      continue;
    }
    if (matchItem(line)) {
      const r = parseList(lines, i, ctx);
      out.push(r.html);
      i = r.next;
      continue;
    }
    // 下划线式标题：text / ===（h1）、text / ---（h2）
    const nextLine = lines[i + 1] || '';
    if (/^ {0,3}=+[ \t]*$/.test(nextLine)) {
      out.push(`<h1>${inline(line.trim(), ctx)}</h1>`);
      i += 2;
      continue;
    }
    if (/^ {0,3}-+[ \t]*$/.test(nextLine)) {
      out.push(`<h2>${inline(line.trim(), ctx)}</h2>`);
      i += 2;
      continue;
    }
    // 段落：连续的普通行；遇到空行或新块开始停
    const para = [line];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlockAt(lines, i)) {
      // 段落里下一行是下划线标题线 → 停（交给上面标题处理）
      if (/^ {0,3}(=+|-+)[ \t]*$/.test(lines[i])) break;
      para.push(lines[i]);
      i += 1;
    }
    const content = inline(para.join('\n'), ctx);
    out.push(opts.tight ? content : `<p>${content}</p>`);
  }
  return out.join('\n');
}

/**
 * 渲染 Markdown 为 HTML。
 * @param {string} text 原始 Markdown
 * @param {{ resolveUrl?: (url: string, kind: 'link'|'image') => string }} [options]
 */
export function renderMarkdown(text, options = {}) {
  const src = String(text ?? '')
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ');
  const ctx = {
    resolveUrl: typeof options.resolveUrl === 'function' ? options.resolveUrl : null,
    tokens: [],
  };
  if (!ctx.resolveUrl) ctx.resolveUrl = (u) => u;
  return parseBlocks(src.split('\n'), ctx, {}).trim();
}
