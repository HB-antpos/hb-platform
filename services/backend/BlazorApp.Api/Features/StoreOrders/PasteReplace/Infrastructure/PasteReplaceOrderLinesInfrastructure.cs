using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreOrders.Common;
using BlazorApp.Api.Features.StoreOrders.PasteReplace.Domain;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreOrders.PasteReplace.Infrastructure;

internal interface IPasteReplaceOrderLinesInfrastructure
{
    Task<WareHouseOrder?> GetEditableOrderAsync(string orderGuid);

    /// <summary>
    /// canRecordReturns：建任务的请求里判定好的「分店订单退货」权限快照（后台任务里拿不到登录人）。
    /// 默认 false = 不放行退货行，负数照旧过滤，与改动前行为一致。
    /// </summary>
    Task<PasteReplaceMutationPlan> PrepareAsync(
        WareHouseOrder order,
        IReadOnlyCollection<ProductQuantityDto> items,
        string targetField,
        bool canRecordReturns = false
    );

    Task ApplyAsync(PasteReplaceMutationPlan plan);
}

internal sealed class PasteReplaceOrderLinesInfrastructure(
    SqlSugarContext context,
    IHttpContextAccessor httpContextAccessor
) : IPasteReplaceOrderLinesInfrastructure
{
    private readonly ISqlSugarClient _db = context.Db;

    public async Task<WareHouseOrder?> GetEditableOrderAsync(string orderGuid)
    {
        var order = await _db.Queryable<WareHouseOrder>()
            .Where(candidate => candidate.OrderGUID == orderGuid && !candidate.IsDeleted)
            .FirstAsync();

        // 允许购物车、已提交、配货中继续编辑；已完成订单保持只读。
        return order != null && (order.FlowStatus == 0 || order.FlowStatus == 1 || order.FlowStatus == 3)
            ? order
            : null;
    }

    public async Task<PasteReplaceMutationPlan> PrepareAsync(
        WareHouseOrder order,
        IReadOnlyCollection<ProductQuantityDto> items,
        string targetField,
        bool canRecordReturns = false
    )
    {
        // 退货行只在「写入发货数量 + 有退货权限」时放行；否则负数照旧过滤，下面的退货分支不会走到。
        var allowReturnLines = PasteReplaceOrderLinesRules.AllowsReturnLines(
            targetField,
            canRecordReturns
        );
        var importableItems = PasteReplaceOrderLinesRules.NormalizeImportableItems(
            items,
            allowReturnLines
        );
        if (importableItems.Count == 0)
        {
            return new PasteReplaceMutationPlan(
                order.OrderGUID,
                Array.Empty<string>(),
                Array.Empty<WareHouseOrderDetails>(),
                Array.Empty<WareHouseOrderDetails>()
            );
        }

        var now = DateTime.Now;
        var currentUser = httpContextAccessor.HttpContext?.User?.Identity?.Name ?? "System";
        var productCodes = importableItems
            .Select(item => item.ProductCode)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        // Excel 粘贴常见 200+ 行，批量读取基础资料和现有明细，避免逐行查询。
        var existingDetails = await _db.Queryable<WareHouseOrderDetails>()
            .Where(detail =>
                detail.OrderGUID == order.OrderGUID
                && detail.ProductCode != null
                && productCodes.Contains(detail.ProductCode)
            )
            .ToListAsync();
        var detailByProductCode = existingDetails
            .Where(detail => !string.IsNullOrWhiteSpace(detail.ProductCode))
            .GroupBy(detail => detail.ProductCode!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.OrderBy(detail => detail.IsDeleted ? 1 : 0).First(),
                StringComparer.OrdinalIgnoreCase
            );

        var warehouseProducts = await _db.Queryable<WarehouseProduct>()
            .Where(product => productCodes.Contains(product.ProductCode))
            .ToListAsync();
        var warehouseProductByCode = warehouseProducts
            .GroupBy(product => product.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.First(),
                StringComparer.OrdinalIgnoreCase
            );

        // 非仓库商品（没有仓库商品记录，或记录已删除）的价格取商品主档：进口价 = 进货价，零售价 = 主档零售价，
        // 与解析预览（LookupNonWarehouseAsync）同一口径；否则 Excel 没带价格列时会写成 0 元。
        var nonWarehouseCodes = productCodes
            .Where(code =>
                !warehouseProductByCode.TryGetValue(code, out var warehouseProduct)
                || warehouseProduct.IsDeleted
            )
            .ToList();
        var productMasters = nonWarehouseCodes.Count == 0
            ? new List<PasteProductMasterPriceRow>()
            : await _db.Queryable<Product>()
                .Where(product =>
                    product.ProductCode != null
                    && nonWarehouseCodes.Contains(product.ProductCode)
                )
                .Select(product => new PasteProductMasterPriceRow
                {
                    ProductCode = product.ProductCode!,
                    PurchasePrice = product.PurchasePrice,
                    RetailPrice = product.RetailPrice,
                })
                .ToListAsync();
        foreach (var master in productMasters)
        {
            warehouseProductByCode[master.ProductCode] = new WarehouseProduct
            {
                ProductCode = master.ProductCode,
                OEMPrice = master.RetailPrice ?? 0,
                ImportPrice = master.PurchasePrice ?? 0,
                MinOrderQuantity = 1,
            };
        }

        foreach (var productCode in nonWarehouseCodes)
        {
            if (!warehouseProductByCode.ContainsKey(productCode))
            {
                throw new Exception($"Product {productCode} not found");
            }
        }

        var insertedDetails = new List<WareHouseOrderDetails>();
        var touchedDetails = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var detailsToDelete = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // 本单还没有（或只有软删行）的退货商品，Excel 又没带价格时，进口价取该店该商品上次正发货的价格。
        // 只为这些行批量查一次，普通粘贴不会多这条查询。
        var lastShippedImportPriceByCode = await LoadLastShippedImportPricesAsync(
            order,
            importableItems
                .Where(item =>
                    item.Quantity < 0
                    && !item.ImportPrice.HasValue
                    && (
                        !detailByProductCode.TryGetValue(item.ProductCode, out var existingLine)
                        || existingLine.IsDeleted
                    )
                )
                .Select(item => item.ProductCode)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList()
        );

        foreach (var item in importableItems)
        {
            // 上面已保证每个商品都有价格来源：仓库商品用仓库价，非仓库商品用主档价。
            var warehouseProduct = warehouseProductByCode[item.ProductCode];

            if (item.Quantity < 0)
            {
                // 负数发货 = 退货行（只有放行退货行时才会进到这里）。
                ApplyReturnItem(
                    order,
                    item,
                    canRecordReturns,
                    warehouseProduct,
                    detailByProductCode,
                    lastShippedImportPriceByCode,
                    insertedDetails,
                    touchedDetails,
                    detailsToDelete,
                    now,
                    currentUser
                );
                continue;
            }

            // 正数 / 0 的粘贴行不碰退货行（发货数量为负）：不能覆盖 / 清零已有退货行。
            // 活的退货行整行跳过；已软删的退货行被「复活」时先清掉退货痕迹，当作普通空行处理。
            if (
                detailByProductCode.TryGetValue(item.ProductCode, out var returnLine)
                && (returnLine.AllocQuantity ?? 0) < 0
            )
            {
                if (!returnLine.IsDeleted)
                {
                    continue;
                }

                returnLine.AllocQuantity = 0;
                returnLine.ReturnReason = null;
                returnLine.ReturnDisposition = null;
                returnLine.ReturnNote = null;
            }

            var isNewDetail = false;
            if (!detailByProductCode.TryGetValue(item.ProductCode, out var detail))
            {
                isNewDetail = true;
                detail = new WareHouseOrderDetails
                {
                    DetailGUID = UuidHelper.GenerateUuid7(),
                    OrderGUID = order.OrderGUID,
                    StoreCode = order.StoreCode,
                    ProductCode = item.ProductCode,
                    Quantity = 0,
                    AllocQuantity = 0,
                    OEMPrice = warehouseProduct.OEMPrice ?? 0,
                    OEMAmount = 0,
                    ImportPrice = item.ImportPrice ?? warehouseProduct.ImportPrice ?? 0,
                    ImportAmount = 0,
                    IsDeleted = false,
                    CreatedAt = now,
                    UpdatedAt = now,
                    CreatedBy = currentUser,
                    UpdatedBy = currentUser,
                };
                detailByProductCode[item.ProductCode] = detail;
                insertedDetails.Add(detail);
            }
            else if (item.ImportPrice.HasValue)
            {
                detail.ImportPrice = item.ImportPrice.Value;
            }

            // 再次粘贴软删商品时复活原明细，沿用原有 DetailGUID。
            detail.IsDeleted = false;

            var nextQuantity = item.Quantity;
            if (
                string.Equals(
                    item.Action,
                    StoreOrderPasteActions.Append,
                    StringComparison.OrdinalIgnoreCase
                )
            )
            {
                // 同一批重复货号按输入顺序叠加当前内存值。
                nextQuantity = string.Equals(
                    targetField,
                    StoreOrderPasteTargetFields.Quantity,
                    StringComparison.OrdinalIgnoreCase
                )
                    ? (detail.Quantity ?? 0) + item.Quantity
                    : (detail.AllocQuantity ?? 0) + item.Quantity;
            }

            if (
                string.Equals(
                    targetField,
                    StoreOrderPasteTargetFields.Quantity,
                    StringComparison.OrdinalIgnoreCase
                )
            )
            {
                detail.Quantity = nextQuantity;
            }
            else
            {
                detail.AllocQuantity = nextQuantity;
            }

            var allocQuantity = detail.AllocQuantity ?? 0;
            detail.OEMAmount = allocQuantity * (detail.OEMPrice ?? 0);
            // ImportAmount 是订货金额；发货/发票金额只在 DTO 中按 AllocQuantity 派生。
            detail.ImportAmount = PasteReplaceOrderLinesRules.CalculateImportAmount(
                detail.Quantity,
                detail.ImportPrice
            );
            detail.UpdatedAt = now;
            detail.UpdatedBy = currentUser;

            // 空行 = 订货数量 <= 0 且发货数量恰好为 0（发货数量为负的是退货行，上面已单独处理，不会走到这里）。
            if ((detail.Quantity ?? 0) <= 0 && allocQuantity == 0)
            {
                if (!isNewDetail && !string.IsNullOrWhiteSpace(detail.DetailGUID))
                {
                    detailsToDelete.Add(detail.DetailGUID);
                }
                continue;
            }

            if (!isNewDetail && !string.IsNullOrWhiteSpace(detail.DetailGUID))
            {
                touchedDetails.Add(detail.DetailGUID);
            }
        }

        // 新增行里发货数量为负的是退货行，同样要落库（用 != 0，而不是 > 0）。
        var detailsToInsert = insertedDetails
            .Where(detail => (detail.Quantity ?? 0) > 0 || (detail.AllocQuantity ?? 0) != 0)
            .ToList();
        var detailsToUpdate = existingDetails
            .Where(detail =>
                !string.IsNullOrWhiteSpace(detail.DetailGUID)
                && touchedDetails.Contains(detail.DetailGUID)
                && !detailsToDelete.Contains(detail.DetailGUID)
            )
            .ToList();

        return new PasteReplaceMutationPlan(
            order.OrderGUID,
            detailsToDelete.ToList(),
            detailsToUpdate,
            detailsToInsert
        );
    }

    /// <summary>
    /// 把一行负数发货写成退货行。规则与明细保存共用 <see cref="StoreOrderReturnRules.Evaluate"/>
    /// （必须有原因、本单已有订货的商品不能退等）；任何一行不合规都抛 <see cref="StoreOrderReturnRuleException"/>，
    /// 此时还没开始写库，整批都不落库。
    /// 退货行固定按「设置为 −N」处理，不追加：重复导入同一份表不会越退越多。
    /// </summary>
    private static void ApplyReturnItem(
        WareHouseOrder order,
        ProductQuantityDto item,
        bool canRecordReturns,
        WarehouseProduct warehouseProduct,
        Dictionary<string, WareHouseOrderDetails> detailByProductCode,
        IReadOnlyDictionary<string, decimal> lastShippedImportPriceByCode,
        List<WareHouseOrderDetails> insertedDetails,
        HashSet<string> touchedDetails,
        HashSet<string> detailsToDelete,
        DateTime now,
        string currentUser
    )
    {
        detailByProductCode.TryGetValue(item.ProductCode, out var detail);
        // 已软删的行等同于「本单没有该商品」：它的订货数量、旧退货字段都不参与判定。
        var liveDetail = detail is { IsDeleted: false } ? detail : null;

        var decision = StoreOrderReturnRules.Evaluate(
            canRecordReturns,
            item.Quantity,
            liveDetail?.Quantity,
            liveDetail?.AllocQuantity,
            liveDetail?.ReturnReason,
            liveDetail?.ReturnDisposition,
            liveDetail?.ReturnNote,
            new StoreOrderReturnLineRequest(
                item.ReturnReason,
                item.ReturnDisposition,
                item.ReturnNote
            )
        );
        if (decision.Error != null)
        {
            // 带上商品编码，方便在一批里定位是哪一行不合规。
            throw new StoreOrderReturnRuleException($"{item.ProductCode}：{decision.Error}");
        }

        var isNewDetail = detail == null;
        if (detail == null)
        {
            detail = new WareHouseOrderDetails
            {
                DetailGUID = UuidHelper.GenerateUuid7(),
                OrderGUID = order.OrderGUID,
                StoreCode = order.StoreCode,
                ProductCode = item.ProductCode,
                Quantity = 0,
                AllocQuantity = 0,
                OEMPrice = warehouseProduct.OEMPrice ?? 0,
                OEMAmount = 0,
                ImportPrice = 0,
                ImportAmount = 0,
                IsDeleted = false,
                CreatedAt = now,
                UpdatedAt = now,
                CreatedBy = currentUser,
                UpdatedBy = currentUser,
            };
            detailByProductCode[item.ProductCode] = detail;
            insertedDetails.Add(detail);
        }

        if (liveDetail == null)
        {
            // 新建 / 复活软删行：退货行的订货数量恒为 0；
            // 进口价按「Excel 价格列 → 该店该商品上次正发货价 → 商品进口价」取（退货按原价冲减）。
            detail.Quantity = 0;
            detail.ImportPrice =
                item.ImportPrice
                ?? (
                    lastShippedImportPriceByCode.TryGetValue(item.ProductCode, out var lastPrice)
                        ? lastPrice
                        : (decimal?)null
                )
                ?? warehouseProduct.ImportPrice
                ?? 0;
        }
        else if (item.ImportPrice.HasValue)
        {
            // 本单已有的行：Excel 带了价格才改，否则沿用这一行原来的发货价。
            detail.ImportPrice = item.ImportPrice.Value;
        }

        detail.IsDeleted = false;
        detail.AllocQuantity = item.Quantity;
        detail.ReturnReason = decision.Reason;
        detail.ReturnDisposition = decision.Disposition;
        detail.ReturnNote = decision.Note;
        // 金额口径与普通行一致：OEMAmount 按发货数量（退货行为负 = 冲减）；ImportAmount 是订货金额，退货行订货为 0。
        detail.OEMAmount = item.Quantity * (detail.OEMPrice ?? 0);
        detail.ImportAmount = PasteReplaceOrderLinesRules.CalculateImportAmount(
            detail.Quantity,
            detail.ImportPrice
        );
        detail.UpdatedAt = now;
        detail.UpdatedBy = currentUser;

        if (!isNewDetail && !string.IsNullOrWhiteSpace(detail.DetailGUID))
        {
            touchedDetails.Add(detail.DetailGUID);
            // 同一批里前面的行把它清零过（已进待删清单）时要撤回，否则这条退货行会被删掉。
            detailsToDelete.Remove(detail.DetailGUID);
        }
    }

    /// <summary>
    /// 批量取「该店这些商品最近一次正发货的进口价」，口径与单行录入退货一致（排除本单、排除软删行）。
    /// 条件只用 &gt; 0 的直接比较，不写 x.Col.HasValue &amp;&amp; …（SQL Server 下会把值为 0 的行误排除，见 #904）。
    /// </summary>
    private async Task<IReadOnlyDictionary<string, decimal>> LoadLastShippedImportPricesAsync(
        WareHouseOrder order,
        IReadOnlyCollection<string> productCodes
    )
    {
        var priceByCode = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        var storeCode = order.StoreCode;
        if (productCodes.Count == 0 || string.IsNullOrWhiteSpace(storeCode))
        {
            return priceByCode;
        }

        var codes = productCodes.ToList();
        var orderGuid = order.OrderGUID;
        var rows = await _db.Queryable<WareHouseOrderDetails>()
            .Where(detail =>
                detail.StoreCode == storeCode
                && detail.ProductCode != null
                && codes.Contains(detail.ProductCode)
                && detail.OrderGUID != orderGuid
                && !detail.IsDeleted
                && detail.AllocQuantity > 0
                && detail.ImportPrice > 0
            )
            .OrderBy(detail => detail.CreatedAt, OrderByType.Desc)
            .Select(detail => new PasteLastShippedImportPriceRow
            {
                ProductCode = detail.ProductCode!,
                ImportPrice = detail.ImportPrice ?? 0,
            })
            .ToListAsync();

        // 已按创建时间倒序：每个商品第一次出现的那条就是最近一次正发货。
        foreach (var row in rows)
        {
            if (row.ImportPrice > 0)
            {
                priceByCode.TryAdd(row.ProductCode, row.ImportPrice);
            }
        }

        return priceByCode;
    }

    public async Task ApplyAsync(PasteReplaceMutationPlan plan)
    {
        try
        {
            // Command 的唯一事务边界：明细写入与订单金额/修订号一起提交或回滚。
            _db.Ado.BeginTran();

            if (plan.DetailGuidsToDelete.Count > 0)
            {
                var detailGuids = plan.DetailGuidsToDelete.ToList();
                await _db.Deleteable<WareHouseOrderDetails>()
                    .Where(detail => detailGuids.Contains(detail.DetailGUID))
                    .ExecuteCommandAsync();
            }

            if (plan.DetailsToUpdate.Count > 0)
            {
                await _db.Updateable(plan.DetailsToUpdate.ToList()).ExecuteCommandAsync();
            }

            if (plan.DetailsToInsert.Count > 0)
            {
                await _db.Insertable(plan.DetailsToInsert.ToList()).ExecuteCommandAsync();
            }

            await UpdateOrderTotalAsync(plan.OrderGuid);
            _db.Ado.CommitTran();
        }
        catch
        {
            _db.Ado.RollbackTran();
            throw;
        }
    }

    private async Task<PasteReplaceOrderTotalRow?> UpdateOrderTotalAsync(
        string orderGuid,
        DateTime? previousUpdatedAt = null
    )
    {
        var summaryRow = await _db.Queryable<WareHouseOrderDetails>()
            .Where(detail => detail.OrderGUID == orderGuid && !detail.IsDeleted)
            .Select(detail => new PasteReplaceOrderTotalRow
            {
                TotalQuantity = SqlFunc.AggregateSum(detail.Quantity ?? 0),
                TotalSku = SqlFunc.AggregateDistinctCount(detail.ProductCode),
                TotalAmount = SqlFunc.AggregateSum(detail.OEMAmount ?? 0),
                TotalImportAmount = SqlFunc.AggregateSum(detail.ImportAmount ?? 0),
            })
            .FirstAsync();

        var totalOem = summaryRow?.TotalAmount ?? 0;
        var totalImport = summaryRow?.TotalImportAmount ?? 0;
        var (revisionAt, cartRevision) = ResolveNextCartRevision(previousUpdatedAt);
        if (summaryRow != null)
        {
            summaryRow.CartRevision = cartRevision;
        }

        await _db.Updateable<WareHouseOrder>()
            .SetColumns(order => new WareHouseOrder
            {
                OEMTotalAmount = totalOem,
                ImportTotalAmount = totalImport,
                UpdatedAt = revisionAt,
            })
            .Where(order => order.OrderGUID == orderGuid)
            .ExecuteCommandAsync();

        return summaryRow;
    }

    private static (DateTime RevisionAt, long CartRevision) ResolveNextCartRevision(
        DateTime? previousUpdatedAt,
        DateTime? nowOverride = null
    )
    {
        var now = nowOverride ?? DateTime.Now;
        var nowRevision = ToCartRevision(now);
        var previousRevision = previousUpdatedAt.HasValue
            ? ToCartRevision(previousUpdatedAt.Value)
            : 0;
        var nextRevision = Math.Max(nowRevision, previousRevision + 1);

        return (
            DateTimeOffset.FromUnixTimeMilliseconds(nextRevision).LocalDateTime,
            nextRevision
        );
    }

    private static long ToCartRevision(DateTime revisionAt)
    {
        return new DateTimeOffset(revisionAt).ToUnixTimeMilliseconds();
    }

    private sealed class PasteLastShippedImportPriceRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public decimal ImportPrice { get; set; }
    }

    private sealed class PasteProductMasterPriceRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public decimal? PurchasePrice { get; set; }
        public decimal? RetailPrice { get; set; }
    }

    private sealed class PasteReplaceOrderTotalRow
    {
        public long CartRevision { get; set; }
        public decimal TotalAmount { get; set; }
        public decimal TotalImportAmount { get; set; }
        public decimal TotalQuantity { get; set; }
        public int TotalSku { get; set; }
    }
}
