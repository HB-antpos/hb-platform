using BlazorApp.Shared.Constants;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;

namespace Hbpos.Api.Tests;

public sealed class ReceiptDeviceLinkRegistrarTests
{
    private const string Token = "PVB5A3S1KCWH";

    [Fact]
    public async Task 合法令牌只把哈希交给存储层_门店与设备编码去掉首尾空白()
    {
        var store = new RecordingStore();
        var registrar = new ReceiptDeviceLinkRegistrar(store);
        var request = CreateRequest(" pvb5a3s1kcwh ", storeCode: " S01 ", deviceCode: " POS01 ");

        await registrar.TryRegisterAsync(request, CancellationToken.None);

        var call = Assert.Single(store.Calls);
        Assert.Equal(request.OrderGuid, call.OrderGuid);
        // 存储层永远拿不到令牌明文：只收到规范化（转大写、去空白）之后的 SHA-256。
        Assert.Equal(PosReceiptTokenFormat.Hash(Token), call.TokenHash);
        Assert.Equal("S01", call.StoreCode);
        Assert.Equal("POS01", call.DeviceCode);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("PVB5A3S1KCW")]      // 少一位
    [InlineData("PVB5A3S1KCWHH")]    // 多一位
    [InlineData("PVB5A3S1KCWI")]     // I 不在字母表
    [InlineData("PVB5A3S1KCW!")]
    public async Task 没带令牌或令牌格式不对_不访问存储层(string? token)
    {
        var store = new RecordingStore();
        var registrar = new ReceiptDeviceLinkRegistrar(store);

        await registrar.TryRegisterAsync(CreateRequest(token), CancellationToken.None);

        Assert.Empty(store.Calls);
    }

    [Fact]
    public async Task 存储层抛异常或请求被取消_登记器都不向上抛()
    {
        var failing = new ReceiptDeviceLinkRegistrar(new RecordingStore(new InvalidOperationException("db down")));
        var cancelled = new ReceiptDeviceLinkRegistrar(new RecordingStore(new OperationCanceledException()));

        // 两次调用都必须正常返回：订单此时已经入库，旁路失败不能变成同步失败。
        await failing.TryRegisterAsync(CreateRequest(Token), CancellationToken.None);
        await cancelled.TryRegisterAsync(CreateRequest(Token), CancellationToken.None);
    }

    [Fact]
    public void 登记语句同时带幂等条件与订单归属校验()
    {
        var sql = SqlSugarReceiptDeviceLinkStore.InsertIfAbsentSql;

        // 幂等：同一订单已登记过就不再插入（重试上传不会换令牌）。
        Assert.Contains("NOT EXISTS", sql);
        Assert.Contains("[POSM_ReceiptDeviceLink] WITH (UPDLOCK, HOLDLOCK)", sql);
        // 归属：订单必须已入库且属于这家店这台设备，否则拿别店订单号重发同步请求就能给别人的订单挂令牌。
        Assert.Contains("FROM [dbo].[sales_order] WITH (READCOMMITTED)", sql);
        Assert.Contains("[BranchCode] = @StoreCode", sql);
        Assert.Contains("[DeviceCode] = @DeviceCode", sql);
    }

    [Fact]
    public void 建表语句_订单号为主键_令牌哈希唯一()
    {
        var sql = SqlSugarReceiptDeviceLinkSchemaInitializer.EnsureTableSql;

        Assert.Contains("[OrderGuid] NVARCHAR(50) NOT NULL CONSTRAINT [PK_POSM_ReceiptDeviceLink] PRIMARY KEY", sql);
        Assert.Contains("CREATE UNIQUE INDEX [UX_POSM_ReceiptDeviceLink_TokenHash]", sql);
        Assert.Contains("[RevokedAtUtc] DATETIME2(7) NULL", sql);
        // 只存哈希，不存令牌明文列。
        Assert.DoesNotContain("[Token]", sql);
    }

    private static OrderSyncRequest CreateRequest(string? token, string storeCode = "S01", string deviceCode = "POS01") =>
        new(
            Guid.NewGuid(),
            storeCode,
            deviceCode,
            "C01",
            "Cashier",
            DateTimeOffset.Parse("2026-05-21T10:00:00Z"),
            9.99m,
            0m,
            9.99m,
            [],
            [],
            ReceiptShareToken: token);

    private sealed record StoreCall(Guid OrderGuid, string TokenHash, string StoreCode, string DeviceCode);

    private sealed class RecordingStore(Exception? failure = null) : IReceiptDeviceLinkStore
    {
        public List<StoreCall> Calls { get; } = [];

        public Task<bool> InsertIfAbsentAsync(
            Guid orderGuid,
            string tokenHash,
            string storeCode,
            string deviceCode,
            CancellationToken cancellationToken)
        {
            if (failure is not null)
            {
                throw failure;
            }

            Calls.Add(new StoreCall(orderGuid, tokenHash, storeCode, deviceCode));
            return Task.FromResult(true);
        }
    }
}
