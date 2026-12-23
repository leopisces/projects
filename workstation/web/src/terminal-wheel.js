/**
 * 终端滚轮 → pi 的逐行滚动按键（F9 / F10）。
 *
 * 背景：pi 在 Workstation 里跑 fullscreen（见 server/pty.js piCommandLine），滚动是它自己在
 * alt-screen 视口里做的（xterm 备用屏没有滚动历史、baseY 永远是 0）。ConPTY 有三处限制：
 *   1. 输出侧会把 pi 的鼠标上报开关（`ESC[?1000h/?1002h/?1003h/?1006h`）吃掉 → xterm 的
 *      mouseTrackingMode 是 none，不会把滚轮当鼠标事件报给 pi；xterm 默认又把备用屏里的滚轮
 *      转成方向键（`ESC[A` / `ESC[B`）发给 pi —— pi 的视口根本不滚。
 *   2. 输入侧会丢弃 SGR 鼠标滚轮序列（`ESC[<64;c;rM` / `ESC[<65;c;rM`）—— 2026-12-23 实测：
 *      真实 pi 1.5.2 + ConPTY 下同一个 pty 发 SGR 滚轮序列 0 字节响应、视口不动，而 F9/F10 /
 *      PageUp 都能触发重绘。
 *   3. 所以滚轮改用 pi 自己认的键盘滚动动作：`tui.altScreen.lineUp` / `lineDown`（默认表里
 *      是空的，服务端启动时由 server/pi-keybindings.js 幂等补上 f9/f10 绑定到用户
 *      `~/.pi/agent/keybindings.json`；已有非空绑定不覆盖）。
 * F9 = `ESC[20~`、F10 = `ESC[21~`（普通 CSI 按键序列，ConPTY 输入侧稳定放行）。
 * 每格滚轮（100px）发 3 个按键 = 3 行，和 VSCode 的逐行手感一致。
 */
export const WHEEL_STEP_PX = 100;
/** 每格滚轮（100px）滚几行 */
export const PI_WHEEL_LINES = 3;
/** 超过这么久没有新的滚轮事件就丢掉残余累计（换方向 / 停顿后重新起步） */
export const WHEEL_RESET_MS = 250;
/** 单次事件最多发出的格数（防某些设备一次给个巨大的 deltaY 刷爆 pty） */
const MAX_STEPS_PER_EVENT = 200;

const KEY_F9 = '\x1b[20~';
const KEY_F10 = '\x1b[21~';
const PAGE_UP = '\x1b[5~';
const PAGE_DOWN = '\x1b[6~';

/** wheel 事件的 deltaY → 像素（deltaMode 1 = 行、2 = 页） */
export function wheelDeltaPx(deltaY, deltaMode = 0) {
  const unit = deltaMode === 1 ? 40 : deltaMode === 2 ? 800 : 1;
  const dy = Number(deltaY);
  return Number.isFinite(dy) ? dy * unit : 0;
}

/**
 * 把像素增量累加成「整格」数（正数 = 下滚，负数 = 上滚），残余留在 acc 里给下次。
 * 超过 WHEEL_RESET_MS 没事件就重新起步（不做无限累计）。
 */
export function nextWheelSteps(state, dy, now) {
  const prev = state && now - (state.lastAt ?? 0) <= WHEEL_RESET_MS ? state.acc ?? 0 : 0;
  const total = prev + dy;
  // `|| 0`：Math.trunc(-0.6) 是 -0，会让 steps 变成 -0（比较/日志里都很怪）
  const steps = Math.trunc(total / WHEEL_STEP_PX) || 0;
  return { steps, acc: total - steps * WHEEL_STEP_PX, lastAt: now };
}

/** pi 的逐行滚动按键序列：上滚 F9、下滚 F10（pi 的 tui.altScreen.lineUp / lineDown） */
export function piLineScrollKey(up) {
  return up ? KEY_F9 : KEY_F10;
}

/**
 * 一次 wheel 事件 → 要发给 pty 的输入串（纯函数，累计量由调用方持有后回传）。
 * piScreen=true（pi 会话，且 xterm 无滚动历史）→ F9/F10 按键（每格 lines 个）；
 * 否则走备用屏兜底 PageUp/PageDown。返回 inputs 里每个元素都是一次 sendInput。
 */
export function wheelInputs({
  acc = 0,
  lastAt = 0,
  now = 0,
  deltaY = 0,
  deltaMode = 0,
  piScreen = false,
  lines = PI_WHEEL_LINES,
} = {}) {
  const dy = wheelDeltaPx(deltaY, deltaMode);
  if (!dy) return { inputs: [], acc, lastAt };
  const { steps, acc: nextAcc, lastAt: nextLast } = nextWheelSteps({ acc, lastAt }, dy, now);
  const inputs = [];
  const count = Math.min(Math.abs(steps), MAX_STEPS_PER_EVENT);
  const up = steps < 0;
  if (!count) return { inputs, acc: nextAcc, lastAt: nextLast };
  if (!piScreen) {
    for (let i = 0; i < count; i++) inputs.push(up ? PAGE_UP : PAGE_DOWN);
    return { inputs, acc: nextAcc, lastAt: nextLast };
  }
  const key = piLineScrollKey(up);
  const perStep = Math.max(1, Math.floor(Number(lines) || 1));
  for (let i = 0; i < count; i++) inputs.push(key.repeat(perStep));
  return { inputs, acc: nextAcc, lastAt: nextLast };
}
