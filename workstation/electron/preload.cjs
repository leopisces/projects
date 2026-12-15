'use strict';

const { contextBridge, webUtils } = require('electron');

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
});
