/**
 * 配色主题：默认（克莱因蓝）+ A~H / J 共 10 套。
 * 选中的主题记在 localStorage（blog-theme），靠 `html[data-theme]` 驱动 styles.css 里的令牌覆盖；
 * 地址栏 `?theme=A`（A~J）优先于本地存的，方便直接分享某一套。
 */

export const THEME_STORAGE_KEY = 'blog-theme'

export const THEMES = [
  { key: '', label: '默认（克莱因蓝）', hint: '白 · 克莱因蓝', swatch: ['#f7f8fb', '#002fa7', '#0a0f1f'] },
  { key: 'A', label: '墨夜', hint: '深色 · 霓虹蓝', swatch: ['#0d1016', '#6fa8ff', '#f2f5fa'] },
  { key: 'B', label: '暖纸', hint: '米黄纸 · 砖红', swatch: ['#f4efe4', '#b4472e', '#221c14'] },
  { key: 'C', label: '莫兰迪', hint: '奶咖 · 灰调', swatch: ['#f2ece6', '#8c6a4f', '#2b2723'] },
  { key: 'D', label: '黑白橘', hint: '极简 · 橘红', swatch: ['#fafafa', '#c74800', '#111111'] },
  { key: 'E', label: '赛博霓虹', hint: '深紫黑 · 霓虹青', swatch: ['#0a0812', '#22d3ee', '#f3eefe'] },
  { key: 'F', label: '清爽蓝白', hint: '浅蓝 · 宝蓝', swatch: ['#f2f6fc', '#1b4fd8', '#0f1b2d'] },
  { key: 'G', label: '樱花粉', hint: '粉白 · 玫红', swatch: ['#fff5f8', '#c92a63', '#2a1620'] },
  { key: 'H', label: '美拉德棕', hint: '奶油 · 焦糖', swatch: ['#f6efe6', '#a85a16', '#2a1d12'] },
  { key: 'J', label: '极光紫', hint: '奶白 · 紫罗兰', swatch: ['#f6f3fd', '#6d28d9', '#1c1630'] },
]

const KEYS = new Set(THEMES.map((t) => t.key))

/** 只认 THEMES 里的 key（大写 A~J；空串 = 默认），其余一律当默认。 */
export function normalizeTheme(value) {
  const up = String(value ?? '').trim().toUpperCase()
  return KEYS.has(up) ? up : ''
}

/** 套用主题：写 / 删 html 的 data-theme；返回归一化后的 key。 */
export function applyTheme(key, root) {
  const doc = root || (typeof document === 'undefined' ? null : document.documentElement)
  const k = normalizeTheme(key)
  if (!doc) return k
  if (k) doc.dataset.theme = k
  else doc.removeAttribute('data-theme')
  return k
}

export function readStoredTheme(storage) {
  try {
    const s = storage || (typeof localStorage === 'undefined' ? null : localStorage)
    return s ? normalizeTheme(s.getItem(THEME_STORAGE_KEY)) : ''
  } catch {
    return ''
  }
}

export function storeTheme(key, storage) {
  try {
    const s = storage || (typeof localStorage === 'undefined' ? null : localStorage)
    if (s) s.setItem(THEME_STORAGE_KEY, normalizeTheme(key))
  } catch {
    /* 隐私模式存不了就只当次生效 */
  }
}

/** 初始主题：地址栏 ?theme=X 优先（方便直接分享某一套），否则用上次存的。 */
export function initialTheme(search = '', storage = null) {
  let query = ''
  try {
    query = new URLSearchParams(search).get('theme') || ''
  } catch {
    query = ''
  }
  return normalizeTheme(query) || readStoredTheme(storage)
}
