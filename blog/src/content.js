/**
 * 站点内容加载：
 *   1) 优先请求 /api/site（dev / preview / 生产服务器）—— 每次都是实时扫描 notes/ 的结果，
 *      再用 /api/events（SSE）订阅文件变动，实现「改了 md / 加了文件夹，页面马上跟着变」。
 *   2) 请求不到（例如把 dist/ 丢到纯静态托管）→ 退回构建时的 dist/content.json 快照。
 */
import { ref, shallowRef } from 'vue'

const EMPTY_TREE = { type: 'dir', name: 'notes', path: '', children: [] }

export const site = shallowRef({
  generatedAt: '',
  rootName: 'notes',
  total: 0,
  tree: EMPTY_TREE,
  docs: {},
  recent: [],
})

/** 'loading' | 'live' | 'snapshot' | 'error' */
export const mode = ref('loading')
export const errorMessage = ref('')
export const lastSyncAt = ref(null)

function normalizeSite(data) {
  if (!data || typeof data !== 'object' || !data.tree || !data.docs) return null
  return {
    generatedAt: data.generatedAt || '',
    rootName: data.rootName || 'notes',
    total: Number(data.total) || Object.keys(data.docs).length,
    tree: data.tree.type === 'dir' ? data.tree : EMPTY_TREE,
    docs: data.docs,
    recent: Array.isArray(data.recent) ? data.recent : Object.keys(data.docs),
  }
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const data = await res.json()
    return normalizeSite(data)
  } catch {
    return null
  }
}

/** 首次加载：先试实时 API，再退回静态快照。 */
export async function loadSite() {
  const live = await fetchJson('/api/site')
  if (live) {
    site.value = live
    mode.value = 'live'
    errorMessage.value = ''
    lastSyncAt.value = new Date()
    return mode.value
  }
  const snapshot = await fetchJson('./content.json')
  if (snapshot) {
    site.value = snapshot
    mode.value = 'snapshot'
    errorMessage.value = ''
    lastSyncAt.value = new Date()
    return mode.value
  }
  mode.value = 'error'
  errorMessage.value = '读取不到内容：/api/site 与 content.json 都不可用。'
  return mode.value
}

/** 重新拉取实时内容（SSE 推送 / 窗口回到前台时调用）。失败时保留旧内容。 */
export async function refreshSite() {
  if (mode.value !== 'live') return false
  const live = await fetchJson('/api/site')
  if (!live) return false
  site.value = live
  lastSyncAt.value = new Date()
  return true
}

/**
 * 订阅实时更新。
 * @param {() => void} [onChange] 内容更新后回调（用于提示「已同步」）
 * @returns {() => void} 取消订阅
 */
export function subscribeSiteChanges(onChange) {
  if (typeof EventSource === 'undefined') return () => {}
  let source = null
  try {
    source = new EventSource('/api/events')
  } catch {
    return () => {}
  }

  let disposed = false
  const handleChange = async () => {
    const ok = await refreshSite()
    if (ok && !disposed) onChange?.()
  }

  source.addEventListener('change', handleChange)
  // 重连成功后会重新收到 ready，也顺手对一次，防止断线期间漏掉改动
  source.addEventListener('ready', () => {
    if (source.__seenReady) handleChange()
    else source.__seenReady = true
  })
  source.onerror = () => {
    // EventSource 自带重连，这里不用管
  }

  return () => {
    disposed = true
    try {
      source.close()
    } catch {
      /* ignore */
    }
  }
}
