/**
 * 已买记录的合并规则（纯函数，方便单测）
 * ---------------------------------------------------------------
 * 记录的身份 = **票种（双色球/大乐透）+ 期号**，与购买日期无关。
 * 同一期不管分几天买、追加与否，都合成一张卡。
 *
 * 为什么每注要单独记 price/append：
 * - 11-30 预买 12-02、12-02 又补买，两笔单价/追加可能不同；
 * - 合成一张卡后，总额必须按「每注自己的单价」求和，不能拿一个 bet.price 去乘。
 *
 * 日期口径：
 * - 开奖日取每期 `periods[].date`，卡片主标题只显示票种 + 期号 + 开奖日；
 * - 购买日只留在 `sets[].day`（给「本周消费」统计用），不再参与分组与展示。
 */

const cloneSets = (sets) =>
  (Array.isArray(sets) ? sets : []).map((s) => {
    const out = { main: [...(s?.main || [])], extra: [...(s?.extra || [])] }
    if (Number(s?.price) > 0) out.price = Number(s.price)
    if (s?.append !== undefined) out.append = Boolean(s.append)
    if (s?.day) out.day = String(s.day)
    if (s?.batch) out.batch = String(s.batch)
    if (Number(s?.at) > 0) out.at = Number(s.at)
    return out
  })

/** 给每注补上单价/追加/购买日（已有就保留） */
function tagSets(sets, bet) {
  return (Array.isArray(sets) ? sets : []).map((s) => ({
    main: [...(s?.main || [])],
    extra: [...(s?.extra || [])],
    price: Number(s?.price) > 0 ? Number(s.price) : Number(bet?.price) > 0 ? Number(bet.price) : 2,
    append: s?.append === undefined ? Boolean(bet?.append) : Boolean(s.append),
    day: String(s?.day || bet?.day || ''),
    // 确认批次：同一批 = 同一次「确认已买」，撤销时只回退最新一批
    batch: String(s?.batch || bet?.id || ''),
    at: Number(s?.at) > 0 ? Number(s.at) : Number(bet?.confirmedAt) || 0,
  }))
}

/** 老记录可能只有 issue/sets 没有 periods：补成单期 */
function periodsOf(bet) {
  if (Array.isArray(bet?.periods) && bet.periods.length) return bet.periods
  if (!bet?.issue) return []
  return [{ issue: String(bet.issue), date: String(bet.date || ''), label: '', sets: cloneSets(bet.sets) }]
}

/**
 * 多期票拆成「一期一张单」：记录身份 = 票种 + 期号。
 * 12-02 和 12-05 是两期，不能挤在一张卡里。
 * 拆分保留每期自己的号码/结算/可撤销批次。
 */
export function splitMultiPeriodBets(list) {
  const out = []
  for (const bet of Array.isArray(list) ? list : []) {
    if (!bet) continue
    const ps = periodsOf(bet)
    if (ps.length <= 1) {
      out.push(bet)
      continue
    }
    ps.forEach((p, i) => {
      const issue = String(p.issue)
      out.push({
        ...bet,
        // 第一期沿用原 id（列表 key 稳定），其余按 issue 生成
        id: i === 0 ? bet.id : `${bet.id}-${issue}`,
        issue,
        periods: [{ ...p, sets: cloneSets(p.sets) }],
        sets: cloneSets(p.sets),
        results: bet.results && bet.results[issue] ? { [issue]: bet.results[issue] } : {},
        result: bet.result && String(bet.result.issue) === issue ? bet.result : null,
        done: Boolean(bet.done && bet.results && bet.results[issue]),
      })
    })
  }
  return out
}

export function mergeSameIssueBets(list) {
  const out = []
  for (const bet of Array.isArray(list) ? list : []) {
    if (!bet) continue
    // 每一注都变成自描述：带上自己的 price / append / day
    const mine = periodsOf(bet).map((p) => ({ ...p, sets: tagSets(p.sets, bet) }))
    if (!mine.length) {
      out.push(bet)
      continue
    }
    bet.periods = mine
    bet.sets = cloneSets(mine[0].sets)

    // 合并键：票种 + 期号有交集（不看购买日、不看单价/追加）
    const target = out.find((x) => {
      if (!x || x.game !== bet.game) return false
      const theirs = periodsOf(x)
      return mine.some((p) => theirs.some((q) => String(q.issue) === String(p.issue)))
    })
    if (!target) {
      out.push(bet)
      continue
    }

    target.periods = periodsOf(target).map((p) => ({ ...p, sets: tagSets(p.sets, target) }))
    for (const p of mine) {
      const q = target.periods.find((x) => String(x.issue) === String(p.issue))
      if (!q) {
        target.periods.push({ ...p, sets: cloneSets(p.sets) })
        continue
      }
      q.sets = [...(Array.isArray(q.sets) ? q.sets : []), ...cloneSets(p.sets)]
      // 号码变了 → 这一期的结算作废，交给 settlePending 用合并后的号码重算
      if (target.results && target.results[p.issue]) delete target.results[p.issue]
      if (target.result && String(target.result.issue) === String(p.issue)) target.result = null
    }

    target.periods.sort((a, b) => Number(a.issue) - Number(b.issue))
    target.issue = String(target.periods[0].issue)
    target.sets = cloneSets(target.periods[0].sets)
    target.done = false

    // 老字段只作兜底：单价取首注，追加标记取「有没有任何一注追加」
    target.price = Number(target.sets?.[0]?.price) > 0 ? Number(target.sets[0].price) : target.price
    target.append = target.periods.some((p) => (p.sets || []).some((s) => s.append))

    const days = new Set(
      [...(Array.isArray(target.days) ? target.days : []), target.day, ...(Array.isArray(bet.days) ? bet.days : []), bet.day]
        .map((d) => String(d || ''))
        .filter(Boolean),
    )
    target.days = [...days].sort()
    target.day = target.days[0] || target.day || ''
    target.confirmedAt = Math.max(Number(target.confirmedAt) || 0, Number(bet.confirmedAt) || 0)
  }
  return out
}

/**
 * 没买的开奖记录（「已买」列表里补的历史/当期开奖）。
 * ---------------------------------------------------------------
 * 「已买」列表只列买过的期，没买的期就什么都没有 —— 用户希望
 * 没买也能看到每一期的开奖号码（从最早一期到现在都补齐）。
 *
 * 规则：
 * - 传入每种彩票的**全部开奖**（新→旧），没有对应已买记录的期都补一条；
 * - 已买过的期（含多期票 / 合并后的记录）跳过，避免重复；
 * - 补出来的记录 `drawOnly: true`，**只带开奖号码**，没有 sets/price/中奖明细；
 * - 纯函数，方便单测。
 *
 * @param {Array} bets 已买记录
 * @param {Record<string, Array|Object|null>} drawsByGame
 *        每种彩票的开奖列表（gameId → draws[]，新→旧；兼容单个 draw 对象）
 */
export function unboughtDrawRecords(bets, drawsByGame = {}) {
  const list = Array.isArray(bets) ? bets : []
  const boughtKeys = new Set()
  for (const b of list) {
    if (!b || !b.game) continue
    for (const p of periodsOf(b)) boughtKeys.add(`${b.game}|${String(p.issue)}`)
  }
  const out = []
  for (const [game, raw] of Object.entries(drawsByGame || {})) {
    const draws = Array.isArray(raw) ? raw : raw ? [raw] : []
    for (const draw of draws) {
      const issue = String(draw?.issue || '')
      if (!issue || !Array.isArray(draw?.main) || !draw.main.length) continue
      if (boughtKeys.has(`${game}|${issue}`)) continue
      const date = String(draw.date || '')
      out.push({
        id: `drawonly-${game}-${issue}`,
        drawOnly: true,
        game,
        issue,
        date,
        day: date,
        // 只有开奖号码：不带 sets / price / results
        draw: {
          issue,
          date,
          main: draw.main.slice(),
          extra: Array.isArray(draw.extra) ? draw.extra.slice() : [],
        },
      })
    }
  }
  return out
}

/**
 * 撤销「这一期刚确认的那一批」。
 *
 * 关键：**只认 periods[].lastBatch**，不再回退到「最新 batch」。
 * - 没有 lastBatch → 什么都不撤（返回 removed: 0），按钮也不该显示；
 * - 撤完清掉 lastBatch，再点也不会顺着一路撤到 11-30 的老票。
 *
 * 同一批可能是多期票 → 只撤当前 issue 这一期，其他期保留。
 * 该期结算作废，调用方负责 settlePending。
 */
export function undoLatestBatch(bets, game, issue) {
  const key = String(issue || '')
  const list = Array.isArray(bets) ? bets : []
  if (!key) return { bets: list, removed: 0, batch: '' }

  let removed = 0
  let batch = ''
  const out = []
  for (const b of list) {
    if (b?.game !== game) {
      out.push(b)
      continue
    }
    const ps = periodsOf(b)
    let touched = false
    const rest = []
    for (const p of ps) {
      if (String(p.issue) !== key) {
        rest.push(p)
        continue
      }
      const pending = String(p.lastBatch || '')
      if (!pending) {
        rest.push(p)
        continue
      }
      const sets = Array.isArray(p.sets) ? p.sets : []
      const keep = sets.filter((s) => String(s?.batch || b.id || '') !== pending)
      if (keep.length === sets.length) {
        rest.push(p)
        continue
      }
      batch = pending
      removed += sets.length - keep.length
      touched = true
      if (keep.length) {
        const { lastBatch, ...restP } = p
        rest.push({ ...restP, sets: keep })
      }
    }
    if (!touched) {
      out.push(b)
      continue
    }
    if (!rest.length) continue
    b.periods = rest
    b.issue = String(rest[0].issue || '')
    b.sets = cloneSets(rest[0].sets)
    if (b.results && b.results[key]) delete b.results[key]
    if (b.result && String(b.result.issue) === key) b.result = null
    b.done = false
    out.push(b)
  }
  return { bets: out, removed, batch }
}
