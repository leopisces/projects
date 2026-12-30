# 工作台 · 全原生 Android UI 版

纯 Java + Android 系统框架控件 + 自绘 Canvas 终端 + OkHttp WebSocket，**不使用 WebView / AndroidX**。
包名 `com.leopisces.workstation.mobile`（versionCode 2 / versionName 2.0.0，与 WebView 壳同包同签名，可覆盖安装并保留登录令牌）。

## 功能

- **登录**：默认服务器 `http://workstation.yaowoo.top`，只填访问密码，`POST /api/login` 自动换访问令牌。
- **需求调度**：多需求拆分（空行分段 / 列表一行一条 / `@项目` 覆盖目录）、派发 / 入队列、筛选计数、暂存队列条（全部执行 / 自动执行开关）、任务卡片（状态 / 正文折叠 / 摘要 / 验收证据图片异步加载+全屏查看+md 文本预览 / git 与归档信息 / 确认验收·确认并提交推送 / 打开会话 / 继续对话 fork / 编辑 / 移除）。
- **会话**：原生会话列表 + 原生终端（`NativeTerminalView` Canvas 自绘 VT 解析：CSI 光标/清屏/擦除、SGR 16/256/truecolor、CJK 宽字符、`?7l` 关闭自动换行；pi 会话单指拖动/惯性发 F9/F10 让 pi 滚视口，普通 cmd 本地 scrollback 惯性滚动；点击终端弹系统输入法直接输入；底部辅助按键 Esc/Tab/^C/方向/滚上/滚下/回车/删除；多端尺寸同步：其它端在用时暂停并提示「用手机接管」，切后台自动释放）。
- **设置**：服务器/令牌/重新登录、并发上限、自动执行开关、扫描间隔、手机访问状态、关于。

## 构建

```bash
npm run build:apk:native         # → mobile/android-native/build/WorkstationNative.apk + release/WorkstationNative.apk
```

需要工具链（默认 `~/android-build`）：
- `jdk/`（JDK 17）
- `sdk/build-tools/34.0.0/`、`sdk/platforms/android-34/android.jar`
- `libs/okhttp-3.14.9.jar`、`libs/okio-1.17.2.jar`（Maven Central 下载，Apache 2.0）
