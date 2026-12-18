import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore, SESSION_PAGE_SIZE, sortSessions } from '../server/sessions.js';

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


test('SessionStore：历史会话分页 page()（创建时间倒序，历史按需加载）', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const s = store.create({ name: `会话${i}`, cwd: 'D:\Codes' });
    store.data.sessions.find((x) => x.id === s.id).createdAt = `2026-01-0${i + 1}T00:00:00.000Z`;
    ids.push(s.id);
  }
  // 规范顺序：创建时间倒序（最新在前）
  assert.deepEqual(sortSessions(store.list()).map((x) => x.id), [ids[4], ids[3], ids[2], ids[1], ids[0]]);

  const first = store.page({ limit: 2 });
  assert.equal(SESSION_PAGE_SIZE, 30);
  assert.deepEqual(first.sessions.map((x) => x.id), [ids[4], ids[3]]);
  assert.equal(first.total, 5);
  assert.equal(first.offset, 0);

  const second = store.page({ offset: 2, limit: 2 });
  assert.deepEqual(second.sessions.map((x) => x.id), [ids[2], ids[1]]);
  assert.equal(second.total, 5);

  const rest = store.page({ offset: 4, limit: 10 });
  assert.deepEqual(rest.sessions.map((x) => x.id), [ids[0]]);

  const empty = store.page({ offset: 99, limit: 10 });
  assert.equal(empty.sessions.length, 0);
  assert.equal(empty.offset, 5);
});
