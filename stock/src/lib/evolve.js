// 系统自进化：把「模拟反馈」转成策略的下一次微调（纯函数，可单测；不依赖网络 / DOM）
//
// 用户 2026-12-31 定调：不管用数据统计还是什么，大胆尝试；根据模拟反馈动态调整优化，实时升级，
// 系统能自我更新进化。所以这里不再只是「给建议」，而是直接算出下一步策略。
//
// 反馈源（都是系统自己跑出来的真实记录，不编造）：
//   ① 预测台账复盘 reviews.stats（summarizeReviews）：
//      胜率 / 平均收益 / 盈亏比 / 平均最大回撤 / 按因子标签归因 byTag / 预测偏差汇总 forecast
//   ② 模拟账户验证 paper（summarizeSimByStrategy）：按买入时机（buy_now / 等回踩 / 等突破…）的已成交 / 已清仓盈亏、胜率
//
// 进化动作（都有上下限、一次一小步，写进策略版本 note，可回退到历史版本）：
//   预测校准 calibration（直接把偏差补进下一次预测）
//     biasPct    ±15%  —— 预测偏差均值 avgErr（实际 − 预测）← 补 50%（阻尼，防来回震荡）
//     rangeScale 0.6~2.5 —— 实际走势落在区间内 < 60% → 放大区间；≥ 85% → 收窄
//   因子权重 weights（每次 ±2，单项 5~50，总和不超 100）：方向命中率低 / 盈亏比 < 1 / 预测偏乐观 → 趋势降、质量或红利升；
//     优势标签对应的因子 +2（从权重最高的另一项挪）；风险标签对应的因子 −2
//   门槛 thresholds（一次一小格）：胜率 < 45% → minRoe +1 / maxPe −2；回撤大 → minDivYield +0.5；
//     预测偏保守（实际一直好于预测）→ maxPe +2（放宽估值上限，扩大候选池）
//   模拟账户反馈：已成交 ≥ 3 且胜率 < 50% / 合计亏损 → 门槛再收紧一步（minRoe +1）；
//     胜率 ≥ 60% 且合计盈利 → 放宽一点 minDivYield −0.5（下限 0.5）
//
// 防跑飞护栏：样本门槛（预测已结算 ≥ 5、标签 ≥ 3、模拟 ≥ 3）；每次最多 maxChanges（4）项；
//   一个都没触发 → changed:false（不升版本）。

import { normalizeStrategy, WEIGHT_FIELDS, THRESHOLD_FIELDS } from './screen.js'
import { round2 } from './format.js'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const num = (v) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

export const EVOLVE_DEFAULTS = {
  minForecastSamples: 5,
  minTagSamples: 3,
  minPaperSamples: 3,
  weightStep: 2,
  weightMin: 5,
  weightMax: 50,
  biasDamp: 0.5,
  biasMin: -15,
  biasMax: 15,
  rangeUp: 1.2,
  rangeDown: 0.9,
  rangeMin: 0.6,
  rangeMax: 2.5,
  maxChanges: 4,
}

// 预测记录里的因子标签 key → 因子权重字段（buildTags 的 key，稳定不变）
const TAG_FACTOR = {
  roe15: 'quality',
  gross40: 'quality',
  cash08: 'quality',
  ocf_neg: 'quality',
  loss: 'quality',
  div2: 'dividend',
  pe15: 'value',
  pb12: 'value',
  pe35: 'value',
  pb5: 'value',
  growth10: 'growth',
  rev10: 'growth',
  profit_neg: 'growth',
  rev_neg: 'growth',
  heat50: 'trend',
}

const THRESHOLD_BY_TAG = {
  pe35: { key: 'maxPe', step: -2 },
  pb5: { key: 'maxPb', step: -0.5 },
  heat50: { key: 'maxListYears', step: 0 }, // 没有直接门槛：改用 trend 权重（见下）
}

/**
 * 一次「进化」：根据模拟反馈算出下一版策略（不升版本号，版本号由 newStrategyVersion 给）
 * @param strategy 当前策略（normalizeStrategy 形状，含 version/weights/thresholds/calibration）
 * @param feedback { reviews: summarizeReviews 输出, paper: summarizeSimByStrategy 输出 }
 * @returns { changed, strategy, changes: [{field,label,from,to,reason}], note }
 */
export function evolveStrategy(strategy, feedback = {}, opts = {}) {
  const cfg = { ...EVOLVE_DEFAULTS, ...opts }
  const base = normalizeStrategy(strategy)
  const next = normalizeStrategy(strategy)
  const changes = []
  const stats = feedback?.reviews || null
  const paper = feedback?.paper || null
  const closed = num(stats?.closed) ?? 0
  const fc = stats?.forecast || null
  const fcN = num(fc?.n) ?? 0
  const push = (field, label, from, to, reason) => {
    if (changes.length >= cfg.maxChanges) return false
    if (from === to) return false
    changes.push({ field, label, from, to, reason })
    return true
  }

  // ---------- ① 预测校准：把「实际 − 预测」的系统偏差补进下一次预测 ----------
  const cal = { ...base.calibration }
  if (fc && fcN >= cfg.minForecastSamples) {
    const avgErr = num(fc.avgErr)
    if (avgErr != null && Math.abs(avgErr) >= 2) {
      const nextBias = round2(clamp(cal.biasPct + avgErr * cfg.biasDamp, cfg.biasMin, cfg.biasMax))
      if (push('calibration.biasPct', '预测校准 · 预期收益修正', cal.biasPct, nextBias,
        `预测偏差均值 ${avgErr > 0 ? '+' : ''}${avgErr}%（实际 − 预测，${fcN} 个已结算样本）→ 下一次预测预期收益统一修正 ${nextBias > 0 ? '+' : ''}${nextBias}%`)) {
        cal.biasPct = nextBias
      }
    }
    const cover = num(fc.rangeCoverRate)
    if (cover != null && cover < 60) {
      const s = round2(clamp(cal.rangeScale * cfg.rangeUp, cfg.rangeMin, cfg.rangeMax))
      if (push('calibration.rangeScale', '区间校准 · 放大预期区间', cal.rangeScale, s,
        `实际走势只有 ${cover}% 落在预期区间内（< 60%）→ 区间放大 ×${cfg.rangeUp}（现在 ×${s}）`)) {
        cal.rangeScale = s
      }
    } else if (cover != null && cover >= 85 && cal.rangeScale > cfg.rangeMin) {
      const s = round2(clamp(cal.rangeScale * cfg.rangeDown, cfg.rangeMin, cfg.rangeMax))
      if (push('calibration.rangeScale', '区间校准 · 收窄预期区间', cal.rangeScale, s,
        `实际走势 ${cover}% 都落在预期区间内（≥ 85%，区间偏宽）→ 区间收窄 ×${cfg.rangeDown}（现在 ×${s}）`)) {
        cal.rangeScale = s
      }
    }
  }
  next.calibration = cal

  // ---------- ② 权重微调（一次 ±2，总权重守恒）----------
  let weightMoves = 0
  const moveWeight = (fromKey, toKey, step, reason) => {
    if (weightMoves >= 2) return
    if (!WEIGHT_FIELDS.some((f) => f.key === fromKey) || !WEIGHT_FIELDS.some((f) => f.key === toKey)) return
    const from = next.weights[fromKey]
    const to = next.weights[toKey]
    const nf = from - step
    const nt = to + step
    if (nf < cfg.weightMin || nt > cfg.weightMax) return
    next.weights[fromKey] = nf
    next.weights[toKey] = nt
    if (push(`weights.${toKey}`, '因子权重微调', `${fromKey} ${from} / ${toKey} ${to}`, `${fromKey} ${nf} / ${toKey} ${nt}`, reason)) weightMoves += 1
    else {
      next.weights[fromKey] = from
      next.weights[toKey] = to
    }
  }

  // ---------- ③ 门槛微调（一次一小格，落在 THRESHOLD_FIELDS 的上下限里）----------
  const bumpThreshold = (key, delta, reason) => {
    const field = THRESHOLD_FIELDS.find((f) => f.key === key)
    if (!field) return
    const from = next.thresholds[key]
    const to = Math.round(clamp(from + delta, field.min, field.max) * 100) / 100
    if (to === from) return
    if (push(`thresholds.${key}`, `准入门槛 · ${field.label}`, from, to, reason)) next.thresholds[key] = to
  }

  const winRate = num(stats?.winRate)
  const payoff = num(stats?.payoff)
  const dd = num(stats?.avgMaxDrawdown)
  const dirHit = num(fc?.directionHitRate)
  const avgErr = num(fc?.avgErr)

  if (closed >= 5) {
    if (fcN >= 5 && dirHit != null && dirHit < 55) {
      moveWeight('trend', 'quality', cfg.weightStep, `方向命中率 ${dirHit}% < 55%：走势方向判断不可靠 → 趋势 −${cfg.weightStep} / 质量 +${cfg.weightStep}`)
    }
    if (payoff != null && payoff < 1) {
      moveWeight('trend', 'dividend', cfg.weightStep, `盈亏比 ${payoff} < 1：涨的盖不住亏的，少追趋势 → 趋势 −${cfg.weightStep} / 红利 +${cfg.weightStep}`)
    }
    if (fcN >= 5 && avgErr != null && avgErr <= -3) {
      moveWeight('trend', 'value', cfg.weightStep, `预测偏乐观（平均偏差 ${avgErr}%）→ 更重估值安全垫：趋势 −${cfg.weightStep} / 估值 +${cfg.weightStep}`)
    }
    if (fcN >= 5 && avgErr != null && avgErr >= 3 && (dirHit ?? 0) >= 55) {
      bumpThreshold('maxPe', 2, `预测偏保守（整体偏差 +${avgErr}%，方向命中率 ${dirHit}%）：放宽 PE 上限，扩大可买候选池`)
    }
    if (winRate != null && winRate < 45) {
      bumpThreshold('minRoe', 1, `整体胜率 ${winRate}% < 45%：提高 ROE 门槛，只买更赚钱的公司`)
      bumpThreshold('maxPe', -2, `整体胜率 ${winRate}% < 45%：压紧 PE 上限，不买贵的`)
    }
    if (dd != null && dd < -15) {
      bumpThreshold('minDivYield', 0.5, `平均最大回撤 ${dd}% 偏大（< −15%）→ 提高股息率门槛要安全垫`)
    }
  }

  // ---------- ④ 因子标签归因（每个标签 ≥ 3 个已结算样本才动）----------
  for (const t of stats?.byTag || []) {
    if (!(num(t.closed) >= cfg.minTagSamples)) continue
    const factor = TAG_FACTOR[t.key]
    if (!factor) continue
    if (t.kind === 'strength' && num(t.winRate) >= 60 && num(t.avgRet) > 0) {
      // 从权重最高的另一个因子挪 step 给这个有效因子
      const donor = WEIGHT_FIELDS.map((f) => f.key)
        .filter((k) => k !== factor)
        .sort((a, b) => next.weights[b] - next.weights[a])[0]
      moveWeight(donor, factor, cfg.weightStep, `优势标签「${t.label}」胜率 ${t.winRate}%、平均 ${t.avgRet}%（${t.closed} 个样本）→ ${factor} +${cfg.weightStep}（从 ${donor} 挪）`)
    } else if (t.kind === 'risk' && num(t.winRate) < 45) {
      const th = THRESHOLD_BY_TAG[t.key]
      if (th && th.step) {
        bumpThreshold(th.key, th.step, `风险标签「${t.label}」胜率 ${t.winRate}% < 45%（${t.closed} 个样本）→ 收紧 ${th.key}`)
      } else {
        const donor = WEIGHT_FIELDS.map((f) => f.key)
          .filter((k) => k !== factor)
          .sort((a, b) => next.weights[b] - next.weights[a])[0]
        moveWeight(factor, donor, cfg.weightStep, `风险标签「${t.label}」胜率 ${t.winRate}% < 45%（${t.closed} 个样本）→ ${factor} −${cfg.weightStep}（挪给 ${donor}）`)
      }
    }
  }

  // ---------- ⑤ 模拟账户反馈（按买入时机的已成交 / 已清仓统计）----------
  const filled = num(paper?.filledCount) ?? 0
  if (filled >= cfg.minPaperSamples) {
    const stances = Array.isArray(paper?.byStance) ? paper.byStance : []
    const decided = stances.reduce((a, g) => a + (num(g.closed) ?? 0), 0)
    const wins = stances.reduce((a, g) => a + (num(g.wins) ?? 0), 0)
    const losses = stances.reduce((a, g) => a + (num(g.losses) ?? 0), 0)
    const pnl = stances.reduce((a, g) => a + (num(g.totalPnl) ?? 0), 0)
    const pWin = wins + losses > 0 ? round2((wins / (wins + losses)) * 100) : null
    if ((pWin != null && pWin < 50 && pnl < 0) || (decided === 0 && pnl < 0)) {
      bumpThreshold('minRoe', 1, `模拟账户已成交 ${filled} 只、合计 ${pnl} 元${pWin != null ? `、胜率 ${pWin}%` : ''} → 模拟反馈亏钱：再提高 ROE 门槛一格`)
    } else if (pWin != null && pWin >= 60 && pnl > 0) {
      bumpThreshold('minDivYield', -0.5, `模拟账户已成交 ${filled} 只、胜率 ${pWin}%、合计 +${pnl} 元 → 模拟反馈有效：小幅放宽股息门槛，多放一点候选进来`)
    }
  }

  const changed = changes.length > 0
  const note = changed
    ? `系统自进化：${changes.map((c) => c.label).join('、')}（${changes.map((c) => `${c.from} → ${c.to}`).join('；')}）`
    : ''
  return { changed, strategy: changed ? next : base, changes, note }
}
