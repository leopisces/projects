import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../server/task-queue.js';

function queued(id, cwd) {
  return { id, cwd, status: 'queued' };
}

test('TaskQueue：并发上限 + 同目录串行（大小写/尾斜杠归一）', () => {
  const q = new TaskQueue({ maxConcurrent: 2 });
  const tasks = [
    queued('a', 'C:\\Codes\\a'),
    queued('b', 'C:\\Codes\\A\\'), // 同目录（大小写/尾斜杠归一）
    queued('c', 'C:\\Codes\\c'),
    queued('d', 'C:\\Codes\\d'),
  ];
  const markRunning = (...ids) => {
    for (const id of ids) tasks.find((t) => t.id === id).status = 'running';
  };

  // 第一轮：a、c 占满 2 个槽位；b 与 a 同目录被跳过
  const first = q.pick(tasks);
  assert.deepEqual(first.map((t) => t.id), ['a', 'c']);
  assert.equal(q.activeCount, 2);
  assert.deepEqual(q.pick(tasks), []);
  markRunning('a', 'c');

  // a 结束（释放槽位）→ 空出 1 个槽位，b（目录 \a 已不再占用）开始；d 因槽位满继续等
  q.release('a');
  const second = q.pick(tasks);
  assert.deepEqual(second.map((t) => t.id), ['b']);
  assert.equal(q.activeCount, 2);
  markRunning('b');

  // 追加两个：e 与仍在跑的 b 同目录（被跳过），f 可开始
  tasks.push(queued('e', 'C:\\Codes\\a'));
  tasks.push(queued('f', 'C:\\Codes\\f'));
  q.release('c'); // active = { b }
  const third = q.pick(tasks);
  assert.deepEqual(third.map((t) => t.id), ['d']);
  markRunning('d');

  // b 结束 → active = { d }；e（\a）与 f（\f）只能按顺序进（槽位只空 1 个）
  q.release('b');
  const fourth = q.pick(tasks);
  assert.deepEqual(fourth.map((t) => t.id), ['e']);
  markRunning('e');

  q.release('d');
  const fifth = q.pick(tasks);
  assert.deepEqual(fifth.map((t) => t.id), ['f']);
  markRunning('f');

  q.clear();
  assert.equal(q.activeCount, 0);
});

test('TaskQueue：默认最多 9 条并行；0 / 非法值回退 9；正数才是上限', () => {
  assert.equal(new TaskQueue({}).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 0 }).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 'abc' }).maxConcurrent, 9);
  assert.equal(new TaskQueue({ maxConcurrent: 5 }).maxConcurrent, 5);

  // 默认上限 9：10 个不同目录的 queued 一次只挑 9 个；同目录仍只进一条
  const q = new TaskQueue();
  const tasks = Array.from({ length: 10 }, (_, i) => queued(`t${i}`, `C:\\p${i}`));
  tasks.push(queued('dup', 'C:\\p0'));
  const picked = q.pick(tasks);
  assert.equal(picked.length, 9);
  assert.deepEqual(
    picked.map((t) => t.id),
    tasks.slice(0, 9).map((t) => t.id)
  );
  assert.equal(q.activeCount, 9);
});
