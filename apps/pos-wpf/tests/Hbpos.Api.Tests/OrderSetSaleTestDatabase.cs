using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;
using Hbpos.Api.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using SqlSugar;

namespace Hbpos.Api.Tests;

/// <summary>
/// 补记套装子项的测试库：两张小票表按收单用的实体建，再用原生 SQL 加上三个新列，和生产「先有表、后加列」一样。
/// 订单一律经过真正的 OrderSyncPlanner 落库，引用号、码、价格写进哪一列以它为准。
/// </summary>
internal sealed class OrderSetSaleTestDatabase : IDisposable
{
    public const string StoreCode = "S01";
    public const string DeviceCode = "POS01";

    private readonly string databasePath = Path.Combine(Path.GetTempPath(), $"hbpos-set-sale-{Guid.NewGuid():N}.db");
    private readonly ServiceProvider services;

    public OrderSetSaleTestDatabase(bool withColumns = true)
    {
        Client = CreateClient();
        Client.CodeFirst.InitTables<SalesOrder, SalesOrderDetail, SalesReturnRecord>();
        if (withColumns)
        {
            AddColumns();
        }

        Context = CreateContext(Client);
        // 和生产一样每个作用域一个上下文：后台线程和用例同时查库时，不能共用一个客户端。
        services = new ServiceCollection()
            .AddScoped(_ => CreateClient())
            .AddScoped(provider => CreateContext(provider.GetRequiredService<SqlSugarClient>()))
            .AddScoped<OrderSetSaleStore>()
            .BuildServiceProvider();
    }

    public SqlSugarClient Client { get; }

    public HbposSqlSugarContext Context { get; }

    public IServiceScopeFactory Scopes => services.GetRequiredService<IServiceScopeFactory>();

    private SqlSugarClient CreateClient() => new(new ConnectionConfig
    {
        ConnectionString = $"Data Source={databasePath}",
        DbType = DbType.Sqlite,
        InitKeyType = InitKeyType.Attribute,
        IsAutoCloseConnection = true,
    });

    private static HbposSqlSugarContext CreateContext(ISqlSugarClient client)
    {
        var context = (HbposSqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(HbposSqlSugarContext));
        foreach (var name in new[] { nameof(HbposSqlSugarContext.MainDb), nameof(HbposSqlSugarContext.PosmDb) })
        {
            typeof(HbposSqlSugarContext)
                .GetField($"<{name}>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(context, client);
        }

        return context;
    }

    public void AddColumns()
    {
        foreach (var table in new[] { "sales_order_detail", "sales_return_record" })
        {
            foreach (var column in new[] { "SetCodeId nvarchar(50)", "SetItemNumber nvarchar(50)", "SetSaleKind tinyint" })
            {
                Client.Ado.ExecuteCommand($"ALTER TABLE {table} ADD COLUMN {column} NULL");
            }
        }
    }

    public async Task SaveAsync(OrderSyncRequest request)
    {
        var plan = new OrderSyncPlanner().CreatePlan(request, TimeZoneInfo.Utc);
        await Client.Insertable(plan.Order).ExecuteCommandAsync();
        if (plan.Lines.Count > 0)
        {
            await Client.Insertable(plan.Lines.ToList()).ExecuteCommandAsync();
        }

        if (plan.ReturnRecords.Count > 0)
        {
            await Client.Insertable(plan.ReturnRecords.ToList()).ExecuteCommandAsync();
        }
    }

    public Task RecordAsync(OrderSyncRequest request, IProductSetCatalog? catalog = null) =>
        new OrderSetSaleRecorder(Scopes, catalog ?? new StubProductSetCatalog(Sets)).RecordAsync(request, CancellationToken.None);

    /// <summary>销售行上记的「标记 子项编号 子项货号」；没记是空串。</summary>
    public string SaleMark(OrderLineSyncDto line)
    {
        var id = line.OrderLineGuid.ToString("D");
        var row = Client.Queryable<SalesOrderDetailSetSale>().Single(item => item.OrderDetailGuid == id);
        return Format(row.SetSaleKind, row.SetCodeId, row.SetItemNumber);
    }

    public string ReturnMark(OrderLineSyncDto line)
    {
        var id = line.OrderLineGuid.ToString("D");
        var row = Client.Queryable<SalesReturnRecordSetSale>().Single(item => item.ReturnDetailGuid == id);
        return Format(row.SetSaleKind, row.SetCodeId, row.SetItemNumber);
    }

    private static string Format(byte? kind, string? setCodeId, string? itemNumber) =>
        string.Join(' ', new[] { kind?.ToString(), setCodeId, itemNumber }.Where(part => part is not null));

    public static OrderSyncRequest Order(params OrderLineSyncDto[] lines) => Order(DateTimeOffset.Parse("2027-01-01T03:00:00Z"), lines);

    public static OrderSyncRequest Order(DateTimeOffset soldAt, params OrderLineSyncDto[] lines)
    {
        var amount = lines.Sum(line => line.ActualAmount);
        return new OrderSyncRequest(
            Guid.NewGuid(), StoreCode, DeviceCode, "C01", "Cashier", soldAt, amount, 0m, amount, lines,
            [new PaymentSyncDto(Guid.NewGuid(), PaymentMethodKind.Cash, amount, null)]);
    }

    public static OrderLineSyncDto Sale(
        string productCode, string lookupCode, decimal unitPrice, string? referenceCode = null, string? setCodeId = null, int quantity = 1) =>
        new(
            Guid.NewGuid(), productCode, referenceCode, "Name", lookupCode, quantity, unitPrice, 0m, unitPrice * quantity,
            PriceSourceKind.StoreRetailPrice, SetCodeId: setCodeId);

    /// <param name="original">原小票和那一行；空 = 没有原小票的退货。</param>
    public static OrderLineSyncDto Return(
        string productCode, string lookupCode, decimal unitPrice, (OrderSyncRequest Order, OrderLineSyncDto Line)? original = null, string? setCodeId = null) =>
        new(
            Guid.NewGuid(), productCode, null, "Name", lookupCode, -1, unitPrice, 0m, -unitPrice,
            PriceSourceKind.StoreRetailPrice, Kind: OrderLineKind.Return, ReturnSourceKey: "key",
            OriginalOrderGuid: original?.Order.OrderGuid, OriginalOrderDetailGuid: original?.Line.OrderLineGuid, SetCodeId: setCodeId);

    /// <summary>
    /// A：整套 30，三个子项 8 / 10 / 10，各有条码。B：同价花色，整套和两个子项都是 5。
    /// C：三个子项共用一个条码，4 / 6 / 6。D：主码同时是 D-1 的条码，整套 12，D-1 卖 3。
    /// </summary>
    public static readonly IReadOnlyDictionary<string, ProductSetDefinition> Sets = new[]
    {
        new ProductSetDefinition("SET-A", "KI-A", "MAIN-A", 30m,
            [Child("A-1", "BAR-A1", 8m), Child("A-2", "BAR-A2", 10m), Child("A-3", "BAR-A3", 10m)]),
        new ProductSetDefinition("SET-B", "KI-B", "MAIN-B", 5m, [Child("B-1", "BAR-B1", 5m), Child("B-2", "BAR-B2", 5m)]),
        new ProductSetDefinition("SET-C", "KI-C", "MAIN-C", 16m,
            [Child("C-1", "SHARED", 4m), Child("C-2", "SHARED", 6m), Child("C-3", "SHARED", 6m)]),
        new ProductSetDefinition("SET-D", "KI-D", "MAIN-D", 12m, [Child("D-1", "MAIN-D", 3m), Child("D-2", "BAR-D2", 9m)]),
    }.ToDictionary(set => set.ProductCode, StringComparer.OrdinalIgnoreCase);

    private static ProductSetChild Child(string id, string barcode, decimal price) =>
        new(id, $"KI-{id}", barcode, price, [$"REF-{id}"]);

    public void Dispose()
    {
        services.Dispose();
        Client.Dispose();
        SqliteConnection.ClearAllPools();
        File.Delete(databasePath);
    }
}

internal sealed class StubProductSetCatalog(Func<string, IReadOnlyDictionary<string, ProductSetDefinition>> read) : IProductSetCatalog
{
    public StubProductSetCatalog(IReadOnlyDictionary<string, ProductSetDefinition> sets)
        : this(_ => sets)
    {
    }

    public Task<IReadOnlyDictionary<string, ProductSetDefinition>> GetAsync(string storeCode, CancellationToken cancellationToken) =>
        Task.FromResult(read(storeCode));

    public Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReloadAsync(string storeCode, CancellationToken cancellationToken) =>
        GetAsync(storeCode, cancellationToken);
}

internal sealed class StubOrderSetSaleColumns(int failures = 0, bool ready = false, bool hang = false) : IOrderSetSaleColumns
{
    public int Calls { get; private set; }

    public bool IsReady { get; private set; } = ready;

    public Task EnsureAsync()
    {
        Calls++;
        if (hang)
        {
            return new TaskCompletionSource().Task;
        }

        if (Calls <= failures)
        {
            throw new InvalidOperationException("Lock request time out period exceeded.");
        }

        IsReady = true;
        return Task.CompletedTask;
    }
}
