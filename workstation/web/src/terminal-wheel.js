/**
 * 终端滚轮 → pi 的原生滚轮事件（SGR 1006 鼠标滚轮序列）。
 *
 * 背景：pi 在 Workstation 里跑 fullscreen（见 server/pty.js piCommandLine），滚动是它自己在
 * alt-screen 视口里做的（xterm 备用屏没有滚动历史、baseY 永远是 0）。ConPTY 会把 pi 输出的
 * 鼠标上报开关（`ESC[?1000h/?1002h/?1003h/?1006h`）吃掉，xterm 的 mouseTrackingMode 因此是
 * none，不会把滚轮当鼠标事件报给 pi；xterm 默认又把备用屏里的滚轮转成**方向键**
 * （`\x1b[A` / `\x1b[B`）发给 pi —— pi 的视口根本不滚（看起来就是「滚轮没反应」）。
 *
 * 旧方案是滚轮转 F9/F10 键，靠用户 `~/.pi/agent/keybindings.json` 里的
 * `tui.altScreen.lineUp: ["f9"] / lineDown: ["f10"]` 才生效。pi 的默认键位表里 lineUp/lineDown
 * 是空的，这份用户配置一旦被 pi 更新/重建/改回去（或者像旧代码那样用 `!alt` 把备用屏排除在外），
 * 滚轮就彻底失效，所以改成发 pi 自己能解析的 SGR 滚轮序列（真实 pi 进程实测：ConPTY 输入侧原样放行）：
 *   ESC[<64;col;rowM  上滚一格      ESC[<65;col;rowM  下滚一格
 * col/row 是 1-based 终端单元格坐标（pi 按指针位置找滚动容器），不依赖任何用户配置。
 * pi 的 stdin 会经 StdinBuffer 按序列切分，所以一个 chunk 里拼多格也能逐格生效。
 */
export const WHEEL_STEP_PX = 100;
/** 每格滚轮（100px）滚几行：和之前 F9/F10 的 3 行保持一致的体感 */
export const PI_WHEEL_LINES = 3;
/** 超过这么久没有新的滚轮事件就丢掉残余累计（换方向 / 停顿后重新起步） */
export const WHEEL_RESET_MS = 250;
/** 单次事件最多发出的格数（防某些设备一次给个巨大的 deltaY 刷爆 pty） */
const MAX_STEPS_PER_EVENT = 200;

const WHEEL_BUTTON_UP = 64;
const WHEEL_BUTTON_DOWN = 65;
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

/** 指针位置 → 终端 1-based 单元格坐标（SGR 鼠标序列用），夹在终端范围内 */
export function cellOfPoint(rect, clientX, clientY, cols = 80, rows = 24) {
  const width = Number(rect?.width) || 0;
  const height = Number(rect?.height) || 0;
  const c = Number(cols) > 0 ? Number(cols) : 80;
  const r = Number(rows) > 0 ? Number(rows) : 24;
  const clamp = (v, max) => Math.max(1, Math.min(max, v));
  if (!width || !height) return { col: Math.max(1, Math.ceil(c / 2)), row: Math.max(1, Math.ceil(r / 2)) };
  const col = clamp(Math.floor(((Number(clientX) - (rect.left || 0)) / width) * c) + 1, c);
  const row = clamp(Math.floor(((Number(clientY) - (rect.top || 0)) / height) * r) + 1, r);
  return { col, row };
}

/** pi 的 SGR 1006 滚轮序列：64 = 上滚，65 = 下滚（col/row 1-based） */
export function sgrWheelSequence(up, col, row) {
  const button = up ? WHEEL_BUTTON_UP : WHEEL_BUTTON_DOWN;
  return `\x1b[<${button};${col};${row}M`;
}

/**
 * 一次 wheel 事件 → 要发给 pty 的输入串（纯函数，累计量由调用方持有后回传）。
 * piScreen=true（pi 会话，且 xterm 无滚动历史）→ SGR 滚轮；否则走备用屏兜底 PageUp/PageDown。
 * 返回 inputs 里每个元素都是一次 sendInput（顺序发送）。
 */
export function wheelInputs({
  acc = 0,
  lastAt = 0,
  now = 0,
  deltaY = 0,
  deltaMode = 0,
  piScreen = false,
  cols = 80,
  rows = 24,
  col = 1,
  row = 1,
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
  const seq = sgrWheelSequence(up, col, row);
  const perStep = Math.max(1, Math.floor(Number(lines) || 1));
  for (let i = 0; i < count; i++) inputs.push(seq.repeat(perStep));
  return { inputs, acc: nextAcc, lastAt: nextLast };
}
