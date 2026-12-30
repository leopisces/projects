import { reactive } from 'vue';
import { normalizeRemoteState, buildPairUrl } from './remote-access.js';

export const state = reactive({
  token: '',
  connected: false,
  message: '',
  sessions: [],
  /** 会话总条数（历史会话按需加载：先只拉最近一页，点「加载更早的会话」再拉下一页） */
  sessionTotal: 0,
  /** 已从服务端取回的会话条数（下一页的 offset） */
  sessionCursor: 0,
  sessionFetching: false,
  /** 已知被删除的会话 id（历史会话未加载时先不显示；点「打开会话」取不到也会记进来） */
  sessionsDeleted: new Set(),
  activeId: null,
  openIds: [],
  piDirs: [],
  piDirsLoading: false,
  view: 'sessions',
  projects: [],
  activeProjectId: null,
  projectChanges: {},
  workspaceRoot: '',
  /* 自动需求任务（历史任务按需分页：state.tasks 只放已加载的那几页） */
  tasks: [],
  /** 服务端分档计数：{ all, active, queued, review, attention, done }（未加载的历史也计入） */
  taskCounts: { all: 0, active: 0, queued: 0, review: 0, attention: 0, done: 0 },
  /** 任务总条数（= 服务端 counts.all） */
  taskTotal: 0,
  /** 已按规范顺序从服务端取回的任务条数（下一页的 offset） */
  taskCursor: 0,
  taskFetching: false,
  /** 当前生效的同时执行上限（服务端动态配置，task_settings_set 可改） */
  taskMax: 9,
  /** 暂存队列自动执行状态（服务端 tasks / tasks_meta 消息下发）：{ enabled, intervalMs, lastScanAt, nextScanAt } */
  taskAuto: { enabled: false, intervalMs: 300000, lastScanAt: null, nextScanAt: null },
  toasts: [],
  notifyPermission: 'default',
  /* 点侧标「排队中」时自增，需求页监听后把暂存队列区滚进视野（同时展开） */
  taskQueueFocusTick: 0,
  /* 手机访问 / 远程访问状态（WS remote_status 下发） */
  remote: normalizeRemoteState(null),
});

/** id -> { term, fit, doFit, attached } */
const panes = new Map();
/** id -> { term, doFit, reset } */
const projectPanes = new Map();
let socket = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let reqSeq = 0;
const pending = new Map();
const pendingTasks = new Map();
const pendingWorkspace = new Map();
const pendingSessions = new Map();
const pendingTaskFork = new Map();
const pendingSessionFork = new Map();
const pendingRemote = new Map();
let messageTimer = null;

export function showMessage(text) {
  state.message = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    if (state.message === text) state.message = '';
  }, 6000);
}

export function initClient() {
  try {
    state.notifyPermission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  } catch {
    state.notifyPermission = 'unsupported';
  }
  window.addEventListener('focus', stopTitleFlash);
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('token');
  if (fromUrl) sessionStorage.setItem('workstation.token', fromUrl);
  state.token = fromUrl || sessionStorage.getItem('workstation.token') || '';
  // 没有 token 时也发起连接：登录页 / 配对链接拿到的 HttpOnly cookie 同样可以鉴权
  // （新标签页 / 刷新后不用再把 ?token= 带在地址栏里）
  connect();
}

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws${state.token ? `?token=${encodeURIComponent(state.token)}` : ''}`;
  const ws = new WebSocket(wsUrl);
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectAttempts = 0;
    state.connected = true;
    if (state.message && state.message.startsWith('连接已断开')) state.message = '';
    send({ type: 'list' });
    send({ type: 'projects_list' });
    send({ type: 'tasks_list' });
    send({ type: 'remote_status_get' });
    for (const [id, pane] of panes) {
      pane.attached = false;
      if (typeof pane.isActive === 'function' ? pane.isActive() : true) attach(id);
    }
    for (const id of projectPanes.keys()) send({ type: 'project_logs', id });
  };

  ws.onmessage = (ev) => {
    if (socket !== ws) return;
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleMessage(msg);
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    state.connected = false;
    for (const pane of panes.values()) pane.attached = false;
    for (const [, resolve] of pending) resolve(null);
    pending.clear();
    for (const [, resolve] of pendingTasks) resolve(null);
    pendingTasks.clear();
    for (const [, resolve] of pendingWorkspace) resolve(null);
    pendingWorkspace.clear();
    for (const [, resolve] of pendingSessions) resolve(null);
    pendingSessions.clear();
    for (const [, resolve] of pendingSessionFork) resolve(null);
    pendingSessionFork.clear();
    for (const [, resolve] of pendingRemote) resolve(null);
    pendingRemote.clear();
    state.sessionFetching = false;
    state.taskFetching = false;
    reconnectAttempts += 1;
    if (reconnectAttempts === 4) {
      showMessage('连接失败：需要访问令牌或令牌已失效，请用配对链接重新打开 / 在登录页输入访问令牌');
    }
    reconnectTimer = setTimeout(connect, Math.min(5000, 500 * reconnectAttempts));
  };

  ws.onerror = () => {};
}

function send(msg) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(msg));
  return true;
}

function upsert(session) {
  if (!session) return;
  const idx = state.sessions.findIndex((s) => s.id === session.id);
  if (idx >= 0) state.sessions[idx] = session;
  else state.sessions.push(session);
}

function normalizeTaskCounts(c) {
  const src = c && typeof c === 'object' ? c : {};
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  return {
    all: n(src.all),
    active: n(src.active),
    queued: n(src.queued),
    review: n(src.review),
    attention: n(src.attention),
    done: n(src.done),
  };
}

function applyTaskAuto(a) {
  if (!a || typeof a !== 'object') return;
  state.taskAuto = {
    enabled: a.enabled === true,
    intervalMs: Number.isFinite(a.intervalMs) && a.intervalMs > 0 ? a.intervalMs : 300000,
    lastScanAt: typeof a.lastScanAt === 'string' ? a.lastScanAt : null,
    nextScanAt: typeof a.nextScanAt === 'string' ? a.nextScanAt : null,
  };
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'list': {
      // 历史会话按需加载：offset=0 是首屏 / 重连（换成最近一页），带 offset 是「加载更早的会话」
      const page = Array.isArray(msg.sessions) ? msg.sessions : [];
      const offset = Number.isFinite(msg.offset) ? msg.offset : 0;
      if (offset === 0) {
        // 已经打开的会话（可能是之前按需取过的历史会话）不能被首屏换走，否则终端会凭空关掉
        const keep = state.sessions.filter(
          (s) => (state.openIds.includes(s.id) || s.id === state.activeId) && !page.some((x) => x.id === s.id)
        );
        state.sessions = keep.length ? [...page, ...keep] : page;
        state.sessionCursor = page.length;
        for (const s of page) state.sessionsDeleted.delete(s.id);
        const ids = new Set(state.sessions.map((s) => s.id));
        state.openIds = state.openIds.filter((id) => ids.has(id));
        if (state.activeId && !ids.has(state.activeId)) state.activeId = null;
      } else {
        for (const s of page) upsert(s);
        state.sessionCursor = Math.max(state.sessionCursor, offset + page.length);
      }
      state.sessionTotal = Number.isFinite(msg.total) ? msg.total : state.sessions.length;
      if (state.sessionCursor > state.sessionTotal) state.sessionCursor = state.sessionTotal;
      state.sessionFetching = false;
      break;
    }
    case 'created': {
      const isNew = !!msg.session && !state.sessions.some((s) => s.id === msg.session.id);
      upsert(msg.session);
      if (msg.session) state.sessionsDeleted.delete(msg.session.id);
      if (isNew) {
        state.sessionTotal += 1;
        state.sessionCursor += 1;
      }
      if (msg.reqId && pending.has(msg.reqId)) {
        pending.get(msg.reqId)(msg.session);
        pending.delete(msg.reqId);
      }
      break;
    }
    case 'session': {
      if (msg.reqId && pendingSessions.has(msg.reqId)) {
        pendingSessions.get(msg.reqId)(msg.session || null);
        pendingSessions.delete(msg.reqId);
      }
      if (msg.session) {
        state.sessionsDeleted.delete(msg.session.id);
        upsert(msg.session);
      }
      break;
    }
    case 'deleted': {
      removeLocal(msg.id);
      break;
    }
    case 'session_forked': {
      // 侧栏会话右键菜单「Fork 会话」的回包（新会话本身由 created 广播 upsert 进来）
      if (msg.session) {
        state.sessionsDeleted.delete(msg.session.id);
        upsert(msg.session);
      }
      if (msg.reqId && pendingSessionFork.has(msg.reqId)) {
        const cb = pendingSessionFork.get(msg.reqId);
        pendingSessionFork.delete(msg.reqId);
        cb(msg);
      }
      break;
    }
    case 'output': {
      const pane = panes.get(msg.id);
      if (pane) {
        // 结束暂停 / 重新 attach 时服务端会带 reset 回放缓冲：先清掉 awaitingReset 再判断冻结
        if (msg.reset && typeof pane.onOutputReset === 'function') pane.onOutputReset();
        if (pane.isFrozen && pane.isFrozen()) break;
        if (msg.reset) pane.term.reset();
        if (msg.data) pane.term.write(msg.data);
      }
      break;
    }
    case 'reset': {
      const pane = panes.get(msg.id);
      if (pane && !(pane.isFrozen && pane.isFrozen())) pane.term.reset();
      break;
    }
    case 'notice': {
      const pane = panes.get(msg.id);
      if (pane && !(pane.isFrozen && pane.isFrozen())) {
        pane.term.write(`\r\n\x1b[33m[workstation] ${msg.message}\x1b[0m\r\n`);
      }
      break;
    }
    case 'session_size': {
      // 多端同看同一个会话：服务端按所有端里最小的列/行统一 pty 尺寸，各端把 xterm 对齐到它
      // （否则手机把 pty 改窄后，PC 端宽屏 xterm 会被 ESC[K 刷出整行背景色块）
      const pane = panes.get(msg.id);
      if (pane && typeof pane.applyServerSize === 'function') pane.applyServerSize(msg.cols, msg.rows);
      break;
    }
    case 'exit': {
      const pane = panes.get(msg.id);
      if (pane) {
        // 终端进程没了 → 这个 pane 不再算已 attach：再点这个会话会重新 attach（服务端重新拉起终端）
        pane.attached = false;
        pane.term.write(
          msg.closed
            ? `\r\n\x1b[33m[workstation] 会话已关闭（再点一次这个会话可重新打开）\x1b[0m\r\n`
            : `\r\n\x1b[33m[workstation] 进程已退出（code ${msg.exitCode ?? '?'}）\x1b[0m\r\n`
        );
      }
      break;
    }
    case 'error': {
      showMessage(msg.message || '未知错误');
      break;
    }
    case 'tasks': {
      // 历史任务按需分页：offset=0 是首屏 / 重连（换成第一页），带 offset 是「加载更多」（按 id 合并）
      const page = Array.isArray(msg.tasks) ? msg.tasks : [];
      const offset = Number.isFinite(msg.offset) ? msg.offset : 0;
      if (offset === 0) {
        state.tasks = page;
        state.taskCursor = page.length;
      } else {
        for (const t of page) upsertTask(t);
        state.taskCursor = Math.max(state.taskCursor, offset + page.length);
      }
      if (msg.counts) state.taskCounts = normalizeTaskCounts(msg.counts);
      state.taskTotal = Number.isFinite(msg.total) ? msg.total : state.taskCounts.all;
      if (state.taskCursor > state.taskTotal) state.taskCursor = state.taskTotal;
      state.taskMax = Number.isFinite(msg.maxConcurrent) && msg.maxConcurrent > 0 ? msg.maxConcurrent : 9;
      applyTaskAuto(msg.autoRun);
      state.taskFetching = false;
      break;
    }
    case 'tasks_meta': {
      if (msg.counts) state.taskCounts = normalizeTaskCounts(msg.counts);
      state.taskTotal = Number.isFinite(msg.total) ? msg.total : state.taskCounts.all;
      if (state.taskCursor > state.taskTotal) state.taskCursor = state.taskTotal;
      if (Number.isFinite(msg.maxConcurrent) && msg.maxConcurrent > 0) state.taskMax = msg.maxConcurrent;
      applyTaskAuto(msg.autoRun);
      break;
    }
    case 'task': {
      if (!msg.task || !msg.task.id) break;
      const prev = state.tasks.find((t) => t.id === msg.task.id);
      upsertTask(msg.task);
      if (msg.counts) {
        state.taskCounts = normalizeTaskCounts(msg.counts);
        state.taskTotal = state.taskCounts.all;
      }
      notifyTaskChange(prev, msg.task);
      break;
    }
    case 'task_forked': {
      // 已完成的任务 fork 出来的新会话（带原会话历史）+ 新任务：
      // reqId = 点「继续对话」按钮的响应（交给 pending 里的回调切过去）；否则是扩展上报 reopen 后的广播，
      // 当前正看着旧会话时直接切到新会话，方便接着聊。
      if (msg.task) upsertTask(msg.task);
      if (msg.session) {
        state.sessionsDeleted.delete(msg.session.id);
        upsert(msg.session);
      }
      if (msg.reqId && pendingTaskFork.has(msg.reqId)) {
        const cb = pendingTaskFork.get(msg.reqId);
        pendingTaskFork.delete(msg.reqId);
        cb(msg);
        break;
      }
      if (msg.session && msg.fromSessionId && state.activeId === msg.fromSessionId) {
        setView('sessions');
        openSession(msg.session.id);
        showMessage('已 fork 新会话（带原会话历史），原会话保持「已完成」');
      }
      break;
    }
    case 'task_removed': {
      const idx = state.tasks.findIndex((t) => t.id === msg.id);
      if (idx >= 0) {
        state.tasks.splice(idx, 1);
        state.taskCursor = Math.max(0, state.taskCursor - 1);
      }
      if (msg.counts) {
        state.taskCounts = normalizeTaskCounts(msg.counts);
        state.taskTotal = state.taskCounts.all;
      }
      if (state.taskCursor > state.taskTotal) state.taskCursor = state.taskTotal;
      break;
    }
    case 'task_submitted': {
      const list = Array.isArray(msg.tasks) ? msg.tasks : [];
      for (const t of list) upsertTask(t);
      if (msg.reqId && pendingTasks.has(msg.reqId)) {
        pendingTasks.get(msg.reqId)(list.length ? list : null);
        pendingTasks.delete(msg.reqId);
      }
      break;
    }
    case 'workspace_root_set': {
      if (msg.reqId && pendingWorkspace.has(msg.reqId)) {
        pendingWorkspace.get(msg.reqId)(msg);
        pendingWorkspace.delete(msg.reqId);
      }
      break;
    }
    case 'projects': {
      state.projects = Array.isArray(msg.projects) ? msg.projects : [];
      if (msg.changes && typeof msg.changes === 'object') state.projectChanges = msg.changes;
      if (typeof msg.workspaceRoot === 'string' && msg.workspaceRoot) state.workspaceRoot = msg.workspaceRoot;
      break;
    }
    case 'project_changes': {
      state.projectChanges = msg.changes && typeof msg.changes === 'object' ? msg.changes : {};
      break;
    }
    case 'project_output': {
      const pane = projectPanes.get(msg.id);
      if (pane) {
        if (msg.reset) pane.reset();
        if (msg.data) pane.term.write(msg.data);
      }
      break;
    }
    case 'remote_status': {
      if (msg.remote) state.remote = normalizeRemoteState(msg.remote);
      if (msg.reqId && pendingRemote.has(msg.reqId)) {
        const cb = pendingRemote.get(msg.reqId);
        pendingRemote.delete(msg.reqId);
        cb(msg);
      }
      break;
    }
    default:
      break;
  }
}

/* ---------- 自动需求任务（状态 / 提醒） ---------- */

function upsertTask(task) {
  if (!task || !task.id) return;
  const idx = state.tasks.findIndex((t) => t.id === task.id);
  if (idx >= 0) state.tasks[idx] = task;
  else state.tasks.push(task);
}

const toastTimers = new Map();

export function dismissToast(id) {
  const idx = state.toasts.findIndex((t) => t.id === id);
  if (idx >= 0) state.toasts.splice(idx, 1);
  const timer = toastTimers.get(id);
  if (timer) clearTimeout(timer);
  toastTimers.delete(id);
}

function pushTaskToast(kind, title, text, taskId, opts = {}) {
  const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  state.toasts.push({ id, kind, title, text: String(text || '').slice(0, 180), taskId, persistent: !!opts.persistent });
  if (!opts.persistent) {
    const timer = setTimeout(() => dismissToast(id), kind === 'done' ? 6000 : 20000);
    toastTimers.set(id, timer);
  }
  while (state.toasts.length > 4) dismissToast(state.toasts[0].id);
}

let titleFlashTimer = null;

/** 窗口失焦时闪烁页面标题（浏览器模式下除了系统通知之外的强提醒） */
function flashTitle(label) {
  try {
    if (typeof document === 'undefined') return;
    if (titleFlashTimer) clearInterval(titleFlashTimer);
    let on = false;
    document.title = `【${label}】Workstation`;
    titleFlashTimer = setInterval(() => {
      on = !on;
      document.title = on ? `【${label}】Workstation` : 'Workstation';
    }, 900);
  } catch {}
}

function stopTitleFlash() {
  if (titleFlashTimer) clearInterval(titleFlashTimer);
  titleFlashTimer = null;
  try {
    if (typeof document !== 'undefined') document.title = 'Workstation';
  } catch {}
}

let audioCtx = null;

/** 简短提示音（需要人工接入/待验收；被自动播放策略拦住时静默忽略） */
function beep() {
  try {
    if (typeof window === 'undefined') return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.setValueAtTime(660, t + 0.12);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  } catch {}
}

/** 浏览器里请求桌面通知权限（需用户手势：点「派发」或「开启桌面通知」按钮时调） */
export function requestNotify() {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted' || Notification.permission === 'denied') {
      state.notifyPermission = Notification.permission;
      return;
    }
    Notification.requestPermission()
      .then((p) => {
        state.notifyPermission = p;
        if (p === 'granted') showMessage('桌面通知已开启');
      })
      .catch(() => {});
  } catch {}
}

/**
 * 系统级通知：
 * - Electron：走主进程 Notification（Windows 更可靠，同时闪任务栏；点击把窗口拉回前台）
 * - 浏览器：Web Notification（已授权时）+ 提示音 + 窗口失焦时闪烁标题（未授权也不至完全无声）
 */
function systemNotify(title, body, opts = {}) {
  const text = String(body || '').slice(0, 180);
  const api = typeof window !== 'undefined' ? window.workstation : null;
  if (api && typeof api.notify === 'function') {
    try {
      api.notify(title, text).catch(() => {});
      return;
    } catch {}
  }
  try {
    if (opts.beep) beep();
    if (typeof document !== 'undefined' && (document.hidden || !document.hasFocus())) {
      flashTitle(opts.flashLabel || '提醒');
    }
    if (typeof Notification === 'undefined') return;
    const fire = () => {
      try {
        const n = new Notification(title, { body: text });
        n.onclick = () => {
          try {
            window.focus();
          } catch {}
          try {
            n.close();
          } catch {}
        };
      } catch {}
    };
    if (Notification.permission === 'granted') fire();
    else if (Notification.permission !== 'denied') {
      Notification.requestPermission()
        .then((p) => {
          state.notifyPermission = p;
          if (p === 'granted') fire();
        })
        .catch(() => {});
    }
  } catch {}
}

function notifyTaskChange(prev, task) {
  if (!task) return;
  if (prev && prev.status === task.status) return;
  // 未加载的历史任务（不在已加载窗口里）突然有变化：只有要提醒人的状态才弹通知
  if (!prev && task.status !== 'review' && task.status !== 'needs_human' && task.status !== 'failed') return;
  const snippet = String(task.text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const line = (s) => String(s || '').trim().split('\n')[0].slice(0, 120);
  if (task.status === 'review') {
    const text = line(task.summary) || '已完成并附验收证据，点击查看并确认';
    pushTaskToast('review', '需求待验收', text, task.id);
    systemNotify('Workstation · 需求待验收', text, { beep: true, flashLabel: '待验收' });
  } else if (task.status === 'done') {
    pushTaskToast('done', '需求已完成', line(task.summary) || snippet, task.id);
    systemNotify('Workstation · 需求已完成', line(task.summary) || snippet);
  } else if (task.status === 'needs_human') {
    const text = line(task.reason || task.summary) || snippet;
    pushTaskToast('warn', '需要人工接入', text, task.id, { persistent: true });
    systemNotify('Workstation · 需要人工接入', text, { beep: true, flashLabel: '需人工' });
  } else if (task.status === 'failed') {
    const text = line(task.reason) || snippet;
    pushTaskToast('error', '需求启动失败', text, task.id, { persistent: true });
    systemNotify('Workstation · 需求启动失败', text, { beep: true, flashLabel: '失败' });
  } else if (task.status === 'interrupted') {
    const text = line(task.reason) || snippet;
    pushTaskToast('warn', '需求已中断', text, task.id);
    systemNotify('Workstation · 需求已中断', text, { flashLabel: '已中断' });
  }
}

function removeLocal(id) {
  const idx = state.sessions.findIndex((s) => s.id === id);
  if (idx >= 0) {
    state.sessions.splice(idx, 1);
    state.sessionCursor = Math.max(0, state.sessionCursor - 1);
  }
  state.sessionTotal = Math.max(0, state.sessionTotal - 1);
  if (state.sessionCursor > state.sessionTotal) state.sessionCursor = state.sessionTotal;
  state.sessionsDeleted.add(id);
  state.openIds = state.openIds.filter((x) => x !== id);
  panes.delete(id);
  if (state.activeId === id) {
    state.activeId = null;
    const next = state.sessions[Math.min(idx, state.sessions.length - 1)];
    if (next) openSession(next.id);
  }
}

export function openSession(id) {
  state.activeId = id;
  if (!state.openIds.includes(id)) state.openIds.push(id);
}

export function selectSession(id) {
  openSession(id);
  // 已关闭的会话（小点灰）：再点一次这一行 = 重新打开，强制 attach（服务端没 pty 就会重新拉起终端）
  const pane = panes.get(id);
  const s = state.sessions.find((x) => x.id === id);
  if (pane && s && !s.alive) attach(id, true);
}

export function registerPane(id, pane) {
  pane.attached = false;
  panes.set(id, pane);
}

export function unregisterPane(id) {
  panes.delete(id);
}

export function attach(id, force = false) {
  const pane = panes.get(id);
  if (!pane) return;
  if (pane.attached && !force) return;
  const cols = pane.term.cols || 120;
  const rows = pane.term.rows || 30;
  if (send({ type: 'attach', id, cols, rows })) pane.attached = true;
}

export function sendInput(id, data) {
  send({ type: 'input', id, data });
}

export function sendResize(id, cols, rows) {
  send({ type: 'resize', id, cols, rows });
}

/** 不再看这个会话的终端（切走 / 关视图）：从服务端订阅里摘掉，释放多端尺寸占用、停止收输出 */
export function detachSession(id) {
  send({ type: 'detach', id });
}

function requestCreate(fields) {
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pending.set(reqId, resolve);
    if (!send({ type: 'create', reqId, ...fields })) {
      pending.delete(reqId);
      resolve(null);
    }
  });
}

/** 带显式字段建会话（名称 / cwd / 是否创建后启动 pi）；列表「新建会话」走 quickCreateSession（用工作区根目录） */
export function createSession({ name, cwd, autostart }) {
  const explicit = String(name || '').trim();
  const usePi = autostart === 'pi';
  return requestCreate({
    name: explicit,
    cwd,
    ...(usePi ? { autostart: 'pi', autoTitle: !explicit } : {}),
  }).then((session) => {
    if (session) {
      rememberDir(session.cwd);
      openSession(session.id);
    }
    return session;
  });
}

/** 设置工作区根目录（不建会话）：服务端持久化 workspace.json + 重扫项目后广播 projects，
 *  这里等 workspace_root_set 回包 {ok, cwd, error?}（失败时 error 给弹窗展示）。 */
export function setWorkspaceRoot(cwd) {
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingWorkspace.set(reqId, resolve);
    if (!send({ type: 'set_workspace_root', reqId, cwd })) {
      pendingWorkspace.delete(reqId);
      resolve(null);
    }
  });
}

/** 一键新建：不弹框，用上次目录直接起一个 pi，主题自动总结 */
export function quickCreateSession() {
  const cwd = state.workspaceRoot || recentDirs()[0] || 'D:\\Codes';
  return requestCreate({ cwd, autostart: 'pi', autoTitle: true }).then((session) => {
    if (session) {
      rememberDir(session.cwd);
      openSession(session.id);
    }
    return session;
  });
}

export function renameSession(id, name) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  const old = s.name;
  s.name = name;
  if (!send({ type: 'rename', id, name })) s.name = old;
}

export function deleteSession(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  if (!window.confirm(`删除会话「${s.name}」并结束其中的终端？`)) return;
  send({ type: 'delete', id });
}

/**
 * 关闭会话（侧栏右键菜单）：结束它的终端进程，会话本身留在列表里（小点变灰）；
 * 再点这个会话会重新 attach，服务端按会话定义重新拉起终端。
 * @param {string} id 会话 id
 */
export function closeSession(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  if (!s.alive) {
    showMessage('这个会话已经关闭了');
    return;
  }
  if (send({ type: 'session_close', id })) showMessage(`已关闭会话「${s.name}」，再点会话可重新打开`);
}

/**
 * 会话 fork（侧栏会话右键菜单）：带上原会话的 pi 对话历史 fork 一个新会话，原会话不动；
 * 成功后切到新会话终端，可以直接接着聊。
 * @param {string} id 原会话 id
 */
export function forkSession(id) {
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingSessionFork.set(reqId, (msg) => {
      if (msg && msg.ok && msg.session) {
        setView('sessions');
        openSession(msg.session.id);
        showMessage('已 fork 新会话（带原会话历史），原会话保持不动');
      } else if (msg && msg.error) {
        showMessage(msg.error);
      }
      resolve(msg || null);
    });
    if (!send({ type: 'session_fork', id, reqId })) {
      pendingSessionFork.delete(reqId);
      showMessage('fork 失败：服务未连接');
      resolve(null);
    }
  });
}

export async function loadPiDirs() {
  if (!state.token) return;
  state.piDirsLoading = true;
  try {
    const res = await fetch(`/api/pi-dirs?token=${encodeURIComponent(state.token)}`);
    if (res.ok) state.piDirs = await res.json();
    else if (res.status === 401) showMessage('token 无效：请用启动终端里打印的新链接打开');
  } catch {
    // 网络错误忽略
  } finally {
    state.piDirsLoading = false;
  }
}

const RECENT_KEY = 'workstation.recentDirs';

export function recentDirs() {
  let stored = [];
  try {
    stored = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch {}
  if (!Array.isArray(stored)) stored = [];
  const fromSessions = state.sessions.map((s) => s.cwd);
  const seen = new Set();
  const out = [];
  for (const d of [...stored, ...fromSessions]) {
    if (typeof d !== 'string' || !d) continue;
    const key = d.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out.slice(0, 12);
}

export function rememberDir(cwd) {
  if (!cwd) return;
  const rest = recentDirs().filter((d) => d.toLowerCase() !== cwd.toLowerCase());
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([cwd, ...rest].slice(0, 12)));
  } catch {}
}

/* ---------- 自动需求任务（action） ---------- */

export function loadTasks() {
  send({ type: 'tasks_list' });
}

/** 任务历史每页条数（与服务端默认一致） */
export const TASK_PAGE_SIZE = 20;
/** 会话历史每页条数（与服务端默认一致） */
export const SESSION_PAGE_SIZE = 30;

/** 按需加载下一页任务（滚到底 / 点「加载更多」时调用；同一时间只发一个请求） */
export function loadMoreTasks(limit = TASK_PAGE_SIZE) {
  if (state.taskFetching || !state.connected) return false;
  if (state.taskCursor >= state.taskTotal) return false;
  state.taskFetching = true;
  const ok = send({ type: 'tasks_list', offset: state.taskCursor, limit });
  if (!ok) state.taskFetching = false;
  return ok;
}

/** 按需加载更早的会话（侧栏「加载更早的会话」按钮；同一时间只发一个请求） */
export function loadMoreSessions(limit = SESSION_PAGE_SIZE) {
  if (state.sessionFetching || !state.connected) return false;
  if (state.sessionCursor >= state.sessionTotal) return false;
  state.sessionFetching = true;
  const ok = send({ type: 'list', offset: state.sessionCursor, limit });
  if (!ok) state.sessionFetching = false;
  return ok;
}

/** 取单个会话：已加载直接在本地，否则向服务端按需要这一个（历史会话没加载进侧栏时用） */
export function ensureSession(id) {
  if (!id) return Promise.resolve(null);
  const hit = state.sessions.find((s) => s.id === id);
  if (hit) return Promise.resolve(hit);
  if (state.sessionsDeleted.has(id)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingSessions.set(reqId, resolve);
    if (!send({ type: 'session_get', reqId, id })) {
      pendingSessions.delete(reqId);
      resolve(null);
    }
  });
}

export function submitTasks({ items, autoCommit, queue }) {
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingTasks.set(reqId, resolve);
    // queue=true = 「入队列」：只暂存不执行；否则按并行上限直接派发
    if (!send({ type: 'task_submit', reqId, items, autoCommit: autoCommit !== false, queue: queue === true })) {
      pendingTasks.delete(reqId);
      showMessage('提交失败：服务未连接，稍后再试');
      resolve(null);
    }
  });
}

/** 从暂存队列里执行选中的（ids）或全部（all:true） */
export function runTasks({ ids, all } = {}) {
  send({ type: 'task_run', ids: Array.isArray(ids) ? ids : [], all: all === true });
}

/** 动态改任务配置：并发上限 / 暂存队列自动执行开关 / 扫描间隔（只传要改的字段） */
export function setTaskSettings({ maxConcurrent, autoRun, autoRunIntervalMs } = {}) {
  const msg = { type: 'task_settings_set' };
  if (maxConcurrent !== undefined) msg.maxConcurrent = maxConcurrent;
  if (autoRun !== undefined) msg.autoRun = autoRun === true;
  if (autoRunIntervalMs !== undefined) msg.autoRunIntervalMs = autoRunIntervalMs;
  if (!send(msg)) showMessage('保存失败：服务未连接，稍后再试');
}

/** 开关暂存队列「自动执行」（不传 enabled = 切换当前状态） */
export function toggleTaskAutoRun(enabled) {
  setTaskSettings({ autoRun: enabled === undefined ? !state.taskAuto.enabled : enabled === true });
}

/** 跳到需求页并聚焦暂存队列（侧标「排队中」点击） */
export function focusTaskQueue() {
  setView('tasks');
  state.taskQueueFocusTick += 1;
}

export function dismissTask(id) {
  send({ type: 'task_dismiss', id });
}

/** 用户确认验收通过：让子会话提交并推送代码 */
export function confirmTask(id) {
  send({ type: 'task_confirm', id });
}

/**
 * 已完成的任务「继续对话」：带上原会话历史 fork 一个新会话 + 一条新任务（正文 / 话题用新需求），
 * 原会话 / 原任务保持「已完成」不动；fork 成功后切到新会话终端。
 * @param {string} id 已完成的任务 id
 * @param {string} text 新需求（必填）
 */
export function forkTask(id, text) {
  const reqText = String(text ?? '').trim();
  if (!reqText) {
    showMessage('请输入新的需求');
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingTaskFork.set(reqId, (msg) => {
      if (msg && msg.ok && msg.session) {
        setView('sessions');
        openSession(msg.session.id);
        showMessage('已 fork 新会话（带原会话历史），可以接着聊了');
      } else if (msg && msg.error) {
        showMessage(msg.error);
      }
      resolve(msg || null);
    });
    if (!send({ type: 'task_fork', id, text: reqText, reqId })) {
      pendingTaskFork.delete(reqId);
      showMessage('fork 失败：服务未连接');
      resolve(null);
    }
  });
}

/** 任务验收证据文件的访问地址（图片/文本） */
export function evidenceUrl(taskId, file) {
  const q = new URLSearchParams({ token: state.token, id: taskId, file });
  return `/api/task-evidence?${q.toString()}`;
}

/** 打开任务对应的自动生成会话（切到会话页并选中）；会话已删除时返回 false */
export async function openTaskSession(task) {
  if (!task || !task.sessionId) return false;
  const session = await ensureSession(task.sessionId);
  if (!session) {
    state.sessionsDeleted.add(task.sessionId);
    showMessage('会话已删除');
    return false;
  }
  setView('sessions');
  openSession(task.sessionId);
  return true;
}

/* ---------- 项目管理 ---------- */

export function setView(view) {
  state.view = view === 'projects' ? 'projects' : view === 'tasks' ? 'tasks' : 'sessions';
  if (state.view === 'projects') send({ type: 'projects_list' });
  // 切回需求页只刷计数 / 配置，不重置已加载的分页窗口
  if (state.view === 'tasks') send({ type: 'tasks_meta' });
}

export function refreshProjects() {
  send({ type: 'projects_list' });
}

export function refreshProjectChanges() {
  send({ type: 'project_changes_refresh' });
}

/** 取单个改动文件的 unified diff（点击「改动文件」行后弹窗审阅） */
export async function fetchProjectDiff(id, relPath) {
  try {
    const q = new URLSearchParams({ token: state.token, id, path: relPath });
    const res = await fetch(`/api/project-diff?${q.toString()}`);
    const data = await res.json().catch(() => null);
    if (!res.ok) return { error: (data && data.error) || `请求失败（${res.status}）` };
    return data || { error: '返回为空' };
  } catch {
    return { error: '网络错误' };
  }
}

/** 列项目目录（一级条目；目录在前、按名排序；带改动标记） */
export async function fetchProjectTree(id, relDir = '') {
  try {
    const q = new URLSearchParams({ token: state.token, id, path: relDir });
    const res = await fetch(`/api/project-tree?${q.toString()}`);
    const data = await res.json().catch(() => null);
    if (!res.ok) return { error: (data && data.error) || `请求失败（${res.status}）` };
    return data || { error: '返回为空' };
  } catch {
    return { error: '网络错误' };
  }
}

/** 读项目里某个文件的文本内容（供预览） */
export async function fetchProjectFile(id, relPath) {
  try {
    const q = new URLSearchParams({ token: state.token, id, path: relPath });
    const res = await fetch(`/api/project-file?${q.toString()}`);
    const data = await res.json().catch(() => null);
    if (!res.ok) return { error: (data && data.error) || `请求失败（${res.status}）` };
    return data || { error: '返回为空' };
  } catch {
    return { error: '网络错误' };
  }
}

/**
 * 保存项目里的文件（预览里点「编辑」→ 保存）。
 * baseMtimeMs = 读文件时拿到的 mtime；服务端不一致会回 409（文件被其它程序改过），不覆盖。
 * 返回 { ok, size, mtimeMs } 或 { error, status?, mtimeMs? }
 */
export async function saveProjectFile({ id, path: relPath, content, baseMtimeMs }) {
  try {
    const q = new URLSearchParams({ token: state.token });
    const res = await fetch(`/api/project-file-save?${q.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, path: relPath, content, baseMtimeMs }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        error: (data && data.error) || `保存失败（${res.status}）`,
        status: res.status,
        mtimeMs: data && data.mtimeMs,
      };
    }
    return data || { ok: true };
  } catch {
    return { error: '网络错误' };
  }
}

/**
 * 在项目目录里新建文件 / 文件夹（文件树「新建文件」/「新建文件夹」）。
 * dir = 项目内相对目录（'' = 根）；name = 单级名称；type = 'file' | 'dir'。
 * 返回 { ok:true, type, path, name } 或 { error, status? }
 */
export async function createProjectEntry({ id, dir = '', name, type }) {
  try {
    const q = new URLSearchParams({ token: state.token });
    const res = await fetch(`/api/project-entry-create?${q.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, dir, name, type }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return { error: (data && data.error) || `新建失败（${res.status}）`, status: res.status };
    }
    return data || { ok: true };
  } catch {
    return { error: '网络错误' };
  }
}

/** 手机访问 / 远程访问设置（enabled / lan / port / publicUrl / rotateToken） */
export function updateRemote(patch = {}) {
  return new Promise((resolve) => {
    const reqId = ++reqSeq;
    pendingRemote.set(reqId, resolve);
    const msg = { type: 'remote_set', reqId };
    if (patch.enabled !== undefined) msg.enabled = patch.enabled === true;
    if (patch.lan !== undefined) msg.lan = patch.lan !== false;
    if (patch.port !== undefined) msg.port = patch.port;
    if (patch.publicUrl !== undefined) msg.publicUrl = patch.publicUrl;
    if (patch.password !== undefined) msg.password = patch.password;
    if (patch.rotateToken === true) msg.rotateToken = true;
    if (!send(msg)) {
      pendingRemote.delete(reqId);
      showMessage('保存失败：服务未连接，稍后再试');
      resolve(null);
    }
  });
}

/** 手机访问弹窗里的配对地址（优先服务端算好的 primaryUrl） */
export function remotePrimaryUrl() {
  const r = state.remote;
  if (r.primaryUrl) return r.primaryUrl;
  if (r.publicUrl && r.token) return buildPairUrl(r.publicUrl, r.token);
  const lan = r.lanUrls && r.lanUrls[0];
  return lan ? lan.url : '';
}

/** 上传附件（手机相册 / 拍照 / 文件选择）到电脑 dataDir/uploads，返回 { ok, path, ... } 或 { error } */
export async function uploadAttachment(file) {
  if (!file) return { error: '没有选择文件' };
  try {
    const q = new URLSearchParams({ token: state.token, name: file.name || 'upload.bin' });
    const res = await fetch(`/api/upload?${q.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { error: (data && data.error) || `上传失败（${res.status}）` };
    return data || { error: '返回为空' };
  } catch {
    return { error: '网络错误' };
  }
}

export function selectProject(id) {
  state.view = 'projects';
  state.activeProjectId = id;
}

export function startProject(id) {
  send({ type: 'project_start', id });
}

export function stopProject(id) {
  send({ type: 'project_stop', id });
}

export function restartProject(id) {
  send({ type: 'project_restart', id });
}

/** 切换项目配置文件档位（测试配置 / 正式配置…）；运行中由服务端拒绝 */
export function setProjectProfile(id, profile) {
  send({ type: 'project_set_profile', id, profile });
}

/** 项目的访问地址：手机上不能再用 localhost（那是手机自己），要用电脑的地址 */
export function projectUrlFor(project) {
  if (!project || !project.port) return '';
  const port = project.port;
  const host = typeof location !== 'undefined' ? location.hostname : '';
  const isLocal = !host || /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(host);
  if (!isLocal && location.protocol === 'http:') return `http://${host}:${port}`;
  const lan = state.remote && Array.isArray(state.remote.lanUrls) ? state.remote.lanUrls[0] : null;
  if (lan && lan.host) return `http://${lan.host}:${port}`;
  if (!isLocal) return `http://${host}:${port}`;
  return `http://localhost:${port}`;
}

export function openProjectUrl(project) {
  const url = projectUrlFor(project);
  if (url) window.open(url, '_blank');
}

export function registerProjectPane(id, pane) {
  projectPanes.set(id, pane);
  send({ type: 'project_logs', id });
}

export function unregisterProjectPane(id) {
  projectPanes.delete(id);
  send({ type: 'project_unlogs', id });
}
