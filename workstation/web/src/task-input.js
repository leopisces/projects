/**
 * 自动需求任务输入解析（纯函数，供 TaskPane 与单测共用）。
 *
 * splitRequirements 拆分规则（可预测、不误伤多行需求）：
 *   1) 有空行 → 每段一条（段内可多行）
 *   2) 只有一段、且每一行都是列表项（1. / 1、 / - / * / • / ① / （1）…）→ 一行一条
 *   3) 其余情况整段算一条（保留多行需求原样，例如「标题：\n1. xxx\n2. yyy」）
 *
 * parseRequirementItem：识别行首 `@项目名`（匹配项目 name / id / rel / 目录名），
 * 命中则覆盖批次默认目标目录并把前缀从需求正文里去掉；未命中则原样保留。
 */
const LIST_MARKER_RE = /^\s*(?:\d+\s*[.、)）]|[-*•·]|[①-⑳]|[（(]\s*\d+\s*[)）])\s*/;

export function splitRequirements(raw) {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!text) return [];
  const blocks = text
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length > 1) return blocks;
  const lines = blocks[0]
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 1 && lines.every((l) => LIST_MARKER_RE.test(l))) return lines;
  return blocks;
}

export function parseRequirementItem(block, projects = [], fallbackCwd = '') {
  const raw = String(block ?? '').trim();
  const m = /^@([^\s@]+)\s+([\s\S]+)$/.exec(raw);
  if (m) {
    const needle = m[1].toLowerCase();
    const list = Array.isArray(projects) ? projects : [];
    const hit = list.find((p) => {
      if (!p) return false;
      const base = p.dir
        ? String(p.dir)
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop()
        : '';
      return [p.id, p.name, p.rel, base].some((c) => typeof c === 'string' && c.toLowerCase() === needle);
    });
    if (hit && hit.dir) {
      return {
        text: m[2].trim(),
        cwd: hit.dir,
        projectName: hit.name || hit.id || '',
      };
    }
  }
  return { text: raw, cwd: fallbackCwd, projectName: '' };
}
