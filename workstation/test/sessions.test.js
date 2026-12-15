import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../server/sessions.js';

function makeTmpDir(prefix = 'ws-sessions-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('SessionStore: create / list / get / rename / touch / remove + 持久化', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');

  const store = new SessionStore(file);
  assert.deepEqual(store.list(), []);

  const s = store.create({ name: '', cwd: 'D:\\Codes' });
  assert.equal(s.name, 'Codes');
  assert.ok(s.id);
  assert.equal(store.get(s.id).cwd, 'D:\\Codes');
  assert.deepEqual(store.list(), [s]);

  const renamed = store.rename(s.id, ' 主工作区 ');
  assert.equal(renamed.name, '主工作区');
  assert.equal(store.rename(s.id, '   '), null);
  assert.equal(store.rename('no-such-id', 'x'), null);

  const touched = store.touch(s.id);
  assert.ok(touched.lastActiveAt >= s.lastActiveAt);

  // 重新加载：数据还在
  const store2 = new SessionStore(file);
  assert.equal(store2.list().length, 1);
  assert.equal(store2.list()[0].name, '主工作区');

  assert.equal(store2.remove(s.id), true);
  assert.equal(store2.remove(s.id), false);
  const store3 = new SessionStore(file);
  assert.deepEqual(store3.list(), []);

  // 原子写不应留下临时文件
  assert.deepEqual(fs.readdirSync(dir), ['sessions.json']);
});

test('SessionStore: 名称缺省取目录名；根目录不产生空名', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new SessionStore(path.join(dir, 'sessions.json'));

  const a = store.create({ name: '   ', cwd: 'D:\\Codes\\workstation' });
  assert.equal(a.name, 'workstation');

  const b = store.create({ name: undefined, cwd: 'D:\\' });
  assert.equal(b.name, 'D:\\');

  const c = store.create({ name: '自定义', cwd: 'D:\\Codes' });
  assert.equal(c.name, '自定义');
});

test('SessionStore: 损坏的 sessions.json 不阻塞启动并备份', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  fs.writeFileSync(file, '{ this is not json', 'utf8');

  const store = new SessionStore(file);
  assert.deepEqual(store.list(), []);
  const files = fs.readdirSync(dir);
  assert.ok(files.some((f) => f.startsWith('sessions.json.corrupt-')));
});
