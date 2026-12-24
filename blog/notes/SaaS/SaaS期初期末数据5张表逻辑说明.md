---
title: SaaS 期初期末数据 · 5 张报表逻辑说明
date: 2026-12-24
tags: [SaaS, 财务, 期初期末, 数据逻辑]
summary: 一张月结台账表 CF_BalanceData 按「月份 + typeid」透视出 5 张收发存报表 —— 每张表的取数、公式、筛选、写操作与坑。
---

> SaaS · 财务管理 · 期初期末数据  
> 盘点日期：2026-12-23 ｜ 前端：fortoo-web（Vue2 + Element UI） ｜ 后端：fortoo-web-api（.NET 6 + SqlSugar） ｜ 数据核对：saas-test 测试库（只读 SELECT） ｜ 老系统对照：haituo-saas-new

## 0. 结论速览

> **一句话：5 张表都不是实时算的。** 每月 1 号凌晨 02:00 的定时任务 `TimingTaskService.GoodsStockJZ()` 把上月各类业务单据「结转」成一张凭证式台账表 `CF_BalanceData`；5 张报表的接口只是按 `FTime = 所选月份` + `typeid` 过滤、JOIN、加权平均，把台账「透视」成收发存。
>
> **期初** = **本月**的 `typeid=0`（产成品）/ `typeid=8`（原材料）「上月结余」行； **期末** = **下个月**的 `typeid=0` / `typeid=8` 行（**读下月行，不是当期算出来的**）。
>
> **成本两段式**：`Goodsfee` = 物料（未税）单价，`fee` = 制费单价，金额 = `zsl × (Goodsfee + fee)`。

- **① 产成品收发存明细表**：成品 12 类的期初 / 入库 / 出库 / 报废 / 盘盈亏 / 期末，含广德与分车间拆分（2026-11 · 7,725 行）
- **② 原材料收发存明细表**：原材料期初 / 采购 / 非采退料 / 领料 / 报废 / 期末，可「改价」（2026-11 · 5,364 行）
- **③ 分车间产成品收发汇总表**：分厂口径：上月未回 / 本月入库 / 期末未回（2026-11 · 1,899 行）
- **④ 分车间原材料收发存明细表**：分厂多发数：期初 / 当月领用 / 当月结转 / 盘盈亏 + 半成品（递归 BOM）（2026-11 · 5,009 行）
- **⑤ 半成品明细表**：车间半成品（typeid=11）明细，制费列恒为 `fee×0.5`，顶部可添加制费（2026-11 · 761 行）

### 5 张表一览

| # | 卡片 / 报表 | 路由（/Fortoo/CostOperation/EndofperiodList/…） | 前端组件（src/view/cwgl/…） | 后端接口（/api/fortoo/cfbalancedata/…） | 主取数 typeid | 权限码 |
| --- | --- | --- | --- | --- | --- | --- |
| ① | 产成品收发存明细表 | `EndofperiodProduct` | `endofperiod-product` | `productlist` / `productlistexport` / `getproductfee` / `allocatefee` | 0,1,2,3,13,17,18 | 32032 |
| ② | 原材料收发存明细表 | `EndofperiodStock` | `endofperiod-stock` | `stocklist` / `stocklistexport` / `updateprice` | 3,4,5,6,7,8,12,13,14,15,16 | 32033 |
| ③ | 分车间产成品收发汇总表 | `EndofperiodFactoryProduct` | `endofperiod-factoryproduct` | `factoryproductlist` / `factoryproductlistexport` | 1(外协验收), 10 | 32034 |
| ④ | 分车间原材料收发存明细表 | `EndofperiodFactoryStock` | `endofperiod-factorystock` | `factorystocklist` / `factorystocklistexport` | 6,7,8,9,38 + BOM | 32035 |
| ⑤ | 半成品明细表 | `EndofperiodProductSemis` | `endofperiod-semis` | `semislist` / `semislistexport` / `getsemisfee` / `addsemisfee` | 11（+36 制费） | 32036 |

菜单：`S_SysMenu` 267「期初期末数据」→ 页面 `cwgl/endofperiod-new/index.vue`（导航卡片页，仅在本菜单路径下显示 5 张卡片，其余路径渲染 `<router-view>`）。 5 个子页面是 `hidden: true` 的隐藏路由，权限码 32032~32036，按钮权限统一为 query / reset / export。老系统对应 `haituo-saas-new/MonitorManager/Fortoo/CostOperation/Endofperiod*.aspx`。

### 数据流

1. **业务单据**：扫码入库 / 外协验收 / 月度发货 / 改制 / 领料 / 采购验收 / 盘库 / 报废 / 退料…
2. **月结 GoodsStockJZ()**：每月 1 号 02:00 写入 `CF_BalanceData`（FTime=上月）
3. **CF_BalanceData**：凭证式台账：月份 + typeid + remark + goodsid/factoryid + zsl + 料/费单价
4. **5 张报表 SQL**：`CfBalanceDataRepo` 按 FTime + typeid 透视 / 加权平均 / 递归 BOM

## 1. 数据底座：`CF_BalanceData`

### 1.1 表结构（用到的列）

| 列 | 含义 | 说明 |
| --- | --- | --- |
| FTime | 月份 `yyyy-MM` | 一行只属于某个月；期末行写进「下个月」 |
| typeid | 业务类型 | 见 1.2 字典；**所有报表口径都靠它区分** |
| remark | 来源 / 细分类 | 同 typeid 再细分：`成品入库` / `外协验收` / `月度发货` / `系统改制` / `销售退货` / `上月结余` / `均摊制费` … |
| goodsid | 货品 ID → `l_goods.fid` | 制费/均摊类行 goodsid = 0 |
| factoryid / facname | 分厂 / 车间 → `a_factory.fid/fname` | 2、3 = 海拓A/B车间；40 = 广德；4 = 仓库 |
| zsl | 数量 | 可正可负（盘亏为负） |
| Goodsfee | 物料（未税）单价 | 月结按加权平均回填 |
| fee | 制费单价 | 月结先写「工价类」初值，均摊后按 `ManuPrice` 重算 |
| FCostPrice / ManuPrice | 货品成本价 / 工价基准 | 取自 `l_goods.FCostPrice / l_goods.MaunPrice`，均摊制费时当权重 |
| pid | 分组件父项 | 分组件拆行时使用 |

### 1.2 typeid 字典（月结写入，2026-11 实测 remark 一并列出）

> **SQL 里的月份已实例化为 2026-11（可直接复制去查这个月）：** `@startmon` → `'2026-11'`（被结转的月，绝大多数行的 `FTime`）· `@endmon` → `'2026-12'`（下月，写期初用）· `@starttime` → `'2026-11-01'` · `@endtime` → `'2026-12-01'`； ③④ 两张分车间表的 `@smon` → `'2026-10'`、`@mon` → `'2026-11'`。
>
> 换月份：全局替换 `2026-11` → 目标月、`2026-12` → 次月、`2026-11-01` → 目标月 1 号、`2026-12-01` → 次月 1 号、`2026-10` → 目标月上月。页面写操作（均摊制费 / 添加制费）里的 `@zf`、`@fczf`、`@gdzf`、`@zzf`… 是页面入参 / C# 中间值，不是月份参数，仍保留占位。
>
> **已实测能否直接跑（saas-test，2026-11）：**把每段 `INSERT INTO …` 头去掉当 `SELECT` 跑，24 段里 15 段行数与库里 2026-11 的 `typeid + remark` 行数**完全一致**；其余差异均可解释： `typeid=5` 两段 812+5=817；`typeid=1` 外协验收 1503 + 分组件 146 = 1649；期初两段写的是下月（`qmclsql` 5367 = 2026-12 的 typeid=8 ✓；`jcsql` 3860 比 2026-12 的 3863 少 3 行 = §9.5 那 3 个被均摊 `gxsql` 写了期初、而 `jcsql` 口径净量为 0 的货品）；另有 3 段（fzjsql 466/461、wxyssql 841/912、bcpsql 1054/761）因**源单据事后变动**（月结是时点快照）而不同； `dfssql`（typeid=9）在 PG 上会报 `taxprice` 列名歧义（`c_factorygoods` 与 `l_goods` 都有该列），加 `l.` 前缀后可跑（2600 行 vs 库里 2656）。 **想核对已落库数据，直接查 `CF_BalanceData where FTime='2026-11'`。**

| typeid | remark | 含义 | 取数来源（`TimingTaskService.GoodsStockJZ`） | 出现在哪张表 |
| --- | --- | --- | --- | --- |
| 0 | 上月结余 | **产成品期初**（写进下个月） | 月结 `jcsql`：`(0,1,18) − (2,17) + 3销售退货 − 3系统改制`，净量 > 0 才写 | ①③ |
| 1 | 成品入库 | 车间产成品入库 | `a_codescanrecord`（fstatus=11，factoryid 2/3/47） | ① |
| 1 | 外协验收 | 分厂产成品验收 | `c_factorydetail`（traderid>4 且 ≠47）+ 分组件拆 BOM 子件行 | ①③ |
| 2 | 月度发货 / 月度发货分组件 | 成品销售出库 | `a_billsalesdetail`（cktime∈月，l.typeid=12，num>0）；分组件按 jhsl 比例拆 | ① |
| 3 | 系统改制 | 产品改制出库 | `F_GoodsChangeDetail`（ftype in 5,6） | ①② |
| 3 | 销售退货 | 销售退回（正数） | `a_billsalesdetail`（num<0）→ `SUM(-Num)` | ①② |
| 4 | 生产退料 | 历史单据（仅 2024-01~06，608 行） | 老月结逻辑；现月结已不写 | ②（`tl*` 列，页面不用） |
| 5 | 原材料采购 | 采购验收入库 | `p_ordercheckdetail`（cid<>−1、l.typeid<>19）+ 分厂验收当采购（`c_factorydetail`，l.typeid=19）；分厂验收行 remark 也是「原材料采购」 | ② |
| 6 | 本月领料 | 生产领料 | `c_Warehousingdetail` + `c_Warehousing` + `c_draw`（`code not like '%划拨'`） | ②④ |
| 7 | 其他出库 | 其他出库 | `p_outcheck` / `p_outcheckdetail`（FStatus=1） | ②④ |
| 8 | 上月结余 | **原材料期初**（写进下个月） | 月结 `qmclsql`：`(8,5,12,15) − 6 − 7 − 16`，净量 > 0 才写 | ②（驱动集） |
| 9 | 多发数结转 | 厂区多发数余额（分厂口径） | `c_factorygoods`（`sl>0`，ROUND 2 位）→ 按 traderid 落到分厂 | ④（期初/结转） |
| 10 | 外协半成品 | 分厂「未回」产成品 | `c_drawdetail`+`c_draw`：`sl − 已验收 > 0` | ③④ |
| 11 | 车间半成品 | 车间在制半成品 | `a_contractorderdetail`（fstatus=1，userdef14∈1,4，FinProdPID 空/0，jhsl>fhzjsl，xdsl>jcnum）→ factoryid 3 / 2 | ⑤（+④半成品） |
| 12 | 非采购入库 / 分厂退多发数 | 非采购入库 + 分厂退料 | `p_ordercheckdetail`（cid=−1）；`F_CstReturnDetail`（流程 2054 已审） | ② |
| 13 | 月度发货非成品 | 非成品（13/14 类）销售出库 | `a_billsalesdetail`（l.typeid<>12，num>0） | ①② |
| 14 | 分厂补料 | 分厂补料出库 | `p_outcheck` / `p_outcheckdetail` | ②（驱动集） |
| 15 | 盘盈盘亏 | 非成品盘盈盘亏 | `F_CstInventoryDetail`（流程 2055，l.typeid<>12） | ② |
| 16 | 报废 | 非成品报废 | `F_PaymentScrap`（流程 2064，l.typeid<>12） | ② |
| 17 | 报废 | 成品报废 | `F_PaymentScrap`（流程 2064，l.typeid=12） | ① |
| 18 | 成品盘盈盘亏 | 成品盘盈盘亏 | `F_CstInventoryDetail`（流程 2067，l.typeid=12） | ① |
| 32 | 均摊制费 | 广德加工费 | 产成品页「点击均摊」写（goodsid=0, zsl=1, FCostPrice=值） | ①顶部费用 / 均摊 |
| 33 | 改制物料费 | 改制物料费 | `F_GoodsChangeRequired` → `Σ(AcualNum × l.taxprice)` | ①顶部费用 |
| 34 | 均摊制费 | 车间加工费 | 产成品页「点击均摊」写 | ①顶部费用 / 均摊 |
| 35 | 均摊制费 | 分车间加工费 | 产成品页「点击均摊」写 | ①顶部费用 / 均摊 |
| 36 | 半成品制费 | 半成品加工费 | 半成品页「点击添加」写（先删后插，goodsid=0, zsl=1） | ⑤顶部 |
| 38 | 原材料盘库 / 无多发数盘亏 | 分厂原材料盘盈盘亏 | **本仓库无写入点**；实测只有 2026-10 有 2,535 行（facname 带「盘:…」前缀，像一次性脚本/外部写入） | ④ |

#### 上月结余 · 产成品期初（写入下月 FTime='2026-12'）

> 公式：`(0,1,18) − (2,17) + 3销售退货 − 3系统改制`，**净量 > 0 才写**；单价 wlfee/fee 用同样口径的加权平均。写完后再由 `upqmzf` 用当月 (0,1) 加权价覆盖一次（见 §1.3 末「回写语句」）。

**jcsql · 产成品期初行（FTime='2026-12'，TimingTaskService 650~661）**（TimingTaskService.cs:650）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-12' as mon,l.fid,
    coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0) as lastsl,3,'海拓A车间',
    l.FCostPrice,l.MaunPrice,
    case when coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)=0 then 0 else (coalesce(t1.wlfee,0)-coalesce(t2.wlfee,0)+coalesce(t3.wlfee,0)-coalesce(t4.wlfee,0))/(coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)) end as wlfee,
    case when coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)=0 then 0 else (coalesce(t1.fee,0)-coalesce(t2.fee,0)+coalesce(t3.fee,0)-coalesce(t4.fee,0))/(coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)) end as fee,
    '上月结余',0
FROM l_goods l
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (0,1,18) group by goodsid) t1 on t1.goodsid=l.fid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (2,17) group by goodsid) t2 on l.fid=t2.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (3)and remark='销售退货' group by goodsid) t3 on l.fid=t3.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (3)and remark='系统改制' group by goodsid) t4 on l.fid=t4.goodsid
WHERE coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0) >0
```

**upchzf · 期初生成前，先回写 2/3/10/11/17/18 的 fee/Goodsfee**（TimingTaskService.cs:646）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid in (2,3,10,11,17,18) AND c.ftime='2026-11' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

**upqmzf · 期初生成后，回写下月 typeid=0 的单价**（TimingTaskService.cs:679）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid=0 AND c.ftime='2026-12' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

#### 成品入库 / 外协验收（产成品入库两条来源）

> 「成品入库」来自车间扫码（`a_codescanrecord.fstatus=11`、factoryid 2/3/47）；「外协验收」来自分厂验收（`c_factorydetail`、`traderid>4` 且 ≠47、l.typeid≠19）。成品入库的 `Goodsfee = l.taxprice − l.bomwlf`、`fee = l.MaunPrice − l.bomzf`（先按 BOM 扣掉子件料本/制费）；外协验收按验收单价（`c.Price/(100+taxrate)*100`）与 `l.taxprice + c.wlf` 算。分组件会在随后拆 BOM 生成子件行（`xlsql`，带 `pid`）。

**cpsql · 成品入库（remark='成品入库'）**（TimingTaskService.cs:419）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
(
  SELECT '2026-11' as mon, a.goodsid,sum(e.sl)zsl,f.fid,f.fname,l.FCostPrice,l.MaunPrice-l.bomzf,
      l.taxprice-l.bomwlf as goodfee,l.MaunPrice-l.bomzf as fee,'成品入库' as remark,1 as typeid
  FROM a_codescanrecord s
  LEFT JOIN a_contractorderewm e on s.fcode=e.fcode
  LEFT JOIN a_contractorderdetail a on e.cid=a.fid
  LEFT JOIN l_goods l on a.goodsid=l.fid
  LEFT JOIN a_factory f on e.factoryid=f.fid
  WHERE s.fstatus=11 and e.factoryid in (2,3,47) and s.creatime>='2026-11-01' and s.creatime<'2026-12-01'
  GROUP BY a.goodsid,f.fid,f.fname,l.FCostPrice,l.MaunPrice,l.taxprice,l.bomwlf,l.bomzf
)
```

**wxsql · 外协验收（remark='外协验收'）**（TimingTaskService.cs:439）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', a.goodsid,sum(c.Num) as zsl,f.fid,f.fname,l.FCostPrice,
    sum(c.Num*c.Price/(100+c.taxrate)*100)/sum(c.Num),sum((l.taxprice+coalesce(c.wlf,0))*c.Num)/sum(c.Num) as goodfee,
    sum(c.Num*c.Price/(100+c.taxrate)*100)/sum(c.Num) as fee,'外协验收' as remark,1
FROM c_factorydetail c
LEFT JOIN a_contractorderdetail a on c.cid=a.fid
LEFT JOIN a_factory f on c.traderid=f.FID
LEFT JOIN l_goods l on a.goodsid=l.FID
WHERE c.ftime>='2026-11-01' and c.ftime<'2026-12-01' and c.traderid>4 and c.traderid<>47 and l.typeid<>19
GROUP BY a.goodsid,l.FCostPrice,l.MaunPrice,l.taxprice,f.fid,f.fname,l.bomwlf,l.bomzf
```

**fzjzfsql · 外协验收里「需拆 BOM」的父项（用于分组件轮询分摊制费，只读查询）**（TimingTaskService.cs:459）

```sql
SELECT c.*,l.MaunPrice-l.bomzf as zzf,l.taxprice-l.bomwlf as wlf
FROM CF_BalanceData c
LEFT JOIN l_goods l on c.goodsid=l.fid
WHERE c.typeid=1 and c.remark='外协验收' and c.FTime='2026-11' and c.goodsid in (select pid from ( select b.pid,sum(case when l.typeid=12 then 1 else 0 end) as cpsl,sum(case when l.typeid<>12 then 1 else 0 end) as yclsl from l_goodbom b left join l_goods l on b.goodsid=l.fid GROUP BY b.pid)t where cpsl>0 )
```

**upsql · 分组件：更新「总组件（父项）」的制费（{0}=dr.zzf/zzf×jgfee，其中 jgfee=dr.fee×dr.zsl；{1}=dr.wlf；{2}=dr.fid）**（TimingTaskService.cs:490）

```sql
update CF_BalanceData set ManuPrice={0},fee={0},Goodsfee={1} where fid='{2}'
```

**xlsql · 分组件：轮询插入「子件」行（pid=父项 fid；{0}=startmon {1}=bdr.fid {2}=bdr.zsl {3}=dr.factoryid {4}=dr.facname {5}=bdr.FCostPrice {6}={8}=bdr.zf/zzf×jgfee {7}=bdr.yclf {9}='外协验收' {10}=1 {11}=dr.fid）**（TimingTaskService.cs:495）

```sql
insert into CF_BalanceData (FTime,goodsid,zsl,factoryid,facname,FCostPrice,ManuPrice,Goodsfee,fee,remark,typeid,pid) values ('{0}',{1},{2},{3},'{4}',{5},{6},{7},{8},'{9}',{10},{11})
```

#### 月度发货 / 月度发货分组件（成品销售出库）

> 「月度发货」= `a_billsalesdetail`（`a_billsales.cktime` 落在月内、l.typeid=12、num>0），单价 `Goodsfee=l.taxprice−l.bomwlf`、`fee=l.MaunPrice−l.bomzf`；「月度发货分组件」按 `jhsl` 比例把数量拆到子件（两段 UNION：`c2.jhsl/c.jhsl` 与 `c3.jhsl/c2.jhsl`）。

**cksql · 月度发货（remark='月度发货'）**（TimingTaskService.cs:503）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon, c.goodsid,SUM(d.Num) as zsl,3 as sew,'海拓A车间' ss,l.FCostPrice,l.MaunPrice-l.bomzf,
    l.taxprice-l.bomwlf sx,l.MaunPrice-l.bomzf as fee,'月度发货' sse,2 as remark
FROM a_billsalesdetail d
LEFT JOIN a_billsales a on d.fcode=a.fcode
LEFT JOIN a_contractorderdetail c on d.Cid=c.FID
LEFT JOIN l_goods l on c.goodsid=l.fid
WHERE a.cktime>='2026-11-01' and a.cktime<'2026-12-01' and l.typeid=12 and d.num>0
GROUP BY c.goodsid,l.FCostPrice,l.MaunPrice,l.taxprice,l.bomwlf,l.bomzf
```

**fzjsql · 月度发货分组件（remark='月度发货分组件'）**（TimingTaskService.cs:523）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon,t.goodsid,sum(sl) as zsl,3,'海拓A车间',l.FCostPrice,l.MaunPrice-l.bomzf,
    l.taxprice-l.bomwlf as goodfee,l.MaunPrice-l.bomzf as fee,'月度发货分组件',2
FROM ( select c2.jhsl/c.jhsl*d.num as sl,c2.goodsid FROM a_billsalesdetail d left join a_billsales a on d.fcode=a.fcode left join a_contractorderdetail c on d.Cid=c.FID left join a_contractorderdetail c2 on c.fid=c2.FinProdPID left join l_goods l on c.goodsid=l.fid where a.cktime>='2026-11-01' and a.cktime<'2026-12-01' and l.typeid=12 and d.num>0 and c2.FinProdPID>0 and c.jhsl*d.num<>0 UNION all select c3.jhsl/c2.jhsl*d.num as sl,c3.goodsid FROM a_billsalesdetail d left join a_billsales a on d.fcode=a.fcode left join a_contractorderdetail c on d.Cid=c.FID left join a_contractorderdetail c2 on c.fid=c2.FinProdPID left join a_contractorderdetail c3 on c2.fid=c3.FinProdPID left join l_goods l on c.goodsid=l.fid where a.cktime>='2026-11-01' and a.cktime<'2026-12-01' and l.typeid=12 and d.num>0 and c3.FinProdPID>0 and c2.jhsl*d.num<>0)t
LEFT JOIN l_goods l on t.goodsid=l.FID
GROUP BY t.goodsid,l.code,l.name,l.specs,l.FCostPrice,l.MaunPrice,l.taxprice,l.bomwlf,l.bomzf
```

#### 销售退货 / 系统改制

> 「销售退货」取 `d.num<0` 并 `SUM(-d.Num)` 转正数；「系统改制」来自 `F_GoodsChangeDetail`（`ftype in (5,6)`）。非成品（l.typeid≠12）的销售退货成本随后用原料加权价 `thsqlyl` 覆盖 Goodsfee。

**thsql · 销售退货（remark='销售退货'）**（TimingTaskService.cs:573）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon, c.goodsid,SUM(-d.Num) as zsl,3 as sew,'海拓A车间' ss,l.FCostPrice,l.MaunPrice-l.bomzf,
    l.taxprice-l.bomwlf sx,l.MaunPrice-l.bomzf as fee,'销售退货' sse,3 as remark
FROM a_billsalesdetail d
LEFT JOIN a_billsales a on d.fcode=a.fcode
LEFT JOIN a_contractorderdetail c on d.Cid=c.FID
LEFT JOIN l_goods l on c.goodsid=l.fid
WHERE a.cktime>='2026-11-01' and a.cktime<'2026-12-01' and d.num<0
GROUP BY c.goodsid,l.FCostPrice,l.MaunPrice,l.taxprice,l.bomwlf ,l.bomzf
```

**gzsql · 系统改制（remark='系统改制'）**（TimingTaskService.cs:593）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon,fgoodsid,sum(Fnum) as zsl,3,'海拓A车间',l.fcostprice,l.MaunPrice-l.bomzf,
    l.taxprice-l.bomwlf as wlfee,l.MaunPrice as fee,'系统改制',3
FROM F_GoodsChangeDetail c
LEFT JOIN l_goods l on c.fgoodsid=l.fid
WHERE c.ftype in (5,6) and FCreatetime>='2026-11-01' and FCreatetime<'2026-12-01' and fgoodsid>0
GROUP BY fgoodsid,l.fcostprice,l.MaunPrice,l.taxprice,l.bomwlf,l.bomzf
```

**thsqlyl · 非成品销售退货：Goodsfee 改为当月 (5,12,8) 加权平均**（TimingTaskService.cs:683）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as Goodsfee from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=3 and a.remark='销售退货' and a.goodsid in (select c.goodsid from CF_BalanceData c left join l_goods l on c.goodsid=l.fid where c.typeid=3 and c.remark='销售退货' and l.typeid<>12 and c.ftime='2026-11')
```

#### 4 生产退料（历史，现月结不写）

> 表里还有 608 行 `typeid=4`（仅 2024-01~2024-06，remark='生产退料'），**现月结里没有写入语句**；② 原材料页 SQL 仍返回 `tlsl/tljg/tlje`，但页面/导出都用不到（采购退货列写死 0）。

> *（本 typeid 无写入 SQL）*

#### 原材料采购（两条来源）

> ① 采购验收 `p_ordercheckdetail`（cid≠−1、l.typeid≠19、zfz=0）：`Goodsfee = Σ(num×o.taxprice)/Σnum`（l.typeid in 20,21 的客供类取 0）；② 分厂验收当作采购（`c_factorydetail`、l.typeid=19）：`Goodsfee = l.taxprice + 验收费`。

**ycldh · 原材料采购（采购验收）**（TimingTaskService.cs:150）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', p.goodsid,sum(num) as sl,4,'仓库',
    case when l.typeid in (20,21) then case when sum(p.num)=0 then 0 else coalesce(sum(p.num*o.taxprice)/sum(p.num),0) end else coalesce(cast(l.FCostprice as float),0) end,
    0,
    case when l.typeid in (20,21) then 0 else case when sum(p.num)=0 then 0 else coalesce(sum(p.num*o.taxprice)/sum(p.num),0)end end,
    0,'原材料采购',5
FROM p_ordercheckdetail p
LEFT JOIN p_orderdetail o on p.cid=o.fid
LEFT JOIN l_goods l on p.goodsid=l.fid
WHERE p.SHTime>='2026-11-01' and p.SHTime<'2026-12-01' and p.cid<>-1 and l.typeid<>19 and coalesce(p.zfz,0)<>1 and coalesce(p.zfz,0)=0
GROUP BY p.goodsid,l.FCostprice,l.taxprice,l.typeid
```

**fcgdhn · 分厂验收当采购（l.typeid=19，remark 也是 '原材料采购'）**（TimingTaskService.cs:166）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', a.goodsid,sum(c.Num) as zsl,f.fid,f.fname,l.FCostPrice,
    sum(c.Num*c.Price/(100+c.taxrate)*100)/sum(c.Num),
    l.taxprice+sum(c.Num*c.Price/(100+c.taxrate)*100)/sum(c.Num) as goodfee,0 as fee,'原材料采购' as remark,5
FROM c_factorydetail c
LEFT JOIN a_contractorderdetail a on c.cid=a.fid
LEFT JOIN a_factory f on c.traderid=f.FID
LEFT JOIN l_goods l on a.goodsid=l.FID
WHERE c.ftime>='2026-11-01' and c.ftime<'2026-12-01' and c.traderid<>4 and l.typeid=19
GROUP BY a.goodsid,l.FCostPrice,l.MaunPrice,l.taxprice,f.fid,f.fname,l.bomwlf,l.bomzf
```

#### 本月领料

> 领料单 `c_Warehousingdetail` + `c_Warehousing` + `c_draw`（分厂/车间）→ `a_factory` 落 factoryid；剔除 `code like '%划拨'`。此时 `fee=0`、`Goodsfee=l.taxprice`，随后由 `upcksql` 按 (5,12,8) 加权价覆盖 → 见「回写语句」。

**llsql · 本月领料（remark='本月领料'）**（TimingTaskService.cs:233）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',c.goodsid,SUM(c.sl) as zsl,f.FID,f.FName,l.FCostPrice,0,l.taxprice,0,'本月领料',6
FROM c_Warehousingdetail c
LEFT JOIN c_Warehousing w on c.code=w.FCode
LEFT JOIN c_draw d on w.pcode=d.fcode
LEFT JOIN a_factory f on d.traderid=f.FID
LEFT JOIN l_goods l on c.goodsid=l.FID
WHERE w.Creatime>='2026-11-01' and w.Creatime<'2026-12-01' and c.code not like '%划拨'
GROUP BY c.goodsid,f.FName,f.FID,l.FCostPrice,l.taxprice
```

#### 其他出库

> `p_outcheck` + `p_outcheckdetail`（`FStatus=1`）。与 6 合并进 ② 的「生产领料」列。

**llcksql · 其他出库（remark='其他出库'）**（TimingTaskService.cs:254）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',d.goodsid,sum(d.num) as zsl,f.FID,f.FName,l.FCostPrice,0,l.taxprice,0,'其他出库',7
FROM p_outcheck p
LEFT JOIN p_outcheckdetail d on p.uuid=d.puuid
LEFT JOIN l_goods l on d.goodsid=l.fid
LEFT JOIN a_factory f on p.factoryid=f.FID
WHERE 1=1 and d.FStatus=1 and d.shtime>='2026-11-01' and d.shtime<'2026-12-01'
GROUP BY f.FName,f.FID,d.goodsid,l.FCostPrice,l.taxprice
```

#### 上月结余 · 原材料期初（写入下月 FTime='2026-12'）

> 公式：`(8,5,12,15) − 6 − 7 − 16`，**净量 > 0 才写**；单价用 (8,5,12,15) 的 `Σ(zsl×价)/Σzsl`（`wlfee` 写进 Goodsfee，fee 写 0）。写完由 `upcksql1` 再把下月 8 的单价覆盖为当月 (5,12,8) 加权价。

**qmclsql · 原材料期末 → 下月 typeid=8（TimingTaskService 355~367）**（TimingTaskService.cs:355）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-12' as mon,t1.goodsid,t1.total-coalesce(t2.total,0)-coalesce(t3.total,0)-coalesce(t4.total,0) as lastsl,
    0,'仓库',l.FCostPrice,0,
    case when t1.total-coalesce(t2.total,0)-coalesce(t3.total,0)-coalesce(t4.total,0)=0 then 0 else (t1.wlfee-coalesce(t2.wlfee,0)-coalesce(t3.wlfee,0)-coalesce(t4.wlfee,0))/(t1.total-coalesce(t2.total,0)-coalesce(t3.total,0)-coalesce(t4.total,0)) end,
    0,'上月结余',8
FROM ( select goodsid,SUM(zsl) as total,case sum(zsl) when 0 then 0 else SUM(zsl*fee)/sum(zsl) end as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (8,5,12,15) group by goodsid) t1
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee)/sum(zsl) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (6) group by goodsid) t2 on t1.goodsid=t2.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee)/sum(zsl) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (7) group by goodsid) t3 on t1.goodsid=t3.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee)/sum(zsl) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (16) group by goodsid) t4 on t1.goodsid=t4.goodsid
LEFT JOIN l_goods l on t1.goodsid=l.fid
```

**upcksql1 · 回写下月 typeid=8 的单价 = 当月 (5,12,8) Σ(zsl×价)/Σzsl**（TimingTaskService.cs:383）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN ( select goodsid,Goodsfee/zsl as Goodsfee from (select goodsid,sum(zsl*Goodsfee) Goodsfee,sum(zsl) as zsl from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)a where zsl<>0) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-12' and a.typeid=8 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)
```

#### 多发数结转（分厂多发数余额）

> `c_factorygoods.sl`（ROUND 2 位，>0）按 `traderid → a_factory` 落分厂。④ 分车间原材料页的「原材料期初库存 / 当月结转」就取它（CUR 月 / 上月）。

**dfssql · 多发数结转（remark='多发数结转'）**（TimingTaskService.cs:691）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',v.goodsid,ROUND(CAST(v.sl AS numeric), 2) as sl,v.traderid,a.FName,FCostPrice,0,taxprice,0,'多发数结转',
    9
FROM c_factorygoods v
LEFT JOIN l_goods l on v.goodsid=l.FID
LEFT JOIN a_factory a on v.traderid=a.FID
WHERE 1=1 and ROUND(CAST(v.sl AS numeric), 2)>0
```

#### 外协半成品（分厂「未回」产成品）

> `c_drawdetail.sl − 已验收(getsl) > 0` 且 `traderid>4`，逐行落分厂 → ③ 分车间产成品页的「上月未回 / 期末未回」。

**wxyssql · 外协半成品（remark='外协半成品'）**（TimingTaskService.cs:710）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',a.goodsid,c.sl-COALESCE(getsl,0) as wwc,d.traderid,f.fname ,l.FCostPrice,l.MaunPrice,
    l.taxprice as goodfee,l.MaunPrice as fee,'外协半成品',10
FROM c_drawdetail c
LEFT JOIN c_draw d on c.FCode=d.FCode
LEFT JOIN a_contractorderdetail a on a.fid=c.cid
LEFT JOIN l_goods l on l.FID=a.goodsid
LEFT JOIN a_factory f on d.traderid=f.fid
WHERE 1=1 and c.sl-COALESCE(getsl,0)>0 and d.traderid>4
```

#### 车间半成品

> `a_contractorderdetail`：`fstatus=1`、`userdef14 in ('1','4')`、`FinProdPID` 空/0、`jhsl>fhzjsl`、`xdsl>jcnum`；数量 = `xdsl − jcnum`；userdef14=1 → 车间 3（海拓A），否则 2（海拓B）。⑤ 半成品明细表就是它。

**bcpsql · 车间半成品（remark='车间半成品'）**（TimingTaskService.cs:731）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',a.goodsid,a.xdsl-coalesce(a.jcnum,0),case when a.userdef14='1' then 3 else 2 end ,
    case when a.userdef14='1' then '海拓A车间' else '海拓B车间' end ,l.FCostPrice,l.MaunPrice,l.taxprice as goodfee,
    l.MaunPrice as fee,'车间半成品',11
FROM a_contractorderdetail a
LEFT JOIN a_contractorder b on a.sorderid=b.orderid
LEFT JOIN l_goods l on l.FID=a.goodsid
WHERE b.fstatus=1 and a.userdef14 in ('1','4') and (a.FinProdPID is null or a.FinProdPID=0) and a.jhsl>coalesce(a.fhzjsl,0) and a.xdsl>coalesce(a.jcnum,0)
```

#### 非采购入库 / 分厂退多发数

> 两条：`p_ordercheckdetail cid=-1`（「非采购入库」）；`F_CstReturnDetail` + `FlowRecord FObjectID=2054 FState=2`（「分厂退多发数」）。写完由 3 段 update 回填单价（期初 8 → 采购 5 → l_goods.taxprice）。

**fcgdh · 非采购入库（remark='非采购入库'）**（TimingTaskService.cs:187）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', goodsid,sum(num) as sl,4,'仓库',coalesce(cast(l.FCostprice as float),0),0,
    coalesce(cast(l.taxprice as float),0),0,'非采购入库',12
FROM p_ordercheckdetail p
LEFT JOIN l_goods l on p.goodsid=l.fid
WHERE p.shtime>='2026-11-01' and p.shtime<'2026-12-01' and p.cid=-1
GROUP BY goodsid,l.FCostprice,l.taxprice
```

**dfstlsql · 分厂退多发数（remark='分厂退多发数'，流程 2054）**（TimingTaskService.cs:203）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',l.fid,a.hcnum,0,'仓库',coalesce(cast(l.FCostprice as float),0),0,
    coalesce(cast(l.taxprice as float),0),0,'分厂退多发数',12
FROM F_CstReturnDetail a
LEFT JOIN F_FlowRecord b ON a.PID = b.FDetailID AND b.FObjectID = 2054
LEFT JOIN l_goods l on a.rawmaterial=l.FID
WHERE b.FFinishTime IS NOT NULL AND b.FState = 2 and to_char(b.FFinishTime, 'YYYY-MM-DD')>='2026-11-01' and to_char(b.FFinishTime, 'YYYY-MM-DD')<'2026-12-01'
```

**fcgdh2 · 回填单价 ①：先取期初(8)**（TimingTaskService.cs:223）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,Goodsfee from CF_BalanceData where ftime='2026-11' and typeid=8) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=8 and zsl<>0)
```

**fcgdh3 · 回填单价 ②：没有期初 → 取采购(5)**（TimingTaskService.cs:226）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,Goodsfee from CF_BalanceData where ftime='2026-11' and typeid=5) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=5) and a.goodsid not in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=8 and zsl<>0)
```

**fcgdh4 · 回填单价 ③：都没有 → l_goods.taxprice**（TimingTaskService.cs:229）

```sql
update CF_BalanceData tgt set Goodsfee=coalesce(l.taxprice,0)
FROM CF_BalanceData a
LEFT JOIN l_goods l on a.goodsid=l.fid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.Goodsfee=0
```

#### 月度发货非成品（l.typeid≠12）

> `a_billsalesdetail`（cktime 在月内、l.typeid≠12、num>0）；`Goodsfee = coalesce(l.taxprice,0)`、`fee = l.MaunPrice`，随后 `xssqlyl` 把成本改成原料加权价。① 产成品页会以「额外 UNION 行」把它显示出来（4 列重复）。

**ckfcpsql · 月度发货非成品（remark='月度发货非成品'）**（TimingTaskService.cs:553）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon, c.goodsid,SUM(d.Num) as zsl,4 as sew,'海拓包装' ss,l.FCostPrice,l.MaunPrice,
    coalesce(l.taxprice,0) sx,l.MaunPrice as fee,'月度发货非成品' sse,13 as remark
FROM a_billsalesdetail d
LEFT JOIN a_billsales a on d.fcode=a.fcode
LEFT JOIN a_contractorderdetail c on d.Cid=c.FID
LEFT JOIN l_goods l on c.goodsid=l.fid
WHERE a.cktime>='2026-11-01' and a.cktime<'2026-12-01' and l.typeid<>12 and d.num>0
GROUP BY c.goodsid,l.FCostPrice,l.MaunPrice,coalesce(l.taxprice,0)
```

**xssqlyl · 非成品销售成本：Goodsfee 改为当月 (5,12,8) 加权平均**（TimingTaskService.cs:687）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as Goodsfee from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=13 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)
```

#### 分厂补料

> `p_outcheck`（`lx=2`）+ detail（`FStatus=1`）。

**fcblsql · 分厂补料（remark='分厂补料'）**（TimingTaskService.cs:273）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',d.goodsid,sum(d.num) as zsl,f.FID,f.FName,l.FCostPrice,0,l.taxprice,0,'分厂补料',14
FROM p_outcheck p
LEFT JOIN p_outcheckdetail d on p.uuid=d.puuid
LEFT JOIN l_goods l on d.goodsid=l.fid
LEFT JOIN a_factory f on p.factoryid=f.FID
WHERE 1=1 and d.FStatus=1 and p.lx=2 and d.shtime>='2026-11-01' and d.shtime<'2026-12-01'
GROUP BY f.FName,f.FID,d.goodsid,l.FCostPrice,l.taxprice
```

#### 盘盈盘亏（非成品）

> `F_CstInventoryDetail` + `FlowRecord FObjectID=2055 FState=2`，`l.typeid<>12`；数量 `SUM(hcnum)`，`Goodsfee = l.PurchaseQty`（取文本 btrim 转 float）。

**pkdsql · 盘盈盘亏（remark='盘盈盘亏'，流程 2055）**（TimingTaskService.cs:292）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11',cppk.goodsid, SUM(cppk.num) as pksl,0,'仓库',
    coalesce(cast(NULLIF(btrim(PurchaseQty::text),'') as float),0),0,coalesce(cast(taxprice as float),0),0,'盘盈盘亏',15
FROM ( SELECT fcid.FID, fcid.rawmaterial as goodsid, hcnum as num,l.PurchaseQty,l.taxprice FROM F_CstInventoryDetail fcid LEFT JOIN F_CstInventoryApply fci on fcid.PID = fci.FID LEFT JOIN F_FlowRecord fr on fr.FDetailID = fci.FID and fr.FObjectID = 2055 left join l_goods l on fcid.rawmaterial=l.fid WHERE fr.FFinishTime is not null and fr.FState = 2 and l.typeid<>12 and fr.FFinishTime>='2026-11-01' and fr.FFinishTime<'2026-12-01' ) cppk
GROUP BY cppk.goodsid,PurchaseQty,taxprice
```

#### 报废（非成品）

> `F_PaymentScrap` + `FlowRecord FObjectID=2064 FState=2`，`l.typeid<>12`；数量 = `a.num`（正数），`Goodsfee = l.taxprice`、`fee = 0`。

**报废 · 非成品（remark='报废'，流程 2064）**（TimingTaskService.cs:316）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', a.GID goodsid,a.num as sl,4,'仓库',coalesce(cast(l.FCostprice as float),0),0,
    coalesce(cast(l.taxprice as float),0),0,'报废',16
FROM F_PaymentScrap a
LEFT JOIN l_goods l on a.gid=l.fid
LEFT JOIN F_FlowRecord b on a.PID = b.FDetailID and b.FObjectID = 2064
WHERE b.FState = 2 and l.typeid<>12 and b.FFinishTime>='2026-11-01' and b.FFinishTime<'2026-12-01'
```

#### 报废（成品 l.typeid=12）

> 同上，但 `l.typeid=12` 且 `fee = l.MaunPrice − l.bomzf`（成品单里带制费）。**⚠ 这一项在「均摊制费」重算下月期初时被漏掉**（见 §9.5）。

**报废 · 成品（remark='报废'，流程 2064）**（TimingTaskService.cs:335）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', a.GID goodsid,a.num as sl,4,'仓库',coalesce(cast(l.FCostprice as float),0),l.MaunPrice-l.bomzf,
    coalesce(cast(l.taxprice as float),0),l.MaunPrice-l.bomzf,'报废',17
FROM F_PaymentScrap a
LEFT JOIN l_goods l on a.gid=l.fid
LEFT JOIN F_FlowRecord b on a.PID = b.FDetailID and b.FObjectID = 2064
WHERE b.FState = 2 and l.typeid=12 and b.FFinishTime>='2026-11-01' and b.FFinishTime<'2026-12-01'
```

#### 成品盘盈盘亏

> `F_CstInventoryDetail` + `FlowRecord FObjectID=2067 FState=2`，`l.typeid=12`，按 `fci.fcreatetime` 落在月内；数量 `hcnum`，`ManuPrice=l.MaunPrice`。

**cppypksql · 成品盘盈盘亏（remark='成品盘盈盘亏'，流程 2067）**（TimingTaskService.cs:626）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11', fcid.rawmaterial as goodsid, hcnum as num, 3,'成品盘库',l.FCostprice,l.MaunPrice,l.taxprice,
    l.MaunPrice,'成品盘盈盘亏',18
FROM F_CstInventoryDetail fcid
LEFT JOIN l_goods l on fcid.rawmaterial=l.fid
LEFT JOIN F_CstInventoryApply fci on fcid.PID = fci.FID
LEFT JOIN F_FlowRecord fr on fr.FDetailID = fci.FID and fr.FObjectID = 2067
WHERE fr.FFinishTime is not null and fr.FState = 2 and l.typeid=12 and fci.fcreatetime>='2026-11-01' and fci.fcreatetime<'2026-12-01'
```

#### 33 改制物料费（goodsid=0，zsl=1，FCostPrice=金额）

> `F_GoodsChangeRequired`（`fpid` 属于当月 ftype 5/6 的改制单）→ `Σ(AcualNum × l.taxprice)` 写进 `FCostPrice`；① 顶部「改制物料费」= 这条 + `Σ(zsl×FCostPrice)[typeid=5 且 l.typeid in (20,21)]`。

**gzsqlzf · 改制物料费（remark='改制物料费'）**（TimingTaskService.cs:609）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-11' as mon,0,1,3,'海拓A车间',coalesce(cast(sum(f.AcualNum*l.taxprice) as DECIMAL(18,2)),0) as totalzje,0,0,
    0,'改制物料费',33
FROM F_GoodsChangeRequired f
LEFT JOIN l_goods l on f.FGoodsID=l.FID
WHERE fpid in ( select fid from F_GoodsChangeDetail where ftype in (5,6) and FCreatetime>='2026-11-01' and FCreatetime<'2026-12-01' )
```

#### 32/34/35 均摊制费（ 页面写入 ，不在月结里）· ① 产成品页「点击均摊」

> 接口 `allocatefee`：校验月份 > 2024-06、`zf≠0`； 数值参数仍是占位：`@zf` / `@fczf` / `@gdzf` = 页面输入框的值，`@zzf` / `@zjt` / `@fczzf` / `@totalfczzf` = C# 里算出的中间值（页面不传）。 事务内 ①删旧 ②插 32/34/35 ③算权重 ④分摊 ⑤回写 ⑥**重组下月期初**（⚠ 漏 typeid=17）。全部 SQL 见下方各 SQL 块（`CfBalanceDataRepo.cs`）。

**① 删旧：当月 32 / 34 / 35**（CfBalanceDataRepo.cs:450）

```sql
DELETE FROM CF_BalanceData
WHERE ftime='2026-11' and typeid in (32,34,35)
```

**② 插 34 车间加工费（FCostPrice = 页面传的 zf）**（CfBalanceDataRepo.cs:454）

```sql
INSERT INTO CF_BalanceData (goodsid, typeid, FTime, ManuPrice, zsl, FCostPrice, fee, remark)
VALUES(0,34,'2026-11',0,1,@zf,0,'均摊制费')
```

**② 插 35 分车间加工费（fczf）**（CfBalanceDataRepo.cs:455）

```sql
INSERT INTO CF_BalanceData (goodsid, typeid, FTime, ManuPrice, zsl, FCostPrice, fee, remark)
VALUES(0,35,'2026-11',0,1,@fczf,0,'均摊制费')
```

**② 插 32 广德加工费（gdzf）**（CfBalanceDataRepo.cs:456）

```sql
INSERT INTO CF_BalanceData (goodsid, typeid, FTime, ManuPrice, zsl, FCostPrice, fee, remark)
VALUES(0,32,'2026-11',0,1,@gdzf,0,'均摊制费')
```

**③ 权重 zzf = Σ(zsl×ManuPrice)[成品入库 成品12] + Σ(zsl×ManuPrice)[13 类 13/14/19]**（CfBalanceDataRepo.cs:462）

```sql
SELECT sum(zsl*ManuPrice)+(select sum(zsl*ManuPrice) from CF_BalanceData where typeid=13 and ftime='2026-11' and goodsid in (select fid from l_goods where typeid in (13,14,19))) as zzf
FROM CF_BalanceData
WHERE remark='成品入库' and typeid=1 and ftime='2026-11' and goodsid in (select goodsid from l_goods where typeid=12)
```

**⑤ 车间「成品入库」fee = zjt / zzf × ManuPrice**（CfBalanceDataRepo.cs:469）

```sql
update CF_BalanceData set fee=@zjt/@zzf*ManuPrice
WHERE remark='成品入库' and typeid=1 and ftime='2026-11' and goodsid in (select goodsid from l_goods where typeid=12)
```

**⑤ typeid=13（l.typeid 13,14）fee 同上**（CfBalanceDataRepo.cs:472）

```sql
update CF_BalanceData set fee=@zjt/@zzf*ManuPrice
WHERE typeid=13 and ftime='2026-11'and goodsid in (select fid from l_goods where typeid in (13,14))
```

**⑤ 外协权重 fczzf = Σ(zsl×ManuPrice)[typeid=1、非成品入库、factoryid≠40、成品12]**（CfBalanceDataRepo.cs:476）

```sql
SELECT sum(zsl*ManuPrice) as zzf
FROM CF_BalanceData
WHERE remark<>'成品入库' and typeid=1 and factoryid<>40 and ftime='2026-11' and goodsid in (select fid from l_goods where typeid=12)
```

**⑤ 外协 fee = (fczzf+fczf) / fczzf × ManuPrice（仅 fczf>0）**（CfBalanceDataRepo.cs:482）

```sql
update CF_BalanceData set fee=@totalfczzf/@fczzf*ManuPrice
WHERE remark<>'成品入库'and factoryid<>40 and typeid=1 and ftime='2026-11' and goodsid in (select fid from l_goods where typeid=12)
```

**⑥ 回写 2/3/10/18 的 fee / Goodsfee = 当月 (0,1) 加权**（CfBalanceDataRepo.cs:489）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=t.avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid in (2,3,10,18) AND c.ftime='2026-11' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

**⑦ 删下月 typeid=0**（CfBalanceDataRepo.cs:493）

```sql
DELETE FROM CF_BalanceData
WHERE FTime='2026-12' and typeid=0
```

**⑦ 重写下月期初（上月结余）—— ⚠ 公式里没有 typeid=17 报废**（CfBalanceDataRepo.cs:497）

```sql
INSERT INTO CF_BalanceData (FTime, goodsid, zsl, factoryid, facname, FCostPrice, ManuPrice, Goodsfee, fee, remark, typeid)
SELECT '2026-12' as mon,l.fid,
    coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0) as lastsl,3,'海拓A车间',
    l.FCostPrice,l.MaunPrice,
    case when coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)=0 then 0 else (coalesce(t1.wlfee,0)-coalesce(t2.wlfee,0)+coalesce(t3.wlfee,0)-coalesce(t4.wlfee,0))/(coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)) end as wlfee,
    case when coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)=0 then 0 else (coalesce(t1.fee,0)-coalesce(t2.fee,0)+coalesce(t3.fee,0)-coalesce(t4.fee,0))/(coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0)) end as fee,
    '上月结余',0
FROM l_goods l
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (0,1,18) group by goodsid) t1 on t1.goodsid=l.fid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (2) group by goodsid) t2 on l.fid=t2.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (3)and remark='销售退货' group by goodsid) t3 on l.fid=t3.goodsid
LEFT JOIN ( select goodsid,SUM(zsl) as total,SUM(zsl*fee) as fee,sum(zsl*Goodsfee) as wlfee from CF_BalanceData where FTime='2026-11' and typeid in (3)and remark='系统改制' group by goodsid) t4 on l.fid=t4.goodsid
WHERE coalesce(t1.total,0)-coalesce(t2.total,0)+coalesce(t3.total,0)-coalesce(t4.total,0) >0
```

**⑧ 回写下月 typeid=0 的 fee / Goodsfee**（CfBalanceDataRepo.cs:525）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=t.avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid=0 AND c.ftime='2026-12' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

#### 36 半成品制费（ 页面写入 ）· ⑤ 半成品页「点击添加」

> 接口 `addsemisfee`：`@zf` = 页面输入的加工费；先删当月 36，再插一条（goodsid=0、zsl=1、FCostPrice=zf、remark='半成品制费'）；读取用 `GetScalar`（应只有一条）。

**删当月 typeid=36**（CfBalanceDataRepo.cs:617）

```sql
DELETE FROM CF_BalanceData
WHERE ftime='2026-11' and typeid=36
```

**插 36（FCostPrice = 页面传的 zf，remark='半成品制费'）**（CfBalanceDataRepo.cs:619）

```sql
INSERT INTO CF_BalanceData (goodsid, typeid, FTime, ManuPrice, zsl, FCostPrice, fee, remark)
VALUES(0,36,'2026-11',0,1,@zf,0,'半成品制费')
```

#### 38 原材料盘库 / 无多发数盘亏（无写入点）

> 在 `fortoo-web-api` 全仓库**找不到写入 SQL**；实测只有 2026-10 有 2,535 行（remark='原材料盘库' 2,516 行 / '无多发数盘亏' 19 行，facname 形如「盘:盘库盘盈盘亏…」）→ 建议找一下是谁在写（外部脚本/SIS 侧/手工导入）。

> *（本 typeid 无写入 SQL）*

#### 回写 只改单价、不改数量的回写语句（月结中后段）

> 月结先写入行（带初值单价），再统一用加权平均覆盖单价，保证同一月份「同一货品同一口径下的单价一致」。

**fcgdh2 / fcgdh3 / fcgdh4 · typeid=12 单价回填（8 → 5 → l_goods.taxprice）**（TimingTaskService.cs:223/226/229）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,Goodsfee from CF_BalanceData where ftime='2026-11' and typeid=8) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=8 and zsl<>0)

update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,Goodsfee from CF_BalanceData where ftime='2026-11' and typeid=5) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=5) and a.goodsid not in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid=8 and zsl<>0)

update CF_BalanceData tgt set Goodsfee=coalesce(l.taxprice,0)
FROM CF_BalanceData a
LEFT JOIN l_goods l on a.goodsid=l.fid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=12 and a.Goodsfee=0
```

**upcksql · 6/7/14/9/15/16 出库价 = 当月 (5,12,8) 加权平均**（TimingTaskService.cs:379）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as Goodsfee from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid in (6,7,14,9,15,16) and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)
```

**upcksql1 · 下月 typeid=8 单价 = 当月 (5,12,8) 加权平均**（TimingTaskService.cs:383）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN ( select goodsid,Goodsfee/zsl as Goodsfee from (select goodsid,sum(zsl*Goodsfee) Goodsfee,sum(zsl) as zsl from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)a where zsl<>0) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-12' and a.typeid=8 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)
```

**yclsql · 回写 l_goods.taxprice（原材料未税价）**（TimingTaskService.cs:388）

```sql
update l_goods tgt set taxprice=b.Goodsfee
FROM l_goods a
LEFT JOIN (select goodsid,fee/zsl as Goodsfee from (select goodsid,sum(zsl*Goodsfee) fee,sum(zsl) zsl from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) GROUP BY goodsid)d where d.zsl<>0) b on a.fid=b.goodsid
WHERE tgt.fid=a.fid and a.fid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl>0 GROUP BY goodsid)
```

**upchzf · 2/3/10/11/17/18 的 fee / Goodsfee = 当月 (0,1) 加权平均**（TimingTaskService.cs:646）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid in (2,3,10,11,17,18) AND c.ftime='2026-11' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

**upqmzf · 下月 typeid=0 的 fee / Goodsfee = 当月 (0,1) 加权平均**（TimingTaskService.cs:679）

```sql
update CF_BalanceData tgt set fee=t.avgfee,Goodsfee=avggoodfee
FROM CF_BalanceData c
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as avggoodfee,sum(zsl*fee)/sum(zsl) as avgfee from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid) t on c.goodsid=t.goodsid
WHERE tgt.fid=c.fid and c.typeid=0 AND c.ftime='2026-12' and c.goodsid in (select goodsid from CF_BalanceData where typeid in (0,1) AND ftime='2026-11' group by goodsid)
```

**thsqlyl · 非成品销售退货成本 = 当月 (5,12,8) 加权**（TimingTaskService.cs:683）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as Goodsfee from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=3 and a.remark='销售退货' and a.goodsid in (select c.goodsid from CF_BalanceData c left join l_goods l on c.goodsid=l.fid where c.typeid=3 and c.remark='销售退货' and l.typeid<>12 and c.ftime='2026-11')
```

**xssqlyl · 非成品销售成本(13) = 当月 (5,12,8) 加权**（TimingTaskService.cs:687）

```sql
update CF_BalanceData tgt set Goodsfee=b.Goodsfee
FROM CF_BalanceData a
LEFT JOIN (select goodsid,sum(zsl*Goodsfee)/sum(zsl) as Goodsfee from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid) b on a.goodsid=b.goodsid
WHERE tgt.fid=a.fid and a.ftime='2026-11' and a.typeid=13 and a.goodsid in (select goodsid from CF_BalanceData where ftime='2026-11' and typeid in(5,12,8) and zsl<>0 GROUP BY goodsid)
```

> **typeid 决定一切**：想改某张表的某个数字，先定位它读的是哪个 typeid，再回溯月结里那段 SQL 的来源单据；**不要直接 UPDATE 报表**（表是计算视图，改了也会被下次月结覆盖）。

下方每个类型对应的 SQL 块，就是它的结算 SQL 原文（月结 `GoodsStockJZ()`）；最后的「回写」一组是只改单价的 update。

### 1.3 关联表

| 表 | 用途 |
| --- | --- |
| `l_goods` | 货品档案：`code/name/specs/Unit/typeid`（12=成品、13/14=接插件类、16=外购件、19=半成品、20/21=客供/改制类、23=不发料辅料）、`specs`（过滤「加工费/折扣/运费/维修费」）、`FCostPrice/MaunPrice/taxprice` |
| `a_factory` | 分厂/车间：`fid/fname/fislock`（下拉只取 `fislock=0`） |
| `a_stock` | 库存表：只用来判 `a_stock.typeid=0` → 导出列「是否库存」显示「库存」 |
| `l_goodbom` | BOM：④「半成品」列递归展开用（`pid → goodsid, Num`） |
| `a_contractorder / a_contractorderdetail` | 订单：④判断「备货订单」（`fstatus=1 and customer ILIKE '%备货%'`） |

### 1.4 月结任务（详见 §8）

- **定时配置**  
  `FORTOO.Api/appsettings.Production.json`  
  Cron `0 0 2 1 * ?`（每月 1 号 02:00）→ `GoodsStockJZ`
- **入口闸门**  
  `select max(Ftime) from CF_BalanceData where typeid=0` = 当前月 → **判定已结转，整段跳过**（不是幂等重算）

## ① 产成品收发存明细表 · `productlist`

| 菜单 / 路由 | 财务管理 → 期初期末数据 → 产成品收发存明细表 ｜ `/Fortoo/CostOperation/EndofperiodList/EndofperiodProduct` |
| --- | --- |
| 前端组件 | `fortoo-web/src/view/cwgl/endofperiod-product/index.vue` |
| 接口 | `POST /api/fortoo/cfbalancedata/productlist`（分页）｜ `productlistexport`（导出）｜ `getproductfee`（顶部费用）｜ `allocatefee`（均摊制费） |
| 后端 | `CfBalanceDataController.ProductListAsync / ProductListExportAsync / GetProductFeeAsync / AllocateFeeAsync` → `CfBalanceDataRepo.GetProductListPageAsync / BuildProductSql` |
| 导出文件 | `产成品收发存明细表{yyyy-MM}.xls`（HTML 表格，双行分组表头 + 序号 + 是否库存，54 列） |
| 默认 / 分页 | 年月默认 **上个月**；每页 20；排序 `ORDER BY (SELECT NULL)`（无显式排序） |

### 页面交互

- 筛选：**年 / 月**（没有货品筛选）；按钮：查询 / 重置 / 导出。
- 顶部费用条（只读 + 可填组合）：**改制物料费**（只读，橙色）、**车间加工费**（可填）、**分车间加工费**（可填）、**半成品加工费**（只读 disabled）＋ 红色按钮「**点击均摊**」。
- 注：后端还会返回 **广德加工费**（`txtgdzf`，typeid=32），页面不显示，但点均摊时会原值作为 `gdzf` 提交回去。

### 列口径（12 组 × 4 列 = 48 列，全为 `FTime = 所选月`）

| 页面列组 | 字段 | 取数（`CF_BalanceData`） | 单价 / 金额算法 |
| --- | --- | --- | --- |
| 期初库存 | `qcsl / qcjg / qcjgzf / qcje` | 0 上月结余（本月，t2） | 价 = Goodsfee / fee；金额 = zsl×(料+费) |
| 车间产成品 | `cgsl / cgjg / cgjgzf / cgje` | 1 `remark='成品入库'`（按 goodsid 聚合，t3） | 价 = Σ(zsl×价)/Σzsl 加权平均；金额 = Σ zsl×(料+费) |
| 广德产成品 | `ggslf / ggjgf / ggjgzff / ggjef` | 1 `remark='外协验收'` 且 `factoryid=40`（t32） | 同上 |
| 分车间产成品 | `cgslf / cgjgf / cgjgzff / cgjef` | 1 `remark='外协验收'` 且 `factoryid<>40`（t31） | 同上 |
| 产品改制出库 | `gzsl / gzjg / gzjgzf / gzje` | 3 `remark='系统改制'`（t4，直接取未聚合） | 直接取单价 |
| **入库合计** | `rksl / rkjg / rkjgzf / rkje` | **t32 + t31 + t3 + t2 − t4**（含期初、扣改制） | 价 = Σ(有符号 qty×价)/Σqty；金额 = Σ 有符号 qty×(料+费) |
| 销售出库 | `xssl / xsjg / xsjgzf / xsje` | 2 月度发货 + 月度发货分组件（聚合，t6） | 加权平均 |
| 销售退货 | `thsl / thjg / thjgzf / thje` | 3 `remark='销售退货'`（t5，直接取未聚合） | 直接取单价 |
| **出库合计** | `cksl / ckjg / ckjgzf / ckje` | **t6 − t5**（销售出库 − 销售退货） | 价 = (t6×t6价 − t5×t5价)/(t6−t5)；金额 = 两行金额相减 |
| 期末库存 | `qmsl / qmjg / qmjgzf / qmje` | 0 **下个月**（t7） | 同「期初」 |
| 报废合计 | `bfsl / bfjg / bfjgzf / bfje` | 17 成品报废（聚合，t17） | 加权平均 |
| 盘盈盘亏 | `pypksl / pypkjg / pypkjgzf / pypkje` | 18 成品盘盈盘亏（聚合，t18） | 加权平均 |
| 是否库存（仅导出） | `kc` | `a_stock.typeid=0` → `'库存'`，否则空 | 文案列，前端不显示 |

### 公式

>  入库合计 = 期初 + 车间产成品 + 广德产成品 + 分车间产成品 − 产品改制出库  
>  出库合计 = 销售出库 − 销售退货  
>  **期末库存 = 入库合计 − 出库合计 − 报废合计 + 盘盈盘亏**　（= 月结 `jcsql`：`(0,1,18) − (2,17) + 3销售退货 − 3系统改制`）

### SQL 骨架（`BuildProductSql`）

```sql
-- 驱动集 t1：当月有业务的成品（+ 销售退货的成品）
t1 = GROUP BY goodsid (
        typeid IN (0,18,1,2)                         '2026-11'
     UNION typeid=3 AND remark='销售退货' AND l.typeid=12 '2026-11' )
LEFT JOIN t2  typeid=0  '2026-11'                      -- 期初
LEFT JOIN t3  typeid=1  remark='成品入库'  (聚合)   -- 车间产成品
LEFT JOIN t31 typeid=1  remark='外协验收' AND factoryid<>40 (聚合)
LEFT JOIN t32 typeid=1  remark='外协验收' AND factoryid=40  (聚合)
LEFT JOIN t4  typeid=3  remark='系统改制'            -- 产品改制
LEFT JOIN t5  typeid=3  remark='销售退货'            -- 销售退货
LEFT JOIN t6  typeid=2  (聚合)                      -- 销售出库
LEFT JOIN t7  typeid=0  '2026-12'                     -- 期末（下月）
LEFT JOIN t17 typeid=17 (聚合)                      -- 报废
LEFT JOIN t18 typeid=18 (聚合)                      -- 盘盈盘亏
LEFT JOIN l_goods l ON t1.goodsid=l.fid
LEFT JOIN a_stock s ON l.fid=s.goodsid
WHERE t1.goodsid > 0 AND l.specs <> '加工费' AND l.typeid = 12

UNION ALL   -- 非成品（13/14 类）的月度发货行：zsl 同时填到 车间产成品/入库合计/销售出库/出库合计
SELECT ... FROM CF_BalanceData c LEFT JOIN l_goods l ... WHERE c.typeid=13 AND c.FTime='2026-11' AND l.typeid IN (13,14)

-- 分页：SELECT * FROM ( 上面的 sql ) t ORDER BY (SELECT NULL) OFFSET n ROWS FETCH NEXT m ROWS ONLY
```

### 实测（saas-test · 2026-11）

| 行数 | Σ期初 | Σ入库合计 | Σ出库合计 | Σ报废 | Σ盘盈盘亏 | Σ期末 |
| --- | --- | --- | --- | --- | --- | --- |
| 7,725 | 867,924.00 | 1,538,901.00 | 598,411.00 | 304.00 | −36.00 | 947,767.00 |

样例行（`1.1.0001.0013` 汇川动力线/05062-01）：期初 0；车间产成品 2 / 4.15 / 3.80 / 15.89；入库合计 2 / 4.15 / 3.80 / 15.89；销售出库 2 / 4.15 / 3.80 / 15.89；出库合计同；期末 0。

### 特例 / 坑

- **「入库合计」含期初**（= t32+t31+t3+t2−t4），所以它的单价不是「当月入库价」，而是含期初的加权价。
- **「产品改制出库」不进「出库合计」**，而是在「入库合计」里被减掉；恒等式里只出现一次。
- **「销售退货」在出库合计里是减项**（数量是正数）。
- 额外 UNION 的**非成品 13/14 类行**：同一行会同时出现在「车间产成品 / 入库合计 / 销售出库 / 出库合计」四组里（数量都相同），且期初/期末/报废/盘盈都是 0 → 看报表时不要当成重复计入。
- `ORDER BY (SELECT NULL)`：翻页顺序不保证稳定（同一月份不同页可能看到重复/漏行）。
- 「是否库存」`kc` 只在导出里，页面不显示。

## ② 原材料收发存明细表 · `stocklist`

| 菜单 / 路由 | 财务管理 → 期初期末数据 → 原材料收发存明细表 ｜ `/Fortoo/CostOperation/EndofperiodList/EndofperiodStock` |
| --- | --- |
| 前端组件 | `fortoo-web/src/view/cwgl/endofperiod-stock/index.vue` |
| 接口 | `POST …/stocklist`（分页）｜ `stocklistexport`（导出）｜ `updateprice`（改价） |
| 导出文件 | `原材料收发存明细表{yyyy-MM}.xls`（双行分组表头 + 序号；**采购退货三列写死 0**） |
| 默认 / 分页 | 年月默认**上个月**；每页 20；`ORDER BY t.code`（按货品编码） |

### 页面交互

- 筛选：**年 / 月** + **货品信息**（`hpxx` 模糊匹配 `l.code / l.name / l.specs`）；按钮：查询 / 重置 / 导出。
- 每行末尾有「**改价**」文字按钮 → 弹窗输入**采购总额** → `updateprice`（按月 + goodsid 重算一整条链的单价）。

### 列口径（全为 `FTime = 所选月`）

| 页面列组 | 字段 | 取数 | 单价 / 金额 |
| --- | --- | --- | --- |
| 期初库存 | `qcsl / qcjg / qcje` | 8 上月结余（本月，t2） | 4 位小数；金额 = zsl×Goodsfee |
| 非采+分车间退料 | `cgsl1 / cgjg1 / cgje1` | 12 非采购入库 + 分厂退多发数（聚合，t31） | Σ(zsl×价)/Σzsl |
| 当月采购入库 | `cgsl / cgjg / cgje` | 5 原材料采购（t3，**≥2025-12 才聚合**） | 加权平均 |
| 采购退货 | `qthsl / qthjg / qthje` | **无后端字段**：前端 slot 写死 `0`、导出写死 `0` | 恒 0 |
| **入库合计** | `rksl / rkjg / rkje` | **t31 + t3 + t2**（含期初） | 加权平均；金额 = Σ zsl×价 |
| 生产领料 | `scsl / scjg / scje` | 6 本月领料 + 7 其他出库（聚合，t5） | Σ(zsl×价)/NULLIF(Σzsl,0) |
| 销售出库 | `xscksl / xsckjg / xsckje` | t7 = (13+14 @本月) 与 3 销售退货（取 −zsl）合并，按 goodsid 聚合 | avg(goodsfee)（**不是加权**） |
| **出库合计** | `cksl / ckjg / ckje` | **= t5.zsl（即 6 + 7）** | ckjg = t5.FCostPrice（加权） |
| 盘盈盘亏 | `pysl / pyjg / pyje` | 15 非成品盘盈盘亏（t8，SUM/AVG） | avg(goodsfee) |
| 报废 | `bfsl / bfjg / bfje` | 16 非成品报废（t18，SUM/AVG） | avg(goodsfee) |
| 期末库存 | `qmsl / qmjg / qmje` | 8 **下个月**（t6） | 同「期初」 |
| 退货（后端有、页面不用） | `tlsl / tljg / tlje` | 4 生产退料（仅 2024 上半年历史数据） | 页面/导出均未使用 |

### 公式

>  入库合计 = 期初 + 当月采购入库 + 非采+分车间退料  
>  出库合计 = 生产领料（typeid 6 + 7）  
>  **期末库存 = 入库合计 + 盘盈盘亏 − 出库合计 − 报废**　（= 月结 `qmclsql`：`(8,5,12,15) − 6 − 7 − 16`）

注：「销售出库」列不在恒等式里（非成品 13/14 类的销售成本是单列的，不进原材料期末结转公式）。

### SQL 骨架（`BuildStockSql` · 两套版本）

```sql
-- 驱动集 t1（新版 ≥2025-12）
t1 = GROUP BY goodsid (
       (typeid=13 AND l.typeid NOT IN (13,14,19,20,21)) '2026-11'
   UNION typeid IN (4,5,12,8,14,15,6) '2026-11'
   UNION (typeid=3 AND remark='销售退货' AND l.typeid NOT IN (12,13,14,19,20,21)) '2026-11' )
LEFT JOIN t2  typeid=8  '2026-11'                 -- 期初
LEFT JOIN t3  typeid=5  '2026-11'  (新版：聚合 + 加权价；老版：单行不聚合)
LEFT JOIN t31 typeid=12 '2026-11'  (聚合)          -- 非采 + 分车间退料
LEFT JOIN t4  typeid=4  '2026-11'                 -- 生产退料（tl*，页面不用）
LEFT JOIN t5  typeid IN (6,7) '2026-11' (聚合)      -- 生产领料 + 其他出库
LEFT JOIN t6  typeid=8  '2026-12'               -- 期末
LEFT JOIN t8  typeid=15 '2026-11' (SUM/AVG)        -- 盘盈盘亏
LEFT JOIN t18 typeid=16 '2026-11' (SUM/AVG)        -- 报废
LEFT JOIN t7  -- 销售出库：13/14 '2026-11'  UNION  3销售退货 取 −zsl，按 goodsid 聚合
LEFT JOIN l_goods l ON t1.goodsid=l.fid
WHERE l.specs <> '折扣' AND l.specs <> '运费' AND l.specs <> '维修费' AND l.specs <> '加工费'
  [AND (l.code LIKE '%hpxx%' OR l.name LIKE ... OR l.specs LIKE ...)]
ORDER BY t.code OFFSET ... FETCH ...
```

> **时间切割：**`Convert.ToDateTime(startmon+"-01") < 2025-12-01` 走老 SQL，否则走新 SQL。差别：新版 t1 驱动集多 `15`、`6`，且 `typeid=5` 由「单行不聚合」改成「按 goodsid 聚合 + 加权价」。跨 2025-12 对比月份时口径不完全一致。

### 实测（saas-test · 2026-11）

| 行数 | Σ期初 | Σ非采+退料 | Σ采购入库 | Σ入库合计 | Σ生产领料=出库合计 | Σ盘盈 | Σ报废 | Σ期末 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5,364 | 13,671,196.17 | 1,183,633.96 | 10,448,741.00 | 25,303,571.14 | 12,539,033.63 | 28,340.44 | 12,068.00 | 12,780,809.97 |

样例行（`2.01.0361.00` 固定线）：期初 924.10 / 6.7913 / 6,275.8403；生产领料 128.80 / 6.7913 / 874.7194；出库合计同上；期末 795.30 / 6.7913 / 5,401.1209。

### 特例 / 坑

- **「采购退货」恒为 0**：后端 SQL 返回 `tlsl/tljg/tlje`（typeid=4 生产退料）但前端 slot 写死 0、导出写死 0 → 页面永远看不到「采购退货」。
- **「入库合计」含期初**（同 ①）。
- **「出库合计」只含 6+7**，不含「销售出库」（13/14 类）。
- 「销售出库」单价用 `avg(goodsfee)` 而非加权（与其它列不同）。
- 「生产领料」= typeid 6（本月领料）+ 7（其他出库），**其他出库被并进「生产领料」列**。
- **改价**：要求当月存在 `typeid=5` 记录，否则报「无此产品采购记录，请检查！」。详见 §7.2。

## ③ 分车间产成品收发汇总表 · `factoryproductlist`

| 菜单 / 路由 | 财务管理 → 期初期末数据 → 分车间产成品收发汇总表 ｜ `/Fortoo/CostOperation/EndofperiodList/EndofperiodFactoryProduct` |
| --- | --- |
| 前端组件 | `fortoo-web/src/view/cwgl/endofperiod-factoryproduct/index.vue` |
| 接口 | `POST …/factoryproductlist` ｜ `factoryproductlistexport` ｜ `GET …/getfactorylist?onlyGt4=true`（分车间下拉） |
| 导出文件 | `分车间产成品收发汇总表{yyyy-MM}.xls`（标题行同名） |
| 默认 / 分页 | 年月默认**上个月**；每页 30；`ORDER BY t.facname, t.code` |

### 页面交互

- 筛选：**分车间名称**（下拉 `a_factory where fid>4 and fislock=0`，允许清空=全部）＋ **年 / 月**；按钮：查询 / 重置 / 导出。
- 无写操作、无顶部费用条。

### 列口径（`mon = 所选月`，`smon = 上月`）

| 页面列组 | 字段 | 取数 | 单价 / 金额 |
| --- | --- | --- | --- |
| 产成品上月未回 | `sbcpsl / sbcpjg / sbzfjg / szje` | 10 外协半成品（分厂未回）**@上月**，按 goodsid+factoryid 聚合（t2） | 价 = Σ(zsl×价)/NULLIF(Σzsl,0)；金额 = zsl×(料+费) |
| 本月入库 | `yssl / yscpjg / yszfjg / ysje` | 1 `remark='外协验收'` **@本月**（t3） | 同上 |
| 期末未回 | `ebcpsl / ebcpjg / ebzfjg / ezje` | 10 外协半成品 **@本月**（t4） | 同上（Σzsl=0 时写 0） |

### 驱动集 / 过滤

```sql
t1 = GROUP BY goodsid, factoryid (
        typeid=10 '2026-10'
     UNION typeid=1 remark='外协验收' '2026-11'
     UNION typeid=10 '2026-11' )
LEFT JOIN l_goods l ON t1.goodsid=l.fid
LEFT JOIN a_factory f ON t1.factoryid=f.fid
WHERE 1=1 [AND t1.factoryid = @factoryid]
ORDER BY t.facname, t.code
```

### 口径关系

> 本月已验收（表里不显示）= 上月未回 + 本月入库 − 期末未回

实测 2026-11：19 个分车间 / 1,899 行；Σ上月未回 343,585；Σ本月入库 600,595；Σ期末未回 287,356 → 推算本月已验收 656,824（> 0 ✓）。

### 特例 / 坑

- 表的「上月未回 / 期末未回」都取 `typeid=10`（**外协半成品**，月结按 `c_drawdetail.sl − 已验收` 算出来），**与 ① 的「分车间产成品」（typeid=1 外协验收）不是同一口径**：① 看的是「当月验收总量」，③ 看的是「还没验收回来的量」。
- 驱动集不过滤 `l.typeid`、不过滤 `l.specs`（任何有 typeid=10 / 外协验收 的货品都会出现）。
- 分车间下拉只给 `fid > 4`（不含海拓 A/B 车间与仓库），清空=全部（后端不再过滤，仍可能返回 fid ≤ 4 的行）。
- 无「本月已验收」列，需要自己用三列相减。

## ④ 分车间原材料收发存明细表 · `factorystocklist`

| 菜单 / 路由 | 财务管理 → 期初期末数据 → 分车间原材料收发存明细表 ｜ `/Fortoo/CostOperation/EndofperiodList/EndofperiodFactoryStock` |
| --- | --- |
| 前端组件 | `fortoo-web/src/view/cwgl/endofperiod-factorystock/index.vue` |
| 接口 | `POST …/factorystocklist` ｜ `factorystocklistexport` ｜ `GET …/getfactorylist?onlyGt4=false` |
| 导出文件 | `分车间原材料收发存明细表{yyyy-MM}.xls`（**标题行写的是「分车间原材料收发汇总表」**） |
| 默认 / 分页 | 年月默认**上个月**；每页 30；`ORDER BY t.facname, t.code` |

### 页面交互

- 筛选：**分车间名称**（下拉 `a_factory where fislock=0`，全部分厂）＋ **年 / 月**；按钮：查询 / 重置 / 导出。无写操作。

### 列口径（`mon = 所选月`，`smon = 上月`）

| 页面列组 | 字段 | 取数 | 单价 / 金额 |
| --- | --- | --- | --- |
| 原材料期初库存 | `qcsl / qcjg / qcje` | 9 多发数结转 **@上月**（t2，单值） | 价 = Goodsfee（4 位小数）；金额 = zsl×价 |
| 当月领用 | `lysl / lyjg / lyje` | 6本月领料 + 7其他出库 **@本月**（t3，聚合） | Σ(zsl×价)/Σzsl |
| 当月结转 · 半成品 | `bcpsl` | **C# 第二段 SQL 递归 BOM** 算出（见下） | 数量，无金额 |
| 当月结转 · 数量 | `jzsl / jzjg / jzje` | 9 多发数结转 **@本月**（t4，单值） | 价 = Goodsfee；金额 = zsl×价 |
| 盘盈盘亏 | `pypksl / pypkjg / pypkje` | 38 原材料盘库 / 无多发数盘亏 **@本月**（t38，聚合） | Σ(zsl×价)/Σzsl |

### 驱动集 / 过滤

```sql
t1 = SELECT DISTINCT c.goodsid, a_factory.fid AS factoryid
     FROM CF_BalanceData c, a_factory          -- ← 笛卡尔积 DISTINCT
     WHERE c.typeid IN (6,8,9,38) AND c.ftime IN ('2026-10', '2026-11')
LEFT JOIN l_goods l ON t1.goodsid=l.fid
LEFT JOIN a_factory f ON t1.factoryid=f.fid
LEFT JOIN t2  typeid=9  '2026-10'        -- 期初（多发数）
LEFT JOIN t3  typeid IN (6,7) '2026-11'   -- 当月领用
LEFT JOIN t4  typeid=9  '2026-11'         -- 当月结转
LEFT JOIN t38 typeid=38 '2026-11'         -- 盘盈盘亏
WHERE coalesce(t2.zsl,0)>0 OR coalesce(t4.zsl,0)>0 OR coalesce(t3.zsl,0)>0 OR coalesce(t38.zsl,0)<>0
ORDER BY t.facname, t.code
```

> **这张表不是经典「收发存」**：期初 / 当月结转都取 `typeid=9`（**厂区多发数结转**，来自 `c_factorygoods.sl` 的余额），**当月领用（6/7）只做展示、不参与结转计算**；「原材料期初库存」标题写着原材料，取的是 `typeid=9`，不是 ② 的 `typeid=8`。

### 「半成品」列 bcpsl 的递归计算（C# 第二段 `WITH RECURSIVE`）

1. **SemisDetail**：当月未完成产品明细 —— `factoryid IN (2,3)` 取 `typeid=11`（车间半成品），其余 factoryid 取 `typeid=10`（分厂未回）；join `l_goods` 取 `l.typeid`。
2. **Beihuo**：备货订单货品 —— `a_contractorderdetail d JOIN a_contractorder o`，`o.fstatus=1 AND d.customer ILIKE '%备货%'`。
3. **SelfPart**：`l.typeid=16`（外购件）或 `19` 且非备货半成品 → **直接扣货品本身**，不拆 BOM。
4. **BomRoot**：`19 且备货` 或 `typeid NOT IN (16,19,23)` → 需要拆 BOM 的根。
5. **BomExpand**：递归 `l_goodbom`，子件 `typeid=23`（不发料辅料）剔除；子件为 `16/19` 停止下拆但保留该行（当消耗物料）；用量逐层累乘；`lvl < 32` 兜底防环。
6. **NoBomPart**：根货品在 `l_goodbom` 里**没有 BOM** → 扣货品自身。
7. **AllPart** = SelfPart ∪ NoBomPart ∪ ExpandPart → `GROUP BY goodsid, factoryid` → `bcpsl`；C# 用 `(goodsid, factoryid)` 字典回填到分页结果。

思路来自订单审核扣料规则（`AContractorderService.handlefinProdRecordByboom`）：23 不发料辅料不扣、16 外购件 / 非备货 19 直接扣自己、12 成品 / 备货 19 拆 BOM。

### 实测（saas-test · 2026-11）

| 行数 | 分车间数 | Σ期初(9@上月) | Σ当月领用(6,7) | Σ当月结转(9@本月) | Σ盘盈盘亏(38) | bcpsl 递归 |
| --- | --- | --- | --- | --- | --- | --- |
| 5,009 | 24 | 2,803,068.17 | 12,538,418.15 | 2,991,368.47 | 0.00 | 1,733 组 / 8,559,704.42 |

样例行（HT-A01 / `2.01.0361.00` 固定线）：期初 0；当月领用 100.60 / 6.7913 / 683.2048；当月结转 0；盘盈盘亏 0。

### 特例 / 坑

- 驱动集是 `CF_BalanceData × a_factory` 的**笛卡尔 DISTINCT**（且 `a_factory` 没有 `fislock=0` 过滤，下拉有）→ 大表上这条 SQL 偏慢。
- 分厂过滤（`factoryid=?`）是插在 t2/t3/t4/t38 子查询里的，t1 不过滤；结果靠 `WHERE coalesce(...)>0 OR ...` 把其它分厂的行滤掉。
- `typeid=38` 在当前仓库**找不到写入点**；实测只有 2026-10 有 2,535 行（remark「原材料盘库」2,516 + 「无多发数盘亏」19，facname 形如「盘:盘库盘盈盘亏…」）。
- bcpsl 是 C# 侧的 `WITH RECURSIVE`（2026-12-23 修过 PG 下自引用 CTE 报 42P01 的问题），有 `PgSqlServerSyntaxGuardTests` 守卫。
- 导出标题行写「分车间原材料收发汇总表」，与文件名「…明细表」不一致（历史遗留）。

## ⑤ 半成品明细表 · `semislist`

| 菜单 / 路由 | 财务管理 → 期初期末数据 → 半成品明细表 ｜ `/Fortoo/CostOperation/EndofperiodList/EndofperiodProductSemis` |
| --- | --- |
| 前端组件 | `fortoo-web/src/view/cwgl/endofperiod-semis/index.vue` |
| 接口 | `POST …/semislist` ｜ `semislistexport` ｜ `getsemisfee`（顶部加工费）｜ `addsemisfee`（点击添加） |
| 导出文件 | `半成品明细表{yyyy-MM}.xls`（**标题行写的是「半成品存明细表」**，导出列顺序也与页面不同） |
| 默认 / 分页 | 年月默认**上个月**；每页 20；`ORDER BY t.facname, t.code` |

### 页面交互

- 筛选：**车间名称**（`cjmc` → `f.fname LIKE '%cjmc%'`）＋ **年 / 月**；按钮：查询 / 重置 / 导出。
- 顶部：**加工费**输入框 + 红色按钮「**点击添加**」（= 写 `typeid=36`）。

### 列口径（`FTime = 所选月`）

| 页面列 | 字段 | 取数 / 算法 |
| --- | --- | --- |
| 车间名称 | `facname` | `a_factory.fname`（`c.factoryid`） |
| 货品编码 / 名称 / 型号 / 单位 | `code / name / specs / unit` | `l_goods` |
| 数量 | `zsl` | 11 车间半成品（本月） |
| 物料成本 | `goodsfee` | `CF_BalanceData.Goodsfee`（物料单价） |
| 制费 | `newzf` | **`fee × 0.5`**（恒按一半显示） |
| 总金额 | `zje` | **`zsl × goodsfee`**（**不含制费**） |

### SQL（完整）

```sql
SELECT f.fname AS facname, l.code, l.name, l.specs, l.unit,
       c.zsl, c.goodsfee, c.fee * 0.5 AS newzf, c.zsl * c.goodsfee AS zje
FROM CF_BalanceData c
LEFT JOIN l_goods  l ON c.goodsid  = l.fid
LEFT JOIN a_factory f ON c.factoryid = f.fid
WHERE c.typeid = 11 AND c.ftime = '2026-11'
  [AND f.fname LIKE '%cjmc%']
ORDER BY t.facname, t.code OFFSET n ROWS FETCH NEXT m ROWS ONLY
```

### 顶部「加工费」

| 读取 | `select coalesce(FCostprice,0) from CF_BalanceData where FTime='2026-11' and typeid=36`（`GetScalar`，取第一行） |
| --- | --- |
| 「点击添加」 | 事务内：`delete from CF_BalanceData where ftime='2026-11' and typeid=36` → `insert (goodsid=0, typeid=36, FTime, ManuPrice=0, zsl=1, FCostPrice=@zf, fee=0, remark='半成品制费')` |
| 校验 | `zf ≠ 0`（「请输入正确的制费数据！」）；年/月必填（「请选择月份！」） |

### 实测（saas-test · 2026-11）

761 行 ／ 655 个（车间, 货品）组合；Σ数量 10,727；Σ总金额 689,019.67；`typeid=36` 最近一次在 2026-08（67,098.57）。

样例行（HT-A01 / `1.1.0064.0025` 动力线/05057-01）：zsl 3.0000；goodsfee 10.9016；newzf 6.96095（fee×0.5）；zje 32.7048。

### 特例 / 坑

- **制费恒为 `fee×0.5`**：页面/导出都按一半显示；「总金额」只算物料、不含制费。
- **没有聚合**：`typeid=11` 月结按订单明细写入，同一车间同一货品可能出现多行（761 行 / 655 组合）。
- `getsemisfee` 用 `GetScalar` 取第一行，正常应只有一条 `typeid=36`；「点击添加」是**先删后插**。
- 导出列顺序：序号 / 分车间名称 / 货品编码 / 货品名称 / 规格型号 / 基本单位 / 数量 / 物料成本 / **总金额** / **制费**（页面是 数量 / 物料成本 / **制费** / **总金额**）。
- 导出用 `<a download>` 方式（其它 4 张表是 `window.open(res.data)`）。

## 7. 产成品页顶部「费用汇总」与 3 个写操作

### 7.1 顶部费用汇总 `getproductfee`（五张表里唯一的「汇总数字」，都在 ① 页顶部）

| 页面标签 | 字段 | 取数 | 可编辑 |
| --- | --- | --- | --- |
| 改制物料费 | `lbgzf` | 33 的 `FCostPrice` ＋ `Σ(zsl × FCostPrice)`（5 @本月 且 `l.typeid IN (20,21)`） | 只读 |
| 车间加工费 | `txtzf` | 34 的 `FCostPrice` | 可填（均摊提交 `zf`） |
| 分车间加工费 | `txtfczf` | 35 的 `FCostPrice` | 可填（均摊提交 `fczf`） |
| *（页面不显示）*广德加工费 | `txtgdzf` | 32 的 `FCostPrice` | 原值随均摊提交 `gdzf` |
| 半成品加工费 | `txtbcpzf` | `Σ(zsl × ManuPrice)` WHERE `typeid=1 AND remark<>'成品入库' AND goodsid NOT IN (l_goods.typeid=12)` | 只读 disabled |

### 7.2 均摊制费 `allocatefee`（① 页「点击均摊」）

**校验：**`zf ≠ 0`；年/月必填；月份必须 **> 2024-06-01**（否则「2024年6月份前不能均摊！」）。整个流程在**一个事务**里。

1. 删旧：`delete from CF_BalanceData where ftime='2026-11' and typeid in (32,34,35)`。
2. 插三条：`(0,34,'2026-11', zsl=1, FCostPrice=zf)`、`(0,35,…,fczf)`、`(0,32,…,gdzf)`，remark='均摊制费'。
3. 算总制费：`lbgzf = typeid=33 FCostPrice + Σ(typeid=5 且 l.typeid in (20,21) 的 zsl×FCostPrice)`；`zjt = zf + lbgzf`。
4. 算权重：`zzf = Σ(zsl×ManuPrice)[typeid=1 成品入库 & l.typeid=12] + Σ(zsl×ManuPrice)[typeid=13 & l.typeid in (13,14,19)]`。
5. **仅当 `zzf > 0` 才继续**（否则只插了 32/34/35 就提交 → 页面看着「点了没反应」）：
    - `typeid=1 remark='成品入库'`（成品）的 `fee = zjt/zzf × ManuPrice`
    - `typeid=13`（l.typeid 13,14）的 `fee = zjt/zzf × ManuPrice`
    - `fczzf = Σ(zsl×ManuPrice)[typeid=1, remark<>'成品入库', factoryid<>40, l.typeid=12]`；若 `fczf>0` → 这批 `fee = (fczzf+fczf)/fczzf × ManuPrice`
    - 用当月 `(0,1)` 的加权平均回写 `typeid in (2,3,10,18)` 的 `fee / Goodsfee`
    - **删下月 `typeid=0`，重写「上月结余」**：`(0,1,18) − 2 + 3销售退货 − 3系统改制`（净量 > 0 才写）
    - 用当月 `(0,1)` 的加权平均回写**下月 `typeid=0`** 的 `fee / Goodsfee`

> **⚠ 口径不一致（实测已证实）：** 月结 `jcsql` 的公式是 `(0,1,18) − (2,17) + 3销售退货 − 3系统改制`， 而均摊制费里的重写语句（`AllocateFeeAsync` 的 `gxsql`）只有 `(0,1,18) − (2) + 3销售退货 − 3系统改制` —— **漏了 `typeid=17`（成品报废）**。  
>  实证：2026-10 有均摊（存在 32/34/35 行），当月 15 个有报废(17)的货品 → 2026-11 期初 **15/15** 等于「未扣 17」的结果、**0/15** 等于「扣 17」的结果。

### 7.3 改价 `updateprice`（② 页「改价」弹窗，输入的是**采购总额**）

**校验：**`goodsid>0`、`totalprice≠0`、年/月必填；且当月必须存在 `typeid=5` 记录（否则「无此产品采购记录，请检查！」）。

1. `newPrice = totalprice / zsl`（zsl 取当月 `typeid=5` 行的数量）。
2. `update typeid=5`（当月、该货品）`set Goodsfee = newPrice`。
3. 回填 `typeid=12`（非采购入库）单价：先取当月 `typeid=8` → 再取 `typeid=5` → 再 `l_goods.taxprice`（仅当 Goodsfee=0）。
4. 回填出库价：`typeid in (6,7,14,9,15)` 的 `Goodsfee = 当月 (5,12,8) 加权平均`。
5. 回写**下月 `typeid=8`** 单价 = 当月 (5,12,8) 的 `Σ(zsl×价)/Σzsl`。

### 7.4 添加半成品制费 `addsemisfee`（⑤ 页「点击添加」）

校验 `zf≠0` + 年/月必填；事务内 `delete typeid=36 '2026-11'` → `insert (0,36,'2026-11',zsl=1,FCostPrice=zf,remark='半成品制费')`。

### 三个写操作一览

| 操作 | 接口 | 页面 | 改动的行 | 连带重算 |
| --- | --- | --- | --- | --- |
| 均摊制费 | `allocatefee` | ① 产成品 | 32/34/35 重建；1(成品入库/外协)、13 的 fee；2/3/10/18 的 fee+料；**下月 0 重建** | 下月期初（漏 17） |
| 改价 | `updateprice` | ② 原材料 | 5、12、6/7/14/9/15 的 Goodsfee；**下月 8** 的 Goodsfee | 下月原材料期初单价 |
| 添加半成品制费 | `addsemisfee` | ⑤ 半成品 | 36 重建（goodsid=0） | 无（只影响顶部显示） |

> 三者都是**直接改台账表 CF_BalanceData**（不改源单据）。月结任务入口有闸门不会重跑，所以改动会一直生效；但一旦以后手工补跑月结，这些手工改过的单价/期初会被覆盖。操作前建议先导出备份该月相关行。

## 8. 月结任务 `GoodsStockJZ()` —— 所有数的来源

- **入口**：`FORTOO.Bussiness/Jobs/Impl/TimingTaskService.cs` → `GoodsStockJZ()`（约 135~758 行）
- **定时**：`appsettings.Production.json` → `"Interval": "0 0 2 1 * ?"`（每月 1 号 02:00）

> **入口闸门：**`maxmon = select max(Ftime) from CF_BalanceData where typeid=0`；若 `maxmon == 当前月(yyyy-MM)` → **判定已结转，整段跳过**。  
>  否则 `startmon = 上月`、`endmon = 本月`、`starttime/endtime = 上月1日 ~ 本月1日`，然后一条条 INSERT/UPDATE 往下走。  
>  → 不是幂等重算，是「一次性打标」；没有官方「重跑月结」入口。

### 执行顺序（与代码行号对应）

| # | 行号 | 写入 / 更新 | typeid |
| --- | --- | --- | --- |
| 1 | 150~165 | 原材料采购（`p_ordercheckdetail`，cid≠−1、l.typeid≠19、zfz=0） | 5 |
| 2 | 167~180 | 分厂验收当采购（`c_factorydetail`，l.typeid=19，remark 也是「原材料采购」） | 5 |
| 3 | 187~199 | 非采购入库（`p_ordercheckdetail` cid=−1） | 12 |
| 4 | 203~215 | 分厂退多发数（`F_CstReturnDetail`，流程 2054 已审） | 12 |
| 5 | 223~229 | 回填 typeid=12 单价（8 → 5 → l_goods.taxprice） | — |
| 6 | 233~245 | 本月领料（`c_Warehousingdetail`+`c_Warehousing`+`c_draw`） | 6 |
| 7 | 254~266 | 其他出库（`p_outcheck` FStatus=1） | 7 |
| 8 | 273~285 | 分厂补料 | 14 |
| 9 | 292~304 | 盘盈盘亏（非成品，流程 2055） | 15 |
| 10 | 317~329 | 报废（非成品，流程 2064） | 16 |
| 11 | 336~348 | 报废（成品，流程 2064） | 17 |
| 12 | 355~367 | **原材料期末 `qmclsql`** → 写**下月**「上月结余」：`(8,5,12,15) − 6 − 7 − 16`，净量>0 | 8 |
| 13 | 379~388 | 回写 6/7/14/9/15/16 出库价 = 当月 (5,12,8) 加权；回写下月 8 单价；更新 `l_goods.taxprice` | — |
| 14 | 400~415 | 更新 `l_goods` 未税价 / `bomzf` / `bomwlf` | — |
| 15 | 419~432 | 成品入库（`a_codescanrecord`，成品 remark='成品入库'） | 1 |
| 16 | 439~454 | 外协验收（`c_factorydetail`，remark='外协验收'） | 1 |
| 17 | 459~495 | 分组件拆 BOM 子件行（pid / 轮询分摊制费） | 1 |
| 18 | 503~519 | 月度发货（l.typeid=12） | 2 |
| 19 | 523~549 | 月度发货分组件（按 jhsl 比例拆） | 2 |
| 20 | 553~569 | 月度发货非成品（l.typeid≠12） | 13 |
| 21 | 573~584 | 销售退货（num<0 → SUM(−Num)） | 3 |
| 22 | 593~604 | 系统改制（`F_GoodsChangeDetail` ftype in 5,6） | 3 |
| 23 | 609~620 | 改制物料费（`F_GoodsChangeRequired`） | 33 |
| 24 | 626~637 | 成品盘盈盘亏（流程 2067） | 18 |
| 25 | 646 | 用当月 (0,1) 加权平均回写 `2,3,10,11,17,18` 的 fee / Goodsfee | — |
| 26 | 650~661 | **产成品期初 `jcsql`** → 写**下月**「上月结余」：`(0,1,18) − (2,17) + 3销售退货 − 3系统改制`，净量>0 | 0 |
| 27 | 679 | 回写下月 `typeid=0` 单价（当月 (0,1) 加权） | — |
| 28 | 683 / 687 | 更新原料退货成本（3 销售退货·非成品）/ 非成品销售成本（13） | — |
| 29 | 691~702 | 多发数结转（`c_factorygoods.sl`，ROUND 2 位，按 traderid 落分厂） | 9 |
| 30 | 710~721 | 外协半成品（分厂未回：`c_drawdetail.sl − 已验收`） | 10 |
| 31 | 731~742 | 车间半成品（`a_contractorderdetail` → factoryid 3/2） | 11 |

注：typeid 32 / 34 / 35 / 36 **不在月结里**，只由页面按钮（均摊制费 / 添加半成品制费）写入；typeid 38 在本仓库无写入点。

## 9. 实测核对（saas-test 测试库 · 只读 SELECT）

库：`newsaas @ pgm-bp12te7k0edexzo2no.pg.rds.aliyuncs.com:5432`（**测试库**，schema `dbo`）；全部 SELECT，未写库。SQL 从 `CfBalanceDataRepo.cs` 原样抽取（verbatim string → format 参数）执行。

### 9.1 月份行数分布

| FTime | 行数 | typeid 个数 | typeid 列表 |
| --- | --- | --- | --- |
| 2026-12 | 9,230 | 2 | 0, 8（只有下月期初：0 → 3,863 行 / 8 → 5,367 行） |
| 2026-11 | 30,844 | 19 | 0,1,2,3,5,6,7,8,9,10,11,12,13,14,15,16,17,18,33 |
| 2026-10 | 36,128 | 22 | …+ 32,34,35,38（当月做过均摊、有盘库） |
| 2026-09 | 30,900 | 20 | …+ 32,34,35 |
| 2026-08 | 31,877 | 20 | …+ 32,34,35,36 |
| 2026-07 | 31,371 | 22 | …+ 16,17,32,34,35,36 |
| 2026-06 | 30,399 | 20 | …+ 32,34,35,36 |
| 2026-05 | 31,280 | 20 | …+ 32,34,35,36 |

结论：`max(Ftime) where typeid=0` = **2026-12** = 当前月 → 说明 2026-11 已结转、2026-12 只有两个期初 typeid（0 与 8）。

### 9.2 2026-11 的 typeid 分布（月结一次跑出来的）

| typeid | remark | 行数 | Σzsl | typeid | remark | 行数 | Σzsl |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 上月结余 | 3,792 | 1,937,124 | 11 | 车间半成品 | 761 | 10,727 |
| 1 | 成品入库 | 4,341 | 52,496 | 12 | 分厂退多发数 | 448 | 462,141.92 |
| 1 | 外协验收 | 1,649 | 600,595 | 12 | 非采购入库 | 172 | 721,492.04 |
| 2 | 月度发货 | 5,500 | 501,329 | 13 | 月度发货非成品 | 106 | 79,156 |
| 2 | 月度发货分组件 | 461 | 68,742 | 14 | 分厂补料 | 91 | 56,391.30 |
| 3 | 系统改制 | 29 | 11,179 | 15 | 盘盈盘亏 | 59 | 28,340.44 |
| 3 | 销售退货 | 30 | 481 | 16 | 报废 | 24 | 12,068 |
| 5 | 原材料采购 | 817 | 10,448,741 | 17 | 报废 | 4 | 304 |
| 6 | 本月领料 | 2,560 | 10,876,617.84 | 18 | 成品盘盈盘亏 | 6 | −36 |
| 7 | 其他出库 | 1,181 | 1,662,415.78 | 33 | 改制物料费 | 1 | 1 |
| 8 | 上月结余 | 5,244 | 13,663,259.04 | 9 | 多发数结转 | 2,656 | 2,991,368.47 |
| 10 | 外协半成品 | 912 | 287,356 | 2026-11 无 32/34/35（未做均摊）、无 36、无 38 |  |  |  |

### 9.3 五张报表 SQL 实跑（2026-11）

| 报表 | 行数 | 唯一键检查 | 关键合计 |
| --- | --- | --- | --- |
| ① 产成品收发存明细表 | 7,725 | goodsid 无重复 | 期初 867,924 ｜ 入库合计 1,538,901 ｜ 出库合计 598,411 ｜ 报废 304 ｜ 盘盈盘亏 −36 ｜ 期末 947,767 |
| ② 原材料收发存明细表 | 5,364 | goodsid 无重复 | 期初 13,671,196.17 ｜ 采购 10,448,741 ｜ 非采+退料 1,183,633.96 ｜ 入库合计 25,303,571.14 ｜ 出库合计 12,539,033.63 ｜ 期末 12,780,809.97 |
| ③ 分车间产成品收发汇总表 | 1,899 | (facname,code) 无重复 | 19 个分车间 ｜ Σ上月未回 343,585 ｜ Σ本月入库 600,595 ｜ Σ期末未回 287,356 ｜ 推算已验收 656,824 |
| ④ 分车间原材料收发存明细表 | 5,009 | (goodsid,factoryid) 无重复 | 24 个分车间 ｜ Σ期初 2,803,068.17 ｜ Σ领用 12,538,418.15 ｜ Σ结转 2,991,368.47 ｜ 盘盈盘亏 0 ｜ bcpsl 1,733 组 / 8,559,704.42 |
| ⑤ 半成品明细表 | 761 | **有重复**：655 个 (facname,code) 组合 | Σ数量 10,727 ｜ Σ总金额 689,019.67 |

### 9.4 恒等式核对（按报表自己的列）

| 表 | 核对式 | 结果 |
| --- | --- | --- |
| ① 产成品 | `入库合计 − 出库合计 − 报废 + 盘盈盘亏 = 期末` | 7,725 行：**7,630 一致**；91 行「净量 ≤ 0 → 下月期初不写（页面期末显示 0），等式左边 ≤ 0」；**4 行未扣报废**（见 9.5） |
| ② 原材料 | `入库合计 + 盘盈盘亏 − 出库合计 − 报废 = 期末` | 5,364 行：**5,362 一致**；2 行差 **0.01**（`2.01.1064.00` 6354.68 vs 6354.69；`2.01.1186.00` 1737.56 vs 1737.57 → 4 位小数合计后 2 位舍入） |
| ③ 分车间产成品 | `上月未回 + 本月入库 − 期末未回 = 本月已验收` | 656,824 > 0 ✓（表里不显示已验收列） |
| ④ 分车间原材料 | —（不是经典收发存） | 期初/结转取 `typeid=9`（多发数余额），领用(6,7) 不参与结转 |
| ⑤ 半成品 | —（无收发存公式） | 761 行 / 655 组合（同车间同货品多行） |

### 9.5 发现：均摊制费重算下月期初时漏扣成品报废（typeid=17）

| 位置 | 下月期初公式 |
| --- | --- |
| 月结 `jcsql`（TimingTaskService:650~661） | `(0,1,18) − (2,17) + 3销售退货 − 3系统改制`（净量 > 0 才写） |
| 均摊制费 `gxsql`（CfBalanceDataRepo:AllocateFeeAsync） | `(0,1,18) − (2) + 3销售退货 − 3系统改制`（净量 > 0 才写）　**← 少 17** |

**实证（2026-10 → 2026-11）：** 2026-10 存在 `32/34/35`（说明当月点过均摊）；该月有 `typeid=17` 报废的货品共 **15** 个 —— 它们 2026-11 的期初(0) 与「未扣 17」公式一致：**15/15**；与「扣 17」公式一致：**0/15**。

**2026-11 也有 4 例**（`10910003640 / 10910003641 / 10910004367 / 3010001182`）： 期初 100 + 报废 100 → 下月期初 100（应 0）；`3010001182`：期初 324 + 入库 4 − 报废 4 = 324，实际下月期初 **328**。（2026-11 当月无 32/34/35，这几例同样呈现「未扣 17」，可能是月结后又补录了报废或走过重算。）

> **影响：** 只要某月点过「点击均摊」，当月成品报废（17）就不会从下月期初里扣掉 → 下月期初数量/金额虚高；之后月结入口被闸门跳过，也不会自动修正。

## 10. 注意点 / 排查清单

1. **期末 = 下月期初行**：月结没跑（或失败）→ 全部期末为 0；月结入口是「一次性打标」（`max(Ftime) where typeid=0 = 当前月` 就跳过），**没有重跑入口**。一般每月 1 号 02:00 跑一次。
2. **负库存不结转**：`jcsql` / `qmclsql` 都带 `where 净量 > 0`，净量 ≤ 0 的货品下月不写期初（2026-11 产成品 91 行）。这些行页面期末显示 0，但「入库合计 − 出库合计 − 报废 + 盘盈盘亏」可能是负数。
3. **均摊制费漏扣 17**（§9.5）：点过均摊的月份，成品报废不会从下月期初扣掉（2026-10 实证 15/15）。
4. **「入库合计」含期初**（① ②）：别当「当月入库量」用，也别拿它的单价当「当月入库均价」。
5. ① **出库合计 = 销售出库 − 销售退货**；② **出库合计 = 6 + 7**（不含「销售出库」13/14 列）。
6. ② **「采购退货」三列恒为 0**（前端 slot + 导出写死；后端 `tl*` 字段（typeid=4）页面不用）；② 的「**生产领料**」把「其他出库(7)」并进去了。
7. ② **两套 SQL** 以 `2025-12-01` 切割：老月份 typeid=5 不聚合、驱动集不含 15/6 → 跨月对比口径不一致。
8. ④ 的「**原材料期初库存**」取 `typeid=9`（多发数结转），**不是 8（原材料期初）**；且「当月领用」不参与「当月结转」的计算。
9. ④ 驱动集是 `CF_BalanceData × a_factory` **笛卡尔 DISTINCT**，`a_factory` 没滤 `fislock=0` → 大表偏慢；分厂过滤只加在子查询里。
10. ④ 的 `typeid=38`（原材料盘库 / 无多发数盘亏）**本仓库无写入点**，实测只有 2026-10（2,535 行）。
11. ⑤ **制费 = fee×0.5**；「总金额」只含物料（`zsl×goodsfee`）；**未聚合**（同车间同货品可能多行）；导出列顺序与页面不同，标题写「半成品存明细表」。
12. ① 顶部「广德加工费」**页面不显示**（后端返回 `txtgdzf`，均摊时原值回传）。
13. 页面**默认月份 = 上个月**：月初月结没跑之前，默认月份 ≠ 最新数据 → 容易看到「期末全 0」。（2026-12 只有期初行、2026-11 是最近完整月）
14. ① 排序 `ORDER BY (SELECT NULL)` → 翻页顺序不保证稳定；① 额外 UNION 的 13/14 类行会让同一数量同时出现在四组列里。
15. **没有合计行**：5 张表页面与导出都是逐行、无合计；只有 ① 顶部费用汇总（后端返回 5 个字段，页面显示 4 个）+ ⑤ 顶部 1 个加工费字段。
16. 只有 ① ⑤ 有写操作入口（均摊 / 改价 / 添加制费），都是**直接改台账表**；操作前建议导出备份该月相关行。
17. 分厂下拉：③ `onlyGt4=true`（`fid>4 and fislock=0`）；④ `onlyGt4=false`（全部 `fislock=0`）。
18. **制费链路**：月结先给 fee 初值（`MaunPrice − bomzf` 等），只有点「均摊」才把车间/分车间/广德加工费按 `ManuPrice` 权重摊进去；不点均摊 → fee 一直是初值。

### 附：代码位置

| 层 | 文件 |
| --- | --- |
| 导航卡片页 | `fortoo-web/src/view/cwgl/endofperiod-new/index.vue` |
| 5 个子页 | `fortoo-web/src/view/cwgl/endofperiod-{product,stock,factoryproduct,factorystock,semis}/index.vue` |
| 前端路由 | `fortoo-web/src/router/index.js`（第 282~368 行，隐藏路由，权限码 32032~32036） |
| 前端 API | `fortoo-web/src/api/fortoo/financemanagement/cfbalancedata.js` |
| 控制器 | `fortoo-web-api/FORTOO.Api/Controllers/FinanceManagement/CfBalanceDataController.cs`（路由前缀 `/api/fortoo/cfbalancedata`） |
| Service（校验） | `FORTOO.Bussiness/FinanceManagement/Impl/CfBalanceDataService.cs` |
| **Repo（全部 SQL）** | `FORTOO.Dao/FinanceManagement/Impl/CfBalanceDataRepo.cs`（631 行） |
| DTO | `FORTOO.DTO/FinanceManagement/EndofperiodBO.cs` / `EndofperiodVO.cs` |
| **月结任务** | `FORTOO.Bussiness/Jobs/Impl/TimingTaskService.cs` → `GoodsStockJZ()`（135~758 行） |
| 定时配置 | `FORTOO.Api/appsettings.Production.json`：`"Interval": "0 0 2 1 * ?"`，`"JobName": "GoodsStockJZ"` |
| 菜单脚本 | `fortoo-web-api/docs/SQL_优化/menu_endofperiod_new.sql`（菜单 267，子菜单 470~474） |
| 老系统对照 | `haituo-saas-new/MonitorManager/Fortoo/CostOperation/Endofperiod{Product,Stock,FactoryProduct,FactoryStock,ProductSemis}.aspx.cs` |
