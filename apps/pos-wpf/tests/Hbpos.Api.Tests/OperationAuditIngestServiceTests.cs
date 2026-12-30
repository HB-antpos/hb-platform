using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;
using Hbpos.Api.Services;
using SqlSugar;

namespace Hbpos.Api.Tests;

public sealed class OperationAuditIngestServiceTests
{
    [Fact]
    public async Task InitializeAsync_creates_POSM_audit_tables_and_is_idempotent()
    {
        await using var fixture = OperationAuditFixture.Create();
        var initializer = new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext);

        Assert.False(await fixture.TableExistsAsync("pos_operation_audit"));
        Assert.False(await fixture.TableExistsAsync("pos_operation_audit_item"));

        await initializer.InitializeAsync();
        await initializer.InitializeAsync();

        Assert.True(await fixture.TableExistsAsync("pos_operation_audit"));
        Assert.True(await fixture.TableExistsAsync("pos_operation_audit_item"));
        Assert.True(await fixture.ColumnExistsAsync("pos_operation_audit", "device_system"));
        Assert.True(await fixture.IndexExistsAsync("IX_pos_operation_audit_store_time"));
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAuditItem>().CountAsync());
    }

    [Fact]
    public async Task InitializeAsync_upgrades_legacy_parent_table_with_nullable_device_system()
    {
        await using var fixture = OperationAuditFixture.Create();
        await fixture.PosmDb.Ado.ExecuteCommandAsync("""
            CREATE TABLE pos_operation_audit (
                event_id TEXT NOT NULL PRIMARY KEY
            );
            """);
        var initializer = new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext);

        Assert.False(await fixture.ColumnExistsAsync("pos_operation_audit", "device_system"));
        await initializer.InitializeAsync();
        await initializer.InitializeAsync();

        Assert.True(await fixture.ColumnExistsAsync("pos_operation_audit", "device_system"));
    }

    [Fact]
    public async Task IngestAsync_persists_one_event_with_items_and_returns_duplicate_on_retry()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var receivedAt = new DateTimeOffset(2026, 7, 10, 1, 2, 3, TimeSpan.Zero);
        var service = new SqlSugarOperationAuditIngestService(
            fixture.DbContext,
            new StubTimeProvider(receivedAt));
        var request = CreateRequest();
        request.Events[0].OperationType = "cart_item_price_change";
        request.Events[0].CurrencyCode = "aud";
        request.Events[0].SafeMessage =
            "failed https://example.test/pay?token=secret /api/pay?token=relative-secret " +
            "Bearer topsecret 4111111111111111 voucherCode=full-voucher " +
            "employeeBarcode=staff-secret api-key=key-secret";
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["mode"] = "manual",
            ["previousValue"] = "full-voucher-value",
            ["authorizationCode"] = "must-not-persist",
            ["customerEmail"] = "private@example.test"
        };

        var first = await service.IngestAsync(
            request,
            "STORE-1",
            "POS-1",
            CancellationToken.None,
            deviceSystem: "iPadOS");
        var second = await service.IngestAsync(
            request,
            "STORE-1",
            "POS-1",
            CancellationToken.None,
            deviceSystem: "Windows");

        Assert.Equal(1, first.AcceptedCount);
        Assert.Equal("accepted", Assert.Single(first.Results).Status);
        Assert.Equal(1, second.DuplicateCount);
        Assert.Equal("duplicate", Assert.Single(second.Results).Status);

        var parent = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("STORE-1", parent.StoreCode);
        Assert.Equal("POS-1", parent.DeviceCode);
        Assert.Equal("iPadOS", parent.DeviceSystem);
        Assert.Equal("CART_ITEM_PRICE_CHANGE", parent.OperationType);
        Assert.Equal("AUD", parent.CurrencyCode);
        Assert.Equal(receivedAt.UtcDateTime, parent.ReceivedAtUtc);
        Assert.DoesNotContain("topsecret", parent.SafeMessage ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("4111111111111111", parent.SafeMessage ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("?token=", parent.SafeMessage ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("relative-secret", parent.SafeMessage ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("full-voucher", parent.SafeMessage ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("staff-secret", parent.SafeMessage ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("key-secret", parent.SafeMessage ?? string.Empty, StringComparison.Ordinal);
        Assert.Contains("manual", parent.PropertiesJson ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("authorizationCode", parent.PropertiesJson ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("customerEmail", parent.PropertiesJson ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("full-voucher-value", parent.PropertiesJson ?? string.Empty, StringComparison.Ordinal);

        var item = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAuditItem>().ToListAsync());
        Assert.Equal(request.Events[0].EventId, item.EventId);
        Assert.Equal("SKU-1", item.ProductCode);
        Assert.Equal("9300000000001", item.LookupCode);
        Assert.Equal(19.95m, item.AfterActualAmount);
    }

    [Fact]
    public async Task IngestAsync_returns_duplicate_for_repeated_event_in_same_batch()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events.Add(request.Events[0]);

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        Assert.Equal(1, result.DuplicateCount);
        Assert.Equal(["accepted", "duplicate"], result.Results.Select(item => item.Status).ToArray());
        Assert.Equal(1, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
        Assert.Equal(1, await fixture.PosmDb.Queryable<PosOperationAuditItem>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_nulls_values_beyond_POSM_decimal_precision_and_keeps_original_values_in_properties()
    {
        // 复现 2026-10-31 / 11-02 1014 店开价商品单价 1 亿、10 亿：生产 decimal(10,2) 报 8115，整批 500 后无限重传。
        // SQLite 不校验 decimal 精度，这里锁定的是服务端映射：越界列置空、原值留痕、同批后续事件照常入库。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        var overflowing = request.Events[0];
        overflowing.OperationType = "CART_ITEM_ADD";
        overflowing.Properties = new Dictionary<string, string?> { ["source"] = "open-item" };
        overflowing.PaymentAmount = SqlSugarOperationAuditIngestService.MaximumMoneyMagnitude;
        overflowing.BeforeGross = 0m;
        overflowing.AfterGross = 100_000_000m;
        // 四舍五入到两位后才进位到 1 亿，也必须判为越界。
        overflowing.BeforeDiscount = 99_999_999.995m;
        overflowing.AfterDiscount = 99_999_999.994m;
        overflowing.BeforeActual = 0m;
        overflowing.AfterActual = 100_000_000m;
        overflowing.AmountDelta = 100_000_000m;
        var overflowingItem = overflowing.Items![0];
        overflowingItem.AfterQuantity = 10_000_000m;
        overflowingItem.QuantityDelta = SqlSugarOperationAuditIngestService.MaximumQuantityMagnitude;
        overflowingItem.AfterUnitPrice = 1_000_006_767m;
        overflowingItem.ActualAmountDelta = -100_000_000m;
        var normal = CreateRequest().Events[0];
        request.Events.Add(normal);

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(2, result.AcceptedCount);
        Assert.Equal(["accepted", "accepted"], result.Results.Select(item => item.Status).ToArray());

        var parent = await fixture.PosmDb.Queryable<PosOperationAudit>()
            .FirstAsync(x => x.EventId == overflowing.EventId);
        Assert.Equal(99_999_999.99m, parent.PaymentAmount);
        Assert.Equal(0m, parent.BeforeGross);
        Assert.Null(parent.AfterGross);
        Assert.Null(parent.BeforeDiscount);
        Assert.Equal(99_999_999.99m, parent.AfterDiscount);
        Assert.Null(parent.AfterActual);
        Assert.Null(parent.AmountDelta);
        var properties = JsonSerializer.Deserialize<Dictionary<string, string>>(parent.PropertiesJson!)!;
        Assert.Equal("open-item", properties["source"]);
        Assert.Equal(
            "afterGross=100000000;beforeDiscount=100000000.00;afterActual=100000000;amountDelta=100000000;" +
            "items[0].afterQuantity=10000000;items[0].afterUnitPrice=1000006767;items[0].actualAmountDelta=-100000000",
            properties[SqlSugarOperationAuditIngestService.OutOfRangeValuesPropertyKey]);

        var item = await fixture.PosmDb.Queryable<PosOperationAuditItem>()
            .FirstAsync(x => x.EventId == overflowing.EventId);
        Assert.Equal(1m, item.BeforeQuantity);
        Assert.Null(item.AfterQuantity);
        Assert.Equal(9_999_999.999m, item.QuantityDelta);
        Assert.Equal(10m, item.BeforeUnitPrice);
        Assert.Null(item.AfterUnitPrice);
        Assert.Null(item.ActualAmountDelta);

        var normalParent = await fixture.PosmDb.Queryable<PosOperationAudit>()
            .FirstAsync(x => x.EventId == normal.EventId);
        Assert.Equal(19.95m, normalParent.AfterActual);
        Assert.Null(normalParent.PropertiesJson);
    }

    [Fact]
    public async Task IngestAsync_ignores_client_supplied_out_of_range_annotation()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            [SqlSugarOperationAuditIngestService.OutOfRangeValuesPropertyKey] = "afterGross=1"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var parent = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Null(parent.PropertiesJson);
        Assert.Equal(19.95m, parent.AfterActual);
    }

    [Fact]
    public async Task IngestAsync_accepts_permission_override_and_persists_only_approved_properties()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "PERMISSION_OVERRIDE";
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["requestingCashierId"] = "REQUESTER",
            ["authorizingCashierId"] = "SUPERVISOR",
            ["authorizingUserGuid"] = "USER-SUPERVISOR",
            ["permissionCode"] = "Permissions.PosTerminal.Sales.ChangePrice",
            ["authorizationMode"] = "offline-cache",
            ["screen"] = "PosTerminal",
            ["action"] = "change-price",
            ["barcode"] = "must-not-persist"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("PERMISSION_OVERRIDE", persisted.OperationType);
        Assert.Contains("REQUESTER", persisted.PropertiesJson ?? string.Empty, StringComparison.Ordinal);
        Assert.Contains("SUPERVISOR", persisted.PropertiesJson ?? string.Empty, StringComparison.Ordinal);
        Assert.Contains("offline-cache", persisted.PropertiesJson ?? string.Empty, StringComparison.Ordinal);
        Assert.DoesNotContain("barcode", persisted.PropertiesJson ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task IngestAsync_accepts_card_payment_supervisor_resolution_and_persists_approved_properties()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "CARD_PAYMENT_SUPERVISOR_RESOLUTION";
        request.Events[0].Outcome = "Succeeded";
        request.Events[0].ReasonCode = "ConfirmNotPaid";
        request.Events[0].SafeMessage = "Supervisor confirmed no payment.";
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["attemptGuid"] = "a1b2c3d4-e5f6-47a8-b9c0-d1e2f3a4b5c6",
            ["operationGuid"] = "b1c2d3e4-f5a6-47b8-c9d0-e1f2a3b4c5d6",
            ["sessionId"] = "SESSION-001",
            ["evidence"] = "Bank case confirms no charge.",
            ["financialReference"] = "BANK-REF-001",
            ["unexpected"] = "must-not-persist"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("CARD_PAYMENT_SUPERVISOR_RESOLUTION", persisted.OperationType);
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal("ConfirmNotPaid", persisted.ReasonCode);
        Assert.Equal("Supervisor confirmed no payment.", persisted.SafeMessage);
        using var properties = JsonDocument.Parse(persisted.PropertiesJson!);
        Assert.Equal("a1b2c3d4-e5f6-47a8-b9c0-d1e2f3a4b5c6", properties.RootElement.GetProperty("attemptGuid").GetString());
        Assert.Equal("b1c2d3e4-f5a6-47b8-c9d0-e1f2a3b4c5d6", properties.RootElement.GetProperty("operationGuid").GetString());
        Assert.Equal("SESSION-001", properties.RootElement.GetProperty("sessionId").GetString());
        Assert.Equal("Bank case confirms no charge.", properties.RootElement.GetProperty("evidence").GetString());
        Assert.Equal("BANK-REF-001", properties.RootElement.GetProperty("financialReference").GetString());
        Assert.False(properties.RootElement.TryGetProperty("unexpected", out _));
    }

    [Theory]
    [InlineData("LINKLY_SETTLEMENT", "Failed", "PRINT_FAILED")]
    [InlineData("LINKLY_SETTLEMENT_REPRINT", "Succeeded", "REPRINT")]
    public async Task IngestAsync_accepts_linkly_settlement_operation_types(
        string operationType,
        string outcome,
        string reasonCode)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = operationType;
        request.Events[0].Outcome = outcome;
        request.Events[0].ReasonCode = reasonCode;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal(operationType, persisted.OperationType);
        Assert.Equal(outcome, persisted.Outcome);
        Assert.Equal(reasonCode, persisted.ReasonCode);
    }

    [Theory]
    [InlineData("INSTALLMENT_PICKUP_CONFIRM", "Succeeded", "PICKUP")]
    [InlineData("INSTALLMENT_LINES_AMEND", "Succeeded", "AMEND")]
    [InlineData("INSTALLMENT_LINES_AMEND", "Denied", "PERMISSION")]
    [InlineData("SPECIAL_PRODUCT_PRICE_CHANGE", "Succeeded", "PRICE_CHANGE")]
    [InlineData("SPECIAL_PRODUCT_PRICE_CHANGE", "Denied", "PERMISSION")]
    [InlineData("SPECIAL_PRODUCT_PRICE_CHANGE", "Failed", "PRICE_CHANGE_FAILED")]
    [InlineData("CATALOG_RESET", "Succeeded", "SETTINGS")]
    [InlineData("TEST_SALES_DATA_RESET", "Failed", "SETTINGS")]
    [InlineData("DEVICE_REREGISTER", "Succeeded", "ACTIVATION_REBIND")]
    [InlineData("API_SERVER_CHANGE", "Denied", "BLOCKED")]
    [InlineData("REMOTE_MAINTENANCE_INSTALL", "Succeeded", "SETTINGS")]
    [InlineData("SYSTEM_RESTART", "Succeeded", "INITIATED")]
    [InlineData("SYSTEM_RESTART", "Failed", "COMMAND_FAILED")]
    [InlineData("SYSTEM_RESTART", "Skipped", "BLOCKED_PAYMENT")]
    [InlineData("SYSTEM_RESTART", "Skipped", "PROMPT_LATER")]
    [InlineData("SYSTEM_HIBERNATE", "Succeeded", "INITIATED")]
    [InlineData("SYSTEM_HIBERNATE", "Succeeded", "RESUMED_BY_TIMER")]
    [InlineData("SYSTEM_HIBERNATE", "Failed", "COMMAND_FAILED")]
    [InlineData("SYSTEM_HIBERNATE", "Skipped", "WAKE_TIMER_UNAVAILABLE")]
    [InlineData("POS_SETTING_OFFLINE_OVERRIDE", "Succeeded", "OFFLINE")]
    [InlineData("POS_SETTING_OFFLINE_OVERRIDE", "Succeeded", "DETECTED")]
    public async Task IngestAsync_accepts_system_operation_types(
        string operationType,
        string outcome,
        string reasonCode)
    {
        // 客户端遇到 rejected 会永久放弃该事件，新类型必须先进服务端白名单再发布客户端。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = operationType.ToLowerInvariant();
        request.Events[0].Outcome = outcome;
        request.Events[0].ReasonCode = reasonCode;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal(operationType, persisted.OperationType);
        Assert.Equal(outcome, persisted.Outcome);
        Assert.Equal(reasonCode, persisted.ReasonCode);
    }

    [Fact]
    public async Task IngestAsync_keeps_pos_setting_offline_override_message_and_empty_actor()
    {
        // 离线改设置的 SafeMessage 形如「键: 旧值 -> 新值 (headquarters store=总部值)」，不能被脱敏规则改写；
        // 操作人可为空（收银员未登录时在设置页修改）。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "POS_SETTING_OFFLINE_OVERRIDE";
        request.Events[0].Outcome = "Succeeded";
        request.Events[0].ReasonCode = "OFFLINE";
        request.Events[0].SafeMessage = "payment.manualCard: false -> true (headquarters store=false)";
        request.Events[0].CashierId = null;
        request.Events[0].UserGuid = null;
        request.Events[0].CashierName = null;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("payment.manualCard: false -> true (headquarters store=false)", persisted.SafeMessage);
        Assert.Null(persisted.CashierId);
        Assert.Null(persisted.CashierName);
    }

    // 收银端设置页保存本机设置：ReasonCode 是分区，改动摘要在 SafeMessage，属性只用已有白名单键。
    // 客户端遇到 rejected 会永久放弃该事件，所以服务端必须先接受这个类型再发布客户端埋点。
    [Theory]
    [InlineData("PAYMENT_METHODS", "paymentMethods.manualCard: off -> on; paymentMethods.voucher: on -> off")]
    [InlineData("PAYMENT_TERMINAL", "paymentTerminal.provider: Linkly -> Zeller")]
    [InlineData("PRINTER", "printer.receipt: none -> Xprinter XP-80 (USB); printer.cashDrawer: off -> on")]
    public async Task IngestAsync_accepts_pos_setting_change_and_persists_section_and_summary(
        string section,
        string summary)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "pos_setting_change";
        request.Events[0].Outcome = "Succeeded";
        request.Events[0].ReasonCode = section;
        request.Events[0].SafeMessage = summary;
        // 设置变更与订单、金额无关。
        request.Events[0].OrderGuid = null;
        request.Events[0].BeforeActual = null;
        request.Events[0].AfterActual = null;
        request.Events[0].AmountDelta = null;
        request.Events[0].Items = [];
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["action"] = "SAVE",
            ["screen"] = "SETTINGS",
            ["mode"] = section,
            ["result"] = "SAVED"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("POS_SETTING_CHANGE", persisted.OperationType);
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal(section, persisted.ReasonCode);
        Assert.Equal(summary, persisted.SafeMessage);
        using var properties = JsonDocument.Parse(persisted.PropertiesJson!);
        Assert.Equal("SAVE", properties.RootElement.GetProperty("action").GetString());
        Assert.Equal("SETTINGS", properties.RootElement.GetProperty("screen").GetString());
        Assert.Equal(section, properties.RootElement.GetProperty("mode").GetString());
        Assert.Equal("SAVED", properties.RootElement.GetProperty("result").GetString());
    }

    [Fact]
    public async Task IngestAsync_redacts_secret_accidentally_included_in_pos_setting_change_summary()
    {
        // 客户端约定摘要绝不含密钥；万一误带「apiKey=...」这类赋值，服务端脱敏兜底，原值不落库。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "POS_SETTING_CHANGE";
        request.Events[0].Outcome = "Succeeded";
        request.Events[0].ReasonCode = "PAYMENT_TERMINAL";
        request.Events[0].SafeMessage = "paymentTerminal.provider: Linkly -> Zeller apiKey=sk-live-should-not-persist";
        request.Events[0].Items = [];

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("paymentTerminal.provider: Linkly -> Zeller apiKey=[REDACTED]", persisted.SafeMessage);
        Assert.DoesNotContain("sk-live-should-not-persist", persisted.SafeMessage);
    }

    [Theory]
    [InlineData("POS_SETTINGS_CHANGE")]
    [InlineData("POS_SETTING_UPDATE")]
    [InlineData("NOT_A_REAL_OPERATION")]
    public async Task IngestAsync_rejects_unknown_operation_type(string operationType)
    {
        // 未登记的类型（含与 POS_SETTING_CHANGE 拼写相近的）仍判 INVALID_OPERATION_TYPE，不入库。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = operationType;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OPERATION_TYPE", Assert.Single(result.Results).ErrorCode);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_keeps_system_restart_skipped_outcome_as_is()
    {
        // Skipped 不能被归一化成 Succeeded，否则「被拦下没重启」会在审计里显示为已重启。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "SYSTEM_RESTART";
        request.Events[0].Outcome = "skipped";
        request.Events[0].ReasonCode = "BLOCKED_CART";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("SYSTEM_RESTART", persisted.OperationType);
        Assert.Equal("Skipped", persisted.Outcome);
        Assert.Equal("BLOCKED_CART", persisted.ReasonCode);
    }

    [Fact]
    public async Task IngestAsync_keeps_system_hibernate_skipped_outcome_as_is()
    {
        // 凌晨休眠被拦下 / 被取消也记为 Skipped，不能被归一化成「已休眠」。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "SYSTEM_HIBERNATE";
        request.Events[0].Outcome = "skipped";
        request.Events[0].ReasonCode = "COUNTDOWN_CANCELLED";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("SYSTEM_HIBERNATE", persisted.OperationType);
        Assert.Equal("Skipped", persisted.Outcome);
        Assert.Equal("COUNTDOWN_CANCELLED", persisted.ReasonCode);
    }

    [Theory]
    [InlineData("PAYMENT_CANCEL")]
    [InlineData("API_SERVER_CHANGE")]
    [InlineData("POS_SETTING_OFFLINE_OVERRIDE")]
    public async Task IngestAsync_rejects_skipped_outcome_for_other_operation_types(string operationType)
    {
        // Skipped 只对 SYSTEM_RESTART / SYSTEM_HIBERNATE 开放，其他类型仍按三态校验。
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = operationType;
        request.Events[0].Outcome = "Skipped";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OUTCOME", Assert.Single(result.Results).ErrorCode);
    }

    [Fact]
    public async Task IngestAsync_normalizes_legacy_linkly_supervisor_outcome_to_succeeded()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "LINKLY_SETTLEMENT";
        request.Events[0].Outcome = "SupervisorResolved";
        request.Events[0].ReasonCode = "ConfirmedSucceeded";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal("ConfirmedSucceeded", persisted.ReasonCode);
    }

    [Fact]
    public async Task IngestAsync_rejects_linkly_supervisor_outcome_for_other_operation_types()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "PAYMENT_CANCEL";
        request.Events[0].Outcome = "SupervisorResolved";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OUTCOME", Assert.Single(result.Results).ErrorCode);
    }

    [Theory]
    [InlineData("ConfirmPaid")]
    [InlineData("ConfirmNotPaid")]
    [InlineData("ContinueWaiting")]
    public async Task IngestAsync_normalizes_legacy_card_payment_supervisor_outcome_to_succeeded(
        string legacyOutcome)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "CARD_PAYMENT_SUPERVISOR_RESOLUTION";
        request.Events[0].Outcome = legacyOutcome;
        request.Events[0].ReasonCode = legacyOutcome;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal(legacyOutcome, persisted.ReasonCode);
    }

    [Theory]
    [InlineData("ConfirmPaid")]
    [InlineData("ConfirmNotPaid")]
    [InlineData("ContinueWaiting")]
    public async Task IngestAsync_rejects_legacy_supervisor_outcome_for_other_operation_types(
        string legacyOutcome)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "PAYMENT_CANCEL";
        request.Events[0].Outcome = legacyOutcome;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OUTCOME", Assert.Single(result.Results).ErrorCode);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    // WPF Linkly / Square 退款主管结案：Outcome 直接是 CardRefundSupervisorDecision 三态，必须被接受并归一为 Succeeded。
    [Theory]
    [InlineData("ConfirmRefunded")]
    [InlineData("ConfirmNotRefunded")]
    [InlineData("ContinueWaiting")]
    public async Task IngestAsync_accepts_card_refund_supervisor_resolution_and_normalizes_decision_outcome(
        string decision)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "CARD_REFUND_SUPERVISOR_RESOLUTION";
        request.Events[0].Outcome = decision;
        request.Events[0].ReasonCode = decision;
        request.Events[0].PaymentMethod = "Linkly";
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["attemptGuid"] = "a1b2c3d4-e5f6-47a8-b9c0-d1e2f3a4b5c6",
            ["evidence"] = "Bank case confirms refund.",
            ["financialReference"] = "REFUND-REF-001",
            // 客户端还带了 retryReference，不在白名单内，照旧丢弃。
            ["retryReference"] = "TXN-RETRY-001"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("CARD_REFUND_SUPERVISOR_RESOLUTION", persisted.OperationType);
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal(decision, persisted.ReasonCode);
        using var properties = JsonDocument.Parse(persisted.PropertiesJson!);
        Assert.Equal("REFUND-REF-001", properties.RootElement.GetProperty("financialReference").GetString());
        Assert.False(properties.RootElement.TryGetProperty("retryReference", out _));
    }

    // Zeller 退款主管结案发 Succeeded，并带 Zeller 交易 reference / transactionUuid 供对账。
    [Fact]
    public async Task IngestAsync_accepts_zeller_card_refund_supervisor_resolution_with_processor_references()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = "card_refund_supervisor_resolution";
        request.Events[0].Outcome = "Succeeded";
        request.Events[0].ReasonCode = "ConfirmProcessed";
        request.Events[0].PaymentMethod = "Zeller";
        request.Events[0].Properties = new Dictionary<string, string?>
        {
            ["attemptGuid"] = "a1b2c3d4-e5f6-47a8-b9c0-d1e2f3a4b5c6",
            ["reference"] = "ZELLER-REF-001",
            ["transactionUuid"] = "c1d2e3f4-a5b6-47c8-d9e0-f1a2b3c4d5e6"
        };

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var persisted = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal("CARD_REFUND_SUPERVISOR_RESOLUTION", persisted.OperationType);
        Assert.Equal("Succeeded", persisted.Outcome);
        Assert.Equal("ConfirmProcessed", persisted.ReasonCode);
        using var properties = JsonDocument.Parse(persisted.PropertiesJson!);
        Assert.Equal("ZELLER-REF-001", properties.RootElement.GetProperty("reference").GetString());
        Assert.Equal(
            "c1d2e3f4-a5b6-47c8-d9e0-f1a2b3c4d5e6",
            properties.RootElement.GetProperty("transactionUuid").GetString());
    }

    // 付款版与退款版的三态各自只对本类型放行，不能互相串用，其他类型更不行。
    [Theory]
    [InlineData("CARD_PAYMENT_SUPERVISOR_RESOLUTION", "ConfirmRefunded")]
    [InlineData("CARD_PAYMENT_SUPERVISOR_RESOLUTION", "ConfirmNotRefunded")]
    [InlineData("CARD_REFUND_SUPERVISOR_RESOLUTION", "ConfirmPaid")]
    [InlineData("CARD_REFUND_SUPERVISOR_RESOLUTION", "ConfirmNotPaid")]
    [InlineData("PAYMENT_CANCEL", "ConfirmRefunded")]
    public async Task IngestAsync_rejects_supervisor_decision_outcome_for_mismatched_operation_type(
        string operationType,
        string outcome)
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].OperationType = operationType;
        request.Events[0].Outcome = outcome;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OUTCOME", Assert.Single(result.Results).ErrorCode);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_two_independent_contexts_concurrently_persist_event_once()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        using var peer = fixture.CreatePeerContext();
        var firstService = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var secondService = new SqlSugarOperationAuditIngestService(peer.DbContext);
        var request = CreateRequest();

        var results = await Task.WhenAll(
            firstService.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None),
            secondService.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None));

        Assert.Equal(1, results.Sum(result => result.AcceptedCount));
        Assert.Equal(1, results.Sum(result => result.DuplicateCount));
        Assert.Equal(1, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
        Assert.Equal(1, await fixture.PosmDb.Queryable<PosOperationAuditItem>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_rejects_invalid_event_but_persists_valid_sibling()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events.Add(new OperationAuditEventDto
        {
            EventId = Guid.NewGuid(),
            OccurredAtUtc = DateTimeOffset.UtcNow,
            OperationType = "PAYMENT_CANCEL",
            Outcome = "Unknown",
            StoreCode = "STORE-1",
            DeviceCode = "POS-1"
        });

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_OUTCOME", result.Results.Single(x => x.Status == "rejected").ErrorCode);
        Assert.Equal(1, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_treats_null_items_as_empty_collection()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].Items = null!;

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.AcceptedCount);
        var parent = Assert.Single(await fixture.PosmDb.Queryable<PosOperationAudit>().ToListAsync());
        Assert.Equal(0, parent.ProductCount);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAuditItem>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_rejects_event_containing_null_item_without_throwing()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].Items.Add(null!);

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_ITEM", Assert.Single(result.Results).ErrorCode);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    [Fact]
    public async Task IngestAsync_rejects_non_AUD_currency()
    {
        await using var fixture = OperationAuditFixture.Create();
        await new SqlSugarOperationAuditSchemaInitializer(fixture.DbContext).InitializeAsync();
        var service = new SqlSugarOperationAuditIngestService(fixture.DbContext);
        var request = CreateRequest();
        request.Events[0].CurrencyCode = "USD";

        var result = await service.IngestAsync(request, "STORE-1", "POS-1", CancellationToken.None);

        Assert.Equal(1, result.RejectedCount);
        Assert.Equal("INVALID_CURRENCY", Assert.Single(result.Results).ErrorCode);
        Assert.Equal(0, await fixture.PosmDb.Queryable<PosOperationAudit>().CountAsync());
    }

    private static OperationAuditBatchRequestDto CreateRequest()
    {
        return new OperationAuditBatchRequestDto
        {
            Events =
            [
                new OperationAuditEventDto
                {
                    EventId = Guid.NewGuid(),
                    SchemaVersion = 1,
                    OccurredAtUtc = new DateTimeOffset(2026, 7, 10, 0, 0, 0, TimeSpan.Zero),
                    OperationType = "CART_ITEM_PRICE_CHANGE",
                    Outcome = "Succeeded",
                    CashierId = "C-1",
                    UserGuid = "U-1",
                    CashierName = "Alice",
                    StoreCode = "STORE-1",
                    DeviceCode = "POS-1",
                    AppVersion = "1.2.3",
                    InstanceId = "instance-1",
                    OrderGuid = "ORDER-1",
                    CurrencyCode = "AUD",
                    BeforeActual = 10m,
                    AfterActual = 19.95m,
                    AmountDelta = 9.95m,
                    Items =
                    [
                        new OperationAuditItemDto
                        {
                            ProductCode = "SKU-1",
                            LookupCode = "9300000000001",
                            DisplayName = "Test product",
                            BeforeQuantity = 1m,
                            AfterQuantity = 1m,
                            BeforeUnitPrice = 10m,
                            AfterUnitPrice = 19.95m,
                            BeforeActualAmount = 10m,
                            AfterActualAmount = 19.95m,
                            ActualAmountDelta = 9.95m
                        }
                    ]
                }
            ]
        };
    }

    private sealed class StubTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => utcNow;
    }

    private sealed class OperationAuditFixture : IAsyncDisposable
    {
        private readonly string mainDatabasePath = Path.Combine(
            Path.GetTempPath(),
            $"hbpos-audit-main-{Guid.NewGuid():N}.db");
        private readonly string posmDatabasePath = Path.Combine(
            Path.GetTempPath(),
            $"hbpos-audit-posm-{Guid.NewGuid():N}.db");

        private OperationAuditFixture()
        {
            MainDb = CreateClient(mainDatabasePath);
            PosmDb = CreateClient(posmDatabasePath);
            DbContext = CreateDbContext(MainDb, PosmDb);
        }

        public ISqlSugarClient MainDb { get; }

        public ISqlSugarClient PosmDb { get; }

        public HbposSqlSugarContext DbContext { get; }

        public static OperationAuditFixture Create() => new();

        public PeerOperationAuditContext CreatePeerContext()
        {
            var mainDb = CreateClient(mainDatabasePath);
            var posmDb = CreateClient(posmDatabasePath);
            return new PeerOperationAuditContext(mainDb, posmDb, CreateDbContext(mainDb, posmDb));
        }

        public async Task<bool> TableExistsAsync(string tableName)
        {
            var count = await PosmDb.Ado.GetIntAsync(
                "SELECT COUNT(1) FROM sqlite_master WHERE type = 'table' AND name = @tableName",
                new SugarParameter("@tableName", tableName));
            return count > 0;
        }

        public async Task<bool> ColumnExistsAsync(string tableName, string columnName)
        {
            var result = await PosmDb.Ado.GetDataTableAsync($"PRAGMA table_info([{tableName}])");
            return result.Rows.Cast<System.Data.DataRow>()
                .Any(row => string.Equals(row["name"]?.ToString(), columnName, StringComparison.OrdinalIgnoreCase));
        }

        public async Task<bool> IndexExistsAsync(string indexName)
        {
            var count = await PosmDb.Ado.GetIntAsync(
                "SELECT COUNT(1) FROM sqlite_master WHERE type = 'index' AND name = @indexName",
                new SugarParameter("@indexName", indexName));
            return count > 0;
        }

        public ValueTask DisposeAsync()
        {
            MainDb.Dispose();
            PosmDb.Dispose();
            DeleteIfExists(mainDatabasePath);
            DeleteIfExists(posmDatabasePath);
            return ValueTask.CompletedTask;
        }

        private static ISqlSugarClient CreateClient(string databasePath)
        {
            return new SqlSugarClient(new ConnectionConfig
            {
                ConnectionString = $"Data Source={databasePath}",
                DbType = DbType.Sqlite,
                InitKeyType = InitKeyType.Attribute,
                IsAutoCloseConnection = true
            });
        }

        private static HbposSqlSugarContext CreateDbContext(ISqlSugarClient mainDb, ISqlSugarClient posmDb)
        {
            var context = (HbposSqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(HbposSqlSugarContext));
            SetAutoProperty(context, nameof(HbposSqlSugarContext.MainDb), mainDb);
            SetAutoProperty(context, nameof(HbposSqlSugarContext.PosmDb), posmDb);
            return context;
        }

        private static void SetAutoProperty(HbposSqlSugarContext context, string propertyName, ISqlSugarClient value)
        {
            var backingField = typeof(HbposSqlSugarContext).GetField(
                $"<{propertyName}>k__BackingField",
                BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.NotNull(backingField);
            backingField!.SetValue(context, value);
        }

        private static void DeleteIfExists(string path)
        {
            if (!File.Exists(path))
            {
                return;
            }

            try
            {
                File.Delete(path);
            }
            catch (IOException)
            {
                // SQLite 可能短暂占用测试库文件，不影响断言结果。
            }
        }

        public sealed class PeerOperationAuditContext(
            ISqlSugarClient mainDb,
            ISqlSugarClient posmDb,
            HbposSqlSugarContext dbContext) : IDisposable
        {
            public HbposSqlSugarContext DbContext { get; } = dbContext;

            public void Dispose()
            {
                mainDb.Dispose();
                posmDb.Dispose();
            }
        }
    }
}
