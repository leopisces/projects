import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clampMenuPosition } from '../web/src/context-menu.js';

// 侧栏会话右键菜单（Fork 新会话 / 删除会话）：
// 1) 菜单定位纯函数（贴鼠标、贴边翻转，不出可视区）
// 2) 跨文件契约：App.vue 的右键入口 + 菜单标记 / client.js 的 session_fork 协议 / style.css 的 .ctx-menu 样式

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
/** 读源码并统一成 LF（这些源文件在 Windows 工作区是 CRLF，不归一化跨行正则对不上） */
function readSrc(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
}
const appSrc = readSrc('web/src/App.vue');
const clientSrc = readSrc('web/src/client.js');
const cssSrc = readSrc('web/src/style.css');
const iconSrc = readSrc('web/src/Icon.vue');
const serverSrc = readSrc('server/index.js');

test('clampMenuPosition：菜单贴着鼠标弹；靠近窗口右边 / 下边时往左 / 往上翻', () => {
  // 窗口中间：就用鼠标位置
  assert.deepEqual(clampMenuPosition({ x: 120, y: 140, width: 204, height: 92, vw: 1200, vh: 800 }), {
    x: 120,
    y: 140,
  });
  // 贴右边 / 下边：夹回可视区里（留 margin 边距）
  const edge = clampMenuPosition({ x: 1150, y: 780, width: 204, height: 92, vw: 1200, vh: 800 });
  assert.equal(edge.x, 1200 - 204 - 6);
  assert.equal(edge.y, 800 - 92 - 6);
  assert.ok(edge.x + 204 <= 1200 - 6 && edge.y + 92 <= 800 - 6, '整块菜单都在窗口里');
  // 鼠标在窗口外（负数 / 非法值）→ 至少留出边距，不跑到窗口外
  assert.deepEqual(clampMenuPosition({ x: -40, y: -8, width: 204, height: 92, vw: 1200, vh: 800 }), {
    x: 6,
    y: 6,
  });
  assert.deepEqual(clampMenuPosition({ x: NaN, y: undefined, width: 204, height: 92, vw: 1200, vh: 800 }), {
    x: 6,
    y: 6,
  });
  // 窗口比菜单还小：也别退成负数
  assert.deepEqual(clampMenuPosition({ x: 30, y: 30, width: 204, height: 92, vw: 150, vh: 60 }), {
    x: 6,
    y: 6,
  });
});

test('App.vue：侧栏会话项右键弹菜单（Fork 会话 + 关闭会话 + 删除会话）', () => {
  // 会话行绑右键（.prevent 盖掉浏览器原生菜单，.stop 别冒泡到别的处理）
  assert.match(
    appSrc,
    /class="session-item"[\s\S]{0,260}@contextmenu\.prevent\.stop="openSessionMenu\(\$event, s\)"/,
    '会话行要绑 @contextmenu.prevent.stop="openSessionMenu($event, s)"'
  );
  // 菜单本体：fixed 跟着鼠标，role=menu
  const menu = appSrc.match(/<div\s+v-if="sessionMenu && sessionMenuSession"[\s\S]*?class="ctx-menu"[\s\S]*?<\/div>\s*\n\s*<WorkspaceDialog/);
  assert.ok(menu, 'App.vue 要有 v-if="sessionMenu && sessionMenuSession" 的 .ctx-menu 右键菜单');
  const box = menu[0];
  assert.match(box, /role="menu"/, '菜单要带 role="menu"');
  assert.match(box, /:style="\{ left: sessionMenu\.x \+ 'px', top: sessionMenu\.y \+ 'px' \}"/, '菜单定位跟着鼠标坐标');
  assert.match(box, /@click="onSessionMenuFork"[\s\S]*?Fork 会话/, '菜单要有「Fork 会话」项');
  assert.match(box, /@click="onSessionMenuClose"[\s\S]*?关闭会话/, '菜单要有「关闭会话」项');
  assert.match(box, /@click="onSessionMenuDelete"[\s\S]*?删除会话/, '菜单要有「删除会话」项');
  // 菜单项顺序：Fork → 关闭 → 删除（删除是危险项，放最下面）
  assert.ok(
    box.indexOf('onSessionMenuFork') < box.indexOf('onSessionMenuClose') &&
      box.indexOf('onSessionMenuClose') < box.indexOf('onSessionMenuDelete'),
    '菜单项顺序：Fork 会话 → 关闭会话 → 删除会话'
  );
  // 非 pi 会话（没有对话历史）Fork 置灰；没在跑的会话关闭置灰
  assert.match(box, /:disabled="sessionMenuSession\.launch !== 'pi'"/, '非 pi 会话 Fork 要置灰');
  assert.match(box, /:disabled="!sessionMenuSession\.alive"/, '没在跑的会话「关闭会话」要置灰');
  // 菜单目标按 id 从 state.sessions 现取（alive 随广播更新，不会拿到旧对象）
  assert.match(
    appSrc,
    /const sessionMenuSession = computed\(\(\) => \{[\s\S]{0,160}state\.sessions\.find\(\(s\) => s\.id === m\.id\)/,
    '菜单目标会话按 id 从 state.sessions 现取（alive 才能跟着广播变）'
  );
  // 逻辑：Fork → forkSession(id)，关闭 → closeSession(id)，删除 → 已有 removeSession（带确认）
  assert.match(appSrc, /function onSessionMenuFork\(\)[\s\S]{0,220}forkSession\(s\.id\)/, 'Fork 项调 forkSession(id)');
  assert.match(appSrc, /function onSessionMenuClose\(\)[\s\S]{0,220}closeSession\(s\.id\)/, '关闭项调 closeSession(id)');
  assert.match(appSrc, /function onSessionMenuDelete\(\)[\s\S]{0,220}removeSession\(s\)/, '删除项走 removeSession（带确认）');
  assert.match(appSrc, /clampMenuPosition\(\{/, '右键弹菜单要用 clampMenuPosition 算贴边位置');
  // 点外面 / Esc / 滚动 / 失焦 都收起菜单
  assert.match(appSrc, /window\.addEventListener\('mousedown', onMenuGlobalMouseDown, true\)/, '点菜单外面要收起');
  assert.match(appSrc, /ev\.key === 'Escape'[\s\S]{0,60}closeSessionMenu\(\)/, 'Esc 要收起菜单');
  assert.match(appSrc, /addEventListener\('scroll', closeSessionMenu, true\)/, '滚动要收起菜单');
  assert.match(appSrc, /addEventListener\('blur', closeSessionMenu\)/, '窗口失焦要收起菜单');
  assert.match(appSrc, /watch\(\s*\(\) => state\.view,\s*\(\) => closeSessionMenu\(\)\s*\)/, '切视图要收起菜单');
  // 卸载时摘掉全局监听
  assert.match(appSrc, /removeEventListener\('mousedown', onMenuGlobalMouseDown, true\)/, '卸载时要摘掉全局监听');
});

test('client.js：WS session_fork 发请求 + session_forked 回包（成功后打开新会话）', () => {
  assert.match(clientSrc, /export function forkSession\(id\)/, 'client.js 要导出 forkSession(id)');
  assert.match(clientSrc, /send\(\{ type: 'session_fork', id, reqId \}\)/, '要发 WS session_fork{id, reqId}');
  assert.match(clientSrc, /case 'session_forked':/, '要处理 session_forked 回包');
  assert.match(
    clientSrc,
    /case 'session_forked':[\s\S]{0,600}pendingSessionFork\.get\(msg\.reqId\)/,
    'session_forked 要按 reqId 交给 pendingSessionFork 回调'
  );
  assert.match(
    clientSrc,
    /pendingSessionFork\.set\(reqId, \(msg\) => \{[\s\S]{0,320}openSession\(msg\.session\.id\)/,
    'fork 成功后要打开新会话'
  );
});

test('关闭会话：client 发 session_close、exit(closed) 把小点变灰，再点会话重新 attach', () => {
  // client：closeSession 发 WS session_close；没在跑的不发
  assert.match(clientSrc, /export function closeSession\(id\)/, 'client.js 要导出 closeSession(id)');
  assert.match(clientSrc, /send\(\{ type: 'session_close', id \}\)/, '要发 WS session_close{id}');
  const closeFn = clientSrc.match(/export function closeSession\(id\) \{[\s\S]*?\n\}/);
  assert.ok(closeFn, 'client.js 要有 closeSession(id)');
  assert.match(closeFn[0], /if \(!s\.alive\)[\s\S]{0,120}return;/, '会话没在跑就不发关闭请求');
  // exit：终端进程没了 → pane.attached 复位（再点会话才会重新 attach），手动关闭的写「会话已关闭」
  const exitCase = clientSrc.match(/case 'exit': \{[\s\S]*?break;\n    \}/);
  assert.ok(exitCase, 'client.js 要有 exit 分支');
  assert.match(exitCase[0], /pane\.attached = false;/, 'exit 后要清掉 pane.attached（否则再点会话不会重新 attach）');
  assert.match(exitCase[0], /msg\.closed[\s\S]{0,120}会话已关闭/, '手动关闭（closed:true）在终端里写「会话已关闭」');
  // selectSession：已关闭（小点灰）的会话再点一次 → 强制 attach（服务端没 pty 就会重新拉起）
  const selFn = clientSrc.match(/export function selectSession\(id\) \{[\s\S]*?\n\}/);
  assert.ok(selFn, 'client.js 要有 selectSession(id)');
  assert.match(selFn[0], /if \(pane && s && !s\.alive\) attach\(id, true\);/, '点已关闭的会话要强制 attach 重新拉起');
});

test('server/index.js：session_close 结束终端进程但保留会话（alive:false → 小点变灰）', () => {
  assert.match(serverSrc, /case 'session_close': \{/, '要有 WS session_close 分支');
  const fn = serverSrc.match(/function closeSessionPty\(id[^)]*\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, 'server/index.js 要有 closeSessionPty(id, reason?)');
  const body = fn[0];
  assert.match(body, /ptys\.delete\(id\)/, '杀掉 pty（从 ptys 表里摘掉 → alive:false）');
  assert.match(body, /p\.suppressExit = true;/, '手动关闭不要再走 onExit 那条（避免重复广播）');
  assert.match(body, /p\.kill\(\)/, '结束终端进程树');
  assert.match(body, /broadcastSession\(id, \{ type: 'exit', id, closed: true \}\)/, '广播 exit{closed:true}');
  assert.match(body, /broadcastSessionInfo\(store\.get\(id\)\)/, '广播会话信息（alive:false）');
  assert.doesNotMatch(body, /store\.remove\(/, '关闭会话不删会话定义（那是 delete 的事）');
  assert.doesNotMatch(body, /subs\.delete\(/, '关闭会话不动 subs（再 attach 还是同一批订阅）');
});

test('server/index.js：session_fork 用 pi --fork 复制原会话历史，不建任务、不动原会话', () => {
  assert.match(serverSrc, /case 'session_fork': \{/, '要有 WS session_fork 分支');
  const fn = serverSrc.match(/function forkSession\(origin\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, 'server/index.js 要有 forkSession(origin)');
  const body = fn[0];
  assert.match(body, /resolveTaskPiSessionFile\(\{ session: origin, homeDir \}\)/, '按原会话定位 pi 历史 jsonl');
  assert.match(body, /spawnSessionPty\(forked, 120, 30, \{ fork: sourceFile \}\)/, '用 --fork 原 jsonl 起新 pi 会话');
  assert.match(body, /launch: 'pi'/, '新会话是 pi 会话');
  assert.match(body, /（fork）/, '新会话名带（fork）后缀');
  assert.doesNotMatch(body, /taskStore\.create/, '会话 fork 只是分叉，不建任务');
});

test('样式与图标：.ctx-menu 是 fixed 浮层（z-index 高于弹窗），branch 图标存在', () => {
  const m = cssSrc.match(/\n\.ctx-menu \{[\s\S]*?\}/);
  assert.ok(m, 'style.css 要有 .ctx-menu 规则');
  assert.match(m[0], /position:\s*fixed/, '.ctx-menu 用 fixed 跟着鼠标弹');
  const z = Number((m[0].match(/z-index:\s*(\d+)/) || [])[1]);
  const modalZ = Number((cssSrc.match(/\n\.modal-mask \{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  assert.ok(z > modalZ, `.ctx-menu 的 z-index (${z}) 要高于弹窗 (${modalZ})`);
  assert.match(cssSrc, /\n\.ctx-item \{[\s\S]*?\}/, 'style.css 要有 .ctx-item 菜单项样式');
  assert.match(cssSrc, /\n\.ctx-item\.danger:hover/, '删除项要有危险色悬停态');
  assert.match(iconSrc, /\n  branch:/, 'Icon.vue 要有 branch 图标（Fork 项）');
  assert.match(iconSrc, /\n  power:/, 'Icon.vue 要有 power 图标（关闭会话项）');
  assert.match(appSrc, /<Icon name="branch" :size="12" \/><span>Fork 会话<\/span>/, 'Fork 项用 branch 图标');
  assert.match(appSrc, /<Icon name="power" :size="12" \/><span>关闭会话<\/span>/, '关闭项用 power 图标');
  assert.match(appSrc, /<Icon name="trash" :size="12" \/><span>删除会话<\/span>/, '删除项用 trash 图标');
});
