import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countAt, easeOutCubic } from '../src/lib/countup.js'

/** 刊头统计的数字滚动（CountUp.vue 用的两个纯函数）。 */

test('easeOutCubic：0→0、1→1，越往后越慢，越界与脏值夹住', () => {
  assert.equal(easeOutCubic(0), 0)
  assert.equal(easeOutCubic(1), 1)
  assert.ok(easeOutCubic(0.5) > 0.5, '缓出：中点要走过一半以上')
  assert.ok(easeOutCubic(0.5) < 1)
  let prev = -1
  for (let i = 0; i <= 10; i += 1) {
    const v = easeOutCubic(i / 10)
    assert.ok(v >= prev, '必须单调递增')
    prev = v
  }
  assert.equal(easeOutCubic(-1), 0)
  assert.equal(easeOutCubic(2), 1)
  assert.equal(easeOutCubic(undefined), 0)
})

test('countAt：t=0 是起点、t=1 是终点，中间单调不回头', () => {
  assert.equal(countAt(0, 337, 0), 0)
  assert.equal(countAt(0, 337, 1), 337)
  assert.equal(countAt(12, 48, 0), 12)
  assert.equal(countAt(12, 48, 1), 48)
  // 0.5 → 0.875 → 337 × 0.875 = 294.875 → 295
  assert.equal(countAt(0, 337, 0.5), 295)
  let prev = -1
  for (let i = 0; i <= 20; i += 1) {
    const v = countAt(0, 337, i / 20)
    assert.ok(v >= prev, '数字不能往回跳')
    assert.ok(v <= 337)
    prev = v
  }
})
