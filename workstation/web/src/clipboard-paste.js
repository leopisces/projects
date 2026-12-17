import { formatDroppedPaths } from './drop.js';

/** Alt+V：与 pi 会话的 app.clipboard.pasteImage 一致（Windows 下 Alt+V / Ctrl+V 都能粘文件或图片） */
export function isAltVPaste(ev) {
  if (!ev || !ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  const key = String(ev.key || '').toLowerCase();
  if (key === 'v') return true;
  return !key && ev.code === 'KeyV';
}

/** 把主进程读到的剪贴板内容转成要插入需求框的文本（文件/图片路径按拖入规则格式化：含空格加双引号） */
export function clipboardPayloadText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (payload.kind === 'files') return formatDroppedPaths(payload.paths);
  if (payload.kind === 'image') return formatDroppedPaths([payload.path]);
  if (payload.kind === 'text') return typeof payload.text === 'string' ? payload.text : '';
  return '';
}

/** 粘贴事件里的 File 是不是图片（截图的 File 没有磁盘路径，不能拿 image.png 当路径插入） */
export function isImageFile(file) {
  if (!file) return false;
  if (typeof file.type === 'string' && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(file.name || ''));
}
