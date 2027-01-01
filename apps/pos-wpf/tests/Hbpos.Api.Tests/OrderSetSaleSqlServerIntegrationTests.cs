using System.Diagnostics;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>
/// 真实 SQL Server 上验证套装三列：在已有的表上加列、表正忙时 1 秒就放弃、读的时候不脏读、写回去的参数类型对得上。
/// 自己建一个库，主库和收银库的表都放在里面，不影响别的用例。
/// </summary>
[Trait("Category", "SQL")]
public sealed class OrderSetSaleSqlServerIntegrationTests(OrderSetSaleSqlServerFixture fixture)
    : IClassFixture<OrderSetSaleSqlServerFixture>
{
    [DeviceActivationSqlServerFact]
    public async Task 加列_表正忙时一秒放弃_空下来就加上_重复执行没影响()
    {
        await fixture.ResetAsync();
        var columns = new OrderSetSaleColumns(fixture.Scopes);
        await using (var busy = new SqlConnection(fixture.ConnectionString))
        {
            await busy.OpenAsync();
            await using var transaction = (SqlTransaction)await busy.BeginTransactionAsync();
            await using (var command = new SqlCommand("SELECT COUNT(*) FROM [sales_order_detail] WITH (TABLOCK, HOLDLOCK);", busy, transaction))
            {
                await command.ExecuteScalarAsync();
            }

            var stopwatch = Stopwatch.StartNew();
            var exception = await Assert.ThrowsAnyAsync<Exception>(columns.EnsureAsync);
            Assert.Contains("Lock request time out", exception.ToString());
            Assert.InRange(stopwatch.Elapsed.TotalSeconds, 0.5, 10);
            Assert.False(columns.IsReady);
            await transaction.RollbackAsync();
        }

        await columns.EnsureAsync();
        Assert.True(columns.IsReady);
        // 另一个实例（接口重启）再来一次；只有一张表加过的也补得齐。
        await fixture.ExecuteAsync("ALTER TABLE [sales_return_record] DROP COLUMN [SetCodeId], [SetItemNumber], [SetSaleKind];");
        await new OrderSetSaleColumns(fixture.Scopes).EnsureAsync();

        Assert.Equal(
            new[]
            {
                "sales_order_detail.SetCodeId nvarchar 100 1", "sales_order_detail.SetItemNumber nvarchar 100 1", "sales_order_detail.SetSaleKind tinyint 1 1",
                "sales_return_record.SetCodeId nvarchar 100 1", "sales_return_record.SetItemNumber nvarchar 100 1", "sales_return_record.SetSaleKind tinyint 1 1",
            },
            await fixture.ListAsync("""
                SELECT CONCAT(OBJECT_NAME(c.object_id), '.', c.name, ' ', TYPE_NAME(c.user_type_id), ' ', c.max_length, ' ', c.is_nullable)
                FROM sys.columns c
                WHERE c.object_id IN (OBJECT_ID(N'sales_order_detail'), OBJECT_ID(N'sales_return_record')) AND c.name LIKE 'Set%'
                ORDER BY 1;
                """));
    }

    [DeviceActivationSqlServerFact]
    public async Task 从主库套装档案到小票和退货_整条链路()
    {
        await fixture.ResetAsync();
        await new OrderSetSaleColumns(fixture.Scopes).EnsureAsync();
        var catalog = new ProductSetCatalog(fixture.Scopes);
        // 引用号是本店多码价行：本店把 2 号子项卖 12，不是档案上的 10。
        var sold = Sale("SET-SQL", "BAR-2", 12m, referenceCode: "REF-2", quantity: 2);
        var whole = Sale("SET-SQL", "MAIN-SQL", 30m);
        var order = Order(sold, whole, Sale("PLAIN", "BAR-PLAIN", 1m));
        await fixture.SaveAsync(order);
        var returned = Return("SET-SQL", "BAR-2", 12m, (order, sold));
        var returnedWithoutReceipt = Return("SET-SQL", "BAR-1", 10m);
        var returnOrder = Order(returned, returnedWithoutReceipt);
        await fixture.SaveAsync(returnOrder);
        var recorder = new OrderSetSaleRecorder(fixture.Scopes, catalog);
        fixture.Statements.Clear();

        await recorder.RecordAsync(order, CancellationToken.None);
        await recorder.RecordAsync(returnOrder, CancellationToken.None);

        var reads = fixture.Statements.Where(sql => sql.Contains("sales_order", StringComparison.Ordinal) && sql.Contains("SELECT")).ToList();
        Assert.Equal(4, reads.Count);
        Assert.All(reads, sql =>
        {
            // 每张表都要带上提交读：少一张就会脏读到还没提交的订单。
            Assert.DoesNotContain("NOLOCK", sql, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(sql.Contains("sales_return_record", StringComparison.Ordinal) ? 3 : 2, sql.Split("READCOMMITTED").Length - 1);
        });
        Assert.Equal(
            new[]
            {
                $"{sold.OrderLineGuid} 1 CHILD-2 子项-2", $"{whole.OrderLineGuid} 2",
                $"{returned.OrderLineGuid} 1 CHILD-2 子项-2", $"{returnedWithoutReceipt.OrderLineGuid} 1 CHILD-1 子项-1",
            }.Order(StringComparer.Ordinal),
            (await fixture.ListAsync("""
                SELECT CONCAT_WS(' ', OrderDetailGuid, SetSaleKind, SetCodeId, SetItemNumber) FROM [sales_order_detail] WHERE SetSaleKind IS NOT NULL
                UNION ALL
                SELECT CONCAT_WS(' ', ReturnDetailGuid, SetSaleKind, SetCodeId, SetItemNumber) FROM [sales_return_record] WHERE SetSaleKind IS NOT NULL;
                """)).Order(StringComparer.Ordinal));
    }
}

public sealed class OrderSetSaleSqlServerFixture : IAsyncLifetime
{
    private readonly string databaseName = $"HbSetSale_{Guid.NewGuid():N}";
    private string? masterConnectionString;
    private ServiceProvider? services;

    public string ConnectionString { get; private set; } = string.Empty;

    public IServiceScopeFactory Scopes => services!.GetRequiredService<IServiceScopeFactory>();

    public List<string> Statements { get; } = [];

    public async Task InitializeAsync()
    {
        var configured = Environment.GetEnvironmentVariable(DeviceActivationSqlServerFactAttribute.ConnectionEnvironmentVariable);
        if (string.IsNullOrWhiteSpace(configured))
        {
            return;
        }

        masterConnectionString = new SqlConnectionStringBuilder(configured) { InitialCatalog = "master" }.ConnectionString;
        ConnectionString = new SqlConnectionStringBuilder(configured) { InitialCatalog = databaseName }.ConnectionString;
        await ExecuteAsync(masterConnectionString, $"CREATE DATABASE [{databaseName}];");
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:MainConnection"] = ConnectionString,
                ["ConnectionStrings:PosmConnection"] = ConnectionString,
            })
            .Build();
        services = new ServiceCollection()
            .AddScoped(_ =>
            {
                var context = new HbposSqlSugarContext(configuration, NullLogger<HbposSqlSugarContext>.Instance);
                context.PosmDb.Aop.OnLogExecuting = (sql, _) => Statements.Add(sql);
                return context;
            })
            .AddScoped<OrderSetSaleStore>()
            .BuildServiceProvider();

        using var scope = services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<HbposSqlSugarContext>().MainDb;
        db.CodeFirst.InitTables<Product, ProductSetCode, StoreRetailPrice, StoreMultiCodeProduct>();
        // 生产主库的货号列是 nvarchar，按实体建出来的是 varchar，存不了中文。
        await db.Ado.ExecuteCommandAsync("ALTER TABLE [ProductSetCode] ALTER COLUMN [SetItemNumber] nvarchar(50) NULL;");
        await SpecialProductsLiveTestData.AddProductAsync(db, "SET-SQL", "MAIN-SQL", "KI-SQL", 30m, 1);
        await db.Updateable<Product>().SetColumns(product => product.ProductType == 1).Where(product => product.ProductCode == "SET-SQL").ExecuteCommandAsync();
        await db.Insertable(Enumerable.Range(1, 3).Select(number => new ProductSetCode
        {
            SetCodeId = $"CHILD-{number}",
            ProductCode = "SET-SQL",
            SetProductCode = $"SETP-{number}",
            SetItemNumber = $"子项-{number}",
            SetBarcode = $"BAR-{number}",
            SetRetailPrice = 10m,
            SetQuantity = 1,
            SetType = 1,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        }).ToList()).ExecuteCommandAsync();
        await db.Insertable(new StoreMultiCodeProduct
        {
            UUID = "REF-2",
            StoreCode = OrderSetSaleTestDatabase.StoreCode,
            ProductCode = "SET-SQL",
            MultiCodeProductCode = "SETP-2",
            MultiBarcode = "BAR-2",
            MultiCodeRetailPrice = 12m,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        }).ExecuteCommandAsync();
    }

    public async Task DisposeAsync()
    {
        if (masterConnectionString is null)
        {
            return;
        }

        services?.Dispose();
        SqlConnection.ClearAllPools();
        await ExecuteAsync(
            masterConnectionString,
            $"IF DB_ID(N'{databaseName}') IS NOT NULL BEGIN ALTER DATABASE [{databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{databaseName}]; END;");
    }

    /// <summary>小票三张表重建成没有新列的样子，就是上线前收银库的样子。</summary>
    public async Task ResetAsync()
    {
        await ExecuteAsync("DROP TABLE IF EXISTS [sales_order], [sales_order_detail], [sales_return_record];");
        using var scope = services!.CreateScope();
        scope.ServiceProvider.GetRequiredService<HbposSqlSugarContext>().PosmDb.CodeFirst
            .InitTables<SalesOrder, SalesOrderDetail, SalesReturnRecord>();
        Statements.Clear();
    }

    public async Task SaveAsync(OrderSyncRequest request)
    {
        var plan = new OrderSyncPlanner().CreatePlan(request, TimeZoneInfo.Utc);
        using var scope = services!.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<HbposSqlSugarContext>().PosmDb;
        await db.Insertable(plan.Order).ExecuteCommandAsync();
        if (plan.Lines.Count > 0)
        {
            await db.Insertable(plan.Lines.ToList()).ExecuteCommandAsync();
        }

        if (plan.ReturnRecords.Count > 0)
        {
            await db.Insertable(plan.ReturnRecords.ToList()).ExecuteCommandAsync();
        }
    }

    public Task ExecuteAsync(string sql) => ExecuteAsync(ConnectionString, sql);

    public async Task<List<string>> ListAsync(string sql)
    {
        await using var connection = new SqlConnection(ConnectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection);
        await using var reader = await command.ExecuteReaderAsync();
        var rows = new List<string>();
        while (await reader.ReadAsync())
        {
            rows.Add(reader.GetString(0));
        }

        return rows;
    }

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection) { CommandTimeout = 60 };
        await command.ExecuteNonQueryAsync();
    }
}
