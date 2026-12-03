using BlazorApp.Shared.Constants;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;

namespace Hbpos.Api.Tests;

/// <summary>
/// 真实 SQL Server 上验证顾客小票令牌登记的原生 SQL：建表可重复执行；登记语句的幂等与订单归属校验
/// 都写在一条 INSERT ... SELECT 里，只有数据库真正执行才能证明它们成立。
/// </summary>
[Collection(DeviceActivationSqlServerCollection.Name)]
[Trait("Category", "SQL")]
public sealed class ReceiptDeviceLinkSqlServerIntegrationTests(
    DeviceActivationSqlServerFixture fixture)
{
    private const string OrderA = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
    private const string OrderB = "0a9b8c7d-1111-4222-8333-444455556666";
    private const string OrderOtherStore = "11112222-3333-4444-8555-666677778888";
    private const string OrderMissing = "99990000-aaaa-4bbb-8ccc-ddddeeeeffff";

    // 夹具库里没有订单表：这里只建登记语句用到的三列（真实表的其余列都可空）。只清理本测试自己的行，不影响同库的其它用例。
    private static readonly string ArrangeSql = $"""
        IF OBJECT_ID(N'[dbo].[POSM_ReceiptDeviceLink]', N'U') IS NOT NULL
            DROP TABLE [dbo].[POSM_ReceiptDeviceLink];
        IF OBJECT_ID(N'[dbo].[sales_order]', N'U') IS NULL
            CREATE TABLE [dbo].[sales_order]
            (
                [OrderGuid] nvarchar(50) NOT NULL PRIMARY KEY,
                [BranchCode] nvarchar(20) NULL,
                [DeviceCode] nvarchar(20) NULL
            );
        DELETE FROM [dbo].[sales_order] WHERE [OrderGuid] IN (N'{OrderA}', N'{OrderB}', N'{OrderOtherStore}', N'{OrderMissing}');
        INSERT INTO [dbo].[sales_order] ([OrderGuid], [BranchCode], [DeviceCode]) VALUES
            (N'{OrderA}', N'S01', N'POS01'),
            (N'{OrderB}', N'S01', N'POS01'),
            (N'{OrderOtherStore}', N'S02', N'POS09');
        """;

    [DeviceActivationSqlServerFact]
    public async Task Schema_is_idempotent_and_insert_is_idempotent_and_checks_order_ownership()
    {
        await fixture.ExecutePosmAsync(ArrangeSql);
        // 启动建表在多实例、重复启动下都要安全：连续执行两次。
        await fixture.ExecutePosmAsync(SqlSugarReceiptDeviceLinkSchemaInitializer.EnsureTableSql);
        await fixture.ExecutePosmAsync(SqlSugarReceiptDeviceLinkSchemaInitializer.EnsureTableSql);
        var store = new SqlSugarReceiptDeviceLinkStore(fixture.CreateContext());
        var hashA = PosReceiptTokenFormat.Hash("PVB5A3S1KCWH");
        var hashOther = PosReceiptTokenFormat.Hash("7K2M9QXD4TBH");

        // 本店本机的订单：登记成功。
        Assert.True(await store.InsertIfAbsentAsync(Guid.Parse(OrderA), hashA, "S01", "POS01", CancellationToken.None));
        // 同一订单再登记（上传重试，哪怕带了别的令牌）：不插入、也不改已登记的哈希。
        Assert.False(await store.InsertIfAbsentAsync(Guid.Parse(OrderA), hashOther, "S01", "POS01", CancellationToken.None));
        Assert.Equal(
            hashA,
            await fixture.ScalarStringAsync($"SELECT [TokenHash] FROM [dbo].[POSM_ReceiptDeviceLink] WHERE [OrderGuid] = N'{OrderA}';"));

        // 别店 / 别的设备的订单：拿着订单号重发同步请求也挂不上自己的令牌。
        Assert.False(await store.InsertIfAbsentAsync(Guid.Parse(OrderOtherStore), hashOther, "S01", "POS01", CancellationToken.None));
        // 订单根本不存在：不登记。
        Assert.False(await store.InsertIfAbsentAsync(Guid.Parse(OrderMissing), hashOther, "S01", "POS01", CancellationToken.None));

        Assert.Equal(1, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_ReceiptDeviceLink];"));
        // 新登记的行未撤销，登记时间由数据库按 UTC 填。
        Assert.Equal(
            1,
            await fixture.ScalarIntAsync(
                $"SELECT COUNT(*) FROM [dbo].[POSM_ReceiptDeviceLink] WHERE [OrderGuid] = N'{OrderA}' AND [RevokedAtUtc] IS NULL AND [StoreCode] = N'S01' AND [DeviceCode] = N'POS01' AND [CreatedAtUtc] <= SYSUTCDATETIME();"));
    }

    [DeviceActivationSqlServerFact]
    public async Task Duplicate_token_hash_on_another_order_is_swallowed_by_the_registrar()
    {
        await fixture.ExecutePosmAsync(ArrangeSql);
        await fixture.ExecutePosmAsync(SqlSugarReceiptDeviceLinkSchemaInitializer.EnsureTableSql);
        var registrar = new ReceiptDeviceLinkRegistrar(new SqlSugarReceiptDeviceLinkStore(fixture.CreateContext()));

        await registrar.TryRegisterAsync(CreateRequest(OrderA, "PVB5A3S1KCWH"), CancellationToken.None);
        // 另一张订单带了同一个令牌（唯一索引冲突）：登记器只记日志，不能把异常抛给订单同步。
        await registrar.TryRegisterAsync(CreateRequest(OrderB, "PVB5A3S1KCWH"), CancellationToken.None);

        Assert.Equal(1, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_ReceiptDeviceLink];"));
        Assert.Equal(
            OrderA,
            await fixture.ScalarStringAsync("SELECT [OrderGuid] FROM [dbo].[POSM_ReceiptDeviceLink];"));
    }

    private static OrderSyncRequest CreateRequest(string orderGuid, string token) =>
        new(
            Guid.Parse(orderGuid),
            "S01",
            "POS01",
            "C01",
            "Cashier",
            DateTimeOffset.Parse("2026-05-21T10:00:00Z"),
            9.99m,
            0m,
            9.99m,
            [],
            [],
            ReceiptShareToken: token);
}
