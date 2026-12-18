import test from 'node:test';
import assert from 'node:assert/strict';
import {
  languageOf,
  escapeHtml,
  highlightHtml,
  highlightLine,
  highlightLines,
  splitHighlightedLines,
  colorizeBrackets,
} from '../web/src/syntax.js';

/** 每行里 <span> 开闭数量必须相等（跨行高亮不会漏闭合） */
function assertBalanced(lines) {
  for (const l of lines) {
    const open = (l.match(/<span\b/g) || []).length;
    const close = (l.match(/<\/span>/g) || []).length;
    assert.equal(open, close, `span 不配对: ${l}`);
  }
}

test('languageOf：按扩展名 / 特例文件名猜语言，猜不到返回空串', () => {
  assert.equal(languageOf('config.prod.json'), 'json');
  assert.equal(languageOf('D:\\Codes\\projects\\workstation\\web\\src\\App.vue'), 'xml');
  assert.equal(languageOf('web/src/syntax.js'), 'javascript');
  assert.equal(languageOf('a/b/c.TSX'), 'typescript');
  assert.equal(languageOf('style.scss'), 'scss');
  assert.equal(languageOf('README.md'), 'markdown');
  assert.equal(languageOf('docker-compose.yml'), 'yaml');
  assert.equal(languageOf('Program.cs'), 'csharp');
  assert.equal(languageOf('main.go'), 'go');
  assert.equal(languageOf('query.sql'), 'sql');
  assert.equal(languageOf('Makefile'), 'makefile');
  assert.equal(languageOf('.env'), 'ini');
  assert.equal(languageOf('LICENSE'), '');
  assert.equal(languageOf('a.unknownext'), '');
  assert.equal(languageOf(''), '');
});

test('escapeHtml：转义 < > &（非高亮文本走这里）', () => {
  assert.equal(escapeHtml('<a href="x">&</a>'), '&lt;a href="x"&gt;&amp;&lt;/a&gt;');
  assert.equal(escapeHtml(''), '');
});

test('highlightLines：JSON 着色（键 / 字符串 / 数字 / 布尔 / 括号）+ 行数与原文本一致', () => {
  const text = JSON.stringify(
    { port: 8000, cors_origins: ['http://42.fortooee.cn'], docs_enabled: false, z: null },
    null,
    2
  );
  const lines = highlightLines(text, 'json');
  assert.equal(lines.length, text.split('\n').length);
  assertBalanced(lines);
  const all = lines.join('\n');
  assert.match(all, /<span class="hljs-attr">&quot;port&quot;<\/span>/);
  assert.match(all, /<span class="hljs-number">8000<\/span>/);
  assert.match(all, /<span class="hljs-string">&quot;http:\/\/42.fortooee.cn&quot;<\/span>/);
  assert.match(all, /hljs-keyword">false/);
  assert.match(all, /hljs-keyword">null/);
  // 括号彩虹：顶层 { 是 br0，嵌在里面的 [ 是 br1
  assert.match(lines[0], /hljs-punctuation br br0">\{/);
  assert.match(all, /hljs-punctuation br br1">\[/);
  assert.match(all, /hljs-punctuation br br1">\]/);
  assert.equal((all.match(/hljs-punctuation br br0">\}/g) || []).length, 1);
});

test('highlightLines：跨行的块注释 / 模板字符串，每一行都保持 span 配对且带颜色', () => {
  const js = '/* block\n   comment */\nconst a = [1, 2];\nconst s = `multi\nline ${a}`;';
  const lines = highlightLines(js, 'javascript');
  assert.equal(lines.length, 5);
  assertBalanced(lines);
  assert.match(lines[0], /hljs-comment/);
  assert.match(lines[1], /hljs-comment/);
  assert.match(lines[2], /hljs-keyword">const/);
  assert.match(lines[3], /hljs-string/);
  assert.match(lines[4], /hljs-string/);
  assert.match(lines[4], /hljs-subst/);
});

test('highlightLines / highlightLine：不认识的语言或空文本 → 只做 HTML 转义，不抛错', () => {
  assert.deepEqual(highlightLines('<b>hi</b>\n&x', ''), ['&lt;b&gt;hi&lt;/b&gt;', '&amp;x']);
  assert.deepEqual(highlightLines('<b>hi</b>', 'nope'), ['&lt;b&gt;hi&lt;/b&gt;']);
  assert.deepEqual(highlightLines('', 'json'), []);
  assert.equal(highlightLine('<script>alert(1)</script>', ''), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(highlightLine('', 'json'), '');
  const one = highlightLine('"key": {', 'json');
  assert.match(one, /hljs-attr/);
  assertBalanced([one]);
});

test('高亮输出做了 HTML 转义：文件内容里的标签不会变成真元素（v-html 安全）', () => {
  const json = '{\n  "x": "<img src=x onerror=alert(1)>"\n}';
  const all = highlightLines(json, 'json').join('\n');
  assert.ok(!/<img/i.test(all), '不应出现未转义的 <img> 标签');
  assert.match(all, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // 注释里的标签（JS）同样被转义
  const js = highlightLines('// <b>x</b>\nconst a = 1;', 'javascript').join('\n');
  assert.ok(!/<b>/.test(js));
  assert.match(js, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('splitHighlightedLines：跨行保持嵌套 span 状态', () => {
  const html = '<span class="a">l1\nl2<span class="b">b1\nb2</span>l3</span>';
  const lines = splitHighlightedLines(html);
  assert.equal(lines.length, 3);
  assertBalanced(lines);
  assert.equal(lines[0], '<span class="a">l1</span>');
  assert.equal(lines[1], '<span class="a">l2<span class="b">b1</span></span>');
  assert.equal(lines[2], '<span class="a"><span class="b">b2</span>l3</span>');
});

test('colorizeBrackets：按嵌套深度轮色，闭合括号与对应开括号同色', () => {
  const html =
    '<span class="hljs-punctuation">{</span><span class="hljs-punctuation">[</span><span class="hljs-punctuation">(</span>' +
    '<span class="hljs-punctuation">)</span><span class="hljs-punctuation">]</span><span class="hljs-punctuation">}</span>';
  const out = colorizeBrackets(html);
  const classes = [...out.matchAll(/hljs-punctuation br (br\d)">/g)].map((m) => m[1]);
  assert.deepEqual(classes, ['br0', 'br1', 'br2', 'br2', 'br1', 'br0']);
  // 非括号的标点（冒号 / 逗号）不动
  assert.equal(
    colorizeBrackets('<span class="hljs-punctuation">:</span>'),
    '<span class="hljs-punctuation">:</span>'
  );
});

test('highlightHtml：整段输出可直接用于 v-html（含 < > & 的源码已转义）', () => {
  const html = highlightHtml('const s = "a < b && c > d";', 'javascript');
  assert.match(html, /hljs-keyword/);
  assert.ok(html.includes('a &lt; b &amp;&amp; c &gt; d'));
  assert.equal(highlightHtml('', 'json'), '');
  assert.equal(highlightHtml('x', 'nope'), 'x');
});
