'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { app, BrowserWindow, dialog, ipcMain, shell, Notification, clipboard } = require('electron');
const { spawnServer, killServer } = require('./launch.cjs');

const SMOKE = process.argv.includes('--smoke');
const smokeOutArg = process.argv.find((a) => a.startsWith('--smoke-out='));
const SMOKE_OUT = smokeOutArg ? smokeOutArg.slice('--smoke-out='.length) : null;

let mainWindow = null;
let server = null;

function projectRoot() {
  return path.resolve(__dirname, '..');
}

/** 代码根目录（默认 D:\Codes）：开发时为仓库上两级；打包后从 exe（含便携目录）往上找含 projects 或 fortwo-web 的目录 */
function resolveCodesDir() {
  if (process.env.WORKSTATION_CODES_DIR) return process.env.WORKSTATION_CODES_DIR;
  const starts = [];
  if (!app.isPackaged) starts.push(path.resolve(__dirname, '..', '..', '..'));
  if (process.env.PORTABLE_EXECUTABLE_DIR) starts.push(process.env.PORTABLE_EXECUTABLE_DIR);
  starts.push(path.dirname(process.execPath));
  for (const start of starts) {
    let cur = path.resolve(start);
    for (let i = 0; i < 6; i++) {
      try {
        if (fs.existsSync(path.join(cur, 'projects')) || fs.existsSync(path.join(cur, 'fortoo-web'))) return cur;
      } catch {}
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return 'D:\\Codes';
}

/** 自己这个仓库的目录（用于从项目列表里排除 workstation 自身） */
function resolveSelfDir() {
  if (!app.isPackaged) return path.resolve(__dirname, '..');
  const cands = [];
  if (process.env.PORTABLE_EXECUTABLE_DIR) cands.push(path.resolve(process.env.PORTABLE_EXECUTABLE_DIR, '..'));
  cands.push(path.resolve(path.dirname(process.execPath), '..', '..'));
  for (const c of cands) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(c, 'package.json'), 'utf8')).name === 'workstation') return c;
    } catch {}
  }
  return null;
}

function startBackend() {
  const selfDir = resolveSelfDir();
  const sharedEnv = {
    WORKSTATION_CODES_DIR: resolveCodesDir(),
    ...(selfDir ? { WORKSTATION_SELF_DIR: selfDir } : {}),
  };
  if (app.isPackaged) {
    // 打包后 resources 目录不可写，会话列表/项目覆盖配置放到用户数据目录：%APPDATA%\Workstation\
    const userData = app.getPath('userData');
    const configFile = path.join(userData, 'projects.config.json');
    try {
      const seedFile = path.join(process.resourcesPath, 'projects.config.json');
      let seed = { exclude: [], overrides: {}, extra: [] };
      try {
        if (fs.existsSync(seedFile)) seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
      } catch {}

      let cur = null;
      try {
        cur = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      } catch {}

      let changed = false;
      if (!cur || typeof cur !== 'object') {
        cur = { ...seed };
        changed = true;
      } else {
        const empty =
          (!cur.exclude || !cur.exclude.length) &&
          (!cur.overrides || !Object.keys(cur.overrides).length) &&
          (!cur.extra || !cur.extra.length);
        if (empty) {
          cur = { ...seed };
          changed = true;
        } else {
          let patched = false;
          // 旧版本生成的配置没有 defaultNodeVersion → 补上默认 Node 版本（其余用户改动保留）
          if (!('defaultNodeVersion' in cur) && seed.defaultNodeVersion) {
            cur = { defaultNodeVersion: seed.defaultNodeVersion, ...cur };
            patched = true;
          }
          // 随包默认的 overrides：用户没改过该项目的就补进来（已有的 key 不动）
          if (seed.overrides && typeof seed.overrides === 'object') {
            if (!cur.overrides || typeof cur.overrides !== 'object') cur.overrides = {};
            for (const [key, val] of Object.entries(seed.overrides)) {
              if (!(key in cur.overrides)) {
                cur.overrides[key] = val;
                patched = true;
              }
            }
          }
          if (patched) changed = true;
        }
      }
      if (changed) {
        fs.mkdirSync(userData, { recursive: true });
        fs.writeFileSync(configFile, JSON.stringify(cur, null, 2), 'utf8');
      }
    } catch {}
    return spawnServer({
      mode: 'packaged',
      resourcesPath: process.resourcesPath,
      execPath: process.execPath,
      dataDir: path.join(userData, 'data'),
      env: { ...sharedEnv, WORKSTATION_PROJECTS_CONFIG: configFile },
    });
  }
  return spawnServer({ mode: 'dev', projectRoot: projectRoot(), env: sharedEnv });
}

function writeSmokeResult(text) {
  if (!SMOKE_OUT) return;
  try {
    fs.writeFileSync(SMOKE_OUT, text, 'utf8');
  } catch {}
}

/** Windows 资源管理器复制文件后剪贴板里是 CF_HDROP（FileNameW）→ 解出真实路径列表（只保留存在的） */
function readClipboardFilePaths() {
  try {
    if (!clipboard || typeof clipboard.readBuffer !== 'function') return [];
    const decode = (buf, enc) => {
      if (!buf || !buf.length) return [];
      return buf
        .toString(enc)
        .split('\u0000')
        .map((s) => s.replace(/\u0000/g, '').trim())
        .filter(Boolean);
    };
    let paths = decode(clipboard.readBuffer('FileNameW'), 'utf16le');
    if (!paths.length) paths = decode(clipboard.readBuffer('FileName'), 'latin1');
    const seen = new Set();
    const out = [];
    for (const p of paths) {
      const key = p.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (fs.existsSync(p)) out.push(p);
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

function shutdownServer() {
  if (server && server.child) {
    killServer(server.child);
    server = null;
  }
}

function createWindow(url) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    title: 'Workstation',
    backgroundColor: '#1e1e1e',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    if (!SMOKE) win.show();
  });
  win.on('focus', () => {
    try {
      win.flashFrame(false);
    } catch {}
  });
  win.on('closed', () => {
    mainWindow = null;
  });

  // 窗口内不跳转外部链接，交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    shell.openExternal(target).catch(() => {});
    return { action: 'deny' };
  });

  // 无菜单栏下的常用快捷键
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    } else if ((ctrl && input.key.toLowerCase() === 'r') || input.key === 'F5') {
      win.webContents.reload();
      event.preventDefault();
    }
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    if (SMOKE) writeSmokeResult(`LOADFAIL ${code} ${desc}`);
  });

  win.loadURL(url);
  return win;
}

async function runSmoke(win) {
  const deadline = Date.now() + 20000;
  let result = null;
  while (Date.now() < deadline) {
    try {
      const online = await win.webContents.executeJavaScript(
        "!!document.querySelector('.brand-sub.online')"
      );
      if (online) {
        result = 'OK';
        break;
      }
    } catch (err) {
      result = `ERR ${(err && err.message) || err}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (result === null) result = 'TIMEOUT';
  writeSmokeResult(result);
  shutdownServer();
  app.exit(result === 'OK' ? 0 : 1);
}

function failStartup(err) {
  const message = String((err && err.message) || err);
  if (SMOKE) {
    writeSmokeResult(`ERR ${message}`);
    app.exit(1);
    return;
  }
  dialog.showErrorBox('Workstation 启动失败', message);
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // 终端里的 OSC 8 链接（pi 的文件路径 / URL）：渲染进程经 preload 转过来，这里用系统默认程序打开
    ipcMain.handle('ws:open-link', async (_ev, raw) => {
      try {
        const u = new URL(String(raw || ''));
        if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
          await shell.openExternal(u.href);
          return true;
        }
        if (u.protocol === 'file:') {
          const err = await shell.openPath(fileURLToPath(u));
          return !err;
        }
      } catch {}
      return false;
    });

    // 需求输入框粘贴文件：同步读剪贴板里的文件路径（CF_HDROP / FileNameW），普通文本粘贴不受影响
    ipcMain.on('ws:clipboard-files-sync', (ev) => {
      ev.returnValue = readClipboardFilePaths();
    });

    // 任务需要人工接入 / 待验收等系统通知：在主进程弹系统通知（Windows 更可靠，可闪任务栏），点击后把窗口拉到前台
    ipcMain.handle('ws:notify', async (_ev, payload) => {
      try {
        const title = String((payload && payload.title) || 'Workstation');
        const body = String((payload && payload.body) || '');
        if (mainWindow) {
          try {
            mainWindow.flashFrame(true);
          } catch {}
        }
        if (Notification && Notification.isSupported()) {
          const n = new Notification({ title, body });
          n.on('click', () => {
            try {
              if (mainWindow) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.show();
                mainWindow.focus();
              }
            } catch {}
          });
          n.show();
          return true;
        }
        return false;
      } catch {
        return false;
      }
    });

    // 终端里扫描到的本地路径（pi 的 read <path> 等）→ 解析 ~ / 相对路径后用系统默认程序打开
    ipcMain.handle('ws:open-path', async (_ev, raw, cwd) => {
      try {
        let p = String(raw || '').trim();
        if (!p) return false;
        if (p.startsWith('file://')) p = fileURLToPath(p);
        if (p.startsWith('~')) p = path.join(app.getPath('home'), p.slice(1));
        if (!path.isAbsolute(p)) {
          const base = String(cwd || '').trim();
          if (!base) return false;
          p = path.resolve(base, p);
        }
        p = path.normalize(p);
        if (!fs.existsSync(p)) return false;
        const err = await shell.openPath(p);
        return !err;
      } catch {
        return false;
      }
    });

    try {
      server = await startBackend();
    } catch (err) {
      failStartup(err);
      return;
    }

    server.child.on('exit', (code) => {
      if (app.isQuitting || SMOKE) return;
      dialog.showErrorBox('Workstation 服务已退出', `本地服务进程已退出（code=${code}）。`);
      app.quit();
    });

    mainWindow = createWindow(server.url);
    if (SMOKE) {
      mainWindow.webContents.once('did-finish-load', () => {
        runSmoke(mainWindow);
      });
    }
  });

  app.on('before-quit', () => {
    app.isQuitting = true;
    shutdownServer();
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  process.on('exit', shutdownServer);
  process.on('SIGINT', () => {
    shutdownServer();
    app.exit(0);
  });
}
