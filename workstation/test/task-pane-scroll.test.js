import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 需求页「固定高度滚动窗口」（2026-12-23）：
// 以前 .tasks-view 整页滚（标题 / 输入框 / 暂存队列 / 筛选条 跟着一起滚走）；
// 现在页面本身不滚（.tasks-view → overflow: clip），只有任务卡片区 .task-scroll 在固定高度里自己滚。
// 这几处是跨文件契约（TaskPane.vue 的 wrapper + ref / style.css 的布局 / 懒加载 IntersectionObserver 的 root），
// 用源码断言锁住，改一处忘了同步另一处就会在这里红（同 test/titlebar.test.js 的契约测试思路）。

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const paneSrc = fs.readFileSync(path.join(root, 'web', 'src', 'TaskPane.vue'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'web', 'src', 'style.css'), 'utf8');

/** 取 CSS 里某个类选择器的规则块（精确匹配 `.xxx { ... }`，不含后代/伪类选择器） */
function ruleBlock(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = cssSrc.match(new RegExp(`\\n${esc}\\s*\\{[^}]*\\}`));
  assert.ok(m, `style.css 里应有 ${sel} { ... } 规则`);
  return m[0];
}

test('需求页整页不滚：.tasks-view 不再是滚动容器', () => {
  const b = ruleBlock('.tasks-view');
  assert.match(b, /overflow:\s*clip/, '.tasks-view 用 overflow: clip（不生成滚动容器）');
  assert.doesNotMatch(b, /overflow-y:\s*auto/, '.tasks-view 不能再用 overflow-y: auto（整页滚动）');
  assert.match(b, /display:\s*flex/, '.tasks-view 要按列分配高度');
  assert.match(b, /flex-direction:\s*column/);
});

test('.tasks-column 是撑满高度的 flex 列，固定区不被压缩', () => {
  const col = ruleBlock('.tasks-column');
  assert.match(col, /display:\s*flex/);
  assert.match(col, /flex-direction:\s*column/);
  assert.match(col, /flex:\s*1/);
  assert.match(col, /min-height:\s*0/);
  // 固定区（标题 / 输入区 / 暂存队列 / 筛选条）flex: none —— 不被压缩，页面才不用整体滚
  for (const sel of ['.tasks-head', '.composer', '.queue-dock', '.tasks-toolbar']) {
    assert.match(ruleBlock(sel), /flex:\s*none/, `${sel} 要 flex: none（固定在顶上）`);
  }
});

test('.task-scroll 是固定高度的滚动窗口（占满剩余高度 + 自己滚）', () => {
  const sc = ruleBlock('.task-scroll');
  assert.match(sc, /flex:\s*1/, '要吃掉筛选条以下的剩余高度');
  assert.match(sc, /min-height:/, '要有保底高度（窗口很矮时也不被压成 0）');
  assert.match(sc, /overflow-y:\s*auto/, '卡片内容在 .task-scroll 里自己滚');
  assert.match(sc, /overflow-x:\s*hidden/);
  assert.match(sc, /scrollbar-gutter:\s*stable/, '滚动条常驻占位 → 加载更多时卡片宽度不跳');
});

test('TaskPane.vue：卡片列表 / 空态 / 加载更多都装在 .task-scroll 滚动窗口里', () => {
  const m = paneSrc.match(/<div ref="scrollEl" class="task-scroll">[\s\S]*?\n {6}<\/div>\n {4}<\/div>/);
  assert.ok(m, 'TaskPane.vue 要有 <div ref="scrollEl" class="task-scroll"> 包住列表区（紧接着是 .tasks-column 的收尾）');
  const box = m[0];
  assert.match(box, /class="task-list"/, '任务列表在滚动窗口里');
  assert.match(box, /class="task-empty"/, '空态在滚动窗口里');
  assert.match(box, /ref="moreEl" class="task-more"/, '「加载更多」在滚动窗口里（滚到底才触发）');

  // 滚动窗口在筛选条之后 → 筛选条留在固定区，不跟着列表滚走
  const toolbarAt = paneSrc.indexOf('class="tasks-toolbar"');
  const scrollAt = paneSrc.indexOf('class="task-scroll"');
  assert.ok(toolbarAt > 0 && scrollAt > toolbarAt, '.task-scroll 要在筛选条 .tasks-toolbar 之后');
});

test('滚到底自动加载：IntersectionObserver 的 root 指向滚动窗口，而不是视口', () => {
  assert.match(paneSrc, /const scrollEl = ref\(null\)/, '要有 scrollEl ref');
  assert.match(paneSrc, /root:\s*scrollEl\.value/, 'root 必须是滚动窗口（页面不再滚，root: null 不会触发懒加载）');
  assert.doesNotMatch(paneSrc, /root:\s*null/, '不能再用 root: null（那是视口滚动时代的写法）');
});
