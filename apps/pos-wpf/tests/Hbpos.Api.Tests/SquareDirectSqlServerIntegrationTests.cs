using Hbpos.Api.Data;
using Hbpos.Api.Services;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace Hbpos.Api.Tests;

// 真实 SQL Server 验证直连仓储的 SQL：门店开关读取（24 小时宽限靠 UpdatedAt）、审计写入、退款号幂等记录。
// 与 Square Token 用例同一个门控；每个用例独立建库、独立销毁。
[Trait("Category", "SQL")]
public sealed class SquareDirectSqlServerIntegrationTests : IAsyncLifetime
{
    private string? masterConnection;
    private string connection = string.Empty;
    private string database = string.Empty;

    public async Task InitializeAsync()
    {
        var configured = Environment.GetEnvironmentVariable(LinklyLineSqlServerFactAttribute.ConnectionVariable);
        if (string.IsNullOrWhiteSpace(configured)) return;

        database = $"HbSquareDirect_{Guid.NewGuid():N}";
        var builder = new SqlConnectionStringBuilder(configured) { InitialCatalog = "master" };
        masterConnection = builder.ConnectionString;
        await ExecuteAtAsync(masterConnection, $"CREATE DATABASE [{database}]");
        builder.InitialCatalog = database;
        connection = builder.ConnectionString;
        await new SqlSugarSquareDirectSchemaInitializer(new SqlSugarSquareTokenSchemaSqlExecutor(CreateContext())).InitializeAsync();
    }

    public async Task DisposeAsync()
    {
        if (masterConnection is null) return;
        // 名称只来自本用例生成的 GUID，销毁范围严格限于本用例数据库。
        await ExecuteAtAsync(masterConnection,
            $"ALTER DATABASE [{database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{database}];");
    }

    [LinklyLineSqlServerFact]
    public async Task GetStoreSwitch_distinguishes_never_set_on_and_off_with_the_stored_utc_time()
    {
        await ExecuteAtAsync(connection, """
            INSERT INTO [dbo].[POSM_SquareDirectStore] ([StoreCode],[IsEnabled],[UpdatedAt]) VALUES
                (N'1031', 1, '2026-10-19T01:02:03'),
                (N'1042', 0, '2026-10-20T04:05:06');
            """);
        var repository = new SqlSugarSquareDirectRepository(CreateContext());

        var never = await repository.GetStoreSwitchAsync("9999", default);
        var enabled = await repository.GetStoreSwitchAsync("1031", default);
        var disabled = await repository.GetStoreSwitchAsync("1042", default);

        Assert.Null(never);
        Assert.True(enabled!.IsEnabled);
        Assert.False(disabled!.IsEnabled);
        // 库里存的就是 UTC，读出来不能被换算成本地时间，否则宽限会差十个小时。
        Assert.Equal(new DateTime(2026, 10, 20, 4, 5, 6), disabled.UpdatedAt);
    }

    [LinklyLineSqlServerFact]
    public async Task Claim_audit_of_maximum_length_fits_and_recording_the_refund_twice_is_harmless()
    {
        var repository = new SqlSugarSquareDirectRepository(CreateContext());
        await repository.AddAuditAsync(
            new SquareDirectAuditRecord
            {
                EventType = SquareDirectService.AuditRefundClaimRejected,
                StoreCode = "1031",
                DeviceCode = "POS_1031_0851",
                Environment = "Production",
                CheckoutId = "chk-1",
                RefundId = new string('r', 128),
                Detail = new string('x', 512),
                CreatedAt = new DateTime(2026, 10, 20, 3, 0, 0, DateTimeKind.Utc)
            },
            default);

        await repository.RecordServerRefundAsync("Production", "ref-1", "pay-1", default);
        await repository.RecordServerRefundAsync("Production", "ref-1", "pay-1", default);

        Assert.True(await repository.HasAuditAsync(SquareDirectService.AuditRefundClaimRejected, new string('r', 128), default));
        Assert.True(await repository.IsServerRefundAsync("Production", "ref-1", default));
        // 同一个退款号在另一个环境里不算。
        Assert.False(await repository.IsServerRefundAsync("Sandbox", "ref-1", default));
    }

    // 退款时补付款号只带付款号，其余参数是空串或 null：其他列必须原样保留，不能因为空参数报类型错误。
    [LinklyLineSqlServerFact]
    public async Task Linking_only_the_payment_keeps_every_other_session_column()
    {
        await new SqlSugarSquareWebhookSchemaInitializer(new SqlSugarSquareWebhookSchemaSqlExecutor(CreateContext())).InitializeAsync();
        var repository = new SqlSugarSquareCheckoutSessionRepository(CreateContext());

        await AssertLinkingOnlyAddsPaymentAsync(repository, "PENDING");
        await AssertLinkingOnlyAddsPaymentAsync(repository, "COMPLETED");
    }

    private static async Task AssertLinkingOnlyAddsPaymentAsync(
        SqlSugarSquareCheckoutSessionRepository repository,
        string status)
    {
        var checkoutId = $"chk-{status}";
        var paymentId = $"pay-{status}";
        await repository.UpsertCheckoutSessionAsync(
            new SquareCheckoutSessionRecord
            {
                Environment = "Production",
                CheckoutId = checkoutId,
                Status = status,
                Amount = 1299,
                Currency = "AUD",
                DeviceId = "device-1",
                LocationId = "location-1",
                OriginStoreCode = "2010",
                OriginDeviceCode = "POS_2010_0645",
                RawCheckoutJson = "{\"original\":true}",
                LastEventId = "event-1",
                UpdatedAt = new DateTimeOffset(2026, 12, 7, 8, 52, 10, TimeSpan.Zero)
            },
            default);
        var before = (await repository.GetCheckoutSessionAsync("Production", checkoutId, default))!;
        var link = new SquareCheckoutSessionRecord
        {
            Environment = before.Environment,
            CheckoutId = before.CheckoutId,
            PaymentId = paymentId,
            PaymentIdsJson = $"[\"{paymentId}\"]",
            RawCheckoutJson = "{}",
            UpdatedAt = before.UpdatedAt
        };

        // 别的设备补不进来。
        Assert.False(await repository.RefreshCheckoutSessionFromLookupAsync(link, "2010", "POS_2010_0243", default));
        Assert.Null(await repository.GetCheckoutSessionByPaymentIdAsync("Production", paymentId, default));
        Assert.True(await repository.RefreshCheckoutSessionFromLookupAsync(link, "2010", "POS_2010_0645", default));

        var after = (await repository.GetCheckoutSessionByPaymentIdAsync("Production", paymentId, default))!;
        Assert.Equal(paymentId, after.PaymentId);
        Assert.Equal($"[\"{paymentId}\"]", after.PaymentIdsJson);
        Assert.Equal(
            (before.CheckoutId, before.Status, before.Amount, before.Currency, before.DeviceId, before.LocationId),
            (after.CheckoutId, after.Status, after.Amount, after.Currency, after.DeviceId, after.LocationId));
        Assert.Equal(
            (before.OriginStoreCode, before.OriginDeviceCode, before.RawCheckoutJson, before.LastEventId, before.UpdatedAt),
            (after.OriginStoreCode, after.OriginDeviceCode, after.RawCheckoutJson, after.LastEventId, after.UpdatedAt));
        Assert.Equal((status, 1299L), (after.Status, after.Amount));
    }

    private HbposSqlSugarContext CreateContext()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:MainConnection"] = connection,
            ["ConnectionStrings:PosmConnection"] = connection,
        }).Build();
        return new HbposSqlSugarContext(config, NullLogger<HbposSqlSugarContext>.Instance);
    }

    private static async Task ExecuteAtAsync(string connectionString, string sqlText)
    {
        await using var sql = new SqlConnection(connectionString);
        await sql.OpenAsync();
        await using var command = sql.CreateCommand();
        command.CommandText = sqlText;
        await command.ExecuteNonQueryAsync();
    }
}
