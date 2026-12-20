/**
 * 今日百万 · 号码模型
 * ---------------------------------------------------------------
 * 数据：src/data/lottery-history.json（tools/fetch-lottery.mjs 抓 500.com 全量历史，
 *       双色球 3534 期 / 大乐透 2954 期，随构建打进 bundle，运行时不联网）。
 *
 * 做什么：把历史开奖拆成「频次 / 遗漏 / 趋势」三类特征 → 打分 →
 *       归一化成**模型估计概率**（向量和恒为 1）→ 按权重不放回抽样出号码。
 *       AI（DeepSeek）可选：让模型给一组 0–100 的号码评分，与统计分数混合。
 *
 * 不做什么：不改变任何一注的真实中奖概率——每一注号码被开出的概率恒等，
 *       这里输出的是「模型认为哪个号更可能被选中」的估计值，供娱乐参考。
 */
import { ref } from 'vue'
import { Capacitor } from '@capacitor/core'
import history from './data/lottery-history.json'

export const GAMES = {
  ssq: {
    id: 'ssq',
    name: '双色球',
    main: { min: 1, max: 33, count: 6, label: '红球' },
    extra: { min: 1, max: 16, count: 1, label: '蓝球' },
    price: 2,
    drawDays: [0, 2, 4], // 周日 / 周二 / 周四
    drawTime: '21:15',
    jackpotOdds: '1 / 17,721,088',
    zones: [
      [1, 11],
      [12, 22],
      [23, 33],
    ],
  },
  dlt: {
    id: 'dlt',
    name: '大乐透',
    main: { min: 1, max: 35, count: 5, label: '前区' },
    extra: { min: 1, max: 12, count: 2, label: '后区' },
    price: 2, // 基本投注 2 元/注
    // 追加投注：+1 元/注，只对浮动奖（一、二等奖）加发 80%（2019 新规）
    append: { price: 1, bonusRate: 0.8, levels: ['一等奖', '二等奖'], note: '中一/二等奖多拿 80%' },
    drawDays: [1, 3, 6], // 周一 / 周三 / 周六
    drawTime: '21:25',
    jackpotOdds: '1 / 21,425,712',
    zones: [
      [1, 12],
      [13, 24],
      [25, 35],
    ],
  },
}

export const WINDOWS = [
  { value: 30, label: '近30' },
  { value: 50, label: '近50' },
  { value: 100, label: '近100' },
  { value: 0, label: '全部' },
]

export const STRATEGIES = {
  balance: { label: '均衡', hot: 0.45, cold: 0.35, desc: '频次与遗漏各占一半' },
  hot: { label: '追热', hot: 0.9, cold: 0.12, desc: '偏向近期高频号' },
  cold: { label: '回补', hot: 0.12, cold: 0.9, desc: '偏向长期未出号' },
}

export const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六']
const WEEK_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// ---------------------------------------------------------------
// 历史数据（按需反转成「新→旧」，缓存一次）
// ---------------------------------------------------------------
const DRAW_CACHE = new Map()
// 运行时同步到的开奖（快照里没有的新期），按 gameId 存
const EXTRA = new Map()
// 运行时同步缓存保留上限：要能持续覆盖「快照之后每一期」，不能只留最近 60 期
// （否则拉长到 60 期以后再同步，旧同步期会被裁掉，中间断档）
export const SYNC_CACHE_LIMIT = 2000
// 这两个是模块级缓存、Vue 看不见 —— 用版本号把「同步到新开奖」这件事暴露给 computed 依赖
export const drawRevision = ref(0)

export function drawsOf(gameId) {
  if (!DRAW_CACHE.has(gameId)) {
    const raw = history?.[gameId]?.draws || []
    const map = new Map()
    for (const [issue, date, main, extra, pool] of raw) {
      map.set(String(issue), {
        issue: String(issue),
        date: String(date),
        main: main.slice(),
        extra: extra.slice(),
        // 奖池奖金（开奖后公布，元）；老快照没有这列就是 null
        pool: Number(pool) > 0 ? Number(pool) : null,
      })
    }
    // 运行时补进来的新开奖（500.com 同步）盖在快照之上；同步数据没带奖池就沿用快照的
    for (const d of EXTRA.get(gameId) || []) {
      const prev = map.get(d.issue)
      map.set(d.issue, { ...prev, ...d, pool: d.pool != null ? d.pool : prev?.pool ?? null })
    }
    const list = [...map.values()].sort((a, b) => Number(b.issue) - Number(a.issue)) // 新 → 旧
    DRAW_CACHE.set(gameId, list)
  }
  return DRAW_CACHE.get(gameId)
}

export function historyMeta() {
  return { generatedAt: history?.generatedAt || '', ...(history || {}) }
}

// ---------------------------------------------------------------
// 统计特征
// ---------------------------------------------------------------
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

function pad2(n) {
  return String(n).padStart(2, '0')
}

function numberStats(cfg, win) {
  const span = cfg.max - cfg.min + 1
  const p = cfg.count / span
  const draws = win.length
  const expected = draws * p
  const sd = Math.sqrt(draws * p * (1 - p)) || 1

  const freq = new Map()
  const freq10 = new Map()
  const freq30 = new Map()
  const lastSeen = new Map() // 距最新一期的期数（0 = 最新期开出）
  const gaps = new Map() // 每个号在一段区间内出现过的位置，用来算最大遗漏

  win.forEach((draw, i) => {
    for (const n of draw) {
      freq.set(n, (freq.get(n) || 0) + 1)
      if (i < 10) freq10.set(n, (freq10.get(n) || 0) + 1)
      if (i < 30) freq30.set(n, (freq30.get(n) || 0) + 1)
      if (!lastSeen.has(n)) lastSeen.set(n, i)
      if (!gaps.has(n)) gaps.set(n, [])
      gaps.get(n).push(i)
    }
  })

  const rows = []
  for (let n = cfg.min; n <= cfg.max; n += 1) {
    const f = freq.get(n) || 0
    const omit = lastSeen.has(n) ? lastSeen.get(n) : draws
    // 最大遗漏：相邻出现位置的间隔（含最新一期之后到现在的尾巴）
    const pos = [...(gaps.get(n) || []), -1].sort((a, b) => b - a) // 新→旧
    let maxOmit = omit
    for (let i = 1; i < pos.length; i += 1) {
      const gap = pos[i - 1] - pos[i] - 1
      if (gap > maxOmit) maxOmit = gap
    }
    if (pos.length > 1) {
      const tail = draws - 1 - pos[pos.length - 2]
      if (tail > maxOmit) maxOmit = tail
    }
    const avgOmit = f ? draws / f : draws
    const expectedGap = span / cfg.count
    rows.push({
      n,
      freq: f,
      rate: draws ? f / draws : 0,
      z: (f - expected) / sd,
      omit,
      avgOmit,
      maxOmit,
      // >1：比理论间隔更久没出（回补压力大）；<1：刚出过
      omitRatio: avgOmit ? omit / avgOmit : 1,
      freq10: freq10.get(n) || 0,
      freq30: freq30.get(n) || 0,
      // 近期走势：近 10 期出现率 vs 窗口期望率
      trend: draws >= 10 ? clamp(((freq10.get(n) || 0) / 10 - p) / p, -2, 2) : 0,
      heat: f >= expected * 1.5 ? 'hot' : f <= expected * 0.5 ? 'cold' : 'warm',
    })
  }
  const expectedGap = span / cfg.count
  return { cfg, draws, expected, sd, avgGap: expectedGap, rows }
}

function percentile(list, q) {
  if (!list.length) return 0
  const sorted = [...list].sort((a, b) => a - b)
  const idx = clamp(Math.round((sorted.length - 1) * q), 0, sorted.length - 1)
  return sorted[idx]
}

/** 近 windowSize 期的完整统计快照 */
export function computeStats(gameId, windowSize = 100) {
  const game = GAMES[gameId]
  const all = drawsOf(gameId)
  const size = windowSize && windowSize < all.length ? windowSize : all.length
  const win = all.slice(0, size)
  const main = numberStats(
    game.main,
    win.map((d) => d.main),
  )
  const extra = numberStats(
    game.extra,
    win.map((d) => d.extra),
  )

  const sums = win.map((d) => d.main.reduce((a, b) => a + b, 0))
  const odds = win.map((d) => d.main.filter((n) => n % 2 === 1).length)
  const shape = {
    sumLo: percentile(sums, 0.1),
    sumHi: percentile(sums, 0.9),
    sumMean: sums.length ? Math.round(sums.reduce((a, b) => a + b, 0) / sums.length) : 0,
    // 奇偶按历史 15–85% 区间收口；6 个号时至少 2 奇，免得整天出 1:5 这种极端形状
    oddLo: clamp(
      Math.max(game.main.count >= 6 ? 2 : 1, percentile(odds, 0.15)),
      1,
      game.main.count - 1,
    ),
    oddHi: clamp(
      Math.min(game.main.count - 1, percentile(odds, 0.85)),
      1,
      game.main.count - 1,
    ),
  }
  if (shape.oddHi < shape.oddLo) shape.oddHi = shape.oddLo

  return {
    game: gameId,
    window: size,
    total: all.length,
    last: all[0] || null,
    prev: all[1] || null,
    main,
    extra,
    shape,
  }
}

// ---------------------------------------------------------------
// 模型打分 → 估计概率
// ---------------------------------------------------------------

/**
 * 统计分数（越大越"可能"，不等于真实概率）
 * 数字以 z 分数与遗漏比为主，AI 打分（0–100）按 aiWeight 混入。
 */
export function modelScores(stats, { strategy = 'balance', aiScores = null, aiWeight = 0.6 } = {}) {
  const s = STRATEGIES[strategy] || STRATEGIES.balance
  const aiNorm = aiStandardize(stats.main, stats.extra, aiScores)

  const scoreRows = (block, side) => {
    const ai = aiNorm[side]
    return block.rows.map((r) => {
      let score = 1 + s.hot * clamp(r.z, -2.5, 2.5) + s.cold * clamp(r.omitRatio - 1, -2, 3)
      if (ai && ai.has(r.n)) score += aiWeight * ai.get(r.n)
      return { ...r, score }
    })
  }

  const main = scoreRows(stats.main, 'main')
  const extra = scoreRows(stats.extra, 'extra')

  // softmax → 占总份额的模型估计概率（每侧各自归一化到 1）
  // TEMPER 把差距压平一些：不压的话最高分会吃掉 20%+ 份额，5 注里 4 注都带同一个号
  const TEMPER = 0.5
  const toShare = (rows) => {
    const exps = rows.map((r) => Math.exp(clamp((r.score - 1) * TEMPER, -4, 4)))
    const sum = exps.reduce((a, b) => a + b, 0) || 1
    return rows.map((r, i) => ({ ...r, share: exps[i] / sum }))
  }

  const mainRows = toShare(main).sort((a, b) => b.share - a.share)
  const extraRows = toShare(extra).sort((a, b) => b.share - a.share)
  return { strategy, main: mainRows, extra: extraRows, aiUsed: Boolean(aiNorm.used) }
}

/** AI 的 0–100 分数标准化成 z（相对本侧均值），缺号不参与 */
function aiStandardize(mainBlock, extraBlock, aiScores) {
  const out = { used: false }
  if (!aiScores || typeof aiScores !== 'object') return out
  for (const [side, block] of [
    ['main', mainBlock],
    ['extra', extraBlock],
  ]) {
    const pairs = block.rows
      .map((r) => [r.n, Number(aiScores[r.n])])
      .filter(([, v]) => Number.isFinite(v) && v >= 0 && v <= 100)
    if (pairs.length < Math.ceil(block.rows.length / 2)) continue
    const values = pairs.map(([, v]) => v)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length) || 1
    const map = new Map(pairs.map(([n, v]) => [n, clamp((v - mean) / sd, -2.5, 2.5)]))
    out[side] = map
    out.used = true
  }
  return out
}

// ---------------------------------------------------------------
// 抽样 + 形态过滤
// ---------------------------------------------------------------
const rnd = () => Math.random()

/** Efraimidis–Spirakis：按权重不放回抽 k 个 */
function sampleByWeight(pool, weightOf, k) {
  const keyed = pool.map((n) => ({ n, key: rnd() ** (1 / Math.max(weightOf(n), 1e-6)) }))
  keyed.sort((a, b) => b.key - a.key)
  return keyed
    .slice(0, k)
    .map((x) => x.n)
    .sort((a, b) => a - b)
}

function zoneCounts(numbers, zones) {
  return zones.map(([lo, hi]) => numbers.filter((n) => n >= lo && n <= hi).length)
}

function consecutivePairs(numbers) {
  let pairs = 0
  for (let i = 1; i < numbers.length; i += 1) {
    if (numbers[i] === numbers[i - 1] + 1) pairs += 1
  }
  return pairs
}

function overlap(a, b) {
  const set = new Set(b)
  return a.filter((n) => set.has(n)).length
}

/** 形态过滤；level 越大越松（0 最严，3 只保证格式合法） */
function passesShape(set, game, stats, lastMain, level) {
  const main = set.main
  const count = game.main.count
  const sum = main.reduce((a, b) => a + b, 0)
  const odd = main.filter((n) => n % 2 === 1).length
  const mid = (game.main.max + game.main.min) / 2
  const big = main.filter((n) => n > mid).length

  if (level < 2) {
    if (sum < stats.shape.sumLo || sum > stats.shape.sumHi) return false
    const lo = Math.min(stats.shape.oddLo, stats.shape.oddHi)
    const hi = Math.max(stats.shape.oddLo, stats.shape.oddHi)
    if (odd < lo || odd > hi) return false
  }
  if (level < 3) {
    const zones = zoneCounts(main, game.zones)
    if (zones.some((c) => c === 0)) return false
    if (zones.some((c) => c > Math.ceil(count / 2))) return false
    if (consecutivePairs(main) > 1) return false
  }
  if (level < 1) {
    if (big < 1 || big > count - 1) return false
    if (lastMain && overlap(main, lastMain) > 2) return false
  }
  if (level < 2 && lastMain && overlap(main, lastMain) > 3) return false
  return true
}

export function describeSet(set, game, stats, lastMain) {
  const main = set.main
  const count = game.main.count
  const sum = main.reduce((a, b) => a + b, 0)
  const odd = main.filter((n) => n % 2 === 1).length
  const zones = zoneCounts(main, game.zones)
  const pairs = consecutivePairs(main)
  return {
    sum,
    odd: `${odd}:${count - odd}`,
    zones: zones.join(':'),
    pairs,
    repeat: lastMain ? overlap(main, lastMain) : null,
    inRange: sum >= stats.shape.sumLo && sum <= stats.shape.sumHi,
  }
}

/** 每期开奖与一组号码的中奖情况（只做展示，不涉及金额） */
export function hitInfo(set, draw, game) {
  if (!draw) return null
  const mainHit = overlap(set.main, draw.main)
  const extraHit = overlap(set.extra, draw.extra)
  return { mainHit, extraHit, full: mainHit === game.main.count && extraHit === game.extra.count }
}

const MAX_TRIES_PER_GROUP = 600

/**
 * 生成 count 注。
 * 每侧按模型份额加权抽样，尽量满足形态约束，并保证注与注之间有差异。
 */
/**
 * 未来 N 期（含最近一期）的期号与开奖日期，用于「多期投注」。
 * 期号按「上一期 + i」推，跨年时按当年 150 期左右估算翻年到下一年的 001。
 */
export function upcomingPeriods(gameId, count = 1, now = new Date()) {
  const game = GAMES[gameId]
  const latest = drawsOf(gameId)[0]
  if (!latest) return []
  const n = Math.max(1, Math.min(10, Math.round(Number(count) || 1)))
  const nextIssueNo = (prev) => {
    const year = Math.floor(prev / 1000)
    const seq = prev % 1000
    return seq >= 150 ? (year + 1) * 1000 + 1 : prev + 1
  }

  const out = []
  let issue = Number(latest.issue) || 0
  let cursor = new Date(now)
  while (out.length < n) {
    // 找 cursor 之后最近的开奖日
    let found = null
    for (let offset = 0; offset < 14 && !found; offset += 1) {
      const d = new Date(cursor)
      d.setDate(d.getDate() + offset)
      if (!game.drawDays.includes(d.getDay())) continue
      const [hh, mm] = game.drawTime.split(':').map(Number)
      const at = new Date(d)
      at.setHours(hh, mm, 0, 0)
      if (out.length === 0 && offset === 0 && at.getTime() <= now.getTime()) continue // 今天已开奖 → 从下一期算
      if (offset === 0 && out.length > 0) continue
      found = at
    }
    if (!found) break
    issue = nextIssueNo(issue)
    const p = (x) => String(x).padStart(2, '0')
    out.push({
      issue: String(issue),
      date: `${found.getFullYear()}-${p(found.getMonth() + 1)}-${p(found.getDate())}`,
      label: `${p(found.getMonth() + 1)}/${p(found.getDate())} 周${DAY_NAMES[found.getDay()]}`,
    })
    cursor = new Date(found.getTime() + 60 * 60 * 1000)
  }
  return out
}

/**
 * 「本周常规」：本周还剩几期（含今天未过的），给一键套用用。
 * 用户习惯：一周买两种各 1 注 —— 双色球 3 期 × 2 元 = 6，大乐透 3 期 × 3 元（含追加）= 9，共 15 元。
 */
export function weekPlan(now = new Date(), { append = true, skip = {} } = {}) {
  const out = {}
  const end = new Date(now)
  end.setDate(end.getDate() + (7 - ((now.getDay() + 6) % 7) - 1)) // 本周日
  end.setHours(23, 59, 59, 999)
  for (const game of Object.values(GAMES)) {
    const skipSet = new Set((skip[game.id] || []).map(String))
    const list = upcomingPeriods(game.id, 12, now)
    let periods = 0
    for (const p of list) {
      const at = new Date(`${p.date}T${game.drawTime}:00`)
      if (Number.isNaN(at.getTime())) continue
      if (at.getTime() > end.getTime()) break
      if (skipSet.has(String(p.issue))) continue // 已经买过的期次不再算
      periods += 1
    }
    const unit = game.price + (game.append && append ? game.append.price : 0)
    out[game.id] = { periods, unit, cost: periods * unit }
  }
  return out
}

/** 推荐用的小号池大小：份额前 N 名（2026-11-30 起推荐只从池内抽，保证"推荐号"贴合概率榜） */
export function candidatePool(game, total) {
  return Math.max(game.main.count * 3, Math.ceil(total * 0.55))
}

export function generateGroups(stats, model, { count = 1, gameId } = {}) {
  const game = GAMES[gameId || stats.game]
  const lastMain = stats.last?.main || null
  // 只在「份额前列」里抽：号码池放大到全部 33/35 时，随机结果常与概率榜前 8 一个都不重合，
  // 用户看到的就是「推荐注和模型概率对不上」（2026-11-30 反馈）。
  const poolSize = candidatePool(game, model.main.length)
  const mainTop = model.main.slice(0, poolSize)
  const mainPool = mainTop.map((r) => r.n)
  const mainShare = new Map(model.main.map((r) => [r.n, r.share]))
  // 池内再按 share^1.6 加权：让高份额号在推荐里更显眼，低份额号仍有机会
  const mainWeight = new Map(model.main.map((r) => [r.n, r.share ** 1.6]))
  const extraPoolSize = Math.max(game.extra.count * 3, Math.ceil(model.extra.length * 0.6))
  const extraPool = model.extra.slice(0, extraPoolSize).map((r) => r.n)
  const extraShare = new Map(model.extra.map((r) => [r.n, r.share]))
  const extraWeight = new Map(model.extra.map((r) => [r.n, r.share ** 1.4]))
  const top8 = new Set(model.main.slice(0, 8).map((r) => r.n))

  const groups = []
  const usedKeys = new Set()

  for (let g = 0; g < count; g += 1) {
    let picked = null
    for (let tryIdx = 0; tryIdx < MAX_TRIES_PER_GROUP; tryIdx += 1) {
      const level = tryIdx < 180 ? 0 : tryIdx < 320 ? 1 : tryIdx < 460 ? 2 : 3
      const main = sampleByWeight(mainPool, (n) => mainWeight.get(n) || 0.01, game.main.count)
      const extra =
        game.extra.count === 1
          ? sampleByWeight(extraPool, (n) => extraWeight.get(n) || 0.01, 1)
          : sampleByWeight(extraPool, (n) => extraWeight.get(n) || 0.01, game.extra.count)
      const key = `${main.join(',')}|${extra.join(',')}`
      if (usedKeys.has(key)) continue
      if (!passesShape({ main, extra }, game, stats, lastMain, level)) continue
      const maxOverlap = level >= 2 ? game.main.count - 1 : Math.max(2, game.main.count - 3)
      if (groups.some((x) => overlap(x.main, main) > maxOverlap)) continue
      picked = { main, extra }
      break
    }
    if (!picked) {
      // 兜底：纯随机（仍保证不重复、不岔出范围）
      for (let i = 0; i < 400 && !picked; i += 1) {
        const main = sampleByWeight(
          Array.from({ length: game.main.max - game.main.min + 1 }, (_, i2) => game.main.min + i2),
          () => 1,
          game.main.count,
        )
        const extra = sampleByWeight(
          Array.from({ length: game.extra.max - game.extra.min + 1 }, (_, i2) => game.extra.min + i2),
          () => 1,
          game.extra.count,
        )
        const key = `${main.join(',')}|${extra.join(',')}`
        if (usedKeys.has(key)) continue
        picked = { main, extra }
      }
    }
    usedKeys.add(`${picked.main.join(',')}|${picked.extra.join(',')}`)
    groups.push({
      index: g + 1,
      main: picked.main,
      extra: picked.extra,
      shape: describeSet(picked, game, stats, lastMain),
      // 展示用：本注主区号码里落在概率榜前 8 的个数
      topHits: picked.main.filter((n) => top8.has(n)).length,
      score: avgScore(picked.main, mainShare),
    })
  }
  return groups
}

function avgScore(numbers, weights) {
  const list = numbers.map((n) => weights.get(n) || 0).sort((a, b) => b - a)
  if (!list.length) return 0
  return list.reduce((a, b) => a + b, 0) / list.length
}

// ---------------------------------------------------------------
// 文案（本地）
// ---------------------------------------------------------------
export function localNotes(stats, model, groups, gameId) {
  const game = GAMES[gameId || stats.game]
  const hot = model.main.slice(0, 3)
  const cold = [...stats.main.rows].sort((a, b) => b.omit - a.omit).slice(0, 3)
  const notes = []
  notes.push(
    `近 ${stats.window} 期${game.main.label}模型份额最高：${hot
      .map((r) => `${pad2(r.n)}（${(r.share * 100).toFixed(1)}%）`)
      .join('、')}；遗漏最久：${cold.map((r) => `${pad2(r.n)}（${r.omit} 期）`).join('、')}。`,
  )
  if (groups.length) {
    const lo = Math.min(...groups.map((g) => g.shape.sum))
    const hi = Math.max(...groups.map((g) => g.shape.sum))
    const odd = groups.map((g) => g.shape.odd)
    notes.push(
      `${groups.length} 注${game.main.label}和值 ${lo}–${hi}（历史 10–90% 区间 ${stats.shape.sumLo}–${stats.shape.sumHi}），奇偶 ${[...new Set(odd)].join(' / ')}。`,
    )
  }
  return notes
}

// ---------------------------------------------------------------
// AI 分析（可选）：让模型给每个号 0–100 分 + 一段解读
// ---------------------------------------------------------------
export class LotteryAIError extends Error {}

function parseJsonLoose(text) {
  const raw = String(text || '').trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new LotteryAIError('模型没有返回 JSON')
  return JSON.parse(body.slice(start, end + 1))
}

export function buildAIMessages(gameId, stats, model) {
  const game = GAMES[gameId]
  const compact = (block, label) => {
    const rows = block.rows
      .slice()
      .sort((a, b) => a.n - b.n)
      .map((r) => `${pad2(r.n)}:频次${r.freq}/遗漏${r.omit}/近10期${r.freq10}`)
      .join('\n')
    return `${label}（近${block.draws}期）\n${rows}`
  }
  const recent = drawsOf(gameId)
    .slice(0, 20)
    .map((d) => `${d.issue} ${d.main.map(pad2).join(' ')} + ${d.extra.map(pad2).join(' ')}`)
    .join('\n')

  const system = [
    '你是彩票历史数据分析助手，负责把历史开奖数据转成"模型估计分数"，供娱乐参考。',
    `玩法：${game.name}（${game.main.label} ${game.main.count}/${game.main.min}-${game.main.max}，${game.extra.label} ${game.extra.count}/${game.extra.min}-${game.extra.max}）。`,
    '要求：',
    '1. 依据给出的频次、遗漏、近 10 期表现，给每个号码一个 0–100 的"模型估计分"，分越高表示模型认为下期更可能被选中。',
    '2. 必须覆盖全部号码，不要遗漏；分数要有区分度（不要全给同一个数）。',
    '3. 不得声称能保证中奖或提高中奖概率；summary 只描述数据特征与选号倾向。',
    '4. 只输出 JSON，不要任何解释性文字或 Markdown 围栏。',
    '格式：{"scores":{"1":72,"2":45,...},"summary":"3–4 句中文解读","hot":[1,5,9],"cold":[7,20]}',
  ].join('\n')

  const user = [
    compact(stats.main, `${game.main.label}统计`),
    compact(stats.extra, `${game.extra.label}统计`),
    `最近 20 期：\n${recent}`,
    `当前统计模型给出的份额前三：${model.main
      .slice(0, 3)
      .map((r) => `${pad2(r.n)}=${(r.share * 100).toFixed(1)}%`)
      .join('，')}`,
    '请给分。',
  ].join('\n\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/**
 * 让模型**针对某一注具体号码**给解读（2026-11-30 用户口径：
 * 「模型概率和 AI 分析应该分析的是今日推荐的一组号码」）。
 * 与 analyzeWithLLM 的分工：那个出「每个号的分数」（会改号码），这个只解释这一注，不改号。
 */
export function buildExplainMessages(gameId, stats, model, group) {
  const game = GAMES[gameId]
  const rankOf = new Map(model.main.map((r, i) => [r.n, i + 1]))
  const shareOf = new Map(model.main.map((r) => [r.n, r.share]))
  const extraRank = new Map(model.extra.map((r, i) => [r.n, i + 1]))
  const extraShare = new Map(model.extra.map((r) => [r.n, r.share]))

  const detail = (n) => {
    const row = stats.main.rows.find((r) => r.n === n)
    return `第${String(n).padStart(2, '0')}：模型份额 ${((shareOf.get(n) || 0) * 100).toFixed(1)}%（排第 ${rankOf.get(n)}/${stats.main.rows.length}），近${stats.window}期出现 ${row?.freq ?? '?'} 次（${row?.heat === 'hot' ? '热号' : row?.heat === 'cold' ? '冷号' : '温号'}），当前遗漏 ${row?.omit ?? '?'} 期`
  }
  const extraDetail = (n) =>
    `${String(n).padStart(2, '0')}：份额 ${((extraShare.get(n) || 0) * 100).toFixed(1)}%（排第 ${extraRank.get(n)}/${stats.extra.rows.length}）`

  const summaryLine = `${game.main.label} ${group.main.map(pad2).join(' ')} ＋ ${game.extra.label} ${group.extra.map(pad2).join(' ')}`
  const hitStats = stats.last
    ? `与上期(${stats.last.issue}) 重号 ${overlap(group.main, stats.last.main)} 个`
    : ''

  const system = [
    '你是彩票数据分析助手。用户会给你**一注已经生成好的号码**及其每个号的统计特征。',
    '请只针对这一注写 3–4 句中文解读，覆盖：',
    '1) 这一注的号码构成（有几个热号/冷号、和值落在历史什么区间、三区与奇偶是否均衡）；',
    '2) 与统计模型的关系（这些号在份额排序里大致处于什么位置，是否集中在头部还是覆盖了中段）；',
    '3) 风险提示（这种组合的历史出现频率大概如何）。',
    '禁止：预测下期开奖、声称能提高中奖率、编造不存在的统计。不要复述每个号的完整数据（用户已能看到）。只输出纯文本，不要 Markdown。',
  ].join('\n')

  const user = [
    `玩法：${game.name}；统计窗口：近 ${stats.window} 期（共 ${stats.total} 期）。`,
    `待解读的一注：${summaryLine}。${hitStats}`,
    `${game.main.label}逐号：`,
    group.main.map(detail).join('\n'),
    `${game.extra.label}逐号：`,
    group.extra.map(extraDetail).join('\n'),
    `该注在模型里的份额合计：${((group.main.reduce((a, n) => a + (shareOf.get(n) || 0), 0)) * 100).toFixed(1)}%，平均排名 ${(
      group.main.reduce((a, n) => a + (rankOf.get(n) || 0), 0) / group.main.length
    ).toFixed(1)}。`,
  ].join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export async function explainGroupWithLLM({ gameId, stats, model, group, settings, timeout = 30000 }) {
  const base = String(settings?.apiBase || '').replace(/\/+$/, '')
  const key = String(settings?.apiKey || '').trim()
  const modelName = String(settings?.model || '').trim()
  if (!base || !key || !modelName) throw new LotteryAIError('未配置模型（apiBase / apiKey / model）')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: modelName,
        temperature: 0.5,
        messages: buildExplainMessages(gameId, stats, model, group),
      }),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new LotteryAIError(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 120)}` : ''}`)
    }
    const data = await res.json()
    const content = data?.choices?.[0]?.message?.content
    if (!content) throw new LotteryAIError('模型没有返回内容')
    return { summary: String(content).replace(/^```[\s\S]*?```$/g, '').trim(), model: modelName }
  } catch (err) {
    if (err.name === 'AbortError') throw new LotteryAIError('模型响应超时')
    if (err instanceof LotteryAIError) throw err
    throw new LotteryAIError(err?.message || '请求失败（可能是 CORS 或网络问题）')
  } finally {
    clearTimeout(timer)
  }
}

/** 一注号码的「签名」，用来判断 AI 解读是不是针对这一注（变了就标过期） */
export function groupSignature(group) {
  return `${(group?.main || []).join(',')}|${(group?.extra || []).join(',')}`
}

export async function analyzeWithLLM({ gameId, stats, model, settings, timeout = 30000 }) {
  const base = String(settings?.apiBase || '').replace(/\/+$/, '')
  const key = String(settings?.apiKey || '').trim()
  const modelName = String(settings?.model || '').trim()
  if (!base || !key || !modelName) throw new LotteryAIError('未配置模型（apiBase / apiKey / model）')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: modelName,
        temperature: 0.35,
        messages: buildAIMessages(gameId, stats, model),
      }),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new LotteryAIError(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 120)}` : ''}`)
    }
    const data = await res.json()
    const content = data?.choices?.[0]?.message?.content
    if (!content) throw new LotteryAIError('模型没有返回内容')
    const parsed = parseJsonLoose(content)
    const game = GAMES[gameId]
    const scores = {}
    for (const [k, v] of Object.entries(parsed.scores || {})) {
      const n = Number(k)
      const val = Number(v)
      if (Number.isInteger(n) && n >= game.main.min && n <= game.main.max) scores[n] = clamp(val, 0, 100)
      if (Number.isInteger(n) && n >= game.extra.min && n <= game.extra.max) scores[n] = clamp(val, 0, 100)
    }
    // 兼容前后区同一数字：按区间拆成两份
    const mainScores = {}
    const extraScores = {}
    for (const [k, v] of Object.entries(scores)) {
      const n = Number(k)
      if (n >= game.main.min && n <= game.main.max) mainScores[n] = v
      if (n >= game.extra.min && n <= game.extra.max) extraScores[n] = v
    }
    return {
      main: mainScores,
      extra: extraScores,
      summary: String(parsed.summary || '').trim(),
      hot: Array.isArray(parsed.hot) ? parsed.hot.map(Number).filter(Number.isInteger) : [],
      cold: Array.isArray(parsed.cold) ? parsed.cold.map(Number).filter(Number.isInteger) : [],
      model: modelName,
      at: Date.now(),
    }
  } catch (err) {
    if (err.name === 'AbortError') throw new LotteryAIError('模型响应超时')
    if (err instanceof LotteryAIError) throw err
    throw new LotteryAIError(err?.message || '请求失败（可能是 CORS 或网络问题）')
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------
// 展示辅助
// ---------------------------------------------------------------
/**
 * 今天该看哪个玩法：
 * - 今天正好开奖 → 直接选中它（双色球 二/四/日，大乐透 一/三/六，不会撞车）
 * - 今天都不开（周五）→ 取最近的一场
 */
export function pickGameForDay(now = new Date()) {
  const day = now.getDay()
  const todays = Object.values(GAMES).filter((g) => g.drawDays.includes(day))
  if (todays.length) {
    const [first] = todays.sort((a, b) => a.drawTime.localeCompare(b.drawTime))
    return { id: first.id, reason: 'draw', info: nextDrawInfo(first.id, now) }
  }
  const candidates = Object.values(GAMES)
    .map((g) => ({ g, info: nextDrawInfo(g.id, now) }))
    .filter((x) => x.info)
    .sort((a, b) => a.info.days - b.info.days || a.info.time.localeCompare(b.info.time))
  if (!candidates.length) return { id: 'ssq', reason: 'draw', info: null }
  const best = candidates[0]
  return { id: best.g.id, reason: 'next', info: best.info }
}

export function todayHint(now = new Date()) {
  const pick = pickGameForDay(now)
  const game = GAMES[pick.id]
  if (pick.reason === 'draw') {
    return { id: pick.id, text: `今日${game.name}开奖 · 今晚 ${game.drawTime}`, open: true, info: pick.info }
  }
  const info = pick.info
  const when = info ? `${info.days === 1 ? '明天' : `周${'日一二三四五六'[info.weekday]}`} ${info.time}` : ''
  return { id: pick.id, text: `今日无开奖 · 下一场${game.name} ${when}`, open: false, info }
}

export function nextDrawInfo(gameId, now = new Date()) {
  const game = GAMES[gameId]
  const day = now.getDay()
  for (let offset = 0; offset < 8; offset += 1) {
    const d = new Date(now)
    d.setDate(d.getDate() + offset)
    if (!game.drawDays.includes(d.getDay())) continue
    const [hh, mm] = game.drawTime.split(':').map(Number)
    const at = new Date(d)
    at.setHours(hh, mm, 0, 0)
    if (at.getTime() <= now.getTime()) continue
    return {
      isToday: offset === 0,
      weekday: d.getDay(),
      label: offset === 0 ? '今晚' : WEEK_LABELS[d.getDay()],
      time: game.drawTime,
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      days: offset,
    }
  }
  return null
}

export function formatBalls(set, game) {
  return `${game.main.label} ${set.main.map(pad2).join(' ')}  ${game.extra.label} ${set.extra.map(pad2).join(' ')}`
}

export { pad2 }

// ---------------------------------------------------------------
// 开奖结果同步（500.com 区间查询；APK 内走 CapacitorHttp 原生请求）
// ---------------------------------------------------------------
const NATIVE = Capacitor.isNativePlatform()
// 网页端没有反代会被 CORS 拦，vite.config.js 里挂了 /lottery-src 代理
const DATA_BASE = NATIVE ? 'https://datachart.500.com' : '/lottery-src'

/** 把同步到的新开奖登记进内存（会清掉统计缓存） */
export function registerDraws(gameId, rows) {
  if (!Array.isArray(rows) || !rows.length) return 0
  const merged = new Map((EXTRA.get(gameId) || []).map((d) => [String(d.issue), d]))
  let added = 0
  for (const row of rows) {
    const issue = String(row?.issue || '')
    if (!issue || merged.has(issue)) continue
    merged.set(issue, {
      issue,
      date: String(row.date || ''),
      main: (row.main || []).slice(),
      extra: (row.extra || []).slice(),
      // 奖池（开奖后公布）；缺失就存 null，合并时沿用快照里的值
      pool: Number(row.pool) > 0 ? Number(row.pool) : null,
    })
    added += 1
  }
  if (!added) return 0
  const list = [...merged.values()].sort((a, b) => Number(b.issue) - Number(a.issue)).slice(0, SYNC_CACHE_LIMIT)
  EXTRA.set(gameId, list)
  DRAW_CACHE.delete(gameId)
  drawRevision.value += 1
  return added
}

/** 需要持久化的部分（写回 state.lottery.drawCache） */
export function cachedDraws(gameId) {
  return (EXTRA.get(gameId) || []).slice(0, SYNC_CACHE_LIMIT)
}

function parseHistoryHtml(html, gameId) {
  const game = GAMES[gameId]
  const clean = String(html || '').replace(/<!--[\s\S]*?-->/g, '')
  const out = []
  for (const row of clean.matchAll(/<tr class="t_tr1">([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      c[1]
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, '')
        .trim(),
    )
    if (cells.length < 8) continue
    const issue = cells[0]
    const date = cells[cells.length - 1]
    if (!/^\d{5}$/.test(issue) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const nums = cells
      .slice(1, 1 + game.main.count + game.extra.count)
      .map((c) => Number(c))
    if (nums.some((n) => !Number.isInteger(n))) continue
    const main = nums.slice(0, game.main.count).sort((a, b) => a - b)
    const extra = nums.slice(game.main.count).sort((a, b) => a - b)
    if (main.some((n) => n < game.main.min || n > game.main.max)) continue
    if (extra.some((n) => n < game.extra.min || n > game.extra.max)) continue
    // 大乐透第 9 列是奖池奖金（双色球的列序不同，不取）
    const pool = gameId === 'dlt' ? Number(String(cells[1 + game.main.count + game.extra.count] || '').replace(/,/g, '')) : null
    out.push({ issue, date, main, extra, pool: Number(pool) > 0 ? Number(pool) : null })
  }
  out.sort((a, b) => Number(a.issue) - Number(b.issue))
  return out
}

/**
 * 抓某个玩法从 sinceIssue 起的所有开奖。
 * 只要数字和日期，编码乱码不影响解析（页面 UTF-8/GB18030 混用）。
 */
export async function fetchLatestDraws(gameId, sinceIssue, timeout = 20000) {
  const start = String(sinceIssue || '00001').padStart(5, '0')
  const url = `${DATA_BASE}/${gameId}/history/newinc/history.php?start=${start}&end=99999`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    const rows = parseHistoryHtml(text, gameId)
    if (!rows.length) throw new Error('页面里没解析到开奖数据')
    return rows
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('同步超时')
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------
// 中奖判定（固定奖级；一/二等奖是浮奖，只报等级不报金额）
// ---------------------------------------------------------------
//
// 大乐透 2026-02-02（第 26014 期）起执行新规则：13 个中奖条件不变，9 个奖级合并为 7 个，
// 三~七等奖固定奖金分「奖池 < 8 亿 / ≥ 8 亿」两档（官方规则第十五条）。
// 26014 之前的开奖仍按旧 9 奖级表结算，否则历史票会算错。
const DLT_NEW_RULES_FROM = 26014
// 奖级表版本：变了就重算已结算的票（不升这个号，旧结果会一直按旧表留在 records 里）
export const RULES_VERSION = 4

// 大乐透奖池 ≥ 8 亿时，三~七等奖改用上浮后的固定奖金（官方规则第十五条）
const HIGH_POOL_FROM = 800000000

const PRIZE_TABLE = {
  ssq: [
    { key: '6+1', name: '一等奖', amount: null },
    { key: '6+0', name: '二等奖', amount: null },
    { key: '5+1', name: '三等奖', amount: 3000 },
    { key: '5+0', name: '四等奖', amount: 200 },
    { key: '4+1', name: '四等奖', amount: 200 },
    { key: '4+0', name: '五等奖', amount: 10 },
    { key: '3+1', name: '五等奖', amount: 10 },
    { key: '2+1', name: '六等奖', amount: 5 },
    { key: '1+1', name: '六等奖', amount: 5 },
    { key: '0+1', name: '六等奖', amount: 5 },
  ],
  // 旧规则（≤ 26013 期，9 个奖级）
  dlt: [
    { key: '5+2', name: '一等奖', amount: null },
    { key: '5+1', name: '二等奖', amount: null },
    { key: '5+0', name: '三等奖', amount: 10000 },
    { key: '4+2', name: '四等奖', amount: 3000 },
    { key: '4+1', name: '五等奖', amount: 300 },
    { key: '3+2', name: '六等奖', amount: 200 },
    { key: '4+0', name: '七等奖', amount: 100 },
    { key: '3+1', name: '八等奖', amount: 15 },
    { key: '2+2', name: '八等奖', amount: 15 },
    { key: '3+0', name: '九等奖', amount: 5 },
    { key: '1+2', name: '九等奖', amount: 5 },
    { key: '2+1', name: '九等奖', amount: 5 },
    { key: '0+2', name: '九等奖', amount: 5 },
  ],
  // 新规则（≥ 26014 期，7 个奖级）：5+0 与 4+2 并为三等奖，4+0 与 3+2 并为五等奖
  dltNew: [
    { key: '5+2', name: '一等奖', amount: null },
    { key: '5+1', name: '二等奖', amount: null },
    { key: '5+0', name: '三等奖', amount: 5000, amountHighPool: 6666 },
    { key: '4+2', name: '三等奖', amount: 5000, amountHighPool: 6666 },
    { key: '4+1', name: '四等奖', amount: 300, amountHighPool: 380 },
    { key: '4+0', name: '五等奖', amount: 150, amountHighPool: 200 },
    { key: '3+2', name: '五等奖', amount: 150, amountHighPool: 200 },
    { key: '3+1', name: '六等奖', amount: 15, amountHighPool: 18 },
    { key: '2+2', name: '六等奖', amount: 15, amountHighPool: 18 },
    { key: '3+0', name: '七等奖', amount: 5, amountHighPool: 7 },
    { key: '1+2', name: '七等奖', amount: 5, amountHighPool: 7 },
    { key: '2+1', name: '七等奖', amount: 5, amountHighPool: 7 },
    { key: '0+2', name: '七等奖', amount: 5, amountHighPool: 7 },
  ],
}

/** 开奖所属的奖级表：大乐透 26014 期起换新规，之前的仍走旧表 */
function prizeTableOf(gameId, draw) {
  if (gameId !== 'dlt') return PRIZE_TABLE[gameId] || []
  return Number(draw?.issue) >= DLT_NEW_RULES_FROM ? PRIZE_TABLE.dltNew : PRIZE_TABLE.dlt
}

/**
 * 本期是否适用「奖池 ≥ 8 亿」的固定奖金档（仅大乐透新规）。
 * 奖池是开奖后公布的；本期奖金档位由开奖前的奖池决定 → 取上一期（更旧一期）的奖池。
 */
export function highPoolFor(gameId, draw) {
  if (gameId !== 'dlt' || !draw) return false
  const list = drawsOf(gameId)
  const i = list.findIndex((d) => d.issue === String(draw.issue))
  if (i < 0) return false
  const prev = list[i + 1]
  return Boolean(prev && Number(prev.pool) >= HIGH_POOL_FROM)
}

/**
 * 单注对某期开奖的命中与奖级。
 * append=true 时：浮动奖（一、二等奖）额外加发 80%（追加投注只参与浮动奖，固定奖不追加）。
 * highPool=true 时：大乐透新规下按「奖池 ≥ 8 亿」的固定奖金档结算（仅三~七等奖有差异）。
 */
export function evaluateTicket(set, draw, gameId, { append = false, highPool = false } = {}) {
  const mainHit = overlap(set.main, draw.main)
  const extraHit = overlap(set.extra, draw.extra)
  const rule = prizeTableOf(gameId, draw).find((r) => r.key === `${mainHit}+${extraHit}`)
  const floating = Boolean(rule && rule.amount === null)
  const game = GAMES[gameId]
  const appendPays = Boolean(append && game?.append && floating)
  // 大乐透新规：奖池 ≥ 8 亿时三~七等奖金额上浮；一/二等奖是浮奖，只报等级
  const useHigh = Boolean(rule && highPool && rule.amountHighPool != null)
  return {
    mainHit,
    extraHit,
    won: Boolean(rule),
    prize: rule ? rule.name : '',
    amount: rule ? (useHigh ? rule.amountHighPool : rule.amount) : 0, // null = 浮动奖
    floating,
    highPool: useHigh,
    // 追加只对浮动奖生效：这里给出「追加加发比例」，金额本身是浮动的，只能显示比例
    appendRate: appendPays ? game.append.bonusRate : 0,
  }
}

/**
 * 一期多注的结算：逐注判奖，items 顺序与 sets 完全一致。
 * appendOf / highPool 由调用方按「每注」或「整单」给出。
 */
export function settleSets(sets, draw, gameId, { appendOf = null, highPool = false } = {}) {
  return (Array.isArray(sets) ? sets : []).map((set) =>
    evaluateTicket(set, draw, gameId, {
      append: appendOf ? Boolean(appendOf(set)) : Boolean(set?.append),
      highPool: Boolean(highPool),
    }),
  )
}

/** 多注汇总：固定奖金合计 + 浮动奖注数 */
export function summarizeTickets(items) {
  let amount = 0
  let floating = 0
  let won = 0
  let appendFloating = 0
  for (const it of items || []) {
    if (!it?.won) continue
    won += 1
    if (it.floating) {
      floating += 1
      if (it.appendRate) appendFloating += 1
    } else amount += Number(it.amount) || 0
  }
  return { amount, floating, won, appendFloating }
}
