import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 从 pi 会话文件名 `<timestamp>_<uuid>.jsonl` 取 uuid */
export function parsePiSessionIdFromFile(file) {
  const base = path.basename(String(file || ''));
  const m = /_([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$/.exec(base);
  return m ? m[1] : null;
}

/** 在 ~/.pi/agent/sessions/* 里按 uuid 找 pi 会话文件，找不到返回 null */
export function findPiSessionFileById(id, homeDir = os.homedir()) {
  if (!id) return null;
  const needle = String(id).toLowerCase();
  const root = piSessionsRoot(homeDir);
  let dirs;
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of dirs) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(root, ent.name);
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl') || f.endsWith('.acp.json')) continue;
      if (f.toLowerCase().includes(needle)) return path.join(dir, f);
    }
  }
  return null;
}

/** pi 会话根目录：~/.pi/agent/sessions */
export function piSessionsRoot(homeDir = os.homedir()) {
  return path.join(homeDir, '.pi', 'agent', 'sessions');
}

/**
 * pi 的会话目录命名规则（与 pi 源码一致）：
 * `--${cwd 去掉开头分隔符、把 [\/:] 换成 -}--`
 * 例：D:\Codes → --D--Codes--，D:\ → --D----
 */
export function encodeCwdDirName(cwd) {
  const resolved = path.resolve(cwd);
  return `--${resolved.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
}

function listJsonl(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith('.jsonl') && !n.endsWith('.acp.json'));
}

function readFirstLine(file, maxBytes = 4096) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const idx = text.indexOf('\n');
    return idx >= 0 ? text.slice(0, idx) : text;
  } finally {
    fs.closeSync(fd);
  }
}

function readSessionCwd(file) {
  try {
    const j = JSON.parse(readFirstLine(file));
    return typeof j.cwd === 'string' ? j.cwd : null;
  } catch {
    return null;
  }
}

/**
 * cwd 对应的 pi 会话目录。
 * 优先按命名规则；目录不存在时扫描各子目录，用 jsonl 首行的 cwd 匹配兜底；
 * 都找不到时返回按规则算出的路径（pi 首次在该目录开会话时会创建它）。
 */
export function sessionsDirForCwd(cwd, homeDir = os.homedir()) {
  const root = piSessionsRoot(homeDir);
  const resolved = path.resolve(cwd);
  const direct = path.join(root, encodeCwdDirName(resolved));
  if (fs.existsSync(direct)) return direct;

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return direct;
  }
  const lower = resolved.toLowerCase();
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const full = path.join(root, ent.name);
    for (const f of listJsonl(full)) {
      const c = readSessionCwd(path.join(full, f));
      if (c && path.resolve(c).toLowerCase() === lower) return full;
      break; // 每个目录看一个文件即可
    }
  }
  return direct;
}

/** 从 `<ISO>_<uuid>.jsonl` 文件名取毫秒时间戳 */
function fileTimestampMs(name) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_/.exec(name);
  if (!m) return null;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`);
  return Number.isNaN(t) ? null : t;
}

/**
 * 在 pi 会话目录里找 startedAtMs 之后新建的会话文件（最早的那个）。
 * 找不到返回 null。
 */
export function findSessionFile(dir, startedAtMs) {
  let best = null;
  for (const f of listJsonl(dir)) {
    const full = path.join(dir, f);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    const created = fileTimestampMs(f) ?? st.birthtimeMs ?? st.mtimeMs;
    if (created < startedAtMs - 2000) continue;
    if (best === null || created < best.created) best = { full, created };
  }
  return best ? best.full : null;
}

function extractText(content) {
  if (typeof content === 'string') return content.trim() || null;
  if (Array.isArray(content)) {
    const parts = content
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text);
    const joined = parts.join('\n').trim();
    return joined || null;
  }
  return null;
}

/** 读 pi 会话文件里的第一条用户消息文本（跳过 system/custom 等）。最多读前 1MB。 */
export function readFirstUserText(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(1024 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    for (const raw of lines) {
      const l = raw.trim();
      if (!l || !l.includes('"user"')) continue;
      let j;
      try {
        j = JSON.parse(l);
      } catch {
        continue;
      }
      if (j.type !== 'message' || !j.message || j.message.role !== 'user') continue;
      const text = extractText(j.message.content);
      if (text) return text;
    }
  } catch {} finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
  return null;
}

/** 读 pi 会话里用户自己命名的会话名（`/name` → session_info 条目，取最后一条）。 */
export function readSessionName(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let name = null;
  for (const l of text.split('\n')) {
    if (!l.includes('"session_info"')) continue;
    try {
      const j = JSON.parse(l);
      if (j.type === 'session_info' && typeof j.name === 'string' && j.name.trim()) {
        name = j.name.trim();
      }
    } catch {}
  }
  return name;
}
