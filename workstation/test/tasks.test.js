import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore, TASK_PAGE_SIZE, sortTasks, taskCounts } from '../server/tasks.js';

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
  // 默认是「派发」：waiting（等并行槽位，自动开始）；queued 只给「入队列」的暂存池用
  assert.equal(a.status, 'waiting');
  assert.equal(a.sessionId, null);
  assert.equal(a.project, 'workstation');
  const b = store.create({ text: '加导出', cwd: dir, autoCommit: false });
  assert.equal(b.autoCommit, false);
  assert.equal(b.status, 'waiting');
  const parked = store.create({ text: '暂存的需求', cwd: dir, status: 'queued' });
  assert.equal(parked.status, 'queued');
  assert.equal(store.create({ text: '垃圾 status', cwd: dir, status: 'whatever' }).status, 'waiting');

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

  // 重新读取：载入时残留 running → interrupted；waiting / queued 原样保留
  const again = new TaskStore(file);
  assert.equal(again.list().length, 4);
  assert.equal(again.get(a.id).status, 'interrupted');
  assert.match(again.get(a.id).reason, /打开会话可继续/);
  assert.equal(again.get(b.id).status, 'waiting');
  assert.equal(again.get(parked.id).status, 'queued');

  assert.equal(again.remove(b.id), true);
  assert.equal(again.remove('missing'), false);
  assert.equal(new TaskStore(file).list().length, 3);
});

test('TaskStore：载入时把上次残留的 running 改为 interrupted（queued 暂存池 / waiting 保留）', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'tasks.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      tasks: [
        { id: 't1', text: '跑一半', cwd: dir, status: 'running', createdAt: '2026-01-01T00:00:00.000Z', sessionId: 's1' },
        { id: 't2', text: '暂存池里', cwd: dir, status: 'queued', createdAt: '2026-01-01T00:00:01.000Z' },
        { id: 't4', text: '等槽位', cwd: dir, status: 'waiting', createdAt: '2026-01-01T00:00:03.000Z' },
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
  assert.equal(store.get('t4').status, 'waiting');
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


test('TaskStore：按需分页 page()（规范顺序：状态优先级 → 创建时间倒序）+ counts() 分档计数', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'tasks.json');
  const store = new TaskStore(file);
  const mk = (text, status, createdAt) => {
    const task = store.create({ text, cwd: dir, status: 'queued' });
    store.update(task.id, { status });
    // create/update 都会写 nowIso()，直接改内存里的 createdAt 保证顺序可预期
    const raw = store.data.tasks.find((x) => x.id === task.id);
    raw.createdAt = createdAt;
    return task.id;
  };
  const doneOld = mk('已完成-旧', 'done', '2026-01-01T00:00:00.000Z');
  const doneNew = mk('已完成-新', 'done', '2026-01-03T00:00:00.000Z');
  const review = mk('待验收', 'review', '2026-01-02T00:00:00.000Z');
  const needHuman = mk('需人工', 'needs_human', '2026-01-04T00:00:00.000Z');
  const running = mk('进行中', 'running', '2026-01-05T00:00:00.000Z');
  const waiting = mk('等槽位', 'waiting', '2026-01-06T00:00:00.000Z');
  const queued = mk('暂存', 'queued', '2026-01-07T00:00:00.000Z');

  // 规范顺序：review → attention → running/waiting → queued → done
  const order = sortTasks(store.list()).map((x) => x.id);
  assert.deepEqual(order, [review, needHuman, running, waiting, queued, doneNew, doneOld]);

  // 分档计数
  assert.deepEqual(taskCounts(store.list()), {
    all: 7,
    active: 2, // running + waiting
    queued: 1,
    review: 1,
    attention: 1,
    done: 2,
  });
  assert.deepEqual(store.counts(), taskCounts(store.list()));

  // 分页：默认页大小 20
  const page0 = store.page();
  assert.equal(TASK_PAGE_SIZE, 20);
  assert.equal(page0.tasks.length, 7);
  assert.equal(page0.offset, 0);
  assert.equal(page0.total, 7);
  assert.deepEqual(page0.tasks.map((x) => x.id), order);
  assert.equal(page0.counts.all, 7);

  // 小页切片：offset/limit 生效，total 始终是总数
  const p1 = store.page({ offset: 2, limit: 3 });
  assert.deepEqual(p1.tasks.map((x) => x.id), [running, waiting, queued]);
  assert.equal(p1.offset, 2);
  assert.equal(p1.limit, 3);
  assert.equal(p1.total, 7);

  // 取到末尾之后 → 空页（offset 夹到 total）
  const tail = store.page({ offset: 5, limit: 10 });
  assert.deepEqual(tail.tasks.map((x) => x.id), [doneNew, doneOld]);
  const past = store.page({ offset: 99, limit: 10 });
  assert.equal(past.tasks.length, 0);
  assert.equal(past.offset, 7);

  // 非法 limit（0 / 负数 / 超界）回退 / 夹紧
  assert.equal(store.page({ limit: 0 }).limit, TASK_PAGE_SIZE);
  assert.equal(store.page({ limit: 9999 }).limit, 200);
});
