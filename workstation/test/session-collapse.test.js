import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDayCollapse,
  migrateLegacyCollapsed,
  defaultDayCollapsed,
  isDayCollapsed,
  toggleDayCollapsed,
} from '../web/src/session-collapse.js';

const TODAY = '2026-12-17';
const YESTERDAY = '2026-12-16';

test('默认折叠规则：今天的会话分组默认展开，其它日期默认折叠', () => {
  assert.equal(defaultDayCollapsed(TODAY, TODAY), false);
  assert.equal(defaultDayCollapsed(YESTERDAY, TODAY), true);
  assert.equal(isDayCollapsed({}, TODAY, TODAY), false);
  assert.equal(isDayCollapsed({}, YESTERDAY, TODAY), true);
  assert.equal(isDayCollapsed({}, '2026-12-15', TODAY), true);
});

test('用户手动点过的日期以显式记录为准（可把今天折叠、把昨天展开）', () => {
  const map = { [TODAY]: true, [YESTERDAY]: false };
  assert.equal(isDayCollapsed(map, TODAY, TODAY), true);
  assert.equal(isDayCollapsed(map, YESTERDAY, TODAY), false);
  assert.equal(isDayCollapsed(map, '2026-12-15', TODAY), true);
});

test('toggleDayCollapsed：从默认状态切换一次并写回显式记录，再切回原状', () => {
  // 昨天默认折叠 → 点一次展开
  let map = toggleDayCollapsed({}, YESTERDAY, TODAY);
  assert.deepEqual(map, { [YESTERDAY]: false });
  assert.equal(isDayCollapsed(map, YESTERDAY, TODAY), false);
  // 再点一次折叠
  map = toggleDayCollapsed(map, YESTERDAY, TODAY);
  assert.deepEqual(map, { [YESTERDAY]: true });
  assert.equal(isDayCollapsed(map, YESTERDAY, TODAY), true);
  // 今天默认展开 → 点一次折叠
  map = toggleDayCollapsed({}, TODAY, TODAY);
  assert.deepEqual(map, { [TODAY]: true });
  assert.equal(isDayCollapsed(map, TODAY, TODAY), true);
});

test('parseDayCollapse：只保留布尔值，非法输入返回空对象', () => {
  assert.deepEqual(parseDayCollapse('{"2026-12-17":false,"2026-12-16":true,"x":"no"}'), {
    '2026-12-17': false,
    '2026-12-16': true,
  });
  assert.deepEqual(parseDayCollapse('[]'), {});
  assert.deepEqual(parseDayCollapse('not json'), {});
  assert.deepEqual(parseDayCollapse(null), {});
});

test('migrateLegacyCollapsed：旧版折叠日期数组迁移为显式 true，已有显式记录不被覆盖', () => {
  assert.deepEqual(migrateLegacyCollapsed('["2026-12-15","2026-12-14"]'), {
    '2026-12-15': true,
    '2026-12-14': true,
  });
  assert.deepEqual(migrateLegacyCollapsed('["2026-12-15",1,""]', { '2026-12-15': false }), { '2026-12-15': false });
  assert.deepEqual(migrateLegacyCollapsed('null'), {});
});
