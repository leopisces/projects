'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

/** 服务启动后打印的机器可读行，例：[workstation] url=http://127.0.0.1:7788/?token=abc */
const URL_LINE = /^\[workstation\] url=(http:\/\/\S+)\s*$/;

/**
 * 启动本地工作站服务并等待它打印出带 token 的 URL。
 * - dev 模式（未打包）：用系统 node 跑 <projectRoot>/server/index.js
 * - packaged 模式（打包后的 exe）：用 exe 自身（ELECTRON_RUN_AS_NODE=1）跑 resources/server/index.js
 *
 * @param {{
 *   mode?: 'dev'|'packaged',
 *   projectRoot?: string,
 *   resourcesPath?: string,
 *   execPath?: string,
 *   nodePath?: string,
 *   port?: number,
 *   timeoutMs?: number,
 *   env?: Record<string, string>,
 * }} opts
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, url: string, line: string }>}
 */
function spawnServer(opts = {}) {
  const mode = opts.mode || 'dev';
  const timeoutMs = opts.timeoutMs ?? 30000;
  const port = opts.port ?? 0;

  let command;
  let args;
  let cwd;
  let env;
  const dataEnv = opts.dataDir ? { WORKSTATION_DATA_DIR: opts.dataDir } : {};
  if (mode === 'packaged') {
    const resources = opts.resourcesPath;
    command = opts.execPath || process.execPath;
    args = [path.join(resources, 'server', 'index.js'), '--port', String(port)];
    cwd = resources;
    env = { ...process.env, ...dataEnv, ...opts.env, ELECTRON_RUN_AS_NODE: '1' };
  } else {
    const root = opts.projectRoot;
    command = opts.nodePath || process.env.WORKSTATION_NODE || 'node';
    args = [path.join(root, 'server', 'index.js'), '--port', String(port)];
    cwd = root;
    env = { ...process.env, ...dataEnv, ...opts.env };
  }

  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let tail = '';

    const timer = setTimeout(() => {
      fail(new Error(`等待服务 URL 超时（${timeoutMs}ms）。输出：\n${tail}`));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stderr.off('data', onErr);
      child.off('exit', onExit);
      child.off('error', onError);
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {}
      reject(err);
    }

    function succeed(match) {
      if (settled) return;
      settled = true;
      cleanup();
      // 之后不再关心服务日志，但要继续排空管道，避免子进程写满阻塞
      child.stdout.resume();
      child.stderr.resume();
      resolve({ child, url: match[1], line: match[0] });
    }

    function onData(chunk) {
      stdoutBuf += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).replace(/\r$/, '');
        stdoutBuf = stdoutBuf.slice(idx + 1);
        tail = `${tail}\n${line}`.slice(-2000);
        const m = line.match(URL_LINE);
        if (m) return succeed(m);
      }
    }

    function onErr(chunk) {
      const text = chunk.toString('utf8');
      stderrBuf = `${stderrBuf}${text}`.slice(-2000);
      tail = `${tail}\n${text}`.slice(-2000);
    }

    function onExit(code, signal) {
      fail(
        new Error(
          `服务进程提前退出（code=${code}, signal=${signal}）。输出：\n${stderrBuf}\n${tail}`
        )
      );
    }

    function onError(err) {
      fail(new Error(`无法启动服务进程（${command}）：${err.message}`));
    }

    child.stdout.on('data', onData);
    child.stderr.on('data', onErr);
    child.on('exit', onExit);
    child.on('error', onError);
  });
}

/** 结束服务进程及其子进程（Windows 用 taskkill /T，其它平台 SIGTERM）。 */
function killServer(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {}
  } else {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}

module.exports = { spawnServer, killServer, URL_LINE };
