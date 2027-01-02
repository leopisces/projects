// 模拟账户：把「今日选股 + 买卖点计划」变成一套可执行的模拟交易策略（纯函数，浏览器与 node:test 共用）
//
// 资金模型（同花顺式账户：总资产 = 可用资金 + 持仓市值）—— 资金自适应，不固定只数 / 不硬摊每只多少钱：
//   ① 1 手铺底：按推荐优先级扫完**整个候选池**（不只前 maxPositions 只），逐只买 1 手（100 股 + 费用）
//      —— 买不起 1 手的直接跳过（再好也买不起，不占名额），直到钱不够或到 maxPositions 上限；
//      小资金连 1 手都买不起时，把现金缓冲放宽到 0 再试一次；还是买不起就明确说「最便宜的一手要多少钱」
//   ② 余钱加仓：把剩下可投资金按评分权重分给已入围的股票（单只不超过 maxWeightPct% 总资金），以 100 股为单位加仓
//   ③ 资金冻结（真实规则）：所有挂单预算 ≤ 本轮可用资金 —— 买入挂单冻结资金（委托金额 + 手续费），
//      同一笔钱不能同时挂多单 → 1000 元只挂得起 1 手（579.01 冻结，可用 420.99），不再做共享资金的「备选挂单」
//   → 1000 元只买 1 只、2 万买几只、100 万买 10 只再按评分加权加仓；单只 20% 上限只在大资金时起作用
//
// 买入（下单时机由买卖点 plan.stance 决定）：
//   buy_now（回踩到位）        → 市价单：按当前价立即模拟买入
//   wait_pullback / left_watch → 限价单：挂在「买入区上沿」，最新价 ≤ 挂单价时成交
//   breakout_watch（等突破）    → 突破单：挂在「上方最近压力位」，最新价 ≥ 触发价时成交
//   avoid（观望）/ 分到的钱不够 1 手 → 不参与（skipped）
//
// 卖出（checkAutoSell，刷新行情时自动执行）：
//   现价 ≤ 止损 → 清仓；现价 ≥ 目标 2 → 清仓；现价 ≥ 目标 1 且未减半过 → 卖出 50%（不足 200 股就全卖）
//   （plan.sellRules 里的 MA20/MA60 破位规则作为人工提示留在个股页，不自动执行）
//
// 费用门槛（2027-01-03 用户反馈「5.74 入 5.78 出 100 股才赚 4 块，手续费都 10 块」后加）：
//   买卖都要钱：佣金万 2.5（**最低 5 元/笔**，小资金最痛）+ 印花税 0.05%（卖）+ 过户费 0.001%。
//   所以：① 入场前先算「到目标 1 卖」的经济性（tradeEconomics）—— 扣掉往返费用后净赚不到本金 MIN_NET_PROFIT_PCT%
//   （默认 1%，且必须 > 0）→ 直接 skipped，原因写明「目标1 毛收益 X 元 − 往返费用 Y 元 = 净 Z 元」；
//   ② 已持仓的到目标 1 也要过同一道门槛：价格不够高（扣费后不赚 / 赚不够一笔手续费）就不卖，
//   等价格站上「含费用的止盈价」（minTargetPrice）再止盈；止损照常（风控优先）。
//
// 纯模拟，不接券商；成交价按挂单价近似（限价单取更优价，突破单按触发的现价），不计滑点/涨跌停买不到。

import { round2, round3, roundTo, todayStr } from './format.js'
import { estimateFee, FEE_RULES, tradeEconomics, roundTripFee, MIN_NET_PROFIT_PCT } from './paper.js'
import { stanceLabel } from './plan.js'
import { codeOf } from './codes.js'

export const SIM_DEFAULTS = {
  capitalTotal: 1_000_000, // 模拟总资金（100 万）
  maxPositions: 10, // 最多持有几只（按总持仓只数算）
  cashReservePct: 5, // 预留现金 %（按总资金算）
  maxWeightPct: 20, // 单只上限（占总资金 %）
  maxPerIndustry: 2, // 同行业最多持有几只（蛋不能放一个篮子）
  maxIndustryWeightPct: 40, // 同行业合计权重上限（占总资金 %）
  riskPerTradePct: 2, // 单笔最大亏损上限（占总资金 %）：股数 × 止损距离 ≤ 它
}

/**
 * 生成模拟建仓计划（资金自适应：1 手铺底 → 余钱按评分加权加仓；按 stance 决定委托类型）
 * @param rows /api/screen 返回的行（带 tech.plan / tech.levels / price / score）
 * @returns { orders, capitalTotal, investable, allocated, createdAt }
 */
export function planSimOrders(rows, {
  capitalTotal = SIM_DEFAULTS.capitalTotal,
  accountTotal = null, // 账户总资金（本金）—— 单只/行业/风险上限都按它算；默认 = 本轮预算
  maxPositions = SIM_DEFAULTS.maxPositions,
  cashReservePct = SIM_DEFAULTS.cashReservePct,
  maxWeightPct = SIM_DEFAULTS.maxWeightPct,
  maxPerIndustry = SIM_DEFAULTS.maxPerIndustry,
  maxIndustryWeightPct = SIM_DEFAULTS.maxIndustryWeightPct,
  riskPerTradePct = SIM_DEFAULTS.riskPerTradePct,
  heldIndustries = {}, // 已持仓行业只数 { 行业: 只数 }
  heldIndustryWeight = {}, // 已持仓行业成本 { 行业: 金额 }
  now = Date.now(),
  strategyVersion = 1,
} = {}) {
  // 候选池：按推荐优先级吐进来的全部候选（不再截前 maxPositions 只 —— 买不起 1 手的票再好也白搭，不能占掉名额）
  const list = (Array.isArray(rows) ? rows : []).slice(0, 500)
  const drafts = []

  for (const row of list) {
    const price = Number(row?.price)
    if (!row?.symbol || !(price > 0)) continue
    const plan = row.tech?.plan || null
    const stance = plan?.stance || ''
    const base = {
      id: `sim-${row.symbol}-${now}`,
      symbol: row.symbol,
      code: row.code || codeOf(row.symbol),
      name: row.name || '',
      industry: row.industry || '',
      stance,
      stanceLabel: plan?.label || stanceLabel(stance),
      score: Number.isFinite(row.score?.total) ? row.score.total : null,
      strategyVersion,
      stopLoss: Number.isFinite(plan?.stopLoss) ? plan.stopLoss : null,
      targets: Array.isArray(plan?.targets) ? plan.targets.slice(0, 2) : [],
      buyZone: Array.isArray(plan?.buyZone) ? plan.buyZone : null,
      budget: 0,
      qty: 0,
      triggerPrice: null,
      orderType: 'none',
      reason: '',
      status: 'skipped',
      createdAt: now,
      signalPrice: round2(price),
    }

    let orderType = 'none'
    let triggerPrice = null
    let reason = ''

    if (stance === 'buy_now') {
      orderType = 'market'
      triggerPrice = round2(price)
      reason = '回踩到位：按现价模拟买入'
    } else if (stance === 'wait_pullback' || stance === 'left_watch') {
      const limit = Number(plan?.buyZone?.[1])
      orderType = 'limit'
      triggerPrice = round2(limit > 0 ? limit : price)
      reason = `等回踩：挂限价 ${triggerPrice}，最新价 ≤ 挂单价时模拟买入`
    } else if (stance === 'breakout_watch') {
      const trigger = Number(plan?.triggerPrice ?? plan?.targets?.[0] ?? row.tech?.levels?.resistance?.[0])
      if (trigger > 0) {
        orderType = 'stop'
        triggerPrice = round2(trigger)
        reason = `等突破：挂 ${triggerPrice}，站上后模拟买入`
      } else {
        reason = '等突破：没有可用的压力位，不参与'
      }
    } else {
      reason = stance === 'avoid' ? '观望：趋势走坏，不参与' : '数据不足：不参与'
    }

    drafts.push({ ...base, orderType, triggerPrice, reason })
  }

  // ---------- 资金自适应分配 + 仓位管理 ----------
  // 文献口径：Markowitz 1952 / DeMiguel et al. 2009（分散，1/N 不输复杂优化）；
  //   Choueifaty & Coignard 2008（分散化比率）→ 单只上限 + 同行业只数/权重上限；
  //   Van Tharp 2008（percent risk model）→ 单笔最大亏损 ≤ riskPerTradePct% 总资金；
  //   Maillard et al. 2010（风险平价）/ Moreira & Muir 2017（波动率缩放）→ 加仓按「评分 × 波动率倒数」加权
  const account = Number(accountTotal) > 0 ? round2(Number(accountTotal)) : round2(capitalTotal)
  const indKey = (d) => String(d.industry || '').trim()
  const industryCount = new Map() // 已持仓行业只数（含本轮已买的）
  for (const [k, v] of Object.entries(heldIndustries && typeof heldIndustries === 'object' ? heldIndustries : {})) {
    const key = String(k || '').trim()
    const n = Math.round(Number(v) || 0)
    if (key && n > 0) industryCount.set(key, n)
  }
  const industryWeight = new Map() // 已持仓行业成本（含本轮已买的）
  for (const [k, v] of Object.entries(heldIndustryWeight && typeof heldIndustryWeight === 'object' ? heldIndustryWeight : {})) {
    const key = String(k || '').trim()
    const amt = round2(Number(v) || 0)
    if (key && amt > 0) industryWeight.set(key, amt)
  }
  const indCapAmount = maxIndustryWeightPct > 0 ? round2((account * maxIndustryWeightPct) / 100) : Infinity
  const indBlocked = (d, cnt = industryCount, wt = industryWeight) => {
    const key = indKey(d)
    if (!key) return false
    if (maxPerIndustry > 0 && (cnt.get(key) || 0) >= maxPerIndustry) return true
    if (maxIndustryWeightPct > 0 && (wt.get(key) || 0) >= indCapAmount - 0.005) return true
    return false
  }

  // 费用门槛评估用的「目标 1」：有目标位就用目标 1；没有（近期没压力位）按体系 +8% 估一个
  const targetForFee = (d) => {
    const t1 = Number(d.targets?.[0])
    if (t1 > Number(d.triggerPrice)) return t1
    const t2 = Number(d.targets?.[1])
    if (t2 > Number(d.triggerPrice)) return t2
    return round2(Number(d.triggerPrice) * 1.08)
  }

  let tradable = []
  for (const d of drafts) {
    if (d.orderType === 'none' || !(Number(d.triggerPrice) > 0)) continue
    // 费用门槛：1 手铺底（100 股）到目标 1 卖出，扣掉往返费用后净赚不到本金 MIN_NET_PROFIT_PCT% → 不买（做了白忙/倒亏）
    const econ = tradeEconomics({ entryPrice: d.triggerPrice, qty: 100, targetPrice: targetForFee(d) })
    if (econ && !econ.ok) {
      Object.assign(d, {
        orderType: 'none',
        triggerPrice: null,
        status: 'skipped',
        qty: 0,
        budget: 0,
        weightPct: null,
        reason: `费用门槛没过：目标1 ${round2(targetForFee(d))} 只涨 ${roundTo(((targetForFee(d) - d.triggerPrice) / d.triggerPrice) * 100, 2)}%（100 股毛收益 ${econ.gross} 元）− 往返费用 ${econ.fee} 元（佣金最低 5 元/笔 × 2 + 印花税 + 过户费，占本金 ${econ.feePct}%）= 净 ${econ.net} 元（${econ.netPct}%），不到门槛 ${MIN_NET_PROFIT_PCT}%（要净赚 ${econ.minNet} 元 → 目标价 ≥ ${econ.minTargetPrice}）→ 不做`,
      })
      continue
    }
    if (indBlocked(d)) {
      // 蛋不能放一个篮子：同行业只数 / 权重已满 → 不买这只（写清原因）
      Object.assign(d, {
        orderType: 'none',
        triggerPrice: null,
        status: 'skipped',
        qty: 0,
        budget: 0,
        weightPct: null,
        reason: `同行业篮子已满（${indKey(d)}：已持有 ${industryCount.get(indKey(d)) || 0} 只 / 同行业最多 ${maxPerIndustry} 只、权重 ≤ ${maxIndustryWeightPct}%），不买`,
      })
      continue
    }
    tradable.push(d)
  }
  // 行业分散：没持有过的行业优先（组内保持推荐优先级）
  if (industryCount.size) {
    const fresh = tradable.filter((d) => !(industryCount.get(indKey(d)) > 0))
    const same = tradable.filter((d) => industryCount.get(indKey(d)) > 0)
    tradable = [...fresh, ...same]
  }

  const buyFee = (price, qty) => estimateFee({ side: 'buy', price, qty, rules: FEE_RULES }).total
  const lotCostOf = (d) => {
    const p = Number(d.triggerPrice)
    if (!(p > 0)) return 0
    return round2(round2(p * 100) + buyFee(p, 100))
  }

  // ① 1 手铺底：按推荐优先级（行业分散后的顺序）逐只买 1 手，钱不够 / 同行业名额满了就跳过
  const bootstrap = (budget) => {
    let left = round2(budget)
    const picked = []
    const cnt = new Map(industryCount)
    const wt = new Map(industryWeight)
    for (const d of tradable) {
      if (picked.length >= maxPositions) break
      if (indBlocked(d, cnt, wt)) continue
      const cost = lotCostOf(d)
      if (cost > 0 && cost <= left + 1e-6) {
        picked.push(d)
        left = round2(left - cost)
        const key = indKey(d)
        if (key) {
          cnt.set(key, (cnt.get(key) || 0) + 1)
          wt.set(key, round2((wt.get(key) || 0) + cost))
        }
      }
    }
    return { picked, left }
  }

  // 现金缓冲按「总资金」算（已投入的也算占用）：本轮可投 = 可用资金 − 总资金 × cashReservePct%
  const reserve = round2(Math.min(capitalTotal, (account * cashReservePct) / 100))
  const investable0 = round2(Math.max(0, capitalTotal - reserve))
  let { picked, left: remaining } = bootstrap(investable0)
  let investable = investable0
  let smallCapital = false
  if (cashReservePct > 0 && investable0 < capitalTotal) {
    // 小资金让出缓冲：缓冲挡着就少买了 1 手时（1000 元买不起 980 元的一手、2000 元本可买 2 手）→ 用总资金再铺一次底
    // 只在「确实能多买至少 1 手」时才让（该出手时就出手），让不出来（买不起就是买不起）就不动
    const relaxed = bootstrap(capitalTotal)
    if (relaxed.picked.length > picked.length) {
      picked = relaxed.picked
      remaining = relaxed.left
      investable = round2(capitalTotal)
      smallCapital = true
    }
  }
  // 铺底（+ 让出缓冲后的铺底）剩下的钱 = 余钱加仓的预算


  if (!picked.length) {
    // 一只都买不起：把原因说清楚（最便宜的一手要多少钱）
    const cheapest = tradable
      .map((d) => ({ d, cost: lotCostOf(d) }))
      .filter((x) => x.cost > 0)
      .sort((a, b) => a.cost - b.cost)[0]
    const tip = cheapest
      ? `资金 ${round2(capitalTotal)} 元买不起任何 1 手：最便宜的一手是 ${cheapest.d.name || cheapest.d.code} 约 ${cheapest.cost} 元（100 股 + 费用）→ 把总资金调到 ≥ ${Math.ceil(cheapest.cost)} 元`
      : tradable.length === 0 && drafts.some((d) => /费用门槛没过/.test(d.reason))
        ? `没有可买的候选（都过不了费用门槛：目标1 扣掉往返费用后净赚不到本金 ${MIN_NET_PROFIT_PCT}%，小资金佣金最低 5 元/笔最伤）`
        : tradable.length === 0 && drafts.some((d) => /同行业篮子已满/.test(d.reason))
          ? '候选都属于已满的篮子（同行业只数 / 权重到上限）—— 没有新行业可买'
          : '没有可买的候选（都是观望 / 数据不足）'
    for (const d of drafts) {
      if (/同行业篮子已满/.test(d.reason) && d.status === 'skipped') continue // 保留更具体的原因
      if (/费用门槛没过/.test(d.reason) && d.status === 'skipped') continue // 保留「毛收益 − 费用 = 净收益」这笔账
      Object.assign(d, { orderType: 'none', status: 'skipped', qty: 0, budget: 0, triggerPrice: null, weightPct: null, reason: tip })
    }
    return { orders: drafts.map((d) => ({ ...d })), capitalTotal: round2(capitalTotal), accountTotal: account, investable: round2(capitalTotal), allocated: 0, smallCapital: false, createdAt: now }
  }

  // 组装阶段结果：入围的 1 手 pending，其余 skipped（保留原因）
  const pickedSet = new Set(picked.map((d) => d.symbol))
  const finalCnt = new Map(industryCount)
  for (const d of picked) {
    const key = indKey(d)
    if (key) finalCnt.set(key, (finalCnt.get(key) || 0) + 1)
  }
  for (const d of drafts) {
    if (!pickedSet.has(d.symbol)) {
      const wasTradable = d.orderType !== 'none' && Number(d.triggerPrice) > 0
      const key = indKey(d)
      const indFullNow = wasTradable && maxPerIndustry > 0 && key && (finalCnt.get(key) || 0) >= maxPerIndustry
      Object.assign(d, {
        status: 'skipped',
        qty: 0,
        budget: 0,
        weightPct: null,
        reason: wasTradable
          ? indFullNow
            ? `同行业名额已满（${key} 最多 ${maxPerIndustry} 只），没排上`
            : lotCostOf(d) > capitalTotal + 1e-6
              ? `1 手约 ${lotCostOf(d)} 元 > 可用资金 ${round2(capitalTotal)} 元，买不起（跳过，名额留给买得起的）`
              : `1 手铺底没排上（剩余资金不够 1 手，或超出最多 ${maxPositions} 只）`
          : d.reason,
      })
      continue
    }
    const cost = lotCostOf(d)
    Object.assign(d, {
      status: 'pending',
      qty: 100,
      budget: cost,
      reason: d.orderType === 'market' ? `1 手铺底（${cost} 元）：回踩到位按现价模拟买入` : `${d.reason} · 1 手铺底 ${cost} 元`,
    })
  }

  // ② 余钱加仓：按「评分 × 波动率倒数」加权（风险平价 / 波动率缩放）
  //    约束：每只 ≤ maxWeightPct% 总资金；同行业合计 ≤ maxIndustryWeightPct% 总资金；单笔最大亏损 ≤ riskPerTradePct% 总资金
  const capAmount = round2((account * maxWeightPct) / 100)
  const riskBudget = round2((account * riskPerTradePct) / 100)
  const winners = drafts.filter((d) => d.status === 'pending')
  if (remaining > 0 && winners.length) {
    const stopDistOf = (d) => {
      const px = Number(d.triggerPrice) || 0
      const stop = Number(d.stopLoss) || 0
      return px > 0 && stop > 0 && stop < px ? (px - stop) / px : 0.08 // 没有止损位就按体系典型 8% 估
    }
    const weightOf = (d) => Math.max(1, Number(d.score) || 1) / Math.max(0.02, stopDistOf(d))
    const sumW = winners.reduce((a, d) => a + weightOf(d), 0) || 1
    const indSpent = new Map(industryWeight)
    for (const d of winners) {
      const key = indKey(d)
      if (key) indSpent.set(key, round2((indSpent.get(key) || 0) + (Number(d.budget) || 0)))
    }
    let spent = 0
    for (const d of winners) {
      const price = Number(d.triggerPrice)
      const stop = Number(d.stopLoss)
      const perShareRisk = stop > 0 && stop < price ? price - stop : price * 0.08
      const riskLeft = Math.max(0, riskBudget - (Number(d.qty) || 0) * perShareRisk) // 1 手铺底已用掉的风险
      const key = indKey(d)
      const room = Math.max(0, capAmount - d.budget)
      const indRoom = key && maxIndustryWeightPct > 0 ? Math.max(0, indCapAmount - (indSpent.get(key) || 0)) : Infinity
      const want = Math.min(room, indRoom, (remaining * weightOf(d)) / sumW)
      const lot = lotCostOf(d)
      if (!(want > 0) || !(lot > 0)) continue
      const lotRisk = perShareRisk * 100
      const lots = Math.min(
        Math.floor(want / lot),
        Math.floor((remaining - spent) / lot),
        lotRisk > 0 ? Math.floor(riskLeft / lotRisk) : Infinity
      )
      if (!(lots > 0)) continue
      const addQty = lots * 100
      const addCost = round2(addQty * price + buyFee(price, addQty))
      if (addCost > remaining - spent + 1e-6) continue
      d.qty += addQty
      d.budget = round2(d.budget + addCost)
      spent = round2(spent + addCost)
      if (key) indSpent.set(key, round2((indSpent.get(key) || 0) + addCost))
    }
  }

  const orders = drafts.map((d) => ({ ...d }))
  let allocated = 0
  for (const d of orders) {
    if (d.status !== 'pending') continue
    d.weightPct = roundTo((d.budget / account) * 100, 2)
    if (d.backup) continue // 备选挂单不占本轮预算（共享可用资金，成交时才扣）
    allocated = round2(allocated + d.budget)
  }
  return { orders, capitalTotal: round2(capitalTotal), accountTotal: account, investable, allocated, smallCapital, createdAt: now }
}

/**
 * 买入资金检查：当前可用资金够不够本单（成交额 + 买入费用）
 * @returns { ok, cost, fee, cash, shortfall }
 */
export function canAffordBuy({ cash, price, qty, rules = FEE_RULES } = {}) {
  const p = Number(price) || 0
  const q = Math.round(Number(qty) || 0)
  const have = round2(Number(cash) || 0)
  const fee = p > 0 && q > 0 ? estimateFee({ side: 'buy', price: p, qty: q, rules }).total : 0
  const cost = p > 0 && q > 0 ? round2(round2(p * q) + fee) : 0
  const ok = q > 0 && p > 0 && cost <= have + 0.005
  return { ok, cost, fee, cash: have, shortfall: ok ? 0 : round2(Math.max(0, cost - have)) }
}

/** 1 手（100 股）成本（含买入费用）—— 给界面 / 测试用 */
export function lotCost(price, rules = FEE_RULES) {
  const p = Number(price)
  if (!(p > 0)) return 0
  return round2(round2(p * 100) + estimateFee({ side: 'buy', price: p, qty: 100, rules }).total)
}

/**
 * 用最新价检查挂单是否触发
 * @returns { triggered: [{ order, fillPrice }], pending: order[] }
 */
export function matchSimOrders(orders, quotes = {}) {
  const triggered = []
  const pending = []
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || o.status !== 'pending') continue
    const price = Number(quotes?.[o.symbol]?.price)
    if (!(price > 0)) {
      pending.push(o)
      continue
    }
    if (o.orderType === 'market') {
      triggered.push({ order: o, fillPrice: round2(Number(o.triggerPrice) > 0 ? o.triggerPrice : price) })
    } else if (o.orderType === 'limit' && Number.isFinite(o.triggerPrice) && price <= o.triggerPrice) {
      triggered.push({ order: o, fillPrice: round2(Math.min(o.triggerPrice, price)) })
    } else if (o.orderType === 'stop' && Number.isFinite(o.triggerPrice) && price >= o.triggerPrice) {
      triggered.push({ order: o, fillPrice: round2(Math.max(o.triggerPrice, price)) })
    } else {
      pending.push(o)
    }
  }
  return { triggered, pending }
}

/**
 * 自动卖出（纯函数）：按已成交买单上记的止损 / 两档目标判断要不要卖
 * @returns [{ symbol, name, shares, price, reason, kind: 'stop'|'target1'|'target2', orderId }]
 */
export function checkAutoSell({ holdings = [], quotes = {}, orders = [] } = {}) {
  const sells = []
  for (const h of Array.isArray(holdings) ? holdings : []) {
    const price = Number(quotes?.[h?.symbol]?.price)
    if (!(price > 0) || !(Number(h.shares) > 0)) continue
    const order = (Array.isArray(orders) ? orders : []).find((o) => o.symbol === h.symbol && o.status === 'filled' && o.orderType !== 'none')
    if (!order) continue
    const stop = Number(order.stopLoss)
    const t1 = Number(order.targets?.[0])
    const t2 = Number(order.targets?.[1])

    if (stop > 0 && price <= stop) {
      sells.push({ symbol: h.symbol, name: h.name || order.name || '', shares: h.shares, price, reason: '触发止损：清仓', kind: 'stop', orderId: order.id })
      continue
    }
    // 止盈也要过费用门槛（2027-01-03）：按持仓成本算「卖在现价」扣往返费用后是不是真赚（至少赚一笔手续费）
    const entryPx = Number(order.filledPrice) > 0 ? Number(order.filledPrice) : Number(order.triggerPrice)
    const econ = tradeEconomics({ entryPrice: entryPx, qty: h.shares, targetPrice: price })
    const profitOk = !econ || econ.ok
    if (t2 > 0 && price >= t2) {
      if (profitOk) {
        sells.push({ symbol: h.symbol, name: h.name || order.name || '', shares: h.shares, price, reason: '到第二目标：清仓', kind: 'target2', orderId: order.id })
        continue
      }
      // 价格到了目标但扣费后没赚够 → 不卖，等更高（下面继续看目标 1 也一样不满足）
      continue
    }
    if (t1 > 0 && price >= t1 && !order.target1Done) {
      if (!profitOk) continue // 目标 1 太近，扣掉往返费用不赚钱 → 先不卖，等价格站上含费用的止盈价
      const half = Math.floor(h.shares / 2 / 100) * 100
      const shares = half >= 100 ? half : h.shares
      sells.push({
        symbol: h.symbol,
        name: h.name || order.name || '',
        shares,
        price,
        reason: half >= 100 ? '到第一目标：减半止盈' : '到第一目标：不足 200 股，全部止盈',
        kind: 'target1',
        orderId: order.id,
      })
    }
  }
  return sells
}

/** 挂单离触发还差多少（%）：正数=还要等，0=已到位；无法计算给 null */
export function orderDistance(order, price) {
  const p = Number(price)
  const t = Number(order?.triggerPrice)
  if (!(p > 0) || !(t > 0)) return null
  if (order.orderType === 'stop') return roundTo(((t - p) / p) * 100, 2) // 还要涨多少
  return roundTo(((p - t) / p) * 100, 2) // 还要跌多少
}

/** 已分配（参与中 + 已成交）的委托预算合计（= 计划投入金额） */
export function simAllocated(orders = []) {
  return round2(
    (Array.isArray(orders) ? orders : [])
      .filter((o) => o && (o.status === 'pending' || o.status === 'filled'))
      .reduce((a, o) => a + (Number(o.budget) || 0), 0)
  )
}

/**
 * 「今日未参与的候选」展示用：只看 skipped 委托，按股票代码去重（同一只多轮重新生成过 → 只留最近一轮的原因）
 * 历史 localStorage 里可能攒了多轮 / 多天的 skipped（旧版本每次生成都追加一份）→ 这里过滤掉非今天的 + 去重，界面不再重复列同一只
 * @param orders state.paperOrders
 * @param today 指定日期 YYYY-MM-DD（默认今天）
 */
export function todaySkippedOrders(orders = [], { today = todayStr() } = {}) {
  const list = Array.isArray(orders) ? orders : []
  const map = new Map()
  list.forEach((o, i) => {
    if (!o || o.status !== 'skipped') return
    const key = String(o.symbol || o.code || '').trim()
    if (!key) return
    const at = Number(o.createdAt) || 0
    if (today && at > 0 && todayStr(at) !== today) return // 昨天 / 更早的「为什么没买」不算今日
    const prev = map.get(key)
    if (!prev || prev.at <= at) map.set(key, { o, at, i }) // 同一只留最近一轮
  })
  // 最近一轮的排前面（同一轮里保持原推荐顺序）
  return [...map.values()].sort((a, b) => b.at - a.at || a.i - b.i).map((x) => x.o)
}

/**
 * 账户汇总（同花顺口径）
 * @param args.view summarizePaper() 的输出
 */
export function summarizeSim({ capitalTotal = 0, orders = [], trades = [], view } = {}) {
  const capital = round2(Number(capitalTotal) || 0)
  const buys = (trades || []).filter((t) => t.side === 'buy')
  const sells = (trades || []).filter((t) => t.side === 'sell')
  const spent = round2(buys.reduce((a, t) => a + Number(t.price) * Number(t.qty) + (Number(t.fee) || 0), 0))
  const received = round2(sells.reduce((a, t) => a + Number(t.price) * Number(t.qty) - (Number(t.fee) || 0), 0))
  // 真实规则：买入挂单冻结资金（委托金额 + 手续费，= 挂单预算 budget）；撤单 / 失效 / 成交后释放
  const frozen = round2(
    (Array.isArray(orders) ? orders : [])
      .filter((o) => o && o.status === 'pending')
      .reduce((a, o) => a + (Number(o.budget) || 0), 0)
  )
  const cash = round2(capital - spent + received - frozen) // 可用资金 = 总资金 − 已买入 + 已回款 − 冻结
  const marketValue = round2(view?.totals?.marketValue ?? 0)
  const totalAssets = round2(cash + frozen + marketValue) // 总资产含冻结（冻结的钱还是你的）
  return {
    capitalTotal: capital,
    allocated: simAllocated(orders),
    frozen,
    cash,
    spent,
    received,
    marketValue,
    cost: round2(view?.totals?.cost ?? 0),
    unrealized: round2(view?.totals?.unrealized ?? 0),
    unrealizedPct: view?.totals?.unrealizedPct ?? 0,
    realized: round2(view?.totals?.realized ?? 0),
    fees: round2(view?.totals?.fees ?? 0),
    totalAssets,
    totalPnl: round2(totalAssets - capital),
    returnPct: capital > 0 ? round2(((totalAssets - capital) / capital) * 100) : 0,
    pendingCount: (orders || []).filter((o) => o.status === 'pending').length,
    positionCount: view?.holdings?.length ?? 0,
  }
}

/** 生成一笔模拟买入成交记录（挂单触发 / 市价单立即成交时用） */
export function simFillToTrade(order, fillPrice, { now = Date.now(), date, id, rules = FEE_RULES } = {}) {
  const price = round3(Number(fillPrice) || Number(order.triggerPrice) || 0)
  const qty = Math.round(Number(order.qty) || 0)
  if (!(price > 0) || !(qty > 0)) return null
  const fee = estimateFee({ side: 'buy', price, qty, rules }).total
  return {
    id: id || `simtrade-${order.symbol}-${now}`,
    symbol: order.symbol,
    code: order.code || codeOf(order.symbol),
    name: order.name || '',
    side: 'buy',
    price,
    qty,
    fee,
    date: date || new Date(now).toISOString().slice(0, 10),
    seq: 0,
    createdAt: now,
    note: `模拟组合 · ${order.reason || order.stanceLabel || ''}`.slice(0, 120),
  }
}

/** 生成一笔模拟卖出成交记录（自动止损/止盈时用） */
export function simSellToTrade(sell, { now = Date.now(), date, id, seq = 0, rules = FEE_RULES } = {}) {
  const price = round3(Number(sell.price) || 0)
  const qty = Math.round(Number(sell.shares) || 0)
  if (!(price > 0) || !(qty > 0)) return null
  const fee = estimateFee({ side: 'sell', price, qty, rules }).total
  return {
    id: id || `simsell-${sell.symbol}-${now}`,
    symbol: sell.symbol,
    code: sell.code || codeOf(sell.symbol),
    name: sell.name || '',
    side: 'sell',
    price,
    qty,
    fee,
    date: date || new Date(now).toISOString().slice(0, 10),
    seq,
    createdAt: now,
    note: `模拟组合 · ${sell.reason}`.slice(0, 120),
  }
}

/**
 * 资金流水（同花顺「资金流水」口径）：期初注入资金 → 追加资金（入金）→ 每笔成交的资金变动 → 逐笔余额
 * 全部由真实记录算出来（不伪造）：期初 = 当前总资金 − 追加资金合计；余额一路滚下来必须等于可用资金
 * @param deposits 追加资金记录 [{ id, date, amount, note, at }]
 * 返回按时间倒序（最新在上）；每笔含：业务类型、成交金额、手续费、资金变动、余额
 */
export function buildCashLedger({ capitalTotal, budgetTotal, trades = [], deposits = [] } = {}) {
  const capital = round2(Number(capitalTotal ?? budgetTotal ?? 0) || 0)
  const deps = (Array.isArray(deposits) ? deposits : [])
    .map((d, i) => ({ ...d, _i: i }))
    .filter((d) => round2(Number(d.amount) || 0) > 0)
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0) || a._i - b._i)
  const depositSum = round2(deps.reduce((a, d) => a + round2(Number(d.amount) || 0), 0))
  const base = round2(capital - depositSum) // 期初注入 = 总资金 − 追加资金合计

  const list = (Array.isArray(trades) ? trades : [])
    .map((t, i) => ({ ...t, _i: i }))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || (Number(a.seq) || 0) - (Number(b.seq) || 0) || a._i - b._i)

  // 把「追加资金」和「成交」按时间先后排在一起（追加资金是入金，先记；同一时刻按原始顺序）
  const stream = [
    ...deps.map((d) => ({ kind: 'deposit', at: Number(d.at) || 0, ord: 0, _i: d._i, dep: d })),
    ...list.map((t) => ({ kind: 'trade', at: Number(t.createdAt) || 0, ord: 1, _i: t._i, trade: t })),
  ].sort((a, b) => a.at - b.at || a.ord - b.ord || a._i - b._i)

  const entries = []
  let balance = base > 0 ? base : 0
  if (base > 0) {
    entries.push({
      key: 'init',
      source: 'init',
      date: '',
      createdAt: 0,
      type: 'in',
      label: '模拟资金注入',
      symbol: '',
      name: '',
      price: null,
      qty: 0,
      amount: base,
      fee: 0,
      change: base,
      balance,
      note: '模拟账户期初资金',
    })
  }
  for (const item of stream) {
    if (item.kind === 'deposit') {
      const d = item.dep
      const amount = round2(Number(d.amount) || 0)
      balance = round2(balance + amount)
      entries.push({
        key: `cap-${d.id || item._i}`,
        source: 'deposit',
        date: d.date || '',
        createdAt: Number(d.at) || 0,
        type: 'in',
        label: '追加资金',
        symbol: '',
        name: '',
        price: null,
        qty: 0,
        amount,
        fee: 0,
        change: amount,
        balance,
        note: d.note || '追加资金（入金）',
      })
      continue
    }
    const t = item.trade
    const amount = round2(Number(t.price) * Number(t.qty))
    const fee = round2(Number(t.fee) || 0)
    const change = t.side === 'buy' ? round2(-(amount + fee)) : round2(amount - fee)
    balance = round2(balance + change)
    entries.push({
      key: t.id,
      source: 'trade',
      date: t.date || '',
      createdAt: Number(t.createdAt) || 0,
      type: t.side === 'buy' ? 'buy' : 'sell',
      label: t.side === 'buy' ? '买入' : '卖出',
      symbol: t.symbol,
      name: t.name || '',
      price: round2(t.price),
      qty: Number(t.qty) || 0,
      amount,
      fee,
      change,
      balance,
      note: t.note || '',
    })
  }
  return entries.reverse()
}

/** 生成一条资产快照（按天去重时只保留当天最后一条） */
export function makeSnapshot(summary, { now = Date.now(), date } = {}) {
  const d = date || new Date(now).toISOString().slice(0, 10)
  return {
    date: d,
    at: now,
    capitalTotal: round2(summary?.capitalTotal ?? 0),
    totalAssets: round2(summary?.totalAssets ?? 0),
    cash: round2(summary?.cash ?? 0),
    marketValue: round2(summary?.marketValue ?? 0),
    totalPnl: round2(summary?.totalPnl ?? 0),
    returnPct: round2(summary?.returnPct ?? 0),
  }
}

/** 快照数组 → 按日期排序、按天去重（同一天保留 at 最大的一条）、最多留 recentDays 天 */
export function mergeSnapshots(list, snap, { recentDays = 120 } = {}) {
  const map = new Map()
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(String(s.date || ''))) continue
    const prev = map.get(s.date)
    if (!prev || Number(s.at) >= Number(prev.at)) map.set(s.date, s)
  }
  if (snap && /^\d{4}-\d{2}-\d{2}$/.test(String(snap.date || ''))) map.set(snap.date, snap)
  return [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-recentDays)
}

/** 当日盈亏：最新快照 - 上一个交易日快照（没有前一天就返回 null） */
export function dayPnl(snapshots = []) {
  const list = Array.isArray(snapshots) ? snapshots : []
  if (list.length < 2) return null
  const cur = list[list.length - 1]
  const prev = list[list.length - 2]
  return {
    pnl: round2(cur.totalAssets - prev.totalAssets),
    pct: prev.totalAssets > 0 ? round2(((cur.totalAssets - prev.totalAssets) / prev.totalAssets) * 100) : 0,
    date: cur.date,
    prevDate: prev.date,
  }
}

// ---------- 策略验证：按买入时机 / 策略版本归因 ----------

/**
 * 模拟账户的「策略验证」聚合（复盘用）：
 *   把每笔已成交买单按「买入时机 stance」「策略版本 strategyVersion」分组，
 *   统计已实现盈亏 / 浮动盈亏 / 合计盈亏 / 已清仓只数 / 胜率。
 * @param args.view summarizePaper() 的输出（rows 里每只有 realized / unrealized / shares）
 */
export function summarizeSimByStrategy({ orders = [], view } = {}) {
  const bySymbol = new Map((view?.rows || []).map((r) => [r.symbol, r]))
  const filled = (Array.isArray(orders) ? orders : []).filter((o) => o && o.status === 'filled' && o.orderType !== 'none')

  const group = (keyOf, labelOf) => {
    const map = new Map()
    for (const o of filled) {
      const r = bySymbol.get(o.symbol)
      if (!r) continue
      const key = keyOf(o)
      const cur =
        map.get(key) || { key, label: labelOf(o), count: 0, closed: 0, wins: 0, losses: 0, realized: 0, unrealized: 0, totalPnl: 0 }
      cur.count += 1
      const realized = Number(r.realized) || 0
      const unrealized = Number(r.shares) > 0 ? Number(r.unrealized) || 0 : 0
      cur.realized = round2(cur.realized + realized)
      cur.unrealized = round2(cur.unrealized + unrealized)
      cur.totalPnl = round2(cur.totalPnl + realized + unrealized)
      if (Number(r.shares) <= 0) {
        cur.closed += 1
        if (realized > 0) cur.wins += 1
        else if (realized < 0) cur.losses += 1
      }
      map.set(key, cur)
    }
    return [...map.values()]
      .map((g) => ({
        ...g,
        winRate: g.wins + g.losses > 0 ? roundTo((g.wins / (g.wins + g.losses)) * 100, 1) : null,
      }))
      .sort((a, b) => b.totalPnl - a.totalPnl)
  }

  return {
    byStance: group((o) => o.stance || 'unknown', (o) => o.stanceLabel || stanceLabel(o.stance)),
    byVersion: group((o) => String(o.strategyVersion ?? 1), (o) => `v${o.strategyVersion ?? 1}`),
    filledCount: filled.length,
  }
}

/**
 * 从模拟盘归因里读出的「策略校准建议」（规则化，只做提示，不自动改参数）
 */
export function simStrategyAdvice(validation, { minSamples = 3 } = {}) {
  const tips = []
  const stance = validation?.byStance || []
  const version = validation?.byVersion || []
  const total = validation?.filledCount || 0

  if (total === 0) {
    tips.push('模拟账户还没有成交：先在「模拟账户」里点「按今日选股生成模拟组合」，开始积累验证样本。')
    return tips
  }
  if (total < minSamples) {
    tips.push(`模拟盘已成交 ${total} 只，样本还少：至少 ${minSamples} 只之前先别急着改策略，让挂单和自动卖出跑一跑。`)
  }

  const profitable = stance.filter((g) => g.count >= 2 && g.totalPnl > 0)
  const losing = stance.filter((g) => g.count >= 2 && g.totalPnl < 0)
  for (const g of profitable) {
    tips.push(`「${g.label}」这组模拟合计 ${g.totalPnl > 0 ? '+' : ''}${g.totalPnl} 元（${g.count} 只）：这一类时机目前有效，可以保持。`)
  }
  for (const g of losing) {
    tips.push(`「${g.label}」这组模拟合计 ${g.totalPnl} 元（${g.count} 只）：这类时机目前不赚钱，考虑收紧（比如等回踩的价再低一点、突破的条件再严一点，或在门槛里排除这类票）。`)
  }
  const closedAll = stance.reduce((a, g) => a + g.closed, 0)
  const winsAll = stance.reduce((a, g) => a + g.wins, 0)
  const lossesAll = stance.reduce((a, g) => a + g.losses, 0)
  if (closedAll >= minSamples) {
    const wr = roundTo((winsAll / Math.max(1, winsAll + lossesAll)) * 100, 1)
    if (wr < 50) tips.push(`模拟盘已平仓 ${closedAll} 只，胜率 ${wr}%：说明止损/止盈位设得不合适或选股门槛偏松 —— 到「策略校准」里提高 ROE/股息率门槛，或把止损收紧一点。`)
    else tips.push(`模拟盘已平仓 ${closedAll} 只，胜率 ${wr}%：止损/止盈纪律目前正常。`)
  }
  if (version.length >= 2) {
    const best = version[0]
    const worst = version[version.length - 1]
    if (best.key !== worst.key) tips.push(`按策略版本看：${best.label} 的模拟合计盈亏最好（${best.totalPnl} 元），${worst.label} 最差（${worst.totalPnl} 元）—— 可以据此决定是否保留新版本。`)
  }
  if (!tips.length) tips.push('模拟盘样本还少，没有可靠结论：保持当前策略，等挂单触发、自动卖出跑出更多样本再调整。')
  return tips
}
