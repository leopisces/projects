import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 手机上传附件（图片 / 文件）上限：25MB */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'application/json': '.json',
  'application/zip': '.zip',
};

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 把上传文件名清洗成安全的单级文件名（不保留目录）：
 * - 去掉路径与非法字符 < > : " | ? * 及控制字符
 * - 去掉尾部的点 / 空格（Windows 上会被静默截断）
 * - 拒绝 . / .. / 空名；保留扩展名，截断过长文件名
 * - 没给名字时按 MIME 猜扩展名，退化成 upload.bin
 */
export function sanitizeUploadName(rawName, contentType = '') {
  const raw = String(rawName ?? '').trim();
  let base = raw.replace(/\\/g, '/').split('/').pop() || '';
  base = base
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    // eslint-disable-next-line no-control-regex
    .trim()
    .replace(/[. ]+$/g, '');
  if (base === '.' || base === '..') base = '';
  if (!base) {
    const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
    base = `upload${MIME_EXT[mime] || '.bin'}`;
  }
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;
  if (base.length > 120) {
    const ext = path.extname(base).slice(0, 16);
    const stem = base.slice(0, 120 - ext.length);
    base = `${stem}${ext}`;
  }
  return base || 'upload.bin';
}

/** 把原始请求体读进 Buffer（带大小上限；超限返回 code='TOO_LARGE'） */
export function readBodyBuffer(req, limit = UPLOAD_MAX_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      try {
        req.resume();
      } catch {}
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        const err = new Error('上传文件过大');
        err.code = 'TOO_LARGE';
        fail(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => fail(err));
    req.on('aborted', () => fail(new Error('上传中断')));
  });
}

/**
 * 把上传内容落到 dataDir/uploads/<时间戳>-<随机>-<清洗后的文件名>，
 * 返回 { path, name, originalName, size }（path 是电脑上的绝对路径，直接插进需求正文给 pi 读）。
 */
export function saveUpload({ dataDir, name, contentType = '', buffer, now = Date.now() }) {
  const originalName = String(name ?? '').trim();
  const safe = sanitizeUploadName(originalName, contentType);
  const dir = path.join(dataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(3).toString('hex');
  const stored = `${now}-${rand}-${safe}`;
  const full = path.join(dir, stored);
  fs.writeFileSync(full, buffer);
  return {
    path: full,
    name: stored,
    originalName: originalName || safe,
    size: buffer.length,
  };
}
