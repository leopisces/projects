import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { encodeCwdDirName } from '../server/pi-sessions.js';

// 侧栏会话右键菜单「Fork 会话」服务端（WS `session_fork`）：
// 把原会话的 pi 对话历史复制成新会话（`pi --fork <原 jsonl> --session-id <新 uuid>`），原会话不动。

/** 造一份 pi 会话历史 jsonl（fork 源：resolveTaskPiSessionFile 按 piSessionId / cwd + 时间找到它） */
function writePiSessionFixture(homeDir, cwd, { id, at = new Date(), userText = '你好', replyText = '在' } = {}) {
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

test('WS session_fork：带原会话 pi 历史 fork 新会话（--fork 原 jsonl + --session-id 新 id），原会话不动', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fork-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fork-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fork-cwd-'));
  // 另一个干净的目录：里面没有任何 pi 会话历史（测「找不到历史」分支）
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fork-empty-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fork-home-'));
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
    for (const d of [distDir, dataDir, cwd, emptyCwd, homeDir]) safeRm(d);
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 原会话：pi 会话 + 一份 pi 历史 jsonl
  const origin = srv.store.create({ name: '在改的那个需求', cwd, launch: 'pi' });
  const oldPiId = '11111111-2222-4444-8888-555555555555';
  srv.store.update(origin.id, { piSessionId: oldPiId });
  writePiSessionFixture(homeDir, cwd, { id: oldPiId, userText: '原始提问', replyText: '原始回答' });

  const beforeInbox = client.inbox.length;
  client.send({ type: 'session_fork', id: origin.id, reqId: 11 });
  const resp = await client.waitFor(
    (m) => m.type === 'session_forked' && m.reqId === 11,
    5000,
    'session_fork response'
  );
  assert.equal(resp.ok, true);
  assert.ok(resp.session && resp.session.id);
  assert.equal(resp.fromSessionId, origin.id);
  const newSessionId = resp.session.id;
  assert.notEqual(newSessionId, origin.id);
  // 新会话：同 cwd、名字带（fork）、launch=pi、新的 piSessionId
  assert.equal(resp.session.cwd, cwd);
  assert.equal(resp.session.name, '在改的那个需求（fork）');
  assert.equal(resp.session.launch, 'pi');
  assert.ok(resp.session.piSessionId && resp.session.piSessionId !== oldPiId);
  // 原会话一个字节都不动
  const originAfter = srv.store.get(origin.id);
  assert.equal(originAfter.name, '在改的那个需求');
  assert.equal(originAfter.piSessionId, oldPiId);
  assert.equal(originAfter.launch, 'pi');
  // 广播：created（新会话）给所有客户端
  const created = await client.waitFor(
    (m) => m.type === 'created' && m.session && m.session.id === newSessionId,
    5000,
    'created forked session'
  );
  assert.equal(created.session.piSessionId, resp.session.piSessionId);
  assert.ok(client.inbox.length > beforeInbox);
  // 不建任务（只是会话分叉，不是「继续对话」派新需求）
  assert.equal(srv.tasks.list().length, 0);

  // 起来的新 pi 命令行：`--fork <原 jsonl> --session-id <新 piSessionId> --use-theme dark`
  client.send({ type: 'attach', id: newSessionId, cols: 100, rows: 30 });
  const forkOutOf = () =>
    client.inbox
      .filter((m) => m.type === 'output' && m.id === newSessionId)
      .map((m) => String(m.data || ''))
      .join('');
  // ConPTY 会按窗口宽度折行（\r\n 插在 uuid 中间）→ 去掉 ANSI / 换行后再比对
  const forkOutNorm = () =>
    forkOutOf()
      .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/[\r\n]+/g, '');
  await waitUntil(() => forkOutNorm().includes('FAKE_PI'), 10000, 'fork session pty output');
  await waitUntil(() => forkOutNorm().includes(resp.session.piSessionId), 5000, 'fork session pty session id');
  const out = forkOutNorm();
  assert.ok(out.includes('--fork'), 'fork 启动带 --fork');
  assert.ok(out.includes(oldPiId), 'fork 源是原 pi 会话 jsonl（文件名带旧会话 id）');
  assert.ok(out.includes('--session-id'), 'fork 启动带 --session-id');
  assert.ok(out.includes(resp.session.piSessionId), 'fork 命令带新 pi 会话 id');
  assert.ok(out.includes('--use-theme'), 'fork 会话照旧带 --use-theme dark');

  // 错误分支：会话不存在
  client.send({ type: 'session_fork', id: 'no-such-session', reqId: 12 });
  const missErr = await client.waitFor(
    (m) => m.type === 'session_forked' && m.reqId === 12,
    5000,
    'session_fork missing session'
  );
  assert.equal(missErr.ok, false);
  assert.match(missErr.error, /会话不存在/);

  // 错误分支：不是 pi 会话（普通 cmd 会话没有可复制的对话历史）
  const cmdSession = srv.store.create({ name: 'cmd 会话', cwd });
  client.send({ type: 'session_fork', id: cmdSession.id, reqId: 13 });
  const cmdErr = await client.waitFor(
    (m) => m.type === 'session_forked' && m.reqId === 13,
    5000,
    'session_fork non-pi session'
  );
  assert.equal(cmdErr.ok, false);
  assert.match(cmdErr.error, /不是 pi 会话/);

  // 错误分支：pi 会话但找不到 pi 历史记录
  const noHistory = srv.store.create({ name: '没历史', cwd: emptyCwd, launch: 'pi' });
  client.send({ type: 'session_fork', id: noHistory.id, reqId: 14 });
  const noHistErr = await client.waitFor(
    (m) => m.type === 'session_forked' && m.reqId === 14,
    5000,
    'session_fork no pi history'
  );
  assert.equal(noHistErr.ok, false);
  assert.match(noHistErr.error, /找不到这个会话的 pi 历史记录/);

  // 错误分支：工作目录不存在
  const gone = srv.store.create({ name: '目录没了', cwd: path.join(emptyCwd, 'not-exist-dir'), launch: 'pi' });
  client.send({ type: 'session_fork', id: gone.id, reqId: 15 });
  const goneErr = await client.waitFor(
    (m) => m.type === 'session_forked' && m.reqId === 15,
    5000,
    'session_fork missing cwd'
  );
  assert.equal(goneErr.ok, false);
  assert.match(goneErr.error, /工作目录不存在/);
});
