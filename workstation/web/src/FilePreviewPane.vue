<template>
  <div class="file-preview-pane">
    <div class="files-head preview-head">
      <Icon name="file" :size="13" />
      <span class="preview-path" :title="relPath">{{ relPath }}</span>
      <span v-if="!loading && !error && !data.binary" class="file-size">{{ sizeText }}</span>
      <button class="btn tiny" title="复制完整路径" @click="copyPath">复制路径</button>
      <button class="btn tiny" title="用系统默认程序打开" @click="openFile">打开文件</button>
      <button class="btn tiny" :title="'返回日志（Esc）'" @click="$emit('close')">返回日志</button>
    </div>

    <div class="preview-body">
      <div v-if="loading" class="diff-state">加载中…</div>
      <div v-else-if="error" class="diff-state err">{{ error }}</div>
      <div v-else-if="data.binary" class="diff-state">二进制文件，不支持文本预览（可点右上「打开文件」）</div>
      <div v-else-if="!lines.length" class="diff-state">空文件</div>
      <div v-else class="diff-lines hl-code">
        <div v-for="(l, i) in lines" :key="i" class="diff-line">
          <span class="diff-no">{{ l.no }}</span>
          <span class="diff-text" v-html="l.html"></span>
        </div>
      </div>
      <div v-if="data.truncated" class="diff-trunc">文件过大，只显示前 1MB</div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { fetchProjectFile, showMessage } from './client.js';
import { languageOf, highlightLines, escapeHtml } from './syntax.js';

const props = defineProps({
  projectId: { type: String, required: true },
  relPath: { type: String, required: true },
  projectDir: { type: String, default: '' },
});

const emit = defineEmits(['close']);

const loading = ref(true);
const error = ref('');
const data = ref({});

const fullPath = computed(() => {
  const dir = String(props.projectDir || '').replace(/[\\/]+$/, '');
  const rel = String(props.relPath || '').replace(/\//g, '\\');
  return dir ? `${dir}\\${rel}` : rel;
});

const sizeText = computed(() => {
  const n = Number(data.value && data.value.size);
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
});

const rawText = computed(() => String((data.value && data.value.text) || '').replace(/\r\n?/g, '\n'));

const lines = computed(() => {
  const raw = rawText.value;
  if (!raw) return [];
  const arr = raw.split('\n');
  if (arr.length && arr[arr.length - 1] === '') arr.pop();
  // 语法着色（按扩展名猜语言；猜不到就只有 HTML 转义）
  const html = highlightLines(raw, languageOf(props.relPath));
  return arr.map((text, i) => ({ no: String(i + 1).padStart(4), text, html: html[i] ?? escapeHtml(text) }));
});

function copyPath() {
  navigator.clipboard
    ?.writeText(fullPath.value)
    .then(() => showMessage(`已复制：${fullPath.value}`))
    .catch(() => {});
}

function openFile() {
  const api = typeof window !== 'undefined' ? window.workstation : null;
  if (!api || typeof api.openPath !== 'function') return;
  api.openPath(props.relPath, props.projectDir).catch(() => {});
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  const res = await fetchProjectFile(props.projectId, props.relPath);
  if (res && res.error) error.value = res.error;
  else data.value = res || {};
  loading.value = false;
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>
