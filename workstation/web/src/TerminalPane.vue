<template>
  <div
    ref="host"
    class="term-pane"
    :class="{ 'drag-over': dragOver }"
    @dragenter.prevent.stop="onDragEnter"
    @dragover.prevent.stop="onDragOver"
    @dragleave.prevent.stop="onDragLeave"
    @drop.prevent.stop="onDrop"
  ></div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { registerPane, unregisterPane, attach, sendInput, sendResize } from './client.js';
import { formatDroppedPaths } from './drop.js';

const props = defineProps({
  sessionId: { type: String, required: true },
  active: { type: Boolean, default: false },
});

const THEME = {
  background: '#1e1e1e',
  foreground: '#d4d4d4',
  cursor: '#ffffff',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5',
};

const host = ref(null);
let term = null;
let fit = null;
let ro = null;
let offData = null;
let offResize = null;

/* ---------- 拖文件到终端：把路径插入输入行 ---------- */
const dragOver = ref(false);
let dragDepth = 0;

function droppedPaths(ev) {
  const files = ev.dataTransfer ? Array.from(ev.dataTransfer.files || []) : [];
  const api = typeof window !== 'undefined' ? window.workstation : null;
  return files.map((f) => {
    let p = '';
    try {
      p = api && api.getPathForFile ? api.getPathForFile(f) : '';
    } catch {}
    return p || f.name || '';
  });
}

function onDragEnter(ev) {
  const types = ev.dataTransfer ? Array.from(ev.dataTransfer.types || []) : [];
  if (!types.includes('Files')) return;
  dragDepth += 1;
  dragOver.value = true;
}

function onDragOver(ev) {
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOver.value = false;
}

function onDrop(ev) {
  dragDepth = 0;
  dragOver.value = false;
  const paths = droppedPaths(ev);
  if (!paths.length) return;
  const text = formatDroppedPaths(paths);
  if (!text) return;
  sendInput(props.sessionId, text);
  term?.focus();
}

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

onMounted(() => {
  term = new Terminal({
    fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
    fontSize: 14,
    lineHeight: 1.2,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  term.open(host.value);
  installClipboard();
  offData = term.onData((data) => sendInput(props.sessionId, data));
  offResize = term.onResize(({ cols, rows }) => sendResize(props.sessionId, cols, rows));
  registerPane(props.sessionId, { term, fit, doFit });

  ro = new ResizeObserver(() => {
    if (props.active) doFit();
  });
  ro.observe(host.value);

  if (props.active) activate();
});

onBeforeUnmount(() => {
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
