// 选股策略：文献依据 + 因子打分 + 硬门槛 + 参数序列化（纯函数，server 与浏览器共用）
//
// 因子与文献的对应关系见 docs/策略方法论.md 与下面的 REFERENCES / FACTORS。
// 重要：所有分数只是「按公开文献里的长期有效因子给股票排队」，不构成收益承诺。

import { clamp, roundTo, round2, fmtNumber } from './format.js'

// ---------- 文献 ----------

export const REFERENCES = [
  {
    id: 'ff1993',
    kind: 'paper',
    short: 'Fama & French 1993',
    cite: 'Fama, E. F., & French, K. R. (1993). Common risk factors in the returns on stocks and bonds. Journal of Financial Economics, 33(1), 3–56.',
    doi: '10.1016/0304-405X(93)90023-5',
    use: '价值（HML）与规模（SMB）是解释股票长期横截面收益的经典因子 → 估值与市值维度',
  },
  {
    id: 'ff2015',
    kind: 'paper',
    short: 'Fama & French 2015',
    cite: 'Fama, E. F., & French, K. R. (2015). A five-factor asset pricing model. Journal of Financial Economics, 116(1), 1–22.',
    doi: '10.1016/j.jfineco.2014.10.010',
    use: '在规模、价值之外加入盈利能力（RMW）与投资风格（CMA）→ 质量、成长维度',
  },
  {
    id: 'novymarx2013',
    kind: 'paper',
    short: 'Novy-Marx 2013',
    cite: 'Novy-Marx, R. (2013). The other side of value: The gross profitability premium. Journal of Financial Economics, 108(1), 1–28.',
    doi: '10.1016/j.jfineco.2013.01.003',
    use: '毛利率（gross profitability）比净利润更能预测长期收益 → 质量维度中毛利率权重 25%',
  },
  {
    id: 'sloan1996',
    kind: 'paper',
    short: 'Sloan 1996',
    cite: 'Sloan, R. G. (1996). Do stock prices fully reflect information in accruals and cash flows about future earnings? The Accounting Review, 71(3), 289–315.',
    doi: '10.2308/tar-9608042309',
    use: '应计异象：利润里现金含量越高，盈利质量越高 → 质量维度中「每股经营现金流 / EPS」权重 25%',
  },
  {
    id: 'piotroski2000',
    kind: 'paper',
    short: 'Piotroski 2000',
    cite: 'Piotroski, J. D. (2000). Value investing: The use of historical financial statement information to separate winners from losers. Journal of Accounting Research, 38, 1–41.',
    doi: '10.2307/2672906',
    use: 'F-Score 用盈利、现金流、负债、运营效率九项区分赢家与输家 → 盈利/现金流的硬性排除（亏损股直接剔除）',
  },
  {
    id: 'basu1977',
    kind: 'paper',
    short: 'Basu 1977',
    cite: 'Basu, S. (1977). Investment performance of common stocks in relation to their price-earnings ratios: A test of the efficient market hypothesis. The Journal of Finance, 32(3), 663–682.',
    doi: '10.2307/2326304',
    use: '低市盈率效应：PE 较低的股票组合长期跑赢 → 估值维度中 PE(TTM) 权重 60%',
  },
  {
    id: 'lsy2019',
    kind: 'paper',
    short: 'Liu, Stambaugh & Yuan 2019',
    cite: 'Liu, J., Stambaugh, R. F., & Yuan, Y. (2019). Size and value in China. Journal of Financial Economics, 134(1), 48–69.',
    doi: '10.1016/j.jfineco.2019.03.008',
    use: '中国 A 股三因子：剔除最小 30% 的壳股/小市值股；价值因子用 EP（盈利/价格）比 BM 更有效 → 市值下限 100 亿 + 以 PE 为核心估值因子',
  },
  {
    id: 'jt1993',
    kind: 'paper',
    short: 'Jegadeesh & Titman 1993',
    cite: 'Jegadeesh, N., & Titman, S. (1993). Returns to buying winners and selling losers: Implications for stock market efficiency. The Journal of Finance, 48(1), 65–91.',
    doi: '10.1111/j.1540-6261.1993.tb04702.x',
    use: '中期动量（3–12 个月）→ 趋势维度；但 A 股动量偏弱且反转明显，所以只给 15% 权重并对「过热」扣分',
  },
  {
    id: 'amp2013',
    kind: 'paper',
    short: 'Asness, Moskowitz & Pedersen 2013',
    cite: 'Asness, C. S., Moskowitz, T. J., & Pedersen, L. H. (2013). Value and momentum everywhere. The Journal of Finance, 68(3), 929–985.',
    doi: '10.1111/jofi.12021',
    use: '价值与动量在各市场普遍存在且负相关 → 价值与趋势同时进模型，避免单押一个因子',
  },
  {
    id: 'qmj2019',
    kind: 'paper',
    short: 'Asness, Frazzini & Pedersen 2019',
    cite: 'Asness, C. S., Frazzini, A., & Pedersen, L. H. (2019). Quality minus junk. Review of Accounting Studies, 24(1), 34–112.',
    doi: '10.1007/s11142-018-9470-2',
    use: '质量的四个维度：盈利能力、成长、安全性（低负债/低波动）、分红（payout）→ 质量 + 分红维度',
  },
  {
    id: 'nmv2016',
    kind: 'paper',
    short: 'Novy-Marx & Velikov 2016',
    cite: 'Novy-Marx, R., & Velikov, M. (2016). A taxonomy of anomalies and their trading costs. The Review of Financial Studies, 29(1), 104–147.',
    doi: '10.1093/rfs/hhv063',
    use: '异常因子的超额收益会被交易成本吃掉 → 长期持有（低换手）、记录决策并对照真实走势，避免频繁调参',
  },
  {
    id: 'csiDividend',
    kind: 'rule',
    short: '中证红利指数编制方案',
    cite: '中证指数有限公司《中证红利指数编制方案》（指数代码 000922），中证指数官网 csindex.com.cn。',
    doi: '',
    url: 'https://www.csindex.com.cn',
    use: '红利样本要求「过去两年连续现金分红、股息率排序靠前」→ 分红维度只看真实现金股息（最近年报每股分红 / 现价）',
  },
  {
    id: 'ff1970',
    kind: 'paper',
    short: 'Fama 1970',
    cite: 'Fama, E. F. (1970). Efficient capital markets: A review of theory and empirical work. The Journal of Finance, 25(2), 383–417.',
    doi: '10.2307/2325486',
    use: '弱式有效市场：历史价格里没有稳定的可预测性 → 技术信号只当纪律工具（买卖参考位），不参与选股打分',
  },
  {
    id: 'mp2016',
    kind: 'paper',
    short: 'McLean & Pontiff 2016',
    cite: 'McLean, R. D., & Pontiff, J. (2016). Does academic research destroy stock return predictability? The Journal of Finance, 71(1), 5–32.',
    doi: '10.1111/jofi.12365',
    use: '学术异象公开发表后超额收益显著衰减 → 因子要定期用真实走势复盘检验，不能一劳永逸',
  },
  {
    id: 'graham',
    kind: 'book',
    short: 'Graham《The Intelligent Investor》',
    cite: 'Graham, B. (2003). The Intelligent Investor (Rev. ed.). HarperBusiness. ISBN 978-0060555665. 第 8 章「市场先生」与第 20 章「安全边际」。',
    doi: '',
    isbn: '978-0060555665',
    publisher: 'HarperBusiness',
    use: '安全边际与长期持有：不在过热时追高、先定止损位 → 趋势过热的扣分规则与参考止损位',
  },
  {
    id: 'carhart1997',
    kind: 'paper',
    short: 'Carhart 1997',
    cite: 'Carhart, M. M. (1997). On persistence in mutual fund performance. The Journal of Finance, 52(1), 57–82.',
    doi: '10.1111/j.1540-6261.1997.tb03808.x',
    use: '四因子模型补上动量因子 → 中期动量有效，但 A 股偏弱（见 Kang et al. 2002）：趋势只给 15% 权重且对过热扣分',
  },
  {
    id: 'odean1998',
    kind: 'paper',
    short: 'Odean 1998',
    cite: 'Odean, T. (1998). Are investors reluctant to realize their losses? The Journal of Finance, 53(5), 1775–1798.',
    doi: '10.1111/0022-1082.00072',
    use: '处置效应：散户倾向于「拿住亏损、卖掉盈利」→ 体系强制「到止损就走、到目标分批止盈」',
  },
  {
    id: 'barber2000',
    kind: 'paper',
    short: 'Barber & Odean 2000',
    cite: 'Barber, B. M., & Odean, T. (2000). Trading is hazardous to your wealth: The common stock investment performance of individual investors. The Journal of Finance, 55(2), 773–806.',
    doi: '10.1111/0022-1082.00226',
    use: '过度交易显著降低个人投资者净收益 → 低换手：只在信号触发时交易、20 个交易日观察期',
  },
  {
    id: 'bali2011',
    kind: 'paper',
    short: 'Bali, Cakici & Whitelaw 2011',
    cite: 'Bali, T. G., Cakici, N., & Whitelaw, R. F. (2011). Maxing out: Stocks as lotteries and the cross-section of expected returns. Journal of Financial Economics, 99(2), 427–446.',
    doi: '10.1016/j.jfineco.2010.08.014',
    use: 'MAX 效应：近期出现极端单日大涨的股票未来收益偏低 → 体系「不追高」：RSI>70 / 触布林上轨 / 60 日涨 ≥ 50% 不买，等回踩',
  },
  {
    id: 'ang2006',
    kind: 'paper',
    short: 'Ang, Hodrick, Xing & Zhang 2006',
    cite: 'Ang, A., Hodrick, R. J., Xing, Y., & Zhang, X. (2006). The cross-section of volatility and expected returns. The Journal of Finance, 61(1), 259–299.',
    doi: '10.1111/j.1540-6261.2006.00836.x',
    use: '低波动异象：高波动股票长期收益反而更低 → 单只上限 20% + 每笔止损，把组合波动压住',
  },
  {
    id: 'kang2002',
    kind: 'paper',
    short: 'Kang, Liu & Ni 2002',
    cite: 'Kang, J., Liu, M.-H., & Ni, S. X. (2002). Contrarian and momentum strategies in the China stock market: 1993–2000. Pacific-Basin Finance Journal, 10(3), 243–265.',
    doi: '10.1016/S0927-538X(02)00046-X',
    use: 'A 股短期反转明显、动量偏弱 → 趋势因子权重低（15%）、对 60 日涨幅过热扣分；更看重质量与估值',
  },
  {
    id: 'hou2020',
    kind: 'paper',
    short: 'Hou, Xue & Zhang 2020',
    cite: 'Hou, K., Xue, C., & Zhang, L. (2020). Replicating anomalies. The Review of Financial Studies, 33(5), 2019–2133.',
    doi: '10.1093/rfs/hhy131',
    use: '严格复现下大量异象失效 → 因子要少而稳（5 个），必须样本外验证（历史回测 + 100 万模拟盘）',
  },
  {
    id: 'jensen2023',
    kind: 'paper',
    short: 'Jensen, Kelly & Pedersen 2023',
    cite: 'Jensen, T. I., Kelly, B., & Pedersen, L. H. (2023). Is there a replication crisis in finance? The Journal of Finance, 78(5), 2465–2518.',
    doi: '10.1111/jofi.13249',
    use: '贝叶斯收缩下多数因子仍可复现 → 用多因子组合而不是单一因子押注',
  },
  {
    id: 'asness2017',
    kind: 'paper',
    short: 'Asness, Chandra, Ilmanen & Israel 2017',
    cite: 'Asness, C. S., Chandra, S., Ilmanen, A., & Israel, R. (2017). Contrarian factor timing is deceptively difficult. The Journal of Portfolio Management, 43(5), 72–87.',
    doi: '10.3905/jpm.2017.43.5.072',
    use: '因子择时很难 → 不按近期表现大改权重：每次只改一个变量 + 写原因 + 存版本 + 用三本账对比',
  },
  {
    id: 'markowitz1952',
    kind: 'paper',
    short: 'Markowitz 1952',
    cite: 'Markowitz, H. (1952). Portfolio selection. The Journal of Finance, 7(1), 77–91.',
    doi: '10.2307/2975974',
    use: '分散化是唯一的「免费午餐」→ 最多 10 只、单只 ≤ 20%、留 5% 现金',
  },
  {
    id: 'hurst2017',
    kind: 'paper',
    short: 'Hurst, Ooi & Pedersen 2017',
    cite: 'Hurst, B., Ooi, Y. H., & Pedersen, L. H. (2017). A century of evidence on trend-following investing. The Journal of Portfolio Management, 44(1), 15–29.',
    doi: '10.3905/jpm.2017.44.1.015',
    use: '趋势跟踪上百年的长期证据 → 趋势只作为辅助因子（15%）与买卖点参考，不单押',
  },
  {
    id: 'grahamdodd1934',
    kind: 'book',
    short: 'Graham & Dodd《Security Analysis》',
    cite: 'Graham, B., & Dodd, D. L. (1934). Security Analysis. McGraw-Hill.（安全边际与内在价值）',
    publisher: 'McGraw-Hill',
    use: '安全边际：只在价格低于内在价值时买 → 估值门槛（PE/PB）+ 止损位',
  },
  {
    id: 'lynch1989',
    kind: 'book',
    short: 'Lynch《One Up on Wall Street》',
    cite: 'Lynch, P. (1989). One Up on Wall Street. Simon & Schuster.（彼得·林奇的成功投资）',
    publisher: 'Simon & Schuster',
    use: '买你了解的好公司并长期持有 → 质量因子 + 个股页的基本面与公告核查',
  },
  {
    id: 'fisher1958',
    kind: 'book',
    short: 'Fisher《Common Stocks and Uncommon Profits》',
    cite: 'Fisher, P. A. (1958). Common Stocks and Uncommon Profits. Harper & Brothers.（怎样选择成长股）',
    publisher: 'Harper & Brothers',
    use: '重视公司质量与管理层的长期成长能力 → 质量 + 成长因子',
  },
  {
    id: 'oneil1988',
    kind: 'book',
    short: "O'Neil《How to Make Money in Stocks》",
    cite: "O'Neil, W. J. (1988). How to Make Money in Stocks. McGraw-Hill.（CAN SLIM；突破买点、7–8% 止损）",
    publisher: 'McGraw-Hill',
    use: '突破买点要放量站上压力位 + 严格 7–8% 止损 → 「等突破」委托与「跌破止损无条件清仓」',
  },
  {
    id: 'dorsey2004',
    kind: 'book',
    short: 'Dorsey《The Five Rules for Successful Stock Investing》',
    cite: 'Dorsey, P. (2004). The Five Rules for Successful Stock Investing. Wiley.（股市真规则）',
    publisher: 'Wiley',
    use: '护城河：高 ROE、高毛利率的「持续性」→ 质量因子（ROE 50% + 毛利率 25%）',
  },
  {
    id: 'marks2011',
    kind: 'book',
    short: 'Marks《The Most Important Thing》',
    cite: 'Marks, H. (2011). The Most Important Thing: Uncommon Sense for the Thoughtful Investor. Columbia University Press.（投资最重要的事）',
    publisher: 'Columbia University Press',
    use: '先想「会亏多少」再想赚多少；周期与风险控制 → 单笔最大亏损 ≤ 2% 总资金、留 5% 现金',
  },
  {
    id: 'damodaran2012',
    kind: 'book',
    short: 'Damodaran《Investment Valuation》',
    cite: 'Damodaran, A. (2012). Investment Valuation (3rd ed.). Wiley.（估值教材）',
    publisher: 'Wiley',
    use: '相对估值的合理区间与局限 → PE(TTM) 60% + PB 40%，且设上限（PE ≤ 35、PB ≤ 8）',
  },
  {
    id: 'penman2013',
    kind: 'book',
    short: 'Penman《Financial Statement Analysis and Security Valuation》',
    cite: 'Penman, S. H. (2013). Financial Statement Analysis and Security Valuation (5th ed.). McGraw-Hill.（财务报表分析与证券估值）',
    publisher: 'McGraw-Hill',
    use: '利润的现金含量与应计质量 → 质量因子里「每股经营现金流 ÷ EPS」占 25%',
  },
  {
    id: 'greenblatt2005',
    kind: 'book',
    short: 'Greenblatt《The Little Book That Beats the Market》',
    cite: 'Greenblatt, J. (2005). The Little Book That Beats the Market. Wiley.（ magic formula：高资本回报 + 低估值）',
    publisher: 'Wiley',
    use: '「好公司 + 便宜」双条件（ROE/资本回报 + 低 PE）→ 质量 + 估值双因子同时进模型',
  },
  {
    id: 'ilmanen2011',
    kind: 'book',
    short: 'Ilmanen《Expected Returns》',
    cite: 'Ilmanen, A. (2011). Expected Returns: An Investor’s Guide to Harvesting Market Rewards. Wiley.',
    publisher: 'Wiley',
    use: '收益来源（价值、动量、carry、波动率）全景 → 用 5 个互补因子而不是单押一个',
  },
  {
    id: 'ang2014',
    kind: 'book',
    short: 'Ang《Asset Management》',
    cite: 'Ang, A. (2014). Asset Management: A Systematic Approach to Factor Investing. Oxford University Press.',
    publisher: 'Oxford University Press',
    use: '因子投资教材：因子就是风险敞口，要分散、要控风险预算 → 因子权重 + 单只上限 20%',
  },
  {
    id: 'grinold2000',
    kind: 'book',
    short: 'Grinold & Kahn《Active Portfolio Management》',
    cite: 'Grinold, R. C., & Kahn, R. N. (2000). Active Portfolio Management (2nd ed.). McGraw-Hill.',
    publisher: 'McGraw-Hill',
    use: '风险预算与信息比率：把风险分配到多个独立赌注上 → 单笔风险 ≤ 2%、最多 10 只',
  },
  {
    id: 'bogle2007',
    kind: 'book',
    short: 'Bogle《The Little Book of Common Sense Investing》',
    cite: 'Bogle, J. C. (2007). The Little Book of Common Sense Investing. Wiley.',
    publisher: 'Wiley',
    use: '成本与基准意识：费用会吃掉收益，必须和基准比 → 显式计手续费、回测与上证指数同期对比',
  },
  {
    id: 'tang2015',
    kind: 'book',
    short: '唐朝《手把手教你读财报》',
    cite: '唐朝 (2015). 手把手教你读财报. 中国经济出版社.（A 股财报实操）',
    publisher: '中国经济出版社',
    use: 'A 股财报阅读顺序：先看现金流与负债、警惕「利润好看现金难看」→ 现金流质量硬指标与风险标签',
  },
  {
    id: 'demiguel2009',
    kind: 'paper',
    short: 'DeMiguel, Garlappi & Uppal 2009',
    cite: 'DeMiguel, V., Garlappi, L., & Uppal, R. (2009). Optimal versus naive diversification: How inefficient is the 1/N portfolio strategy? Review of Financial Studies, 22(5), 1915–1953.',
    doi: '10.1093/rfs/hhm075',
    use: '1/N 等权分散不输复杂的均值方差优化 → 蛋不能放一个篮子：最多只数、已持仓不重复买、1 手铺底分散到不同股票',
  },
  {
    id: 'choueifaty2008',
    kind: 'paper',
    short: 'Choueifaty & Coignard 2008',
    cite: 'Choueifaty, Y., & Coignard, Y. (2008). Toward maximum diversification. Journal of Portfolio Management, 35(1), 40–51.',
    doi: '10.3905/jpm.2008.35.1.40',
    use: '分散化比率（加权平均波动 / 组合波动）→ 组合构建要限制单只与行业集中：单只 ≤ 20%、同行业最多 2 只且 ≤ 40%',
  },
  {
    id: 'maillard2010',
    kind: 'paper',
    short: 'Maillard, Roncalli & Teïletche 2010',
    cite: 'Maillard, S., Roncalli, T., & Teïletche, J. (2010). The properties of equally weighted risk contribution portfolios. Journal of Portfolio Management, 36(4), 60–70.',
    doi: '10.3905/jpm.2010.36.4.060',
    use: '等风险贡献（风险平价）：每只贡献同样风险 → 余钱加仓按「评分 × 波动率倒数」加权（止损距离作波动代理，波动大配得少）',
  },
  {
    id: 'moreira2017',
    kind: 'paper',
    short: 'Moreira & Muir 2017',
    cite: 'Moreira, A., & Muir, T. (2017). Volatility-managed portfolios. Journal of Finance, 72(4), 1611–1644.',
    doi: '10.1111/jofi.12513',
    use: '按波动率缩放仓位能提高风险调整后收益 → 加仓金额按波动率倒数缩放（波动越大买得越少）',
  },
  {
    id: 'tharp2008',
    kind: 'book',
    short: 'Van Tharp《Definitive Guide to Position Sizing》',
    cite: 'Tharp, V. K. (2008). Definitive Guide to Position Sizing: How to Evaluate Your System and Use Position Sizing to Meet Your Objectives. IITM, Cary, NC.',
    publisher: 'International Institute of Trading Mastery (IITM)',
    use: 'Percent Risk Model：单笔风险 = 股数 × 止损距离 ≤ 总资金 2% → 每只买入股数受「单笔最大亏损 ≤ riskPerTradePct% 总资金」约束',
  },
  {
    id: 'sseRules',
    kind: 'rule',
    short: '上交所 / 深交所交易规则',
    cite: '上海证券交易所《交易规则》（现行）：买入 100 股整数倍、T+1 交收、主板涨跌幅 ±10%。https://www.sse.com.cn',
    url: 'https://www.sse.com.cn',
    use: '买入数量 100 股整数倍、卖出可零股、T+1 → 数量校验（validateQty）与模拟盘成交口径',
  },
]

export const REF_BY_ID = Object.fromEntries(REFERENCES.map((r) => [r.id, r]))

// ---------- 因子 ----------

export const FACTORS = [
  { id: 'quality', label: '质量', weightKey: 'quality', note: 'ROE 50% · 毛利率 25% · 经营现金流/EPS 25%', refs: ['ff2015', 'novymarx2013', 'sloan1996', 'piotroski2000', 'qmj2019', 'dorsey2004', 'penman2013', 'greenblatt2005'] },
  { id: 'growth', label: '成长', weightKey: 'growth', note: '营收同比 50% · 净利同比 50%（增速过高不加分）', refs: ['ff2015', 'qmj2019', 'fisher1958', 'lynch1989'] },
  { id: 'value', label: '估值', weightKey: 'value', note: 'PE(TTM) 60% · PB 40%', refs: ['basu1977', 'ff1993', 'lsy2019', 'grahamdodd1934', 'damodaran2012'] },
  { id: 'dividend', label: '分红', weightKey: 'dividend', note: '最近年报每股现金分红 / 现价', refs: ['csiDividend', 'qmj2019', 'bogle2007'] },
  { id: 'trend', label: '趋势', weightKey: 'trend', note: '60 日涨幅：温和向上最优，过热/深跌扣分', refs: ['jt1993', 'amp2013', 'graham', 'carhart1997', 'kang2002', 'hurst2017', 'bali2011'] },
]

export const WEIGHT_FIELDS = [
  { key: 'quality', label: '质量' },
  { key: 'growth', label: '成长' },
  { key: 'value', label: '估值' },
  { key: 'dividend', label: '分红' },
  { key: 'trend', label: '趋势' },
]

export const THRESHOLD_FIELDS = [
  { key: 'minRoe', label: 'ROE 下限', unit: '%', min: -50, max: 60, step: 1 },
  { key: 'maxPe', label: 'PE(TTM) 上限', unit: '倍', min: 0, max: 200, step: 1 },
  { key: 'maxPb', label: 'PB 上限', unit: '倍', min: 0, max: 30, step: 0.1 },
  { key: 'minDivYield', label: '股息率下限', unit: '%', min: 0, max: 15, step: 0.1 },
  { key: 'minMarketCap', label: '市值下限', unit: '亿元', min: 0, max: 20000, step: 10 },
  { key: 'minListYears', label: '上市年限下限', unit: '年', min: 0, max: 30, step: 1 },
]

export const DEFAULT_STRATEGY = {
  version: 1,
  name: '长期持有 · 质量+分红',
  weights: { quality: 30, growth: 20, value: 20, dividend: 15, trend: 15 },
  thresholds: { minRoe: 12, maxPe: 35, maxPb: 8, minDivYield: 1, minMarketCap: 100, minListYears: 5 },
  calibration: { biasPct: 0, rangeScale: 1 }, // 预测校准（系统自进化按「实际 − 预测」的偏差改）：预期收益修正 % / 预期区间放大倍数
  note: '初始策略：长期持有 · 质量+分红',
  updatedAt: 0,
}

/** 预测校准：biasPct（预期收益修正 %，±15）/ rangeScale（预期区间放大倍数，0.6~2.5） */
export function normalizeCalibration(input) {
  const src = input && typeof input === 'object' ? input : {}
  return {
    biasPct: clamp(num(src.biasPct, 0), -15, 15),
    rangeScale: clamp(num(src.rangeScale, 1), 0.6, 2.5),
  }
}

export const PRESETS = [
  {
    id: 'longterm',
    name: '长期持有 · 质量+分红',
    desc: 'ROE ≥ 12%、PE ≤ 35、PB ≤ 8、股息率 ≥ 1%、市值 ≥ 100 亿、上市 ≥ 5 年',
    weights: { quality: 30, growth: 20, value: 20, dividend: 15, trend: 15 },
    thresholds: { minRoe: 12, maxPe: 35, maxPb: 8, minDivYield: 1, minMarketCap: 100, minListYears: 5 },
  },
  {
    id: 'quality',
    name: '质量成长',
    desc: 'ROE ≥ 15%、PE ≤ 50、PB ≤ 12、市值 ≥ 100 亿、上市 ≥ 3 年',
    weights: { quality: 32, growth: 28, value: 15, dividend: 10, trend: 15 },
    thresholds: { minRoe: 15, maxPe: 50, maxPb: 12, minDivYield: 0, minMarketCap: 100, minListYears: 3 },
  },
  {
    id: 'dividend',
    name: '红利收息',
    desc: '股息率 ≥ 3.5%、ROE ≥ 8%、PE ≤ 30、PB ≤ 2.5、市值 ≥ 100 亿',
    weights: { quality: 20, growth: 10, value: 20, dividend: 35, trend: 15 },
    thresholds: { minRoe: 8, maxPe: 30, maxPb: 2.5, minDivYield: 3.5, minMarketCap: 100, minListYears: 5 },
  },
  {
    id: 'value',
    name: '低估值',
    desc: 'PE ≤ 12、PB ≤ 1.5、ROE ≥ 8%、市值 ≥ 100 亿、上市 ≥ 5 年',
    weights: { quality: 20, growth: 10, value: 40, dividend: 15, trend: 15 },
    thresholds: { minRoe: 8, maxPe: 12, maxPb: 1.5, minDivYield: 0, minMarketCap: 100, minListYears: 5 },
  },
]

// ---------- 策略归一 / 序列化 ----------

function num(v, d) {
  const x = Number(v)
  return Number.isFinite(x) ? x : d
}

export function normalizeWeights(input) {
  const out = {}
  for (const f of WEIGHT_FIELDS) out[f.key] = clamp(num(input?.[f.key], DEFAULT_STRATEGY.weights[f.key]), 0, 100)
  return out
}

export function normalizeThresholds(input) {
  const out = {}
  for (const f of THRESHOLD_FIELDS) out[f.key] = clamp(num(input?.[f.key], DEFAULT_STRATEGY.thresholds[f.key]), f.min, f.max)
  return out
}

export function normalizeStrategy(input) {
  const src = input && typeof input === 'object' ? input : {}
  return {
    version: Math.max(1, Math.round(num(src.version, 1))),
    name: String(src.name || DEFAULT_STRATEGY.name).slice(0, 40),
    weights: normalizeWeights(src.weights),
    thresholds: normalizeThresholds(src.thresholds),
    calibration: normalizeCalibration(src.calibration),
    note: String(src.note || '').slice(0, 200),
    updatedAt: num(src.updatedAt, 0),
  }
}

/** 权重合计（UI 校验用：应等于 100 或按比例归一） */
export function weightSum(weights) {
  return WEIGHT_FIELDS.reduce((a, f) => a + num(weights?.[f.key], 0), 0)
}

export function strategyToQuery(strategy) {
  const s = normalizeStrategy(strategy)
  const p = new URLSearchParams()
  p.set('w', WEIGHT_FIELDS.map((f) => s.weights[f.key]).join(','))
  for (const f of THRESHOLD_FIELDS) p.set(f.key, String(s.thresholds[f.key]))
  return p.toString()
}

export function strategyFromQuery(query) {
  const p = typeof query === 'string' ? new URLSearchParams(query.replace(/^\?/, '')) : query
  const src = p && typeof p.get === 'function' ? p : new URLSearchParams()
  const weights = {}
  // 没有 w 参数（例如 /api/stock?symbol=xxx 不带策略查询串）→ 不覆盖，后面用默认权重
  const wRaw = src.get('w')
  if (wRaw != null && String(wRaw).trim() !== '') {
    const w = String(wRaw).split(',').map(Number)
    WEIGHT_FIELDS.forEach((f, i) => {
      if (Number.isFinite(w[i])) weights[f.key] = w[i]
    })
  }
  const thresholds = {}
  for (const f of THRESHOLD_FIELDS) {
    const raw = src.get(f.key)
    if (raw != null && raw !== '' && Number.isFinite(Number(raw))) thresholds[f.key] = Number(raw)
  }
  return normalizeStrategy({ weights, thresholds })
}

// ---------- 因子打分 ----------

/** 分段线性映射：points 按 x 升序 [[x, y], ...]，区间外取端点值 */
export function piecewise(value, points) {
  const x = Number(value)
  if (value == null || !Number.isFinite(x)) return null
  if (x <= points[0][0]) return points[0][1]
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]
    const [x1, y1] = points[i]
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)
  }
  return points[points.length - 1][1]
}

const P = {
  roe: [[0, 0], [6, 15], [10, 45], [12, 60], [15, 75], [20, 90], [25, 100]],
  gross: [[0, 0], [10, 25], [20, 50], [30, 70], [40, 85], [50, 100]],
  cash: [[-0.5, 0], [0, 25], [0.5, 60], [0.8, 85], [1, 100]],
  growth: [[-30, 0], [-10, 25], [0, 50], [5, 62], [10, 75], [20, 88], [30, 92], [60, 80]],
  pe: [[5, 100], [8, 100], [15, 80], [25, 55], [40, 25], [60, 10], [100, 0]],
  pb: [[0.8, 100], [1, 95], [2, 80], [4, 60], [8, 35], [15, 15], [30, 0]],
  dividend: [[0, 0], [1, 35], [2, 60], [3, 78], [4, 90], [5, 100]],
  trend: [[-40, 0], [-20, 20], [-10, 35], [0, 60], [10, 75], [20, 88], [30, 92], [50, 80], [80, 55], [120, 30]],
}

const MISSING = 40 // 数据缺失时给「偏低中性」，并在风险标签里提示

export function cashRatio(row) {
  const eps = Number(row?.eps)
  const ocf = Number(row?.ocfPerShare)
  if (!Number.isFinite(eps) || !Number.isFinite(ocf) || eps <= 0) return null
  return ocf / eps
}

export function qualityScore(row) {
  const roeS = piecewise(row?.roe, P.roe) ?? MISSING
  // 金融/银行没有毛利率概念（null）→ 给中性 60，不惩罚
  const grossS = row?.grossMargin == null ? 60 : piecewise(row.grossMargin, P.gross) ?? MISSING
  const cr = cashRatio(row)
  const cashS = cr == null ? MISSING : piecewise(cr, P.cash)
  return 0.5 * roeS + 0.25 * grossS + 0.25 * cashS
}

export function growthScore(row) {
  const rev = piecewise(row?.revenueGrowth, P.growth) ?? MISSING
  const net = piecewise(row?.profitGrowth, P.growth) ?? MISSING
  return 0.5 * rev + 0.5 * net
}

export function valueScore(row) {
  const pe = Number(row?.peTTM ?? row?.pe)
  const peS = !Number.isFinite(pe) || pe <= 0 ? 0 : piecewise(pe, P.pe)
  const pbS = piecewise(row?.pb, P.pb) ?? MISSING
  return 0.6 * peS + 0.4 * pbS
}

export function dividendScore(row) {
  return piecewise(row?.divYield, P.dividend) ?? 0
}

export function trendScore(row) {
  return piecewise(row?.chg60, P.trend) ?? MISSING
}

/**
 * 入选理由 / 风险标签（给用户看「为什么是它」）
 * 每项是 { key, label }：key 稳定（复盘归因按 key 聚合），label 带具体数值（展示用）
 */
export function buildTags(row) {
  const strengths = []
  const risks = []
  const f1 = (v) => fmtNumber(v, 1)
  const f2 = (v) => fmtNumber(v, 2)
  const roe = Number(row?.roe)
  const g = Number(row?.grossMargin)
  const pe = Number(row?.peTTM ?? row?.pe)
  const pb = Number(row?.pb)
  const dy = Number(row?.divYield)
  const pg = Number(row?.profitGrowth)
  const rg = Number(row?.revenueGrowth)
  const chg60 = Number(row?.chg60)
  const cr = cashRatio(row)
  const add = (list, key, label) => list.push({ key, label })

  if (Number.isFinite(roe) && roe >= 15) add(strengths, 'roe15', `ROE ${f1(roe)}%`)
  if (Number.isFinite(g) && g >= 40) add(strengths, 'gross40', `毛利率 ${f1(g)}%`)
  if (cr != null && cr >= 0.8) add(strengths, 'cash08', '现金流扎实')
  if (Number.isFinite(dy) && dy >= 2) add(strengths, 'div2', `股息 ${f1(dy)}%`)
  if (Number.isFinite(pe) && pe > 0 && pe <= 15) add(strengths, 'pe15', `PE ${f1(pe)}`)
  if (Number.isFinite(pb) && pb > 0 && pb <= 1.2) add(strengths, 'pb12', `PB ${f2(pb)}`)
  if (Number.isFinite(pg) && pg >= 10) add(strengths, 'growth10', `净利 +${f1(pg)}%`)
  if (Number.isFinite(Number(row?.revenueGrowth)) && Number(row.revenueGrowth) >= 10) add(strengths, 'rev10', `营收 +${f1(row.revenueGrowth)}%`)

  if (Number.isFinite(pe) && pe > 35) add(risks, 'pe35', `PE 偏高 ${f1(pe)}`)
  if (Number.isFinite(pb) && pb > 5) add(risks, 'pb5', `PB 偏高 ${f1(pb)}`)
  if (Number.isFinite(chg60) && chg60 >= 50) add(risks, 'heat50', `60日 +${f1(chg60)}% 偏热`)
  if (Number.isFinite(pg) && pg < 0) add(risks, 'profit_neg', `净利 ${f1(pg)}%`)
  if (Number.isFinite(rg) && rg < 0) add(risks, 'rev_neg', `营收 ${f1(rg)}%`)
  if (Number.isFinite(Number(row?.ocfPerShare)) && Number(row.ocfPerShare) < 0) add(risks, 'ocf_neg', '经营现金流为负')
  if (Number.isFinite(Number(row?.eps)) && Number(row.eps) <= 0) add(risks, 'loss', '亏损')
  if (row?.roe == null) add(risks, 'roe_missing', 'ROE 数据缺失')
  if (row?.listDate == null) add(risks, 'no_listdate', '上市年限未知')

  return { strengths: strengths.slice(0, 4), risks: risks.slice(0, 3) }
}

/** 单只股票打分 → { total, parts, strengths, risks } */
export function scoreRow(row, weights) {
  const w = normalizeWeights(weights)
  const raw = {
    quality: qualityScore(row),
    growth: growthScore(row),
    value: valueScore(row),
    dividend: dividendScore(row),
    trend: trendScore(row),
  }
  const sum = WEIGHT_FIELDS.reduce((a, f) => a + w[f.key], 0) || 1
  let total = 0
  for (const f of WEIGHT_FIELDS) total += (raw[f.key] * w[f.key]) / sum
  const parts = {}
  for (const f of WEIGHT_FIELDS) parts[f.key] = roundTo(raw[f.key], 1)
  const tags = buildTags(row)
  return { total: roundTo(total, 1), parts, ...tags }
}

// ---------- 硬门槛 ----------

/** 成交额流动性下限（亿元）：成交额太小容易失真、滑点大 */
export const MIN_AMOUNT_YI = 1

/**
 * 逐支基本面分析：把一只票的公开参数逐项对照体系标准 → 达标/警示/无数据 + 评级 A~D + 亮点/风险
 * 参数：ROE、毛利率、每股经营现金流 vs EPS、营收/净利同比、PE、PB、股息率、市值、上市年限、成交额、换手率、60 日涨幅
 */
export function analyzeFundamentals(row, thresholds, { now = Date.now() } = {}) {
  const t = normalizeThresholds(thresholds)
  const src = row && typeof row === 'object' ? row : {}
  const numOf = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  const pct = (v) => `${Number(v).toFixed(2)}%`
  const f2 = (v) => Number(v).toFixed(2)
  const items = []
  const push = (key, label, value, text, rule, ok) => {
    const v = numOf(value)
    items.push({ key, label, value: v, text: v == null ? '—' : text, rule, verdict: v == null ? 'na' : ok ? 'good' : 'warn' })
  }

  const roe = numOf(src.roe)
  push('roe', 'ROE（净资产收益率）', roe, pct(roe), `≥ ${t.minRoe}%`, roe != null && roe >= t.minRoe)
  const gm = numOf(src.grossMargin)
  push('grossMargin', '毛利率', gm, pct(gm), '≥ 25%（高毛利＝定价权，Novy-Marx 2013）', gm != null && gm >= 25)
  const ocf = numOf(src.ocfPerShare)
  const eps = numOf(src.eps)
  const cashOk = ocf != null && (eps != null && eps > 0 ? ocf >= eps : ocf > 0)
  push('cash', '每股经营现金流 vs EPS', ocf, ocf == null ? '—' : `${f2(ocf)}（EPS ${eps == null ? '—' : f2(eps)}）`, '经营现金流 ≥ EPS（利润有现金撑腰）', cashOk)
  const rg = numOf(src.revenueGrowth)
  push('revenueGrowth', '营收同比', rg, pct(rg), '≥ 0%（不萎缩）', rg != null && rg >= 0)
  const pg = numOf(src.profitGrowth)
  push('profitGrowth', '净利同比', pg, pct(pg), '≥ 0%（不萎缩）', pg != null && pg >= 0)
  const pe = numOf(src.peTTM ?? src.pe)
  push('pe', '市盈率 PE(TTM)', pe, pe == null ? '—' : `${f2(pe)} 倍`, `0 < PE ≤ ${t.maxPe} 倍（亏损为负不达标）`, pe != null && pe > 0 && pe <= t.maxPe)
  const pb = numOf(src.pb)
  push('pb', '市净率 PB', pb, pb == null ? '—' : `${f2(pb)} 倍`, `0 < PB ≤ ${t.maxPb} 倍`, pb != null && pb > 0 && pb <= t.maxPb)
  const dy = numOf(src.divYield)
  push('divYield', '股息率', dy, pct(dy), `≥ ${t.minDivYield}%`, dy != null && dy >= t.minDivYield)
  const capRaw = numOf(src.marketCap)
  const capYi = capRaw == null ? null : capRaw / 1e8 // marketCap 单位是元（东财 f20），显示成亿元
  push('marketCap', '总市值', capYi, capYi == null ? '—' : `${fmtNumber(capYi, 0)} 亿`, `≥ ${t.minMarketCap} 亿`, capYi != null && capYi >= t.minMarketCap)
  const years = listYears(src.listDate, now)
  push('listYears', '上市年限', years, years == null ? '—' : `${years.toFixed(1)} 年`, `≥ ${t.minListYears} 年（避开新股）`, years != null && years >= t.minListYears)
  const amtRaw = numOf(src.amount)
  const amtYi = amtRaw == null ? null : amtRaw / 1e8
  push('amount', '成交额（流动性）', amtYi, amtYi == null ? '—' : `${fmtNumber(amtYi, 2)} 亿`, `≥ ${MIN_AMOUNT_YI} 亿（太小易失真、滑点大）`, amtYi != null && amtYi >= MIN_AMOUNT_YI)
  const to = numOf(src.turnover)
  push('turnover', '换手率', to, to == null ? '—' : pct(to), '0.3% ~ 15%（过低冷清，>15% 过热）', to != null && to >= 0.3 && to <= 15)
  const c60 = numOf(src.chg60)
  push('chg60', '60 日涨幅', c60, c60 == null ? '—' : pct(c60), '≤ 60%（防追高 / 过热）', c60 != null && c60 <= 60)

  const avail = items.filter((i) => i.verdict !== 'na')
  const warns = avail.filter((i) => i.verdict === 'warn')
  const grade = avail.length < 3 ? '—' : warns.length === 0 ? 'A' : warns.length === 1 ? 'B' : warns.length === 2 ? 'C' : 'D'
  const strengths = items.filter((i) => i.verdict === 'good').map((i) => `${i.label} ${i.text}`)
  const risks = warns.map((i) => `${i.label} ${i.text}（标准 ${i.rule}）`)
  const summary =
    avail.length < 3
      ? '公开参数不足 3 项，没法逐支判断（可能是非 A 股 / 缺财报）'
      : `基本面 ${grade}：${avail.length} 项里 ${avail.length - warns.length} 项达标${
          warns.length ? `，${warns.length} 项警示（${warns.map((w) => w.label).join('、')}）` : '，无警示'
        }`
  return { grade, items, strengths, risks, summary }
}

/** 上市年限（年）；listDate 为 8 位数字（东财 f26），缺失返回 null */
export function listYears(listDate, now = Date.now()) {
  const s = String(listDate ?? '')
  if (!/^\d{8}$/.test(s)) return null
  const d = new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)))
  if (Number.isNaN(d.getTime())) return null
  return (now - d.getTime()) / (365.25 * 24 * 3600 * 1000)
}

export function isST(name) {
  return /ST|退市|退$/.test(String(name || ''))
}

/** 硬门槛校验：返回 { ok, reasons }（reasons 是没通过的条件，便于排查） */
export function passesThresholds(row, thresholds, { now = Date.now() } = {}) {
  const t = normalizeThresholds(thresholds)
  const reasons = []

  if (!row || !row.symbol) reasons.push('数据缺失')
  if (isST(row?.name)) reasons.push('ST / 退市风险')
  const price = Number(row?.price)
  if (!Number.isFinite(price) || price <= 0) reasons.push('停牌 / 无现价')

  const eps = Number(row?.eps)
  const netProfit = Number(row?.netProfit)
  if (!(eps > 0)) reasons.push('EPS ≤ 0（亏损）')
  if (row?.netProfit != null && !(netProfit > 0)) reasons.push('净利润为负')

  const roe = row?.roe
  if (roe == null) reasons.push('缺 ROE')
  else if (Number(roe) < t.minRoe) reasons.push(`ROE ${Number(roe).toFixed(1)}% < ${t.minRoe}%`)

  const pe = Number(row?.peTTM ?? row?.pe)
  if (!Number.isFinite(pe) || pe <= 0) reasons.push('PE 无效（亏损或缺失）')
  else if (pe > t.maxPe) reasons.push(`PE ${pe.toFixed(1)} > ${t.maxPe}`)

  const pb = Number(row?.pb)
  if (Number.isFinite(pb) && pb > t.maxPb) reasons.push(`PB ${pb.toFixed(2)} > ${t.maxPb}`)

  const dy = Number(row?.divYield)
  if (t.minDivYield > 0 && !(dy >= t.minDivYield)) reasons.push(`股息率 ${Number.isFinite(dy) ? dy.toFixed(2) : '—'}% < ${t.minDivYield}%`)

  const capYi = Number(row?.marketCap) / 1e8
  if (!Number.isFinite(capYi) || capYi < t.minMarketCap) reasons.push(`市值 ${Number.isFinite(capYi) ? capYi.toFixed(0) : '—'} 亿 < ${t.minMarketCap} 亿`)

  // 上市日期缺失（行情快照不可用、只剩估值表数据时）不剔除，只打风险标签 —— 见 buildTags 的 no_listdate
  const years = listYears(row?.listDate, now)
  if (t.minListYears > 0 && years != null && years < t.minListYears) reasons.push(`上市 ${years.toFixed(1)} 年 < ${t.minListYears} 年`)

  return { ok: reasons.length === 0, reasons }
}

// ---------- 数据合并 / 全市场筛选 ----------

/** 全市场快照 + 财报指标 + 分红 → 统一行结构（server 用） */
export function mergeRows(snapshotRows = [], fundamentals = {}, dividends = {}) {
  const out = []
  for (const snap of snapshotRows) {
    if (!snap || !snap.symbol) continue
    const f = fundamentals[snap.code] || {}
    const d = dividends[snap.code] || {}
    const divPerShare10 = Number.isFinite(Number(d.divPerShare10)) ? Number(d.divPerShare10) : null
    const price = Number(snap.price)
    const divYield = divPerShare10 != null && price > 0 ? round2((divPerShare10 / 10 / price) * 100) : null
    out.push({
      symbol: snap.symbol,
      code: snap.code,
      name: snap.name,
      industry: f.industry || snap.industry || '',
      price,
      changePct: snap.changePct ?? null,
      turnover: snap.turnover ?? null,
      amount: snap.amount ?? null,
      pe: snap.pe ?? null,
      peTTM: snap.peTTM ?? snap.pe ?? null,
      peStatic: snap.peStatic ?? null,
      pb: snap.pb ?? null,
      marketCap: snap.marketCap ?? null,
      floatCap: snap.floatCap ?? null,
      chg60: snap.chg60 ?? null,
      chgYTD: snap.chgYTD ?? null,
      listDate: snap.listDate ?? null,
      mainNet: snap.mainNet ?? null,
      roe: f.roe ?? snap.roeSnapshot ?? null,
      grossMargin: f.grossMargin ?? null,
      revenueGrowth: f.revenueGrowth ?? null,
      profitGrowth: f.profitGrowth ?? null,
      ocfPerShare: f.ocfPerShare ?? null,
      eps: f.eps ?? null,
      bps: f.bps ?? snap.bpsSnapshot ?? null,
      netProfit: f.netProfit ?? null,
      revenue: f.revenue ?? null,
      divPerShare10,
      divYield,
      reportDate: f.reportDate || (snap.reportDate ? String(snap.reportDate) : ''),
    })
  }
  return out
}

/** 按策略筛选 + 打分 + 排序 */
export function screenRows(rows = [], strategy, { now = Date.now(), limit = 60 } = {}) {
  const s = normalizeStrategy(strategy)
  const matched = []
  for (const row of rows) {
    if (!passesThresholds(row, s.thresholds, { now }).ok) continue
    matched.push({ ...row, score: scoreRow(row, s.weights) })
  }
  matched.sort((a, b) => b.score.total - a.score.total || (Number(b.marketCap) || 0) - (Number(a.marketCap) || 0))
  return { matched: matched.length, rows: matched.slice(0, Math.max(1, limit)) }
}
