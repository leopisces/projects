import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TaskSettings,
  DEFAULT_AUTO_RUN_INTERVAL_MS,
  MAX_MAX_CONCURRENT,
  MIN_AUTO_RUN_INTERVAL_MS,
  normalizeMaxConcurrent,
  normalizeAutoRunIntervalMs,
} from '../server/task-settings.js';
import { DEFAULT_MAX_CONCURRENT } from '../server/task-queue.js';

function tmpFile(t, name = 'task-settings.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-settings-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
    } catch {}
  });
  return { dir, file: path.join(dir, name) };
}

test('normalize：并发上限只接受 1~99 整数；扫描间隔只接受 1 秒 ~ 24 小时', () => {
  assert.equal(normalizeMaxConcurrent(1), 1);
  assert.equal(normalizeMaxConcurrent('12'), 12);
  assert.equal(normalizeMaxConcurrent(9.9), 9);
  assert.equal(normalizeMaxConcurrent(MAX_MAX_CONCURRENT), MAX_MAX_CONCURRENT);
  assert.equal(normalizeMaxConcurrent(0), null);
  assert.equal(normalizeMaxConcurrent(-1), null);
  assert.equal(normalizeMaxConcurrent(100), null);
  assert.equal(normalizeMaxConcurrent('abc'), null);
  assert.equal(normalizeMaxConcurrent(undefined), null);

  assert.equal(normalizeAutoRunIntervalMs(MIN_AUTO_RUN_INTERVAL_MS), MIN_AUTO_RUN_INTERVAL_MS);
  assert.equal(normalizeAutoRunIntervalMs(5 * 60 * 1000), 300000);
  assert.equal(normalizeAutoRunIntervalMs(500), null);
  assert.equal(normalizeAutoRunIntervalMs(25 * 60 * 60 * 1000), null);
  assert.equal(normalizeAutoRunIntervalMs('x'), null);
});

test('TaskSettings：默认并发 9 / 自动执行关 / 扫描间隔 5 分钟；旧版 autoTaskMax 只作为无配置文件时的初始值', (t) => {
  const { file } = tmpFile(t);
  const s = new TaskSettings(file).get();
  assert.equal(s.maxConcurrent, DEFAULT_MAX_CONCURRENT);
  assert.equal(s.maxConcurrent, 9);
  assert.equal(s.autoRun, false);
  assert.equal(s.autoRunIntervalMs, DEFAULT_AUTO_RUN_INTERVAL_MS);
  assert.equal(s.autoRunIntervalMs, 5 * 60 * 1000);

  const withInit = new TaskSettings(path.join(path.dirname(file), 'other.json'), { maxConcurrent: 2 }).get();
  assert.equal(withInit.maxConcurrent, 2);
  // 非法初始值回退默认
  const badInit = new TaskSettings(path.join(path.dirname(file), 'bad.json'), {
    maxConcurrent: 0,
    autoRunIntervalMs: 10,
  }).get();
  assert.equal(badInit.maxConcurrent, 9);
  assert.equal(badInit.autoRunIntervalMs, 300000);
});

test('TaskSettings：update 只接受合法值并落盘；重启后仍保留；已有配置文件优先于初始值', (t) => {
  const { dir, file } = tmpFile(t);
  const s = new TaskSettings(file, { maxConcurrent: 9 });
  let next = s.update({ maxConcurrent: 4 });
  assert.equal(next.maxConcurrent, 4);
  next = s.update({ autoRun: true, autoRunIntervalMs: 60000 });
  assert.equal(next.autoRun, true);
  assert.equal(next.autoRunIntervalMs, 60000);
  // 非法值被忽略，不覆盖合法值
  next = s.update({ maxConcurrent: 0, autoRunIntervalMs: 1 });
  assert.equal(next.maxConcurrent, 4);
  assert.equal(next.autoRunIntervalMs, 60000);
  assert.equal(next.autoRun, true);

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, { maxConcurrent: 4, autoRun: true, autoRunIntervalMs: 60000 });

  // 重新载入（模拟重启）：文件里的值优先于构造时的初始值
  const reloaded = new TaskSettings(file, { maxConcurrent: 9 }).get();
  assert.deepEqual(reloaded, { maxConcurrent: 4, autoRun: true, autoRunIntervalMs: 60000 });

  // 再次改回关闭
  const off = new TaskSettings(file).update({ autoRun: false, maxConcurrent: 2 });
  assert.equal(off.autoRun, false);
  assert.equal(off.maxConcurrent, 2);
  assert.equal(new TaskSettings(file).get().autoRun, false);
});

test('TaskSettings：配置文件损坏时回退默认值，不抛错也不删原文件', (t) => {
  const { dir, file } = tmpFile(t);
  fs.writeFileSync(file, '{ not valid json', 'utf8');
  const s = new TaskSettings(file, { maxConcurrent: 3 });
  assert.equal(s.get().maxConcurrent, 3);
  assert.equal(s.get().autoRun, false);
  assert.equal(s.get().autoRunIntervalMs, 300000);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not valid json');
  // 之后正常 update 会覆盖损坏内容
  fs.writeFileSync(path.join(dir, 'x.txt'), '');
  s.update({ maxConcurrent: 5 });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).maxConcurrent, 5);
});
