'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Electron 32+ 已移除 File.path，真实文件路径要在 preload 里用 webUtils.getPathForFile 取
contextBridge.exposeInMainWorld('workstation', {
  platform: process.platform,
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  // 终端里的 OSC 8 链接（file:// / http(s) / mailto）→ 主进程用系统默认程序打开
  openLink: (url) => ipcRenderer.invoke('ws:open-link', String(url || '')),
  // 终端里扫描到的本地路径（D:/… 、~/…）：主进程按 cwd / home 解析后用默认程序打开
  openPath: (target, cwd) => ipcRenderer.invoke('ws:open-path', String(target || ''), String(cwd || '')),
  // 任务需要人工接入 / 待验收等系统通知：走主进程 Notification（点击拉回窗口 + 闪任务栏）
  notify: (title, body) =>
    ipcRenderer.invoke('ws:notify', { title: String(title || ''), body: String(body || '') }),
  // 需求输入框里粘贴「资源管理器复制的文件」：返回剪贴板里的文件路径列表（Electron 45+ 异步剪贴板 API）
  readClipboardFiles: () => {
    try {
      return ipcRenderer.invoke('ws:clipboard-files').catch(() => []);
    } catch {
      return Promise.resolve([]);
    }
  },
  // 需求输入框 Alt+V / Ctrl+V 粘贴：与 pi 会话一致——文件路径 → 图片（临时 PNG 路径）→ 文本
  readClipboardPaste: () => {
    try {
      return ipcRenderer.invoke('ws:clipboard-paste').catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  },
  // 渲染进程 Ctrl+V 拿到的图片 File 字节（无磁盘路径）→ 主进程落临时 PNG 并返回路径
  saveClipboardImage: (bytes, mimeType) => {
    try {
      return ipcRenderer
        .invoke('ws:save-clipboard-image', bytes, String(mimeType || 'image/png'))
        .catch(() => '');
    } catch {
      return Promise.resolve('');
    }
  },
});
