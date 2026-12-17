'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');

const IMAGE_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};
const PREFERRED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];

/** 把剪贴板 text/uri-list（file:///... 每行一个）解析成本地路径（忽略注释、去重、只保留存在的） */
function parseFileUriList(text, deps = {}) {
  const existsSync = deps.existsSync || fs.existsSync;
  const out = [];
  const seen = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let p = '';
    try {
      if (/^file:\/\//i.test(line)) p = fileURLToPath(line);
      else if (/^[a-zA-Z]:[\\/]/.test(line)) p = line;
    } catch {
      continue;
    }
    if (!p) continue;
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (existsSync(p)) out.push(p);
    } catch {}
  }
  return out;
}

/** 图片字节写临时文件（默认 PNG），返回路径 */
function saveImageBytes(bytes, mimeType, deps = {}) {
  const tmpdir = deps.tmpdir || os.tmpdir;
  const writeFileSync = deps.writeFileSync || fs.writeFileSync;
  const randomUUID = deps.randomUUID || crypto.randomUUID;
  try {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    if (!buf.length) return '';
    const ext = IMAGE_EXT[String(mimeType || '').toLowerCase()] || 'png';
    const dir = typeof tmpdir === 'function' ? tmpdir() : tmpdir;
    const filePath = path.join(dir, `workstation-clipboard-${randomUUID()}.${ext}`);
    writeFileSync(filePath, buf);
    return filePath;
  } catch {
    return '';
  }
}

async function blobText(v) {
  if (typeof v === 'string') return v;
  if (v && typeof v.text === 'function') return await v.text();
  return '';
}

/** Electron 45+ 剪贴板（异步 W3C 风格）：从 text/uri-list 读资源管理器复制文件的真实路径 */
async function readClipboardFilePaths(clipboard, deps = {}) {
  try {
    if (!clipboard || typeof clipboard.read !== 'function') return [];
    const items = await clipboard.read();
    for (const item of items || []) {
      const types = Array.isArray(item.types) ? item.types : [];
      if (!types.includes('text/uri-list')) continue;
      const text = await blobText(await item.getType('text/uri-list'));
      const paths = parseFileUriList(text, deps);
      if (paths.length) return paths;
    }
    return [];
  } catch {
    return [];
  }
}

/** Electron 45+ 剪贴板：读位图（image/png 等）并写成临时文件，返回真实路径 */
async function readClipboardImagePath(clipboard, deps = {}) {
  try {
    if (!clipboard || typeof clipboard.read !== 'function') return '';
    const items = await clipboard.read();
    for (const item of items || []) {
      const types = Array.isArray(item.types) ? item.types : [];
      const imgType =
        PREFERRED_IMAGE_TYPES.find((t) => types.includes(t)) ||
        types.find((t) => /^image\//i.test(String(t)));
      if (!imgType) continue;
      const v = await item.getType(imgType);
      const bytes = v && typeof v.arrayBuffer === 'function' ? Buffer.from(await v.arrayBuffer()) : null;
      if (!bytes || !bytes.length) continue;
      const p = saveImageBytes(bytes, imgType, deps);
      if (p) return p;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * 读取剪贴板用于「粘贴」，顺序与 pi 会话 app.clipboard.pasteImage 一致：
 * 文件路径（text/uri-list）→ 图片（存临时 PNG）→ 文本
 * @returns {Promise<{kind:'files', paths:string[]} | {kind:'image', path:string} | {kind:'text', text:string} | null>}
 */
async function readClipboardPaste(clipboard, deps = {}) {
  const paths = await readClipboardFilePaths(clipboard, deps);
  if (paths.length) return { kind: 'files', paths };
  const imagePath = await readClipboardImagePath(clipboard, deps);
  if (imagePath) return { kind: 'image', path: imagePath };
  try {
    if (clipboard && typeof clipboard.readText === 'function') {
      const text = await clipboard.readText();
      if (text) return { kind: 'text', text };
    }
    if (clipboard && typeof clipboard.read === 'function') {
      const items = await clipboard.read();
      for (const item of items || []) {
        const types = Array.isArray(item.types) ? item.types : [];
        if (!types.includes('text/plain')) continue;
        const text = await blobText(await item.getType('text/plain'));
        if (text) return { kind: 'text', text };
      }
    }
  } catch {}
  return null;
}

module.exports = {
  IMAGE_EXT,
  parseFileUriList,
  saveImageBytes,
  readClipboardFilePaths,
  readClipboardImagePath,
  readClipboardPaste,
};
