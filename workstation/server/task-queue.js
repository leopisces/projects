/**
 * 并行调度队列（只管「并行上限」这一件系统限制）：
 * - 同时执行上限默认 9 条（可传 maxConcurrent 覆盖）
 * - 同一个工作目录也允许并行（2026-12-18 按用户决定放开；原先同目录串行）
 *
 * 只挑 status === 'waiting' 的任务（已派发、等并行槽位的）；
 * status === 'queued' 是用户主动「入队列」的暂存池，不归这里管，永远不自动执行（2026-12-18 拆分）。
 *
 * 只做「挑谁可以开始」的决策；真正启停由调用方负责。
 * pick() 会立刻占住槽位，任务结束（review/needs_human/done/interrupted/failed）时必须 release(id)。
 */
export const DEFAULT_MAX_CONCURRENT = 9;

export class TaskQueue {
  constructor({ maxConcurrent = DEFAULT_MAX_CONCURRENT } = {}) {
    const n = Math.floor(Number(maxConcurrent));
    // >0 的有限数 = 并发上限；未传 / 0 / 非法值 = 默认 9
    this.maxConcurrent = Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_CONCURRENT;
    /** @type {Set<string>} 正在占用槽位的 taskId */
    this.active = new Set();
  }

  get activeCount() {
    return this.active.size;
  }

  isActive(id) {
    return this.active.has(id);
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

  release(id) {
    this.active.delete(id);
  }

  clear() {
    this.active.clear();
  }
}
