# 工作台（Workstation 手机端 Android APK）

原生 WebView 壳（不引 Gradle / 第三方库），加载电脑上实时提供的 Workstation Web UI：
提交需求、确认验收、看会话终端、上传附件（相册 / 拍照 / 文件）都能用。

## 使用流程

1. 电脑端 Workstation 侧栏底部点「手机访问」→ 开启远程访问（默认只监听 `127.0.0.1:7790`，给 frp 转发；也可允许局域网）、设置访问密码。
2. 安装 `WorkstationMobile.apk` → 首次打开**只输访问密码**（默认服务器地址 `http://workstation.yaowoo.top` 已填好，不用填）→ 点「连接 Workstation」。
3. 服务端 `POST /api/login` 校验密码（scrypt 加盐哈希）→ 返回访问令牌 → APK 保存并加载 Web UI；之后打开不用再输密码（令牌 / cookie 失效时在 WebView 登录页输密码即可）。
4. 服务器地址 / 配对链接 / 令牌在「高级设置」里可以改；连接后点右上角「服务器」可重新配对。

## 目录

- `AndroidManifest.xml`：包名 `com.leopisces.workstation.mobile`，minSdk 24 / targetSdk 34，仅 `INTERNET` 权限，`usesCleartextTraffic=true`（支持 HTTP 局域网 / frp）
- `src/.../MainActivity.java`：配对页（密码优先，默认服务器 `http://workstation.yaowoo.top`）+ WebView（文件选择上传、JS 弹窗、错误重试页、`WorkstationAndroid` JS 桥、外链交给系统浏览器）
- `src/.../Pairing.java`：纯 Java 地址 / 配对链接解析与拼装
- `selftest/.../PairingSelfTest.java`：构建时用 JDK 直接跑的自测
- `res/`：主题（深色）、应用名、图标

## 构建

```bash
npm run build:apk            # 产物：mobile/android/build/WorkstationMobile.apk + release/WorkstationMobile.apk
# 可选：复制一份到指定目录（验收证据等）
node scripts/build-apk.mjs --evidence-dir <dir>
```

工具链（仓库外，默认 `~/android-build`；也可用 `WORKSTATION_ANDROID_TOOLCHAIN` 或 `JAVA_HOME` / `ANDROID_BUILD_TOOLS` / `ANDROID_PLATFORM_JAR` 覆盖）：

```text
~/android-build/
├── jdk/                                   # JDK 17（javac / java / jar / keytool）
└── sdk/
    ├── build-tools/34.0.0/                # aapt2 / zipalign / lib/d8.jar / lib/apksigner.jar
    └── platforms/android-34/android.jar
```

签名密钥自动生成在 `~/.workstation-mobile/keystore.jks`（不进 git；保留它才能覆盖安装升级）。
