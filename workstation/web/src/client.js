import { reactive } from 'vue';

export const state = reactive({
  token: '',
  connected: false,
  message: '',
  sessions: [],
  activeId: null,
  openIds: [],
  piDirs: [],
  piDirsLoading: false,
  view: 'sessions',
  projects: [],
  activeProjectId: null,
  projectChanges: {},
  workspaceRoot: '',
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
let messageTimer = null;

export function showMessage(text) {
  state.message = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    if (state.message === text) state.message = '';
  }, 6000);
}

export function initClient() {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('token');
  if (fromUrl) sessionStorage.setItem('workstation.token', fromUrl);
  state.token = fromUrl || sessionStorage.getItem('workstation.token') || '';
  if (!state.token) {
    showMessage('缺少访问 token：请用启动终端里打印的链接打开（带 ?token=…）');
    return;
  }
  connect();
}

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(
    `${proto}//${location.host}/ws?token=${encodeURIComponent(state.token)}`
  );
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectAttempts = 0;
    state.connected = true;
    if (state.message && state.message.startsWith('连接已断开')) state.message = '';
    send({ type: 'list' });
    send({ type: 'projects_list' });
    for (const pane of panes.values()) pane.attached = false;
    for (const id of state.openIds) attach(id);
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
    reconnectAttempts += 1;
    if (reconnectAttempts === 4) {
      showMessage('连接已断开：token 可能已失效，请用启动终端里打印的新链接重新打开');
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

function handleMessage(msg) {
  switch (msg.type) {
    case 'list': {
      state.sessions = msg.sessions;
      const ids = new Set(msg.sessions.map((s) => s.id));
      state.openIds = state.openIds.filter((id) => ids.has(id));
      if (state.activeId && !ids.has(state.activeId)) state.activeId = null;
      break;
    }
    case 'created': {
      upsert(msg.session);
      if (msg.reqId && pending.has(msg.reqId)) {
        pending.get(msg.reqId)(msg.session);
        pending.delete(msg.reqId);
      }
      break;
    }
    case 'session': {
      upsert(msg.session);
      break;
    }
    case 'deleted': {
      removeLocal(msg.id);
      break;
    }
    case 'output': {
      const pane = panes.get(msg.id);
      if (pane) {
        if (msg.reset) pane.term.reset();
        if (msg.data) pane.term.write(msg.data);
      }
      break;
    }
    case 'reset': {
      const pane = panes.get(msg.id);
      if (pane) pane.term.reset();
      break;
    }
    case 'notice': {
      const pane = panes.get(msg.id);
      if (pane) pane.term.write(`\r\n\x1b[33m[workstation] ${msg.message}\x1b[0m\r\n`);
      break;
    }
    case 'exit': {
      const pane = panes.get(msg.id);
      if (pane) {
        pane.term.write(
          `\r\n\x1b[33m[workstation] 进程已退出（code ${msg.exitCode ?? '?'}），可点「重启终端」重新打开\x1b[0m\r\n`
        );
      }
      break;
    }
    case 'error': {
      showMessage(msg.message || '未知错误');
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
    default:
      break;
  }
}

function removeLocal(id) {
  const idx = state.sessions.findIndex((s) => s.id === id);
  if (idx >= 0) state.sessions.splice(idx, 1);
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

/** 选目录弹窗用：可选显式名称 / 是否创建后启动 pi */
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

export function restartSession(id) {
  const pane = panes.get(id);
  if (pane) pane.term.reset();
  send({ type: 'restart', id });
}

export function deleteSession(id) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return;
  if (!window.confirm(`删除会话「${s.name}」并结束其中的终端？`)) return;
  send({ type: 'delete', id });
}

export function launchPi(id) {
  const s = state.sessions.find((x) => x.id === id);
  send({ type: 'launch_pi', id, autoTitle: !!(s && (s.autoTitle || s.name === '新会话')) });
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

/* ---------- 项目管理 ---------- */

export function setView(view) {
  state.view = view === 'projects' ? 'projects' : 'sessions';
  if (state.view === 'projects') send({ type: 'projects_list' });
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

export function openProjectUrl(project) {
  if (!project || !project.port) return;
  window.open(`http://localhost:${project.port}`, '_blank');
}

export function registerProjectPane(id, pane) {
  projectPanes.set(id, pane);
  send({ type: 'project_logs', id });
}

export function unregisterProjectPane(id) {
  projectPanes.delete(id);
  send({ type: 'project_unlogs', id });
}
