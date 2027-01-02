import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LEGACY_STORAGE_KEY,
  normalizePrediction,
  normalizePaperTrade,
  normalizePaperSim,
  normalizeState,
  emptyState,
  takeLegacyState,
  snapshotState,
  newStrategyVersion,
  applyPreset,
  exportState,
  importState,
} from '../src/lib/persist.js'
import * as persistModule from '../src/lib/persist.js'
import { DEFAULT_STRATEGY, normalizeStrategy } from '../src/lib/screen.js'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    dump: () => Object.fromEntries(map),
  }
}

const pred = {
  id: 'p1',
  symbol: 'sh600519',
  name: '贵州茅台',
  code: '600519',
  date: '2026-12-31',
  entryPrice: 1500,
  horizonDays: 20,
  targetPrice: 1600,
  stopPrice: 1400,
  score: 78.4,
  strategyVersion: 2,
  bias: 'bull',
  signals: ['均线多头排列'],
  tags: { strengths: [{ key: 'roe15', label: 'ROE 24%' }], risks: [] },
  reviewNote: '',
}

test('预测记录归一：合法记录补默认值、规范化字段', () => {
  const p = normalizePrediction({ ...pred, horizonDays: 999, tags: { strengths: ['旧格式字符串'], risks: [] } })
  assert.equal(p.symbol, 'sh600519')
  assert.equal(p.code, '600519')
  assert.equal(p.horizonDays, 250, '观察期上限 250')
  assert.equal(p.entryPrice, 1500)
  assert.equal(p.strategyVersion, 2)
  assert.deepEqual(p.tags.strengths, [{ key: '旧格式字符串', label: '旧格式字符串' }])
  assert.equal(p.bias, 'bull')
  const min = normalizePrediction({ symbol: '600519', entryPrice: 12, date: '2026-12-31' })
  assert.equal(min.action, 'watch')
  assert.equal(min.horizonDays, 20)
  assert.equal(min.bias, 'neutral')
  assert.equal(min.targetPrice, null)
})

test('预测记录归一：坏数据返回 null', () => {
  assert.equal(normalizePrediction(null), null)
  assert.equal(normalizePrediction({ symbol: 'bj830799', entryPrice: 10, date: '2026-12-31' }), null)
  assert.equal(normalizePrediction({ symbol: 'sh600519', entryPrice: 0, date: '2026-12-31' }), null)
  assert.equal(normalizePrediction({ symbol: 'sh600519', entryPrice: 10, date: 'bad', createdAt: 0 }), null)
})

test('状态归一：空数据得到默认策略 v1，历史包含当前版本', () => {
  const s = normalizeState(null)
  assert.equal(s.version, 1)
  assert.equal(s.strategy.version, 1)
  assert.deepEqual(s.strategy.weights, DEFAULT_STRATEGY.weights)
  assert.equal(s.strategyHistory.length, 1)
  assert.equal(s.strategyHistory[0].version, 1)
  assert.deepEqual(s.predictions, [])
  assert.deepEqual(s.watchlist, [])
  assert.equal(normalizeState('garbage').strategy.version, 1)
})

test('状态归一：自选去重 + 归一代码，预测按 id 去重', () => {
  const s = normalizeState({
    watchlist: ['600519', 'sh600519', 'sz000001', 'bj830799', 'bad'],
    predictions: [pred, { ...pred }, { ...pred, id: 'p2', symbol: 'sz000001' }],
  })
  assert.deepEqual(s.watchlist, ['sh600519', 'sz000001'])
  assert.equal(s.predictions.length, 2)
  assert.equal(s.strategyHistory.length, 1)
})

test('账本不落本地：不再导出 loadState / saveState，空账本 = 默认策略、无预测/自选/成交', () => {
  assert.equal(typeof persistModule.loadState, 'undefined')
  assert.equal(typeof persistModule.saveState, 'undefined')
  const s = emptyState()
  assert.deepEqual(s.predictions, [])
  assert.deepEqual(s.watchlist, [])
  assert.deepEqual(s.paperTrades, [])
  assert.deepEqual(s.paperOrders, [])
  assert.equal(s.strategy.version, 1)
  assert.equal(s.strategyHistory.length, 1)
  assert.equal(s.paperSim.capitalTotal, 1000000)
})

test('takeLegacyState：旧版 localStorage 账本读一次做迁移，读完立刻删掉本地副本', () => {
  const legacy = normalizeState({ predictions: [pred], watchlist: ['600519'] })
  const storage = fakeStorage({ [LEGACY_STORAGE_KEY]: JSON.stringify(snapshotState(legacy)) })
  const back = takeLegacyState(storage)
  assert.equal(back.predictions.length, 1)
  assert.equal(back.predictions[0].id, 'p1')
  assert.deepEqual(back.watchlist, ['sh600519'])
  assert.deepEqual(storage.dump(), {}, '读完 localStorage 里就不能再留账本')
  assert.equal(takeLegacyState(storage), null, '第二次读不到')
  // 没存过 / 坏 JSON / 没 storage 都不炸，坏数据同样删掉
  assert.equal(takeLegacyState(fakeStorage()), null)
  const bad = fakeStorage({ [LEGACY_STORAGE_KEY]: '{oops' })
  assert.equal(takeLegacyState(bad), null)
  assert.deepEqual(bad.dump(), {})
  assert.equal(takeLegacyState(null), null)
})

test('保存新策略版本：version + 1、写入 note、记录时间', () => {
  const prev = normalizeStrategy(DEFAULT_STRATEGY)
  const { strategy, entry } = newStrategyVersion(
    prev,
    { ...prev, weights: { ...prev.weights, quality: 40 }, thresholds: { ...prev.thresholds, minRoe: 15 } },
    '胜率偏低，提高 ROE 门槛',
    1700000000000
  )
  assert.equal(strategy.version, 2)
  assert.equal(strategy.weights.quality, 40)
  assert.equal(strategy.thresholds.minRoe, 15)
  assert.equal(strategy.note, '胜率偏低，提高 ROE 门槛')
  assert.equal(strategy.updatedAt, 1700000000000)
  assert.deepEqual(entry, { ...strategy, at: 1700000000000 })
})

test('套用模板：权重与门槛来自模板，版本与任务不变', () => {
  const cur = normalizeStrategy({ ...DEFAULT_STRATEGY, version: 4, note: 'x' })
  const div = applyPreset('dividend', cur)
  assert.equal(div.version, 4)
  assert.equal(div.weights.dividend, 35)
  assert.equal(div.thresholds.minDivYield, 3.5)
  assert.equal(div.name, '红利收息')
  assert.equal(div.thresholds.minRoe, 8)
  assert.deepEqual(applyPreset('nope', cur).weights, cur.weights)
})

test('导出 / 导入：合并去重、坏文件报错', () => {
  const cur = normalizeState({ predictions: [pred], watchlist: ['600519'], strategy: { ...DEFAULT_STRATEGY, version: 1 } })
  const file = JSON.stringify({
    version: 1,
    strategy: { ...DEFAULT_STRATEGY, version: 2, weights: { ...DEFAULT_STRATEGY.weights, quality: 50 }, note: '导入的策略' },
    strategyHistory: [
      { ...DEFAULT_STRATEGY, version: 1, at: 1 },
      { ...DEFAULT_STRATEGY, version: 2, weights: { ...DEFAULT_STRATEGY.weights, quality: 50 }, at: 2, note: '导入的策略' },
    ],
    predictions: [pred, { ...pred, id: 'p9', symbol: 'sz000001' }],
    watchlist: ['sz000001'],
  })
  const merged = importState(file, cur)
  assert.equal(merged.predictions.length, 2, 'p1 去重、p9 新增')
  assert.deepEqual(merged.watchlist.sort(), ['sh600519', 'sz000001'])
  assert.equal(merged.strategy.version, 2)
  assert.equal(merged.strategy.weights.quality, 50)
  assert.equal(merged.strategyHistory.length, 2)

  assert.throws(() => importState('not json', cur), /合法的 JSON/)
  assert.throws(() => importState('{"foo": 1}', cur), /没有可识别的账本字段/)
  assert.throws(() => importState('123', cur), /不是账本数据/)

  const text = exportState(cur)
  const back = JSON.parse(text)
  assert.equal(back.predictions.length, 1)
  assert.ok(back.exportedAt)
})


const paperTrade = { id: 'pt1', symbol: 'sh600519', name: '贵州茅台', side: 'buy', price: 1500, qty: 100, fee: 37.5, date: '2026-12-31', seq: 1, createdAt: 1 }

test('模拟成交记录归一：买入必须 100 股整数倍、卖出允许零股、坏数据丢弃', () => {
  const t = normalizePaperTrade(paperTrade)
  assert.equal(t.symbol, 'sh600519')
  assert.equal(t.side, 'buy')
  assert.equal(t.qty, 100)
  assert.equal(t.fee, 37.5)
  assert.equal(normalizePaperTrade({ ...paperTrade, side: 'sell', qty: 50 }).qty, 50, '卖出允许零股')
  assert.equal(normalizePaperTrade({ ...paperTrade, qty: 150 }), null, '买入非 100 整数倍丢弃')
  assert.equal(normalizePaperTrade({ ...paperTrade, price: 0 }), null)
  assert.equal(normalizePaperTrade({ ...paperTrade, symbol: 'bj830799' }), null)
  assert.equal(normalizePaperTrade(null), null)
})

test('状态归一 / 导入导出都带 paperTrades（按 id 去重合并）', () => {
  const s = normalizeState({ paperTrades: [paperTrade, { ...paperTrade }, { ...paperTrade, id: 'pt2', symbol: 'sz000001', price: 10, qty: 500 }] })
  assert.equal(s.paperTrades.length, 2)
  const merged = importState(JSON.stringify({ paperTrades: [paperTrade, { ...paperTrade, id: 'pt3', symbol: 'sz000001', price: 10, qty: 300 }] }), s)
  assert.equal(merged.paperTrades.length, 3, 'pt1 去重、pt3 新增')
  assert.equal(JSON.parse(exportState(s)).paperTrades.length, 2)
  // 只有 paperTrades 的导入文件也算可识别的账本
  assert.ok(importState(JSON.stringify({ paperTrades: [] }), s).paperTrades.length === 2)
})


test('模拟账户设置：总资金可手动输入任意整数（1,000 ~ 1 亿），其余夹取', () => {
  assert.equal(normalizePaperSim({ capitalTotal: 1234567 }).capitalTotal, 1234567, '任意整数原样保留（不再按千取整）')
  assert.equal(normalizePaperSim({ capitalTotal: 88888 }).capitalTotal, 88888)
  assert.equal(normalizePaperSim({ capitalTotal: 5 }).capitalTotal, 1000, '下限 1,000')
  assert.equal(normalizePaperSim({ capitalTotal: 9e9 }).capitalTotal, 100000000, '上限 1 亿')
  assert.equal(normalizePaperSim({}).capitalTotal, 1000000, '默认 100 万')
  assert.equal(normalizePaperSim({ capitalTotal: 88888, maxPositions: 99, cashReservePct: 99, maxWeightPct: 0 }).maxPositions, 99, '最多只数上限 100（99 原样保留）')
  assert.equal(normalizePaperSim({ maxPositions: 100 }).maxPositions, 100, '最多只数可以到 100')
  assert.equal(normalizePaperSim({ maxPositions: 999 }).maxPositions, 100, '最多只数上限 100')
  assert.equal(normalizePaperSim({ maxPositions: 0 }).maxPositions, 1, '最多只数下限 1')
  assert.equal(normalizePaperSim({ cashReservePct: 99 }).cashReservePct, 50)
  assert.equal(normalizePaperSim({ maxWeightPct: 0 }).maxWeightPct, 1)
})

test('真实规则迁移：旧版「备选挂单（共享资金）」pending → 自动取消（买入挂单要冻结资金，同一笔钱不能同时挂多单）', () => {
  const pendingBackup = {
    id: 'bk1', symbol: 'sh601600', name: '中国铝业', orderType: 'stop', status: 'pending', qty: 100, triggerPrice: 7.95, budget: 800.01,
    reason: '备选：挂 7.95，站上后模拟买入（共享可用资金，先触发先成交）', createdAt: 1, backup: true,
  }
  const mainOrder = { ...pendingBackup, id: 'main1', symbol: 'sz002027', name: '分众传媒', triggerPrice: 5.74, budget: 579.01, backup: false, reason: '等突破：挂 5.74' }
  const st = normalizeState({ paperOrders: [pendingBackup, mainOrder], paperSim: { capitalTotal: 1000 } })
  const bk = st.paperOrders.find((o) => o.id === 'bk1')
  assert.equal(bk.status, 'cancelled', '旧备选挂单被取消')
  assert.match(bk.reason, /买入挂单需冻结资金/)
  assert.equal(bk.backup, false)
  const main = st.paperOrders.find((o) => o.id === 'main1')
  assert.equal(main.status, 'pending', '主挂单保留')
  // 冻结口径：只剩主挂单 579.01 冻结 → 可用 420.99
})
