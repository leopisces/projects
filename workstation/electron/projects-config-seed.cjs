'use strict';

/**
 * 打包版启动时合并随包默认 projects.config.json 与用户已有的
 * %APPDATA%\Workstation\projects.config.json。
 *
 * 原则：不覆盖用户改过的字段；只补缺失的顶层字段、缺失的 overrides 项目，
 * 以及旧配置里已有项目缺的 profiles / defaultProfile（新增的「配置文件切换」）。
 *
 * @param {unknown} current 用户数据目录里已存在的配置（可能为空/损坏）
 * @param {unknown} seed 随包的 resources/projects.config.json
 * @returns {{ config: Record<string, unknown>, changed: boolean }}
 */
function mergeSeedConfig(current, seed) {
  const base = seed && typeof seed === 'object' ? seed : { exclude: [], overrides: {}, extra: [] };
  let cur = current && typeof current === 'object' && !Array.isArray(current) ? current : null;
  if (!cur) return { config: { ...base }, changed: true };

  const empty =
    (!cur.exclude || !cur.exclude.length) &&
    (!cur.overrides || !Object.keys(cur.overrides).length) &&
    (!cur.extra || !cur.extra.length);
  if (empty) return { config: { ...base }, changed: true };

  let changed = false;
  // 旧版本生成的配置没有 defaultNodeVersion → 补上默认 Node 版本（其余用户改动保留）
  if (!('defaultNodeVersion' in cur) && base.defaultNodeVersion) {
    cur = { defaultNodeVersion: base.defaultNodeVersion, ...cur };
    changed = true;
  }
  // 随包默认的 overrides：用户没改过该项目的就补进来（已有的 key 不动）
  if (base.overrides && typeof base.overrides === 'object') {
    if (!cur.overrides || typeof cur.overrides !== 'object') cur.overrides = {};
    for (const [key, val] of Object.entries(base.overrides)) {
      if (!(key in cur.overrides)) {
        cur.overrides[key] = val;
        changed = true;
        continue;
      }
      const curOv = cur.overrides[key];
      if (
        curOv &&
        typeof curOv === 'object' &&
        val &&
        typeof val === 'object' &&
        Array.isArray(val.profiles) &&
        val.profiles.length &&
        !Array.isArray(curOv.profiles)
      ) {
        // 已有项目补配置文件档位；不覆盖用户已有字段（command / port / env ...）
        curOv.profiles = val.profiles;
        if (val.defaultProfile && !curOv.defaultProfile) curOv.defaultProfile = val.defaultProfile;
        changed = true;
      }
    }
  }
  return { config: cur, changed };
}

module.exports = { mergeSeedConfig };
