import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitDiffAsync } from '../server/projects.js';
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

test('gitDiffAsync：未暂存/已暂存的改动都包含在相对 HEAD 的 diff 里；未跟踪无 diff', async (t) => {
  const base = mkTmp('ws-diff-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  initRepo(repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'line1\nline2\n');
  commitAll(repo);

  // 未暂存修改
  fs.writeFileSync(path.join(repo, 'a.txt'), 'line1\nchanged\n');
  let r = await gitDiffAsync(repo, 'a.txt');
  assert.equal(r.ok, true);
  assert.match(r.text, /-line2/);
  assert.match(r.text, /\+changed/);

  // 暂存后再改一次：相对 HEAD 的 diff 包含已暂存+未暂存的最终结果（-line2 / +final）
  git(repo, ['add', 'a.txt']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'line1\nfinal\n');
  r = await gitDiffAsync(repo, 'a.txt');
  assert.equal(r.ok, true);
  assert.match(r.text, /-line2/);
  assert.match(r.text, /\+final/);

  // 未跟踪文件：git diff 为空
  fs.writeFileSync(path.join(repo, 'new.txt'), 'n\n');
  r = await gitDiffAsync(repo, 'new.txt');
  assert.equal((r.text || '').trim(), '');
});

test('HTTP /api/project-diff：鉴权、越权路径、修改/未跟踪/二进制 diff', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  const dummy = path.join(codesDir, 'dummy');
  initRepo(dummy);
  fs.writeFileSync(path.join(dummy, 'a.txt'), 'v1\n');
  fs.writeFileSync(path.join(dummy, 'clean.txt'), 'same\n');
  commitAll(dummy);
  // 改动：a.txt 修改 + 未跟踪文本 + 未跟踪二进制
  fs.writeFileSync(path.join(dummy, 'a.txt'), 'v2\n');
  fs.writeFileSync(path.join(dummy, 'new file.txt'), 'lineA\nlineB\n');
  fs.writeFileSync(path.join(dummy, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    codesDir,
    projectRoots: [codesDir],
    projectsConfig: { extra: [{ dir: 'dummy', command: 'node x.js' }] },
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
  // 等启动时的 changes 首扫把未跟踪标记写进 projectChanges
  await new Promise((r) => setTimeout(r, 500));

  const base = `http://127.0.0.1:${srv.port}/api/project-diff`;
  const q = (params) => `${base}?${new URLSearchParams(params).toString()}`;

  // 无 token / 错 token → 401
  let res = await fetch(q({ id: 'dummy', path: 'a.txt' }));
  assert.equal(res.status, 401);
  res = await fetch(q({ id: 'dummy', path: 'a.txt', token: 'wrong' }));
  assert.equal(res.status, 401);

  // 项目不存在 → 404
  res = await fetch(q({ id: 'nope', path: 'a.txt', token: 'tok' }));
  assert.equal(res.status, 404);

  // 目录穿越 → 400
  res = await fetch(q({ id: 'dummy', path: '../secret.txt', token: 'tok' }));
  assert.equal(res.status, 400);

  // 已跟踪修改文件
  res = await fetch(q({ id: 'dummy', path: 'a.txt', token: 'tok' }));
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.untracked, false);
  assert.match(body.diff, /-v1/);
  assert.match(body.diff, /\+v2/);
  assert.equal(body.additions, 1);
  assert.equal(body.deletions, 1);

  // 未跟踪文本文件 → 全部当新增行
  res = await fetch(q({ id: 'dummy', path: 'new file.txt', token: 'tok' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.untracked, true);
  assert.equal(body.binary, false);
  assert.equal(body.additions, 2);
  assert.match(body.diff, /\+lineA/);
  assert.match(body.diff, /\+lineB/);

  // 未跟踪二进制文件 → 标记 binary，不给 diff
  res = await fetch(q({ id: 'dummy', path: 'bin.dat', token: 'tok' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.binary, true);
  assert.equal(body.diff, '');

  // 与 HEAD 无差异的文件（就像换行符假改动 / 刚被撤销）→ diff 为空，带明确 note
  res = await fetch(q({ id: 'dummy', path: 'clean.txt', token: 'tok' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.diff, '');
  assert.equal(body.additions, 0);
  assert.match(String(body.note || ''), /没有文本差异/);
});


test('HTTP /api/project-diff：嵌套在父仓库里的子项目（路径带仓库前缀）', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  // 模拟 D:\Codes\projects\workstation：repo 是 git 仓库根，项目目录是 repo/sub（自身没有 .git）
  const repo = path.join(codesDir, 'repo');
  initRepo(repo);
  fs.writeFileSync(path.join(repo, 'root.txt'), 'r\n');
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ name: 'sub', scripts: { dev: 'node .' } }));
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v1\n');
  commitAll(repo);
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v2\n');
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

  const q = (params) =>
    `http://127.0.0.1:${srv.port}/api/project-diff?${new URLSearchParams({ token: 'tok', ...params })}`;

  // 项目 id = 'sub'；改动文件路径是 git 仓库根相对的 'sub/a.txt'（带子目录前缀）
  let res = await fetch(q({ id: 'sub', path: 'sub/a.txt' }));
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.match(body.diff, /-v1/);
  assert.match(body.diff, /\+v2/);
  assert.equal(body.projectPath, 'a.txt');

  // 未跟踪文件同样按前缀换算后能读到
  res = await fetch(q({ id: 'sub', path: 'sub/new.txt' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.untracked, true);
  assert.match(body.diff, /\+n/);
});
