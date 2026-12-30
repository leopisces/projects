/**
 * 右键菜单定位（纯函数）：菜单贴着鼠标弹出，靠近窗口右边 / 下边时往左 / 往上翻，
 * 保证整块菜单都落在可视区里（默认留 6px 边距）。
 */
export function clampMenuPosition({ x, y, width, height, vw, vh, margin = 6 }) {
  const maxX = Math.max(margin, vw - width - margin);
  const maxY = Math.max(margin, vh - height - margin);
  const cx = Number.isFinite(x) ? x : margin;
  const cy = Number.isFinite(y) ? y : margin;
  return {
    x: Math.round(Math.min(Math.max(margin, cx), maxX)),
    y: Math.round(Math.min(Math.max(margin, cy), maxY)),
  };
}
