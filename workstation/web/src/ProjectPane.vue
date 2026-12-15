<template>
  <div ref="host" class="term-pane project-pane"></div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { registerProjectPane, unregisterProjectPane, state } from './client.js';
import { createFileLinkProvider } from './file-links.js';
import { XTERM_THEME, XTERM_FONT_FAMILY } from './xterm-theme.js';

const props = defineProps({
  projectId: { type: String, required: true },
  active: { type: Boolean, default: false },
});

const host = ref(null);
let term = null;
let fit = null;
let ro = null;

function doFit() {
  if (!host.value || host.value.clientWidth === 0 || host.value.clientHeight === 0) return;
  try {
    fit.fit();
  } catch {}
}

onMounted(() => {
  term = new Terminal({
    fontFamily: XTERM_FONT_FAMILY,
    fontSize: 13,
    lineHeight: 1.2,
    disableStdin: true,
    cursorBlink: false,
    scrollback: 5000,
    theme: XTERM_THEME,
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  term.open(host.value);
  term.registerLinkProvider(
    createFileLinkProvider(term, (rawPath) => {
      const api = typeof window !== 'undefined' ? window.workstation : null;
      if (!api || typeof api.openPath !== 'function') return;
      const project = state.projects.find((p) => p.id === props.projectId);
      api.openPath(rawPath, (project && project.dir) || '').catch(() => {});
    })
  );

  registerProjectPane(props.projectId, {
    term,
    doFit,
    reset: () => term.reset(),
  });

  ro = new ResizeObserver(() => {
    if (props.active) doFit();
  });
  ro.observe(host.value);
  if (props.active) nextTick(() => doFit());
});

onBeforeUnmount(() => {
  ro?.disconnect();
  unregisterProjectPane(props.projectId);
  try {
    term?.dispose();
  } catch {}
  term = null;
});

watch(
  () => props.active,
  (isActive) => {
    if (isActive) nextTick(() => doFit());
  }
);
</script>
