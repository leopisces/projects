<template>
  <div ref="host" class="term-pane"></div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { registerPane, unregisterPane, attach, sendInput, sendResize, state } from './client.js';
import { stripTerminalColorReplies } from './terminal-replies.js';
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
    doFit();
    attach(props.sessionId);
    term?.focus();
  });
}

function installClipboard() {
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key.toLowerCase();
    if (mod && key === 'c') {
      if (ev.shiftKey || term.hasSelection()) {
        const sel = term.getSelection();
        if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
        return false;
      }
      return true; // 没有选中时 Ctrl+C 照常发给终端
    }
    if (mod && key === 'v') {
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
 * pi 在 Workstation 里跑 fullscreen（见 server/pty.js piCommandLine）：它自己维护一屏记录，滚轮本靠鼠标事件；
 * 但 ConPTY 会把 SGR 鼠标序列吃掉、输出侧又把 `?1049h`/鼠标模式浇掉（xterm 停在普通屏、baseY=0、mouseMode=none）。
 * 所以对 pi 会话且无滚动历史时，把滚轮转成 F9/F10 按键：
 * pi keybindings.json 已配 `tui.altScreen.lineUp:[f9]` / `lineDown:[f10]`（\x1b[20~ / \x1b[21~，ConPTY 能送到）。
 * 每格滚轮（100px）发 3 下 → 滚动 3 行。非 pi 会话 / 已有 scrollback 的场景保持 xterm 原生滚轮。
 * 备用屏 + 鼠标上报的通用兑底仍保留：转 PageUp/PageDown。 */
const WHEEL_STEP_PX = 100;
const PI_WHEEL_LINES = 3;
const KEY_F9 = '\x1b[20~';
const KEY_F10 = '\x1b[21~';
let wheelAcc = 0;
let wheelLast = 0;

function isPiSession() {
  const s = state.sessions.find((x) => x.id === props.sessionId);
  return !!(s && s.launch === 'pi');
}

function onWheel(ev) {
  if (!term) return;
  const buf = term.buffer.active;
  const alt = buf.type === 'alternate';
  const mouseOn = term.modes.mouseTrackingMode !== 'none';
  const piScreen = !alt && !mouseOn && isPiSession() && buf.baseY === 0;
  if (!piScreen && !(alt && mouseOn)) return;
  ev.preventDefault();
  ev.stopPropagation();
  const unit = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 800 : 1;
  const dy = ev.deltaY * unit;
  if (!dy) return;
  const now = performance.now();
  if (now - wheelLast > 250) wheelAcc = 0;
  wheelLast = now;
  wheelAcc += dy;
  while (Math.abs(wheelAcc) >= WHEEL_STEP_PX) {
    const up = wheelAcc < 0;
    if (piScreen) sendInput(props.sessionId, (up ? KEY_F9 : KEY_F10).repeat(PI_WHEEL_LINES));
    else sendInput(props.sessionId, up ? '\x1b[5~' : '\x1b[6~');
    wheelAcc -= Math.sign(wheelAcc) * WHEEL_STEP_PX;
  }
}

onMounted(() => {
  term = new Terminal({
    fontFamily: XTERM_FONT_FAMILY,
    fontSize: 14,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 5000,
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
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      sendResize(props.sessionId, cols, rows);
    }, 200);
  };
  offResize = term.onResize(({ cols, rows }) => queueResize(cols, rows));
  registerPane(props.sessionId, { term, fit, doFit });

  ro = new ResizeObserver(() => {
    if (props.active) doFit();
  });
  ro.observe(host.value);

  host.value.addEventListener('wheel', onWheel, { passive: false, capture: true });

  if (props.active) activate();
});

onBeforeUnmount(() => {
  if (resizeTimer) clearTimeout(resizeTimer);
  host.value?.removeEventListener('wheel', onWheel, { capture: true });
  ro?.disconnect();
  offData?.dispose();
  offResize?.dispose();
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
  }
);
</script>
