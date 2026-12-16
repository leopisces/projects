<template>
  <div class="files-panel">
    <div class="files-head">
      <Icon name="folder" :size="13" />
      <span class="files-title">文件</span>
      <span class="files-root" :title="projectDir">{{ rootName }}</span>
      <button class="btn tiny" title="刷新文件树" @click="refresh">刷新</button>
    </div>
    <div class="files-list">
      <div v-if="loadingRoot" class="files-state">加载中…</div>
      <div v-else-if="error" class="files-state err">{{ error }}</div>
      <div v-else-if="!rows.length" class="files-state">空目录</div>
      <div
        v-for="r in rows"
        :key="r.path"
        class="file-row"
        :class="[r.type === 'dir' ? 'dir' : '', r.label ? 'chg-' + r.label : '']"
        :style="{ paddingLeft: 8 + r.depth * 14 + 'px' }"
        :title="r.path"
        @click="onRow(r)"
      >
        <span class="file-arrow">
          <Icon
            v-if="r.type === 'dir'"
            name="chevron"
            :size="11"
            class="group-arrow"
            :class="{ collapsed: !expanded.has(r.path) }"
          />
          <Icon v-else name="file" :size="12" />
        </span>
        <span class="file-name">{{ r.name }}</span>
        <span v-if="r.code" class="chg-code file-chg">{{ r.code }}</span>
        <span v-else-if="r.type === 'dir' && r.changed" class="file-dot" title="目录内有改动"></span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import Icon from './Icon.vue';
import { fetchProjectTree } from './client.js';

const props = defineProps({
  projectId: { type: String, required: true },
  projectDir: { type: String, default: '' },
});

const emit = defineEmits(['open']);

/** 已加载的目录内容：relDir -> entries[] */
const entriesByDir = reactive({});
const expanded = reactive(new Set());
const loadingDirs = reactive(new Set());
const loadingRoot = ref(true);
const error = ref('');

const rootName = computed(() => {
  const d = String(props.projectDir || '').replace(/[\\/]+$/, '');
  const parts = d.split(/[\\/]/);
  return parts[parts.length - 1] || d;
});

async function loadDir(rel) {
  if (loadingDirs.has(rel)) return;
  loadingDirs.add(rel);
  const res = await fetchProjectTree(props.projectId, rel);
  loadingDirs.delete(rel);
  if (res && res.error) {
    if (rel === '') error.value = res.error;
    if (!entriesByDir[rel]) entriesByDir[rel] = [];
    return;
  }
  error.value = '';
  entriesByDir[rel] = Array.isArray(res.entries) ? res.entries : [];
}

async function toggleDir(entry) {
  if (expanded.has(entry.path)) {
    expanded.delete(entry.path);
    return;
  }
  expanded.add(entry.path);
  if (!entriesByDir[entry.path]) await loadDir(entry.path);
}

function onRow(r) {
  if (r.type === 'dir') toggleDir(r);
  else emit('open', r.path);
}

/** 按展开状态抳平成可见行（每行带缩进层级） */
const rows = computed(() => {
  const out = [];
  const walk = (dir, depth) => {
    const list = entriesByDir[dir];
    if (!list) return;
    for (const e of list) {
      out.push({ ...e, depth });
      if (e.type === 'dir' && expanded.has(e.path)) walk(e.path, depth + 1);
    }
  };
  walk('', 0);
  return out;
});

async function refresh() {
  for (const k of Object.keys(entriesByDir)) delete entriesByDir[k];
  expanded.clear();
  loadingRoot.value = true;
  await loadDir('');
  loadingRoot.value = false;
}

onMounted(async () => {
  await loadDir('');
  loadingRoot.value = false;
});
</script>
