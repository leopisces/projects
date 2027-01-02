import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const app = read('../src/App.vue')
const css = read('../src/styles.css')
const head = read('../src/components/SectionHead.vue')
const views = ['SystemView', 'PaperView', 'PredictionView', 'ReviewView', 'WatchView', 'ScreenView']

const SECTIONS = [
  ['screen', '选股'],
  ['system', '体系'],
  ['paper', '模拟账户'],
  ['predictions', '预测台账'],
  ['review', '复盘校准'],
  ['watch', '自选'],
]

test('分模块查看：不用 tab 条，左侧「栏目目录」当导航，右侧一次只渲染一个模块', () => {
  // 旧的 tab 壳（.tabs / role=tab）不能再出现
  assert.equal(/class="tabs"/.test(app), false, 'App.vue 不该再有 .tabs 标签栏')
  assert.equal(/role="tab"/.test(app), false, 'App.vue 不该再有 role="tab"')
  // 左侧目录 + 右侧单模块
  assert.match(app, /<nav class="index" aria-label="栏目目录">/)
  assert.match(app, /class="index-item"/)
  assert.match(app, /@click\.prevent="goSection\(s\.key\)"/)
  // 一次只渲染当前模块（v-if 链，不是六个同时挂出来）
  assert.match(app, /<ScreenView v-if="activeSection === 'screen'" key="screen"/)
  assert.match(app, /<SystemView v-else-if="activeSection === 'system'" key="system"/)
  assert.match(app, /<PaperView v-else-if="activeSection === 'paper'" key="paper"/)
  assert.match(app, /<PredictionView v-else-if="activeSection === 'predictions'" key="predictions"/)
  assert.match(app, /<ReviewView v-else-if="activeSection === 'review'" key="review"/)
  assert.match(app, /<WatchView v-else key="watch"/)
  assert.equal(/<main class="main">[\s\S]*<PaperView id="sec-paper" \/>/.test(app), false, '不该再把六个栏目同时挂在一页上')
})

test('目录六项 + hash 路由（刷新 / 后退都能回到同一个模块）', () => {
  for (const [key, label] of SECTIONS) {
    assert.match(app, new RegExp(`key: '${key}', id: 'sec-${key}', no: '0\\d', label: '${label}'`), `目录项 ${label}`)
  }
  assert.match(app, /const sectionFromHash = \(\) =>/)
  assert.match(app, /location\.hash/)
  assert.match(app, /history\.pushState\(null, '', '#' \+ hit\.id\)/)
  assert.match(app, /addEventListener\('hashchange', onHashChange\)/)
  assert.match(app, /removeEventListener\('hashchange', onHashChange\)/)
  assert.match(app, /aria-current="activeSection === s\.key \? 'page' : undefined"/)
})

test('每个栏目都用自己的报头（SectionHead：栏目号 + 栏目名 + 衬线大标题 + 导语）', () => {
  assert.match(head, /class="sec-dateline"/)
  assert.match(head, /class="sec-title"/)
  assert.match(head, /class="sec-deck"/)
  for (const v of views) {
    const src = read(`../src/components/${v}.vue`)
    assert.match(src, /<section class="view ed-page/, `${v} 根节点要带 ed-page`)
    if (v === 'ScreenView') continue // 选股页头版版式自带报头（sp-dateline / sp-head）
    assert.match(src, /import SectionHead from '\.\/SectionHead\.vue'/, `${v} 要引入 SectionHead`)
    assert.match(src, /<SectionHead no="0\d" label="/, `${v} 要用 SectionHead 报头`)
  }
})

test('栏目化样式：左侧吸顶目录、衬线大标题、细线分块、KPI 数字带、折叠块', () => {
  assert.match(css, /\.shell\s*\{[^}]*grid-template-columns:\s*196px minmax\(0, 1fr\)/)
  assert.match(css, /\.index\s*\{[^}]*position:\s*sticky/)
  assert.match(css, /\.index-item\.on\s*\{[^}]*var\(--accent-wash\)/)
  assert.match(css, /\.sec-title\s*\{[^}]*font-family:\s*var\(--font-serif\)/)
  assert.match(css, /\.blk\s*\{[^}]*border:\s*1px solid var\(--rule\)/)
  assert.match(css, /\.kpi-strip\s*\{[^}]*border:\s*1px solid var\(--rule\)/)
  assert.match(css, /\.ed-details\s*>\s*summary/)
})

test('新栏目版式只动 transform / opacity / color，动画都有 reduced-motion 兜底', () => {
  const tail = css.slice(css.indexOf('定稿：投研终端'))
  assert.ok(tail.length > 1000, '找不到定稿样式段')
  assert.equal(/transition:\s*all/.test(tail), false, '不许 transition: all')
  assert.equal(/overflow-x:\s*hidden/.test(tail), false, '不用 overflow-x: hidden')
  assert.equal(/100vw/.test(tail), false, '不用 100vw')
  assert.match(tail, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(tail, /prefers-reduced-motion: reduce\)[\s\S]*?\.pl-seg[\s\S]{0,300}?animation: none/)
})

test('长文案收进折叠 / i 气泡：体系要点默认收起、文献依据默认收起、重面板默认收起', () => {
  const system = read('../src/components/SystemView.vue')
  assert.match(system, /<details class="sys-step-points">/, '体系五步要点默认收起')
  assert.match(system, /<details class="ed-details">\s*<summary>\s*文献与教材依据/, '文献与教材依据默认收起')
  const review = read('../src/components/ReviewView.vue')
  for (const panel of ['历史回测', '失败案例与教训', '策略校准']) {
    assert.match(review, new RegExp(`<details class="blk ed-details">\\s*<summary>${panel}`), `${panel} 默认收起`)
  }
  const paper = read('../src/components/PaperView.vue')
  assert.match(paper, /label="模拟账户玩法"/)
  assert.equal(/<p class="view-sub">/.test(paper), false, '旧的长段落导语已替换为 sec-lede + i 气泡')
})

test('选股 / 自选行：每行有「加自选」星标（点一下加/移出），自选页不再有「管理自选」折叠块', () => {
  const row = read('../src/components/StockRow.vue')
  const screen = read('../src/components/ScreenView.vue')
  const watch = read('../src/components/WatchView.vue')
  assert.match(row, /class="sp-watch"/, 'StockRow 里要有自选星标按钮')
  assert.match(row, /:class="\{ on: watched \}"/, '已自选要高亮')
  assert.match(row, /emit\('watch', row\)/, '点了要抛 watch 事件')
  assert.match(screen, /:watched="inWatchlist\(x\.row\.symbol\)"/, '选股页要传当前是否已自选')
  assert.match(screen, /@watch="onWatch\(x\.row\)"/, '选股页要处理 watch')
  assert.match(screen, /toggleWatch\(row\.symbol\)/, 'onWatch 要调用 toggleWatch')
  assert.match(watch, /:watched="true"/, '自选页里星标默认亮着（点一下即移出）')
  assert.equal(/管理自选/.test(watch), false, '自选页不再有「管理自选」折叠块（改为行内星标删除）')
})
