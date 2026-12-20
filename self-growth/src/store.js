import { computed, reactive, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import { DIMENSIONS } from './dimensions.js'
import { mergeSameIssueBets, splitMultiPeriodBets } from './bets.js'
import { localConfig } from './local-config.js'
import { saveNative, loadNative, clearNative, savePhotosNative, getPhotoNative } from './storage-native.js'
import { removePhotos, releaseAll } from './photos.js'

// APK 里没有 vite 反代，直接走绝对地址，由 CapacitorHttp 原生通道绕开 CORS
const NATIVE = Capacitor.isNativePlatform()
const NATIVE_API_BASE = 'https://api.deepseek.com/v1'

// 存储键（网页版 localStorage / APK 里 SQLite 的表名无关，仅作 kv 标识）
const STORAGE_KEY = 'self-growth.v2'

export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/** 本地时区的 YYYY-MM-DD */
export function dayKey(ts = Date.now()) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function defaultSettings() {
  return {
    unit: 'GV',
    startValue: 0,
    dailyGoal: 20,
    dailySoftCap: 60, // 单日软提示线（体系设计 §3.2）
    sameKindCap: 3, // 同类单日计分次数上限
    useLLM: true,
    // 浏览器走 /llm-proxy（vite 反代），APK 走绝对地址（CapacitorHttp 原生请求）
    apiBase: NATIVE ? NATIVE_API_BASE : localConfig.apiBase || NATIVE_API_BASE,
    apiKey: localConfig.apiKey || '',
    model: localConfig.model || 'deepseek-chat',
    rulebookOverride: '', // 自定义评分规则（空 = 用 public/rulebook.md）
  }
}

function defaultLottery() {
  return {
    v: 4, // 2 = 每天默认一组；3 = 默认「未来 3 期」；4 = 默认「未来 1 期 · 每期 1 注」
    day: '', // 这一批号码的生成日期（YYYY-MM-DD），换天即重出
    game: 'ssq',
    count: 1, // 每天默认只推荐一组，用户可加到 10 注
    strategy: 'balance',
    windowSize: 100,
    groups: { ssq: [], dlt: [] },
    // AI 参与过的评分（当天有效）：{ day, game, summary, main:{n:score}, extra:{n:score}, at }
    ai: null,
    // 已买/已选：多注时用 selectedIndex 指定「当前分析的是哪一注」
    selectedIndex: 0,
    // 大乐透追加投注（+1 元/注，中一/二等奖多拿 80%）—— 用户习惯「一注加倍」，默认开
    append: true,
    // 多期投注：连买几期（1–10），每期各自一组号码 —— 默认 1 期（2026-11-30 从 3 期改回 1 期）
    periods: 1,
    // 当前正在看/分析的是第几期（0 = 本期）
    periodIndex: 0,
    // 已确认购买：{ id, day, game, issue, price, sets:[{main,extra}], confirmedAt, result }
    bets: [],
    // 运行时从 500.com 同步到的新开奖（补在 bundle 快照之上）
    drawCache: { ssq: [], dlt: [] },
  }
}

function normalizeLottery(src) {
  const base = defaultLottery()
  const s = src && typeof src === 'object' ? src : {}
  const clampInt = (v, lo, hi, dflt) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
  }
  const cleanGroups = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((g) => g && Array.isArray(g.main) && Array.isArray(g.extra))
      .map((g, i) => ({
        index: i + 1,
        main: g.main.map(Number).filter(Number.isInteger),
        extra: g.extra.map(Number).filter(Number.isInteger),
        shape: g.shape || null,
        score: Number(g.score) || 0,
      }))
  // 已买记录里的注：号码 + 每注自己的单价/追加/购买日（合并后一张卡里可能混合）
  const cleanSets = (list) =>
    (Array.isArray(list) ? list : [])
      .map((g) => {
        const set = {
          main: (Array.isArray(g?.main) ? g.main : []).map(Number).filter(Number.isInteger),
          extra: (Array.isArray(g?.extra) ? g.extra : []).map(Number).filter(Number.isInteger),
        }
        if (Number(g?.price) > 0) set.price = Number(g.price)
        if (g?.append !== undefined) set.append = Boolean(g.append)
        if (g?.day) set.day = String(g.day)
        // 确认批次（撤销时只回退最新一批）
        if (g?.batch) set.batch = String(g.batch)
        if (Number(g?.at) > 0) set.at = Number(g.at)
        return set
      })
      .filter((g) => g.main.length)
  // v1（默认 5 组）升上来时，把注数与当天号码重置成「一组推荐」
  const migrated = Number(s.v) >= 2
  const vNum = Number(s.v) || 1
  return {
    ...base,
    v: 4,
    day: String(s.day || ''),
    game: s.game === 'dlt' ? 'dlt' : 'ssq',
    // v3 起「每期 1 注」是默认；老数据统一重置一次
    count: migrated && vNum >= 3 ? clampInt(s.count, 1, 10, 1) : 1,
    strategy: ['balance', 'hot', 'cold'].includes(s.strategy) ? s.strategy : 'balance',
    windowSize: [0, 30, 50, 100].includes(Number(s.windowSize)) ? Number(s.windowSize) : 100,
    groups: migrated
      ? { ssq: cleanGroups(s.groups?.ssq), dlt: cleanGroups(s.groups?.dlt) }
      : { ssq: [], dlt: [] },
    ai: migrated && s.ai && typeof s.ai === 'object' ? s.ai : null,
    selectedIndex: Math.max(0, Math.min(9, Math.round(Number(s.selectedIndex) || 0))),
    append: s.append === undefined ? true : Boolean(s.append),
    // v4 起默认 1 期；老数据（v3 及以前）统一重置成 1 期
    periods: vNum >= 4 ? clampInt(s.periods, 1, 10, 1) : 1,
    periodIndex: Math.max(0, Math.min(9, Math.round(Number(s.periodIndex) || 0))),
    // 已买记录：同期多笔合成一张（老数据也在这里合并一次，幂等）
    // 排序：先按确认时间升序，让早买的单子当「容器」，晚间补买的合并进去
    bets: mergeSameIssueBets(
      splitMultiPeriodBets(
      (Array.isArray(s.bets) ? s.bets : [])
        .slice(0, 60)
        .map((b, i) => ({
          id: String(b?.id || `bet-${i}`),
          day: String(b?.day || ''),
          // 全部购买日（预买 + 当天补买）；展示用，day 只保留最早一天
          days: [...new Set([...(Array.isArray(b?.days) ? b.days : []), b?.day].map((d) => String(d || '')).filter(Boolean))],
          game: b?.game === 'dlt' ? 'dlt' : 'ssq',
          issue: String(b?.issue || ''),
          price: Number(b?.price) || 2,
          // 追加标记必须留住，否则重开 App 后一/二等奖不再按 80% 追加结算
          append: Boolean(b?.append),
          sets: cleanSets(b?.sets),
          // 多期投注的每期号码/开奖日必须留住：丢了就退化成「一期、日期=记账日」
          // （2026-11-30 现象：已买卡上「待开奖」左边显示的是记账日 11-30 而不是该期开奖日）
          periods: (Array.isArray(b?.periods) ? b.periods : [])
            .map((p) => ({
              issue: String(p?.issue || b?.issue || ''),
              date: String(p?.date || ''),
              label: String(p?.label || ''),
              sets: cleanSets(p?.sets),
              // 刚确认、还没撤的批次；撤一次就清掉，避免一路撤到老票
              lastBatch: String(p?.lastBatch || ''),
            }))
            .filter((p) => p.issue),
          confirmedAt: Number(b?.confirmedAt) || 0,
          ai: b?.ai && typeof b.ai === 'object' ? b.ai : null,
          result: b?.result && typeof b.result === 'object' ? b.result : null,
          // 每期结算结果按 issue 存（多期票）
          results: b?.results && typeof b.results === 'object' ? b.results : {},
          done: Boolean(b?.done),
        }))
        .filter((b) => b.sets.length)
        .sort((a, b) => a.confirmedAt - b.confirmedAt),
      ),
    )
      .sort((a, b) => b.confirmedAt - a.confirmedAt)
      .slice(0, 60),
    drawCache: {
      // 与 lottery.js 的 SYNC_CACHE_LIMIT 对齐：保留快照之后同步到的每一期
      ssq: Array.isArray(s.drawCache?.ssq) ? s.drawCache.ssq.slice(0, 2000) : [],
      dlt: Array.isArray(s.drawCache?.dlt) ? s.drawCache.dlt.slice(0, 2000) : [],
    },
  }
}

function defaultState() {
  return { version: 2, settings: defaultSettings(), entries: [], lottery: defaultLottery() }
}

function normalize(src) {
  const base = defaultState()
  const s = src && typeof src === 'object' ? src : {}
  const settings = { ...base.settings, ...(s.settings || {}) }

  // 老数据迁移：模型没配过（或还指着方舟默认地址）时，用本地私有配置补上
  if (localConfig.apiKey) {
    if (!settings.apiKey) settings.apiKey = localConfig.apiKey
    if (!settings.model) settings.model = localConfig.model
    if (!settings.apiBase || settings.apiBase.includes('volces')) settings.apiBase = localConfig.apiBase
  }
  // APK 里不能留相对路径（没反代）
  if (NATIVE && (!settings.apiBase || settings.apiBase.startsWith('/'))) settings.apiBase = NATIVE_API_BASE

  return {
    version: 2,
    settings,
    lottery: normalizeLottery(s.lottery),
    entries: (Array.isArray(s.entries) ? s.entries : []).map((e) => ({
      id: e.id || uid(),
      ts: Number(e.ts) || Date.now(),
      text: String(e.text || e.name || ''),
      dimension: DIMENSIONS.some((d) => d.id === e.dimension) ? e.dimension : 'mind',
      kind: String(e.kind || '未归类'),
      base: Number(e.base) || 0,
      challenge: Number(e.challenge) || 1,
      points: Number(e.points) || 0,
      negative: Boolean(e.negative),
      counted: e.counted !== false,
      reason: String(e.reason || ''),
      source: e.source === 'rule' ? 'rule' : 'llm',
      note: String(e.note || ''),
      // 图片只存 id，实体在 SQLite photos 表（见 photos.js）；老数据补空数组
      photoIds: (Array.isArray(e.photoIds) ? e.photoIds : []).map(String).filter(Boolean),
    })),
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultState()
    return normalize(JSON.parse(raw))
  } catch (err) {
    console.warn('[成长账本] 本地数据读取失败，已回退默认数据', err)
    return defaultState()
  }
}

export const state = reactive(load())

/**
 * 双写持久化：localStorage（网页）+ SQLite（APK 原生）。
 * Android WebView 的 localStorage 不可靠（清缓存/系统回收会连数据一起没），
 * 所以原生端以 SQLite 为准：两边都写，启动时从 SQLite 回灌。
 */
export const storageBackend = NATIVE ? 'SQLite + localStorage' : 'localStorage'

let persistTimer = null

function persistNow() {
  clearTimeout(persistTimer)
  persistTimer = null
  let payload
  try {
    payload = JSON.stringify(state)
  } catch (err) {
    console.warn('[成长账本] 序列化失败', err)
    return
  }
  try {
    localStorage.setItem(STORAGE_KEY, payload)
  } catch (err) {
    console.warn('[成长账本] localStorage 保存失败', err)
  }
  if (NATIVE) {
    let snapshot
    try {
      snapshot = JSON.parse(payload) // 避开 reactive proxy 直接进插件
    } catch {
      return
    }
    saveNative(snapshot).catch((err) => console.warn('[成长账本] SQLite 保存失败', err))
  }
}
watch(
  state,
  () => {
    clearTimeout(persistTimer)
    persistTimer = setTimeout(persistNow, 120)
  },
  { deep: true },
)

// 退到后台 / 关页前立即落盘，避免节流窗口内被杀进程丢数据
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', persistNow)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistNow()
  })
  if (NATIVE) window.addEventListener('pause', persistNow)
}

/**
 * 启动时用 SQLite 回灌数据。
 * - APK：原生 SQLite（比 WebView localStorage 可靠，以库为准）
 * - 网页：jeep-sqlite（sql.js WASM + IndexedDB）
 * 取两边更完整的那份，避免首帧旧数据盖掉新数据；库还空就用现有数据播种。
 */
export async function hydrateNative() {
  try {
    const data = await loadNative()
    if (!data) return false
    if (!data.entries.length) {
      persistNow() // 空库（首次升级）：把当前 localStorage 的数据写进去
      return false
    }
    const next = normalize({
      version: 2,
      settings: data.settings || {},
      lottery: data.lottery || state.lottery,
      entries: data.entries,
    })
    if (next.entries.length >= state.entries.length) {
      Object.assign(state, next)
      persistNow()
      return true
    }
    persistNow()
    return false
  } catch (err) {
    console.warn('[成长账本] SQLite 读取失败', err)
    return false
  }
}

// ---------------- 成长值 / 等级 ----------------

const sumPoints = (list) => list.reduce((s, e) => s + (e.counted ? Number(e.points || 0) : 0), 0)

/** 累计成长值（含起始值） */
export const totalValue = computed(
  () => Number(state.settings.startValue || 0) + sumPoints(state.entries),
)

/** 等级曲线（体系设计 §4）：第 n 级所需累计值 = 100 × (n-1) × n / 2 */
export function levelThreshold(n) {
  return (100 * (n - 1) * n) / 2
}

export const level = computed(() => {
  let n = 1
  while (levelThreshold(n + 1) <= totalValue.value) n += 1
  return n
})

export const levelInfo = computed(() => {
  const cur = level.value
  const curBase = levelThreshold(cur)
  const nextAt = levelThreshold(cur + 1)
  const span = nextAt - curBase || 1
  return {
    level: cur,
    curBase,
    nextAt,
    remain: Math.max(0, nextAt - totalValue.value),
    percent: Math.min(100, Math.round(((totalValue.value - curBase) / span) * 100)),
  }
})

// ---------------- 今日 / 连续 / 目标 ----------------

const countedToday = computed(() => state.entries.filter((e) => dayKey(e.ts) === dayKey()))

export const todayValue = computed(() => sumPoints(countedToday.value))
export const todayCount = computed(() => countedToday.value.length)
export const todayNegative = computed(() => countedToday.value.filter((e) => e.negative).length)
export const goalPercent = computed(() => {
  const goal = Number(state.settings.dailyGoal) || 0
  if (goal <= 0) return 0
  return Math.min(100, Math.round((todayValue.value / goal) * 100))
})
export const overSoftCap = computed(
  () => Number(state.settings.dailySoftCap) > 0 && todayValue.value > Number(state.settings.dailySoftCap),
)

/** 连续天数：当天有计分记录才算；今天还没记就从昨天开始数 */
export const streak = computed(() => {
  const days = new Set(
    state.entries.filter((e) => e.counted && e.points > 0).map((e) => dayKey(e.ts)),
  )
  const cursor = new Date()
  cursor.setHours(12, 0, 0, 0)
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1)
  let n = 0
  while (days.has(dayKey(cursor.getTime()))) {
    n += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return n
})

export const activeDays = computed(
  () => new Set(state.entries.filter((e) => e.counted && e.points > 0).map((e) => dayKey(e.ts))).size,
)

/** 最近 N 天（升序，含今天） */
export function recentDays(count = 14) {
  const out = []
  const cursor = new Date()
  cursor.setHours(12, 0, 0, 0)
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(cursor)
    d.setDate(d.getDate() - i)
    const key = dayKey(d.getTime())
    const list = state.entries.filter((e) => dayKey(e.ts) === key)
    out.push({
      key,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      points: sumPoints(list),
      isToday: i === 0,
    })
  }
  return out
}

/** 各维度累计（可限定天数） */
export function dimensionTotals(days = 0) {
  return dimensionTotalsBetween(days > 0 ? Date.now() - days * 24 * 3600 * 1000 : 0, Infinity)
}

/** 各维度累计（指定时间区间，用于「本期 vs 上期」对比） */
export function dimensionTotalsBetween(fromTs, toTs = Infinity) {
  const map = new Map(DIMENSIONS.map((d) => [d.id, 0]))
  for (const e of state.entries) {
    if (!e.counted || e.points <= 0 || e.ts < fromTs || e.ts >= toTs) continue
    map.set(e.dimension, (map.get(e.dimension) || 0) + e.points)
  }
  return DIMENSIONS.map((d) => ({ ...d, points: map.get(d.id) || 0 }))
}

/**
 * 月度账本（像账本一样按天看当月得分）
 * @param {number} year
 * @param {number} month 0-11
 */
export function monthStats(year, month) {
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7 // 周一=0
  const byDay = new Map()
  for (const e of state.entries) {
    const key = dayKey(e.ts)
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key).push(e)
  }

  const days = []
  for (let d = 1; d <= daysInMonth; d += 1) {
    const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const list = byDay.get(key) || []
    const points = sumPoints(list)
    days.push({
      key,
      day: d,
      points,
      count: list.filter((e) => e.counted).length,
      negative: list.filter((e) => e.negative).length,
      isToday: key === dayKey(),
      isFuture: key > dayKey(),
    })
  }

  const scored = days.filter((d) => d.points > 0)
  const total = scored.reduce((s, d) => s + d.points, 0)
  const goal = Number(state.settings.dailyGoal) || 0
  const now = new Date()
  const isCurrentMonth = now.getFullYear() === year && now.getMonth() === month
  const elapsed = isCurrentMonth ? now.getDate() : daysInMonth
  const best = days.reduce((m, d) => (d.points > (m?.points || 0) ? d : m), null)

  return {
    year,
    month,
    days,
    leading: firstWeekday,
    total,
    activeDays: scored.length,
    avg: elapsed > 0 ? Math.round((total / elapsed) * 10) / 10 : 0,
    avgActive: scored.length ? Math.round((total / scored.length) * 10) / 10 : 0,
    best,
    negative: days.reduce((s, d) => s + d.negative, 0),
    goalHit: goal > 0 ? scored.filter((d) => d.points >= goal).length : 0,
    goal,
  }
}

/** 某一天的记录（升序） */
export function entriesOfDay(key) {
  return state.entries.filter((e) => dayKey(e.ts) === key).sort((a, b) => a.ts - b.ts)
}

/** 负向统计：总次数 + 近 30 天次数 */
export const negativeStats = computed(() => {
  const from = Date.now() - 30 * 24 * 3600 * 1000
  const list = state.entries.filter((e) => e.negative)
  return {
    total: list.length,
    recent: list.filter((e) => e.ts >= from).length,
    reasons: list.slice(-5).map((e) => ({ text: e.text, ts: e.ts })),
  }
})

// ---------------- 写入 ----------------

/**
 * 写入一条打分结果（体系设计 §3.2 / §5）
 * draft 来自 scoreWithLLM 或 localScore：{dimension, kind, base, challenge, points, negative, reason, source}
 * photoIds 为可选图片 id 数组（已存进 SQLite photos 表）
 */
export function addScoredEntry(text, draft, photoIds = []) {
  const cap = Math.max(1, Number(state.settings.sameKindCap) || 3)
  const today = dayKey()
  const sameKindToday = state.entries.filter(
    (e) => e.counted && dayKey(e.ts) === today && e.kind === draft.kind,
  ).length
  const counted = !draft.negative && sameKindToday < cap

  const entry = {
    id: uid(),
    ts: Date.now(),
    text,
    dimension: draft.dimension,
    kind: draft.kind,
    base: draft.base,
    challenge: draft.challenge,
    points: draft.negative ? 0 : draft.points,
    negative: Boolean(draft.negative),
    counted,
    reason: draft.reason || '',
    source: draft.source || 'llm',
    note: '',
    photoIds: (photoIds || []).map(String).filter(Boolean),
  }
  state.entries.push(entry)
  return entry
}

export function updateEntry(id, patch) {
  const e = state.entries.find((x) => x.id === id)
  if (!e) return
  Object.assign(e, patch)
}

export function removeEntry(id) {
  const idx = state.entries.findIndex((e) => e.id === id)
  if (idx < 0) return
  const [entry] = state.entries.splice(idx, 1)
  // 连同图片一起删，避免 photos 表变成孤儿垃圾
  if (entry?.photoIds?.length) removePhotos(entry.photoIds).catch(() => {})
}

/** 按日分组（日期倒序，日内倒序） */
export const entriesByDay = computed(() => {
  const groups = new Map()
  for (const e of [...state.entries].sort((a, b) => b.ts - a.ts)) {
    const key = dayKey(e.ts)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(e)
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([key, items]) => ({
      key,
      items,
      points: sumPoints(items),
      negative: items.filter((e) => e.negative).length,
    }))
})

// ---------------- 格式化 ----------------

export function timeOf(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

export function dayLabel(key) {
  const today = dayKey()
  const y = new Date()
  y.setDate(y.getDate() - 1)
  if (key === today) return '今天'
  if (key === dayKey(y.getTime())) return '昨天'
  const [yy, mm, dd] = key.split('-').map(Number)
  const d = new Date(yy, mm - 1, dd)
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  return `${mm}月${dd}日 ${week}`
}

// ---------------- 备份 ----------------

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const s = String(reader.result || '')
      resolve(s.slice(s.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'))
    reader.readAsDataURL(blob)
  })
}

function base64ToBlob(b64, mime) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime || 'image/jpeg' })
}

/**
 * 导出备份（含图片）。
 * 图片以 base64 内嵌到 photos 数组，换机/重装后导入能一并恢复，
 * 代价是文件从几十 KB 涨到几 MB（base64 膨胀 33%）。
 */
export async function exportData() {
  const allIds = state.entries.flatMap((e) => e.photoIds || [])
  const photos = []
  for (const id of allIds) {
    const p = await getPhotoNative(id).catch(() => null)
    if (!p) continue
    try {
      photos.push({
        id,
        entryId: p.entryId,
        mime: p.mime,
        w: p.w,
        h: p.h,
        data: await blobToBase64(p.blob),
      })
    } catch (err) {
      console.warn('[成长账本] 导出图片失败，已跳过', id, err)
    }
  }

  const payload = { ...JSON.parse(JSON.stringify(state)), photos }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `成长账本-${dayKey()}.json`
  a.click()
  URL.revokeObjectURL(url)
}

export async function importData(text) {
  const parsed = JSON.parse(text)
  if (!parsed || !Array.isArray(parsed.entries)) throw new Error('文件格式不对：缺少 entries 数组')

  // 先把图片写回 SQLite，再换 state（否则首帧渲染会读不到图）
  if (Array.isArray(parsed.photos) && parsed.photos.length) {
    const items = parsed.photos
      .filter((p) => p?.id && p?.data)
      .map((p, i) => ({
        id: String(p.id),
        entryId: String(p.entryId || ''),
        mime: p.mime || 'image/jpeg',
        w: Number(p.w) || 0,
        h: Number(p.h) || 0,
        ts: Date.now() + i,
        blob: base64ToBlob(p.data, p.mime),
      }))
    if (items.length) await savePhotosNative(items)
  }

  releaseAll()
  Object.assign(state, normalize(parsed))
}

export function resetAll() {
  localStorage.removeItem(STORAGE_KEY)
  if (NATIVE) clearNative().catch(() => {})
  releaseAll()
  Object.assign(state, defaultState())
}
