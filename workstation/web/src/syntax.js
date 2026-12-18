/**
 * 代码预览 / diff 的语法着色（highlight.js，common 包 36 种语言）。
 * 纯函数、无 DOM 依赖，便于单测：test/syntax.test.js。
 *
 * - languageOf(path)：按扩展名 / 文件名猜语言，猜不到返回 ''（调用方退化为纯文本）
 * - highlightHtml(text, lang)：整段高亮成 HTML（hljs 已做过转义，只会多出 <span class="hljs-xxx">）
 * - splitHighlightedLines(html)：按行切开并保持 <span> 配对（跨行的注释 / 字符串每行照样有颜色）
 * - highlightLines(text, lang)：整段高亮 → 按行切开（行数与 text.split('\n') 一致）
 * - highlightLine(text, lang)：单行高亮（diff 的逐行用）
 * - colorizeBrackets(html)：{} [] () 按嵌套层级上色（模仿 VS Code / 编辑器里彩虹括号）
 */
import hljs from 'highlight.js/lib/common';

/** 扩展名 → hljs 语言名（没收录的返回 ''，预览退化成纯文本，不报错） */
const EXT_LANG = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  vue: 'xml',
  html: 'xml',
  htm: 'xml',
  xhtml: 'xml',
  xml: 'xml',
  svg: 'xml',
  csproj: 'xml',
  props: 'xml',
  targets: 'xml',
  xaml: 'xml',
  wxml: 'xml',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'ini',
  properties: 'ini',
  editorconfig: 'ini',
  sql: 'sql',
  go: 'go',
  py: 'python',
  pyw: 'python',
  cs: 'csharp',
  csx: 'csharp',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  rs: 'rust',
  rb: 'ruby',
  php: 'php',
  lua: 'lua',
  swift: 'swift',
  m: 'objectivec',
  mm: 'objectivec',
  r: 'r',
  pl: 'perl',
  vb: 'vbnet',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  diff: 'diff',
  patch: 'diff',
  graphql: 'graphql',
  gql: 'graphql',
  makefile: 'makefile',
};

/** 没有扩展名 / 特例文件名 → 语言 */
const NAME_LANG = {
  makefile: 'makefile',
  '.env': 'ini',
  '.editorconfig': 'ini',
  '.gitignore': 'ini',
  '.npmrc': 'ini',
  '.prettierrc': 'json',
  '.eslintrc': 'json',
  '.babelrc': 'json',
};

/** 按路径猜语言；不认识返回 '' */
export function languageOf(filePath) {
  const p = String(filePath || '').replace(/\\/g, '/');
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  if (!base) return '';
  if (NAME_LANG[base]) return NAME_LANG[base];
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  const ext = base.slice(dot + 1);
  return EXT_LANG[ext] || '';
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 整段高亮成 HTML（不认识的語言 → 纯文本转义） */
export function highlightHtml(text, lang) {
  const raw = String(text ?? '');
  if (!raw) return '';
  if (!lang || !hljs.getLanguage(lang)) return escapeHtml(raw);
  try {
    return hljs.highlight(raw, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(raw);
  }
}

/** 单行高亮（diff 逐行用；上下文跨行断掉可接受） */
export function highlightLine(text, lang) {
  const raw = String(text ?? '');
  if (!raw || !lang || !hljs.getLanguage(lang)) return escapeHtml(raw);
  return colorizeBrackets(highlightHtml(raw, lang)).replace(/\n/g, '');
}

/**
 * 把 hljs 输出的 HTML 按行切开，并保证每行里的 <span> 都配对：
 * 遇到换行时先把当前已开的 span 补上 </span>，下一行开头再原样重开。
 * （这样跨行的块注释 / 多行字符串每一行也都有颜色）
 */
export function splitHighlightedLines(html) {
  const src = String(html ?? '');
  const lines = [];
  const stack = [];
  let cur = '';
  const TAG_RE = /^<\/?span[^>]*>/;
  let i = 0;
  const endLine = () => {
    let line = cur;
    for (let k = stack.length - 1; k >= 0; k -= 1) line += '</span>';
    lines.push(line);
    cur = stack.join('');
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '<') {
      const m = TAG_RE.exec(src.slice(i));
      if (m) {
        const tag = m[0];
        if (tag.startsWith('</')) stack.pop();
        else stack.push(tag);
        cur += tag;
        i += tag.length;
        continue;
      }
      const close = src.indexOf('>', i);
      const tag = close < 0 ? src.slice(i) : src.slice(i, close + 1);
      cur += tag;
      i += tag.length;
      continue;
    }
    if (ch === '\n') {
      endLine();
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  let last = cur;
  for (let k = stack.length - 1; k >= 0; k -= 1) last += '</span>';
  lines.push(last);
  return lines;
}

/**
 * 整段文本 → 每行一段 HTML（下标与 text.split('\n') 一一对应）。
 * lang 为空 / 不认识 → 每行只做 HTML 转义。
 */
export function highlightLines(text, lang) {
  const raw = String(text ?? '');
  if (!raw) return [];
  if (!lang || !hljs.getLanguage(lang)) return raw.split('\n').map(escapeHtml);
  return splitHighlightedLines(colorizeBrackets(highlightHtml(raw, lang)));
}

/** 括号彩虹色：按当前嵌套深度（所有括号合算，跟 VS Code 一致）轮流上色；只看 hljs 的 punctuation 片段 */
const BRACKET_CLASSES = ['br0', 'br1', 'br2'];

export function colorizeBrackets(html) {
  const src = String(html ?? '');
  let depth = 0;
  return src.replace(/<span class="hljs-punctuation">([{}\[\]()])<\/span>/g, (whole, ch) => {
    const isOpen = ch === '{' || ch === '[' || ch === '(';
    if (isOpen) depth += 1;
    else depth = Math.max(0, depth - 1);
    const cls = BRACKET_CLASSES[(isOpen ? depth - 1 : depth) % BRACKET_CLASSES.length];
    return `<span class="hljs-punctuation br ${cls}">${ch}</span>`;
  });
}
