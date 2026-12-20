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

test('传入全部历史开奖时，没买的每一期都补上（从最早一期到现在缺的都补）', () => {
  const draws = [
    { issue: '26140', date: '2026-12-06', main: [1, 2, 3, 4, 5, 6], extra: [7] },
    { issue: '26139', date: '2026-12-03', main: [2, 3, 4, 5, 6, 7], extra: [8] },
    { issue: '26138', date: '2026-12-01', main: [3, 4, 5, 6, 7, 8], extra: [9] },
    { issue: '03001', date: '2003-02-23', main: [10, 11, 12, 13, 26, 28], extra: [11] },
  ]
  const bets = [mkBet('ssq', ['26138']), mkBet('dlt', ['26139'])]
  const records = unboughtDrawRecords(bets, { ssq: draws, dlt: [dltDraw] })
  const ssqIssues = records.filter((r) => r.game === 'ssq').map((r) => r.issue)
  // 26138 已买跳过；其余三期（26140/26139/03001）都补上
  assert.deepEqual(ssqIssues, ['26140', '26139', '03001'])
  for (const r of records.filter((x) => x.game === 'ssq')) {
    assert.equal(r.drawOnly, true)
    assert.equal(r.sets, undefined)
    assert.equal(r.results, undefined)
  }
  // dlt 26139 已买（即使 dlt 开奖列表里没有该期也不误补），只补 26137
  assert.deepEqual(records.filter((r) => r.game === 'dlt').map((r) => r.issue), ['26137'])
})

test('全套历史数据（3535 期双色球 + 2955 期大乐透）全量补齐', async () => {
  const history = (await import('../src/data/lottery-history.json', { with: { type: 'json' } })).default
  const toDraws = (raw) => raw.draws.map(([issue, date, main, extra]) => ({ issue, date, main, extra }))
  const ssq = toDraws(history.ssq)
  const dlt = toDraws(history.dlt)
  const records = unboughtDrawRecords([], { ssq, dlt })
  assert.equal(records.length, ssq.length + dlt.length)
  // 最早一期也在里面（从最开始的那期到现在没漏）
  assert.ok(records.some((r) => r.game === 'ssq' && r.issue === '03001'))
  assert.ok(records.some((r) => r.game === 'dlt' && r.issue === '07001'))
  // 最新一期也在
  assert.ok(records.some((r) => r.game === 'ssq' && r.issue === '26138'))
  assert.ok(records.some((r) => r.game === 'dlt' && r.issue === '26137'))
})
