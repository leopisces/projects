/**
 * 并行调度队列（只管「并行上限」这一件系统限制）：
 * - 同时执行上限默认 9 条（构造时可传 maxConcurrent；运行时可用 setMaxConcurrent 动态改）
 * - 同一个工作目录也允许并行（2026-12-18 按用户决定放开；原先同目录串行）
 *
 * 只挑 status === 'waiting' 的任务（已派发、等并行槽位的）；
 * status === 'queued' 是用户「入队列」的暂存池，不归 pick() 管——只有暂存队列「自动执行」开启时，
 * 才由 pickQueued() 按入队顺序、在有空槽位时把 queued 挑出队列（调用方改成 waiting 后立刻 pumpTasks()）。
 *
 * 只做「挑谁可以开始」的决策；真正启停由调用方负责。
 * pick() 会立刻占住槽位，任务结束（review/needs_human/done/interrupted/failed）时必须 release(id)。
 */
export const DEFAULT_MAX_CONCURRENT = 9;

export class TaskQueue {
  constructor({ maxConcurrent = DEFAULT_MAX_CONCURRENT } = {}) {
    this.maxConcurrent = DEFAULT_MAX_CONCURRENT;
    this.setMaxConcurrent(maxConcurrent);
    /** @type {Set<string>} 正在占用槽位的 taskId */
    this.active = new Set();
  }

  get activeCount() {
    return this.active.size;
  }

  /** 动态改并发上限：>0 的有限整数才生效（0 / 非法值忽略，保持原值）；返回是否生效 */
  setMaxConcurrent(n) {
    const v = Math.floor(Number(n));
    if (!Number.isFinite(v) || v <= 0) return false;
    this.maxConcurrent = v;
    return true;
  }

  isActive(id) {
    return this.active.has(id);
  }

  /** 手动占一个并行槽位（已完成的任务 fork 新会话继续对话 → 新任务直接 running，也算一个活跃任务）；重复调用无操作 */
  acquire(id) {
    if (id) this.active.add(id);
  }

  /** 按任务创建顺序，从 waiting（已派发等槽位）里挑出此刻能启动的任务并占位；queued（暂存池）不参与 */
  pick(tasks) {
    const picked = [];
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t || t.status !== 'waiting' || this.active.has(t.id)) continue;
      if (this.active.size >= this.maxConcurrent) break;
      this.active.add(t.id);
      picked.push(t);
    }
    return picked;
  }

  /**
   * 「自动执行」扫描：从暂存池（queued）按入队顺序取最多 `free` 条（free = 并发上限 - 当前占用）。
   * 槽位已满（activeCount >= maxConcurrent）→ 返回 []（本轮不执行，等下一轮扫描）。
   * 只挑不改状态、不占槽位：调用方把选中的改成 waiting 后立刻 pumpTasks() 真正启动。
   */
  pickQueued(tasks) {
    const free = this.maxConcurrent - this.active.size;
    if (free <= 0) return [];
    return (Array.isArray(tasks) ? tasks : [])
      .filter((t) => t && t.status === 'queued')
      .slice()
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .slice(0, free);
  }

  release(id) {
    this.active.delete(id);
  }

  clear() {
    this.active.clear();
  }
}
