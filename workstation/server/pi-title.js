import { spawn } from 'node:child_process';
import os from 'node:os';

const DEFAULT_TIMEOUT_MS = 30000;
const PI_FLAGS = ['--no-session', '--no-extensions', '--no-tools', '-p'];

export function buildTitlePrompt(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  return `请用不超过 12 个汉字概括下面这条用户任务的主题（概括主题，不要照抄或复述指令），只输出标题本身，不要引号、不要解释、不要结尾标点：\n${t}`;
}

/** 清洗模型输出的标题：取第一行非空、去引号/括号/结尾标点，最长 30 字。 */
export function cleanTitle(raw) {
  if (raw === null || raw === undefined) return null;
  const lines = String(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let s = lines[0] || '';
  s = s
    .replace(/^[#\s"'“”‘’《》【】\[\]()（）<>]+/, '')
    .replace(/[\s"'“”‘’《》【】\[\]()（）<>。.!！?？:：]+$/, '')
    .trim();
  if (!s) return null;
  return s.length > 30 ? s.slice(0, 30) : s;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {}
  } else {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
}

/**
 * 调一次性的 pi 生成会话主题：
 * `pi --no-session --no-extensions --no-tools -p`，prompt 从 stdin 进（避免命令行转义问题），
 * 复用本机 pi 的默认模型/凭据，且不产生新的 pi 会话文件。
 * 失败/超时返回 null。
 *
 * @param {string} text 首条用户消息
 * @param {{ timeoutMs?: number, piBin?: string, cwd?: string, env?: Record<string,string>, command?: string, args?: string[] }} [opts]
 * @returns {Promise<string|null>}
 */
export function summarizeTitle(text, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prompt = buildTitlePrompt(text);

  let command;
  let args;
  if (opts.command) {
    // 测试用：直接指定命令
    command = opts.command;
    args = opts.args || [];
  } else if (process.platform === 'win32') {
    const bin = opts.piBin || process.env.WORKSTATION_PI_BIN || 'pi';
    const quoted = /\s/.test(bin) ? `"${bin}"` : bin;
    command = process.env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', `${quoted} ${PI_FLAGS.join(' ')}`];
  } else {
    command = opts.piBin || process.env.WORKSTATION_PI_BIN || 'pi';
    args = PI_FLAGS;
  }

  return new Promise((resolve) => {
    let done = false;
    let out = '';
    let child;

    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };

    try {
      child = spawn(command, args, {
        cwd: opts.cwd || os.homedir(),
        env: { ...process.env, ...(opts.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }

    const timer = setTimeout(() => {
      killTree(child);
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    child.on('error', () => finish(null));
    child.on('close', () => finish(cleanTitle(out)));
    child.stdout.on('data', (d) => {
      if (out.length < 64 * 1024) out += d.toString('utf8');
    });
    child.stderr.on('data', () => {});

    try {
      child.stdin.write(`${prompt}\n`);
      child.stdin.end();
    } catch {}
  });
}
