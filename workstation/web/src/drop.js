/**
 * 把拖入的文件路径拼成插入终端的文本：
 * 含空格的路径加双引号，多个用空格连接。
 */
export function formatDroppedPaths(paths) {
  return (paths || [])
    .filter((p) => typeof p === 'string' && p.length > 0)
    .map((p) => (/\s/.test(p) ? `"${p}"` : p))
    .join(' ');
}
