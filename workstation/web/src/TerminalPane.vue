<template>
  <div class="term-wrap">
    <div ref="host" class="term-pane"></div>
    <div v-if="frozen" class="term-frozen" role="status">
      <span class="term-frozen-text">{{ frozenText }}</span>
      <button type="button" class="term-frozen-btn" @click.stop="claimOwnership">{{ frozenAction }}</button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { registerPane, unregisterPane, attach, sendInput, sendResize, detachSession, state } from './client.js';
import { stripTerminalColorReplies } from './terminal-replies.js';
import { terminalClipboardKey } from './terminal-clipboard.js';
import { wheelInputs } from './terminal-wheel.js';
import {
  TOUCH_DRAG_START_PX,
  consumeTouchLines,
  flingStep,
  flingActive,
  piTouchScrollKeys,
  pageTouchScrollKeys,
} from './terminal-touch.js';
import { createFileLinkProvider } from './file-links.js';
import { XTERM_THEME, XTERM_FONT_FAMILY } from './xterm-theme.js';

const props = defineProps({
  sessionId: { type: String, required: true },
  active: { type: Boolean, default: false },
});

const host = ref(null);
let term = null;
let fit = null;
let ro = null;
let offData = null;
let offResize = null;
let resizeTimer = null;
let applyingServerSize = false;
let paneInfo = null;
/**
 * 多端同看同一个会话的「最后操作端接管」模式：
 * - 服务端 pty 尺寸跟最后一次 attach/resize 的端走，并广播 session_size；
 * - 尺寸跟自己的不一样 → 不把自己终端拉变形，而是暂停画面（frozen）并显示可点击的切回提示；
 * - 点提示 / 点终端 / 窗口重新聚焦 → 以自己的自然尺寸重新 attach 抢回控制权；
 * - 手机切后台（visibility hidden）→ detach，让尺寸自动交还给 PC（PC 收到匹配的 session_size 自动恢复）。
 */
const frozen = ref(false);
const frozenCols = ref(0);
let awaitingReset = false;
let isTouchLike = false;
const frozenText = computed(() =>
  isTouchLike
    ? `电脑端正在使用此会话（${frozenCols.value} 列），手机端画面已暂停`
    : `手机端 / 其它端正在使用此会话（${frozenCols.value} 列），电脑端画面已暂停`
);
const frozenAction = computed(() => (isTouchLike ? '用手机接管' : '切回电脑显示'));

function doFit() {
  if (!host.value) return false;
  if (host.value.clientWidth === 0 || host.value.clientHeight === 0) return false;
  try {
    fit.fit();
  } catch {
    return false;
  }
  return true;
}

function activate() {
  nextTick(() => {
    if (!term) return;
    doFit();
    attach(props.sessionId);
    // 手机端不要自动 focus（会立刻弹起输入法把终端压扁/触发连续 resize）；桌面端保持自动聚焦
    if (!isTouchLike) term?.focus();
  });
}

function deactivate() {
  cancelFling();
  clearPendingScroll();
  if (paneInfo) paneInfo.attached = false;
  detachSession(props.sessionId);
}

/** 重新 attach 拿服务端缓冲回放（暂停期间漏掉的输出靠它补齐） */
function resyncAfterUnfreeze() {
  if (!term || !paneInfo) return;
  awaitingReset = true;
  paneInfo.attached = false;
  attach(props.sessionId);
}

/** 本端抢回会话尺寸控制权：按容器自然尺寸 fit + 重新 attach（服务端会把它当 owner 并回放缓冲） */
function claimOwnership() {
  if (!term) return;
  cancelFling();
  clearPendingScroll();
  frozen.value = false;
  frozenCols.value = 0;
  awaitingReset = true;
  try {
    doFit();
  } catch {}
  if (paneInfo) {
    paneInfo.attached = false;
    attach(props.sessionId);
  }
}

/**
 * 服务端广播当前 pty 尺寸（最后操作端决定）：
 * - 与自己的 xterm 尺寸一致 → 自己是 owner（或已对齐）；如果之前是暂停状态就解冻并回放缓冲；
 * - 不一致 → 别的端在用这个会话：保持自己的布局不动，暂停画面 + 显示提示（不再强行 resize 把自己变窄）。
 */
function applyServerSize(cols, rows) {
  if (!term) return;
  const c = Math.round(Number(cols));
  const r = Math.round(Number(rows));
  if (!Number.isFinite(c) || !Number.isFinite(r) || c < 20 || r < 5) return;
  if (term.cols === c && term.rows === r) {
    if (frozen.value) {
      frozen.value = false;
      frozenCols.value = 0;
      resyncAfterUnfreeze();
    }
    return;
  }
  // 本端刚好有本地布局变化、resize 还在防抖队列里（马上会把自己的尺寸发出去抢回控制权）：先别冻结
  if (resizeTimer) return;
  frozen.value = true;
  frozenCols.value = c;
  cancelFling();
  clearPendingScroll();
}

function installClipboard() {
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const action = terminalClipboardKey(ev, term.hasSelection());
    if (action === 'pass') return true; // 其它键 / 无选区 Ctrl+C（^C）交 xterm 默认处理
    if (action === 'copy') {
      // Ctrl+C 有选区 / Ctrl+Shift+C：把选区写进剪贴板
      const sel = term.getSelection();
      if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
      return false;
    }
    if (action === 'paste') {
      // Ctrl+V：自己读剪贴板发给 PTY。
      // 必须 preventDefault：xterm 的 custom key handler 返回 false 只是「xterm 不处理这个键」，不会阻止
      // 浏览器默认动作；不拦的话原生 paste 事件照样落到 xterm 的隐藏 textarea 上、xterm 再发一遍 → 粘两份。
      // 也不交给 xterm 原生 paste：它把换行统一成 \r，而 ConPTY 会吃掉 bracketed paste 标记，
      // pi 拿到 \r 会当成回车 → 多行粘贴被提交。原样发剪贴板文本（保留 \n）才行。
      ev.preventDefault();
      navigator.clipboard
        ?.readText()
        .then((text) => {
          if (text) sendInput(props.sessionId, text);
        })
        .catch(() => {});
      return false;
    }
    return true;
  });
}

/**
 * OSC 8 超链接（pi 的 `read <path>` 文件链接、markdown 链接）：交给 Electron 主进程用系统默认程序打开；
 * 浏览器里（无 preload）退回 window.open。只放行 http/https/file/mailto，其它协议一律忽略。
 */
function openLink(uri) {
  const raw = String(uri || '');
  try {
    const u = new URL(raw);
    if (!['http:', 'https:', 'file:', 'mailto:'].includes(u.protocol)) return;
  } catch {
    return;
  }
  const api = typeof window !== 'undefined' ? window.workstation : null;
  if (api && typeof api.openLink === 'function') {
    api.openLink(raw).catch(() => {});
    return;
  }
  window.open(raw, '_blank', 'noopener');
}

/**
 * 终端里的本地路径（pi 的 read <path> 等，ConPTY 会洗掉 OSC 8 链接属性）→
 * 主进程用系统默认程序打开；相对路径/~ 路径由主进程按会话 cwd / home 解析。
 */
function openFilePath(rawPath) {
  const api = typeof window !== 'undefined' ? window.workstation : null;
  if (!api || typeof api.openPath !== 'function') return;
  const session = state.sessions.find((s) => s.id === props.sessionId);
  api.openPath(rawPath, (session && session.cwd) || '').catch(() => {});
}

/* ---------- 滚轮 ----------
 * pi 在 Workstation 里跑 fullscreen（见 server/pty.js piCommandLine）——它写 `?1049h` 让 xterm 进备用屏，
 * 滚动是它自己在备用屏视口里做的（xterm 备用屏没有滚动历史、baseY 永远是 0）。
 * ConPTY 会吃掉 pi 输出的鼠标上报开关（`?1000h/?1002h/?1003h/?1006h`）→ xterm 的 mouseTrackingMode 是 none，
 * 不会把滚轮当鼠标事件报给 pi；xterm 默认把备用屏里的滚轮转成方向键（`ESC[A` / `ESC[B`）发给 pi，pi 视口根本不滚。
 * 2026-12-23 实测：ConPTY 输入侧还会丢弃 SGR 鼠标滚轮序列（`\x1b[<64;c;rM` 0 响应），
 * 而 F9/F10 能触发 pi 的 `tui.altScreen.lineUp/lineDown` 逐行滚动（服务端启动时会把这两个绑定
 * 幂等补进 `~/.pi/agent/keybindings.json`，见 server/pi-keybindings.js）。
 * 所以对 pi 会话（且 xterm 没开鼠标上报）：拦 wheel，改发 F9/F10，每格（100px）3 行。
 * 非 pi 会话 / pi 在普通屏且有 scrollback（baseY>0，如 regular TUI 模式）保持 xterm 原生滚轮；
 * 其它「备用屏 + 鼠标上报」场景仍兜底转 PageUp/PageDown。 */
const wheelState = { acc: 0, lastAt: 0 };

function isPiSession() {
  const s = state.sessions.find((x) => x.id === props.sessionId);
  return !!(s && s.launch === 'pi');
}

function scrollKind() {
  const buf = term.buffer.active;
  const alt = buf.type === 'alternate';
  const mouseOn = term.modes.mouseTrackingMode !== 'none';
  const piSession = isPiSession();
  const piScreen = piSession && !mouseOn && (alt || buf.baseY === 0);
  const pageFallback = alt && mouseOn && !piSession;
  return { piScreen, pageFallback, alt, piSession };
}

function onWheel(ev) {
  if (!term) return;
  if (frozen.value) {
    ev.preventDefault();
    claimOwnership();
    return;
  }
  const { piScreen, pageFallback } = scrollKind();
  if (!piScreen && !pageFallback) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (!ev.deltaY) return;
  const res = wheelInputs({
    acc: wheelState.acc,
    lastAt: wheelState.lastAt,
    now: performance.now(),
    deltaY: ev.deltaY,
    deltaMode: ev.deltaMode,
    piScreen,
  });
  wheelState.acc = res.acc;
  wheelState.lastAt = res.lastAt;
  for (const input of res.inputs) sendInput(props.sessionId, input);
}

/* ---------- 手机触摸滚动（拖动 + 惯性） ----------
 * xterm 自带 touchmove 只是改 viewport.scrollTop：普通屏没惯性、不顺滑；pi 备用屏没有 scrollback，
 * 拖了也不动。这里自己接管单指竖向拖动：
 * - 超过 8px 且以竖向为主才接管（轻点不拦，链接还能点）
 * - pi 备用屏：位移换算成 F9/F10 按键（每帧合并成一次 WS 发送）
 * - 普通屏：直接 term.scrollLines（本地渲染，跟手）
 * - 松手按最后速度做惯性滚动（指数衰减 rAF）
 */
let touchState = null;
let flingState = null;
let suppressClickUntil = 0;
let scrollRaf = 0;
let pendingScrollSeq = '';
let pendingScrollPages = 0;

function cancelFling() {
  if (flingState) {
    cancelAnimationFrame(flingState.raf);
    flingState = null;
  }
}

function clearPendingScroll() {
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
  scrollRaf = 0;
  pendingScrollSeq = '';
  pendingScrollPages = 0;
}

function flushPendingScroll() {
  scrollRaf = 0;
  if (!term) {
    pendingScrollSeq = '';
    pendingScrollPages = 0;
    return;
  }
  if (pendingScrollSeq) {
    sendInput(props.sessionId, pendingScrollSeq);
    pendingScrollSeq = '';
  }
  if (pendingScrollPages) {
    term.scrollLines(pendingScrollPages);
    pendingScrollPages = 0;
  }
}

/** lines > 0 = 手指下滑 = 看更早内容（向上滚） */
function queueTouchScroll(lines) {
  if (!lines || !term) return;
  const { piScreen, pageFallback, alt } = scrollKind();
  if (piScreen) {
    pendingScrollSeq += piTouchScrollKeys(lines);
    if (!scrollRaf) scrollRaf = requestAnimationFrame(flushPendingScroll);
    return;
  }
  if (pageFallback) {
    pendingScrollSeq += pageTouchScrollKeys(lines);
    if (!scrollRaf) scrollRaf = requestAnimationFrame(flushPendingScroll);
    return;
  }
  if (alt) {
    // 备用屏但没有滚动历史（非 pi）：没有可滚的历史，忽略
    return;
  }
  // 普通屏有 scrollback：直接滚 xterm（正数 = 向下 = scrollLines 正方向；手指下滑要看更早 → -lines）
  pendingScrollPages += -lines;
  if (!scrollRaf) scrollRaf = requestAnimationFrame(flushPendingScroll);
}

function lineHeightPx() {
  try {
    const screen = host.value && host.value.querySelector('.xterm-screen');
    if (screen && term && term.rows > 0) {
      const h = screen.getBoundingClientRect().height / term.rows;
      if (Number.isFinite(h) && h >= 4) return h;
    }
  } catch {}
  return 18;
}

function onTouchStart(ev) {
  if (!term) return;
  if (frozen.value) {
    claimOwnership();
    return;
  }
  if (ev.touches.length !== 1) {
    touchState = null;
    cancelFling();
    return;
  }
  cancelFling();
  const t = ev.touches[0];
  touchState = {
    id: t.identifier,
    startX: t.clientX,
    startY: t.clientY,
    lastY: t.clientY,
    lastT: performance.now(),
    dragging: false,
    acc: 0,
    v: 0,
  };
}

function onTouchMove(ev) {
  if (!term || !touchState) return;
  if (ev.touches.length !== 1) {
    touchState = null;
    return;
  }
  const t = ev.touches[0];
  if (t.identifier !== touchState.id) return;
  const now = performance.now();
  const dx = t.clientX - touchState.startX;
  const dyTotal = t.clientY - touchState.startY;
  if (!touchState.dragging) {
    // 还没到拖动阈值：横向优先 → 放弃本次触摸；竖向小幅移动先不让 xterm 抢走
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dyTotal)) {
      touchState = null;
      return;
    }
    if (Math.abs(dyTotal) < TOUCH_DRAG_START_PX || Math.abs(dyTotal) < Math.abs(dx)) {
      ev.stopPropagation();
      return;
    }
    touchState.dragging = true;
    touchState.lastY = t.clientY;
    touchState.lastT = now;
  }
  // 阻止 xterm 自带的 touch 滚动（无惯性 / 备用屏滚不动）和页面滚动
  ev.preventDefault();
  ev.stopPropagation();
  const dy = t.clientY - touchState.lastY;
  const dt = Math.max(1, now - touchState.lastT);
  const inst = dy / dt;
  touchState.v = touchState.v * 0.55 + inst * 0.45;
  touchState.lastY = t.clientY;
  touchState.lastT = now;
  const r = consumeTouchLines({ acc: touchState.acc, dy, linePx: lineHeightPx() });
  touchState.acc = r.acc;
  if (r.lines) queueTouchScroll(r.lines);
}

function onTouchEnd() {
  if (!touchState) return;
  const t = touchState;
  touchState = null;
  if (!t.dragging) return;
  suppressClickUntil = performance.now() + 350;
  if (flingActive(t.v) && performance.now() - t.lastT < 120) {
    startFling(t.v, t.acc);
  }
}

function onTouchCancel() {
  touchState = null;
  cancelFling();
}

function startFling(velocity, acc) {
  cancelFling();
  const linePx = lineHeightPx();
  let v = Math.max(-3.5, Math.min(3.5, velocity));
  let accPx = acc || 0;
  let last = performance.now();
  const step = (now) => {
    if (!term) {
      flingState = null;
      return;
    }
    let dt = now - last;
    last = now;
    if (!(dt > 0)) dt = 16;
    dt = Math.min(dt, 40);
    const f = flingStep({ velocity: v, dt });
    v = f.velocity;
    const r = consumeTouchLines({ acc: accPx, dy: f.pixels, linePx });
    accPx = r.acc;
    if (r.lines) queueTouchScroll(r.lines);
    if (f.done) {
      flingState = null;
      return;
    }
    flingState = { raf: requestAnimationFrame(step) };
  };
  flingState = { raf: requestAnimationFrame(step) };
}

function onClickCapture(ev) {
  if (performance.now() <= suppressClickUntil) {
    ev.preventDefault();
    ev.stopPropagation();
  }
}

function onPointerDownCapture() {
  if (frozen.value) claimOwnership();
}

function onWindowFocus() {
  if (props.active && frozen.value) claimOwnership();
}

function onVisibilityChange() {
  if (!term) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    // 手机切后台 / 锁屏：摘掉订阅，释放会话尺寸占用（PC 端收到 session_size 会自动恢复实时画面）
    cancelFling();
    clearPendingScroll();
    frozen.value = false;
    if (paneInfo && paneInfo.attached) {
      paneInfo.attached = false;
      detachSession(props.sessionId);
    }
    return;
  }
  if (props.active && paneInfo && !paneInfo.attached) {
    frozen.value = false;
    activate();
  }
}

onMounted(() => {
  const coarse =
    (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) ||
    (typeof window !== 'undefined' && !!window.WorkstationAndroid);
  isTouchLike = coarse;
  term = new Terminal({
    fontFamily: XTERM_FONT_FAMILY,
    fontSize: 14,
    lineHeight: 1.2,
    // 手机端关掉闪烁光标（少一次每 500ms 的重绘，滚动更稳）
    cursorBlink: !coarse,
    scrollback: coarse ? 3000 : 5000,
    theme: XTERM_THEME,
    // xterm 默认忽略非 http(s) 的 OSC 8 链接（pi 的 file:// 链接点不了），且无回调时会弹 confirm 警告框。
    // 用 linkHandler 接管 + 放开非 http 协议，才能像普通终端一样点开文件路径。
    linkHandler: {
      allowNonHttpProtocols: true,
      activate: (_event, uri) => openLink(uri),
    },
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  term.open(host.value);
  term.registerLinkProvider(createFileLinkProvider(term, openFilePath));
  installClipboard();
  offData = term.onData((data) => {
    const cleaned = stripTerminalColorReplies(data);
    if (cleaned) sendInput(props.sessionId, cleaned);
  });
  // 窗口/布局变化时 fit 会连续触发 resize：逐个发给 pty 会让 pi 连续 fullRender（清屏+清滚动历史+
  // 重印整篇记录，长会话看起来就像“内容跳回最前面然后疯狂往下翻页”）。做 200ms 防抖，停下后只发最终尺寸。
  const queueResize = (cols, rows) => {
    if (applyingServerSize) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      sendResize(props.sessionId, cols, rows);
    }, 200);
  };
  offResize = term.onResize(({ cols, rows }) => queueResize(cols, rows));
  paneInfo = {
    term,
    fit,
    doFit,
    applyServerSize,
    isActive: () => props.active,
    isFrozen: () => frozen.value || awaitingReset,
    onOutputReset: () => {
      awaitingReset = false;
    },
    attached: false,
  };
  registerPane(props.sessionId, paneInfo);

  ro = new ResizeObserver(() => {
    if (props.active) doFit();
  });
  ro.observe(host.value);

  host.value.addEventListener('wheel', onWheel, { passive: false, capture: true });
  host.value.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
  host.value.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  host.value.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  host.value.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  host.value.addEventListener('touchcancel', onTouchCancel, { passive: true, capture: true });
  host.value.addEventListener('click', onClickCapture, { capture: true });
  window.addEventListener('focus', onWindowFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);

  if (props.active) activate();
});

onBeforeUnmount(() => {
  if (resizeTimer) clearTimeout(resizeTimer);
  cancelFling();
  clearPendingScroll();
  const el = host.value;
  window.removeEventListener('focus', onWindowFocus);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (el) {
    el.removeEventListener('wheel', onWheel, { capture: true });
    el.removeEventListener('pointerdown', onPointerDownCapture, { capture: true });
    el.removeEventListener('touchstart', onTouchStart, { capture: true });
    el.removeEventListener('touchmove', onTouchMove, { capture: true });
    el.removeEventListener('touchend', onTouchEnd, { capture: true });
    el.removeEventListener('touchcancel', onTouchCancel, { capture: true });
    el.removeEventListener('click', onClickCapture, { capture: true });
  }
  ro?.disconnect();
  offData?.dispose();
  offResize?.dispose();
  if (paneInfo && paneInfo.attached) detachSession(props.sessionId);
  unregisterPane(props.sessionId);
  try {
    term?.dispose();
  } catch {}
  term = null;
});

watch(
  () => props.active,
  (isActive) => {
    if (isActive) activate();
    else deactivate();
  }
);
</script>
