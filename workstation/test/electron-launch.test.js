import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import launch from '../electron/launch.cjs';

const { spawnServer, killServer, URL_LINE } = launch;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function waitForAsync(predicate, timeoutMs, label) {
  const start = Date.now();
  for (;;) {
    let v = false;
    try {
      v = await predicate();
    } catch {}
    if (v) return v;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('launch: URL_LINE 只接受以 [workstation] url= 开头的整行', () => {
  const m = '[workstation] url=http://127.0.0.1:51234/?token=abc123'.match(URL_LINE);
  assert.ok(m);
  assert.equal(m[1], 'http://127.0.0.1:51234/?token=abc123');
  assert.equal('  [workstation] url=http://127.0.0.1:1/?token=x'.match(URL_LINE), null);
  assert.equal('[workstation] url=ftp://x'.match(URL_LINE), null);
  assert.equal('some other log line'.match(URL_LINE), null);
});

test('launch: spawnServer(dev) 起真服务 → 解析 URL → 页面可访问 → killServer 后端口关闭', async (t) => {
  const { child, url } = await spawnServer({
    mode: 'dev',
    projectRoot: PROJECT_ROOT,
    timeoutMs: 15000,
  });
  t.after(() => killServer(child));

  assert.equal(child.exitCode, null);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{32}$/);

  const parsed = new URL(url);
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<div id="app">/);

  const api = await fetch(`http://127.0.0.1:${parsed.port}/api/pi-dirs?token=${parsed.searchParams.get('token')}`);
  assert.equal(api.status, 200);
  assert.ok(Array.isArray(await api.json()));

  killServer(child);
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, 8000, 'server exit');
  const portClosed = await waitForAsync(
    async () => {
      try {
        await fetch(url, { signal: AbortSignal.timeout(500) });
        return false;
      } catch {
        return true;
      }
    },
    8000,
    'port closed'
  );
  assert.equal(portClosed, true);
});

test('launch: spawnServer 启动失败时 reject 并带清晰信息', async () => {
  await assert.rejects(
    () =>
      spawnServer({
        mode: 'dev',
        projectRoot: PROJECT_ROOT,
        nodePath: path.join(PROJECT_ROOT, 'no-such-node-binary.exe'),
        timeoutMs: 5000,
      }),
    /无法启动服务进程/
  );
});

test('launch: WORKSTATION_DATA_DIR 环境变量决定 sessions.json 落盘位置', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-launch-data-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const { child, url } = await spawnServer({
    mode: 'dev',
    projectRoot: PROJECT_ROOT,
    env: { WORKSTATION_DATA_DIR: tmp },
    timeoutMs: 15000,
  });
  t.after(() => killServer(child));

  const parsed = new URL(url);
  const ws = new WebSocket(`ws://127.0.0.1:${parsed.port}/ws?token=${parsed.searchParams.get('token')}`);
  t.after(() => {
    try {
      ws.close();
    } catch {}
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  await new Promise((resolve, reject) => {
    ws.on('message', (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.type === 'created') resolve(m);
      } catch {}
    });
    ws.send(JSON.stringify({ type: 'create', reqId: 1, name: 'l', cwd: tmp }));
    setTimeout(() => reject(new Error('created timeout')), 5000);
  });

  const file = path.join(tmp, 'sessions.json');
  await waitFor(() => fs.existsSync(file), 5000, 'sessions.json written');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].name, 'l');
});
