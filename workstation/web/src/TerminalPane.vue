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
import { terminalClipboardKey } from './terminal-clipboard.js';
import { wheelInputs } from './terminal-wheel.js';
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
 * 不会把滚轮当鼠标事件报给 pi；xterm 默认把备用屏里的滚轮转成方向键发给 pi，pi 视口根本不滚。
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

function onWheel(ev) {
  if (!term) return;
  const buf = term.buffer.active;
  const alt = buf.type === 'alternate';
  const mouseOn = term.modes.mouseTrackingMode !== 'none';
  const piSession = isPiSession();
  // pi 会话且 xterm 没开鼠标上报：滚轮归我们管（发 SGR 滚轮序列）。
  // 备用屏（pi fullscreen）或普通屏但无滚动历史（baseY===0）都算；普通屏且有 scrollback（baseY>0，
  // 如 pi 的 regular TUI 模式）交给 xterm 原生滚轮。
  const piScreen = piSession && !mouseOn && (alt || buf.baseY === 0);
  // 其它「备用屏 + 鼠标上报」的 TUI 兜底转 PageUp/PageDown；
  // pi 如果真开了鼠标上报，xterm 自己就会把滚轮当鼠标事件报给它，不要拦。
  const pageFallback = alt && mouseOn && !piSession;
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
