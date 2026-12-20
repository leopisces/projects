import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskPrompt, classifySettledText } from '../server/task-prompt.js';

test('buildTaskPrompt：包含编号/目录/证据目录 + 验收证据与「确认后才提交推送」约定', () => {
  const p = buildTaskPrompt({
    id: 't1',
    text: '修复登录页样式',
    cwd: 'D:\\Codes\\x',
    evidenceDir: 'D:\\data\\auto-tasks\\t1\\evidence',
  });
  assert.match(p, /任务编号：t1/);
  assert.match(p, /工作目录：D:\\Codes\\x/);
  assert.match(p, /验收证据目录：D:\\data\\auto-tasks\\t1\\evidence/);
  assert.match(p, /修复登录页样式/);
  assert.match(p, /workstation_report/);
  assert.match(p, /不要自行 git commit \/ git push/);
  assert.match(p, /status="review"/);
  assert.match(p, /status="done"/);
  assert.match(p, /evidence=\[/);
  assert.match(p, /tests\.md/);
  assert.match(p, /截图/);
  assert.match(p, /无需提交推送/);
  assert.match(p, /不需要文档/);
  // 数据库规则：先分正式/测试库；正式库未授权只能 SELECT；测试库可操作但必须先备份可回滚
  assert.match(p, /先确认目标库是「正式库」还是「测试库」/);
  assert.match(p, /判不准一律按正式库处理/);
  assert.match(p, /正式库：没有用户明确授权时，只能 SELECT 只读查询/);
  assert.match(p, /测试库：无需用户授权可以操作；但任何改数据 \/ 改表/);
  assert.match(p, /必须先备份且可回滚/);
  assert.match(p, /没备份或无法回滚就不动/);
  assert.match(p, /在收到用户确认消息之前，不要上报 status="done"/);
  // done 后由 Workstation 自动归档，不再要求子 agent 自己调 session-archive
  assert.match(p, /Workstation 会自动归档本次会话/);
  // 确认后的提交推送不再重复跑验证命令
  assert.match(p, /不要重复跑 build \/ test/);
  assert.match(p, /git add \/ git commit \/ git push/);
  // 提交推送前先拉最新代码（用户 2026-12-19 要求：所有代码提交同时拉下最新代码）
  assert.match(p, /先执行 git pull 拉下最新代码/);
  assert.match(p, /有冲突先解决/);
});

test('classifySettledText：显式标记分类 + 未上报按 needs_human', () => {
  const done = classifySettledText('【已完成】\n改了 A，测试通过');
  assert.equal(done.status, 'done');
  assert.equal(done.summary, '改了 A，测试通过');

  const nh = classifySettledText('【需要人工】\n需要确认数据库字段');
  assert.equal(nh.status, 'needs_human');
  assert.match(nh.reason, /需要确认数据库字段/);

  // 有最终文本但没调工具：进待验收让用户核对确认（不直接判需要人工）
  const unknown = classifySettledText('我做完了');
  assert.equal(unknown.status, 'review');
  assert.match(unknown.reason, /未显式上报/);
  assert.match(unknown.summary, /我做完了/);

  const empty = classifySettledText('');
  assert.equal(empty.status, 'needs_human');
  assert.match(empty.reason, /未上报结果/);
});
