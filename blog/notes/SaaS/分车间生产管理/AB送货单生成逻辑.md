---
title: AB送货单生成逻辑
date: 2026-12-25
tags: [SaaS, 生产管理, AB车间, 送货单, 成品检查, 分车间验收, 数据逻辑]
summary: 成品检查「自动验收/自动入库」下掉后，AB车间（海拓A=3 / 海拓B=2）的成品检查扫码记录 → AB送货单（NB 单号，type='ab'，写 f_factorydeliverybill(+detail)）→ 分车间验收(新) 扫 NB 验收；列表主表 = c_drawdetail（一行一个分配行），扫码记录按分配明细汇总。
order: 4
---

> SaaS · 生产管理 · AB送货单生成（abdeliverybill）  
> 梳理日期：2026-12-25 ｜ 前端：fortoo-web `src/view/factory-management/ab-delivery-bill/` ｜ 后端：fortoo-web-api `ABDeliveryBillController` → `CDrawdetailService` → `CDrawdetailRepo`（`GetAbDeliveryListAsync` / `AbDeliveryGenerateAsync`）  
> 数据核对：saas-prod 正式库 + saas-test 测试库（只读 SELECT）｜ 老系统：haituo-saas-new（本次**未改**）

## 0. 结论速览

**一句话**：老系统「成品检查」(`cktuzhi.aspx?fid=11`) 里的两块自动逻辑（① 备货-海拓自动入库 ② 自动验收写 `c_drawdetail.getsl` + `c_factorydetail`）由别的同事下掉后，改走新流程：

```
成品检查图纸扫码（A/B 车间流转单，a_codescanrecord fstatus=11）
        │
        ▼  ①「AB送货单生成」页面（分车间生产管理下）
   列表 = 分配明细 c_drawdetail（一行一个分配行，把该分配行的成品检查扫码按 fpid 汇总）
   勾选多个分配行 → 填本次送货数量 → 生成 AB送货单
   f_factorydeliverybill(type='ab', fcode=NB…) + f_factorydeliverybilldetail(DrawDetailID=c_drawdetail.fid)
        │
        ▼  ②「分车间验收(新)」扫描 NB 送货单号
   定位到 c_drawdetail 待验收行（预填本次数量=送货单明细 Num）→ 提交验收
   → c_factorydetail / c_drawdetail.getsl / (kc=1) a_stock.FNum + a_stockrecord「验收入库N」
     / 原流转单 a_contractorderewm.FStatus→8 + a_codescanrecord 补一条 FStatus=8 扫码记录（不新建流转单，2026-12-28） / 按需上架
```

- 原自动逻辑的两块写入，**分车间验收(新) 提交本来就会做**（`ShouldCountStockBook(kc,xzs)` → `a_stock` 账面+流水；`c_factorydetail`；`c_drawdetail.getsl`），所以新流程不改验收口径，只改「谁触发」。
- **列表主表 = `c_drawdetail`（分配明细）**，一行一个分配行（`fid` 唯一）。原因：扫码记录（同一流转单号可因重复扫/端位不同多条）与流转单（同 fcode 理论上可多行）都可能有「多条」，且**一个分配行本来就可能对应多张流转单**（正式库 12 月 A/B：5,100 个分配行里 4,320 个只有 1 张流转单，其余 2~23 张）——拿扫码记录/流转单当主表直接 JOIN 会把行放大、同一分配行重复展示、可送数量重复计，**必须用分配明细当主表**，扫码记录按 `ewm.fpid` 汇总成子查询。
- AB 送货单 **单号 = `NB` + `yyMMddHHmmssfff` + 2 位随机数**（如 `NB26122510153012345`，与分厂单号 `FC…`/`FCBL…` 同编法）；主表 `type='ab'`。
- **AB 车间 = HT-A01 海拓A(3)、HT-B01 海拓B(2)**（页面/列表/送货单主表 `FactoryName` 统一显示 `a_factory.fname`；原自动验收还含 47 海拓DY车间产品，本次按需求只做 A/B；量：正式库 2026-01~12 成品检查扫码 A=88,411 条 / B=11,648 条 / DY=58 条）。
- 列表**不分页、一次全载**（要跨行勾选多张记录生成同一张送货单）。

### 菜单 / 入口

| 项 | 值 |
|---|---|
| 菜单 | `S_SysMenu.ID=507`（生产库执行后）、`parent_id=102`「分车间生产管理」、`name=abdeliverybill`、标题 **AB送货单生成** |
| 路由 / 组件 | `path=/abdeliverybill`、`component=factory-management/ab-delivery-bill/index`、`code=231014`、`keep_alive=1`、`sort=14` |
| 按钮 | `query`(1 查询) / `reset`(2 重置) / `generate`(57 生成) → 角色 **53 系统管理员、192 管理员** 配菜单 + 按钮（`S_Sys_RoleMenuMapping` / `S_Sys_RoleMenuButton`） |
| 权限 SQL | `fortoo-web-api/docs/SQL_优化/abdeliverybill_AB送货单生成_菜单与管理员权限.sql`（幂等 + 事务 + 回滚说明 + 结果校验） |
| 接口 | `POST /api/fortoo/abdeliverybill/list`（返回 `List<AbDeliveryListVO>`，不分页）、`POST /api/fortoo/abdeliverybill/generate`（返回 NB 单号） |
| 分厂账号 | 两个接口都拦：`if (client.Is_Factory_User) throw new BussinessException("分厂账号无权限！")` |
| 验收入口 | 分车间验收(新)（菜单 474 `fcyscjnew`）扫 `NB…` 送货单号 |

---

## 1. 列表：AB 车间成品检查扫码汇总行（主表 c_drawdetail）

### 1.1 数据源与过滤（`CDrawdetailRepo.BuildAbDeliveryQuery`）

一行 = 一个分配明细 `c_drawdetail`（该分配行有 AB 车间的成品检查扫码记录、且还剩余可用数量）。**完整 SQL**（SELECT 列 → FROM/JOIN → WHERE → ORDER BY）：

```sql
SELECT c.fid,                                              -- 分配明细主键（列表行唯一键，写送货单明细 DrawDetailID）
       d.traderid,                                         -- 车间ID（2=HT-B01 海拓B / 3=HT-A01 海拓A）
       f.fname AS fcname,                                  -- 分车间名称 = a_factory.fname（HT-A01 / HT-B01，不用 realname 中文名）
       f.fname AS factoryfname,                            -- 同 f.fname（HT-A01 / HT-B01）
       a.fid AS cid, a.sorderid, a.goodsid,                -- 订单明细 / 订单 / 货品
       o.fcode AS hth,                                     -- 合同号
       o.traderid, t.tradername,                           -- 客户ID / 客户名称
       a.code, a.name, a.specs, a.remark AS bz,            -- 料号 / 名称 / 规格 / 订单明细备注（生成时写明细 remark）
       CAST(c.sl AS double precision) AS sl,               -- 分配数量
       CAST(COALESCE(c.getsl, 0) AS double precision) AS ywc,        -- 已验收
       CAST(c.sl - COALESCE(c.getsl, 0) AS double precision) AS wwc, -- 未验收
       CAST(COALESCE(sc.jcsl, 0) AS double precision) AS jcsl,       -- 成品检查数（扫码 num 合计）
       CAST(COALESCE(jd.sent, 0) AS double precision) AS jdsl,       -- 已建数量
       CAST(GREATEST(LEAST(COALESCE(sc.jcsl, 0) - COALESCE(jd.sent, 0),
                            c.sl - COALESCE(c.getsl, 0),
                            c.sl - COALESCE(jd.sent, 0)), 0) AS double precision) AS kssl,  -- 可送数量
       sc.lzdh,                                            -- 扫码流转单号（逗号分隔）
       sc.scantime, sc.scancreater,                        -- 最近扫码时间 / 扫码人
       d.createtime AS fpsj,                               -- 分配时间
       a.xdrq, a.jhrq,                                     -- 下单日期 / 交货日期
       CASE WHEN c.lasttime IS NULL THEN a.jhrq
            ELSE to_char(CAST(NULLIF(btrim(c.lasttime::text), '') AS timestamp), 'YYYY-MM-DD') END AS lasttime  -- 需完成日
FROM c_drawdetail c
INNER JOIN (SELECT DISTINCT ON (fcode) fcode, traderid, createtime FROM c_draw ORDER BY fcode, fid) d
        ON d.fcode = c.fcode                       -- c_draw 历史上有重名包单 → 先按 fcode 去重（取最小 fid 那条）
LEFT JOIN a_contractorderdetail a ON a.fid = c.cid  -- 料号/名称/规格/备注/交期/sorderid/goodsid
LEFT JOIN a_contractorder o ON o.orderid = a.sorderid   -- 合同号/客户ID
LEFT JOIN a_trader t ON t.traderid = o.traderid     -- 客户名称
LEFT JOIN a_factory f ON f.fid = d.traderid         -- 车间名 = f.fname（HT-A01 / HT-B01；不用 realname 中文名）
INNER JOIN (
    -- 成品检查(FStatus=11)扫码记录：按分配明细 fpid 汇总成一个子查询
    SELECT sc1.fpid AS fid,
           SUM(sc1.num) AS jcsl,                                         -- 成品检查数量
           STRING_AGG(DISTINCT sc1.fcode, ',' ORDER BY sc1.fcode) AS lzdh, -- 扫码流转单号列表
           MAX(sc1.creatime) AS scantime,                                -- 最近扫码时间
           (ARRAY_AGG(sc1.creater ORDER BY sc1.creatime DESC, sc1.fid DESC))[1] AS scancreater
    FROM (
        -- ① 同 fcode 多条扫码记录/多条流转单 → 先 DISTINCT ON (fcode) 去重
        SELECT DISTINCT ON (cs0.fcode)
               cs0.fcode, cs0.fid, cs0.num, cs0.creater, cs0.creatime, ewm0.factoryid, ewm0.fpid
        FROM a_codescanrecord cs0
        INNER JOIN a_contractorderewm ewm0 ON ewm0.fcode = cs0.fcode
        WHERE cs0.fstatus = 11                        -- 只算成品检查扫码（别把导通/焊锡等其它工序算进来）
          AND ewm0.factoryid IN (2,3)                 -- AB 车间
          AND ewm0.fpid > 0
        ORDER BY cs0.fcode, cs0.fid DESC, ewm0.fid   -- 扫码记录取最新一条，流转单取最小 fid 作 tie-break
    ) sc1
    -- ② 排除历史上已被「成品检查自动验收」写过的记录（c_factorydetail.ewm = 流转单号）
    WHERE NOT EXISTS (SELECT 1 FROM c_factorydetail fd
                      WHERE fd.traderid IN (2,3,47) AND fd.ewm = sc1.fcode)
    GROUP BY sc1.fpid
) sc ON sc.fid = c.fid
LEFT JOIN (
    -- ③ 已建数量：本分配行已生成送货单的送货数量合计（全部送货单，与分厂送货单同口径）
    SELECT bd.drawdetailid AS fid, SUM(bd.num) AS sent
    FROM f_factorydeliverybilldetail bd GROUP BY bd.drawdetailid
) jd ON jd.fid = c.fid
WHERE d.traderid IN (2,3)                            -- AB 车间（分配明细所属车间）
  AND c.sl - COALESCE(c.getsl,0) > 0                 -- 分配行还有未验收
  AND COALESCE(sc.jcsl,0) - COALESCE(jd.sent,0) > 0  -- 成品检查数量 > 已建
  AND c.sl - COALESCE(jd.sent,0) > 0                 -- 分配数量 > 已建
ORDER BY sc.scantime DESC, c.fid DESC
```

**为什么必须这么写（踩过的坑）**

1. **不能拿 `a_codescanrecord` 当主表**：`fstatus=11` 的扫码记录**同一个流转单号可能多条**（成品检「重复扫码校验」只按 `(fcode, fstatus, place)` 去重，端位 `place` 不同就会再插一条；例：正式库 `L4743635677369717080` 有 4 条、`LZ260820059494` 有 2 条；A/B 全时段 19 个 fcode 有多条）。以扫码记录为主表时同一流转单/同一分配行会被列出多行。
   - 另外旧写法漏了 `cs0.fstatus = 11` 过滤（会混进导通/其它工序的扫码记录，测试库上一度列出 4,946 行）——现在 `fstatus=11` 在去重子查询里。
2. **`a_contractorderewm.fcode` 全表 0 重复**（现行数据），但结构上没唯一约束；去重子查询里 `ORDER BY cs0.fcode, cs0.fid DESC, ewm0.fid` 顺手做了 tie-break（同 fcode 多条流转单取最小 fid）。
3. **一个分配行多张流转单是常态**（不是异常）：12 月 A/B 5,100 个分配行中 4,320 个 1 张、402 个 2 张、113 个 3 张…最多 23 张 → 按分配行汇总后：`jcsl = SUM(流转单数量)`（= 该分配行「成品检查数」），`lzdh` 列出全部扫码流转单号（逗号分隔，tooltip 看全）。
4. **`c_draw.fcode` 有 2 组重名**（`O25071505包`/`FA24070401包`，2024~2025 年 traderid=4 的包单）→ `c_draw` 也先按 fcode 去重，避免 `ON c.fcode = d.fcode` 放大。
5. **排除历史自动验收**：自动验收当年按流转单写 `c_factorydetail.ewm=@lzd`（吃满分摊行）+ `getsl`。线上核对（2026-12-25）：2026-11-01 起 A/B 车间 17,517 条扫码记录 **17,517 条**都能对上（无 `ewm=''` 残留）；正式库含该过滤 = **0 行**、去掉 = **35 行**（= 35 个分配行，旧写法 102 条扫码记录行）→ 上线不会把已自动验收过的记录再列出来重复验收。
   - 2026-12-28 起判据收窄为 `LegacyAutoAcceptCfWhere`：`traderid IN (2,3,47) AND ewm=流转单号 AND jcbs=1 AND dtbs=1 AND sjbs=1 AND sjnum=0`（正式库 40384/40384 历史自动验收行全部命中）；因为新 AB 验收也写 `c_factorydetail(ewm=原流转单号)`，但 `jcbs/dtbs=0、sjnum>0`，不能一起排除（否则 jcsl 少算、getsl 又已累加 → 双扣）。
6. 测试库（saas-test）现状：含 `NOT EXISTS` 也是 0 行（剩下的扫码记录所在分配行 `sl-getsl=0` 都已验完）；去掉 `NOT EXISTS` = 43 行 / 43 个 fid。

### 1.2 数量口径

| 列 | 含义 / 公式 |
|---|---|
| `jcsl` | **成品检查数** = 本分配行成品检查(FStatus=11)扫码记录 `SUM(num)`：先按 fcode 去重（一流转单一条），排除历史自动验收过的，再按 `fpid` 汇总 |
| `sl` / `ywc` / `wwc` | 分配数量 `c_drawdetail.sl` / 已验收 `getsl` / 未验收 `sl-getsl` |
| `jdsl` | **已建数量** = 本分配行（`f_factorydeliverybilldetail.drawdetailid = c.fid`）已生成送货单的 `SUM(num)`（全部送货单，与分厂送货单同口径） |
| `kssl` | **可送数量** = `GREATEST(LEAST(jcsl − jdsl, sl − getsl, sl − jdsl), 0)`（`CalcAbDeliveryCap(jcsl, jdsl, sl, getsl)`） |

列表只列 `kssl > 0` 的行；`kssl = 0`（已建满 / 已全部验收 / 分配行验完）不出现。生成送货单时后端用**同一条 SQL** 按 `c_drawdetail.fid` 回查（不信任前端传参）。

### 1.3 列表字段（前端）

- 查询栏：**流转单号（`sc.lzdh ILIKE`，按汇总的流转单号串模糊匹配）、合同号、客户名称、货品规格（展开区）、分车间（全部 / HT-A01=3 / HT-B01=2，显示 a_factory.fname）、扫码日期（起止，比 `sc.scantime`）** + 查询 / 重置 / 生成AB送货单（3 个按钮走 `$isPowerShow('query'|'reset'|'generate')`）。
- 表格：统一用项目里的 **`tr-table`**（`components/tableHeadercustomSetting/TrTable.vue`，蓝底表头 `#E0F3FF` / 16px 加粗 / 13px 单元格 / `#` 序号列，和分车间其他页面同一套样式）；外面套 **`VirtualScroll`**（`@/components/el-table-virtual-scroll`）只渲染可视区切片（约 25 行），数据 300+ 条也不卡。
- 表格列：勾选、#、分车间名称（`fcname` = `a_factory.fname`，如 HT-A01 / HT-B01）、流转单号（扫码的流转单号，多个逗号分隔，tooltip）、合同号、客户名称、料号、货品名称、规格、分配数量、已验收、未验收、**成品检查数**、已建数量、可送数量、**本次送货数量（可编辑，默认 = 可送数量）**、扫码时间（最近一次，`MAX(creatime)`）、扫码人（最近一次扫码的人）。列配置在 `recordHeaderList`，表头允许两行（与 fcyscjnew 一致）。
- 页脚：`共 N 条（不分页一次全载，虚拟滚动渲染，可跳行勾选后一起生成送货单）｜已选 N 条` + 按钮 **全选全部 N 条** / **清空已选**（全选是把 `this.data` 全量勾上，不只当前可视区）。
- 表格行唯一键 = `c_drawdetail.fid`（`VirtualScroll key-prop="fid"`、`tr-table row-key = row.id || row.fid`）。
- ⚠️ **虚拟滚动 + 勾选**：`VirtualScroll` 会把传给 `tr-table` 的 `data` 换成可视区切片，el-table 在 data 引用变化时默认 `clearSelection()` → 一滚勾选就没了。所以给 `TrTable.vue` 的 selection 列加了可选 prop **`reserveSelection`**（`:reserve-selection="reserveSelection"`，默认 false 不影响其它页面），本页传 `:reserveSelection="true"` → el-table 按 row-key 跨切片保留勾选（`store.updateSelectionByRowKey`）。刷新列表 / 生成成功后要 `recordTable.clearSelectonChange()` + `virtualscroll.reset()` 清勾选回到顶部。

### 1.4 接口

`POST /api/fortoo/abdeliverybill/list`

```json
{ "facid": 0, "lzdh": "", "hth": "", "khmc": "", "hpgg": "", "scantime_begin": "", "scantime_end": "" }
```

- `facid` 只允许 `2/3` 或空；传其它车间直接报「只能查询AB车间（海拓A车间/海拓B车间）的成品检查扫码记录！」（报错文案沿用旧称；页面/数据里车间名一律 `a_factory.fname`：HT-A01 / HT-B01）
- 时间过滤是字符串比较：`sc.scantime >= begin`、`<= end + ' 23:59:59'`（`creatime` 是 varchar `yyyy-MM-dd HH:mm:ss`）
- 返回：`{ code:200, data: [ { fid, factoryid, fcname, factoryfname, cid, sorderid, goodsid, hth, traderid, tradername, code, name, specs, bz, sl, ywc, wwc, jcsl, jdsl, kssl, lzdh, scantime, scancreater, fpsj, xdrq, jhrq, lasttime } ] }`
  - `factoryid` = 车间（`c_draw.traderid`）；`traderid/tradername` = 客户（`a_contractorder.traderid`）
- 性能（正式库，只读）：含过滤 0.15s；`a_codescanrecord.fstatus=11` 约 10 万行、`a_contractorderewm` 57.7 万行、`f_factorydeliverybilldetail` 2,199 行（测试库 1,499），子查询全表聚合在这个量级无压力。

---

## 2. 生成：AB 送货单

`POST /api/fortoo/abdeliverybill/generate`

```json
{ "wldh": "", "items": [ { "fid": 525221, "num": 50, "packages": 0, "factorybz": null } ] }
```

`fid` = `c_drawdetail.FID`（列表行）。`CDrawdetailRepo.AbDeliveryGenerateAsync(request, creater)` 校验顺序（阶段一，全部在写之前）：

| # | 校验 | 提示 |
|---|---|---|
| 1 | `items` 非空 | 请选择需要生成送货单的记录！ |
| 2 | 每行 `fid > 0`；同一 fid 不可重复出现 | 分配明细ID不能为空！/ 分配记录[x]重复，请勿重复生成送货单！ |
| 3 | 按 fid 回查同一条「可送货」SQL，**查不到** = 没成品检查扫码/已建满/已全部验收 | 分配记录[x]不存在可送货的成品检查扫码记录（已生成送货单或已全部验收），请刷新后重试！ |
| 4 | **只限制车间一致**（`found` 里的 `factoryid` 只有 1 个值）；**客户不限制**（可混多家客户） | 请选择同一分车间的记录生成送货单！ |
| 5 | 逐行：`num > 0` 且 `num ≤ 可送上限`（`CalcAbDeliveryCap(jcsl, jdsl, sl, ywc)`） | 分配记录[x]本次送货数量必须大于 0！/ 分配记录[x]可送货数量不足：可送数量 A，本次 B，超出部分不可再生成送货单！ |

（每行就是一个分配行，所以不再需要「按分配行汇总本次数量」的第二步校验。）

阶段二（单事务 `BeginTran → Insertable(bill) → Insertable(details) → CommitTran`，异常 `RollbackTran`）：

**主表 `f_factorydeliverybill`**

| 字段 | 写入值 |
|---|---|
| `FCode` | `NB` + `yyMMddHHmmssfff` + 2 位随机（`BuildAbDeliveryFCode`） |
| `FactoryID` / `FactoryName` | 车间 id (`c_draw.traderid`) / `fcname` = `a_factory.fname`（HT-A01 / HT-B01，不用 realname 中文名） |
| `TraderID` / `TraderName` | 选中行**全部同客户** → `TraderID` + 客户名；**混多家客户** → `TraderID` 置空（`singleTrader = traderIds.Count <= 1`），`TraderName = ResolveAbDeliveryTraderName(选中行客户名)`：去重后按出现顺序用「、」拼接、截到 200 字（`varchar(200)`；列表/编辑弹窗的「客户名称」不能空——曾因混客户写空串导致 客户名称 不显示） |
| `Creater` / `CreateTime` | 当前登录人 / now |
| `FStatus` / `Remark` / `Wldh` | 0 / `''` / 请求 `Wldh ?? ''`（本次前端不填物流单号） |
| `Type` | **`ab`**（`CDrawdetailRepo.AbDeliveryBillType`；分厂单 `order` / 不良单 `bad`） |

**明细 `f_factorydeliverybilldetail`**（一行 = 一个分配明细）

| 字段 | 写入值 |
|---|---|
| `FCode` | 上面的 NB 单号 |
| `DrawDetailID` | `c_drawdetail.fid`（验收扫描定位就靠它） |
| `CID` / `SOrderID` / `GoodsID` | `a_contractorderdetail.fid` / `sorderid` / `goodsid` |
| `Code` / `Name` / `Specs` | 订单明细料号 / 名称 / 规格 |
| `SL` | 分配数量 `c_drawdetail.sl` |
| `Num` | 本次送货数量（`items[].num`） |
| `Remark` | **`a_contractorderdetail.remark`**（订单明细备注，与分厂送货单同口径；不再存流转单号） |
| `packages` / `factorybz` | 请求 `packages ?? 0` / `factorybz` |

返回：`{ code:200, data:"NB26122510153012345" }`。前端成功后提示单号 → 刷新列表 → 自动打开**分厂送货单打印弹窗**（复用 `FactoryDeliveryPrintDialog`）打印这张 AB 送货单。

---

## 3. 分车间验收(新)：支持扫 AB 送货单

### 3.0 分工厂下拉 & 列表查询（按 AB / 分厂分开查）

- **分工厂下拉** `GetFcyscjFacListAsync`：原 `fid>4` 的分厂 + **AB 车间（2=HT-B01 海拓B / 3=HT-A01 海拓A），统一显示 `a_factory.fname`**（不用 realname 中文名）：
  ```sql
  SELECT fid, fname
  FROM a_factory WHERE fislock=0 AND typeid=0 AND (fid>4 OR fid IN (2,3)) ORDER BY fid
  ```
  前端下拉：`全部(0)` + `HT-B01`（fid=2 海拓B）+ `HT-A01`（fid=3 海拓A）+ 各分厂（`FC-xxx`）—— **统一显示 `a_factory.fname`，不用 realname 中文名**。
- **列表** `GetFcyscjListAsync`：两个 SQL 各抽一个静态方法（`BuildFcyscjFcListSql` / `BuildFcyscjAbListSql`，入参 `facCond` + `commonFilter`=合同号/客户/规格/交货日期公共过滤）
  - **选 AB 车间（2/3）→ 只查 AB 侧 SQL**（`BuildFcyscjAbListSql`，同 AB送货单生成 口径）：主表 `c_drawdetail`（`c_draw` 按 fcode 去重）+ `INNER JOIN` 成品检查扫码汇总子查询 `sc`（`fstatus=11`、`ewm.factoryid IN (2,3)`、`DISTINCT ON (fcode)` 去重、`NOT EXISTS c_factorydetail(ewm=流转单号)` 排除历史自动验收、`GROUP BY fpid` 出 `jcsl`）；过滤 `c.sl-getsl>0 AND jcsl>0`；`facCond = AND d.traderid=@facid`；
    **待验收量 `wwc = LEAST(sl - getsl, GREATEST(jcsl - getsl, 0))`**；带出 `CAST(COALESCE(sc.jcsl,0) AS double precision) AS jcsl`（成品检查数）；
  - **选分厂（fid>4）→ 只查分厂侧 SQL**（`BuildFcyscjFcListSql`，原逻辑 `c_drawdetail` 未验收 `sl-getsl>0`）：`facCond = AND d.traderid=@facid`；`jcsl` 固定 `CAST(NULL AS double precision)`；
  - **全部（0/null）→ 两路都查再合并**（不是只查分厂）：`SELECT * FROM ( 分厂侧(facCond=" AND d.traderid>4") UNION ALL AB侧(facCond=" AND d.traderid IN (2,3)") ) u ORDER BY fid`。
    （原因：两路口径不同 —— AB 走成品检查扫码数据源，不能只靠 `d.traderid>4` 一条件；2026-12-25 用户反馈「全部」检索不到 AB 的成品检查记录 → 改合并。合并时两 SELECT 列顺序/类型必须一致，`jcsl` 都放在 `wwc` 之后；`@facid` 参数只在非全部时加）
- **AB 列表验收后也不跳转打印流转单**：`fcyscjnew` 的 `isInternalDeliveryCode()`：有 `scanCode` 时看 `/^NB/i`；没扫码（列表查询）时看 `form.facid ∈ {2,3}`。

### 3.0.1 本次数量两级校验：① ≤ 成品检查数（AB）② ≤ 未验收

**规则**（用户口径 2026-12-25）：① 首先不能超过**成品检查数**（`jcsl`，AB 车间行）；② 其次不能超过**未验收**（`wwc`，所有行）。
> 注意两条都要有：例：分配 40 / 已验收 30 / 未验收 10 / 成品检查数 40 → 本次填 40 **不超成品检查数、但超未验收 10** → 提示「验收数量不能大于未验收，请检查！」；填 60 → 提示「本次数量不能大于成品检查数，请检查！」。

- `FcyscjListVO` 新增 **`jcsl`（成品检查数）**：AB 侧 SQL `CAST(COALESCE(sc.jcsl,0) AS double precision) AS jcsl`；分厂侧 SQL 固定 NULL；扫送货单分支（`IsDeliveryBillScanCode`，FC/FCBL/NB 共用）同一子查询按 `c.fid` 带出 `jcsl`（fstatus=11 / ewm.factoryid IN (2,3) / DISTINCT ON (fcode) 去重 / NOT EXISTS c_factorydetail(ewm)）。
- 前端 `fcyscjnew/index.vue`：
  - 表格「成品检查数」列（prop `jcsl`）**已按用户要求隐藏（2026-12-25）**——不显示，`jcsl` 仍随行数据返回、只参与 `validateLzdsl` 校验；
  - 统一校验方法 **`validateLzdsl(row)`**（返回提示文案，''=通过）：`isAbRow = row.traderid ∈ {2,3}`（按行判断，扫 NB / 选 AB 车间 / **选「全部」合并出来的 AB 行** 都校验）→ 先 `n > jcsl` 返回「本次数量不能大于成品检查数，请检查！」，再 `n > wwc` 返回「验收数量不能大于未验收，请检查！」；
  - 超限时输入框**标红**：`el-input` 加 `:class="{ 'qty-invalid': !!validateLzdsl(scope.data) }"` + `:title`（hover 显示原因），scoped 样式 `.qty-invalid /deep/ .el-input__inner, .qty-invalid /deep/ .el-input__inner:focus { border-color:#f56c6c !important; background-color:#fef0f0 !important; color:#f56c6c !important; }`，值改合法后自动恢复；
  - 三处调用：**输入即时**（`onLzdslInput`，@input，`$message.closeAll()` 后提示，输入 40 当场提示超未验收）、**扫码预填**（`onScan` 拿到行后若送货单数量超限当场提示）、**提交**（`onSubmitAcceptance` 逐行 validateLzdsl，不通过则中止不弹确认框）。
- 后端 `SubmitFcyscjAsync` 阶段一兜底：① 原有 `num > item.wwc` → 「验收数量不能大于未验收，请检查！」；② `item.traderid ∈ AbFactoryIds(2,3)` 时查该分配行成品检查数（同口径 SQL）→ `num > jcsl` 抛 **「本次数量不能大于成品检查数，请检查！」**。
- 注：AB 侧 `wwc = LEAST(sl−getsl, GREATEST(jcsl−getsl,0))` 本身就 ≤ jcsl；主要拦的是**扫 NB 送货单**（wwc = sl−getsl，可能 > 成品检查数）时超成品检查数的情况；而「超未验收」在所有行都可能发生（分配 40、已验收 30、成品检查 40、填 40）。

### 3.1 扫码分流（`CDrawdetailRepo.GetFcyscjScanAsync`）

```csharp
if (IsDeliveryBillScanCode(code))   // FC… / FCBL… / NB… 统一走送货单分支（原来是 code.StartsWith("FC")）
```

送货单分支 SQL（与分厂送货单同一条，新增一列）：

```sql
SELECT ... fbd.Num AS lzdsl, fbd.FID AS fbdid, ...
FROM f_factorydeliverybilldetail fbd
LEFT JOIN c_drawdetail c ON c.fid = fbd.DrawDetailID
LEFT JOIN c_draw d ON c.FCode = d.FCode
... (orderdetail/order/v_goods/trader/factory/stock 同原查询)
WHERE fbd.FCode = @code AND c.sl - COALESCE(c.getsl,0) > 0
```

- 分支里没有 `d.traderid > 4` 限制，A/B 车间（2/3）的行也能定位到；查不到 → 「未查找到该送货单，请检查！」。
- 预填 `lzdsl = fbd.Num`（送货单明细的本次送货数量）；`kc` / `taxrate` 口径与列表一致。
- ⚠️ **同一分配明细可能多行**（一张 AB 单一行一个分配明细；但历史上分厂单/编辑拆分等仍可能出现同 `fid` 多行，`fbdid` 不同）→ 后端返回 `fbd.FID AS fbdid` → `FcyscjListVO.fbdid`；前端 `fcyscjnew/index.vue`：`VirtualScroll key-prop="fid" → "id"`，`normalizeRows` 里 `id = item.fbdid ? 'fbd'+fbdid : 'fid'+fid`（`tr-table` 的 `row-key` 用 `row.id || row.fid`）。

### 3.2 提交验收（`SubmitFcyscjAsync`，AB 车间 2026-12-28 改：不新建流转单）

A/B 车间行：`INSERT c_factorydetail`（`traderid`=2/3、`typeid/sjbs/dtbs/jcbs/bzbs` 按 `kc` 与上架资格；**按原流转单逐张写，`ewm=原流转单号`、`num=该单分摊数量`**）→ `UPDATE c_drawdetail SET getsl += num, dy=1` → 分批瀑布 `c_drawdetailcf` → **不新建 `a_contractorderewm`**，而是取成品检查扫码记录对应的原流转单（同 abJcsl 口径，`ewm.factoryid IN (2,3)` ∧ `ewm.fpid=分配明细`，排除历史自动验收）：`UPDATE a_contractorderewm SET FStatus=8 WHERE FID=@ewmfid` + `INSERT INTO a_codescanrecord (FCode, FStatus, Creater, Creatime, num, StartTime, EndTime, Fislock) VALUES (@fcode, 8, @creater, @nowstr, CAST(@num AS integer), CAST(@now AS timestamp), CAST(@now AS timestamp), 0)`；多张原流转单按成检扫码 FIFO 分摊（`AllocateAbAccept`，扣已验收 `c_factorydetail` 合计与同次提交 `abPlanned`）；`ewms` 返回原流转单号。分厂行仍照旧：整行一条 `c_factorydetail(ewm=新流转单号)` + `INSERT a_contractorderewm` 新流转单（主单 + 分组件子单，`FStatus=8`）。

**这一提交就承接了原「成品检查」被拿掉的两块**：

| 原成品检查自动逻辑（已下掉） | 现在由分车间验收(新) 提交做 |
|---|---|
| 备货-海拓 + `iskc=0` → `a_stock.FNum += sl` + `a_stockrecord('成品检自动入库')` | `kc==1 && !xzs` → `ShouldCountStockBook` → CTE `UPDATE a_stock FNum += num RETURNING …` + `a_stockrecord('验收入库N', DataFrom='分厂验收入库', reason=原流转单号)` |
| `c_drawdetail.getsl += sl` + `INSERT c_factorydetail(..., ewm=原流转单号, status=1, jcbs=1, sjbs=1, dtbs=1)` | `INSERT c_factorydetail(..., ewm=原流转单号, status=0, typeid=kc==1?1:0, sjbs=-1/0/1, dtbs/jcbs/bzbs=doPutaway?1:0, xzs/zsbs)`（按原流转单逐张，num=分摊量）+ `UPDATE c_drawdetail getsl += num, dy=1` |
| —（原来不建新流转单） | 原流转单 `a_contractorderewm.FStatus` 改为 8 + `a_codescanrecord` 补一条 `FStatus=8` 扫码记录（不新建流转单；A/B 不打印流转单） |

⚠️ 两个只在 AB 场景暴露的修正：

1. **分批瀑布 `cfPlanned`**：同一次提交里多行落在同一 `c_drawdetail`（历史上同一分配行可能有多张流转单一起验收）→ 原来每行都按「提交前的旧快照」算批次容量，会加超 `c_drawdetailcf.sl`；现在 `cfPlanned[batchFid]` 记已规划分摊量，容量 `batchSl − batchGetsl − planned`。
2. **`wwc` 校验**：`num ≤ item.wwc`（扫送货单返回的 `c.sl-getsl` 实时值）不变。

### 3.2.1 扫 NB 验收后**不跳转打印流转单**

`fcyscjnew/index.vue`：`data.scanCode` 记最近一次扫码值（`onScan` 成功时写入；查询列表/提交成功后 `loadData()` 重置为空）；`isInternalDeliveryCode()` = `/^NB/i.test(scanCode || '')`（NB = AB车间内部送货单）。提交成功拿到 `ewms` 后：

```js
if (ewms.length && !this.isInternalDeliveryCode()) {
  this.openPrintWindow(ewms)   // 只有 FC/FCBL 分厂送货单才自动打开流转单打印
}
```

—— 扫 **NB** 验收成功 → 只提示「验收成功！」+ 刷新列表，**不跳转/新开流转单打印页**（发票仍需的在分车间验收/流转单查询里手动打）；扫 **FC / FCBL** 照旧自动打开 `printbyewms` 打印。

### 3.3 验收后的可见性

- 被验收行的 `getsl` 增加 → `sl-getsl` 减少，AB 列表该分配行 `可送 = 0` 消失（`kssl` 归 0 不再列出）；分配行还有剩余（未全部验收）时仍会列出，可送 = min(成品检查数−已建, 未验收, 分配数量−已建)。
- AB 送货单（`type='ab'`）与分厂送货单同一张表：
  - 「分车间送货单查询」（菜单 488 `factorydeliverybilllist`）与「送货单生成 → 已生成送货单」页签都能看到，类型列显示绿色「AB」标签（两个页面都加了 `type==='ab'` 判断；「送货单生成」页类型下拉也加了「AB」）；
  - 打印：`GET /api/fortoo/deliverybill/getfactorydeliveryprint?fcode=NB…`（复用）；删除：`GET /api/fortoo/deliverybill/factorydeliverybilldelete?fcode=NB…`（删主表 + 明细 + 拆分）。删除后该分配行 `jdsl` 减少 → 重新回到 AB 待生成列表。

---

## 4. 业务口径 / 排查清单

0. **列名映射坑**：VO 属性名 ↔ SQL 列名一一对应（`factoryid` = 车间 `d.traderid`、`traderid` = 客户 `o.traderid`）——两列都叫 `traderid` 时映射会错/丢，必须写 `AS factoryid` / `AS traderid`。
0.5 **两个页面行数为什么会差几条（AB送货单生成 vs 分车间验收(新) 选 AB 车间）**：两者口径不同，是正常的 ——
   - **AB送货单生成** = 「待建单」：`可送 = min(jcsl − 已建, sl − 已验收, sl − 已建) > 0`，**已建满（AB 单数量已覆盖成品检查数）的行可送=0 就不显示了**；
   - **分车间验收(新) 选 AB 车间** = 「待验收」：`未验收 wwc = LEAST(sl − 已验收, GREATEST(jcsl − 已验收, 0)) > 0`，**已建单还没验收的行仍会显示**（验收就是把已建的 NB 单验掉）；
   - 例（测试库）：A 车间 AB送货单生成 79 行 / 分车间验收(新) 80 行，差的那行就是刚建了 `NB26122511152825890` 的分配行 `525380`（sl=2、成品检查数=2、已建 2 → 可送 0；已验收 0 → 待验收 2）。
1. **什么时候会出现在 AB送货单生成 列表**（主表 `c_drawdetail`）：`c_draw.traderid ∈ (2,3)` + `c.sl-getsl>0` + 存在 AB 车间（`ewm.factoryid ∈ (2,3)`）的成品检查(`fstatus=11`)扫码记录（按 fcode 去重后、未被历史自动验收排除）+ `SUM(num) - 已建 > 0` + `c.sl - 已建 > 0`。
2. **历史记录为什么看不到**：自动验收当年写了 `c_factorydetail.ewm=流转单号`，被 `NOT EXISTS` 排掉（正式库 2026-11 起 17,517/17,517 全覆盖，列表 0 行；去掉过滤 35 行）。
3. **可送数量为何小于成品检查数**：取 `min(成品检查数 − 已建, 未验收, 分配数量 − 已建)`。
4. **一个分配行有多张流转单怎么看**：列表「流转单号」列是逗号分隔的汇总（hover 看全部），「成品检查数」= 这些流转单数量之和。
5. **同一流转单被扫了多次（端位不同）怎么算**：`DISTINCT ON (fcode)` 只取一条（最新 `cs.fid`），不重复计入成品检查数。
6. **一张送货单能不能混车间/客户**：**不能混车间**（后端校验，前端提示「请选择同一分车间的记录」）；**可以混多家客户**（不限客户；主表 `TraderID/TraderName` 仅全部同客户时取值，否则留空）。
7. **生成后流转单状态**：原流转单 `a_contractorderewm.fstatus` 仍是 11（成品检查），AB 送货单不改它；验收阶段才动它：**AB 验收把原流转单 `FStatus` 改为 8 + `a_codescanrecord` 补一条 `FStatus=8` 的扫码记录（不新建流转单，`c_factorydetail.ewm=原流转单号`）**；分厂验收才新插一条 `FStatus=8` 的新流转单。
8. **验证证据常用 SQL（只读）**：
   - 待生成列表：见 §1.1 SQL（正式库现在 0 行 / 去 `NOT EXISTS` 35 行）；
   - 某 NB 单：`SELECT * FROM f_factorydeliverybill WHERE fcode LIKE 'NB%' ORDER BY fid DESC LIMIT 5;` / `SELECT * FROM f_factorydeliverybilldetail WHERE fcode='NB…';`
   - 某分配行是否被建过 AB 单：`SELECT b.fcode, b.type, bd.num FROM f_factorydeliverybilldetail bd JOIN f_factorydeliverybill b ON b.fcode=bd.fcode WHERE bd.drawdetailid=525221`

---

## 5. 代码索引

| 位置 | 内容 |
|---|---|
| `fortoo-web-api/FORTOO.Api/Controllers/ProductionManagement/ABDeliveryBillController.cs` | `ListAsync`（`List<AbDeliveryListVO>`，不分页）/ `GenerateAsync`（返回 NB 单号）；分厂账号拦截 |
| `.../FORTOO.DTO/BO/ProductionManagement/AbDeliveryBillBO.cs` | `AbDeliveryListBO`（车间/流转单号/合同号/客户/规格/扫码日期，**无分页字段**）、`AbDeliveryGenerateBO` + `Item(fid,num,packages,factorybz)` |
| `.../FORTOO.DTO/VO/ProductionManagement/AbDeliveryBillVO.cs` | 列表行 VO（`fid/factoryid/fcname/factoryfname/cid/sorderid/goodsid/hth/traderid/tradername/code/name/specs/bz/sl/ywc/wwc/jcsl/jdsl/kssl/lzdh/scantime/scancreater/fpsj/xdrq/jhrq/lasttime`） |
| `.../FORTOO.Dao/BadProductManagement/Impl/CDrawdetailRepo.cs` `#region AB送货单生成` | 常量/纯函数：`AbFactoryIds={2,3}`、`AbFactoryIdSqlList`、`LegacyAutoAcceptFactoryIds={2,3,47}`、`AbDeliveryCodePrefix="NB"`、`AbDeliveryBillType="ab"`、`IsDeliveryBillScanCode`、`BuildAbDeliveryFCode`、`CalcAbDeliveryCap(jcsl,jdsl,sl,getsl)`、`EnsureAbDeliveryNum(num,cap,fid)`；SQL：`AbDeliverySelectSql` / `AbDeliveryFromSql`（主表 c_drawdetail + 扫码汇总子查询 sc + 已建汇总 jd）/ `BuildAbDeliveryQuery`；方法：`GetAbDeliveryListAsync`、`AbDeliveryGenerateAsync` |
| `.../CDrawdetailRepo.cs` `GetFcyscjScanAsync` | 送货单分支 `IsDeliveryBillScanCode(code)` + `fbd.FID AS fbdid` |
| `.../CDrawdetailRepo.cs` `SubmitFcyscjAsync` | `cfPlanned` 字典（分批瀑布扣同次提交已规划量） |
| `.../FORTOO.DTO/VO/ProductionManagement/FcyscjNewVO.cs` | `FcyscjListVO.fbdid` |
| `.../FORTOO.Bussiness/BadProductManagement/ICDrawdetailService.cs` + `Impl/CDrawdetailService.cs` | `GetAbDeliveryListAsync` / `AbDeliveryGenerateAsync` 透传（generate 前置空 items 校验） |
| `fortoo-web/src/view/factory-management/ab-delivery-bill/index.vue` | 页面：页签①成品检查扫码记录（不分页全载 + `VirtualScroll` 虚拟滚动 + `tr-table` 勾选(`reserveSelection`) + 本次送货数量 + 生成AB送货单 + 全选/清空）页签②已生成AB送货单（tr-table 查询/打印/删除） |
| `fortoo-web/src/components/tableHeadercustomSetting/TrTable.vue` | 新增可选 prop `reserveSelection`（selection 列 `:reserve-selection`，默认 false）——配合虚拟滚动跨切片保留勾选 |
| `fortoo-web/src/components/el-table-virtual-scroll/index.vue` | 现有虚拟滚动组件（只读不改）：按 `key-prop` + `height` 切片渲染、撑高滚动条 |
| `.../ab-delivery-bill/component/SubReq.vue` | 查询栏（流转单号/合同号/客户/规格/分车间/扫码日期 + 查询·重置·生成AB送货单，`$isPowerShow`） |
| `fortoo-web/src/api/fortoo/productionmanagement/ABDeliveryBill.js` + `src/api/index.js` | `list` / `generate` 封装与注册（`$client.productionmanagement.ABDeliveryBill`） |
| `fortoo-web/src/view/factory-management/fcyscjnew/index.vue` | 行唯一键 `key-prop="id"`，`normalizeRows` 加 `id = fbdid ? 'fbd'+fbdid : 'fid'+fid` |
| `fortoo-web/src/view/factory-management/factory-delivery-bill-list/index.vue`、`src/view/salesmanagement/factory-delivery-bill/index.vue` | 类型列识别 `type='ab'` → 「AB」标签；类型下拉加「AB」 |
| `fortoo-web-api/docs/SQL_优化/abdeliverybill_AB送货单生成_菜单与管理员权限.sql` | 菜单 507 + `s_sysmenubutton` 1094-1096 + 角色 53/192 授权（幂等，PG，含回滚与验证查询） |
| `fortoo-web-api/FORTOO.Tests/Tests/AbDeliveryBillTests.cs` | 32 个单测/护栏（AB 车间集合、扫码分流、单号格式、可送上限、主表/去重/不分页/SQL/生成/扫码/控制器/前端/菜单 SQL 断言） |
| `fortoo-web-api/FORTOO.Tests/Integration/AbDeliveryBillPgTests.cs` | 3 个连库回归（`FORTOO_TEST_SAAS_DSN` 未设即跳过；只读 + 事务回滚）：列表 SQL 在 PG 可执行（含「去掉 NOT EXISTS」对照：43 行/43 个 fid、kssl 公式一致）、扫 FC 返回 fbdid + NB 走送货单分支、主表明细写入回滚零落库 |

> 相关笔记：[[成品检查图纸扫码逻辑]]（老系统成品检查全流程 + 被拿掉的两段）、[[分车间验收逻辑]]（扫送货单分支 / 提交验收写入明细 / 行唯一键坑）、[[送货单生成逻辑]]（分厂送货单生成/打印/编辑拆分/删除 的完整口径，AB 单复用同一套表）

---

## 6. 变更记录 / 坑点 / 待办

- **2026-12-25 首版**（未提交前验收中）：新增 AB送货单生成（列表+生成）+ 分车间验收(新) 扫 NB + 行唯一键 `fbdid` + `cfPlanned` + 菜单/按钮/管理员授权 SQL。
- **2026-12-25 两次返工**（按用户反馈）：
  1. 待生成列表**去掉分页**（`AbDeliveryListBO` 删掉 `Page_Index/Page_Size`，`GetAbDeliveryListAsync` 返回 `List`、无 `LIMIT/OFFSET`/count，前端删 `el-pagination`）——分页没法跨页勾选生成同一张送货单。
  2. **列表主表改为 `c_drawdetail`**（原先是 `a_codescanrecord` ⋈ `a_contractorderewm` 当主表）：扫码记录同一流转单号可多条、流转单同 fcode 可多条、一个分配行可多张流转单 → 原写法会放大行（并顺带发现原写法**漏了 `fstatus=11` 过滤**，把导通等其它工序扫码也捞进来了）。现在扫码记录按 `fpid` 汇总成子查询（先 `DISTINCT ON (fcode)` 去重、再排除历史自动验收、再 `SUM(num)`/最新扫码/`STRING_AGG(fcode)`）；生成提交从「流转单号 `lzdh`」改为「分配明细 `fid`」；明细 `remark` 从「流转单号」改回「订单明细备注」；`c_draw` 也按 fcode 去重。
- **2026-12-25 坑（已修）**：混客户 AB 送货单主表 `TraderName` 写成 `''` → 已生成AB送货单列表 / 编辑弹窗的「客户名称」空白。改为 `ResolveAbDeliveryTraderName`（客户名去重「、」拼接，截 200；`TraderID` 仍为空）；测试库那张已生成的混客户单（`NB26122510502169639`）已回填 `上海机床电器厂有限公司、北京众仁智杰科技发展有限公司`（带备份/回滚）。
- **2026-12-25 坑（已修）**：`AbDeliverySelectSql` 里 `d.traderid` / `o.traderid` 最初没写别名 → SqlSugar 按列名映射，`factoryid`（车间）映射不到 = null（`traderid` 还会被两列互相覆盖）→ 前端「请选择同一分车间的记录」校验、后端 `factoryIds.Count > 1` 校验全部形同虚设（选 A+B 车间也能建单），主表 `FactoryID` 也会是 null。修法：`d.traderid AS factoryid`、`o.traderid AS traderid`（VO 属性名就是靠列名映射）；并加了护栏断言别名存在 + 连库断言列表行 `factoryid ∈ {2,3}` / `traderid > 0` + 混车间生成抛「请选择同一分车间的记录生成送货单！」。
- **2026-12-25 返工（按用户反馈）**：AB 验收校验「本次数量 ≤ 成品检查数」（VO `jcsl`、AB 列表/扫 NB 带出 jcsl、前端表格「成品检查数」列 + 超限提示、后端 Submit 兜底拦截）。
- **2026-12-25 返工（按用户反馈）**：分车间验收(新) **分工厂下拉加 AB 车间（2/3）**；列表 `facid=AB` 走成品检查扫码数据源（`wwc = LEAST(sl-getsl, GREATEST(jcsl-getsl,0))`）、`facid=分厂/空` 走原未验收查询；AB 列表验收后也不跳转打印流转单。
- **2026-12-25 返工（按用户反馈）**：分车间验收(新) 扫 NB 内部送货单验收后**不再跳转打印流转单**（`fcyscjnew`：`scanCode` + `isInternalDeliveryCode()`；FC/FCBL 仍照旧打印）。
- **2026-12-25 返工（按用户反馈）**：去掉「同一家客户」限制——只限制同一个分车间，客户可混（后端删 `请选择同一家客户的记录生成送货单！` 校验、主表客户改 `singleTrader` 逻辑，前端删 traders 校验）。
- **2026-12-25 前端返工（按用户反馈）**：① 表格样式与别的功能不一致 → 改成项目统一的 `tr-table`（蓝底表头 / 16px / 13px / `#` 序号），去掉自写 el-table 的 13px / padding 覆盖；② 数据多时加载渲染慢 → 外套 `VirtualScroll` 只渲染可视区（300 条只渲染 25 行），并给 `TrTable.vue` 加 `reserveSelection` prop 实现跨切片保留勾选，另加「全选全部 N 条 / 清空已选」按钮。
- **菜单 SQL 执行情况**：测试库 `saas-test` 已执行（菜单 id=507、菜单按钮 1094-1096、角色菜单授权 140230/140231、角色按钮授权 185143-185148；备份/回滚脚本在当次会话 artifacts）；**正式库待用户执行** `abdeliverybill_AB送货单生成_菜单与管理员权限.sql`。
- **部署顺序**：① 后端发版 + 重启（新接口与扫 NB 改造生效）→ ② 正式库执行菜单 SQL → ③ 同事下掉老系统 `cktuzhi.aspx.cs` 的自动入库 + 自动验收两段。**在 ③ 落地前**：新记录不会再出现（因为都会被自动验收写 `c_factorydetail.ewm=流转单号`），列表恒为 0 行——不会重复验收；③ 一落地，新记录就开始进 AB 列表。
- **只做 A/B**：原自动验收覆盖 `{2,3,47}`；DY(47) 未纳入 AB 页面/菜单。若要把 DY 也走 AB 送货单：`AbFactoryIds` 加 47（列表 `AbFactoryIds` 同时用于 `ewm0.factoryid IN (...)` 与 `d.traderid IN (...)` 两处，生成/校验/下拉自动跟着走），`LegacyAutoAcceptFactoryIds` 保持 `{2,3,47}` 不变。
- **未做项**：AB 页没有「编辑（拆分）」入口（要改可在分厂送货单查询/送货单生成页打开 AB 单编辑）；没有导出按钮；前端不填物流单号（`wldh` 留空，打印「物流单号」列空白）。
- **老系统没动**：`haituo-saas-new/MonitorManager/Fortoo/BasicInformation/cktuzhi.aspx.cs` fid=11 里的「备货-海拓自动入库」与「自动验收（`getsl`+`c_factorydetail`）」两段由别的同事删；`jcnum` 累加、`a_codescanrecord`、`a_contractorderdetailfai` 等保留。
- **坑**：① 列表主表必须是 `c_drawdetail`（扫码记录/流转单当主表会被多条放大，且必须带 `fstatus=11`）；② 扫 NB 后同一分配明细多行的行唯一键必须用 `fbdid`（`fcyscjnew` 前端已改）；③ 同一次验收提交多行落同一分配行 → 分批瀑布要扣已规划量；④ 列表不分页全载（几千行级别，靠 车间/扫码日期/流转单号 过滤收窄）；⑤ `type='ab'` 是新类型，凡是按 `type` 判文案的地方都要认得它（已补分厂送货单两个列表页）。
