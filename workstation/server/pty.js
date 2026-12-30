import { spawn } from 'node:child_process';
import path from 'node:path';
import nodePty from 'node-pty';

const MAX_BUFFER_CHARS = 256 * 1024;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;

/**
 * pi 的启动命令。
 * - 传 piSessionId 时用 `pi --session <id>` 续上原 pi 会话
 * - 传 opts.fork（原会话文件路径或 id）时用 `pi --fork <src> [--session-id <newId>]`：
 *   把原 pi 会话历史复制成一个新会话（新 id，落在当前 cwd 的会话目录）——已完成的任务
 *   要「继续对话」时用 fork，原来的已完成会话 / pi 会话文件都不动
 * - 固定 `--use-theme dark`：Workstation 的 xterm 主题是固定的深色（#1e1e1e），而 pi 的
 *   theme=system 要靠终端回复 OSC 10/11/4 颜色查询才能生成彩色主题；ConPTY 会把写回去的
 *   OSC 回复吃掉（只放行 DA1），pi 只能拿到空颜色 → 系统主题退化成无饱和度的灰白主题，
 *   `$` 工具块的块状背景就没了。固定 dark 主题不依赖颜色回复。
 * - 不要用 `--tui-mode regular`：regular 模式把整篇会话放在一个文档里，长会话时只要靠前的行一变（高亮/控件/
 *   其它异步更新）pi 就 fullRender(true)（`ESC[2J ESC[H ESC[3J` 清屏+清滚动历史+整篇重印），看起就像
 *   内容突然跳回最前面然后疯狂往下翻页、反复来来回回；fullscreen（默认）只重绘可见屏，没这个问题。
 *   滚轮逐行滚由 TerminalPane onWheel 发 pi 原生 SGR 滚轮序列（`ESC[<64;col;rowM` / `ESC[<65;…M`，见
 *   web/src/terminal-wheel.js）——ConPTY 会浇掉鼠标模式开关，但输入侧实测能原样送到 pi；**不再依赖**
 *   `~/.pi/agent/keybindings.json` 里的 F9/F10 键位（pi 默认 lineUp/lineDown 是空的，用户配置一重置滚轮就失效）。
 */
export function piCommandLine(piCommand = 'pi', piSessionId = null, extraArgs = [], opts = {}) {
  const parts = [piCommand];
  const fork = opts && opts.fork ? String(opts.fork) : '';
  if (fork) {
    parts.push('--fork', quoteCmdArg(fork));
    if (opts.sessionId) parts.push('--session-id', quoteCmdArg(opts.sessionId));
  } else if (piSessionId) {
    parts.push('--session', piSessionId);
  }
  if (Array.isArray(extraArgs)) {
    for (const arg of extraArgs) parts.push(quoteCmdArg(arg));
  }
  parts.push('--use-theme', 'dark');
  return parts.join(' ');
}

/** cmd.exe 命令行参数引号：含空白 / shell 元字符时包一层双引号（仅 win32 需要）。
 *  例：`-e` 的扩展路径、`@<prompt 文件>` 在路径含空格时不会被 cmd 拆开。 */
export function quoteCmdArg(arg) {
  const s = String(arg ?? '');
  if (!s) return '""';
  if (process.platform !== 'win32') return s;
  if (/[\s"&|<>^()%!,;=]/.test(s)) return `"${s.replace(/"/g, '')}"`;
  return s;
}

/** 默认 shell：Windows 下是 cmd.exe（UTF-8 代码页），其它平台用 $SHELL/bash。
 *  launch === 'pi' 时启动后直接跑 pi（退出 pi 回到 shell）。
 *  extraArgs 追加在 --use-theme dark 之前（自动任务用：`-a`、`-e <扩展>`、`@<prompt 文件>`）。
 *  opts 透传给 piCommandLine（fork 新会话：`{ fork, sessionId }`）。 */
export function defaultShell(launch, piCommand = 'pi', piSessionId = null, extraArgs = [], opts = undefined) {
  const piCmd = piCommandLine(piCommand, piSessionId, extraArgs, opts);
  if (process.platform === 'win32') {
    const file = process.env.ComSpec || 'cmd.exe';
    if (launch === 'pi') return { file, args: ['/k', `chcp 65001>nul & ${piCmd}`] };
    return { file, args: ['/k', 'chcp 65001>nul'] };
  }
  const file = process.env.SHELL || '/bin/bash';
  if (launch === 'pi') return { file, args: ['-c', `${piCmd}; exec bash`] };
  return { file, args: [] };
}

/**
 * 一个会话背后的真实伪终端（Windows 走 ConPTY）。
 * 保留最近 256K 字符输出，供新连接回放。
 */
export class PtySession {
  constructor({ id, cwd, cols, rows, shell, args, nodeBinDir, env }) {
    this.id = id;
    this.cwd = cwd;
    this.cols = cols || DEFAULT_COLS;
    this.rows = rows || DEFAULT_ROWS;
    this.buffer = '';
    this.notice = null;
    this.suppressExit = false;
    this.alive = false;
    this.pid = null;
    this.exitCode = null;
    this._onData = null;
    this._onExit = null;
    this._disposed = false;

    const sh = shell ? { file: shell, args: args || [] } : defaultShell();
    const ptyEnv = {
      ...process.env,
      ...(env && typeof env === 'object' ? env : {}),
      TERM: 'xterm-256color',
      // pi 默认用自己画的假光标并隐藏硬件光标，但终端的 IME 组合框/候选窗是跟着
      // 真实光标（xterm 的 textarea）定位的 —— 会让中文输入法弹到错误位置。
      // 让 pi 用硬件光标（真光标 = 输入光标），IME 就正常跟在输入位置。
      PI_HARDWARE_CURSOR: process.env.PI_HARDWARE_CURSOR || '1',
    };
    if (nodeBinDir) {
      // 会话固定使用默认 Node 版本（如 24.14.1）：不受全局 nvm use 影响
      const pathKey = Object.keys(ptyEnv).find((k) => k.toLowerCase() === 'path') || 'PATH';
      ptyEnv[pathKey] = `${nodeBinDir}${path.delimiter}${ptyEnv[pathKey] || ''}`;
    }
    this.pty = nodePty.spawn(sh.file, sh.args, {
      name: 'xterm-256color',
      cols: this.cols,
      rows: this.rows,
      cwd: this.cwd,
      env: ptyEnv,
      ...(process.platform === 'win32' ? { useConpty: true } : {}),
    });
    this.pid = this.pty.pid;
    this.alive = true;

    // node-pty 的 ConPTY 输出 socket 在 pty 被快速 kill（会话刚建就删 / 服务退出 / 并行派发后立刻关闭）时
    // 仍可能有数据在途，socket 会 emit 'error' (ERR_STREAM_PUSH_AFTER_EOF)；node-pty 没给 _outSocket/
    // _inSocket 挂 error 监听，未处理的 'error' 会变成 uncaughtException 打崩服务进程。这里兜住
    // （_agent 只在 Windows ConPTY 存在；事件已被消费，不需要保留引用）。
    try {
      const agent = this.pty && this.pty._agent;
      if (agent && agent._outSocket) agent._outSocket.on('error', () => {});
      if (agent && agent._inSocket) agent._inSocket.on('error', () => {});
    } catch {}

    this.pty.onData((data) => {
      this._append(data);
      this._onData?.(data);
    });
    this.pty.onExit(({ exitCode }) => {
      this.alive = false;
      this.exitCode = exitCode;
      try {
        this._onExit?.(exitCode);
      } catch {}
      // 进程自然退出后也要释放 node-pty 的内部资源，否则 worker/socket 会让事件循环悬着
      this._dispose();
    });
  }

  onData(fn) {
    this._onData = fn;
  }

  onExit(fn) {
    this._onExit = fn;
  }

  _append(data) {
    this.buffer += data;
    if (this.buffer.length > MAX_BUFFER_CHARS) {
      this.buffer = this.buffer.slice(this.buffer.length - MAX_BUFFER_CHARS);
    }
  }

  write(data) {
    if (this.alive && this.pty) this.pty.write(data);
  }

  resize(cols, rows) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1) return;
    this.cols = cols;
    this.rows = rows;
    if (!this.alive || !this.pty) return;
    try {
      this.pty.resize(cols, rows);
    } catch {}
  }

  /** 释放 node-pty 的 socket / worker 线程（可重复调用）。 */
  _dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const p = this.pty;
    if (!p) return;
    try {
      // node-pty 在 Windows 的 kill() 会 fork 一个 AttachConsole 助手进程来枚举控制台进程，
      // 在无控制台 / 重定向环境会报错并白等 5s。这里把它换成空实现，只保留原生 kill + worker 释放。
      if (p._agent) p._agent._getConsoleProcessList = () => Promise.resolve([]);
    } catch {}
    try {
      // node-pty 的 WindowsTerminal.kill() 在首帧数据到达前（_isReady=false）会把 kill 排进 _deferreds，
      // 永远不执行 → 会话刚起就被关闭（立即删除 / 服务退出 / 测试）时会泄漏 conhost + worker，
      // 进程退不掉。标记 ready 让 kill() 立刻执行 _close() + _agent.kill()。
      if (p._isReady === false) p._isReady = true;
    } catch {}
    try {
      p.kill();
    } catch {}
  }

  kill() {
    if (this._disposed) return;
    const pid = this.pid;
    this.alive = false;
    if (process.platform === 'win32' && pid) {
      // taskkill /T 结束整棵进程树（cmd 及其子进程），随后 _dispose 释放 handle
      try {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        }).unref();
      } catch {}
    }
    this._dispose();
  }
}
