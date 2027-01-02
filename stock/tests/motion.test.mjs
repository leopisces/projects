import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const css = read('../src/styles.css')
const tween = read('../src/components/TweenNum.vue')
const curve = read('../src/components/CurveChart.vue')
const screen = read('../src/components/ScreenView.vue')
const review = read('../src/components/ReviewView.vue')

test('核心指标数字：TweenNum 从 0 用 Ease Out 递增，reduced-motion 直接到位', () => {
  assert.match(tween, /const shown = ref\(0\)/, '起点必须是 0')
  assert.match(tween, /1 - Math\.pow\(1 - t, 3\)/, 'easeOutCubic 缓动')
  assert.match(tween, /prefers-reduced-motion: reduce/, '必须尊重 reduced-motion')
  assert.match(tween, /if \(reduceMotion\(\) \|\| ms <= 0\) \{\s*shown\.value = target/, 'reduced-motion 下直接显示目标值')
  assert.match(tween, /requestAnimationFrame/, '用 rAF 推进')
  assert.match(tween, /performance\.now\(\)/, '用时间戳算进度（掉帧不漂）')
  assert.match(tween, /cancelAnimationFrame\(raf\)/, '卸载/重跑时取消上一帧，避免抢帧抖动')
  assert.match(tween, /watch\(\s*\(\) => props\.value/, '值变化时接着追，不重挂载')
  // 真的有地方在用它
  assert.match(screen, /import TweenNum from '\.\/TweenNum\.vue'/)
  assert.match(screen, /<TweenNum :value="rows\.length"/)
  assert.match(screen, /<TweenNum :value="s\.count"/)
})

test('趋势线：从左往右逐步绘制（pathLength=1 + dashoffset 动画），面积随后淡入', () => {
  assert.match(curve, /class="c-line c-draw"/)
  assert.match(curve, /pathLength="1"/)
  assert.match(css, /\.curve-svg \.c-draw\s*\{[^}]*stroke-dasharray:\s*1/)
  assert.match(css, /\.curve-svg \.c-draw\s*\{[^}]*stroke-dashoffset:\s*1/)
  assert.match(css, /@keyframes line-draw[\s\S]*stroke-dashoffset:\s*0/)
  assert.match(css, /\.curve-svg \.c-area\s*\{[^}]*animation:\s*area-in/)
})

test('图标与指标依次出现：目录 6 个图标 / 标签逐项错峰，指标格逐格错峰', () => {
  assert.match(css, /\.index-item \.index-ic\s*\{[^}]*animation:\s*dot-in/)
  assert.match(css, /\.index-item:nth-child\(6\) \.index-ic \{ animation-delay: 315ms; \}/)
  assert.match(css, /\.index-item:nth-child\(6\) \.index-label \{ animation-delay: 335ms; \}/)
  assert.match(css, /\.sp-stat:nth-child\(4\) \{ animation-delay: 240ms; \}/)
  assert.match(css, /\.kpi-cell:nth-child\(6\) \{ animation-delay: 310ms; \}/)
})

test('骨架屏：选股列表 / 数字带 / 复盘 KPI / 预测台账都有骨架占位 + 扫光', () => {
  assert.match(screen, /class="skel-list"/)
  assert.match(screen, /class="skel skel-rank"/)
  assert.match(screen, /sp-stats-skel/)
  assert.match(review, /class="skel skel-big"/)
  const predict = read('../src/components/PredictionView.vue')
  assert.match(predict, /class="skel-list"/)
  // 骨架样式：扫光 + 逐行错峰
  assert.match(css, /\.skel\s*\{[\s\S]*?animation:\s*skel-pan/)
  assert.match(css, /@keyframes skel-pan/)
  assert.match(css, /\.skel-row\s*\{[\s\S]*?animation:\s*skel-in/)
})

test('动效稳定：只用 transform / opacity / stroke-dashoffset / background-position，都可关', () => {
  const tail = css.slice(css.indexOf('加载动效 + 骨架屏'))
  assert.ok(tail.length > 500, '找不到加载动效样式段')
  assert.equal(/transition:\s*all/.test(tail), false, '不许 transition: all')
  assert.equal(/animation:[^;]*(width|height|top|left)/.test(tail), false, '不逐帧动布局属性')
  assert.match(tail, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(tail, /\.skel, \.skel-row[^{]*\{ animation: none; \}/)
  assert.match(tail, /\.curve-svg \.c-draw \{ animation: none; stroke-dashoffset: 0; \}/)
})
