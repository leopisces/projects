import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 确保 pi 的「逐行滚动」键位已绑定：`tui.altScreen.lineUp: ["f9"]` / `lineDown: ["f10"]`。
 *
 * 为什么需要：pi 默认键位表里 lineUp / lineDown 是空的（defaultKeys: []），而 Workstation 的
 * 终端滚轮（web/src/TerminalPane.vue 的 onWheel）在 pi fullscreen 下落轮会发 F9/F10 按键
 * （ConPTY 输入侧会丢弃 SGR 鼠标滚轮序列，只有按键序列能稳定送到 pi —— 2026-12-23 实测）。
 *
 * 幂等、非破坏性：
 * - 文件不存在 → 创建（含最小 JSON，不动其它配置）
 * - JSON 解析失败 → 保持原样不覆盖（返回 error，不抛）
 * - 这两个键已有非空绑定 → 保留用户的自定义绑定，不覆盖
 * - 只有缺失 / 空数组时才补上 f9 / f10
 */
export function ensureWheelKeybindings(homeDir = os.homedir()) {
  const file = path.join(homeDir, '.pi', 'agent', 'keybindings.json');
  const desired = [
    ['tui.altScreen.lineUp', 'f9'],
    ['tui.altScreen.lineDown', 'f10'],
  ];
  let config = {};
  let raw = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code !== 'ENOENT') return { file, changed: false, error: String(err.message || err) };
  }
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { file, changed: false, error: 'keybindings.json 不是 JSON 对象' };
      }
      config = parsed;
    } catch (err) {
      return { file, changed: false, error: `keybindings.json 解析失败：${err.message}` };
    }
  }
  const added = [];
  for (const [key, bind] of desired) {
    const cur = config[key];
    const empty =
      cur === undefined ||
      cur === null ||
      (Array.isArray(cur) && cur.length === 0) ||
      (typeof cur === 'string' && cur.trim() === '');
    if (!empty) continue;
    config[key] = [bind];
    added.push(key);
  }
  if (!added.length) return { file, changed: false, added: [] };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  } catch (err) {
    return { file, changed: false, added: [], error: String(err.message || err) };
  }
  return { file, changed: true, added };
}
