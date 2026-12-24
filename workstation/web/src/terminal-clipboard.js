/**
 * 会话终端（xterm）剪贴板快捷键判定 —— `attachCustomKeyEventHandler` 里的纯逻辑，抽出来给单测。
 *
 * 为什么 Ctrl+V 要自己读剪贴板 + **必须 preventDefault**（2026-12-24 修「粘出来两份」）：
 * xterm 的 custom key handler 返回 false 只是「xterm 不处理这个键」，**并不会阻止浏览器默认动作**；
 * 不 preventDefault 的话浏览器原生的 paste 事件照样落到 xterm 的隐藏 textarea 上，xterm 的
 * handlePasteEvent 再发一遍 → 自己 `navigator.clipboard.readText()` 发一遍 + xterm 原生 paste 发一遍
 * = 内容粘了两份（实测终端里显示 DUPCHECKDUPCHECK）。
 *
 * 为什么不让给 xterm 原生 paste（直接 return false 不自己读）：
 * xterm 的 prepareTextForTerminal 会把换行统一成 `\r`，而 ConPTY 会把 bracketed paste 标记
 * （ESC[200~ / ESC[201~）吃掉（实测 2026-12-24：发 `ESC[200~L1\rL2 ESC[201~`，子进程只收到 `L1\rL2`）
 * → pi 收到 `\r` 当成回车 → 多行粘贴被当成提交，只剩第一行在输入框（LF 则整段进输入框）。
 * 所以自己 readText 后原样发（保留剪贴板里的 `\n`），多行粘贴才不会被拆成「提交 + 剩余」。
 *
 * @param {{key?: string, code?: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, type?: string}} ev
 * @param {boolean} hasSelection 终端里当前是否有选区
 * @returns {'pass' | 'paste' | 'copy'}
 *   - 'pass' ：交 xterm 默认处理（返回 true）
 *   - 'paste'：Ctrl+V —— 调用方 `ev.preventDefault()` + 自己 readText 后 sendInput，返回 false
 *   - 'copy' ：Ctrl+C 有选区 / Ctrl+Shift+C —— 调用方把选区写进剪贴板，返回 false
 */
export function terminalClipboardKey(ev, hasSelection) {
  if (!ev) return 'pass';
  const mod = !!(ev.ctrlKey || ev.metaKey);
  if (!mod || ev.altKey) return 'pass';
  const key = String(ev.key || '').toLowerCase();
  if (key === 'v') return 'paste'; // Ctrl+V / Ctrl+Shift+V / Cmd+V：自己读剪贴板（调用方 preventDefault，别让原生 paste 再发一遍）
  if (key !== 'c') return 'pass';
  if (ev.shiftKey || hasSelection) return 'copy';
  return 'pass'; // 无选区 Ctrl+C 照常把 ^C 发给终端
}
