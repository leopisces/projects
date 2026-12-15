'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawnServer, killServer } = require('./launch.cjs');

const SMOKE = process.argv.includes('--smoke');
const smokeOutArg = process.argv.find((a) => a.startsWith('--smoke-out='));
const SMOKE_OUT = smokeOutArg ? smokeOutArg.slice('--smoke-out='.length) : null;

let mainWindow = null;
let server = null;

function projectRoot() {
  return path.resolve(__dirname, '..');
}

function startBackend() {
  if (app.isPackaged) {
    // 打包后 resources 目录不可写，会话列表放到用户数据目录：%APPDATA%\Workstation\data
    return spawnServer({
      mode: 'packaged',
      resourcesPath: process.resourcesPath,
      execPath: process.execPath,
      dataDir: path.join(app.getPath('userData'), 'data'),
    });
  }
  return spawnServer({ mode: 'dev', projectRoot: projectRoot() });
}

function writeSmokeResult(text) {
  if (!SMOKE_OUT) return;
  try {
    fs.writeFileSync(SMOKE_OUT, text, 'utf8');
  } catch {}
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
