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

test('HTTP POST /api/project-file-save：预览里编辑保存（mtime 乐观锁 / 越界 / 二进制 / 过大 / 不存在）', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  const repo = path.join(codesDir, 'repo');
  initRepo(repo);
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(path.join(sub, 'dir1'), { recursive: true });
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ name: 'sub', scripts: { dev: 'node .' } }));
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v1\nline2\n');
  fs.writeFileSync(path.join(sub, 'crlf.txt'), 'x1\r\nx2\r\n');
  fs.writeFileSync(path.join(sub, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0]));
  commitAll(repo);
  const outside = path.join(codesDir, 'outside.txt');
  fs.writeFileSync(outside, 'secret\n');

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
  await new Promise((r) => setTimeout(r, 500));

  const base = `http://127.0.0.1:${srv.port}`;
  const saveUrl = (token = 'tok') => `${base}/api/project-file-save?${new URLSearchParams({ token })}`;
  const post = (body, token = 'tok', method = 'POST') =>
    fetch(saveUrl(token), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    });

  // 鉴权 / 方法
  let res = await post({ id: 'sub', path: 'a.txt', content: 'x' }, 'bad');
  assert.equal(res.status, 401);
  res = await post({ id: 'sub', path: 'a.txt', content: 'x' }, 'tok', 'GET');
  assert.equal(res.status, 405);

  // 读一次拿 mtimeMs（预览接口要给客户端回这个值）
  res = await fetch(`${base}/api/project-file?${new URLSearchParams({ token: 'tok', id: 'sub', path: 'a.txt' })}`);
  assert.equal(res.status, 200);
  const before = await res.json();
  assert.equal(typeof before.mtimeMs, 'number');
  assert.equal(before.text, 'v1\nline2\n');

  // 正常保存 + 重新读
  res = await post({ id: 'sub', path: 'a.txt', content: 'v2\nline2\nline3\n', baseMtimeMs: before.mtimeMs });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.path, 'a.txt');
  assert.equal(body.size, Buffer.byteLength('v2\nline2\nline3\n', 'utf8'));
  assert.equal(typeof body.mtimeMs, 'number');
  assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8'), 'v2\nline2\nline3\n');
  res = await fetch(`${base}/api/project-file?${new URLSearchParams({ token: 'tok', id: 'sub', path: 'a.txt' })}`);
  body = await res.json();
  assert.equal(body.text, 'v2\nline2\nline3\n');
  assert.equal(body.size, body.size);

  // 换行符按原文写回（内容里带 \r\n 就原样落盘，服务端不改写）
  res = await post({ id: 'sub', path: 'crlf.txt', content: 'y1\r\ny2\r\n' });
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(path.join(sub, 'crlf.txt'), 'utf8'), 'y1\r\ny2\r\n');

  // mtime 过期（文件被其它程序改过）→ 409，且不覆盖
  fs.writeFileSync(path.join(sub, 'a.txt'), 'someone-else\n');
  res = await post({ id: 'sub', path: 'a.txt', content: 'mine\n', baseMtimeMs: before.mtimeMs });
  assert.equal(res.status, 409);
  body = await res.json();
  assert.match(body.error, /已被其它程序修改/);
  assert.equal(typeof body.mtimeMs, 'number');
  assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8'), 'someone-else\n');

  // 不带 baseMtimeMs 也能存（不做乐观锁）
  res = await post({ id: 'sub', path: 'a.txt', content: 'forced\n' });
  assert.equal(res.status, 200);

  // 越界 / 不存在 / 目录 / 二进制 / 超限 / 项目不存在 / 缺内容
  res = await post({ id: 'sub', path: '../outside.txt', content: 'hack\n' });
  assert.equal(res.status, 400);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'secret\n');
  res = await post({ id: 'sub', path: 'nope.txt', content: 'x' });
  assert.equal(res.status, 404);
  assert.equal(fs.existsSync(path.join(sub, 'nope.txt')), false, '不支持新建文件');
  res = await post({ id: 'sub', path: 'dir1', content: 'x' });
  assert.equal(res.status, 400);
  res = await post({ id: 'sub', path: 'bin.dat', content: 'x' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /二进制/);
  res = await post({ id: 'nope', path: 'a.txt', content: 'x' });
  assert.equal(res.status, 404);
  res = await post({ id: 'sub', path: 'a.txt' });
  assert.equal(res.status, 400);
  res = await post({ id: 'sub', path: 'a.txt', content: 'x'.repeat(1024 * 1024 + 1) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /内容过大/);
  // 超限拒写后磁盘内容没被改
  assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8'), 'forced\n');
});

test('HTTP POST /api/project-entry-create：新建文件 / 新建文件夹（越界 / 非法名 / 重名 / 忽略目录）', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  const repo = path.join(codesDir, 'repo');
  initRepo(repo);
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(path.join(sub, 'dir1'), { recursive: true });
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ name: 'sub', scripts: { dev: 'node .' } }));
  fs.writeFileSync(path.join(sub, 'a.txt'), 'v1\n');
  commitAll(repo);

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
  await new Promise((r) => setTimeout(r, 500));

  const base = `http://127.0.0.1:${srv.port}`;
  const createUrl = (token = 'tok') => `${base}/api/project-entry-create?${new URLSearchParams({ token })}`;
  const post = (body, token = 'tok', method = 'POST') =>
    fetch(createUrl(token), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    });
  const treeUrl = (params) => `${base}/api/project-tree?${new URLSearchParams({ token: 'tok', ...params })}`;
  const fileUrl = (params) => `${base}/api/project-file?${new URLSearchParams({ token: 'tok', ...params })}`;

  // 鉴权 / 方法
  let res = await post({ id: 'sub', dir: '', name: 'x.txt', type: 'file' }, 'bad');
  assert.equal(res.status, 401);
  res = await post({ id: 'sub', dir: '', name: 'x.txt', type: 'file' }, 'tok', 'GET');
  assert.equal(res.status, 405);
  assert.equal(fs.existsSync(path.join(sub, 'x.txt')), false);

  // 项目不存在
  res = await post({ id: 'nope', dir: '', name: 'x.txt', type: 'file' });
  assert.equal(res.status, 404);

  // 根目录新建文件：空文件落盘、回 201 + 相对路径、能立刻预览
  res = await post({ id: 'sub', dir: '', name: 'new.txt', type: 'file' });
  assert.equal(res.status, 201);
  let body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.type, 'file');
  assert.equal(body.path, 'new.txt');
  assert.equal(fs.readFileSync(path.join(sub, 'new.txt'), 'utf8'), '');
  res = await fetch(treeUrl({ id: 'sub' }));
  body = await res.json();
  assert.ok(body.entries.some((e) => e.name === 'new.txt' && e.type === 'file'));
  res = await fetch(fileUrl({ id: 'sub', path: 'new.txt' }));
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.binary, false);
  assert.equal(body.text, '');

  // 根目录新建文件夹
  res = await post({ id: 'sub', dir: '', name: 'docs2', type: 'dir' });
  assert.equal(res.status, 201);
  body = await res.json();
  assert.equal(body.type, 'dir');
  assert.equal(body.path, 'docs2');
  assert.equal(fs.statSync(path.join(sub, 'docs2')).isDirectory(), true);

  // 在子目录 dir1 里新建文件 / 嵌套新文件夹
  res = await post({ id: 'sub', dir: 'dir1', name: 'added.js', type: 'file' });
  assert.equal(res.status, 201);
  body = await res.json();
  assert.equal(body.path, 'dir1/added.js');
  assert.equal(fs.existsSync(path.join(sub, 'dir1', 'added.js')), true);
  res = await post({ id: 'sub', dir: 'dir1', name: '子目录', type: 'dir' });
  assert.equal(res.status, 201);
  body = await res.json();
  assert.equal(body.path, 'dir1/子目录');
  assert.equal(fs.statSync(path.join(sub, 'dir1', '子目录')).isDirectory(), true);
  res = await fetch(treeUrl({ id: 'sub', path: 'dir1' }));
  body = await res.json();
  assert.ok(body.entries.some((e) => e.name === 'added.js' && e.type === 'file'), '新建的文件在子目录列表里');
  assert.ok(body.entries.some((e) => e.name === '子目录' && e.type === 'dir'));

  // 新建的文件可以正常编辑保存（已存在了）
  res = await post({ id: 'sub', dir: '', name: 'note.md', type: 'file' });
  assert.equal(res.status, 201);
  res = await fetch(`${base}/api/project-file-save?${new URLSearchParams({ token: 'tok' })}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'sub', path: 'note.md', content: '# hi\n' }),
  });
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(path.join(sub, 'note.md'), 'utf8'), '# hi\n');

  // 同名冲突 → 409，不覆盖原内容（文件名与文件夹名都查）
  res = await post({ id: 'sub', dir: '', name: 'a.txt', type: 'file' });
  assert.equal(res.status, 409);
  assert.equal(fs.readFileSync(path.join(sub, 'a.txt'), 'utf8'), 'v1\n');
  res = await post({ id: 'sub', dir: '', name: 'dir1', type: 'dir' });
  assert.equal(res.status, 409);
  res = await post({ id: 'sub', dir: '', name: 'note.md', type: 'dir' });
  assert.equal(res.status, 409);

  // 非法名称
  for (const bad of ['', '   ', 'a/b', 'a\\b', '.', '..', 'x:y', 'a?b', 'tab\tname', 'trail.', 'CON', 'nul.txt']) {
    res = await post({ id: 'sub', dir: '', name: bad, type: 'file' });
    assert.equal(res.status, 400, `非法名称应 400：${JSON.stringify(bad)}`);
  }
  res = await post({ id: 'sub', dir: '', name: '', type: 'dir' });
  assert.equal(res.status, 400);
  // 首尾空白会被裁掉（不是非法名）
  res = await post({ id: 'sub', dir: '', name: '  trims.txt  ', type: 'file' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).path, 'trims.txt');
  assert.equal(fs.existsSync(path.join(sub, 'trims.txt')), true);
  res = await post({ id: 'sub', dir: '', name: 'x'.repeat(256), type: 'file' });
  assert.equal(res.status, 400);

  // 类型非法
  res = await post({ id: 'sub', dir: '', name: 'ok.txt', type: 'symlink' });
  assert.equal(res.status, 400);
  assert.equal(fs.existsSync(path.join(sub, 'ok.txt')), false);

  // 命中 TREE_IGNORE 的目录名拒建（建了也看不见）
  res = await post({ id: 'sub', dir: '', name: 'node_modules', type: 'dir' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /文件树忽略/);
  assert.equal(fs.existsSync(path.join(sub, 'node_modules')), false);

  // 目标目录不存在 / 目标不是目录 / 越界
  res = await post({ id: 'sub', dir: 'nope', name: 'x.txt', type: 'file' });
  assert.equal(res.status, 404);
  res = await post({ id: 'sub', dir: 'a.txt', name: 'x.txt', type: 'file' });
  assert.equal(res.status, 400);
  res = await post({ id: 'sub', dir: '../..', name: 'hack.txt', type: 'file' });
  assert.equal(res.status, 400);
  assert.equal(fs.existsSync(path.join(codesDir, 'hack.txt')), false);
  // 名称里夹路径（想绕过 dir 参数）也拒
  res = await post({ id: 'sub', dir: '', name: '../hack.txt', type: 'file' });
  assert.equal(res.status, 400);
  assert.equal(fs.existsSync(path.join(sub, '..', 'hack.txt')), false);
});
