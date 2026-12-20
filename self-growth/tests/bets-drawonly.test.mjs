import test from 'node:test'
import assert from 'node:assert/strict'
import { unboughtDrawRecords, mergeSameIssueBets } from '../src/bets.js'

const ssqDraw = { issue: '26138', date: '2026-12-01', main: [2, 14, 19, 21, 24, 27], extra: [10] }
const dltDraw = { issue: '26137', date: '2026-11-30', main: [1, 6, 10, 17, 26], extra: [2, 5] }

const mkBet = (game, issues, sets = [{ main: [1, 2, 3, 4, 5, 6], extra: [7] }]) => ({
  id: `${game}-bet`,
  game,
  issue: issues[0],
  day: '2026-11-30',
  sets,
  periods: issues.map((issue) => ({ issue, date: '', label: '', sets })),
})

test('没买任何一期时，每种彩票补一条只含当期开奖号码的记录', () => {
  const records = unboughtDrawRecords([], { ssq: ssqDraw, dlt: dltDraw })
  assert.equal(records.length, 2)
  const ssq = records.find((r) => r.game === 'ssq')
  assert.equal(ssq.drawOnly, true)
  assert.equal(ssq.issue, '26138')
  assert.deepEqual(ssq.draw, {
    issue: '26138',
    date: '2026-12-01',
    main: [2, 14, 19, 21, 24, 27],
    extra: [10],
  })
  // 只有开奖号码：不能带买票号码/金额/中奖明细
  for (const r of records) {
    assert.equal(r.sets, undefined)
    assert.equal(r.price, undefined)
    assert.equal(r.results, undefined)
    assert.equal(r.append, undefined)
  }
})

test('当期已经买过（按期号命中）就不再补重复记录', () => {
  const bets = [mkBet('ssq', ['26138'])]
  const records = unboughtDrawRecords(bets, { ssq: ssqDraw, dlt: dltDraw })
  assert.equal(records.some((r) => r.game === 'ssq'), false)
  // 大乐透没买仍要补
  assert.equal(records.some((r) => r.game === 'dlt' && r.issue === '26137'), true)
})

test('只买过更早的期次，最新一期照样补一条开奖记录', () => {
  const bets = [mkBet('ssq', ['26137'])]
  const records = unboughtDrawRecords(bets, { ssq: ssqDraw })
  assert.equal(records.length, 1)
  assert.equal(records[0].game, 'ssq')
  assert.equal(records[0].issue, '26138')
})

test('多期票里包含最新一期也算已买，不重复补', () => {
  const bets = [mkBet('dlt', ['26136', '26137'])]
  const records = unboughtDrawRecords(bets, { dlt: dltDraw })
  assert.equal(records.length, 0)
})

test('没有开奖数据 / 没有任何期号时不补', () => {
  assert.equal(unboughtDrawRecords([], { ssq: null, dlt: undefined }).length, 0)
  assert.equal(unboughtDrawRecords([], { ssq: { issue: '', main: [] } }).length, 0)
})

test('合并同期多笔后再补记录，不会因为已买记录被拆分而误补', () => {
  const merged = mergeSameIssueBets([mkBet('ssq', ['26138']), mkBet('ssq', ['26138'], [{ main: [2, 3, 4, 5, 6, 7], extra: [8] }])])
  const records = unboughtDrawRecords(merged, { ssq: ssqDraw })
  assert.equal(records.length, 0)
})
