import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WHEEL_STEP_PX,
  PI_WHEEL_LINES,
  WHEEL_RESET_MS,
  wheelDeltaPx,
  nextWheelSteps,
  cellOfPoint,
  sgrWheelSequence,
  wheelInputs,
} from '../web/src/terminal-wheel.js';

const RECT = { left: 100, top: 50, width: 800, height: 600 };

test('wheelDeltaPx：像素/行/页三种 deltaMode 换算，非法 deltaY 归零', () => {
  assert.equal(wheelDeltaPx(-100), -100);
  assert.equal(wheelDeltaPx(3, 1), 120);
  assert.equal(wheelDeltaPx(1, 2), 800);
  assert.equal(wheelDeltaPx('abc'), 0);
  assert.equal(wheelDeltaPx(undefined), 0);
});

test('nextWheelSteps：按 100px 累加成整格，残余留给下一次；停顿后重新起步', () => {
  let st = { acc: 0, lastAt: 0 };
  let r = nextWheelSteps(st, -60, 1000);
  assert.equal(r.steps, 0); // 60px 还不够一格
  assert.equal(r.acc, -60);
  r = nextWheelSteps(r, -60, 1050);
  assert.equal(r.steps, -1); // 累计 -120 → 上滚一格，余 -20
  assert.equal(r.acc, -20);
  // 换方向：-20 + 120 = 100 → 下滚一格
  r = nextWheelSteps(r, 120, 1100);
  assert.equal(r.steps, 1);
  assert.equal(r.acc, 0);
  // 停顿超过 WHEEL_RESET_MS 后残余清零（不把停顿前的 -20 带进来）
  let r2 = nextWheelSteps({ acc: -80, lastAt: 1000 }, -30, 1000 + WHEEL_RESET_MS + 1);
  assert.equal(r2.steps, 0);
  assert.equal(r2.acc, -30);
  assert.equal(WHEEL_STEP_PX, 100);
});

test('cellOfPoint：指针位置换算成 1-based 单元格坐标，越界夹紧，缺矩形回退中心', () => {
  // 800x600 的 xterm 元素，80x24 格 → 每格 10x25 px
  assert.deepEqual(cellOfPoint(RECT, 100, 50, 80, 24), { col: 1, row: 1 });
  assert.deepEqual(cellOfPoint(RECT, 100 + 5, 50 + 10, 80, 24), { col: 1, row: 1 });
  assert.deepEqual(cellOfPoint(RECT, 100 + 10, 50 + 25, 80, 24), { col: 2, row: 2 });
  assert.deepEqual(cellOfPoint(RECT, 100 + 400, 50 + 300, 80, 24), { col: 41, row: 13 });
  // 越界（事件坐标在元素外 / 指针跑出边界）夹在 1..cols/rows
  assert.deepEqual(cellOfPoint(RECT, -999, -999, 80, 24), { col: 1, row: 1 });
  assert.deepEqual(cellOfPoint(RECT, 99999, 99999, 80, 24), { col: 80, row: 24 });
  // 没有矩形（组件还没布局）→ 终端中心，不抛
  assert.deepEqual(cellOfPoint(null, 0, 0, 80, 24), { col: 40, row: 12 });
  assert.deepEqual(cellOfPoint({ left: 0, top: 0, width: 0, height: 0 }, 0, 0, 80, 24), { col: 40, row: 12 });
});

test('sgrWheelSequence：64 = 上滚 / 65 = 下滚，1-based 单元格坐标（pi 的 parseWheelEvent 认这个格式）', () => {
  assert.equal(sgrWheelSequence(true, 12, 7), '\x1b[<64;12;7M');
  assert.equal(sgrWheelSequence(false, 80, 24), '\x1b[<65;80;24M');
  // pi 的解析正则：^\x1b\[<(\d+);(\d+);(\d+)[Mm]$
  const re = /^\x1b\[<(\d+);(\d+);(\d+)[Mm]$/;
  const m = re.exec(sgrWheelSequence(true, 3, 4));
  assert.deepEqual(m.slice(1), ['64', '3', '4']);
  // 绝不能是旧的 F9/F10 键位序列（pi 默认没绑定，发了等于没发）
  assert.ok(!sgrWheelSequence(true, 1, 1).includes('\x1b[20~'));
  assert.ok(!sgrWheelSequence(false, 1, 1).includes('\x1b[21~'));
});

test('wheelInputs：pi 会话 → 每格一条 SGR 序列（拼 3 行），非 pi → PageUp/PageDown', () => {
  // 上滚一格（-100px）
  const up = wheelInputs({ now: 1000, deltaY: -100, piScreen: true, cols: 80, rows: 24, col: 12, row: 7 });
  assert.equal(up.inputs.length, 1);
  assert.equal(up.inputs[0], '\x1b[<64;12;7M'.repeat(PI_WHEEL_LINES));
  assert.equal(up.acc, 0);
  assert.equal(up.lastAt, 1000);

  // 下滚两格（+200px）→ 两条 input（调用方逐条 sendInput）
  const down = wheelInputs({ now: 2000, deltaY: 200, piScreen: true, cols: 80, rows: 24, col: 5, row: 6 });
  assert.deepEqual(down.inputs, ['\x1b[<65;5;6M'.repeat(PI_WHEEL_LINES), '\x1b[<65;5;6M'.repeat(PI_WHEEL_LINES)]);

  // 备用屏 + 鼠标上报兜底：PageUp / PageDown
  const altUp = wheelInputs({ now: 3000, deltaY: -100, piScreen: false });
  assert.deepEqual(altUp.inputs, ['\x1b[5~']);
  const altDown = wheelInputs({ now: 3100, deltaY: 100, piScreen: false });
  assert.deepEqual(altDown.inputs, ['\x1b[6~']);

  // deltaY = 0 / 不够一格 → 不发任何东西（也不会误发空串）
  assert.deepEqual(wheelInputs({ now: 4000, deltaY: 0, piScreen: true }).inputs, []);
  assert.deepEqual(wheelInputs({ now: 4100, deltaY: -40, piScreen: true }).inputs, []);
  // 累计量在返回值里带回，下一次补足一格
  const partial = wheelInputs({ now: 5000, deltaY: -40, piScreen: true, col: 1, row: 1 });
  assert.equal(partial.inputs.length, 0);
  assert.equal(partial.acc, -40);
  const rest = wheelInputs({ acc: partial.acc, lastAt: partial.lastAt, now: 5050, deltaY: -70, piScreen: true, col: 1, row: 1 });
  assert.deepEqual(rest.inputs, ['\x1b[<64;1;1M'.repeat(PI_WHEEL_LINES)]);
});

test('wheelInputs：一次超大 deltaY 不会刷爆（上限 200 格）', () => {
  const huge = wheelInputs({ now: 1000, deltaY: -1000 * 1000, piScreen: true });
  assert.equal(huge.inputs.length, 200);
});
