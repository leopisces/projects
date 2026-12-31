// 失败案例库：把三本账（预测台账 / 模拟账户 / 历史回测）里的亏损样本收集起来，
// 按来源、退出原因、买入时机、风险标签归类，提炼成可执行的教训（纯函数，浏览器与 node:test 共用）。
//
// 目的：长期盈利不靠「对了多少」，靠「错了以后少犯同样的错」。每条教训都要求样本量够（默认 ≥ 3）才下结论。

import { round2, roundTo, fmtPct } from './format.js'
import { stanceLabel } from './plan.js'

/**
 * 收集失败样本
 * @param args.predictions 预测台账（reviews.items：含 status/verdict/retPct/tags/stance…）
 * @param args.paperView summarizePaper() 输出（rows 里 realized < 0 的已清仓）
 * @param args.paperLedger 资金流水（可选，用来取卖出原因）
 * @param args.backtestTrades 回测成交（含 retPct/exitReason/stance/days）
 * @returns failures[]：{ source, symbol, name, date, lossPct, pnl, reason, stance, stanceLabel, tags[], days }
 */
export function collectFailures({ predictions = [], paperView = null, paperLedger = [], backtestTrades = [] } = {}) {
  const failures = []

  // 1) 预测台账：到期结算为亏损（或跟踪中浮亏 ≤ -5% 的也提示）
  for (const p of Array.isArray(predictions) ? predictions : []) {
    if (!p || typeof p.retPct !== 'number') continue
    const isLoss = p.status === 'closed' && p.verdict === 'loss'
    const deepRed = p.status === 'open' && p.retPct <= -5
    if (!isLoss && !deepRed) continue
    const tags = [...(p.tags?.risks || []).map((t) => t.label || t), ...(p.tags?.strengths || []).map((t) => t.label || t)]
    failures.push({
      source: '预测台账',
      symbol: p.symbol,
      name: p.name || p.code || p.symbol,
      date: p.lastDate || p.date || '',
      lossPct: round2(p.retPct),
      pnl: null,
      reason: isLoss ? '到期结算亏损' : '跟踪中浮亏 ≥ 5%',
      stance: '',
      stanceLabel: '',
      tags,
      days: p.days ?? null,
    })
  }

  // 2) 模拟账户：已清仓且已实现亏损（含自动止损 / 到目标后回吐）
  const sellReason = new Map()
  for (const e of Array.isArray(paperLedger) ? paperLedger : []) {
    if (e && e.type === 'sell' && e.key) sellReason.set(e.key, e.note || '')
  }
  for (const r of paperView?.rows || []) {
    if (!(Number(r.realized) < 0)) continue
    failures.push({
      source: '模拟账户',
      symbol: r.symbol,
      name: r.name || r.code || r.symbol,
      date: r.lastDate || '',
      lossPct: r.cost > 0 ? round2((r.realized / Math.max(1, r.cost)) * 100) : null,
      pnl: round2(r.realized),
      reason: '已清仓亏损（含止损/止盈后回吐）',
      stance: '',
      stanceLabel: '',
      tags: [],
      days: null,
    })
  }

  // 3) 历史回测：亏损交易（按退出原因和买入时机归类）
  for (const t of Array.isArray(backtestTrades) ? backtestTrades : []) {
    if (!t || !(Number(t.retPct) < 0)) continue
    failures.push({
      source: '历史回测',
      symbol: t.symbol || '',
      name: t.name || t.symbol || '',
      date: t.exitDate || t.entryDate || '',
      lossPct: round2(t.retPct),
      pnl: Number.isFinite(t.pnl) ? round2(t.pnl) : null,
      reason: `退出：${t.exitReason || '—'}`,
      stance: t.stance || '',
      stanceLabel: t.stanceLabel || (t.stance ? stanceLabel(t.stance) : ''),
      tags: [],
      days: t.days ?? null,
    })
  }

  return failures.sort((a, b) => (a.lossPct ?? 0) - (b.lossPct ?? 0)) // 亏得最多的排前面
}

/** 失败样本归因：按来源 / 退出原因 / 买入时机 / 风险标签 */
export function summarizeFailures(failures = []) {
  const list = (Array.isArray(failures) ? failures : []).filter((f) => f && Number.isFinite(Number(f.lossPct)))
  const bySource = {}
  const byReason = {}
  const byStance = new Map()
  const byTag = new Map()
  let worst = null
  const sum = list.reduce((a, f) => a + f.lossPct, 0)

  for (const f of list) {
    bySource[f.source] = (bySource[f.source] || 0) + 1
    byReason[f.reason] = (byReason[f.reason] || 0) + 1
    if (!worst || f.lossPct < worst.lossPct) worst = f
    if (f.stance) {
      const cur = byStance.get(f.stance) || { stance: f.stance, label: f.stanceLabel || stanceLabel(f.stance), count: 0, sumPct: 0 }
      cur.count += 1
      cur.sumPct = round2(cur.sumPct + f.lossPct)
      byStance.set(f.stance, cur)
    }
    for (const t of f.tags || []) {
      if (!t) continue
      const cur = byTag.get(t) || { label: String(t), count: 0, sumPct: 0 }
      cur.count += 1
      cur.sumPct = round2(cur.sumPct + f.lossPct)
      byTag.set(t, cur)
    }
  }

  return {
    count: list.length,
    avgLossPct: list.length ? round2(sum / list.length) : null,
    totalLossPct: round2(sum),
    worst,
    bySource,
    byReason,
    byStance: [...byStance.values()].map((g) => ({ ...g, avgPct: round2(g.sumPct / g.count) })).sort((a, b) => a.sumPct - b.sumPct),
    byTag: [...byTag.values()].map((g) => ({ ...g, avgPct: round2(g.sumPct / g.count) })).sort((a, b) => b.count - a.count),
  }
}

/**
 * 从失败样本提炼教训（规则化，样本不足时只给提示）
 * @param summary summarizeFailures 的输出
 * @param opts.minSamples 下结论所需的最少样本数（默认 3）
 */
export function deriveLessons(summary, { minSamples = 3, stanceOverall = [] } = {}) {
  const tips = []
  const count = summary?.count || 0
  if (!count) {
    tips.push('目前没有失败样本：继续保持纪律（每笔带止损、不追高、不满仓单押），样本会随着预测台账 / 模拟账户 / 回测慢慢积累。')
    return tips
  }
  if (count < minSamples) {
    tips.push(`失败样本只有 ${count} 个（< ${minSamples}）：先记录，不要据此大改规则。`)
  }

  const worst = summary.worst
  if (worst) {
    tips.push(
      `亏得最多的一笔：${worst.name}（${worst.source}，${worst.date || '—'}）${fmtPct(worst.lossPct)}${worst.reason ? `，${worst.reason}` : ''} —— 回看它的买入时机和标签，确认止损位是否设在支撑下方、仓位是否超过单只上限。`
    )
  }

  if (count >= minSamples) {
    // 按买入时机：哪种时机在亏钱（如果该时机「总体」还是赚钱的，不判死刑 —— 亏损只是正常的失败率）
    const overallOf = (stance) => (Array.isArray(stanceOverall) ? stanceOverall : []).find((x) => x && x.stance === stance)
    for (const g of summary.byStance || []) {
      const overall = overallOf(g.stance)
      if (overall && Number(overall.sumRet) > 0) continue
      if (g.count >= 2 && g.sumPct < 0) {
        tips.push(`「${g.label}」出了 ${g.count} 笔亏损（合计 ${fmtPct(g.sumPct)}，平均 ${fmtPct(g.avgPct)}）→ 这类时机目前不赚钱：收紧条件（等更低的回踩价 / 突破需要放量确认），或干脆在策略里不做这类。`)
      }
    }
    // 按退出原因
    const stopLoss = Object.entries(summary.byReason || {}).filter(([k]) => /止损/.test(k)).reduce((a, [, v]) => a + v, 0)
    const expired = Object.entries(summary.byReason || {}).filter(([k]) => /到期/.test(k)).reduce((a, [, v]) => a + v, 0)
    if (stopLoss >= 2) tips.push(`${stopLoss} 笔亏损是「止损」出局：如果不是系统性下跌，说明进场偏早或止损太紧 —— 等回踩到位（离 MA20 ≤ 3%）再买，止损放第二支撑下方 3%。`)
    if (expired >= 2) tips.push(`${expired} 笔亏损是「到期」离场（20 个交易日还没走出来）：选股门槛偏松或持有期太短 —— 先提高 ROE / 股息率门槛，再考虑拉长观察期。`)
    // 按风险标签
    for (const g of summary.byTag || []) {
      if (g.count >= 2 && g.sumPct <= -5) {
        tips.push(`带「${g.label}」标签的失败 ${g.count} 笔（合计 ${fmtPct(g.sumPct)}）→ 这类风险标签要更严格：在门槛里直接排除，或把对应参数收紧。`)
      }
    }
  }

  if (tips.length === 0) {
    tips.push('失败样本还看不出明显规律：保持当前规则，继续积累样本（样本 ≥ 5 再动策略）。')
  }
  return tips
}

/** 一步到位：三本账 → 失败样本 + 归因 + 教训 */
export function failureDigest(sources = {}, opts = {}) {
  const failures = collectFailures(sources)
  const summary = summarizeFailures(failures)
  // 各时机的「总体」表现（回测 summary.byStance / 模拟盘 byStance）：总体赚钱的时机不因亏损单被判死刑
  const stanceOverall = opts.stanceOverall || sources.stanceOverall || []
  return { failures, summary, lessons: deriveLessons(summary, { ...opts, stanceOverall }) }
}

/** 失败率（亏损笔数 / 总笔数），给界面展示 */
export function failureRate(losses, total) {
  if (!(total > 0)) return null
  return roundTo((losses / total) * 100, 1)
}
