<template>
  <div ref="host" class="term-pane"></div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { registerPane, unregisterPane, attach, sendInput, sendResize } from './client.js';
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

/* ---------- 滚轮：备用屏 TUI 里转成 PageUp/PageDown 翻页 ----------
 * pi 在 Workstation 里固定跑 `--tui-mode regular`（不进备用屏，输出直接落 xterm scrollback，滚轮原生逐行滚），
 * 正常情况不会走到这里。只有真的进了备用屏、又开了鼠标上报（如其他 TUI 应用/将来 ConPTY 不再浇 ?1049h
 * 时的 fullscreen pi）：滚轮会被 xterm 编译成 SGR 鼠标序列写回 pty，但 ConPTY 输入侧会丢掉鼠标序列 →
 * 没反应。此时拦下 wheel，按每 100px 发 PageUp（\x1b[5~）/ PageDown（\x1b[6~）。 */
let wheelAcc = 0;
let wheelLast = 0;

function onWheel(ev) {
  if (!term) return;
  const buf = term.buffer.active;
  if (buf.type !== 'alternate') return;
  if (term.modes.mouseTrackingMode === 'none') return;
  ev.preventDefault();
  ev.stopPropagation();
  const unit = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 800 : 1;
  const dy = ev.deltaY * unit;
  if (!dy) return;
  const now = performance.now();
  if (now - wheelLast > 250) wheelAcc = 0;
  wheelLast = now;
  wheelAcc += dy;
  const STEP = 100; // 滚一格 ≈ 100px → 翻一页
  while (Math.abs(wheelAcc) >= STEP) {
    sendInput(props.sessionId, wheelAcc < 0 ? '\x1b[5~' : '\x1b[6~');
    wheelAcc -= Math.sign(wheelAcc) * STEP;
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
  offResize = term.onResize(({ cols, rows }) => sendResize(props.sessionId, cols, rows));
  registerPane(props.sessionId, { term, fit, doFit });

  ro = new ResizeObserver(() => {
    if (props.active) doFit();
  });
  ro.observe(host.value);

  host.value.addEventListener('wheel', onWheel, { passive: false, capture: true });

  if (props.active) activate();
});

onBeforeUnmount(() => {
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
