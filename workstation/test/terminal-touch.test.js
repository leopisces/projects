import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TOUCH_DRAG_START_PX,
  FLING_MIN_VELOCITY,
  consumeTouchLines,
  flingStep,
  flingActive,
  piTouchScrollKeys,
  pageTouchScrollKeys,
} from '../web/src/terminal-touch.js';

const root = new URL('../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');

test('consumeTouchLines：像素位移累计成行（正数=手指下滑=看更早内容）', () => {
  let r = consumeTouchLines({ acc: 0, dy: 20, linePx: 18 });
  assert.equal(r.lines, 1);
  assert.equal(r.acc, 2);
  r = consumeTouchLines({ acc: r.acc, dy: 16, linePx: 18 });
  assert.equal(r.lines, 1);
  assert.equal(r.acc, 0);
  r = consumeTouchLines({ acc: 0, dy: -40, linePx: 20 });
  assert.equal(r.lines, -2);
  assert.equal(r.acc, 0);
  assert.equal(consumeTouchLines({ acc: 0, dy: 36, linePx: 0 }).lines, 2);
  assert.equal(consumeTouchLines({ acc: 0, dy: 'bad', linePx: 18 }).lines, 0);
  assert.ok(TOUCH_DRAG_START_PX >= 4 && TOUCH_DRAG_START_PX <= 16);
});

test('flingStep：惯性按指数衰减，速度够小就停', () => {
  const a = flingStep({ velocity: 1.2, dt: 16 });
  assert.ok(a.pixels > 0, '本帧位移方向与速度一致');
  assert.ok(a.velocity > 0 && a.velocity < 1.2, '速度要衰减');
  assert.equal(a.done, false);
  let v = 1.2;
  let steps = 0;
  let done = false;
  while (!done && steps < 200) {
    const s = flingStep({ velocity: v, dt: 16 });
    v = s.velocity;
    done = s.done;
    steps += 1;
  }
  assert.equal(done, true, '惯性最终要停下');
  assert.ok(steps > 5 && steps < 100, `停下帧数合理（实际 ${steps}）`);
  assert.ok(flingStep({ velocity: 1, dt: 1000 }).pixels <= 64 + 1e-9);
  assert.equal(flingStep({ velocity: 0, dt: 16 }).done, true);
  assert.equal(flingActive(FLING_MIN_VELOCITY), true);
  assert.equal(flingActive(FLING_MIN_VELOCITY / 2), false);
});

test('piTouchScrollKeys / pageTouchScrollKeys：方向与按键（F9 上滚 / F10 下滚）', () => {
  assert.equal(piTouchScrollKeys(1), '\x1b[20~');
  assert.equal(piTouchScrollKeys(3), '\x1b[20~\x1b[20~\x1b[20~');
  assert.equal(piTouchScrollKeys(-2), '\x1b[21~\x1b[21~');
  assert.equal(piTouchScrollKeys(0), '');
  assert.equal(piTouchScrollKeys(50).length, '\x1b[20~'.repeat(12).length);
  assert.equal(pageTouchScrollKeys(1), '\x1b[5~');
  assert.equal(pageTouchScrollKeys(-1), '\x1b[6~');
  assert.equal(pageTouchScrollKeys(50).length, '\x1b[5~'.repeat(4).length);
});

test('TerminalPane：触摸接管 + 惯性 + 多端尺寸暂停/接管 + 切走/切后台 detach', () => {
  const src = read('web/src/TerminalPane.vue');
  assert.match(src, /addEventListener\('touchstart'/, '监听 touchstart');
  assert.match(src, /addEventListener\('touchmove'[^\n]*passive:\s*false/, 'touchmove 必须 passive:false 才能 preventDefault 接管');
  assert.match(src, /onTouchMove/, '实现触摸拖动');
  assert.match(src, /queueTouchScroll/, '拖动换算成滚动');
  assert.match(src, /startFling/, '松手启动惯性');
  assert.match(src, /flingStep/, '惯性用 rAF 指数衰减');
  assert.match(src, /consumeTouchLines/, '像素换算行数');
  assert.match(src, /piTouchScrollKeys/, 'pi 备用屏走 F9/F10');
  assert.match(src, /term\.scrollLines/, '普通屏直接滚 xterm');
  assert.match(src, /cursorBlink:\s*!coarse/, '手机端关光标闪烁减少重绘');
  assert.match(src, /detachSession\(props\.sessionId\)/, '切走 / 卸载 / 切后台时 detach 释放尺寸占用');
  assert.match(src, /suppressClickUntil/, '拖动后抑制误触点击');
  // 其它端接管尺寸时：不把自己的 xterm resize 变形，而是暂停 + 顶部提示 + 点击抢回
  assert.match(src, /const frozen = ref\(false\)/, '暂停状态');
  assert.match(src, /class="term-frozen"/, '顶部暂停提示条');
  assert.match(src, /claimOwnership/, '点击提示 / 点终端抢回控制权');
  assert.match(src, /frozen\.value = true/, '别的端在用会话时进入暂停而不是 resize 变形');
  assert.match(src, /awaitingReset/, '抢回后等缓冲回放，避免把旧尺寸输出写进来');
  assert.match(src, /visibilitychange/, '手机切后台自动 detach');
  assert.match(src, /onWindowFocus/, '电脑窗口重新聚焦可自动抢回');
});

test('client.js / server / CSS 契约：session_size 最后操作端接管、暂停画面、触摸不抢手势', () => {
  const client = read('web/src/client.js');
  const server = read('server/index.js');
  const css = read('web/src/style.css');
  assert.match(client, /case 'session_size'/, 'client 处理 session_size');
  assert.match(client, /applyServerSize/, '转给对应 pane');
  assert.match(client, /export function detachSession/, '导出 detachSession');
  assert.match(client, /pane\.isFrozen/, '暂停时忽略 output 写入（不让错误尺寸的输出污染画面）');
  assert.match(server, /applyClientSessionSize/, '服务端最后声明尺寸的端接管 pty');
  assert.match(server, /handoffSessionSize/, '某端 detach 时把尺寸交还给还在看的端');
  assert.match(server, /type: 'session_size'/, '服务端广播 session_size');
  assert.match(server, /ws\.sizes\.set/, '按客户端记录期望尺寸');
  assert.doesNotMatch(server, /effectiveSessionSize/, '不再按最小尺寸把 PC 端拉成窄屏');
  const wrapRule = css.match(/\.term-wrap\s*\{[^}]*\}/);
  assert.ok(wrapRule, '.term-wrap 规则存在');
  assert.match(css, /\.term-frozen\s*\{/, '暂停提示条样式');
  const termRule = css.match(/\.term-pane\s*\{[^}]*\}/);
  assert.ok(termRule, '.term-pane 规则存在');
  assert.match(termRule[0], /touch-action:\s*none/, '终端区域由自己接管触摸滚动');
  const mobile = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(mobile, /-webkit-overflow-scrolling:\s*touch/, '移动端列表/弹窗惯性滚动');
  assert.match(mobile, /overscroll-behavior:\s*contain/, '滚动到边界不带动外层');
});
