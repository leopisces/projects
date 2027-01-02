// 交易体系（单一事实源）：选股漏斗 → 买入三档 → 资金与风险 → 卖出纪律 → 验证与校准
//
// 这个文件只放「体系的口径与文案」，具体计算在 screen.js / indicators.js / plan.js / sim.js / backtest.js。
// 数字常量与 SIM_DEFAULTS / BACKTEST_DEFAULTS 对齐（tests/system.test.mjs 守着）。

import { round2 } from './format.js'
import { SIM_DEFAULTS } from './sim.js'
import { BACKTEST_DEFAULTS } from './backtest.js'

export const SYSTEM = {
  name: '质量价值 · 纪律买卖体系',
  version: '1.0',
  tagline: '用文献因子挑出好公司（质量 + 估值 + 分红），用纪律决定什么时候买、买多少、什么时候卖，再用三本账验证并小步校准。',
  disclaimer: '这是规则化的纪律工具：提高胜率底子、控制单笔亏损；不保证盈利，也不构成投资建议。',
  sizing: {
    capitalTotal: SIM_DEFAULTS.capitalTotal, // 100 万模拟总资金
    cashReservePct: SIM_DEFAULTS.cashReservePct, // 预留 5% 现金（按总资金）
    maxWeightPct: SIM_DEFAULTS.maxWeightPct, // 单只上限 20%（按总资金）
    maxPositions: SIM_DEFAULTS.maxPositions, // 最多 10 只（按总持仓只数）
    maxPerIndustry: SIM_DEFAULTS.maxPerIndustry, // 同行业最多 2 只
    maxIndustryWeightPct: SIM_DEFAULTS.maxIndustryWeightPct, // 同行业权重上限 40%
    riskPerTradePct: SIM_DEFAULTS.riskPerTradePct, // 单笔最大亏损 ≤ 总资金 2%（股数 × 止损距离）
    minNetProfitPct: 1, // 费用门槛：到目标 1 扣掉往返费用后净赚 ≥ 本金的 1%（否则不做 / 不卖）
    lotSize: 100, // 100 股整数倍
  },
  trade: {
    horizonDays: BACKTEST_DEFAULTS.horizonDays, // 持有 20 个交易日后到期重评
    pendingDays: BACKTEST_DEFAULTS.pendingDays, // 挂单有效期 5 个交易日
    maxRiskPerTradePct: 2, // 单笔最大亏损（占总资金）上限 2%
    stopDistancePct: 8, // 典型止损距离：第二支撑位下方 3%，约 6–10%
  },
  validate: {
    minSamplesToAdjust: 5, // 样本 ≥ 5 才动策略
    oneChangePerVersion: true, // 每次只改一个变量
  },
}

/** 单笔最大亏损占「总资金」的比例 = 单只上限 × 止损距离（%） */
export function maxLossPerTradePct({ maxWeightPct = SYSTEM.sizing.maxWeightPct, stopDistancePct = SYSTEM.trade.stopDistancePct } = {}) {
  return round2((Number(maxWeightPct) * Number(stopDistancePct)) / 100)
}

/** 单笔风险是否在体系允许的范围内 */
export function riskWithinLimit({ maxWeightPct, stopDistancePct } = {}) {
  return maxLossPerTradePct({ maxWeightPct, stopDistancePct }) <= SYSTEM.trade.maxRiskPerTradePct + 1e-9
}

export const SYSTEM_STEPS = [
  {
    id: 'screen',
    title: '① 选股漏斗',
    subtitle: '全市场 5000 只 → 硬门槛 → 5 因子打分 → 前 10 只',
    points: [
      '硬门槛（不满足直接剔除）：非 ST、EPS > 0、净利 > 0、ROE ≥ 12%、PE(TTM) 0–35、PB ≤ 8、股息率 ≥ 1%、总市值 ≥ 100 亿、上市 ≥ 5 年、非停牌',
      '质量 30（ROE 50% / 毛利率 25% / 每股经营现金流÷EPS 25%）· 成长 20 · 估值 20（PE 60% / PB 40%）· 分红 15（最近年报股息率）· 趋势 15（60 日涨幅，过热扣分）',
      '所有分数都是横截面排序：分高 ≠ 会涨，只是因子站得更靠前（文献：Fama-French、Novy-Marx、Sloan、Basu、QMJ、Liu-Stambaugh-Yuan…）',
      '只做总分前 10 只（可在策略面板改门槛与权重，存成新版本）',
    ],
  },
  {
    id: 'entry',
    title: '② 买入：三档时机',
    subtitle: '什么时候买，由买卖点（stance）决定',
    points: [
      '回踩到位（buy_now）：上升趋势 + 现价在 MA20 上方 ≤ 3% + 不超买 → 可分批，模拟盘按现价市价买入',
      '等回踩（wait_pullback）：上升趋势但离 MA20 已 > 3% 或短期偏热（RSI>70 / 触布林上轨 / 60 日涨 ≥ 50%）→ 挂限价在买入区上沿（MA20×0.98 ~ 1.015），5 个交易日内有效',
      '等突破（breakout_watch）：震荡市 → 挂在最近压力位，放量站上才买（突破单）',
      '观望（avoid）：均线空头排列 / 技术面偏空 → 不接飞刀，等站回 MA60 再评估；震荡超跌只允许轻仓试探',
    ],
  },
  {
    id: 'sizing',
    title: '③ 资金与风险',
    subtitle: '模拟盘怎么分（蛋不能放一个篮子）：资金自适应 + 单只 / 行业 / 单笔风险上限 + 波动率倒数加权',
    points: [
      '总资金默认 100 万（可手动输入 1,000～1 亿，可追加资金）；不固定只数、不硬摊：按推荐优先级逐只先买 1 手铺底（买得起才买，钱不够下一只就停），1 手铺底已分散到不同股票',
      '单只上限 20% 总资金（按账户总资金算）；单笔最大亏损 ≤ 2% 总资金（股数 × 止损距离，Van Tharp percent risk）；尽量预留 5% 现金（按总资金）',
      '蛋不能放一个篮子：同行业最多持有 2 只、同行业合计权重 ≤ 40%（Choueifaty & Coignard 2008）；已持仓不重复买；最多只数按总持仓只数算（≤ 10 只）',
      '余钱加仓按「评分 × 波动率倒数」加权（风险平价 Maillard 2010 / 波动率缩放 Moreira & Muir 2017）→ 波动大的买得少',
      '逐支基本面分析：ROE、毛利率、经营现金流 vs EPS、营收/净利、PE、PB、股息、市值、上市年限、成交额、换手率、60 日涨幅逐项对照标准给 A~D 评级',
      '买入 100 股整数倍、含费用（佣金万 2.5 最低 5 元 + 过户费 0.001%，卖出再加印花税 0.05%）；每笔必带止损（第二支撑位下方 3%，约 6–10%）',
      '费用门槛（2027-01-03 加）：目标 1 扣掉往返费用后净赚必须 ≥ 本金 1% 才做 —— 不达标直接不做（原因写明「毛收益 − 往返费用 = 净收益」）；小资金最痛：1000 元买 1 手，佣金最低 5 元/笔 × 2 ≈ 本金 1.8%',
    ],
  },
  {
    id: 'exit',
    title: '④ 卖出纪律',
    subtitle: '买之前就知道什么时候卖',
    points: [
      '触发止损（现价 ≤ 止损价）→ 无条件清仓（跳空低开则按开盘价）',
      '到目标 1（最近压力位 / 布林上轨 / 20 日高）→ 减半止盈；到目标 2 → 清仓；但目标 1 太近、扣掉往返费用赚不到本金 1% 时不卖（等站上「含费用的止盈价」）—— 5.74 入 5.78 出只赚 4 元、手续费 10.3 元那种不做',
      '跌破 MA60 → 清仓离场；跌破 MA20 且 3 个交易日不收回 → 减仓一半',
      '持有满 20 个交易日 → 到期重评（模拟盘自动了结、预测台账结算胜负）',
      '已持有且短期超买（RSI>70 / 触上轨 / 60 日涨超 50%）→ 先止盈一部分；不追高买入',
    ],
  },
  {
    id: 'validate',
    title: '⑤ 验证与校准',
    subtitle: '三本账互相印证，小步改策略',
    points: [
      '预测台账：每条决策记下记录价 / 评分 / 理由 / 策略版本 / 观察期 → 20 个交易日用真实走势结算，统计胜率与盈亏比',
      '模拟账户（100 万）：按买卖点自动下市价 / 限价 / 突破单，自动止损止盈 → 实时总资产、资金流水、按买入时机与策略版本归因',
      '历史回测：用过去一年日 K 逐日回放同一套规则（无未来数据）→ 胜率 / 平均收益 / 盈亏比 / 与上证指数同期对比',
      '校准规则：样本 ≥ 5 才动；每次只改一个变量并写原因 → 保存为新版本 → 在复盘页对比新旧版本表现',
    ],
  },
]

/** 纪律清单（Do / Don't），给体系页展示 */
export const SYSTEM_DISCIPLINE = {
  do: [
    '只在有买卖点计划（有买入区 + 止损 + 目标）时才考虑买',
    '先算清楚「买多少、止损在哪、亏多少」再下单（页面有模拟测算）',
    '到止损就走，到目标就分批止盈，不临时改计划',
    '每次策略改动只改一个变量，并写下原因（版本历史会留档）',
    '定期看三本账：预测台账、模拟账户、历史回测，用数据说话',
  ],
  dont: [
    '不追高：短期偏热（RSI>70 / 触布林上轨 / 60 日涨 ≥ 50%）不买，等回踩',
    '不接飞刀：均线空头排列 / 技术面偏空不买',
    '不满仓单押：单只 ≤ 20%，永远留现金',
    '不因为一两笔盈亏就推翻规则（样本 < 5 不动策略）',
    '不把历史回测 / 模拟盘收益当成未来承诺，不构成投资建议',
  ],
}
