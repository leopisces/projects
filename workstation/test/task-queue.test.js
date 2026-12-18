import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../server/task-queue.js';

function queued(id, cwd) {
  // waiting = 已派发、等并行槽位（会被 pick 自动挑走）；queued = 暂存池，不参与自动调度
  return { id, cwd, status: 'waiting' };
}

test('TaskQueue：并发上限 + 同目录也可并行（大小写/尾斜杠相同不再被跳过）', () => {
  const q = new TaskQueue({ maxConcurrent: 2 });
  const tasks = [
    queued('a', 'C:\\Codes\\a'),
    queued('b', 'C:\\Codes\\A\\'), // 同目录（大小写/尾斜杠归一后相同）也允许并行
    queued('c', 'C:\\Codes\\c'),
    queued('d', 'C:\\Codes\\d'),
  ];
  const markRunning = (...ids) => {
    for (const id of ids) tasks.find((t) => t.id === id).status = 'running';
  };

  // 第一轮：a、b 同目录也一起进，占满 2 个槽位
  const first = q.pick(tasks);
  assert.deepEqual(first.map((t) => t.id), ['a', 'b']);
  assert.equal(q.activeCount, 2);
  assert.equal(q.isActive('a'), true);
  assert.deepEqual(q.pick(tasks), []); // 已占位的不重复挑、槽位满后不再挑
  markRunning('a', 'b');

  // a 结束（释放槽位）→ 空出 1 个槽位，c 开始；d 因槽位满继续等
  q.release('a');
  assert.equal(q.isActive('a'), false);
  const second = q.pick(tasks);
  assert.deepEqual(second.map((t) => t.id), ['c']);
  assert.equal(q.activeCount, 2);
  markRunning('c');

  // 追加 e（与 a/b 同目录）→ 仍可进（不再受同目录限制）
  tasks.push(queued('e', 'C:\\Codes\\a'));
  q.release('b'); // active = { c }
  const third = q.pick(tasks);
  assert.deepEqual(third.map((t) => t.id), ['d']);
  markRunning('d');

  q.release('c'); // active = { d }
  const fourth = q.pick(tasks);
  assert.deepEqual(fourth.map((t) => t.id), ['e']);
  markRunning('e');

  // 同目录 e 与已结束的 a 不冲突；全部释放后队列空
  q.release('d');
  q.release('e');
  assert.equal(q.activeCount, 0);
  q.clear();
  assert.equal(q.activeCount, 0);
});

test('TaskQueue：默认最多 9 条并行；0 / 非法值回退 9；正数才是上限', () => {
  assert.equal(new TaskQueue({}).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 0 }).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 'abc' }).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 5 }).maxConcurrent, 5);

  // 默认上限 9：同目录的 dup 与 t0 一起被选中，第 10 条（t9）继续排队
  const q = new TaskQueue();
  const tasks = [queued('t0', 'C:\\p0'), queued('dup', 'C:\\p0')];
  for (let i = 1; i < 10; i += 1) tasks.push(queued(`t${i}`, `C:\\p${i}`));
  const picked = q.pick(tasks);
  assert.equal(picked.length, 9);
  assert.deepEqual(
    picked.map((t) => t.id),
    ['t0', 'dup', 't1', 't2', 't3', 't4', 't5', 't6', 't7']
  );
  assert.equal(q.activeCount, 9);
  // 被挑中的任务由调用方标成 running（同 task-server 的 startTask）
  for (const t of picked) t.status = 'running';
  // t8、t9 仍在排队；释放 1 个槽位后补进 1 条
  q.release('t0');
  assert.equal(q.isActive('t0'), false);
  const next = q.pick(tasks);
  assert.deepEqual(next.map((t) => t.id), ['t8']);
  assert.equal(q.activeCount, 9);
});

test('TaskQueue：只挑 waiting（等槽位），queued（入队列暂存池）永远不自动执行', () => {
  const q = new TaskQueue({ maxConcurrent: 9 });
  const tasks = [
    { id: 'pool1', cwd: 'C:\\p1', status: 'queued' },
    { id: 'pool2', cwd: 'C:\\p2', status: 'queued' },
    { id: 'w1', cwd: 'C:\\p3', status: 'waiting' },
  ];
  // 槽位充足（2/9）：也只能挑出 waiting 的 w1，暂存池里的两条不动
  const picked = q.pick(tasks);
  assert.deepEqual(picked.map((t) => t.id), ['w1']);
  assert.equal(q.activeCount, 1);
  picked[0].status = 'running';
  // 反复 pick 也不会把 queued 拉去执行
  assert.deepEqual(q.pick(tasks), []);
  q.release('w1');
  assert.deepEqual(q.pick(tasks), []);
  assert.equal(tasks.find((t) => t.id === 'pool1').status, 'queued');
});
