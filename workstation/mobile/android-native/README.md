# 工作台 · 全原生 Android UI 版（Material 3）

Java + AndroidX / Material Components 3 + 自绘 Canvas 终端 + OkHttp WebSocket，**不使用 WebView**。
包名 `com.leopisces.workstation.mobile`（versionName 2.2.0 / versionCode 10，与 WebView 壳同包同签名，可覆盖安装并保留登录令牌）。

## 技术栈 / UI 组件库

- **Material Components for Android 1.12.0**（`com.google.android.material:material`）+ **AppCompat 1.7.1**，主题 `Theme.Material3.Dark.NoActionBar`（静默控制台深色配色）。
- 组件：`MaterialCardView`（任务卡 / 会话行 / 设置卡 / 登录表单）、`MaterialButton`（主按钮 / 描边按钮 / 圆形图标按钮）、`TextInputLayout` + `TextInputEditText`（描边输入框带浮动标签/聚焦高亮）、`MaterialAlertDialogBuilder`（统一圆角弹窗）、`BottomNavigationView`（仅图标导航，选中胶囊指示器）、`MaterialSwitch`（自动执行开关）、`Snackbar`（操作反馈）。
- 自绘终端 `NativeTerminalView`（Canvas VT 解析）与 `ZoomImageView`（图片预览缩放）保留；Gradle 构建，依赖由 Gradle 管理。

## 功能

- **登录**：默认服务器 `http://workstation.yaowoo.top`，只填访问密码，`POST /api/login` 自动换访问令牌。
- **需求调度**：多需求拆分（空行分段 / 列表一行一条 / `@项目` 覆盖目录）、派发 / 入队列、筛选计数、暂存队列条（全部执行 / 自动执行）、任务卡片（左侧状态轨、状态胶囊、正文折叠、摘要、验收证据图片全屏缩放预览+md 文本预览、git 与归档信息、确认验收·确认并提交推送、打开会话、继续对话 fork、编辑、移除）；输入区「附件」选文件、「相册」从照片选择器选图上传（路径插入需求框），长按输入框粘贴文字。
- **会话**：会话列表（每行「⋯」菜单：Fork 会话 / 关闭会话 / 删除会话；Fork 有「正在 Fork」加载框与超时提示、成功自动打开新会话，新会话置顶）；原生终端（点击终端弹输入法直接输入；底部「相册」可上传照片并把电脑路径插入终端输入行，输入说明后回车发送；辅助按键 Esc/Tab/^C/方向/滚上/滚下/回车/删除；多端尺寸同步与「用手机接管」）。
- **设置**：服务器/令牌/重新登录、并发上限、自动执行开关（MaterialSwitch）、扫描间隔、手机访问状态、关于（版本号取 `MainActivity.APP_VERSION`）。

## 构建

```bash
node scripts/build-native-apk.mjs    # 或 npm run build:apk:native → release/WorkstationNative.apk
```

Gradle 工程：`mobile/android-native/`（`build.gradle` / `settings.gradle` / `gradle.properties`）。
工具链默认 `~/android-build`：`jdk/`（JDK 17）、`sdk/`（platform 34 + build-tools 35）、Gradle 8.x（也可用 `GRADLE_BIN` / PATH 里的 `gradle`）；签名密钥 `~/.workstation-mobile/keystore.jks`（`WORKSTATION_APK_KEYSTORE` / `WORKSTATION_APK_KEYSTORE_PASS` 可覆盖）。
