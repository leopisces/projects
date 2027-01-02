# stock · 工作台

**Updated:** 2026-12-31
**版本:** 0.1.0

## OVERVIEW
个人 A 股研究工具，做的是**「选股打分 → 记下决策 → 用真实走势复盘 → 按归因校准策略」的完整闭环**：
- **选股**：按公开学术文献里的长期因子（质量/成长/估值/分红/趋势）给全市场 A 股打分排队，硬门槛可调，4 个模板；
- **个股**：实时行情 + 日 K 线图 + 技术指标（MA/MACD/RSI/KDJ/BOLL/ATR）+ 信号与买卖参考位 + 基本面 + 最新公告；
- **预测台账**：把每一次「系统决策」（记录价、评分、理由标签、目标/止损参考、观察期、策略版本）记下来，到期用真实日 K 自动结算；
- **复盘校准**：胜率 / 平均收益 / 盈亏比 / 平均最大回撤 / 等权跟投曲线 / 因子标签归因 / 按策略版本对比 / 校准建议；改权重门槛 → 存为新版本 → 对比新旧版本表现。

定位是**研究 & 纪律工具**，不是预测机器、不自动交易、不构成投资建议。方法论、文献、公式、局限全部在 `docs/策略方法论.md`。

技术栈：Vue 3 + Vite 6（前端纯静态）+ 挂在 Vite dev/preview 上的 Node 中间件 `server/`（读东方财富公开接口并缓存）。
账本（策略 / 预测台账 / 自选 / 模拟账户）存 **本机 PostgreSQL**（`127.0.0.1:5434`，单独的库 `stock`，表 `stock_state` / `stock_state_history`，2026-01-02 起）；
**账本只存 PostgreSQL、浏览器不留副本**（用户 2027-01-02：「把需要存储的都给搞下，数据不要放在前端或者本地存储」）——
前端不用 localStorage / sessionStorage / IndexedDB；旧版本存过的 `localStorage['stock.v1']` 只在首次接上线时读一次搬进库并立刻删掉。
**手机端 APK（2027-01-04 用户：「做个手机端 apk 到了买卖点给我发通知」+「可以用来指导我实际操作」+「界面要好看美观大方高级、简约而不简单」）**：`android/` 里是**全原生像素风界面**（纯 Android 视图，不用 WebView —— 2027-01-04 用户「界面弄个原生的免得不够丝滑」+「界面弄个像素风」；图标换成像素铜钱「图标换好看点」）+ 前台常驻服务轮询 `/api/alerts` + 高优先级通知；构建 `node android/build-apk.mjs` → `apk/stock-watch.apk`，手机下载 `http://stock.yaowoo.top/apk/stock-watch.apk`。

## STRUCTURE
```text
stock/
├── docs/交易体系.md          # ★ 体系 v1.0：选股漏斗 → 买入三档 → 资金与风险 → 卖出纪律 → 三本账 → 失败案例库 → 教材/文献对照
├── docs/策略方法论.md        # 因子口径 / 打分曲线 / 门槛 / 技术面规则 / 复盘口径 / 局限 / 参考文献（DOI 已核对）
├── server/
│   ├── eastmoney.mjs         # 东财公开接口：财报主要指标、分红送配、估值表（兜底）、批量行情快照、日 K、单只行情、指数、公告
│   │                         #   带超时 / 换镜像 host（push2 / 82.push2 / push2delay）+ 重试
│   ├── api.mjs               # createStockApi()：vite 中间件 + 内存缓存 + 磁盘缓存（.cache/，gitignored）
│   │                         #   /api/market /api/screen /api/quotes /api/stock /api/kline /api/search
│   │                         #   GET|PUT|POST /api/state（账本读写，服务端 normalizeState 归一后入库）
│   ├── pg.mjs                # 账本持久化：本机 PostgreSQL（库 stock，13 张按实体分的表）
│   │                         #   createPgStateStore()、SCHEMA_SQL、pgConfig()、loadEnvFile()；连接参数读 stock/.env（gitignored，模板 .env.example）
│   └── index.mjs             # 生产入口（npm start）：单进程托管 dist/ + /api/*；未知 /api/* → 404 JSON，其余回落 index.html
├── android/                  # 手机端 APK（原生壳 + 内置界面 + 常驻盯盘服务 + 通知）：
│                             #   build-apk.mjs（构建脚本）、MainActivity（原生像素风界面）/Ui（令牌+像素面板/按钮）/PriceLadderView（像素价位标尺）/AlertItem（模型）
│                             #   AlertsService（前台常驻盯盘）/Api/Notifier/Prefs/BootReceiver.java、res/（应用名「赚点钱」+ 图标 = **深墨蓝渐变底 + 金色上升折线/箭头**（用户 2027-01-04 定版：「就之前的图标挺好看」「换回去」）+ 通知小图标 ic_stat + 页内 ic_glyph）
│                             #   README.md（装到手机 / 提醒口径 / 界面 / 重新构建 / 限制）
├── deploy/                   # 部署文件 + 记录（本项目统一放这里）：
│                             #   deploy.ps1（一键部署：pull → install → build → 重启 → 健康检查 → 追加 DEPLOYMENTS.md）
│                             #   serve.ps1（生产启动 + 日志转录）、install-autostart.ps1（注册登录计划任务 STOCK）
│                             #   DEPLOYMENTS.md（每次部署一行记录）、README.md（前置/验证/回滚）
├── logs/                     # 服务启动日志 serve.log（*.log gitignored）
├── .cache/                   # 服务端磁盘缓存（fundamentals/dividends/universe/valuations/indices，gitignored，可随时删）
├── src/lib/                  # 纯函数（浏览器 + node:test 共用，无 DOM / 无网络）
│   ├── screen.js             # ★ REFERENCES / FACTORS / 打分 / 硬门槛 / 模板 / 参数序列化 / mergeRows / screenRows
│   ├── indicators.js         # sma/ema/macd/rsi/kdj/boll/atr + analyzeTechnicals（信号、参考位、biasScore）
│   ├── review.js             # evaluatePrediction / summarizeReviews / suggestAdjustments / buildEquityCurve
│   ├── persist.js            # 账本归一（预测、策略版本历史、自选、模拟账户）+ snapshotState + emptyState + takeLegacyState（旧 localStorage 一次性迁移后删除）+ 导出/导入
│   ├── filters.js            # 选股页「条件筛选」（前端即时筛，不改策略）：QUICK_FILTERS（毛利率/现金流÷EPS/营收增速/净利增速/60日涨幅/成交额/1手成本/市值上限/距目标空间/盈亏比/上涨概率/RSI上限）+ QUICK_TOGGLES（过费用门槛/只看上升趋势）+ QUICK_SELECTS（购买价值 值得买入·观察·不值得 / 未来 20 日走势 偏多·中性·偏空）+ 行业；passQuickFilters / filterRows / industriesOf / rowInsight
│   ├── chart.js              # K 线 SVG 几何（蜡烛、均线路径、成交量、网格、坐标）
│   ├── market.js             # 市场宽度（涨跌家数 / 大涨大跌 / 成交额 / 中位涨幅）+ isMarketOpen / afterTradingOpen / marketSession（市况状态：盘前/集合竞价/上午交易中/午间休市/下午交易中/收盘集合竞价/已收盘/周末休市，未接节假日日历；顶部指数条 + 模拟账户标出）
│   ├── format.js             # 数字/金额/百分比/时间格式化、round、toNum（null → 缺失）、pnlTone（红涨绿跌）
│   └── codes.js              # 股票代码归一（sh/sz）、secid、市场推断（北交所不入范围）
├── src/store.js              # 响应式状态：策略、预测、复盘（拉 kline 回填）、自选、详情、toast + 账本同步（initPersistence 拉 /api/state；persist → 500ms 防抖 PUT /api/state，失败 5s 重试；syncState）
├── src/App.vue               # 壳：masthead（搜索）+ MarketStrip + 吸顶目录 .toc + 六个栏目同页（01 选股 → 06 自选）+ 详情 overlay + toast + 免责声明
├── src/components/
│   ├── ScreenView.vue        # 选股：模板、命中数、权重、文献依据面板、列表
│   ├── StockRow.vue          # 列表行（选股 / 自选共用）：排名、价格、评分条、ROE/PE/股息/市值、标签、记入预测
│   ├── StockDetail.vue       # 个股页 overlay：行情条、K 线、指标、信号、参考位、基本面、因子得分、公告、文献
│   ├── KlineChart.vue / CurveChart.vue
│   ├── SystemView.vue        # 体系页：当前参数 / 五步规则 / 体系体检（三本账+失败样本）/ 纪律清单 / 教材文献对照
│   ├── PaperView.vue         # 模拟账户（同花顺口径）：总资产/可用资金/持仓/挂单/资金流水/资产曲线/生成模拟组合（100 万）
│   ├── PredictionView.vue    # 预测台账：状态（跟踪中/到期盈亏）、展开详情、复盘笔记、删除
│   ├── ReviewView.vue        # 复盘校准：KPI、等权曲线、校准建议、因子归因、按版本、模拟账户验证、历史回测、失败案例与教训、备份
│   ├── BacktestPanel.vue     # 历史回测面板（回测今日候选前 10 只：胜率/盈亏比/按时机/最近交易/对上证指数）
│   ├── FailuresPanel.vue     # 失败案例与教训面板
│   ├── StrategyPanel.vue     # 策略面板：模板、权重滑杆、门槛输入、保存为新版本、版本历史（含各版表现）
│   ├── MarketStrip.vue       # 指数 + 市场宽度 tape
│   ├── WatchView.vue         # 自选
│   └── CloakView.vue         # 工作台视图（老板键 Alt+Q 的伪装看板；文案不许出现行情字样，tests/cloak.test.mjs 守着）
├── src/styles.css            # 单文件样式：:root 令牌（--up 红/--down 绿/--accent 墨蓝）、等宽数字 tabular-nums
├── tests/                    # node:test 289 条；除 pg-state 的 2 条真实 PG 落库用例（连不上本机 PG 自动 skip）外全离线（上游用注入的 fetchImpl；磁盘缓存用临时目录）
└── vite.config.js            # base './'；stockApi 插件把 createStockApi() 挂到 dev + preview
```

## 交易体系（用户要的「一套自己的选股和买卖体系」）

`docs/交易体系.md` 是唯一事实源，代码对应：
1. **选股漏斗**：硬门槛 → 5 因子打分（质量30/成长20/估值20/分红15/趋势15）→ 前 10 只（`screen.js`）
2. **买入三档**：`buy_now` 市价 / `wait_pullback`+`left_watch` 限价挂买入区上沿 / `breakout_watch` 突破挂压力位 / `avoid` 不做（`plan.js` + `sim.js`）
3. **资金与风险**：总资金默认 **100 万**（可手输 1,000～1 亿）；**资金自适应分配**——按推荐优先级逐只 1 手铺底（买得起才买、不固定只数），余钱按评分加权加仓、单只 ≤ **20%**、尽量留 **5%** 现金（小资金让出缓冲）、100 股整数倍、每笔必带止损（≈ 单笔最大亏损 1.6% 总资金、上限 2%）
4. **卖出纪律**：现价≤止损→清仓；≥目标1→减半；≥目标2→清仓；满 20 交易日→到期重评；跌破 MA60→离场（MA20 破位为人工提示）
5. **三本账**：预测台账（决策→真实走势结算）、模拟账户（100 万自动委托+自动止损止盈+资金流水+按时机/版本归因）、历史回测（过去一年逐日回放同一套规则 + 对比上证指数）
6. **失败案例库**：三本账亏损样本 → 按买入时机/退出原因/风险标签归因 → 规则化教训（样本 ≥ 3 才下结论）
7. **未来走势判断 → 购买价值 → 偏差 → 系统自进化**（2026-12-31 用户定调：必须有对未来走势的判断才能决定是否値得买；实际与预测的偏差就是调策略的依据；不管用什么方法大胆尝试，系统要能自我更新进化）：
   - `forecast.js` `forecastTrend`：20 日走势判断（方向偏多/中性/偏空 + 预期收益 + 约 68% 预期区间 + 上涨概率 + 判断依据）
   - `judgeBuyValue`：期望值（胜率×上涨空间 − 败率×止损距离）+ 盈亏比 → 値得买入 / 观察 / 不値得
   - 台账：`prediction.forecast` / `prediction.buyValue`；`review.js` `forecastDeviation` → `summarizeReviews().forecast`（avgErr 实际−预测 / directionHitRate / rangeCoverRate / bias）
   - `evolve.js` `evolveStrategy`：反馈 → `calibration`（biasPct ±15 补 50% 偏差、rangeScale 0.6~2.5）+ 权重 ±2 + 门槛一格 + 模拟账户反馈；样本门槛、每次最多 4 项、自动每天最多 1 次，自动升版写原因可回退（`state.autoEvolve`）

## 核心链路
```text
选股：/api/screen
  财报(12 页 datacenter，磁盘缓存 12h) → 代码表（沪深，北交所剔除）
  → 批量行情快照 ulist.np（每批 400 只，约 15 次请求；磁盘缓存 15 分钟）
     └ push2 被限流时自动降级：datacenter 估值表 RPT_VALUEANALYSIS_DET（12 页，含收盘价/PE_LAR/PB/市值/涨跌幅；缺 60日涨幅与上市日期）
  → 分红送配(年报期，磁盘缓存 12h) → mergeRows（算股息率 = 每10股派息/10/现价）
  → passesThresholds（ST/亏损/PE/PB/ROE/股息/市值/上市年限/停牌；缺上市日期不剔除，只打 no_listdate 标签）
  → scoreRow（5 因子分段打分 × 权重归一）→ 按 total 排序 → 前 N
  → 降级时响应带 degraded: true，界面顶部出一条黄色说明

手机提醒：GET /api/alerts（手机 APK 每 N 秒轮询；页面「今日操作指引」同一份）
  选股候选（账本里的策略 + 技术面 + 快照旧时实时价刷新）+ 账本持仓（PG：paperTrades/paperOrders/paperSim）
  → collectAlerts（alerts.js）：买入 = plan.stance 到位 + 费用门槛过；卖出 = checkAutoSell（止损 / 目标1 过门槛 / 目标2）
  → items[]：{ id（含日期，手机按它按天去重）, type, kind, title, body（能照着做的一句话）, action, price, triggerPrice, qty, estCost, stopLoss, riskAmount, targets, pnl… }

个股：/api/stock?symbol=
  quote(stock/get) + kline(250 根，前复权) → analyzeTechnicals → 信号/参考位/biasScore
  + row（合并行：ROE/毛利/增速/现金流/EPS/BPS/股息率）+ 公告(anp)

预测 → 复盘：
  「记入预测」→ recordFromRow/recordFromDetail（顺手拉一次个股页补目标价/止损/信号）
  → localStorage predictions（带 strategyVersion）
  → loadReviews：按 symbol 拉 /api/kline?limit=250（客户端 60s 缓存）
  → evaluatePrediction（只用记录日之后的 K 线）→ summarizeReviews → 归因/按版本 → suggestAdjustments

校准：StrategyPanel 改权重/门槛 + 写原因 → newStrategyVersion（version+1，push 进 strategyHistory）
  → 选股重新拉 /api/screen（查询串带全部参数）→ 之后的预测带新版本号 → 复盘「按版本表现」对比
```

## HARD RULES
- **策略口径只在 `src/lib/screen.js`**（server 与浏览器共用同一份）：不在组件里算分数、不在 server 里另写一套门槛。改因子/门槛/权重逻辑改它，并同步 `docs/策略方法论.md`。
- **因子必须有文献依据**：`FACTORS[].refs` 里的 id 必须在 `REFERENCES` 里存在且每条有 DOI / URL / ISBN；`tests/screen.test.mjs` 守着。新增文献先用 Crossref / DOI 核实出处，不许编造。
- **因子标签的 key 必须稳定**（如 `roe15`、`heat50`，放 `buildTags`）：复盘归因按 key 聚合，label 只带数值用于展示。
- **预测记录不可篡改**：`entryPrice` / `date` 记下后不改（只允许改 `reviewNote` 与 `horizonDays`）；不允许「等结果出来再补记」。
- **无未来函数**：`evaluatePrediction` 只能用 `date > 预测记录日` 的 K 线；等权曲线只取区间内的点。
- **账本只存 PostgreSQL（库 `stock`，13 张按实体分的表），浏览器不保存任何账本副本（2027-01-02 用户：「把需要存储的都给搞下，数据不要放在前端或者本地存储」）**：
  - 表：`stock_ledger_meta`（rev + updated_at）、`stock_ledger_history`（每次保存把上一版整本账留档，保留 50 版可回滚）、`stock_strategy`（策略版本历史）、`stock_strategy_current`（当前策略，和版本历史分开存才无损）、`stock_predictions`、`stock_watchlist`、`stock_paper_sim`（模拟账户设置）、`stock_paper_trades`、`stock_paper_orders`、`stock_paper_snapshots`、`stock_paper_capital_log`、`stock_auto_evolve`、`stock_evolve_runs`。旧的 `stock_state` / `stock_state_history`（整本账一坨 jsonb）已退役（**别再改回去**：用户明确问过「就只有 2 张表吗」，要的是按实体分表、关键字段是真列能直接 SELECT）。日期/时间统一 `text`（YYYY-MM-DD）与 `bigint`（ms epoch）存，数值 `double precision`（pg 回来就是 JS number，往返 `deepEqual` 由 `tests/pg-state.test.mjs` 守着）。
  - **所有实体表都带 `state_id`（默认 `'default'`）并进主键**（`stock_strategy / stock_predictions / stock_watchlist / stock_paper_trades / stock_paper_orders / stock_paper_snapshots / stock_paper_capital_log / stock_evolve_runs`；`stock_ledger_meta / stock_strategy_current / stock_paper_sim / stock_auto_evolve` 以 `id = state_id` 为键）→ 读写全按 `state_id` 过滤，测试用 `selftest-…` 隔离**碰不到真账**。**踩过的坑（2027-01-03）：旧版测试清理整表 `DELETE FROM stock_predictions` 把用户已迁进库的真账（`state_id='default'`）清空了 → 已按 `state_id` 重建表 + 恢复数据，并加了「测试隔离」用例守着（`tests/pg-state.test.mjs`）。以后不许在测试/脚本里整表 DELETE。**
  - `server/pg.mjs`：`SCHEMA_SQL`（13 张表幂等建）、`createPgStateStore({ config, stateId, pool, historyKeep })` → `load/save/init/close`；`save(doc)` 在一个事务里把整本账**拆进各表**（每张表 DELETE + INSERT，列表带 `ord` 保序；上一版先拼出来写进 `stock_ledger_history`）；`load()` 把各表**拼回整本账**，形状 = 前端 `normalizeState` 的输出（`tests/pg-state.test.mjs` 有整本账往返 deepEqual）。
  - API 形状不变：`GET /api/state` → `{available, state, rev, updatedAt}`；`PUT /api/state`（`{state}`，服务端必须过 `normalizeState`、上限 2MB、没有可识别账本字段 → 400）。
  - 前端：`state` 初始 = `emptyState()`（默认策略空账本），`App.vue` onMounted `await initPersistence()` 从 `/api/state` 拉；`persist()` = 只做 500ms 防抖 `PUT /api/state`（内容没变不写库；失败 5s 自动重试 + 页脚报错）；**不写 localStorage / sessionStorage / IndexedDB**。PG 连不上 → 页面明确报错「账本读写不可用」，账本留在内存里不落本地。
  - 旧数据迁移：`takeLegacyState()`（`persist.js`）读一次 `localStorage['stock.v1']` → 库还空时 PUT 进 PG → **读完立刻 `removeItem`**（浏览器里不留账本）；库里已有账本时也直接删掉旧键。PG 连不上时不删旧键（不丢用户数据，等 PG 好了再迁）。
  - 连接参数在 `stock/.env`（gitignored，模板 `.env.example`；`STOCK_PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE` 或 `STOCK_PG_URL`），**口令不进仓库**。不加账号体系（单用户，`id = 'default'`）；测试里注入假 `stateStore` 或隔离的 `stateId`（`selftest-…`，跑完 DELETE），不许往 `id='default'` 写真账；测试库 E2E 用 `STOCK_PGDATABASE=stock_test`，别拿真库试。
- **外部请求只在 `server/eastmoney.mjs`**：一律走 `fetchJson` / `fetchPush2` / `fetchPush2His` / `fetchDatacenter`（带超时、换镜像 host、重试）；组件里只调本地 `/api/*`（走 `src/store.js` 的 `fetchJson`）。
- **push2 有 IP 级限流（实测）**：短时间内几十次 `push2.eastmoney.com` 请求会被拒连（持续几分钟到几十分钟），`push2his`（日 K）不受影响。所以：① 全市场快照走批量 `ulist`（15 次）而不是 `clist` 翻 56 页；② universe / fundamentals / dividends / valuations / indices 都落磁盘缓存（`.cache/`，重启不重拉）；③ push2 挂了要能**降级**（`/api/screen` 退回估值表 + `degraded: true`；`/api/market` 的 `indices` 变空但宽度照常；`/api/stock` 的 `quote` 可为 null 但 K 线/基本面/公告照常）。**不许让单个上游失败把整页打成 502**。
- **数字与空值**：金额/百分比/涨跌色走 `src/lib/format.js`；上游 `'-'` 一律 `numOrNull` → null；`Number(null) === 0` 的坑用 `toNum` 挡住。
- **红涨绿跌**（A 股习惯）：`--up` 红 `#c2352c`、`--down` 绿 `#0b7a55`，只用 `pnlTone()` 出 class；颜色/圆角/字号都走 `:root` 令牌；对比度 ≥ 4.5、无玻璃拟态、有 reduced-motion（`tests/theme.test.mjs` 守）。
- **体系数字只有一份口径**：`src/lib/system.js` 的 `SYSTEM`（总资金/单只上限/现金/观察期/挂单期/单笔风险上限）必须与 `SIM_DEFAULTS`、`BACKTEST_DEFAULTS` 一致（`tests/system.test.mjs` 守着）；改资金/风险规则改 `sim.js` 的 `SIM_DEFAULTS` 并同步 `system.js` 与 `docs/交易体系.md`。
- **买卖点只有一份实现**：`plan.js` 的 `buildTradePlan`（后端 `/api/screen`、`/api/quotes` 注释用；前端个股页兜底用；回测 `backtest.js` 用同一份）。别在组件或 server 里重写一套「什么时候买」。
- **模拟账户真实交易规则（2026-12-31 用户要求「挂单撤单用真实股票操作规则」）：闭市不能下单（`market.js orderBlockReason(session)`；`generateSimPortfolio` / `autoPaperTick` / `addPaperTrade({now})` 在 `!marketSession(now).canOrder`（盘前 / 午休 / 15:00 后 / 周末）时拒绝，toast/返回「已闭市，无法下单（可申报时段：交易日 9:15–11:30、13:00–15:00）」；测试调 `addPaperTrade` 要传 `now` 交易时段时间戳）、买入挂单冻结资金、委托当日有效、仅撮合时段成交、可撤时段、超涨跌停拒单、数据时间标注**：`market.js` 的 `marketSession()` 带 `canOrder / canCancel / canFill` + `cancelBlockReason()` + `priceLimitOf()`；`store.js`：`cancelPaperOrder(id,{now})` 只在可撤时段（9:15–9:20、9:30–11:30、13:00–14:57）允许、已成交/已撤/失效不可撤、否则 toast 拒绝；`expireDayOrders(now)` 当日委托有效（归属交易日 15:00 未成交 → `status:'expired'`，`orderTradingDay(createdAt)` 收盘后/周末下的单算下一交易日）；`applyPaperFills({now, ignoreSession})` 只在 `canFill`（9:30–11:30、13:00–14:57、14:57–15:00）撮合；`generateSimPortfolio` 委托价超出涨跌停（`priceLimitOf`：主板 10% / 创业板·科创板 20% / 北交 30% / ST 5%）→ `cancelled` + 「交易所拒单」；`normalizePaperOrder` 允许 `expired`；`clearPaperLedger()` = 清空资金流水（trades/orders/snapshots/paperCapitalLog 全清，总资金等设置保留；`clearPaperAccount` 也清 paperCapitalLog）→ 流水回到「期初资金注入 = 总资金」；**数据更新时间**：`/api/quotes` 带 `dataTime`（陈旧已刷新 → now，否则 snapshotAt），`store.paperState.dataTime` → 模拟账户显示「行情数据时间」；选股页 fineprint「数据时间 snapshotAt（最近抓取 updatedAt；已刷新标注）」；MarketStrip「数据时间 snapshotAt · 抓取 updatedAt」；StockDetail 行情条显示「行情时间 date time」。测试里调 `applyPaperFills / generateSimPortfolio` 要传 `now`（交易时段时间戳），否则按真实时钟判时段。
- **模拟账户口径**：`planSimOrders`（`sim.js`）**资金自适应**：总资金 `capitalTotal`（默认 1,000,000）→ ① **按可支配额度择优**：按推荐优先级**扫完整个候选池**（不只前 `maxPositions` 只，买不起 1 手的票再好也不占名额，直接 skipped、reason 写「1 手约 X 元 > 可用资金 Y 元，买不起」）→ 逐只 1 手铺底（`lotCost = 100×价 + 买入费`），买得起的里取推荐优先级最高的，最多 `maxPositions` 只（`maxPositions` 上限 100：`persist.normalizePaperSim` 夹 1~100，UI 手输 1~100，`screenLimitFor()` 把 `/api/screen` 的 limit 从 60 按最多只数放大到最多 200；选股页有「只看买得起的」筛选，可支配额度 = 模拟账户可用资金）；5% 缓冲（`cashReservePct`）挡着少买了 1 手时让出缓冲（`smallCapital: true`）再铺一次底（仅当能多买 ≥1 手），连 1 手都买不起就返回「最便宜的一手要多少钱」（**不买**，不硬凑）；② 余钱按评分权重加仓、单只 ≤ `maxWeightPct`=20%、100 股整数倍；③ **资金冻结（真实规则，2026-12-31 用户：「你只有 1000 块应该只能挂一个单吧」）**：`summarizeSim` 新增 `frozen` = 所有 pending 挂单 `budget` 合计，`cash = 总资金 − 已买入 + 已回款 − frozen`（可用），`totalAssets = cash + frozen + 持仓市值`；`applyPaperFills` 用 `freeCash = cash + frozen` 逐笔成交，成交后若剩余挂单冻结 > 没花掉的钱（如突破单跳空高开成本 > 冻结的触发价）→ 从后往前自动撤单；`generateSimPortfolio` 清旧挂单时先释放冻结（`cashAvailable = cash + 旧 pending 预算`）；不再生成共享资金的「备选挂单」（`planSimOrders` 删 ③），旧 localStorage 里的 `backup:true && pending` 在 `normalizeState` 迁移为 cancelled；`normalizePaperOrder` 保留 `backup` 字段读旧数据；成交 `market` 立即 / `limit` 现价 ≤ 挂单价 / `stop` 现价 ≥ 触发价；自动卖出 `checkAutoSell`：≤止损清仓、≥目标2 清仓、≥目标1 减半（`target1Done` 防重复）。资金流水 = 期初注入 + 每笔成交变动 + 逐笔余额（`buildCashLedger`）。**可用资金约束（不许透支）**：`cash = capitalTotal − spent + received`（`summarizeSim`）；所有买入都用 `canAffordBuy({ cash, price, qty })`（`sim.js`，成交额 + 买入费）校验：`addPaperTrade` 手动买入不够就返回 `{ ok:false, errors:['可用资金不足…'] }`；`applyPaperFills` 挂单触发时按顺序扣减，钱不够的那笔 → `status: 'cancelled'` + `reason: '资金不足没成交，已自动撤单…'`；`generateSimPortfolio` 只能用当前可用资金（`cashAvailable`，< 1 元直接拒绝返回 `null`）；`setPaperSim` 不允许把 `capitalTotal` 调到低于已投入 `spent − received`。**自动买卖（默认开，一键都不用点）**：`App.vue` 全局 5 秒（收盘后 30 秒）tick → `pollPaperLive()`（实时行情 + `applyPaperFills()` 挂单触发 + `applyAutoSells()` 止损/目标卖出）+ `autoPaperTick()`；`autoPaperTick`（`store.js`）：交易日 9:15 后（`isTradingDay`/`afterTradingOpen`）自动 `generateSimPortfolio({ auto: true, excludeSymbols })` 按今日选股找买卖点买入；`paperSim` 记 `autoTrade`(默认 true) / `autoDate` / `autoRounds`(每天最多 3 轮) / `autoCash`(上次自动买入后的可用资金 baseline，卖出回款或追加资金后 `cash > baseline + 1` 才触发下一轮，并排除当天刚卖掉的股票)；当天已有委托（手动生成）记 1 轮不重复买；关开关只手动。**追加资金（入金）**：`addPaperCapital(amount, {note, now, skipAuto})` → `paperSim.capitalTotal += amount`（`paperCapitalLog` 记 `{id,date,amount,note,at}`，持久化/导出导入合并去重）；自动买卖开着时给当天放行一轮。**资金流水** `buildCashLedger({capitalTotal, trades, deposits})`：期初 = 总资金 − Σ追加资金，追加资金与成交按时间先后逐笔滚动，最后一行余额必须 = 可用资金（全由真实记录算出，不伪造）。**已持仓不重复买**：`generateSimPortfolio` 自动排除 `paperBook` 里 `shares > 0` 的股票（追加资金 / 卖出回款后的新一轮只买「还没持有」的候选，钱不够就留着并在 note 说明「已持有的 N 只不重复买」）；`maxPositions` 按**总持仓只数**算（`slots = maxPositions − 已持有只数`，≤0 返回「已达到最多只数上限」）。**仓位管理（蛋不能放一个篮子，`SIM_DEFAULTS`）**：`maxPerIndustry`=2（同行业最多 2 只）、`maxIndustryWeightPct`=40（同行业合计 ≤ 40% 总资金）、`riskPerTradePct`=2（单笔最大亏损 = 股数 × 止损距离 ≤ 2% 总资金，Van Tharp）；单只 20% / 行业 40% / 单笔 2% / 5% 现金缓冲都按 **`accountTotal`（账户总资金）** 算，不是按本轮可用资金；`heldIndustries {行业:只数}` / `heldIndustryWeight {行业:金额}` 由 `generateSimPortfolio` 从 `paperBook` + `orders` 传进来；同行业已满 → 候选直接 skipped（reason 写「同行业篮子已满」）；新买入优先没持有的行业；余钱加仓按 **评分 × 波动率倒数**（止损距离作波动代理，风险平价 Maillard 2010 / 波动率缩放 Moreira & Muir 2017）加权。**逐支基本面分析** `analyzeFundamentals(row)`（`screen.js`）：ROE、毛利率、现金流/EPS、营收/净利、PE、PB、股息、市值、上市年限、成交额(≥1 亿 MIN_AMOUNT_YI)、换手率(0.3~15%)、60 日涨幅(≤60%) 逐项对照标准 → verdict good/warn/na + 评级 A~D + 亮点/风险；选股行显示「基本面 A~D」徽标、个股详情有逐项表。（文献：demiguel2009、choueifaty2008、maillard2010、moreira2017、tharp2008 在 `REFERENCES`）
- **费用门槛（2027-01-03 用户反馈「5.74 入 5.78 出 100 股才赚 4 元，手续费都 10 块了，这策略是不是有问题」后加）**：A 股往返成本两头收钱 —— 佣金万 2.5（**最低 5 元/笔**，小资金最痛）+ 印花税 0.05%（卖）+ 过户费 0.001%（双向）。5.74×100 股来回就要 10.31 元（占本金 1.8%），目标 1 只涨 0.7%（5.78）时毛赚 4 元 → 净亏 6.31 元。所以定了口径：**一笔交易「到目标 1 卖」扣掉往返费用后，净收益必须 ≥ 本金的 `MIN_NET_PROFIT_PCT`%（默认 1%，`paper.js`）**。落地：① `paper.js` 的 `roundTripFee / breakevenPrice / tradeEconomics`（返回 gross/fee/net/netPct/feePct/minNet/ok/**minTargetPrice**）；② `sim.js` 的 `planSimOrders` 入场前先算 `tradeEconomics`（1 手铺底、目标 1 = `targetForFee()`，没目标位按 +8% 估），不达标直接 `skipped`，reason 写清「目标1 5.78 只涨 0.7%（100 股毛收益 4 元）− 往返费用 10.31 元 = 净 -6.31 元，不到门槛 1%（要净赚 5.74 元 → 目标价 ≥ 5.91）→ 不做」；③ `checkAutoSell` 到目标 1/目标 2 也要过同一道门槛（`profitOk`，按 `filledPrice` 成本算），不够就不卖、等站上含费用的止盈价，**止损照旧（风控优先，不看费用）**；④ 页面：模拟账户副标题写明「费用门槛」，`今日未参与的候选` 里能看到每只没做的原因。**不许为了「有交易」把这道门槛去掉**；`tests/fees.test.mjs` 守着（含用户那笔 5.74→5.78 的复现）。
- **手机端提醒（买卖点通知）口径只在 `src/lib/alerts.js` + `GET /api/alerts`**（2027-01-04 用户：「做个手机端 apk 到了买卖点给我发通知」「可以用来指导我实际操作」）：
  - 提醒必须写成**能照着做的一句话**（买/卖方向 · 多少股 · 大概多少钱 · 止损 · 最多亏多少 · 目标 1/2 · 依据 / 卖出：卖多少股 · 到账多少 · 预计盈亏），不许只写「某股到买点了」；
  - 口径与模拟账户同源：买入用 `plan.stance`（`buy_now` 现价在买入区 / `wait_pullback`·`left_watch` 现价 ≤ 买入区上沿 / `breakout_watch` 现价 ≥ 突破触发价 / `avoid` 不提醒）+ **费用门槛**（`tradeEconomics`，目标 1 扣往返费用净赚 < 本金 `MIN_NET_PROFIT_PCT`% 的不提醒去买）+ **买不起 1 手的不提醒**（1 手含费成本 > 账本本金 → `affordable:false`，`collectAlerts` 过滤掉；没本金信息时不判定）；卖出直接用 `checkAutoSell`；**不许在 APK 或 alerts.js 里另写一套买卖规则**；
  - `/api/alerts` 用**账本里的策略**（PG，`doc.strategy`）而不是默认策略；持仓/资金来自账本（`buildPaperBook` / `paperSim.capitalTotal`）；持仓价用 `L.liveQuotes`（拿不到用快照价）；PG 连不上也要照常回（只是没有持仓部分）；
  - 每条 item 的 `id` 含日期（`buy:<symbol>:<date>:<stance>` / `sell:<symbol>:<date>:<kind>`）→ 手机端 `Prefs` 记已通知 id，**同一天同一信号只响一次**；
  - APK：`android/`（Java，零第三方依赖，minSdk 26 / targetSdk 36，包名 `top.yaowoo.stock`，应用名「**赚点钱**」(2027-01-04 用户定名，先提过「股神」，最后用「赚点钱」；别再改回「工作台」)）；**界面是全原生像素风视图**（`MainActivity` + `Ui` 调色板/像素面板 + `PriceLadderView` 像素价位标尺 + `AlertItem`；**不用 WebView、没有 assets/ui**）；常驻提醒靠 `AlertsService`（前台服务，`foregroundServiceType="dataSync"`）；构建 `node android/build-apk.mjs` → `apk/stock-watch.apk`（gitignored）；服务端 `GET /apk/stock-watch.apk` 直发 APK（不是 `/api/*`，要在「非 /api 交给下一个中间件」之前处理）；
  - **APK 界面走设计令牌**（和网页版同一套：冷白纸 `#f3f4f1` / 白卡 / 墨 `#131a22` / 墨蓝 `#1d4e89` / 红涨 `#c2352c` / 绿跌 `#0b7a55`），签名细节 = 卡片里的**价位标尺**（止损 · 现价 · 目标 1/2 同一根轴 + 买入区浅蓝带）；不用 emoji / 渐变 / 玻璃拟态，`prefers-reduced-motion` 兜底；四态齐全（列表 / 空 / 错误+重试 / 盯盘中·已停止）；
  - 测试守着：`tests/alerts.test.mjs`（纯函数 + `/api/alerts` + `/apk/stock-watch.apk` 路由）。
- **综合推荐（A 股 + ETF 合并；2027-01-04 用户：「我不仅仅买股票，ETF 也要给我推荐，综合推荐进来」）**：`GET /api/recommend` = A 股（`screenRows` + `annotateTech` + `sortByRecommendation`，策略来自查询串/账本）+ ETF 池（`loadEtfRanked()`：东财 ETF 板块按成交额前 40 → 技术面 → 推荐优先级，`score:null`）→ `plan.js` 的 `mergeRecommendations(stocks, etfs, {limit})` **先按时机桶、同一桶里 A 股（评分降序）与 ETF（成交额降序）交替排**（两类都能进前排）；每行带 `kind: 'A股' | 'ETF' / recommendRank / recommendBucket / stancePriority`，响应带 `counts { stock, etf, merged } / etfDegraded / etfError`；**ETF 池挂了只回 A 股 + etfError，不整页报错**。选股页三个 tab：**综合推荐（默认）/ A 股（因子选股）/ ETF（技术面买卖点）**；`store.js` 的 `recommendState` + `loadRecommend()`（`App.vue` onMounted、`saveStrategy`、切换 tab 都会拉）；综合推荐里每行按自身 `kind` 选 `StockRow` 的 mode（ETF 行不显示因子评分/基本面）。`/api/alerts` 也把 ETF 候选（`loadEtfRanked(20)`）并进提醒 → **手机 APK 的「今日操作指引」/ 通知里 ETF 也会出现**（`item.asset: 'ETF'`、`why` 带 `· ETF`，`counts.etf`、`universe: {stock, etf}`）；费用门槛/买不起 1 手不提醒对 ETF 同样生效（ETF 手续费沿用同一费率含印花税，偏保守——真实 ETF 卖出免印花税）。模拟账户自动买卖仍只用 A 股（`/api/screen`）。测试：`tests/recommend.test.mjs`。
- **选股页视觉（2027-01-04 用户：「把页面设计下…前卫大胆」→「去掉页面的 AI 味道」→「图形化大于文字描述」→「各种 UI 特效都安排上」→「页面切换转场动画要安排上」）**：选股页（`ScreenView.vue` + `StockRow.vue`，scoped 在 `.screen-page` 下）走**证券小票 / 铜版印刷**方向 —— cream 纸 `#f7f2e6` + 墨 `#14110d` 粗边 + 硬阴影（3px 3px 0 ink）+ 涨红 `#d8352a` / 跌绿 `#0b7a53` / 金章 `#f0b429`，颜色令牌只定义在 `.screen-page` 作用域（不动 `:root`，`tests/theme.test.mjs` 继续守全局对比度）；**图形化优先于文字**：每行 = 排名金章 + 大号现价 + 时机 4 格能量条（回踩 4 格红 / 等回踩 3 格金 / 等突破 2 / 观望 0）+ 上涨概率条（forecast.upProb）+ 止损‑现价‑目标区间条（绿/黑点/红）+ 购买价值徽章（值得/观察/不看 + 期望值）+ 基本面字母章 + 一行紧凑数字（ROE/PE/息/市值/止/目），长文字说明（走势/购买价值长句、理由标签、描述段落）**收进 `InfoTip.vue` 的小 `i` 气泡里**（点一下展开）；筛选**全部是页面上的 chips**（`QUICK_CHIPS` + `toggleChip`/`chipActive`，点一下生效再点取消，同组单选；行业用下拉）—— 不再有折叠面板/数字输入框/fineprint 长文案。**特效**：tab 下划线滑入（`.tab::after` scaleX）、页面切换转场（`.page-enter/leave-*` opacity+translate+scale，`<Transition name="page" mode="out-in">`）、卡片/统计牌入场 stagger 动画 + hover 抬起（只动 transform / box-shadow）、按钮按压缩放、加载骨架 shimmer（`.skel-*`）、`CountUp.vue` 数字滚动（rAF，reduced-motion 直接到位）、详情 overlay 入场动画 —— 全部有 `prefers-reduced-motion: reduce` 兜底；`slop_scan.py` 对 ScreenView/StockRow/InfoTip **FAIL 0 / WARN 0**。
- **选股页「条件筛选」口径只在 `src/lib/filters.js`**（2027-01-04 用户：「选股那里多加下有意义的条件筛选」）：**前端即时筛**（只筛当前列表，不改策略 / 不保存策略版本 / 不刷服务器），**默认全关**（0 / '' / false，0 = 不限），关掉恢复原样；条件必须「有意义」并写清理由（质量：毛利率 ≥、现金流 ÷ EPS ≥；成长：营收 / 净利增速 ≥；纪律：60 日涨幅 ≤；流动性：成交额 ≥ 亿；小资金：1 手（100 股 + 买入费 = `lotCost`）≤ 元、市值 ≤ 亿；判断类：**购买价值**（`judgeBuyValue` 的 worth/watch/avoid，用户 2027-01-04「哪个值得 观察这个可以作为筛选条件」）、**未来 20 日走势**（`forecastTrend` 的 up/flat/down）、距目标空间 ≥ %（`buyValue.upsidePct`）、盈亏比 ≥ 倍（`buyValue.rewardRisk`）、上涨概率 ≥ %（`forecast.upProb`）、RSI ≤；`过费用门槛`：1 手到目标 1 扣往返手续费净赚 ≥ 本金 `MIN_NET_PROFIT_PCT`%（复用 `tradeEconomics` + `target1Of`，和模拟账户/手机提醒同一道门槛）；`只看上升趋势`；行业下拉）；**走势/购买价值必须复用 `forecast.js`（`forecastTrend` / `judgeBuyValue`，把 `state.strategy.calibration` 传进去）—— 和列表里显示的「走势 / 购买价值」同一套口径**，不许在 filters.js 里另算一套；**缺数据的会被筛掉**且原因写实际值（毛利率对银行等金融本来就缺→会被筛掉，文案要提醒）；改「永久门槛」仍走 `THRESHOLDS` + 策略版本（在复盘校准 → 策略校准），别把即时筛选和策略门槛混成一套。测试：`tests/filters.test.mjs`。
- **回测不许有未来函数**：信号日 i 只用 `bars[0..i]`，成交一律在 i 之后（buy_now 次日开盘；限价/突破在 `pendingDays` 内按盘中 high/low 判触发）；同日既破止损又到目标 → 保守按止损；回测结果要明确写「历史表现不代表未来」。
- **失败案例库**（`lessons.js`）：`collectFailures` 汇总三本账亏损样本 → `summarizeFailures` 归因 → `deriveLessons` 出教训；样本 < 3 只提示、不下结论；教训是规则化文案，不自动改参数。
- **文献/教材依据要可查**：论文必须 DOI（Crossref 核对过）、教材 `publisher` + 作者书名、规则给官网 URL；`tests/screen.test.mjs` 守着「≥36 条、论文≥20、教材≥14、教材必须有出版社、每个因子引用可解析」。
- **标的范围 = 多类型，不只 A 股**（2026-12-31 用户追加：「除了沪深 A 股票别的类型也要支持」「ETF 我也考虑买点」）：
  - symbol 统一格式：`sh/sz + 6 位`（A 股 / 沪深基金 ETF/LOF）、`sge<Code>`（上金所现货，黄金9999 = `sgeAU9999`，secid `118.AU9999`）、`em<MktNum>.<Code>`（指数 `em1.000001`、港股 `em116.00700`、美股 `em105.AAPL`、北交所 `em0.920185`）。工具函数一律用 `codes.js` 的 `codeOf/marketOf/secidOf/kindOfSymbol`，**不要手写 `symbol.slice(2)`**。
  - 只有 A 股有财报与 5 因子评分（`/api/screen`）；ETF 走 `/api/etf`（东财 clist `fs=b:MK0021` 按成交额取前 40 → `annotateTech` → `sortByRecommendation`，`score: null`）；其余类型（现货/指数/港美股/北交所）在 `/api/quotes`、`/api/stock`、`/api/kline` 用**单只行情兜底**（`L.quote(sym)` → `quoteNonStockRow`）+ 技术面/买卖点，`score: null`、`nonStock: true`、`kind`。
  - 公告只对 A 股拉（`/api/stock` 里 `mergedRow ? 取公告 : []`），否则指数 000001 会拉到平安银行公告。
  - `strategyFromQuery` 没带 `w` 参数时不许覆盖权重（`''.split(',')` → `Number('')=0` 的坑，已修 + 有测试）。所有 `/api/*` 都能不带策略查询串调用。
- **快照陈旧不能静默（2026-12-31 修「美的收盘 94.12 但列表显 94.39」）**：`cached()` 上游失败退回旧内存/磁盘缓存时记 `cacheMeta` 的 `stale`；`loadMerged()` 帯 `snapshotAt / snapshotStale`；`snapshotIsStale()`（stale 或快照 >15 分钟）；`/api/screen`、`/api/quotes` 陈旧时用 `L.liveQuotes`（腾讯→新浪批量）把**展示用** 现价/涨跌幅 刷成最新（`priceRefreshed: true`），响应带 `stale / snapshotAt / priceRefreshed`，`/api/market` 带 `stale`；选股页 / 指数条出黄色提示「行情快照是 14:23 的旧数据…现价已用实时行情刷新；评分/股息率/排名仍基于旧快照」。评分 / 排名 / 市场宽度不动（仍基于快照）。
- **数据源兜底链（东财被限流时不许整页报错）**：`api.mjs` 的 `createFallbackLoaders()` 包了 `quote / kline / etfList` —— 东财失败且是 `sh/sz` 6 位 → **新浪行情**（`sina.mjs`：`hq.sinajs.cn` GBK 文本、`quotes.sina.cn` 日 K，只支持 sh/sz 6 位）；`etfList` 失败 → **内置 ETF 观察池**（`fallback.mjs` 的 `ETF_SEED` 28 只）+ 新浪行情补价格（`/api/etf` 此时返回 `degraded: true`，前端出黄色提示）。上金所现货 / 指数 / 港股 / 美股 新浪不覆盖，限流期间仍报错（允许）。
- **「工作台」这个名字与低调外观是需求**（用户 2026-12-31：「不要叫炒股工作台 就叫工作台」「方便上班摸鱼」）：`<title>` 就是「工作台」、图标是普通文档三横线、副标题只写「研究 · 台账 · 复盘」；**别再改回带「炒股/选股」的标题或红绿 K 线图标**。老板键 `Alt+Q` 切 `CloakView`（伪装看板），伪装页里**禁止出现任何选股/行情/涨跌/股息/买入/卖出/复盘/预测字样**（`tests/cloak.test.mjs` 检查）。
- **技术面只做纪律工具**：不参与选股打分；文案不能写成「必涨 / 必跌」保证。**未来走势判断允许也必须写**（用户 2026-12-31 定调）—— 但必须是概率化口径：方向（偏多/中性/偏空）+ 预期区间 + 上涨概率 + 依据，且存进台账用「实际 − 预测」的偏差复盘校准（`forecast.js` / `review.js` / `evolve.js`）。
- `node_modules/`、`dist/` 不入库；`docs/策略方法论.md` 必须入库；**部署文件与部署记录统一放 `stock/deploy/`**（`deploy.ps1` / `serve.ps1` / `install-autostart.ps1` / `DEPLOYMENTS.md` / `README.md`），`tests/deploy.test.mjs` 守着这些文件与关键参数（5190 端口、入口 `server/index.mjs`、计划任务拉起 `deploy\serve.ps1`、部署记录带 commit）。

## COMMANDS
```powershell
cd stock
npm install
npm run dev       # :5191  开发（Vite dev + /api/* 中间件；首次拉全市场约 2–4 秒，之后走内存/磁盘缓存；:5190 留给本机常驻生产服务，别撞端口）
npm test          # node --test tests/*.test.mjs（340 条；除 pg-state 的真实 PG 落库用例——连不上本机 PG 自动 skip——外全离线，不访问网络）
npm run build     # → dist/（gitignored）
npm run preview   # :5190  预览产物（同样挂 /api/*）
npm start         # :5190  生产：单进程托管 dist/ + /api/*（server/index.mjs，PORT 可改）
node android/build-apk.mjs   # 构建手机端 APK → apk/stock-watch.apk（手机下载 http://stock.yaowoo.top/apk/stock-watch.apk）
```

本地部署（本机 `D:\Deployed\stock` → `:5190`；frp 子域名 `stock` → `http://stock.yaowoo.top`）：
账本持久化：`stock/.env`（gitignored，模板 `.env.example`）指向本机 PG `127.0.0.1:5434` 的 `stock` 库（角色 `fortoo-ee`，建库：`CREATE DATABASE stock OWNER "fortoo-ee" ENCODING 'UTF8' TEMPLATE template0;`，表由 `server/pg.mjs` 的 `SCHEMA_SQL` 自动幂等建）；查数据：`psql -h 127.0.0.1 -p 5434 -U fortoo-ee -d stock -c "select id, rev, updated_at, doc->'watchlist' from stock_state"`。
`D:\Deployed\stock` 是指向 `D:\Codes\projects\stock` 的目录联接（junction，项目源码仍在本 git 仓库），计划任务 `STOCK` / frp 都走这个部署路径（见仓库根 `AGENTS.md` 的硬约束）。
```powershell
cd D:\Deployed\stock
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1                # 一键部署（pull → install → build → 重启 → 健康检查 → 写 deploy\DEPLOYMENTS.md）
powershell -ExecutionPolicy Bypass -File deploy\install-autostart.ps1    # 注册/重注册登录计划任务 STOCK（搬家后必跑）
Stop-ScheduledTask -TaskName STOCK; Start-ScheduledTask -TaskName STOCK  # 或直接前台：powershell -File deploy\serve.ps1
# frp 侧（D:\Software\frp_0.52.1_windows_amd64\frpc.toml）：
# [[proxies]] name="stock" type="http" localIP="127.0.0.1" localPort=5190 subdomain="stock"
# 改完热重载： .\frpc.exe reload -c frpc.toml
```
日志：`logs/serve.log`（启动）；frp 日志：`frpc.log`（搜 `[stock] start proxy success`）；验证：`curl http://stock.yaowoo.top/` 与 `/api/market`。
调试真实数据：`node` 里 `import { createStockApi } from './server/api.mjs'` 后用假 `req/res` 调用，或直接 `curl http://127.0.0.1:5190/api/market`。
**注意**：改了 `server/*.mjs` 后 vite 不一定自动重启（config 依赖），要手动重启 dev 服务才生效。

## KEY POINTS
| 位置 | 要点 |
|---|---|
| `server/eastmoney.mjs` | 数据源：`RPT_LICO_FN_CPD`（业绩报表：ROE/毛利率/营收净利同比/每股经营现金流/EPS/BPS/净利润/营收/行业，最新报告期 12 页×500）、`RPT_SHAREBONUS_DET`（分红，年报期 `annualReportYear`：5 月起用上一年）、`RPT_VALUEANALYSIS_DET`（估值表，兜底：`marketDateCandidates` 从今天往回试 7 个工作日找最新交易日；**用 `PE_LAR` 当 PE（与行情接口 PE(TTM) 对齐），不要用它的 `PE_TTM` 列（实测偏低）**）、`ulist.np/get`（批量行情，每批 400 secid）、`push2his kline`（日 K 前复权）、`stock/get`（单只：PE/PB/ROE/毛利率/净利率/负债率/营收同比/净利同比/上市日期）、`anotice`（公告）。`fetchSnapshots` 按 secid 分批（别回到 clist 翻 56 页）；push2 三个镜像域名轮换 + 重试（`fetchWithHosts` 记住上次成功的 host）；datacenter 失败重试 3 次 |
| `server/api.mjs` | `cached(key, ttl, load, {disk, diskTtlMs})`：内存 TTL → 磁盘 TTL（`.cache/<name>.json`，`{at,data}`）→ 上游（in-flight 去重 pending）→ 失败退回内存旧值 → 再退回磁盘旧值（不限年龄）；TTL：universe/valuations 10min（磁盘 15min）、fundamentals+dividends 2h（磁盘 12h）、merged 5min、quote 15s、kline 60s、announcements 10min、indices 30s；`loadMerged` 顺序：财报 → 代码表 → 批量快照（失败 → 估值表 + `degraded:true`）→ mergeRows；`createStockApi({ loaders, now, ttl, cacheDir, diskCache, stateStore })`（测试传 `diskCache:false`；`stateStore` 不传=懒加载 PG、`null`=禁用、对象=注入）；未知 `/api/*` → `next()`；非 GET → 405（**只有 `/api/state` 额外允许 PUT/POST**）；上游错 → 502 `{ok:false,error}`；`GET /api/state` 连不上 PG 也返 200 `{ok:true, available:false, error}`（前端降级本地） |
| `server/pg.mjs` | `SCHEMA_SQL`（`stock_state` + `stock_state_history` 幂等建表）、`createPgStateStore({ config, stateId, pool, historyKeep })` → `init/load/save/close`，`save` 事务内 `SELECT … FOR UPDATE` → 旧版进 history → `rev+1` upsert；`pgConfig()` 读 `STOCK_PG_*` / `PG*` 环境变量（默认 127.0.0.1:5434 / fortoo-ee / stock），`loadEnvFile()` 读 `stock/.env`（不覆盖已有环境变量） |
| `src/lib/alerts.js` | `buyAlertFor(row,{capital,now})`（到位 + 费用门槛 → 提醒对象）、`sellAlerts({holdings,quotes,orders,now})`（包 `checkAutoSell`，补卖多少股/到账/盈亏）、`collectAlerts({rows,holdings,quotes,orders,capital,now})`（卖出在前、买入按评分降序、同 id 去重）、`target1Of` |
| `server/api.mjs` `/api/alerts` + `/apk` | `/api/alerts`：账本策略 → screenRows+annotateTech+sortByRecommendation →（陈旧则实时刷价）→ `collectAlerts`；返回 `{ ok, at, marketOpen, session, canOrder, counts, holdings, capital, items }`；`GET /apk/stock-watch.apk` 直发 `apk/stock-watch.apk`（404 给 JSON，不回落 index.html） |
| `src/store.js` 账本同步 | `syncState`（available/rev/updatedAt/at/saving/error）、`initPersistence()`（启动拉 `/api/state`；库空且有旧 `localStorage['stock.v1']` → 迁进库并删本地键）、`persist()` = 500ms 防抖 `PUT /api/state`（`stateBody()` 内容没变不写库；失败 5s 重试）；**不写任何浏览器本地存储**；node 单测里 `typeof window === 'undefined'` 不发请求 |
| `server/api.mjs` 参数 | `/api/screen`、`/api/stock`、`/api/quotes` 都读策略查询串：`w=quality,growth,value,dividend,trend` + `minRoe,maxPe,maxPb,minDivYield,minMarketCap,minListYears`（`strategyToQuery` / `strategyFromQuery` 往返一致） |
| `src/lib/screen.js` | `piecewise` 分段线性；`scoreRow` 返回 `{total, parts, strengths:[{key,label}], risks:[...]}`；`passesThresholds` 返回 `{ok, reasons[]}`（**上市日期为 null 时不剔除**，只在 `buildTags` 里打 `no_listdate`）；`mergeRows`（股息率 = 每 10 股派息 ÷ 10 ÷ 现价 × 100）；缺失分项给 40 并加风险标签；毛利率缺失（金融）给 60 中性 |
| `src/lib/indicators.js` | `analyzeTechnicals(bars)`：需 ≥30 根；MA60 不足 60 根为 null；金叉/死叉用 `lastCross(fast, slow, lookback)`（MA 5 根、MACD 3 根、KDJ 2 根）；`biasScore` 规则加权（±30 趋势、±15 DIF/DEA…）；**下降趋势不给买入区**；止损 = 第二支撑下 3% |
| `src/lib/review.js` | `evaluatePrediction`：`after = bars.filter(date > pred.date)`；空则用最后一根、days=0；`status = days ≥ horizonDays ? closed : open`；`verdict` closed 时按 retPct 正负；`series` 给等权曲线用；`summarizeReviews` 按 key 聚合标签、按版本分组；`suggestAdjustments` 规则阈值（样本 <5 只提示积累；风险标签 ≥3 且胜率 <45%；优势标签 ≥3 且胜率 ≥60% 且均收益 >0；整体胜率 <45%；回撤 <-15%；盈亏比 <1） |
| `src/lib/persist.js` | `normalizePrediction`（symbol 归一、entryPrice>0、horizonDays 1–250、tags 兼容字符串）、`normalizeState`（策略 v1 默认 + history 必含当前版本，预测按 id 去重，自选归一去重）、`newStrategyVersion`（version+1 + note + at）、`applyPreset`、`importState`（宽松解析、坏文件抛中文错、合并去重） |
| `src/store.js` | 模块级 reactive：`state`（strategy / strategyHistory / predictions / watchlist）、`screenState`、`detailState`、`reviews`、`watchState`、`toast`、`ui`；`klineCache` 60s；`loadReviews` 并发 4 拉 kline；`recordFromRow` 会额外拉 `/api/stock` 补目标/止损/信号（失败就用基础信息）；`hasPredictionToday` 防重复记录 |
| `src/components/StockRow.vue` | 选股 / 自选共用一行；`predicted` 控制「今日已记录」；`@select` 开详情、`@predict` 记预测 |
| `src/components/StrategyPanel.vue` | 本地 `form` 与 `state.strategy` 同步（`watch` deep）；选模板只填表单不保存；保存必须写原因（`note`）→ `saveStrategy` → 选股/自选自动重拉；版本历史带各版复盘表现（`reviews.stats.byVersion`） |
| `src/components/StockDetail.vue` | overlay 全屏；数据来自 `detailState`（`/api/stock`）；K 线用 `KlineChart`（`buildChart` 720×250 viewBox）；基本面 12 格；因子得分条；公告外链；文献折叠块 |
| 视觉 | 报纸头版编辑式：纸 `#f8f6f1` + 墨 `#12161c` + 一处墨蓝 `#1d4e89` + 红涨 `#c2352c` / 绿跌 `#0b7a55`；衬线大标题 `--font-serif` + 等宽数字 `--font-num`（`tabular-nums`）；**不再用 tab 切换**——六个栏目（01 选股 / 02 体系 / 03 模拟账户 / 04 预测台账 / 05 复盘校准 / 06 自选）排在同一页，顶部吸顶目录 `.toc` 锚点跳转 + 滚动跟随高亮（`App.vue` 的 `sections` + `onScrollSpy`）；每个栏目 `src/components/SectionHead.vue`（栏目号 + 栏目名 + 衬线大标题 + 导语），内容用细线分块 `.blk` / KPI 数字带 `.kpi-strip` / 折叠块 `.ed-details`，长说明收进 `i` 气泡；栏目签名细节：选股=时机光谱、预测台账=状态光谱 `.pl-*`、体系=五步编号阶梯 `.sys-steps`；`tests/editorial.test.mjs` 守着；圆角只用 `--r-*`；`<=860px` 目录换行、列表行改单列 |

## ANTI-PATTERNS
- 在组件里自己算分数/门槛（必须走 `screen.js` 的 `scoreRow` / `passesThresholds`），或 server 另写一套筛选。
- 给因子加「想要更准」的魔法权重却不写文献依据、不写进 `docs/策略方法论.md`。
- 用 `Number(raw)` 直接吞上游字段（`'-'` → NaN、`null` → 0 都会污染统计），要用 `numOrNull` / `toNum`。
- 复盘时用记录日**当天**或**之前**的 K 线算收益（未来函数），或允许改 `entryPrice` / `date`。
- 把技术指标说成「预测」、把 `biasScore` 塞进选股总分（会让选股变成追涨）。
- 回落成 clist 翻 56 页拉全市场（会被 push2 限流；用 `fetchSnapshots` 批量 ulist）。
- 上游失败时把缓存删掉让整页报错 —— `cached` 应该退回旧值；单个上游（指数 / 单只行情 / 快照）失败要降级，不要拖垮整页。
- 把 `RPT_VALUEANALYSIS_DET` 的 `PE_TTM` 列当 PE 用（口径与行情接口不一致，实测偏低；用 `PE_LAR`）。
- 测试里不传 `diskCache: false`（会读写真实 `.cache/`）；测试不许访问真实网络，上游一律注入 `fetchImpl` / `loaders`（降级路径要把 `valuations` 也 stub 掉）。
- 在浏览器直连 `*.eastmoney.com`（跨域 + 无缓存，必须走本地 `/api/*`）。
- 把账本写到浏览器本地存储（`localStorage` / `sessionStorage` / IndexedDB）—— 账本只在 PG（旧的 `localStorage['stock.v1']` 只能在迁移时读一次并立即删掉）；往库里塞未经 `normalizeState` 的数据。
- 用 emoji 当图标（图标一律内联 SVG，stroke 1.7–1.9）、用玻璃拟态 / 渐变文字 / 紫蓝渐变「AI 味」视觉。
