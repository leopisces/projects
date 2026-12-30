<template>
  <div class="app">
    <!-- 自定义深色标题栏：系统标题栏已隐藏（electron/main.cjs titleBarStyle:'hidden'），
         这条既是标题也是拖窗口的区（双击最大化 / 还原）；最小化 / 最大化 / 关闭由 Window Controls
         Overlay 画在右侧，底色与这里一致。整条栏是可拖动区（-webkit-app-region: drag），
         往里面加可点击控件必须单独 no-drag。 -->
    <header class="winbar">
      <button type="button" class="winbar-menu" title="打开菜单" aria-label="打开菜单" @click="drawerOpen = !drawerOpen">
        <Icon name="menu" :size="16" />
      </button>
      <span class="winbar-logo"><Icon name="terminal" :size="12" /></span>
      <span class="winbar-title">Workstation</span>
      <span class="brand-sub winbar-status" :class="{ online: state.connected }">
        <span class="conn-dot"></span>{{ state.connected ? '已连接' : '连接中…' }}
      </span>
      <span class="winbar-sep"></span>
      <span class="winbar-view">{{ viewLabel }}</span>
      <span class="winbar-grow"></span>
      <button
        v-if="isAndroidApp"
        type="button"
        class="winbar-server"
        title="更换连接的电脑 / 服务器设置"
        @click="openAndroidSettings"
      >
        <Icon name="phone" :size="12" /><span>服务器</span>
      </button>
    </header>

    <div v-if="drawerOpen" class="drawer-mask" @click="drawerOpen = false"></div>
    <aside class="sidebar" :class="{ open: drawerOpen }">
      <div class="view-tabs">
        <button class="view-tab" :class="{ active: state.view === 'tasks' }" @click="switchView('tasks')">
          <Icon name="list" :size="13" /><span>需求</span>
          <span v-if="taskAttentionCount" class="tab-count danger" :title="`${taskAttentionCount} 条需要人工处理`">{{ taskAttentionCount }}</span>
          <span v-else-if="taskReviewCount" class="tab-count review" :title="`${taskReviewCount} 条待验收`">{{ taskReviewCount }}</span>
          <span v-else-if="taskActiveCount" class="tab-run" :title="`${taskActiveCount} 条进行中`"
            ><i class="tab-run-dot"></i>{{ taskActiveCount }}</span
          >
        </button>
        <button class="view-tab" :class="{ active: state.view === 'sessions' }" @click="switchView('sessions')">
          <Icon name="chat" :size="13" /><span>会话</span>
        </button>
        <button class="view-tab" :class="{ active: state.view === 'projects' }" @click="switchView('projects')">
          <Icon name="grid" :size="13" /><span>项目</span>
          <span v-if="runningCount" class="tab-run" :title="`运行中 ${runningCount} 个项目`"
            ><i class="tab-run-dot"></i>{{ runningCount }}</span
          >
          <span v-if="totalChanges" class="tab-count amber" title="所有项目改动文件合计">{{ totalChanges }}</span>
        </button>
      </div>

      <template v-if="state.view === 'sessions'">
        <button class="new-btn" @click="onQuickCreate"><Icon name="plus" :size="14" />新建会话</button>
        <button class="link-btn" @click="showWorkspace = true"><Icon name="folder" :size="13" />设置工作目录</button>

        <div class="session-list">
          <div v-for="g in groups" :key="g.key" class="session-group">
            <button class="group-title" :title="g.key" @click="toggleGroup(g.key)">
              <Icon name="chevron" :size="12" class="group-arrow" :class="{ collapsed: isCollapsed(g.key) }" />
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
                @contextmenu.prevent.stop="openSessionMenu($event, s)"
              >
                <span class="dot" :class="{ on: s.alive }" :title="s.alive ? '终端运行中' : '未启动'"></span>
                <div class="session-meta">
                  <template v-if="taskBySession.get(s.id)">
                    <div class="session-name task-name" :title="taskBySession.get(s.id).text">
                      {{ taskBySession.get(s.id).text }}
                    </div>
                    <div class="session-cwd task-sub">
                      <span class="task-mini-status" :class="'ts-' + taskBySession.get(s.id).status">{{
                        taskStatusLabel(taskBySession.get(s.id).status)
                      }}</span>
                      <span class="task-sub-cwd" :title="s.cwd">· {{ shortCwd(s.cwd) }}</span>
                    </div>
                  </template>
                  <template v-else>
                    <div class="session-name" :title="s.name">{{ s.name }}</div>
                    <div class="session-cwd" :title="s.cwd">{{ shortCwd(s.cwd) }}</div>
                  </template>
                </div>
                <button class="icon-btn" title="删除会话" @click.stop="removeSession(s)"><Icon name="close" :size="11" /></button>
              </div>
            </template>
          </div>
          <!-- 历史会话按需加载：首屏只拉最近一页，更早的点这里再拉 -->
          <button
            v-if="hasMoreSessions"
            type="button"
            class="session-more"
            :disabled="state.sessionFetching || !state.connected"
            :title="`再加载更早的历史会话（已加载 ${state.sessions.length} / 共 ${state.sessionTotal}）`"
            @click="loadMoreSessions()"
          >
            <Icon name="chevron" :size="12" />
            {{ state.sessionFetching ? '加载中…' : `加载更早的会话（还有 ${moreSessionCount} 条）` }}
          </button>
          <div v-if="!state.sessions.length" class="empty-list">
            还没有会话<br />点上面「新建会话」起一个 cmd
          </div>
        </div>
      </template>

      <div v-else-if="state.view === 'projects'" class="session-list project-list">
        <div
          v-for="p in state.projects"
          :key="p.id"
          class="session-item project-item"
          :class="{ active: p.id === state.activeProjectId }"
          @click="selectProject(p.id)"
        >
          <span class="dot" :class="statusDotClass(p)" :title="stateLabel(p)"></span>
          <div class="session-meta">
            <div class="session-name" :title="p.name">
              <span class="name-text">{{ p.name }}</span>
              <span
                v-if="profileLabel(p)"
                class="profile-pill"
                :class="{ warn: profileIsWarn(p) }"
                :title="profileTitle(p)"
                >{{ profileLabel(p) }}</span
              >
              <span v-if="changeCount(p) > 0" class="change-mark" :title="changeTitle(p)"><i class="change-dot"></i>{{ changeCount(p) }}</span>
            </div>
            <div class="project-sub" :title="p.command || p.rel">
              <span class="kind-tag">{{ kindLabel(p.kind) }}</span>
              <span class="project-cmd">
                <template v-if="p.nodeVersion">node {{ p.nodeVersion }} · </template>{{ canRun(p) ? projectSummary(p) : '需配置' }}
              </span>
              <span v-if="p.port" class="port-tag">:{{ p.port }}</span>
            </div>
          </div>
          <button
            class="proj-toggle"
            :disabled="!canRun(p)"
            :title="p.state === 'running' ? '停止' : '启动'"
            @click.stop="toggleProject(p)"
          >
            <Icon :name="p.state === 'running' ? 'stop' : 'play'" :size="11" />
          </button>
        </div>
        <div v-if="!state.projects.length" class="empty-list">
          没有发现可管理的项目<br />（自动扫描 D:\Codes 与 D:\Codes\projects）
        </div>
      </div>

      <div v-else class="session-list task-side">
        <div class="task-side-title">概览</div>
        <div class="task-side-row">
          <span class="task-side-dot run"></span><span>进行中</span><b>{{ taskRunningCount }}</b>
        </div>
        <div class="task-side-row">
          <span class="task-side-dot review"></span><span>待验收</span><b>{{ taskReviewCount }}</b>
        </div>
        <div class="task-side-row">
          <span class="task-side-dot warn"></span><span>需处理</span><b>{{ taskAttentionCount }}</b>
        </div>
        <button
          type="button"
          class="task-side-row task-side-btn"
          title="打开暂存队列：勾选要执行的 / 全部执行"
          @click="focusTaskQueue"
        >
          <span class="task-side-dot idle"></span><span>排队中</span><b>{{ taskQueuedCount }}</b>
        </button>
        <div class="task-side-row">
          <span class="task-side-dot done"></span><span>已完成</span><b>{{ taskDoneCount }}</b>
        </div>
        <div class="task-side-hint">并行上限 {{ state.taskMax }} 条 · 与入队列无关</div>
      </div>

      <button
        type="button"
        class="sidebar-foot sidebar-foot-btn"
        :class="{ on: state.remote.enabled }"
        :title="state.remote.error || '手机访问：开启远程访问、查看访问令牌 / 配对二维码 / frp 配置'"
        @click="openMobileDialog"
      >
        <Icon name="phone" :size="12" />
        <span>{{ remoteSummary }}</span>
      </button>
    </aside>

    <main
      class="main"
      :class="{ 'drag-over': dragOver }"
      @dragenter.prevent.stop="onDragEnter"
      @dragover.prevent.stop="onDragOver"
      @dragleave.prevent.stop="onDragLeave"
      @drop.prevent.stop="onDrop"
    >
      <header v-if="state.view === 'sessions' && active" class="topbar" :class="{ 'task-topbar': !!activeTask }">
        <div class="topbar-info">
          <template v-if="activeTask">
            <div class="topbar-req-head">
              <span class="task-mini-status" :class="'ts-' + activeTask.status">{{ taskStatusLabel(activeTask.status) }}</span>
              <span class="topbar-req-tag">自动需求</span>
              <span class="topbar-req-cwd" :title="active.cwd">{{ active.cwd }}</span>
            </div>
            <div
              class="topbar-req"
              :class="{ expanded: reqExpanded }"
              :title="reqExpanded ? '点击收起' : '点击展开完整需求'"
              @click="reqExpanded = !reqExpanded"
            >
              {{ activeTask.text }}
            </div>
          </template>
          <template v-else>
            <div class="topbar-name" :title="active.name">{{ active.name }}</div>
            <div class="topbar-cwd" :title="active.cwd">{{ active.cwd }}</div>
          </template>
        </div>
        <div class="topbar-actions">
          <button
            v-if="activeTask && activeTask.status === 'done'"
            class="btn"
            title="输入新的需求，fork 一个新会话（带上这段对话的历史记录）接着做；原会话保持已完成"
            @click="forkTarget = activeTask"
          >
            <Icon name="plus" :size="13" />继续对话
          </button>
          <button
            v-if="activeTask"
            class="btn"
            title="回到需求调度页查看 / 确认这个需求"
            @click="switchView('tasks')"
          >
            <Icon name="list" :size="13" />需求页
          </button>
          <button class="btn" @click="renameTarget = active"><Icon name="edit" :size="13" />重命名</button>
        </div>
      </header>

      <header v-if="state.view === 'projects' && activeProject" class="topbar">
        <div class="topbar-info">
          <div class="topbar-name" :title="activeProject.name">
            {{ activeProject.name }}
            <span class="proj-state" :class="stateClass(activeProject)">{{ stateLabel(activeProject) }}</span>
          </div>
          <div class="topbar-cwd" :title="activeProject.command || activeProject.dir">
            <template v-if="activeProject.nodeVersion">node {{ activeProject.nodeVersion }} · </template>{{ canRun(activeProject) ? projectSummary(activeProject) : '未识别启动命令：在 projects.config.json 的 overrides 里配 command / commands / port' }}
            <template v-if="activeProject.port"> · 端口 {{ activeProject.port }}</template>
          </div>
          <div v-if="projectProfiles(activeProject).length" class="profile-bar">
            <span class="profile-bar-label">配置文件</span>
            <div class="profile-seg" role="radiogroup" aria-label="配置文件版本">
              <button
                v-for="pf in projectProfiles(activeProject)"
                :key="pf.key"
                type="button"
                role="radio"
                class="profile-seg-btn"
                :class="{
                  active: pf.key === activeProject.profile,
                  warn: pf.key === activeProject.profile && profileIsWarnKey(activeProject, pf.key),
                }"
                :aria-checked="pf.key === activeProject.profile"
                :disabled="activeProject.state === 'running'"
                :title="[pf.label, pf.description].filter(Boolean).join(' · ')"
                @click="chooseProfile(activeProject, pf.key)"
              >
                {{ pf.label }}
              </button>
            </div>
            <span v-if="activeProfile(activeProject)" class="profile-desc">{{ activeProfile(activeProject).description }}</span>
            <span v-if="activeProject.state === 'running'" class="profile-lock">运行中，先停止再切换</span>
          </div>
        </div>
        <div class="topbar-actions">
          <button
            class="btn"
            :class="{ 'is-on': filesOpen }"
            :title="filesOpen ? '隐藏文件浏览' : '显示文件浏览'"
            @click="toggleFiles"
          >
            <Icon name="folder" :size="13" />文件
          </button>
          <button
            class="btn primary"
            :disabled="!canRun(activeProject) || activeProject.state === 'running'"
            @click="startProject(activeProject.id)"
          >
            <Icon name="play" :size="12" />启动
          </button>
          <button
            class="btn danger"
            :disabled="activeProject.state !== 'running'"
            @click="stopProject(activeProject.id)"
          >
            <Icon name="stop" :size="12" />停止
          </button>
          <button class="btn" :disabled="!canRun(activeProject)" @click="restartProject(activeProject.id)">
            <Icon name="restart" :size="13" />重启
          </button>
          <button class="btn" :disabled="!activeProject.port" @click="openProjectUrl(activeProject)">
            <Icon name="external" :size="13" />打开地址
          </button>
        </div>
      </header>

      <div v-show="state.view === 'sessions'" class="terminals">
        <div v-if="!active" class="empty-main">
          <div class="empty-badge"><Icon name="terminal" :size="30" /></div>
          <div class="empty-title">Workstation</div>
          <div class="empty-sub">点「新建会话」直接起一个 pi，主题会自动总结</div>
          <button class="new-btn big" @click="onQuickCreate"><Icon name="plus" :size="15" />新建会话</button>
          <button class="link-btn" @click="showWorkspace = true"><Icon name="folder" :size="13" />设置工作目录</button>
        </div>
        <TerminalPane
          v-for="id in state.openIds"
          v-show="id === state.activeId"
          :key="id"
          :session-id="id"
          :active="id === state.activeId && state.view === 'sessions'"
        />
      </div>

      <div v-if="state.view === 'sessions' && active" class="mobile-keys" aria-label="终端辅助按键">
        <button
          v-for="k in MOBILE_KEYS"
          :key="k.label"
          type="button"
          class="mkey"
          :title="k.title"
          @click="sendMobileKey(k.seq)"
        >
          {{ k.label }}
        </button>
      </div>

      <div v-show="state.view === 'projects'" class="projects-view">
        <template v-if="activeProject">
          <div v-if="activeChanges.isRepo" class="changes-panel">
            <div class="changes-head" @click="changesOpen = !changesOpen">
              <Icon name="chevron" :size="12" class="group-arrow" :class="{ collapsed: !changesOpen }" />
              <span class="changes-title">改动文件</span>
              <span v-if="activeChanges.files.length" class="change-mark"><i class="change-dot"></i>{{ activeChanges.files.length }}</span>
              <span v-else class="changes-clean">工作区干净</span>
              <button class="btn tiny" title="手动刷新改动" @click.stop="refreshProjectChanges">刷新</button>
            </div>
            <div v-if="changesOpen && activeChanges.files.length" class="changes-list">
              <div
                v-for="f in activeChanges.files"
                :key="f.path"
                class="change-row"
                :class="'chg-' + f.label"
                :title="'点击查看改动：' + f.path"
                @click="openDiff(f.path)"
              >
                <span class="chg-code">{{ f.code }}</span>
                <span class="chg-path">{{ f.path }}</span>
                <span class="chg-label">{{ changeLabel(f.label) }}</span>
              </div>
            </div>
          </div>
          <div class="projects-body">
            <ProjectFiles
              v-if="filesOpen"
              :key="activeProject.id"
              :project-id="activeProject.id"
              :project-dir="activeProject.dir"
              @open="openFilePreview"
            />
            <!-- 右侧区域：点改动文件 → diff；点文件树 → 文件预览；关掉预览回到日志终端 -->
            <DiffPane
              v-if="preview && preview.kind === 'diff'"
              :key="preview.id + ':' + preview.path"
              :project-id="preview.id"
              :rel-path="preview.path"
              :project-dir="preview.dir"
              @close="preview = null"
            />
            <FilePreviewPane
              v-else-if="preview && preview.kind === 'file'"
              :key="preview.id + ':' + preview.path"
              :project-id="preview.id"
              :rel-path="preview.path"
              :project-dir="preview.dir"
              @close="preview = null"
            />
            <ProjectPane
              v-show="!preview"
              :key="activeProject.id"
              :project-id="activeProject.id"
              :active="state.view === 'projects' && !preview"
            />
          </div>
        </template>
        <div v-else class="empty-main">
          <div class="empty-badge"><Icon name="grid" :size="28" /></div>
          <div class="empty-title">项目</div>
          <div class="empty-sub">从左侧选择项目查看日志，点 ▶ 启动 / ■ 停止</div>
        </div>
      </div>

      <TaskPane v-show="state.view === 'tasks'" />

      <div v-if="state.toasts.length" class="task-toasts">
        <div
          v-for="t in state.toasts"
          :key="t.id"
          class="task-toast"
          :class="'k-' + t.kind"
          @click="onTaskToastClick(t)"
        >
          <span class="task-toast-bar"></span>
          <div class="task-toast-main">
            <div class="task-toast-title">{{ t.title }}</div>
            <div class="task-toast-text">{{ t.text }}</div>
          </div>
          <button class="task-toast-x" title="关闭" @click.stop="dismissToast(t.id)">
            <Icon name="close" :size="10" />
          </button>
        </div>
      </div>

      <div v-if="state.message" class="toast">{{ state.message }}</div>
    </main>

    <!-- 侧栏会话右键菜单（贴着鼠标弹）：Fork 新会话（复制 pi 对话历史）/ 关闭会话（小点变灰）/ 删除会话 -->
    <div
      v-if="sessionMenu && sessionMenuSession"
      class="ctx-menu"
      role="menu"
      :style="{ left: sessionMenu.x + 'px', top: sessionMenu.y + 'px' }"
      @contextmenu.prevent
    >
      <div class="ctx-head" :title="sessionMenuTitle">{{ sessionMenuTitle }}</div>
      <button
        type="button"
        class="ctx-item"
        role="menuitem"
        :disabled="sessionMenuSession.launch !== 'pi'"
        :title="
          sessionMenuSession.launch === 'pi'
            ? '复制这个会话的 pi 对话历史，fork 出一个新会话接着聊（原会话不动）'
            : '这个会话不是 pi 会话，没有可复制的对话历史'
        "
        @click="onSessionMenuFork"
      >
        <Icon name="branch" :size="12" /><span>Fork 会话</span>
      </button>
      <button
        type="button"
        class="ctx-item"
        role="menuitem"
        :disabled="!sessionMenuSession.alive"
        :title="
          sessionMenuSession.alive
            ? '结束这个会话的终端进程（会话保留，小点变灰；再点会话可重新打开）'
            : '会话没有在运行'
        "
        @click="onSessionMenuClose"
      >
        <Icon name="power" :size="12" /><span>关闭会话</span>
      </button>
      <button
        type="button"
        class="ctx-item danger"
        role="menuitem"
        title="删除会话并结束其中的终端"
        @click="onSessionMenuDelete"
      >
        <Icon name="trash" :size="12" /><span>删除会话</span>
      </button>
    </div>

    <WorkspaceDialog v-if="showWorkspace" @close="showWorkspace = false" />
    <RenameDialog v-if="renameTarget" :session="renameTarget" @close="renameTarget = null" />
    <TaskForkDialog v-if="forkTarget" :task="forkTarget" @close="forkTarget = null" />
    <MobileAccessDialog v-if="showMobile" @close="showMobile = false" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import TerminalPane from './TerminalPane.vue';
import ProjectPane from './ProjectPane.vue';
import ProjectFiles from './ProjectFiles.vue';
import Icon from './Icon.vue';
import WorkspaceDialog from './WorkspaceDialog.vue';
import RenameDialog from './RenameDialog.vue';
import TaskForkDialog from './TaskForkDialog.vue';
import DiffPane from './DiffPane.vue';
import FilePreviewPane from './FilePreviewPane.vue';
import TaskPane from './TaskPane.vue';
import MobileAccessDialog from './MobileAccessDialog.vue';
import {
  state,
  initClient,
  selectSession,
  deleteSession,
  forkSession,
  closeSession,
  quickCreateSession,
  showMessage,
  sendInput,
  setView,
  selectProject,
  startProject,
  stopProject,
  restartProject,
  openProjectUrl,
  refreshProjects,
  refreshProjectChanges,
  dismissToast,
  openTaskSession,
  setProjectProfile,
  focusTaskQueue,
  loadMoreSessions,
} from './client.js';
import { formatDroppedPaths } from './drop.js';
import { clampMenuPosition } from './context-menu.js';
import { parseDayCollapse, migrateLegacyCollapsed, isDayCollapsed, toggleDayCollapsed } from './session-collapse.js';
import { remoteStatusSummary } from './remote-access.js';

const showWorkspace = ref(false);
const showMobile = ref(false);
const drawerOpen = ref(false);
const renameTarget = ref(null);
const forkTarget = ref(null);
/** 标题栏里显示当前视图名（需求调度 / 会话 / 项目） */
const VIEW_LABEL = { tasks: '需求调度', sessions: '会话', projects: '项目' };
const viewLabel = computed(() => VIEW_LABEL[state.view] || '');
const remoteSummary = computed(() => remoteStatusSummary(state.remote));
/** Android WebView 壳注入的 JS 桥（window.WorkstationAndroid）：用于「服务器设置」返回配对页 */
const isAndroidApp = typeof window !== 'undefined' && !!window.WorkstationAndroid;
function openAndroidSettings() {
  try {
    window.WorkstationAndroid.openSettings();
  } catch {}
}
function openMobileDialog() {
  drawerOpen.value = false;
  showMobile.value = true;
}
/** 手机终端辅助按键：软键盘打不出的 Esc / Tab / Ctrl+C / 方向键 / pi 滚上滚下（F9/F10） */
const MOBILE_KEYS = [
  { label: 'Esc', title: 'Esc', seq: '' },
  { label: 'Tab', title: 'Tab', seq: '	' },
  { label: '^C', title: 'Ctrl+C', seq: '' },
  { label: '↑', title: '方向上', seq: '[A' },
  { label: '↓', title: '方向下', seq: '[B' },
  { label: '←', title: '方向左', seq: '[D' },
  { label: '→', title: '方向右', seq: '[C' },
  { label: '滚上', title: 'pi 终端向上滚（F9）', seq: '[20~' },
  { label: '滚下', title: 'pi 终端向下滚（F10）', seq: '[21~' },
];
function sendMobileKey(seq) {
  if (state.activeId) sendInput(state.activeId, seq);
}
watch(
  () => [state.view, state.activeId, state.activeProjectId],
  () => {
    drawerOpen.value = false;
  }
);
/** 右侧区域的预览：null = 日志终端；{ kind:'diff'|'file', id, path, dir } */
const preview = ref(null);
const FILES_OPEN_KEY = 'workstation.filesOpen';
const filesOpen = ref(localStorage.getItem(FILES_OPEN_KEY) !== '0');

function openDiff(relPath) {
  const p = activeProject.value;
  if (!p) return;
  preview.value = { kind: 'diff', id: p.id, path: relPath, dir: p.dir };
}

function toggleFiles() {
  filesOpen.value = !filesOpen.value;
  try {
    localStorage.setItem(FILES_OPEN_KEY, filesOpen.value ? '1' : '0');
  } catch {}
}

function openFilePreview(relPath) {
  const p = activeProject.value;
  if (!p) return;
  preview.value = { kind: 'file', id: p.id, path: relPath, dir: p.dir };
}

// 切换项目时关掉预览（避免看到上一个项目的文件/diff）
watch(
  () => state.activeProjectId,
  () => {
    preview.value = null;
  }
);

const active = computed(() => state.sessions.find((s) => s.id === state.activeId) || null);

/* ---------- 任务会话：侧栏/顶栏直接展示需求正文，一看就知道是哪个需求 ---------- */
const taskBySession = computed(() => {
  const map = new Map();
  for (const t of state.tasks) {
    if (t && t.sessionId) map.set(t.sessionId, t);
  }
  return map;
});
const activeTask = computed(() =>
  state.activeId ? taskBySession.value.get(state.activeId) || null : null
);
const reqExpanded = ref(false);
watch(
  () => state.activeId,
  () => {
    reqExpanded.value = false;
  }
);

const TASK_STATUS_LABEL = {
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
function taskStatusLabel(status) {
  return TASK_STATUS_LABEL[status] || status || '';
}

/* ---------- 项目视图 ---------- */
const activeProject = computed(
  () => state.projects.find((p) => p.id === state.activeProjectId) || null
);
const totalChanges = computed(() => state.projects.reduce((n, p) => n + changeCount(p), 0));
/** 运行中的项目数，标在「项目」页签上（>0 时显示绿点 + 数字） */
const runningCount = computed(() => state.projects.filter((p) => p.state === 'running').length);

/* ---------- 需求调度（侧栏徽标 / 汇总 / 提醒） ---------- */
const taskActiveCount = computed(() => state.taskCounts.queued + state.taskCounts.active);
const taskReviewCount = computed(() => state.taskCounts.review);
const taskAttentionCount = computed(() => state.taskCounts.attention);
const taskRunningCount = computed(() => state.taskCounts.active);
const taskQueuedCount = computed(() => state.taskCounts.queued);
/* ---------- 侧栏会话：历史按需加载（首屏只拉最近一页，更早的点按钮再拉） ---------- */
const hasMoreSessions = computed(() => state.sessionCursor < state.sessionTotal);
const moreSessionCount = computed(() => Math.max(0, state.sessionTotal - state.sessionCursor));
const taskDoneCount = computed(() => state.taskCounts.done);

function onTaskToastClick(t) {
  dismissToast(t.id);
  const task = state.tasks.find((x) => x.id === t.taskId);
  if (t.kind === 'review' || t.kind === 'done') {
    switchView('tasks');
    return;
  }
  if (task && task.sessionId && state.sessions.some((s) => s.id === task.sessionId)) {
    openTaskSession(task);
  } else {
    switchView('tasks');
  }
}

function switchView(view) {
  setView(view);
  drawerOpen.value = false;
  if (view === 'projects') refreshProjects();
}

function toggleProject(p) {
  if (!canRun(p)) {
    selectProject(p.id);
    return;
  }
  if (p.state === 'running') stopProject(p.id);
  else startProject(p.id);
}

function canRun(p) {
  return !!(p && ((p.commands && p.commands.length) || p.command));
}

function projectSummary(p) {
  if (p && p.commands && p.commands.length) {
    return p.commands
      .filter((s) => !(s.once || s.whenMissing))
      .map((s) => s.name || s.command)
      .join(' + ');
  }
  return (p && p.command) || '';
}

/* ---------- 项目配置文件档位（测试配置 / 正式配置…） ---------- */
function projectProfiles(p) {
  return p && Array.isArray(p.profiles) ? p.profiles : [];
}

function activeProfile(p) {
  return projectProfiles(p).find((pf) => pf.key === p.profile) || null;
}

function profileLabel(p) {
  const pf = activeProfile(p);
  if (!pf) return '';
  return pf.shortLabel || pf.label || pf.key;
}

function profileTitle(p) {
  const pf = activeProfile(p);
  if (!pf) return '';
  return [pf.label || pf.key, pf.description].filter(Boolean).join(' · ');
}

function profileIsWarnKey(p, key) {
  const pf = projectProfiles(p).find((x) => x.key === key) || null;
  return !!(pf && (pf.tone === 'warn' || pf.tone === 'danger'));
}

function profileIsWarn(p) {
  const pf = activeProfile(p);
  if (!pf) return false;
  return pf.tone === 'warn' || pf.tone === 'danger';
}

function chooseProfile(p, key) {
  if (!p || p.profile === key) return;
  if (p.state === 'running') {
    showMessage('项目运行中，请先停止再切换配置文件');
    return;
  }
  setProjectProfile(p.id, key);
}

function statusDotClass(p) {
  if (p.state === 'running') return p.port && !p.portReady ? 'on starting' : 'on';
  if (p.state === 'exited') return 'err';
  return '';
}

function stateClass(p) {
  if (p.state === 'running') return 'st-run';
  if (p.state === 'exited') return 'st-exit';
  return 'st-idle';
}

function stateLabel(p) {
  if (p.state === 'running') return p.port && !p.portReady ? '启动中…' : '运行中';
  if (p.state === 'exited') return `已退出（${p.exitCode ?? '?'}）`;
  return canRun(p) ? '已停止' : '需配置';
}

function kindLabel(kind) {
  if (kind === 'frontend') return '前端';
  if (kind === 'backend') return '后端';
  return '其它';
}

/* 侧栏只显示路径末两段（完整路径在 title 里），避免一行全是 D:\Codes\… */
function shortCwd(cwd) {
  if (!cwd) return '';
  const parts = String(cwd).replace(/[\\/]+$/, '').split(/[\\/]/);
  if (parts.length <= 2) return cwd;
  return `…\\${parts.slice(-2).join('\\')}`;
}

/* ---------- 项目改动文件（git status） ---------- */
const changesOpen = ref(true);
const activeChanges = computed(() => {
  const id = activeProject.value && activeProject.value.id;
  const c = id ? state.projectChanges[id] : null;
  return c || { isRepo: false, files: [] };
});

function changeCount(p) {
  const c = p && state.projectChanges[p.id];
  return c && Array.isArray(c.files) ? c.files.length : 0;
}

function changeTitle(p) {
  const c = p && state.projectChanges[p.id];
  if (!c || !Array.isArray(c.files) || !c.files.length) return '';
  const head = c.files
    .slice(0, 8)
    .map((f) => `${f.code} ${f.path}`)
    .join('\n');
  return c.files.length > 8 ? `${head}\n… 共 ${c.files.length} 个改动文件` : head;
}

function changeLabel(label) {
  const map = {
    modified: '修改',
    added: '新增',
    untracked: '新文件',
    deleted: '删除',
    renamed: '重命名',
    conflict: '冲突',
  };
  return map[label] || label || '';
}

/* ---------- 侧栏：按创建日期分组（今天默认展开，其它日期默认折叠） ---------- */
const LEGACY_COLLAPSE_KEY = 'workstation.collapsedDays';
const COLLAPSE_KEY = 'workstation.dayCollapsed';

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

function todayDayKey() {
  return dayKeyFromDate(new Date());
}

function loadCollapsed() {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY);
    if (raw) return parseDayCollapse(raw);
  } catch {}
  // 旧版只记了「折叠过的日期数组」：迁移成显式记录；其余日期按新默认（今天展开、过去折叠）
  try {
    return migrateLegacyCollapsed(localStorage.getItem(LEGACY_COLLAPSE_KEY));
  } catch {
    return {};
  }
}

function isCollapsed(key) {
  return isDayCollapsed(collapsed, key, todayDayKey());
}

function toggleGroup(key) {
  const next = toggleDayCollapsed(collapsed, key, todayDayKey());
  for (const k of Object.keys(collapsed)) delete collapsed[k];
  Object.assign(collapsed, next);
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed));
  } catch {}
}

function removeSession(session) {
  if (session) deleteSession(session.id);
}

/* ---------- 侧栏会话右键菜单：Fork 新会话 / 关闭会话 / 删除会话 ---------- */
/** { id, x, y } | null：右键弹菜单时记下目标会话 id 和鼠标位置 */
const sessionMenu = ref(null);
/** 菜单尺寸（与 style.css 的 .ctx-menu 对齐）：只用来算贴边时往哪边翻 */
const CTX_MENU_SIZE = { width: 200, height: 142 };
/** 菜单目标会话：按 id 从 state.sessions 现取（alive 会随广播更新，菜单里的禁用态不会拿到旧对象） */
const sessionMenuSession = computed(() => {
  const m = sessionMenu.value;
  return m ? state.sessions.find((s) => s.id === m.id) || null : null;
});
/** 菜单头显示的会话名：任务会话跟侧栏一样用需求正文（否则用会话名） */
const sessionMenuTitle = computed(() => {
  const s = sessionMenuSession.value;
  if (!s) return '';
  const t = taskBySession.value.get(s.id);
  return (t && t.text) || s.name || '';
});

function openSessionMenu(ev, session) {
  if (!session) return;
  const pos = clampMenuPosition({
    x: ev.clientX,
    y: ev.clientY,
    ...CTX_MENU_SIZE,
    vw: window.innerWidth,
    vh: window.innerHeight,
  });
  sessionMenu.value = { id: session.id, x: pos.x, y: pos.y };
}

function closeSessionMenu() {
  if (sessionMenu.value) sessionMenu.value = null;
}

/** 菜单动作前先把目标会话记下来（closeSessionMenu 之后 sessionMenuSession 就没了） */
function takeSessionMenuTarget() {
  const s = sessionMenuSession.value;
  closeSessionMenu();
  return s;
}

function onSessionMenuFork() {
  const s = takeSessionMenuTarget();
  if (s) forkSession(s.id);
}

function onSessionMenuClose() {
  const s = takeSessionMenuTarget();
  if (s) closeSession(s.id);
}

function onSessionMenuDelete() {
  const s = takeSessionMenuTarget();
  if (s) removeSession(s);
}

/** 点菜单外面 / 按 Esc / 窗口失焦 / 滚动都收起菜单（菜单里的 mousedown 不关，否则点不到按钮） */
function onMenuGlobalMouseDown(ev) {
  if (!sessionMenu.value) return;
  if (ev.target instanceof Element && ev.target.closest('.ctx-menu')) return;
  closeSessionMenu();
}

function onMenuGlobalKeyDown(ev) {
  if (ev.key === 'Escape') closeSessionMenu();
}

watch(
  () => state.view,
  () => closeSessionMenu()
);

async function onQuickCreate() {
  const session = await quickCreateSession();
  if (!session) showMessage('创建失败：服务未连接，稍后再试');
}

/* ---------- 拖文件到窗口主区：把路径插入当前会话的输入行 ---------- */
const dragOver = ref(false);
let dragDepth = 0;

function droppedPaths(ev) {
  const files = ev.dataTransfer ? Array.from(ev.dataTransfer.files || []) : [];
  const api = typeof window !== 'undefined' ? window.workstation : null;
  return files.map((f) => {
    let p = '';
    try {
      p = api && api.getPathForFile ? api.getPathForFile(f) : '';
    } catch {}
    return p || f.name || '';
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

function onDrop(ev) {
  dragDepth = 0;
  dragOver.value = false;
  if (state.view !== 'sessions') {
    showMessage('拖文件插入路径只在会话页可用');
    return;
  }
  const activeId = state.activeId;
  if (!activeId) {
    showMessage('先打开一个会话，再把文件拖进来');
    return;
  }
  const paths = droppedPaths(ev);
  if (!paths.length) return;
  const text = formatDroppedPaths(paths);
  if (!text) return;
  sendInput(activeId, text);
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
  window.addEventListener('mousedown', onMenuGlobalMouseDown, true);
  window.addEventListener('keydown', onMenuGlobalKeyDown);
  window.addEventListener('blur', closeSessionMenu);
  window.addEventListener('resize', closeSessionMenu);
  window.addEventListener('scroll', closeSessionMenu, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('dragover', preventFileNavigation);
  window.removeEventListener('drop', preventFileNavigation);
  window.removeEventListener('mousedown', onMenuGlobalMouseDown, true);
  window.removeEventListener('keydown', onMenuGlobalKeyDown);
  window.removeEventListener('blur', closeSessionMenu);
  window.removeEventListener('resize', closeSessionMenu);
  window.removeEventListener('scroll', closeSessionMenu, true);
});
</script>
