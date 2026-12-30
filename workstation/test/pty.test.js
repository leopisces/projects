import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PtySession, defaultShell, piCommandLine } from '../server/pty.js';

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let v = false;
      try {
        v = predicate();
      } catch {}
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`timeout waiting for ${label}`));
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test(
  'defaultShell：pi 续聊用 pi --session <id>',
  { skip: process.platform !== 'win32' },
  () => {
    const plain = defaultShell('pi', 'pi');
    assert.match(plain.args.join(' '), /chcp 65001>nul & pi --use-theme dark$/);
    const resumed = defaultShell('pi', 'pi', '11111111-2222-4333-8444-555555555555');
    assert.match(
      resumed.args.join(' '),
      /pi --session 11111111-2222-4333-8444-555555555555 --use-theme dark/
    );
    const fake = defaultShell('pi', 'echo FAKE', 'abc');
    assert.match(fake.args.join(' '), /echo FAKE --session abc --use-theme dark/);
    const cmdShell = defaultShell(undefined, 'pi', 'ignored');
    assert.match(cmdShell.args.join(' '), /chcp 65001>nul$/);
  }
);

test(
  'piCommandLine / defaultShell：追加参数（-a / -e / @prompt）与含空格路径引号',
  { skip: process.platform !== 'win32' },
  () => {
    const ext = 'C:\\Program Files\\Workstation\\pi-ext\\workstation-auto-task.js';
    const prompt = 'C:\\Users\\Some User\\AppData\\Roaming\\Workstation\\data\\auto-tasks\\t1.md';
    const line = piCommandLine('pi', null, ['-a', '-e', ext, `@${prompt}`]);
    assert.match(line, /^pi -a -e "C:\\Program Files\\Workstation\\pi-ext\\workstation-auto-task\.js"/);
    assert.match(line, /"@C:\\Users\\Some User\\AppData\\Roaming\\Workstation\\data\\auto-tasks\\t1\.md" --use-theme dark$/);

    const shell = defaultShell('pi', 'pi', null, ['-a', '-e', 'D:\\ws\\ext.js', '@D:\\ws\\p.md']);
    assert.match(shell.args.join(' '), /chcp 65001>nul & pi -a -e D:\\ws\\ext\.js @D:\\ws\\p\.md --use-theme dark$/);

    // 缺省 extraArgs 时输出与原来一致（现有测试与 launch_pi 依赖）
    assert.equal(piCommandLine('pi', null), 'pi --use-theme dark');
  }
);

test(
  'piCommandLine / defaultShell：fork 新会话用 --fork <原会话> --session-id <新 id>（不带 --session）',
  { skip: process.platform !== 'win32' },
  () => {
    const src = 'C:\\Users\\Some User\\.pi\\agent\\sessions\\--D--Codes--\\2026-12-30T03-21-14-733Z_11111111-2222-4444-8888-555555555555.jsonl';
    const newId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const line = piCommandLine('pi', 'should-not-be-used', ['-a', '-e', 'D:\\ws\\ext.js'], { fork: src, sessionId: newId });
    assert.ok(line.startsWith('pi --fork "C:\\Users\\Some User\\.pi\\agent'), line);
    assert.ok(line.endsWith(`" --session-id ${newId} -a -e D:\\ws\\ext.js --use-theme dark`), line);
    assert.equal(/--session /.test(line), false, 'fork 不能再带 --session');

    // 不带 sessionId 时只给 --fork；没传 opts 时维持原来的 --session
    const lineNoId = piCommandLine('pi', null, [], { fork: 'C:\\ws\\src.jsonl' });
    assert.equal(lineNoId, 'pi --fork C:\\ws\\src.jsonl --use-theme dark');
    const shell = defaultShell('pi', 'pi', null, ['-a'], { fork: 'C:\\ws\\src.jsonl', sessionId: newId });
    assert.ok(
      shell.args.join(' ').endsWith(`--fork C:\\ws\\src.jsonl --session-id ${newId} -a --use-theme dark`),
      shell.args.join(' ')
    );
  }
);

test(
  'PtySession：env 追加变量能被 cmd 继承',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pty-env-'));
    t.after(() => {
      try {
        fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {}
    });
    const p = new PtySession({ id: 'env-test', cwd, cols: 100, rows: 30, env: { WS_TEST_ENV: 'TASK_ENV_OK' } });
    t.after(() => p.kill());
    await waitFor(() => p.buffer.length > 0, 10000, 'cmd ready');
    let seen = false;
    for (let i = 0; i < 5 && !seen; i++) {
      p.write('echo %WS_TEST_ENV%\r');
      try {
        await waitFor(() => p.buffer.includes('TASK_ENV_OK'), 3000, 'env echoed');
        seen = true;
      } catch {}
    }
    assert.equal(seen, true);
  }
);

test(
  'PtySession: 起 cmd、回显、cwd、UTF-8、resize、exit',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pty-'));
    t.after(() => {
      try {
        fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {}
    });

    const p = new PtySession({ id: 'test', cwd, cols: 120, rows: 30 });
    t.after(() => p.kill());
    assert.ok(p.pid > 0);
    assert.equal(p.alive, true);

    // 等 cmd 真起来（有输出）再发键；并发跑测试时 spawn 慢，首条输入可能丢，重试几次
    await waitFor(() => p.buffer.length > 0, 10000, 'cmd ready');
    let echoed = false;
    let lastErr = null;
    for (let i = 0; i < 5 && !echoed; i++) {
      p.write('echo MARK_7F3A\r');
      try {
        await waitFor(() => (p.buffer.match(/MARK_7F3A/g) || []).length >= 2, 3000, 'echo MARK_7F3A');
        echoed = true;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!echoed) throw lastErr || new Error('echo MARK_7F3A failed');

    // 起始目录 = 会话目录
    p.write('cd\r');
    await waitFor(
      () => p.buffer.toLowerCase().includes(cwd.toLowerCase()),
      10000,
      'cwd output'
    );

    // chcp 65001 生效，中文不乱码
    p.write('echo 你好世界PTY\r');
    await waitFor(() => p.buffer.includes('你好世界PTY'), 10000, 'utf8 output');

    // resize 不抛错并记住尺寸
    p.resize(100, 40);
    assert.equal(p.cols, 100);
    assert.equal(p.rows, 40);
    p.resize(1, 0); // 过小忽略
    assert.equal(p.cols, 100);

    // 正常退出
    const exited = new Promise((resolve) => p.onExit((code) => resolve(code)));
    p.write('exit\r');
    const code = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => reject(new Error('exit timeout')), 10000)),
    ]);
    assert.equal(code, 0);
    assert.equal(p.alive, false);
  }
);

test(
  'PtySession: kill() 结束进程（含进程树）',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pty-'));
    t.after(() => {
      try {
        fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {}
    });

    const p = new PtySession({ id: 'kill-test', cwd, cols: 80, rows: 24 });
    assert.ok(isPidAlive(p.pid));
    p.kill();
    assert.equal(p.alive, false);
    await waitFor(() => !isPidAlive(p.pid), 8000, 'pid gone');
  }
);
