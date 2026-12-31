// 内置 ETF 观察池（兜底清单）：东财 ETF 板块接口（push2）被限流时用它 + 新浪行情补价格
//
// 覆盖：宽基（沪深300 / 中证500 / 上证50 / 创业板 / 科创50 / 中证1000 / 中证A500）、黄金、红利、海外（纳指 / 标普 / 恒生 / 恒生科技 / 中概）、
// 行业与主题（半导体 / 券商 / 医疗 / 医药 / 酒 / 新能源 / 军工 / 银行 / 芯片）。只做「活跃度兜底」，正常行情走东财全量 ETF 板块。

export const ETF_SEED = [
  { symbol: 'sh510300', code: '510300', name: '沪深300ETF华泰柏瑞' },
  { symbol: 'sh510500', code: '510500', name: '中证500ETF南方' },
  { symbol: 'sh510050', code: '510050', name: '上证50ETF' },
  { symbol: 'sz159915', code: '159915', name: '创业板ETF易方达' },
  { symbol: 'sh588000', code: '588000', name: '科创50ETF华夏' },
  { symbol: 'sh512100', code: '512100', name: '中证1000ETF南方' },
  { symbol: 'sh563360', code: '563360', name: '中证A500ETF' },
  { symbol: 'sh518880', code: '518880', name: '黄金ETF华安' },
  { symbol: 'sz159934', code: '159934', name: '黄金ETF易方达' },
  { symbol: 'sh510880', code: '510880', name: '红利ETF' },
  { symbol: 'sh515080', code: '515080', name: '中证红利ETF' },
  { symbol: 'sh512890', code: '512890', name: '红利低波ETF' },
  { symbol: 'sh513100', code: '513100', name: '纳指ETF' },
  { symbol: 'sh513500', code: '513500', name: '标普500ETF' },
  { symbol: 'sz159920', code: '159920', name: '恒生ETF' },
  { symbol: 'sh513180', code: '513180', name: '恒生科技ETF' },
  { symbol: 'sh513050', code: '513050', name: '中概互联网ETF' },
  { symbol: 'sh512480', code: '512480', name: '半导体ETF' },
  { symbol: 'sh512880', code: '512880', name: '证券ETF' },
  { symbol: 'sh512170', code: '512170', name: '医疗ETF' },
  { symbol: 'sh512010', code: '512010', name: '医药ETF' },
  { symbol: 'sh512690', code: '512690', name: '酒ETF' },
  { symbol: 'sh515030', code: '515030', name: '新能源车ETF' },
  { symbol: 'sh512660', code: '512660', name: '军工ETF' },
  { symbol: 'sh512800', code: '512800', name: '银行ETF' },
  { symbol: 'sh588200', code: '588200', name: '科创芯片ETF' },
  { symbol: 'sz159985', code: '159985', name: '豆粕ETF' },
  { symbol: 'sh511010', code: '511010', name: '国债ETF' },
]

/**
 * 内置 ETF 池 + 用备用行情补价格（东财 push2 被限流时的兜底）
 * @param quoteMany (symbols[]) => Promise<{ [symbol]: { price, changePct, amount } }>
 */
export async function seedEtfList(quoteMany) {
  const rows = ETF_SEED.map((x) => ({ ...x, price: null, changePct: null, amount: null, chg60: null, kind: 'ETF' }))
  try {
    const quotes = await quoteMany(rows.map((r) => r.symbol))
    for (const r of rows) {
      const q = quotes?.[r.symbol]
      if (!q) continue
      if (Number(q.price) > 0) r.price = Number(q.price)
      if (Number.isFinite(Number(q.changePct))) r.changePct = Number(q.changePct)
      if (Number(q.amount) > 0) r.amount = Number(q.amount)
      if (q.name) r.name = q.name
    }
  } catch {
    /* 行情补不上就只用清单（后续 annotateTech / 排序会跳过没价格的） */
  }
  return rows.filter((r) => Number(r.price) > 0)
}
