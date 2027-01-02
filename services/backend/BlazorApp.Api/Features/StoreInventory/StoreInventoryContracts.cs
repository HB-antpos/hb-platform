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

    /// <summary>这张订单的箱已经从本店发出去、还没回来：发出时按箱减过了，先撤销发出才能撤销入库。</summary>
    public const string UndoDispatchFirst = "UNDO_DISPATCH_FIRST";

    // ---- 第 2 批：盘点、自用损耗 ----

    /// <summary>刚启用，整店还没算完：没有系统库存可比，先不能核对、提交盘点。</summary>
    public const string NotReady = "INVENTORY_NOT_READY";
    public const string AreaNotFound = "COUNT_AREA_NOT_FOUND";
    public const string AreaNameExists = "COUNT_AREA_NAME_EXISTS";

    /// <summary>这个区域有一张没提交的盘点单，先提交或作废才能停用。</summary>
    public const string AreaInUse = "COUNT_AREA_IN_USE";
    public const string CountNotFound = "COUNT_NOT_FOUND";

    /// <summary>盘点单已经提交或作废，不能再录、再核对、再提交。</summary>
    public const string CountNotOpen = "COUNT_NOT_OPEN";

    /// <summary>核对之后单子又改过（别人补录了、断网的手机补传了）：重新核对一遍再提交。</summary>
    public const string CountChanged = "COUNT_CHANGED";

    /// <summary>一个商品都没录，没有东西可以提交。</summary>
    public const string CountEmpty = "COUNT_EMPTY";

    /// <summary>「上次盘到、这次没盘到」的还有没选「记 0」还是「保持不变」的。</summary>
    public const string CountMissingUndecided = "COUNT_MISSING_UNDECIDED";

    /// <summary>单子里有已经不能管库存的商品（删除了，或者套装改过子项）：删掉那一行再提交。</summary>
    public const string CountLineInvalid = "COUNT_LINE_INVALID";
    public const string UnclaimedNotFound = "COUNT_UNCLAIMED_NOT_FOUND";
    public const string AdjustmentNotFound = "ADJUSTMENT_NOT_FOUND";

    /// <summary>同一个登记编号已经用在另一笔登记上。</summary>
    public const string AdjustmentConflict = "ADJUSTMENT_CONFLICT";
    public const string PhotoInvalid = "PHOTO_INVALID";
    public const string PhotoStorageFailed = "PHOTO_STORAGE_FAILED";
}

/// <summary>账号能碰的一家店。</summary>
/// <param name="CanReceive">能不能在这家店入库和撤销；只能看的（仓库经理看全部分店）是 false。</param>
public sealed record StoreInventoryStore(string StoreCode, string StoreName, bool CanReceive)
{
    /// <summary>能不能在这家店盘点：录数量、提交、作废。</summary>
    public bool CanCount { get; init; }

    /// <summary>能不能在这家店登记和撤销自用、损耗、其它出入库。</summary>
    public bool CanAdjust { get; init; }
}

/// <summary>当前操作人：能看哪几家店、能在哪几家店入库、能不能改设置。范围只在 StoreInventoryAccessService 算一次。</summary>
public sealed record StoreInventoryOperator(
    string UserGuid,
    string Name,
    bool CanManage,
    IReadOnlyList<StoreInventoryStore> Stores
)
{
    /// <summary>能不能看按进货价算的金额（盘点差异金额、自用损耗金额）。靠打卡放行的店员不能看。</summary>
    public bool CanSeeCost { get; init; }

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
