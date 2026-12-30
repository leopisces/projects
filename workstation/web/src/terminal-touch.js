/**
 * 手机端终端触摸滚动（纯函数，方便单测）：
 * - xterm 自带的 touchmove 只改 viewport.scrollTop（没有惯性），且 pi 是备用屏（无 scrollback）
 *   时根本滚不动；所以手机端自己接管单指竖向滑动：
 *   - pi 备用屏 → 按 1 行/字高 换算成 F9/F10 按键（和桌面滚轮同一套 pi 逐行滚动动作）
 *   - 普通 cmd 屏 → 直接 term.scrollLines（不用走 WS 往返，更跟手）
 *   - 松手按速度做惯性滚动（指数衰减）
 */
export const TOUCH_DRAG_START_PX = 8;
export const FLING_MIN_VELOCITY = 0.12; // px/ms
export const FLING_STOP_VELOCITY = 0.03; // px/ms
export const FLING_TIME_CONSTANT_MS = 220;
export const MAX_TOUCH_LINES_PER_CHUNK = 12;

export const KEY_F9 = '\x1b[20~';
export const KEY_F10 = '\x1b[21~';
export const PAGE_UP = '\x1b[5~';
export const PAGE_DOWN = '\x1b[6~';

/**
 * 把触摸纵向位移（px）换算成整行数：正数 = 手指下滑 = 看更早内容（向上滚）。
 * 残余像素留在 acc 里给下一次，保证慢速拖动也能一格一格走。
 */
export function consumeTouchLines({ acc = 0, dy = 0, linePx = 18 } = {}) {
  const px = Number.isFinite(Number(linePx)) && Number(linePx) > 0 ? Number(linePx) : 18;
  const total = (Number(acc) || 0) + (Number(dy) || 0);
  const lines = Math.trunc(total / px) || 0;
  return { lines, acc: total - lines * px };
}

/** 惯性滚动一帧：返回本帧位移 pixels、衰减后的速度 velocity、是否停下 done */
export function flingStep({ velocity = 0, dt = 16 } = {}) {
  const v = Number(velocity) || 0;
  const d = Math.max(1, Math.min(64, Number(dt) || 16));
  const pixels = v * d;
  const next = v * Math.exp(-d / FLING_TIME_CONSTANT_MS);
  const done = Math.abs(next) < FLING_STOP_VELOCITY;
  return { pixels, velocity: done ? 0 : next, done };
}

export function flingActive(velocity) {
  return Math.abs(Number(velocity) || 0) >= FLING_MIN_VELOCITY;
}

/** 触摸滚动 → 发往 pty 的按键串：正数（手指下滑）发 F9 上滚，负数发 F10 下滚 */
export function piTouchScrollKeys(lines) {
  const n = Math.min(Math.abs(Math.trunc(Number(lines) || 0)), MAX_TOUCH_LINES_PER_CHUNK);
  if (!n) return '';
  return (lines > 0 ? KEY_F9 : KEY_F10).repeat(n);
}

/** 备用屏兜底（非 pi + 鼠标上报场景）：PageUp / PageDown */
export function pageTouchScrollKeys(lines) {
  const n = Math.min(Math.abs(Math.trunc(Number(lines) || 0)), 4);
  if (!n) return '';
  return (lines > 0 ? PAGE_UP : PAGE_DOWN).repeat(n);
}
