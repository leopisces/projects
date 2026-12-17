<template>
  <div class="tasks-view">
    <div class="tasks-column">
      <header class="tasks-head">
        <div>
          <h1 class="tasks-title">需求调度</h1>
          <p class="tasks-sub">贴一条或多条需求，每条会自动开一个 pi 会话去完成、验证并提交；受阻时会停下来等你接手。</p>
        </div>
      </header>

      <section class="composer">
        <textarea
          ref="inputEl"
          v-model="draft"
          class="composer-input"
          rows="2"
          spellcheck="false"
          placeholder="把需求贴在这里…  多条需求之间空一行，或写成列表（1. / -）"
          @input="autoGrow"
          @keydown="onKeydown"
        ></textarea>
        <div class="composer-bar">
          <div class="composer-opts">
            <label class="target-select" :title="targetCwd">
              <Icon name="folder" :size="12" />
              <select v-model="targetCwd" aria-label="目标目录">
                <option v-for="t in targets" :key="t.cwd" :value="t.cwd">{{ t.label }}</option>
              </select>
              <Icon name="chevron" :size="11" class="select-arrow" />
            </label>
            <button
              type="button"
              class="opt-toggle"
              :class="{ on: autoCommit }"
              role="checkbox"
              :aria-checked="autoCommit"
              title="验证通过后由子会话自动 git commit + push"
              @click="autoCommit = !autoCommit"
            >
              <span class="opt-box"><Icon v-if="autoCommit" name="check" :size="10" /></span>
              <span>验证通过后自动提交推送</span>
            </button>
          </div>
          <div class="composer-actions">
            <span class="composer-hint">Ctrl + Enter</span>
            <button class="btn primary composer-send" :disabled="!canSubmit" @click="submit">
              <Icon name="send" :size="13" />{{ submitLabel }}
            </button>
          </div>
        </div>
      </section>

      <div class="tasks-toolbar">
        <div class="task-filters" role="tablist">
          <button
            v-for="f in filters"
            :key="f.key"
            type="button"
            class="task-filter"
            :class="{ active: filter === f.key }"
            @click="filter = f.key"
          >
            {{ f.label }}<span class="task-filter-n">{{ f.count }}</span>
          </button>
        </div>
        <span class="tasks-hint">最多 {{ state.taskMax }} 条并行 · 同目录串行</span>
      </div>

      <div v-if="visibleTasks.length" class="task-list">
        <article
          v-for="t in visibleTasks"
          :key="t.id"
          class="task-card"
          :class="['st-' + t.status, { attention: isAttention(t) }]"
        >
          <div class="task-top">
            <span class="task-status"><i class="task-dot"></i>{{ statusLabel(t.status) }}</span>
            <span class="task-target" :title="t.cwd">{{ projectLabel(t) }}</span>
            <span class="task-time" :title="fullTime(t.createdAt)">{{ fmtClock(t.createdAt) }}</span>
            <button
              v-if="t.status !== 'running' && t.status !== 'queued'"
              class="icon-btn task-del"
              title="移除记录（不影响会话）"
              @click="dismissTask(t.id)"
            >
              <Icon name="close" :size="11" />
            </button>
          </div>

          <p
            class="task-text"
            :class="{ 'clamp-3': !isExpanded(t.id) }"
            @click="toggleExpand(t.id)"
          >{{ t.text }}</p>

          <div
            v-if="resultBody(t)"
            class="task-block"
            :class="'blk-' + t.status"
            @click="toggleExpand(t.id)"
          >
            <div class="task-block-title">
              <Icon :name="t.status === 'done' ? 'check' : 'alert'" :size="11" />{{ resultTitle(t.status) }}
            </div>
            <div class="task-block-body" :class="{ 'clamp-4': !isExpanded(t.id) }">{{ resultBody(t) }}</div>
          </div>

          <div v-if="t.git && t.git.isRepo" class="task-git" :class="{ warn: !t.git.clean }">
            <Icon :name="t.git.clean ? 'check' : 'alert'" :size="11" />
            <span>{{ gitText(t) }}</span>
          </div>

          <div v-if="t.sessionId || t.status === 'queued' || durationLabel(t)" class="task-foot">
            <button
              v-if="t.sessionId && sessionExists(t.sessionId)"
              class="btn task-open"
              :class="{ primary: isAttention(t) }"
              @click="openTaskSession(t)"
            >
              <Icon name="terminal" :size="12" />打开会话
            </button>
            <span v-else-if="t.sessionId" class="task-note">会话已删除</span>
            <span v-else-if="t.status === 'queued'" class="task-note">排队中，前面任务结束后自动开始</span>
            <span class="task-dur">{{ durationLabel(t) }}</span>
          </div>
        </article>
      </div>

      <div v-else class="task-empty">
        <div class="task-empty-badge"><Icon name="list" :size="22" /></div>
        <div class="task-empty-title">{{ emptyTitle }}</div>
        <p class="task-empty-sub">{{ emptySub }}</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { state, submitTasks, openTaskSession, dismissTask } from './client.js';
import { splitRequirements, parseRequirementItem } from './task-input.js';

const draft = ref('');
const inputEl = ref(null);
const filter = ref('all');
const expanded = ref(new Set());
const nowTick = ref(Date.now());
const submitting = ref(false);

const TARGET_KEY = 'workstation.taskTarget';
const AUTO_COMMIT_KEY = 'workstation.taskAutoCommit';
const targetCwd = ref(localStorage.getItem(TARGET_KEY) || '');
const autoCommit = ref(localStorage.getItem(AUTO_COMMIT_KEY) !== '0');

function shortDir(p) {
  const parts = String(p || '')
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/);
  if (parts.length <= 2) return p;
  return `…\\${parts.slice(-2).join('\\')}`;
}

const targets = computed(() => {
  const list = [];
  const seen = new Set();
  const add = (cwd, label) => {
    if (!cwd) return;
    const key = String(cwd).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ cwd, label });
  };
  if (state.workspaceRoot) add(state.workspaceRoot, `工作目录 · ${shortDir(state.workspaceRoot)}`);
  for (const p of state.projects) {
    if (!p || !p.dir) continue;
    add(p.dir, p.name || shortDir(p.dir));
  }
  if (targetCwd.value && !seen.has(String(targetCwd.value).toLowerCase())) {
    add(targetCwd.value, shortDir(targetCwd.value));
  }
  return list;
});

watch(
  () => state.workspaceRoot,
  (root) => {
    if (!targetCwd.value && root) targetCwd.value = root;
  },
  { immediate: true }
);

watch(targetCwd, (v) => {
  try {
    if (v) localStorage.setItem(TARGET_KEY, v);
  } catch {}
});

watch(autoCommit, (v) => {
  try {
    localStorage.setItem(AUTO_COMMIT_KEY, v ? '1' : '0');
  } catch {}
});

const parsed = computed(() =>
  splitRequirements(draft.value)
    .map((block) => parseRequirementItem(block, state.projects, targetCwd.value))
    .filter((x) => x.text)
);

const canSubmit = computed(
  () => state.connected && !submitting.value && parsed.value.length > 0 && parsed.value.every((p) => !!p.cwd)
);

const submitLabel = computed(() => {
  if (submitting.value) return '派发中…';
  const n = parsed.value.length;
  return n > 1 ? `派发 ${n} 条需求` : '派发需求';
});

function autoGrow() {
  const el = inputEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(220, Math.max(68, el.scrollHeight))}px`;
}

function onKeydown(ev) {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
    ev.preventDefault();
    submit();
  }
}

async function submit() {
  if (!canSubmit.value) return;
  const items = parsed.value.map((p) => ({ text: p.text, cwd: p.cwd }));
  submitting.value = true;
  try {
    const created = await submitTasks({ items, autoCommit: autoCommit.value });
    if (!created) return;
    draft.value = '';
    expanded.value = new Set();
    filter.value = 'all';
    nextTick(autoGrow);
  } finally {
    submitting.value = false;
  }
}

/* ---------- 状态与筛选 ---------- */

const ATTENTION = new Set(['needs_human', 'interrupted', 'failed']);
const STATUS_LABEL = {
  queued: '排队中',
  running: '进行中',
  done: '已完成',
  needs_human: '需人工',
  interrupted: '已中断',
  failed: '失败',
};
const STATUS_ORDER = { needs_human: 0, failed: 0, interrupted: 0, running: 1, queued: 2, done: 3 };

function isAttention(t) {
  return ATTENTION.has(t.status);
}

function statusLabel(status) {
  return STATUS_LABEL[status] || status || '';
}

const filters = computed(() => {
  const all = state.tasks;
  return [
    { key: 'all', label: '全部', count: all.length },
    {
      key: 'active',
      label: '进行中',
      count: all.filter((t) => t.status === 'queued' || t.status === 'running').length,
    },
    { key: 'attention', label: '需处理', count: all.filter(isAttention).length },
    { key: 'done', label: '已完成', count: all.filter((t) => t.status === 'done').length },
  ];
});

const visibleTasks = computed(() => {
  const list = state.tasks.filter((t) => {
    if (filter.value === 'active') return t.status === 'queued' || t.status === 'running';
    if (filter.value === 'attention') return isAttention(t);
    if (filter.value === 'done') return t.status === 'done';
    return true;
  });
  return list.slice().sort((a, b) => {
    const oa = STATUS_ORDER[a.status] ?? 9;
    const ob = STATUS_ORDER[b.status] ?? 9;
    if (oa !== ob) return oa - ob;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
});

const emptyTitle = computed(() => (state.tasks.length ? '这个筛选下没有需求' : '还没有需求'));
const emptySub = computed(() =>
  state.tasks.length
    ? '换个筛选看看'
    : '在上方贴入需求并派发：每条需求会自动开一个 pi 会话，结果会汇报在这里'
);

/* ---------- 展示辅助 ---------- */

function isExpanded(id) {
  return expanded.value.has(id);
}

function toggleExpand(id) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expanded.value = next;
}

function projectLabel(t) {
  return t.project || shortDir(t.cwd);
}

function sessionExists(id) {
  return state.sessions.some((s) => s.id === id);
}

function resultTitle(status) {
  if (status === 'done') return '完成汇报';
  if (status === 'needs_human') return '需要人工协助';
  if (status === 'failed') return '启动失败';
  if (status === 'interrupted') return '已中断';
  return '';
}

function resultBody(t) {
  return t.summary || t.reason || '';
}

function gitText(t) {
  const g = t.git;
  if (!g || !g.isRepo) return '';
  const commit = g.sha ? `${g.sha}${g.subject ? ' ' + g.subject : ''}` : '';
  if (g.clean) return commit ? `工作区干净 · ${commit}` : '工作区干净';
  const dirty = `仍有 ${g.files || 0} 个未提交改动`;
  return commit ? `${dirty} · ${commit}` : dirty;
}

function fmtClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`;
}

function fullTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m} 分 ${rs} 秒` : `${m} 分`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

function durationLabel(t) {
  if (!t.startedAt) return '';
  const start = new Date(t.startedAt).getTime();
  if (!Number.isFinite(start)) return '';
  if (t.status === 'running') return `已运行 ${fmtDuration(nowTick.value - start)}`;
  if (t.endedAt) {
    const end = new Date(t.endedAt).getTime();
    if (Number.isFinite(end)) return `耗时 ${fmtDuration(end - start)}`;
  }
  return '';
}

let tick = null;

onMounted(() => {
  autoGrow();
  tick = setInterval(() => {
    if (state.tasks.some((t) => t.status === 'running')) nowTick.value = Date.now();
  }, 10000);
});

onBeforeUnmount(() => {
  if (tick) clearInterval(tick);
});
</script>
