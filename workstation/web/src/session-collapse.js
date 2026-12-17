/**
 * 侧栏按天分组的折叠规则：
 * - 默认：今天展开，其它日期折叠
 * - 用户手动点过的日期以显式记录为准（localStorage workstation.dayCollapsed: { "YYYY-MM-DD": true|false }）
 */

/** 解析显式折叠记录（只保留布尔值）；非法输入返回 {} */
export function parseDayCollapse(raw) {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out = {};
    for (const [key, val] of Object.entries(obj)) {
      if (typeof key === 'string' && key && typeof val === 'boolean') out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

/** 旧版 localStorage（workstation.collapsedDays: 折叠日期数组）迁移成显式记录 */
export function migrateLegacyCollapsed(legacyRaw, base = {}) {
  const out = { ...base };
  try {
    const arr = typeof legacyRaw === 'string' ? JSON.parse(legacyRaw) : legacyRaw;
    if (!Array.isArray(arr)) return out;
    for (const key of arr) {
      if (typeof key === 'string' && key && !(key in out)) out[key] = true;
    }
  } catch {}
  return out;
}

/** 某天默认折叠吗：今天默认展开（false），其它日期默认折叠（true） */
export function defaultDayCollapsed(dayKey, todayKey) {
  return dayKey !== todayKey;
}

/** 某天当前是否折叠：显式记录优先，否则按默认规则 */
export function isDayCollapsed(map, dayKey, todayKey) {
  if (map && typeof map[dayKey] === 'boolean') return map[dayKey];
  return defaultDayCollapsed(dayKey, todayKey);
}

/** 点组标题后新的折叠状态（同时返回写回显式记录的 map） */
export function toggleDayCollapsed(map, dayKey, todayKey) {
  const next = { ...(map || {}) };
  next[dayKey] = !isDayCollapsed(next, dayKey, todayKey);
  return next;
}
