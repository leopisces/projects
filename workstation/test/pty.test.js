import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PtySession } from '../server/pty.js';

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
  'PtySession: 起 cmd、回显、cwd、UTF-8、resize、exit',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pty-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    const p = new PtySession({ id: 'test', cwd, cols: 120, rows: 30 });
    t.after(() => p.kill());
    assert.ok(p.pid > 0);
    assert.equal(p.alive, true);

    // 回显 + 命令输出 = 标记出现至少两次
    p.write('echo MARK_7F3A\r');
    await waitFor(
      () => (p.buffer.match(/MARK_7F3A/g) || []).length >= 2,
      15000,
      'echo MARK_7F3A'
    );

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
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    const p = new PtySession({ id: 'kill-test', cwd, cols: 80, rows: 24 });
    assert.ok(isPidAlive(p.pid));
    p.kill();
    assert.equal(p.alive, false);
    await waitFor(() => !isPidAlive(p.pid), 8000, 'pid gone');
  }
);
