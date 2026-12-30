import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPairUrl,
  frpcSnippet,
  remoteStatusSummary,
  normalizeRemoteState,
  DEFAULT_REMOTE_PORT,
} from '../web/src/remote-access.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const css = read('web/src/style.css');
const appSrc = read('web/src/App.vue');
const taskPaneSrc = read('web/src/TaskPane.vue');
const clientSrc = read('web/src/client.js');
const dialogSrc = read('web/src/MobileAccessDialog.vue');
const indexHtml = read('web/index.html');

test('远程访问前端纯函数：配对地址 / frpc 片段 / 状态文案 / 状态归一化', () => {
  assert.equal(DEFAULT_REMOTE_PORT, 7790);
  assert.equal(buildPairUrl('http://workstation.yaowoo.top/', 'abc'), 'http://workstation.yaowoo.top/?token=abc');
  assert.equal(buildPairUrl('', 'abc'), '');
  assert.equal(buildPairUrl('http://x', ''), '');

  const snippet = frpcSnippet({ port: 7791, subdomain: 'workstation' });
  assert.match(snippet, /name = "workstation-mobile"/);
  assert.match(snippet, /type = "http"/);
  assert.match(snippet, /localIP = "127\.0\.0\.1"/);
  assert.match(snippet, /localPort = 7791/);
  assert.match(snippet, /subdomain = "workstation"/);
  assert.match(frpcSnippet(), /localPort = 7790/);

  assert.equal(remoteStatusSummary(null), '手机访问未开启');
  assert.equal(remoteStatusSummary({ enabled: false }), '手机访问未开启');
  assert.equal(remoteStatusSummary({ enabled: true, actualPort: 7790 }), '手机访问已开启 · :7790');
  assert.equal(remoteStatusSummary({ enabled: true, actualPort: 7790, error: 'boom' }), '手机访问异常');

  const st = normalizeRemoteState({
    enabled: true,
    lan: false,
    port: '7791',
    actualPort: 7792,
    token: 't',
    publicUrl: 'http://workstation.yaowoo.top',
    primaryUrl: 'http://workstation.yaowoo.top/?token=t',
    lanUrls: [{ host: '192.168.1.2', url: 'http://192.168.1.2:7792/?token=t' }, { bad: 1 }],
  });
  assert.equal(st.enabled, true);
  assert.equal(st.lan, false);
  assert.equal(st.port, 7791);
  assert.equal(st.actualPort, 7792);
  assert.equal(st.lanUrls.length, 1, '无效 lanUrls 条目要被过滤');
  assert.equal(st.lanUrls[0].host, '192.168.1.2');
  const empty = normalizeRemoteState(null);
  assert.equal(empty.enabled, false);
  assert.equal(empty.lan, true);
  assert.equal(empty.port, 7790);
  assert.equal(empty.actualPort, null);
  assert.deepEqual(empty.lanUrls, []);
});

test('移动端响应式契约：窄屏抽屉 / 顶部菜单 / 安全区 / 终端键条 / 任务页适配', () => {
  assert.match(css, /@media \(max-width: 760px\)\s*\{/, '要有手机窄屏媒体查询');
  const mobile = css.slice(css.indexOf('@media (max-width: 760px)'));
  assert.match(mobile, /\.sidebar\s*\{[^}]*position:\s*fixed/s, '侧栏在窄屏变成抽屉');
  assert.match(mobile, /\.sidebar\.open\s*\{[^}]*transform:\s*none/s, '抽屉打开时滑入');
  assert.match(mobile, /\.drawer-mask\s*\{[^}]*position:\s*fixed/s, '抽屉遮罩固定定位');
  assert.match(mobile, /\.winbar-menu\s*\{[^}]*display:\s*inline-flex/s, '窄屏显示汉堡菜单');
  assert.match(mobile, /\.winbar\s*\{[^}]*env\(safe-area-inset-top/s, '标题栏适配刘海安全区');
  assert.match(mobile, /\.mobile-keys\s*\{[^}]*display:\s*flex/s, '窄屏显示终端辅助键条');
  assert.match(mobile, /\.mobile-keys\s*\{[^}]*env\(safe-area-inset-bottom/s, '键条让出底部安全区');
  assert.match(mobile, /\.projects-body\s*\{[^}]*flex-direction:\s*column/s, '项目页窄屏上下排');
  assert.match(mobile, /\.composer-input\s*\{[^}]*font-size:\s*16px/s, '输入框 16px 防手机自动放大');
  // 桌面端默认隐藏移动端元素
  assert.match(css, /\.winbar-menu\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.mobile-keys\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.drawer-mask\s*\{[^}]*display:\s*none/s);
});

test('App.vue：抽屉菜单 / 手机访问入口 / Android 服务器设置 / 终端辅助键 / 弹窗挂载', () => {
  assert.match(appSrc, /class="winbar-menu"/, '标题栏要有汉堡菜单按钮');
  assert.match(appSrc, /class="drawer-mask"/, '要有抽屉遮罩');
  assert.match(appSrc, /<aside class="sidebar" :class="\{ open: drawerOpen \}">/, '侧栏绑定抽屉开关');
  assert.match(appSrc, /class="sidebar-foot sidebar-foot-btn"/, '侧栏底部变成「手机访问」入口按钮');
  assert.match(appSrc, /remoteSummary/, '侧栏底部显示手机访问状态');
  assert.match(appSrc, /import MobileAccessDialog from '\.\/MobileAccessDialog\.vue'/, '挂载手机访问弹窗');
  assert.match(appSrc, /<MobileAccessDialog v-if="showMobile"/, '弹窗 v-if 挂载');
  assert.match(appSrc, /window\.WorkstationAndroid/, 'Android APK 注入的 JS 桥用于返回服务器设置');
  assert.match(appSrc, /openAndroidSettings/, 'APK 里的「服务器」按钮');
  assert.match(appSrc, /const MOBILE_KEYS = \[/, '要有手机终端辅助键定义');
  assert.match(appSrc, /label: 'Esc'[\s\S]*label: 'Tab'[\s\S]*Ctrl\+C|label: '\^C'/, '辅助键要有 Esc/Tab/Ctrl+C');
  assert.match(appSrc, /F9|滚上/, '辅助键要覆盖 pi 滚轮（F9/F10）');
  assert.match(appSrc, /sendMobileKey[\s\S]*sendInput\(state\.activeId/, '辅助键通过 sendInput 发给当前会话');
  assert.match(appSrc, /state\.view, state\.activeId, state\.activeProjectId/, '切视图 / 会话时自动关抽屉');
});

test('TaskPane.vue：附件上传（手机相册 / 拍照 / 文件）→ /api/upload → 插入电脑路径', () => {
  assert.match(taskPaneSrc, /class="opt-toggle attach-btn"/, '输入区要有「附件」按钮');
  assert.match(taskPaneSrc, /class="attach-input" type="file" multiple/, '隐藏的文件选择 input');
  assert.match(taskPaneSrc, /pickAttachment/, '点附件触发文件选择');
  assert.match(taskPaneSrc, /onPickFiles/, '选完文件上传');
  assert.match(taskPaneSrc, /uploadAttachment/, '调用 client 的上传函数');
  assert.match(taskPaneSrc, /insertIntoDraft\(formatDroppedPaths\(paths\)\)/, '上传成功后把电脑绝对路径插入需求正文');
  // 浏览器粘贴图片（无 Electron preload）也走上传，不再静默丢弃
  assert.match(taskPaneSrc, /if \(imageFiles\.length\) uploadFilesToDraft\(imageFiles\)/, '浏览器剪贴板图片走上传');
  assert.match(clientSrc, /export async function uploadAttachment\(file\)/, 'client 要有 uploadAttachment');
  assert.match(clientSrc, /\/api\/upload\?/, '走 /api/upload 接口');
});

test('client.js：cookie 免 token 连接 + 手机打开项目地址用电脑 host', () => {
  // 登录页 / 配对链接下发的 HttpOnly cookie：刷新、新标签页不带 ?token= 也能连上 WS
  assert.match(clientSrc, /\/ws\$\{state\.token \? `\?token=\$\{encodeURIComponent\(state\.token\)\}` : ''\}/, '无 token 时连 /ws 由 cookie 鉴权');
  assert.doesNotMatch(clientSrc, /缺少访问 token：请用启动终端里打印的链接打开/, '不再因为 URL 没有 token 就直接罢工');
  assert.match(clientSrc, /case 'remote_status'/, '处理服务端远程访问状态广播');
  assert.match(clientSrc, /export function updateRemote/, 'remote_set 封装');
  assert.match(clientSrc, /export function projectUrlFor/, '项目地址按当前访问的电脑 host 计算');
  assert.match(clientSrc, /location\.protocol === 'http:'/, 'HTTP 访问时用当前 hostname（手机不再是 localhost）');
});

test('MobileAccessDialog.vue：开关 / 令牌 / 二维码 / 公网地址 / frpc 配置 / 安全说明', () => {
  assert.match(dialogSrc, /qrcode-generator/, '二维码用 qrcode-generator 本地生成（不依赖外网）');
  assert.match(dialogSrc, /updateRemote/, '通过 WS remote_set 改配置');
  assert.match(dialogSrc, /toggleEnabled/, '开启 / 关闭远程访问');
  assert.match(dialogSrc, /toggleLan/, '仅本机 / 允许局域网切换');
  assert.match(dialogSrc, /rotateToken/, '重置令牌');
  assert.match(dialogSrc, /frpcSnippet/, '展示 frpc 配置片段');
  assert.match(dialogSrc, /workstation\.yaowoo\.top/, '公网地址示例用 yaowoo.top 域名');
  assert.match(dialogSrc, /必须带访问令牌|访问令牌|访问密码/, '说明访问必须授权');
  assert.match(dialogSrc, /remotePrimaryUrl/, '配对链接优先公网地址');
  // 手机端只需输访问密码：弹窗能设置 / 清除密码，状态带 hasPassword
  assert.match(dialogSrc, /访问密码（手机端登录用）/, '弹窗要有访问密码设置区');
  assert.match(dialogSrc, /savePassword/, '保存访问密码');
  assert.match(dialogSrc, /clearPassword/, '清除访问密码');
  assert.match(dialogSrc, /state\.remote\.hasPassword/, '显示是否已设置密码');
  assert.match(clientSrc, /patch\.password !== undefined/, 'remote_set 支持传 password');
  assert.match(read('web/src/remote-access.js'), /hasPassword: src\.hasPassword === true/, 'remote 状态带 hasPassword');
});

test('PWA / 移动端页面元信息：viewport-fit / manifest / 图标', () => {
  assert.match(indexHtml, /viewport-fit=cover/, 'viewport 加 viewport-fit=cover');
  assert.match(indexHtml, /name="theme-color" content="#15161a"/);
  assert.match(indexHtml, /rel="manifest" href="\/manifest\.webmanifest"/);
  const manifest = JSON.parse(read('web/public/manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  for (const icon of manifest.icons) {
    assert.match(icon.sizes, /192x192|512x512/);
    assert.ok(fs.existsSync(path.join(root, 'web/public', path.basename(icon.src))), `图标文件要存在：${icon.src}`);
  }
  assert.match(read('server/index.js'), /'\.webmanifest': 'application\/manifest\+json/, '服务端要认 manifest MIME');
});


test('Android APK 源码：默认服务器已填好，只输密码自动换令牌', () => {
  const main = read('mobile/android/src/com/leopisces/workstation/mobile/MainActivity.java');
  const pairing = read('mobile/android/src/com/leopisces/workstation/mobile/Pairing.java');
  const manifest = read('mobile/android/AndroidManifest.xml');
  assert.match(main, /DEFAULT_SERVER = "http:\/\/workstation\.yaowoo\.top"/, '默认服务器地址写死（手机不用填地址）');
  assert.match(main, /serverInput\.setText\(DEFAULT_SERVER\)/, '服务器地址输入框默认填好');
  assert.match(main, /\/api\/login/, 'APK 用访问密码调用 /api/login 换令牌');
  assert.match(main, /payload\.put\("password", password\)/, '登录请求体带 password');
  assert.match(main, /json\.optString\("token"/, '登录成功解析返回的 token');
  assert.match(main, /advancedBox\.setVisibility\(View\.GONE\)/, '服务器地址 / 令牌收在高级设置里');
  assert.match(main, /WorkstationAndroid/, '注入 JS 桥供网页返回服务器设置');
  assert.match(main, /onShowFileChooser/, '支持手机选图 / 选文件上传');
  assert.match(pairing, /public static Link parse/, '配对链接 / 地址解析');
  assert.match(manifest, /android\.permission\.INTERNET/);
  assert.match(manifest, /usesCleartextTraffic="true"/, '允许 HTTP（局域网 / frp HTTP）');
  assert.match(manifest, /minSdkVersion="24"/);
  // APK 名称改成「工作台」
  const strings = read('mobile/android/res/values/strings.xml');
  assert.match(strings, /name="app_name">工作台</, 'APK 应用名称 = 工作台');
  assert.match(main, /title\.setText\("工作台"\)/, '配对页标题 = 工作台');
});
