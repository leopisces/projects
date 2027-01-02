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

## 界面（全原生 + 像素风，不用 WebView）

2027-01-04 用户：「界面弄个原生的免得不够丝滑」+「界面弄个像素风看看」→ 界面从 WebView 换成**纯 Android 视图**（`MainActivity` 里搭 ScrollView + LinearLayout + 自定义 `PriceLadderView`），滚动/点击都是原生手感。

- **像素风限色**（`Ui.java` 令牌）：深墨底 `#12161F`、像素面板 `#1B2130`、2dp 硬边框 `#2B3446`、米白字 `#E8E6DF`、次字 `#98A1B6`、**铜钱金** `#F2C14E`（动作行/盯盘胶囊/主按钮）、红 `#E2554A`（涨 / 买入）、绿 `#4BB07A`（跌 / 卖出 / 止损）
- **硬边方块**：所有面板/按钮用自绘 `Ui.PixelFrame`——四角各削一格（2dp 切角）+ 2dp 描边 + 右下 3dp **硬阴影**（不模糊）；按下时向右下压 2dp、阴影收掉（方块感按压反馈）
- **字体**：等宽（`Typeface.MONOSPACE`）+ `tnum` 等宽数字；大号现价 30sp，标题 21sp
- **像素底纹**：页面背景 `Ui.pixelGrid()`（深墨底 + 8dp 一格淡格子线）；**像素点阵数字** `PixelDigitsView`（3×5 点阵画 0-9 . - + %，现价 / 涨跌幅用）
- **签名细节 = 像素价位标尺**（`PriceLadderView`）：止损（绿柱）· 现价（三层方块堆的像素三角 + 价格）· 目标 1 / 目标 2（红柱）画在同一根轴上，买入区是一段蓝色错位像素带
- **卡片**：方向标签（买入红 / 止损·减半止盈·清仓绿）→ 名称 + 代码 → 大号现价 + 涨跌 → 金色动作行（「买入 100 股（约 579.01 元）」）→ 价位标尺 → 四列数值（止损/目标1/目标2/最多亏 或 成本/止损/目标1/预计盈亏）→ 依据 + 时间
- **图标**（2027-01-04 定版；用户「就之前的图标挺好看」→「图标你怎么没有换回去」要求换回这一版）：深墨蓝渐变底（`ic_launcher_background`，左上柔光）+ 三根淡白 K 线柱 + **金色上升折线 + 箭头**（`ic_launcher_foreground`）；通知栏小图标 `ic_stat`（白色折线+箭头）、页内 `ic_glyph` 同款；自适应图标 + Android 13+ 单色图层
- **状态**：列表 / 空状态（没有到点的买卖点）/ 错误 + 重试按钮 / 盯盘中·已停止胶囊（盯盘中方块点呼吸闪烁、金色描边）/ 设置面板（服务器地址、间隔、保存设置、发一条测试通知、通知权限提示）/ 休市 tape / 页脚戳`
- 深色主题：状态栏/导航栏都是深墨底（`edge-to-edge` 由 `onApplyWindowInsetsListener` 处理状态栏/挖孔/导航栏内边距）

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
│   ├── MainActivity.java        # 原生像素风界面（搭视图 + 交互 + 拉数据渲染）
│   ├── Ui.java                  # 像素风令牌（调色板）+ PixelFrame（削角硬边 + 硬阴影 + 按压反馈）+ 文本工具
│   ├── PriceLadderView.java     # 像素价位标尺（自绘 Canvas）
│   ├── AlertItem.java           # /api/alerts 一条提醒的模型
│   ├── AlertsService.java       # 前台常驻服务：每 N 秒拉 /api/alerts，新提醒发通知（按天去重）
│   ├── Api.java                 # HttpURLConnection GET /api/alerts（8 秒超时）
│   ├── Notifier.java            # 通知渠道（watch 低优先级常驻 / alerts 高优先级响铃）+ 点开回 App + 权限检查
│   ├── Prefs.java               # SharedPreferences：服务器地址、间隔、是否盯盘中、已通知 id
│   └── BootReceiver.java        # 开机后如果上次开着 → 自动拉起常驻服务
└── res/                         # 应用名「赚点钱」、上升箭头图标（渐变底/前景/单色）、通知小图标 ic_stat、页内 ic_glyph、深色主题
```

## 限制 / 注意

- **没有推送服务器**：靠手机自己定时拉 `/api/alerts`，所以手机要能访问到 `服务器地址`（公网 frp 或同一局域网）。
  手机省电策略可能把后台服务回收（国产 ROM 尤其）：如果发现不提醒了，到系统设置里给「赚点钱」关掉电池优化 / 允许后台运行。
- **不能自动下单**：只是提醒，A 股实盘要在券商 App 里自己下；本 App 不接券商、不构成投资建议。
- 提醒只在**交易时段**有意义（休市时用收盘价判断）；开着盯盘也会在收盘后给出「收盘价是否到点」的判断。
