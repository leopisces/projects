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
  // 需求输入框里 Ctrl+V 粘贴「资源管理器复制的文件」：同步返回剪贴板里的文件路径列表
  readClipboardFiles: () => {
    try {
      return ipcRenderer.sendSync('ws:clipboard-files-sync') || [];
    } catch {
      return [];
    }
  },
});
