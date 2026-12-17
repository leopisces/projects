/**
 * 自动任务调度队列：
 * - 同时执行的任务数不超过 maxConcurrent
 * - 同一个工作目录串行（避免两个 pi 会话同时改同一仓库 / 抢 git push）
 *
 * 只做「挑谁可以开始」的决策；真正启停由调用方负责。
 * pick() 会立刻占住槽位，任务结束（done/needs_human/interrupted/failed）时必须 release(id)。
 */
export class TaskQueue {
  constructor({ maxConcurrent = 2 } = {}) {
    const n = Math.floor(Number(maxConcurrent));
    this.maxConcurrent = Number.isFinite(n) && n >= 1 ? n : 1;
    /** @type {Map<string, string>} taskId -> 归一化的 cwd key */
    this.active = new Map();
  }

  get activeCount() {
    return this.active.size;
  }

  isActive(id) {
    return this.active.has(id);
  }

  cwdKey(cwd) {
    return String(cwd || '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase();
  }

  /** 按任务创建顺序，从 queued 里挑出此刻能启动的任务并占位 */
  pick(tasks) {
    const picked = [];
    const usedCwds = new Set(this.active.values());
    let count = this.active.size;
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t || t.status !== 'queued' || this.active.has(t.id)) continue;
      if (count >= this.maxConcurrent) break;
      const key = this.cwdKey(t.cwd);
      if (usedCwds.has(key)) continue;
      this.active.set(t.id, key);
      usedCwds.add(key);
      picked.push(t);
      count += 1;
    }
    return picked;
  }

  release(id) {
    this.active.delete(id);
  }

  clear() {
    this.active.clear();
  }
}
