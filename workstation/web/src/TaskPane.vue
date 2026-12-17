<template>
  <div
    class="tasks-view"
    :class="{ 'drag-over': dragOver }"
    @dragenter.prevent.stop="onDragEnter"
    @dragover.prevent.stop="onDragOver"
    @dragleave.prevent.stop="onDragLeave"
    @drop.prevent.stop="onDropFiles"
  >
    <div class="tasks-column">
      <header class="tasks-head">
        <div>
          <h1 class="tasks-title">需求调度</h1>
          <p class="tasks-sub">贴一条或多条需求，每条自动开一个 pi 会话去实现、自测并交验收证据；你确认后它才提交推送。</p>
        </div>
      </header>

      <section class="composer">
        <textarea
          ref="inputEl"
          v-model="draft"
          class="composer-input"
          rows="2"
          spellcheck="false"
          placeholder="把需求贴在这里… 多条空一行，或写成列表（1. / -）；可拖入 / Ctrl+V 粘贴文件，Alt+V 粘贴截图"
          @input="autoGrow"
          @keydown="onKeydown"
          @paste="onPaste"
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
            <span class="composer-tip">完成后先验收 · 确认后才提交推送</span>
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
        <div class="tasks-tools">
          <button
            v-if="needNotifyPerm"
            type="button"
            class="notify-btn"
            title="浏览器需要授权才能弹桌面通知（AI 需要人工接入 / 待验收时提醒你）"
            @click="requestNotify"
          >
            <Icon name="alert" :size="11" />开启桌面通知
          </button>
          <span class="tasks-hint">最多 {{ state.taskMax }} 条并行 · 同目录串行</span>
        </div>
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
              v-if="t.status !== 'running' && t.status !== 'queued' && t.status !== 'committing'"
              class="icon-btn task-del"
              title="移除记录（不影响会话）"
              @click="dismissTask(t.id)"
            >
              <Icon name="close" :size="11" />
            </button>
          </div>

          <p class="task-text" :class="{ 'clamp-3': !isExpanded(t.id) }" @click="toggleExpand(t.id)">{{ t.text }}</p>

          <div v-if="resultBody(t)" class="task-block" :class="'blk-' + t.status" @click="toggleExpand(t.id)">
            <div class="task-block-title">
              <Icon :name="blockIcon(t.status)" :size="11" />{{ resultTitle(t) }}
            </div>
            <div class="task-block-body" :class="{ 'clamp-4': !isExpanded(t.id) }">{{ resultBody(t) }}</div>
          </div>

          <div v-if="t.evidence && t.evidence.length" class="task-evidence">
            <div class="task-evidence-title"><Icon name="file" :size="11" />验收证据</div>
            <div v-if="evidenceShots(t).length" class="evidence-shots">
              <a
                v-for="name in evidenceShots(t)"
                :key="name"
                class="evidence-shot"
                :href="evidenceUrl(t.id, name)"
                target="_blank"
                rel="noopener"
                :title="`点击查看大图：${name}`"
              >
                <img :src="evidenceUrl(t.id, name)" :alt="name" loading="lazy" />
                <span class="evidence-shot-name">{{ name }}</span>
              </a>
            </div>
            <div v-if="evidenceFiles(t).length" class="evidence-files">
              <a
                v-for="name in evidenceFiles(t)"
                :key="name"
                class="evidence-file"
                :href="evidenceUrl(t.id, name)"
                target="_blank"
                rel="noopener"
                :title="`打开证据文件：${name}`"
              >
                <Icon name="file" :size="11" /><span>{{ name }}</span>
              </a>
            </div>
          </div>
          <div v-if="reviewNote(t)" class="task-evidence-missing">
            <Icon name="alert" :size="11" />{{ reviewNote(t) }}
          </div>

          <div v-if="t.git && t.git.isRepo" class="task-git" :class="{ warn: !t.git.clean }">
            <Icon :name="t.git.clean ? 'check' : 'alert'" :size="11" />
            <span>{{ gitText(t) }}</span>
          </div>

          <div
            v-if="t.status === 'done' && t.archive"
            class="task-archive"
            :class="{ warn: t.archive.status === 'failed' }"
            :title="archiveTitle(t)"
          >
            <Icon :name="t.archive.status === 'failed' ? 'alert' : 'check'" :size="11" />
            <span>{{ archiveText(t) }}</span>
          </div>

          <div v-if="t.status === 'review' && !needsCommit(t)" class="task-nochange">
            <Icon name="check" :size="11" />本次未修改项目文件，无需提交推送
          </div>

          <div v-if="t.sessionId || t.status === 'queued' || t.status === 'review' || durationLabel(t)" class="task-foot">
            <button
              v-if="t.status === 'review' && (needsCommit(t) ? t.sessionId && sessionExists(t.sessionId) : true)"
              class="btn primary task-open"
              :disabled="!state.connected"
              :title="needsCommit(t) ? '确认验收通过；子会话会收到确认消息并执行 git commit + push' : '确认验收通过（本次没有修改项目文件，无需提交推送）'"
              @click="confirmTask(t.id)"
            >
              <Icon name="check" :size="12" />{{ needsCommit(t) ? '确认并提交推送' : '确认验收' }}
            </button>
            <button
              v-if="t.sessionId && sessionExists(t.sessionId)"
              class="btn task-open"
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
import {
  state,
  submitTasks,
  openTaskSession,
  dismissTask,
  confirmTask,
  evidenceUrl,
  requestNotify,
} from './client.js';
import { splitRequirements, parseRequirementItem } from './task-input.js';
import { formatDroppedPaths } from './drop.js';
import { isAltVPaste, clipboardPayloadText, isImageFile } from './clipboard-paste.js';

const draft = ref('');
const inputEl = ref(null);
const filter = ref('all');
const expanded = ref(new Set());
const nowTick = ref(Date.now());
const submitting = ref(false);

const TARGET_KEY = 'workstation.taskTarget';
const targetCwd = ref(localStorage.getItem(TARGET_KEY) || '');

// Electron 走主进程系统通知（无需授权）；浏览器需要用户点一下授权桌面通知
const hasNativeNotify =
  typeof window !== 'undefined' && window.workstation && typeof window.workstation.notify === 'function';
const needNotifyPerm = computed(
  () => !hasNativeNotify && typeof Notification !== 'undefined' && state.notifyPermission === 'default'
);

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
    return;
  }
  // Alt+V：与 pi 会话一致，从剪贴板粘贴文件 / 图片（截图存临时 PNG 后插入真实路径）/ 文本
  if (isAltVPaste(ev)) {
    ev.preventDefault();
    if (!ev.repeat) pasteFromClipboard();
  }
}

/* ---------- 需求框拖入 / 粘贴文件（插入完整路径，与会话终端一致） ---------- */
const dragOver = ref(false);
let dragDepth = 0;

function workstationApi() {
  return typeof window !== 'undefined' ? window.workstation : null;
}

function realFilePathOf(f) {
  try {
    const api = workstationApi();
    return api && api.getPathForFile ? api.getPathForFile(f) || '' : '';
  } catch {
    return '';
  }
}

function filePathOf(f) {
  const p = realFilePathOf(f);
  if (p) return p;
  // 浏览器退回文件名；但图片 File（截图）没有磁盘路径，不能把假的 image.png 当路径插入
  return f && f.name && !isImageFile(f) ? f.name : '';
}

function insertIntoDraft(text) {
  const add = String(text || '');
  if (!add) return;
  const el = inputEl.value;
  const cur = draft.value;
  if (!el) {
    draft.value = cur ? `${cur}${/\s$/.test(cur) ? '' : ' '}${add}` : add;
    nextTick(autoGrow);
    return;
  }
  const start = typeof el.selectionStart === 'number' ? el.selectionStart : cur.length;
  const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : cur.length;
  let before = cur.slice(0, start);
  let after = cur.slice(end);
  if (before && !/\s$/.test(before)) before += ' ';
  if (after && !/^\s/.test(after)) after = ' ' + after;
  draft.value = `${before}${add}${after}`;
  const pos = before.length + add.length;
  nextTick(() => {
    try {
      el.focus();
      el.setSelectionRange(pos, pos);
    } catch {}
    autoGrow();
  });
}

function onDragEnter(ev) {
  const types = ev.dataTransfer ? Array.from(ev.dataTransfer.types || []) : [];
  if (!types.includes('Files')) return;
  dragDepth += 1;
  dragOver.value = true;
}

function onDragOver(ev) {
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOver.value = false;
}

function onDropFiles(ev) {
  dragDepth = 0;
  dragOver.value = false;
  const files = ev.dataTransfer ? Array.from(ev.dataTransfer.files || []) : [];
  const paths = files.map(filePathOf).filter(Boolean);
  if (!paths.length) return;
  insertIntoDraft(formatDroppedPaths(paths));
}

function onPaste(ev) {
  const dt = ev.clipboardData;
  const files = dt ? Array.from(dt.files || []) : [];
  // 普通文本走浏览器原生粘贴（保留光标位置 / 撤销）；有文件（含截图图片 File）才拦截
  if (!files.length) return;
  ev.preventDefault();
  const paths = [];
  const imageFiles = [];
  for (const f of files) {
    const real = realFilePathOf(f);
    if (real) paths.push(real);
    else if (isImageFile(f)) imageFiles.push(f);
    else if (f && f.name) paths.push(f.name);
  }
  if (!imageFiles.length) {
    if (paths.length) insertIntoDraft(formatDroppedPaths(paths));
    return;
  }
  // 剪贴板里的截图 / 图片：Chromium 给的 File 没有磁盘路径 → 字节送主进程落临时 PNG 再插入真实路径
  const api = workstationApi();
  if (!api || typeof api.saveClipboardImage !== 'function') {
    if (paths.length) insertIntoDraft(formatDroppedPaths(paths));
    return;
  }
  Promise.all(
    imageFiles.map(async (f) => {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        return (await api.saveClipboardImage(bytes, f.type || 'image/png')) || '';
      } catch {
        return '';
      }
    })
  ).then((saved) => {
    const all = paths.concat(saved.filter(Boolean));
    if (all.length) insertIntoDraft(formatDroppedPaths(all));
  });
}

function insertClipboardPayload(payload) {
  const text = clipboardPayloadText(payload);
  if (!text) return false;
  insertIntoDraft(text);
  return true;
}

/** Alt+V：与 pi 会话 app.clipboard.pasteImage 一致（文件路径 → 图片临时 PNG → 文本） */
async function pasteFromClipboard() {
  const api = workstationApi();
  if (api && typeof api.readClipboardPaste === 'function') {
    try {
      const payload = await api.readClipboardPaste();
      if (payload && insertClipboardPayload(payload)) return;
    } catch {}
  } else if (api && typeof api.readClipboardFiles === 'function') {
    try {
      const paths = await api.readClipboardFiles();
      if (Array.isArray(paths) && paths.length) {
        insertIntoDraft(formatDroppedPaths(paths));
        return;
      }
    } catch {}
  }
  // 浏览器（无 Electron preload）：退回异步读剪贴板文本
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      navigator.clipboard
        .readText()
        .then((text) => {
          if (text) insertIntoDraft(text);
        })
        .catch(() => {});
    }
  } catch {}
}

async function submit() {
  if (!canSubmit.value) return;
  // 利用「点击派发」这个用户手势顺手申请桌面通知权限（AI 需要人工接入时才能提醒到）
  if (needNotifyPerm.value) requestNotify();
  const items = parsed.value.map((p) => ({ text: p.text, cwd: p.cwd }));
  submitting.value = true;
  try {
    const created = await submitTasks({ items });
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
const ACTIVE = new Set(['queued', 'running', 'committing']);
const STATUS_LABEL = {
  queued: '排队中',
  running: '进行中',
  committing: '提交中',
  review: '待验收',
  done: '已完成',
  needs_human: '需人工',
  interrupted: '已中断',
  failed: '失败',
};
const STATUS_ORDER = {
  review: 0,
  needs_human: 1,
  failed: 1,
  interrupted: 1,
  committing: 2,
  running: 2,
  queued: 3,
  done: 4,
};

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
    { key: 'active', label: '进行中', count: all.filter((t) => ACTIVE.has(t.status)).length },
    { key: 'review', label: '待验收', count: all.filter((t) => t.status === 'review').length },
    { key: 'attention', label: '需处理', count: all.filter(isAttention).length },
    { key: 'done', label: '已完成', count: all.filter((t) => t.status === 'done').length },
  ];
});

const visibleTasks = computed(() => {
  const list = state.tasks.filter((t) => {
    if (filter.value === 'active') return ACTIVE.has(t.status);
    if (filter.value === 'review') return t.status === 'review';
    if (filter.value === 'attention') return isAttention(t);
    if (filter.value === 'done') return t.status === 'done';
    return true;
  });
  return list.slice().sort((a, b) => {
    // 具体筛选（进行中/待验收/需处理/已完成）：严格按创建时间倒序（最新派发的在最上面）
    if (filter.value !== 'all') {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    }
    // 全部：先按待处理优先级（待验收/需处理 → 进行中/提交中 → 排队 → 已完成），同优先级内再按创建时间倒序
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
    : '在上方贴入需求并派发：每条需求会自动开一个 pi 会话，完成后提交验收证据等你确认'
);

/* ---------- 展示辅助 ---------- */

const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

function evidenceShots(t) {
  return (Array.isArray(t.evidence) ? t.evidence : []).filter((n) => IMAGE_RE.test(n));
}

function evidenceFiles(t) {
  return (Array.isArray(t.evidence) ? t.evidence : []).filter((n) => !IMAGE_RE.test(n));
}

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

function blockIcon(status) {
  return status === 'done' || status === 'review' ? 'check' : 'alert';
}

/** 工作区有改动（git 仓库且不干净）才需要 commit/push；只读任务/无改动/非 git 目录不需要 */
function needsCommit(t) {
  return !!(t && t.git && t.git.isRepo && !t.git.clean);
}

function resultTitle(t) {
  const status = t.status;
  if (status === 'review') return '验收汇报（待确认）';
  if (status === 'committing') return '提交中…';
  if (status === 'done') return needsCommit(t) ? '已完成并推送' : '已完成（无需提交）';
  if (status === 'needs_human') return '需要人工协助';
  if (status === 'failed') return '启动失败';
  if (status === 'interrupted') return '已中断';
  return '';
}

function resultBody(t) {
  return t.summary || t.reason || '';
}

/** 待验收卡片上的提示：优先用后端给的 reason；没附证据时也提醒一下 */
function reviewNote(t) {
  if (!t || t.status !== 'review') return '';
  if (t.reason) return t.reason;
  if (!t.evidence || !t.evidence.length) return '未附验收证据文件，建议先打开会话确认再提交';
  return '';
}

function gitText(t) {
  const g = t.git;
  if (!g || !g.isRepo) return '';
  const commit = g.sha ? `${g.sha}${g.subject ? ' ' + g.subject : ''}` : '';
  if (g.clean) return commit ? `工作区干净 · ${commit}` : '工作区干净';
  const dirty = `仍有 ${g.files || 0} 个未提交改动`;
  const where =
    Array.isArray(g.repos) && g.repos.length
      ? `（${g.repos.map((r) => `${r.name}：${r.files}`).join('，')}）`
      : '';
  return `${dirty}${where}${commit ? ` · ${commit}` : ''}`;
}

function archiveText(t) {
  const a = (t && t.archive) || {};
  if (a.status === 'running') return '正在归档会话…';
  if (a.status === 'failed') return `自动归档失败：${a.error || '未知原因'}`;
  const dir = String(a.dir || '');
  const name = dir ? dir.replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/') : a.title || '';
  return name ? `已自动归档：${name}` : '已自动归档';
}

function archiveTitle(t) {
  const a = (t && t.archive) || {};
  return a.error || a.dir || '';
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
  if (t.status === 'running' || t.status === 'committing') return `已运行 ${fmtDuration(nowTick.value - start)}`;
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
    if (state.tasks.some((t) => t.status === 'running' || t.status === 'committing')) nowTick.value = Date.now();
  }, 10000);
});

onBeforeUnmount(() => {
  if (tick) clearInterval(tick);
});
</script>
