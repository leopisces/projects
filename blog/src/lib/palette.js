/**
 * 色签（tone）：六种低饱和「印泥色」，给文件夹 / 标签 / 年份一个稳定的小色标。
 * 纯函数（浏览器 + node:test 共用）：名字 → 色签名，同一个名字永远同一个色。
 * 真正的色值只在 styles.css 的 :root（`--c-*` 令牌）里定义，这里只决定「用哪一个」。
 *
 * 2026-12-28：整站配色统一成 蓝 → 靛 → 紫 → 梅 → 玫 → 赭（去掉原来偏绿的青 / 绿）。
 */
export const TONES = ['blue', 'indigo', 'violet', 'plum', 'rose', 'ochre']

/** 名字 → 色签名（FNV-1a 稳定哈希；不分大小写、去掉首尾空格）。 */
export function toneOf(name) {
  const text = String(name ?? '')
    .trim()
    .toLowerCase()
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return TONES[hash % TONES.length]
}

/** 文章的路径 → 顶级目录名（没有目录就用文件名）；同目录的文章共用一个色签。 */
export function topFolderOf(path) {
  const parts = String(path ?? '')
    .split('/')
    .filter(Boolean)
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0].replace(/\.(md|markdown)$/i, '')
  return parts[0]
}

/** 文章的路径 → 色签名（按顶级目录取色）。 */
export function toneOfPath(path) {
  return toneOf(topFolderOf(path))
}
