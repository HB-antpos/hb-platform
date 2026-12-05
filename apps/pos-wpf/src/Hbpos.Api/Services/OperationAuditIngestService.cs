using System.Data;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Data;

namespace Hbpos.Api.Services;

public interface IOperationAuditIngestService
{
    Task<OperationAuditBatchResultDto> IngestAsync(
        OperationAuditBatchRequestDto request,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken,
        string? deviceSystem = null);
}

public sealed class SqlSugarOperationAuditIngestService(
    HbposSqlSugarContext dbContext,
    TimeProvider? timeProvider = null,
    ILogger<SqlSugarOperationAuditIngestService>? logger = null) : IOperationAuditIngestService
{
    // POSM 表金额列为 decimal(10,2)、数量列为 decimal(10,3)，绝对值超过下面的上限插入时 SQL Server 报 8115 算术溢出。
    internal const decimal MaximumMoneyMagnitude = 99_999_999.99m;
    internal const decimal MaximumQuantityMagnitude = 9_999_999.999m;

    // 服务端写入的越界原值注记键；不在客户端属性白名单内，客户端无法伪造。
    internal const string OutOfRangeValuesPropertyKey = "outOfRangeValues";

    private static readonly HashSet<string> AllowedOutcomes = new(StringComparer.OrdinalIgnoreCase)
    {
        "Succeeded", "Denied", "Failed"
    };

    private static readonly HashSet<string> AllowedOperationTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "CASHIER_LOGIN", "CASHIER_LOGOUT",
        "CART_ITEM_ADD", "CART_ITEM_REMOVE", "CART_ITEM_QUANTITY_CHANGE",
        "CART_ITEM_PRICE_CHANGE", "CART_LINE_DISCOUNT_CHANGE", "CART_ORDER_DISCOUNT_CHANGE", "CART_CLEAR",
        "ORDER_HOLD", "ORDER_RECALL", "ORDER_CANCEL",
        "CASH_DRAWER_OPEN", "CASH_IN", "CASH_OUT", "CASH_MOVEMENT_VOID", "PAYMENT_TENDER_ADD", "PAYMENT_TENDER_REMOVE", "PAYMENT_CANCEL", "SALE_COMPLETE",
        // 刷卡付款 / 退款结果未知时由主管结案；退款版由 WPF Linkly / Square / Zeller 退款恢复发出。
        "CARD_PAYMENT_SUPERVISOR_RESOLUTION", "CARD_REFUND_SUPERVISOR_RESOLUTION",
        "RETURN_REFUND_COMPLETE", "SALE_VOID", "RECEIPT_REPRINT",
        "INSTALLMENT_REPAYMENT_COMPLETE", "INSTALLMENT_REPAYMENT_CANCEL",
        "DAILY_CLOSE_SAVE", "DAILY_CLOSE_REPRINT",
        "LINKLY_SETTLEMENT", "LINKLY_SETTLEMENT_REPRINT", "PERMISSION_OVERRIDE",
        "INSTALLMENT_PICKUP_CONFIRM", "INSTALLMENT_LINES_AMEND", "SPECIAL_PRODUCT_PRICE_CHANGE",
        // 收银端系统级操作：重置商品目录、重置测试销售数据、设备换绑、切换服务器地址、安装远程维护、收银机重启、
        // 离线时在本机临时修改总部下发的业务开关（POS_SETTING_OFFLINE_OVERRIDE，ReasonCode 为 OFFLINE / DETECTED）。
        "CATALOG_RESET", "TEST_SALES_DATA_RESET", "DEVICE_REREGISTER", "API_SERVER_CHANGE",
        "REMOTE_MAINTENANCE_INSTALL", "SYSTEM_RESTART", "POS_SETTING_OFFLINE_OVERRIDE",
        // 收银机凌晨自动休眠 / 早上唤醒（WPF）：Succeeded = 已休眠或已唤醒，Failed = 休眠命令失败，Skipped = 被拦 / 取消 / 不支持唤醒。
        "SYSTEM_HIBERNATE",
        // 收银端在设置页保存付款方式 / 付款终端 / 打印机等本机设置（POS_SETTING_CHANGE）：
        // ReasonCode 为分区 PAYMENT_METHODS / PAYMENT_TERMINAL / PRINTER；改动摘要放在 SafeMessage，绝不含密钥；
        // 属性只用已有白名单键 action / screen / mode / result，不新增键。
        "POS_SETTING_CHANGE"
    };

    // 仅个别操作类型才允许的额外 Outcome：收银机重启可能被购物车/付款/更新等条件拦下，记为 Skipped。
    // 不放进通用 AllowedOutcomes，避免其他操作类型误带 Skipped 也被放行。
    private static readonly Dictionary<string, string> OperationSpecificOutcomes =
        new(StringComparer.OrdinalIgnoreCase)
        {
            ["SYSTEM_RESTART"] = "Skipped",
            ["SYSTEM_HIBERNATE"] = "Skipped"
        };

    private static readonly HashSet<string> AllowedPropertyKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "source", "action", "status", "screen", "mode", "reason", "result",
        "paymentMethod", "cashDrawerMode", "itemCount", "requestingCashierId",
        "authorizingCashierId", "authorizingUserGuid", "permissionCode", "authorizationMode",
        "attemptGuid", "operationGuid", "sessionId", "evidence", "financialReference",
        // Zeller 主管结案没有 sessionId，靠 Zeller 交易 reference / transactionUuid 才能回到 Zeller 后台对账。
        "reference", "transactionUuid"
    };

    private static readonly Regex UrlQueryRegex = new(
        @"(?<url>(?:https?://|/)[^\s?]+)\?[^\s]*",
        RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex BearerRegex = new(
        @"\bBearer\s+[^\s,;]+",
        RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex SensitiveAssignmentRegex = new(
        @"\b(authorization|authorizationCode|token|password|pin|secret|api[-_]?key|credential|pan|cvv|cardNumber|voucher[-_]?code|employee[-_]?barcode)\s*[:=]\s*[^\s,;]+",
        RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex PanRegex = new(
        @"(?<!\d)(?:\d[ -]?){13,19}(?!\d)",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private readonly TimeProvider clock = timeProvider ?? TimeProvider.System;

    public async Task<OperationAuditBatchResultDto> IngestAsync(
        OperationAuditBatchRequestDto request,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken,
        string? deviceSystem = null)
    {
        ArgumentNullException.ThrowIfNull(request);
        var result = new OperationAuditBatchResultDto();
        foreach (var auditEvent in request.Events)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var validation = Validate(auditEvent);
            if (validation is not null)
            {
                result.RejectedCount++;
                result.Results.Add(new OperationAuditItemResultDto
                {
                    EventId = auditEvent.EventId,
                    Status = "rejected",
                    ErrorCode = validation.Value.Code,
                    ErrorMessage = validation.Value.Message
                });
                continue;
            }

            var status = await PersistAsync(
                auditEvent,
                storeCode,
                deviceCode,
                deviceSystem,
                cancellationToken);
            if (status == "accepted")
            {
                result.AcceptedCount++;
            }
            else
            {
                result.DuplicateCount++;
            }

            result.Results.Add(new OperationAuditItemResultDto
            {
                EventId = auditEvent.EventId,
                Status = status
            });
        }

        return result;
    }

    private async Task<string> PersistAsync(
        OperationAuditEventDto auditEvent,
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        CancellationToken cancellationToken)
    {
        var db = dbContext.PosmDb;
        await db.Ado.BeginTranAsync(IsolationLevel.Serializable);
        try
        {
            var exists = await db.Queryable<PosOperationAudit>()
                .AnyAsync(x => x.EventId == auditEvent.EventId, cancellationToken);
            if (exists)
            {
                await db.Ado.CommitTranAsync();
                return "duplicate";
            }

            var outOfRangeValues = new List<string>();
            var parent = MapParent(
                auditEvent,
                storeCode,
                deviceCode,
                deviceSystem,
                clock.GetUtcNow().UtcDateTime,
                outOfRangeValues);
            var items = (auditEvent.Items ?? [])
                .Select((item, index) => MapItem(auditEvent.EventId, index, item, outOfRangeValues))
                .ToList();
            // 主表与明细都映射完后再写属性：越界字段已置空，原值统一留在注记里，整条审计照常入库，
            // 否则 8115 会让整批 500、客户端按 30 分钟退避无限重传（2026-10-31 1014 店开价商品 1 亿即此情形）。
            parent.PropertiesJson = SerializeAllowedProperties(auditEvent.Properties, outOfRangeValues);
            if (outOfRangeValues.Count > 0)
            {
                logger?.LogWarning(
                    "Operation audit values out of column range store={StoreCode} device={DeviceCode} eventId={EventId} operationType={OperationType} values={OutOfRangeValues}",
                    parent.StoreCode,
                    parent.DeviceCode,
                    parent.EventId,
                    parent.OperationType,
                    string.Join(";", outOfRangeValues));
            }

            await db.Insertable(parent).ExecuteCommandAsync(cancellationToken);
            if (items.Count > 0)
            {
                await db.Insertable(items).ExecuteCommandAsync(cancellationToken);
            }

            await db.Ado.CommitTranAsync();
            return "accepted";
        }
        catch
        {
            await db.Ado.RollbackTranAsync();

            // 并发重复写可能由主键竞争触发；只在数据库已经存在时降级为 duplicate，其余错误继续上抛以便客户端重试。
            if (await db.Queryable<PosOperationAudit>()
                    .AnyAsync(x => x.EventId == auditEvent.EventId, cancellationToken))
            {
                return "duplicate";
            }

            throw;
        }
    }

    private static (string Code, string Message)? Validate(OperationAuditEventDto auditEvent)
    {
        if (auditEvent.EventId == Guid.Empty)
        {
            return ("EVENT_ID_REQUIRED", "eventId is required");
        }

        if (auditEvent.SchemaVersion != 1)
        {
            return ("UNSUPPORTED_SCHEMA_VERSION", "schemaVersion must be 1");
        }

        if (auditEvent.OccurredAtUtc == default)
        {
            return ("OCCURRED_AT_REQUIRED", "occurredAtUtc is required");
        }

        if (string.IsNullOrWhiteSpace(auditEvent.OperationType) ||
            !AllowedOperationTypes.Contains(auditEvent.OperationType.Trim()))
        {
            return ("INVALID_OPERATION_TYPE", "operationType is not supported");
        }

        if (string.IsNullOrWhiteSpace(auditEvent.Outcome) ||
            (!AllowedOutcomes.Contains(auditEvent.Outcome.Trim()) &&
             !IsOperationSpecificOutcome(auditEvent.OperationType, auditEvent.Outcome) &&
             !ShouldNormalizeOutcomeToSucceeded(auditEvent.OperationType, auditEvent.Outcome)))
        {
            return ("INVALID_OUTCOME", "outcome must be Succeeded, Denied or Failed");
        }

        if (!string.IsNullOrWhiteSpace(auditEvent.CurrencyCode) &&
            !string.Equals(auditEvent.CurrencyCode.Trim(), "AUD", StringComparison.OrdinalIgnoreCase))
        {
            return ("INVALID_CURRENCY", "currencyCode must be AUD");
        }

        if (auditEvent.Items?.Any(static item => item is null) == true)
        {
            return ("INVALID_ITEM", "items cannot contain null");
        }

        return null;
    }

    private static PosOperationAudit MapParent(
        OperationAuditEventDto source,
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        DateTime receivedAtUtc,
        List<string> outOfRangeValues)
    {
        var items = source.Items ?? [];
        return new PosOperationAudit
        {
            EventId = source.EventId,
            SchemaVersion = source.SchemaVersion,
            OccurredAtUtc = source.OccurredAtUtc.UtcDateTime,
            ReceivedAtUtc = DateTime.SpecifyKind(receivedAtUtc, DateTimeKind.Utc),
            OperationType = CanonicalOperationType(source.OperationType),
            Outcome = ShouldNormalizeOutcomeToSucceeded(source.OperationType, source.Outcome)
                ? "Succeeded"
                : CanonicalOutcome(source.OperationType, source.Outcome),
            CashierId = CleanStructured(source.CashierId, 100),
            UserGuid = CleanStructured(source.UserGuid, 100),
            CashierName = CleanStructured(source.CashierName, 128),
            IsOfflineCached = source.IsOfflineCached,
            IsEmergencyOverride = source.IsEmergencyOverride,
            StoreCode = CleanRequiredStructured(storeCode, 50),
            DeviceCode = CleanRequiredStructured(deviceCode, 64),
            // 设备系统只由控制器从已认证设备 claim 传入，绝不相信审计请求体。
            DeviceSystem = CleanStructured(deviceSystem, 32),
            AppVersion = CleanStructured(source.AppVersion, 32),
            InstanceId = CleanStructured(source.InstanceId, 64),
            OrderGuid = CleanStructured(source.OrderGuid, 100),
            ReceiptNumber = CleanStructured(source.ReceiptNumber, 100),
            CorrelationId = CleanStructured(source.CorrelationId, 100),
            TraceId = CleanStructured(source.TraceId, 100),
            PaymentMethod = CleanStructured(source.PaymentMethod, 32),
            ReasonCode = CleanStructured(source.ReasonCode, 64),
            SafeMessage = CleanFreeText(source.SafeMessage, 1000),
            CurrencyCode = NormalizeCurrency(source.CurrencyCode),
            PaymentAmount = FitMoney(source.PaymentAmount, "paymentAmount", outOfRangeValues),
            BeforeGross = FitMoney(source.BeforeGross, "beforeGross", outOfRangeValues),
            AfterGross = FitMoney(source.AfterGross, "afterGross", outOfRangeValues),
            BeforeDiscount = FitMoney(source.BeforeDiscount, "beforeDiscount", outOfRangeValues),
            AfterDiscount = FitMoney(source.AfterDiscount, "afterDiscount", outOfRangeValues),
            BeforeActual = FitMoney(source.BeforeActual, "beforeActual", outOfRangeValues),
            AfterActual = FitMoney(source.AfterActual, "afterActual", outOfRangeValues),
            AmountDelta = FitMoney(source.AmountDelta, "amountDelta", outOfRangeValues),
            ProductCount = items.Count,
            PrimaryProduct = CleanStructured(items.FirstOrDefault()?.DisplayName ?? items.FirstOrDefault()?.ProductCode, 255)
        };
    }

    private static PosOperationAuditItem MapItem(
        Guid eventId,
        int index,
        OperationAuditItemDto source,
        List<string> outOfRangeValues)
    {
        var prefix = $"items[{index}].";
        return new PosOperationAuditItem
        {
            EventId = eventId,
            LineIndex = index,
            ProductCode = CleanStructured(source.ProductCode, 100),
            ItemNumber = CleanStructured(source.ItemNumber, 100),
            ReferenceCode = CleanStructured(source.ReferenceCode, 100),
            LookupCode = CleanStructured(source.LookupCode, 100),
            DisplayName = CleanStructured(source.DisplayName, 255),
            LineKind = CleanStructured(source.LineKind, 32),
            BeforeQuantity = FitQuantity(source.BeforeQuantity, prefix + "beforeQuantity", outOfRangeValues),
            AfterQuantity = FitQuantity(source.AfterQuantity, prefix + "afterQuantity", outOfRangeValues),
            QuantityDelta = FitQuantity(source.QuantityDelta, prefix + "quantityDelta", outOfRangeValues),
            BeforeUnitPrice = FitMoney(source.BeforeUnitPrice, prefix + "beforeUnitPrice", outOfRangeValues),
            AfterUnitPrice = FitMoney(source.AfterUnitPrice, prefix + "afterUnitPrice", outOfRangeValues),
            UnitPriceDelta = FitMoney(source.UnitPriceDelta, prefix + "unitPriceDelta", outOfRangeValues),
            BeforeDiscountAmount = FitMoney(source.BeforeDiscountAmount, prefix + "beforeDiscountAmount", outOfRangeValues),
            AfterDiscountAmount = FitMoney(source.AfterDiscountAmount, prefix + "afterDiscountAmount", outOfRangeValues),
            DiscountAmountDelta = FitMoney(source.DiscountAmountDelta, prefix + "discountAmountDelta", outOfRangeValues),
            BeforeGrossAmount = FitMoney(source.BeforeGrossAmount, prefix + "beforeGrossAmount", outOfRangeValues),
            AfterGrossAmount = FitMoney(source.AfterGrossAmount, prefix + "afterGrossAmount", outOfRangeValues),
            GrossAmountDelta = FitMoney(source.GrossAmountDelta, prefix + "grossAmountDelta", outOfRangeValues),
            BeforeActualAmount = FitMoney(source.BeforeActualAmount, prefix + "beforeActualAmount", outOfRangeValues),
            AfterActualAmount = FitMoney(source.AfterActualAmount, prefix + "afterActualAmount", outOfRangeValues),
            ActualAmountDelta = FitMoney(source.ActualAmountDelta, prefix + "actualAmountDelta", outOfRangeValues)
        };
    }

    private static bool IsOperationSpecificOutcome(string operationType, string outcome)
    {
        return OperationSpecificOutcomes.TryGetValue(operationType.Trim(), out var allowed) &&
               string.Equals(allowed, outcome.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    private static string CanonicalOutcome(string operationType, string value)
    {
        // 类型专属的 Outcome（如 SYSTEM_RESTART 的 Skipped）原样保留规范写法，不归一化成 Succeeded。
        if (IsOperationSpecificOutcome(operationType, value))
        {
            return OperationSpecificOutcomes[operationType.Trim()];
        }

        return AllowedOutcomes.First(x => string.Equals(x, value.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    private static string CanonicalOperationType(string value)
    {
        return AllowedOperationTypes.First(x =>
            string.Equals(x, value.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    private static bool IsLegacyCardPaymentSupervisorOutcome(string operationType, string outcome)
    {
        // 仅兼容已经写入本机 outbox 的旧三态 payload；新客户端统一发送 Succeeded。
        if (!string.Equals(
                operationType.Trim(),
                "CARD_PAYMENT_SUPERVISOR_RESOLUTION",
                StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return string.Equals(outcome.Trim(), "ConfirmPaid", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(outcome.Trim(), "ConfirmNotPaid", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(outcome.Trim(), "ContinueWaiting", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsCardRefundSupervisorDecisionOutcome(string operationType, string outcome)
    {
        // WPF Linkly / Square 退款主管结案把决定（CardRefundSupervisorDecision）直接写进 Outcome，
        // 现役客户端仍在发，不只是旧 outbox；决定本身另在 ReasonCode 里，入库统一归一为 Succeeded。
        // Zeller 退款结案发的就是 Succeeded，走通用 Outcome 校验。
        if (!string.Equals(
                operationType.Trim(),
                "CARD_REFUND_SUPERVISOR_RESOLUTION",
                StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return string.Equals(outcome.Trim(), "ConfirmRefunded", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(outcome.Trim(), "ConfirmNotRefunded", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(outcome.Trim(), "ContinueWaiting", StringComparison.OrdinalIgnoreCase);
    }

    private static bool ShouldNormalizeOutcomeToSucceeded(string operationType, string outcome)
    {
        if (IsLegacyCardPaymentSupervisorOutcome(operationType, outcome) ||
            IsCardRefundSupervisorDecisionOutcome(operationType, outcome))
        {
            return true;
        }

        // 兼容已经写入旧客户端 outbox 的主管结算结果；新客户端统一发送 Succeeded。
        return string.Equals(operationType.Trim(), "LINKLY_SETTLEMENT", StringComparison.OrdinalIgnoreCase) &&
               string.Equals(outcome.Trim(), "SupervisorResolved", StringComparison.OrdinalIgnoreCase);
    }

    private static string NormalizeCurrency(string? value)
    {
        _ = value;
        return "AUD";
    }

    private static decimal? RoundMoney(decimal? value) =>
        value is null ? null : decimal.Round(value.Value, 2, MidpointRounding.AwayFromZero);

    private static decimal? RoundQuantity(decimal? value) =>
        value is null ? null : decimal.Round(value.Value, 3, MidpointRounding.AwayFromZero);

    private static decimal? FitMoney(decimal? value, string fieldName, List<string> outOfRangeValues) =>
        FitColumnRange(RoundMoney(value), MaximumMoneyMagnitude, fieldName, outOfRangeValues);

    private static decimal? FitQuantity(decimal? value, string fieldName, List<string> outOfRangeValues) =>
        FitColumnRange(RoundQuantity(value), MaximumQuantityMagnitude, fieldName, outOfRangeValues);

    private static decimal? FitColumnRange(
        decimal? rounded,
        decimal maximumMagnitude,
        string fieldName,
        List<string> outOfRangeValues)
    {
        if (rounded is null || Math.Abs(rounded.Value) <= maximumMagnitude)
        {
            return rounded;
        }

        // 超出列精度时置空并记下原值，不夹到上限：夹成 99,999,999.99 会把明显的误输入伪装成看似合法的金额。
        outOfRangeValues.Add($"{fieldName}={rounded.Value.ToString(CultureInfo.InvariantCulture)}");
        return null;
    }

    private static string CleanRequiredStructured(string value, int maxLength) =>
        CleanStructured(value, maxLength) ?? string.Empty;

    private static string? CleanStructured(string? value, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var sanitized = UrlQueryRegex.Replace(value.Trim(), "${url}");
        sanitized = BearerRegex.Replace(sanitized, "Bearer [REDACTED]");
        sanitized = SensitiveAssignmentRegex.Replace(sanitized, "$1=[REDACTED]");
        return sanitized.Length <= maxLength ? sanitized : sanitized[..maxLength];
    }

    private static string? CleanFreeText(string? value, int maxLength)
    {
        var sanitized = CleanStructured(value, maxLength);
        if (sanitized is null)
        {
            return null;
        }

        sanitized = PanRegex.Replace(sanitized, "[REDACTED_CARD]");
        return sanitized.Length <= maxLength ? sanitized : sanitized[..maxLength];
    }

    private static string? SerializeAllowedProperties(
        IReadOnlyDictionary<string, string?>? properties,
        IReadOnlyList<string> outOfRangeValues)
    {
        if ((properties is null || properties.Count == 0) && outOfRangeValues.Count == 0)
        {
            return null;
        }

        var safe = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        if (outOfRangeValues.Count > 0)
        {
            // 服务端注记先占位（最长 256 字符），客户端属性再在 4000 字符上限内依次填充，保证越界原值不被挤掉。
            safe[OutOfRangeValuesPropertyKey] = CleanFreeText(string.Join(";", outOfRangeValues), 256);
        }

        foreach (var pair in (properties ?? new Dictionary<string, string?>()).Take(20))
        {
            if (!AllowedPropertyKeys.Contains(pair.Key))
            {
                continue;
            }

            safe[pair.Key] = CleanFreeText(pair.Value, 256);
            var json = JsonSerializer.Serialize(safe);
            if (json.Length <= 4000)
            {
                continue;
            }

            safe.Remove(pair.Key);
            break;
        }

        return safe.Count == 0 ? null : JsonSerializer.Serialize(safe);
    }
}
