import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { parseGitStatus, gitStatusAsync } from '../server/projects.js';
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

/** 连上 /ws 并收集 project_changes 等推送；waitForMsg 从头扫已收到的消息 */
function connectChangesWs(srv, token = 'tok') {
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${token}`);
  const inbox = [];
  const waiters = [];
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
      if (inbox.find(w.pred)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve();
      }
    }
  });
  const waitForMsg = (pred, timeout, label) => {
    if (inbox.find(pred)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), timeout);
      waiters.push(w);
    });
  };
  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const close = () => {
    try {
      ws.close();
    } catch {}
  };
  return { ws, inbox, waitForMsg, ready, close };
}

test('parseGitStatus：解析 M/A/D/R/未跟踪/冲突 与中文路径', () => {
  const out = [
    ' M src/App.vue',
    '?? new file.txt',
    'A  added.js',
    ' D gone.md',
    'R  old.js -> new.js',
    'UU conflict.txt',
    'MM 中文 目录/文件.txt',
    '',
  ].join('\n');
  const files = parseGitStatus(out);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.equal(files.length, 7);
  assert.equal(byPath['src/App.vue'].label, 'modified');
  assert.equal(byPath['new file.txt'].label, 'untracked');
  assert.equal(byPath['new file.txt'].code, '??');
  assert.equal(byPath['added.js'].label, 'added');
  assert.equal(byPath['gone.md'].label, 'deleted');
  assert.equal(byPath['new.js'].label, 'renamed');
  assert.equal(byPath['conflict.txt'].label, 'conflict');
  assert.equal(byPath['中文 目录/文件.txt'].label, 'modified');
  assert.deepEqual(parseGitStatus(''), []);
});

test('gitStatusAsync：真实临时 git 仓库识别改动；非仓库返回 isRepo:false', async (t) => {
  const base = mkTmp('ws-git-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  initRepo(repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  fs.mkdirSync(path.join(repo, '中文 目录'), { recursive: true });
  fs.writeFileSync(path.join(repo, '中文 目录', 'b.txt'), 'x\n');
  fs.writeFileSync(path.join(repo, 'gone.txt'), 'bye\n');
  commitAll(repo);

  // 干净时无改动
  let st = await gitStatusAsync(repo);
  assert.equal(st.isRepo, true);
  assert.deepEqual(st.files, []);

  // 修改 + 新增未跟踪 + 删除 + 暂存新增
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello changed\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n');
  fs.rmSync(path.join(repo, 'gone.txt'));
  fs.writeFileSync(path.join(repo, 'staged.js'), '// staged\n');
  git(repo, ['add', 'staged.js']);

  st = await gitStatusAsync(repo);
  assert.equal(st.isRepo, true);
  const byPath = Object.fromEntries(st.files.map((f) => [f.path, f]));
  assert.equal(byPath['a.txt']?.label, 'modified');
  assert.equal(byPath['new.txt']?.label, 'untracked');
  assert.equal(byPath['gone.txt']?.label, 'deleted');
  assert.equal(byPath['staged.js']?.label, 'added');

  // 非 git 目录
  const plain = path.join(base, 'plain');
  fs.mkdirSync(plain);
  const st2 = await gitStatusAsync(plain);
  assert.equal(st2.isRepo, false);
  assert.deepEqual(st2.files, []);
});

test('gitStatusAsync：剔除「status 报 M 但 git diff HEAD 为空」的假改动（换行符 stat 缓存失配）', async (t) => {
  const base = mkTmp('ws-git-phantom-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  initRepo(repo);
  git(repo, ['config', 'core.autocrlf', 'true']);
  // 全部以工作区现状提交：gen.gradle 是 CRLF（index 里记的 stat 尺寸是 CRLF 的）
  fs.writeFileSync(path.join(repo, 'gen.gradle'), 'a\r\nb\r\nc\r\n');
  fs.writeFileSync(path.join(repo, 'real.txt'), 'v1\n');
  fs.writeFileSync(path.join(repo, 'staged.txt'), 's1\n');
  commitAll(repo);

  // 生成器（capacitor 之类）把 gen.gradle 重写成 LF：git status 说改了，但 git diff HEAD 为空
  fs.writeFileSync(path.join(repo, 'gen.gradle'), 'a\nb\nc\n');
  // 真实改动：一个未暂存、一个已暂存
  fs.writeFileSync(path.join(repo, 'real.txt'), 'v2\n');
  fs.writeFileSync(path.join(repo, 'staged.txt'), 's2\n');
  git(repo, ['add', 'staged.txt']);

  // 前置确认：裸 git status 确实把 gen.gradle 报成 M，而 git diff HEAD 里没有它
  const rawStatus = execFileSync(
    'git',
    ['-C', repo, '-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall', '--', '.'],
    { encoding: 'utf8' }
  );
  assert.match(rawStatus, / M gen\.gradle/);
  const rawDiff = execFileSync('git', ['-C', repo, '-c', 'core.quotepath=false', 'diff', '--name-only', 'HEAD', '--', '.'], {
    encoding: 'utf8',
  });
  assert.doesNotMatch(rawDiff, /gen\.gradle/);

  // gitStatusAsync 把假改动过滤掉，真实改动（未暂存 / 已暂存）都保留
  const st = await gitStatusAsync(repo);
  assert.equal(st.isRepo, true);
  assert.deepEqual(st.files.map((f) => f.path).sort(), ['real.txt', 'staged.txt']);
  const byPath = Object.fromEntries(st.files.map((f) => [f.path, f]));
  assert.equal(byPath['real.txt'].label, 'modified');
  assert.equal(byPath['staged.txt'].label, 'modified');
});

test('gitStatusAsync：嵌套在父仓库里的子项目同样剔除假改动（路径带仓库前缀）', async (t) => {
  const base = mkTmp('ws-git-phantom-sub-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  initRepo(repo);
  git(repo, ['config', 'core.autocrlf', 'true']);
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(repo, 'root.txt'), 'r\n');
  fs.writeFileSync(path.join(sub, 'gen.gradle'), 'x\r\ny\r\n');
  fs.writeFileSync(path.join(sub, 'real.txt'), 'v1\n');
  commitAll(repo);

  fs.writeFileSync(path.join(sub, 'gen.gradle'), 'x\ny\n');
  fs.writeFileSync(path.join(sub, 'real.txt'), 'v2\n');

  const st = await gitStatusAsync(sub);
  assert.equal(st.isRepo, true);
  const paths = st.files.map((f) => f.path);
  // 子项目目录里只有 real.txt 算改动（路径可能是仓库根相对 sub/real.txt 或目录相对 real.txt）
  assert.equal(paths.length, 1);
  assert.match(paths[0], /(^|\/)real\.txt$/);
});

test('WS: project_changes 定时轮询标注改动文件', async (t) => {
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  const dummy = path.join(codesDir, 'dummy');
  initRepo(dummy);
  fs.writeFileSync(path.join(dummy, 'a.txt'), 'v1\n');
  commitAll(dummy);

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

  const client = connectChangesWs(srv);
  t.after(() => client.close());
  const { inbox, waitForMsg } = client;
  await client.ready;

  // 初始：仓库干净
  await waitForMsg(
    (m) => m.type === 'project_changes' && m.changes?.dummy?.isRepo === true && m.changes.dummy.files.length === 0,
    8000,
    'clean changes'
  );

  // 改文件 + 新建未跟踪文件 → 轮询自动推送
  fs.writeFileSync(path.join(dummy, 'a.txt'), 'v2\n');
  fs.writeFileSync(path.join(dummy, 'new file.txt'), 'n\n');
  await waitForMsg(
    (m) => {
      if (m.type !== 'project_changes') return false;
      const files = m.changes?.dummy?.files || [];
      return (
        files.some((f) => f.path === 'a.txt' && f.label === 'modified') &&
        files.some((f) => f.path === 'new file.txt' && f.label === 'untracked')
      );
    },
    8000,
    'changed files pushed'
  );
  assert.ok(inbox.length > 0);
});

test('WS: fs.watch 实时推送单个项目的改动（兜底轮询几乎不跑；不丢其它项目）', async (t) => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    t.skip('recursive fs.watch 仅 win32 / darwin 支持');
    return;
  }
  const distDir = mkTmp('ws-dist-');
  const dataDir = mkTmp('ws-data-');
  const codesDir = mkTmp('ws-codes-');
  const dummy = path.join(codesDir, 'dummy');
  const other = path.join(codesDir, 'other');
  initRepo(dummy);
  fs.writeFileSync(path.join(dummy, 'a.txt'), 'v1\n');
  commitAll(dummy);
  initRepo(other);
  fs.writeFileSync(path.join(other, 'b.txt'), 'v1\n');
  commitAll(other);
  fs.writeFileSync(path.join(other, 'already-dirty.txt'), 'x\n');

  const srv = await startServer({
    port: 0,
    dataDir,
    distDir,
    token: 'tok',
    codesDir,
    projectRoots: [codesDir],
    projectsConfig: {
      extra: [
        { dir: 'dummy', command: 'node x.js' },
        { dir: 'other', command: 'node y.js' },
      ],
    },
    changesPollMs: 600000, // 兜底轮询基本不参与，只能靠 fs.watch
    changesWatchDebounceMs: 100,
  });
  t.after(async () => {
    await srv.close();
    for (const d of [distDir, dataDir, codesDir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
      } catch {}
    }
  });

  const client = connectChangesWs(srv);
  t.after(() => client.close());
  await client.ready;

  // 初始：dummy 干净、other 有 1 个未跟踪文件
  await client.waitForMsg(
    (m) =>
      m.type === 'project_changes' &&
      m.changes?.dummy?.isRepo === true &&
      m.changes.dummy.files.length === 0 &&
      (m.changes?.other?.files || []).some((f) => f.path === 'already-dirty.txt'),
    8000,
    'initial changes'
  );

  // 给 dummy 新建文件 → 不靠轮询，fs.watch 在秒级内推送；同一条消息里 other 的改动不能丢
  const t0 = Date.now();
  fs.writeFileSync(path.join(dummy, 'live.txt'), 'live\n');
  await client.waitForMsg(
    (m) => {
      if (m.type !== 'project_changes') return false;
      const files = m.changes?.dummy?.files || [];
      return (
        files.some((f) => f.path === 'live.txt' && f.label === 'untracked') &&
        (m.changes?.other?.files || []).some((f) => f.path === 'already-dirty.txt')
      );
    },
    4000,
    'watch pushed dummy change'
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 3000, `fs.watch 推送太慢：${elapsed}ms`);
});
