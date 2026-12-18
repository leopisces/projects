<template>
  <div class="modal-mask md-mask" @mousedown.self="emit('close')">
    <div class="md-modal" role="dialog" aria-modal="true" :aria-label="`Markdown 预览：${file}`">
      <header class="md-head">
        <Icon name="file" :size="13" />
        <span class="md-name" :title="file">{{ file }}</span>
        <span class="md-badge">Markdown 预览</span>
        <span v-if="!loading && !error" class="md-head-meta">{{ metaText }}</span>
        <span class="md-spacer"></span>
        <button
          type="button"
          class="btn tiny"
          :disabled="loading || !!error"
          :title="view === 'preview' ? '查看 Markdown 源码' : '返回渲染预览'"
          @click="toggleView"
        >
          <Icon :name="view === 'preview' ? 'file' : 'check'" :size="11" />{{ view === 'preview' ? '源码' : '预览' }}
        </button>
        <a class="btn tiny" :href="rawHref" target="_blank" rel="noopener" title="用浏览器新窗口打开原始文件">
          <Icon name="external" :size="11" />新窗口
        </a>
        <button type="button" class="btn tiny" title="关闭（Esc）" @click="emit('close')">
          <Icon name="close" :size="11" />关闭
        </button>
      </header>
      <div class="md-body">
        <div v-if="loading" class="diff-state">加载中…</div>
        <div v-else-if="error" class="diff-state err">{{ error }}</div>
        <div v-else-if="view === 'preview'" class="md-preview hl-code" v-html="html"></div>
        <pre v-else class="md-source">{{ text }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { evidenceUrl } from './client.js';
import { renderMarkdown } from './markdown.js';

const props = defineProps({
  taskId: { type: String, required: true },
  file: { type: String, required: true },
});

const emit = defineEmits(['close']);

const loading = ref(true);
const error = ref('');
const text = ref('');
const view = ref('preview');

const rawHref = computed(() => evidenceUrl(props.taskId, props.file));

/**
 * 相对路径的图片 / 链接 → 同一任务验收证据接口（证据目录里的截图等）；
 * 绝对外链、锚点保持原样（协议白名单由 markdown.js 的 safeUrl 兜底）。
 */
function resolveUrl(raw, kind) {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^(https?:|mailto:|tel:)/i.test(u) || u.startsWith('#')) return u;
  if (kind === 'image' && /^data:image\//i.test(u)) return u;
  const pathPart = u.split(/[?#]/)[0].replace(/\\/g, '/');
  const base = pathPart.split('/').pop() || '';
  if (!base) return u;
  let name = base;
  try {
    name = decodeURIComponent(base);
  } catch {}
  return evidenceUrl(props.taskId, name);
}

const html = computed(() => renderMarkdown(text.value, { resolveUrl }));

const metaText = computed(() => {
  const t = text.value || '';
  const lines = t ? t.split('\n').length : 0;
  const bytes = new TextEncoder().encode(t).length;
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  return `${lines} 行 · ${size}`;
});

function toggleView() {
  view.value = view.value === 'preview' ? 'source' : 'preview';
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  try {
    const res = await fetch(rawHref.value, { cache: 'no-store' });
    if (!res.ok) {
      let msg = `加载失败（HTTP ${res.status}）`;
      try {
        const j = await res.json();
        if (j && j.error) msg = j.error;
      } catch {}
      error.value = msg;
      return;
    }
    text.value = await res.text();
  } catch (err) {
    error.value = `加载失败：${String((err && err.message) || err)}`;
  } finally {
    loading.value = false;
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>
