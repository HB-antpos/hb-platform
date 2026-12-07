using System.Net;
using Hbpos.Api.Services;
using Hbpos.Contracts.Square;
using Microsoft.Extensions.Logging.Abstractions;

namespace Hbpos.Api.Tests;

// 收银机直连 Square（默认关闭，按门店开关）的服务端部分：凭据下发、结账归属登记、退款认领、非服务端退款告警。
public sealed class SquareDirectServiceTests
{
    private const string Store = "1031";
    private const string Device = "POS_1031_0851";
    private const string SecretToken = "EAAAl-super-secret-token-value";

    // ===== 凭据下发 =====

    [Fact]
    public async Task IssueCredential_is_denied_by_default_when_store_switch_is_off()
    {
        var harness = new Harness();

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_DISABLED", exception.Code);
        Assert.Equal(HttpStatusCode.Forbidden, exception.StatusCode);
        Assert.Equal(0, harness.Tokens.Calls);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "CredentialDenied" && a.DeviceCode == Device);
    }

    [Fact]
    public async Task IssueCredential_returns_store_token_and_audits_without_storing_the_token()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);

        var credential = await harness.Service.IssueCredentialAsync("production", Store, Device, CancellationToken.None);

        Assert.Equal("Production", credential.Environment);
        Assert.Equal(SecretToken, credential.AccessToken);
        Assert.Equal(harness.Tokens.UpdatedAt.ToUnixTimeMilliseconds(), credential.CredentialVersion);
        Assert.Equal(harness.Now + TimeSpan.FromHours(12), credential.ValidUntil);
        var audit = Assert.Single(harness.Repository.Audits, a => a.EventType == "CredentialIssued");
        Assert.Equal(Store, audit.StoreCode);
        // 审计只记指纹和版本，绝不能出现令牌本身。
        Assert.DoesNotContain(SecretToken, audit.Detail ?? string.Empty, StringComparison.Ordinal);
        Assert.Contains("fingerprint=", audit.Detail, StringComparison.Ordinal);
    }

    [Fact]
    public async Task IssueCredential_only_serves_enabled_stores()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add("1042");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_DISABLED", exception.Code);
    }

    [Fact]
    public async Task IssueCredential_rate_limits_a_device_after_ten_requests_in_an_hour()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        for (var i = 0; i < 10; i++)
        {
            await harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None);
        }

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_RATE_LIMITED", exception.Code);
        Assert.Equal(HttpStatusCode.TooManyRequests, exception.StatusCode);
        // 另一台设备不受影响。
        var other = await harness.Service.IssueCredentialAsync("Production", Store, "POS_1031_0900", CancellationToken.None);
        Assert.Equal(SecretToken, other.AccessToken);
    }

    [Fact]
    public async Task IssueCredential_rejects_unknown_environment()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Staging", Store, Device, CancellationToken.None));

        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Fact]
    public async Task IssueCredential_reports_missing_token_as_not_found()
    {
        var harness = new Harness { NoToken = true };
        harness.Repository.EnabledStores.Add(Store);

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_TOKEN_NOT_CONFIGURED", exception.Code);
        Assert.Equal(HttpStatusCode.NotFound, exception.StatusCode);
    }

    // ===== 结账归属登记 =====

    [Fact]
    public async Task RegisterOrigin_binds_checkout_after_square_confirms_it_belongs_to_the_device()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-20261020100000123", $"HBPOS {Store} {Device}");

        var response = await harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None);

        Assert.Equal(Device, response.DeviceCode);
        var session = Assert.Single(harness.Sessions.Sessions.Values);
        Assert.Equal(Store, session.OriginStoreCode);
        Assert.Equal(Device, session.OriginDeviceCode);
        Assert.Equal("PENDING", session.Status);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "OriginRegistered" && a.CheckoutId == "chk-1");
        // 核实用的是服务端自己的令牌，不是收银机上报的任何东西。
        Assert.Equal(SecretToken, harness.Rest.LastAccessToken);
    }

    [Fact]
    public async Task RegisterOrigin_is_idempotent_for_the_same_device()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", $"HBPOS {Store} {Device}");

        await harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None);
        var second = await harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None);

        Assert.Equal("chk-1", second.CheckoutId);
        Assert.Single(harness.Sessions.Sessions);
    }

    [Fact]
    public async Task RegisterOrigin_rejects_a_checkout_whose_reference_belongs_to_another_device()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", "POS_1042_0001-20261020100000123", "HBPOS 1042 POS_1042_0001");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_ORIGIN_MISMATCH", exception.Code);
        Assert.Equal(HttpStatusCode.Forbidden, exception.StatusCode);
        Assert.Empty(harness.Sessions.Sessions);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "OriginRejected");
    }

    [Fact]
    public async Task RegisterOrigin_rejects_a_checkout_without_reference_id()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", referenceId: null, note: null);

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_ORIGIN_MISMATCH", exception.Code);
    }

    [Fact]
    public async Task RegisterOrigin_rejects_when_note_names_a_different_store()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", "HBPOS 1042 SOMEONE_ELSE");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_ORIGIN_MISMATCH", exception.Code);
    }

    [Fact]
    public async Task RegisterOrigin_cannot_steal_a_checkout_already_bound_to_another_device()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", $"HBPOS {Store} {Device}");
        harness.Sessions.Sessions["Production::chk-1"] = new SquareCheckoutSessionRecord
        {
            Environment = "Production",
            CheckoutId = "chk-1",
            Status = "PENDING",
            RawCheckoutJson = "{}",
            OriginStoreCode = "1042",
            OriginDeviceCode = "POS_1042_0001"
        };

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_CHECKOUT_SCOPE_CONFLICT", exception.Code);
        Assert.Equal("POS_1042_0001", harness.Sessions.Sessions["Production::chk-1"].OriginDeviceCode);
    }

    [Fact]
    public async Task RegisterOrigin_requires_the_store_switch()
    {
        var harness = new Harness();
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", $"HBPOS {Store} {Device}");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_DISABLED", exception.Code);
        Assert.Equal(0, harness.Rest.GetCheckoutCalls);
    }

    [Fact]
    public async Task RegisterOrigin_reports_unknown_checkout_as_not_found()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "missing", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_CHECKOUT_NOT_FOUND", exception.Code);
        Assert.Equal(HttpStatusCode.NotFound, exception.StatusCode);
    }

    [Fact]
    public async Task RegisterOrigin_is_still_accepted_within_24_hours_after_the_switch_was_turned_off()
    {
        // 付款中途总部关了开关：这笔结账不登记，以后就没法在系统里退款。
        var harness = new Harness();
        harness.Repository.DisabledStores[Store] = harness.Now.UtcDateTime.AddHours(-23);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", $"HBPOS {Store} {Device}");

        var response = await harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None);

        Assert.Equal("chk-1", response.CheckoutId);
        var audit = Assert.Single(harness.Repository.Audits, a => a.EventType == "OriginRegistered");
        Assert.Contains("store switch is off", audit.Detail, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(24)]
    [InlineData(25)]
    public async Task RegisterOrigin_is_rejected_once_the_switch_has_been_off_for_24_hours(int hours)
    {
        var harness = new Harness();
        harness.Repository.DisabledStores[Store] = harness.Now.UtcDateTime.AddHours(-hours);
        harness.Rest.Checkouts["chk-1"] = Checkout("chk-1", $"{Device}-1", $"HBPOS {Store} {Device}");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.RegisterOriginAsync("Production", "chk-1", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_DISABLED", exception.Code);
        Assert.Equal(0, harness.Rest.GetCheckoutCalls);
        Assert.Empty(harness.Sessions.Sessions);
    }

    [Fact]
    public async Task IssueCredential_has_no_grace_period_after_the_switch_was_turned_off()
    {
        // 宽限只给「登记已发生的结账」，令牌一关就不再下发。
        var harness = new Harness();
        harness.Repository.DisabledStores[Store] = harness.Now.UtcDateTime.AddMinutes(-1);

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.IssueCredentialAsync("Production", Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_DISABLED", exception.Code);
        Assert.Equal(0, harness.Tokens.Calls);
    }

    // ===== 退款认领 =====

    [Fact]
    public async Task ClaimRefund_verifies_with_square_then_records_the_refund_so_the_notification_does_not_alert()
    {
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");

        var response = await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);
        await harness.Service.CheckRefundNotificationAsync("Production", "ref-1", "pay-1", CancellationToken.None);

        Assert.Equal(new SquareDirectRefundClaimResponse("ref-1", "Production", "pay-1"), response);
        // 核实用的是服务端自己的令牌。
        Assert.Equal(SecretToken, harness.Rest.LastAccessToken);
        var audit = Assert.Single(harness.Repository.Audits);
        Assert.Equal("RefundClaimed", audit.EventType);
        Assert.Equal(Store, audit.StoreCode);
        Assert.Equal(Device, audit.DeviceCode);
        Assert.Equal("chk-1", audit.CheckoutId);
        Assert.Equal("ref-1", audit.RefundId);
        Assert.Contains("paymentId=pay-1", audit.Detail, StringComparison.Ordinal);
        Assert.Contains("amount=1347 AUD", audit.Detail, StringComparison.Ordinal);
        Assert.Contains("status=COMPLETED", audit.Detail, StringComparison.Ordinal);
        Assert.Contains("refundedAt=2026-10-20T02:30:00", audit.Detail, StringComparison.Ordinal);
        Assert.Contains("cashier=C01", audit.Detail, StringComparison.Ordinal);
        Assert.Contains("authorizedBy=M01", audit.Detail, StringComparison.Ordinal);
        Assert.Empty(harness.Logger.Errors);
    }

    [Fact]
    public async Task ClaimRefund_ignores_the_store_switch()
    {
        // 钱已经退了：门店开关关了多久都要能认领。
        var harness = DirectStoreWithPayment();
        harness.Repository.EnabledStores.Clear();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");

        await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);

        Assert.True(await harness.Repository.IsServerRefundAsync("Production", "ref-1", CancellationToken.None));
    }

    [Fact]
    public async Task ClaimRefund_twice_succeeds_without_a_second_audit_or_square_lookup()
    {
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");

        await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);
        var second = await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);

        Assert.Equal("ref-1", second.RefundId);
        Assert.Single(harness.Repository.Audits, a => a.EventType == "RefundClaimed");
        Assert.Equal(1, harness.Rest.GetRefundCalls);
    }

    [Fact]
    public async Task ClaimRefund_of_a_refund_created_by_the_server_succeeds_without_a_claim_audit()
    {
        // 平板先走 POS API、响应丢了又来认领：退款号服务端已经记过，直接成功。
        var harness = DirectStoreWithPayment();
        await harness.Service.RecordServerRefundAsync("Production", "ref-1", "pay-1", CancellationToken.None);

        await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);

        Assert.Empty(harness.Repository.Audits);
        Assert.Equal(0, harness.Rest.GetRefundCalls);
    }

    [Fact]
    public async Task ClaimRefund_retry_after_recording_failed_keeps_exactly_one_audit()
    {
        // 审计写完、退款号没记上就断了：重试要把退款号补上，审计不重复。
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");
        harness.Repository.RecordRefundException = new InvalidOperationException("database is down");
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None));
        harness.Repository.RecordRefundException = null;

        await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);

        Assert.Single(harness.Repository.Audits, a => a.EventType == "RefundClaimed");
        Assert.True(await harness.Repository.IsServerRefundAsync("Production", "ref-1", CancellationToken.None));
    }

    [Fact]
    public async Task ClaimRefund_after_the_alert_keeps_the_alert_and_notes_that_it_was_claimed()
    {
        // 断线恢复后 Square 的通知可能比认领先到：先误报一次，认领时注明，告警本身不删。
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");
        await harness.Service.CheckRefundNotificationAsync("Production", "ref-1", "pay-1", CancellationToken.None);

        await harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None);

        Assert.Single(harness.Repository.Audits, a => a.EventType == "RefundNotFromServer");
        var claimed = Assert.Single(harness.Repository.Audits, a => a.EventType == "RefundClaimed");
        Assert.Contains("alertedBefore=true", claimed.Detail, StringComparison.Ordinal);
        Assert.Contains(harness.Logger.Warnings, message => message.Contains("ref-1", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("pay-other", 1347, "AUD")]
    [InlineData("pay-1", 1300, "AUD")]
    [InlineData("pay-1", 1347, "USD")]
    public async Task ClaimRefund_rejects_when_square_reports_a_different_payment_amount_or_currency(
        string squarePaymentId,
        long squareAmount,
        string squareCurrency)
    {
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1") with
        {
            PaymentId = squarePaymentId,
            AmountMoney = new SquareMoneyDto(squareAmount, squareCurrency)
        };

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_REFUND_MISMATCH", exception.Code);
        Assert.Equal(HttpStatusCode.Forbidden, exception.StatusCode);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "RefundClaimRejected" && a.RefundId == "ref-1");
        // 没认领成功的退款照常告警。
        await harness.Service.CheckRefundNotificationAsync("Production", "ref-1", "pay-1", CancellationToken.None);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "RefundNotFromServer");
    }

    [Theory]
    [InlineData(Store, "POS_1031_0900")]
    [InlineData("1042", Device)]
    public async Task ClaimRefund_rejects_a_payment_taken_by_another_device_or_store(string store, string device)
    {
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), store, device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_REFUND_SCOPE_MISMATCH", exception.Code);
        Assert.Equal(HttpStatusCode.Forbidden, exception.StatusCode);
        Assert.Contains(harness.Repository.Audits, a => a.EventType == "RefundClaimRejected" && a.DeviceCode == device);
        Assert.Equal(0, harness.Rest.GetRefundCalls);
        Assert.False(await harness.Repository.IsServerRefundAsync("Production", "ref-1", CancellationToken.None));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ClaimRefund_asks_for_registration_first_when_the_payment_has_no_known_origin(bool sessionWithoutOrigin)
    {
        // 原付款也是直连收的、归属还没登记上：回 409，平板先登记再重试，不当成永久失败。
        var harness = new Harness();
        if (sessionWithoutOrigin)
        {
            harness.Sessions.Sessions["Production::chk-1"] = new SquareCheckoutSessionRecord
            {
                Environment = "Production",
                CheckoutId = "chk-1",
                Status = "COMPLETED",
                RawCheckoutJson = "{}",
                PaymentId = "pay-1"
            };
        }

        harness.Rest.Refunds["ref-1"] = Refund("ref-1");

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_REFUND_PAYMENT_NOT_REGISTERED", exception.Code);
        Assert.Equal(HttpStatusCode.Conflict, exception.StatusCode);
        Assert.Empty(harness.Repository.Audits);
    }

    [Fact]
    public async Task ClaimRefund_reports_a_refund_unknown_to_square_as_not_found()
    {
        var harness = DirectStoreWithPayment();

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync("ref-missing", ClaimRequest(), Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_DIRECT_REFUND_NOT_FOUND", exception.Code);
        Assert.Equal(HttpStatusCode.NotFound, exception.StatusCode);
        Assert.False(await harness.Repository.IsServerRefundAsync("Production", "ref-missing", CancellationToken.None));
    }

    [Fact]
    public async Task ClaimRefund_reports_missing_token_as_not_found()
    {
        var harness = DirectStoreWithPayment();
        harness.NoToken = true;

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync("ref-1", ClaimRequest(), Store, Device, CancellationToken.None));

        Assert.Equal("SQUARE_TOKEN_NOT_CONFIGURED", exception.Code);
        Assert.Equal(HttpStatusCode.NotFound, exception.StatusCode);
    }

    [Theory]
    [InlineData("Staging", "ref-1", "pay-1", 1347, "AUD")]
    [InlineData("Production", " ", "pay-1", 1347, "AUD")]
    [InlineData("Production", "ref-1", " ", 1347, "AUD")]
    [InlineData("Production", "ref-1", "pay-1", 0, "AUD")]
    [InlineData("Production", "ref-1", "pay-1", 1347, " ")]
    public async Task ClaimRefund_rejects_incomplete_requests_before_any_lookup(
        string environment,
        string refundId,
        string paymentId,
        long amount,
        string currency)
    {
        var harness = DirectStoreWithPayment();

        var exception = await Assert.ThrowsAsync<SquareTerminalBackendException>(() =>
            harness.Service.ClaimRefundAsync(
                refundId,
                new SquareDirectRefundClaimRequest(environment, paymentId, new SquareMoneyDto(amount, currency)),
                Store,
                Device,
                CancellationToken.None));

        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
        Assert.Equal(0, harness.Tokens.Calls);
        Assert.Empty(harness.Repository.Audits);
    }

    [Fact]
    public async Task ClaimRefund_audit_detail_fits_the_column_and_strips_control_characters()
    {
        // 收银员、授权人是平板自报的文本：去掉换行等控制字符并截断，别让超长文本把认领卡在写库上。
        var harness = DirectStoreWithPayment();
        harness.Rest.Refunds["ref-1"] = Refund("ref-1");
        var request = ClaimRequest() with { CashierId = "C01\r\nstatus=FAKE" + new string('x', 600), AuthorizedBy = new string('y', 600) };

        await harness.Service.ClaimRefundAsync("ref-1", request, Store, Device, CancellationToken.None);

        var detail = Assert.Single(harness.Repository.Audits).Detail!;
        Assert.True(detail.Length <= 512, $"detail length {detail.Length}");
        Assert.DoesNotContain(detail, char.IsControl);
        Assert.Contains("authorizedBy=yyy", detail, StringComparison.Ordinal);
    }

    // ===== 退款对账告警 =====

    [Fact]
    public async Task Refund_created_by_the_server_does_not_alert()
    {
        var harness = DirectStoreWithPayment();
        await harness.Service.RecordServerRefundAsync("Production", "ref-1", "pay-1", CancellationToken.None);

        await harness.Service.CheckRefundNotificationAsync("Production", "ref-1", "pay-1", CancellationToken.None);

        Assert.DoesNotContain(harness.Repository.Audits, a => a.EventType == "RefundNotFromServer");
        Assert.Empty(harness.Logger.Errors);
    }

    [Fact]
    public async Task Refund_not_created_by_the_server_on_a_direct_store_payment_alerts_once()
    {
        var harness = DirectStoreWithPayment();

        await harness.Service.CheckRefundNotificationAsync("Production", "ref-x", "pay-1", CancellationToken.None);
        // refund.created 之后还有 refund.updated：同一笔退款只告警一次。
        await harness.Service.CheckRefundNotificationAsync("Production", "ref-x", "pay-1", CancellationToken.None);

        var alert = Assert.Single(harness.Repository.Audits, a => a.EventType == "RefundNotFromServer");
        Assert.Equal(Store, alert.StoreCode);
        Assert.Equal(Device, alert.DeviceCode);
        Assert.Equal("ref-x", alert.RefundId);
        Assert.Single(harness.Logger.Errors);
    }

    [Fact]
    public async Task Refund_on_a_store_without_the_direct_switch_is_ignored()
    {
        var harness = DirectStoreWithPayment();
        harness.Repository.EnabledStores.Clear();

        await harness.Service.CheckRefundNotificationAsync("Production", "ref-x", "pay-1", CancellationToken.None);

        Assert.Empty(harness.Repository.Audits);
    }

    [Fact]
    public async Task Refund_on_an_unknown_payment_is_ignored()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);

        await harness.Service.CheckRefundNotificationAsync("Production", "ref-x", "pay-unknown", CancellationToken.None);

        Assert.Empty(harness.Repository.Audits);
    }

    // ===== 工具 =====

    private static Harness DirectStoreWithPayment()
    {
        var harness = new Harness();
        harness.Repository.EnabledStores.Add(Store);
        harness.Sessions.Sessions["Production::chk-1"] = new SquareCheckoutSessionRecord
        {
            Environment = "Production",
            CheckoutId = "chk-1",
            Status = "COMPLETED",
            RawCheckoutJson = "{}",
            PaymentId = "pay-1",
            OriginStoreCode = Store,
            OriginDeviceCode = Device
        };
        return harness;
    }

    private static SquareDirectRefundClaimRequest ClaimRequest() =>
        new("production", "pay-1", new SquareMoneyDto(1347, "AUD"), CashierId: "C01", AuthorizedBy: "M01");

    private static SquareRefundResponse Refund(string id) =>
        new(id, "Production", "COMPLETED", "pay-1", new SquareMoneyDto(1347, "AUD"),
            CreatedAt: new DateTimeOffset(2026, 10, 20, 2, 30, 0, TimeSpan.Zero));

    private static SquareTerminalCheckoutRecord Checkout(string id, string? referenceId, string? note) =>
        new(id, "Production", Status: "PENDING", DeviceId: "DEV-1", LocationId: "LOC-1",
            AmountMoney: new SquareMoneyDto(1347, "AUD"), ReferenceId: referenceId, Note: note);

    private sealed class Harness
    {
        public Harness()
        {
            Repository = new InMemoryDirectRepository();
            Tokens = new FakeTokenService(this);
            Rest = new FakeRestClient();
            Sessions = new InMemorySessions();
            Logger = new CapturingLogger();
            Service = new SquareDirectService(
                Repository,
                Tokens,
                Rest,
                Sessions,
                Logger,
                new FixedTimeProvider(Now),
                refundRaceGrace: TimeSpan.Zero);
        }

        public DateTimeOffset Now { get; } = new(2026, 10, 20, 3, 0, 0, TimeSpan.Zero);

        public bool NoToken { get; set; }

        public InMemoryDirectRepository Repository { get; }

        public FakeTokenService Tokens { get; }

        public FakeRestClient Rest { get; }

        public InMemorySessions Sessions { get; }

        public CapturingLogger Logger { get; }

        public SquareDirectService Service { get; }
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private sealed class FakeTokenService(Harness harness) : ISquareTokenService
    {
        public int Calls { get; private set; }

        public DateTimeOffset UpdatedAt { get; } = new(2026, 10, 1, 0, 0, 0, TimeSpan.Zero);

        public Task<SquareTokenResponse?> GetActiveTokenAsync(string environment, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult<SquareTokenResponse?>(
                harness.NoToken ? null : new SquareTokenResponse(environment, SecretToken, UpdatedAt));
        }
    }

    /// <summary>只实现查结账和查退款，其余方法被调用就说明直连登记 / 认领误用了别的 Square 接口（尤其是会动钱的）。</summary>
    private sealed class FakeRestClient : ISquareTerminalRestClient
    {
        public Dictionary<string, SquareTerminalCheckoutRecord> Checkouts { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, SquareRefundResponse> Refunds { get; } = new(StringComparer.Ordinal);

        public int GetCheckoutCalls { get; private set; }

        public int GetRefundCalls { get; private set; }

        public string? LastAccessToken { get; private set; }

        public Task<SquareTerminalCheckoutRecord?> GetCheckoutAsync(
            string environment,
            string accessToken,
            string checkoutId,
            CancellationToken cancellationToken)
        {
            GetCheckoutCalls++;
            LastAccessToken = accessToken;
            return Task.FromResult(Checkouts.GetValueOrDefault(checkoutId));
        }

        public Task<IReadOnlyList<SquareLocationDto>> GetLocationsAsync(string environment, string accessToken, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<IReadOnlyList<SquareDeviceDto>> GetDevicesAsync(string environment, string accessToken, string locationId, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<IReadOnlyList<SquareDeviceCodeDto>> GetDeviceCodesAsync(string environment, string accessToken, string locationId, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareDeviceCodeDto> CreateDeviceCodeAsync(string environment, string accessToken, SquareCreateDeviceCodeRequest request, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareDeviceCodeDto?> GetDeviceCodeAsync(string environment, string accessToken, string deviceCodeId, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareTerminalCheckoutRecord> CreateCheckoutAsync(string environment, string accessToken, SquareCreateCheckoutRequest request, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareTerminalCheckoutRecord> CancelCheckoutAsync(string environment, string accessToken, string checkoutId, SquareCheckoutActionRequest request, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareTerminalCheckoutRecord> DismissCheckoutAsync(string environment, string accessToken, string checkoutId, SquareCheckoutActionRequest request, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquarePaymentStatusDto?> GetPaymentAsync(string environment, string accessToken, string paymentId, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<string?> GetPaymentCheckoutIdAsync(string environment, string accessToken, string paymentId, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareRefundResponse> CreateRefundAsync(string environment, string accessToken, SquareRefundRequest request, CancellationToken cancellationToken) =>
            throw Unexpected();

        public Task<SquareRefundResponse?> GetRefundAsync(string environment, string accessToken, string refundId, CancellationToken cancellationToken)
        {
            GetRefundCalls++;
            LastAccessToken = accessToken;
            return Task.FromResult(Refunds.GetValueOrDefault(refundId));
        }

        private static NotSupportedException Unexpected() => new("direct registration and claims must only read from Square");
    }

    private sealed class InMemoryDirectRepository : ISquareDirectRepository
    {
        private readonly HashSet<string> _serverRefunds = [];

        public HashSet<string> EnabledStores { get; } = [];

        /// <summary>开过又关掉的门店和关闭时间（UTC）；两边都没有 = 从没开过。</summary>
        public Dictionary<string, DateTime> DisabledStores { get; } = [];

        public Exception? RecordRefundException { get; set; }

        public List<SquareDirectAuditRecord> Audits { get; } = [];

        public Task<bool> IsStoreEnabledAsync(string storeCode, CancellationToken cancellationToken) =>
            Task.FromResult(EnabledStores.Contains(storeCode));

        public Task<SquareDirectStoreSwitch?> GetStoreSwitchAsync(string storeCode, CancellationToken cancellationToken) =>
            Task.FromResult<SquareDirectStoreSwitch?>(
                EnabledStores.Contains(storeCode) ? new SquareDirectStoreSwitch { IsEnabled = true }
                : DisabledStores.TryGetValue(storeCode, out var disabledAt) ? new SquareDirectStoreSwitch { IsEnabled = false, UpdatedAt = disabledAt }
                : null);

        public Task AddAuditAsync(SquareDirectAuditRecord audit, CancellationToken cancellationToken)
        {
            Audits.Add(audit);
            return Task.CompletedTask;
        }

        public Task<int> CountAuditAsync(string eventType, string deviceCode, DateTime sinceUtc, CancellationToken cancellationToken) =>
            Task.FromResult(Audits.Count(a => a.EventType == eventType && a.DeviceCode == deviceCode && a.CreatedAt >= sinceUtc));

        public Task<bool> HasAuditAsync(string eventType, string refundId, CancellationToken cancellationToken) =>
            Task.FromResult(Audits.Any(a => a.EventType == eventType && a.RefundId == refundId));

        public Task RecordServerRefundAsync(string environment, string refundId, string? paymentId, CancellationToken cancellationToken)
        {
            if (RecordRefundException is not null)
            {
                throw RecordRefundException;
            }

            _serverRefunds.Add($"{environment}::{refundId}");
            return Task.CompletedTask;
        }

        public Task<bool> IsServerRefundAsync(string environment, string refundId, CancellationToken cancellationToken) =>
            Task.FromResult(_serverRefunds.Contains($"{environment}::{refundId}"));
    }

    private sealed class InMemorySessions : ISquareCheckoutSessionRepository
    {
        public Dictionary<string, SquareCheckoutSessionRecord> Sessions { get; } = new(StringComparer.Ordinal);

        public Task<bool> TryAddWebhookEventAsync(SquareWebhookEventRecord webhookEvent, CancellationToken cancellationToken) =>
            Task.FromResult(true);

        public Task UpsertCheckoutSessionAsync(SquareCheckoutSessionRecord session, CancellationToken cancellationToken)
        {
            var key = $"{session.Environment}::{session.CheckoutId}";
            if (Sessions.TryGetValue(key, out var existing))
            {
                // 模拟生产 MERGE：已有来源不被覆盖。
                session.OriginStoreCode = existing.OriginStoreCode ?? session.OriginStoreCode;
                session.OriginDeviceCode = existing.OriginDeviceCode ?? session.OriginDeviceCode;
            }

            Sessions[key] = session;
            return Task.CompletedTask;
        }

        public Task<bool> RefreshCheckoutSessionFromLookupAsync(
            SquareCheckoutSessionRecord session,
            string originStoreCode,
            string originDeviceCode,
            CancellationToken cancellationToken) => Task.FromResult(true);

        public Task<SquareCheckoutSessionRecord?> BindCheckoutOriginAsync(
            string environment,
            string checkoutId,
            string originStoreCode,
            string originDeviceCode,
            CancellationToken cancellationToken)
        {
            Sessions.TryGetValue($"{environment}::{checkoutId}", out var session);
            if (session is not null)
            {
                session.OriginStoreCode ??= originStoreCode;
                session.OriginDeviceCode ??= originDeviceCode;
            }

            return Task.FromResult(session);
        }

        public Task<SquareCheckoutSessionRecord?> GetCheckoutSessionAsync(
            string environment,
            string checkoutId,
            CancellationToken cancellationToken) =>
            Task.FromResult(Sessions.GetValueOrDefault($"{environment}::{checkoutId}"));

        public Task<SquareCheckoutSessionRecord?> GetCheckoutSessionByPaymentIdAsync(
            string environment,
            string paymentId,
            CancellationToken cancellationToken) =>
            Task.FromResult(Sessions.Values.FirstOrDefault(s => s.Environment == environment && s.PaymentId == paymentId));
    }

    private sealed class CapturingLogger : Microsoft.Extensions.Logging.ILogger<SquareDirectService>
    {
        public List<string> Errors { get; } = [];

        public List<string> Warnings { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => NullScope.Instance;

        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;

        public void Log<TState>(
            Microsoft.Extensions.Logging.LogLevel logLevel,
            Microsoft.Extensions.Logging.EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (logLevel >= Microsoft.Extensions.Logging.LogLevel.Error)
            {
                Errors.Add(formatter(state, exception));
            }
            else if (logLevel == Microsoft.Extensions.Logging.LogLevel.Warning)
            {
                Warnings.Add(formatter(state, exception));
            }
        }

        private sealed class NullScope : IDisposable
        {
            public static readonly NullScope Instance = new();

            public void Dispose()
            {
            }
        }
    }
}

public sealed class SquareDirectSchemaInitializerTests
{
    [Fact]
    public async Task InitializeAsync_creates_switch_audit_and_server_refund_tables_without_touching_token_table()
    {
        var executor = new CapturingExecutor();
        var initializer = new SqlSugarSquareDirectSchemaInitializer(executor);

        await initializer.InitializeAsync();

        var combined = string.Join(Environment.NewLine, executor.Statements);
        Assert.Equal(4, executor.Statements.Count);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[POSM_SquareDirectStore]', N'U') IS NULL", combined);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[POSM_SquareDirectAudit]', N'U') IS NULL", combined);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[POSM_SquareServerRefund]', N'U') IS NULL", combined);
        // 默认关闭：开关列默认 0，没有行也等于关闭。
        Assert.Contains("[IsEnabled] BIT NOT NULL CONSTRAINT [DF_POSM_SquareDirectStore_IsEnabled] DEFAULT (0)", combined);
        Assert.DoesNotContain("DROP TABLE", combined, StringComparison.OrdinalIgnoreCase);
        // 只新建三张表，不碰令牌表。
        Assert.DoesNotContain("[dbo].[POSM_SquareToken]", combined, StringComparison.Ordinal);
        // 建表在前、索引在后，各自成批。
        var tableIndex = executor.Statements.FindIndex(sql => sql.Contains("CREATE TABLE [dbo].[POSM_SquareDirectAudit]"));
        var indexIndex = executor.Statements.FindIndex(sql => sql.Contains("CREATE INDEX [IX_POSM_SquareDirectAudit_Type_Device_Time]"));
        Assert.True(tableIndex >= 0 && indexIndex > tableIndex);
    }

    [Fact]
    public async Task Startup_initializer_creates_token_tables_first_then_direct_tables()
    {
        var executor = new CapturingExecutor();
        var initializer = new SquareTokenAndDirectSchemaInitializer(
            new SqlSugarSquareTokenSchemaInitializer(executor),
            new SqlSugarSquareDirectSchemaInitializer(executor),
            NullLogger<SquareTokenAndDirectSchemaInitializer>.Instance);

        await initializer.InitializeAsync();

        Assert.Equal(8, executor.Statements.Count);
        Assert.Contains("POSM_SquareToken", executor.Statements[0]);
        Assert.Contains("POSM_SquareDirectStore", executor.Statements[4]);
    }

    [Fact]
    public async Task Startup_initializer_does_not_fail_startup_when_direct_ddl_fails()
    {
        var executor = new CapturingExecutor { FailWhenContains = "POSM_SquareDirectStore" };
        var initializer = new SquareTokenAndDirectSchemaInitializer(
            new SqlSugarSquareTokenSchemaInitializer(executor),
            new SqlSugarSquareDirectSchemaInitializer(executor),
            NullLogger<SquareTokenAndDirectSchemaInitializer>.Instance);

        // 令牌表照常建好；直连是默认关闭的新功能，它建表失败不能拖垮整个 POS API。
        await initializer.InitializeAsync();

        Assert.Equal(5, executor.Statements.Count);
    }

    [Fact]
    public async Task Startup_initializer_still_fails_startup_when_token_ddl_fails()
    {
        var executor = new CapturingExecutor { FailWhenContains = "POSM_SquareToken" };
        var initializer = new SquareTokenAndDirectSchemaInitializer(
            new SqlSugarSquareTokenSchemaInitializer(executor),
            new SqlSugarSquareDirectSchemaInitializer(executor),
            NullLogger<SquareTokenAndDirectSchemaInitializer>.Instance);

        await Assert.ThrowsAsync<InvalidOperationException>(() => initializer.InitializeAsync());
    }

    private sealed class CapturingExecutor : ISquareTokenSchemaSqlExecutor
    {
        public List<string> Statements { get; } = [];

        public string? FailWhenContains { get; init; }

        public Task ExecuteAsync(string sql, CancellationToken cancellationToken = default)
        {
            Statements.Add(sql);
            return FailWhenContains is not null && sql.Contains(FailWhenContains, StringComparison.Ordinal)
                ? Task.FromException(new InvalidOperationException("ddl failed"))
                : Task.CompletedTask;
        }
    }
}
