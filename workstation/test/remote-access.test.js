import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import {
  normalizeRemotePort,
  normalizePublicUrl,
  listLanAddresses,
  buildPairUrl,
  buildRemoteStatus,
  DEFAULT_REMOTE_PORT,
} from '../server/remote-access.js';
import { sanitizeUploadName, readBodyBuffer, UPLOAD_MAX_BYTES } from '../server/uploads.js';

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  } catch {}
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function makeClient(url, options) {
  const ws = new WebSocket(url, options);
  const inbox = [];
  const waiters = [];
  let opened = false;
  let closed = false;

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
  ws.on('close', () => {
    closed = true;
  });
  ws.on('error', () => {});

  return {
    ws,
    inbox,
    get closed() {
      return closed;
    },
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
    waitFor(pred, timeout = 8000, label = '') {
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

async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  for (;;) {
    let v = false;
    try {
      v = predicate();
    } catch {}
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-remote-'));
  const dataDir = path.join(base, 'data');
  const distDir = path.join(base, 'dist');
  const homeDir = path.join(base, 'home');
  const codesDir = path.join(base, 'codes');
  for (const d of [dataDir, distDir, homeDir, codesDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html>workstation-mobile-ok</html>');
  return { base, dataDir, distDir, homeDir, codesDir };
}

function httpGet(url) {
  return fetch(url).then(async (res) => ({ status: res.status, text: await res.text() }));
}

test('远程访问：纯函数（端口 / 公网地址 / 局域网地址排序 / 配对地址 / 状态）', () => {
  assert.equal(normalizeRemotePort(7790), 7790);
  assert.equal(normalizeRemotePort('8080'), 8080);
  assert.equal(normalizeRemotePort(80), null, '1024 以下端口不允许');
  assert.equal(normalizeRemotePort(70000), null);
  assert.equal(normalizeRemotePort('abc'), null);

  assert.deepEqual(normalizePublicUrl(''), { ok: true, url: '' });
  assert.deepEqual(normalizePublicUrl('https://abc.trycloudflare.com/'), {
    ok: true,
    url: 'https://abc.trycloudflare.com',
  });
  assert.deepEqual(normalizePublicUrl('https://abc.example.com/sub/?x=1#y'), {
    ok: true,
    url: 'https://abc.example.com/sub',
  });
  assert.equal(normalizePublicUrl('ftp://x.com').ok, false);
  assert.equal(normalizePublicUrl('not a url').ok, false);

  const ifaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    eth0: [
      { address: '169.254.1.2', family: 'IPv4', internal: false },
      { address: '172.20.1.5', family: 'IPv4', internal: false },
    ],
    wifi: [
      { address: '192.168.1.23', family: 'IPv4', internal: false },
      { address: 'fe80::1', family: 'IPv6', internal: false },
    ],
    tailscale0: [{ address: '100.101.102.103', family: 'IPv4', internal: false }],
  };
  const addrs = listLanAddresses(ifaces);
  assert.deepEqual(
    addrs.map((a) => a.host),
    ['192.168.1.23', '172.20.1.5', '100.101.102.103'],
    '192.168 优先，Tailscale 最后，排除回环 / 链路本地 / IPv6'
  );
  assert.equal(addrs[2].kind, 'tailscale');

  assert.equal(buildPairUrl('http://192.168.1.23:7790/', 'tok'), 'http://192.168.1.23:7790/?token=tok');

  const st = buildRemoteStatus({
    enabled: true,
    port: 7790,
    actualPort: 7791,
    token: 'tok',
    publicUrl: 'https://abc.trycloudflare.com',
    localBase: 'http://127.0.0.1:5555',
    lanAddresses: addrs,
  });
  assert.equal(st.actualPort, 7791);
  assert.equal(st.lanUrls.length, 3);
  assert.equal(st.lanUrls[0].url, 'http://192.168.1.23:7791/?token=tok');
  assert.equal(st.publicPairUrl, 'https://abc.trycloudflare.com/?token=tok');
  assert.equal(st.primaryUrl, st.publicPairUrl, '配了公网地址时二维码 / 配对链接优先用公网地址');

  const off = buildRemoteStatus({ enabled: false, port: 7790, token: 'tok', lanAddresses: addrs });
  assert.equal(off.actualPort, null);
  assert.deepEqual(off.lanUrls, []);
  assert.equal(off.primaryUrl, '');
  const lanOnly = buildRemoteStatus({
    enabled: true,
    actualPort: 7790,
    token: 'tok',
    lanAddresses: addrs,
  });
  assert.equal(lanOnly.primaryUrl, 'http://192.168.1.23:7790/?token=tok');
});

test('上传文件名清洗：去掉路径 / 非法字符 / 保留扩展名 / 处理空名', () => {
  assert.equal(sanitizeUploadName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeUploadName('C:\\Users\\a\\截图 1.png'), '截图 1.png');
  assert.equal(sanitizeUploadName('a<b>c:"d|e?f*.png'), 'a_b_c__d_e_f_.png');
  assert.equal(sanitizeUploadName('trailing. . '), 'trailing');
  assert.equal(sanitizeUploadName('', 'image/png'), 'upload.png');
  assert.equal(sanitizeUploadName('..', 'application/pdf'), 'upload.pdf');
  assert.equal(sanitizeUploadName('con', 'text/plain'), '_con');
  assert.ok(sanitizeUploadName('x'.repeat(200) + '.png').length <= 120);
  assert.equal(UPLOAD_MAX_BYTES, 25 * 1024 * 1024);
});

test('readBodyBuffer：超过上限抛 TOO_LARGE', async () => {
  const { Readable } = await import('node:stream');
  const req = Readable.from([Buffer.alloc(10), Buffer.alloc(10)]);
  await assert.rejects(() => readBodyBuffer(req, 15), (err) => err.code === 'TOO_LARGE');
  const req2 = Readable.from([Buffer.from('hello')]);
  assert.equal((await readBodyBuffer(req2, 15)).toString(), 'hello');
});

test('WS 远程访问开关 + 局域网监听 + 远程 token 鉴权 + 上传 + 重置令牌 + 落盘', async (t) => {
  const dirs = makeTempDirs();
  const remotePort = await freePort();
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 'localtoken',
    remotePort,
    uploadMaxBytes: 1024,
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });

  const local = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=localtoken`);
  t.after(() => local.close());
  await local.waitOpen();

  // 连接即下发 remote_status：默认关闭、令牌已持久化
  const initial = await local.waitFor((m) => m.type === 'remote_status' && m.remote, 5000, 'initial remote_status');
  assert.equal(initial.remote.enabled, false);
  assert.equal(initial.remote.actualPort, null);
  assert.equal(initial.remote.port, remotePort);
  assert.match(initial.remote.token, /^[a-f0-9]{32}$/);
  assert.equal(initial.remote.localBase, `http://127.0.0.1:${srv.port}`);
  assert.ok(fs.existsSync(path.join(dirs.dataDir, 'remote-access.json')), '令牌配置应落盘');
  const remoteToken = initial.remote.token;

  // 非法公网地址 / 非法端口：报错且不改配置
  local.send({ type: 'remote_set', reqId: 1, publicUrl: 'ftp://bad' });
  const badUrl = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 1, 5000, 'bad publicUrl');
  assert.equal(badUrl.ok, false);
  assert.match(badUrl.error, /公网地址/);
  assert.equal(badUrl.remote.publicUrl, '');
  local.send({ type: 'remote_set', reqId: 2, port: 80 });
  const badPort = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 2, 5000, 'bad port');
  assert.equal(badPort.ok, false);
  assert.equal(badPort.remote.port, remotePort, '非法端口不应改配置');

  // 开启远程访问（固定空闲端口）
  local.send({ type: 'remote_set', reqId: 3, enabled: true, port: remotePort });
  const enabled = await local.waitFor(
    (m) => m.type === 'remote_status' && m.reqId === 3,
    8000,
    'enable remote'
  );
  assert.equal(enabled.ok, true, enabled.error);
  assert.equal(enabled.remote.enabled, true);
  assert.equal(enabled.remote.actualPort, remotePort);
  assert.match(enabled.remote.primaryUrl, new RegExp(`^http://`));

  // 远程监听：静态页 + API 鉴权（远程 token 可用 / 无 token 拒绝）
  const staticRes = await httpGet(`http://127.0.0.1:${remotePort}/?token=${remoteToken}`);
  assert.equal(staticRes.status, 200);
  assert.match(staticRes.text, /workstation-mobile-ok/);
  const noAuth = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs`);
  assert.equal(noAuth.status, 401);
  const badAuth = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=wrong`);
  assert.equal(badAuth.status, 401);
  const goodAuth = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${remoteToken}`);
  assert.equal(goodAuth.status, 200);
  // 本地监听也接受远程 token（隧道对准本地端口时用同一份远程令牌）
  const viaLocal = await httpGet(`http://127.0.0.1:${srv.port}/api/pi-dirs?token=${remoteToken}`);
  assert.equal(viaLocal.status, 200);

  // 远程 WS 连接成功 + 收到首屏
  const remote = makeClient(`ws://127.0.0.1:${remotePort}/ws?token=${remoteToken}`);
  t.after(() => remote.close());
  await remote.waitOpen();
  const list = await remote.waitFor((m) => m.type === 'list', 5000, 'remote list');
  assert.ok(Array.isArray(list.sessions));

  // 上传附件（远程 token 走远程端口）
  const upRes = await fetch(
    `http://127.0.0.1:${remotePort}/api/upload?token=${remoteToken}&name=${encodeURIComponent('../截图 1.png')}`,
    { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('fake-png-bytes') }
  );
  const upBody = await upRes.json();
  assert.equal(upRes.status, 200, JSON.stringify(upBody));
  assert.equal(upBody.ok, true);
  assert.equal(upBody.size, 14);
  assert.ok(fs.existsSync(upBody.path), '上传文件应真实落盘');
  assert.equal(fs.readFileSync(upBody.path, 'utf8'), 'fake-png-bytes');
  assert.equal(path.dirname(upBody.path), path.join(dirs.dataDir, 'uploads'));
  assert.match(path.basename(upBody.path), /^\d+-[a-f0-9]{6}-截图 1\.png$/);
  const upNoAuth = await fetch(`http://127.0.0.1:${srv.port}/api/upload?token=wrong&name=a.txt`, {
    method: 'POST',
    body: 'x',
  });
  assert.equal(upNoAuth.status, 401);
  const upTooBig = await fetch(`http://127.0.0.1:${srv.port}/api/upload?token=localtoken&name=a.txt`, {
    method: 'POST',
    body: Buffer.alloc(2048, 1),
  });
  assert.equal(upTooBig.status, 413);

  // 设置公网地址（去掉尾部斜杠）+ 广播给所有客户端
  local.send({ type: 'remote_set', reqId: 4, publicUrl: 'https://abc.trycloudflare.com/' });
  const pub = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 4, 5000, 'set publicUrl');
  assert.equal(pub.ok, true);
  assert.equal(pub.remote.publicUrl, 'https://abc.trycloudflare.com');
  assert.equal(
    pub.remote.primaryUrl,
    `https://abc.trycloudflare.com/?token=${remoteToken}`
  );
  const broadcasted = await remote.waitFor(
    (m) => m.type === 'remote_status' && m.remote && m.remote.publicUrl === 'https://abc.trycloudflare.com',
    5000,
    'broadcast publicUrl'
  );
  assert.equal(broadcasted.remote.primaryUrl, `https://abc.trycloudflare.com/?token=${remoteToken}`);

  // 重置令牌：旧远程 token 失效、远程 WS 被踢、新 token 生效
  local.send({ type: 'remote_set', reqId: 5, rotateToken: true });
  const rotated = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 5, 5000, 'rotate token');
  assert.equal(rotated.ok, true);
  const newToken = rotated.remote.token;
  assert.notEqual(newToken, remoteToken);
  assert.match(newToken, /^[a-f0-9]{32}$/);
  await waitFor(() => remote.closed, 5000, 'remote ws kicked after rotate');
  const oldRejected = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${remoteToken}`);
  assert.equal(oldRejected.status, 401);
  const newOk = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${newToken}`);
  assert.equal(newOk.status, 200);

  // 关闭远程访问：监听停止 + 远端连接被踢 + 配置落盘
  const remote2 = makeClient(`ws://127.0.0.1:${remotePort}/ws?token=${newToken}`);
  t.after(() => remote2.close());
  await remote2.waitOpen();
  local.send({ type: 'remote_set', reqId: 6, enabled: false });
  const disabled = await local.waitFor(
    (m) => m.type === 'remote_status' && m.reqId === 6,
    8000,
    'disable remote'
  );
  assert.equal(disabled.ok, true);
  assert.equal(disabled.remote.enabled, false);
  assert.equal(disabled.remote.actualPort, null);
  await waitFor(() => remote2.closed, 5000, 'remote ws kicked after disable');
  await assert.rejects(
    () => fetch(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${newToken}`),
    '关闭后远程端口不应再能连上'
  );
  const saved = JSON.parse(fs.readFileSync(path.join(dirs.dataDir, 'remote-access.json'), 'utf8'));
  assert.equal(saved.enabled, false);
  assert.equal(saved.token, newToken);
  assert.equal(saved.publicUrl, 'https://abc.trycloudflare.com');
});

test('重启后自动恢复：持久化 enabled=true + 固定令牌直接可以连远程端口', async (t) => {
  const dirs = makeTempDirs();
  const remotePort = await freePort();
  const token = 'b'.repeat(32);
  fs.writeFileSync(
    path.join(dirs.dataDir, 'remote-access.json'),
    JSON.stringify({ enabled: true, port: remotePort, publicUrl: '', token }, null, 2)
  );
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 'localtoken2',
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });
  const st = srv.remoteAccess.status();
  assert.equal(st.enabled, true);
  assert.equal(st.actualPort, remotePort);
  assert.equal(st.token, token);
  const res = await httpGet(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${token}`);
  assert.equal(res.status, 200);
  const ws = makeClient(`ws://127.0.0.1:${remotePort}/ws?token=${token}`);
  t.after(() => ws.close());
  await ws.waitOpen();
  const m = await ws.waitFor((x) => x.type === 'remote_status', 5000, 'remote_status on remote ws');
  assert.equal(m.remote.enabled, true);
});

test('端口冲突时自动向后找可用端口并写进 actualPort', async (t) => {
  const dirs = makeTempDirs();
  const busy = await freePort();
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(busy, '0.0.0.0', resolve));
  t.after(() => {
    try {
      blocker.close();
    } catch {}
  });
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 't3',
    remotePort: busy,
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });
  const out = await srv.remoteAccess.applyPatch({ enabled: true });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.status.port, busy, '配置端口保持用户填的值');
  assert.notEqual(out.status.actualPort, busy, '实际端口自动避开被占端口');
  assert.ok(out.status.actualPort > busy);
  const res = await httpGet(`http://127.0.0.1:${out.status.actualPort}/api/pi-dirs?token=${out.status.token}`);
  assert.equal(res.status, 200);
  assert.equal(DEFAULT_REMOTE_PORT, 7790);
});

test('默认关闭：不显式开启时不会监听远程端口', async (t) => {
  const dirs = makeTempDirs();
  const remotePort = await freePort();
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 't4',
    remotePort,
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });
  const st = srv.remoteAccess.status();
  assert.equal(st.enabled, false);
  assert.equal(st.actualPort, null);
  await assert.rejects(() => fetch(`http://127.0.0.1:${remotePort}/?token=${st.token}`));
});

test('授权：静态登录页 / HttpOnly cookie / 同源校验 / 失败限速 / 仅本机监听', async (t) => {
  const dirs = makeTempDirs();
  fs.writeFileSync(path.join(dirs.distDir, 'app.js'), 'console.log("asset");');
  const remotePort = await freePort();
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 'local-secret',
    remotePort,
    networkInterfaces: () => ({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      eth0: [{ address: '192.168.50.7', family: 'IPv4', internal: false }],
    }),
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });
  const base = `http://127.0.0.1:${srv.port}`;

  // 静态页：没 token → 401 登录页（带表单）；错误 token → 401 提示；正确 token → 200 + HttpOnly cookie
  const login = await fetch(`${base}/`);
  assert.equal(login.status, 401);
  const loginHtml = await login.text();
  assert.match(loginHtml, /id="login-form"/);
  assert.match(loginHtml, /fetch\('\/api\/login'/);
  assert.match(loginHtml, /name="password"/);
  assert.match(login.headers.get('x-content-type-options') || '', /nosniff/);
  assert.match(login.headers.get('referrer-policy') || '', /no-referrer/);
  assert.match(login.headers.get('x-frame-options') || '', /DENY/);

  const badLogin = await fetch(`${base}/?token=wrong`);
  assert.equal(badLogin.status, 401);
  assert.match(await badLogin.text(), /访问令牌无效/);

  const okLogin = await fetch(`${base}/?token=local-secret`);
  assert.equal(okLogin.status, 200);
  const cookieHeader = okLogin.headers.get('set-cookie') || '';
  assert.match(cookieHeader, /ws_token=local-secret/);
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Lax/);
  assert.match(cookieHeader, /Max-Age=2592000/);
  const cookie = cookieHeader.split(';')[0];

  // 静态资源：cookie 通过；没 cookie 401
  assert.equal((await fetch(`${base}/app.js`, { headers: { cookie } })).status, 200);
  assert.equal((await fetch(`${base}/app.js`)).status, 401);

  // API：只带 cookie（不带 ?token=）且同源 → 200；跨站 Origin → 401（防 CSRF）
  const apiCookie = await fetch(`${base}/api/pi-dirs`, { headers: { cookie } });
  assert.equal(apiCookie.status, 200);
  const apiCookieCross = await fetch(`${base}/api/pi-dirs`, {
    headers: { cookie, origin: 'http://evil.example' },
  });
  assert.equal(apiCookieCross.status, 401);

  // WS：只带 cookie 且同源 → 连上；跨站 Origin → 401 被拒
  const wsOk = makeClient(`ws://127.0.0.1:${srv.port}/ws`, {
    headers: { Cookie: cookie, Origin: base },
  });
  t.after(() => wsOk.close());
  await wsOk.waitOpen();
  await wsOk.waitFor((m) => m.type === 'list', 5000, 'cookie ws list');
  const wsCross = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
    headers: { Cookie: cookie, Origin: 'http://evil.example' },
  });
  const crossRejected = await new Promise((resolve) => {
    wsCross.on('open', () => resolve(false));
    wsCross.on('unexpected-response', (_req, res) => {
      res.resume();
      resolve(res.statusCode === 401);
    });
    wsCross.on('error', () => resolve(true));
  });
  assert.equal(crossRejected, true, '跨站 Origin 不能拿 cookie 连 WS');

  // 仅本机监听（frp 场景）：lan=false → lanUrls 为空；切回 lan=true → 给出注入的局域网地址
  const local = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=local-secret`);
  t.after(() => local.close());
  await local.waitOpen();
  local.send({ type: 'remote_set', reqId: 11, enabled: true, lan: false, port: remotePort });
  const lanOff = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 11, 8000, 'enable lan off');
  assert.equal(lanOff.ok, true, lanOff.error);
  assert.equal(lanOff.remote.lan, false);
  assert.deepEqual(lanOff.remote.lanUrls, []);
  assert.equal(lanOff.remote.actualPort, remotePort);
  const remoteApi = await fetch(`http://127.0.0.1:${remotePort}/api/pi-dirs?token=${lanOff.remote.token}`);
  assert.equal(remoteApi.status, 200);

  local.send({ type: 'remote_set', reqId: 12, lan: true });
  const lanOn = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 12, 8000, 'enable lan on');
  assert.equal(lanOn.ok, true, lanOn.error);
  assert.equal(lanOn.remote.lan, true);
  assert.equal(lanOn.remote.lanUrls.length, 1);
  assert.equal(lanOn.remote.lanUrls[0].host, '192.168.50.7');
  assert.ok(lanOn.remote.lanUrls[0].url.startsWith(`http://192.168.50.7:${lanOn.remote.actualPort}/?token=`), lanOn.remote.lanUrls[0].url);

  // 失败限速：同一来源 IP 连续输错 20 次后 429；换个 IP 不受影响
  const evilIp = { 'x-forwarded-for': '203.0.113.7' };
  let lastStatus = 0;
  for (let i = 0; i < 21; i++) {
    const r = await fetch(`${base}/api/pi-dirs?token=bad-${i}`, { headers: evilIp });
    lastStatus = r.status;
    if (i < 20) assert.equal(r.status, 401, `第 ${i + 1} 次错误 token 应回 401`);
  }
  assert.equal(lastStatus, 429, '连续失败超限后要 429 限速');
  const otherIp = await fetch(`${base}/api/pi-dirs?token=still-bad`, {
    headers: { 'x-forwarded-for': '203.0.113.8' },
  });
  assert.equal(otherIp.status, 401, '别的来源 IP 不应被连坐');
});

test('访问密码：手机只输密码自动换令牌（只存 scrypt 哈希 / 错误密码 401 / 清除后失效）', async (t) => {
  const dirs = makeTempDirs();
  const remotePort = await freePort();
  const srv = await startServer({
    port: 0,
    dataDir: dirs.dataDir,
    distDir: dirs.distDir,
    homeDir: dirs.homeDir,
    codesDir: dirs.codesDir,
    token: 'local-pw',
    remotePort,
  });
  t.after(async () => {
    await srv.close();
    safeRm(dirs.base);
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const local = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=local-pw`);
  t.after(() => local.close());
  await local.waitOpen();

  // 初始没有访问密码
  const init = await local.waitFor((m) => m.type === 'remote_status' && m.remote, 5000, 'init remote');
  assert.equal(init.remote.hasPassword, false);
  const noPwLogin = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'zqz170170' }),
  });
  assert.equal(noPwLogin.status, 401, '没设密码时不能用密码登录');

  // 设置访问密码（用户设置的 zqz170170）：state 只给 hasPassword，落盘只有 scrypt 哈希
  local.send({ type: 'remote_set', reqId: 31, password: 'zqz170170' });
  const setPw = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 31, 5000, 'set password');
  assert.equal(setPw.ok, true, setPw.error);
  assert.equal(setPw.remote.hasPassword, true);
  assert.equal(JSON.stringify(setPw).includes('zqz170170'), false, 'WS 回包不下发明文密码');
  const savedRaw = fs.readFileSync(path.join(dirs.dataDir, 'remote-access.json'), 'utf8');
  assert.equal(savedRaw.includes('zqz170170'), false, '配置文件不落明文密码');
  const savedJson = JSON.parse(savedRaw);
  assert.match(savedJson.passwordHash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  const remoteToken = setPw.remote.token;

  // 太短的密码拒绝且不影响原密码
  local.send({ type: 'remote_set', reqId: 32, password: 'abc' });
  const shortPw = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 32, 5000, 'short password');
  assert.equal(shortPw.ok, false);
  assert.match(shortPw.error, /至少 4 位/);
  assert.equal(shortPw.remote.hasPassword, true);

  // 错误密码 → 401
  const bad = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong-password' }),
  });
  assert.equal(bad.status, 401);
  const badBody = await bad.json();
  assert.equal(badBody.ok, false);
  assert.match(badBody.error, /密码不对/);

  // 正确密码 → 200 + 自动返回访问令牌 + 下发 HttpOnly cookie
  const ok = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'zqz170170' }),
  });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.token, remoteToken, '密码验证通过后返回访问令牌');
  const setCookie = ok.headers.get('set-cookie') || '';
  assert.match(setCookie, new RegExp(`ws_token=${remoteToken}`));
  assert.match(setCookie, /HttpOnly/);
  const cookie = setCookie.split(';')[0];

  // 拿登录后的 cookie 直接进应用（静态页 200 + API 200）
  const page = await fetch(`${base}/`, { headers: { cookie } });
  assert.equal(page.status, 200);
  const api = await fetch(`${base}/api/pi-dirs`, { headers: { cookie } });
  assert.equal(api.status, 200);

  // 令牌本身也可以当密码字段提交（登录页兼容粘贴令牌）
  const tokenAsPw = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: remoteToken }),
  });
  assert.equal(tokenAsPw.status, 200);

  // 空密码 → 400
  const empty = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: '   ' }),
  });
  assert.equal(empty.status, 400);

  // 清除访问密码：之后不能用旧密码登录，hasPassword=false
  local.send({ type: 'remote_set', reqId: 33, password: '' });
  const clearPw = await local.waitFor((m) => m.type === 'remote_status' && m.reqId === 33, 5000, 'clear password');
  assert.equal(clearPw.ok, true, clearPw.error);
  assert.equal(clearPw.remote.hasPassword, false);
  const afterClear = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'zqz170170' }),
  });
  assert.equal(afterClear.status, 401, '清除密码后旧密码不能登录');
});
