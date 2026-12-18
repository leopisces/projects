import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mkProject(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, scripts: { dev: 'node .' } }));
}

function makeClient(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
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
      if (inbox.find(w.pred)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(inbox.find(w.pred));
      }
    }
  });
  const waitFor = (pred, timeout, label) => {
    const hit = inbox.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), timeout);
      waiters.push(w);
    });
  };
  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, inbox, waitFor, ready, close: () => tryClose(ws) };
}

function tryClose(ws) {
  try {
    ws.close();
  } catch {}
}

test('工作区根目录：新建会话的工作目录切根 + 持久化到 dataDir/workspace.json', async (t) => {
  const base = mkTmp('ws-wroot-');
  const distDir = mkTmp('ws-dist-');
  const dataDir = path.join(base, 'data');
  const rootA = path.join(base, 'rootA');
  const rootB = path.join(base, 'rootB');
  fs.mkdirSync(dataDir, { recursive: true });
  mkProject(path.join(rootA, 'proj-a'), 'proj-a');
  mkProject(path.join(rootB, 'proj-b'), 'proj-b');
  mkProject(path.join(rootB, 'projects', 'proj-c'), 'proj-c'); // 根目录下的 projects 子目录也扫

  t.after(() => {
    for (const d of [base, distDir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
      } catch {}
    }
  });

  // 初始根 = codesDir（rootA）
  let srv = await startServer({ port: 0, dataDir, distDir, token: 'tok', codesDir: rootA });
  t.after(async () => {
    try {
      if (srv) await srv.close();
    } catch {}
  });
  let client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.ready;
  client.ws.send(JSON.stringify({ type: 'projects_list' }));
  let msg = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootA,
    8000,
    'initial projects with rootA'
  );
  assert.deepEqual(
    msg.projects.map((p) => p.id).sort(),
    ['proj-a']
  );

  // 新建会话带上另一处「工作目录」= rootB → 切根并广播新项目列表
  client.ws.send(JSON.stringify({ type: 'create', reqId: 1, name: '根切换', cwd: rootB }));
  await client.waitFor((m) => m.type === 'created' && m.reqId === 1, 8000, 'created');
  msg = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootB && m.projects.some((p) => p.id === 'proj-b'),
    8000,
    'projects switched to rootB'
  );
  assert.deepEqual(
    msg.projects.map((p) => p.id).sort(),
    ['proj-b', 'projects/proj-c']
  );

  // 持久化
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'workspace.json'), 'utf8'));
  assert.equal(path.resolve(saved.root), path.resolve(rootB));

  // projects_list 也带上 workspaceRoot
  client.ws.send(JSON.stringify({ type: 'projects_list' }));
  msg = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootB && m.projects.length === 2,
    8000,
    'projects_list returns rootB'
  );
  assert.ok(msg.projects.some((p) => p.id === 'projects/proj-c'));

  client.close();
  await srv.close();
  srv = null;

  // 重启（不再传 codesDir）：从 workspace.json 读回 rootB
  srv = await startServer({ port: 0, dataDir, distDir, token: 'tok' });
  t.after(() => srv.close());
  client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.ready;
  client.ws.send(JSON.stringify({ type: 'projects_list' }));
  msg = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootB,
    8000,
    'persisted root restored'
  );
  assert.deepEqual(
    msg.projects.map((p) => p.id).sort(),
    ['proj-b', 'projects/proj-c']
  );
});

test('工作区根目录：WS set_workspace_root（设置工作目录）切根且不建会话；目录不存在报错不变更；同目录幂等', async (t) => {
  const base = mkTmp('ws-wroot2-');
  const distDir = mkTmp('ws-dist2-');
  const dataDir = path.join(base, 'data');
  const rootA = path.join(base, 'rootA');
  const rootB = path.join(base, 'rootB');
  fs.mkdirSync(dataDir, { recursive: true });
  mkProject(path.join(rootA, 'proj-a'), 'proj-a');
  mkProject(path.join(rootB, 'proj-b'), 'proj-b');
  mkProject(path.join(rootB, 'projects', 'proj-c'), 'proj-c');
  t.after(() => {
    for (const d of [base, distDir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
      } catch {}
    }
  });

  const srv = await startServer({ port: 0, dataDir, distDir, token: 'tok', codesDir: rootA });
  t.after(async () => {
    try {
      await srv.close();
    } catch {}
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.ready;

  // 设置工作目录 rootA → rootB：只切根 + 广播项目，不创建任何会话
  client.ws.send(JSON.stringify({ type: 'set_workspace_root', reqId: 1, cwd: rootB }));
  const res1 = await client.waitFor(
    (m) => m.type === 'workspace_root_set' && m.reqId === 1,
    8000,
    'set rootB'
  );
  assert.equal(res1.ok, true);
  assert.equal(path.resolve(res1.cwd), path.resolve(rootB));
  assert.equal(res1.error, undefined);
  const msg = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootB && m.projects.some((p) => p.id === 'proj-b'),
    8000,
    'projects switched to rootB'
  );
  assert.deepEqual(
    msg.projects.map((p) => p.id).sort(),
    ['proj-b', 'projects/proj-c']
  );
  assert.equal(srv.store.list().length, 0); // 没建会话
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'workspace.json'), 'utf8'));
  assert.equal(path.resolve(saved.root), path.resolve(rootB));

  // 目录不存在 → ok:false + error，工作区根保持 rootB
  client.ws.send(JSON.stringify({ type: 'set_workspace_root', reqId: 2, cwd: path.join(base, 'no-such') }));
  const res2 = await client.waitFor(
    (m) => m.type === 'workspace_root_set' && m.reqId === 2,
    8000,
    'bad dir rejected'
  );
  assert.equal(res2.ok, false);
  assert.match(res2.error, /工作目录不存在/);
  assert.equal(path.resolve(res2.cwd), path.resolve(rootB));
  client.ws.send(JSON.stringify({ type: 'projects_list' }));
  const msg2 = await client.waitFor(
    (m) => m.type === 'projects' && m.workspaceRoot === rootB && m.projects.some((p) => p.id === 'proj-b'),
    8000,
    'root unchanged after bad dir'
  );
  assert.ok(msg2.projects.some((p) => p.id === 'proj-b'));

  // 空目录 → ok:false，root 不变
  client.ws.send(JSON.stringify({ type: 'set_workspace_root', reqId: 3, cwd: '   ' }));
  const res3 = await client.waitFor(
    (m) => m.type === 'workspace_root_set' && m.reqId === 3,
    8000,
    'empty dir rejected'
  );
  assert.equal(res3.ok, false);
  assert.match(res3.error, /不能为空/);

  // 同目录重复设置 → 幂等成功（不重复广播也不报错）
  client.ws.send(JSON.stringify({ type: 'set_workspace_root', reqId: 4, cwd: rootB }));
  const res4 = await client.waitFor(
    (m) => m.type === 'workspace_root_set' && m.reqId === 4,
    8000,
    'same dir ok'
  );
  assert.equal(res4.ok, true);
  assert.equal(path.resolve(res4.cwd), path.resolve(rootB));
});
