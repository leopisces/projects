/**
 * 过滤 xterm.js 自动回复的终端颜色查询响应（OSC 10/11/12 与 OSC 4;n 的 rgb 回报）。
 *
 * 背景：pi 启动时会发终端颜色查询（queryTerminalColors，超时仅 100ms）并期望终端回复
 * 独立成包；经 ConPTY 时多条 OSC 回复可能被合并/拆分传给 pi 的键盘输入解析器，
 * 解析失败的残余字符（如 4;6; 里的 6）会被当成用户输入留在 pi 输入框里。
 * 我们不让这些回复经过 pty，pi 走超时回退即可（用默认深色主题）。
 */
const OSC_COLOR_REPLY = /\x1b\](?:1[012]|4;\d+);rgb:[0-9a-fA-F]{1,4}(?:\/[0-9a-fA-F]{1,4}){2}(?:\x07|\x1b\\)/g;

export function stripTerminalColorReplies(data) {
  if (!data || !data.includes('\x1b]')) return data;
  const cleaned = data.replace(OSC_COLOR_REPLY, '');
  return cleaned;
}
