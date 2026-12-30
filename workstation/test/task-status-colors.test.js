import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * 状态配色契约：
 * 「进行中」是蓝（--accent / #7fb2ff），「已完成」是青（--run），
 * 「待验收」原来是浅蓝 #7db4ff / #8fbaff / var(--run)，跟「进行中」/「已完成」分不开 →
 * 单独用紫色 token（--review / --review-hi），侧栏概览 / 需求卡片 / 会话列表 / 页签徽标统一用它。
 */

const css = fs.readFileSync(new URL('../web/src/style.css', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../web/src/App.vue', import.meta.url), 'utf8');

/** 取某条规则（最简单的「选择器 { … }」，注释里不会出现这些选择器） */
function ruleBody(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[2].trim() : '';
}

function token(name) {
  const m = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css);
  return m ? m[1].trim().toLowerCase() : '';
}

test('待验收有独立颜色 token，且不与进行中 / 已完成 / 需处理 / 失败撞色', () => {
  const review = token('--review');
  assert.ok(review, '缺少 --review token');
  assert.equal(token('--review-hi').length > 0, true, '缺少 --review-hi token');
  for (const name of ['--accent', '--accent-hi', '--run', '--warn', '--danger']) {
    assert.notEqual(review, token(name), `--review 不应等于 ${name}（${token(name)}）`);
  }
});

test('侧栏概览「进行中」与「待验收」状态点不同色', () => {
  const run = ruleBody('.task-side-dot.run');
  const review = ruleBody('.task-side-dot.review');
  assert.match(run, /background:\s*var\(--accent\)/, '进行中应保持蓝色 --accent');
  assert.match(review, /background:\s*var\(--review\)/, '待验收应改用 --review（不再跟进行中一个蓝）');
  assert.doesNotMatch(review, /var\(--accent/);
});

test('需求卡片「待验收」与「进行中」左条 / 状态文字不同色', () => {
  const runCard = ruleBody('.task-card.st-running');
  const reviewCard = ruleBody('.task-card.st-review');
  assert.match(runCard, /border-left:\s*2px solid var\(--accent\)/);
  assert.match(reviewCard, /border-left:\s*2px solid var\(--review\)/);
  assert.doesNotMatch(reviewCard, /var\(--accent/);

  const runStatus = ruleBody('.st-running .task-status');
  const reviewStatus = ruleBody('.st-review .task-status');
  assert.match(runStatus, /color:\s*#7fb2ff/);
  assert.match(reviewStatus, /color:\s*var\(--review-hi\)/);
  assert.match(ruleBody('.st-review .task-dot'), /background:\s*var\(--review\)/);
  assert.match(ruleBody('.blk-review .task-block-title'), /color:\s*var\(--review-hi\)/);
});

test('会话列表里的任务状态文字：待验收不再跟已完成同色（也不跟进行中同色）', () => {
  const review = ruleBody('.task-mini-status.ts-review');
  const done = ruleBody('.task-mini-status.ts-done');
  const running = ruleBody('.task-mini-status.ts-running');
  assert.match(review, /color:\s*var\(--review-hi\)/);
  assert.match(done, /color:\s*var\(--run\)/);
  assert.match(running, /color:\s*#7fb2ff/);
  assert.doesNotMatch(review, /var\(--run\)/, '待验收与已完成不能共用 var(--run)');
});

test('待验收提醒 toast 与「需求」页签徽标也用紫色', () => {
  assert.match(ruleBody('.task-toast.k-review .task-toast-bar'), /background:\s*var\(--review\)/);
  assert.match(ruleBody('.task-toast.k-review .task-toast-title'), /color:\s*var\(--review-hi\)/);
  assert.match(ruleBody('.tab-count.review'), /background:\s*var\(--review\)/);
  assert.match(app, /class="tab-count review"/, 'App.vue 的待验收徽标要挂 review 类');
});
