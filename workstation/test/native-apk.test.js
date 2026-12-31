import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nativeDir = 'mobile/android-native/src/com/leopisces/workstation/mobile';

test('原生 APK：全原生 UI（无 WebView）+ Canvas 终端 + 原生安卓控件 + 直连 Workstation 协议', () => {
  const main = read(`${nativeDir}/MainActivity.java`);
  const tasks = read(`${nativeDir}/TasksView.java`);
  const sessions = read(`${nativeDir}/SessionsView.java`);
  const settings = read(`${nativeDir}/SettingsView.java`);
  const terminal = read(`${nativeDir}/NativeTerminalView.java`);
  const login = read(`${nativeDir}/LoginView.java`);
  const api = read(`${nativeDir}/Api.java`);
  const ws = read(`${nativeDir}/WsClient.java`);
  const manifest = read('mobile/android-native/AndroidManifest.xml');
  const all = main + tasks + sessions + settings + terminal + login + api;

  // 全原生：不使用 WebView
  assert.doesNotMatch(all, /android[.]webkit|new\s+WebView|[.]loadUrl[(]/, '原生版不应依赖 WebView');
  assert.doesNotMatch(read('scripts/build-native-apk.mjs'), /android\.webkit/, '构建不引 WebView');
  // 原生控件
  for (const cls of ['LinearLayout', 'ScrollView', 'EditText', 'Button', 'TextView', 'Spinner', 'AlertDialog', 'ImageView', 'Toast']) {
    assert.ok(all.includes(cls), `应使用原生控件 ${cls}`);
  }
  // Canvas 终端：VT 解析 + 真彩 + 触摸滚动 + 输入法
  assert.match(terminal, /extends View\b/, '终端是自绘原生 View');
  assert.match(terminal, /void onDraw\(Canvas/, 'Canvas 绘制终端');
  assert.match(terminal, /handleCsi/, '解析 CSI 光标/清屏');
  assert.match(terminal, /handleSgr/, '解析 SGR 颜色/粗体');
  assert.match(terminal, /p == 38 \|\| p == 48/, '支持 truecolor');
  assert.match(terminal, /invalidate\(\)/, '输出刷新');
  assert.match(terminal, /onCreateInputConnection/, '接系统输入法（中文/英文/回车）');
  assert.match(terminal, /KEY_F9|20~/, 'pi 会话触摸滚动走 F9/F10');
  assert.match(terminal, /scrollOffset/, '普通会话本地 scrollback');
  assert.match(terminal, /flingTick/, '惯性滚动');
  assert.match(terminal, /requestFocus\(\)/, '点击终端才弹键盘');
  assert.match(terminal, /COMPLEX_UNIT_SP, 8f/, '终端字号调小到 8sp（多看内容）');
  assert.match(tasks, /11f, Ui\.TEXT/, '任务卡片正文调小到 11sp');
  assert.match(manifest, /versionCode="6"/, '原生版 v2.0.4：直连输入 + 相册选图 + 修复运行摘要 null');
  assert.match(sessions, /new NativeTerminalView\(/, '会话详情用原生终端视图');
  assert.doesNotMatch(sessions, /输入消息发给会话|sessionInput|sendSessionInput/, '移除会话底部独立输入框，直接在终端里输入');
  assert.match(terminal, /commitText\(/, '终端直接接收输入法文字发给 pty');
  assert.match(terminal, /KEYCODE_ENTER[\s\S]*?sendTextToPty\("\\r"\)/, '终端内回车发送');
  assert.match(main, /MainActivity\.this\.pickAttachment\(\)/, '附件按钮调用外层 Activity 方法（修复递归 StackOverflow）');
  assert.match(sessions, /session_size/, '跟随服务端多端尺寸同步（暂停/接管）');
  assert.match(sessions, /onAppBackground\(/, '切后台自动 detach 交还尺寸');
  // 任务页：原生卡片 + 协议动作
  for (const type of ['task_submit', 'task_run', 'task_confirm', 'task_dismiss', 'task_fork', 'tasks_list']) {
    assert.ok(tasks.includes(type) || main.includes(type) || settings.includes(type), `应发送 WS 消息 ${type}`);
  }
  assert.match(tasks, /splitItems/, '多需求拆分');
  assert.match(tasks, /相册/, '输入区支持从相册选图');
  assert.doesNotMatch(tasks, /粘贴图|pasteClipboardImage/, '手机端不做剪贴板粘贴图片，统一从相册选');
  assert.match(tasks, /保存到相册/, '验收证据图片可保存到手机相册');
  assert.match(tasks, /decodeSampled/, '证据图片按需下采样解码（缩略图/大图预览）');
  assert.match(tasks, /iv\.setTag\(key\)/, 'loadImage 设置 tag（修复异步回来 tag 为空导致预览黑屏）');
  assert.match(tasks, /loadBitmap\(url, 2000/, '预览大图使用大图分辨率');
  assert.match(tasks, /new ZoomImageView\(/, '图片预览用自定义全屏深色查看器（可缩放）');
  assert.match(tasks, /双指缩放/, '预览支持双指缩放 / 双击 / 拖动');
  assert.match(main, /PICK_IMAGES/, 'Android 13+ 用系统照片选择器选图');
  assert.match(main, /MainActivity\.this\.pickImages\(\)/, '相册按钮调用外层 Activity 方法（避免递归 StackOverflow）');
  assert.doesNotMatch(main, /pasteClipboardImage/, '移除剪贴板粘贴图片逻辑');
  assert.match(terminal, /measureText\("0000000000"\) \/ 10f/, '格宽用数字平均 advance 测量（避免 M 过宽导致排版空隙）');
  assert.match(tasks, /确认并提交推送/, '验收确认按钮');
  assert.match(tasks, /Ui\.str\(t, "summary"\)/, '运行摘要/结果块读取 summary 时把 JSON null 转空串（不再显示 null）');
  assert.match(tasks, /Ui\.str\(t, "reason"\)/, 'reason 同样处理 JSON null');
  assert.match(read(`${nativeDir}/Ui.java`), /isNull\(key\)/, 'Ui.str 统一处理 org.json 的 JSONObject.NULL');
  assert.match(tasks, /继续对话/, 'done 任务继续对话');
  assert.match(tasks, /showImageDialog|previewEvidenceText/, '验收证据图片/文档预览');
  assert.match(api, /\/api\/login/, '密码登录换令牌');
  assert.match(api, /\/api\/upload/, '附件上传');
  assert.match(ws, /newWebSocket/, 'OkHttp WebSocket 实时通道');
  // 包信息 / 同包覆盖安装 / 名称 工作台
  assert.match(manifest, /package="com\.leopisces\.workstation\.mobile"/, '同包名覆盖安装（保留登录令牌）');
  assert.match(manifest, /versionCode="6"/);
  assert.match(manifest, /android:label="@string\/app_name"/);
  assert.match(read('mobile/android-native/res/values/strings.xml'), /app_name">工作台</, '应用名称 工作台');
  assert.match(manifest, /usesCleartextTraffic="true"/);
  assert.doesNotMatch(manifest, /android\.permission\.CAMERA/, '不需要额外权限');
});
