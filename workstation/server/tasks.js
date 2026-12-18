import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * queued   = 需求暂存池（「入队列」进来的需求，不会自动执行，等用户点「执行」）
 * waiting  = 已派发、但并行槽位已满（maxConcurrent），空出槽位后自动开始
 * running  = 已启动子会话
 */
const STATUSES = new Set(['queued', 'waiting', 'running', 'review', 'committing', 'done', 'needs_human', 'interrupted', 'failed']);

/** 需求调度页每页返回的历史任务条数（客户端按需加载下一页，不一次传输 / 渲染全部历史） */
export const TASK_PAGE_SIZE = 20;

/** 「全部」视图的状态优先级（待处理置顶 → 进行中 → 等待 → 排队 → 已完成；与前端 TaskPane 的 STATUS_ORDER 一致） */
const STATUS_ORDER = {
  review: 0,
  needs_human: 1,
  failed: 1,
  interrupted: 1,
  committing: 2,
  running: 2,
  waiting: 3,
  queued: 4,
  done: 5,
};
const ACTIVE_STATUSES = new Set(['waiting', 'running', 'committing']);
const ATTENTION_STATUSES = new Set(['needs_human', 'interrupted', 'failed']);

/**
 * 任务列表的规范顺序（分页按这个顺序切）：状态优先级 → 创建时间倒序。
 * 前端「全部」视图就是这个顺序；其它筛选（进行中/排队中/待验收/需处理/已完成）是它的子序列，
 * 所以按页加载的前缀在任何一个筛选里也都是前缀。
 */
export function sortTasks(tasks) {
  return tasks.slice().sort((a, b) => {
    const oa = STATUS_ORDER[a.status] ?? 9;
    const ob = STATUS_ORDER[b.status] ?? 9;
    if (oa !== ob) return oa - ob;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

/** 筛选条 / 侧栏概览的分档计数（未加载的历史也统计在内，前端不用把全部任务拉下来） */
export function taskCounts(tasks) {
  const counts = { all: tasks.length, active: 0, queued: 0, review: 0, attention: 0, done: 0 };
  for (const t of tasks) {
    if (ACTIVE_STATUSES.has(t.status)) counts.active += 1;
    if (t.status === 'queued') counts.queued += 1;
    if (t.status === 'review') counts.review += 1;
    if (ATTENTION_STATUSES.has(t.status)) counts.attention += 1;
    if (t.status === 'done') counts.done += 1;
  }
  return counts;
}

function cleanEvidence(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    if (typeof x !== 'string') continue;
    const name = x.trim();
    if (!name || out.includes(name)) continue;
    out.push(name);
    if (out.length >= 24) break;
  }
  return out;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeTask(t) {
  if (!t || typeof t.id !== 'string' || typeof t.text !== 'string' || typeof t.cwd !== 'string') return null;
  return {
    id: t.id,
    text: t.text,
    cwd: t.cwd,
    project: typeof t.project === 'string' && t.project ? t.project : '',
    autoCommit: t.autoCommit !== false,
    status: STATUSES.has(t.status) ? t.status : 'waiting',
    sessionId: typeof t.sessionId === 'string' && t.sessionId ? t.sessionId : null,
    createdAt: t.createdAt || nowIso(),
    startedAt: t.startedAt || null,
    endedAt: t.endedAt || null,
    summary: typeof t.summary === 'string' && t.summary ? t.summary : null,
    reason: typeof t.reason === 'string' && t.reason ? t.reason : null,
    evidence: cleanEvidence(t.evidence),
    git: t.git && typeof t.git === 'object' ? t.git : null,
    archive: t.archive && typeof t.archive === 'object' ? t.archive : null,
  };
}

/**
 * 自动需求任务的持久化（data/tasks.json）。
 * 只存任务定义与状态；执行由 TaskQueue + pi 子会话（PtySession）负责。
 * 载入时把上次残留的 running 改为 interrupted（终端进程不保活）。
 */
export class TaskStore {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, tasks: [] };
    this._load();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    let changed = false;
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
      const tasks = [];
      for (const t of list) {
        const task = normalizeTask(t);
        if (!task) continue;
        if (task.status === 'running') {
          task.status = 'interrupted';
          task.reason = task.reason || 'Workstation 上次退出，自动执行中断；打开会话可继续';
          task.endedAt = task.endedAt || nowIso();
          changed = true;
        }
        tasks.push(task);
      }
      this.data = { version: 1, tasks };
    } catch {
      try {
        fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {}
      this.data = { version: 1, tasks: [] };
    }
    if (changed) this._save();
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.data.tasks.map((t) => ({ ...t }));
  }

  /** 各档计数（筛选条 / 侧栏徽标用；含未加载的历史） */
  counts() {
    return taskCounts(this.data.tasks);
  }

  /**
   * 按需分页：按规范顺序切一页 + 返回总条数与各档计数。
   * 首屏只给一页，客户端滚到底 / 点「加载更多」再按 offset 取下一页。
   */
  page({ offset = 0, limit = TASK_PAGE_SIZE } = {}) {
    const sorted = sortTasks(this.data.tasks);
    const off = Math.min(sorted.length, Math.max(0, Math.round(Number(offset) || 0)));
    const lim = Math.min(200, Math.max(1, Math.round(Number(limit) || TASK_PAGE_SIZE)));
    return {
      tasks: sorted.slice(off, off + lim).map((t) => ({ ...t })),
      offset: off,
      limit: lim,
      total: sorted.length,
      counts: taskCounts(sorted),
    };
  }

  get(id) {
    const t = this.data.tasks.find((x) => x.id === id);
    return t ? { ...t } : null;
  }

  /** status: 'waiting'（默认，派发后进入并行调度）| 'queued'（入队列：暂存，不自动执行） */
  create({ text, cwd, project, autoCommit, status }) {
    const task = {
      id: crypto.randomUUID(),
      text: String(text ?? '').trim(),
      cwd: String(cwd ?? ''),
      project: typeof project === 'string' ? project : '',
      autoCommit: autoCommit !== false,
      status: status === 'queued' ? 'queued' : 'waiting',
      sessionId: null,
      createdAt: nowIso(),
      startedAt: null,
      endedAt: null,
      summary: null,
      reason: null,
      evidence: [],
      git: null,
      archive: null,
    };
    this.data.tasks.push(task);
    this._save();
    return { ...task };
  }

  /** 只允许改白名单字段 */
  update(id, patch = {}) {
    const t = this.data.tasks.find((x) => x.id === id);
    if (!t) return null;
    if (patch.status !== undefined && STATUSES.has(patch.status)) t.status = patch.status;
    if (patch.sessionId !== undefined) {
      t.sessionId = typeof patch.sessionId === 'string' && patch.sessionId ? patch.sessionId : null;
    }
    if (patch.startedAt !== undefined) t.startedAt = patch.startedAt || null;
    if (patch.endedAt !== undefined) t.endedAt = patch.endedAt || null;
    if (patch.summary !== undefined) {
      const s = typeof patch.summary === 'string' ? patch.summary : '';
      t.summary = s ? s.slice(0, 8000) : null;
    }
    if (patch.reason !== undefined) {
      const r = typeof patch.reason === 'string' ? patch.reason : '';
      t.reason = r ? r.slice(0, 1000) : null;
    }
    if (patch.evidence !== undefined) t.evidence = cleanEvidence(patch.evidence);
    if (patch.git !== undefined) t.git = patch.git && typeof patch.git === 'object' ? patch.git : null;
    if (patch.archive !== undefined) t.archive = patch.archive && typeof patch.archive === 'object' ? patch.archive : null;
    if (patch.project !== undefined && typeof patch.project === 'string') t.project = patch.project;
    if (patch.autoCommit !== undefined) t.autoCommit = patch.autoCommit !== false;
    this._save();
    return { ...t };
  }

  remove(id) {
    const idx = this.data.tasks.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    this.data.tasks.splice(idx, 1);
    this._save();
    return true;
  }
}
