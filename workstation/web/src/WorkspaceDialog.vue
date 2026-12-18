<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal">
      <div class="modal-title">设置工作目录</div>
      <div class="hint">
        工作目录 = 工作区根目录（全局）：项目页按它扫描（此目录 + 它的 projects 子目录），新会话与需求派发默认也用它。
      </div>

      <label class="field">
        <span>工作目录（工作区根目录）</span>
        <input
          ref="cwdInput"
          v-model="cwd"
          placeholder="例如 D:\Codes"
          spellcheck="false"
          @keyup.enter="submit"
        />
      </label>
      <div v-if="error" class="hint">{{ error }}</div>

      <div class="section-title">最近使用</div>
      <div class="chips">
        <button
          v-for="d in recent"
          :key="d"
          class="chip"
          :class="{ on: cwd === d }"
          :title="d"
          @click="cwd = d"
        >
          {{ d }}
        </button>
        <span v-if="!recent.length" class="muted">（暂无）</span>
      </div>

      <div class="section-title">
        pi agent 历史目录 <span class="muted">~/.pi/agent/sessions</span>
      </div>
      <div class="pi-dirs">
        <button
          v-for="d in state.piDirs"
          :key="d.cwd"
          class="pi-dir"
          :class="{ on: cwd === d.cwd, missing: !d.exists }"
          :title="d.cwd"
          @click="cwd = d.cwd"
        >
          <span class="pi-cwd">{{ d.cwd }}</span>
          <span class="pi-meta">{{ d.count }} 个会话 · {{ fmtTime(d.lastUsedAt) }}</span>
        </button>
        <div v-if="state.piDirsLoading" class="muted">加载中…</div>
        <div v-else-if="!state.piDirs.length" class="muted">（未找到 pi 会话目录）</div>
      </div>

      <div class="modal-actions">
        <button class="btn" @click="$emit('close')">取消</button>
        <button class="btn primary" :disabled="!cwd.trim() || busy" @click="submit">
          {{ busy ? '保存中…' : '设为工作目录' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { state, setWorkspaceRoot, loadPiDirs, recentDirs } from './client.js';

const emit = defineEmits(['close']);

const cwd = ref('');
const busy = ref(false);
const error = ref('');
const cwdInput = ref(null);

const recent = computed(() => recentDirs());

function fmtTime(iso) {
  try {
    const d = new Date(iso);
    const diff = Date.now() - d.getTime();
    const day = 86400000;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < day) return `${Math.floor(diff / 3600000)} 小时前`;
    if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
    return d.toLocaleDateString('zh-CN');
  } catch {
    return '';
  }
}

function onKey(ev) {
  if (ev.key === 'Escape') emit('close');
}

onMounted(async () => {
  window.addEventListener('keydown', onKey);
  loadPiDirs();
  // 默认填当前工作区根目录；没配过才退回最近使用
  if (state.workspaceRoot) cwd.value = state.workspaceRoot;
  else if (recent.value[0]) cwd.value = recent.value[0];
  await nextTick();
  cwdInput.value?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});

async function submit() {
  const dir = cwd.value.trim();
  if (!dir || busy.value) return;
  error.value = '';
  busy.value = true;
  const res = await setWorkspaceRoot(dir);
  busy.value = false;
  if (!res || !res.ok) {
    error.value = (res && res.error) || '保存失败：服务未连接，稍后再试';
    return;
  }
  emit('close');
}
</script>
