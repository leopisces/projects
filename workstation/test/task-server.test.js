import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { encodeCwdDirName } from '../server/pi-sessions.js';

/** 造一份 pi 会话历史 jsonl（fork 新会话用：resolveTaskPiSessionFile 按 piSessionId / cwd + 时间找到它） */
function writePiSessionFixture(homeDir, cwd, { id, at = new Date(), userText = '需求', replyText = '完成' } = {}) {
  const dir = path.join(homeDir, '.pi', 'agent', 'sessions', encodeCwdDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = at.toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${stamp}_${id}.jsonl`);
  const iso = at.toISOString();
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id, timestamp: iso, cwd }),
    JSON.stringify({
      type: 'message',
      timestamp: iso,
      message: { role: 'user', content: [{ type: 'text', text: userText }] },
    }),
    JSON.stringify({
      type: 'message',
      timestamp: iso,
      message: { role: 'assistant', provider: 'test', model: 'fake', content: [{ type: 'text', text: replyText }] },
    }),
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  } catch {}
}

/** 建一个带初始提交的干净 git 仓库（测试用） */
function initGitRepo(dir) {
  const run = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  };
  run(['init']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(dir, 'app.txt'), 'v1\n');
  run(['add', '.']);
  run(['-c', 'commit.gpgsign=false', 'commit', '-m', 'init']);
}

function makeClient(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  let opened = false;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i];
      const hit = inbox.find(w.pred);
      if (hit) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(hit);
      }
    }
  });
  ws.on('open', () => {
    opened = true;
  });
  ws.on('error', () => {});

  return {
    ws,
    inbox,
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
    waitFor(pred, timeout = 10000, label = '') {
      const hit = inbox.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        w.timer = setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`timeout waiting for ${label}`));
        }, timeout);
        waiters.push(w);
      });
    },
    waitOpen(timeout = 5000) {
      if (opened) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ws open timeout')), timeout);
        ws.once('open', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    },
    close() {
      try {
        ws.close();
      } catch {}
    },
  };
}

function waitUntil(fn, timeoutMs = 5000, label = 'condition') {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = fn();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
      setTimeout(tick, 30);
    };
    tick();
  });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, body: data };
}

function writeEvidence(dataDir, taskId, name, content) {
  const dir = path.join(dataDir, 'auto-tasks', taskId, 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
}

test('WS 派发需求：证据 → 待验收 → 确认提交 → done；未确认的 done 被降级；队列并发上限', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-cwd-'));
  const roCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-ro-'));
  initGitRepo(cwd);
  initGitRepo(roCwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    autoTaskMax: 1,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, roCwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  const initial = await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
  assert.equal(initial.maxConcurrent, 1);

  client.send({
    type: 'task_submit',
    reqId: 1,
    items: [
      { text: '/operation-management/operation-manage 修登录页样式', cwd },
      { text: '加导出按钮', cwd },
    ],
  });
  const submitted = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'task_submitted');
  assert.equal(submitted.tasks.length, 2);
  const [t1, t2] = submitted.tasks;
  assert.equal(t1.status, 'waiting');

  // 第一条自动开始 → 广播 created（新会话）+ task running
  const running1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'running',
    15000,
    'task1 running'
  );
  const sid1 = running1.task.sessionId;
  assert.ok(sid1);
  const created = await client.waitFor((m) => m.type === 'created' && m.session.id === sid1, 5000, 'created session');
  assert.equal(created.session.launch, 'pi');
  // 需求开头的路由/路径 token 不应占满会话名：跳过路径取可读正文
  assert.equal(created.session.name, '需求：修登录页样式');

  // 提示词文件 + 证据目录
  const promptFile = path.join(dataDir, 'auto-tasks', `${t1.id}.md`);
  assert.ok(fs.existsSync(promptFile));
  const promptText = fs.readFileSync(promptFile, 'utf8');
  assert.match(promptText, /修登录页样式/);
  assert.match(promptText, /workstation_report/);
  assert.match(promptText, /验收证据目录：/);
  assert.match(promptText, /status="review"/);
  assert.ok(fs.statSync(path.join(dataDir, 'auto-tasks', t1.id, 'evidence')).isDirectory());

  // attach 该会话：启动命令应带 -a / -e 扩展 / @prompt 文件
  client.send({ type: 'attach', id: sid1, cols: 100, rows: 30 });
  const out = await client.waitFor(
    (m) => m.type === 'output' && m.id === sid1 && String(m.data).includes('FAKE_PI'),
    15000,
    'fake pi output'
  );
  const joined = String(out.data).replace(/[\r\n]+/g, '');
  assert.match(joined, /-a/);
  assert.match(joined, /-e/);
  assert.match(joined, /workstation-auto-task\.js/);
  assert.match(joined, /@.*auto-tasks/);

  // 并发上限 1：第二条仍在排队
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(srv.tasks.get(t2.id).status, 'waiting');
  assert.equal(srv.tasks.get(t2.id).sessionId, null);

  // 模拟子会话改了项目文件（工作区变脏）→ 待验收时必须走「确认并提交推送」
  fs.writeFileSync(path.join(cwd, 'app.txt'), 'v1\nv2\n');

  // 写证据 → 上报 review（只接受证据目录内真实存在的文件）
  writeEvidence(dataDir, t1.id, 'tests.md', 'npm test 65 pass');
  writeEvidence(dataDir, t1.id, 'shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;
  const r1 = await postJson(eventUrl, {
    taskId: t1.id,
    event: 'report',
    status: 'review',
    summary: '已修复，npm test 全绿，附测试与截图',
    evidence: ['tests.md', 'shot.png', '../evil.txt', 'missing.txt'],
  });
  assert.equal(r1.status, 200);
  const review1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'review',
    5000,
    'task1 review'
  );
  assert.match(review1.task.summary, /npm test 全绿/);
  assert.deepEqual(review1.task.evidence, ['tests.md', 'shot.png']);
  assert.ok(review1.task.endedAt);
  assert.equal(review1.task.git.isRepo, true);
  assert.equal(review1.task.git.clean, false);

  // 迟到的 settled（手动 POST report 后扩展又发的）不得把待验收覆盖降级为需人工
  const lateSettled = await postJson(eventUrl, {
    taskId: t1.id,
    event: 'settled',
    text: '已撤销完毕（扩展兜底文本）',
  });
  assert.equal(lateSettled.body.ignored, true);
  assert.equal(srv.tasks.get(t1.id).status, 'review');

  // 任务会话重启 / 续聊：仍带 -e 自动任务扩展（但不再重发 @prompt 需求）
  const beforeRestart = client.inbox.length;
  client.send({ type: 'restart', id: sid1 });
  await waitUntil(
    () =>
      client.inbox
        .slice(beforeRestart)
        .some((m) => m.type === 'output' && m.id === sid1 && String(m.data).includes('FAKE_PI')),
    15000,
    'restarted task pty'
  );
  const restartedOut = client.inbox
    .slice(beforeRestart)
    .filter((m) => m.type === 'output' && m.id === sid1)
    .map((m) => String(m.data || ''))
    .join('')
    .replace(/[\r\n]+/g, '');
  assert.match(restartedOut, /-a/);
  assert.match(restartedOut, /-e/);
  assert.match(restartedOut, /workstation-auto-task\.js/);
  assert.ok(!/@\S*auto-tasks\S*\.md/.test(restartedOut), 'restart must not resend @prompt');

  // 证据接口：token 校验 + 内容 + 越界/不存在 404
  const evBase = `http://127.0.0.1:${srv.port}/api/task-evidence`;
  const ev1 = await fetch(`${evBase}?token=tok&id=${t1.id}&file=tests.md`);
  assert.equal(ev1.status, 200);
  assert.match(await ev1.text(), /npm test 65 pass/);
  const evPng = await fetch(`${evBase}?token=tok&id=${t1.id}&file=shot.png`);
  assert.equal(evPng.status, 200);
  assert.match(evPng.headers.get('content-type') || '', /image\/png/);
  const evBadToken = await fetch(`${evBase}?token=bad&id=${t1.id}&file=tests.md`);
  assert.equal(evBadToken.status, 401);
  const evTraversal = await fetch(`${evBase}?token=tok&id=${t1.id}&file=..%2F..%2Fpackage.json`);
  assert.equal(evTraversal.status, 404);
  const evMissing = await fetch(`${evBase}?token=tok&id=${t1.id}&file=nope.md`);
  assert.equal(evMissing.status, 404);

  // review 释放队列槽位 → 第二条开始
  const running2 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'running',
    15000,
    'task2 running'
  );
  assert.ok(running2.task.sessionId);
  assert.notEqual(running2.task.sessionId, sid1);

  // 未经用户确认直接报 done → 强制降级为 review
  await postJson(eventUrl, {
    taskId: t2.id,
    event: 'report',
    status: 'done',
    summary: '我没等确认就报完成',
  });
  const downgraded = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'review',
    5000,
    'done downgraded to review'
  );
  assert.match(downgraded.task.reason, /未附验收证据/);

  // 待验收 → 用户确认 → committing（子会话收到确认消息）→ 报 done 才成功
  client.send({ type: 'task_confirm', id: t1.id });
  const committing1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'committing',
    5000,
    'task1 committing'
  );
  assert.equal(committing1.task.endedAt, null);
  // 确认消息写入 pty（ConPTY 会分块输出 / 按窗口宽度折行 → 等齐尾部的 git push 再去掉换行比对）
  await waitUntil(
    () =>
      client.inbox.some(
        (m) => m.type === 'output' && m.id === sid1 && String(m.data).includes('git push')
      ),
    5000,
    'confirm message written to pty'
  );
  const confirmOut = client.inbox
    .filter((m) => m.type === 'output' && m.id === sid1)
    .map((m) => String(m.data || ''))
    .join('')
    .replace(/[\r\n]+/g, '');
  // 确认消息要求直接提交推送，不再重复跑 build/test
  assert.match(confirmOut, /确认验收通过/);
  assert.match(confirmOut, /不要重复跑 build \/ test/);
  assert.match(confirmOut, /git add \/ git commit \/ git push/);
  // 确认消息也要求先 git pull 拉最新代码
  assert.match(confirmOut, /先执行 git pull 拉下最新代码/);

  // 重复确认（非待验收）→ error
  client.send({ type: 'task_confirm', id: t1.id });
  await client.waitFor((m) => m.type === 'error' && /只有「待验收」/.test(m.message), 5000, 'confirm rejected');

  await postJson(eventUrl, {
    taskId: t1.id,
    event: 'report',
    status: 'done',
    summary: '已提交 abc1234 并推送 origin/main',
    evidence: ['tests.md'],
  });
  const done1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'done',
    5000,
    'task1 done'
  );
  assert.match(done1.task.summary, /abc1234/);
  // done 之后重复上报被忽略
  const ignored = await postJson(eventUrl, { taskId: t1.id, event: 'settled', text: '随便说点什么' });
  assert.equal(ignored.body.ignored, true);
  assert.equal(srv.tasks.get(t1.id).status, 'done');

  // task_dismiss：已结束的可移除
  client.send({ type: 'task_dismiss', id: t1.id });
  await client.waitFor((m) => m.type === 'task_removed' && m.id === t1.id, 5000, 'task_removed');
  assert.equal(srv.tasks.get(t1.id), null);

  // 第三条：运行中任务不能确认/移除；删除会话 → interrupted
  client.send({ type: 'task_submit', reqId: 2, items: [{ text: '第三条需求', cwd }] });
  const sub2 = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 2, 5000, 'submitted 2');
  const t3 = sub2.tasks[0];
  const run3 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t3.id && m.task.status === 'running',
    15000,
    'task3 running'
  );
  client.send({ type: 'task_confirm', id: t3.id });
  await client.waitFor((m) => m.type === 'error' && /只有「待验收」/.test(m.message), 5000, 'confirm running rejected');
  client.send({ type: 'task_dismiss', id: t3.id });
  await client.waitFor((m) => m.type === 'error' && /还在执行/.test(m.message), 5000, 'dismiss running rejected');
  client.send({ type: 'delete', id: run3.task.sessionId });
  const intr = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t3.id && m.task.status === 'interrupted',
    5000,
    'task3 interrupted'
  );
  assert.match(intr.task.reason, /会话已被删除/);

  // 目录不存在 → error + task_submitted 空
  client.send({ type: 'task_submit', reqId: 3, items: [{ text: 'x', cwd: path.join(cwd, 'no-such-dir') }] });
  const fail = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 3, 5000, 'submit fail');
  assert.equal(fail.tasks.length, 0);
  assert.match(fail.error, /工作目录不存在/);

  // 只读任务（干净 git 仓库，无改动）：待验收 → 点确认直接置 done，不进入 committing、不发确认消息
  client.send({ type: 'task_submit', reqId: 4, items: [{ text: '只读盘点一下', cwd: roCwd }] });
  const subRo = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 4, 5000, 'submitted ro');
  const roTask = subRo.tasks[0];
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === roTask.id && m.task.status === 'running',
    15000,
    'ro running'
  );
  writeEvidence(dataDir, roTask.id, 'tests.md', '只读盘点，无需提交');
  await postJson(eventUrl, {
    taskId: roTask.id,
    event: 'report',
    status: 'review',
    summary: '只读盘点完成：无改动、无需提交推送',
    evidence: ['tests.md'],
  });
  const roReview = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === roTask.id && m.task.status === 'review',
    5000,
    'ro review'
  );
  assert.equal(roReview.task.git.isRepo, true);
  assert.equal(roReview.task.git.clean, true);
  client.send({ type: 'task_confirm', id: roTask.id });
  const roDone = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === roTask.id && m.task.status === 'done',
    5000,
    'ro done directly'
  );
  assert.match(roDone.task.summary, /无需提交/);
  assert.equal(
    client.inbox.some((m) => m.type === 'task' && m.task.id === roTask.id && m.task.status === 'committing'),
    false
  );

  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks.json'), 'utf8'));
  assert.ok(saved.tasks.some((x) => x.id === t2.id && x.status === 'review'));
  assert.ok(saved.tasks.some((x) => x.id === t3.id && x.status === 'interrupted'));
});

test('服务启动恢复：running → interrupted、waiting 自动续派（queued 暂存不动）；review/ui_prompt/agent_start 状态切换', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-home-'));
  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(dataDir, 'tasks.json'),
    JSON.stringify({
      version: 1,
      tasks: [
        {
          id: 'old-running',
          text: '上次跑到一半',
          cwd,
          status: 'running',
          createdAt: now,
          startedAt: now,
          sessionId: 'gone-session',
        },
        { id: 'old-queued', text: '上次还在排队等槽位', cwd, status: 'waiting', createdAt: now },
        { id: 'old-pool', text: '上次暂存在队列里的需求', cwd, status: 'queued', createdAt: now },
      ],
    })
  );

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    autoTaskMax: 1,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  const tasksMsg = await client.waitFor((m) => m.type === 'tasks', 5000, 'tasks');
  const old = tasksMsg.tasks.find((x) => x.id === 'old-running');
  assert.equal(old.status, 'interrupted');
  assert.match(old.reason, /Workstation 上次退出/);

  // waiting（已派发等槽位）在服务监听后自动续派；queued（暂存池）不自动执行
  await waitUntil(() => srv.tasks.get('old-queued')?.status === 'running', 15000, 'waiting auto start');
  assert.equal(srv.tasks.get('old-pool').status, 'queued');
  assert.equal(srv.tasks.get('old-pool').sessionId, null);
  const queuedTask = srv.tasks.get('old-queued');
  assert.ok(queuedTask.sessionId);

  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;

  // interrupted（应用重启后）续聊重新上报 review → 接受并进待验收
  writeEvidence(dataDir, 'old-running', 'tests.md', 'ok');
  await postJson(eventUrl, {
    taskId: 'old-running',
    event: 'report',
    status: 'review',
    summary: '重启后续聊完成',
    evidence: ['tests.md'],
  });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-running' && m.task.status === 'review',
    5000,
    'interrupted -> review'
  );

  // UI 交互提示 → needs_human（等待人工交互）
  await postJson(eventUrl, { taskId: 'old-queued', event: 'ui_prompt', title: '确认执行？' });
  const nh = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'needs_human',
    5000,
    'ui_prompt needs_human'
  );
  assert.match(nh.task.reason, /等待人工交互：确认执行？/);

  // 用户接手：往会话输入并回车 → 输入侦测把 needs_human 改回 running
  client.send({ type: 'input', id: queuedTask.sessionId, data: '继续处理\r' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'running' && m.task.reason === null,
    5000,
    'input -> running'
  );
  // 再置回 needs_human，验证 agent_start 也能改回 running
  await postJson(eventUrl, { taskId: 'old-queued', event: 'ui_prompt', title: '再确认？' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'needs_human',
    5000,
    'needs_human again'
  );
  await postJson(eventUrl, { taskId: 'old-queued', event: 'agent_start' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'running' && m.task.reason === null,
    5000,
    'agent_start running'
  );

  // 模拟改动项目文件（工作区变脏）+ 报 review（带证据文件）→ review
  fs.writeFileSync(path.join(cwd, 'app.txt'), 'v1\nv2\n');
  writeEvidence(dataDir, 'old-queued', 'tests.md', 'ok');
  await postJson(eventUrl, {
    taskId: 'old-queued',
    event: 'report',
    status: 'review',
    summary: '做完了待验收',
    evidence: ['tests.md'],
  });
  const rev = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'review',
    5000,
    'review'
  );
  assert.deepEqual(rev.task.evidence, ['tests.md']);
  assert.equal(rev.task.git.clean, false);

  // 用户打开会话继续聊 → agent_start → running（清掉旧的验收摘要/证据）
  await postJson(eventUrl, { taskId: 'old-queued', event: 'agent_start' });
  const rerun = await client.waitFor(
    (m) =>
      m.type === 'task' &&
      m.task.id === 'old-queued' &&
      m.task.status === 'running' &&
      m.task.summary === null &&
      Array.isArray(m.task.evidence) &&
      m.task.evidence.length === 0,
    5000,
    'review -> running clears evidence'
  );
  assert.equal(rerun.task.endedAt, null);

  // 再报 review（没带证据）→ review，带「未附验收证据」提示
  await postJson(eventUrl, { taskId: 'old-queued', event: 'report', status: 'review', summary: '这次没给证据' });
  const rev2 = await client.waitFor(
    (m) =>
      m.type === 'task' &&
      m.task.id === 'old-queued' &&
      m.task.status === 'review' &&
      /未附验收证据/.test(m.task.reason || ''),
    5000,
    'review without evidence'
  );
  assert.ok(rev2);

  // 确认提交（pty 存活）→ committing → done
  client.send({ type: 'task_confirm', id: 'old-queued' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'committing',
    5000,
    'committing'
  );
  await postJson(eventUrl, { taskId: 'old-queued', event: 'report', status: 'done', summary: '已推送 commit 123' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'done',
    5000,
    'done'
  );
  // done 后「迟到的」settled / 重复 report / agent_start 不改状态：终态仍保持已完成
  const lateSettled = await postJson(eventUrl, { taskId: 'old-queued', event: 'settled', text: '随便说点什么' });
  assert.equal(lateSettled.body.ignored, true);
  const lateReport = await postJson(eventUrl, {
    taskId: 'old-queued',
    event: 'report',
    status: 'review',
    summary: '迟到的上报',
  });
  assert.equal(lateReport.body.ignored, true);
  await postJson(eventUrl, { taskId: 'old-queued', event: 'agent_start' });
  assert.equal(srv.tasks.get('old-queued').status, 'done');

  // 已完成的任务里用户又发了新消息（扩展上报 reopen）：这个测试的会话没有 pi 会话历史可 fork → forked:false，
  // 退回旧做法（这句话就在旧会话里继续）→ 任务改回进行中，并清掉上一轮的完成摘要 / 验收证据 / 归档记录
  const reopenNoHistory = await postJson(eventUrl, { taskId: 'old-queued', event: 'reopen', text: '再问一个问题' });
  assert.equal(reopenNoHistory.body.forked, false);
  await waitUntil(() => srv.tasks.get('old-queued')?.status === 'running', 5000, 'reopen fallback -> running');
  const afterReopen = srv.tasks.get('old-queued');
  assert.equal(afterReopen.summary, null);
  assert.deepEqual(afterReopen.evidence, []);
  assert.equal(afterReopen.archive, null);
  assert.equal(afterReopen.git, null);
});

test('已完成会话「继续对话」：fork 新会话（带原 pi 会话历史）接管这句话，原会话 / 原任务保持已完成；WS task_fork 也能 fork', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    archiveTask: async () => ({ ok: false, error: 'skip archive in test' }),
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();
  await client.waitFor((m) => m.type === 'tasks', 5000, 'tasks');
  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;

  client.send({ type: 'task_submit', reqId: 1, items: [{ text: '只读盘点一下', cwd }] });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'submitted');
  const task = sub.tasks[0];
  const running = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'running',
    10000,
    'running'
  );
  const oldSessionId = running.task.sessionId;
  // 给旧会话造一份 pi 会话历史 jsonl（resolveTaskPiSessionFile 用 session.piSessionId 找到它）
  const oldPiId = '11111111-2222-4444-8888-555555555555';
  srv.store.update(oldSessionId, { piSessionId: oldPiId });
  writePiSessionFixture(homeDir, cwd, { id: oldPiId, userText: '只读盘点一下', replyText: '盘点完了' });
  writeEvidence(dataDir, task.id, 'tests.md', 'ok');
  await postJson(eventUrl, {
    taskId: task.id,
    event: 'report',
    status: 'review',
    summary: '只读盘点完成：无改动、无需提交推送',
    evidence: ['tests.md'],
  });
  await client.waitFor((m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'review', 5000, 'review');
  // 只读任务（工作区干净）：确认验收 → done
  client.send({ type: 'task_confirm', id: task.id });
  await client.waitFor((m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'done', 5000, 'done');

  // 1) 扩展上报 reopen（用户在已完成会话里又发了新消息）→ fork 新会话 + 新任务接管这句话
  const beforeReopen = client.inbox.length;
  const reopen = await postJson(eventUrl, { taskId: task.id, event: 'reopen', text: '再帮我看另一个问题' });
  assert.equal(reopen.status, 200);
  assert.equal(reopen.body.forked, true);
  const newTaskId = reopen.body.taskId;
  const newSessionId = reopen.body.sessionId;
  assert.ok(newTaskId && newSessionId);
  assert.notEqual(newSessionId, oldSessionId);
  // 原任务 / 原会话保持「已完成」不动（一个会话验收完就算一个）
  const oldTask = srv.tasks.get(task.id);
  assert.equal(oldTask.status, 'done');
  assert.equal(oldTask.summary, '只读盘点完成：无改动、无需提交推送');
  assert.deepEqual(oldTask.evidence, ['tests.md']);
  assert.ok(srv.store.get(oldSessionId));
  // 新任务：running、正文 / 会话话题都是**新需求**（不再沿用原任务正文）、同目录、绑新会话；
  // 新会话：同 cwd、新的 piSessionId、名字 = 「需求：<新需求摘要>」
  const t2 = srv.tasks.get(newTaskId);
  assert.equal(t2.status, 'running');
  assert.equal(t2.text, '再帮我看另一个问题');
  assert.notEqual(t2.text, task.text);
  assert.equal(t2.sessionId, newSessionId);
  assert.equal(t2.startedAt != null, true);
  assert.equal(srv.taskQueue.isActive(newTaskId), true, 'fork 出来的 running 任务占一个并行槽位');
  const s2 = srv.store.get(newSessionId);
  assert.equal(s2.cwd, cwd);
  assert.equal(s2.name, '需求：再帮我看另一个问题');
  assert.ok(s2.piSessionId && s2.piSessionId !== oldPiId);
  // 广播：created（新会话）+ task（新任务）+ task_forked（带旧会话 id，客户端据此切到新会话）
  const created = await client.waitFor(
    (m) => m.type === 'created' && m.session && m.session.id === newSessionId,
    5000,
    'created forked session'
  );
  assert.equal(created.session.piSessionId, s2.piSessionId);
  await client.waitFor((m) => m.type === 'task' && m.task.id === newTaskId && m.task.status === 'running', 5000, 'task t2');
  const forkedMsg = await client.waitFor(
    (m) => m.type === 'task_forked' && m.session && m.session.id === newSessionId && m.fromSessionId === oldSessionId,
    5000,
    'task_forked broadcast'
  );
  assert.equal(forkedMsg.task.id, newTaskId);
  assert.ok(client.inbox.length > beforeReopen);

  // 新会话的 pi 用 `--fork <原 jsonl> --session-id <新 id> -a -e <扩展> @<续聊首条消息文件>` 启动
  client.send({ type: 'attach', id: newSessionId, cols: 100, rows: 30 });
  const forkOutOf = () =>
    client.inbox
      .filter((m) => m.type === 'output' && m.id === newSessionId)
      .map((m) => String(m.data || ''))
      .join('');
  // ConPTY 会按窗口宽度折行（\r\n 插在 uuid 中间）→ 去掉 ANSI / 换行后再比对
  const forkOutNorm = () => forkOutOf().replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '').replace(/[\r\n]+/g, '');
  await waitUntil(() => forkOutNorm().includes('FAKE_PI'), 10000, 'fork session pty output');
  await waitUntil(() => forkOutNorm().includes(s2.piSessionId), 5000, 'fork session pty output session id');
  const forkOut = forkOutNorm();
  assert.ok(forkOut.includes('--fork'), 'fork 启动带 --fork');
  assert.ok(forkOut.includes(oldPiId), 'fork 源是原 pi 会话 jsonl（文件名带旧会话 id）');
  assert.ok(forkOut.includes('--session-id'), 'fork 启动带 --session-id');
  assert.ok(forkOut.includes(s2.piSessionId), 'fork 命令带新 pi 会话 id');
  assert.ok(forkOut.includes('workstation-auto-task.js'), 'fork 会话仍加载自动任务扩展');
  assert.ok(forkOut.includes(`${newTaskId}.reopen.md`), '首条消息用 @file 发给新 pi 会话');

  // 首条消息落盘在 <dataDir>/auto-tasks/<新任务 id>.reopen.md（@file 发给新 pi 会话）
  const reopenFile = path.join(dataDir, 'auto-tasks', `${newTaskId}.reopen.md`);
  assert.match(fs.readFileSync(reopenFile, 'utf8'), /再帮我看另一个问题/);

  // 2) WS task_fork（点「继续对话」弹窗里输入新需求）→ 不带新需求报错；带新需求 → fork 新会话 + 新任务
  client.send({ type: 'task_fork', id: task.id, reqId: 76 });
  const forkNoText = await client.waitFor(
    (m) => m.type === 'task_forked' && m.reqId === 76,
    5000,
    'task_fork without text'
  );
  assert.equal(forkNoText.ok, false);
  assert.match(forkNoText.error, /新的需求/);

  const newReq2 = '整理下刚看的那个接口文档';
  const beforeFork = client.inbox.length;
  client.send({ type: 'task_fork', id: task.id, text: newReq2, reqId: 77 });
  const forkResp = await client.waitFor(
    (m) => m.type === 'task_forked' && m.reqId === 77,
    5000,
    'task_fork response'
  );
  assert.equal(forkResp.ok, true);
  assert.equal(forkResp.open, true);
  assert.ok(forkResp.task && forkResp.task.status === 'running');
  assert.equal(forkResp.task.text, newReq2, '新任务正文用新需求');
  assert.ok(forkResp.session && forkResp.session.id && forkResp.session.id !== newSessionId);
  assert.equal(forkResp.session.name, `需求：${newReq2}`, '新会话话题用新需求');
  assert.equal(forkResp.fromTaskId, task.id);
  assert.ok(client.inbox.length > beforeFork);
  // 新需求写进 <新任务 id>.reopen.md 作为新 pi 会话首条消息（@file）
  const forkFile2 = path.join(dataDir, 'auto-tasks', `${forkResp.task.id}.reopen.md`);
  assert.match(fs.readFileSync(forkFile2, 'utf8'), /整理下刚看的那个接口文档/);
  // 原任务仍保持原样（正文、状态、摘要、证据都没被改）
  assert.equal(srv.tasks.get(task.id).status, 'done');
  assert.equal(srv.tasks.get(task.id).text, '只读盘点一下');
  assert.deepEqual(srv.tasks.get(task.id).evidence, ['tests.md']);
  // 新 fork 出来的会话也照 --fork 起 pi（新需求用 @file 发给新 pi 会话）
  client.send({ type: 'attach', id: forkResp.session.id, cols: 100, rows: 30 });
  const fork2OutOf = () =>
    client.inbox
      .filter((m) => m.type === 'output' && m.id === forkResp.session.id)
      .map((m) => String(m.data || ''))
      .join('')
      .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/[\r\n]+/g, '');
  await waitUntil(() => fork2OutOf().includes(forkResp.session.piSessionId), 10000, 'fork2 pty args');
  assert.ok(fork2OutOf().includes('--fork'), 'task_fork 出来的会话也走 --fork');
  assert.ok(fork2OutOf().includes(`${forkResp.task.id}.reopen.md`), 'task_fork 的新需求用 @file 发给新 pi 会话');

  // 3) 非 done 任务：reopen 不 fork（照旧 return continue）；task_fork 报错
  const reopenBusy = await postJson(eventUrl, { taskId: newTaskId, event: 'reopen', text: '还没验收就又问' });
  assert.equal(reopenBusy.body.forked, false);
  client.send({ type: 'task_fork', id: newTaskId, text: '给进行中的任务继续对话', reqId: 78 });
  const forkErr = await client.waitFor(
    (m) => m.type === 'task_forked' && m.reqId === 78,
    5000,
    'task_fork error'
  );
  assert.equal(forkErr.ok, false);
  assert.match(forkErr.error, /已完成/);
  // 空文本 reopen 也不 fork
  const reopenEmpty = await postJson(eventUrl, { taskId: task.id, event: 'reopen', text: '   ' });
  assert.equal(reopenEmpty.body.forked, false);
});

test('工作区根非 git 仓库：子仓库有改动也能识别为需提交；settled 未调工具进待验收', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-data-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-root-'));
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  initGitRepo(proj);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, root, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  client.send({ type: 'task_submit', reqId: 1, items: [{ text: '改一下子项目', cwd: root }] });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'submitted');
  const task = sub.tasks[0];
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'running',
    15000,
    'running'
  );

  // 模拟子项目仓库有未提交改动（root 本身不是 git 仓库）
  fs.writeFileSync(path.join(proj, 'app.txt'), 'v1\nv2\n');
  writeEvidence(dataDir, task.id, 'tests.md', '验证通过');
  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;
  // 没调 workstation_report（只发了最终文本兜底）→ 进待验收而不是需人工
  await postJson(eventUrl, { taskId: task.id, event: 'settled', text: '改动完成，见 tests.md' });
  const rev = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'review',
    5000,
    'settled -> review'
  );
  assert.match(rev.task.summary, /改动完成/);
  assert.match(rev.task.reason, /未显式上报/);
  assert.equal(rev.task.git.isRepo, true);
  assert.equal(rev.task.git.clean, false);
  assert.ok(rev.task.git.files >= 1);
  assert.equal(rev.task.git.repos[0].name, 'proj');

  // 识别为需提交 → 确认后进 committing（向子会话下发提交指令）
  client.send({ type: 'task_confirm', id: task.id });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === task.id && m.task.status === 'committing',
    5000,
    'confirm -> committing'
  );
});

test('同目录可并行：默认上限下同一 cwd 连提两条需求 → 两条都立刻 running（各自独立会话）', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task3-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  const initial = await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
  assert.equal(initial.maxConcurrent, 9);

  client.send({
    type: 'task_submit',
    reqId: 1,
    items: [
      { text: '同一目录需求甲', cwd },
      { text: '同一目录需求乙', cwd },
    ],
  });
  const submitted = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'task_submitted');
  assert.equal(submitted.tasks.length, 2);
  const [t1, t2] = submitted.tasks;

  // 原「同目录串行」已放开：两条同 cwd 的任务同时进入 running，不互相排队
  const run1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'running',
    15000,
    'task1 running'
  );
  const run2 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'running',
    15000,
    'task2 running'
  );
  assert.ok(run1.task.sessionId);
  assert.ok(run2.task.sessionId);
  assert.notEqual(run1.task.sessionId, run2.task.sessionId);
  assert.equal(srv.tasks.get(t1.id).status, 'running');
  assert.equal(srv.tasks.get(t2.id).status, 'running');
});

test('暂存队列（入队列）：queue=true 只暂存不自动执行；task_run 按选中 / 全部执行；暂存项可移除', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task4-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    autoTaskMax: 9,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();
  await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');

  // 0) 池子为空时「全部执行」→ error，不产生任何任务
  client.send({ type: 'task_run', all: true });
  await client.waitFor((m) => m.type === 'error' && /没有可执行/.test(m.message), 5000, 'run all on empty pool');

  // 1) 入队列：并行槽位空着（0/9）也不会自动执行
  client.send({
    type: 'task_submit',
    reqId: 1,
    queue: true,
    items: [{ text: '暂存需求甲', cwd }, { text: '暂存需求乙', cwd }],
  });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'queued submitted');
  assert.equal(sub.tasks.length, 2);
  const [p1, p2] = sub.tasks;
  assert.equal(p1.status, 'queued');
  assert.equal(p2.status, 'queued');
  assert.equal(p1.sessionId, null);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(srv.tasks.get(p1.id).status, 'queued');
  assert.equal(srv.tasks.get(p2.id).status, 'queued');
  assert.equal(srv.tasks.get(p1.id).sessionId, null);
  assert.equal(client.inbox.some((m) => m.type === 'created'), false, '入队列不得创建会话');

  // 2) 选中的才执行：只放 p2
  client.send({ type: 'task_run', ids: [p2.id] });
  const run2 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === p2.id && m.task.status === 'running',
    15000,
    'picked p2 running'
  );
  assert.ok(run2.task.sessionId);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(srv.tasks.get(p1.id).status, 'queued');
  assert.equal(srv.tasks.get(p1.id).sessionId, null);

  // 3) 空的 ids / 不存在的 id → error，不改状态（p1 仍在暂存池）
  client.send({ type: 'task_run', ids: [] });
  await client.waitFor((m) => m.type === 'error' && /选中/.test(m.message), 5000, 'run empty ids rejected');
  client.send({ type: 'task_run', ids: ['no-such-task', p2.id] });
  await client.waitFor((m) => m.type === 'error' && /选中/.test(m.message), 5000, 'run unknown/finished rejected');
  assert.equal(srv.tasks.get(p1.id).status, 'queued');

  // 4) 暂存项可以直接移除（没有运行中的会话）
  const p3 = srv.tasks.create({ text: '暂存待删', cwd, status: 'queued' });
  client.send({ type: 'task_dismiss', id: p3.id });
  await client.waitFor((m) => m.type === 'task_removed' && m.id === p3.id, 5000, 'queued removed');
  assert.equal(srv.tasks.get(p3.id), null);

  // 5) 全部执行：池子里剩下的 p1 → running；池子清空
  srv.tasks.create({ text: '暂存需求丙', cwd, status: 'queued' });
  client.send({ type: 'task_run', all: true });
  const run1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === p1.id && m.task.status === 'running',
    15000,
    'run all p1 running'
  );
  assert.ok(run1.task.sessionId);
  await waitUntil(
    () => srv.tasks.list().filter((x) => x.status === 'queued').length === 0,
    15000,
    'pool drained by run all'
  );
  assert.equal(srv.tasks.list().filter((x) => x.status === 'running').length, 3);
});

test('并行上限只管同时跑几个：派发 3 条（上限 2）→ 2 条 running + 1 条 waiting，空出槽位后自动开始；不产生暂存项', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task5-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task5-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task5-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task5-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    autoTaskMax: 2,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();
  await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');

  client.send({
    type: 'task_submit',
    reqId: 1,
    items: [{ text: '甲', cwd }, { text: '乙', cwd }, { text: '丙', cwd }],
  });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'submitted');
  assert.equal(sub.tasks.length, 3);
  const ids = sub.tasks.map((x) => x.id);
  await waitUntil(() => srv.tasks.list().filter((x) => x.status === 'running').length === 2, 15000, '2 running');
  assert.equal(srv.tasks.get(ids[2]).status, 'waiting');
  assert.equal(srv.tasks.get(ids[2]).sessionId, null);

  // 释放一个槽位（第一条置 review）→ waiting 的那条自动开始
  const first = srv.tasks.get(ids[0]);
  await postJson(`http://127.0.0.1:${srv.port}/api/task-event?token=tok`, {
    taskId: first.id,
    event: 'report',
    status: 'review',
    summary: '先完成一条',
  });
  await waitUntil(() => srv.tasks.get(ids[2])?.status === 'running', 15000, 'waiting auto start');
  assert.equal(srv.tasks.list().filter((x) => x.status === 'queued').length, 0, '整个过程不产生暂存项');
});

test('动态并发配置：task_settings_set 改 maxConcurrent（非法值报错不改）→ 广播所有客户端；调高后 waiting 立刻补位', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task6-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task6-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task6-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task6-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  const initial = await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
  assert.equal(initial.maxConcurrent, 9);
  assert.equal(initial.autoRun.enabled, false);
  assert.equal(initial.autoRun.intervalMs, 5 * 60 * 1000);
  assert.equal(initial.autoRun.nextScanAt, null);

  // 改成 2：广播 tasks 带新上限，TaskQueue 生效值同步，并落盘 task-settings.json
  client.send({ type: 'task_settings_set', maxConcurrent: 2 });
  const after2 = await client.waitFor((m) => m.type === 'tasks_meta' && m.maxConcurrent === 2, 5000, 'max -> 2');
  assert.equal(after2.autoRun.enabled, false);
  assert.equal(srv.taskQueue.maxConcurrent, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'task-settings.json'), 'utf8')), {
    maxConcurrent: 2,
    autoRun: false,
    autoRunIntervalMs: 5 * 60 * 1000,
  });

  // 非法值（0 / 超界 / 非法间隔）→ error，配置不变
  const errCount = (re) => client.inbox.filter((m) => m.type === 'error' && re.test(m.message)).length;
  client.send({ type: 'task_settings_set', maxConcurrent: 0 });
  await waitUntil(() => errCount(/并发上限/) === 1, 5000, 'max 0 rejected');
  client.send({ type: 'task_settings_set', maxConcurrent: 1000 });
  await waitUntil(() => errCount(/并发上限/) === 2, 5000, 'max 1000 rejected');
  client.send({ type: 'task_settings_set', autoRunIntervalMs: 500 });
  await waitUntil(() => errCount(/扫描间隔/) === 1, 5000, 'interval 500 rejected');
  assert.equal(srv.taskQueue.maxConcurrent, 2);
  assert.equal(srv.taskSettings.get().autoRunIntervalMs, 5 * 60 * 1000);

  // 派发 3 条（上限 2）→ 2 条 running + 1 条 waiting
  client.send({
    type: 'task_submit',
    reqId: 1,
    items: [
      { text: '动态并发甲', cwd },
      { text: '动态并发乙', cwd },
      { text: '动态并发丙', cwd },
    ],
  });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'submitted');
  assert.equal(sub.tasks.length, 3);
  const ids = sub.tasks.map((x) => x.id);
  await waitUntil(() => srv.tasks.list().filter((x) => x.status === 'running').length === 2, 15000, '2 running');
  assert.equal(srv.tasks.get(ids[2]).status, 'waiting');

  // 调高到 3 → waiting 的那条不用等空位，立刻补位 running
  client.send({ type: 'task_settings_set', maxConcurrent: 3 });
  await client.waitFor((m) => m.type === 'tasks_meta' && m.maxConcurrent === 3, 5000, 'max -> 3');
  await waitUntil(() => srv.tasks.get(ids[2]).status === 'running', 15000, 'waiting auto start after raising limit');
  assert.equal(srv.tasks.list().filter((x) => x.status === 'running').length, 3);

  // 新连接拿到的初始 tasks 也是新的上限（不是启动时的旧值）
  const client2 = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client2.close());
  await client2.waitOpen();
  const init2 = await client2.waitFor((m) => m.type === 'tasks', 5000, 'second client tasks');
  assert.equal(init2.maxConcurrent, 3);
});

test('暂存队列自动执行：开启后立即扫描一轮（最多到并发上限）；并发满本轮不执行；空出槽位后下一轮扫描出队；关闭后不再自动出队', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task7-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task7-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task7-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task7-home-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
    autoTaskMax: 2,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();
  await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');

  // 入队列 3 条：自动执行没开 → 槽位空着也不执行
  client.send({
    type: 'task_submit',
    reqId: 1,
    queue: true,
    items: [
      { text: '自动执行甲', cwd },
      { text: '自动执行乙', cwd },
      { text: '自动执行丙', cwd },
    ],
  });
  const sub = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'queued submitted');
  assert.equal(sub.tasks.length, 3);
  const ids = sub.tasks.map((x) => x.id);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(srv.tasks.list().filter((x) => x.status === 'queued').length, 3);
  assert.equal(srv.tasks.list().filter((x) => x.status === 'running').length, 0);

  // 开启自动执行（扫描间隔调到 1 秒）：立即扫描一轮 → 按入队顺序出队 2 条（并发上限 2）到 running
  client.send({ type: 'task_settings_set', autoRun: true, autoRunIntervalMs: 1000 });
  const on = await client.waitFor(
    (m) => m.type === 'tasks_meta' && m.autoRun && m.autoRun.enabled === true,
    5000,
    'autoRun enabled broadcast'
  );
  assert.equal(on.autoRun.intervalMs, 1000);
  assert.ok(on.autoRun.nextScanAt);
  await waitUntil(() => srv.tasks.list().filter((x) => x.status === 'running').length === 2, 15000, '2 running by auto scan');
  assert.equal(srv.tasks.get(ids[0]).status, 'running');
  assert.equal(srv.tasks.get(ids[1]).status, 'running');
  assert.equal(srv.tasks.get(ids[2]).status, 'queued');

  // 并发已满（2/2）：再等一轮以上扫描间隔，第 3 条仍在队列里（本轮不执行）
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(srv.tasks.get(ids[2]).status, 'queued');
  assert.equal(srv.tasks.list().filter((x) => x.status === 'running').length, 2);

  // 释放 1 个槽位（第一条上报待验收）→ 不手动 task_run，下一轮自动扫描把它出队执行
  const post = await postJson(`http://127.0.0.1:${srv.port}/api/task-event?token=tok`, {
    taskId: ids[0],
    event: 'report',
    status: 'review',
    summary: '先完成一条',
  });
  assert.equal(post.status, 200);
  await waitUntil(() => srv.tasks.get(ids[2])?.status === 'running', 15000, 'queued picked by next auto scan');
  assert.equal(srv.tasks.list().filter((x) => x.status === 'queued').length, 0);

  // 先释放剩下的 running，保证有空槽位；再关掉自动执行 → 广播 enabled=false / nextScanAt=null
  for (const x of srv.tasks.list().filter((y) => y.status === 'running')) {
    await postJson(`http://127.0.0.1:${srv.port}/api/task-event?token=tok`, {
      taskId: x.id,
      event: 'report',
      status: 'review',
      summary: '收尾',
    });
  }
  client.send({ type: 'task_settings_set', autoRun: false });
  await waitUntil(() => srv.taskSettings.get().autoRun === false, 5000, 'autoRun off');
  await waitUntil(
    () => {
      const last = [...client.inbox].reverse().find((m) => m.type === 'tasks_meta');
      return !!(last && last.autoRun && last.autoRun.enabled === false && last.autoRun.nextScanAt === null);
    },
    5000,
    'autoRun off broadcast'
  );

  // 关掉后：再入队一条，空槽位再多也不会自动出队
  client.send({ type: 'task_submit', reqId: 2, queue: true, items: [{ text: '关掉后入队', cwd }] });
  const sub2 = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 2, 5000, 'queued after off');
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(srv.tasks.get(sub2.tasks[0].id).status, 'queued');
  assert.equal(srv.tasks.list().filter((x) => x.status === 'running').length, 0);
});

test('任务配置落盘与重启恢复：并发上限 / 自动执行开关 / 扫描间隔重启后生效', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task8-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task8-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task8-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task8-home-'));
  const opts = {
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
  };
  const srv = await startServer(opts);
  let srv2 = null;
  t.after(async () => {
    try {
      if (srv2) await srv2.close();
    } catch {}
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();
  const initial = await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
  assert.equal(initial.maxConcurrent, 9);

  // 改配置：并发 3 / 自动执行开 / 扫描间隔 10 分钟
  client.send({ type: 'task_settings_set', maxConcurrent: 3, autoRun: true, autoRunIntervalMs: 600000 });
  await waitUntil(
    () => srv.taskSettings.get().autoRun === true && srv.taskSettings.get().maxConcurrent === 3,
    5000,
    'settings applied'
  );
  let last = null;
  await waitUntil(
    () => {
      last = [...client.inbox].reverse().find((x) => x.type === 'tasks_meta' && x.autoRun && x.autoRun.enabled === true);
      return !!last;
    },
    5000,
    'tasks broadcast with autoRun on'
  );
  assert.equal(last.maxConcurrent, 3);
  assert.equal(last.autoRun.enabled, true);
  assert.equal(last.autoRun.intervalMs, 600000);
  assert.ok(last.autoRun.nextScanAt);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'task-settings.json'), 'utf8')), {
    maxConcurrent: 3,
    autoRun: true,
    autoRunIntervalMs: 600000,
  });

  // 重启（同一 dataDir，options 里没传 autoTaskMax）：按落盘的配置生效，自动执行定时器也恢复
  await srv.close();
  srv2 = await startServer(opts);
  const client2 = makeClient(`ws://127.0.0.1:${srv2.port}/ws?token=tok`);
  t.after(() => client2.close());
  await client2.waitOpen();
  const initial2 = await client2.waitFor((m) => m.type === 'tasks', 5000, 'restarted initial tasks');
  assert.equal(initial2.maxConcurrent, 3);
  assert.equal(srv2.taskQueue.maxConcurrent, 3);
  assert.equal(initial2.autoRun.enabled, true);
  assert.equal(initial2.autoRun.intervalMs, 600000);
  assert.ok(initial2.autoRun.nextScanAt, '重启后自动执行定时器应恢复（有下次扫描时间）');
});


test('历史任务按需分页：首屏只回一页（默认 20 条），tasks_list 带 offset 取下一页；配置/计数走 tasks_meta 广播', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task9-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task9-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task9-cwd-'));
  initGitRepo(cwd);
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task9-home-'));
  // 25 条历史任务：hist-0 待验收（排最前），其余已完成（按创建时间倒序）
  const tasks = [];
  for (let i = 0; i < 25; i++) {
    const day = String(i + 1).padStart(2, '0');
    tasks.push({
      id: `hist-${i}`,
      text: `历史需求 ${i}`,
      cwd,
      status: i === 0 ? 'review' : 'done',
      createdAt: `2026-01-${day}T00:00:${String(i).padStart(2, '0')}.000Z`,
    });
  }
  fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify({ version: 1, tasks }));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 600,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 首屏：只下一页（20 条）而不是全部 25 条；带总条数 + 分档计数
  const initial = await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
  assert.equal(initial.tasks.length, 20);
  assert.equal(initial.offset, 0);
  assert.equal(initial.total, 25);
  assert.deepEqual(initial.counts, { all: 25, active: 0, queued: 0, review: 1, attention: 0, done: 24 });
  // 规范顺序：待验收置顶，其余按创建时间倒序
  assert.equal(initial.tasks[0].id, 'hist-0');
  assert.equal(initial.tasks[0].status, 'review');
  assert.equal(initial.tasks[1].id, 'hist-24');
  assert.equal(initial.tasks[19].id, 'hist-6');

  // 滚到底 / 点「加载更多」→ 带 offset 取下一页，两页合起来恰好是全部 25 条（不重不漏）
  client.send({ type: 'tasks_list', offset: 20, limit: 20 });
  const page2 = await client.waitFor((m) => m.type === 'tasks' && m.offset === 20, 5000, 'tasks page 2');
  assert.equal(page2.tasks.length, 5);
  assert.equal(page2.total, 25);
  assert.deepEqual(page2.tasks.map((x) => x.id), ['hist-5', 'hist-4', 'hist-3', 'hist-2', 'hist-1']);
  const allIds = [...initial.tasks, ...page2.tasks].map((x) => x.id);
  assert.equal(new Set(allIds).size, 25);

  // 取到末尾之后再要 → 空页（不报错、不重复）
  client.send({ type: 'tasks_list', offset: 40, limit: 20 });
  const past = await client.waitFor((m) => m.type === 'tasks' && m.offset === 25, 5000, 'tasks past end');
  assert.equal(past.tasks.length, 0);
  assert.equal(past.total, 25);

  // 新派发一条需求 → 广播 tasks_meta（计数 / 总条数），不再把全部历史任务重新推一遍
  client.send({ type: 'task_submit', reqId: 9, queue: true, items: [{ text: '新需求', cwd }] });
  const submitted = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 9, 5000, 'submitted');
  assert.equal(submitted.tasks.length, 1);
  const meta = await client.waitFor((m) => m.type === 'tasks_meta' && m.total === 26, 5000, 'tasks_meta after submit');
  assert.equal(meta.counts.all, 26);
  assert.equal(meta.counts.queued, 1);
  assert.equal(meta.tasks, undefined);
  // 没有新的首屏级 tasks 广播（只有连接时的那一条 + 上面 2 次显式分页请求）
  assert.equal(client.inbox.filter((m) => m.type === 'tasks' && m.offset === 0).length, 1);

  // 切回需求页 / 改配置：tasks_meta 只回计数 + 配置，客户端已加载的分页窗口不受影响
  client.send({ type: 'tasks_meta' });
  const meta2 = await client.waitFor(
    (m) => m.type === 'tasks_meta' && m.counts && m.counts.all === 26 && m.maxConcurrent,
    5000,
    'tasks_meta reply'
  );
  assert.equal(meta2.tasks, undefined);
  client.send({ type: 'task_settings_set', maxConcurrent: 4 });
  const meta3 = await client.waitFor((m) => m.type === 'tasks_meta' && m.maxConcurrent === 4, 5000, 'settings meta');
  assert.equal(meta3.tasks, undefined);

  // 单条任务变化（task 广播）也带最新分档计数，侧栏徽标 / 筛选条数字不用等全量列表
  writeEvidence(dataDir, 'hist-0', 'tests.md', 'ok');
  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;
  await postJson(eventUrl, {
    taskId: 'hist-0',
    event: 'report',
    status: 'review',
    summary: '重新上报',
    evidence: ['tests.md'],
  });
  const upd = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'hist-0' && m.task.summary === '重新上报',
    5000,
    'task update with counts'
  );
  assert.equal(upd.counts.all, 26);
  assert.equal(upd.counts.review, 1);
});
