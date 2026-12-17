import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import {
  archiveTaskSession,
  buildTaskSummaryMd,
  defaultTaskArchiveScript,
  resolveTaskPiSessionFile,
} from '../server/task-archive.js';
import { encodeCwdDirName } from '../server/pi-sessions.js';

const ARCHIVE_SCRIPT = defaultTaskArchiveScript();
const HAS_ARCHIVE_SCRIPT = fs.existsSync(ARCHIVE_SCRIPT);
const HAS_PYTHON = spawnSync('python', ['--version'], { windowsHide: true }).status === 0;
const CAN_RUN_SCRIPT = HAS_ARCHIVE_SCRIPT && HAS_PYTHON;

function safeRm(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  } catch {}
}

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

function writeEvidence(dataDir, taskId, name, content) {
  const dir = path.join(dataDir, 'auto-tasks', taskId, 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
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
      setTimeout(tick, 40);
    };
    tick();
  });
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

test('buildTaskSummaryMd：包含需求 / 摘要 / 提交 / 验收证据路径', () => {
  const md = buildTaskSummaryMd({
    task: {
      id: 't1',
      text: '给 Workstation 加自动归档',
      status: 'done',
      summary: '已提交 abc1234 并推送 origin/main',
      evidence: ['tests.md', 'shot.png'],
      git: { isRepo: true, sha: 'abc1234', subject: 'feat: archive' },
    },
    session: { cwd: 'D:\\Codes\\x' },
    archive: { date: '2026-12-17', time: '10:00:00', id: 'uuid-1' },
    evidenceDir: 'D:\\data\\auto-tasks\\t1\\evidence',
    title: '自动归档',
  });
  assert.match(md, /^# 会话总结：自动归档/);
  assert.match(md, /给 Workstation 加自动归档/);
  assert.match(md, /已提交 abc1234 并推送 origin\/main/);
  assert.match(md, /abc1234 feat: archive/);
  assert.match(md, /D:\\data\\auto-tasks\\t1\\evidence\\tests\.md/);
  assert.match(md, /任务编号：t1/);
});

test('resolveTaskPiSessionFile：优先 piSessionId，缺失时按 cwd + 创建时间兜底', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-home-'));
  try {
    const cwd = path.join(homeDir, 'repo');
    fs.mkdirSync(cwd);
    const id = '11111111-2222-3333-4444-555555555555';
    const at = new Date('2026-12-17T03:04:05.000Z');
    const file = writePiSessionFixture(homeDir, cwd, { id, at });
    assert.equal(resolveTaskPiSessionFile({ session: { cwd, piSessionId: id }, homeDir }), file);
    assert.equal(
      resolveTaskPiSessionFile({
        session: { cwd, createdAt: '2026-12-17T03:04:04.000Z' },
        homeDir,
      }),
      file
    );
    assert.equal(resolveTaskPiSessionFile({ session: { cwd, createdAt: '2026-12-18T00:00:00.000Z' }, homeDir }), null);
  } finally {
    safeRm(homeDir);
  }
});

test('archiveTaskSession：缺脚本 / 缺会话文件时返回 ok:false 不抛错', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-home2-'));
  try {
    const r1 = await archiveTaskSession({
      task: { id: 't1', text: 'x', cwd: homeDir },
      session: { cwd: homeDir },
      homeDir,
      scriptPath: path.join(homeDir, 'nope.py'),
    });
    assert.equal(r1.ok, false);
    assert.match(r1.error, /找不到 session-archive 归档脚本/);
    const r2 = await archiveTaskSession({
      task: { id: 't1', text: 'x', cwd: homeDir },
      session: { cwd: homeDir, createdAt: new Date().toISOString() },
      homeDir,
      scriptPath: ARCHIVE_SCRIPT,
    });
    assert.equal(r2.ok, false);
    assert.match(r2.error, /未找到任务的 pi 会话文件/);
  } finally {
    safeRm(homeDir);
  }
});

test(
  'archiveTaskSession：真实脚本归档到临时 dest，生成会话目录并写 summary.md（不覆盖已存在）',
  { skip: !CAN_RUN_SCRIPT ? '本机缺少 session-archive 脚本或 python' : false },
  async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-home3-'));
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-dest-'));
    const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-ev-'));
    try {
      const cwd = path.join(homeDir, 'repo');
      fs.mkdirSync(cwd);
      const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      writePiSessionFixture(homeDir, cwd, {
        id,
        at: new Date(),
        userText: '给 Workstation 加自动归档',
        replyText: '已完成并提交 abc1234',
      });
      fs.writeFileSync(path.join(evidenceDir, 'tests.md'), 'ok');
      const task = {
        id: 'task-1',
        text: '给 Workstation 加自动归档',
        cwd,
        status: 'done',
        summary: '已提交 abc1234 并推送 origin/main',
        evidence: ['tests.md'],
        git: { isRepo: true, sha: 'abc1234', subject: 'feat(workstation): auto archive' },
      };
      const session = { cwd, piSessionId: id };
      const r = await archiveTaskSession({
        task,
        session,
        homeDir,
        title: '任务自动归档',
        evidenceDir,
        scriptPath: ARCHIVE_SCRIPT,
        dest,
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.summaryWritten, true);
      assert.ok(r.dir && fs.existsSync(r.dir));
      assert.ok(r.dir.includes('_任务自动归档'));
      for (const name of ['original.jsonl', 'transcript.md', 'summary.auto.md', 'meta.json', 'summary.md']) {
        assert.ok(fs.existsSync(path.join(r.dir, name)), `missing ${name}`);
      }
      assert.ok(fs.existsSync(path.join(dest, 'INDEX.md')));
      const meta = JSON.parse(fs.readFileSync(path.join(r.dir, 'meta.json'), 'utf8'));
      assert.equal(meta.id, id);
      const summary = fs.readFileSync(path.join(r.dir, 'summary.md'), 'utf8');
      assert.match(summary, /给 Workstation 加自动归档/);
      assert.match(summary, /已提交 abc1234 并推送 origin\/main/);
      assert.ok(summary.includes(path.join(evidenceDir, 'tests.md')));

      // 重复归档同一会话：原地刷新、不覆盖已有 summary.md
      fs.appendFileSync(path.join(r.dir, 'summary.md'), '\n<!-- sentinel -->\n');
      const r2 = await archiveTaskSession({
        task,
        session,
        homeDir,
        title: '任务自动归档',
        evidenceDir,
        scriptPath: ARCHIVE_SCRIPT,
        dest,
      });
      assert.equal(r2.ok, true, r2.error);
      assert.equal(r2.summaryWritten, false);
      assert.equal(r2.dir, r.dir);
      assert.match(fs.readFileSync(path.join(r.dir, 'summary.md'), 'utf8'), /sentinel/);
    } finally {
      safeRm(homeDir);
      safeRm(dest);
      safeRm(evidenceDir);
    }
  }
);

test(
  '服务端：任务提交推送报 done / 只读任务确认验收 → 自动归档并记录 task.archive',
  { skip: !CAN_RUN_SCRIPT ? '本机缺少 session-archive 脚本或 python' : false },
  async (t) => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-dist-'));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-data-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-cwd-'));
    const roCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-ro-'));
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-srv-home-'));
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-arch-srv-dest-'));
    initGitRepo(cwd);
    initGitRepo(roCwd);
    const srv = await startServer({
      port: 0,
      dataDir,
      distDir,
      token: 'tok',
      homeDir,
      piLaunchCommand: 'echo FAKE_PI',
      titlePollMs: 600,
      autoTaskMax: 2,
      sessionArchiveDest: dest,
      sessionArchiveScript: ARCHIVE_SCRIPT,
    });
    t.after(async () => {
      await srv.close();
      for (const d of [distDir, dataDir, cwd, roCwd, homeDir, dest]) safeRm(d);
    });
    const client = makeClient(`ws://127.0.0.1:${srv.port}/ws?token=tok`);
    t.after(() => client.close());
    await client.waitOpen();
    await client.waitFor((m) => m.type === 'tasks', 5000, 'initial tasks');
    const eventUrl = `http://127.0.0.1:${srv.port}/api/task-event?token=tok`;

    // 1) 需要提交推送的任务：review → 确认 → committing → report done → 自动归档
    client.send({ type: 'task_submit', reqId: 1, items: [{ text: '给 Workstation 加自动归档', cwd }] });
    const sub1 = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 1, 5000, 'submitted 1');
    const t1 = sub1.tasks[0];
    const run1 = await client.waitFor(
      (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'running',
      10000,
      'task1 running'
    );
    const s1 = srv.store.get(run1.task.sessionId);
    const piId1 = '12345678-1234-1234-1234-123456789abc';
    writePiSessionFixture(homeDir, cwd, { id: piId1, at: new Date(), userText: '给 Workstation 加自动归档' });
    srv.store.update(s1.id, { piSessionId: piId1 });
    fs.writeFileSync(path.join(cwd, 'app.txt'), 'v1\nv2\n');
    writeEvidence(dataDir, t1.id, 'tests.md', 'npm test pass');
    await postJson(eventUrl, {
      taskId: t1.id,
      event: 'report',
      status: 'review',
      summary: '已完成，测试通过',
      evidence: ['tests.md'],
    });
    await client.waitFor((m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'review', 5000, 'review1');
    client.send({ type: 'task_confirm', id: t1.id });
    await client.waitFor(
      (m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'committing',
      5000,
      'committing1'
    );
    await postJson(eventUrl, {
      taskId: t1.id,
      event: 'report',
      status: 'done',
      summary: '已提交 abc1234 并推送 origin/main',
      evidence: ['tests.md'],
    });
    await client.waitFor((m) => m.type === 'task' && m.task.id === t1.id && m.task.status === 'done', 5000, 'done1');
    await waitUntil(() => ['done', 'failed'].includes(srv.tasks.get(t1.id).archive?.status), 15000, 'archive1 settled');
    const a1 = srv.tasks.get(t1.id).archive;
    assert.equal(a1.status, 'done', a1.error);
    assert.ok(a1.dir && fs.existsSync(path.join(a1.dir, 'original.jsonl')));
    assert.match(fs.readFileSync(path.join(a1.dir, 'summary.md'), 'utf8'), /已提交 abc1234 并推送 origin\/main/);
    const doneMsg = await client.waitFor(
      (m) => m.type === 'task' && m.task.id === t1.id && m.task.archive?.status === 'done',
      5000,
      'broadcast archive done'
    );
    assert.equal(doneMsg.task.status, 'done');
    // 落盘持久化
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks.json'), 'utf8'));
    assert.equal(saved.tasks.find((x) => x.id === t1.id).archive.status, 'done');

    // 2) 只读任务（工作区干净）：点确认直接 done → 同样自动归档
    client.send({ type: 'task_submit', reqId: 2, items: [{ text: '只读盘点一下', cwd: roCwd }] });
    const sub2 = await client.waitFor((m) => m.type === 'task_submitted' && m.reqId === 2, 5000, 'submitted 2');
    const t2 = sub2.tasks[0];
    const run2 = await client.waitFor(
      (m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'running',
      10000,
      'task2 running'
    );
    const s2 = srv.store.get(run2.task.sessionId);
    const piId2 = '22345678-1234-1234-1234-123456789abc';
    writePiSessionFixture(homeDir, roCwd, { id: piId2, at: new Date(), userText: '只读盘点一下' });
    srv.store.update(s2.id, { piSessionId: piId2 });
    writeEvidence(dataDir, t2.id, 'tests.md', '只读，无改动');
    await postJson(eventUrl, {
      taskId: t2.id,
      event: 'report',
      status: 'review',
      summary: '只读盘点完成：无改动、无需提交推送',
      evidence: ['tests.md'],
    });
    await client.waitFor((m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'review', 5000, 'review2');
    client.send({ type: 'task_confirm', id: t2.id });
    await client.waitFor((m) => m.type === 'task' && m.task.id === t2.id && m.task.status === 'done', 5000, 'done2');
    await waitUntil(() => ['done', 'failed'].includes(srv.tasks.get(t2.id).archive?.status), 15000, 'archive2 settled');
    assert.equal(srv.tasks.get(t2.id).archive.status, 'done', srv.tasks.get(t2.id).archive.error);
    assert.ok(fs.existsSync(path.join(srv.tasks.get(t2.id).archive.dir, 'summary.md')));
  }
);
