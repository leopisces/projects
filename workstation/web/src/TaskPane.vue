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
          <p class="tasks-sub">
            贴一条或多条需求：「派发需求」立刻开 pi 会话去实现（最多并行 {{ state.taskMax }} 条，满了先「等待执行」）；
            「入队列」只暂存到下面队列，想跑时再勾选执行，或开启「自动执行」按间隔自动出队。完成后交验收证据，你确认后它才提交推送。
          </p>
        </div>
      </header>

      <section class="composer">
        <textarea
          ref="inputEl"
          v-model="draft"
          class="composer-input"
          rows="2"
          spellcheck="false"
          placeholder="把需求贴在这里… 多条空一行，或写成列表（1. / -）；可拖入 / Ctrl+V 粘贴文件，Alt+V 粘贴截图，或点「附件」上传图片/文件"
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
            <button
              type="button"
              class="opt-toggle attach-btn"
              :disabled="uploading > 0 || !state.connected"
              title="上传附件：手机可从相册选图 / 拍照 / 选文件，上传到电脑后把路径插进需求"
              @click="pickAttachment"
            >
              <Icon name="paperclip" :size="12" />
              <span>{{ uploading > 0 ? `上传中 ${uploading}…` : '附件' }}</span>
            </button>
            <input ref="fileEl" class="attach-input" type="file" multiple @change="onPickFiles" />
            <span class="composer-tip">完成后先验收 · 确认后才提交推送</span>
          </div>
          <div class="composer-actions">
            <span class="composer-hint" title="Ctrl + Enter 派发；Ctrl + Shift + Enter 入队列">Ctrl + Enter 派发</span>
            <button
              class="btn composer-queue"
              :disabled="!canSubmit"
              title="入队列：先暂存到排队池，不执行；想跑的时候在下面的暂存队列里选它执行"
              @click="submit({ park: true })"
            >
              <Icon name="inbox" :size="13" />{{ queueLabel }}
            </button>
            <button class="btn primary composer-send" :disabled="!canSubmit" @click="submit()">
              <Icon name="send" :size="13" />{{ submitLabel }}
            </button>
          </div>
        </div>
      </section>

      <section ref="dockEl" class="queue-dock" :class="{ open: queueOpen, flash: dockFlash }">
        <header class="queue-dock-head">
          <button
            type="button"
            class="queue-dock-title"
            :title="queueOpen ? '收起暂存队列' : '展开暂存队列'"
            @click="toggleQueueOpen"
          >
            <Icon name="chevron" :size="12" class="queue-chevron" :class="{ collapsed: !queueOpen }" />
            <Icon name="inbox" :size="13" />
            <span>暂存队列</span>
            <span class="queue-count">{{ queuedTasks.length }}</span>
          </button>
          <button
            type="button"
            class="queue-auto"
            :class="{ on: state.taskAuto.enabled }"
            :disabled="!state.connected"
            :title="autoRunTitle"
            @click="toggleAutoRun"
          >
            <Icon :name="state.taskAuto.enabled ? 'stop' : 'play'" :size="11" />
            {{ state.taskAuto.enabled ? '自动执行中' : '自动执行' }}
          </button>
          <span v-if="state.taskAuto.enabled" class="queue-auto-meta" :title="autoRunTitle">{{ autoRunMeta }}</span>
          <span v-else-if="queueOpen && queuedTasks.length" class="queue-dock-tip">暂存不执行 · 选中的才会跑</span>
          <div v-if="queuedTasks.length" class="queue-dock-tools">
            <button
              type="button"
              class="q-check-all"
              :class="{ on: allSelected, partial: someSelected && !allSelected }"
              title="全选 / 取消全选"
              @click="toggleSelectAll"
            >
              <span class="opt-box">
                <Icon v-if="allSelected" name="check" :size="10" /><i v-else-if="someSelected" class="q-dash"></i>
              </span>
              全选
            </button>
            <button
              type="button"
              class="btn queue-run"
              :disabled="!selectedIds.length || !state.connected"
              title="把选中的需求放进执行调度（受并行上限限制）"
              @click="runSelected"
            >
              <Icon name="play" :size="11" />执行所选{{ selectedIds.length ? ` ${selectedIds.length}` : '' }}
            </button>
            <button
              type="button"
              class="btn queue-run-all"
              :disabled="!state.connected"
              title="把暂存队列里的全部需求放进执行调度（受并行上限限制）"
              @click="runAll"
            >
              <Icon name="play" :size="11" />全部执行
            </button>
          </div>
        </header>
        <div v-if="queueOpen" class="queue-dock-body">
          <p v-if="!queuedTasks.length" class="queue-empty">
            <Icon name="inbox" :size="12" />队列空 · 用上面「入队列」把暂时不执行的需求暂存在这里，想跑的时候再点「执行」
          </p>
          <template v-else>
            <article
              v-for="t in queuedTasks"
              :key="t.id"
              class="queue-item"
              :class="{ picked: selectedIds.includes(t.id) }"
            >
              <button
                type="button"
                class="queue-check"
                :class="{ on: selectedIds.includes(t.id) }"
                :title="selectedIds.includes(t.id) ? '取消选择' : '选择这条需求'"
                @click="toggleSelect(t.id)"
              >
                <Icon v-if="selectedIds.includes(t.id)" name="check" :size="10" />
              </button>
              <div class="queue-item-main">
                <p
                  class="queue-text"
                  :class="{ expanded: isQueueExpanded(t.id) }"
                  :title="isQueueExpanded(t.id) ? '点击收起' : '点击展开全文'"
                  @click="toggleQueueExpand(t.id)"
                >
                  {{ t.text }}
                </p>
                <div class="queue-meta">
                  <span class="queue-target" :title="t.cwd"><Icon name="folder" :size="10" />{{ projectLabel(t) }}</span>
                  <span class="queue-time" :title="fullTime(t.createdAt)">{{ fmtClock(t.createdAt) }}</span>
                </div>
              </div>
              <div class="queue-item-actions">
                <button type="button" class="q-act" title="执行这条需求" @click="runOne(t.id)">
                  <Icon name="play" :size="11" />
                </button>
                <button type="button" class="q-act" title="取回输入框编辑（从队列移除）" @click="editQueued(t)">
                  <Icon name="edit" :size="11" />
                </button>
                <button type="button" class="q-act danger" title="从队列移除" @click="dismissTask(t.id)">
                  <Icon name="close" :size="11" />
                </button>
              </div>
            </article>
          </template>
        </div>
        <footer v-if="queueOpen" class="queue-dock-foot">
          <label
            class="queue-cfg"
            title="同时执行的任务数量上限（全局生效：派发 / 手动执行 / 自动执行都受它限制）"
          >
            <span class="queue-cfg-label">并发上限</span>
            <input
              v-model="maxDraft"
              class="queue-cfg-num"
              type="number"
              min="1"
              max="99"
              step="1"
              :disabled="!state.connected"
              aria-label="并发上限（条）"
              @change="commitMaxConcurrent"
              @keydown.enter.prevent="commitMaxConcurrent"
            />
            <span class="queue-cfg-unit">条</span>
          </label>
          <label
            class="queue-cfg"
            title="自动执行的扫描间隔：每隔这么久检查一次暂存队列，有空槽位就按入队顺序出队执行（槽位满则本轮跳过）"
          >
            <span class="queue-cfg-label">扫描间隔</span>
            <input
              v-model="intervalDraft"
              class="queue-cfg-num wide"
              type="number"
              min="1"
              max="1440"
              step="1"
              :disabled="!state.connected"
              aria-label="扫描间隔（分钟）"
              @change="commitInterval"
              @keydown.enter.prevent="commitInterval"
            />
            <span class="queue-cfg-unit">分钟</span>
          </label>
          <span class="queue-cfg-hint">{{ autoRunHint }}</span>
        </footer>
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
          <span class="tasks-hint">最多 {{ state.taskMax }} 条并行</span>
        </div>
      </div>

      <div ref="scrollEl" class="task-scroll">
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
                v-if="t.status !== 'running' && t.status !== 'waiting' && t.status !== 'committing'"
                class="icon-btn task-del"
                :title="t.status === 'queued' ? '从暂存队列移除' : '移除记录（不影响会话）'"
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
                <template v-for="name in evidenceFiles(t)" :key="name">
                  <button
                    v-if="isMarkdownEvidence(name)"
                    type="button"
                    class="evidence-file evidence-md"
                    :title="`在 Workstation 里预览 Markdown：${name}`"
                    @click="openEvidencePreview(t.id, name)"
                  >
                    <Icon name="file" :size="11" /><span>{{ name }}</span>
                    <em class="evidence-md-tag">MD 预览</em>
                  </button>
                  <a
                    v-else
                    class="evidence-file"
                    :href="evidenceUrl(t.id, name)"
                    target="_blank"
                    rel="noopener"
                    :title="`打开证据文件：${name}`"
                  >
                    <Icon name="file" :size="11" /><span>{{ name }}</span>
                  </a>
                </template>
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

            <div
              v-if="t.sessionId || t.status === 'queued' || t.status === 'waiting' || t.status === 'review' || t.status === 'done' || durationLabel(t)"
              class="task-foot"
            >
              <template v-if="t.status === 'queued'">
                <button
                  class="btn task-open is-run"
                  :disabled="!state.connected"
                  title="开始执行这条暂存的需求"
                  @click="runOne(t.id)"
                >
                  <Icon name="play" :size="11" />执行
                </button>
                <button class="btn task-open" title="取回输入框编辑（从队列移除）" @click="editQueued(t)">
                  <Icon name="edit" :size="11" />编辑
                </button>
                <span class="task-note">{{ queuedNote }}</span>
              </template>
              <template v-else>
                <button
                  v-if="t.status === 'review' && (needsCommit(t) ? t.sessionId && sessionExists(t.sessionId) : true)"
                  class="btn primary task-open"
                  :disabled="!state.connected"
                  :title="needsCommit(t) ? '确认验收通过；子会话会收到确认消息并执行 git pull + git commit + push' : '确认验收通过（本次没有修改项目文件，无需提交推送）'"
                  @click="confirmTask(t.id)"
                >
                  <Icon name="check" :size="12" />{{ needsCommit(t) ? '确认并提交推送' : '确认验收' }}
                </button>
                <button
                  v-if="t.status === 'done'"
                  class="btn task-open is-run"
                  :disabled="!state.connected"
                  title="输入新的需求，fork 一个新会话（带上这段对话的历史记录）接着做；原会话保持已完成"
                  @click="forkTarget = t"
                >
                  <Icon name="plus" :size="11" />继续对话
                </button>
                <button
                  v-if="t.sessionId && sessionExists(t.sessionId)"
                  class="btn task-open"
                  @click="openTaskSession(t)"
                >
                  <Icon name="terminal" :size="12" />打开会话
                </button>
                <span v-else-if="t.sessionId" class="task-note">会话已删除</span>
                <span v-else-if="t.status === 'waiting'" class="task-note">
                  等待空位：已达并行上限（最多 {{ state.taskMax }} 条），空出后自动开始
                </span>
              </template>
              <span class="task-dur">{{ durationLabel(t) }}</span>
            </div>
          </article>
        </div>

        <div v-else class="task-empty">
          <div class="task-empty-badge"><Icon name="list" :size="22" /></div>
          <div class="task-empty-title">{{ emptyTitle }}</div>
          <p class="task-empty-sub">{{ emptySub }}</p>
        </div>

        <!-- 历史需求懒加载：首屏只渲染一页，滚到底或点按钮再取下一页（避免一次渲染几百张卡片卡顿） -->
        <div v-if="hasMore" ref="moreEl" class="task-more">
          <button
            type="button"
            class="btn task-more-btn"
            :disabled="state.taskFetching || !state.connected"
            :title="moreTitle"
            @click="loadMore"
          >
            <Icon name="chevron" :size="12" />
            {{ state.taskFetching ? '加载中…' : `加载更多（已加载 ${visibleTasks.length} / 共 ${filterTotal}）` }}
          </button>
          <span class="task-more-hint">历史记录按需加载 · 滚动到底自动加载</span>
        </div>
      </div>
    </div>

    <TaskEvidencePreview
      v-if="evidencePreview"
      :task-id="evidencePreview.taskId"
      :file="evidencePreview.file"
      @close="closeEvidencePreview"
    />
    <TaskForkDialog v-if="forkTarget" :task="forkTarget" @close="forkTarget = null" />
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
  runTasks,
  evidenceUrl,
  requestNotify,
  setTaskSettings,
  toggleTaskAutoRun,
  loadMoreTasks,
  showMessage,
  uploadAttachment,
} from './client.js';
import { splitRequirements, parseRequirementItem } from './task-input.js';
import { formatDroppedPaths } from './drop.js';
import { isAltVPaste, clipboardPayloadText, isImageFile } from './clipboard-paste.js';
import { isMarkdownFile } from './markdown.js';
import TaskEvidencePreview from './TaskEvidencePreview.vue';
import TaskForkDialog from './TaskForkDialog.vue';

const draft = ref('');
/** 已完成任务点「继续对话」时的弹窗目标（输入新的需求 → fork 新会话） */
const forkTarget = ref(null);
const inputEl = ref(null);
const filter = ref('all');
const expanded = ref(new Set());
const nowTick = ref(Date.now());
const submitting = ref(false);
const fileEl = ref(null);
/** 正在上传的附件数量（>0 时按钮显示「上传中…」） */
const uploading = ref(0);

/* 验收证据 .md 弹窗预览（{ taskId, file } 或 null） */
const evidencePreview = ref(null);

function isMarkdownEvidence(name) {
  return isMarkdownFile(name);
}

function openEvidencePreview(taskId, file) {
  evidencePreview.value = { taskId, file };
}

function closeEvidencePreview() {
  evidencePreview.value = null;
}

/* 暂存队列（排队中）：暂存池 + 勾选/批量执行 */
const dockEl = ref(null);
const dockFlash = ref(false);
const queueOpen = ref(localStorage.getItem('workstation.queueOpen') !== '0');
const selectedIds = ref([]);
const queueExpanded = ref(new Set());

/* 任务配置（动态）：并发上限（条） / 自动执行扫描间隔（分钟）草稿；提交后以服务端广播为准 */
const maxDraft = ref(String(state.taskMax));
const intervalDraft = ref(String(Math.max(1, Math.round(state.taskAuto.intervalMs / 60000))));

watch(
  () => state.taskMax,
  (n) => {
    if (Number(maxDraft.value) !== n) maxDraft.value = String(n);
  }
);

watch(
  () => state.taskAuto.intervalMs,
  (ms) => {
    const m = Math.max(1, Math.round(ms / 60000));
    if (Number(intervalDraft.value) !== m) intervalDraft.value = String(m);
  }
);

/** 间隔文案：不足 1 分钟用秒，否则用分钟（可能带 1 位小数） */
function intervalLabel(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '5 分钟';
  if (n < 60000) return `${Math.max(1, Math.round(n / 1000))} 秒`;
  const m = n / 60000;
  return `${Number.isInteger(m) ? m : m.toFixed(1)} 分钟`;
}

const autoRunMeta = computed(() => {
  const a = state.taskAuto;
  if (!a.enabled) return '';
  const next = a.nextScanAt ? fmtClock(a.nextScanAt) : '';
  return `每 ${intervalLabel(a.intervalMs)}扫描${next ? ` · 下次 ${next}` : ''}`;
});

const autoRunTitle = computed(() => {
  const interval = intervalLabel(state.taskAuto.intervalMs);
  if (state.taskAuto.enabled) {
    return `自动执行中：每 ${interval}扫描一次暂存队列，有空槽位就按入队顺序出队执行（最多 ${state.taskMax} 条并行）；点击关闭`;
  }
  return `开启自动执行：每 ${interval}扫描一次暂存队列，有空槽位就把队列里的需求出队执行（一次最多 ${state.taskMax} 条，槽位满则本轮不执行）`;
});

const autoRunHint = computed(() => {
  if (state.taskAuto.enabled) return `自动执行中 · 按入队顺序出队，槽位满则跳过本轮（最多并行 ${state.taskMax} 条）`;
  return '并发上限对派发 / 手动执行 / 自动执行都生效 · 开关自动执行后按间隔扫描出队';
});

const queuedNote = computed(() => {
  if (!state.taskAuto.enabled) return '已在暂存队列 · 点「执行」才会开始';
  const next = state.taskAuto.nextScanAt ? fmtClock(state.taskAuto.nextScanAt) : '';
  return `已在暂存队列 · 自动执行中${next ? `（下次扫描 ${next}）` : ''}，有空位就自动出队`;
});

function toggleAutoRun() {
  if (!state.connected) return;
  toggleTaskAutoRun();
}

function commitMaxConcurrent() {
  const n = Math.floor(Number(maxDraft.value));
  if (!Number.isFinite(n) || n < 1 || n > 99) {
    maxDraft.value = String(state.taskMax);
    showMessage('并发上限需为 1~99 的整数');
    return;
  }
  maxDraft.value = String(n);
  if (n === state.taskMax) return;
  setTaskSettings({ maxConcurrent: n });
}

function commitInterval() {
  const m = Math.round(Number(intervalDraft.value));
  if (!Number.isFinite(m) || m < 1 || m > 1440) {
    intervalDraft.value = String(Math.max(1, Math.round(state.taskAuto.intervalMs / 60000)));
    showMessage('扫描间隔需为 1~1440 分钟');
    return;
  }
  intervalDraft.value = String(m);
  const ms = m * 60000;
  if (ms === state.taskAuto.intervalMs) return;
  setTaskSettings({ autoRunIntervalMs: ms });
}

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

const queueLabel = computed(() => {
  if (submitting.value) return '入队列…';
  const n = parsed.value.length;
  return n > 1 ? `入队列 ${n} 条` : '入队列';
});

function autoGrow() {
  const el = inputEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(220, Math.max(68, el.scrollHeight))}px`;
}

function pickAttachment() {
  const el = fileEl.value;
  if (!el) return;
  try {
    el.value = '';
  } catch {}
  el.click();
}

async function uploadFilesToDraft(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  uploading.value += list.length;
  const paths = [];
  const errors = [];
  try {
    for (const f of list) {
      const r = await uploadAttachment(f);
      if (r && r.ok && r.path) paths.push(r.path);
      else errors.push((r && r.error) || `上传失败：${(f && f.name) || '文件'}`);
      uploading.value = Math.max(0, uploading.value - 1);
    }
  } finally {
    uploading.value = 0;
  }
  if (paths.length) {
    insertIntoDraft(formatDroppedPaths(paths));
    showMessage(`已上传 ${paths.length} 个附件，路径已插入需求`);
  }
  if (errors.length) showMessage(errors[0]);
}

function onPickFiles(ev) {
  const files = ev && ev.target ? ev.target.files : null;
  uploadFilesToDraft(files);
}

function onKeydown(ev) {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
    ev.preventDefault();
    // Ctrl + Shift + Enter = 入队列（只暂存不执行）
    submit({ park: ev.shiftKey });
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
  // 剪贴板里的截图 / 图片：Electron 里字节送主进程落临时 PNG 再插入真实路径；
  // 手机浏览器 / WebView 没有 Electron preload → 直接上传到电脑 dataDir/uploads 再插入路径
  const api = workstationApi();
  if (!api || typeof api.saveClipboardImage !== 'function') {
    if (paths.length) insertIntoDraft(formatDroppedPaths(paths));
    if (imageFiles.length) uploadFilesToDraft(imageFiles);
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

async function submit({ park = false } = {}) {
  if (!canSubmit.value) return;
  // 利用「派发」这个用户手势顺手申请桌面通知权限（AI 需要人工接入时才能提醒到）
  if (needNotifyPerm.value) requestNotify();
  const items = parsed.value.map((p) => ({ text: p.text, cwd: p.cwd }));
  submitting.value = true;
  try {
    const created = await submitTasks({ items, queue: park });
    if (!created) return;
    draft.value = '';
    expanded.value = new Set();
    if (park) {
      // 入队列：闪一下暂存队列面板（看得见需求进去了）
      flashDock({ scroll: true });
    } else {
      filter.value = 'all';
    }
    nextTick(autoGrow);
  } finally {
    submitting.value = false;
  }
}

/* ---------- 暂存队列（排队中 = 暂存需求的池子） ---------- */

/** 暂存池里的任务：按入队先后（先入先出） */
const queuedTasks = computed(() =>
  state.tasks
    .filter((t) => t.status === 'queued')
    .slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
);

const allSelected = computed(
  () => queuedTasks.value.length > 0 && selectedIds.value.length === queuedTasks.value.length
);
const someSelected = computed(() => selectedIds.value.length > 0 && !allSelected.value);

// 队列变化时把已不存在的选中项剔掉
watch(
  () => queuedTasks.value.map((t) => t.id).join(','),
  () => {
    const ids = new Set(queuedTasks.value.map((t) => t.id));
    if (selectedIds.value.some((id) => !ids.has(id))) {
      selectedIds.value = selectedIds.value.filter((id) => ids.has(id));
    }
  }
);

function toggleQueueOpen() {
  queueOpen.value = !queueOpen.value;
  try {
    localStorage.setItem('workstation.queueOpen', queueOpen.value ? '1' : '0');
  } catch {}
}

function toggleSelect(id) {
  const list = selectedIds.value;
  selectedIds.value = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

function toggleSelectAll() {
  selectedIds.value = allSelected.value ? [] : queuedTasks.value.map((t) => t.id);
}

function isQueueExpanded(id) {
  return queueExpanded.value.has(id);
}

function toggleQueueExpand(id) {
  const next = new Set(queueExpanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  queueExpanded.value = next;
}

function runSelected() {
  if (!selectedIds.value.length) return;
  const ids = [...selectedIds.value];
  runTasks({ ids });
  selectedIds.value = [];
}

function runAll() {
  runTasks({ all: true });
  selectedIds.value = [];
}

function runOne(id) {
  runTasks({ ids: [id] });
  selectedIds.value = selectedIds.value.filter((x) => x !== id);
}

/** 取回需求调度输入框编辑：回填正文 + 目标目录，同时从暂存队列移除 */
function editQueued(t) {
  if (!t) return;
  draft.value = t.text;
  if (t.cwd) targetCwd.value = t.cwd;
  dismissTask(t.id);
  nextTick(() => {
    autoGrow();
    try {
      inputEl.value && inputEl.value.focus();
    } catch {}
  });
}

/** 展开暂存队列面板 + 滚进视野 + 闪一下边框 */
async function flashDock({ scroll = false } = {}) {
  if (!queueOpen.value) {
    queueOpen.value = true;
    try {
      localStorage.setItem('workstation.queueOpen', '1');
    } catch {}
  }
  await nextTick();
  if (scroll) {
    try {
      dockEl.value && dockEl.value.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {}
  }
  dockFlash.value = true;
  setTimeout(() => {
    dockFlash.value = false;
  }, 1500);
}

// 点侧标「排队中」：展开暂存队列、滚进视野并闪一下提醒
watch(
  () => state.taskQueueFocusTick,
  () => {
    flashDock({ scroll: true });
  }
);

/* ---------- 状态与筛选 ---------- */

const ATTENTION = new Set(['needs_human', 'interrupted', 'failed']);
// waiting = 已派发等并行槽位（自动开始）；queued = 暂存池（用户点执行才跑）
const ACTIVE = new Set(['waiting', 'running', 'committing']);
const STATUS_LABEL = {
  queued: '排队中',
  waiting: '等待执行',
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
  waiting: 3,
  queued: 4,
  done: 5,
};

function isAttention(t) {
  return ATTENTION.has(t.status);
}

function statusLabel(status) {
  return STATUS_LABEL[status] || status || '';
}

const filters = computed(() => {
  // 计数走服务端分档计数（state.taskCounts）：历史任务只加载了几页，不能拿 state.tasks 现算
  const c = state.taskCounts || {};
  return [
    { key: 'all', label: '全部', count: Number(c.all) || 0 },
    { key: 'active', label: '进行中', count: Number(c.active) || 0 },
    { key: 'queued', label: '排队中', count: Number(c.queued) || 0 },
    { key: 'review', label: '待验收', count: Number(c.review) || 0 },
    { key: 'attention', label: '需处理', count: Number(c.attention) || 0 },
    { key: 'done', label: '已完成', count: Number(c.done) || 0 },
  ];
});

/** 当前筛选下的总条数（含还没加载的历史） */
const filterTotal = computed(() => {
  const c = state.taskCounts || {};
  return Number(c[filter.value]) || 0;
});

const visibleTasks = computed(() => {
  const list = state.tasks.filter((t) => {
    if (filter.value === 'active') return ACTIVE.has(t.status);
    if (filter.value === 'queued') return t.status === 'queued';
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

const emptyTitle = computed(() => {
  if (!state.taskTotal) return '还没有需求';
  if (!visibleTasks.value.length && filterTotal.value > 0) return '这个筛选下的记录还没加载';
  if (filter.value === 'queued') return '暂存队列是空的';
  return '这个筛选下没有需求';
});
const emptySub = computed(() => {
  if (!state.taskTotal)
    return '在上方贴入需求并派发：每条需求会自动开一个 pi 会话，完成后提交验收证据等你确认';
  if (!visibleTasks.value.length && filterTotal.value > 0)
    return '历史记录按需加载：点下面的「加载更多」（或滚动到底）把更早的记录取回来';
  if (filter.value === 'queued')
    return '用输入框的「入队列」把暂时不执行的需求先暂存在这里，想跑的时候在队列里勾选或者「全部执行」';
  return '换个筛选看看';
});

/* ---------- 历史需求懒加载（按需分页） ---------- */

// 任务卡片区的固定高度滚动窗口（页面本身不滚，只有这里滚）—— 懒加载观察器要用它当 root
const scrollEl = ref(null);
const moreEl = ref(null);
const moreVisible = ref(false);
let moreObserver = null;

/** 还有未加载的历史记录，且当前筛选下确实还有没显示的 */
const hasMore = computed(() => {
  if (state.taskCursor >= state.taskTotal) return false;
  return visibleTasks.value.length < filterTotal.value;
});

const moreTitle = computed(() =>
  hasMore.value
    ? `再加载 ${Math.min(20, state.taskTotal - state.taskCursor)} 条更早的历史需求（已加载 ${visibleTasks.value.length} / 共 ${filterTotal.value}）`
    : ''
);

/** 「全部」筛选下滑到底自动加载；其它筛选手动点按钮（否则可能为了找一个筛选结果把历史全拉回来） */
const autoLoad = computed(() => filter.value === 'all' && moreVisible.value && hasMore.value && !state.taskFetching);

function loadMore() {
  if (!hasMore.value) return;
  loadMoreTasks();
}

// 切到「已完成」等筛选时，如果一条都没加载但确实有历史 → 先取一页回来
watch(
  () => filter.value,
  () => {
    if (!visibleTasks.value.length && filterTotal.value > 0 && hasMore.value) loadMoreTasks();
  }
);

watch(autoLoad, (on) => {
  if (on) loadMoreTasks();
});

watch(moreEl, (el, prev) => {
  if (!moreObserver) return;
  if (prev) moreObserver.unobserve(prev);
  if (el) moreObserver.observe(el);
});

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
  // 滚到底自动加载下一页（moreEl 在 v-if 里，出现时由 watch(moreEl) 挂上）
  // 滚动容器是 .task-scroll（不是视口 / 页面），root 必须指向它，否则滚到列表底部不会触发
  if (typeof IntersectionObserver !== 'undefined') {
    moreObserver = new IntersectionObserver(
      (entries) => {
        moreVisible.value = entries.some((e) => e.isIntersecting);
      },
      { root: scrollEl.value, rootMargin: '200px 0px' }
    );
    if (moreEl.value) moreObserver.observe(moreEl.value);
  }
});

onBeforeUnmount(() => {
  if (tick) clearInterval(tick);
  if (moreObserver) moreObserver.disconnect();
  moreObserver = null;
});
</script>
