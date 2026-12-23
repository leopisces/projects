import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WHEEL_STEP_PX,
  PI_WHEEL_LINES,
  WHEEL_RESET_MS,
  wheelDeltaPx,
  nextWheelSteps,
  piLineScrollKey,
  wheelInputs,
} from '../web/src/terminal-wheel.js';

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

test('piLineScrollKey：上滚 F9（ESC[20~）/ 下滚 F10（ESC[21~）—— pi 的 tui.altScreen.lineUp/lineDown', () => {
  assert.equal(piLineScrollKey(true), '\x1b[20~');
  assert.equal(piLineScrollKey(false), '\x1b[21~');
  // 绝不能是 SGR 鼠标滚轮序列（ConPTY 输入侧会丢弃，视口不滚）
  assert.ok(!piLineScrollKey(true).includes('[<64'));
  assert.ok(!piLineScrollKey(false).includes('[<65'));
});

test('wheelInputs：pi 会话 → 每格发 3 行 F9/F10 按键（VSCode 逐行手感）', () => {
  // 上滚一格（-100px）
  const up = wheelInputs({ now: 1000, deltaY: -100, piScreen: true });
  assert.equal(up.inputs.length, 1);
  assert.equal(up.inputs[0], '\x1b[20~'.repeat(PI_WHEEL_LINES));
  assert.equal(up.acc, 0);
  assert.equal(up.lastAt, 1000);

  // 下滚两格（+200px）→ 两条 input（调用方逐条 sendInput）
  const down = wheelInputs({ now: 2000, deltaY: 200, piScreen: true });
  assert.deepEqual(down.inputs, [
    '\x1b[21~'.repeat(PI_WHEEL_LINES),
    '\x1b[21~'.repeat(PI_WHEEL_LINES),
  ]);

  // 备用屏 + 鼠标上报兜底：PageUp / PageDown
  const altUp = wheelInputs({ now: 3000, deltaY: -100, piScreen: false });
  assert.deepEqual(altUp.inputs, ['\x1b[5~']);
  const altDown = wheelInputs({ now: 3100, deltaY: 100, piScreen: false });
  assert.deepEqual(altDown.inputs, ['\x1b[6~']);

  // deltaY = 0 / 不够一格 → 不发任何东西（也不会误发空串）
  assert.deepEqual(wheelInputs({ now: 4000, deltaY: 0, piScreen: true }).inputs, []);
  assert.deepEqual(wheelInputs({ now: 4100, deltaY: -40, piScreen: true }).inputs, []);
  // 累计量在返回值里带回，下一次补足一格
  const partial = wheelInputs({ now: 5000, deltaY: -40, piScreen: true });
  assert.equal(partial.inputs.length, 0);
  assert.equal(partial.acc, -40);
  const rest = wheelInputs({ acc: partial.acc, lastAt: partial.lastAt, now: 5050, deltaY: -70, piScreen: true });
  assert.deepEqual(rest.inputs, ['\x1b[20~'.repeat(PI_WHEEL_LINES)]);
});

test('wheelInputs：一次超大 deltaY 不会刷爆（上限 200 格）', () => {
  const huge = wheelInputs({ now: 1000, deltaY: -1000 * 1000, piScreen: true });
  assert.equal(huge.inputs.length, 200);
});
