import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTitlePrompt, cleanTitle, summarizeTitle } from '../server/pi-title.js';

test('cleanTitle：去引号/括号/标点，取第一行，超长截断', () => {
  assert.equal(cleanTitle('“修复登录页样式”'), '修复登录页样式');
  assert.equal(cleanTitle('\n\n  # 修复登录页样式。\n多余的解释'), '修复登录页样式');
  assert.equal(cleanTitle('《部署脚本排查》'), '部署脚本排查');
  assert.equal(cleanTitle('   '), null);
  assert.equal(cleanTitle(''), null);
  assert.equal(cleanTitle(null), null);
  assert.equal(cleanTitle('一'.repeat(50)).length, 30);
});

test('buildTitlePrompt：包含消息原文并截断超长输入', () => {
  const p = buildTitlePrompt('  帮我   修复\n登录页  ');
  assert.ok(p.includes('帮我 修复 登录页'));
  assert.ok(buildTitlePrompt('x'.repeat(5000)).length < 2100);
});

test('summarizeTitle：prompt 走 stdin，读取 stdout 并清洗（用 node 桩命令）', async () => {
  const cmd = process.execPath;
  const title = await summarizeTitle('帮我修复登录页样式', {
    command: cmd,
    args: ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('“修复登录页样式”'))"],
    timeoutMs: 10000,
  });
  assert.equal(title, '修复登录页样式');

  const echo = await summarizeTitle('hello-world', {
    command: cmd,
    args: [
      '-e',
      "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(s.includes('hello-world')?'收到消息':'没收到'))",
    ],
    timeoutMs: 10000,
  });
  assert.equal(echo, '收到消息');

  // 非零退出 → null
  const bad = await summarizeTitle('x', { command: cmd, args: ['-e', 'process.exit(1)'], timeoutMs: 5000 });
  assert.equal(bad, null);

  // 超时 → null
  const slow = await summarizeTitle('x', {
    command: cmd,
    args: ['-e', 'setTimeout(()=>{},10000)'],
    timeoutMs: 400,
  });
  assert.equal(slow, null);
});
