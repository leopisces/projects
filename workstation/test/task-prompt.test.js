import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskPrompt, classifySettledText } from '../server/task-prompt.js';

test('buildTaskPrompt：包含编号/目录/需求 + 自动提交推送与上报指令', () => {
  const p = buildTaskPrompt({ id: 't1', text: '修复登录页样式', cwd: 'D:\\Codes\\x', autoCommit: true });
  assert.match(p, /任务编号：t1/);
  assert.match(p, /工作目录：D:\\Codes\\x/);
  assert.match(p, /修复登录页样式/);
  assert.match(p, /workstation_report/);
  assert.match(p, /git commit \/ git push/);
  assert.match(p, /不需要文档/);
  assert.match(p, /【已完成】/);
  assert.match(p, /【需要人工】/);
});

test('buildTaskPrompt：关闭自动提交时不指示提交推送', () => {
  const p = buildTaskPrompt({ id: 't2', text: '只改代码', cwd: 'D:\\x', autoCommit: false });
  assert.match(p, /不要执行 git commit \/ git push/);
  assert.ok(!/验证通过后，按项目规范提交并推送/.test(p));
});

test('classifySettledText：显式标记分类 + 未上报按 needs_human', () => {
  const done = classifySettledText('【已完成】\n改了 A，测试通过');
  assert.equal(done.status, 'done');
  assert.equal(done.summary, '改了 A，测试通过');

  const nh = classifySettledText('【需要人工】\n需要确认数据库字段');
  assert.equal(nh.status, 'needs_human');
  assert.match(nh.reason, /需要确认数据库字段/);

  const unknown = classifySettledText('我做完了');
  assert.equal(unknown.status, 'needs_human');
  assert.match(unknown.reason, /未显式上报/);
  assert.match(unknown.summary, /我做完了/);

  const empty = classifySettledText('');
  assert.equal(empty.status, 'needs_human');
  assert.match(empty.reason, /未上报结果/);
});
