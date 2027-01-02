# 赚点钱 · 买卖点提醒（手机端 APK）

把「赚点钱」买卖点提醒装到手机上：**价格到了买卖点，手机弹通知**，通知内容是一句能照着做的话
（买/卖方向 · 多少股 · 大概多少钱 · 止损 · 目标 · 最多亏多少 · 依据）。

- 包名 `top.yaowoo.stock`，应用名「**赚点钱**」（2027-01-04 用户定名，之前想过「股神」；图标是三条横线的文档，不用红绿 K 线）
- Android 8.0+（minSdk 26 / targetSdk 36），纯 Java + 原生 WebView 壳，**零第三方依赖**（只用 Android 框架）
- APK 体积约 30 KB

## 装到手机

1. 手机浏览器打开 **`http://stock.yaowoo.top/apk/stock-watch.apk`**（本机 `:5190` 也在同一个服务上提供这个地址）
   或把电脑上的 `stock/apk/stock-watch.apk` 传到手机（微信文件传输 / USB 都行）。
2. 点开安装（首次会提示「允许安装未知来源应用」，同意即可）。
3. 打开 App → 右上角胶囊点一下变成「盯盘中」（第一次会问通知权限，选允许）。
4. 设置里可以改服务器地址（默认 `http://stock.yaowoo.top`；在家连同一个 Wi-Fi 也可以填 `http://192.168.x.x:5190`）和轮询间隔（默认 60 秒）。
5. 之后锁屏 / 切到别的 App 也会提醒（前台常驻服务在跑，状态栏有一条常驻的「赚点钱 · 盯盘中」）。
   不想盯了就在 App 里点一下胶囊停止。重启手机后如果上次开着，会自动接着盯。

> 提醒是「同一天同一个信号只响一次」：比如某股今天进了买入区，只通知一次，不会每 60 秒响一遍。

## 提醒口径（和网页版模拟账户同一套，不另写一套）

| 类型 | 触发 | 通知里给你的信息 |
|---|---|---|
| 买入 | `buy_now` 回踩到位（现价在买入区）· `wait_pullback` 回踩到买入区上沿 · `breakout_watch` 站上突破触发价 | 现价 / 触发价、买 1 手 100 股（含费用约多少钱）、止损价与**最多亏多少元**、目标 1（扣费净赚多少）、目标 2、依据（时机 + 评分 + 行业） |
| 卖出 · 止损 | 现价 ≤ 止损价 | 清仓多少股、预计到账多少、预计盈亏 |
| 卖出 · 目标 1 | 现价 ≥ 目标 1，且**扣掉往返手续费后净赚 ≥ 本金 1%** | 减半卖出（不足 200 股全卖）、预计盈亏 |
| 卖出 · 目标 2 | 现价 ≥ 目标 2 | 清仓、预计盈亏 |

- 口径全部来自 `src/lib/alerts.js` + 服务器 `GET /api/alerts`：策略用**你在库里（PostgreSQL）的那份策略**、持仓/资金来自模拟账户账本；
- 费用门槛照样生效：目标 1 扣掉往返费用净赚不到本金 1% 的（比如 5.74 买、5.78 卖，毛赚 4 元、手续费 10.31 元那种）**不会提醒你去买**；
- **买不起 1 手的不提醒**：1 手（100 股 + 费用）超过你账本里的总资金时不下提醒（比如本金 2000 元时，94 元的美的 1 手要 9417 元 → 不提醒）。想多收到提醒，把模拟账户总资金调大一点（或追加资金）。
- 数据来源：`/api/alerts`（选股候选带技术面 + 持仓实时行情），快照旧时用实时行情刷新价格再判断。

## 界面

四个状态都做了：有提醒的卡片列表 / 没有到点提醒（空状态） / 连不上服务器（错误 + 重试）/ 盯盘中 vs 已停止。
每张卡片中间有一条**价位标尺**：把「止损（绿）· 现价（黑三角）· 目标 1 / 目标 2（红）」画在同一根轴上，买入区是一段浅蓝色带——一眼看出现在在哪儿、离止损和目标各多远。
界面与网页版共用设计令牌（冷白纸 `#f3f4f1`、白卡、墨色 `#131a22`、墨蓝 `#1d4e89`、红涨 `#c2352c`、绿跌 `#0b7a55`），等宽数字、`prefers-reduced-motion` 兜底。

界面文件在 `assets/ui/`（`index.html` / `app.css` / `app.js`；`preview.js` 只在电脑浏览器预览时加载，真机不加载）。
电脑上预览界面：在 `assets/ui/` 起个静态服务，浏览器打开 `index.html`（`?demo=empty|error|watching|settings` 看各状态）。

## 重新构建

在 `stock` 目录执行：

```powershell
node android\build-apk.mjs                 # → stock\apk\stock-watch.apk（同时打印 aapt2 / apksigner 校验结果）
node android\build-apk.mjs --version 1.0.1 --code 2 --evidence evidence\apk.txt
```

构建依赖（仓库外，本机已有）：
- JDK 17+（`JAVA_HOME` 或 `~/tools/jdk-*`）
- Android SDK（`ANDROID_HOME` 或 `~/tools/android-sdk`；需要 platform 36 + build-tools）
- Gradle 8.13+（`GRADLE_BIN` 或 `~/.gradle/wrapper/dists` 里缓存的那个）
- Android Gradle Plugin 8.13.0（首次要能访问 maven.google.com，之后走 `~/.gradle` 缓存）

签名密钥不入库：首次构建会自动在 `~/.stock-apk/keystore.jks` 生成（口令 `stockwatch`；可用
`STOCK_APK_KEYSTORE` / `STOCK_APK_KEYSTORE_PASS` 覆盖）。**同一个密钥才能覆盖安装**，别删这个文件。

构建产物 `stock/apk/` 和 `android/build/`、`android/.gradle/` 都在 `.gitignore` 里（源码入库，产物不入库）。

## 代码地图

```
stock/android/
├── build-apk.mjs                # 构建脚本（node android/build-apk.mjs）
├── build.gradle / settings.gradle / gradle.properties
├── AndroidManifest.xml          # 权限、MainActivity、AlertsService（前台服务）、BootReceiver
├── src/top/yaowoo/stock/
│   ├── MainActivity.java        # WebView 壳（载入 assets/ui）+ 通知权限申请
│   ├── WebBridge.java           # JS 桥：getConfig / saveConfig / startWatch / stopWatch / refresh / testNotify
│   ├── AlertsService.java       # 前台常驻服务：每 N 秒拉 /api/alerts，新提醒发通知（按天去重）
│   ├── Api.java                 # HttpURLConnection GET /api/alerts（8 秒超时）
│   ├── Notifier.java            # 通知渠道（watch 低优先级常驻 / alerts 高优先级响铃）+ 点开回 App
│   ├── Prefs.java               # SharedPreferences：服务器地址、间隔、是否盯盘中、已通知 id
│   └── BootReceiver.java        # 开机后如果上次开着 → 自动拉起常驻服务
├── assets/ui/                   # 界面（HTML/CSS/JS，设计令牌同网页版；preview.js 仅电脑预览用）
└── res/                         # 应用名「赚点钱」、主题（冷白纸）、图标（三横线文档）
```

## 限制 / 注意

- **没有推送服务器**：靠手机自己定时拉 `/api/alerts`，所以手机要能访问到 `服务器地址`（公网 frp 或同一局域网）。
  手机省电策略可能把后台服务回收（国产 ROM 尤其）：如果发现不提醒了，到系统设置里给「赚点钱」关掉电池优化 / 允许后台运行。
- **不能自动下单**：只是提醒，A 股实盘要在券商 App 里自己下；本 App 不接券商、不构成投资建议。
- 提醒只在**交易时段**有意义（休市时用收盘价判断）；开着盯盘也会在收盘后给出「收盘价是否到点」的判断。
