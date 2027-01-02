namespace BlazorApp.Api.Features.Packing;

/// <summary>打包接口统一结果：失败时带 HTTP 状态码与错误码，控制器原样映射。</summary>
public sealed class PackingResult<T>
{
    public bool Success { get; private init; }
    public int StatusCode { get; private init; } = 200;
    public string? ErrorCode { get; private init; }
    public string? Message { get; private init; }
    public T? Data { get; private init; }

    public static PackingResult<T> Ok(T data) => new() { Success = true, Data = data };

    public static PackingResult<T> Fail(int statusCode, string errorCode, string message, T? data = default) =>
        new()
        {
            Success = false,
            StatusCode = statusCode,
            ErrorCode = errorCode,
            Message = message,
            Data = data,
        };
}

/// <summary>
/// 账号能操作的一个所属地点：一家分店，或总仓。
/// CanManage：在这个地点是不是主管（分店看店长角色，总仓看仓库经理角色 / 管理仓库 / 管理仓库订货）；
/// 为 null 时沿用操作人整体的 IsManager（测试与拣货端构造的操作人只有一类地点，不需要逐个区分）。
/// CanReopen：在这个地点能不能重新开箱 / 开托。比主管宽一档——分店里单独授了 StorePacking.Reopen 的店员也能开，
/// 但不因此变成主管；为 null 时等同于「是不是主管」。
/// </summary>
public sealed record PackingOwner(string Code, string Name, bool IsWarehouse, bool? CanManage = null, bool? CanReopen = null);

/// <summary>
/// 当前操作人。Owners 是账号能操作的全部地点（店员只有本店，店长是所管分店，管理员是全部分店加总仓）；
/// IsManager 表示「至少在一个地点是主管」，具体某个地点能不能跨店查询、改存放位置要用 IsManagerOf 判断，
/// 避免店长角色兼有仓库打包权限时在总仓也被当成主管；重新开箱 / 开托用 CanReopenAt；IsAdmin 才能改运输公司。
/// </summary>
public sealed record PackingOperator(
    string UserGuid,
    string Name,
    bool IsManager,
    bool IsAdmin,
    IReadOnlyList<PackingOwner> Owners
)
{
    public bool Has(string? ownerCode) => Find(ownerCode) != null;

    /// <summary>在指定地点是不是主管：管理员处处是；否则看该地点自己的 CanManage（未设置时回落到整体 IsManager）。</summary>
    public bool IsManagerOf(string? ownerCode)
    {
        var owner = Find(ownerCode);
        return owner != null && (IsAdmin || (owner.CanManage ?? IsManager));
    }

    /// <summary>在指定地点能不能重新开箱 / 开托：主管都能；不是主管的要看该地点单独授的 CanReopen。</summary>
    public bool CanReopenAt(string? ownerCode) => IsManagerOf(ownerCode) || Find(ownerCode)?.CanReopen == true;

    private PackingOwner? Find(string? ownerCode) =>
        string.IsNullOrWhiteSpace(ownerCode)
            ? null
            : Owners.FirstOrDefault(owner => string.Equals(owner.Code, ownerCode.Trim(), StringComparison.OrdinalIgnoreCase));
}

/// <summary>
/// 打包入口的「边」：Web / 手机把「仓库打包」和「分店打包」拆成两个入口，各自只显示自己这一边的地点。
/// 只影响地点列表的展示；读写接口仍按 ownerCode 校验，不依赖这个参数。
/// </summary>
public static class PackingScopeSides
{
    public const string Store = "store";
    public const string Warehouse = "warehouse";

    /// <summary>按边过滤地点；side 为空或不认识时原样返回（旧版客户端不传）。</summary>
    public static IReadOnlyList<PackingOwner> Filter(IReadOnlyList<PackingOwner> owners, string? side) =>
        side?.Trim().ToLowerInvariant() switch
        {
            Store => owners.Where(owner => !owner.IsWarehouse).ToList(),
            Warehouse => owners.Where(owner => owner.IsWarehouse).ToList(),
            _ => owners,
        };
}

public static class PackingErrorCodes
{
    public const string InvalidRequest = "INVALID_REQUEST";
    public const string NotAllowed = "PACKING_NOT_ALLOWED";
    public const string OwnerRequired = "OWNER_REQUIRED";
    public const string OwnerNotAllowed = "OWNER_NOT_ALLOWED";
    public const string CartonNotFound = "CARTON_NOT_FOUND";
    public const string PalletNotFound = "PALLET_NOT_FOUND";
    public const string CodeNotFound = "CODE_NOT_FOUND";
    public const string CodeAmbiguous = "CODE_AMBIGUOUS";

    /// <summary>扫到的是外箱箱码：认得出商品但不知道一箱几件，要先问件数，不能直接装入。</summary>
    public const string CaseCodeNeedsQuantity = "CASE_CODE_NEEDS_QUANTITY";
    public const string CartonNotPacking = "CARTON_NOT_PACKING";
    public const string CartonNotSealed = "CARTON_NOT_SEALED";
    public const string CartonEmpty = "CARTON_EMPTY";
    public const string CartonOnPallet = "CARTON_ON_PALLET";
    public const string CartonOnOtherPallet = "CARTON_ON_OTHER_PALLET";
    public const string CartonInTransit = "CARTON_IN_TRANSIT";
    public const string DestinationMismatch = "DESTINATION_MISMATCH";
    public const string DestinationInvalid = "DESTINATION_INVALID";
    public const string PalletNotBuilding = "PALLET_NOT_BUILDING";
    public const string PalletNotSealed = "PALLET_NOT_SEALED";
    public const string PalletEmpty = "PALLET_EMPTY";
    public const string PalletNotEmpty = "PALLET_NOT_EMPTY";
    public const string PalletInTransit = "PALLET_IN_TRANSIT";
    public const string OrderNotFound = "ORDER_NOT_FOUND";
    public const string LocationNotFound = "LOCATION_NOT_FOUND";
    public const string LocationNameTaken = "LOCATION_NAME_TAKEN";
    public const string CarrierNotFound = "CARRIER_NOT_FOUND";
    public const string CarrierNameTaken = "CARRIER_NAME_TAKEN";
    public const string QuantityOutOfRange = "QUANTITY_OUT_OF_RANGE";
    public const string NotShippable = "NOT_SHIPPABLE";
    public const string NotInTransit = "NOT_IN_TRANSIT";
    public const string NotForYou = "NOT_FOR_YOU";
    public const string CountMismatch = "COUNT_MISMATCH";

    /// <summary>边拣边装减件时，箱里该商品现有件数不够减。</summary>
    public const string CartonQtyInsufficient = "CARTON_QTY_INSUFFICIENT";

    // ---- 空箱标（批量预打印） ----

    /// <summary>该地点「未启用的空箱标」已达上限，不能再批量创建。</summary>
    public const string BlankLimitExceeded = "BLANK_LIMIT_EXCEEDED";

    public const string BatchNotFound = "BATCH_NOT_FOUND";

    /// <summary>拣货端关联空箱标时，这只箱不是「总仓持有、未启用、没商品、没关联订单」的空箱标。</summary>
    public const string CartonNotBlank = "CARTON_NOT_BLANK";

    // ---- 分店库存第 4 批：套装分子项、撤销发出 / 撤销签收（只有开了库存的分店才会遇到） ----

    /// <summary>改总数时，新的数量比已经分到子项的件数还少：要先按子项减。</summary>
    public const string SetChildrenExceed = "SET_CHILDREN_EXCEED";

    /// <summary>这个地点不能撤销发出 / 撤销签收：总仓，或分店没有启用库存。</summary>
    public const string UndoNotAvailable = "UNDO_NOT_AVAILABLE";

    /// <summary>撤销签收：这只箱 / 托盘最近一步不是签收（没签收过，或签收后又发出过）。</summary>
    public const string NotReceived = "NOT_RECEIVED";

    /// <summary>撤销签收：签收之后重新开过箱 / 开过托，里面的货可能已经变了。</summary>
    public const string ChangedAfterReceive = "CHANGED_AFTER_RECEIVE";

    /// <summary>
    /// 撤销签收：箱本身是签收后原样，只是现在在一个动过的托盘上（签收后放上去的，或整托签收后重新开过托）。
    /// 和上面那个码分开：这种情况把箱移出托盘就能撤销，页面要能告诉人怎么做。
    /// </summary>
    public const string CartonOnChangedPallet = "CARTON_ON_CHANGED_PALLET";

    /// <summary>撤销整托的发出：托盘上已经有箱被对方签收。</summary>
    public const string PalletPartlyReceived = "PALLET_PARTLY_RECEIVED";

    /// <summary>撤销签收：箱对应的仓库订单已经入库，要先在库存管理里撤销入库。</summary>
    public const string OrderReceivedInStock = "ORDER_RECEIVED_IN_STOCK";

    /// <summary>发出被拦下：这只箱是按订单入库到店的，订单却还没入库；先入库再发出，不然库存会多减一次。</summary>
    public const string OrderNotReceivedInStock = "ORDER_NOT_RECEIVED_IN_STOCK";

    // 批量接口 skipped[].reason 用的固定字符串（不是 HTTP 错误码）。
    public const string SkipNotFound = "NOT_FOUND";
    public const string SkipVoided = "VOIDED";
    public const string SkipNotBlank = "NOT_BLANK";
}

// ---- 请求 ----

/// <summary>
/// 去向：0 未指定、1 本地存放、2 其他分店（DestinationCode 是分店编码）、3 总仓。
/// CarrierGuid 是「怎么送」：为空表示自己送 / 对方来取。
/// </summary>
public class PackingDestinationRequestDto
{
    public int DestinationType { get; set; }
    public string? DestinationCode { get; set; }
    public string? CarrierGuid { get; set; }
}

public sealed class PackingCreateCartonRequestDto : PackingDestinationRequestDto
{
    /// <summary>在哪个地点建箱；账号只有一个地点时可以不传。</summary>
    public string? OwnerCode { get; set; }

    /// <summary>可选关联的分店订货单（仓库按订货单装箱用）；分店一期不用。</summary>
    public string? OrderGuid { get; set; }

    /// <summary>备注（选填，最多 200 字）。</summary>
    public string? Remark { get; set; }
}

/// <summary>批量创建空箱标：去向字段同建箱（不传 = 未指定）；ClientRequestId 必填，重放不会重复建箱。</summary>
public sealed class PackingCreateBatchRequestDto : PackingDestinationRequestDto
{
    public string? OwnerCode { get; set; }

    /// <summary>1–100。</summary>
    public int Count { get; set; }

    public Guid ClientRequestId { get; set; }
}

/// <summary>
/// 复制箱：照原箱的商品和数量建 Count 只新箱（1–20），直接已封箱。去向以请求为准，不跟原箱；
/// ClientRequestId 必填，重放返回已建好的那几只，不会重复建。
/// </summary>
public sealed class PackingCopyCartonRequestDto : PackingDestinationRequestDto
{
    public int Count { get; set; } = 1;

    public Guid ClientRequestId { get; set; }
}

/// <summary>批量回报「标签已打印」/ 批量作废未用空箱标：一次最多 100 只箱。</summary>
public sealed class PackingCartonGuidsRequestDto
{
    public List<string>? CartonGuids { get; set; }
}

public sealed class PackingCreatePalletRequestDto : PackingDestinationRequestDto
{
    public string? OwnerCode { get; set; }

    /// <summary>备注（选填，最多 200 字）。</summary>
    public string? Remark { get; set; }
}

public sealed class PackingRemarkRequestDto
{
    /// <summary>箱 / 托盘备注，最多 200 字；为空表示删掉备注。</summary>
    public string? Remark { get; set; }
}

public sealed class PackingScanRequestDto
{
    /// <summary>扫到的码：条码、货号、商品编码、套装码或本店多码。</summary>
    public string? Code { get; set; }

    /// <summary>一码多品时由界面选定后回传，跳过按码识别。</summary>
    public string? ProductCode { get; set; }

    /// <summary>本次增加的数量（件），默认 1；按中包 / 箱规加时由客户端传相应件数。</summary>
    public int? Quantity { get; set; }

    /// <summary>
    /// 只有开了库存的分店装套装时才看：这几件记在哪个子项上。不传 = 按扫到的码自动认（扫的是子项的码就记在那个子项上，
    /// 否则按整套）；传空串 = 明确按整套；传子项编号 = 记在这个子项上。没开库存的店不看这个字段。
    /// </summary>
    public string? SetCodeId { get; set; }
}

public sealed class PackingSetQuantityRequestDto
{
    /// <summary>该商品在本箱的总数量；0 表示从箱里移除。带 SetCodeId 时是那个子项的件数。</summary>
    public int Quantity { get; set; }

    /// <summary>只有开了库存的分店、套装才认：把这个子项的件数改成 Quantity（0 = 不再单独分给它），没分子项的那部分不动。</summary>
    public string? SetCodeId { get; set; }
}

public sealed class PackingCartonHeaderRequestDto : PackingDestinationRequestDto
{
    public string? OrderGuid { get; set; }
    public decimal? WeightKg { get; set; }
    public string? Remark { get; set; }
}

public sealed class PackingSealRequestDto
{
    public decimal? WeightKg { get; set; }
}

public sealed class PackingPalletHeaderRequestDto : PackingDestinationRequestDto
{
    public string? ConsignmentNo { get; set; }
    public decimal? WeightKg { get; set; }
    public string? Remark { get; set; }
}

public sealed class PackingAddCartonRequestDto
{
    /// <summary>箱号（扫箱标签）或箱 GUID。</summary>
    public string? Code { get; set; }

    /// <summary>箱的去向与托盘不一致时仍然加入；只有店长 / 仓库经理 / 管理员可用。</summary>
    public bool AllowDestinationMismatch { get; set; }
}

public sealed class PackingLocationRequestDto
{
    /// <summary>存放位置名称或位置条码；为空表示清除。</summary>
    public string? LocationCode { get; set; }
}

public sealed class PackingCarrierSaveRequestDto
{
    public string? Name { get; set; }
    public string? Remark { get; set; }
    public bool IsActive { get; set; } = true;
}

public sealed class PackingLocationSaveRequestDto
{
    /// <summary>新建时必填：这个位置属于哪家分店。</summary>
    public string? OwnerCode { get; set; }

    public string? Name { get; set; }
    public bool IsActive { get; set; } = true;
}

public sealed class PackingReceiveCartonRequestDto
{
    /// <summary>签收后放到哪个存放位置（可空）。</summary>
    public string? LocationCode { get; set; }
}

public sealed class PackingReceivePalletRequestDto
{
    /// <summary>
    /// 整托签收时必填：收货人数过的实到箱数。必须等于托盘上还在路上的箱数，否则 409 COUNT_MISMATCH，
    /// 改为用 CartonGuids 逐箱签收。
    /// </summary>
    public int? ExpectedCartonCount { get; set; }

    /// <summary>只签收其中这几只箱（逐箱核对）；为空表示整托签收。</summary>
    public List<string>? CartonGuids { get; set; }

    public string? LocationCode { get; set; }

    /// <summary>托盘标签丢了、是扫箱标签找到托盘时，传扫到的箱号，写进操作记录方便追溯。</summary>
    public string? ViaCartonNo { get; set; }
}

// ---- 返回 ----

public sealed class PackingOwnerDto
{
    public string Code { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public bool IsWarehouse { get; set; }

    /// <summary>在这个地点能不能重新开箱 / 开托；只在「当前账号能操作的地点」里有值，可发往的地点候选不输出。</summary>
    public bool? CanReopen { get; set; }
}

public sealed class PackingScopeDto
{
    public List<PackingOwnerDto> Owners { get; set; } = new();
    public bool IsManager { get; set; }
    public bool IsAdmin { get; set; }
}

public sealed class PackingDestinationDto
{
    public int DestinationType { get; set; }

    /// <summary>收货地点编码（分店编码或总仓编码）；本地存放 / 未指定时为空。</summary>
    public string? Code { get; set; }

    public string? Name { get; set; }
    public string? CarrierGuid { get; set; }
    public string? CarrierName { get; set; }
}

public class PackingCartonSummaryDto
{
    public string CartonGuid { get; set; } = string.Empty;
    public string CartonNo { get; set; } = string.Empty;
    public int Status { get; set; }
    public string OwnerCode { get; set; } = string.Empty;
    public string OwnerName { get; set; } = string.Empty;
    public string OriginCode { get; set; } = string.Empty;

    /// <summary>标签上的 FROM。</summary>
    public string OriginName { get; set; } = string.Empty;

    public PackingDestinationDto Destination { get; set; } = new();
    public int SkuCount { get; set; }
    public int PieceCount { get; set; }
    public string? PalletGuid { get; set; }
    public string? PalletNo { get; set; }
    public string? LocationCode { get; set; }
    public decimal? WeightKg { get; set; }
    public string? OrderGuid { get; set; }
    public string? OrderNo { get; set; }
    public string CreatedByName { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
    public string? SealedByName { get; set; }
    public DateTime? SealedAtUtc { get; set; }
    public string? DispatchedByName { get; set; }
    public DateTime? DispatchedAtUtc { get; set; }
    public string? ReceivedByName { get; set; }
    public DateTime? ReceivedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }

    /// <summary>最新修改人；建好后没人改过、或是加这一列之前改的且查不出是谁时为空。</summary>
    public string? UpdatedByName { get; set; }

    public string? Remark { get; set; }

    // ---- 空箱标（批量预打印）；普通箱 isBlank=false、batch* / activatedAtUtc 为空、labelPrintCount=0 ----

    /// <summary>未启用的空箱标：属于某批次且还没启用（没装过商品、没关联订单）。</summary>
    public bool IsBlank { get; set; }

    public string? BatchGuid { get; set; }
    public int? BatchSeq { get; set; }

    /// <summary>批内总张数（标签上可印「3 / 50」）。</summary>
    public int? BatchCount { get; set; }

    public DateTime? ActivatedAtUtc { get; set; }

    /// <summary>箱标签已打印次数；从未打印为 0。</summary>
    public int LabelPrintCount { get; set; }

    public DateTime? LabelPrintedAtUtc { get; set; }

    /// <summary>箱里件数最多的那款商品，列表卡片用它显示图和品名；只在箱列表里带，空箱为空。</summary>
    public PackingProductCandidateDto? CoverProduct { get; set; }
}

public sealed class PackingCartonItemDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? ProductName { get; set; }
    public string? Barcode { get; set; }
    public string? ProductImage { get; set; }
    public int Quantity { get; set; }
    public int? MiddlePackageQuantity { get; set; }
    public int? PackingQuantity { get; set; }

    /// <summary>关联订货单时：该商品在订货单上的配货数（未配货时取订货数）；商品不在订货单上为空。</summary>
    public decimal? OrderQuantity { get; set; }

    /// <summary>关联订货单时：同一订货单的其他箱里已装的数量。</summary>
    public int PackedInOtherCartons { get; set; }

    public DateTime UpdatedAtUtc { get; set; }

    /// <summary>
    /// 套装的各个子项和分给它的件数。只有箱现在属于开了库存的分店、商品是 2 个及以上子项的套装时才有；
    /// 其它情况为空（不输出），返回内容和原来一样。
    /// </summary>
    public List<PackingCartonItemChildDto>? Children { get; set; }

    /// <summary>有 Children 时：没分子项、按整套算的件数（= Quantity 减去各子项之和）。</summary>
    public int? UnassignedQuantity { get; set; }
}

/// <summary>套装的一个子项，以及这一行里分给它的件数。</summary>
public sealed class PackingCartonItemChildDto
{
    public string SetCodeId { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? Barcode { get; set; }

    /// <summary>分给这个子项的件数；0 = 没有单独分给它。</summary>
    public int Quantity { get; set; }
}

public sealed class PackingCartonDetailDto : PackingCartonSummaryDto
{
    /// <summary>最近改动的在前，装箱界面把刚扫入的商品置顶。</summary>
    public List<PackingCartonItemDto> Items { get; set; } = new();

    /// <summary>
    /// 这只箱现在的状态可以撤销发出（在路上、不在托盘上、发出方开了库存）。只在可以时输出 true，其余为空。
    /// 只给箱所属地点的账号看（在路上的箱收货方也看得到详情，那边不输出）；界面还要再看当前账号在这个地点能不能重新开箱。
    /// </summary>
    public bool? CanUndoDispatch { get; set; }

    /// <summary>这只箱现在的状态可以撤销签收（签收后原样存放、接收方开了库存）。只在可以时输出 true，只给箱所属地点的账号看。</summary>
    public bool? CanUndoReceive { get; set; }

    /// <summary>本次扫码 / 改数量影响到的商品，界面据此高亮。</summary>
    public string? ChangedProductCode { get; set; }

    /// <summary>一码多品（CODE_AMBIGUOUS）时的候选商品，界面选定后带 ProductCode 重新提交。</summary>
    public List<PackingProductCandidateDto>? Candidates { get; set; }
}

/// <summary>只查不装的结果：认出的商品，以及它在这只箱里已有多少件（没装过为 0）。</summary>
public sealed class PackingCartonLookupDto
{
    public string CartonGuid { get; set; } = string.Empty;
    public PackingProductCandidateDto? Product { get; set; }
    public int? MiddlePackageQuantity { get; set; }
    public int QuantityInCarton { get; set; }

    /// <summary>扫到的是外箱箱码（由它换算出单件条码才认出商品）：界面要让人输一箱几件，不能按 1 件算。</summary>
    public bool IsCaseCode { get; set; }

    /// <summary>一码多品（CODE_AMBIGUOUS）时的候选商品，界面选定后带 productCode 重新查。</summary>
    public List<PackingProductCandidateDto>? Candidates { get; set; }

    /// <summary>开了库存的分店装套装时：这个套装的各个子项和箱里已经分给它的件数，界面让人选这几件是哪个子项；其它情况为空。</summary>
    public List<PackingCartonItemChildDto>? Children { get; set; }

    /// <summary>扫到的码正好是某个子项的码时，是哪个子项；界面默认选它。</summary>
    public string? MatchedSetCodeId { get; set; }
}

public sealed class PackingCartonListDto
{
    public List<PackingCartonSummaryDto> Items { get; set; } = new();

    /// <summary>装箱中的箱数（本地点）。</summary>
    public int PackingCount { get; set; }

    /// <summary>本地存放：已封箱、所属地点是本地点、没有在路上的箱数。</summary>
    public int StoredCount { get; set; }

    /// <summary>已发出：本地点发出、还在路上或对方已签收的箱数。</summary>
    public int OutgoingCount { get; set; }

    /// <summary>待签收：发给本地点、还没签收的托盘和散箱批数。</summary>
    public int IncomingCount { get; set; }

    /// <summary>未启用的空箱标数（本地点）；不计入 PackingCount，也不出现在除 filter=blank 以外的列表里。</summary>
    public int BlankCount { get; set; }

    /// <summary>符合当前筛选和关键字的总箱数；比 Items 多就说明还有没显示的，可以加大 take 再取。</summary>
    public int TotalCount { get; set; }
}

/// <summary>复制箱的结果：新箱按箱号升序，客户端据此逐只打标签。</summary>
public sealed class PackingCopyCartonsDto
{
    public string SourceCartonNo { get; set; } = string.Empty;

    /// <summary>true = 同一个请求编号的重放，返回的是之前已经建好的箱，没有再建。</summary>
    public bool Duplicate { get; set; }

    public List<PackingCartonSummaryDto> Cartons { get; set; } = new();
}

/// <summary>
/// 批量创建空箱标的结果。成功时 batchGuid / duplicate / count / firstCartonNo / lastCartonNo / createdAtUtc / cartons 都有值；
/// 409 BLANK_LIMIT_EXCEEDED 时只有 existing / limit（其余为空，不输出）。
/// </summary>
public sealed class PackingBatchCreateDto
{
    public string? BatchGuid { get; set; }

    /// <summary>true = 同一个 clientRequestId 的重放，返回的是已有批次，没有再建箱。</summary>
    public bool? Duplicate { get; set; }

    public int? Count { get; set; }
    public string? FirstCartonNo { get; set; }
    public string? LastCartonNo { get; set; }
    public DateTime? CreatedAtUtc { get; set; }
    public List<PackingCartonSummaryDto>? Cartons { get; set; }

    /// <summary>仅 BLANK_LIMIT_EXCEEDED：该地点现有未启用空箱标数。</summary>
    public int? Existing { get; set; }

    /// <summary>仅 BLANK_LIMIT_EXCEEDED：上限（300）。</summary>
    public int? Limit { get; set; }
}

public sealed class PackingBatchSummaryDto
{
    public string BatchGuid { get; set; } = string.Empty;
    public int Count { get; set; }
    public string FirstCartonNo { get; set; } = string.Empty;
    public string LastCartonNo { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
    public string CreatedByName { get; set; } = string.Empty;

    /// <summary>批内标签已打印（LabelPrintCount &gt; 0）的非作废箱数。</summary>
    public int PrintedCount { get; set; }

    /// <summary>批内还没启用的非作废箱数。</summary>
    public int UnactivatedCount { get; set; }

    public int VoidedCount { get; set; }
}

public sealed class PackingBatchListDto
{
    public List<PackingBatchSummaryDto> Batches { get; set; } = new();
}

public sealed class PackingBatchDetailDto
{
    public PackingBatchSummaryDto Batch { get; set; } = new();

    /// <summary>按批内序号升序，不含已作废的箱。</summary>
    public List<PackingCartonSummaryDto> Cartons { get; set; } = new();
}

public sealed class PackingSkippedCartonDto
{
    public string CartonGuid { get; set; } = string.Empty;

    /// <summary>NOT_FOUND / VOIDED / NOT_BLANK。</summary>
    public string Reason { get; set; } = string.Empty;
}

public sealed class PackingLabelsPrintedDto
{
    public int Updated { get; set; }
    public List<PackingSkippedCartonDto> Skipped { get; set; } = new();
}

public sealed class PackingVoidBlankDto
{
    public List<string> Voided { get; set; } = new();
    public List<PackingSkippedCartonDto> Skipped { get; set; } = new();
}

public class PackingPalletSummaryDto
{
    public string PalletGuid { get; set; } = string.Empty;
    public string PalletNo { get; set; } = string.Empty;
    public int Status { get; set; }
    public string OwnerCode { get; set; } = string.Empty;
    public string OwnerName { get; set; } = string.Empty;
    public string OriginCode { get; set; } = string.Empty;
    public string OriginName { get; set; } = string.Empty;
    public PackingDestinationDto Destination { get; set; } = new();
    public string? ConsignmentNo { get; set; }
    public string? LocationCode { get; set; }
    public decimal? WeightKg { get; set; }
    public int CartonCount { get; set; }

    /// <summary>托盘上还没被签收的箱数；托盘在路上时用来显示「已核对 x / n」。</summary>
    public int InTransitCartonCount { get; set; }

    public int SkuCount { get; set; }
    public int PieceCount { get; set; }
    public string CreatedByName { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
    public string? SealedByName { get; set; }
    public DateTime? SealedAtUtc { get; set; }
    public string? DispatchedByName { get; set; }
    public DateTime? DispatchedAtUtc { get; set; }
    public string? ReceivedByName { get; set; }
    public DateTime? ReceivedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }

    /// <summary>最新修改人；建好后没人改过、或是加这一列之前改的且查不出是谁时为空。</summary>
    public string? UpdatedByName { get; set; }

    public string? Remark { get; set; }
}

public sealed class PackingPalletProductDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? ProductName { get; set; }
    public string? Barcode { get; set; }
    public int Quantity { get; set; }
    public int CartonCount { get; set; }
}

public sealed class PackingPalletDetailDto : PackingPalletSummaryDto
{
    public List<PackingCartonSummaryDto> Cartons { get; set; } = new();

    /// <summary>按商品汇总（同一货号跨箱合计）。</summary>
    public List<PackingPalletProductDto> Products { get; set; } = new();

    /// <summary>加入托盘被拦下时带回的那只箱，界面用来说明原因。</summary>
    public PackingCartonSummaryDto? BlockedCarton { get; set; }

    /// <summary>签收整托数量对不上（COUNT_MISMATCH）时带回托盘上实际还在路上的箱数。</summary>
    public int? ActualInTransitCartonCount { get; set; }

    /// <summary>这个托盘现在的状态可以撤销发出（在路上、还没有箱被签收、发出方开了库存）。只在可以时输出 true，只给托盘所属地点的账号看。</summary>
    public bool? CanUndoDispatch { get; set; }

    /// <summary>这个托盘现在的状态可以撤销签收（整托签收后原样存放、接收方开了库存）。只在可以时输出 true，只给托盘所属地点的账号看。</summary>
    public bool? CanUndoReceive { get; set; }
}

public sealed class PackingPalletListDto
{
    public List<PackingPalletSummaryDto> Items { get; set; } = new();
    public int BuildingCount { get; set; }
    public int StoredCount { get; set; }
}

public sealed class PackingResolveDto
{
    /// <summary>carton 或 pallet。</summary>
    public string Kind { get; set; } = string.Empty;
    public string Guid { get; set; } = string.Empty;
    public string No { get; set; } = string.Empty;

    /// <summary>扫到箱号时：箱所在托盘（可空）。</summary>
    public string? PalletGuid { get; set; }
}

public sealed class PackingProductCandidateDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? ProductName { get; set; }
    public string? Barcode { get; set; }
    public string? ProductImage { get; set; }
}

public sealed class PackingCarrierDto
{
    public string CarrierGuid { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string? Remark { get; set; }
    public bool IsActive { get; set; }
}

public sealed class PackingLocationDto
{
    public string LocationGuid { get; set; } = string.Empty;
    public string OwnerCode { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;

    /// <summary>位置标签上的条码；总仓货位取货位条码。</summary>
    public string Barcode { get; set; } = string.Empty;

    public bool IsActive { get; set; }
}

public sealed class PackingOrderOptionDto
{
    public string OrderGuid { get; set; } = string.Empty;
    public string? OrderNo { get; set; }
    public string? StoreCode { get; set; }
    public string? StoreName { get; set; }
    public int FlowStatus { get; set; }
    public DateTime? OrderDate { get; set; }
}

public sealed class PackingEventDto
{
    public int Action { get; set; }
    public string? Detail { get; set; }
    public string OperatorName { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
}

/// <summary>待签收 / 最近签收列表里的一行：一个托盘，或一只散箱。</summary>
public sealed class PackingIncomingItemDto
{
    /// <summary>pallet 或 carton。</summary>
    public string Kind { get; set; } = string.Empty;

    public string Guid { get; set; } = string.Empty;
    public string No { get; set; } = string.Empty;
    public string OriginCode { get; set; } = string.Empty;
    public string OriginName { get; set; } = string.Empty;
    public string? CarrierName { get; set; }
    public string? ConsignmentNo { get; set; }
    public int CartonCount { get; set; }

    /// <summary>托盘上已经签收的箱数；散箱为 0。</summary>
    public int ReceivedCartonCount { get; set; }

    public int PieceCount { get; set; }
    public DateTime? DispatchedAtUtc { get; set; }
    public string? DispatchedByName { get; set; }
    public DateTime? ReceivedAtUtc { get; set; }
    public string? ReceivedByName { get; set; }

    /// <summary>散箱：这只箱关联的订货单（总仓按订货单装箱的箱才有）；托盘行为空。</summary>
    public string? OrderGuid { get; set; }

    public string? OrderNo { get; set; }

    /// <summary>
    /// 托盘行：托盘上相关箱所属的订货单（去重，按订单号排序，最多 20 个；没有订单关联的箱不计，一个都没有时为空）。
    /// 待签收的托盘取仍在路上的箱，最近签收的托盘取已签收的箱。散箱行为空。
    /// </summary>
    public List<PackingIncomingOrderDto>? Orders { get; set; }
}

public sealed class PackingIncomingOrderDto
{
    public string OrderGuid { get; set; } = string.Empty;
    public string? OrderNo { get; set; }
}

public sealed class PackingIncomingDto
{
    public List<PackingIncomingItemDto> Pending { get; set; } = new();
    public List<PackingIncomingItemDto> Recent { get; set; } = new();
}

/// <summary>扫码签收：扫托盘标签或箱标签后，界面据此展示要核对的内容。</summary>
public sealed class PackingReceiveLookupDto
{
    /// <summary>pallet 或 carton；扫到托盘上的箱时也是 pallet（整托签收）。</summary>
    public string Kind { get; set; } = string.Empty;

    public PackingPalletDetailDto? Pallet { get; set; }
    public PackingCartonDetailDto? Carton { get; set; }

    /// <summary>通过箱标签找到托盘（托盘标签丢了）时，扫到的那只箱。</summary>
    public string? ScannedCartonGuid { get; set; }

    public string? ScannedCartonNo { get; set; }
    public bool ViaCartonLabel { get; set; }

    public int InTransitCartonCount { get; set; }
    public bool CanReceive { get; set; }

    /// <summary>不能签收的原因：NOT_IN_TRANSIT / NOT_FOR_YOU。</summary>
    public string? BlockReason { get; set; }
}

public sealed class PackingLocateRowDto
{
    public string CartonGuid { get; set; } = string.Empty;
    public string CartonNo { get; set; } = string.Empty;
    public int CartonStatus { get; set; }
    public string? PalletGuid { get; set; }
    public string? PalletNo { get; set; }

    /// <summary>箱在托盘上时取托盘的位置，否则取箱自己的存放位置。</summary>
    public string? LocationCode { get; set; }

    public string OwnerCode { get; set; } = string.Empty;
    public string OwnerName { get; set; } = string.Empty;
    public string OriginName { get; set; } = string.Empty;
    public PackingDestinationDto Destination { get; set; } = new();
    public int Quantity { get; set; }
    public string? OrderNo { get; set; }
    public DateTime UpdatedAtUtc { get; set; }

    /// <summary>
    /// stored 在本地点存放；transit 在路上（本地点发出或发给本地点）；
    /// elsewhere 本地点发出、已被对方签收；other 其他地点的箱（只有店长 / 管理员查全部分店时出现）。
    /// </summary>
    public string Group { get; set; } = string.Empty;
}

public sealed class PackingLocateDto
{
    public PackingProductCandidateDto Product { get; set; } = new();

    /// <summary>
    /// 这个码对应多个商品时的全部候选（含 Product）；只有一个商品时为空。
    /// 不用 409 打断：旧版 App 不认候选，仍按第一个显示；新版让人选定后带 productCode 再查。
    /// </summary>
    public List<PackingProductCandidateDto>? Candidates { get; set; }

    /// <summary>扫的是外箱箱码，已换算成这个商品；界面提示一句，免得以为扫错。</summary>
    public bool IsCaseCode { get; set; }
    public int? MiddlePackageQuantity { get; set; }
    public int? PackingQuantity { get; set; }

    /// <summary>仅总仓有意义：现有仓库库存，用来对照；打包不改它。</summary>
    public int? StockQuantity { get; set; }

    public int PackedQuantity { get; set; }
    public int CartonCount { get; set; }
    public int PalletCount { get; set; }
    public List<PackingLocateRowDto> Rows { get; set; } = new();
}

// ---- 二期：按订货单装箱（总仓拣货端边拣边装）与分店按订单签收 ----

/// <summary>某张订货单名下的一只非作废箱（拣货端汇总与提交对账用的轻量读模型）。</summary>
public sealed class PackingOrderCartonRow
{
    public string CartonGuid { get; set; } = string.Empty;
    public string CartonNo { get; set; } = string.Empty;
    public int Status { get; set; }
    public int SkuCount { get; set; }
    public int PieceCount { get; set; }
    public string? PalletNo { get; set; }
    public string CreatedByUserGuid { get; set; } = string.Empty;
    public string CreatedByName { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }

    /// <summary>箱内商品明细（按商品编码排序）。</summary>
    public List<PackingOrderCartonItemRow> Items { get; set; } = new();
}

public sealed class PackingOrderCartonItemRow
{
    public string ProductCode { get; set; } = string.Empty;
    public int Quantity { get; set; }
}

/// <summary>某张订货单的装箱快照：全部非作废箱，加上各商品在这些箱里的件数合计。</summary>
public sealed class PackingOrderSnapshot
{
    public List<PackingOrderCartonRow> Cartons { get; set; } = new();

    /// <summary>ProductCode → 非作废箱内合计件数。</summary>
    public Dictionary<string, int> PackedByProduct { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class PackingReceiveOrderRequestDto
{
    /// <summary>收货人数过的实到箱数；必须等于该订单发给本店、还在路上的箱数，否则 409 COUNT_MISMATCH，什么都不签。</summary>
    public int? ExpectedCartonCount { get; set; }
}

public sealed class PackingOrderReceiveCartonDto
{
    public string CartonGuid { get; set; } = string.Empty;
    public string CartonNo { get; set; } = string.Empty;
    public int Status { get; set; }
    public string? PalletNo { get; set; }
    public int SkuCount { get; set; }
    public int PieceCount { get; set; }
}

public sealed class PackingOrderReceiveProductDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ProductName { get; set; }
    public string? ItemNumber { get; set; }

    /// <summary>订货数（订单行订货数量合计，退货行不计）。</summary>
    public decimal OrderedPieces { get; set; }

    /// <summary>配货数（订单行 AllocQuantity 合计）；所有行都没有配货数时为空。</summary>
    public decimal? AllocPieces { get; set; }

    /// <summary>已发出件数：该订单在途（发给本店）加已签收的箱内件数合计。</summary>
    public int ShippedPieces { get; set; }
}

/// <summary>分店按订单签收：该订单发给本店的箱、签收进度与按商品的订货 / 配货 / 已发对照。</summary>
public sealed class PackingOrderReceiveDto
{
    public string OrderGuid { get; set; } = string.Empty;
    public string? OrderNo { get; set; }
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>发给本店的箱（含托盘上的）：在路上的，以及已签收归属本店的。</summary>
    public List<PackingOrderReceiveCartonDto> Cartons { get; set; } = new();

    public int InTransitCount { get; set; }

    /// <summary>已签收：目前归属本店且已封箱的箱数。</summary>
    public int ReceivedCount { get; set; }

    public List<PackingOrderReceiveProductDto> Products { get; set; } = new();

    /// <summary>仅 409 COUNT_MISMATCH 时带回：系统记录里该订单发给本店、还在路上的箱数。</summary>
    public int? ActualInTransitCartonCount { get; set; }
}
