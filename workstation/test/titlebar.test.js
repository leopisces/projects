import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 自定义深色标题栏（2026-12-18）：系统白底标题栏不要了 ——
// electron/main.cjs 隐藏 titleBarStyle + Window Controls Overlay 染深色，
// web/src/App.vue 画 .winbar（品牌 + 连接状态 + 当前视图），web/src/style.css 出样式。
// 这几处是跨文件契约（底色 / 高度 / --smoke 依赖的 .brand-sub.online 选择器），用源码断言锁住，
// 改一处忘了同步另一处就会在这里红。

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'web', 'src', 'style.css'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'web', 'src', 'App.vue'), 'utf8');

/** 取 electron/main.cjs 里 `const NAME = 'xxx'` 的字符串值 */
function mainStringConst(name) {
  const m = mainSrc.match(new RegExp(`const ${name} = '([^']*)'`));
  assert.ok(m, `electron/main.cjs 里应有 const ${name} = '...'`);
  return m[1];
}

const overlayBlock = mainSrc.match(/titleBarOverlay:\s*\{[\s\S]*?\}/);
const winbarStyle = cssSrc.match(/\.winbar\s*\{[\s\S]*?\}/);

test('Electron 窗口：隐藏系统标题栏 + Window Controls Overlay 染深色', () => {
  assert.match(mainSrc, /titleBarStyle:\s*'hidden'/, '要用 titleBarStyle: hidden 干掉 Windows 白底标题栏');
  assert.ok(overlayBlock, '要有 titleBarOverlay 配置（最小化/最大化/关闭画成深色）');
  assert.match(overlayBlock[0], /color:\s*TITLEBAR_COLOR/, 'overlay 底色要跟标题栏同色');
  assert.match(overlayBlock[0], /symbolColor:\s*TITLEBAR_SYMBOL_COLOR/, 'overlay 图标颜色要显式给');
  assert.match(overlayBlock[0], /height:\s*TITLEBAR_HEIGHT/, 'overlay 高度要跟页面标题栏同高');
  assert.match(mainSrc, /nativeTheme\.themeSource\s*=\s*'dark'/, '原生部分（右键菜单等）也走深色');
  assert.match(mainSrc, /win\.removeMenu\(\)/, '标题栏自绘后要去掉原生菜单栏');
});

test('标题栏底色：main.cjs 的 TITLEBAR_COLOR 与 style.css 的 --bg-titlebar 一致', () => {
  const color = mainStringConst('TITLEBAR_COLOR').toLowerCase();
  const m = cssSrc.match(/--bg-titlebar:\s*(#[0-9a-fA-F]{3,8})/);
  assert.ok(m, 'style.css :root 要有 --bg-titlebar');
  assert.equal(m[1].toLowerCase(), color, '--bg-titlebar 必须与 TITLEBAR_COLOR 同值（否则原生窗口按钮底上有色差）');
  assert.match(winbarStyle[0], /background:\s*var\(--bg-titlebar\)/, '.winbar 底色要走 --bg-titlebar');
});

test('标题栏高度：main.cjs 的 TITLEBAR_HEIGHT 与 style.css 的 --titlebar-h 回退值一致', () => {
  const m = mainSrc.match(/const TITLEBAR_HEIGHT = (\d+);/);
  assert.ok(m, 'electron/main.cjs 里应有 const TITLEBAR_HEIGHT = <数字>;');
  const height = Number(m[1]);
  const cssM = cssSrc.match(/--titlebar-h:\s*env\(titlebar-area-height,\s*(\d+)px\)/);
  assert.ok(cssM, 'style.css :root 要有 --titlebar-h: env(titlebar-area-height, NNpx)');
  assert.equal(Number(cssM[1]), height, '--titlebar-h 的回退值必须与 TITLEBAR_HEIGHT 一致');
  assert.ok(height >= 24 && height <= 48, `标题栏高度 ${height}px 不合理`);
  assert.match(winbarStyle[0], /height:\s*var\(--titlebar-h\)/, '.winbar 高度要走 --titlebar-h');
});

test('标题栏可拖窗口 + 右侧让出原生窗口按钮', () => {
  assert.match(winbarStyle[0], /-webkit-app-region:\s*drag/, '.winbar 要能拖窗口（双击最大化/贴边吸附靠它）');
  assert.match(
    winbarStyle[0],
    /padding-right:\s*calc\(100%\s*-\s*env\(titlebar-area-width,\s*100%\)\)/,
    '右边距要按 env(titlebar-area-width) 让出窗口按钮区域（普通浏览器回退 100% → 边距 0）'
  );
});

test('App.vue：深色标题栏在页面里，品牌/连接状态里搬到标题栏', () => {
  const winbar = appSrc.match(/<header class="winbar">[\s\S]*?<\/header>/);
  assert.ok(winbar, 'App.vue 要有 <header class="winbar">');
  assert.match(winbar[0], /class="winbar-logo"/, '标题栏要有品牌图标');
  assert.match(winbar[0], /class="winbar-title"/, '标题栏要有应用名');
  assert.match(winbar[0], /class="brand-sub winbar-status"/, '连接状态在标题栏里，仍用 .brand-sub 类');
  assert.match(winbar[0], /\{\{\s*viewLabel\s*\}\}/, '标题栏显示当前视图名');

  // --smoke 自检（main.cjs runSmoke）靠 .brand-sub.online 判定页面加载完成 —— 这个契约不能断
  assert.match(mainSrc, /\.brand-sub\.online/, 'main.cjs 的 --smoke 依赖 .brand-sub.online');
  assert.match(winbar[0], /:class="\{ online: state\.connected \}"/, '标题栏状态要有 online 类切换');
  assert.match(appSrc, /class="brand-sub winbar-status"[^>]*:class="\{ online: state\.connected \}"/);

  // 侧栏里那份大品牌块已经并入标题栏，不该再留着（不然「Workstation」上下出现两次）
  assert.doesNotMatch(appSrc, /class="brand"/, '侧栏品牌块已并入标题栏，.brand 不应再出现');
});

test('视图切换：标题栏视图名文案', () => {
  assert.match(appSrc, /tasks:\s*'需求调度',\s*sessions:\s*'会话',\s*projects:\s*'项目'/);
});
