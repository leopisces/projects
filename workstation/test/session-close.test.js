import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';

// 侧栏会话右键菜单「关闭会话」服务端（WS `session_close`）：
// 结束会话的终端进程，但会话本身留在列表里（alive:false → 侧栏小点变灰）；
// 再 attach（= 前端再点一次这个会话）时按会话定义重新拉起终端。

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

function waitUntil(fn, timeoutMs = 8000, label = 'condition') {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = fn();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('WS session_close：结束终端进程但保留会话（alive:false → 小点变灰），再 attach 重新拉起新终端', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close-cwd-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    piLaunchCommand: 'echo FAKE_PI',
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 建会话 + attach → 终端起来（alive:true, pid>0, 侧栏小点变绿）
  client.send({ type: 'create', reqId: 1, name: '要关掉的会话', cwd });
  const created = await client.waitFor((m) => m.type === 'created' && m.reqId === 1, 5000, 'created');
  const sid = created.session.id;
  assert.equal(created.session.alive, false);
  client.send({ type: 'attach', id: sid, cols: 100, rows: 30 });
  const alive = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.alive === true,
    15000,
    'session alive'
  );
  const firstPid = alive.session.pid;
  assert.ok(firstPid > 0);

  // 关闭会话 → 广播 exit{closed:true} + session{alive:false}；会话定义还在（不是 delete）
  client.send({ type: 'session_close', id: sid });
  const exitMsg = await client.waitFor(
    (m) => m.type === 'exit' && m.id === sid && m.closed === true,
    5000,
    'exit closed'
  );
  assert.equal(exitMsg.closed, true);
  assert.ok(exitMsg.exitCode === undefined || exitMsg.exitCode === null, '手动关闭不带进程退出码');
  const dead = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.alive === false,
    5000,
    'session alive:false'
  );
  assert.equal(dead.session.alive, false);
  assert.equal(dead.session.pid, null);
  const kept = srv.store.get(sid);
  assert.ok(kept, '关闭会话后会话定义仍在 sessions.json（小点变灰，而不是删掉这行）');
  assert.equal(kept.name, '要关掉的会话');
  assert.equal(kept.cwd, cwd);
  assert.equal(srv.store.list().length, 1);
  await waitUntil(() => !isPidAlive(firstPid), 8000, 'pid gone after close');

  // 没在跑的会话再关一次：幂等（不报错、不再广播 exit、会话还在）
  const before = client.inbox.length;
  client.send({ type: 'session_close', id: sid });
  await client.waitFor(
    (m, i) => m.type === 'session' && m.session.id === sid && m.session.alive === false && client.inbox.indexOf(m) >= before,
    5000,
    'idempotent close session info'
  );
  assert.equal(
    client.inbox.filter((m) => m.type === 'exit' && m.id === sid).length,
    1,
    '再关一次不重复广播 exit'
  );
  assert.ok(srv.store.get(sid), '会话仍在');

  // 再 attach（前端再点这个会话）= 重新打开：重新拉起终端（新 pid），缓冲 reset 后重放
  client.send({ type: 'attach', id: sid, cols: 100, rows: 30 });
  const out = await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && m.reset === true,
    10000,
    'attach after close output'
  );
  assert.ok(out.data === '' || typeof out.data === 'string', '重新拉起后缓冲是新的（reset 重放）');
  const aliveAgain = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.alive === true && m.session.pid !== firstPid,
    15000,
    'session alive again'
  );
  assert.ok(aliveAgain.session.pid > 0);
  assert.notEqual(aliveAgain.session.pid, firstPid);
  assert.equal(srv.store.list().length, 1, '重新打开不会多出会话');

  // 会话不存在：回 error
  client.send({ type: 'session_close', id: 'no-such-session' });
  const err = await client.waitFor(
    (m) => m.type === 'error' && /会话不存在/.test(m.message || ''),
    5000,
    'session_close missing session'
  );
  assert.match(err.message, /会话不存在/);
});

test('WS session_close：任务会话被手动关闭 → 关联任务标「已中断」并写明原因；会话仍在可重开', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close2-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close2-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-close2-cwd-'));
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    piLaunchCommand: 'echo FAKE_PI',
    archiveTask: async () => ({ ok: false, error: 'skip archive in test' }),
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 任务会话（launch:'pi' + 绑定一条 running 任务）
  const session = srv.store.create({ name: '需求：正在跑的任务', cwd, launch: 'pi' });
  const task = srv.tasks.create({ text: '正在跑的任务', cwd });
  srv.tasks.update(task.id, { status: 'running', sessionId: session.id, startedAt: new Date().toISOString() });

  client.send({ type: 'attach', id: session.id, cols: 100, rows: 30 });
  await client.waitFor(
    (m) => m.type === 'session' && m.session.id === session.id && m.session.alive === true,
    15000,
    'task session alive'
  );

  client.send({ type: 'session_close', id: session.id });
  await client.waitFor((m) => m.type === 'exit' && m.id === session.id && m.closed === true, 5000, 'exit closed');
  const updated = srv.tasks.get(task.id);
  assert.equal(updated.status, 'interrupted', '被手动关闭的正在跑的任务 → 已中断');
  assert.match(updated.reason, /会话已关闭/);
  // 会话还在（没被删）：再 attach 重新拉起
  assert.ok(srv.store.get(session.id));
  client.send({ type: 'attach', id: session.id, cols: 100, rows: 30 });
  const aliveAgain = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === session.id && m.session.alive === true,
    15000,
    'task session reopened'
  );
  assert.equal(aliveAgain.session.alive, true);
});
