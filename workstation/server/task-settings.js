import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MAX_CONCURRENT } from './task-queue.js';

/** 暂存队列自动执行：默认每 5 分钟扫描一次（「有任务就出队列执行，一次最多出并发上限条」） */
export const DEFAULT_AUTO_RUN_INTERVAL_MS = 5 * 60 * 1000;
export const MIN_AUTO_RUN_INTERVAL_MS = 1000;
export const MAX_AUTO_RUN_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MAX_MAX_CONCURRENT = 99;

/** 并发上限：1~99 的整数；非法返回 null（调用方据此回错误 / 回退默认值） */
export function normalizeMaxConcurrent(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0 || n > MAX_MAX_CONCURRENT) return null;
  return n;
}

/** 自动执行扫描间隔（毫秒）：1 秒 ~ 24 小时；非法返回 null */
export function normalizeAutoRunIntervalMs(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < MIN_AUTO_RUN_INTERVAL_MS || n > MAX_AUTO_RUN_INTERVAL_MS) return null;
  return n;
}

/**
 * 任务调度配置（dataDir/task-settings.json），可在运行时通过 WS `task_settings_set` 动态修改：
 *   maxConcurrent     同时执行的任务上限（默认 9；旧版的 startServer({autoTaskMax}) / env
 *                     WORKSTATION_AUTO_TASKS_MAX 只作为「还没有配置文件时」的初始值）
 *   autoRun           暂存队列（queued）自动执行开关（默认关；开启后按 autoRunIntervalMs 周期扫描，
 *                     有空槽位就把队列里的需求按入队顺序出队执行，槽位满则本轮不执行）
 *   autoRunIntervalMs 自动执行扫描间隔（默认 5 分钟）
 */
export class TaskSettings {
  constructor(file, defaults = {}) {
    this.file = file;
    this.data = {
      maxConcurrent: normalizeMaxConcurrent(defaults.maxConcurrent) ?? DEFAULT_MAX_CONCURRENT,
      autoRun: defaults.autoRun === true,
      autoRunIntervalMs:
        normalizeAutoRunIntervalMs(defaults.autoRunIntervalMs) ?? DEFAULT_AUTO_RUN_INTERVAL_MS,
    };
    this._load();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      const max = normalizeMaxConcurrent(parsed?.maxConcurrent);
      if (max !== null) this.data.maxConcurrent = max;
      if (typeof parsed?.autoRun === 'boolean') this.data.autoRun = parsed.autoRun;
      const interval = normalizeAutoRunIntervalMs(parsed?.autoRunIntervalMs);
      if (interval !== null) this.data.autoRunIntervalMs = interval;
    } catch {
      // 损坏的配置文件按默认值继续，不覆盖原文件（留给用户排查）
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      // 落盘失败只影响「重启后保留」；本次运行仍按内存里的值生效
    }
  }

  /** 当前配置快照 */
  get() {
    return { ...this.data };
  }

  /** 只接受合法值：非法的字段直接忽略（校验与报错由调用方负责），返回更新后的快照 */
  update(patch = {}) {
    let changed = false;
    if (patch.maxConcurrent !== undefined) {
      const v = normalizeMaxConcurrent(patch.maxConcurrent);
      if (v !== null && v !== this.data.maxConcurrent) {
        this.data.maxConcurrent = v;
        changed = true;
      }
    }
    if (patch.autoRun !== undefined) {
      const v = patch.autoRun === true;
      if (v !== this.data.autoRun) {
        this.data.autoRun = v;
        changed = true;
      }
    }
    if (patch.autoRunIntervalMs !== undefined) {
      const v = normalizeAutoRunIntervalMs(patch.autoRunIntervalMs);
      if (v !== null && v !== this.data.autoRunIntervalMs) {
        this.data.autoRunIntervalMs = v;
        changed = true;
      }
    }
    if (changed) this._save();
    return this.get();
  }
}
