/** 数字滚动（count-up）用的小纯函数：刊头统计数字从 0 数到目标值。 */

/** 缓出：开头快、结尾慢（t ∈ [0, 1]） */
export function easeOutCubic(t) {
  const x = Math.min(1, Math.max(0, Number(t) || 0))
  return 1 - (1 - x) ** 3
}

/** t 时刻应该显示的数字（四舍五入到整数） */
export function countAt(from, to, t) {
  return Math.round(from + (to - from) * easeOutCubic(t))
}
