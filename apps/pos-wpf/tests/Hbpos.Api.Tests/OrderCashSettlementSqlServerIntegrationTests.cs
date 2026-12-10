using Hbpos.Api.Services;

namespace Hbpos.Api.Tests;

/// <summary>
/// 真实 SQL Server 上验证订单现金实收 / 找零的原生 SQL：建表可重复执行；入库语句的幂等与订单归属校验
/// 都写在一条 INSERT ... SELECT 里，可空的实收参数也只有数据库真正执行才能证明传得进去、读得回来。
/// </summary>
[Collection(DeviceActivationSqlServerCollection.Name)]
[Trait("Category", "SQL")]
public sealed class OrderCashSettlementSqlServerIntegrationTests(
    DeviceActivationSqlServerFixture fixture)
{
    private const string OrderA = "a1b2c3d4-0001-4aaa-8bbb-000000000001";
    private const string OrderChangeOnly = "a1b2c3d4-0002-4aaa-8bbb-000000000002";
    private const string OrderOtherStore = "a1b2c3d4-0003-4aaa-8bbb-000000000003";
    private const string OrderMissing = "a1b2c3d4-0004-4aaa-8bbb-000000000004";

    // 夹具库里没有订单表：这里只建入库语句用到的三列（真实表的其余列都可空）。只清理本测试自己的行，不影响同库的其它用例。
    private static readonly string ArrangeSql = $"""
        IF OBJECT_ID(N'[dbo].[POSM_OrderCashSettlement]', N'U') IS NOT NULL
            DROP TABLE [dbo].[POSM_OrderCashSettlement];
        IF OBJECT_ID(N'[dbo].[sales_order]', N'U') IS NULL
            CREATE TABLE [dbo].[sales_order]
            (
                [OrderGuid] nvarchar(50) NOT NULL PRIMARY KEY,
                [BranchCode] nvarchar(20) NULL,
                [DeviceCode] nvarchar(20) NULL
            );
        DELETE FROM [dbo].[sales_order] WHERE [OrderGuid] IN (N'{OrderA}', N'{OrderChangeOnly}', N'{OrderOtherStore}', N'{OrderMissing}');
        INSERT INTO [dbo].[sales_order] ([OrderGuid], [BranchCode], [DeviceCode]) VALUES
            (N'{OrderA}', N'S01', N'POS01'),
            (N'{OrderChangeOnly}', N'S01', N'POS01'),
            (N'{OrderOtherStore}', N'S02', N'POS09');
        """;

    [DeviceActivationSqlServerFact]
    public async Task Schema_is_idempotent_and_insert_is_idempotent_and_checks_order_ownership()
    {
        await fixture.ExecutePosmAsync(ArrangeSql);
        // 启动建表在多实例、重复启动下都要安全：连续执行两次。
        await fixture.ExecutePosmAsync(SqlSugarOrderCashSettlementSchemaInitializer.EnsureTableSql);
        await fixture.ExecutePosmAsync(SqlSugarOrderCashSettlementSchemaInitializer.EnsureTableSql);
        var store = new SqlSugarOrderCashSettlementStore(fixture.CreateContext());

        // 本店本机的订单：存入成功，读回来两个数都对。
        Assert.True(await store.InsertIfAbsentAsync(
            Guid.Parse(OrderA), "S01", "POS01", new OrderCashSettlement(5.00m, 2.50m), CancellationToken.None));
        Assert.Equal(new OrderCashSettlement(5.00m, 2.50m), await store.FindAsync(Guid.Parse(OrderA), CancellationToken.None));
        // 同一订单再存（上传重试，哪怕带了别的数）：不插入、也不改第一次存下的值。
        Assert.False(await store.InsertIfAbsentAsync(
            Guid.Parse(OrderA), "S01", "POS01", new OrderCashSettlement(50.00m, 47.50m), CancellationToken.None));
        Assert.Equal(new OrderCashSettlement(5.00m, 2.50m), await store.FindAsync(Guid.Parse(OrderA), CancellationToken.None));

        // 实收证明不了：按 NULL 存，读回来也是 null，找零照有。
        Assert.True(await store.InsertIfAbsentAsync(
            Guid.Parse(OrderChangeOnly), "S01", "POS01", new OrderCashSettlement(null, 0m), CancellationToken.None));
        Assert.Equal(new OrderCashSettlement(null, 0m), await store.FindAsync(Guid.Parse(OrderChangeOnly), CancellationToken.None));

        // 别店 / 别的设备的订单：拿着订单号重发同步请求也写不进去。
        Assert.False(await store.InsertIfAbsentAsync(
            Guid.Parse(OrderOtherStore), "S01", "POS01", new OrderCashSettlement(5.00m, 2.50m), CancellationToken.None));
        // 订单根本不存在：不存，读也是 null。
        Assert.False(await store.InsertIfAbsentAsync(
            Guid.Parse(OrderMissing), "S01", "POS01", new OrderCashSettlement(5.00m, 2.50m), CancellationToken.None));
        Assert.Null(await store.FindAsync(Guid.Parse(OrderMissing), CancellationToken.None));

        Assert.Equal(2, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_OrderCashSettlement];"));
    }
}
