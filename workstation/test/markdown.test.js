import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, isMarkdownFile, safeUrl } from '../web/src/markdown.js';

test('isMarkdownFile：.md / .markdown / .mdx（大小写不敏感）走 Markdown 预览，其它文件不匹配', () => {
  assert.equal(isMarkdownFile('tests.md'), true);
  assert.equal(isMarkdownFile('REPORT.MD'), true);
  assert.equal(isMarkdownFile('a/b/notes.markdown'), true);
  assert.equal(isMarkdownFile('doc.mdx'), true);
  assert.equal(isMarkdownFile('shot.png'), false);
  assert.equal(isMarkdownFile('tests.md.bak'), false);
  assert.equal(isMarkdownFile('log.txt'), false);
  assert.equal(isMarkdownFile(''), false);
});

test('标题 / 段落 / 分隔线 / 引用 / 下划线标题', () => {
  const html = renderMarkdown(
    ['# 验收记录', '', '普通段落第一行', '第二行', '', '### 三级 **加粗** 标题', '', '> 引用一句', '> 第二行', '', '---'].join('\n')
  );
  assert.match(html, /<h1>验收记录<\/h1>/);
  assert.match(html, /<p>普通段落第一行<br>第二行<\/p>/);
  assert.match(html, /<h3>三级 <strong>加粗<\/strong> 标题<\/h3>/);
  assert.match(html, /<blockquote><p>引用一句<br>第二行<\/p><\/blockquote>/);
  assert.match(html, /<hr \/>/);

  const setext = renderMarkdown('大标题\n===\n\n小标题\n---');
  assert.match(setext, /<h1>大标题<\/h1>/);
  assert.match(setext, /<h2>小标题<\/h2>/);
});

test('行内格式：行内代码 / 粗体 / 斜体 / 删除线 / snake_case 不被误伤', () => {
  const html = renderMarkdown(
    '运行 `npm test` 通过；**全绿**、*斜体*、~~删除~~、a_b_c 和 my_var_name 保持原样，`**不是粗体**` 也不解析。'
  );
  assert.match(html, /<code>npm test<\/code>/);
  assert.match(html, /<strong>全绿<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<del>删除<\/del>/);
  assert.match(html, /a_b_c 和 my_var_name/);
  assert.match(html, /<code>\*\*不是粗体\*\*<\/code>/);
});

test('代码围栏：```js 高亮（hljs span）、未知语言与 ~~~ 都转义且不丢内容', () => {
  const html = renderMarkdown(
    ['```js', 'const port = 8000;', '```', '', '```unknownlang', '<b>raw</b>', '```', '', '~~~python', 'print("hi")', '~~~'].join('\n')
  );
  assert.match(html, /<span class="md-code-lang">js<\/span>/);
  assert.match(html, /hljs-keyword">const/);
  assert.match(html, /hljs-number">8000/);
  assert.match(html, /<span class="md-code-lang">unknownlang<\/span>/);
  assert.match(html, /&lt;b&gt;raw&lt;\/b&gt;/);
  assert.match(html, /<span class="md-code-lang">python<\/span>/);
  assert.match(html, /hljs-string">&quot;hi&quot;|<span class="hljs-built_in">print<\/span>/);
});

test('列表：无序 / 有序（起始号）/ 嵌套 / 任务列表', () => {
  const html = renderMarkdown(
    [
      '- 第一项',
      '- 第二项',
      '  - 嵌套 A',
      '  - 嵌套 B',
      '    - 再深一层',
      '',
      '3. 步骤三',
      '4. 步骤四',
      '',
      '- [ ] 待办',
      '- [x] 已完成',
    ].join('\n')
  );
  const flat = html.replace(/\n/g, '');
  assert.match(
    flat,
    /<ul><li>第一项<\/li><li>第二项<ul><li>嵌套 A<\/li><li>嵌套 B<ul><li>再深一层<\/li><\/ul><\/li><\/ul><\/li><\/ul>/
  );
  assert.match(flat, /<ol start="3"><li>步骤三<\/li><li>步骤四<\/li><\/ol>/);
  assert.match(flat, /<li class="md-task"><input type="checkbox" disabled \/>待办<\/li>/);
  assert.match(flat, /<li class="md-task"><input type="checkbox" disabled checked \/>已完成<\/li>/);
});

test('GFM 表格：表头 / 对齐 / 单元格内行内代码与转义竖线', () => {
  const html = renderMarkdown(
    [
      '| # | 位置 | 结果 | 备注 |',
      '|---|---|:---:|---:|',
      '| 1 | `web/src/markdown.js` | 通过 | a \\| b |',
      '| 2 | **核心** | 失败 | <br>换行 |',
    ].join('\n')
  );
  assert.match(html, /<table class="md-table"><thead><tr>/);
  assert.match(html, /<th>#<\/th><th>位置<\/th><th style="text-align:center">结果<\/th><th style="text-align:right">备注<\/th>/);
  assert.match(html, /<td><code>web\/src\/markdown\.js<\/code><\/td>/);
  assert.match(html, /style="text-align:right">a \| b<\/td>/);
  assert.match(html, /<td><strong>核心<\/strong><\/td>/);
  assert.match(html, /style="text-align:right"><br>换行<\/td>/);
  assert.match(html, /<\/tbody><\/table>/);
});

test('链接 / 图片：resolveUrl 改写相对路径，保留协议白名单', () => {
  const calls = [];
  const html = renderMarkdown(
    '![截图](shot.png "大图") 和 [证据](tests.md)，外链 [站点](https://example.com/a?x=1&y=2)，锚点 [目录](#1)',
    {
      resolveUrl: (url, kind) => {
        calls.push([url, kind]);
        if (/^[a-z]+:/i.test(url) || url.startsWith('#')) return url;
        return `/api/task-evidence?id=t1&file=${url}`;
      },
    }
  );
  assert.match(html, /<img class="md-img" src="\/api\/task-evidence\?id=t1&amp;file=shot\.png" alt="截图" title="大图" loading="lazy" \/>/);
  assert.match(html, /<a href="\/api\/task-evidence\?id=t1&amp;file=tests\.md" target="_blank" rel="noopener noreferrer">证据<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">站点<\/a>/);
  assert.match(html, /href="#1"/);
  assert.deepEqual(calls, [
    ['shot.png', 'image'],
    ['tests.md', 'link'],
    ['https://example.com/a?x=1&y=2', 'link'],
    ['#1', 'link'],
  ]);
});

test('安全：原文 HTML 转义（只放行 <br>）、javascript:/data: 链接与图片不生成危险标签', () => {
  const html = renderMarkdown(
    [
      '<script>alert(1)</script>',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[点我](javascript:alert(1))',
      '',
      '![坏图](javascript:alert(1))',
      '',
      '[data](data:text/html;base64,PHNjcmlwdD4=)',
      '',
      '行一<br>行二<br/>行三',
    ].join('\n')
  );
  assert.ok(!/<script/i.test(html));
  assert.ok(!/<img[^>]*onerror/i.test(html));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!/href="javascript:/i.test(html));
  assert.ok(!/src="javascript:/i.test(html));
  assert.ok(!/href="data:/i.test(html));
  assert.match(html, /行一<br>行二<br>行三/);
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('data:text/html;base64,AAA='), '');
  assert.equal(safeUrl('vbscript:msgbox(1)'), '');
  assert.equal(safeUrl('https://a.b/c'), 'https://a.b/c');
  assert.equal(safeUrl('mailto:a@b.c'), 'mailto:a@b.c');
  assert.equal(safeUrl('data:image/png;base64,iVBORw0KGgo=', 'image'), 'data:image/png;base64,iVBORw0KGgo=');
});

test('自动链接（尖括号 / 裸 URL）与嵌套格式', () => {
  const html = renderMarkdown(
    [
      '见 <https://example.com/x> 与 https://example.com/y。',
      '',
      '**粗体里有 `code` 和 [链接](https://a.b)**',
      '',
      '**粗体 ~~删除~~ 结束**',
      '',
      '~~删除 **粗体**~~',
    ].join('\n')
  );
  assert.match(html, /<a href="https:\/\/example\.com\/x"[^>]*>https:\/\/example\.com\/x<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.com\/y"[^>]*>https:\/\/example\.com\/y<\/a>。/);
  assert.match(html, /<strong>粗体里有 <code>code<\/code> 和 <a href="https:\/\/a\.b"/);
  assert.match(html, /<strong>粗体 <del>删除<\/del> 结束<\/strong>/);
  assert.match(html, /<del>删除 <strong>粗体<\/strong><\/del>/);
});

test('完整验收记录样例：标题 + 列表 + 代码块 + 表格都能渲染且不残留占位符', () => {
  const md = [
    '# 验证记录',
    '',
    '日期：2026-12-18',
    '',
    '## 1. 命令',
    '',
    '- 执行 `npm test`',
    '- 结果：**全绿**',
    '',
    '```bash',
    'npm test 2>&1 | tail -5',
    '```',
    '',
    '| 项 | 结果 |',
    '|---|---|',
    '| 单测 | 通过 |',
    '| 构建 | 通过 |',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<h1>验证记录<\/h1>/);
  assert.match(html, /<h2>1\. 命令<\/h2>/);
  assert.match(html, /<li>执行 <code>npm test<\/code><\/li>/);
  assert.match(html, /<li>结果：<strong>全绿<\/strong><\/li>/);
  assert.match(html, /<span class="md-code-lang">bash<\/span>/);
  assert.match(html, /<table class="md-table">/);
  assert.ok(!html.includes('\u0001') && !html.includes('\u0002'));
});
