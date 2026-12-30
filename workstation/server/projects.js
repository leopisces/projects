import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';

const EMPTY_CONFIG = { defaultNodeVersion: null, exclude: [], overrides: {}, extra: [] };
const ROOT_SKIP = new Set(['Sessions', 'docs', 'backup', 'temps', 'node_modules', '.git']);
const DEPTH_SKIP = new Set(['node_modules', 'bin', 'obj', '.git', '.vs', 'dist', 'release', 'data']);
const MAX_LOG_CHARS = 256 * 1024;

/** 解析 `git status --porcelain=v1 -uall` 输出 → [{ path, code, label }] */
export function parseGitStatus(output) {
  const files = [];
  for (const raw of String(output || '').split('\n')) {
    if (!raw.trim()) continue;
    const code = raw.slice(0, 2);
    let p = raw.slice(3);
    const arrow = p.indexOf(' -> ');
    if (arrow >= 0) p = p.slice(arrow + 4);
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
    const x = code[0];
    const y = code[1];
    let label = 'modified';
    if (x === '?' && y === '?') label = 'untracked';
    else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) label = 'conflict';
    else if (x === 'R' || y === 'R') label = 'renamed';
    else if (x === 'A' || y === 'A') label = 'added';
    else if (x === 'D' || y === 'D') label = 'deleted';
    files.push({ path: p, code: code.trim() || '??', label });
  }
  return files;
}

/** 跑一次只读 git 命令，成功（exit 0）返回 { ok:true, out }，失败/超时返回 { ok:false, out:'' } */
function runGitOnce(dir, args, timeoutMs = 8000) {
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
      child = spawn('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve({ ok: false, out: '' });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, out: '' });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      if (out.length < 512 * 1024) out += d.toString('utf8');
    });
    child.on('error', () => finish({ ok: false, out: '' }));
    child.on('close', (code) => finish({ ok: code === 0, out }));
  });
}

/**
 * 剔除「假改动」：`git status` 因为 stat 缓存失配 / 换行符（core.autocrlf）把文件标成 M，
 * 但相对 HEAD 其实没有任何差异（`git diff HEAD` 为空）—— UI 上就是「显示有改动、点开却没有 diff」。
 * 用一次 `git diff --numstat -z HEAD` 收集真正有差异的路径，只保留这些 modified 条目；
 * 未跟踪 / 新增 / 删除 / 重命名 / 冲突等条目不动。
 * 判断不了（仓库还没提交 → HEAD 不存在 / git 失败 / 超时）→ 原样返回，宁可多显示也不漏显示。
 */
async function dropPhantomModified(dir, files, timeoutMs = 8000) {
  const prefix = await gitPrefixAsync(dir, Math.min(timeoutMs, 4000));
  // 两种输出（status 带 pathspec 时是仓库根相对，numstat 也是仓库根相对）→ 统一换算成相对 dir
  const rel = (p) => {
    const s = String(p || '').replace(/\\/g, '/');
    return prefix && s.startsWith(prefix) ? s.slice(prefix.length) : s;
  };
  const r = await runGitOnce(dir, ['diff', '--numstat', '--no-renames', '-z', 'HEAD', '--', '.'], timeoutMs);
  if (!r.ok) return files;
  const real = new Set();
  for (const part of r.out.split('\0')) {
    const seg = part.replace(/^\n+/, '');
    if (!seg) continue;
    const tab = seg.lastIndexOf('\t');
    if (tab < 0) continue;
    real.add(rel(seg.slice(tab + 1)));
  }
  return files.filter((f) => f.label !== 'modified' || real.has(rel(f.path)));
}

/**
 * 只读查一个项目目录的 git 改动（异步 spawn，不阻塞事件循环）。
 * 带 `-- .` 限制在本目录（避免 projects/workstation 这种嵌套在父仓库里的项目把整个父仓库改动都算进来）。
 * modified 条目会再核对一次 `git diff HEAD`，剔除「状态是 M 但实际没差异」的假改动（见 dropPhantomModified）。
 * 非 git 仓库 / git 不可用 → { isRepo: false, files: [] }。
 */
export function gitStatusAsync(dir, timeoutMs = 8000) {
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
      child = spawn(
        'git',
        ['-C', dir, '-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall', '--', '.'],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
      );
    } catch {
      resolve({ isRepo: false, files: [] });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ isRepo: false, files: [] });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      if (out.length < 512 * 1024) out += d.toString('utf8');
    });
    child.on('error', () => finish({ isRepo: false, files: [] }));
    child.on('close', async (code) => {
      if (code !== 0) return finish({ isRepo: false, files: [] });
      const files = parseGitStatus(out);
      if (!files.some((f) => f.label === 'modified')) return finish({ isRepo: true, files });
      clearTimeout(timer);
      finish({ isRepo: true, files: await dropPhantomModified(dir, files, timeoutMs) });
    });
  });
}

export function gitDiffAsync(dir, relPath, timeoutMs = 8000) {
  const run = (args) =>
    new Promise((resolve) => {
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
        child = spawn('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], {
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        });
      } catch {
        resolve({ ok: false, text: '' });
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        finish({ ok: false, text: '' });
      }, timeoutMs);
      timer.unref?.();
      child.stdout.on('data', (d) => {
        if (out.length < 1024 * 1024) out += d.toString('utf8');
      });
      child.on('error', () => finish({ ok: false, text: '' }));
      child.on('close', (code) => {
        finish({ ok: code === 0, text: out });
      });
    });
  // 相对 HEAD 的 diff（已暂存 + 未暂存都包含）；仓库还没有任何提交时 HEAD 不存在，退回工作区 diff
  return run(['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', relPath]).then((r) => {
    if (r.ok) return r;
    return run(['diff', '--no-color', '--no-ext-diff', '--', relPath]);
  });
}

/**
 * 当前目录在 git 仓库里的前缀（`rev-parse --show-prefix`），如 `workstation/`；
 * 仓库根就是该目录时为空串。用于把 `git status --porcelain` 的仓库相路径（如 `workstation/a.js`）
 * 换算成相对项目目录的路径（`a.js`）——嵌套在父仓库里的项目必需。
 */
export function gitPrefixAsync(dir, timeoutMs = 4000) {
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
      child = spawn('git', ['-C', dir, 'rev-parse', '--show-prefix'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve('');
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish('');
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    child.on('error', () => finish(''));
    child.on('close', (code) => finish(code === 0 ? out.trim().replace(/\\/g, '/') : ''));
  });
}

export function loadProjectsConfig(file) {
  if (!file) return { ...EMPTY_CONFIG };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      defaultNodeVersion: typeof j.defaultNodeVersion === 'string' && j.defaultNodeVersion ? j.defaultNodeVersion : null,
      exclude: Array.isArray(j.exclude) ? j.exclude : [],
      overrides: j.overrides && typeof j.overrides === 'object' ? j.overrides : {},
      extra: Array.isArray(j.extra) ? j.extra : [],
    };
  } catch {
    return { ...EMPTY_CONFIG };
  }
}

/** nvm 安装根目录：参数 > WORKSTATION_NVM_HOME > NVM_HOME > PATH 里 nvm.exe 所在目录 */
function nvmHomeDir(explicit) {
  if (explicit) return explicit;
  if (process.env.WORKSTATION_NVM_HOME) return process.env.WORKSTATION_NVM_HOME;
  if (process.env.NVM_HOME) return process.env.NVM_HOME;
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const parts = String(process.env[pathKey] || '').split(path.delimiter);
  for (const dir of parts) {
    if (!dir) continue;
    try {
      if (fs.existsSync(path.join(dir, 'nvm.exe'))) return dir;
    } catch {}
  }
  return null;
}

/** 把某个目录前置到 env 的 PATH（大小写不敏感） */
export function withNodeBin(env, binDir) {
  if (!binDir) return env;
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  return { ...env, [pathKey]: `${binDir}${path.delimiter}${env[pathKey] || ''}` };
}

function commandExists(token, env) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [token], {
      env,
      stdio: 'ignore',
      windowsHide: true,
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * 回环地址探测：IPv4 127.0.0.1 与 IPv6 ::1 都要试。
 * 只探 127.0.0.1 会漏掉只监听 IPv6 回环的服务：Node ≥17 的 `localhost` 在 Windows 上解析成 ::1，
 * Vite 6（blog / ompcb 这类 `server: { port }` 没写 host 的项目）默认就只监听 [::1]:port
 * —— 项目明明已经跑起来了，端口探测却一直连不上（黄点「启动中…」）。
 */
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];

function connectOnce(host, port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {}
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

/** 端口是否有服务在监听（回环 IPv4 / IPv6 任意一个能连上就算在用） */
export async function isPortListening(port, timeoutMs = 350) {
  const results = await Promise.all(LOOPBACK_HOSTS.map((host) => connectOnce(host, port, timeoutMs)));
  return results.some(Boolean);
}

function isPortInUse(port) {
  return isPortListening(port, 350);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 找到某个 Node 版本的 bin 目录（兼容 installs\\v<ver> 与 nvm-windows 的 v<ver> 两种布局），找不到返回 null */
export function resolveNodeBinDir(version, nvmHome) {
  const home = nvmHomeDir(nvmHome);
  if (!home) return null;
  const clean = String(version).replace(/^v/i, '');
  const candidates = [
    path.join(home, 'installs', `v${clean}`),
    path.join(home, 'installs', clean),
    path.join(home, `v${clean}`),
    path.join(home, clean),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'node.exe')) || fs.existsSync(path.join(dir, 'node'))) return dir;
    } catch {}
  }
  return null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function portFromCommand(cmd) {
  const m = /(?:--port[\s=]+|:)(\d{2,5})\b/.exec(cmd || '');
  return m ? Number(m[1]) : null;
}

function portFromViteConfig(dir) {
  for (const name of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts', 'vite.config.cjs']) {
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) continue;
    let s;
    try {
      s = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const m = /port\s*:\s*(\d{2,5})/.exec(s);
    if (m) return Number(m[1]);
  }
  return null;
}

function detectNodeProject(dir) {
  if (!fs.existsSync(path.join(dir, 'package.json'))) return null;
  const pkg = readJson(path.join(dir, 'package.json')) || {};
  const scripts = pkg.scripts || {};
  const pm = fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : fs.existsSync(path.join(dir, 'yarn.lock'))
      ? 'yarn'
      : 'npm';

  let scriptName = null;
  let command = null;
  if (scripts.dev) {
    scriptName = 'dev';
    command = pm === 'npm' ? 'npm run dev' : `${pm} run dev`;
  } else if (scripts.start) {
    scriptName = 'start';
    command = pm === 'npm' ? 'npm start' : `${pm} start`;
  }

  let port = null;
  if (scriptName) {
    const body = scripts[scriptName] || '';
    port = portFromCommand(body) ?? portFromViteConfig(dir);
    if (!port && /\bnuxt\b/.test(body)) port = 3000;
  }

  const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
  const isFrontend = deps.some((n) =>
    /^(vue|react|react-dom|preact|svelte|solid-js|@angular\/core|next|nuxt|vite|webpack|webpack-dev-server|parcel)$/.test(n)
  );
  const kind = isFrontend ? 'frontend' : scriptName ? 'backend' : 'other';
  return { marker: 'package.json', kind, command, port };
}

function listCsproj(dir, depth = 3) {
  const out = [];
  const walk = (d, lvl) => {
    let ents;
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isDirectory()) {
        if (lvl < depth && !DEPTH_SKIP.has(e.name) && !e.name.startsWith('.')) walk(path.join(d, e.name), lvl + 1);
      } else if (e.isFile() && e.name.endsWith('.csproj')) {
        out.push(path.join(d, e.name));
      }
    }
  };
  walk(dir, 1);
  return out;
}

function dotnetPort(dir) {
  const dev = readJson(path.join(dir, 'appsettings.Development.json'));
  const base = readJson(path.join(dir, 'appsettings.json'));

  // 1) appsettings 里的顶层 Port（真正生效的端口，如 fortoo-web-api 4567 / fortoo-mall-webapi 4999）
  for (const j of [dev, base]) {
    const direct = j && (j.Port ?? j.port);
    if (direct !== undefined && /^\d{2,5}$/.test(String(direct))) return Number(direct);
  }
  // 2) launchSettings.json 的 applicationUrl
  const ls = readJson(path.join(dir, 'Properties', 'launchSettings.json'));
  if (ls && ls.profiles) {
    for (const prof of Object.values(ls.profiles)) {
      const url = prof && prof.applicationUrl;
      if (typeof url === 'string') {
        const m = /:(\d{2,5})\b/.exec(url);
        if (m) return Number(m[1]);
      }
    }
  }
  // 3) Kestrel Endpoints 的 Url（如 fortoo-gc-webapi 5000）
  for (const j of [dev, base]) {
    const endpoints = j && j.Kestrel && j.Kestrel.Endpoints;
    if (endpoints && typeof endpoints === 'object') {
      for (const ep of Object.values(endpoints)) {
        const url = ep && (ep.Url || ep.url);
        if (typeof url === 'string') {
          const m = /:(\d{2,5})\b/.exec(url);
          if (m) return Number(m[1]);
        }
      }
    }
  }
  return null;
}

function detectDotnetProject(dir) {
  const csprojs = listCsproj(dir);
  let hasSln = false;
  try {
    hasSln = fs.readdirSync(dir).some((n) => n.endsWith('.sln'));
  } catch {}
  if (!csprojs.length) {
    return hasSln ? { marker: '.sln', kind: 'backend', command: null, port: null } : null;
  }

  const infos = csprojs.map((file) => {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {}
    const relNorm = path.relative(dir, file).replace(/\\/g, '/').toLowerCase();
    const ignored = /(^|\/)(migration|migrations|tools?|samples?|demos?|tests?|benchmarks?|scripts?)(\/|$)/.test(relNorm);
    const sdkStyle = /Sdk\s*=/.test(content);
    const web = /Microsoft\.NET\.Sdk\.Web/.test(content) || /<OutputType>\s*Exe\s*<\/OutputType>/.test(content);
    const legacy =
      !sdkStyle ||
      /<TargetFrameworkVersion>\s*v4\./i.test(content) ||
      /<TargetFramework[^>]*>\s*net(?:4\d|3\d|20|35)\b/i.test(content);
    return { file, web, legacy, ignored };
  });

  const candidates = infos.filter((i) => !i.legacy && !i.ignored);
  const pick =
    candidates.find((i) => /\.Api\.csproj$/i.test(i.file)) ||
    candidates.find((i) => i.web) ||
    candidates[0];
  if (!pick) return { marker: '.sln', kind: 'backend', command: null, port: null };

  const rel = path.relative(dir, pick.file);
  const cmdPath = /\s/.test(rel) ? `"${rel}"` : rel;
  return {
    marker: 'csproj',
    kind: 'backend',
    command: `dotnet run --project ${cmdPath}`,
    port: dotnetPort(path.dirname(pick.file)),
  };
}

function detectMiscProject(dir) {
  if (fs.existsSync(path.join(dir, 'go.mod'))) return { marker: 'go', kind: 'backend', command: null, port: null };
  for (const f of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
    if (fs.existsSync(path.join(dir, f))) return { marker: 'docker', kind: 'other', command: null, port: null };
  }
  for (const f of ['dev.py', 'app.py', 'main.py', 'pyproject.toml', 'requirements.txt']) {
    if (fs.existsSync(path.join(dir, f))) return { marker: 'python', kind: 'backend', command: null, port: null };
  }
  return null;
}

/** 找项目里的启动/停止脚本（scripts/start-all.bat、scripts/start-ee.bat 等）；返回 { command, stopCommand } 或 null */
function detectStartScript(dir) {
  const fixed = [
    ['scripts', 'start-all.bat'],
    ['scripts', 'start-all.cmd'],
    ['scripts', 'start.bat'],
    ['scripts', 'start.cmd'],
    ['start-all.bat'],
    ['start-all.cmd'],
    ['start.bat'],
    ['start.cmd'],
  ];
  let startParts = null;
  for (const parts of fixed) {
    if (fs.existsSync(path.join(dir, ...parts))) {
      startParts = parts;
      break;
    }
  }
  if (!startParts) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(dir, 'scripts'));
    } catch {}
    const hit = names.filter((n) => /^start.*\.(bat|cmd)$/i.test(n)).sort()[0];
    if (hit) startParts = ['scripts', hit];
  }
  if (!startParts) return null;

  const startDir = startParts.length > 1 ? startParts[0] : '.';
  const startName = startParts[startParts.length - 1];
  const stopName = startName.replace(/^start/i, 'stop');
  const stopDirFull = startDir === '.' ? dir : path.join(dir, startDir);
  let stopCommand = null;
  if (stopName !== startName && fs.existsSync(path.join(stopDirFull, stopName))) {
    stopCommand = startDir === '.' ? stopName : `${startDir}\\${stopName}`;
  }
  const command = startParts.length > 1 ? `${startDir}\\${startName}` : startName;
  return { command, stopCommand };
}

/** 多命令运行计划（不走 bat 脚本，直接逐条用 cmd 执行；once / whenMissing 为构建/安装步骤，其余为常驻服务） */
function normalizeCommands(list) {
  return (Array.isArray(list) ? list : [])
    .map((s, i) => {
      if (typeof s === 'string') {
        return { name: `step${i + 1}`, command: s, cwd: null, env: null, port: null, once: false, whenMissing: null };
      }
      if (!s || typeof s !== 'object') return null;
      return {
        name: typeof s.name === 'string' && s.name ? s.name : `step${i + 1}`,
        command: String(s.command || ''),
        cwd: typeof s.cwd === 'string' && s.cwd ? s.cwd : null,
        env: s.env && typeof s.env === 'object' ? s.env : null,
        port: s.port ?? null,
        once: !!s.once,
        whenMissing: typeof s.whenMissing === 'string' && s.whenMissing ? s.whenMissing : null,
      };
    })
    .filter((s) => s && s.command);
}

function planOf(desc) {
  return Array.isArray(desc.commands) && desc.commands.length ? desc.commands : [];
}

/**
 * 归一化项目「配置文件档位」（overrides.<id>.profiles）：
 * 支持数组写法 [{ key, label, command, port, env, ... }] 或对象映射 { dev: {...}, prod: {...} }。
 */
function normalizeProfiles(raw) {
  const entries = Array.isArray(raw)
    ? raw.map((p) => [undefined, p])
    : raw && typeof raw === 'object'
      ? Object.entries(raw)
      : [];
  const out = [];
  const seen = new Set();
  entries.forEach(([mapKey, s], i) => {
    if (!s || typeof s !== 'object') return;
    const key = String(
      (typeof s.key === 'string' && s.key.trim()) ||
        (mapKey != null ? String(mapKey).trim() : '') ||
        `profile${i + 1}`
    );
    if (!key || seen.has(key)) return;
    seen.add(key);
    const prof = {
      key,
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : key,
      shortLabel: typeof s.shortLabel === 'string' && s.shortLabel.trim() ? s.shortLabel.trim() : '',
      description: typeof s.description === 'string' ? s.description : '',
      tone: typeof s.tone === 'string' ? s.tone : '',
      default: !!s.default,
    };
    if ('commands' in s) {
      const cmds = normalizeCommands(s.commands);
      if (cmds.length) prof.commands = cmds;
    }
    if ('command' in s) prof.command = s.command == null || s.command === '' ? null : String(s.command);
    if ('port' in s) {
      const n = Number(s.port);
      prof.port = s.port != null && s.port !== '' && Number.isFinite(n) && n > 0 ? n : null;
    }
    if (s.env && typeof s.env === 'object') prof.env = s.env;
    if (typeof s.nodeVersion === 'string' && s.nodeVersion) prof.nodeVersion = s.nodeVersion;
    if ('stopCommand' in s) prof.stopCommand = s.stopCommand || null;
    out.push(prof);
  });
  return out;
}

function attachProfiles(item, src) {
  if (!src || !('profiles' in src)) return;
  const profiles = normalizeProfiles(src.profiles);
  if (!profiles.length) return;
  item.profiles = profiles;
  const wanted = typeof src.defaultProfile === 'string' ? src.defaultProfile : '';
  item.defaultProfile = profiles.some((p) => p.key === wanted)
    ? wanted
    : profiles.find((p) => p.default)?.key || profiles[0].key;
}

/** 把某个配置文件档位的字段叠加到项目描述上（不修改原对象） */
function applyProfile(desc, key) {
  const profiles = Array.isArray(desc.profiles) ? desc.profiles : [];
  if (!profiles.length) return { ...desc, profile: null };
  const prof =
    profiles.find((p) => p.key === key) ||
    profiles.find((p) => p.key === desc.defaultProfile) ||
    profiles[0];
  const out = { ...desc, profile: prof.key };
  if (Object.prototype.hasOwnProperty.call(prof, 'commands')) {
    if (prof.commands && prof.commands.length) {
      out.commands = prof.commands;
      out.command = prof.commands.map((s) => s.name).join(' + ');
    } else {
      delete out.commands;
      delete out.command;
    }
  } else if (Object.prototype.hasOwnProperty.call(prof, 'command')) {
    out.command = prof.command;
    delete out.commands;
  }
  if (Object.prototype.hasOwnProperty.call(prof, 'port')) out.port = prof.port;
  if (prof.env) out.env = { ...(desc.env || {}), ...prof.env };
  if (prof.nodeVersion) out.nodeVersion = prof.nodeVersion;
  if (Object.prototype.hasOwnProperty.call(prof, 'stopCommand')) out.stopCommand = prof.stopCommand;
  return out;
}

function detectProject(dir) {
  const det = detectNodeProject(dir) || detectDotnetProject(dir) || detectMiscProject(dir);
  if (det) {
    if (!det.command) {
      const script = detectStartScript(dir);
      if (script) {
        return {
          ...det,
          command: script.command,
          ...(script.stopCommand ? { stopCommand: script.stopCommand } : {}),
          marker: `${det.marker}+script`,
        };
      }
    }
    return det;
  }
  const script = detectStartScript(dir);
  if (script) {
    return {
      marker: 'script',
      kind: 'other',
      command: script.command,
      port: null,
      ...(script.stopCommand ? { stopCommand: script.stopCommand } : {}),
    };
  }
  return null;
}

/**
 * 扫描 roots 下的一级目录，自动识别项目与启动方式；config 可做极少量的覆盖/补充：
 *   { exclude: ["目录名"], overrides: { "相对路径": { command, port, env, name, kind } }, extra: [{ dir, command, port, ... }] }
 */
export function discoverProjects(options = {}) {
  const baseDir = path.resolve(options.baseDir || '.');
  const roots = (options.roots || [baseDir, path.join(baseDir, 'projects')]).map((p) => path.resolve(p));
  const config = options.config || EMPTY_CONFIG;
  const exclude = new Set((config.exclude || []).map(String));
  const overrides = config.overrides || {};
  const selfDir = options.selfDir ? path.resolve(options.selfDir).toLowerCase() : null;
  const map = new Map();

  const relOf = (dir) => path.relative(baseDir, dir).replace(/\\/g, '/');
  const isExcluded = (rel, dir) => exclude.has(rel) || exclude.has(path.basename(dir));

  for (const root of roots) {
    let ents;
    try {
      ents = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.') || ROOT_SKIP.has(e.name)) continue;
      const dir = path.join(root, e.name);
      if (selfDir && path.resolve(dir).toLowerCase() === selfDir) continue;
      const rel = relOf(dir);
      if (isExcluded(rel, dir) || map.has(rel)) continue;
      const det = detectProject(dir);
      if (!det) continue;
      map.set(rel, {
        id: rel,
        name: e.name,
        rel,
        dir: path.resolve(dir),
        kind: det.kind,
        command: det.command,
        port: det.port,
        ...(det.stopCommand ? { stopCommand: det.stopCommand } : {}),
        marker: det.marker,
        source: 'auto',
      });
    }
  }

  for (const [key, ov] of Object.entries(overrides)) {
    if (!ov || typeof ov !== 'object') continue;
    const rel = String(key).replace(/\\/g, '/').replace(/^\.?\//, '');
    const dir = path.resolve(baseDir, rel);
    if (!fs.existsSync(dir)) continue;
    if (isExcluded(rel, dir)) continue;
    let item = map.get(rel);
    if (!item) {
      item = {
        id: rel,
        name: path.basename(rel),
        rel,
        dir,
        kind: ov.kind || 'other',
        command: null,
        port: null,
        marker: 'override',
        source: 'override',
      };
      map.set(rel, item);
    }
    if (typeof ov.name === 'string' && ov.name) item.name = ov.name;
    if (typeof ov.kind === 'string' && ov.kind) item.kind = ov.kind;
    if ('command' in ov) item.command = ov.command || null;
    if ('port' in ov) item.port = ov.port ?? null;
    if (typeof ov.nodeVersion === 'string' && ov.nodeVersion) item.nodeVersion = ov.nodeVersion;
    if ('stopCommand' in ov) item.stopCommand = ov.stopCommand || null;
    if (Array.isArray(ov.commands) && ov.commands.length) {
      item.commands = normalizeCommands(ov.commands);
      if (item.commands.length) item.command = item.commands.map((s) => s.name).join(' + ');
    }
    if (ov.env && typeof ov.env === 'object') item.env = ov.env;
    attachProfiles(item, ov);
    item.source = 'override';
  }

  for (const ex of config.extra || []) {
    if (!ex || !ex.dir) continue;
    const rel = String(ex.dir).replace(/\\/g, '/').replace(/^\.?\//, '');
    const dir = path.resolve(baseDir, rel);
    if (!fs.existsSync(dir)) continue;
    if (isExcluded(rel, dir)) continue;
    map.set(rel, {
      id: rel,
      name: ex.name || path.basename(rel),
      rel,
      dir,
      kind: ex.kind || 'other',
      command: ex.command || null,
      port: ex.port ?? null,
      marker: 'extra',
      source: 'extra',
      ...(typeof ex.nodeVersion === 'string' && ex.nodeVersion ? { nodeVersion: ex.nodeVersion } : {}),
      ...(typeof ex.stopCommand === 'string' && ex.stopCommand ? { stopCommand: ex.stopCommand } : {}),
      ...(Array.isArray(ex.commands) && ex.commands.length ? { commands: normalizeCommands(ex.commands) } : {}),
      ...(ex.env && typeof ex.env === 'object' ? { env: ex.env } : {}),
    });
    const added = map.get(rel);
    if (added && ex.profiles) attachProfiles(added, ex);
  }

  return [...map.values()].sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * 项目进程管理器：start / stop(进程树) / restart / 日志缓冲 / 端口探测。
 * 事件：onEvent(cb) → cb({ type: 'state' }) 或 cb({ type: 'output', id, data, reset? })
 */
export function createProjectManager(options = {}) {
  const baseDir = path.resolve(options.baseDir || '.');
  const configFile = options.configFile;
  const config = options.config ?? loadProjectsConfig(configFile);
  const defaultNodeVersion = options.defaultNodeVersion ?? config.defaultNodeVersion ?? null;
  const profileFile = options.profileFile ? path.resolve(options.profileFile) : null;
  /** 项目 id -> 选中的配置文件 key（持久化在 dataDir/project-profiles.json） */
  const profileSelections = new Map();

  function loadProfileSelections() {
    if (!profileFile) return;
    try {
      const j = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
      if (!j || typeof j !== 'object' || Array.isArray(j)) return;
      for (const [id, key] of Object.entries(j)) {
        if (typeof key === 'string' && key) profileSelections.set(id, key);
      }
    } catch {}
  }

  function saveProfileSelections() {
    if (!profileFile) return;
    try {
      fs.mkdirSync(path.dirname(profileFile), { recursive: true });
      const obj = {};
      for (const [id, key] of [...profileSelections.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        obj[id] = key;
      }
      fs.writeFileSync(profileFile, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    } catch {}
  }

  loadProfileSelections();

  function resolveDescriptor(desc) {
    if (!desc.profiles || !desc.profiles.length) return { ...desc, profile: null };
    const keys = desc.profiles.map((p) => p.key);
    const saved = profileSelections.get(desc.id);
    const key = saved && keys.includes(saved) ? saved : desc.defaultProfile || keys[0];
    return applyProfile(desc, key);
  }

  let baseDescriptors = discoverProjects({
    baseDir,
    roots: options.roots,
    config,
    selfDir: options.selfDir,
  });
  let descriptors = baseDescriptors.map(resolveDescriptor);
  let byId = new Map(descriptors.map((d) => [d.id, d]));
  const runtimes = new Map();
  const listeners = new Set();

  function emit(ev) {
    for (const cb of listeners) {
      try {
        cb(ev);
      } catch {}
    }
  }

  function runtime(id) {
    let r = runtimes.get(id);
    if (!r) {
      r = {
        state: 'stopped',
        pid: null,
        port: null,
        portReady: true,
        configuredPort: false,
        exitCode: null,
        child: null,
        buffer: '',
        startedAt: null,
        stopping: false,
        detached: false,
        stopCommand: null,
        cwd: null,
        planSteps: null,
        launchingDone: false,
        probe: null,
        deadline: null,
      };
      runtimes.set(id, r);
    }
    return r;
  }

  function info(desc) {
    const r = runtimes.get(desc.id);
    const profiles = (desc.profiles || []).map((p) => ({
      key: p.key,
      label: p.label,
      shortLabel: p.shortLabel || p.label,
      description: p.description,
      tone: p.tone,
      port: p.port ?? null,
      default: p.key === desc.defaultProfile,
    }));
    return {
      ...desc,
      profiles,
      profile: desc.profile ?? null,
      defaultProfile: desc.defaultProfile ?? null,
      state: r ? r.state : 'stopped',
      pid: r ? r.pid : null,
      port: r && r.port != null ? r.port : desc.port,
      portReady: r ? r.portReady : true,
      exitCode: r ? r.exitCode : null,
      startedAt: r ? r.startedAt : null,
    };
  }

  function list() {
    return descriptors.map(info);
  }

  function hasLiveChild(r) {
    if (r.child) return true;
    return !!(r.planSteps && r.planSteps.some((s) => s.child));
  }

  function spawnInDir(command, cwd, env) {
    if (process.platform === 'win32') {
      // windowsVerbatimArguments + 外层引号：cmd /s /c 会剥掉外层引号、内部命令原样执行（不怕命令里带引号）
      return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    }
    return spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  function clearProbe(r) {
    if (r.probe) {
      clearInterval(r.probe);
      r.probe = null;
    }
    if (r.deadline) {
      clearTimeout(r.deadline);
      r.deadline = null;
    }
  }

  function probePort(r, port) {
    clearProbe(r);
    let probing = false;
    const tryOnce = () => {
      if (probing) return;
      if (!hasLiveChild(r)) return clearProbe(r);
      probing = true;
      isPortListening(port, 400).then((ok) => {
        probing = false;
        if (!ok) return;
        clearProbe(r);
        if (r.port !== port) r.port = port;
        if (!r.portReady) {
          r.portReady = true;
          emit({ type: 'state' });
        }
      });
    };
    tryOnce();
    r.probe = setInterval(tryOnce, 500);
    r.probe.unref?.();
    r.deadline = setTimeout(() => clearProbe(r), 120000);
    r.deadline.unref?.();
  }

  function appendLog(id, r, chunk) {
    r.buffer += chunk;
    if (r.buffer.length > MAX_LOG_CHARS) r.buffer = r.buffer.slice(r.buffer.length - MAX_LOG_CHARS);
    emit({ type: 'output', id, data: chunk });
  }

  function sniffPort(id, r, text) {
    // 显式配置了端口（projects.config.json 的 overrides.<id>.port）就以配置为准，不从输出嗅探：
    // 多命令计划里其它服务（如 conversation :8094）先打印了 host:port，会把项目端口和
    // 「打开地址」覆盖成后端端口，掩盖真正的 UI 端口（如 5174）。
    if (r.configuredPort) return;
    if (r.port != null && r.portReady) return;
    const patterns = [
      /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\*|\+):(\d{2,5})\b/,
      /Now listening on:.*:(\d{2,5})\b/,
    ];
    // 启动脚本常打印「后端 :8090(运维)」这类无主机名的端口
    if (r.scriptDetached) patterns.push(/(?:^|\s):(\d{4,5})\b/);
    let m = null;
    for (const re of patterns) {
      m = re.exec(text);
      if (m) break;
    }
    if (m) {
      r.port = Number(m[1]);
      r.portReady = true;
      clearProbe(r);
      emit({ type: 'state' });
    }
  }

  /**
   * 启动前环境预检：Node 版本存在、命令可执行、端口空闲。
   * 失败抛 Error（消息即用户可见原因）；成功返回 { nodeBinDir, env, checks }。
   */
  async function preflight(desc, id) {
    const checks = [];
    const nodeVersion = desc.nodeVersion || defaultNodeVersion || null;
    let nodeBinDir = null;
    if (nodeVersion) {
      nodeBinDir = resolveNodeBinDir(nodeVersion, options.nvmHome);
      if (!nodeBinDir) {
        throw new Error(`环境检查失败：找不到 Node ${nodeVersion}（请先 nvm install ${nodeVersion}）`);
      }
      checks.push(`Node ${nodeVersion} → ${nodeBinDir}`);
    }
    const env = withNodeBin({ ...process.env, ...(desc.env || {}) }, nodeBinDir);

    // 命令存在性：单命令或计划步骤逐条查（只查不带 shell 元字符的普通命令，避免误伤 `set X=1 && npm run dev`）
    const steps = planOf(desc);
    const toCheck = steps.length
      ? steps
      : desc.command
        ? [{ command: desc.command, cwd: null, name: null }]
        : [];
    if (!toCheck.length) {
      throw new Error('该项目未识别启动命令：可在 projects.config.json 的 overrides 里配置 command / commands / port');
    }
    const builtin = /^(cd|set|echo|call|start|cmd|powershell|pwsh|export)$/i;
    for (const s of toCheck) {
      const baseCwd = s.cwd ? path.resolve(desc.dir, s.cwd) : desc.dir;
      if (s.cwd && !fs.existsSync(baseCwd)) {
        throw new Error(`环境检查失败：目录不存在 ${s.cwd}`);
      }
      const raw = String(s.command || '').trim();
      const token = (raw.split(/\s+/)[0] || '').replace(/^["']|["']$/g, '');
      if (!token || /[&|<>;%^]/.test(raw) || builtin.test(token)) continue;
      if (token.includes('/') || token.includes('\\')) {
        const scriptPath = path.resolve(baseCwd, token);
        if (!fs.existsSync(scriptPath)) throw new Error(`环境检查失败：找不到命令 ${token}`);
      } else if (!commandExists(token, env)) {
        throw new Error(`环境检查失败：找不到命令 ${token}`);
      }
      checks.push(`命令 ${token} ✓${s.name ? ` (${s.name})` : ''}`);
    }

    if (desc.port) {
      let busy = await isPortInUse(desc.port);
      if (busy) {
        // 刚停掉的进程端口可能还没释放，重试一小会儿
        for (let i = 0; i < 10 && busy; i++) {
          await sleep(150);
          busy = await isPortInUse(desc.port);
        }
      }
      if (busy) throw new Error(`环境检查失败：端口 ${desc.port} 已被占用`);
      checks.push(`端口 ${desc.port} 空闲`);
    }
    return { nodeBinDir, env, checks };
  }

  function killPlanChildren(r) {
    if (!r.planSteps) return;
    for (const s of r.planSteps) {
      if (!s.child) continue;
      const pid = s.child.pid;
      try {
        if (process.platform === 'win32' && pid) {
          // 只走 taskkill /T（整棵树）；不要额外 child.kill()，否则先杀掉 cmd 父进程会让 taskkill 找不到子进程
          spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        } else {
          s.child.kill('SIGKILL');
        }
      } catch {}
    }
  }

  /** 多命令运行计划：按顺序 spawn（once / whenMissing 阻塞等退出；其余常驻），不走 bat 脚本 */
  async function startPlan(id, desc, r, pre) {
    const steps = desc.commands.map((s, i) => ({
      ...s,
      index: i,
      name: s.name || `step${i + 1}`,
      live: !(s.once || s.whenMissing),
      child: null,
      pid: null,
      exitCode: null,
      _resolveExit: null,
    }));
    r.planSteps = steps;
    r.launchingDone = false;

    const lastExitCode = () => {
      let code = 0;
      for (const s of steps) if (s.exitCode != null) code = s.exitCode;
      return code;
    };
    const finishIfAllExited = (code) => {
      if (r.stopping || !r.launchingDone || r.planSteps !== steps) return;
      if (steps.some((s) => s.child)) return;
      r.state = 'exited';
      r.exitCode = code ?? lastExitCode();
      clearProbe(r);
      emit({ type: 'state' });
    };

    for (const step of steps) {
      if (r.stopping) return;
      const cwd = step.cwd ? path.resolve(desc.dir, step.cwd) : desc.dir;
      if (step.whenMissing && fs.existsSync(path.resolve(cwd, step.whenMissing))) {
        continue; // 依赖已存在，跳过安装步骤
      }
      const env = { ...withNodeBin(pre.env, null), FORCE_COLOR: '1', ...(step.env || {}) };
      const tag = `\x1b[35m[${step.name}]\x1b[0m `;
      let child;
      try {
        child = spawnInDir(step.command, cwd, env);
      } catch (err) {
        appendLog(id, r, `\x1b[31m[${step.name}] 启动失败：${err.message}\x1b[0m\r\n`);
        r.launchingDone = true;
        r.state = 'exited';
        r.exitCode = -1;
        killPlanChildren(r);
        emit({ type: 'state' });
        return;
      }
      step.child = child;
      step.pid = child.pid ?? null;

      const onChunk = (d) => {
        const text = d.toString('utf8');
        appendLog(id, r, text.replace(/(^|\n)(?!$)/g, `$1${tag}`));
        sniffPort(id, r, text);
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.once('error', (err) => {
        appendLog(id, r, `\x1b[31m[${step.name}] 启动失败：${err.message}\x1b[0m\r\n`);
      });
      child.once('exit', (code) => {
        if (step.child !== child) return;
        step.child = null;
        step.pid = null;
        step.exitCode = code;
        if (step.live && !r.stopping) {
          appendLog(id, r, `\r\n\x1b[33m[${step.name}] 进程退出（code ${code ?? '?'}）\x1b[0m\r\n`);
        }
        const resolveExit = step._resolveExit;
        step._resolveExit = null;
        resolveExit?.(code);
        finishIfAllExited(code);
      });

      if (step.live) continue;

      // 构建 / 安装步骤：等它退出才继续
      const code = await new Promise((resolve) => {
        if (!step.child) resolve(step.exitCode);
        else step._resolveExit = resolve;
      });
      if (r.stopping) return;
      if (code !== 0) {
        appendLog(id, r, `\x1b[31m[${step.name}] 失败退出（code ${code}），中止启动\x1b[0m\r\n`);
        r.launchingDone = true;
        r.state = 'exited';
        r.exitCode = code;
        killPlanChildren(r);
        clearProbe(r);
        emit({ type: 'state' });
        return;
      }
      appendLog(id, r, `\x1b[32m[${step.name}] 完成\x1b[0m\r\n`);
    }

    r.launchingDone = true;
    if (steps.some((s) => s.child)) emit({ type: 'state' });
    else finishIfAllExited(undefined);
  }

  async function start(id) {
    const desc = byId.get(id);
    if (!desc) throw new Error(`项目不存在：${id}`);
    if (!desc.command && !planOf(desc).length) {
      throw new Error('该项目未识别启动命令：可在 projects.config.json 的 overrides 里配置 command / commands / port');
    }
    const r = runtime(id);
    if (r.child || (r.planSteps && r.planSteps.some((s) => s.child)) || (r.state === 'running' && r.detached)) {
      throw new Error('项目已在运行');
    }

    // 启动环境检查（失败则仅写日志 + 抛出，不拉起进程）
    r.buffer = '';
    emit({ type: 'output', id, data: '', reset: true });
    let pre;
    try {
      pre = await preflight(desc, id);
    } catch (err) {
      appendLog(id, r, `\x1b[31m[preflight] ${(err && err.message) || err}\x1b[0m\r\n`);
      r.state = 'stopped';
      emit({ type: 'state' });
      throw err;
    }

    r.state = 'running';
    r.exitCode = null;
    r.stopping = false;
    r.detached = false;
    r.stopCommand = desc.stopCommand || null;
    r.cwd = desc.dir;
    r.scriptDetached = /\.(bat|cmd)$/i.test(String(desc.command || '').trim().replace(/^["']|["']$/g, ''));
    r.port = desc.port ?? null;
    r.portReady = !r.port;
    r.configuredPort = desc.port != null;
    r.startedAt = Date.now();
    appendLog(id, r, `${pre.checks.map((c) => `\x1b[36m[preflight]\x1b[0m ${c}`).join('\r\n')}\r\n`);

    if (planOf(desc).length) {
      await startPlan(id, desc, r, pre);
      if (r.port && !r.portReady) probePort(r, r.port);
      return info(desc);
    }

    const env = { ...withNodeBin(pre.env, null), FORCE_COLOR: '1' };
    let child;
    try {
      if (process.platform === 'win32') {
        // windowsVerbatimArguments + 外层引号：cmd /s /c 会剥掉外层引号、内部命令原样执行（不怕命令里带引号）
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${desc.command}"`], {
          cwd: desc.dir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
      } else {
        child = spawn(desc.command, {
          cwd: desc.dir,
          env,
          shell: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (err) {
      r.state = 'exited';
      r.exitCode = -1;
      emit({ type: 'state' });
      throw err;
    }

    r.child = child;
    r.pid = child.pid ?? null;

    const onChunk = (d) => {
      const s = d.toString('utf8');
      appendLog(id, r, s);
      sniffPort(id, r, s);
    };
    child.stdout?.on('data', onChunk);
    child.stderr?.on('data', onChunk);
    child.on('error', (err) => {
      appendLog(id, r, `\r\n[启动失败] ${err.message}\r\n`);
    });
    child.on('exit', (code) => {
      if (r.child !== child) return;
      r.child = null;
      r.pid = null;
      clearProbe(r);
      if (r.stopping) {
        r.state = 'stopped';
        r.exitCode = null;
      } else if (r.scriptDetached && code === 0) {
        // 启动脚本用 start 拉起独立窗口/进程后自己退出 → 仍算运行中，停止时跑 stop 脚本
        r.state = 'running';
        r.detached = true;
      } else {
        r.state = 'exited';
        r.exitCode = code;
      }
      r.stopping = false;
      emit({ type: 'state' });
    });

    if (r.port && !r.portReady) probePort(r, r.port);
    emit({ type: 'state' });
    return info(desc);
  }

  /** 跑项目自带的停止脚本（如 SIS 的 scripts\stop-all.bat，静默模式 /q） */
  function runStopScript(r) {
    if (!r.stopCommand || !r.cwd) return;
    const abs = path.resolve(r.cwd, r.stopCommand);
    try {
      if (process.platform === 'win32') {
        spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${abs}" /q"`], {
          cwd: r.cwd,
          stdio: 'ignore',
          windowsHide: true,
          timeout: 20000,
          windowsVerbatimArguments: true,
        });
      } else {
        spawnSync('/bin/sh', [abs], { cwd: r.cwd, stdio: 'ignore', timeout: 20000 });
      }
    } catch {}
  }

  function stop(id) {
    const r = runtimes.get(id);
    if (!r) return Promise.resolve();
    // 多命令计划：逐个 taskkill 进程树
    if (r.planSteps) {
      r.stopping = true;
      clearProbe(r);
      const steps = r.planSteps;
      killPlanChildren(r);
      return new Promise((resolve) => {
        const started = Date.now();
        const tick = () => {
          if (steps.some((s) => s.child) && Date.now() - started < 3500) {
            setTimeout(tick, 80);
            return;
          }
          for (const s of steps) {
            s.child = null;
            s.pid = null;
            const resolveExit = s._resolveExit;
            s._resolveExit = null;
            resolveExit?.(null);
          }
          if (r.planSteps === steps) r.planSteps = null;
          r.state = 'stopped';
          r.exitCode = null;
          r.detached = false;
          r.stopping = false;
          r.launchingDone = false;
          emit({ type: 'state' });
          resolve();
        };
        setTimeout(tick, 100);
      });
    }
    // 启动脚本拉起的独立窗口/进程：子进程已退出但仍在运行 → 跑 stop 脚本并置为停止
    if (!r.child) {
      if (r.state === 'running') {
        runStopScript(r);
        r.state = 'stopped';
        r.detached = false;
        emit({ type: 'state' });
      } else if (r.state !== 'stopped') {
        r.state = 'stopped';
        emit({ type: 'state' });
      }
      return Promise.resolve();
    }
    const child = r.child;
    const pid = child.pid;
    r.stopping = true;
    clearProbe(r);
    if (r.stopCommand && r.cwd) runStopScript(r);

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      child.once('exit', finish);
      const timer = setTimeout(() => {
        if (r.child === child) {
          r.child = null;
          r.pid = null;
        }
        if (r.state !== 'stopped') {
          r.state = 'stopped';
          r.exitCode = null;
          r.stopping = false;
          emit({ type: 'state' });
        }
        finish();
      }, 4000);
      timer.unref?.();
      try {
        if (process.platform === 'win32' && pid) {
          spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        } else {
          child.kill('SIGTERM');
        }
      } catch {}
    });
  }

  async function restart(id) {
    await stop(id);
    return start(id);
  }

  function getLogs(id) {
    return runtimes.get(id)?.buffer ?? '';
  }

  function stopAll() {
    for (const r of runtimes.values()) {
      clearProbe(r);
      if (r.planSteps) {
        r.stopping = true;
        for (const s of r.planSteps) {
          if (!s.child) continue;
          const pid = s.child.pid;
          try {
            if (process.platform === 'win32' && pid) {
              spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            } else {
              s.child.kill('SIGKILL');
            }
          } catch {}
          s.child = null;
          s.pid = null;
        }
        r.planSteps = null;
        r.state = 'stopped';
        continue;
      }
      if (!r.child) {
        // 启动脚本拉起的独立窗口/进程（detached running）也要收尾
        if (r.state === 'running' && r.detached) runStopScript(r);
        continue;
      }
      const pid = r.child.pid;
      r.stopping = true;
      try {
        if (process.platform === 'win32' && pid) {
          spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } else {
          r.child.kill('SIGKILL');
        }
      } catch {}
      r.child = null;
      r.pid = null;
      r.state = 'stopped';
    }
  }

  /** 换工作区根目录：重新发现项目（不在新根里的运行中项目先停掉） */
  function reloadRoots(next = {}) {
    const nextBase = path.resolve(next.baseDir ?? baseDir ?? '.');
    const nextRoots = next.roots ?? [nextBase, path.join(nextBase, 'projects')];
    baseDescriptors = discoverProjects({
      baseDir: nextBase,
      roots: nextRoots,
      config,
      selfDir: options.selfDir,
    });
    const nextDescriptors = baseDescriptors.map(resolveDescriptor);
    const nextIds = new Set(nextDescriptors.map((d) => d.id));
    for (const [id, r] of runtimes) {
      if (nextIds.has(id)) continue;
      if (hasLiveChild(r) || r.state === 'running') {
        try {
          stop(id);
        } catch {}
      }
    }
    descriptors = nextDescriptors;
    byId = new Map(nextDescriptors.map((d) => [d.id, d]));
    return descriptors;
  }

  /** 切换项目选用的配置文件档位（只改选择并持久化；运行中禁止切换） */
  function setProfile(id, key) {
    const base = baseDescriptors.find((d) => d.id === id);
    if (!base) throw new Error(`项目不存在：${id}`);
    const profiles = Array.isArray(base.profiles) ? base.profiles : [];
    if (!profiles.length) throw new Error('该项目没有可切换的配置文件');
    const next = String(key ?? '').trim();
    if (!profiles.some((p) => p.key === next)) throw new Error(`未知配置文件：${next}`);
    const r = runtimes.get(id);
    if (r && (hasLiveChild(r) || r.state === 'running')) {
      throw new Error('项目运行中，请先停止再切换配置文件');
    }
    if (r && !hasLiveChild(r)) {
      // 清掉上次运行遗留的端口，让 list() 显示新档位的端口
      r.port = null;
      r.portReady = true;
    }
    profileSelections.set(id, next);
    saveProfileSelections();
    descriptors = baseDescriptors.map(resolveDescriptor);
    byId = new Map(descriptors.map((d) => [d.id, d]));
    emit({ type: 'state' });
    return info(byId.get(id));
  }

  return {
    list,
    start,
    stop,
    restart,
    setProfile,
    getLogs,
    stopAll,
    reloadRoots,
    defaultNodeVersion,
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    get descriptors() {
      return descriptors;
    },
  };
}
