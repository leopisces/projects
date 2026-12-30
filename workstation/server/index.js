import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { SessionStore, SESSION_PAGE_SIZE } from './sessions.js';
import { PtySession, defaultShell, piCommandLine } from './pty.js';
import {
  sessionsDirForCwd,
  findSessionFile,
  readFirstUserText,
  readSessionName,
  parsePiSessionIdFromFile,
  findPiSessionFileById,
} from './pi-sessions.js';
import { summarizeTitle, cleanTitle } from './pi-title.js';
import { ensureWheelKeybindings } from './pi-keybindings.js';
import { createProjectManager, resolveNodeBinDir, gitStatusAsync, gitDiffAsync, gitPrefixAsync } from './projects.js';
import { TaskStore, TASK_PAGE_SIZE } from './tasks.js';
import { TaskQueue, DEFAULT_MAX_CONCURRENT } from './task-queue.js';
import {
  TaskSettings,
  DEFAULT_AUTO_RUN_INTERVAL_MS,
  MAX_MAX_CONCURRENT,
  MIN_AUTO_RUN_INTERVAL_MS,
  MAX_AUTO_RUN_INTERVAL_MS,
  normalizeMaxConcurrent,
  normalizeAutoRunIntervalMs,
} from './task-settings.js';
import { buildTaskPrompt, classifySettledText } from './task-prompt.js';
import { archiveTaskSession, defaultTaskArchiveScript, resolveTaskPiSessionFile } from './task-archive.js';
import { RemoteAccess, DEFAULT_REMOTE_PORT, normalizeRemotePort } from './remote-access.js';
import { readBodyBuffer, saveUpload, UPLOAD_MAX_BYTES } from './uploads.js';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const DEFAULT_DIST_DIR = path.join(ROOT, 'web', 'dist');
const DEFAULT_DATA_DIR = path.join(ROOT, 'data');
const DEFAULT_CODES_DIR = process.env.WORKSTATION_CODES_DIR || path.resolve(ROOT, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

/** 读小体积 JSON 请求体（自动任务扩展上报状态用）；超过 limit 拒绝 */
function readJsonBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new Error('body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

/**
 * 只读查目录最近一次提交（相对该目录 `-- .`，嵌套在父仓库里的项目不会取到别的项目的提交）。
 * 返回 { sha, subject } 或 null。
 */
function lastCommitAsync(cwd, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    let child;
    try {
      child = spawn('git', ['-C', cwd, 'log', '-1', '--format=%h%x09%s', '--', '.'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(null);
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.length > 8192) out = out.slice(0, 8192);
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      const line = out.trim().split('\n')[0] || '';
      const tab = line.indexOf('\t');
      if (tab < 0) return finish(null);
      finish({ sha: line.slice(0, tab).trim(), subject: line.slice(tab + 1).trim().slice(0, 200) });
    });
  });
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * 扫描 ~/.pi/agent/sessions/：每个子目录对应一个 pi 工作目录，
 * cwd 从该目录下最新一条 jsonl 的首行（session 头，含 cwd 字段）读出。
 */
export function listPiDirs(homeDir = os.homedir()) {
  const base = path.join(homeDir, '.pi', 'agent', 'sessions');
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const full = path.join(base, ent.name);
    let files;
    try {
      files = fs
        .readdirSync(full)
        .filter((f) => f.endsWith('.jsonl') && !f.endsWith('.acp.json'));
    } catch {
      continue;
    }
    if (!files.length) continue;

    let latest = null;
    let latestMtime = 0;
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(full, f));
        if (st.mtimeMs > latestMtime) {
          latestMtime = st.mtimeMs;
          latest = f;
        }
      } catch {}
    }
    if (!latest) continue;

    let cwd = null;
    try {
      const fd = fs.openSync(path.join(full, latest), 'r');
      const buf = Buffer.alloc(2048);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const firstLine = buf.subarray(0, n).toString('utf8').split('\n')[0];
      cwd = JSON.parse(firstLine).cwd || null;
    } catch {}
    if (!cwd) continue;

    out.push({
      cwd,
      dir: ent.name,
      count: files.length,
      lastUsedAt: new Date(latestMtime).toISOString(),
      exists: fs.existsSync(cwd),
    });
  }
  out.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  return out;
}

/**
 * 启动服务。默认只监听 127.0.0.1，访问 token 随机生成。
 * 返回 { host, port, token, url, store, close }。
 */
export async function startServer(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 7788;
  const dataDir = path.resolve(options.dataDir ?? DEFAULT_DATA_DIR);
  const distDir = path.resolve(options.distDir ?? DEFAULT_DIST_DIR);
  const uploadMaxBytes = options.uploadMaxBytes ?? UPLOAD_MAX_BYTES;
  const token = options.token ?? crypto.randomBytes(16).toString('hex');
  const homeDir = options.homeDir ?? os.homedir();
  // 终端滚轮（pi fullscreen）走 F9/F10 逐行滚动：保证用户 pi keybindings 里这两个动作有绑定（幂等合并，不覆盖自定义）
  try {
    ensureWheelKeybindings(homeDir);
  } catch {}
  const piLaunchCommand = options.piLaunchCommand ?? 'pi';
  const titlePollMs = options.titlePollMs ?? 2000;
  const summarize = options.summarizeTitle ?? summarizeTitle;
  // 任务完成（done）后自动归档会话：调 session-archive 技能脚本，可用 options/env 覆盖（测试注入）
  const taskArchiver = options.archiveTask ?? archiveTaskSession;
  const sessionArchiveScript =
    options.sessionArchiveScript ?? process.env.WORKSTATION_SESSION_ARCHIVE_SCRIPT ?? defaultTaskArchiveScript();
  const sessionArchiveDest = options.sessionArchiveDest ?? process.env.WORKSTATION_SESSION_ARCHIVE_DEST ?? '';
  const sessionArchivePython = options.sessionArchivePython ?? process.env.WORKSTATION_SESSION_ARCHIVE_PYTHON ?? 'python';

  const store = new SessionStore(path.join(dataDir, 'sessions.json'));

  // 自动需求任务配置（dataDir/task-settings.json）：并发上限 / 暂存队列自动执行开关 / 扫描间隔，
  // 可在运行时通过 WS `task_settings_set` 动态改（旧版 options.autoTaskMax / env WORKSTATION_AUTO_TASKS_MAX
  // 只作为「还没有配置文件时」的初始并发上限）
  const taskSettings = new TaskSettings(path.join(dataDir, 'task-settings.json'), {
    maxConcurrent:
      normalizeMaxConcurrent(options.autoTaskMax ?? process.env.WORKSTATION_AUTO_TASKS_MAX) ??
      DEFAULT_MAX_CONCURRENT,
    autoRun: options.taskAutoRun === true,
    autoRunIntervalMs: options.autoRunIntervalMs ?? DEFAULT_AUTO_RUN_INTERVAL_MS,
  });

  // 工作区根目录（=「新建会话」弹窗里的「工作目录」）：持久化在 dataDir/workspace.json；
  // 项目扫描范围 = 根目录 + 根目录\projects；没配过时用 codesDir / WORKSTATION_CODES_DIR / 默认值
  const workspaceFile = path.join(dataDir, 'workspace.json');
  function readWorkspaceRoot() {
    try {
      const j = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
      const p = typeof j.root === 'string' ? j.root.trim() : '';
      if (p && fs.existsSync(p)) return path.resolve(p);
    } catch {}
    return null;
  }
  function writeWorkspaceRoot(root) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(workspaceFile, JSON.stringify({ root }, null, 2) + '\n', 'utf8');
    } catch {}
  }
  let workspaceRoot = path.resolve(options.codesDir ?? readWorkspaceRoot() ?? DEFAULT_CODES_DIR);

  // 项目运行管理（工作区根目录 + 根目录\projects 下的项目自动发现）
  const projectManager = createProjectManager({
    baseDir: workspaceRoot,
    roots: options.projectRoots,
    config: options.projectsConfig,
    configFile:
      options.projectsConfigFile ??
      process.env.WORKSTATION_PROJECTS_CONFIG ??
      path.join(ROOT, 'projects.config.json'),
    profileFile: path.join(dataDir, 'project-profiles.json'),
    selfDir: options.selfDir ?? process.env.WORKSTATION_SELF_DIR ?? ROOT,
  });
  /** @type {Map<string, Set<WebSocket>>} */
  const projectSubs = new Map();

  // 项目改动（git status）：fs.watch 实时触发 + 慢速兜底轮询
  // projectChanges: id -> { isRepo, files: [{ path, code, label }] }
  const projectChanges = new Map();
  const changesPollMs = options.changesPollMs ?? 10000;
  const changesWatchDebounceMs = options.changesWatchDebounceMs ?? 300;
  const CHANGES_FULL = '*';
  /** 待刷新队列：CHANGES_FULL = 全量扫一遍，其余是项目 id */
  const changesQueue = new Set();
  let changesPromise = null;

  /** 并发上限 map（一次扫十几个仓库时别把 git 进程堆满） */
  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function runChangesRefresh() {
    try {
      while (changesQueue.size) {
        const full = changesQueue.has(CHANGES_FULL);
        const ids = new Set([...changesQueue].filter((x) => x !== CHANGES_FULL));
        changesQueue.clear();
        const items = projectManager.list();
        const targets = full ? items : items.filter((p) => ids.has(p.id));
        if (!targets.length) continue;

        const results = await mapLimit(targets, 4, async (p) => {
          const st = await gitStatusAsync(p.dir);
          return [p.id, st.isRepo ? { isRepo: true, files: st.files } : { isRepo: false, files: [] }];
        });

        let changed = false;
        for (const [id, val] of results) {
          const prev = projectChanges.get(id);
          if (!prev || JSON.stringify(prev) !== JSON.stringify(val)) {
            projectChanges.set(id, val);
            changed = true;
          }
        }
        if (full) {
          const live = new Set(items.map((p) => p.id));
          for (const id of [...projectChanges.keys()]) {
            if (!live.has(id)) {
              projectChanges.delete(id);
              changed = true;
            }
          }
        }
        if (changed) broadcastAll({ type: 'project_changes', changes: Object.fromEntries(projectChanges) });
      }
    } catch {} finally {
      changesPromise = null;
    }
  }

  /** 排队刷新项目改动（ids 不传 = 全量）；返回队列清空后才 resolve 的 promise */
  function requestChangesRefresh(ids) {
    if (Array.isArray(ids) && ids.length) {
      if (!changesQueue.has(CHANGES_FULL)) {
        for (const id of ids) changesQueue.add(id);
      }
    } else {
      changesQueue.add(CHANGES_FULL);
    }
    if (!changesPromise) changesPromise = runChangesRefresh();
    return changesPromise;
  }

  // 监听目录里这些子目录直接忽略：依赖/构建产物噪音大；.git 必须忽略，
  // 因为 git status 自己会刷新 .git/index，监听了会「刷新→触发→再刷新」自激。
  const WATCH_IGNORE = new Set([
    '.git',
    'node_modules',
    'dist',
    'release',
    'bin',
    'obj',
    'data',
    'build',
    'target',
    'coverage',
    '.nuxt',
    '.next',
    '.cache',
    '.vite',
    '.venv',
    'venv',
    '__pycache__',
    '.idea',
    '.vs',
  ]);

  function isIgnoredRelPath(rel) {
    if (!rel) return false;
    return String(rel)
      .split(/[\\/]/)
      .some((seg) => WATCH_IGNORE.has(seg.toLowerCase()) || WATCH_IGNORE.has(seg));
  }

  /** @type {fs.FSWatcher[]} */
  const changeWatchers = [];
  const changeWatchTimers = new Map();

  function watchProjectChanges(p) {
    if (typeof fs.watch !== 'function') return;
    try {
      const w = fs.watch(p.dir, { recursive: true }, (_evt, filename) => {
        if (filename && isIgnoredRelPath(filename)) return;
        if (changeWatchTimers.has(p.id)) return;
        const timer = setTimeout(() => {
          changeWatchTimers.delete(p.id);
          requestChangesRefresh([p.id]);
        }, changesWatchDebounceMs);
        timer.unref?.();
        changeWatchTimers.set(p.id, timer);
      });
      w.on('error', () => {});
      changeWatchers.push(w);
    } catch {
      // 平台不支持 recursive watch（如 Linux）→ 退化为只靠兜底轮询
    }
  }
  for (const p of projectManager.list()) watchProjectChanges(p);

  requestChangesRefresh();
  const changesTimer = setInterval(() => {
    requestChangesRefresh();
  }, changesPollMs);
  changesTimer.unref?.();

  /** 切换工作区根目录（新建会话时带上的工作目录就是它）：持久化 + 重扫项目 + 重挂改动监听 */
  function setWorkspaceRoot(dir) {
    const raw = String(dir || '').trim();
    if (!raw) return false;
    const next = path.resolve(raw);
    if (next === workspaceRoot) return false;
    try {
      if (!fs.statSync(next).isDirectory()) return false;
    } catch {
      return false;
    }
    workspaceRoot = next;
    writeWorkspaceRoot(next);
    projectManager.reloadRoots({ baseDir: next });
    for (const t of changeWatchTimers.values()) clearTimeout(t);
    changeWatchTimers.clear();
    for (const w of changeWatchers) {
      try {
        w.close();
      } catch {}
    }
    changeWatchers.length = 0;
    for (const p of projectManager.list()) watchProjectChanges(p);
    projectChanges.clear();
    broadcastAll({ type: 'projects', projects: projectManager.list(), changes: {}, workspaceRoot });
    requestChangesRefresh();
    return true;
  }

  /* ---------- 单文件 diff（点击「改动文件」行，弹窗审阅） ---------- */
  const DIFF_TEXT_LIMIT = 512 * 1024;

  function countDiffStats(diffText) {
    let additions = 0;
    let deletions = 0;
    for (const line of String(diffText || '').split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions++;
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
    }
    return { additions, deletions };
  }

  async function projectDiffAsync(id, relPath) {
    const project = projectManager.list().find((p) => p.id === id);
    if (!project) return { status: 404, body: { error: '项目不存在' } };
    const rel = String(relPath || '').replace(/\\/g, '/');
    if (!rel) return { status: 400, body: { error: '缺少 path' } };
    const rootDir = path.resolve(project.dir);
    // git status --porcelain 输出的是「相对仓库根」的路径（嵌套在父仓库里的项目带前缀，如 workstation/a.js）→ 换算成相对项目目录
    const prefix = await gitPrefixAsync(rootDir);
    const relInProject = prefix && rel.startsWith(prefix) ? rel.slice(prefix.length) : rel;
    const full = path.resolve(rootDir, relInProject);
    if (full !== rootDir && !full.startsWith(rootDir + path.sep)) {
      return { status: 400, body: { error: '非法路径' } };
    }

    const entry = (projectChanges.get(id)?.files || []).find((f) => f.path === rel);
    const untracked = !!entry && entry.label === 'untracked';
    const base = { path: rel, projectPath: relInProject, label: (entry && entry.label) || 'modified', code: (entry && entry.code) || '' };

    if (untracked) {
      let buf;
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) {
          return { status: 200, body: { ...base, diff: '', binary: false, untracked: true, truncated: false, additions: 0, deletions: 0, note: '目录，无法预览' } };
        }
        buf = fs.readFileSync(full);
      } catch {
        return { status: 404, body: { error: '文件不存在（可能已被删除）' } };
      }
      if (buf.indexOf(0) !== -1) {
        return { status: 200, body: { ...base, diff: '', binary: true, untracked: true, truncated: false, additions: 0, deletions: 0 } };
      }
      let text = buf.toString('utf8');
      let truncated = false;
      if (buf.length > DIFF_TEXT_LIMIT) {
        text = text.slice(0, DIFF_TEXT_LIMIT);
        truncated = true;
      }
      const lines = text.split(/\r?\n/);
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      const diff = `--- /dev/null\n+++ b/${relInProject}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
      return { status: 200, body: { ...base, diff, binary: false, untracked: true, truncated, additions: lines.length, deletions: 0 } };
    }

    const r = await gitDiffAsync(rootDir, relInProject);
    let diff = r.text || '';
    const binary = /^Binary files /m.test(diff) || /^GIT binary patch/m.test(diff);
    let truncated = false;
    if (diff.length > DIFF_TEXT_LIMIT) {
      diff = diff.slice(0, DIFF_TEXT_LIMIT);
      truncated = true;
    }
    const { additions, deletions } = countDiffStats(diff);
    // 极少数情况（状态扫完到点开之间文件又改回去了 / 换行符假改动）diff 为空，给个明确文案
    const note = !diff && !binary ? '没有文本差异：git status 把该文件标成「修改」，但内容与 HEAD 一致（常见于换行符 core.autocrlf 或时间戳变化）' : undefined;
    return { status: 200, body: { ...base, diff, binary, untracked: false, truncated, additions, deletions, ...(note ? { note } : {}) } };
  }

  /* ---------- 项目文件浏览（文件树 + 文件内容预览） ---------- */
  const FILE_TEXT_LIMIT = 1024 * 1024;
  const TREE_IGNORE = new Set([
    '.git',
    'node_modules',
    'dist',
    'release',
    'bin',
    'obj',
    'data',
    'build',
    'target',
    'coverage',
    '.nuxt',
    '.next',
    '.cache',
    '.vite',
    '.venv',
    'venv',
    '__pycache__',
    '.idea',
    '.vs',
  ]);

  /** 把相对路径解析到项目目录内；越界返回 null */
  function insideProject(rootDir, rel) {
    const norm = String(rel || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const full = path.resolve(rootDir, norm);
    if (full !== rootDir && !full.startsWith(rootDir + path.sep)) return null;
    return { rel: norm, full };
  }

  async function projectTreeAsync(id, relDir) {
    const project = projectManager.list().find((p) => p.id === id);
    if (!project) return { status: 404, body: { error: '项目不存在' } };
    const rootDir = path.resolve(project.dir);
    const target = insideProject(rootDir, relDir);
    if (!target) return { status: 400, body: { error: '非法路径' } };
    let dirents;
    try {
      dirents = fs.readdirSync(target.full, { withFileTypes: true });
    } catch {
      return { status: 404, body: { error: '目录不存在' } };
    }

    // 改动标记：git 路径是仓库根相对，换算成项目相对（嵌套在父仓库里的项目带前缀）
    const prefix = await gitPrefixAsync(rootDir);
    const changeByPath = new Map();
    for (const f of projectChanges.get(id)?.files || []) {
      let p = f.path;
      if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
      changeByPath.set(p, f);
    }

    const entries = [];
    for (const ent of dirents) {
      const name = ent.name;
      const rel = target.rel ? `${target.rel}/${name}` : name;
      const isDir = ent.isDirectory();
      if (isDir && TREE_IGNORE.has(name.toLowerCase())) continue;
      const item = { name, path: rel, type: isDir ? 'dir' : 'file' };
      if (isDir) {
        for (const p of changeByPath.keys()) {
          if (p.startsWith(rel + '/')) {
            item.changed = true;
            break;
          }
        }
      } else {
        const ch = changeByPath.get(rel);
        if (ch) {
          item.code = ch.code;
          item.label = ch.label;
        }
        try {
          item.size = fs.statSync(path.join(target.full, name)).size;
        } catch {}
      }
      entries.push(item);
    }
    entries.sort((a, b) => {
      if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' });
    });
    return { status: 200, body: { path: target.rel, entries } };
  }

  async function projectFileAsync(id, relPath) {
    const project = projectManager.list().find((p) => p.id === id);
    if (!project) return { status: 404, body: { error: '项目不存在' } };
    const rootDir = path.resolve(project.dir);
    const target = insideProject(rootDir, relPath);
    if (!target || !target.rel) return { status: 400, body: { error: '非法路径' } };
    let st;
    try {
      st = fs.statSync(target.full);
    } catch {
      return { status: 404, body: { error: '文件不存在' } };
    }
    if (st.isDirectory()) return { status: 400, body: { error: '是目录，无法预览' } };
    // mtimeMs 回给前端，编辑保存时带回来做「文件是否被其它程序改过」的乐观锁比对
    const base = { path: target.rel, size: st.size, mtimeMs: st.mtimeMs };
    let fd = null;
    try {
      fd = fs.openSync(target.full, 'r');
      const headLen = Math.min(st.size, 65536);
      const head = Buffer.alloc(headLen);
      fs.readSync(fd, head, 0, headLen, 0);
      if (head.indexOf(0) !== -1) {
        return { status: 200, body: { ...base, binary: true, truncated: false, text: '' } };
      }
      const want = Math.min(st.size, FILE_TEXT_LIMIT);
      let text;
      if (want <= headLen) {
        text = head.subarray(0, want).toString('utf8');
      } else {
        const all = Buffer.alloc(want);
        fs.readSync(fd, all, 0, want, 0);
        text = all.toString('utf8');
      }
      return { status: 200, body: { ...base, binary: false, truncated: st.size > want, text } };
    } catch {
      return { status: 404, body: { error: '读取失败' } };
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
  }

  /**
   * 保存项目里的一个已有文本文件（预览里点「编辑」→ 保存）。
   * body: { id, path, content, baseMtimeMs? }
   * - 只能改项目目录内已存在的普通文件（不允许新建 / 改目录）
   * - 二进制（头部含 NUL）拒写；超过 FILE_TEXT_LIMIT（1MB）拒写
   * - baseMtimeMs 是展示时拿到的 mtime：与当前不一致 → 409（文件被其它程序改过，让用户先重新加载）
   * - 先写同目录临时文件再 rename（原子替换）；rename 失败（Windows 文件被占）回退直接覆盖
   */
  async function projectFileSaveAsync(body) {
    const project = projectManager.list().find((p) => p.id === String((body && body.id) || ''));
    if (!project) return { status: 404, body: { error: '项目不存在' } };
    const rootDir = path.resolve(project.dir);
    const target = insideProject(rootDir, body && body.path);
    if (!target || !target.rel) return { status: 400, body: { error: '非法路径' } };
    const content = body && body.content;
    if (typeof content !== 'string') return { status: 400, body: { error: '缺少内容' } };
    let st;
    try {
      st = fs.statSync(target.full);
    } catch {
      return { status: 404, body: { error: '文件不存在（不支持新建文件）' } };
    }
    if (st.isDirectory()) return { status: 400, body: { error: '是目录，无法保存' } };
    // 现状是二进制就拒写（前端本来也不会给二进制开编辑，这里再拦一道）
    try {
      const fd = fs.openSync(target.full, 'r');
      try {
        const headLen = Math.min(st.size, 4096);
        const head = Buffer.alloc(headLen);
        if (headLen > 0) fs.readSync(fd, head, 0, headLen, 0);
        if (head.indexOf(0) !== -1) return { status: 400, body: { error: '二进制文件不支持编辑' } };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { status: 404, body: { error: '读取失败' } };
    }
    const buf = Buffer.from(content, 'utf8');
    if (buf.length > FILE_TEXT_LIMIT) {
      return { status: 400, body: { error: `内容过大（超过 ${Math.round(FILE_TEXT_LIMIT / 1024)}KB），不支持在预览里保存` } };
    }
    if (body && typeof body.baseMtimeMs === 'number' && Number.isFinite(body.baseMtimeMs)) {
      // 文件被其它程序（编辑器 / 格式化器 / pi）改过：不覆盖，让用户先刷新
      if (Math.abs(st.mtimeMs - body.baseMtimeMs) > 2) {
        return { status: 409, body: { error: '文件已被其它程序修改，请先重新加载再编辑', mtimeMs: st.mtimeMs } };
      }
    }
    const tmp = `${target.full}.save-${process.pid}-${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target.full);
    } catch {
      try {
        fs.writeFileSync(target.full, buf);
      } catch (err) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {}
        return { status: 500, body: { error: `保存失败：${(err && err.message) || err}` } };
      }
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
    }
    let mtimeMs = Date.now();
    try {
      mtimeMs = fs.statSync(target.full).mtimeMs;
    } catch {}
    return { status: 200, body: { ok: true, path: target.rel, size: buf.length, mtimeMs } };
  }

  /**
   * 在项目目录里新建文件 / 文件夹（文件树上的「新建文件」/「新建文件夹」）。
   * body: { id, dir, name, type: 'file' | 'dir' }
   * - dir 是项目内的相对目录（'' = 项目根），必须已存在且是目录
   * - name 只能是单级名称：不能带路径分隔符、不能是 . / ..、不能含 Windows 非法字符、不能以点/空格结尾
   * - 已存在同名条目 → 409（不覆盖）
   * - 新文件是空的 UTF-8 文本（0 字节）；新建文件夹名命中 TREE_IGNORE → 400（建了也看不见）
   */
  async function projectEntryCreateAsync(body) {
    const project = projectManager.list().find((p) => p.id === String((body && body.id) || ''));
    if (!project) return { status: 404, body: { error: '项目不存在' } };
    const rootDir = path.resolve(project.dir);
    const dirTarget = insideProject(rootDir, body && body.dir);
    if (!dirTarget) return { status: 400, body: { error: '非法路径' } };
    let dirStat;
    try {
      dirStat = fs.statSync(dirTarget.full);
    } catch {
      return { status: 404, body: { error: '目标目录不存在' } };
    }
    if (!dirStat.isDirectory()) return { status: 400, body: { error: '目标不是目录' } };
    const type = String((body && body.type) || '');
    if (type !== 'file' && type !== 'dir') return { status: 400, body: { error: '类型只能是 file 或 dir' } };
    const rawName = body && typeof body.name === 'string' ? body.name.trim() : '';
    if (!rawName) return { status: 400, body: { error: '缺少名称' } };
    if (rawName.length > 255) return { status: 400, body: { error: '名称过长（最多 255 字符）' } };
    if (rawName.includes('/') || rawName.includes('\\')) {
      return { status: 400, body: { error: '名称不能包含路径分隔符' } };
    }
    if (rawName === '.' || rawName === '..') return { status: 400, body: { error: '非法名称' } };
    if (/[<>:"|?*\u0000-\u001f]/.test(rawName)) {
      return { status: 400, body: { error: '名称包含非法字符（< > : " | ? *）' } };
    }
    if (/[. ]$/.test(rawName)) return { status: 400, body: { error: '名称不能以空格或点结尾' } };
    const stem = rawName.split('.')[0].toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) {
      return { status: 400, body: { error: '名称是系统保留名' } };
    }
    if (type === 'dir' && TREE_IGNORE.has(rawName.toLowerCase())) {
      return { status: 400, body: { error: `目录名「${rawName}」会被文件树忽略（如 node_modules / dist / data 等）` } };
    }
    const rel = dirTarget.rel ? `${dirTarget.rel}/${rawName}` : rawName;
    const target = insideProject(rootDir, rel);
    if (!target) return { status: 400, body: { error: '非法路径' } };
    if (fs.existsSync(target.full)) {
      return { status: 409, body: { error: '同名文件或文件夹已存在' } };
    }
    try {
      if (type === 'dir') {
        fs.mkdirSync(target.full);
      } else {
        // wx = 独占创建：并发时同名文件已存在会抛 EEXIST，不覆盖
        fs.writeFileSync(target.full, '', { encoding: 'utf8', flag: 'wx' });
      }
    } catch (err) {
      if (err && err.code === 'EEXIST') return { status: 409, body: { error: '同名文件或文件夹已存在' } };
      return { status: 500, body: { error: `新建失败：${(err && err.message) || err}` } };
    }
    return { status: 201, body: { ok: true, type, path: rel, name: rawName } };
  }

  // 会话（终端/pi）固定用默认 Node 版本（如 24.14.1），不受 fortoo-web 的 Node 14 或全局 nvm use 影响
  const defaultNodeVersion = projectManager.defaultNodeVersion;
  const defaultNodeBinDir = defaultNodeVersion ? resolveNodeBinDir(defaultNodeVersion, options.nvmHome) : null;
  const nodeEnvNotice =
    defaultNodeVersion && !defaultNodeBinDir
      ? `环境检查：未找到 Node ${defaultNodeVersion}（nvm install ${defaultNodeVersion}），pi 可能无法启动`
      : null;

  /** @type {Map<string, PtySession>} */
  const ptys = new Map();
  /** 会话主题观察器：id -> { startedAt, busy, timer } */
  const titleWatchers = new Map();
  /** @type {Map<string, {cols:number, rows:number}>} */
  const sizes = new Map();
  /** @type {Map<string, Set<WebSocket>>} */
  const subs = new Map();

  const wss = new WebSocketServer({ noServer: true });

  function send(ws, msg) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  function broadcastAll(msg, except) {
    const text = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client === except) continue;
      if (client.readyState === WebSocket.OPEN) client.send(text);
    }
  }

  function broadcastSession(id, msg) {
    const set = subs.get(id);
    if (!set) return;
    const text = JSON.stringify(msg);
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    }
  }

  /**
   * 多端同时看同一个会话：pty 尺寸按「最后一次声明尺寸的客户端」为准（last-writer-wins）。
   * 各端都保持自己的终端布局（不会被其它端的窄/宽尺寸拉变形）：
   * - 服务端把 pty 当前尺寸通过 WS `session_size {id, cols, rows}` 广播给所有订阅端；
   * - 尺寸与自己的期望不一致的端进入「暂停画面 + 提示可点击切回」状态（TerminalPane），
   *   不强行 resize 自己的 xterm（否则会像最早那样：手机把 pty 改窄后 PC 端变成 45 列窄条）。
   * - 端切走 / 手机切后台时 detach，服务端把尺寸交还给剩下还在看的客户端并广播。
   */
  function clientStoredSize(ws, id) {
    const sz = ws && ws.sizes && ws.sizes.get(id);
    if (sz && Number.isInteger(sz.cols) && Number.isInteger(sz.rows)) return sz;
    return null;
  }

  function broadcastSessionSize(id, size) {
    if (!size) return;
    broadcastSession(id, { type: 'session_size', id, cols: size.cols, rows: size.rows });
  }

  /** 当前端声明尺寸（attach / resize 调用）：它成为 owner，pty 跟它走并广播给所有端 */
  function applyClientSessionSize(ws, id, cols, rows) {
    if (!ws.sizes) ws.sizes = new Map();
    const size = { cols, rows };
    ws.sizes.set(id, size);
    sizes.set(id, size);
    const p = ptys.get(id);
    if (p && (p.cols !== size.cols || p.rows !== size.rows)) {
      try {
        p.resize(size.cols, size.rows);
      } catch {}
    }
    if (subs.get(id)) broadcastSessionSize(id, size);
    return size;
  }

  /** 一个客户端不再看某个会话：把尺寸交还给剩下还在看的某个客户端（最近声明的优先） */
  function handoffSessionSize(id, leavingWs) {
    const set = subs.get(id);
    if (!set || !set.size) return;
    let next = null;
    for (const client of set) {
      if (client === leavingWs) continue;
      const sz = clientStoredSize(client, id);
      if (sz && (!next || (client.lastSizeAt || 0) > (next.lastSizeAt || 0))) {
        next = { client, sz, lastSizeAt: client.lastSizeAt || 0 };
      }
    }
    if (!next) return;
    sizes.set(id, next.sz);
    const p = ptys.get(id);
    if (p && (p.cols !== next.sz.cols || p.rows !== next.sz.rows)) {
      try {
        p.resize(next.sz.cols, next.sz.rows);
      } catch {}
    }
    broadcastSessionSize(id, next.sz);
  }

  function sessionInfo(s) {
    const p = ptys.get(s.id);
    return { ...s, alive: !!p && p.alive, pid: (p && p.pid) || null };
  }

  function broadcastSessionInfo(session) {
    if (!session) return;
    broadcastAll({ type: 'session', session: sessionInfo(session) });
  }

  projectManager.onEvent((ev) => {
    if (ev.type === 'state') {
      broadcastAll({ type: 'projects', projects: projectManager.list(), workspaceRoot });
      return;
    }
    if (ev.type === 'output') {
      const set = projectSubs.get(ev.id);
      if (!set || !set.size) return;
      const text = JSON.stringify({
        type: 'project_output',
        id: ev.id,
        data: ev.data,
        ...(ev.reset ? { reset: true } : {}),
      });
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) ws.send(text);
      }
    }
  });

  /* ---------- pi 会话主题自动总结 ---------- */

  function stopTitleWatcher(id) {
    const w = titleWatchers.get(id);
    if (!w) return;
    clearInterval(w.timer);
    titleWatchers.delete(id);
  }

  function fallbackTitle(text) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s ? s.slice(0, 20) : null;
  }

  function applyAutoTitle(id, title) {
    const session = store.get(id);
    if (!session || !session.autoTitle) {
      stopTitleWatcher(id);
      return;
    }
    const clean = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return;
    const updated = store.update(id, { name: clean, autoTitle: false });
    stopTitleWatcher(id);
    broadcastSessionInfo(updated);
  }

  async function runTitleCheck(id, watcher) {
    if (watcher.busy) return;
    const session = store.get(id);
    const p = ptys.get(id);
    if (!session || session.launch !== 'pi' || !p || !p.alive) {
      stopTitleWatcher(id);
      return;
    }
    if (Date.now() - watcher.startedAt > 30 * 60 * 1000) {
      stopTitleWatcher(id);
      return;
    }

    const dir = sessionsDirForCwd(session.cwd, homeDir);
    let file = findSessionFile(dir, watcher.startedAt);
    // 续聊（pi --session）时旧会话文件时间戳早于本次启动，按 piSessionId 兜底找回
    if (!file && session.piSessionId) file = findPiSessionFileById(session.piSessionId, homeDir);
    if (!file) return;

    // 记下 pi 会话 id：之后重新打开 / 重启终端时用 `pi --session <id>` 续上原对话
    // （autoTitle 与否都要记；autoTitle 已为 false 的会话记完就停 watcher）
    if (!session.piSessionId) {
      const val = parsePiSessionIdFromFile(file);
      if (val) {
        const updated = store.update(id, { piSessionId: val });
        if (updated) broadcastSessionInfo(updated);
      }
      if (!session.autoTitle) {
        stopTitleWatcher(id);
        return;
      }
    } else if (!session.autoTitle) {
      stopTitleWatcher(id);
      return;
    }

    // 用户在 pi 里用 /name 命名了：优先用他的
    const userNamed = readSessionName(file);
    if (userNamed) {
      applyAutoTitle(id, userNamed);
      return;
    }

    const text = readFirstUserText(file);
    if (!text) return;

    watcher.busy = true;
    try {
      let title = null;
      try {
        title = cleanTitle(await summarize(text));
      } catch {}
      if (!title) title = fallbackTitle(text);
      if (title) applyAutoTitle(id, title);
    } finally {
      watcher.busy = false;
    }
  }

  function ensureTitleWatcher(session) {
    if (!session || session.launch !== 'pi') return;
    if (titleWatchers.has(session.id)) return;
    const watcher = { startedAt: Date.now(), busy: false, timer: null };
    watcher.timer = setInterval(() => {
      runTitleCheck(session.id, watcher).catch(() => {});
    }, titlePollMs);
    watcher.timer.unref?.();
    titleWatchers.set(session.id, watcher);
  }

  /* ---------- 自动需求任务（需求调度台） ---------- */

  const taskStore = new TaskStore(path.join(dataDir, 'tasks.json'));
  const taskQueue = new TaskQueue({ maxConcurrent: taskSettings.get().maxConcurrent });
  const taskPromptDir = path.join(dataDir, 'auto-tasks');
  const taskExtensionPath =
    options.taskExtensionPath ?? path.join(path.dirname(__filename), 'pi-ext', 'workstation-auto-task.js');
  let boundPort = null;
  /** 手机远程访问（默认关闭；dataDir/remote-access.json 持久化） */
  let remoteAccess = null;
  let closing = false;
  let pumpTimer = null;
  let autoRunTimer = null;
  let autoRunNextAt = null;
  let autoRunLastAt = null;

  function broadcastTask(task) {
    // 顺带带上最新的分档计数：客户端只加载了首屏（未加载的历史任务不在 state.tasks 里），
    // 筛选条 / 侧栏徐标里的数字以服务端计数为准
    if (task) broadcastAll({ type: 'task', task, counts: taskStore.counts() });
  }

  /** 自动执行状态（随 tasks 消息下发，前端据此显示「自动执行中 / 下次扫描」） */
  function taskAutoInfo() {
    const s = taskSettings.get();
    return {
      enabled: s.autoRun,
      intervalMs: s.autoRunIntervalMs,
      lastScanAt: autoRunLastAt,
      nextScanAt: s.autoRun ? autoRunNextAt : null,
    };
  }

  /**
   * tasks 消息载荷（分页）：默认只给首屏一页，客户端滑到底 / 点「加载更多」再带 offset 来取下一页。
   * 同时带上总条数、各档计数、并发上限、自动执行状态。
   */
  function tasksPayload(opts = {}) {
    const page = taskStore.page(opts);
    return {
      type: 'tasks',
      tasks: page.tasks,
      offset: page.offset,
      limit: page.limit,
      total: page.total,
      counts: page.counts,
      maxConcurrent: taskQueue.maxConcurrent,
      autoRun: taskAutoInfo(),
    };
  }

  /** tasks_meta：只带计数 / 配置，不带任务列表（广播用；不把全部历史任务反复发给所有窗口） */
  function tasksMetaPayload() {
    const counts = taskStore.counts();
    return {
      type: 'tasks_meta',
      total: counts.all,
      counts,
      maxConcurrent: taskQueue.maxConcurrent,
      autoRun: taskAutoInfo(),
    };
  }

  function broadcastTaskMeta() {
    broadcastAll(tasksMetaPayload());
  }

  function taskBySession(sessionId) {
    if (!sessionId) return null;
    return taskStore.list().find((t) => t.sessionId === sessionId) || null;
  }

  function projectLabelForCwd(cwd) {
    try {
      const norm = path.resolve(cwd).toLowerCase();
      const hit = projectManager.list().find((p) => path.resolve(p.dir).toLowerCase() === norm);
      if (hit && hit.name) return hit.name;
    } catch {}
    return path.basename(String(cwd || '')) || String(cwd || '');
  }

  function taskSnippet(text, max = 30) {
    let s = String(text || '').replace(/\s+/g, ' ').trim();
    // 跳过开头像 URL / 路由路径 / 绝对路径的 token（如 /operation-management/operation-manage），
    // 否则「需求：」后面只剩路径前缀，看不出是哪个需求
    for (let i = 0; i < 3 && s; i++) {
      const m = /^(?:\/[A-Za-z0-9_\-./]+|https?:\/\/\S+|[A-Za-z]:\\\S+)\s+/.exec(s);
      if (!m) break;
      s = s.slice(m[0].length).trim();
    }
    if (!s) s = String(text || '').replace(/\s+/g, ' ').trim() || '需求';
    return s.length > max ? `${s.slice(0, max)}…` : s;
  }

  function firstLineOf(text, max = 160) {
    const s = String(text || '').trim().split('\n')[0].trim();
    return s.length > max ? `${s.slice(0, max)}…` : s;
  }

  function taskEvidenceDir(taskId) {
    return path.join(taskPromptDir, String(taskId || ''), 'evidence');
  }

  /**
   * 只接受任务证据目录内真实存在的文件：传绝对路径/带目录的字符串一律取基名后再校验，
   * 不存在的文件不记录（防止子会话瞎报文件名）。
   */
  function resolveTaskEvidence(taskId, list) {
    const dir = taskEvidenceDir(taskId);
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const name = path.basename(String(raw || '').replace(/\\/g, '/'));
      if (!name || name === '.' || name === '..') continue;
      if (out.includes(name)) continue;
      try {
        const st = fs.statSync(path.join(dir, name));
        if (st.isFile()) out.push(name);
      } catch {}
      if (out.length >= 24) break;
    }
    return out;
  }

  function schedulePump() {
    if (closing || pumpTimer) return;
    pumpTimer = setTimeout(() => {
      pumpTimer = null;
      pumpTasks();
    }, 0);
    pumpTimer.unref?.();
  }

  /** 任务进入 done 后异步自动归档会话（不阻塞状态流转；结果记到 task.archive） */
  const taskArchiveJobs = new Map();

  function scheduleTaskArchive(task) {
    if (!task || task.status !== 'done' || taskArchiveJobs.has(task.id)) return;
    const session = task.sessionId ? store.get(task.sessionId) : null;
    const title = taskSnippet(task.text, 24);
    const pending = taskStore.update(task.id, { archive: { status: 'running', at: new Date().toISOString() } });
    if (pending) broadcastTask(pending);
    const job = (async () => {
      let result;
      try {
        result = await taskArchiver({
          task: { ...task, archive: null },
          session,
          homeDir,
          title,
          evidenceDir: taskEvidenceDir(task.id),
          python: sessionArchivePython,
          scriptPath: sessionArchiveScript,
          dest: sessionArchiveDest,
        });
      } catch (err) {
        result = { ok: false, error: String((err && err.message) || err) };
      }
      const at = new Date().toISOString();
      const archive =
        result && result.ok
          ? { status: 'done', dir: result.dir || null, title: result.title || title, at }
          : { status: 'failed', error: String((result && result.error) || '归档失败').slice(0, 500), at };
      const updated = taskStore.update(task.id, { archive });
      if (updated) broadcastTask(updated);
      return archive;
    })().finally(() => taskArchiveJobs.delete(task.id));
    taskArchiveJobs.set(task.id, job);
  }

  function finishTask(taskId, patch) {
    taskQueue.release(taskId);
    const updated = taskStore.update(taskId, patch);
    if (updated) broadcastTask(updated);
    schedulePump();
    if (updated && updated.status === 'done') scheduleTaskArchive(updated);
    return updated;
  }

  /** 扫描 cwd 下（1~2 层）带 .git 的子仓库（cwd 不是仓库时用：任务目标是 D:\Codes，改动落在子项目仓库里） */
  function findChildGitRepos(cwd) {
    const out = [];
    const scan = (parent, depth, prefix) => {
      let ents = [];
      try {
        ents = fs.readdirSync(parent, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of ents) {
        if (!ent.isDirectory()) continue;
        const name = ent.name;
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const full = path.join(parent, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        let isRepo = false;
        try {
          isRepo = fs.existsSync(path.join(full, '.git'));
        } catch {}
        if (isRepo) {
          out.push({ dir: full, name: rel });
          continue;
        }
        if (depth > 0) scan(full, depth - 1, rel);
      }
    };
    scan(cwd, 1, '');
    return out;
  }

  /**
   * 只读核对工作目录 git 状态：{ isRepo, files, clean, sha, subject, repos? }
   * cwd 本身是仓库 → 只看它；cwd 不是仓库（如工作区根 D:\Codes）→ 扫一层/两层子仓库，汇总有改动的仓库。
   */
  async function computeTaskGit(cwd) {
    try {
      const st = await gitStatusAsync(cwd);
      if (st.isRepo) {
        const last = await lastCommitAsync(cwd);
        return {
          isRepo: true,
          files: Array.isArray(st.files) ? st.files.length : 0,
          clean: !st.files || st.files.length === 0,
          sha: last ? last.sha : null,
          subject: last ? last.subject : null,
        };
      }
    } catch {}
    const repos = findChildGitRepos(cwd);
    if (!repos.length) return { isRepo: false };
    let dirty = [];
    try {
      const results = await Promise.all(
        repos.map(async (r) => {
          const st = await gitStatusAsync(r.dir);
          const files = st.isRepo && Array.isArray(st.files) ? st.files.length : 0;
          return { name: r.name, files };
        })
      );
      dirty = results.filter((r) => r.files > 0);
    } catch {}
    const total = dirty.reduce((n, r) => n + r.files, 0);
    return {
      isRepo: true,
      files: total,
      clean: total === 0,
      sha: null,
      subject: null,
      repos: dirty,
    };
  }

  async function inspectTaskGit(taskId, cwd) {
    const git = await computeTaskGit(cwd);
    const updated = taskStore.update(taskId, { git });
    if (updated) broadcastTask(updated);
  }

  /** 是否需要 commit/push：只有在 git 仓库内且工作区有改动时才需要；只读任务/无改动/非 git 目录→直接验收完成 */
  function taskNeedsCommit(task) {
    return !!(task && task.git && task.git.isRepo && !task.git.clean);
  }

  function startTask(task) {
    const now = new Date().toISOString();
    const cwd = task.cwd;
    try {
      if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('not dir');
    } catch {
      finishTask(task.id, { status: 'failed', reason: `工作目录不存在：${cwd}`, endedAt: now });
      return;
    }
    const session = store.create({ name: `需求：${taskSnippet(task.text)}`, cwd, launch: 'pi' });
    const evidenceDir = taskEvidenceDir(task.id);
    let promptFile;
    try {
      fs.mkdirSync(evidenceDir, { recursive: true });
      promptFile = path.join(taskPromptDir, `${task.id}.md`);
      fs.writeFileSync(promptFile, buildTaskPrompt({ ...task, evidenceDir }), 'utf8');
    } catch (err) {
      store.remove(session.id);
      finishTask(task.id, { status: 'failed', reason: `写任务提示词失败：${(err && err.message) || err}`, endedAt: now });
      return;
    }
    sizes.set(session.id, { cols: 120, rows: 30 });
    try {
      spawnSessionPty(session, 120, 30, {
        extraArgs: ['-a', '-e', taskExtensionPath, `@${promptFile}`],
        env: {
          WORKSTATION_TASK_ID: task.id,
          WORKSTATION_TASK_EVENT_URL: `http://127.0.0.1:${boundPort}/api/task-event?token=${encodeURIComponent(token)}`,
        },
      });
    } catch (err) {
      ptys.delete(session.id);
      stopTitleWatcher(session.id);
      store.remove(session.id);
      finishTask(task.id, { status: 'failed', reason: `启动 pi 失败：${(err && err.message) || err}`, endedAt: now });
      return;
    }
    const updated = taskStore.update(task.id, {
      status: 'running',
      sessionId: session.id,
      startedAt: now,
      endedAt: null,
      summary: null,
      reason: null,
      evidence: [],
      git: null,
    });
    broadcastAll({ type: 'created', session: sessionInfo(session) });
    broadcastTask(updated);
  }

  /**
   * 已完成的任务「继续对话」：带上原会话历史 fork 一个新会话（pi --fork 复制原 pi 会话）来接一条**新需求**；
   * 原会话 / 原任务保持「已完成」不动 —— 一个会话验收完就算一个。
   * opts.text：用户输入的新需求（必填）：既是新任务的正文 / 新会话的话题名，也写文件用 @file 作为新 pi 会话的首条消息。
   */
  function forkTaskSession(task, opts = {}) {
    const now = new Date().toISOString();
    if (!task) return { ok: false, error: '任务不存在' };
    const newText = String(opts.text || '').trim().slice(0, 8000);
    if (!newText) return { ok: false, error: '请输入新的需求' };
    const oldSession = task.sessionId ? store.get(task.sessionId) : null;
    const cwd = (oldSession && oldSession.cwd) || task.cwd;
    try {
      if (!cwd || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('not dir');
    } catch {
      return { ok: false, error: `工作目录不存在：${cwd}` };
    }
    // 原 pi 会话历史（优先 session.piSessionId，其次 cwd + 创建时间兜底）；找不到就 fork 不了
    const sourceFile = resolveTaskPiSessionFile({ session: oldSession, task, homeDir });
    if (!sourceFile) return { ok: false, error: '找不到这个会话的 pi 历史记录，没法 fork 新会话' };

    const piSessionId = crypto.randomUUID();
    const session = store.create({
      name: `需求：${taskSnippet(newText)}`,
      cwd,
      launch: 'pi',
    });
    store.update(session.id, { piSessionId });
    const forkedSession = store.get(session.id);
    sizes.set(session.id, { cols: 120, rows: 30 });

    // 新任务的正文 / 新会话的话题都用新需求（不再沿用原任务正文）
    const forkedTask = taskStore.create({
      text: newText,
      cwd: task.cwd,
      project: task.project,
      autoCommit: task.autoCommit,
    });
    const extraArgs = ['-a', '-e', taskExtensionPath];
    try {
      const msgFile = path.join(taskPromptDir, `${forkedTask.id}.reopen.md`);
      fs.mkdirSync(path.dirname(msgFile), { recursive: true });
      fs.writeFileSync(msgFile, `${newText}\n`, 'utf8');
      extraArgs.push(`@${msgFile}`);
    } catch (err) {
      store.remove(session.id);
      taskStore.remove(forkedTask.id);
      return { ok: false, error: `写新需求消息文件失败：${(err && err.message) || err}` };
    }
    try {
      spawnSessionPty(forkedSession, 120, 30, {
        fork: sourceFile,
        extraArgs,
        env: {
          WORKSTATION_TASK_ID: forkedTask.id,
          WORKSTATION_TASK_EVENT_URL: `http://127.0.0.1:${boundPort}/api/task-event?token=${encodeURIComponent(token)}`,
        },
      });
    } catch (err) {
      ptys.delete(session.id);
      stopTitleWatcher(session.id);
      store.remove(session.id);
      taskStore.remove(forkedTask.id);
      return { ok: false, error: `启动 pi 失败：${(err && err.message) || err}` };
    }
    taskQueue.acquire(forkedTask.id);
    const updated = taskStore.update(forkedTask.id, {
      status: 'running',
      sessionId: forkedSession.id,
      startedAt: now,
      endedAt: null,
      summary: null,
      reason: null,
      evidence: [],
      git: null,
    });
    broadcastAll({ type: 'created', session: sessionInfo(forkedSession) });
    broadcastTask(updated);
    return {
      ok: true,
      task: updated,
      session: sessionInfo(forkedSession),
      fromTaskId: task.id,
      fromSessionId: task.sessionId || null,
    };
  }

  /**
   * 关闭会话（侧栏会话右键菜单「关闭会话」）：结束它的终端进程，会话本身留在列表里
   * （alive:false → 侧栏小点变灰）。之后再点这个会话 / attach 时，attach 分支会按会话定义重新拉起终端
   * （pi 会话照 piSessionId 续上原对话；任务会话照旧带自动任务扩展）。
   * 与 delete 的区别：不删会话定义、不动 subs / sizes。返回是否真的关了一个在跑的终端。
   */
  function closeSessionPty(id, reason = '会话已关闭，自动执行已停止') {
    const p = ptys.get(id);
    if (!p) return false;
    p.suppressExit = true;
    ptys.delete(id);
    p.kill();
    stopTitleWatcher(id);
    handleTaskSessionGone(id, reason);
    broadcastSession(id, { type: 'exit', id, closed: true });
    broadcastSessionInfo(store.get(id));
    return true;
  }

  /**
   * 会话 fork（侧栏会话右键菜单「Fork 会话」）：把原会话的 pi 对话历史复制成一份**新会话**
   * （`pi --fork <原 jsonl> --session-id <新 uuid>`，pi 会把原 jsonl 全量复制成新会话文件），
   * 原会话一个字节都不动；新会话沿用原会话的 cwd / 名称（加「（fork）」后缀），起来后直接接着聊。
   * 不建任务（不是「继续对话」派发需求），就是给会话分个叉。
   */
  function forkSession(origin) {
    if (!origin) return { ok: false, error: '会话不存在' };
    if (origin.launch !== 'pi') return { ok: false, error: '这个会话不是 pi 会话，没有可复制的对话历史' };
    try {
      if (!origin.cwd || !path.isAbsolute(origin.cwd) || !fs.statSync(origin.cwd).isDirectory()) {
        throw new Error('not dir');
      }
    } catch {
      return { ok: false, error: `工作目录不存在：${origin.cwd}` };
    }
    // 原 pi 会话历史（优先 session.piSessionId，其次 cwd + 创建时间兜底）；找不到就 fork 不了
    const sourceFile = resolveTaskPiSessionFile({ session: origin, homeDir });
    if (!sourceFile) return { ok: false, error: '找不到这个会话的 pi 历史记录，没法 fork 新会话' };
    const piSessionId = crypto.randomUUID();
    const suffix = '（fork）';
    const baseName = String(origin.name || '会话').trim() || '会话';
    const session = store.create({
      name: `${baseName.slice(0, 80 - suffix.length)}${suffix}`,
      cwd: origin.cwd,
      launch: 'pi',
    });
    store.update(session.id, { piSessionId });
    const forked = store.get(session.id);
    sizes.set(session.id, { cols: 120, rows: 30 });
    try {
      spawnSessionPty(forked, 120, 30, { fork: sourceFile });
    } catch (err) {
      ptys.delete(session.id);
      stopTitleWatcher(session.id);
      store.remove(session.id);
      return { ok: false, error: `启动 pi 失败：${(err && err.message) || err}` };
    }
    return { ok: true, session: forked };
  }

  function pumpTasks() {
    if (closing || !boundPort) return;
    const picked = taskQueue.pick(taskStore.list());
    for (const task of picked) {
      try {
        startTask(task);
      } catch (err) {
        finishTask(task.id, {
          status: 'failed',
          reason: `启动失败：${(err && err.message) || err}`,
          endedAt: new Date().toISOString(),
        });
      }
    }
  }

  /**
   * 自动执行的一轮扫描：暂存队列（queued）里按入队顺序取最多「空余槽位数」条 → 改成 waiting → 立刻启动。
   * 当前并行占用已满（activeCount >= maxConcurrent）→ 一条都不出队列（等下一轮扫描）。
   * 只在 autoRun 开启时生效；返回 { picked, reason }。
   */
  function scanQueuedTasks() {
    if (closing || !boundPort) return { picked: [], reason: 'not-ready' };
    if (!taskSettings.get().autoRun) return { picked: [], reason: 'off' };
    autoRunLastAt = new Date().toISOString();
    const picked = taskQueue.pickQueued(taskStore.list());
    if (!picked.length) return { picked: [], reason: 'full-or-empty' };
    for (const t of picked) {
      const updated = taskStore.update(t.id, { status: 'waiting' });
      if (updated) broadcastTask(updated);
    }
    pumpTasks();
    return { picked: picked.map((t) => t.id), reason: 'ok' };
  }

  function stopAutoRunTimer() {
    if (autoRunTimer) clearTimeout(autoRunTimer);
    autoRunTimer = null;
    autoRunNextAt = null;
  }

  /**
   * 重排自动执行定时器（链式 setTimeout，保证 nextScanAt 准确）：
   * - autoRun 关 / 服务关闭 → 清掉定时器
   * - delayMs 不传 = 按配置间隔等下一轮；传 0 = 立即扫描（刚开启自动执行时）
   */
  function scheduleAutoRunTimer(delayMs) {
    if (autoRunTimer) clearTimeout(autoRunTimer);
    autoRunTimer = null;
    const s = taskSettings.get();
    if (!s.autoRun || closing) {
      autoRunNextAt = null;
      return;
    }
    const delay = Math.max(0, delayMs === undefined ? s.autoRunIntervalMs : Number(delayMs) || 0);
    autoRunNextAt = new Date(Date.now() + delay).toISOString();
    autoRunTimer = setTimeout(() => {
      autoRunTimer = null;
      try {
        scanQueuedTasks();
      } catch {}
      scheduleAutoRunTimer();
      broadcastTaskMeta();
    }, delay);
    autoRunTimer.unref?.();
  }

  /**
   * 应用新的任务配置（已校验的值）：
   * - maxConcurrent 变化 → 同步 TaskQueue（执行期唯一生效值）；调高时立刻补位 waiting 任务
   * - autoRun / autoRunIntervalMs 变化 → 重排定时器（刚开启 = 立即扫描一轮，再按间隔周期扫）；
   *   关闭 = 清掉定时器（已在 waiting/running 的任务不受影响）
   * 最后广播 tasks（任务列表 + maxConcurrent + autoRun 状态一起更新所有客户端）
   */
  function applyTaskSettings(patch = {}) {
    const before = taskSettings.get();
    const next = taskSettings.update(patch);
    if (next.maxConcurrent !== taskQueue.maxConcurrent) {
      taskQueue.setMaxConcurrent(next.maxConcurrent);
    }
    const autoChanged = next.autoRun !== before.autoRun || next.autoRunIntervalMs !== before.autoRunIntervalMs;
    if (autoChanged) {
      if (!next.autoRun) stopAutoRunTimer();
      else scheduleAutoRunTimer(next.autoRun !== before.autoRun ? 0 : undefined);
    }
    if (next.maxConcurrent > before.maxConcurrent) {
      schedulePump();
      if (next.autoRun) {
        try {
          scanQueuedTasks();
        } catch {}
      }
    }
    broadcastTaskMeta();
    return next;
  }

  function handleTaskSessionGone(sessionId, reason) {
    const task = taskBySession(sessionId);
    if (!task) return;
    if (task.status === 'running' || task.status === 'committing') {
      finishTask(task.id, { status: 'interrupted', reason, endedAt: new Date().toISOString() });
    }
  }

  /**
   * 任务会话重新被「发起对话」（用户在终端里回车提交 / 子会话新一轮 agent_start）：
   * 把「需人工 / 待验收 / 已中断」改回进行中，并清掉上一轮的验收结果。
   * 「已完成」的任务不在这里改：它要保持「已完成」的干净记录；用户想继续聊时由 forkTaskSession()
   * fork 一个新会话（带上原会话历史），见下。
   */
  const REVIVABLE_STATUSES = new Set(['needs_human', 'review', 'interrupted']);
  function reviveTaskToRunning(task) {
    if (!task || !REVIVABLE_STATUSES.has(task.status)) return null;
    const updated = taskStore.update(task.id, {
      status: 'running',
      reason: null,
      summary: null,
      evidence: [],
      endedAt: null,
    });
    if (updated) broadcastTask(updated);
    return updated;
  }

  /** 用户接手会话（往终端里回车提交）→ 任务改回进行中 */
  function markTaskRunningBySession(sessionId) {
    reviveTaskToRunning(taskBySession(sessionId));
  }

  async function handleTaskEvent(body) {
    if (!body || typeof body !== 'object') return { status: 400, body: { error: 'bad body' } };
    const taskId = typeof body.taskId === 'string' ? body.taskId : '';
    const task = taskId ? taskStore.get(taskId) : null;
    if (!task) return { status: 404, body: { error: '任务不存在' } };
    const event = String(body.event || '');
    const now = new Date().toISOString();
    const rawSummary = typeof body.summary === 'string' ? body.summary.trim() : '';

    if (event === 'agent_start') {
      reviveTaskToRunning(task);
      return { status: 200, body: { ok: true } };
    }
    if (event === 'reopen') {
      // 已完成的任务会话被用户二次发起对话（扩展的 input 钩子上报）：不在这里（旧会话 / 旧任务）继续，
      // 而是 fork 一个新会话（带原会话历史）+ 新任务接管这句话；原会话 / 原任务保持「已完成」不动。
      const text = typeof body.text === 'string' ? body.text : '';
      if (task.status !== 'done' || !text.trim()) {
        return { status: 200, body: { ok: true, forked: false } };
      }
      const r = forkTaskSession(task, { text });
      if (!r.ok) {
        // 找不到原 pi 会话历史、没法 fork → 退回旧做法：这句话就在旧会话里继续，任务改回「进行中」
        const revived = taskStore.update(task.id, {
          status: 'running',
          reason: null,
          summary: null,
          evidence: [],
          endedAt: null,
          archive: null,
          git: null,
        });
        if (revived) broadcastTask(revived);
        return { status: 200, body: { ok: true, forked: false, error: r.error } };
      }
      broadcastAll({
        type: 'task_forked',
        task: r.task,
        session: r.session,
        fromTaskId: task.id,
        fromSessionId: task.sessionId || null,
      });
      return {
        status: 200,
        body: { ok: true, forked: true, taskId: r.task.id, sessionId: r.session.id },
      };
    }
    if (event === 'ui_prompt') {
      if (task.status === 'running') {
        const title =
          typeof body.title === 'string' && body.title.trim()
            ? `等待人工交互：${body.title.trim().slice(0, 80)}`
            : '等待人工交互确认';
        finishTask(task.id, { status: 'needs_human', reason: title, endedAt: now });
      }
      return { status: 200, body: { ok: true } };
    }
    if (event === 'ui_prompt_end') {
      if (task.status === 'needs_human' && String(task.reason || '').startsWith('等待人工交互')) {
        broadcastTask(taskStore.update(task.id, { status: 'running', reason: null, endedAt: null }));
      }
      return { status: 200, body: { ok: true } };
    }
    /* 验收闸门：首次完成只能进 review（待验收）；只有用户确认（status=committing）后才接受 done */
    if (event === 'report') {
      // done/failed 是终态忽略；interrupted/needs_human/review 都能接收重新上报（应用重启后续聊、人工接手后完成）
      if (task.status === 'done' || task.status === 'failed') {
        return { status: 200, body: { ok: true, ignored: true } };
      }
      const requested = String(body.status || '');
      const evidence = resolveTaskEvidence(task.id, body.evidence);
      // 已经过用户确认（committing）后上报的 done：最终完成
      if (requested === 'done' && task.status === 'committing') {
        finishTask(task.id, {
          status: 'done',
          summary: rawSummary || null,
          reason: null,
          evidence: evidence.length ? evidence : task.evidence || [],
          endedAt: now,
        });
        inspectTaskGit(task.id, task.cwd).catch(() => {});
        return { status: 200, body: { ok: true } };
      }
      // 未经用户确认的 done 也强制进待验收；needs_human 原样；其余进待验收
      const status = requested === 'needs_human' ? 'needs_human' : 'review';
      // 待验收时先只读核对工作区：有改动 → 卡片显示「确认并提交推送」；无改动/非 git → 「确认验收」直接完成
      const git = status === 'review' ? await computeTaskGit(task.cwd) : undefined;
      finishTask(task.id, {
        status,
        summary: rawSummary || null,
        reason:
          status === 'needs_human'
            ? firstLineOf(rawSummary) || 'AI 上报需要人工协助'
            : evidence.length
              ? null
              : '未附验收证据文件，请打开会话确认',
        evidence: evidence.length ? evidence : task.evidence || [],
        ...(git ? { git } : {}),
        endedAt: now,
      });
      return { status: 200, body: { ok: true } };
    }
    if (event === 'settled') {
      // review 已由显式 report 确认过，迟到的 settled（如手动 POST 上报后扩展又发了 settled）不得覆盖降级
      if (task.status === 'done' || task.status === 'failed' || task.status === 'interrupted' || task.status === 'review') {
        return { status: 200, body: { ok: true, ignored: true } };
      }
      const cls = classifySettledText(typeof body.text === 'string' ? body.text : '');
      // 只有已在提交中（用户确认过）且文本带完成标记时才允许 done；否则一律进待验收/需人工
      if (cls.status === 'done' && task.status === 'committing') {
        finishTask(task.id, {
          status: 'done',
          summary: cls.summary || null,
          reason: null,
          evidence: task.evidence || [],
          endedAt: now,
        });
        inspectTaskGit(task.id, task.cwd).catch(() => {});
        return { status: 200, body: { ok: true } };
      }
      const status = cls.status === 'needs_human' ? 'needs_human' : 'review';
      const git = status === 'review' ? await computeTaskGit(task.cwd) : undefined;
      finishTask(task.id, {
        status,
        summary: cls.summary || null,
        reason:
          status === 'needs_human'
            ? cls.reason || 'AI 上报需要人工协助'
            : cls.reason || 'AI 未显式调用 workstation_report 上报验收证据，请核对后确认',
        evidence: task.evidence || [],
        ...(git ? { git } : {}),
        endedAt: now,
      });
      return { status: 200, body: { ok: true } };
    }
    if (event === 'error') {
      if (task.status === 'done' || task.status === 'failed' || task.status === 'interrupted') {
        return { status: 200, body: { ok: true, ignored: true } };
      }
      finishTask(task.id, {
        status: 'failed',
        reason: String(body.reason || '自动任务扩展上报错误').slice(0, 500),
        endedAt: now,
      });
      return { status: 200, body: { ok: true } };
    }
    return { status: 200, body: { ok: true } };
  }

  /**
   * 用户点「确认」：
   * - 工作区有改动（git.isRepo && !clean）→ committing，向子会话 PTY 写入确认消息让子 agent commit+push，等它报 done
   * - 无改动（只读需求 / 非 git 目录）→ 无需提交推送，直接验收通过置 done
   */
  async function confirmTaskAsync(ws, msg) {
    const task = taskStore.get(typeof msg.id === 'string' ? msg.id : '');
    if (!task) {
      send(ws, { type: 'error', message: '任务不存在' });
      return;
    }
    if (task.status !== 'review') {
      send(ws, { type: 'error', message: '只有「待验收」的任务才能确认' });
      return;
    }
    let git = task.git;
    if (!git) {
      git = await computeTaskGit(task.cwd);
      const updated = taskStore.update(task.id, { git });
      if (updated) broadcastTask(updated);
      task.git = git;
    }
    if (!taskNeedsCommit(task)) {
      finishTask(task.id, { status: 'done', reason: null, endedAt: new Date().toISOString() });
      return;
    }
    const p = task.sessionId ? ptys.get(task.sessionId) : null;
    if (!p || !p.alive) {
      send(ws, { type: 'error', message: '任务会话未在运行：请先点「打开会话」，等会话打开后再确认提交' });
      return;
    }
    const updated = taskStore.update(task.id, { status: 'committing', reason: null, endedAt: null });
    broadcastTask(updated);
    const text =
      '用户已在 Workstation 确认验收通过。实现阶段已完成构建/测试并经用户验收，**不要重复跑 build / test 等验证命令**；请**先执行 git pull 拉下最新代码**（有冲突先解决，解决不了就上报 needs_human），再按项目规范执行 git add / git commit / git push（提交信息写清改动范围与实现阶段的验证结果）；完成后调用 workstation_report 上报 status="done"，summary 写清 commit hash / 分支 / 推送结果；若提交或推送失败，请上报 status="needs_human" 并说明原因。';
    p.write(`${text}\r`);
  }

  function spawnSessionPty(session, cols, rows, launchExtra) {
    let cwd = session.cwd;
    let notice = null;
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      notice = `目录不存在：${cwd}，已在 ${os.homedir()} 打开`;
      cwd = os.homedir();
    }
    // pi 会话续聊：有 piSessionId 且对应 jsonl 还在 → `pi --session <id>`；否则开新 pi 并提示
    // fork（已完成任务「继续对话」）：`pi --fork <原会话文件> --session-id <新会话 id>`，不改原会话
    const forkSource = launchExtra && typeof launchExtra.fork === 'string' ? launchExtra.fork : '';
    let resumeId = session.launch === 'pi' && session.piSessionId ? session.piSessionId : null;
    let resumeNotice = null;
    if (!forkSource && resumeId && !findPiSessionFileById(resumeId, homeDir)) {
      resumeNotice = `历史 pi 会话未找到（${resumeId}），已开新会话`;
      resumeId = null;
    }
    let extraArgs = launchExtra && Array.isArray(launchExtra.extraArgs) ? launchExtra.extraArgs : [];
    let extraEnv = launchExtra && launchExtra.env && typeof launchExtra.env === 'object' ? launchExtra.env : undefined;
    // 任务会话被用户重新打开 / 重启 / 续聊（非首次派发）：仍加载自动任务扩展 + 环境变量（不带 @prompt，不会重发需求），
    // 这样子 agent 干活时能上报 agent_start/review/done/needs_human，状态才能从「需人工/待验收/已中断」自动变回进行中
    if (!launchExtra && session.launch === 'pi' && boundPort) {
      const linkedTask = taskBySession(session.id);
      if (linkedTask) {
        extraArgs = ['-a', '-e', taskExtensionPath];
        extraEnv = {
          WORKSTATION_TASK_ID: linkedTask.id,
          WORKSTATION_TASK_EVENT_URL: `http://127.0.0.1:${boundPort}/api/task-event?token=${encodeURIComponent(token)}`,
        };
      }
    }
    const sh = defaultShell(
      session.launch,
      piLaunchCommand,
      forkSource ? null : resumeId,
      extraArgs,
      forkSource ? { fork: forkSource, sessionId: session.piSessionId || null } : undefined
    );
    let p;
    try {
      p = new PtySession({ id: session.id, cwd, cols, rows, shell: sh.file, args: sh.args, nodeBinDir: defaultNodeBinDir, env: extraEnv });
    } catch (err) {
      const home = os.homedir();
      if (cwd === home) throw err;
      notice = `在 ${cwd} 启动失败（${err.message}），已在 ${home} 打开`;
      p = new PtySession({ id: session.id, cwd: home, cols, rows, shell: sh.file, args: sh.args, nodeBinDir: defaultNodeBinDir, env: extraEnv });
    }
    if (!notice && resumeNotice) notice = resumeNotice;
    if (!notice && session.launch === 'pi' && nodeEnvNotice) notice = nodeEnvNotice;
    p.notice = notice;
    p.onData((data) => broadcastSession(session.id, { type: 'output', id: session.id, data }));
    p.onExit((exitCode) => {
      if (p.suppressExit) return;
      if (ptys.get(session.id) === p) ptys.delete(session.id);
      stopTitleWatcher(session.id);
      broadcastSession(session.id, { type: 'exit', id: session.id, exitCode });
      broadcastSessionInfo(store.get(session.id));
      handleTaskSessionGone(session.id, `终端进程已退出（code ${exitCode ?? '?'}），未上报结果`);
    });
    ptys.set(session.id, p);
    // 所有 pi 会话都盯：负责记下 piSessionId（autoTitle 的才继续做标题）
    if (session.launch === 'pi') ensureTitleWatcher(session);
    return p;
  }

  function handleMessage(ws, msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'list': {
        // 历史会话按需加载：默认只回最近一页，滚到底 / 点「加载更早的会话」再带 offset 取下一页
        const page = store.page({
          offset: clampInt(msg.offset, 0, 1e6, 0),
          limit: clampInt(msg.limit, 1, 200, SESSION_PAGE_SIZE),
        });
        send(ws, {
          type: 'list',
          sessions: page.sessions.map(sessionInfo),
          offset: page.offset,
          limit: page.limit,
          total: page.total,
        });
        return;
      }

      case 'session_get': {
        // 按需取单个会话（历史会话没加载进侧栏时，点「打开会话」才取这一个）
        const session = msg.id ? store.get(msg.id) : null;
        send(ws, { type: 'session', reqId: msg.reqId, session: session ? sessionInfo(session) : null });
        return;
      }

      case 'create': {
        const rawCwd = typeof msg.cwd === 'string' ? msg.cwd.trim().replace(/^"(.*)"$/, '$1') : '';
        const cwd = rawCwd ? path.resolve(rawCwd) : os.homedir();
        const launch = msg.autostart === 'pi' ? 'pi' : undefined;
        const explicitName = typeof msg.name === 'string' ? msg.name.trim() : '';
        const autoTitle = launch === 'pi' && !explicitName && msg.autoTitle !== false;
        const name = explicitName || (autoTitle ? '新会话' : '');
        const session = store.create({ name, cwd, launch, autoTitle });
        const info = sessionInfo(session);
        send(ws, { type: 'created', reqId: msg.reqId, session: info });
        broadcastAll({ type: 'created', session: info }, ws);
        // 「新建会话」里配的工作目录就是工作区根目录：切过去并重扫项目
        setWorkspaceRoot(cwd);
        return;
      }

      case 'set_workspace_root': {
        // 「设置工作目录」：只切工作区根目录（不建会话）；空/目录不存在时报错且 root 不变
        const rawCwd =
          typeof msg.cwd === 'string' ? msg.cwd.trim().replace(/^"(.*)"$/, '$1').trim() : '';
        let error = '';
        let cwd = '';
        if (!rawCwd) {
          error = '工作目录不能为空';
        } else {
          cwd = path.resolve(rawCwd);
          try {
            if (!fs.statSync(cwd).isDirectory()) throw new Error('not dir');
          } catch {
            error = `工作目录不存在：${cwd}`;
          }
        }
        if (error) {
          send(ws, { type: 'workspace_root_set', reqId: msg.reqId, ok: false, cwd: workspaceRoot, error });
          return;
        }
        // setWorkspaceRoot：持久化 workspace.json + reloadRoots 重扫 + 重挂改动监听 + 广播 projects；
        // 同目录时返回 false（不重复广播），一样算成功
        setWorkspaceRoot(cwd);
        send(ws, { type: 'workspace_root_set', reqId: msg.reqId, ok: true, cwd: workspaceRoot });
        return;
      }

      case 'attach': {
        const session = store.get(msg.id);
        if (!session) {
          send(ws, { type: 'error', message: '会话不存在' });
          return;
        }
        let set = subs.get(session.id);
        if (!set) {
          set = new Set();
          subs.set(session.id, set);
        }
        set.add(ws);
        ws.sessionIds.add(session.id);

        const cols = clampInt(msg.cols, 20, 500, 120);
        const rows = clampInt(msg.rows, 5, 200, 30);
        if (!ws.sizes) ws.sizes = new Map();
        ws.lastSizeAt = Date.now();
        const size = { cols, rows };
        ws.sizes.set(session.id, size);
        sizes.set(session.id, size);

        let p = ptys.get(session.id);
        let freshlySpawned = false;
        if (!p || !p.alive) {
          try {
            p = spawnSessionPty(session, size.cols, size.rows);
            freshlySpawned = true;
          } catch (err) {
            send(ws, { type: 'error', message: `启动终端失败：${err.message}` });
            return;
          }
        } else if (p.cols !== size.cols || p.rows !== size.rows) {
          // 新 attach 的端接管尺寸（其它端收到 session_size 后会暂停画面并提示可点回切）
          try {
            p.resize(size.cols, size.rows);
          } catch {}
        }
        store.touch(session.id);
        send(ws, { type: 'output', id: session.id, data: p.buffer, reset: true });
        if (p.notice) {
          send(ws, { type: 'notice', id: session.id, message: p.notice });
          p.notice = null;
        }
        broadcastSessionSize(session.id, size);
        if (freshlySpawned) broadcastSessionInfo(store.get(session.id));
        return;
      }

      case 'input': {
        const p = ptys.get(msg.id);
        if (p && p.alive && typeof msg.data === 'string') {
          p.write(msg.data);
          // 用户回车提交输入（真正接手处理）→ 需人工/待验收/已中断的任务改回进行中（已完成的不动，继续对话走 fork）；
          // 仅回车才触发，避免滚轮 F9/F10、方向键等误改状态
          if (/[\r\n]/.test(msg.data)) markTaskRunningBySession(msg.id);
        }
        return;
      }

      case 'resize': {
        const cols = clampInt(msg.cols, 20, 500, 120);
        const rows = clampInt(msg.rows, 5, 200, 30);
        ws.lastSizeAt = Date.now();
        if (!subs.get(msg.id) || !subs.get(msg.id).has(ws)) {
          // 还没 attach 过（没有订阅关系）：只记住尺寸，等 attach 时生效
          if (!ws.sizes) ws.sizes = new Map();
          ws.sizes.set(msg.id, { cols, rows });
          sizes.set(msg.id, { cols, rows });
          const p = ptys.get(msg.id);
          if (p) p.resize(cols, rows);
          return;
        }
        applyClientSessionSize(ws, msg.id, cols, rows);
        return;
      }

      case 'rename': {
        const name = typeof msg.name === 'string' ? msg.name.trim() : '';
        if (!name) {
          send(ws, { type: 'error', message: '名称不能为空' });
          return;
        }
        const updated0 = store.rename(msg.id, name);
        if (!updated0) {
          send(ws, { type: 'error', message: '会话不存在' });
          return;
        }
        // 不直接停 watcher：若是 pi 会话还没记下 piSessionId，watcher 记完会自己停（autoTitle 置 false）
        const updated = store.update(msg.id, { autoTitle: false });
        broadcastSessionInfo(updated);
        return;
      }

      case 'restart': {
        const session = store.get(msg.id);
        if (!session) {
          send(ws, { type: 'error', message: '会话不存在' });
          return;
        }
        const old = ptys.get(session.id);
        if (old) {
          old.suppressExit = true;
          ptys.delete(session.id);
          old.kill();
        }
        stopTitleWatcher(session.id);
        handleTaskSessionGone(session.id, '会话已重启，自动执行已停止');
        const size = sizes.get(session.id) || { cols: 120, rows: 30 };
        try {
          const p = spawnSessionPty(session, size.cols, size.rows);
          broadcastSession(session.id, { type: 'reset', id: session.id });
          broadcastSession(session.id, {
            type: 'output',
            id: session.id,
            data: p.buffer,
            reset: true,
          });
          if (p.notice) {
            broadcastSession(session.id, { type: 'notice', id: session.id, message: p.notice });
            p.notice = null;
          }
          broadcastSessionInfo(store.get(session.id));
        } catch (err) {
          send(ws, { type: 'error', message: `重启失败：${err.message}` });
        }
        return;
      }

      case 'delete': {
        const session = store.get(msg.id);
        if (!session) return;
        const p = ptys.get(msg.id);
        if (p) {
          p.suppressExit = true;
          ptys.delete(msg.id);
          p.kill();
        }
        stopTitleWatcher(msg.id);
        sizes.delete(msg.id);
        subs.delete(msg.id);
        store.remove(msg.id);
        handleTaskSessionGone(msg.id, '会话已被删除，自动执行已停止');
        broadcastAll({ type: 'deleted', id: msg.id });
        return;
      }

      case 'session_close': {
        // 侧栏会话右键菜单「关闭会话」：结束终端进程，会话留在列表里（小点变灰）；没在跑就只补发一下 alive 状态
        const session = store.get(typeof msg.id === 'string' ? msg.id : '');
        if (!session) {
          send(ws, { type: 'error', message: '会话不存在' });
          return;
        }
        if (!closeSessionPty(session.id)) broadcastSessionInfo(session);
        return;
      }

      case 'session_fork': {
        // 侧栏会话右键菜单「Fork 会话」：带原会话的 pi 历史 fork 一个新会话，原会话不动
        const origin = store.get(typeof msg.id === 'string' ? msg.id : '');
        if (!origin) {
          send(ws, { type: 'session_forked', reqId: msg.reqId, ok: false, error: '会话不存在' });
          return;
        }
        const r = forkSession(origin);
        if (!r.ok) {
          send(ws, { type: 'session_forked', reqId: msg.reqId, ok: false, error: r.error });
          return;
        }
        const info = sessionInfo(r.session);
        broadcastAll({ type: 'created', session: info });
        send(ws, {
          type: 'session_forked',
          reqId: msg.reqId,
          ok: true,
          session: info,
          fromSessionId: origin.id,
        });
        return;
      }

      case 'launch_pi': {
        const session = store.get(msg.id);
        if (!session) {
          send(ws, { type: 'error', message: '会话不存在' });
          return;
        }
        const p = ptys.get(msg.id);
        if (!p || !p.alive) {
          send(ws, { type: 'error', message: '终端还没启动，先打开该会话' });
          return;
        }
        const wantAuto =
          msg.autoTitle === true || session.autoTitle === true || session.name === '新会话';
        const updated = store.update(msg.id, {
          launch: 'pi',
          ...(wantAuto ? { autoTitle: true } : {}),
        });
        const resumeId =
          session.piSessionId && findPiSessionFileById(session.piSessionId, homeDir)
            ? session.piSessionId
            : null;
        p.write(`${piCommandLine(piLaunchCommand, resumeId)}\r`);
        if (updated) ensureTitleWatcher(updated);
        broadcastSessionInfo(updated || session);
        return;
      }

      case 'tasks_list': {
        // 历史任务按需加载：不带 offset 回首屏一页，带 offset 取下一页（limit 最大 100）
        send(
          ws,
          tasksPayload({
            offset: clampInt(msg.offset, 0, 1e6, 0),
            limit: clampInt(msg.limit, 1, 100, TASK_PAGE_SIZE),
          })
        );
        return;
      }

      case 'tasks_meta': {
        // 只要计数 / 配置（切回需求页时不重置已加载的分页窗口）
        send(ws, tasksMetaPayload());
        return;
      }

      case 'task_fork': {
        // 已完成的任务「继续对话」：fork 一个新会话（带原会话历史），原会话 / 原任务保持已完成
        const task = taskStore.get(typeof msg.id === 'string' ? msg.id : '');
        if (!task) {
          send(ws, { type: 'task_forked', reqId: msg.reqId, ok: false, error: '任务不存在' });
          return;
        }
        if (task.status !== 'done') {
          send(ws, {
            type: 'task_forked',
            reqId: msg.reqId,
            ok: false,
            error: '只有「已完成」的任务才能 fork 新会话继续对话',
          });
          return;
        }
        // 继续对话要输入新的需求：新任务的正文 / 新会话的话题用新需求，只带原会话的历史记录
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 8000) : '';
        if (!text) {
          send(ws, { type: 'task_forked', reqId: msg.reqId, ok: false, error: '请输入新的需求' });
          return;
        }
        const r = forkTaskSession(task, { text });
        if (!r.ok) {
          send(ws, { type: 'task_forked', reqId: msg.reqId, ok: false, error: r.error });
          return;
        }
        send(ws, {
          type: 'task_forked',
          reqId: msg.reqId,
          ok: true,
          open: true,
          task: r.task,
          session: r.session,
          fromTaskId: r.fromTaskId,
          fromSessionId: r.fromSessionId,
        });
        return;
      }

      case 'task_settings_set': {
        // 动态配置：并发上限 / 暂存队列自动执行开关 / 扫描间隔（非法值回 error，不改配置）
        const patch = {};
        if (msg.maxConcurrent !== undefined) {
          const n = normalizeMaxConcurrent(msg.maxConcurrent);
          if (n === null) {
            send(ws, { type: 'error', message: `并发上限必须是 1~${MAX_MAX_CONCURRENT} 的整数` });
            return;
          }
          patch.maxConcurrent = n;
        }
        if (msg.autoRun !== undefined) patch.autoRun = msg.autoRun === true;
        if (msg.autoRunIntervalMs !== undefined) {
          const iv = normalizeAutoRunIntervalMs(msg.autoRunIntervalMs);
          if (iv === null) {
            send(ws, {
              type: 'error',
              message: `扫描间隔必须在 ${MIN_AUTO_RUN_INTERVAL_MS / 1000} 秒 ~ ${MAX_AUTO_RUN_INTERVAL_MS / 60000} 分钟之间`,
            });
            return;
          }
          patch.autoRunIntervalMs = iv;
        }
        if (!Object.keys(patch).length) {
          send(ws, tasksMetaPayload());
          return;
        }
        applyTaskSettings(patch);
        return;
      }

      case 'task_submit': {
        const items = Array.isArray(msg.items) ? msg.items.slice(0, 50) : [];
        const autoCommit = msg.autoCommit !== false;
        // queue=true = 「入队列」：只暂存到排队池，不自动执行（与并行上限无关）；否则直接派发（槽位满时先 waiting）
        const park = msg.queue === true;
        const prepared = [];
        for (const item of items) {
          const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 8000) : '';
          if (!text) continue;
          const rawCwd =
            typeof item?.cwd === 'string' && item.cwd.trim() ? item.cwd.trim().replace(/^"(.*)"$/, '$1') : workspaceRoot;
          const cwd = path.resolve(rawCwd);
          try {
            if (!fs.statSync(cwd).isDirectory()) throw new Error('not dir');
          } catch {
            send(ws, { type: 'error', message: `工作目录不存在：${cwd}` });
            send(ws, { type: 'task_submitted', reqId: msg.reqId, tasks: [], error: `工作目录不存在：${cwd}` });
            return;
          }
          prepared.push({ text, cwd });
        }
        if (!prepared.length) {
          send(ws, { type: 'error', message: '没有可提交的需求' });
          send(ws, { type: 'task_submitted', reqId: msg.reqId, tasks: [], error: '没有可提交的需求' });
          return;
        }
        const created = prepared.map(({ text, cwd }) =>
          taskStore.create({
            text,
            cwd,
            project: projectLabelForCwd(cwd),
            autoCommit,
            status: park ? 'queued' : 'waiting',
          })
        );
        send(ws, { type: 'task_submitted', reqId: msg.reqId, tasks: created });
        // 其它窗口也只看自己已加载的分页 + 计数（不再把全部历史任务重新广播一遍）
        broadcastTaskMeta();
        if (!park) schedulePump();
        return;
      }

      case 'task_run': {
        // 从暂存池选中的（ids）或全部（all:true）执行：queued → waiting，再由 pump 按并行上限启动
        const ids = Array.isArray(msg.ids) ? msg.ids.filter((x) => typeof x === 'string') : [];
        const all = msg.all === true;
        const runnable = taskStore
          .list()
          .filter((t) => t.status === 'queued' && (all || ids.includes(t.id)));
        if (!runnable.length) {
          send(ws, { type: 'error', message: all ? '暂存队列里没有可执行的需求' : '请先选中要执行的排队需求' });
          return;
        }
        for (const t of runnable) {
          const updated = taskStore.update(t.id, { status: 'waiting' });
          if (updated) broadcastTask(updated);
        }
        broadcastTaskMeta();
        schedulePump();
        return;
      }

      case 'task_confirm': {
        confirmTaskAsync(ws, msg).catch((err) => {
          send(ws, { type: 'error', message: String((err && err.message) || err) });
        });
        return;
      }

      case 'task_dismiss': {
        const task = taskStore.get(typeof msg.id === 'string' ? msg.id : '');
        if (!task) return;
        // queued（暂存池）没有运行中的会话，可以直接移除（编辑回输入框也是「移除 + 回填」）
        if (task.status === 'running' || task.status === 'waiting' || task.status === 'committing') {
          send(ws, { type: 'error', message: '任务还在执行/等待槽位/提交中，请到会话里停止或删除对应会话' });
          return;
        }
        taskStore.remove(task.id);
        broadcastAll({ type: 'task_removed', id: task.id, counts: taskStore.counts() });
        return;
      }

      case 'projects_list': {
        send(ws, { type: 'projects', projects: projectManager.list(), changes: Object.fromEntries(projectChanges), workspaceRoot });
        return;
      }

      case 'project_changes_refresh': {
        requestChangesRefresh(null).then(() => {
          send(ws, { type: 'project_changes', changes: Object.fromEntries(projectChanges) });
        });
        return;
      }

      case 'project_logs': {
        const id = typeof msg.id === 'string' ? msg.id : '';
        let set = projectSubs.get(id);
        if (!set) {
          set = new Set();
          projectSubs.set(id, set);
        }
        set.add(ws);
        ws.projectIds.add(id);
        send(ws, { type: 'project_output', id, data: projectManager.getLogs(id), reset: true });
        send(ws, { type: 'projects', projects: projectManager.list(), workspaceRoot });
        return;
      }

      case 'project_unlogs': {
        const set = projectSubs.get(msg.id);
        if (set) {
          set.delete(ws);
          if (!set.size) projectSubs.delete(msg.id);
        }
        ws.projectIds.delete(msg.id);
        return;
      }

      case 'project_start': {
        projectManager.start(msg.id).catch((err) => {
          send(ws, { type: 'error', message: String((err && err.message) || err) });
          send(ws, { type: 'projects', projects: projectManager.list(), workspaceRoot });
        });
        return;
      }

      case 'project_stop': {
        projectManager.stop(msg.id).catch(() => {});
        return;
      }

      case 'project_restart': {
        projectManager.restart(msg.id).catch((err) => {
          send(ws, { type: 'error', message: String((err && err.message) || err) });
          send(ws, { type: 'projects', projects: projectManager.list(), workspaceRoot });
        });
        return;
      }

      case 'project_set_profile': {
        try {
          projectManager.setProfile(msg.id, msg.profile);
        } catch (err) {
          send(ws, { type: 'error', message: String((err && err.message) || err) });
          send(ws, { type: 'projects', projects: projectManager.list(), workspaceRoot });
        }
        return;
      }

      case 'detach': {
        const set = subs.get(msg.id);
        if (set) {
          set.delete(ws);
          if (!set.size) subs.delete(msg.id);
        }
        ws.sessionIds.delete(msg.id);
        if (ws.sizes) ws.sizes.delete(msg.id);
        handoffSessionSize(msg.id, ws);
        return;
      }

      case 'remote_status_get': {
        send(ws, { type: 'remote_status', remote: remoteAccess.status() });
        return;
      }

      case 'remote_set': {
        // 手机远程访问设置：enabled / port / publicUrl / rotateToken（校验失败回 error 且不改配置）
        const patch = {};
        if (msg.enabled !== undefined) patch.enabled = msg.enabled === true;
        if (msg.lan !== undefined) patch.lan = msg.lan !== false;
        if (msg.port !== undefined) patch.port = msg.port;
        if (msg.publicUrl !== undefined) patch.publicUrl = msg.publicUrl;
        if (msg.password !== undefined) patch.password = msg.password;
        if (msg.rotateToken === true) patch.rotateToken = true;
        remoteAccess
          .applyPatch(patch)
          .then((out) => {
            send(ws, {
              type: 'remote_status',
              reqId: msg.reqId,
              ok: out.ok,
              error: out.error || '',
              remote: out.status,
            });
          })
          .catch((err) => {
            send(ws, {
              type: 'remote_status',
              reqId: msg.reqId,
              ok: false,
              error: String((err && err.message) || err),
              remote: remoteAccess.status(),
            });
          });
        return;
      }

      default:
        send(ws, { type: 'error', message: `未知消息类型：${msg.type}` });
    }
  }

  wss.on('connection', (ws) => {
    ws.sessionIds = new Set();
    ws.projectIds = new Set();
    /** 这个客户端对每个会话期望的终端尺寸：sessionId -> { cols, rows } */
    ws.sizes = new Map();
    // 首屏：最近一页会话 + 首屏一页任务（历史按需加载）
    const sessionsPage = store.page();
    send(ws, {
      type: 'list',
      sessions: sessionsPage.sessions.map(sessionInfo),
      offset: sessionsPage.offset,
      limit: sessionsPage.limit,
      total: sessionsPage.total,
    });
    send(ws, tasksPayload());
    send(ws, { type: 'remote_status', remote: remoteAccess ? remoteAccess.status() : null });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      try {
        handleMessage(ws, msg);
      } catch (err) {
        send(ws, { type: 'error', message: String((err && err.message) || err) });
      }
    });
    ws.on('close', () => {
      for (const id of [...ws.sessionIds]) {
        const set = subs.get(id);
        if (set) {
          set.delete(ws);
          if (!set.size) subs.delete(id);
        }
        if (ws.sizes) ws.sizes.delete(id);
        try {
          handoffSessionSize(id, ws);
        } catch {}
      }
      ws.sessionIds.clear();
      for (const id of ws.projectIds) {
        const set = projectSubs.get(id);
        if (set) {
          set.delete(ws);
          if (!set.size) projectSubs.delete(id);
        }
      }
      ws.projectIds.clear();
    });
    ws.on('error', () => {});
  });

  function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400);
      res.end('bad request');
      return;
    }
    if (rel === '/') rel = '/index.html';
    const filePath = path.resolve(distDir, '.' + rel);
    if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (rel === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:40px">' +
            '<h2>workstation</h2><p>前端还没构建，请先执行 <code>npm run build</code> 或直接 <code>npm start</code>。</p></body>'
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  }

  function safeTokenEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    try {
      return crypto.timingSafeEqual(ba, bb);
    } catch {
      return false;
    }
  }

  /** 本地 token（每次启动随机）或手机远程访问 token（持久化）都算通过鉴权（常量时间比较） */
  function isAuthorized(t) {
    if (typeof t !== 'string' || !t) return false;
    if (safeTokenEqual(t, token)) return true;
    const remoteToken = remoteAccess && remoteAccess.token();
    return !!(remoteToken && safeTokenEqual(t, remoteToken));
  }

  /** 静态资源请求带不上 ?token=（浏览器加载 /assets/* 只带 cookie）→ 通过登录页拿到的 HttpOnly cookie 鉴权 */
  function cookieToken(req) {
    const raw = String((req && req.headers && req.headers.cookie) || '');
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() !== 'ws_token') continue;
      const v = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
    return '';
  }

  /** 登录 cookie 下发：值就是当前访问令牌（HttpOnly + SameSite=Lax，令牌重置后自动失效） */
  function authCookieHeader(value) {
    return `ws_token=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
  }

  /* ---------- 鉴权失败限速（防公网令牌爆破；按来源 IP，frp 后面取 X-Forwarded-For 第一段） ---------- */
  const AUTH_FAIL_WINDOW_MS = 60 * 1000;
  const AUTH_FAIL_LIMIT = 20;
  const AUTH_BLOCK_MS = 60 * 1000;
  const authFailures = new Map();

  function requestClientKey(req) {
    const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
    return xff || (req.socket && req.socket.remoteAddress) || 'unknown';
  }

  function authBlocked(req) {
    const rec = authFailures.get(requestClientKey(req));
    if (!rec) return false;
    const now = Date.now();
    if (rec.blockedUntil && rec.blockedUntil > now) return true;
    if (now - rec.firstAt > AUTH_FAIL_WINDOW_MS) authFailures.delete(requestClientKey(req));
    return false;
  }

  function noteAuthFailure(req) {
    const key = requestClientKey(req);
    const now = Date.now();
    let rec = authFailures.get(key);
    if (!rec || now - rec.firstAt > AUTH_FAIL_WINDOW_MS) {
      rec = { firstAt: now, count: 0, blockedUntil: 0 };
    }
    rec.count += 1;
    if (rec.count >= AUTH_FAIL_LIMIT) rec.blockedUntil = now + AUTH_BLOCK_MS;
    authFailures.set(key, rec);
    if (authFailures.size > 1000) {
      for (const [k, v] of authFailures) {
        if ((v.blockedUntil || v.firstAt + AUTH_FAIL_WINDOW_MS) < now) authFailures.delete(k);
      }
    }
  }

  function noteAuthSuccess(req) {
    authFailures.delete(requestClientKey(req));
  }

  /** 同源检查：用 cookie 免 token 访问时，浏览器请求的 Origin 必须和当前 Host 一致（防跨站 WebSocket / 请求伪造） */
  function sameOriginRequest(req) {
    const origin = req.headers && req.headers.origin;
    if (!origin) return true; // curl / 原生客户端不带 Origin
    try {
      const u = new URL(origin);
      const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      return !!host && u.host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  /**
   * API / WS 鉴权：query token 有效，或者没有传 token 时用登录页下发的 HttpOnly cookie（同源才认）。
   * 成功清零失败计数，失败累计（超限后一段时间内直接 429）。
   */
  function checkAuth(req, presented) {
    if (isAuthorized(presented)) {
      noteAuthSuccess(req);
      return true;
    }
    if ((!presented || presented === '') && isAuthorized(cookieToken(req)) && sameOriginRequest(req)) {
      noteAuthSuccess(req);
      return true;
    }
    noteAuthFailure(req);
    return false;
  }

  function escapeHtmlText(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 静态页鉴权失败时的登录页：输入访问密码（或配对令牌）→ /api/login 验证 → 下发 HttpOnly cookie 进入应用 */
  function serveAuthPage(res, message = '') {
    const errStyle = message ? '' : ' style="display:none"';
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Workstation · 需要访问密码</title>
<style>
  html,body{margin:0;height:100%;background:#111214;color:#d4d5d9;font-family:'Segoe UI','Microsoft YaHei UI',system-ui,sans-serif}
  body{display:flex;align-items:center;justify-content:center;padding:24px}
  .box{width:100%;max-width:360px;background:#1b1c20;border:1px solid #292a2f;border-radius:14px;padding:24px 22px;box-shadow:0 16px 40px rgba(0,0,0,.5)}
  .logo{width:36px;height:36px;border-radius:9px;background:linear-gradient(140deg,#5a9bff,#6d5dfc);display:flex;align-items:center;justify-content:center;font-weight:700;color:#fff;margin-bottom:14px}
  h1{margin:0 0 6px;font-size:17px;color:#f2f3f5}
  p{margin:0 0 16px;font-size:12.5px;color:#8b8d94;line-height:1.6}
  input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:8px;border:1px solid #3a3c43;background:#131417;color:#f2f3f5;font-size:15px;outline:none}
  input:focus{border-color:#4a8df8;box-shadow:0 0 0 3px rgba(74,141,248,.16)}
  button{width:100%;margin-top:12px;padding:11px 12px;border-radius:8px;border:1px solid rgba(110,170,255,.45);background:linear-gradient(180deg,#4f93fb,#2f76e0);color:#fff;font-size:14px;cursor:pointer}
  button:disabled{opacity:.6}
  .auth-err{color:#ffb4ba;font-size:12px;margin:10px 0 0}
  .hint{margin:14px 0 0;font-size:11.5px;color:#64666d;line-height:1.6}
</style>
</head>
<body>
  <form id="login-form" class="box" autocomplete="on">
    <div class="logo">W</div>
    <h1>Workstation 需要访问密码</h1>
    <p>请输入电脑端「手机访问」里设置的访问密码（验证通过会自动换取访问令牌）；也可以直接粘贴配对令牌。手机 APK 首次也只需要输入密码。</p>
    <input id="password" type="password" name="password" placeholder="访问密码" autocomplete="current-password" autofocus>
    <div id="err" class="auth-err"${errStyle}>${escapeHtmlText(message)}</div>
    <button type="submit" id="submit">进入 Workstation</button>
    <p class="hint">验证成功后 30 天内免输入（HttpOnly Cookie）；令牌 / 密码重置后旧授权立即失效。</p>
  </form>
  <script>
    (function () {
      var form = document.getElementById('login-form');
      var input = document.getElementById('password');
      var err = document.getElementById('err');
      var btn = document.getElementById('submit');
      function show(msg) {
        err.textContent = msg;
        err.style.display = 'block';
      }
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var pwd = input.value.trim();
        if (!pwd) { show('请输入访问密码'); return; }
        btn.disabled = true;
        btn.textContent = '验证中…';
        fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pwd }),
        })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, body: b }; }); })
          .then(function (res) {
            if (res.ok && res.body && res.body.ok) { location.replace('/'); return; }
            show((res.body && res.body.error) || '访问密码不对');
            btn.disabled = false;
            btn.textContent = '进入 Workstation';
          })
          .catch(function () {
            show('网络错误，请稍后再试');
            btn.disabled = false;
            btn.textContent = '进入 Workstation';
          });
      });
    })();
  </script>
</body>
</html>`;
    res.writeHead(401, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  }

  function handleHttpRequest(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (authBlocked(req)) {
      json(res, 429, { error: '访问尝试次数过多，请稍后再试' });
      return;
    }
    if (url.pathname === '/api/login') {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      readJsonBody(req, 16 * 1024)
        .then((body) => {
          const raw = typeof body?.password === 'string' ? body.password : '';
          const password = raw.slice(0, 256).trim();
          if (!password) {
            json(res, 400, { ok: false, error: '请输入访问密码' });
            return;
          }
          const ok = remoteAccess.verifyPassword(password) || isAuthorized(password);
          if (!ok) {
            noteAuthFailure(req);
            json(res, 401, { ok: false, error: '访问密码不对' });
            return;
          }
          noteAuthSuccess(req);
          const accessToken = remoteAccess.token();
          res.setHeader('Set-Cookie', authCookieHeader(accessToken));
          json(res, 200, { ok: true, token: accessToken });
        })
        .catch((err) => json(res, 400, { ok: false, error: String((err && err.message) || err) }));
      return;
    }
    if (url.pathname === '/api/pi-dirs') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      json(res, 200, listPiDirs(homeDir));
      return;
    }
    if (url.pathname === '/api/project-diff') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      projectDiffAsync(url.searchParams.get('id') || '', url.searchParams.get('path') || '')
        .then(({ status, body }) => json(res, status, body))
        .catch((err) => json(res, 500, { error: String((err && err.message) || err) }));
      return;
    }
    if (url.pathname === '/api/project-tree' || url.pathname === '/api/project-file') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      const wanted = url.pathname === '/api/project-tree' ? projectTreeAsync : projectFileAsync;
      wanted(url.searchParams.get('id') || '', url.searchParams.get('path') || '')
        .then(({ status, body }) => json(res, status, body))
        .catch((err) => json(res, 500, { error: String((err && err.message) || err) }));
      return;
    }
    if (url.pathname === '/api/project-file-save') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      readJsonBody(req, FILE_TEXT_LIMIT * 4)
        .then((body) => projectFileSaveAsync(body))
        .then((out) => json(res, out.status, out.body))
        .catch((err) => json(res, 400, { error: String((err && err.message) || err) }));
      return;
    }
    if (url.pathname === '/api/project-entry-create') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      readJsonBody(req, 64 * 1024)
        .then((body) => projectEntryCreateAsync(body))
        .then((out) => json(res, out.status, out.body))
        .catch((err) => json(res, 400, { error: String((err && err.message) || err) }));
      return;
    }
    if (url.pathname === '/api/upload') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const rawName = url.searchParams.get('name') || '';
      const contentType = String(req.headers['content-type'] || '');
      readBodyBuffer(req, uploadMaxBytes)
        .then((buffer) => {
          const saved = saveUpload({ dataDir, name: rawName, contentType, buffer });
          json(res, 200, { ok: true, ...saved });
        })
        .catch((err) => {
          if (err && err.code === 'TOO_LARGE') {
            json(res, 413, { error: `文件太大（上限 ${Math.max(1, Math.round(uploadMaxBytes / 1024 / 1024))}MB）` });
          } else {
            json(res, 400, { error: String((err && err.message) || err) });
          }
        });
      return;
    }
    if (url.pathname === '/api/task-evidence') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      const taskId = url.searchParams.get('id') || '';
      const file = path.basename(String(url.searchParams.get('file') || '').replace(/\\/g, '/'));
      const task = taskId ? taskStore.get(taskId) : null;
      if (!task || !file || file === '.' || file === '..') {
        json(res, 404, { error: '证据不存在' });
        return;
      }
      const dir = taskEvidenceDir(task.id);
      const full = path.resolve(dir, file);
      if (full !== path.join(path.resolve(dir), file)) {
        json(res, 404, { error: '证据不存在' });
        return;
      }
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        json(res, 404, { error: '证据文件不存在' });
        return;
      }
      if (!st.isFile()) {
        json(res, 404, { error: '证据不是文件' });
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(full).pipe(res);
      return;
    }
    if (url.pathname === '/api/task-event') {
      if (!checkAuth(req, url.searchParams.get('token'))) {
        json(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      readJsonBody(req, 256 * 1024)
        .then((body) => handleTaskEvent(body))
        .then((out) => json(res, out.status, out.body))
        .catch((err) => json(res, 400, { error: String((err && err.message) || err) }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    // 静态资源也要授权：?token= 有效则下发 HttpOnly cookie（页面 /assets/* 之后靠 cookie）；
    // 没有 / 无效 token 时给登录页（输入令牌）而不是直接吐应用壳子
    const presented = url.searchParams.get('token');
    let authed = false;
    if (presented !== null && presented !== '') {
      if (isAuthorized(presented)) {
        authed = true;
        noteAuthSuccess(req);
        res.setHeader('Set-Cookie', authCookieHeader(presented));
      } else {
        noteAuthFailure(req);
      }
    } else if (isAuthorized(cookieToken(req))) {
      authed = true;
      noteAuthSuccess(req);
    }
    if (!authed) {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        serveAuthPage(res, presented ? '访问令牌无效，请重新输入密码或令牌。' : '');
      } else {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('unauthorized');
      }
      return;
    }
    serveStatic(req, res, url.pathname);
  }

  const server = http.createServer(handleHttpRequest);

  /** WS 升级（本地监听与远程访问监听共用；opts.remote=true 的连接在关闭 / 重置令牌时会被踢掉） */
  function handleUpgrade(req, socket, head, opts = {}) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (authBlocked(req)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!checkAuth(req, url.searchParams.get('token'))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (opts.remote) ws.isRemote = true;
      wss.emit('connection', ws, req);
    });
  }

  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, { remote: false }));

  const remoteDefaultPort =
    normalizeRemotePort(options.remotePort) ??
    normalizeRemotePort(process.env.WORKSTATION_REMOTE_PORT) ??
    DEFAULT_REMOTE_PORT;
  remoteAccess = new RemoteAccess({
    dataDir,
    defaultPort: remoteDefaultPort,
    onRequest: handleHttpRequest,
    onUpgrade: (req, socket, head, opts) => handleUpgrade(req, socket, head, opts),
    kickRemoteClients: () => {
      for (const client of wss.clients) {
        if (client.isRemote) {
          try {
            client.terminate();
          } catch {}
        }
      }
    },
    broadcast: (status) => broadcastAll({ type: 'remote_status', remote: status }),
    getLocalBase: () => (boundPort ? `http://127.0.0.1:${boundPort}` : ''),
    interfaces: options.networkInterfaces,
  });

  // 端口被占用时依次向后找（port=0 时由系统分配）
  let actualPort = requestedPort;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(requestedPort === 0 ? 0 : requestedPort + attempt, host);
      });
      actualPort = server.address().port;
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || requestedPort === 0 || attempt === 19) throw err;
    }
  }

  const url = `http://${host}:${actualPort}/?token=${token}`;
  boundPort = actualPort;
  // 上次开着手机远程访问 → 恢复监听（端口被占自动往后找，失败只记 status.error，不影响本地服务）
  try {
    await remoteAccess.start();
  } catch {}
  schedulePump();
  // 配置里自动执行是开着的 → 恢复定时扫描（启动时先不立即扫，等一个间隔）
  if (taskSettings.get().autoRun) scheduleAutoRunTimer();

  async function close() {
    closing = true;
    try {
      await remoteAccess.close();
    } catch {}
    if (pumpTimer) clearTimeout(pumpTimer);
    pumpTimer = null;
    stopAutoRunTimer();
    taskQueue.clear();
    for (const t of taskStore.list()) {
      if (t.status === 'running') {
        taskStore.update(t.id, {
          status: 'interrupted',
          reason: 'Workstation 已关闭，自动执行中断；打开会话可继续',
          endedAt: t.endedAt || new Date().toISOString(),
        });
      }
    }
    clearInterval(changesTimer);
    for (const t of changeWatchTimers.values()) clearTimeout(t);
    changeWatchTimers.clear();
    for (const w of changeWatchers) {
      try {
        w.close();
      } catch {}
    }
    changeWatchers.length = 0;
    for (const w of titleWatchers.values()) clearInterval(w.timer);
    titleWatchers.clear();
    try {
      projectManager.stopAll();
    } catch {}
    projectSubs.clear();
    for (const p of ptys.values()) {
      p.suppressExit = true;
      p.kill();
    }
    ptys.clear();
    subs.clear();
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {}
    }
    await new Promise((resolve) => {
      try {
        wss.close(() => resolve());
      } catch {
        resolve();
      }
    });
    if (taskArchiveJobs.size) {
      // 退出前给正在写盘的自动归档留点时间（最多 5s）
      let timer = null;
      await Promise.race([
        Promise.allSettled([...taskArchiveJobs.values()]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 5000);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    host,
    port: actualPort,
    token,
    url,
    store,
    tasks: taskStore,
    taskQueue,
    taskSettings,
    remoteAccess,
    scanQueuedTasks,
    close,
  };
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

async function main() {
  const args = process.argv.slice(2);
  const open = args.includes('--open');
  const portIdx = args.indexOf('--port');
  const port = Number((portIdx >= 0 ? args[portIdx + 1] : process.env.PORT) || 7788);
  // WORKSTATION_DATA_DIR：打包后的客户端会指向 %APPDATA%\Workstation\data
  const srv = await startServer({ port, dataDir: process.env.WORKSTATION_DATA_DIR || undefined });
  console.log('');
  console.log('  Workstation 已启动');
  console.log(`  打开：${srv.url}`);
  console.log(`  数据：${srv.store.file}`);
  console.log('  （仅监听 127.0.0.1；Ctrl+C 停止）');
  console.log('');
  // 机器可读行：供 Electron 客户端 / 打包后的 exe 解析服务地址
  console.log(`[workstation] url=${srv.url}`);
  if (open) openBrowser(srv.url);
  const shutdown = async () => {
    try {
      await srv.close();
    } catch {}
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
