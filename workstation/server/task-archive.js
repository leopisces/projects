import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findPiSessionFileById, findSessionFile, sessionsDirForCwd } from './pi-sessions.js';

/** 默认的 session-archive 归档脚本位置：~/.pi/agent/skills/session-archive/scripts/session_archive.py */
export function defaultTaskArchiveScript(homeDir = os.homedir()) {
  return path.join(homeDir, '.pi', 'agent', 'skills', 'session-archive', 'scripts', 'session_archive.py');
}

/**
 * 定位任务会话对应的 pi 会话 jsonl：
 * 优先按会话记下的 piSessionId；还没记下（watcher 没跑到）时按 cwd + 创建时间兜底找。
 */
export function resolveTaskPiSessionFile({ session, task, homeDir = os.homedir() }) {
  if (session && session.piSessionId) {
    const byId = findPiSessionFileById(session.piSessionId, homeDir);
    if (byId) return byId;
  }
  const cwd = (session && session.cwd) || (task && task.cwd) || '';
  if (!cwd) return null;
  const startedMs = Date.parse(
    (session && session.createdAt) || (task && task.startedAt) || (task && task.createdAt) || ''
  );
  if (!Number.isFinite(startedMs)) return null;
  const dir = sessionsDirForCwd(cwd, homeDir);
  return findSessionFile(dir, startedMs);
}

function runArchiveScript({ python, scriptPath, args, timeoutMs = 30000 }) {
  return new Promise((resolve) => {
    let child;
    let out = '';
    let err = '';
    let done = false;
    let timer = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    try {
      child = spawn(python, [scriptPath, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e) });
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ code: -1, stdout: out, stderr: `归档脚本超时（${timeoutMs}ms）` });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.length > 2_000_000) out = out.slice(0, 2_000_000);
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 40000) err = err.slice(0, 40000);
    });
    child.on('error', (e) => finish({ code: -1, stdout: out, stderr: `${err} ${(e && e.message) || e}`.trim() }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: out, stderr: err }));
  });
}

/** 从归档脚本的 --json 输出里取第一个会话条目 */
function parseArchiveJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    const parsed = JSON.parse(text.slice(start));
    return Array.isArray(parsed.sessions) ? parsed.sessions[0] || null : null;
  } catch {
    return null;
  }
}

export function buildTaskSummaryMd({ task = {}, session = null, archive = {}, evidenceDir = '', title = '' }) {
  const lines = [];
  const head = title || String(task.text || '').trim().split('\n')[0] || task.id || '自动任务';
  lines.push(`# 会话总结：${head}`, '');
  const when = [archive.date, archive.time].filter(Boolean).join(' ');
  if (when) lines.push(`- 日期：${when}`);
  lines.push(`- 工作目录：${(session && session.cwd) || task.cwd || ''}`);
  if (archive.id || (session && session.piSessionId)) lines.push(`- 会话 ID：${archive.id || session.piSessionId}`);
  if (task.id) lines.push(`- 任务编号：${task.id}`);
  lines.push(`- 任务状态：${task.status === 'done' ? '已完成（已提交推送 / 验收通过）' : String(task.status || '')}`);
  lines.push('', '## 背景与目标', '', String(task.text || '').trim() || '（无）', '');
  lines.push('## 做了什么', '', String(task.summary || '').trim() || '（任务上报时未填写摘要）', '');
  if (task.git && task.git.isRepo) {
    lines.push('## 提交与仓库', '');
    if (task.git.sha) lines.push(`- 最近提交：${task.git.sha}${task.git.subject ? ` ${task.git.subject}` : ''}`);
    if (Array.isArray(task.git.repos) && task.git.repos.length) {
      for (const r of task.git.repos) lines.push(`- 仓库 ${r.name}：${r.files} 个改动文件`);
    }
    lines.push('');
  }
  const files = Array.isArray(task.evidence) ? task.evidence : [];
  if (files.length) {
    lines.push('## 验收证据', '');
    for (const f of files) lines.push(`- ${f}${evidenceDir ? `：${path.join(evidenceDir, String(f))}` : ''}`);
    lines.push('');
  }
  lines.push('## 备注', '');
  lines.push('- 本文件由 Workstation 在任务完成（提交推送 / 验收通过并上报 done）后自动生成；详细过程见同目录 transcript.md / original.jsonl。');
  return `${lines.join('\n')}\n`;
}

/**
 * 自动归档任务的 pi 会话（调用 session-archive 技能脚本 + 补写 summary.md）。
 * 永不抛错：返回 { ok, dir?, title?, summaryWritten?, error? }。
 */
export async function archiveTaskSession({
  task,
  session = null,
  homeDir = os.homedir(),
  title = '',
  evidenceDir = '',
  python = 'python',
  scriptPath = '',
  dest = '',
  timeoutMs = 30000,
}) {
  if (!task || typeof task !== 'object') return { ok: false, error: '缺少任务信息' };
  const script = scriptPath || defaultTaskArchiveScript(homeDir);
  try {
    if (!fs.statSync(script).isFile()) return { ok: false, error: `归档脚本不是文件：${script}` };
  } catch {
    return { ok: false, error: `找不到 session-archive 归档脚本：${script}` };
  }
  const sessionFile = resolveTaskPiSessionFile({ session, task, homeDir });
  if (!sessionFile) return { ok: false, error: '未找到任务的 pi 会话文件（会话可能还没落盘或已被清理）' };

  const args = ['archive', '--session', sessionFile, '--json'];
  if (title) args.push('--title', String(title));
  if (dest) args.push('--dest', String(dest));
  const r = await runArchiveScript({ python, scriptPath: script, args, timeoutMs });
  if (r.code !== 0) {
    const detail = String(r.stderr || r.stdout || '').trim().slice(0, 400) || `exit ${r.code}`;
    return { ok: false, error: `归档脚本执行失败（code ${r.code}）：${detail}` };
  }
  const entry = parseArchiveJson(r.stdout);
  if (!entry) return { ok: false, error: '归档脚本未返回会话条目' };
  if (entry.error) return { ok: false, error: `归档失败：${String(entry.error).slice(0, 400)}` };
  const dir = entry.path ? String(entry.path) : '';
  if (!dir) return { ok: false, error: '归档脚本未返回会话目录' };
  let summaryWritten = false;
  try {
    const summaryPath = path.join(dir, 'summary.md');
    if (!fs.existsSync(summaryPath)) {
      fs.writeFileSync(
        summaryPath,
        buildTaskSummaryMd({ task, session, archive: entry, evidenceDir, title: entry.title || title }),
        'utf8'
      );
      summaryWritten = true;
    }
  } catch {}
  return { ok: true, dir, title: entry.title || title || '', summaryWritten };
}
