# 收银记录里的套装子项：加列和历史回填

套装（2 个及以上子项）卖出去时，小票行里的商品编码是整个套装的，看不出卖的是哪个子项。收银库的 `sales_order_detail`、`sales_return_record` 因此各加三个可空列：

| 列 | 内容 |
| --- | --- |
| `SetSaleKind` tinyint | 1 卖的是子项，2 卖的是整套，3 没分出子项；空 = 不是套装，或还没记 |
| `SetCodeId` nvarchar(50) | 子项编号（`ProductSetCode.SetCodeId`），只有 1 才有 |
| `SetItemNumber` nvarchar(50) | 卖的时候这个子项的货号（档案里没录货号的是它的条码），只有 1 才有 |

怎么认子项在 `BlazorApp.Shared/Helper/ProductSetSaleClassifier.cs`，POS 接口、回填和主后台的库存都用它。

商品目录不带子项货号，换上带这个功能的 POS 接口不会让收银机重下目录。新版收银端另外拉一份「套装码清单」（Windows 跟着商品目录同步拉，大屏和手持每 30 分钟问一次；`GET /api/v1/catalog/sellable-items/set-codes`，每店不到 1 万行，没变就不重发），用来在购物车和历史订单里显示子项货号，上传订单时带上子项编号。拉不到就用上次那份，没有就不显示，不影响收银；旧版收银端不拉，服务端按扫的码认。

平时不用管：POS 接口启动后在后台自己加列，收到新订单后在后台补记。收单、退货、收银端都不依赖这三列，没有列、没记上都照常，只是看不到子项。下面的命令只有两种时候用：想在换新版之前先把列加好；要给以前的小票补记。

## 命令

用 POS 接口的镜像另起一个容器跑，跑完自己退出，不启动网站，也不跑后台任务。**不要 `docker exec` 进正在收单的容器里跑**，会和收单抢内存。连接串沿用那份受保护的生产配置，不写在命令行里。

在 POS 接口的 compose 目录下：

```bash
docker compose -f docker-compose.hotbargain.yml run --rm --no-deps hbpos-api --set-sales=columns
```

```bash
docker compose -f docker-compose.hotbargain.yml run --rm --no-deps hbpos-api --set-sales=backfill --from=2026-12-01 --to=2026-12-31
```

退出码：0 成功，1 执行失败，2 参数写错（参数写错一律不执行）。

回填的参数：

| 参数 | 说明 |
| --- | --- |
| `--from`、`--to` | 分店当地日期，`yyyy-MM-dd`，首尾两天都算，必填 |
| `--store` | 分店编码；不写 = 这段时间有小票的全部分店 |
| `--apply` | **带上才写库**；不带只读、只报数 |
| `--batch-days` | 几天一批，1–31，默认 7 |
| `--pause-ms` | 每批之间歇多久，默认 200 毫秒 |

## 回填步骤

回填只填 `SetSaleKind` 还空着的行，不改金额、数量、条码，也不动订单的更新时间，不会触发销售统计重算。中途停了、重跑、和正在收的单撞上都没关系。

1. 确认连的是生产收银库，并确认有当天的数据库备份。
2. 先加列（`--set-sales=columns`；已经有了会直接成功）。
3. 选一家店、最近 7 天，不带 `--apply` 预览。看「子项 / 整套 / 没分出子项」三个数：绝大多数应该是子项；没分出子项多的，多半是几个子项共用一个条码，要先改商品档案。
4. 同样的范围加 `--apply`。抽几张小票在后台「收银记录」里对照，再对一遍这几张小票的金额没变。
5. 再放大到全部分店，从近往远一段一段补。避开收银高峰和每晚的销量全量刷新（悉尼时间约 23:00）。
6. 补完不带 `--apply` 再跑一次同样的范围，三个数都应该是 0。

能补到多早：2025 年 5 月起，套装的小票都记着扫的码，可以补。更早的没有核对过，先预览看一看再决定。

补记用的是**现在**的商品档案和价格。扫主码卖的要靠价格认：卖了之后又改过价的，可能认成另一种。扫子项码卖的不受影响。

主后台的库存计算不依赖回填：没记过的小票，它自己按同一套规则现认。回填只影响后台「收银记录」、员工 App「销售订单」和收银端「历史订单」里老小票的显示，以及按子项货号搜老小票（没补的只能搜到直接扫子项码的）。

## 核对

```sql
SELECT [SetSaleKind], COUNT(*) AS lines
FROM [dbo].[sales_order_detail] AS d WITH (NOLOCK)
INNER JOIN [dbo].[sales_order] AS o WITH (NOLOCK) ON o.[OrderGuid] = d.[OrderGuid]
WHERE o.[BranchCode] = '分店编码' AND o.[OrderTime] >= '2026-12-25' AND o.[OrderTime] < '2027-01-01'
GROUP BY [SetSaleKind];
```

`SetSaleKind` 为空的那一组是普通商品，数量最多，正常。

POS 接口日志里可能出现的三种警告：

| 日志 | 意思 | 怎么办 |
| --- | --- | --- |
| `POSM set-sale columns are not ready` | 加列没成功（表正忙、没有权限、连不上） | 会自己隔 1–10 分钟重试；一直不好就查数据库账号有没有加列的权限，或先用命令加 |
| `Set-sale record failed orderGuid=…` | 这一单试了三次都没记上，跳过了 | 用回填补那一天 |
| `Order set-sale queue is full` | 积压太多，新来的先不排队 | 恢复后用回填补那几天 |

进程被强行结束时，排队还没补记的几单没有日志，也用回填补。

## 回退

- 换回旧版 POS 接口或主后台就行，不用删列：都是可空列，旧版不读不写。
- 补记的内容认错了要重来：先按分店和日期把这三列清空（`UPDATE … SET [SetSaleKind] = NULL, [SetCodeId] = NULL, [SetItemNumber] = NULL`，带上范围条件，先数行数、先备份），再重新回填。
- 真要删列：先换回旧版，再删，然后**重启主后台**。主后台探到有这几列后会一直记着，不重启就会继续去查已经没有的列。
