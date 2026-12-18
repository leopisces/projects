import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function nowIso() {
  return new Date().toISOString();
}

/** 侧栏会话列表每页返回的条数（历史会话按需加载，不让系统一上来就拉全部历史） */
export const SESSION_PAGE_SIZE = 30;

/** 会话列表的规范顺序：创建时间倒序（侧栏按天分组时最新在前；分页按这个顺序切） */
export function sortSessions(sessions) {
  return sessions.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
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

  /**
   * 按需分页：按创建时间倒序切一页 + 返回总条数。
   * 侧栏先只渲染最近这一页，点「加载更早的会话」再按 offset 取下一页。
   */
  page({ offset = 0, limit = SESSION_PAGE_SIZE } = {}) {
    const sorted = sortSessions(this.data.sessions);
    const off = Math.min(sorted.length, Math.max(0, Math.round(Number(offset) || 0)));
    const lim = Math.min(200, Math.max(1, Math.round(Number(limit) || SESSION_PAGE_SIZE)));
    return {
      sessions: sorted.slice(off, off + lim).map((s) => ({ ...s })),
      offset: off,
      limit: lim,
      total: sorted.length,
    };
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
