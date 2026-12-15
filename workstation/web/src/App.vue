<template>
  <div class="app">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-logo">▚</div>
        <div class="brand-text">
          <div class="brand-title">Workstation</div>
          <div class="brand-sub" :class="{ online: state.connected }">
            {{ state.connected ? '● 已连接' : '○ 连接中…' }}
          </div>
        </div>
      </div>

      <button class="new-btn" @click="onQuickCreate">＋ 新建会话</button>
      <button class="link-btn" @click="showNew = true">选目录 / 自定义…</button>

      <div class="session-list">
        <div v-for="g in groups" :key="g.key" class="session-group">
          <button class="group-title" :title="g.key" @click="toggleGroup(g.key)">
            <span class="group-arrow" :class="{ collapsed: isCollapsed(g.key) }">▾</span>
            <span class="group-label">{{ g.label }}</span>
            <span class="group-count">{{ g.sessions.length }}</span>
          </button>
          <template v-if="!isCollapsed(g.key)">
            <div
              v-for="s in g.sessions"
              :key="s.id"
              class="session-item"
              :class="{ active: s.id === state.activeId }"
              @click="selectSession(s.id)"
            >
              <span class="dot" :class="{ on: s.alive }" :title="s.alive ? '终端运行中' : '未启动'"></span>
              <div class="session-meta">
                <div class="session-name" :title="s.name">{{ s.name }}</div>
                <div class="session-cwd" :title="s.cwd">{{ s.cwd }}</div>
              </div>
              <button class="icon-btn" title="删除会话" @click.stop="removeSession(s)">✕</button>
            </div>
          </template>
        </div>
        <div v-if="!state.sessions.length" class="empty-list">
          还没有会话<br />点上面「新建会话」起一个 cmd
        </div>
      </div>

      <div class="sidebar-foot">本地 · 仅监听 127.0.0.1</div>
    </aside>

    <main class="main">
      <header v-if="active" class="topbar">
        <div class="topbar-info">
          <div class="topbar-name" :title="active.name">{{ active.name }}</div>
          <div class="topbar-cwd" :title="active.cwd">{{ active.cwd }}</div>
        </div>
        <div class="topbar-actions">
          <button
            class="btn"
            :disabled="!state.connected"
            title="在当前终端里输入 pi 并回车"
            @click="launchPi(active.id)"
          >
            启动 pi
          </button>
          <button
            class="btn"
            :disabled="!state.connected"
            title="结束当前 cmd，用同一目录重新起一个"
            @click="restartSession(active.id)"
          >
            重启终端
          </button>
          <button class="btn" @click="renameTarget = active">重命名</button>
          <button class="btn danger" @click="removeSession(active)">删除</button>
        </div>
      </header>

      <div class="terminals">
        <div v-if="!active" class="empty-main">
          <div class="empty-title">Workstation</div>
          <div class="empty-sub">点「新建会话」直接起一个 pi，主题会自动总结</div>
          <button class="new-btn big" @click="onQuickCreate">＋ 新建会话</button>
          <button class="link-btn" @click="showNew = true">选目录 / 自定义…</button>
        </div>
        <TerminalPane
          v-for="id in state.openIds"
          v-show="id === state.activeId"
          :key="id"
          :session-id="id"
          :active="id === state.activeId"
        />
      </div>

      <div v-if="state.message" class="toast">{{ state.message }}</div>
    </main>

    <NewSessionDialog v-if="showNew" @close="showNew = false" />
    <RenameDialog v-if="renameTarget" :session="renameTarget" @close="renameTarget = null" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import TerminalPane from './TerminalPane.vue';
import NewSessionDialog from './NewSessionDialog.vue';
import RenameDialog from './RenameDialog.vue';
import {
  state,
  initClient,
  selectSession,
  deleteSession,
  restartSession,
  launchPi,
  quickCreateSession,
  showMessage,
} from './client.js';

const showNew = ref(false);
const renameTarget = ref(null);

const active = computed(() => state.sessions.find((s) => s.id === state.activeId) || null);

/* ---------- 侧栏：按创建日期分组 ---------- */
const COLLAPSE_KEY = 'workstation.collapsedDays';

function dayKeyFromDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dayKey(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '0000-00-00' : dayKeyFromDate(d);
}

function dayLabel(key) {
  const now = new Date();
  const todayKey = dayKeyFromDate(now);
  const yestKey = dayKeyFromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (key === todayKey) return '今天';
  if (key === yestKey) return '昨天';
  const [y, m, d] = key.split('-');
  return y === String(now.getFullYear()) ? `${m}-${d}` : `${y}-${m}-${d}`;
}

const groups = computed(() => {
  const map = new Map();
  for (const s of state.sessions) {
    const key = dayKey(s.createdAt);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  }
  return [...map.keys()]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((key) => ({
      key,
      label: dayLabel(key),
      sessions: map
        .get(key)
        .slice()
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
    }));
});

const collapsed = reactive(loadCollapsed());

function loadCollapsed() {
  try {
    const arr = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function isCollapsed(key) {
  return collapsed.has(key);
}

function toggleGroup(key) {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed]));
  } catch {}
}

function removeSession(session) {
  if (session) deleteSession(session.id);
}

async function onQuickCreate() {
  const session = await quickCreateSession();
  if (!session) showMessage('创建失败：服务未连接，稍后再试');
}

function preventFileNavigation(ev) {
  // 拖到窗口其它区域时也阻止 Electron 直接导航到该文件（页面被替掉）
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
}

onMounted(() => {
  initClient();
  window.addEventListener('dragover', preventFileNavigation);
  window.addEventListener('drop', preventFileNavigation);
});

onBeforeUnmount(() => {
  window.removeEventListener('dragover', preventFileNavigation);
  window.removeEventListener('drop', preventFileNavigation);
});
</script>
