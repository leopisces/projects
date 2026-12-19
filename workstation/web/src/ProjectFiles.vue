<template>
  <div class="files-panel">
    <div class="files-head">
      <Icon name="folder" :size="13" />
      <span class="files-title">文件</span>
      <span
        class="files-root"
        :class="{ active: !selectedDir }"
        :title="rootTip"
        @click="resetTarget"
        >{{ rootName }}</span
      >
      <button class="files-tool" title="新建文件" aria-label="新建文件" @click="startCreate('file')">
        <Icon name="file-plus" :size="14" />
      </button>
      <button class="files-tool" title="新建文件夹" aria-label="新建文件夹" @click="startCreate('dir')">
        <Icon name="folder-plus" :size="14" />
      </button>
      <button class="btn tiny" title="刷新文件树" @click="refresh">刷新</button>
    </div>
    <!-- 点空白处取消选中（新建回到项目根目录） -->
    <div class="files-list" @click.self="resetTarget">
      <div v-if="loadingRoot" class="files-state">加载中…</div>
      <div v-else-if="error" class="files-state err">{{ error }}</div>
      <div v-else-if="!rows.length" class="files-state">空目录</div>
      <template v-for="r in rows" :key="r.__create ? '__create__' : r.path">
        <!-- 新建输入行：插到选中目录的第一个子项位置（和 VSCode 一样在选中目录下建） -->
        <div v-if="r.__create" class="file-new" :style="{ paddingLeft: 8 + r.depth * 14 + 'px' }">
          <div class="file-new-row">
            <span class="file-arrow">
              <Icon :name="creating.type === 'dir' ? 'folder' : 'file'" :size="12" />
            </span>
            <input
              ref="createEl"
              v-model="createName"
              class="file-new-input"
              :placeholder="creating.type === 'dir' ? '文件夹名…' : '文件名…'"
              spellcheck="false"
              aria-label="新建条目的名称"
              @keydown.enter.prevent.stop="submitCreate"
              @keydown.esc.prevent.stop="cancelCreate"
            />
          </div>
          <div v-if="createError" class="file-new-err">{{ createError }}</div>
        </div>
        <div
          v-else
          class="file-row"
          :class="[
            r.type === 'dir' ? 'dir' : '',
            r.label ? 'chg-' + r.label : '',
            r.type === 'dir' && r.path === selectedDir ? 'target' : '',
          ]"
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
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import Icon from './Icon.vue';
import { createProjectEntry, fetchProjectTree, showMessage } from './client.js';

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
/** 选中的目录（项目内相对路径，'' = 项目根）；新建就建在它下面（和 VSCode 一样） */
const selectedDir = ref('');
/** 新建行：null = 未打开；{ type:'file'|'dir' }（建在 selectedDir 下） */
const creating = ref(null);
const createName = ref('');
const createError = ref('');
const createBusy = ref(false);
const createEl = ref(null);

const rootName = computed(() => {
  const d = String(props.projectDir || '').replace(/[\\/]+$/, '');
  const parts = d.split(/[\\/]/);
  return parts[parts.length - 1] || d;
});

const rootTip = computed(() => {
  const base = String(props.projectDir || '').replace(/[\\/]+$/, '');
  return selectedDir.value ? `${base}（点一下选中项目根目录）` : `${base}（当前新建位置：项目根目录）`;
});

function parentOf(rel) {
  const i = String(rel || '').lastIndexOf('/');
  return i > 0 ? rel.slice(0, i) : '';
}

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
    // 折叠后如果选中的目录还在它里面，退回上一级（别把文件建到看不见的目录里）
    if (selectedDir.value === entry.path || selectedDir.value.startsWith(entry.path + '/')) {
      selectedDir.value = parentOf(entry.path);
    }
    return;
  }
  expanded.add(entry.path);
  selectedDir.value = entry.path;
  if (!entriesByDir[entry.path]) await loadDir(entry.path);
}

function onRow(r) {
  if (r.type === 'dir') {
    toggleDir(r);
    return;
  }
  // 点文件：选中它所在的目录（新建就建在它旁边，和 VSCode 一致）
  selectedDir.value = parentOf(r.path);
  emit('open', r.path);
}

/** 回到项目根目录（点根目录名或列表空白处） */
function resetTarget() {
  selectedDir.value = '';
  createError.value = '';
}

/** 按展开状态抳平成可见行（每行带缩进层级）；新建输入行按树位置插进去 */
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
  if (creating.value) {
    const dir = selectedDir.value;
    if (!dir) {
      out.splice(0, 0, { __create: true, depth: 0 });
    } else {
      const i = out.findIndex((r) => r.path === dir);
      if (i >= 0) out.splice(i + 1, 0, { __create: true, depth: out[i].depth + 1 });
      else out.splice(0, 0, { __create: true, depth: 0 });
    }
  }
  return out;
});

function startCreate(type) {
  creating.value = { type };
  createName.value = '';
  createError.value = '';
  nextTick(() => {
    if (createEl.value) createEl.value.focus();
  });
}

function cancelCreate() {
  creating.value = null;
  createName.value = '';
  createError.value = '';
}

/** 展开 dir 的所有祖先并刷新 dir 的列表（新建成功后让新条目立刻可见） */
async function revealDir(dir) {
  if (!dir) {
    await loadDir('');
    return;
  }
  const parts = dir.split('/');
  let cur = '';
  for (let i = 0; i < parts.length; i++) {
    cur = cur ? `${cur}/${parts[i]}` : parts[i];
    expanded.add(cur);
    if (i < parts.length - 1 && !entriesByDir[cur]) await loadDir(cur);
  }
  await loadDir(dir);
}

async function submitCreate() {
  if (createBusy.value || !creating.value) return;
  const name = createName.value.trim();
  if (!name) return;
  if (name.includes('/') || name.includes('\\')) {
    createError.value = '名称不能包含路径分隔符';
    return;
  }
  const type = creating.value.type;
  const dir = selectedDir.value;
  createBusy.value = true;
  createError.value = '';
  const res = await createProjectEntry({ id: props.projectId, dir, name, type });
  createBusy.value = false;
  if (!res || res.error) {
    createError.value = (res && res.error) || '新建失败';
    return;
  }
  creating.value = null;
  createName.value = '';
  await revealDir(dir);
  showMessage(`${type === 'dir' ? '已新建文件夹' : '已新建文件'}：${res.path}`);
  if (type === 'file') emit('open', res.path);
}

async function refresh() {
  creating.value = null;
  selectedDir.value = '';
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
