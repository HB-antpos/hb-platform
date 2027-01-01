using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>分店库存接口的统一结果：失败时带 HTTP 状态码和错误码，控制器原样映射（与打包接口同一套写法）。</summary>
public sealed class StoreInventoryResult<T>
{
    public bool Success { get; private init; }
    public int StatusCode { get; private init; } = 200;
    public string? ErrorCode { get; private init; }
    public string? Message { get; private init; }
    public T? Data { get; private init; }

    public static StoreInventoryResult<T> Ok(T data) => new() { Success = true, Data = data };

    public static StoreInventoryResult<T> Fail(int statusCode, string errorCode, string message) =>
        new() { StatusCode = statusCode, ErrorCode = errorCode, Message = message };

    public static StoreInventoryResult<T> Fail(StoreInventoryError error) => Fail(error.StatusCode, error.ErrorCode, error.Message);
}

public sealed record StoreInventoryError(int StatusCode, string ErrorCode, string Message);

public static class StoreInventoryErrorCodes
{
    public const string InvalidRequest = "INVALID_REQUEST";
    public const string NotAllowed = "INVENTORY_NOT_ALLOWED";
    public const string StoreNotAllowed = "INVENTORY_STORE_NOT_ALLOWED";

    /// <summary>这家店还没启用库存。</summary>
    public const string NotEnabled = "INVENTORY_NOT_ENABLED";

    /// <summary>等分店锁超时：正在整店重算，或同店有别人正在入库。</summary>
    public const string Busy = "INVENTORY_BUSY";
    public const string ProductNotFound = "PRODUCT_NOT_FOUND";
    public const string DocumentNotFound = "DOCUMENT_NOT_FOUND";

    /// <summary>单据日期早于启用日：只参与预测，不能补做入库。</summary>
    public const string DocumentBeforeEnabled = "DOCUMENT_BEFORE_ENABLED";
    public const string DocumentAlreadyReceived = "DOCUMENT_ALREADY_RECEIVED";

    /// <summary>核对之后单据变过：一行都没有入，重新取明细再核对。</summary>
    public const string DocumentChanged = "DOCUMENT_CHANGED";
    public const string DocumentNotReceived = "DOCUMENT_NOT_RECEIVED";
    public const string OrderNotCompleted = "ORDER_NOT_COMPLETED";

    /// <summary>一行都没匹配到商品，没有东西可以入库。</summary>
    public const string NothingToReceive = "NOTHING_TO_RECEIVE";

    /// <summary>已入库的单据要先撤销入库才能改。</summary>
    public const string UndoReceiptFirst = "UNDO_RECEIPT_FIRST";
}

/// <summary>账号能碰的一家店。</summary>
/// <param name="CanReceive">能不能在这家店入库和撤销；只能看的（仓库经理看全部分店）是 false。</param>
public sealed record StoreInventoryStore(string StoreCode, string StoreName, bool CanReceive);

/// <summary>当前操作人：能看哪几家店、能在哪几家店入库、能不能改设置。范围只在 StoreInventoryAccessService 算一次。</summary>
public sealed record StoreInventoryOperator(
    string UserGuid,
    string Name,
    bool CanManage,
    IReadOnlyList<StoreInventoryStore> Stores
)
{
    public StoreInventoryStore? Find(string? storeCode) =>
        string.IsNullOrWhiteSpace(storeCode)
            ? null
            : Stores.FirstOrDefault(store => string.Equals(store.StoreCode, storeCode.Trim(), StringComparison.OrdinalIgnoreCase));
}

/// <summary>接口里的取值都用英文代码（库里存 int），前端按代码显示文案。</summary>
internal static class StoreInventoryCodes
{
    public const string Invoice = "invoice";
    public const string Order = "order";
    public const string NoStock = "none";

    public static string Source(int? source) =>
        source switch
        {
            StoreStockSources.Counted => "counted",
            StoreStockSources.Accumulated => "accumulated",
            StoreStockSources.Predicted => "predicted",
            _ => NoStock,
        };

    public static int? SourceValue(string source) =>
        source switch
        {
            "counted" => StoreStockSources.Counted,
            "accumulated" => StoreStockSources.Accumulated,
            "predicted" => StoreStockSources.Predicted,
            _ => null,
        };

    public static string? Confidence(int? confidence) =>
        confidence switch
        {
            StoreStockConfidences.Credible => "credible",
            StoreStockConfidences.Reference => "reference",
            _ => null,
        };

    public static string Method(int method) =>
        method switch
        {
            StoreStockReceiveMethods.OnSign => "on-sign",
            StoreStockReceiveMethods.Overdue => "overdue",
            _ => "manual",
        };

    /// <summary>系统自动入库的没有操作人：不返回，页面按自己的语言写「系统」。</summary>
    public static string? OperatorName(string? name) => string.IsNullOrEmpty(name) ? null : name;

    public static string InboundStatus(int status) =>
        status switch
        {
            InboundStatuses.Received => "received",
            InboundStatuses.Partial => "partial",
            _ => "pending",
        };

    public static int? InboundStatusValue(string? status) =>
        status?.Trim().ToLowerInvariant() switch
        {
            "pending" => InboundStatuses.NotReceived,
            "partial" => InboundStatuses.Partial,
            "received" => InboundStatuses.Received,
            _ => null,
        };

    /// <summary>接口里的单据类型 → 流水类型；不认识的返回空。</summary>
    public static int? MovementType(string? documentType) =>
        documentType?.Trim().ToLowerInvariant() switch
        {
            Invoice => StoreStockMovementTypes.SupplierInvoice,
            Order => StoreStockMovementTypes.WarehouseOrder,
            _ => null,
        };

    public static string? DocumentType(int movementType) =>
        movementType switch
        {
            StoreStockMovementTypes.SupplierInvoice => Invoice,
            StoreStockMovementTypes.WarehouseOrder => Order,
            _ => null,
        };

    /// <summary>流水里显示的类型。</summary>
    public static string MovementKind(int movementType) =>
        DocumentType(movementType)
        ?? movementType switch
        {
            StoreStockMovementTypes.TransferIn => "transfer-in",
            StoreStockMovementTypes.TransferOut => "transfer-out",
            StoreStockMovementTypes.OtherIn => "other-in",
            StoreStockMovementTypes.OtherOut => "other-out",
            StoreStockMovementTypes.StoreUse => "store-use",
            StoreStockMovementTypes.WriteOff => "write-off",
            _ => "count",
        };
}
