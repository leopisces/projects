import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  } catch {}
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

test('WS 派发需求：建会话/写提示词/串行排队 → 上报完成/需人工 → 移除记录', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-cwd-'));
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
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d);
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
      { text: '修登录页样式', cwd },
      { text: '加导出按钮', cwd },
    ],
    autoCommit: true,
  });
  const submitted = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'task_submitted');
  assert.equal(submitted.tasks.length, 2);
  const [t1, t2] = submitted.tasks;
  assert.equal(t1.status, 'queued');
  assert.equal(t1.autoCommit, true);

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
  assert.match(created.session.name, /^需求：/);
  assert.equal(created.session.cwd, cwd);

  // 提示词文件落盘
  const promptFile = path.join(dataDir, 'auto-tasks', `${t1.id}.md`);
  assert.ok(fs.existsSync(promptFile));
  const promptText = fs.readFileSync(promptFile, 'utf8');
  assert.match(promptText, /修登录页样式/);
  assert.match(promptText, /workstation_report/);
  assert.match(promptText, /git commit \/ git push/);

  // attach 该会话：启动命令应带 -a / -e 扩展 / @prompt 文件
  client.send({ type: 'attach', id: sid1, cols: 100, rows: 30 });
  const out = await client.waitFor(
    (m) => m.type === 'output' && m.id === sid1 && String(m.data).includes('FAKE_PI'),
    15000,
    'fake pi output'
  );
  // ConPTY 会把超长命令行按列宽折行，去掉换行后再断言
  const joined = String(out.data).replace(/[\r\n]+/g, '');
  assert.match(joined, /-a/);
  assert.match(joined, /-e/);
  assert.match(joined, /workstation-auto-task\.js/);
  assert.match(joined, /@.*auto-tasks/);

  // 并发 1 + 同目录串行：第二条仍在排队且没有会话
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(srv.tasks.get(t2.id).status, 'queued');
  assert.equal(srv.tasks.get(t2.id).sessionId, null);

  // 第一条上报 done → 卡片完成 + 队列继续跑第二条
  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;
  const r1 = await postJson(eventUrl, {
    taskId: t1.id,
    event: 'report',
    status: 'done',
    summary: '已修复，npm test 全绿',
  });
  assert.equal(r1.status, 200);
  const done1 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'done',
    5000,
    'task1 done'
  );
  assert.match(done1.task.summary, /npm test 全绿/);
  assert.ok(done1.task.endedAt);

  const running2 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'running',
    15000,
    'task2 running'
  );
  assert.ok(running2.task.sessionId);
  assert.notEqual(running2.task.sessionId, sid1);

  // 第二条：没调 report，settled 无标记文本 → needs_human（兜底）
  await postJson(eventUrl, { taskId: t2.id, event: 'settled', text: '我做完了但没说结果' });
  const nh = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'needs_human',
    5000,
    'task2 needs_human'
  );
  assert.match(nh.task.summary, /我做完了/);

  // 鉴权 & 未知任务
  const bad = await postJson(`http://127.0.0.1:${srv.port}/api/task-event?token=bad`, {
    taskId: t1.id,
    event: 'report',
    status: 'done',
    summary: 'x',
  });
  assert.equal(bad.status, 401);
  const missing = await postJson(eventUrl, { taskId: 'nope', event: 'report' });
  assert.equal(missing.status, 404);

  // task_dismiss：已结束的可移除；进行中/排队中拒绝并提示
  client.send({ type: 'task_dismiss', id: t1.id });
  await client.waitFor((m) => m.type === 'task_removed' && m.id === t1.id, 5000, 'task_removed');
  assert.equal(srv.tasks.get(t1.id), null);

  client.send({ type: 'task_submit', reqId: 2, items: [{ text: '第三条需求', cwd }], autoCommit: false });
  const sub2 = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 2, 5000, 'submitted 2');
  const t3 = sub2.tasks[0];
  assert.equal(t3.autoCommit, false);
  const run3 = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t3.id && m.task.status === 'running',
    15000,
    'task3 running'
  );
  client.send({ type: 'task_dismiss', id: t3.id });
  await client.waitFor((m) => m.type === 'error' && /还在执行/.test(m.message), 5000, 'dismiss running rejected');

  // 删除会话 → 进行中的任务标记 interrupted
  client.send({ type: 'delete', id: run3.task.sessionId });
  const intr = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === t3.id && m.task.status === 'interrupted',
    5000,
    'task3 interrupted'
  );
  assert.match(intr.task.reason, /会话已被删除/);

  // 校验目录不存在 → error + task_submitted 空（客户端不会卡在提交中）
  client.send({ type: 'task_submit', reqId: 3, items: [{ text: 'x', cwd: path.join(cwd, 'no-such-dir') }] });
  const fail = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 3, 5000, 'submit fail');
  assert.equal(fail.tasks.length, 0);
  assert.match(fail.error, /工作目录不存在/);

  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks.json'), 'utf8'));
  assert.ok(saved.tasks.some((x) => x.id === t2.id && x.status === 'needs_human'));
  assert.ok(saved.tasks.some((x) => x.id === t3.id && x.status === 'interrupted'));

  const savedSessions = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
  assert.ok(savedSessions.sessions.some((s) => s.id === sid1 && s.launch === 'pi'));
});

test('服务启动恢复：running → interrupted、queued 自动续派；ui_prompt / agent_start 状态切换', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task2-cwd-'));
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
          autoCommit: true,
        },
        { id: 'old-queued', text: '上次还在排队', cwd, status: 'queued', createdAt: now, autoCommit: true },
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

  // queued 任务在服务监听后自动续派（可能在 WS 连上之前就已开始，直接轮询 store）
  await waitUntil(() => srv.tasks.get('old-queued')?.status === 'running', 15000, 'queued auto start');
  const queuedTask = srv.tasks.get('old-queued');
  assert.ok(queuedTask.sessionId);

  const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;

  // UI 交互提示 → needs_human（等待人工交互）
  await postJson(eventUrl, { taskId: 'old-queued', event: 'ui_prompt', title: '确认执行？' });
  const nh = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'needs_human',
    5000,
    'ui_prompt needs_human'
  );
  assert.match(nh.task.reason, /等待人工交互：确认执行？/);

  // 用户接手响应 → agent_start → 重新 running
  await postJson(eventUrl, { taskId: 'old-queued', event: 'agent_start' });
  const again = await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'running' && m.task.reason === null,
    5000,
    'agent_start running'
  );
  assert.equal(again.task.endedAt, null);

  // done 之后重复 report / settled 应被忽略（防止人工续聊把已完成改回需人工）
  await postJson(eventUrl, { taskId: 'old-queued', event: 'report', status: 'done', summary: '完成' });
  await client.waitFor(
    (m) => m.type === 'task' && m.task.id === 'old-queued' && m.task.status === 'done',
    5000,
    'done'
  );
  const ignored = await postJson(eventUrl, { taskId: 'old-queued', event: 'settled', text: '随便说点什么' });
  assert.equal(ignored.body.ignored, true);
  assert.equal(srv.tasks.get('old-queued').status, 'done');
});
