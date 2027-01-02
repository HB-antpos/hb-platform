using System.Reflection;
using System.Runtime.CompilerServices;
using AutoMapper;
using BlazorApp.Api.Data;
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 分店库存测试共用的两个临时库（主库、收银库）和造数据的办法。
/// 时钟默认停在悉尼 2027-01-01 14:30；1013 启用了库存，启用日 2026-12-15。
/// </summary>
internal sealed class StoreInventoryTestDatabase : IDisposable
{
    public const string StoreCode = "1013";
    public const string OtherStoreCode = "1020";
    public static readonly DateTime Today = new(2027, 1, 1);

    private readonly string? _sqlServer;
    private readonly string _databaseTag;
    private readonly string _mainDatabase;
    private readonly string _posmDatabase;
    private int _sequence;

    /// <param name="sqlServer">
    /// 服务器连接串：在那台 SQL Server 上建两个临时库，用完删掉；排序规则、快照隔离、连接设置都照生产的来，
    /// 库存和盘点的表用迁移脚本建。不给就用 SQLite 临时文件。
    /// </param>
    /// <param name="databaseTag">加在临时库的库名里：几组测试共用一台 SQL Server 时，看库名就知道是哪一组留下的。</param>
    public StoreInventoryTestDatabase(string? sqlServer = null, string databaseTag = "")
    {
        _sqlServer = sqlServer;
        _databaseTag = databaseTag;
        _mainDatabase = CreateDatabase("main");
        _posmDatabase = CreateDatabase("posm");
        Db = Open(_mainDatabase);
        Posm = Open(_posmDatabase);
        Db.CodeFirst.InitTables(
            typeof(Store),
            typeof(User),
            typeof(UserStore),
            typeof(HBLocalSupplier),
            typeof(Product),
            typeof(ProductSetCode),
            typeof(StoreRetailPrice),
            typeof(StoreMultiCodeProduct),
            typeof(StoreLocalSupplierInvoice),
            typeof(StoreLocalSupplierInvoiceDetails),
            typeof(WareHouseOrder),
            typeof(WareHouseOrderDetails),
            typeof(ProductStoreDailySalesStatistic),
            typeof(SalesStatisticRefreshState),
            typeof(WarehouseProduct),
            typeof(Location),
            typeof(PackCarton),
            typeof(PackCartonBatch),
            typeof(PackCartonItem),
            typeof(PackPallet),
            typeof(PackCarrier),
            typeof(PackLocation),
            typeof(PackEvent),
            typeof(PackSequence)
        );
        if (_sqlServer == null)
        {
            Db.CodeFirst.InitTables(
                typeof(StoreStock), typeof(StoreStockMovement), typeof(StoreStockSetting), typeof(StoreStockSetChildDailySales),
                typeof(StoreStockArea), typeof(StoreStockCount), typeof(StoreStockCountLine), typeof(StoreStockCountUnclaimed),
                typeof(StoreStockAdjustment));
            // 第 2 批给设置表加的两列；那个小实体只映射这两列，拿它建表会把别的列删掉，所以手工加。
            Db.Ado.ExecuteCommand("ALTER TABLE StoreStockSetting ADD COLUMN CountLargeQuantity decimal(18,2) NULL;");
            Db.Ado.ExecuteCommand("ALTER TABLE StoreStockSetting ADD COLUMN CountLargeAmount decimal(18,2) NULL;");
        }
        else
        {
            Db.Ado.ExecuteCommand(StoreInventorySchema.ApplySql);
            Db.Ado.ExecuteCommand(StoreInventorySchema.VerifySql);
            Db.Ado.ExecuteCommand(StoreStocktakeSchema.ApplySql);
            Db.Ado.ExecuteCommand(StoreStocktakeSchema.VerifySql);
        }
        Posm.CodeFirst.InitTables(typeof(SalesOrder), typeof(SalesOrderDetail), typeof(SalesReturnRecord));
        Context = CreateContext<SqlSugarContext>(Db);
        PosmContext = CreateContext<POSMSqlSugarContext>(Posm);

        AddStore(StoreCode, "Orion");
        AddStore(OtherStoreCode, "Inala");
    }

    public SqlSugarClient Db { get; }
    public SqlSugarClient Posm { get; }
    public SqlSugarContext Context { get; }
    public POSMSqlSugarContext PosmContext { get; }

    /// <summary>悉尼夏令时 UTC+11：03:30 UTC = 当地 14:30。</summary>
    public FixedClock Clock { get; } = new(new DateTimeOffset(2027, 1, 1, 3, 30, 0, TimeSpan.Zero));

    public StoreInventoryReceiptService Receipts => new(Context, Clock, NullLogger<StoreInventoryReceiptService>.Instance);

    /// <summary>「核对实收」：打开明细，记下看到的是哪一版。打不开的（没启用、别店的单）没有版本。</summary>
    public async Task<ReceiveRequest> ReviewAsync(string type, string guid, params ReceiveLineRequest[] lines)
    {
        var detail = await new StoreInventoryReceiptQueryService(Context, Clock).GetDetailAsync(AllStores, type, guid);
        return new ReceiveRequest { Version = detail.Data?.Version, Lines = [.. lines] };
    }

    /// <summary>照页面的做法入库：先打开核对，再带着看到的版本提交。</summary>
    public async Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveAsync(string type, string guid, params ReceiveLineRequest[] lines) =>
        await Receipts.ReceiveAsync(Operator(), type, guid, await ReviewAsync(type, guid, lines));

    /// <summary>另开一条连接，好比另一个人的请求。</summary>
    public SqlSugarContext NewContext() => CreateContext<SqlSugarContext>(Open(_mainDatabase));

    public POSMSqlSugarContext NewPosmContext() => CreateContext<POSMSqlSugarContext>(Open(_posmDatabase));

    /// <summary>定时任务的几张表：总开关、租约、任务日志（看销量全量刷新是不是在跑）。</summary>
    public void AddScheduledTaskTables()
    {
        Db.CodeFirst.InitTables<ScheduledTaskRuntimeControl, ScheduledTaskInstanceState, ScheduledTaskLease>();
        if (_sqlServer != null)
        {
            Db.CodeFirst.InitTables<ScheduledTaskLog>();
            return;
        }
        // 实体上写死了 nvarchar(max)，SQLite 建不出来，手工建任务会读的列。
        Db.Ado.ExecuteCommand("""
            CREATE TABLE ScheduledTaskLog (
                Id TEXT PRIMARY KEY, TaskType TEXT NOT NULL, TaskParameters TEXT NULL, Status TEXT NOT NULL,
                StartedAt TEXT NOT NULL, CompletedAt TEXT NULL, DurationMs INTEGER NULL, ErrorMessage TEXT NULL,
                RetryCount INTEGER NOT NULL, CanRetry INTEGER NOT NULL, ScheduledTime TEXT NOT NULL, TriggeredBy TEXT NULL,
                CreatedAt TEXT NOT NULL, CreatedBy TEXT NULL, UpdatedAt TEXT NULL, UpdatedBy TEXT NULL, IsDeleted INTEGER NULL);
            """);
    }

    private static readonly StoreInventoryOperator AllStores = new("u-amy", "Amy", CanManage: true,
        [new StoreInventoryStore(StoreCode, "Orion", CanReceive: true), new StoreInventoryStore(OtherStoreCode, "Inala", CanReceive: true)]);

    public static StoreInventoryOperator Operator(string storeCode = StoreCode, bool canReceive = true) =>
        new("u-lily", "Lily", CanManage: false, [new StoreInventoryStore(storeCode, "Orion", canReceive)]);

    public PackingService Packing(IStoreInventoryReceiptService? receipts) =>
        new(
            Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            Clock,
            receipts);

    /// <summary>真实的仓库订单服务：改状态、批量改状态、删除。</summary>
    public StoreOrderReactService Orders(SqlSugarContext? context = null) =>
        StoreOrderReactServiceTestFactory.Create(
            context ?? Context,
            new HttpContextAccessor(),
            Mock.Of<IOrderNumberGenerator>(),
            new ConfigurationBuilder().Build(),
            Mock.Of<IMapper>(),
            Mock.Of<IStoreOrderLocationProductLookupService>(),
            WarehouseProductChangeHistoryTestDouble.CreateNoop(),
            createHqConnection: () => Db);

    /// <summary>SQL 是不是在改仓库订单的表头；用来在某一步正要执行时插进另一个人的操作。</summary>
    public static bool IsOrderHeaderUpdate(string sql) =>
        sql.TrimStart().StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase)
        && sql.Contains(nameof(WareHouseOrder), StringComparison.Ordinal)
        && !sql.Contains(nameof(WareHouseOrderDetails), StringComparison.Ordinal);

    public void AddStore(string storeCode, string name, string timeZoneId = "Australia/Sydney") =>
        Db.Insertable(new Store
        {
            StoreGUID = $"store-{storeCode}",
            StoreCode = storeCode,
            StoreName = name,
            TimeZoneId = timeZoneId,
            IsActive = true,
        }).ExecuteCommand();

    /// <summary>启用库存。stockDate 默认是今天（整店已经算过）；传空 = 刚启用、还没算。</summary>
    public StoreStockSetting Enable(
        DateTime? enabledDate = null,
        bool isNewStore = false,
        string storeCode = StoreCode,
        int? autoReceiveInvoiceDays = 7,
        bool calculated = true)
    {
        var setting = new StoreStockSetting
        {
            StoreCode = storeCode,
            IsEnabled = true,
            EnabledDate = enabledDate ?? new DateTime(2026, 12, 15),
            IsNewStoreMode = isNewStore,
            AutoReceiveOnSign = true,
            AutoReceiveInvoiceDays = autoReceiveInvoiceDays,
            StockDate = calculated ? Today : null,
            CreatedAtUtc = Clock.GetUtcNow().UtcDateTime,
            UpdatedAtUtc = Clock.GetUtcNow().UtcDateTime,
        };
        Db.Insertable(setting).ExecuteCommand();
        return setting;
    }

    public string AddProduct(string productCode, string? itemNumber = null, string? barcode = null, int productType = 0, decimal retailPrice = 10m, string? supplierCode = "200")
    {
        Db.Insertable(new Product
        {
            UUID = Guid.NewGuid().ToString("N"),
            ProductCode = productCode,
            ItemNumber = itemNumber ?? productCode,
            Barcode = barcode ?? $"9{productCode}",
            ProductName = $"商品 {productCode}",
            ProductType = productType,
            RetailPrice = retailPrice,
            LocalSupplierCode = supplierCode,
            IsActive = true,
            CreatedAt = new DateTime(2026, 1, 1),
        }).ExecuteCommand();
        return productCode;
    }

    /// <summary>套装：子项编号是「商品编码-01」这样，条码是 barcodes 里给的。</summary>
    public IReadOnlyList<string> AddSetChildren(string productCode, int setType, params string?[] barcodes)
    {
        var codes = new List<string>();
        foreach (var barcode in barcodes)
        {
            var id = $"{productCode}-{Count(productCode) + 1:00}";
            Db.Insertable(new ProductSetCode
            {
                SetCodeId = id,
                ProductCode = productCode,
                SetProductCode = $"S{id}",
                SetItemNumber = id,
                SetBarcode = barcode,
                SetRetailPrice = 4m,
                SetQuantity = 1,
                SetType = setType,
                IsActive = true,
                CreatedAt = new DateTime(2026, 1, 1),
            }).ExecuteCommand();
            codes.Add(id);
        }
        return codes;

        int Count(string code) => Db.Queryable<ProductSetCode>().Count(row => row.ProductCode == code);
    }

    /// <summary>生产里没录货号的子项就是这样：货号一栏是 32 位的系统编号。</summary>
    public void SetSystemItemNumber(string setCodeId, string systemNumber) =>
        Db.Updateable<ProductSetCode>()
            .SetColumns(row => row.SetItemNumber == systemNumber)
            .Where(row => row.SetCodeId == setCodeId)
            .ExecuteCommand();

    /// <param name="orderDate">单据日期；录单日期和它同一天，除非另给 createdAt。</param>
    public string AddInvoice(
        DateTime orderDate,
        IEnumerable<(string? ProductCode, decimal Quantity)> lines,
        string storeCode = StoreCode,
        DateTime? inboundDate = null,
        DateTime? createdAt = null,
        string supplierCode = "112")
    {
        var guid = $"inv-{++_sequence}";
        Db.Insertable(new StoreLocalSupplierInvoice
        {
            InvoiceGUID = guid,
            StoreCode = storeCode,
            SupplierCode = supplierCode,
            InvoiceNo = $"INV{_sequence:000}",
            OrderDate = orderDate,
            InboundDate = inboundDate,
            FlowStatus = 0,
            InboundStatus = 0,
            CreatedAt = createdAt ?? orderDate,
            UpdatedAt = createdAt ?? orderDate,
        }).ExecuteCommand();
        foreach (var (productCode, quantity) in lines)
        {
            AddInvoiceLine(guid, productCode, quantity, storeCode: storeCode, supplierCode: supplierCode);
        }
        return guid;
    }

    public string AddInvoiceLine(
        string invoiceGuid, string? productCode, decimal quantity, string? barcode = null, string storeCode = StoreCode, string supplierCode = "112")
    {
        var guid = $"line-{++_sequence}";
        Db.Insertable(new StoreLocalSupplierInvoiceDetails
        {
            DetailGUID = guid,
            InvoiceGUID = invoiceGuid,
            StoreCode = storeCode,
            SupplierCode = supplierCode,
            ProductCode = productCode,
            Barcode = barcode ?? (productCode == null ? "unknown" : $"9{productCode}"),
            ProductName = productCode ?? "没匹配到的行",
            Quantity = quantity,
            PurchasePrice = 2m,
            Amount = 2m * quantity,
        }).ExecuteCommand();
        return guid;
    }

    /// <param name="lines">Alloc 为空 = 没有实发数，按订货数。</param>
    public string AddOrder(
        DateTime outboundDate,
        IEnumerable<(string ProductCode, decimal Ordered, decimal? Alloc)> lines,
        string storeCode = StoreCode,
        int flowStatus = 2,
        int? inboundStatus = null)
    {
        var guid = $"order-{++_sequence}";
        Db.Insertable(new WareHouseOrder
        {
            OrderGUID = guid,
            StoreCode = storeCode,
            OrderNo = $"SO{_sequence:000}",
            OrderDate = outboundDate.AddDays(-1),
            OutboundDate = outboundDate,
            FlowStatus = flowStatus,
            InboundStatus = inboundStatus,
            CreatedAt = outboundDate,
            UpdatedAt = outboundDate,
        }).ExecuteCommand();
        foreach (var (productCode, ordered, alloc) in lines)
        {
            Db.Insertable(new WareHouseOrderDetails
            {
                DetailGUID = $"line-{++_sequence}",
                OrderGUID = guid,
                StoreCode = storeCode,
                ProductCode = productCode,
                Quantity = ordered,
                AllocQuantity = alloc,
            }).ExecuteCommand();
        }
        return guid;
    }

    /// <summary>一只发往分店、还在路上的箱。</summary>
    public string AddCartonInTransit(string orderGuid, IEnumerable<(string ProductCode, int Quantity)> items, string storeCode = StoreCode)
    {
        var guid = $"carton-{++_sequence}";
        Db.Insertable(new PackCarton
        {
            CartonGUID = guid,
            CartonNo = $"BX{_sequence:000}",
            Status = PackCartonStatuses.InTransit,
            OwnerCode = PackOwners.Warehouse,
            OriginCode = PackOwners.Warehouse,
            OriginName = "HB TEST WAREHOUSE",
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = storeCode,
            OrderGUID = orderGuid,
            CreatedAtUtc = Clock.GetUtcNow().UtcDateTime,
            UpdatedAtUtc = Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommand();
        foreach (var (productCode, quantity) in items)
        {
            Db.Insertable(new PackCartonItem
            {
                CartonGUID = guid,
                ProductCode = productCode,
                Quantity = quantity,
                UpdatedAtUtc = Clock.GetUtcNow().UtcDateTime,
            }).ExecuteCommand();
        }
        return guid;
    }

    public void AddDailySales(string productCode, DateTime date, int quantity, string storeCode = StoreCode, string supplierCode = "200") =>
        Db.Insertable(new ProductStoreDailySalesStatistic
        {
            Date = date,
            BranchCode = storeCode,
            SupplierCode = supplierCode,
            ProductCode = productCode,
            TotalQuantity = quantity,
        }).ExecuteCommand();

    /// <summary>
    /// 收银库加上「卖的是哪个子项」三列（POS 接口升级后的样子），要在第一次读小票之前调。
    /// 不调就是主后台先上线、收银库还没加列的样子。列和 POS 接口加的一样。
    /// </summary>
    public void AddSetSaleColumns()
    {
        var add = _sqlServer == null ? "ADD COLUMN" : "ADD";
        foreach (var table in new[] { "sales_order_detail", "sales_return_record" })
        {
            foreach (var column in new[] { "SetCodeId nvarchar(50)", "SetItemNumber nvarchar(50)", "SetSaleKind tinyint" })
            {
                Posm.Ado.ExecuteCommand($"ALTER TABLE {table} {add} {column} NULL");
            }
        }
    }

    /// <summary>给小票里扫这个码的那几行记上子项，好比收单时 POS 接口记的。</summary>
    public void MarkSetSale(string ticketGuid, string barcode, int kind, string? setCodeId = null, string? setItemNumber = null)
    {
        var mark = (byte)kind;
        var updated = Posm.Updateable<SalesOrderDetailSetSale>()
            .SetColumns(row => row.SetSaleKind == mark)
            .SetColumns(row => row.SetCodeId == setCodeId)
            .SetColumns(row => row.SetItemNumber == (setItemNumber ?? setCodeId))
            .Where(row => row.OrderGuid == ticketGuid && row.Barcode == barcode)
            .ExecuteCommand();
        if (updated == 0)
        {
            throw new InvalidOperationException($"小票 {ticketGuid} 里没有扫 {barcode} 的行。");
        }
    }

    /// <summary>一张小票，一行或几行。</summary>
    public string AddTicket(DateTime soldAt, params (string ProductCode, string? Barcode, string? Reference, decimal Price, int Quantity)[] lines)
    {
        var guid = $"ticket-{++_sequence}";
        Posm.Insertable(new SalesOrder { OrderGuid = guid, BranchCode = StoreCode, DeviceCode = "POS1", OrderTime = soldAt, Status = 1 }).ExecuteCommand();
        foreach (var (productCode, barcode, reference, price, quantity) in lines)
        {
            Posm.Insertable(new SalesOrderDetail
            {
                OrderDetailGuid = $"{guid}-{++_sequence}",
                OrderGuid = guid,
                ProductCode = productCode,
                Barcode = barcode,
                ReferenceGUID = reference,
                Price = price,
                Quantity = quantity,
            }).ExecuteCommand();
        }
        return guid;
    }

    public async Task<int> RecalculateAsync(StoreStockSetting setting, DateTime? today = null)
    {
        await Db.Ado.BeginTranAsync();
        var changed = await new StoreInventoryRecalculator(Db).RecalculateAsync(setting, today ?? Today, null, Clock.GetUtcNow().UtcDateTime);
        await Db.Ado.CommitTranAsync();
        return changed;
    }

    public StoreStock? Stock(string productCode, string setCodeId = "", string storeCode = StoreCode) =>
        Db.Queryable<StoreStock>().First(row => row.StoreCode == storeCode && row.ProductCode == productCode && row.SetCodeId == setCodeId);

    public List<StoreStockMovement> Movements(string documentGuid) =>
        Db.Queryable<StoreStockMovement>().Where(row => row.SourceGuid == documentGuid).ToList();

    public StoreLocalSupplierInvoice Invoice(string guid) => Db.Queryable<StoreLocalSupplierInvoice>().First(row => row.InvoiceGUID == guid);

    public WareHouseOrder Order(string guid) => Db.Queryable<WareHouseOrder>().First(row => row.OrderGUID == guid);

    public List<StoreLocalSupplierInvoiceDetails> InvoiceLines(string guid) =>
        Db.Queryable<StoreLocalSupplierInvoiceDetails>().Where(row => row.InvoiceGUID == guid && !row.IsDeleted).ToList();

    public void Dispose()
    {
        Db.Dispose();
        Posm.Dispose();
        if (_sqlServer == null)
        {
            SqliteTempFileCleanup.DeleteIfExists(_mainDatabase);
            SqliteTempFileCleanup.DeleteIfExists(_posmDatabase);
            return;
        }
        SqlConnection.ClearAllPools();
        foreach (var database in new[] { _mainDatabase, _posmDatabase })
        {
            ExecuteOnServer($"ALTER DATABASE [{database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{database}];");
        }
    }

    /// <returns>SQLite 是临时文件的路径，SQL Server 是库名。</returns>
    private string CreateDatabase(string label)
    {
        if (_sqlServer == null)
        {
            return Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        }
        var name = $"hb_store_inventory_{_databaseTag}{label}_{Guid.NewGuid():N}";
        ExecuteOnServer($"CREATE DATABASE [{name}] COLLATE Chinese_PRC_90_CI_AS;");
        ExecuteOnServer($"ALTER DATABASE [{name}] SET ALLOW_SNAPSHOT_ISOLATION ON;");
        return name;
    }

    private void ExecuteOnServer(string sql)
    {
        using var connection = new SqlConnection(_sqlServer);
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    private SqlSugarClient Open(string database) =>
        new(_sqlServer == null
            ? new ConnectionConfig
            {
                // 连接保持打开，事务、多次查询都在同一个连接上，和请求里的用法一致。
                ConnectionString = new SqliteConnectionStringBuilder { DataSource = database, Pooling = false }.ToString(),
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = false,
                InitKeyType = InitKeyType.Attribute,
            }
            : new ConnectionConfig
            {
                ConnectionString = ConnectionString(database),
                DbType = DbType.SqlServer,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
                // 和 SqlSugarContext、POSMSqlSugarContext 一样：事务外的查询自动带 NOLOCK，事务里按隔离级别持锁。
                MoreSettings = new ConnMoreSettings
                {
                    IsAutoRemoveDataCache = true,
                    IsWithNoLockQuery = true,
                    DisableWithNoLockWithTran = true,
                    SqlServerCodeFirstNvarchar = true,
                },
            });

    private string ConnectionString(string database) =>
        new SqlConnectionStringBuilder(_sqlServer) { InitialCatalog = database }.ConnectionString;

    private static T CreateContext<T>(ISqlSugarClient db)
    {
        var context = (T)RuntimeHelpers.GetUninitializedObject(typeof(T));
        typeof(T).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, db);
        return context;
    }

    internal sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }
}
