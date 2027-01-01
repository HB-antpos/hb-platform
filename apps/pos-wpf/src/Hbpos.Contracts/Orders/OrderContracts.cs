using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Contracts.Orders;

public enum PaymentMethodKind
{
    Cash = 1,
    Card = 2,
    Voucher = 3
}

public enum OrderLineKind
{
    Sale = 1,
    Return = 2
}

/// <summary>
/// 订单来源的显式类型：RemoteClaim 表示来自共享挂单 claim 的远程取单，
/// OfflineOrigin 表示设备离线恢复/无 claim 的上传来源。
/// </summary>
public enum HeldOrderSourceKind
{
    RemoteClaim = 1,
    OfflineOrigin = 2
}

/// <summary>订单同步时的共享挂单来源；仅在末尾追加，保持旧调用源兼容。 </summary>
public sealed record HeldOrderSourceDto(
    Guid HoldGuid,
    Guid? ClaimGuid = null,
    HeldOrderSourceKind? SourceKind = null)
{
    /// <summary>显式 SourceKind 优先；缺省时按 ClaimGuid 是否存在推断。 </summary>
    [JsonIgnore]
    public HeldOrderSourceKind Kind =>
        SourceKind ?? (ClaimGuid is null
            ? HeldOrderSourceKind.OfflineOrigin
            : HeldOrderSourceKind.RemoteClaim);
}

/// <summary>订单与共享挂单的关联结果，语义严格限定为四种。 </summary>
public enum HeldOrderDisposition
{
    None = 0,
    Primary = 1,
    Duplicate = 2,
    Unmatched = 3
}

public sealed record OrderSyncRequest(
    Guid OrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierId,
    string CashierName,
    DateTimeOffset SoldAt,
    decimal TotalAmount,
    decimal DiscountAmount,
    decimal ActualAmount,
    IReadOnlyList<OrderLineSyncDto> Lines,
    IReadOnlyList<PaymentSyncDto> Payments,
    HeldOrderSourceDto? HeldOrderSource = null,
    // 顾客在线小票令牌（收银机本机派生，12 位）。可选且只在末尾追加：旧收银端不带、旧服务端忽略，互不影响。
    // 服务端只存它的哈希；登记失败不影响订单同步结果。
    string? ReceiptShareToken = null,
    // 现金实收与找零（收银机本机在收款时记下的值）。可选且只在末尾追加：旧收银端不带、旧服务端忽略，互不影响。
    // 只有「销售单 + 有现金付款 + 本机确实存有找零」才带；服务端另存一张表，供异地重打与在线小票打印找零。
    // CashTenderedAmount 是顾客递来的现金合计（已按现金取整规则规范化），证明不了时为 null、只带找零。
    decimal? CashTenderedAmount = null,
    decimal? CashChangeAmount = null);

public sealed record OrderLineSyncDto(
    Guid OrderLineGuid,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    decimal Quantity,
    decimal UnitPrice,
    decimal DiscountAmount,
    decimal ActualAmount,
    PriceSourceKind PriceSource,
    string? ItemNumber = null,
    OrderLineKind Kind = OrderLineKind.Sale,
    string? ReturnSourceKey = null,
    Guid? OriginalOrderGuid = null,
    Guid? OriginalOrderDetailGuid = null,
    // 卖的是套装里的哪个子项：套装码清单（CatalogSetCodeDto）里的 SetCodeId 原样带回。可选且只在末尾追加：旧收银端不带，服务端就按扫的码去认。
    // 清单是按原价算的，收银员改过价的行照带不误：单价和那个子项的价对不上时，服务端不采信它。
    string? SetCodeId = null);

public sealed record PaymentSyncDto(
    Guid PaymentGuid,
    PaymentMethodKind Method,
    decimal Amount,
    string? Reference,
    string? ReservationToken = null,
    IReadOnlyList<CardTransactionDto>? CardTransactions = null);

public sealed record CardTransactionDto(
    string Processor,
    string? TxnRef,
    string? AuthCode,
    string? CardType,
    int? CardBin,
    string? MaskedCardNumber,
    string? MerchantId,
    string? ResponseCode,
    string? ResponseText,
    string? Stan,
    DateTimeOffset? BankDateTime,
    decimal Amount,
    string? ReceiptText,
    string? RefundReference = null);

public static class CardRefundReference
{
    private const string Prefix = "CARD_REFUND";
    private const string RefundPart = "refund=";
    private const string OriginalPart = "original=";

    public static string Format(string? refundReference, string originalReference)
    {
        if (string.IsNullOrWhiteSpace(originalReference))
        {
            throw new ArgumentException("Original card reference is required.", nameof(originalReference));
        }

        var refund = string.IsNullOrWhiteSpace(refundReference) ? string.Empty : refundReference.Trim();
        return $"{Prefix}|{RefundPart}{Encode(refund)}|{OriginalPart}{Encode(originalReference.Trim())}";
    }

    public static string? GetDisplayReference(string? reference)
    {
        return TryGetRefundReference(reference, out var refundReference) && !string.IsNullOrWhiteSpace(refundReference)
            ? refundReference
            : reference;
    }

    public static bool TryGetOriginalReference(string? reference, out string? originalReference)
    {
        originalReference = ReadPart(reference, OriginalPart);
        return !string.IsNullOrWhiteSpace(originalReference);
    }

    public static bool TryGetRefundReference(string? reference, out string? refundReference)
    {
        refundReference = ReadPart(reference, RefundPart);
        return refundReference is not null;
    }

    private static string? ReadPart(string? reference, string partName)
    {
        if (string.IsNullOrWhiteSpace(reference))
        {
            return null;
        }

        var trimmed = reference.Trim();
        if (!trimmed.StartsWith($"{Prefix}|", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        foreach (var part in trimmed.Split('|', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (part.StartsWith(partName, StringComparison.OrdinalIgnoreCase))
            {
                return Decode(part[partName.Length..]);
            }
        }

        return null;
    }

    private static string Encode(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
    }

    private static string? Decode(string value)
    {
        try
        {
            return Encoding.UTF8.GetString(Convert.FromBase64String(value));
        }
        catch (FormatException)
        {
            return null;
        }
    }
}

public sealed record OrderSyncResponse(
    Guid OrderGuid,
    bool Accepted,
    bool AlreadySynced,
    string? Message = null,
    HeldOrderDisposition HeldOrderDisposition = HeldOrderDisposition.None);

public sealed record OrderHistoryQueryRequest(
    string StoreCode,
    string? DeviceCode = null,
    DateTimeOffset? SoldFrom = null,
    DateTimeOffset? SoldTo = null,
    string? Keyword = null,
    int Take = 100,
    int Skip = 0);

public sealed record OrderHistoryQueryResponse(
    IReadOnlyList<OrderHistorySummaryDto> Orders);

public sealed record OrderHistorySummaryDto(
    Guid OrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierName,
    DateTimeOffset SoldAt,
    decimal TotalAmount,
    decimal DiscountAmount,
    decimal ActualAmount,
    int LineCount,
    string PaymentSummary,
    string StatusLabel);

public sealed record OrderHistoryDetailsDto(
    Guid OrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierName,
    DateTimeOffset SoldAt,
    decimal TotalAmount,
    decimal DiscountAmount,
    decimal ActualAmount,
    IReadOnlyList<OrderHistoryLineDto> Lines,
    IReadOnlyList<OrderHistoryPaymentDto> Payments,
    // 现金实收与找零：收银机上传订单时带来并已入库才有值；旧订单、非现金单、旧服务端均为 null。
    // 可选且只在末尾追加，旧收银端忽略这两个字段。
    decimal? CashTenderedAmount = null,
    decimal? CashChangeAmount = null);

public sealed record OrderHistoryLineDto(
    Guid OrderLineGuid,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    string? ItemNumber,
    decimal Quantity,
    decimal UnitPrice,
    decimal DiscountAmount,
    decimal ActualAmount,
    OrderLineKind Kind = OrderLineKind.Sale,
    string? ReturnSourceKey = null,
    Guid? OriginalOrderGuid = null,
    Guid? OriginalOrderDetailGuid = null,
    // 套装的销售行才有。可选且只在末尾追加，旧收银端忽略。
    // SetSaleKind：1 卖的是一个子项（带子项编号和货号），2 整套（带一套几个子项，按现在的档案），3 没分出是哪个子项。
    // 服务端在订单入库后才认，没认出来、还没回填的旧订单都为 null。
    int? SetSaleKind = null,
    string? SetCodeId = null,
    string? SetItemNumber = null,
    int? SetChildCount = null);

public sealed record OrderHistoryPaymentDto(
    Guid PaymentGuid,
    PaymentMethodKind Method,
    decimal Amount,
    string? Reference,
    IReadOnlyList<CardTransactionDto>? CardTransactions = null);

public sealed record OrderReturnContextDto(
    OrderHistoryDetailsDto Order,
    IReadOnlyList<OrderReturnRecordDto> ReturnRecords,
    IReadOnlyList<OrderReturnLineCapacityDto>? LineCapacities = null,
    IReadOnlyList<OrderReturnPaymentCapacityDto>? PaymentCapacities = null);

public sealed record OrderReturnLineCapacityDto(
    Guid OriginalOrderLineGuid,
    decimal OriginalAmount,
    decimal ReturnedAmount,
    decimal RemainingAmount);

public sealed record OrderReturnPaymentCapacityDto(
    PaymentMethodKind Method,
    decimal OriginalAmount,
    decimal RefundedAmount,
    decimal RemainingAmount,
    string? Reference,
    IReadOnlyList<CardTransactionDto>? CardTransactions = null,
    Guid? OriginalOrderGuid = null);

public sealed record OrderReturnRecordDto(
    Guid ReturnDetailGuid,
    Guid? ReturnOrderGuid,
    Guid? OriginalOrderGuid,
    Guid? OriginalOrderDetailGuid,
    string ProductCode,
    string? ReferenceCode,
    decimal ReturnQuantity,
    decimal ReturnAmount,
    string StaffCode,
    DateTimeOffset CreatedAt);

public sealed record OrderReturnRecordCreateRequest(
    Guid ReturnOrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierId,
    string CashierName,
    IReadOnlyList<OrderReturnRecordCreateLineDto> Lines);

public sealed record OrderReturnRecordCreateLineDto(
    Guid? OriginalOrderGuid,
    Guid? OriginalOrderDetailGuid,
    string ProductCode,
    string? ReferenceCode,
    decimal ReturnQuantity,
    decimal ReturnAmount);

public sealed record OrderReturnRecordCreateResponse(
    Guid ReturnOrderGuid,
    IReadOnlyList<OrderReturnRecordDto> ReturnRecords);
