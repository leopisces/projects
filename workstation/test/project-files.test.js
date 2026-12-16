import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer } from '../server/index.js';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
}

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 't@t.local']);
  git(dir, ['config', 'user.name', 'tester']);
  git(dir, ['config', 'core.autocrlf', 'false']);
}

function commitAll(dir, msg = 'init') {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', msg]);
}

test('HTTP /api/project-tree + /api/project-file：文件树、改动标记、预览、越界与忽略目录', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  // 嵌套场景：repo 是 git 仓库根，项目目录是 repo/sub（git 路径带 sub/ 前缀）
  const repo = path.join(codesDir, 'repo');
  initRepo(repo);
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(path.join(sub, 'dir1'), { recursive: true });
  fs.mkdirSync(path.join(sub, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ name: 'sub', scripts: { dev: 'node .' } }));
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v1\nline2\n');
  fs.writeFileSync(path.join(sub, 'dir1', 'b.txt'), 'b1\n');
  fs.writeFileSync(path.join(sub, 'node_modules', 'x', 'i.js'), 'x\n');
  fs.writeFileSync(path.join(sub, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0]));
  commitAll(repo);
  // 改动：a.txt 修改、b.txt 修改、new.txt 未跟踪
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v2\nline2\n');
  fs.writeFileSync(path.join(sub, 'dir1', 'b.txt'), 'b2\n');
  fs.writeFileSync(path.join(sub, 'new.txt'), 'n\n');

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    codesDir: repo,
    projectRoots: [repo],
    projectsConfig: { exclude: [], overrides: {}, extra: [] },
    changesPollMs: 150,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, codesDir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
      } catch {}
    }
  });
  await new Promise((r) => setTimeout(r, 600));

  const base = `http://127.0.0.1:${srv.port}`;
  const treeUrl = (params) => `${base}/api/project-tree?${new URLSearchParams({ token: 'tok', ...params })}`;
  const fileUrl = (params) => `${base}/api/project-file?${new URLSearchParams({ token: 'tok', ...params })}`;

  // 鉴权
  let res = await fetch(`${base}/api/project-tree?id=sub`);
  assert.equal(res.status, 401);
  res = await fetch(`${base}/api/project-file?id=sub&path=a.txt`);
  assert.equal(res.status, 401);

  // 项目不存在
  res = await fetch(treeUrl({ id: 'nope' }));
  assert.equal(res.status, 404);
  res = await fetch(fileUrl({ id: 'nope', path: 'a.txt' }));
  assert.equal(res.status, 404);

  // 根目录列表：目录在前排序；忽略 node_modules；带改动标记（嵌套仓库前缀已换算）
  res = await fetch(treeUrl({ id: 'sub' }));
  assert.equal(res.status, 200);
  let body = await res.json();
  const names = body.entries.map((e) => e.name);
  assert.ok(!names.includes('node_modules'), 'node_modules 应被忽略');
  assert.equal(body.entries[0].type, 'dir');
  assert.equal(names[0], 'dir1');
  const byName = Object.fromEntries(body.entries.map((e) => [e.name, e]));
  assert.equal(byName['dir1'].changed, true);
  assert.equal(byName['a.txt'].code, 'M');
  assert.equal(byName['a.txt'].label, 'modified');
  assert.equal(byName['new.txt'].code, '??');
  assert.equal(byName['new.txt'].label, 'untracked');
  assert.equal(byName['bin.dat'].code, undefined);
  // 目录在前、文件在后
  const firstFileIdx = body.entries.findIndex((e) => e.type === 'file');
  assert.ok(firstFileIdx > 0);
  assert.ok(body.entries.slice(0, firstFileIdx).every((e) => e.type === 'dir'));
  assert.ok(body.entries.slice(firstFileIdx).every((e) => e.type === 'file'));

  // 子目录列表
  res = await fetch(treeUrl({ id: 'sub', path: 'dir1' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.deepEqual(
    body.entries.map((e) => [e.path, e.code]),
    [['dir1/b.txt', 'M']]
  );

  // 越界路径
  res = await fetch(treeUrl({ id: 'sub', path: '../..' }));
  assert.equal(res.status, 400);
  res = await fetch(fileUrl({ id: 'sub', path: '../outside.txt' }));
  assert.equal(res.status, 400);

  // 文件预览
  res = await fetch(fileUrl({ id: 'sub', path: 'a.txt' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.binary, false);
  assert.equal(body.text, 'v2\nline2\n');
  assert.equal(body.truncated, false);

  // 二进制
  res = await fetch(fileUrl({ id: 'sub', path: 'bin.dat' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.binary, true);
  assert.equal(body.text, '');

  // 目录 → 400；不存在 → 404
  res = await fetch(fileUrl({ id: 'sub', path: 'dir1' }));
  assert.equal(res.status, 400);
  res = await fetch(fileUrl({ id: 'sub', path: 'nope.txt' }));
  assert.equal(res.status, 404);
});
