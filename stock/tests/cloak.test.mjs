import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const app = fs.readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
const cloak = fs.readFileSync(new URL('../src/components/CloakView.vue', import.meta.url), 'utf8')
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const icon = fs.readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8')

test('老板键：Alt+Q 切换工作台视图，Esc 返回', () => {
  assert.match(app, /e\.altKey/)
  assert.match(app, /e\.key === 'q' \|\| e\.key === 'Q'/)
  assert.match(app, /<CloakView v-if="cloaked"/)
})

test('工作台视图（伪装页）里不出现任何行情 / 交易字样', () => {
  for (const w of ['股票', '选股', '行情', '涨跌', '涨停', 'K 线', '持仓', '盈亏', 'ROE', 'PE(TTM)', '股息', '买入', '卖出', '复盘', '预测']) {
    assert.equal(cloak.includes(w), false, `工作台视图里不该出现「${w}」`)
  }
  assert.match(cloak, /工作台/)
  assert.match(cloak, /document\.title = '工作台'/)
})

test('页面标题就叫「工作台」，描述与图标不泄露行情字样', () => {
  assert.match(html, /<title>工作台<\/title>/)
  assert.equal(/选股|股票|行情|预测|复盘/.test(html), false, 'index.html 不该出现选股/股票/行情等字样')
  assert.equal(/E0554B|22A67C|c2352c|0b7a55/i.test(icon), false, '图标不该再用红绿蜡烛配色')
  assert.equal(/股票|candle|蜡烛/i.test(icon), false)
})
