/**
 * 终端里的本地路径 → 可点击链接。
 *
 * 背景：pi 的 `read <path>` 之类链接原本是 OSC 8 超链接，但 Windows 10 的 ConPTY 在输出侧会把
 * OSC 8 的链接属性洗掉（只留文字），xterm 只能看到普通文本。所以这里按「文本扫描」补一个
 * LinkProvider：把行里的绝对路径（D:/… 、C:\…）和 ~ 开头路径（~\AppData\…）识别成链接，
 * 点击后交给主进程用系统默认程序打开。
 *
 * 纯文本扫描（findPathLinks）与单元格映射分开，便于单测。
 */

// 绝对路径（盘符）或 ~ 开头路径；排除 Windows 文件名非法字符，单个空格允许（路径里可能有空格），
// 两个及以上空格视为分隔（同一行多个路径）。
const PATH_PATTERN = /(?<![A-Za-z0-9_./\\-])(?:[A-Za-z]:[\\/]|~[\\/])(?:[^\r\n<>"|?*\s]|\s(?!\s))+/g;
// 路径末尾常跟的标点/空白（如句号、括号）不算路径
const TRAILING_JUNK = /[\s.,;:!?)\]}'"`，。；：！？、）】」》]+$/;

/** 截掉路径尾巴上的标点与多余空白 */
export function trimPathTail(raw) {
  let s = String(raw || '');
  for (let i = 0; i < 4; i++) {
    const next = s.replace(TRAILING_JUNK, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

/**
 * 在一行文本里找所有本地路径。
 * @returns {{ index: number, text: string }[]} index 为在 text 里的字符下标（UTF-16）
 */
export function findPathLinks(text) {
  const out = [];
  const s = String(text || '');
  PATH_PATTERN.lastIndex = 0;
  let m;
  while ((m = PATH_PATTERN.exec(s))) {
    const start = m.index;
    const candidate = trimPathTail(m[0]);
    if (!candidate) continue;
    // 至少要有一个路径分隔符（排除单盘的 "D:" / 光杆 "~"）
    if (!/[\\/]./.test(candidate)) continue;
    out.push({ index: start, text: candidate });
  }
  return out;
}

/**
 * xterm LinkProvider：把 buffer 里的本地路径识别为链接。
 * 支持自动折行（一行路径被折成多个 buffer row）与中文宽字符。
 * @param {import('@xterm/xterm').Terminal} term
 * @param {(path: string) => void} onActivate
 */
export function createFileLinkProvider(term, onActivate) {
  return {
    provideLinks(y, callback) {
      const buf = term.buffer.active;
      const cur = buf.getLine(y - 1);
      if (!cur) return callback(undefined);

      // 同一条逻辑行：往上/下吃掉 isWrapped 的 row
      let startRow = y - 1;
      while (startRow > 0) {
        const prev = buf.getLine(startRow);
        if (!prev || !prev.isWrapped) break;
        startRow--;
      }
      let endRow = y - 1;
      while (endRow + 1 < buf.length) {
        const next = buf.getLine(endRow + 1);
        if (!next || !next.isWrapped) break;
        endRow++;
      }

      // 文本 + 每个字符对应的单元格 { row, x(0-based), width }
      let text = '';
      const cells = [];
      for (let row = startRow; row <= endRow; row++) {
        const line = buf.getLine(row);
        if (!line) break;
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x);
          if (!cell) continue;
          const width = cell.getWidth();
          if (width === 0) continue; // 宽字符的后半格
          const chars = cell.getChars() || ' ';
          for (let k = 0; k < chars.length; k++) {
            cells.push({ row, x, width: chars.length === 1 ? width : 1 });
          }
          text += chars;
        }
      }

      const links = [];
      for (const hit of findPathLinks(text)) {
        const first = cells[hit.index];
        const last = cells[hit.index + hit.text.length - 1];
        if (!first || !last) continue;
        links.push({
          text: hit.text,
          range: {
            start: { x: first.x + 1, y: first.row + 1 },
            end: { x: last.x + last.width, y: last.row + 1 },
          },
          activate: () => onActivate(hit.text),
        });
      }
      if (!links.length) return callback(undefined);
      callback(links);
    },
  };
}
