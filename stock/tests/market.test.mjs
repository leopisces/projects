import test from 'node:test'
import assert from 'node:assert/strict'
import { computeBreadth, median, isMarketOpen, marketSession, cancelBlockReason, orderBlockReason, priceLimitOf, priceLimitPct } from '../src/lib/market.js'

test('市场宽度：涨跌家数 / 大涨大跌 / 成交额 / 中位与平均涨幅', () => {
  const rows = [
    { price: 10, changePct: 2, amount: 100 },
    { price: 11, changePct: -1, amount: 200 },
    { price: 12, changePct: 0, amount: 300 },
    { price: 13, changePct: 5.5, amount: 400 },
    { price: 14, changePct: -6, amount: 500 },
    { price: 15, changePct: null, amount: 900 }, // 无涨跌幅 → 剔除
    { price: 0, changePct: 3, amount: 900 }, // 停牌 → 剔除
    null,
  ]
  const b = computeBreadth(rows)
  assert.equal(b.count, 5)
  assert.equal(b.up, 2)
  assert.equal(b.down, 2)
  assert.equal(b.flat, 1)
  assert.equal(b.bigUp, 1)
  assert.equal(b.bigDown, 1)
  assert.equal(b.amount, 1500)
  assert.equal(b.medianChange, 0)
  assert.equal(b.avgChange, 0.1)
  assert.equal(b.upRatio, 40)
})

test('市场宽度：空数据不炸', () => {
  const b = computeBreadth([])
  assert.equal(b.count, 0)
  assert.equal(b.avgChange, null)
  assert.equal(b.medianChange, null)
  assert.equal(b.upRatio, null)
  assert.equal(computeBreadth(null).count, 0)
})

test('median', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([]), null)
  assert.equal(median([NaN, 5, 7]), 6)
})


test('isMarketOpen：A 股交易时段（周一~周五 9:15–11:30 / 13:00–15:05）', () => {
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()
  assert.equal(isMarketOpen(at(2026, 12, 31, 10, 0)), true, '周四上午')
  assert.equal(isMarketOpen(at(2026, 12, 31, 9, 30)), true)
  assert.equal(isMarketOpen(at(2026, 12, 31, 11, 30)), true)
  assert.equal(isMarketOpen(at(2026, 12, 31, 12, 0)), false, '午休')
  assert.equal(isMarketOpen(at(2026, 12, 31, 9, 5)), false, '9:15 前')
  assert.equal(isMarketOpen(at(2026, 12, 31, 14, 59)), true)
  assert.equal(isMarketOpen(at(2026, 12, 31, 15, 4)), true)
  assert.equal(isMarketOpen(at(2026, 12, 31, 15, 30)), false, '收盘后')
  assert.equal(isMarketOpen(at(2026, 12, 31, 20, 0)), false, '晚上')
  assert.equal(isMarketOpen(at(2026, 12, 26, 10, 0)), false, '周六')
  assert.equal(isMarketOpen(at(2026, 12, 27, 10, 0)), false, '周日')
})

test('marketSession：市况状态标注（盘前 / 集合竞价 / 上午 / 午休 / 下午 / 尾盘竞价 / 已收盘 / 周末）', () => {
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()
  const s = (h, mi, date = 31) => marketSession(at(2026, 12, date, h, mi))
  assert.deepEqual([s(8, 0).key, s(8, 0).label], ['pre', '盘前'])
  assert.equal(s(8, 0).open, false)
  assert.equal(s(8, 0).next.at, '09:15')

  assert.equal(s(9, 14).key, 'pre')
  assert.equal(s(9, 15).key, 'auction_open')
  assert.match(s(9, 15).label, /开盘集合竞价（可撤单）/)
  assert.equal(s(9, 15).next.at, '09:20')
  assert.equal(s(9, 22).key, 'auction_lock')
  assert.match(s(9, 22).label, /不可撤单/)
  assert.equal(s(9, 22).next.at, '09:25')
  assert.equal(s(9, 27).key, 'pre_open')
  assert.equal(s(9, 27).next.at, '09:30')

  assert.equal(s(10, 0).key, 'morning')
  assert.equal(s(10, 0).label, '上午交易中')
  assert.equal(s(10, 0).tone, 'on')
  assert.equal(s(10, 0).open, true)
  assert.equal(s(10, 0).next.at, '11:30')
  assert.equal(s(11, 30).key, 'morning', '11:30 整还是上午交易')
  assert.equal(s(11, 31).key, 'lunch', '11:31 起午间休市')
  assert.equal(s(12, 30).key, 'lunch')
  assert.equal(s(12, 30).open, false)
  assert.equal(s(12, 30).next.at, '13:00')

  assert.equal(s(13, 0).key, 'afternoon')
  assert.equal(s(13, 0).label, '下午交易中')
  assert.equal(s(14, 56).key, 'afternoon')
  assert.equal(s(14, 57).key, 'auction_close')
  assert.equal(s(14, 57).label, '收盘集合竞价')
  assert.equal(s(14, 59).next.at, '15:00')
  assert.equal(s(15, 0).key, 'closed')
  assert.equal(s(15, 0).label, '已收盘')
  assert.equal(s(15, 0).open, false)
  assert.equal(s(15, 20).key, 'after_hours', '15:05–15:30 盘后固定价格交易（科创板）')
  assert.match(s(15, 20).label, /科创板/)
  assert.equal(s(20, 0).key, 'closed')

  // 周末
  const sat = marketSession(at(2026, 12, 26, 10, 0))
  assert.equal(sat.key, 'weekend')
  assert.equal(sat.label, '周末休市')
  assert.equal(sat.open, false)
  assert.equal(sat.next.at, '下个交易日 12-28（周一） 09:15', '下一节点带日期（直观）')
  assert.equal(sat.next.date, '2026-12-28')
  // 每个状态都有展示用字段
  for (const ts of [8, 9.3, 10, 12, 14, 14.96, 15.2, 20]) {
    const st = mk(ts)
    assert.ok(st.label && st.short && st.tone && typeof st.open === 'boolean' && st.next, JSON.stringify(st))
  }
  function mk(hourFloat) {
    const h = Math.floor(hourFloat)
    const mi = Math.round((hourFloat - h) * 60)
    return s(h, mi)
  }
})

test('真实交易规则：marketSession 的 canOrder / canCancel / canFill + 不能撤单的原因', () => {
  const at = (h, mi) => new Date(2026, 11, 31, h, mi).getTime() // 2026-12-31 周四
  const S = (h, mi) => marketSession(at(h, mi))
  // 盘前
  assert.equal(S(8, 0).canOrder, false)
  assert.equal(S(8, 0).canCancel, false)
  // 9:15–9:20 开盘集合竞价可报可撤、不撮合
  assert.deepEqual([S(9, 16).canOrder, S(9, 16).canCancel, S(9, 16).canFill], [true, true, false])
  assert.equal(cancelBlockReason(S(9, 16)), '')
  // 9:20–9:25 锁单：可报不可撤
  assert.deepEqual([S(9, 22).canOrder, S(9, 22).canCancel, S(9, 22).canFill], [true, false, false])
  assert.match(cancelBlockReason(S(9, 22)), /集合竞价锁单 \/ 开盘前静默期（9:20–9:30）不可撤单/)
  // 9:25–9:30 静默期：可报不可撤不撮合
  assert.deepEqual([S(9, 27).canOrder, S(9, 27).canCancel, S(9, 27).canFill], [true, false, false])
  // 9:30–11:30 上午连续竞价：全开
  assert.deepEqual([S(10, 0).canOrder, S(10, 0).canCancel, S(10, 0).canFill], [true, true, true])
  // 午休：全关
  assert.deepEqual([S(12, 0).canOrder, S(12, 0).canCancel, S(12, 0).canFill], [false, false, false])
  assert.match(cancelBlockReason(S(12, 0)), /午间休市/)
  // 13:00–14:57 下午连续竞价
  assert.deepEqual([S(13, 30).canOrder, S(13, 30).canCancel, S(13, 30).canFill], [true, true, true])
  // 14:57–15:00 收盘集合竞价：可报、不可撤、可撮合
  assert.deepEqual([S(14, 58).canOrder, S(14, 58).canCancel, S(14, 58).canFill], [true, false, true])
  assert.match(cancelBlockReason(S(14, 58)), /收盘集合竞价/)
  // 收盘后 / 周末：全关
  assert.deepEqual([S(15, 0).canOrder, S(15, 0).canCancel, S(15, 0).canFill], [false, false, false])
  assert.match(cancelBlockReason(S(19, 0)), /非交易时段不可撤单/)
  const sat = marketSession(new Date(2026, 11, 26, 10, 0).getTime())
  assert.equal(sat.canCancel, false)
  assert.match(cancelBlockReason(sat), /周末/)
})

test('涨跌停价：主板 ±10%、创业板/科创板 ±20%、北交所 ±30%、ST ±5%', () => {
  assert.equal(priceLimitPct({ code: '600519' }), 10)
  assert.equal(priceLimitPct({ code: '002027' }), 10)
  assert.equal(priceLimitPct({ code: '300750' }), 20)
  assert.equal(priceLimitPct({ code: '688981' }), 20)
  assert.equal(priceLimitPct({ code: '830799' }), 30)
  assert.equal(priceLimitPct({ code: '600519', name: '*ST测试' }), 5)
  assert.equal(priceLimitOf({ code: '002027', name: '分众传媒', prevClose: 5.55 }).up, 6.11)
  assert.equal(priceLimitOf({ code: '002027', name: '分众传媒', prevClose: 5.55 }).down, 5)
  assert.equal(priceLimitOf({ code: '300750', name: '宁德时代', prevClose: 100 }).up, 120)
  assert.equal(priceLimitOf({ code: '300750', name: '宁德时代', prevClose: 100 }).down, 80)
  assert.equal(priceLimitOf({ code: '600519', name: 'ST测试', prevClose: 10 }).up, 10.5)
  assert.equal(priceLimitOf({ code: '600519', prevClose: null }), null, '没昨收 → null')
})

test('orderBlockReason：闭市 / 午休 / 盘前 / 周末 不能下单（可申报时段 9:15–11:30、13:00–15:00 才返回空）', () => {
  const at = (h, mi) => new Date(2026, 11, 31, h, mi).getTime()
  const R = (h, mi) => orderBlockReason(marketSession(at(h, mi)))
  assert.equal(R(10, 0), '', '上午交易时段可下单')
  assert.equal(R(9, 16), '', '9:15 起集合竞价可申报')
  assert.equal(R(13, 30), '', '下午交易时段可下单')
  assert.equal(R(14, 58), '', '收盘集合竞价可申报（不可撤）')
  assert.match(R(15, 1), /已闭市，无法下单/)
  assert.match(R(19, 0), /已闭市，无法下单/)
  assert.match(R(12, 0), /午间休市（11:30–13:00），无法下单/)
  assert.match(R(8, 0), /还没开盘.*无法下单/)
  assert.match(orderBlockReason(marketSession(new Date(2026, 11, 26, 10, 0).getTime())), /周末休市，无法下单/)
})

test('下一节点带日期：收盘后 → 下个交易日 MM-DD（周X）09:15；周五盘后跳到下周一', () => {
  // 周四 15:01 → 下个交易日是 2027-01-01（周五）
  const thu = marketSession(new Date(2026, 11, 31, 15, 1).getTime())
  assert.equal(thu.key, 'closed')
  assert.equal(thu.next.at, '下个交易日 01-01（周五） 09:15')
  assert.equal(thu.next.date, '2027-01-01')
  // 周五 16:00 → 下个交易日是下周一 2027-01-04
  const fri = marketSession(new Date(2027, 0, 1, 16, 0).getTime())
  assert.equal(fri.next.at, '下个交易日 01-04（周一） 09:15')
  assert.equal(fri.next.date, '2027-01-04')
  // 盘后固定价格交易时段（15:05–15:30）也一样带头日期
  const ah = marketSession(new Date(2026, 11, 31, 15, 20).getTime())
  assert.equal(ah.key, 'after_hours')
  assert.equal(ah.next.at, '下个交易日 01-01（周五） 09:15')
  // 盘中下一节点仍是当天时间（不带日期）
  assert.equal(marketSession(new Date(2026, 11, 31, 10, 0).getTime()).next.at, '11:30')
})
