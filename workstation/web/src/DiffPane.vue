<template>
  <div class="file-preview-pane">
    <div class="files-head preview-head" :class="'chg-' + (data.label || 'modified')">
      <span class="chg-code">{{ data.code || 'M' }}</span>
      <span class="preview-path" :title="relPath">{{ relPath }}</span>
      <span v-if="!loading && !error && data.diff" class="diff-stat">
        <span class="stat-add">+{{ data.additions || 0 }}</span>
        <span class="stat-del">−{{ data.deletions || 0 }}</span>
      </span>
      <button class="btn tiny" title="复制完整路径" @click="copyPath">复制路径</button>
      <button class="btn tiny" title="用系统默认程序打开" @click="openFile">打开文件</button>
      <button class="btn tiny" :title="'返回日志（Esc）'" @click="$emit('close')">返回日志</button>
    </div>

    <div class="preview-body">
      <div v-if="loading" class="diff-state">加载中…</div>
      <div v-else-if="error" class="diff-state err">{{ error }}</div>
      <div v-else-if="data.binary" class="diff-state">二进制文件，不支持文本预览（可点右上「打开文件」）</div>
      <div v-else-if="!lines.length" class="diff-state">
        {{ data.note || '没有可显示的文本差异（可能是空文件、仅权限或换行符变化）' }}
      </div>
      <div v-else class="diff-lines hl-code">
        <div v-for="(l, i) in lines" :key="i" class="diff-line" :class="l.cls">
          <span class="diff-no">{{ l.oldNo }}{{ l.newNo }}</span>
          <span class="diff-text" v-html="l.html"></span>
        </div>
      </div>
      <div v-if="data.truncated" class="diff-trunc">差异过大，只显示前 512KB</div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { fetchProjectDiff, showMessage } from './client.js';
import { languageOf, highlightLine, escapeHtml } from './syntax.js';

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
  // 嵌套在父仓库里的项目，列表里的 relPath 是仓库根相对（带前缀），磁盘路径要用接口换算后的 projectPath
  const rel = String((data.value && data.value.projectPath) || props.relPath || '').replace(/\//g, '\\');
  return dir ? `${dir}\\${rel}` : rel;
});

/** unified diff 文本 → 展示行（区分 add/del/hunk/文件头 meta） */
function parseDiff(diffText) {
  const raw = String(diffText || '');
  if (!raw) return [];
  const out = [];
  let oldNo = 0;
  let newNo = 0;
  const pad = (n) => String(n).padStart(4);
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      out.push({ cls: 'meta', oldNo: pad(''), newNo: pad(''), text: line });
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
      }
      out.push({ cls: 'hunk', oldNo: pad(''), newNo: pad(''), text: line });
      continue;
    }
    if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename from') ||
      line.startsWith('rename to') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('\\')
    ) {
      out.push({ cls: 'meta', oldNo: pad(''), newNo: pad(''), text: line });
      continue;
    }
    if (line.startsWith('+')) {
      out.push({ cls: 'add', oldNo: pad(''), newNo: pad(newNo), text: line });
      newNo += 1;
      continue;
    }
    if (line.startsWith('-')) {
      out.push({ cls: 'del', oldNo: pad(oldNo), newNo: pad(''), text: line });
      oldNo += 1;
      continue;
    }
    out.push({ cls: 'ctx', oldNo: pad(oldNo), newNo: pad(newNo), text: line });
    oldNo += 1;
    newNo += 1;
  }
  return out;
}

/** 一行 diff 文本 → HTML：meta/hunk 原样转义；正文行把开头的 +/-/空格单独上色，其余做语法高亮 */
function lineToHtml(l, lang) {
  if (l.cls === 'meta' || l.cls === 'hunk') return escapeHtml(l.text);
  const sign = l.text.slice(0, 1);
  const rest = l.text.slice(1);
  return `<span class="diff-sign">${escapeHtml(sign)}</span>${highlightLine(rest, lang)}`;
}

const lines = computed(() => {
  const lang = languageOf(props.relPath);
  return parseDiff(data.value && data.value.diff).map((l) => ({ ...l, html: lineToHtml(l, lang) }));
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
  api.openPath((data.value && data.value.projectPath) || props.relPath, props.projectDir).catch(() => {});
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  const res = await fetchProjectDiff(props.projectId, props.relPath);
  if (res && res.error) error.value = res.error;
  else data.value = res || {};
  loading.value = false;
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>
