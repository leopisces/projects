import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTerminalColorReplies } from '../web/src/terminal-replies.js';

test('stripTerminalColorReplies：去掉 OSC 颜色查询回复，保留普通输入和焦点报告', () => {
  const fg = '\x1b]10;rgb:d4d4/d4d4/d4d4\x1b\\';
  const bg = '\x1b]11;rgb:1e1e/1e1e/1e1e\x07';
  const pal = '\x1b]4;6;rgb:1111/a8a8/cdcd\x1b\\';

  assert.equal(stripTerminalColorReplies(fg), '');
  assert.equal(stripTerminalColorReplies(bg), '');
  assert.equal(stripTerminalColorReplies(pal), '');
  assert.equal(stripTerminalColorReplies(fg + bg + pal), '');

  // 普通输入原样保留
  assert.equal(stripTerminalColorReplies('hello 世界'), 'hello 世界');
  assert.equal(stripTerminalColorReplies('\r'), '\r');
  // 焦点报告保留（pi 会消费）
  assert.equal(stripTerminalColorReplies('\x1b[I'), '\x1b[I');
  assert.equal(stripTerminalColorReplies('\x1b[O'), '\x1b[O');
  // 颜色回复 + 真实输入混合 → 只留真实输入
  assert.equal(stripTerminalColorReplies(`abc${fg}def`), 'abcdef');
  // 非 rgb 形式的 OSC（如超链接 OSC 8）不动
  assert.equal(stripTerminalColorReplies('\x1b]8;;\x07'), '\x1b]8;;\x07');
});
