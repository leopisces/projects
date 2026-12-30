import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer, listPiDirs } from '../server/index.js';

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  } catch {}
}
import { encodeCwdDirName } from '../server/pi-sessions.js';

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

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = predicate();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`timeout waiting for ${label}`));
      }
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

test('HTTP: 静态页 + /api/pi-dirs 鉴权 + 目录穿越拒绝', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html>workstation-ok</html>');
  const srv = await startServer({ port: 0, dataDir, distDir, token: 'testtoken' });
  t.after(async () => {
    await srv.close();
    safeRm(distDir, { recursive: true, force: true });
    safeRm(dataDir, { recursive: true, force: true });
  });

  // 静态页 / 静态资源也要授权：没 token → 401 登录页；带 token → 200 + 下发 HttpOnly cookie
  const noAuthRoot = await fetch(`http://127.0.0.1:${srv.port}/`);
  assert.equal(noAuthRoot.status, 401);
  assert.match(await noAuthRoot.text(), /需要访问密码/);

  const root = await fetch(`http://127.0.0.1:${srv.port}/?token=testtoken`);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /workstation-ok/);
  const setCookie = root.headers.get('set-cookie') || '';
  assert.match(setCookie, /ws_token=testtoken/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  // 浏览器加载 /assets/* 带不上 ?token= → 靠 cookie；没 cookie → 401
  fs.writeFileSync(path.join(distDir, 'app.js'), 'console.log(1);');
  const asset = await fetch(`http://127.0.0.1:${srv.port}/app.js`, { headers: { cookie } });
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /console\.log/);
  const assetNoAuth = await fetch(`http://127.0.0.1:${srv.port}/app.js`);
  assert.equal(assetNoAuth.status, 401);

  const badTokenRoot = await fetch(`http://127.0.0.1:${srv.port}/?token=wrong`);
  assert.equal(badTokenRoot.status, 401);
  assert.match(await badTokenRoot.text(), /访问令牌无效/);

  const unauth = await fetch(`http://127.0.0.1:${srv.port}/api/pi-dirs`);
  assert.equal(unauth.status, 401);

  const auth = await fetch(`http://127.0.0.1:${srv.port}/api/pi-dirs?token=testtoken`);
  assert.equal(auth.status, 200);
  assert.ok(Array.isArray(await auth.json()));

  const traversal = await fetch(`http://127.0.0.1:${srv.port}/..%2f..%2fpackage.json?token=testtoken`);
  assert.ok([403, 404].includes(traversal.status));
});

test('WS: 无 token / 错 token 被拒', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const srv = await startServer({ port: 0, dataDir, distDir, token: 'righttoken' });
  t.after(async () => {
    await srv.close();
    safeRm(distDir, { recursive: true, force: true });
    safeRm(dataDir, { recursive: true, force: true });
  });

  const rejected = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=wrongtoken`);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    ws.on('open', () => finish(false));
    ws.on('unexpected-response', (_req, res) => {
      res.resume();
      finish(res.statusCode === 401);
    });
    ws.on('error', () => finish(true));
    ws.on('close', () => finish(true));
  });
  assert.equal(rejected, true);
});

test('WS: 会话全流程 create → attach → input → rename → restart → delete', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cwd-'));
  const srv = await startServer({ port: 0, dataDir, distDir, token: 'tok' });
  t.after(async () => {
    await srv.close();
    safeRm(distDir, { recursive: true, force: true });
    safeRm(dataDir, { recursive: true, force: true });
    safeRm(cwd, { recursive: true, force: true });
  });

  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 初始列表
  const list0 = await client.waitFor((m) => m.type === 'list', 5000, 'initial list');
  assert.deepEqual(list0.sessions, []);

  // create
  client.send({ type: 'create', reqId: 1, name: '', cwd });
  const created = await client.waitFor(
    (m) => m.type === 'created' && m.reqId === 1,
    5000,
    'created'
  );
  const sid = created.session.id;
  assert.equal(created.session.name, path.basename(cwd));
  assert.equal(created.session.cwd, path.resolve(cwd));
  assert.equal(created.session.alive, false);

  // attach → 触发拉起 cmd，回放缓冲
  client.send({ type: 'attach', id: sid, cols: 110, rows: 32 });
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && m.reset === true,
    15000,
    'attach output'
  );
  const aliveInfo = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.alive === true,
    15000,
    'session alive'
  );
  const firstPid = aliveInfo.session.pid;
  assert.ok(firstPid > 0);

  // input → 拿到回显/输出
  client.send({ type: 'input', id: sid, data: 'echo WS_PING_OK\r' });
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && String(m.data).includes('WS_PING_OK'),
    15000,
    'echo output'
  );

  // resize 不报错
  client.send({ type: 'resize', id: sid, cols: 90, rows: 25 });

  // rename
  client.send({ type: 'rename', id: sid, name: '改名了' });
  const renamed = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.name === '改名了',
    5000,
    'renamed'
  );
  assert.equal(renamed.session.name, '改名了');

  // restart → 新 pid，旧进程被结束
  client.send({ type: 'restart', id: sid });
  await client.waitFor((m) => m.type === 'reset' && m.id === sid, 10000, 'reset');
  const aliveAgain = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.alive === true && m.session.pid !== firstPid,
    15000,
    'new pid'
  );
  const secondPid = aliveAgain.session.pid;
  assert.notEqual(secondPid, firstPid);
  await waitFor(() => !isPidAlive(firstPid), 8000, 'old pid gone');

  // 重启后终端依旧可用
  client.send({ type: 'input', id: sid, data: 'echo WS_AFTER_RESTART\r' });
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && String(m.data).includes('WS_AFTER_RESTART'),
    15000,
    'echo after restart'
  );

  // 持久化文件已落盘
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
  assert.equal(persisted.sessions.length, 1);
  assert.equal(persisted.sessions[0].name, '改名了');

  // delete → 进程结束 + 从存储移除
  client.send({ type: 'delete', id: sid });
  await client.waitFor((m) => m.type === 'deleted' && m.id === sid, 5000, 'deleted');
  assert.equal(srv.store.list().length, 0);
  await waitFor(() => !isPidAlive(secondPid), 8000, 'pid gone after delete');
});

test('listPiDirs: 从 jsonl 首行 cwd 读取目录并按最近使用排序', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-home-'));
  t.after(() => safeRm(home, { recursive: true, force: true }));

  const sessionsDir = path.join(home, '.pi', 'agent', 'sessions');
  const dirA = path.join(sessionsDir, '--D--Codes--');
  const dirB = path.join(sessionsDir, '--D--Codes-fortoo-web--');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const lineA = JSON.stringify({ type: 'session', version: 3, id: 'a', timestamp: '2026-01-01T00:00:00.000Z', cwd: 'D:\\Codes' });
  const lineB = JSON.stringify({ type: 'session', version: 3, id: 'b', timestamp: '2026-01-02T00:00:00.000Z', cwd: 'D:\\Codes\\fortoo-web' });
  fs.writeFileSync(path.join(dirA, 's1.jsonl'), `${lineA}\n{"type":"message"}\n`);
  fs.writeFileSync(path.join(dirB, 's2.jsonl'), `${lineB}\n`);
  fs.writeFileSync(path.join(dirB, 's2.jsonl.acp.json'), '{}');

  // 控制 mtime：dirB 更新
  const old = new Date('2026-01-01T00:00:00Z');
  const recent = new Date('2026-06-01T00:00:00Z');
  fs.utimesSync(path.join(dirA, 's1.jsonl'), old, old);
  fs.utimesSync(path.join(dirB, 's2.jsonl'), recent, recent);

  const dirs = listPiDirs(home);
  assert.equal(dirs.length, 2);
  assert.equal(dirs[0].cwd, 'D:\\Codes\\fortoo-web');
  assert.equal(dirs[0].count, 1); // .acp.json 不计
  assert.equal(dirs[1].cwd, 'D:\\Codes');
  assert.equal(dirs.some((d) => d.cwd === 'D:\\Codes'), true);
});

/* ---------- 项目管理：WS 协议全流程 ---------- */

/* ---------- pi 会话续聊 ---------- */

test('WS: 记录 piSessionId → 重启用 pi --session 续聊；文件丢失回退新会话+提示', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cwd-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-home-'));
  const piId = '11111111-2222-4333-8444-555555555555';
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI',
    titlePollMs: 120,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d, { recursive: true, force: true });
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 起一个带显式名字的 pi 会话（autoTitle 不生效）
  client.send({ type: 'create', reqId: 1, name: '续聊测试', cwd, autostart: 'pi' });
  const created = await client.waitFor((m) => m.type === 'created' && m.reqId === 1, 5000, 'created');
  const sid = created.session.id;
  assert.equal(created.session.launch, 'pi');
  client.send({ type: 'attach', id: sid, cols: 100, rows: 30 });
  await client.waitFor((m) => m.type === 'output' && m.id === sid && m.reset === true, 15000, 'attach');
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && String(m.data).includes('FAKE_PI'),
    15000,
    'first fake pi'
  );

  // 写 pi 会话文件 fixture → watcher 应记下 piSessionId 并广播
  const piDir = path.join(homeDir, '.pi', 'agent', 'sessions', encodeCwdDirName(cwd));
  fs.mkdirSync(piDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const piFile = path.join(piDir, `${stamp}_${piId}.jsonl`);
  fs.writeFileSync(
    piFile,
    `${JSON.stringify({ type: 'session', version: 3, id: piId, timestamp: new Date().toISOString(), cwd })}\n`
  );
  const withId = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.piSessionId === piId,
    8000,
    'piSessionId recorded'
  );
  assert.equal(withId.session.piSessionId, piId);
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
  assert.equal(persisted.sessions.find((s) => s.id === sid).piSessionId, piId);

  // 重启终端 → 应该用 pi --session <id> 续聊
  client.send({ type: 'restart', id: sid });
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && String(m.data).includes(`--session ${piId}`),
    15000,
    'resume command in output'
  );

  // 删掉 pi 会话文件 → 回退开新会话并给 notice
  safeRm(piFile);
  client.send({ type: 'restart', id: sid });
  const noticeMsg = await client.waitFor(
    (m) => m.type === 'notice' && m.id === sid && /历史 pi 会话未找到/.test(m.message),
    15000,
    'resume fallback notice'
  );
  assert.match(noticeMsg.message, /历史 pi 会话未找到/);
});

test('WS: 项目列表 / 启动 / 日志 / 停止', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const codesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-codes-'));
  const dummyDir = path.join(codesDir, 'dummy');
  fs.mkdirSync(dummyDir, { recursive: true });
  fs.writeFileSync(
    path.join(dummyDir, 'server.js'),
    `const http = require('node:http');
console.log('DUMMY_STARTED');
const srv = http.createServer((req, res) => res.end('ok'));
srv.listen(0, '127.0.0.1', () => console.log('listening on http://localhost:' + srv.address().port));
setInterval(() => {}, 1000);
`
  );

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    codesDir,
    projectRoots: [codesDir],
    projectsConfig: { extra: [{ dir: 'dummy', command: 'node server.js', kind: 'frontend' }] },
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, codesDir]) safeRm(d, { recursive: true, force: true });
  });

  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  client.send({ type: 'projects_list' });
  const pl = await client.waitFor((m) => m.type === 'projects' && m.projects.length === 1, 5000, 'projects list');
  assert.equal(pl.projects[0].id, 'dummy');
  assert.equal(pl.projects[0].state, 'stopped');
  assert.equal(pl.projects[0].kind, 'frontend');

  // 订阅日志（回放缓冲）
  client.send({ type: 'project_logs', id: 'dummy' });
  await client.waitFor((m) => m.type === 'project_output' && m.id === 'dummy' && m.reset === true, 5000, 'logs replay');

  client.send({ type: 'project_start', id: 'dummy' });
  await client.waitFor((m) => m.type === 'projects' && m.projects[0].state === 'running', 8000, 'running');
  const ready = await client.waitFor(
    (m) => m.type === 'projects' && m.projects[0].state === 'running' && m.projects[0].portReady && m.projects[0].port > 0,
    10000,
    'port ready'
  );
  const port = ready.projects[0].port;
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(await res.text(), 'ok');

  await client.waitFor(
    (m) => m.type === 'project_output' && m.id === 'dummy' && String(m.data).includes('DUMMY_STARTED'),
    6000,
    'log output'
  );

  client.send({ type: 'project_stop', id: 'dummy' });
  await client.waitFor((m) => m.type === 'projects' && m.projects[0].state === 'stopped', 8000, 'stopped');

  // 未识别启动命令：start 返回 error 消息
  client.send({ type: 'project_start', id: 'no-such' });
  const err = await client.waitFor((m) => m.type === 'error' && /项目不存在/.test(m.message), 5000, 'error');
  assert.match(err.message, /项目不存在/);
});

/* ---------- pi 会话：一键新建 + 主题自动总结 ---------- */

function writePiSessionFixture(homeDir, cwd, { userText, sessionName } = {}) {
  const dir = path.join(homeDir, '.pi', 'agent', 'sessions', encodeCwdDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${stamp}_test.jsonl`);
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id: 'fx', timestamp: new Date().toISOString(), cwd }),
  ];
  if (sessionName) {
    lines.push(JSON.stringify({ type: 'session_info', id: 'n1', timestamp: new Date().toISOString(), name: sessionName }));
  }
  if (userText) {
    lines.push(
      JSON.stringify({
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: userText }] },
      })
    );
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

test('WS: pi 会话一键新建（autostart+autoTitle）→ 第一条消息后主题自动总结', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cwd-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-home-'));
  const summarizeCalls = [];
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI_LAUNCHED',
    titlePollMs: 120,
    summarizeTitle: async (text) => {
      summarizeCalls.push(text);
      return '测试主题';
    },
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d, { recursive: true, force: true });
  });

  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  client.send({ type: 'create', reqId: 1, cwd, autostart: 'pi', autoTitle: true });
  const created = await client.waitFor((m) => m.type === 'created' && m.reqId === 1, 5000, 'created');
  const sid = created.session.id;
  assert.equal(created.session.name, '新会话');
  assert.equal(created.session.launch, 'pi');
  assert.equal(created.session.autoTitle, true);

  client.send({ type: 'attach', id: sid, cols: 100, rows: 30 });
  await client.waitFor((m) => m.type === 'output' && m.id === sid && m.reset === true, 15000, 'attach output');
  // 测试里用 echo 代替 pi，验证启动命令确实走了 launch=pi 分支
  await client.waitFor(
    (m) => m.type === 'output' && m.id === sid && String(m.data).includes('FAKE_PI_LAUNCHED'),
    15000,
    'fake pi launched'
  );

  writePiSessionFixture(homeDir, cwd, { userText: '帮我修一下登录页样式' });

  const titled = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid && m.session.name === '测试主题',
    8000,
    'auto title'
  );
  assert.equal(titled.session.autoTitle, undefined);
  assert.deepEqual(summarizeCalls, ['帮我修一下登录页样式']);

  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'));
  assert.equal(saved.sessions[0].name, '测试主题');
  assert.equal(saved.sessions[0].autoTitle, undefined);
  assert.equal(saved.sessions[0].launch, 'pi');
});

test('WS: pi 会话里 /name 命名优先；用户手动重命名后不再自动改', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cwd-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-home-'));
  const summarizeCalls = [];
  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    homeDir,
    piLaunchCommand: 'echo FAKE_PI_LAUNCHED',
    titlePollMs: 100,
    summarizeTitle: async (text) => {
      summarizeCalls.push(text);
      return '不该出现';
    },
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, cwd, homeDir]) safeRm(d, { recursive: true, force: true });
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 1) 用户在 pi 里 /name 命名 → 直接用，不调总结
  client.send({ type: 'create', reqId: 1, cwd, autostart: 'pi', autoTitle: true });
  const c1 = await client.waitFor((m) => m.type === 'created' && m.reqId === 1, 5000, 'created 1');
  const sid1 = c1.session.id;
  client.send({ type: 'attach', id: sid1, cols: 100, rows: 30 });
  await client.waitFor((m) => m.type === 'output' && m.id === sid1 && m.reset === true, 15000, 'attach 1');
  writePiSessionFixture(homeDir, cwd, { sessionName: '用户自己起的名字', userText: '随便说点什么' });
  const named = await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid1 && m.session.name === '用户自己起的名字',
    8000,
    '/name title'
  );
  assert.equal(named.session.autoTitle, undefined);
  assert.deepEqual(summarizeCalls, []);

  // 删掉这个会话，避免第二个会话的 fixture 混进来
  client.send({ type: 'delete', id: sid1 });
  await client.waitFor((m) => m.type === 'deleted' && m.id === sid1, 5000, 'deleted 1');

  // 2) 手动重命名 → 停止自动主题
  client.send({ type: 'create', reqId: 2, cwd, autostart: 'pi', autoTitle: true });
  const c2 = await client.waitFor((m) => m.type === 'created' && m.reqId === 2, 5000, 'created 2');
  const sid2 = c2.session.id;
  client.send({ type: 'attach', id: sid2, cols: 100, rows: 30 });
  await client.waitFor((m) => m.type === 'output' && m.id === sid2 && m.reset === true, 15000, 'attach 2');
  client.send({ type: 'rename', id: sid2, name: '手动名字' });
  await client.waitFor(
    (m) => m.type === 'session' && m.session.id === sid2 && m.session.name === '手动名字',
    5000,
    'manual rename'
  );
  writePiSessionFixture(homeDir, cwd, { userText: '这条消息不应该改标题' });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(srv.store.get(sid2).name, '手动名字');
  assert.deepEqual(summarizeCalls, []);
});

test('WS: 项目配置文件切换（project_set_profile 广播新命令 / 落盘 / 运行中拒绝）', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const codesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-codes-'));
  const dummyDir = path.join(codesDir, 'dummy');
  fs.mkdirSync(dummyDir, { recursive: true });
  fs.writeFileSync(
    path.join(dummyDir, 'server.js'),
    `const http = require('node:http');
console.log('ARG=' + (process.argv[2] || ''));
const srv = http.createServer((req, res) => res.end('ok'));
srv.listen(0, '127.0.0.1', () => console.log('listening on http://localhost:' + srv.address().port));
setInterval(() => {}, 1000);
`
  );

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    codesDir,
    projectRoots: [codesDir],
    projectsConfig: {
      extra: [
        {
          dir: 'dummy',
          kind: 'backend',
          command: 'node server.js dev',
          defaultProfile: 'dev',
          profiles: [
            { key: 'dev', label: '测试配置', shortLabel: '测试', description: 'dev config', command: 'node server.js dev', port: 4568 },
            { key: 'prod', label: '正式配置', shortLabel: '正式', description: 'prod config', command: 'node server.js prod', tone: 'warn' },
          ],
        },
      ],
    },
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, codesDir]) safeRm(d);
  });

  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  client.send({ type: 'projects_list' });
  const pl = await client.waitFor((m) => m.type === 'projects' && m.projects.length === 1, 5000, 'projects list');
  assert.equal(pl.projects[0].profile, 'dev');
  assert.equal(pl.projects[0].command, 'node server.js dev');
  assert.equal(pl.projects[0].profiles.length, 2);
  assert.equal(pl.projects[0].profiles[1].tone, 'warn');

  // 订阅项目日志（启动输出只在订阅后推送）
  client.send({ type: 'project_logs', id: 'dummy' });
  await client.waitFor((m) => m.type === 'project_output' && m.id === 'dummy' && m.reset === true, 5000, 'logs replay');

  // 切换到正式配置 → 广播新命令 + 落盘 project-profiles.json
  client.send({ type: 'project_set_profile', id: 'dummy', profile: 'prod' });
  const prodMsg = await client.waitFor(
    (m) => m.type === 'projects' && m.projects[0] && m.projects[0].profile === 'prod',
    5000,
    'profile prod'
  );
  assert.equal(prodMsg.projects[0].command, 'node server.js prod');
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'project-profiles.json'), 'utf8'));
  assert.equal(saved.dummy, 'prod');

  // 用选中的 prod 档启动 → 输出 ARG=prod
  client.send({ type: 'project_start', id: 'dummy' });
  await client.waitFor(
    (m) => m.type === 'project_output' && m.id === 'dummy' && String(m.data).includes('ARG=prod'),
    10000,
    'prod log'
  );
  await client.waitFor(
    (m) => m.type === 'projects' && m.projects[0] && m.projects[0].state === 'running',
    8000,
    'running'
  );

  // 运行中切换 → 报错拒绝
  client.send({ type: 'project_set_profile', id: 'dummy', profile: 'dev' });
  const runErr = await client.waitFor((m) => m.type === 'error' && /运行中/.test(m.message), 5000, 'running reject');
  assert.match(runErr.message, /先停止再切换配置文件/);

  // 未知档位 → 报错
  client.send({ type: 'project_set_profile', id: 'dummy', profile: 'nope' });
  const badErr = await client.waitFor((m) => m.type === 'error' && /未知配置文件/.test(m.message), 5000, 'unknown profile');
  assert.match(badErr.message, /未知配置文件：nope/);

  // 停止后可以切回 dev
  client.send({ type: 'project_stop', id: 'dummy' });
  await client.waitFor(
    (m) => m.type === 'projects' && m.projects[0] && m.projects[0].state === 'stopped',
    8000,
    'stopped'
  );
  client.send({ type: 'project_set_profile', id: 'dummy', profile: 'dev' });
  const backMsg = await client.waitFor(
    (m) => m.type === 'projects' && m.projects[0] && m.projects[0].profile === 'dev',
    5000,
    'profile dev'
  );
  assert.equal(backMsg.projects[0].command, 'node server.js dev');
});


test('WS: 历史会话按需分页（首屏一页 + list 带 offset 取更早）+ session_get 按需取单个会话', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-lazy-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-lazy-data-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-lazy-home-'));
  const sessions = [];
  for (let i = 0; i < 35; i++) {
    const day = String(i + 1).padStart(2, '0');
    sessions.push({
      id: `s-${i}`,
      name: `历史会话 ${i}`,
      cwd: 'D:\Codes',
      createdAt: `2026-01-${day}T00:00:00.000Z`,
      lastActiveAt: `2026-01-${day}T00:00:00.000Z`,
    });
  }
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ version: 1, sessions }));
  const srv = await startServer({ port: 0, dataDir, distDir, token: 'tok', homeDir });
  t.after(async () => {
    await srv.close();
    safeRm(distDir, { recursive: true, force: true });
    safeRm(dataDir, { recursive: true, force: true });
    safeRm(homeDir, { recursive: true, force: true });
  });
  const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
  t.after(() => client.close());
  await client.waitOpen();

  // 首屏：只给最近一页（30 条），按创建时间倒序；带总条数
  const first = await client.waitFor((m) => m.type === 'list', 5000, 'initial list');
  assert.equal(first.sessions.length, 30);
  assert.equal(first.total, 35);
  assert.equal(first.offset, 0);
  assert.equal(first.sessions[0].id, 's-34');
  assert.equal(first.sessions[29].id, 's-5');

  // 「加载更早的会话」：带 offset 取下一页
  client.send({ type: 'list', offset: 30, limit: 30 });
  const rest = await client.waitFor((m) => m.type === 'list' && m.offset === 30, 5000, 'older sessions');
  assert.equal(rest.sessions.length, 5);
  assert.equal(rest.total, 35);
  assert.deepEqual(rest.sessions.map((s) => s.id).sort(), ['s-0', 's-1', 's-2', 's-3', 's-4']);

  // session_get：没加载进侧栏的历史会话，点「打开会话」时才按需要这一个
  client.send({ type: 'session_get', reqId: 7, id: 's-0' });
  const got = await client.waitFor((m) => m.type === 'session' && m.reqId === 7, 5000, 'session_get hit');
  assert.equal(got.session.id, 's-0');
  assert.equal(got.session.name, '历史会话 0');

  // 不存在 → session: null（客户端据此提示「会话已删除」）
  client.send({ type: 'session_get', reqId: 8, id: 'no-such-session' });
  const miss = await client.waitFor((m) => m.type === 'session' && m.reqId === 8, 5000, 'session_get miss');
  assert.equal(miss.session, null);

  // 没触发任何全量 list 广播
  assert.equal(client.inbox.filter((m) => m.type === 'list').length, 2);
});

test('多端同看一个会话：最后操作端接管尺寸 + session_size 广播 + detach 交还', async (t) => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dist-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-data-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cwd-'));
  const srv = await startServer({ port: 0, dataDir, distDir, token: 'sizetok' });
  t.after(async () => {
    await srv.close();
    safeRm(distDir, { recursive: true, force: true });
    safeRm(dataDir, { recursive: true, force: true });
    safeRm(cwd, { recursive: true, force: true });
  });

  const a = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=sizetok`);
  t.after(() => a.close());
  await a.waitOpen();
  await a.waitFor((m) => m.type === 'list', 5000, 'list');
  a.send({ type: 'create', reqId: 1, name: '尺寸测试', cwd });
  const created = await a.waitFor((m) => m.type === 'created' && m.reqId === 1, 5000, 'created');
  const id = created.session.id;

  // 客户端 A（PC 宽屏 160x42）先 attach → 尺寸 160x42
  a.inbox.length = 0;
  a.send({ type: 'attach', id, cols: 160, rows: 42 });
  await a.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 160 && m.rows === 42, 5000, 'size 160');

  // 客户端 B（手机窄屏 45x22）attach → 最后操作端接管 45x22，两端都收到 session_size 45x22
  // （PC 端前端收到不同尺寸不会把自己拉变形，而是暂停画面 + 提示可点回切）
  const b = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=sizetok`);
  t.after(() => b.close());
  await b.waitOpen();
  await b.waitFor((m) => m.type === 'list', 5000, 'b list');
  a.inbox.length = 0;
  b.send({ type: 'attach', id, cols: 45, rows: 22 });
  await b.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 45 && m.rows === 22, 5000, 'b size 45');
  await a.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 45 && m.rows === 22, 5000, 'a gets size 45');

  // A 发 resize 160x42 → 抢回控制权，两端都收到 session_size 160x42
  a.inbox.length = 0;
  b.inbox.length = 0;
  a.send({ type: 'resize', id, cols: 160, rows: 42 });
  await a.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 160 && m.rows === 42, 5000, 'a reclaim 160');
  await b.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 160 && m.rows === 42, 5000, 'b sees 160');

  // B 再 attach 45x22 接管 → 然后 B detach → 尺寸交还给还在看的 A（160x42），A 收到 session_size 自动恢复
  a.inbox.length = 0;
  b.inbox.length = 0;
  b.send({ type: 'attach', id, cols: 45, rows: 22 });
  await a.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 45 && m.rows === 22, 5000, 'a sees b takeover');
  a.inbox.length = 0;
  b.send({ type: 'detach', id });
  await a.waitFor((m) => m.type === 'session_size' && m.id === id && m.cols === 160 && m.rows === 42, 5000, 'handoff back 160');
});
