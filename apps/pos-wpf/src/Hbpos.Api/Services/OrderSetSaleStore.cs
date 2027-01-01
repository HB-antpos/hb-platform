using System.Data;
using System.Linq.Expressions;
using System.Text;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;
using Hbpos.Contracts.Orders;
using SqlSugar;

namespace Hbpos.Api.Services;

// 收银记录里「卖的是套装的哪个子项」（方案 docs/plans/2026-12-31-store-inventory.md 3.11）。
// sales_order_detail、sales_return_record 各有三个可空列：子项编号、子项货号、套装标记。
// 收单本身不碰这三列：订单先照常落库，再由后台认出子项补上（OrderSetSaleRecorder）；以前的订单用回填命令补（OrderSetSaleBackfill）。

/// <summary>一行认出来的结果，就是要写进三个套装列的内容。</summary>
/// <param name="RowId">销售明细或退货记录的主键。</param>
/// <param name="Kind">见 <see cref="ProductSetSaleKinds"/>。</param>
internal sealed record OrderSetSaleMark(bool IsReturn, string RowId, int Kind, string? SetCodeId, string? SetItemNumber);

/// <summary>收银库里还没认过的一行销售或退货。</summary>
/// <param name="HasOriginal">退货对上了原小票的那一行：引用号、码、价格都已经换成原小票那一行的，退回来的就是当时卖的那件。</param>
/// <param name="Original">原小票那一行已经认过的结果。</param>
internal sealed record OrderSetSaleRow(
    bool IsReturn,
    string RowId,
    string ProductCode,
    string? ReferenceCode,
    string? LookupCode,
    decimal UnitPrice,
    bool HasOriginal = false,
    OrderSetSaleMark? Original = null);

/// <summary>读收银库里还没认过的行，认出子项，写回去。收单后补记和历史回填共用。</summary>
internal sealed class OrderSetSaleStore(HbposSqlSugarContext dbContext)
{
    // 一条命令更新几行：每行 4 个参数，离 SQL Server 一条命令 2,100 个的上限还远。
    internal const int RowsPerCommand = 100;

    // 连接默认带 NOLOCK。这里读完要按主键写回去，不能读到没提交的订单，也不能因为页正在分裂漏读。
    private const string ReadCommitted = "WITH(READCOMMITTED)";

    private readonly ISqlSugarClient posm = dbContext.PosmDb;

    /// <summary>
    /// 一张订单里还没认过的行。必须是这家店这台设备的单：「订单已存在」的重试也会走到这里，
    /// 不核对的话，拿着别的店的订单号重发一次上传，就能给人家的小票写上假的子项。
    /// </summary>
    public Task<List<OrderSetSaleRow>> ReadOrderAsync(string orderGuid, string storeCode, string deviceCode) =>
        ReadAsync(order => order.OrderGuid == orderGuid && order.BranchCode == storeCode && order.DeviceCode == deviceCode);

    /// <summary>一家店 [from, until) 里还没认过的行，时间是分店当地时间。</summary>
    public Task<List<OrderSetSaleRow>> ReadStoreAsync(string storeCode, DateTime from, DateTime until) =>
        ReadAsync(order => order.BranchCode == storeCode && order.OrderTime >= from && order.OrderTime < until);

    private async Task<List<OrderSetSaleRow>> ReadAsync(Expression<Func<SalesOrder, bool>> orders)
    {
        var sales = await posm.Queryable<SalesOrder>()
            .InnerJoin<SalesOrderDetailSetSale>((order, line) => order.OrderGuid == line.OrderGuid)
            .With(ReadCommitted)
            .Where(orders)
            .Where((order, line) => line.SetSaleKind == null && line.ProductCode != null)
            .Select((order, line) => new
            {
                line.OrderDetailGuid,
                line.ProductCode,
                line.ReferenceGUID,
                line.Barcode,
                line.Price,
            })
            .ToListAsync();
        var returns = await posm.Queryable<SalesOrder>()
            .InnerJoin<SalesReturnRecordSetSale>((order, item) => order.OrderGuid == item.ReturnOrderGuid)
            .LeftJoin<SalesOrderDetailSetSale>((order, item, original) => item.OriginalOrderDetailGuid == original.OrderDetailGuid)
            .With(ReadCommitted)
            .Where(orders)
            .Where((order, item, original) => item.SetSaleKind == null)
            .Select((order, item, original) => new
            {
                item.ReturnDetailGuid,
                item.ProductCode,
                item.ReferenceGUID,
                item.ReturnQuantity,
                item.ReturnAmount,
                OriginalProductCode = original.ProductCode,
                OriginalReference = original.ReferenceGUID,
                OriginalBarcode = original.Barcode,
                OriginalPrice = original.Price,
                OriginalKind = original.SetSaleKind,
                OriginalSetCodeId = original.SetCodeId,
                OriginalSetItemNumber = original.SetItemNumber,
            })
            .ToListAsync();

        return sales
            .Select(line => new OrderSetSaleRow(
                IsReturn: false,
                line.OrderDetailGuid,
                line.ProductCode.Trim(),
                line.ReferenceGUID,
                line.Barcode,
                line.Price ?? 0m))
            .Concat(returns.Select(item =>
            {
                // 和主后台按子项汇总销量（StoreInventorySetSales）同一个取法，同一笔退货两边不能认成两样。
                var originalCode = item.OriginalProductCode?.Trim();
                var productCode = string.IsNullOrWhiteSpace(item.ProductCode) ? originalCode : item.ProductCode.Trim();
                if (!string.IsNullOrEmpty(originalCode)
                    && string.Equals(originalCode, productCode, StringComparison.OrdinalIgnoreCase))
                {
                    return new OrderSetSaleRow(
                        IsReturn: true,
                        item.ReturnDetailGuid,
                        originalCode,
                        item.OriginalReference,
                        item.OriginalBarcode,
                        item.OriginalPrice ?? 0m,
                        HasOriginal: true,
                        item.OriginalKind is { } kind
                            ? new OrderSetSaleMark(IsReturn: true, item.ReturnDetailGuid, kind, item.OriginalSetCodeId, item.OriginalSetItemNumber)
                            : null);
                }

                // 没有原小票的，退货记录里没存扫的码和单价，只能拿引用号和退款单价认。
                var quantity = Math.Abs(item.ReturnQuantity ?? 0m);
                return new OrderSetSaleRow(
                    IsReturn: true,
                    item.ReturnDetailGuid,
                    productCode ?? string.Empty,
                    item.ReferenceGUID,
                    LookupCode: null,
                    quantity == 0m ? 0m : Math.Abs(item.ReturnAmount ?? 0m) / quantity);
            }))
            .ToList();
    }

    /// <summary>认出每一行卖的是哪个子项；不是套装的行没有结果。纯计算。</summary>
    /// <param name="uploaded">收单时有：行号 → 收银端上传的那一行。历史回填没有。</param>
    public static List<OrderSetSaleMark> Classify(
        IEnumerable<OrderSetSaleRow> rows,
        IReadOnlyDictionary<string, ProductSetDefinition> sets,
        IReadOnlyDictionary<string, OrderLineSyncDto>? uploaded = null)
    {
        var marks = new List<OrderSetSaleMark>();
        foreach (var row in rows)
        {
            if (row.Original is not null)
            {
                // 退货照抄原小票那一行，不重新认：价格和条码后来可能都改过。
                marks.Add(row.Original);
                continue;
            }

            if (!sets.TryGetValue(row.ProductCode, out var set))
            {
                continue;
            }

            // 收银端上传的那一行最全：新版带着子项编号，没有原小票的退货也只有它有扫的码。有原小票的退货只按原小票认。
            var match = ProductSetSaleClassifier.Classify(
                set,
                !row.HasOriginal && uploaded?.GetValueOrDefault(row.RowId) is { } line
                    ? new ProductSetSaleLine(ClaimedSetCodeId(set, line), line.ReferenceCode, line.LookupCode, line.UnitPrice)
                    : new ProductSetSaleLine(null, row.ReferenceCode, row.LookupCode, row.UnitPrice));
            marks.Add(new OrderSetSaleMark(
                row.IsReturn,
                row.RowId,
                match.Kind,
                match.Child?.SetCodeId,
                string.IsNullOrWhiteSpace(match.Child?.ItemNumber) ? null : match.Child.ItemNumber.Trim()));
        }

        return marks;
    }

    /// <summary>
    /// 收银端带来的子项编号，是按这个码的原价认出来的。收银员把价改成了别的，卖的可能是共用这个码的另一个子项，也可能是整套：
    /// 这时当没带，照样按引用号、扫的码和收的价去认。
    /// </summary>
    private static string? ClaimedSetCodeId(ProductSetDefinition set, OrderLineSyncDto line) =>
        set.Children.Any(child =>
            child.RetailPrice == line.UnitPrice
            && string.Equals(child.SetCodeId.Trim(), line.SetCodeId?.Trim(), StringComparison.OrdinalIgnoreCase))
            ? line.SetCodeId
            : null;

    /// <summary>
    /// 按主键写回，只填还空着的行，返回真正写了几行。收单补记、上传重试、历史回填撞在一起也只有第一次算数。
    /// 不动更新时间和上传时间：销量统计靠它们判断哪天要重算，补个标记不该让统计重跑。
    /// </summary>
    public async Task<int> WriteAsync(IEnumerable<OrderSetSaleMark> marks, CancellationToken cancellationToken)
    {
        var written = 0;
        foreach (var batch in marks.Chunk(RowsPerCommand))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var sql = new StringBuilder();
            var parameters = new List<SugarParameter>(batch.Length * 4);
            for (var i = 0; i < batch.Length; i++)
            {
                var mark = batch[i];
                var (table, key) = mark.IsReturn
                    ? ("sales_return_record", "ReturnDetailGuid")
                    : ("sales_order_detail", "OrderDetailGuid");
                sql.AppendLine(
                    $"UPDATE [{table}] SET [SetCodeId] = @C{i}, [SetItemNumber] = @N{i}, [SetSaleKind] = @K{i} " +
                    $"WHERE [{key}] = @R{i} AND [SetSaleKind] IS NULL;");
                // 主键列是 varchar，参数也按 varchar 传，直接走主键定位。
                parameters.Add(new SugarParameter($"@R{i}", mark.RowId, System.Data.DbType.AnsiString));
                parameters.Add(new SugarParameter($"@K{i}", (byte)mark.Kind, System.Data.DbType.Byte));
                parameters.Add(new SugarParameter($"@C{i}", mark.SetCodeId, System.Data.DbType.String));
                parameters.Add(new SugarParameter($"@N{i}", mark.SetItemNumber, System.Data.DbType.String));
            }

            written += await posm.Ado.ExecuteCommandAsync(sql.ToString(), parameters);
        }

        return written;
    }
}

/// <summary>收银库的三个套装列加好没有。没加好只是不记、不显示子项，收单和订单历史照常。</summary>
public interface IOrderSetSaleColumns
{
    bool IsReady { get; }

    /// <summary>没有就加上；加不上（表正忙、没有权限、连不上）抛异常。可以重复执行。</summary>
    Task EnsureAsync();
}

internal sealed class OrderSetSaleColumns(IServiceScopeFactory scopeFactory) : IOrderSetSaleColumns
{
    // 加可空列只改表的元数据，但要等表上正在跑的查询结束，它排队的时候后面的收单也得跟着等。
    // 所以只等 1 秒，没抢到就报错退出，由调用方过几分钟再试。一张表的三列在一条语句里加，不会只加一半。
    internal const string EnsureSql = """
        SET LOCK_TIMEOUT 1000;
        BEGIN TRY
            IF COL_LENGTH(N'dbo.sales_order_detail', N'SetSaleKind') IS NULL
                ALTER TABLE [dbo].[sales_order_detail] ADD
                    [SetCodeId] nvarchar(50) NULL,
                    [SetItemNumber] nvarchar(50) NULL,
                    [SetSaleKind] tinyint NULL;
            IF COL_LENGTH(N'dbo.sales_return_record', N'SetSaleKind') IS NULL
                ALTER TABLE [dbo].[sales_return_record] ADD
                    [SetCodeId] nvarchar(50) NULL,
                    [SetItemNumber] nvarchar(50) NULL,
                    [SetSaleKind] tinyint NULL;
            SET LOCK_TIMEOUT -1;
        END TRY
        BEGIN CATCH
            SET LOCK_TIMEOUT -1;
            THROW;
        END CATCH;
        """;

    private volatile bool isReady;

    public bool IsReady => isReady;

    public async Task EnsureAsync()
    {
        if (isReady)
        {
            return;
        }

        using var scope = scopeFactory.CreateScope();
        await scope.ServiceProvider.GetRequiredService<HbposSqlSugarContext>().PosmDb.Ado.ExecuteCommandAsync(EnsureSql);
        isReady = true;
    }
}
