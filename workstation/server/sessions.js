import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function nowIso() {
  return new Date().toISOString();
}

function fallbackName(cwd) {
  return path.basename(cwd) || cwd;
}

/**
 * 会话定义持久化（data/sessions.json）。
 * 只存「会话是什么」（名称 / 目录 / 时间），不存进程；进程由 pty 层按需拉起。
 */
export class SessionStore {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, sessions: [] };
    this._load();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      const sessions = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      this.data = {
        version: 1,
        sessions: sessions
          .filter((s) => s && typeof s.id === 'string' && typeof s.cwd === 'string')
          .map((s) => ({
            id: s.id,
            name: typeof s.name === 'string' && s.name ? s.name : fallbackName(s.cwd),
            cwd: s.cwd,
            createdAt: s.createdAt || nowIso(),
            lastActiveAt: s.lastActiveAt || s.createdAt || nowIso(),
            ...(s.launch === 'pi' ? { launch: 'pi' } : {}),
            ...(s.autoTitle ? { autoTitle: true } : {}),
            ...(typeof s.piSessionId === 'string' && s.piSessionId ? { piSessionId: s.piSessionId } : {}),
          })),
      };
    } catch {
      // 损坏的 sessions.json 改名留存，不阻塞启动
      try {
        fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {}
      this.data = { version: 1, sessions: [] };
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.data.sessions.map((s) => ({ ...s }));
  }

  get(id) {
    const s = this.data.sessions.find((x) => x.id === id);
    return s ? { ...s } : null;
  }

  create({ name, cwd, launch, autoTitle }) {
    const at = nowIso();
    const session = {
      id: crypto.randomUUID(),
      name: (typeof name === 'string' && name.trim()) || fallbackName(cwd),
      cwd,
      createdAt: at,
      lastActiveAt: at,
      ...(launch === 'pi' ? { launch: 'pi' } : {}),
      ...(autoTitle ? { autoTitle: true } : {}),
    };
    this.data.sessions.push(session);
    this._save();
    return { ...session };
  }

  /** 只允许改白名单字段：name / launch / autoTitle */
  update(id, patch = {}) {
    const s = this.data.sessions.find((x) => x.id === id);
    if (!s) return null;
    if (patch.name !== undefined) {
      const clean = String(patch.name ?? '').trim();
      if (clean) s.name = clean.slice(0, 80);
    }
    if (patch.launch !== undefined) {
      if (patch.launch === 'pi') s.launch = 'pi';
      else delete s.launch;
    }
    if (patch.autoTitle !== undefined) {
      if (patch.autoTitle) s.autoTitle = true;
      else delete s.autoTitle;
    }
    if (patch.piSessionId !== undefined) {
      if (typeof patch.piSessionId === 'string' && patch.piSessionId) s.piSessionId = patch.piSessionId.slice(0, 80);
      else delete s.piSessionId;
    }
    this._save();
    return { ...s };
  }

  rename(id, name) {
    const s = this.data.sessions.find((x) => x.id === id);
    if (!s) return null;
    const clean = String(name ?? '').trim();
    if (!clean) return null;
    s.name = clean.slice(0, 80);
    this._save();
    return { ...s };
  }

  touch(id) {
    const s = this.data.sessions.find((x) => x.id === id);
    if (!s) return null;
    s.lastActiveAt = nowIso();
    this._save();
    return { ...s };
  }

  remove(id) {
    const idx = this.data.sessions.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    this.data.sessions.splice(idx, 1);
    this._save();
    return true;
  }
}
