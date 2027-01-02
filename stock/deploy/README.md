# stock 部署（本机常驻服务）

工作台在本机的部署方式：`D:\Deployed\stock`（指向 `D:\Codes\projects\stock` 的**目录联接 junction**）
→ 登录计划任务 `STOCK` → `deploy\serve.ps1` → `node server/index.mjs` 单进程托管 `dist/` + `/api/*`，监听 **:5190**；
frp 子域名 `stock` → `http://stock.yaowoo.top`。

> 源码只有一份：改代码在 `D:\Codes\projects\stock`（git 仓库），`D:\Deployed\stock` 只是部署入口，
> 不要在 `D:\Deployed\stock` 里另存一份代码（junction 就是同一个目录）。

## 这个文件夹里有什么

| 文件 | 作用 |
|---|---|
| `deploy.ps1` | **一键部署**：`git pull --ff-only` → `npm install` → `npm run build` → 停旧进程 → `Start-ScheduledTask STOCK` → 健康检查（页面 200 + `/api/state`）→ 往 `DEPLOYMENTS.md` 追加一行记录 |
| `serve.ps1` | 生产启动包装（计划任务/手动用）：定位项目根、日志转录到 `logs\serve.log`、缺 `dist\` 先 `npm run build`，再 `node server/index.mjs` |
| `install-autostart.ps1` | 注册/卸载登录计划任务 `STOCK`（`-Uninstall` 卸载）；**项目目录搬家后必须重跑**（任务里存绝对路径） |
| `DEPLOYMENTS.md` | 部署记录（时间 / commit / 分支 / 端口 / 构建 / 健康检查 / 操作人），`deploy.ps1` 自动追加 |
| `README.md` | 本文件：部署说明、前置条件、验证与回滚 |

## 前置条件

1. **Node**（本机 v24）与 `npm`；项目依赖在 `stock\node_modules`（`npm install`，新依赖 `pg` 已装）。
2. **本机 PostgreSQL**（`C:\pgsql`，`127.0.0.1:5434`，角色 `fortoo-ee`）里要有**单独的库 `stock`**：
   ```sql
   CREATE DATABASE stock OWNER "fortoo-ee" ENCODING 'UTF8' TEMPLATE template0;
   ```
   表（13 张按业务实体分的表：`stock_strategy` / `stock_strategy_current` / `stock_predictions` / `stock_watchlist` /
   `stock_paper_sim` / `stock_paper_trades` / `stock_paper_orders` / `stock_paper_snapshots` / `stock_paper_capital_log` /
   `stock_auto_evolve` / `stock_evolve_runs` / `stock_ledger_meta` / `stock_ledger_history`）由 `server/pg.mjs` 首次连库时自动幂等创建。
   连接参数写 `stock\.env`（已 gitignore，不入库；提交用 `.env.example` 模板）：
   ```
   STOCK_PGHOST=127.0.0.1
   STOCK_PGPORT=5434
   STOCK_PGUSER=fortoo-ee
   STOCK_PGPASSWORD=<口令>
   STOCK_PGDATABASE=stock
   ```
   没有 `.env` 或 PG 没起：服务照常起，`/api/state` 返回 `available:false`，页面会明确报错「PostgreSQL 未连接 · 账本读写不可用」（账本只在 PG，不落浏览器；写入 5 秒自动重试）。
3. **frp**（`D:\Software\frp_0.52.1_windows_amd64\frpc.toml`）里有 stock 子域名代理，改完 `frpc.exe reload -c frpc.toml`：
   ```toml
   [[proxies]]
   name = "stock"
   type = "http"
   localIP = "127.0.0.1"
   localPort = 5190
   subdomain = "stock"
   ```

## 日常部署（推荐）

```powershell
cd D:\Deployed\stock
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1
```

常用开关：`-SkipPull`（不拉代码，本地改完先上）、`-SkipInstall`（依赖没变）、`-SkipRecord`（不写部署记录）、`-Port 5199`（换端口）。

## 从零装一遍

```powershell
cmd /c mklink /J D:\Deployed\stock D:\Codes\projects\stock     # 1) 目录联接（已有就跳过）
cd D:\Deployed\stock
npm install                                                    # 2) 依赖
powershell -ExecutionPolicy Bypass -File deploy\install-autostart.ps1   # 3) 注册计划任务 STOCK（登录自启）
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1     # 4) 构建 + 启动 + 健康检查 + 写记录
```

卸载自启：`powershell -ExecutionPolicy Bypass -File deploy\install-autostart.ps1 -Uninstall`

## 手机端 APK

```powershell
cd D:\Deployed\stock
node androiduild-apk.mjs          # → apk\stock-watch.apk（打印 aapt2 / apksigner 校验结果）
```

- 下载地址（服务在跑就有）：`http://stock.yaowoo.top/apk/stock-watch.apk`（路由在 `server/api.mjs`，直接发 `stockpk\stock-watch.apk`；没构建时返回 404 JSON）。
- 构建依赖：JDK 17+、Android SDK（platform 36 + build-tools）、Gradle 8.13+、AGP 8.13.0；首次构建会在 `~/.stock-apk/keystore.jks` 生成签名密钥（**同一个密钥才能覆盖安装**）。
- 说明 / 提醒口径 / 界面：`stock/android/README.md`。

## 验证

```powershell
curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:5190/            # 期望 200
curl.exe -s http://127.0.0.1:5190/api/state                            # 期望 {"ok":true,"available":true,...}
curl.exe -s http://stock.yaowoo.top/api/market                         # 外网（frp）也要通
Get-ScheduledTask -TaskName STOCK | Get-ScheduledTaskInfo              # 计划任务状态
Get-Content D:\Deployed\stock\logs\serve.log -Tail 20                  # 启动日志
Get-NetTCPConnection -LocalPort 5190 -State Listen                     # 谁在监听 :5190
```

## 回滚

代码在 git 里，回滚 = 退到上一个 commit 再跑一次部署（会照常构建 + 重启 + 记一行）：

```powershell
cd D:\Codes\projects
git log --oneline -5                          # 找到要回的那个 commit
git checkout <commit> -- stock                # 或 git revert / git reset --hard <commit>（慎用，会丢本地改动）
cd D:\Deployed\stock
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -SkipPull
```

账本数据（PostgreSQL 库 `stock`，13 张按实体分的表）每次保存都会把上一版整本账写进 `stock_ledger_history`（保留最近 50 版）：

```sql
-- 看历史留档（每次保存的上一版整本账，doc 里是完整 JSON）
SELECT rev, saved_at, jsonb_array_length(doc->'predictions') AS predictions, jsonb_array_length(doc->'watchlist') AS watchlist
  FROM stock_ledger_history ORDER BY rev DESC LIMIT 5;
-- 把某一版整本账导出来看（或拿去页面上「复盘校准 → 导入 JSON」旧账就回来了）
SELECT doc FROM stock_ledger_history WHERE rev = <要回到的 rev>;
```
> 单表改坏了就直接改对应表（表结构/列名看 `server/pg.mjs` 的 `SCHEMA_SQL`：预测 `stock_predictions`、自选 `stock_watchlist`、成交 `stock_paper_trades`、委托 `stock_paper_orders`、快照 `stock_paper_snapshots`、入金 `stock_paper_capital_log`、策略 `stock_strategy` / `stock_strategy_current`、模拟账户设置 `stock_paper_sim`、自进化 `stock_auto_evolve` / `stock_evolve_runs`）；
> 整本账要回去 → 取 `stock_ledger_history.doc` 在页面「复盘校准 → 导入 JSON」导进去即可。
>
> **浏览器不存任何账本副本**（不用 localStorage / IndexedDB），所以数据备份 = PG 库备份（`pg_dump -h 127.0.0.1 -p 5434 -U fortoo-ee -d stock > stock-backup.sql`）或页面导出 JSON。
> 旧版本存在 `localStorage['stock.v1']` 的账本：升级后首次打开页面会自动搬进库、并立刻删掉本地那份。

## 坑（踩过的）

- **从 junction 路径（`D:\Deployed\stock`）直接 `npm run build` 会失败**：vite 用真实路径和 cwd 算相对路径，报
  `The "fileName" or "name" properties of emitted chunks and assets must be strings that are neither absolute nor relative paths, received "../../Codes/projects/stock/index.html"`。
  `deploy.ps1` / `serve.ps1` 已自动把项目根解成真实路径（`Get-Item ... .Target`）再构建；**手动构建请在 `D:\Codes\projects\stock` 里跑**。
- **改完 server 代码必须重启服务**：`dist/` 重新构建后静态页面立刻生效，但 `server/*.mjs` 是进程启动时 import 的，不重启还是旧代码（`/api/state` 会 404）。
- **junction + `isMain`**：Node 判断「是不是直接执行」时 `import.meta.url` 是真实路径、`argv[1]` 是 junction 路径，两边都要 `realpathSync`（`server/index.mjs` 的 `isMainModule` 已处理，有单测守着）。
- **dev 端口是 5191**（`vite.config.js`）：`:5190` 留给本机常驻生产服务，别撞端口；preview 仍 5190。
- **口令不入库**：`.env` 在 `.gitignore` 里；只提交 `.env.example` 模板。
