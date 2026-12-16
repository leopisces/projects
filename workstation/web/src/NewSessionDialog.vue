<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal">
      <div class="modal-title">新建会话</div>

      <label class="field">
        <span>会话名称</span>
        <input
          v-model="name"
          :placeholder="autostartPi ? '留空则自动总结主题' : '留空则用目录名'"
          maxlength="80"
          @keyup.enter="submit"
        />
      </label>

      <label class="field">
        <span>工作目录（cmd 的起始目录）</span>
        <input
          ref="cwdInput"
          v-model="cwd"
          placeholder="例如 D:\Codes"
          spellcheck="false"
          @keyup.enter="submit"
        />
      </label>
      <div v-if="error" class="hint">{{ error }}</div>

      <label class="check">
        <input v-model="autostartPi" type="checkbox" />
        <span>创建后直接启动 pi（主题自动总结）</span>
      </label>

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
          {{ busy ? '创建中…' : '创建并打开' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { state, createSession, loadPiDirs, recentDirs } from './client.js';

const emit = defineEmits(['close']);

const name = ref('');
const cwd = ref('');
const busy = ref(false);
const error = ref('');
const cwdInput = ref(null);
const autostartPi = ref(localStorage.getItem('workstation.autostartPi') !== '0');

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
  // 默认填当前工作区根目录（「工作目录」= 全局配置，项目页按它扫描）；没配过才退回最近使用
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
  const session = await createSession({
    name: name.value,
    cwd: dir,
    autostart: autostartPi.value ? 'pi' : undefined,
  });
  busy.value = false;
  if (!session) {
    error.value = '创建失败：服务未连接，稍后再试';
    return;
  }
  try {
    localStorage.setItem('workstation.autostartPi', autostartPi.value ? '1' : '0');
  } catch {}
  emit('close');
}
</script>
