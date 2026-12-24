import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalClipboardKey } from '../web/src/terminal-clipboard.js';

// 会话终端「复制粘贴内容两份」（2026-12-24 修）：
// TerminalPane 的 attachCustomKeyEventHandler 里 Ctrl+V 自己 readText + sendInput 是**对的**，
// 问题是少了一句 ev.preventDefault()：xterm 的 custom key handler 返回 false 只是「xterm 不处理这个键」，
// 不会阻止浏览器默认动作 → 原生 paste 事件照样落到 xterm 的隐藏 textarea 上，xterm 的 handlePasteEvent
// 再发一遍 → PTY 收到两帧一模一样的 input（实测终端里显示 DUPCHECKDUPCHECK、WS input 帧 = 2）。
// 反过来「让给 xterm 原生 paste」也不行：xterm 把换行统一成 \r，ConPTY 又吃掉 bracketed paste 标记
// （实测 ESC[200~L1\rL2 ESC[201~ → 子进程只收到 L1\rL2）→ pi 把 \r 当回车，多行粘贴被提交。
// 这份测试 = 纯函数判定 + 源码契约（Ctrl+V 分支必须 preventDefault 后再自己 readText 发 input）。

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const paneSrc = fs.readFileSync(path.join(root, 'web', 'src', 'TerminalPane.vue'), 'utf8');

/** 去掉行注释 / 块注释，只留真正会执行的代码（避免注释里的词把契约断言绊倒） */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

const k = (over = {}) => ({ type: 'keydown', key: 'v', ctrlKey: true, ...over });

test('Ctrl+V：判定为 paste（自己读剪贴板发 input，调用方负责 preventDefault）', () => {
  assert.equal(terminalClipboardKey(k(), false), 'paste');
  assert.equal(terminalClipboardKey(k(), true), 'paste');
  // Ctrl+Shift+V（粘贴为纯文本）/ Cmd+V（mac）同样走自己 paste
  assert.equal(terminalClipboardKey(k({ shiftKey: true }), false), 'paste');
  assert.equal(terminalClipboardKey(k({ ctrlKey: false, metaKey: true }), false), 'paste');
});

test('Ctrl+C：有选区 / Shift 走自己写剪贴板，无选区照常把 ^C 发给终端', () => {
  assert.equal(terminalClipboardKey(k({ key: 'c' }), true), 'copy');
  assert.equal(terminalClipboardKey(k({ key: 'c', shiftKey: true }), false), 'copy'); // Ctrl+Shift+C（Chromium 不认的复制键）
  assert.equal(terminalClipboardKey(k({ key: 'c' }), false), 'pass'); // 无选区 Ctrl+C → ^C 发终端
});

test('其它组合键不受影响：Alt+V（pi 粘贴图片）/ 普通按键 / 大小写键名都交 xterm 默认处理', () => {
  assert.equal(terminalClipboardKey(k({ altKey: true, ctrlKey: false }), false), 'pass'); // Alt+V 给 pi 自己处理
  assert.equal(terminalClipboardKey(k({ altKey: true }), false), 'pass'); // Ctrl+Alt+V 也不拦
  assert.equal(terminalClipboardKey(k({ key: 'a' }), false), 'pass');
  assert.equal(terminalClipboardKey(k({ key: 'V', ctrlKey: false }), false), 'pass'); // 不带 Ctrl 的 v 是普通输入
  assert.equal(terminalClipboardKey(null, false), 'pass');
});

test('源码契约：Ctrl+V 分支必须先 preventDefault 再自己 readText + sendInput（否则原生 paste 会再发一遍）', () => {
  const code = stripComments(paneSrc);
  assert.match(code, /import\s*\{[^}]*terminalClipboardKey[^}]*\}\s*from\s*'\.\/terminal-clipboard\.js'/);
  assert.match(code, /terminalClipboardKey\(ev,\s*term\.hasSelection\(\)\)/);
  // 取 installClipboard 里 Ctrl+V（paste）那段分支
  const at = code.indexOf('function installClipboard()');
  assert.ok(at >= 0, 'TerminalPane.vue 里要有 installClipboard()');
  const body = code.slice(at, code.indexOf('\n}', at));
  const pasteAt = body.search(/action === 'paste'/);
  assert.ok(pasteAt >= 0, '剪贴板处理里要有 action === \'paste\' 分支');
  const branch = body.slice(pasteAt);
  assert.match(branch, /ev\.preventDefault\(\)/, 'Ctrl+V 分支必须 ev.preventDefault()（不拦 → 浏览器原生 paste 再发一遍 = 粘两份）');
  assert.match(branch, /readText\s*\(\s*\)/, 'Ctrl+V 分支自己读剪贴板文本');
  assert.match(branch, /sendInput\(props\.sessionId,\s*text\)/, 'Ctrl+V 分支把读到的文本发给 PTY');
  // preventDefault 必须在 readText / sendInput 之前（同步拦住默认 paste）
  assert.ok(branch.indexOf('ev.preventDefault()') < branch.indexOf('readText'), 'preventDefault 要在 readText 之前');
  // 不许把 Ctrl+V 直接让给 xterm 原生 paste（换行会被改成 \r，ConPTY 吃掉 bracketed 标记 → pi 当成回车提交）
  assert.doesNotMatch(branch, /action === 'native'/, 'Ctrl+V 不能交回 xterm 原生 paste（会改动换行符）');
});
