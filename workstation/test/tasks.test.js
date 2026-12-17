import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from '../server/tasks.js';

function tmpDir(t, prefix = 'ws-tasks-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  });
  return dir;
}

test('TaskStore：创建 / 持久化 / 白名单更新 / 删除', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'tasks.json');
  const store = new TaskStore(file);
  const a = store.create({ text: '  修登录页  ', cwd: dir, project: 'workstation', autoCommit: true });
  assert.equal(a.text, '修登录页');
  assert.equal(a.status, 'queued');
  assert.equal(a.sessionId, null);
  assert.equal(a.project, 'workstation');
  const b = store.create({ text: '加导出', cwd: dir, autoCommit: false });
  assert.equal(b.autoCommit, false);

  const updated = store.update(a.id, {
    status: 'running',
    sessionId: 's1',
    startedAt: '2026-01-01T00:00:00.000Z',
    evidence: ['x.png', 'x.png', '', 'y.md'],
    foo: 'bar',
  });
  assert.equal(updated.status, 'running');
  assert.equal(updated.sessionId, 's1');
  assert.deepEqual(updated.evidence, ['x.png', 'y.md']);
  assert.equal('foo' in updated, false);

  // 落盘内容：running 原样写入（之后重启载入时才归为 interrupted）
  const rawSaved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rawSaved.tasks.find((x) => x.id === a.id).status, 'running');
  assert.equal(rawSaved.tasks.find((x) => x.id === a.id).sessionId, 's1');

  // 重新读取：载入时残留 running → interrupted
  const again = new TaskStore(file);
  assert.equal(again.list().length, 2);
  assert.equal(again.get(a.id).status, 'interrupted');
  assert.match(again.get(a.id).reason, /打开会话可继续/);
  assert.equal(again.get(b.id).status, 'queued');

  assert.equal(again.remove(b.id), true);
  assert.equal(again.remove('missing'), false);
  assert.equal(new TaskStore(file).list().length, 1);
});

test('TaskStore：载入时把上次残留的 running 改为 interrupted（queued 保留）', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      tasks: [
        { id: 't1', text: '跑一半', cwd: dir, status: 'running', createdAt: '2026-01-01T00:00:00.000Z', sessionId: 's1' },
        { id: 't2', text: '排队中', cwd: dir, status: 'queued', createdAt: '2026-01-01T00:00:01.000Z' },
        { id: 't3', text: '已完成', cwd: dir, status: 'done', createdAt: '2026-01-01T00:00:02.000Z' },
      ],
    })
  );
  const store = new TaskStore(file);
  const t1 = store.get('t1');
  assert.equal(t1.status, 'interrupted');
  assert.match(t1.reason, /打开会话可继续/);
  assert.equal(t1.sessionId, 's1');
  assert.equal(store.get('t2').status, 'queued');
  assert.equal(store.get('t3').status, 'done');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.tasks.find((x) => x.id === 't1').status, 'interrupted');
});

test('TaskStore：损坏的 tasks.json 改名留存且不阻塞启动', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(file, '{not json');
  const store = new TaskStore(file);
  assert.deepEqual(store.list(), []);
  const names = fs.readdirSync(dir);
  assert.ok(names.some((n) => n.startsWith('tasks.json.corrupt-')));
});
