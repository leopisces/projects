import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fetchJson,
  fetchSnapshots,
  fetchPush2,
  fetchFundamentals,
  fetchDividends,
  fetchKline,
  fetchQuote,
  fetchIndices,
  fetchQuoteList,
  fetchAnnouncements,
  parseClistRow,
  parseFundamentalRow,
  parseDividendRow,
  parseKlineBar,
  parseKlineResponse,
  parseQuote,
  parseUlist,
  parseAnnouncements,
  annualReportYear,
  marketDateCandidates,
  parseValuationRow,
  fetchValuations,
  parseSuggest,
  suggestToSymbol,
  suggestKind,
  fetchSuggest,
  parseEtfRow,
  fetchEtfList,
} from '../server/eastmoney.mjs'

function fakeFetch(handler) {
  const calls = []
  const fn = async (url, opts) => {
    calls.push(String(url))
    const r = handler(String(url), opts)
    if (r instanceof Error) throw r
    const status = r.status ?? 200
    return {
      ok: status < 400,
      status,
      text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)),
    }
  }
  fn.calls = calls
  return fn
}

test('fetchJson：非 2xx / 非 JSON / 超时都给中文错误', async () => {
  await assert.rejects(fetchJson('http://x', { fetchImpl: fakeFetch(() => ({ status: 500, body: 'x' })) }), /上游返回 500/)
  await assert.rejects(fetchJson('http://x', { fetchImpl: fakeFetch(() => ({ body: '<html>' })) }), /不是 JSON/)
  const abort = new Error('aborted')
  abort.name = 'AbortError'
  await assert.rejects(fetchJson('http://x', { fetchImpl: async () => { throw abort } }), /上游请求超时/)
  const j = await fetchJson('http://x', { fetchImpl: fakeFetch(() => ({ body: { data: { ok: 1 } } })) })
  assert.equal(j.data.ok, 1)
})

test('全市场快照：按 secid 分批走 ulist（15 次请求级别），解析并过滤北交所/非法行', async () => {
  const diff = [
    { f12: '600519', f14: '贵州茅台', f2: 1500, f3: 0.5, f5: 1000, f6: 1.5e9, f8: 0.22, f9: 22, f20: 1.9e12, f21: 1.9e12, f23: 6, f24: 5, f25: 10, f26: 20010827, f37: 24.5, f62: 1e7, f100: '白酒', f113: 190, f114: 22.76, f115: 25, f221: 20260930, f13: 1 },
    { f12: '000001', f14: '平安银行', f2: 11, f3: -0.5, f23: 0.5, f9: 5, f20: 2e11, f13: 0 },
    { f12: '920819', f14: '北交所股', f2: 5 },
    { f12: 'xxx', f14: 'bad' },
  ]
  const ff = fakeFetch(() => ({ body: { data: { diff } } }))
  const rows = await fetchSnapshots(['600519', '000001', '600000', '000002', '600036', '920819', 'bad'], { fetchImpl: ff, chunkSize: 2, concurrency: 1, delayMs: 0 })
  assert.equal(ff.calls.length, 3, '5 只有效代码 / 每批 2 只 = 3 批；北交所和非法代码被过滤')
  assert.ok(ff.calls[0].includes('secids=1.600519,0.000001'))
  assert.ok(ff.calls[0].includes('/api/qt/ulist.np/get'))
  assert.ok(ff.calls[0].includes('fields=f2'))
  assert.deepEqual(rows.map((r) => r.symbol).sort(), ['000001', '600519'].sort().map((c) => (c === '600519' ? 'sh600519' : 'sz000001')).sort())
  const mt = rows.find((r) => r.code === '600519')
  assert.equal(mt.name, '贵州茅台')
  assert.equal(mt.peTTM, 22.76)
  assert.equal(mt.roeSnapshot, 24.5)
  assert.equal(mt.listDate, 20010827)
  assert.equal(mt.industry, '白酒')
  assert.deepEqual(await fetchSnapshots([], { fetchImpl: ff }), [])
})

test('push2 被限流/拒连时自动换镜像域名（并在成功后记住）', async () => {
  let n = 0
  const ff = async (url) => {
    n++
    if (n === 1) throw new TypeError('fetch failed')
    return { ok: true, status: 200, text: async () => JSON.stringify({ rc: 0, data: { diff: [{ f12: '600519', f14: '贵州茅台', f2: 1500 }] } }) }
  }
  const json = await fetchPush2('/api/qt/ulist.np/get?fltt=2&invt=2&secids=1.600519&fields=f2,f12,f14', { fetchImpl: ff })
  assert.equal(n, 2, '第一次失败后换 host 重试')
  assert.equal(json.data.diff[0].f12, '600519')
})

test('parseClistRow："-" 当缺失，非法行返回 null', () => {
  const r = parseClistRow({ f12: '600000', f14: '浦发银行', f2: '-', f3: '-', f9: '-', f113: '-' })
  assert.equal(r.price, null)
  assert.equal(r.changePct, null)
  assert.equal(r.pe, null)
  assert.equal(parseClistRow({ f12: '12345' }), null)
  assert.equal(parseClistRow({ f12: '920819' }), null)
  assert.equal(parseClistRow(null), null)
})

test('财报主要指标：先探最新报告期，再翻页拉全量', async () => {
  const ff = fakeFetch((url) => {
    if (url.includes('pageSize=1')) return { body: { result: { data: [{ REPORTDATE: '2026-09-30 00:00:00' }] } } }
    if (url.includes('pageNumber=1&')) {
      return {
        body: {
          result: {
            pages: 2,
            data: [
              { SECURITY_CODE: '600519', REPORTDATE: '2026-09-30 00:00:00', NOTICE_DATE: '2026-10-29 00:00:00', WEIGHTAVG_ROE: 24.47, YSTZ: 1.8, SJLTZ: -0.2, MGJYXJJE: 60, XSMLL: 89.58, BASIC_EPS: 65, BPS: 190, PARENT_NETPROFIT: 8e10, TOTAL_OPERATE_INCOME: 1.3e11, BOARD_NAME: '白酒' },
            ],
          },
        },
      }
    }
    if (url.includes('pageNumber=2&')) {
      return { body: { result: { pages: 2, data: [{ SECURITY_CODE: '000001', REPORTDATE: '2026-09-30 00:00:00', WEIGHTAVG_ROE: 9.1, YSTZ: -2, SJLTZ: 3, MGJYXJJE: 1.1, XSMLL: null, BASIC_EPS: 1.2, BPS: 20, BOARD_NAME: '银行' }] } } }
    }
    return { body: { result: { data: [] } } }
  })
  const { reportDate, map } = await fetchFundamentals({ fetchImpl: ff })
  assert.equal(reportDate, '2026-09-30')
  assert.equal(ff.calls.length, 3, '探报告期 1 次 + 两页')
  assert.equal(Object.keys(map).length, 2)
  const mt = map['600519']
  assert.equal(mt.roe, 24.47)
  assert.equal(mt.grossMargin, 89.58)
  assert.equal(mt.ocfPerShare, 60)
  assert.equal(mt.eps, 65)
  assert.equal(mt.industry, '白酒')
  assert.equal(mt.reportDate, '2026-09-30')
  assert.equal(map['000001'].grossMargin, null)
  assert.ok(ff.calls[0].includes('RPT_LICO_FN_CPD'))
  assert.ok(decodeURIComponent(ff.calls[1]).includes("(REPORTDATE='2026-09-30')"))
})

test('parseFundamentalRow：非法代码返回 null', () => {
  assert.equal(parseFundamentalRow({ SECURITY_CODE: 'bad' }), null)
  const r = parseFundamentalRow({ SECURITY_CODE: '600519', WEIGHTAVG_ROE: '-', BASIC_EPS: 1 })
  assert.equal(r.roe, null)
  assert.equal(r.eps, 1)
})

test('年报年份口径：5 月起用上一年，1–4 月用前两年（年报披露截止 4/30）', () => {
  assert.equal(annualReportYear(new Date(2026, 11, 31)), 2025)
  assert.equal(annualReportYear(new Date(2027, 4, 1)), 2026)
  assert.equal(annualReportYear(new Date(2027, 3, 30)), 2025)
  assert.equal(annualReportYear(new Date(2027, 2, 15)), 2025)
  assert.equal(annualReportYear(new Date(2026, 3, 1)), 2024)
})

test('分红送配：按年报期拉取，每 10 股派息 / 10 = 每股；同股票取较大值', async () => {
  const ff = fakeFetch((url) => {
    if (url.includes('pageNumber=1&')) {
      return {
        body: {
          result: {
            pages: 1,
            data: [
              { SECURITY_CODE: '600519', REPORT_DATE: '2025-12-31 00:00:00', PRETAX_BONUS_RMB: 250, ASSIGN_PROGRESS: '实施分配', EX_DIVIDEND_DATE: '2026-06-10 00:00:00' },
              { SECURITY_CODE: '600519', REPORT_DATE: '2025-12-31 00:00:00', PRETAX_BONUS_RMB: 100, ASSIGN_PROGRESS: '实施分配' },
              { SECURITY_CODE: '000001', REPORT_DATE: '2025-12-31 00:00:00', PRETAX_BONUS_RMB: null, ASSIGN_PROGRESS: '实施分配' },
            ],
          },
        },
      }
    }
    return { body: { result: { data: [] } } }
  })
  const { year, reportDate, map } = await fetchDividends({ fetchImpl: ff })
  assert.equal(year, annualReportYear())
  assert.equal(reportDate, `${year}-12-31`)
  assert.equal(map['600519'].divPerShare10, 250)
  assert.equal(map['000001'].divPerShare10, null)
  assert.ok(decodeURIComponent(ff.calls[0]).includes(`(REPORT_DATE='${year}-12-31')`))
  // 手动指定年份
  const fixed = await fetchDividends({ fetchImpl: fakeFetch(() => ({ body: { result: { pages: 1, data: [] } } })), year: 2024 })
  assert.equal(fixed.reportDate, '2024-12-31')
  assert.equal(parseDividendRow({ SECURITY_CODE: 'x' }), null)
})

test('日 K：解析 + 前复权请求参数 + 跳过坏行', async () => {
  const ff = fakeFetch(() => ({
    body: {
      data: {
        name: '浦发银行',
        klines: [
          '2026-12-29,11.04,11.37,11.47,11.02,888634,1002190677.00,4.05,2.43,0.27,0.27',
          '2026-12-30,11.39,11.75,11.79,11.38,902575,1049857389.00,3.61,3.34,0.38,0.27',
          'bad-line',
          '2026-12-31,x,1,2,3,4,5,6,7,8,9',
        ],
      },
    },
  }))
  const { symbol, name, bars } = await fetchKline('600000', { fetchImpl: ff, limit: 250 })
  assert.equal(symbol, 'sh600000')
  assert.equal(name, '浦发银行')
  assert.equal(bars.length, 2)
  assert.deepEqual(bars[0], { date: '2026-12-29', open: 11.04, close: 11.37, high: 11.47, low: 11.02, volume: 888634, amount: 1002190677, amplitude: 4.05, changePct: 2.43, change: 0.27, turnover: 0.27 })
  assert.ok(ff.calls[0].includes('secid=1.600000'))
  assert.ok(ff.calls[0].includes('fqt=1'), '默认前复权')
  assert.ok(ff.calls[0].includes('klt=101'))
  await assert.rejects(fetchKline('830799', { fetchImpl: ff }), /股票代码格式不对/)
  assert.equal(parseKlineBar('short'), null)
  assert.equal(parseKlineResponse({ data: null }).bars.length, 0)
})

test('单只行情：字段解码（PE/PB/ROE/毛利率/负债率/上市日期）', async () => {
  const ff = fakeFetch(() => ({
    body: {
      data: {
        f57: '600519', f58: '贵州茅台', f43: 1565.07, f44: '-', f45: 1540, f46: 1550, f60: 1560,
        f47: 30000, f48: 4.6e9, f169: 5.07, f170: 0.32, f168: 0.14, f117: 1.96e12, f116: 1.96e12,
        f162: 22.76, f167: 8.18, f173: 24.47, f186: 89.58, f187: 50.94, f188: 11.9,
        f183: 1.33e11, f184: 1.82, f185: -0.25, f189: 20010827,
      },
    },
  }))
  const q = await fetchQuote('600519', { fetchImpl: ff })
  assert.equal(q.symbol, 'sh600519')
  assert.equal(q.name, '贵州茅台')
  assert.equal(q.price, 1565.07)
  assert.equal(q.high, null)
  assert.equal(q.pe, 22.76)
  assert.equal(q.pb, 8.18)
  assert.equal(q.roe, 24.47)
  assert.equal(q.grossMargin, 89.58)
  assert.equal(q.netMargin, 50.94)
  assert.equal(q.debtRatio, 11.9)
  assert.equal(q.profitGrowth, -0.25)
  assert.equal(q.listDate, 20010827)
  assert.ok(ff.calls[0].includes('secid=1.600519'))
  assert.equal(parseQuote({ data: null }), null)
  assert.equal(parseQuote({ data: { f57: 'bad', f43: 1 } }), null)
  assert.equal(parseQuote({ data: { f57: '600519', f43: '-' } }), null)
})

test('指数 / 批量行情 / 公告 解析', async () => {
  const idx = parseUlist({ data: { diff: [{ f12: '000001', f14: '上证指数', f2: 3591.05, f3: 0.21, f4: 7.48, f6: 4.1e11 }] } })
  assert.equal(idx.length, 1)
  assert.equal(idx[0].name, '上证指数')
  assert.equal(idx[0].changePct, 0.21)

  const ff = fakeFetch((url) => {
    if (url.includes('ulist.np')) return { body: { data: { diff: [{ f12: '600519', f14: '贵州茅台', f2: 1500, f3: 0.5, f20: 1.9e12 }] } } }
    if (url.includes('anotice')) {
      return {
        body: {
          data: {
            list: [
              { art_code: 'AN1', title: '浦发银行:董事会决议公告', notice_date: '2026-12-31 00:00:00', columns: [{ column_name: '董事会决议公告' }], codes: [{ stock_code: '600000' }] },
              { art_code: 'AN2', title: '', notice_date: '2026-12-30' },
            ],
          },
        },
      }
    }
    return { body: {} }
  })
  const list = await fetchQuoteList(['600519', 'bad'], { fetchImpl: ff })
  assert.equal(list.length, 1)
  assert.equal(list[0].symbol, 'sh600519')
  assert.deepEqual(await fetchQuoteList([], { fetchImpl: ff }), [])

  const anns = await fetchAnnouncements('600000', { fetchImpl: ff })
  assert.equal(anns.length, 1)
  assert.equal(anns[0].date, '2026-12-31')
  assert.equal(anns[0].type, '董事会决议公告')
  assert.equal(anns[0].url, 'https://data.eastmoney.com/notices/detail/600000/AN1.html')
  assert.deepEqual(await fetchAnnouncements('bad', { fetchImpl: ff }), [])
  assert.equal(parseAnnouncements(null).length, 0)
})

test('fetchIndices：请求四大指数', async () => {
  const ff = fakeFetch(() => ({ body: { data: { diff: [{ f12: '000001', f14: '上证指数', f2: 3591.05 }] } } }))
  const list = await fetchIndices({ fetchImpl: ff })
  assert.equal(list.length, 1)
  assert.ok(ff.calls[0].includes('1.000001'))
  assert.ok(ff.calls[0].includes('0.399001'))
  assert.ok(ff.calls[0].includes('0.399006'))
  assert.ok(ff.calls[0].includes('1.000688'))
})


test('估值表日期候选：最近 7 个工作日、倒序、跳过周末', () => {
  const dates = marketDateCandidates(new Date(2026, 11, 31)) // 周四
  assert.equal(dates.length, 7)
  assert.equal(dates[0], '2026-12-31')
  assert.equal(dates[1], '2026-12-30')
  assert.equal(dates[2], '2026-12-29')
  assert.equal(dates[3], '2026-12-28')
  assert.equal(dates[4], '2026-12-25', '跳过了周六日（26/27）')
  for (const d of dates) {
    const day = new Date(`${d}T00:00:00`).getDay()
    assert.ok(day !== 0 && day !== 6, `${d} 不该是周末`)
  }
})

test('parseValuationRow：收盘价 / 涨跌幅 / PE_TTM / PB / 市值 / 行业；北交所剔除', () => {
  const r = parseValuationRow({ SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台', BOARD_NAME: '白酒', TRADE_DATE: '2026-12-30 00:00:00', CLOSE_PRICE: 1500, CHANGE_RATE: 0.5, TOTAL_MARKET_CAP: 1.9e12, NOTLIMITED_MARKETCAP_A: 1.9e12, PE_TTM: 18.1, PE_LAR: 22.76, PB_MRQ: 6 })
  assert.equal(r.peTTM, 22.76, '用 PE_LAR（与行情接口 PE(TTM) 口径一致），不用 PE_TTM 列')
  assert.equal(parseValuationRow({ SECURITY_CODE: '600000', PE_TTM: 5.5 }).peTTM, 5.5, 'PE_LAR 缺失时退回 PE_TTM')
  assert.equal(r.symbol, 'sh600519')
  assert.equal(r.price, 1500)
  assert.equal(r.peTTM, 22.76)
  assert.equal(r.pb, 6)
  assert.equal(r.industry, '白酒')
  assert.equal(r.tradeDate, '2026-12-30')
  assert.equal(r.chg60, null)
  assert.equal(r.listDate, null)
  assert.equal(parseValuationRow({ SECURITY_CODE: '920819' }), null)
  assert.equal(parseValuationRow({ SECURITY_CODE: 'bad' }), null)
})

test('fetchValuations：今天没有表就往前找最近交易日，再翻页拉全量', async () => {
  const ff = fakeFetch((url) => {
    if (url.includes('2026-12-31')) return { body: { success: false, result: null } }
    if (url.includes('2026-12-30') && url.includes('pageNumber=1&')) {
      return {
        body: {
          result: {
            count: 5000,
            pages: 2,
            data: [{ SECURITY_CODE: '600519', SECURITY_NAME_ABBR: '贵州茅台', BOARD_NAME: '白酒', TRADE_DATE: '2026-12-30 00:00:00', CLOSE_PRICE: 1500, CHANGE_RATE: 0.5, TOTAL_MARKET_CAP: 1.9e12, NOTLIMITED_MARKETCAP_A: 1.9e12, PE_TTM: 22.76, PB_MRQ: 6 }],
          },
        },
      }
    }
    if (url.includes('2026-12-30') && url.includes('pageNumber=2&')) {
      return { body: { result: { count: 5000, pages: 2, data: [{ SECURITY_CODE: '000001', SECURITY_NAME_ABBR: '平安银行', BOARD_NAME: '银行', TRADE_DATE: '2026-12-30 00:00:00', CLOSE_PRICE: 11, CHANGE_RATE: -0.5, TOTAL_MARKET_CAP: 2e11, NOTLIMITED_MARKETCAP_A: 2e11, PE_TTM: 5, PB_MRQ: 0.5 }] } } }
    }
    return { body: { result: { count: 0, pages: 0, data: [] } } }
  })
  const { tradeDate, rows } = await fetchValuations({ fetchImpl: ff, pageSize: 500 })
  assert.equal(tradeDate, '2026-12-30', '12-31 没数据 → 退回 12-30')
  assert.equal(rows.length, 2)
  assert.ok(rows.some((r) => r.symbol === 'sh600519'))
  assert.ok(rows.some((r) => r.symbol === 'sz000001'))
  assert.ok(ff.calls[0].includes("2026-12-31"), '先探今天')
  assert.ok(ff.calls[1].includes("2026-12-30"))
  assert.ok(ff.calls[0].includes('RPT_VALUEANALYSIS_DET'))

  const none = fakeFetch(() => ({ body: { result: { count: 0, data: [] } } }))
  await assert.rejects(fetchValuations({ fetchImpl: none }), /取不到最新估值表/)
})


const SUGGEST_GOLD = {
  QuotationCodeTable: {
    Data: [
      { Code: 'AU9999', Name: '黄金9999', PinYin: 'HJ9999', ID: 'AU99990', JYS: 'SGE', Classify: 'SGE', MarketType: '0', SecurityTypeName: '现货', SecurityType: '18', MktNum: '118', QuoteID: '118.AU9999' },
      { Code: 'iAu999', Name: '国际版黄金9999', Classify: 'SGE', SecurityTypeName: '现货', MktNum: '118', QuoteID: '118.iAu999' },
      { Code: '518880', Name: '黄金ETF华安', Classify: 'Fund', SecurityTypeName: '基金', MktNum: '1', QuoteID: '1.518880' },
      { Code: '159934', Name: '黄金ETF易方达', Classify: 'Fund', SecurityTypeName: '基金', MktNum: '0', QuoteID: '0.159934' },
      { Code: '600519', Name: '贵州茅台', Classify: 'AStock', SecurityTypeName: '股票', MktNum: '1', QuoteID: '1.600519' },
      { Code: '830799', Name: '北交所某股', Classify: 'AStock', MktNum: '0', QuoteID: '0.830799' },
      { Code: 'ABC', Name: '非法币种', Classify: 'Forex', MktNum: '119', QuoteID: '119.ABC' },
    ],
  },
}

test('东财 suggest：黄金9999 → sgeAU9999（118.AU9999）；黄金 ETF → 沪深基金；北交所/外汇不进', () => {
  assert.equal(suggestToSymbol({ MktNum: '118', Code: 'AU9999' }), 'sgeAU9999')
  assert.equal(suggestToSymbol({ MktNum: '118', Code: 'iAu999' }), 'sgeiAu999')
  assert.equal(suggestToSymbol({ MktNum: '1', Code: '518880' }), 'sh518880')
  assert.equal(suggestToSymbol({ MktNum: '0', Code: '159934' }), 'sz159934')
  assert.equal(suggestToSymbol({ MktNum: '119', Code: 'ABC' }), '', '不认识的 MktNum 不进')

  const list = parseSuggest(SUGGEST_GOLD)
  assert.deepEqual(list.map((x) => x.symbol), ['sgeAU9999', 'sgeiAu999', 'sh518880', 'sz159934', 'sh600519'], '北交所（MktNum 0 + 830799）不进')
  const gold = list[0]
  assert.equal(gold.name, '黄金9999')
  assert.equal(gold.kind, '现货')
  assert.equal(gold.code, 'AU9999')
  assert.equal(list.find((x) => x.symbol === 'sh518880').kind, '基金')
  assert.equal(list.find((x) => x.symbol === 'sh600519').kind, 'A股')
  assert.equal(suggestKind({ SecurityTypeName: '现货' }), '现货')
  assert.equal(suggestKind({ Classify: 'Index' }), '指数')
  assert.deepEqual(parseSuggest(null), [])
  assert.deepEqual(parseSuggest({}), [])
})

test('fetchSuggest：URL 带 input / type=14 / token；空关键词不请求', async () => {
  const ff = fakeFetch(() => ({ body: SUGGEST_GOLD }))
  const list = await fetchSuggest('黄金9999', { fetchImpl: ff })
  assert.equal(list.length, 5)
  assert.ok(ff.calls[0].includes('searchapi.eastmoney.com/api/suggest/get'))
  assert.ok(ff.calls[0].includes('type=14'))
  assert.ok(ff.calls[0].includes('token='))
  assert.ok(decodeURIComponent(ff.calls[0]).includes('input=黄金9999'))
  const ff2 = fakeFetch(() => ({ body: SUGGEST_GOLD }))
  assert.deepEqual(await fetchSuggest('  ', { fetchImpl: ff2 }), [])
  assert.equal(ff2.calls.length, 0)
})

test('上金所现货行情 / K 线：secid 118.AU9999，K 线不复权（fqt=0）', async () => {
  const quoteFetch = fakeFetch(() => ({
    body: { data: { f57: 'AU9999', f58: '黄金9999', f43: 612.5, f44: 615, f45: 608, f46: 609, f60: 608.7, f169: 3.8, f170: 0.62, f47: 1000, f48: 6.1e8, f168: '-' } },
  }))
  const q = await fetchQuote('sgeAU9999', { fetchImpl: quoteFetch })
  assert.equal(q.symbol, 'sgeAU9999', 'parseQuote 接受已知 symbol（非 A 股 f57 推不出市场）')
  assert.equal(q.code, 'AU9999')
  assert.equal(q.name, '黄金9999')
  assert.equal(q.price, 612.5)
  assert.equal(q.prevClose, 608.7)
  assert.equal(q.changePct, 0.62)
  assert.ok(quoteFetch.calls[0].includes('secid=118.AU9999'))

  const klineFetch = fakeFetch(() => ({
    body: { data: { name: '黄金9999', klines: ['2026-12-30,608,610,611,607,1000,500000000,0.66,0.33,2,0.01', '2026-12-31,610,612.5,615,608,1200,600000000,1.15,0.41,2.5,0.01'] } },
  }))
  const k = await fetchKline('sgeAU9999', { fetchImpl: klineFetch })
  assert.equal(k.bars.length, 2)
  assert.equal(k.bars[1].close, 612.5)
  assert.ok(klineFetch.calls[0].includes('secid=118.AU9999'))
  assert.ok(klineFetch.calls[0].includes('fqt=0'), '上金所现货不复权')
  const k2 = await fetchKline('600000', { fetchImpl: klineFetch })
  assert.ok(klineFetch.calls[1].includes('secid=1.600000'))
  assert.ok(klineFetch.calls[1].includes('fqt=1'))
  assert.equal(k2.symbol, 'sh600000')
})


test('suggestToSymbol：指数 em1.000001 / 港股 em116.00700 / 美股 em105.AAPL / 北交所 em0.920185', () => {
  assert.equal(suggestToSymbol({ MktNum: '1', Code: '000001', Classify: 'Index' }), 'em1.000001', '上证指数（与 sz000001 平安银行不冲突）')
  assert.equal(suggestToSymbol({ MktNum: '0', Code: '399001', Classify: 'Index' }), 'em0.399001', '深证成指')
  assert.equal(suggestToSymbol({ MktNum: '116', Code: '00700', Classify: 'HK' }), 'em116.00700', '腾讯控股')
  assert.equal(suggestToSymbol({ MktNum: '105', Code: 'AAPL', Classify: 'US' }), 'em105.AAPL', '苹果')
  assert.equal(suggestToSymbol({ MktNum: '0', Code: '920185', Classify: 'NEEQ' }), 'em0.920185', '北交所（贝特瑞）')
  assert.equal(suggestToSymbol({ MktNum: '0', Code: '830799', Classify: 'AStock' }), '', '北交所 A 股不进选股池')
  assert.equal(suggestToSymbol({ MktNum: '119', Code: 'USDCNY', Classify: 'Forex' }), '', '外汇不支持')
  // 完整结果里的 kind
  assert.equal(suggestKind({ Classify: 'HK' }), '港股')
  assert.equal(suggestKind({ Classify: 'US' }), '美股')
  assert.equal(suggestKind({ Classify: 'NEEQ' }), '北交所')
  assert.equal(suggestKind({ Classify: 'Index' }), '指数')
})

test('ETF 池：parseEtfRow / fetchEtfList（东财 ETF 板块 clist，按成交额降序翻页）', async () => {
  const row = parseEtfRow({ f12: '518880', f14: '黄金ETF华安', f2: 1.234, f3: 0.65, f6: 2.5e9, f8: 1.2, f24: 12.5, f25: 20.3, f26: 20130718 })
  assert.equal(row.symbol, 'sh518880')
  assert.equal(row.name, '黄金ETF华安')
  assert.equal(row.price, 1.234)
  assert.equal(row.amount, 2.5e9)
  assert.equal(row.chg60, 12.5)
  assert.equal(row.kind, 'ETF')
  assert.equal(parseEtfRow({ f12: '12345' }), null)
  assert.equal(parseEtfRow({ f12: '518880', f2: '-' }), null)

  const ff = fakeFetch((url) => {
    if (url.includes('pn=1&')) return { body: { data: { total: 3, diff: [{ f12: '518880', f14: '黄金ETF华安', f2: 1.234, f3: 0.65, f6: 2.5e9 }, { f12: '510300', f14: '沪深300ETF', f2: 4.12, f3: 0.2, f6: 4.2e9 }] } } }
    if (url.includes('pn=2&')) return { body: { data: { total: 3, diff: [{ f12: '159934', f14: '黄金ETF易方达', f2: 5.55, f3: -0.1, f6: 1.2e8 }] } } }
    return { body: { data: { total: 3, diff: [] } } }
  })
  const list = await fetchEtfList({ fetchImpl: ff, pageSize: 2 })
  assert.equal(list.length, 3)
  assert.ok(ff.calls[0].includes('fs=b:MK0021'), 'ETF 板块')
  assert.ok(ff.calls[0].includes('fid=f6'), '按成交额排序')
  assert.deepEqual(list.map((x) => x.symbol).sort(), ['sh510300', 'sh518880', 'sz159934'])
})

test('/api 层会用到的：ETF 行缺财报字段也能当 snapshot rows（merge 不需要）', () => {
  // ETF 行只有行情 + 60 日涨幅，mergeRows 不参与（走 /api/etf 自己的排序）
  const row = parseEtfRow({ f12: '510300', f14: '沪深300ETF', f2: 4.12, f3: 0.2, f6: 4.2e9, f24: 3.5 })
  assert.equal(row.roe, undefined)
  assert.equal(row.chg60, 3.5)
})

test('fetchSnapshots 失败快速止损：第一片被限流就不再打剩余分片（不用 13 片 × 3 镜像 × 2 轮把自己越限越死）', async () => {
  const calls = []
  const ff = async (url) => {
    calls.push(url)
    throw new TypeError('fetch failed')
  }
  // 6 只 / 每批 2 只 = 3 片；并发 2；不失败止损的话 = 3 片 × (3 镜像 × 2 轮) = 18 次
  await assert.rejects(() => fetchSnapshots(['600519', '000001', '600000', '000002', '600036', '601318'], { fetchImpl: ff, chunkSize: 2, concurrency: 2, delayMs: 0, timeoutMs: 50 }))
  assert.ok(calls.length <= 12, `最多只有并发中的 2 片各试 6 次，实际 ${calls.length} 次`)
  assert.ok(calls.length < 18, '不该把整张表的分片都打完')
})
