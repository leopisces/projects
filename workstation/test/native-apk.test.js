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
  const ui = read(`${nativeDir}/Ui.java`);
  const buildGradle = read('mobile/android-native/build.gradle');
  const all = main + tasks + sessions + settings + terminal + login + api + ui;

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
  assert.match(tasks, /11\.5f, Ui\.TEXT/, '任务卡片正文 11.5sp');
  assert.match(sessions, /new NativeTerminalView\(/, '会话详情用原生终端视图');
  assert.doesNotMatch(sessions, /输入消息发给会话|sessionInput|sendSessionInput/, '移除会话底部独立输入框，直接在终端里输入');
  assert.match(terminal, /commitText\(/, '终端直接接收输入法文字发给 pty');
  assert.match(terminal, /KEYCODE_ENTER[\s\S]*?sendTextToPty\("\\r"\)/, '终端内回车发送');
  assert.match(main, /MainActivity\.this\.pickAttachment\(\)/, '附件按钮调用外层 Activity 方法（修复递归 StackOverflow）');
  assert.match(main, /extends AppCompatActivity/, 'Activity 继承 AppCompatActivity（Material 3 主题）');
  assert.match(main, /BottomNavigationView/, '底部导航使用 Material BottomNavigationView');
  assert.match(main, /LABEL_VISIBILITY_UNLABELED/, '底部导航只显示图标（不显示文字描述）');
  assert.match(main, /Snackbar\.make/, '操作反馈使用 Material Snackbar');
  assert.match(read('mobile/android-native/res/menu/nav_menu.xml'), /nav_tasks[\s\S]*nav_sessions[\s\S]*nav_settings/, '底部导航菜单三项');
  for (const icon of ['ic_nav_tasks', 'ic_nav_terminal', 'ic_nav_settings']) {
    assert.match(read(`mobile/android-native/res/drawable/${icon}.xml`), /<vector/, `底部导航矢量图标 ${icon}`);
  }
  assert.match(ui, /MaterialButton/, '按钮使用 MaterialButton');
  assert.match(ui, /MaterialCardView/, '卡片使用 MaterialCardView');
  assert.match(ui, /TextInputLayout/, '输入框使用 TextInputLayout（Material 3 描边输入框）');
  assert.match(ui, /MaterialAlertDialogBuilder/, '弹窗使用 MaterialAlertDialogBuilder');
  assert.match(tasks, /Ui\.field\(ctx, "描述需求（多条空一行分隔）"/, '需求输入框使用 Material 3 TextInputLayout');
  assert.match(tasks, /MaterialCardView composerCard = Ui\.card/, '输入区使用 MaterialCardView');
  assert.match(tasks, /MaterialCardView card = Ui\.card/, '任务卡片使用 MaterialCardView');
  assert.match(sessions, /MaterialCardView rowCard = Ui\.card/, '会话列表行使用 MaterialCardView');
  assert.match(settings, /MaterialCardView mc = Ui\.card/, '设置卡片使用 MaterialCardView');
  assert.match(settings, /new MaterialSwitch/, '自动执行开关使用 MaterialSwitch');
  assert.match(login, /MaterialCardView formCard = Ui\.card/, '登录表单使用 MaterialCardView');
  assert.match(login, /Ui\.field\(ctx, "访问密码"/, '登录密码使用 Material 3 TextInputLayout');
  assert.match(read('mobile/android-native/res/values/styles.xml'), /Theme\.Material3\.Dark\.NoActionBar/, 'Material 3 深色主题');
  assert.match(read('mobile/android-native/res/values/styles.xml'), /ThemeOverlay\.Material3\.MaterialAlertDialog/, 'Material 3 弹窗主题');
  assert.match(buildGradle, /com\.google\.android\.material:material:1\.12\.0/, 'Gradle 依赖 Material Components 1.12.0');
  assert.match(buildGradle, /androidx\.appcompat:appcompat/, 'Gradle 依赖 AppCompat');
  assert.match(buildGradle, /com\.squareup\.okhttp3:okhttp:3\.14\.9/, 'Gradle 依赖 OkHttp');
  assert.match(read('scripts/build-native-apk.mjs'), /VERSION_NAME = '2\.2\.1'/, '构建脚本版本 2.2.1');
  assert.match(main, /APP_VERSION = "2\.2\.1"/, 'APP_VERSION 2.2.1');
  assert.match(sessions, /showSessionMenu/, '会话列表每条有「⋯」操作菜单（长按也可打开）');
  assert.match(sessions, /Fork 会话（带原会话历史）/, '会话菜单 Fork 会话');
  assert.match(sessions, /session_close/, '会话菜单关闭会话（终端结束、会话保留变灰）');
  assert.match(sessions, /"delete"/, '会话菜单删除会话');
  assert.match(sessions, /session_fork/, '会话菜单发送 session_fork');
  assert.match(sessions, /onSessionForked/, '处理 session_forked 回包并打开新会话');
  assert.match(sessions, /正在 Fork 新会话/, 'Fork 时显示加载中弹窗，避免卡住无反馈');
  assert.match(main, /case "session_forked"/, 'MainActivity 分发 session_forked');
  assert.match(main, /case "deleted"/, 'MainActivity 处理 deleted 并关闭已删除会话的详情');
  assert.match(main, /upsertSessionNewest/, '新建/Fork 的新会话插到列表最前');
  assert.match(tasks, /m\.put\("reqId", reqId\)/, '继续对话 task_fork 带 reqId（能对应回包并打开新会话）');
  assert.match(tasks, /onTaskForked/, '处理 task_forked 回包（关加载框 + 提示）');
  assert.match(read(`${nativeDir}/Ui.java`), /static AlertDialog showBusy/, 'Ui.showBusy 通用加载中弹窗');
  assert.match(read(`${nativeDir}/AppState.java`), /upsertSessionNewest/, 'AppState.upsertSessionNewest 新会话置顶');
  assert.match(sessions, /Button photoBtn = Ui\.button\(ctx, "相册"/, '会话终端按键条新增「相册」按钮（传照片信息）');
  assert.match(sessions, /insertPathIntoTerminal/, '会话上传照片后把电脑路径插入终端输入行');
  assert.match(main, /pickSessionImages/, '会话页选图走 pickSessionImages');
  assert.match(main, /imageUploadToSession/, '区分任务页/会话页图片上传目标');
  assert.match(main, /sessionsView\.insertPathIntoTerminal/, '上传完成后把路径发给当前会话终端');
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
  assert.match(terminal, /0123456789abcdefghijklmnopqrstuvwxyz"\s*\)\s*\/\s*36f/, '格宽用数字+小写字母平均 advance（适配非真等宽 ROM 字体）');
  assert.match(terminal, /initGlyphAdvances/, '缓存 ASCII 字宽');
  assert.match(terminal, /glyphAdvance\(ch, bold, ascii\)/, '逐字符按格宽归一化绘制');
  assert.match(terminal, /DroidSansMono\.ttf/, '英文/数字用系统 DroidSansMono 等宽字体（PC Consolas 风格）');
  assert.match(terminal, /cjkRegular = Typeface\.create\("sans-serif"/, '中文用系统 sans-serif 自然字形居中放进 2 格，不横向拉伸');
  assert.match(terminal, /canvas\.drawText\(run, j, j \+ 1/, '每个字符独立落位到 col*cellW');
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
  assert.match(buildGradle, /namespace 'com\.leopisces\.workstation\.mobile'/, 'Gradle namespace 同包名');
  assert.match(buildGradle, /applicationId 'com\.leopisces\.workstation\.mobile'/, '同包名覆盖安装（保留登录令牌）');
  assert.match(manifest, /android:label="@string\/app_name"/);
  assert.match(read(`${nativeDir}/Ui.java`), /brandTile/, '品牌标渐变块（静默控制台风格）');
  assert.match(ui, /RippleDrawable/, '自绘卡片/状态轨保留 ripple 能力');
  assert.match(read(`${nativeDir}/Ui.java`), /inputBackground/, '输入框聚焦高亮边框');
  assert.match(read(`${nativeDir}/Ui.java`), /static TextView badge/, '状态胶囊徽标');
  assert.match(main, /brandTile/, '顶栏品牌标使用品牌渐变块');
  assert.match(tasks, /MaterialCardView card = Ui\.card\(ctx\)/, '任务卡片外壳（MaterialCardView + 左侧状态轨）');
  assert.match(tasks, /Ui\.badge\(ctx, statusLabel/, '任务状态用胶囊徽标');
  assert.match(read('mobile/android-native/res/values/styles.xml'), /AppDialogTheme/, '统一深色圆角弹窗主题');
  assert.match(read('mobile/android-native/res/values/styles.xml'), /materialAlertDialogTheme/, 'MaterialAlertDialog 使用 AppDialogTheme');
  assert.match(settings, /MainActivity\.APP_VERSION/, '设置页版本号取 APP_VERSION（不再写死 v2.0.1）');
  assert.match(read('mobile/android-native/res/values/strings.xml'), /app_name">工作台</, '应用名称 工作台');
  assert.match(manifest, /usesCleartextTraffic="true"/);
  assert.doesNotMatch(manifest, /android\.permission\.CAMERA/, '不需要额外权限');
});
