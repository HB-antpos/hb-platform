namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

// 盘点接口的请求和返回结构（方案 3.5、第 5 节「盘点」）。时间都是分店当地的。
// 录数量时不给看系统里的数：进行中的盘点单，行上的 Result 一律是 null，核对和提交之后才有。
// 按进货价算的金额（DifferenceAmount）只给能看进货价的人，靠打卡放行的店员拿到的是 null。

/// <summary>盘点首页：区域、顶上的几个数、存放的箱。</summary>
public sealed record StocktakeOverviewDto
{
    public required string StoreCode { get; init; }
    public required string StoreName { get; init; }

    /// <summary>分店当地的今天。</summary>
    public required DateOnly Today { get; init; }

    /// <summary>库存算到哪一天；空 = 刚启用，整店还没算完，可以先盘，但要等算完才能核对和提交。</summary>
    public DateOnly? StockDate { get; init; }
    public bool CanCount { get; init; }

    /// <summary>能不能增删改区域：能盘点的人，或管理分店库存的人。</summary>
    public bool CanEditAreas { get; init; }

    /// <summary>能不能改「差得多」的门槛。</summary>
    public bool CanEditThresholds { get; init; }

    /// <summary>停用的也在里面（IsActive=false），排在最后。</summary>
    public IReadOnlyList<StocktakeAreaDto> Areas { get; init; } = [];

    /// <summary>在用的区域几个、这个月盘过几个、超过 14 天没盘几个、从来没盘过几个。</summary>
    public int AreaCount { get; init; }
    public int CountedAreaCountThisMonth { get; init; }
    public int OverdueAreaCount { get; init; }
    public int NeverCountedAreaCount { get; init; }

    /// <summary>有库存数据的商品几个、其中盘过的几个（套装算一个，有一个子项盘过就算）。</summary>
    public int ProductCount { get; init; }
    public int CountedProductCount { get; init; }

    /// <summary>这个月提交的盘点单，盘盈、盘亏各合计几件（都是正数）。</summary>
    public decimal OverQuantityThisMonth { get; init; }
    public decimal ShortQuantityThisMonth { get; init; }

    /// <summary>「本店存放」的箱：不用数，录数量时自动加进去。</summary>
    public int StoredCartonCount { get; init; }
    public decimal StoredCartonQuantity { get; init; }
    public int PendingUnclaimedCount { get; init; }

    /// <summary>半年内卖过、但没有库存数据的商品：优先盘它们。</summary>
    public int UntrackedProductCount { get; init; }

    /// <summary>自己开了还没提交的单品盘点。</summary>
    public StocktakeOpenCountDto? OpenProductCount { get; init; }
}

public sealed record StocktakeAreaDto
{
    public required string AreaGuid { get; init; }
    public required string Name { get; init; }
    public int SortOrder { get; init; }
    public bool IsActive { get; init; }

    /// <summary>上次提交盘点是什么时候、盘了几个商品；没盘过为空。</summary>
    public DateTime? LastCountedAt { get; init; }
    public int? LastLineCount { get; init; }

    /// <summary>隔了几天没盘；没盘过为空。</summary>
    public int? DaysSinceCounted { get; init; }

    /// <summary>进行中的盘点单。</summary>
    public StocktakeOpenCountDto? OpenCount { get; init; }
}

public sealed record StocktakeOpenCountDto(string CountGuid, DateTime StartedAt, string CounterName, int LineCount);

public sealed class SaveStocktakeAreaRequest
{
    /// <summary>新增时必填；修改时不看。</summary>
    public string? StoreCode { get; set; }

    /// <summary>修改时不传 = 不改名。</summary>
    public string? Name { get; set; }

    /// <summary>修改时不传 = 不动；false = 停用。</summary>
    public bool? IsActive { get; set; }
}

public sealed class SortStocktakeAreasRequest
{
    public string? StoreCode { get; set; }

    /// <summary>按新的顺序列出区域；没列到的排在后面，原来的先后不变。</summary>
    public List<string>? AreaGuids { get; set; }
}

public sealed class StartStocktakeRequest
{
    public string? StoreCode { get; set; }

    /// <summary>不传 = 单品盘点：不分区域，扫一个改一个。</summary>
    public string? AreaGuid { get; set; }
}

public sealed class StocktakeCountQuery
{
    public string? StoreCode { get; set; }
    public string? AreaGuid { get; set; }

    /// <summary>in-progress / submitted / voided；不传 = 全部。</summary>
    public string? Status { get; set; }

    /// <summary>开始盘点的日期（分店当地）。</summary>
    public DateOnly? From { get; set; }
    public DateOnly? To { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

public sealed record StocktakeCountPageDto(IReadOnlyList<StocktakeCountSummaryDto> Items, int Total, int Page, int PageSize);

public sealed record StocktakeCountSummaryDto
{
    public required string CountGuid { get; init; }
    public required string StoreCode { get; init; }

    /// <summary>空 = 单品盘点。</summary>
    public string? AreaGuid { get; init; }
    public string? AreaName { get; init; }

    /// <summary>in-progress 进行中 / submitted 已提交 / voided 已作废。</summary>
    public required string Status { get; init; }
    public required DateTime StartedAt { get; init; }
    public required string CounterName { get; init; }
    public DateTime? SubmittedAt { get; init; }
    public string? SubmittedByName { get; init; }
    public DateTime? VoidedAt { get; init; }
    public string? VoidedByName { get; init; }
    public string? VoidReason { get; init; }

    /// <summary>盘了几个商品（套装一个子项算一个）。</summary>
    public int LineCount { get; init; }

    /// <summary>核对出来的合计；进行中的没有。提交过又作废的还留着当时的数。</summary>
    public StocktakeTotalsDto? Totals { get; init; }
}

public sealed record StocktakeTotalsDto
{
    public int MatchedCount { get; init; }
    public int OverCount { get; init; }
    public decimal OverQuantity { get; init; }
    public int ShortCount { get; init; }

    /// <summary>合计少了几件，正数。</summary>
    public decimal ShortQuantity { get; init; }

    /// <summary>盘点之前系统里没有库存数据的：没有可比的数，不算盘盈也不算盘亏。</summary>
    public int NoDataCount { get; init; }
    public int LargeCount { get; init; }
}

/// <summary>一张盘点单。</summary>
public sealed record StocktakeCountDto
{
    public required StocktakeCountSummaryDto Count { get; init; }
    public IReadOnlyList<StocktakeLineDto> Lines { get; init; } = [];

    /// <summary>
    /// 上次在这个区域盘到的商品（只列商品，不带上次的数量，免得照着填）。进行中的才有。
    /// 带着每个商品的全部码：手机断网时靠它在本机认码。
    /// </summary>
    public IReadOnlyList<StocktakeExpectedDto> Expected { get; init; } = [];
    public IReadOnlyList<StocktakeUnclaimedDto> Unclaimed { get; init; } = [];
}

/// <param name="SetCodeIds">套装上次盘到的是哪几个子项；不是套装的是空串一个。</param>
public sealed record StocktakeExpectedDto(StocktakeProductDto Product, IReadOnlyList<string> SetCodeIds);

public sealed record StocktakeProductDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }

    /// <summary>扫到这些码都是这个商品：主码、货号、商品编码；不是套装的还有每个多码。</summary>
    public IReadOnlyList<string> Codes { get; init; } = [];

    /// <summary>在几只「本店存放」的箱里、共几件，录数量时自动加进去。套装看各子项的，这里照装箱时记的，一整套算 1 件。</summary>
    public int StoredCartonCount { get; init; }
    public decimal StoredQuantity { get; init; }

    /// <summary>2 个及以上子项的套装才有：要选盘的是哪个子项。</summary>
    public IReadOnlyList<StocktakeChildDto> Children { get; init; } = [];
}

/// <param name="StoredQuantity">箱里这个子项有几件，录数量时自动加进去：装箱时分了子项的按子项，没分的按整套（每个子项各这么多）。</param>
public sealed record StocktakeChildDto(
    string SetCodeId, string? ItemNumber, string? Barcode, IReadOnlyList<string> Codes, int StoredCartonCount, decimal StoredQuantity);

/// <summary>扫到一个码是什么商品。不返回系统里的库存。</summary>
public sealed record StocktakeLookupDto
{
    /// <summary>
    /// found 认出来了（SetCodeId 是哪一格）/ choose-child 扫到套装主码，要选子项 / choose-product 一个码对应几个商品 /
    /// not-found 不认识，可以拍照记成待认领 / not-tracked 无码商品，不管库存。
    /// </summary>
    public required string Status { get; init; }
    public StocktakeProductDto? Product { get; init; }
    public string? SetCodeId { get; init; }

    /// <summary>扫到的是整箱的码：数量仍按件数填。</summary>
    public bool IsCaseCode { get; init; }

    /// <summary>choose-product 时有：几个商品里选一个。</summary>
    public IReadOnlyList<StocktakeProductDto> Candidates { get; init; } = [];

    /// <summary>这个商品在这张单里已经录过的行。</summary>
    public IReadOnlyList<StocktakeLineDto> Lines { get; init; } = [];
}

/// <summary>这一格今天卖过几件（按收银小票）：「今天 14:20 卖过 1 件，盘点之前卖的不用管」。</summary>
/// <param name="Quantity">退货抵掉之后的件数。</param>
public sealed record StocktakeSalesTodayDto(decimal Quantity, DateTime? LastSoldAt);

public sealed class SaveStocktakeEntriesRequest
{
    /// <summary>一次最多 100 条。断网时攒下的分几次传。</summary>
    public List<StocktakeEntryRequest>? Entries { get; set; }
}

public sealed class StocktakeEntryRequest
{
    /// <summary>客户端每次录入生成一个；同一个编号只认第一次，重传多少遍都一样。</summary>
    public string? EntryId { get; set; }

    /// <summary>扫到的码；断网时认不出的商品只带它，由服务器来认。</summary>
    public string? Code { get; set; }

    /// <summary>认得出的带商品编码，套装再带子项编号；有它就不看 Code。</summary>
    public string? ProductCode { get; set; }
    public string? SetCodeId { get; set; }

    /// <summary>add 再加几件 / set 重数，以这次为准 / remove 扫错了，这一行不要。</summary>
    public string? Mode { get; set; }

    /// <summary>货架上的件数。</summary>
    public decimal Quantity { get; set; }

    /// <summary>箱里有几件：箱已经拆开摆出来了（填 0）、记录和实际对不上时由人填；不传 = 按打包记录自动算。</summary>
    public decimal? BoxQuantity { get; set; }

    /// <summary>多少秒之前录的：联网时是 0，断网补传时是录入到现在的秒数。用服务器的钟倒推，手机时间不准也没关系。</summary>
    public int SecondsAgo { get; set; }

    /// <summary>
    /// 在手机上这张单的哪一份草稿里录的。同一份草稿里谁先谁后只看 <see cref="Sequence"/>，倒推出来的时刻反过来也不算数：
    /// 录完到补传之间手机的钟可能被对准，先录的也可能在路上耽搁、后到。不报的只能按时刻排。
    /// </summary>
    public string? DraftId { get; set; }

    /// <summary>在那份草稿里的先后：越录越大，不一定连着。</summary>
    public int Sequence { get; set; }
}

public sealed record StocktakeEntriesResultDto(StocktakeCountSummaryDto Count, IReadOnlyList<StocktakeEntryResultDto> Results);

public sealed record StocktakeEntryResultDto
{
    public required string EntryId { get; init; }

    /// <summary>
    /// saved 记下了 / duplicate 以前就记过了：这两种才算存上。choose-child 要选子项 / choose-product 要选商品 / not-found 不认识 /
    /// not-tracked 不管库存 / invalid 数量不对之类，见 Message：没存上，由人处理后再传（编号可以不变）。
    /// closed 盘点单已经提交或作废，没有记进去，要重新盘。
    /// </summary>
    public required string Status { get; init; }
    public string? Message { get; init; }

    /// <summary>存上之后这一行的样子；remove 的没有。</summary>
    public StocktakeLineDto? Line { get; init; }

    /// <summary>choose-child 时有：是哪个套装、有哪些子项。</summary>
    public StocktakeProductDto? Product { get; init; }

    /// <summary>choose-product 时有。</summary>
    public IReadOnlyList<StocktakeProductDto> Candidates { get; init; } = [];
}

public sealed record StocktakeLineDto
{
    public required string LineGuid { get; init; }
    public required string ProductCode { get; init; }

    /// <summary>套装子项编号；不是套装为空串。</summary>
    public required string SetCodeId { get; init; }
    public string? ItemNumber { get; init; }

    /// <summary>套装子项的货号（没录货号的用条码）；不是套装为空。</summary>
    public string? ChildItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public decimal ShelfQuantity { get; init; }
    public decimal BoxQuantity { get; init; }
    public int BoxCount { get; init; }

    /// <summary>盘点时刻：之前卖的不管，之后卖的自动扣。</summary>
    public required DateTime CountedAt { get; init; }
    public string? CountedByName { get; init; }

    /// <summary>「上次盘到、这次没盘到」选了记 0 补出来的行。</summary>
    public bool IsZeroFill { get; init; }

    /// <summary>这个商品现在已经不能管库存了（删除了，或者套装改过子项），删掉这一行才能提交。</summary>
    public bool IsInvalid { get; init; }

    /// <summary>和系统比出来的结果；录数量时没有，核对和提交之后才有。</summary>
    public StocktakeLineResultDto? Result { get; init; }
}

public sealed record StocktakeLineResultDto
{
    /// <summary>其它区域上次盘到的、减掉其后卖的还剩几件。</summary>
    public decimal OtherAreaQuantity { get; init; }
    public IReadOnlyList<StocktakeOtherAreaDto> OtherAreas { get; init; } = [];

    /// <summary>实盘库存 = 货架 + 箱里 + 其它区域。</summary>
    public decimal CountedQuantity { get; init; }

    /// <summary>盘点那一刻系统里的库存；当时没有库存数据为空。</summary>
    public decimal? SystemQuantity { get; init; }

    /// <summary>counted / accumulated / predicted / none。</summary>
    public required string SystemSource { get; init; }

    /// <summary>系统里当时就是实盘数的话，是哪一次盘的。</summary>
    public DateTime? SystemCountedAt { get; init; }

    /// <summary>实盘 − 系统；没有可比的数为空。</summary>
    public decimal? Difference { get; init; }

    /// <summary>差得多，可以回去再数一遍。</summary>
    public bool IsLarge { get; init; }

    /// <summary>盘点那一刻照预测口径算的数。</summary>
    public decimal? PredictedQuantity { get; init; }
    public string? PredictedConfidence { get; init; }

    /// <summary>盘点当天、盘点之前卖的件数（已经不在货架上，不管）和之后卖的（会自动扣）。</summary>
    public decimal SoldBefore { get; init; }
    public decimal SoldAfter { get; init; }

    /// <summary>差异按进货价算多少钱；没录进货价、或没有权限看的为空。</summary>
    public decimal? DifferenceAmount { get; init; }
}

/// <param name="CountedQuantity">那次在那个区域盘到几件。</param>
/// <param name="SoldQuantity">之后卖了几件（从它里面扣的）。</param>
/// <param name="MovedQuantity">之后另外进出了几件：不知道放在哪个区域，没有算进来，不为 0 时提醒把那个区域也盘一下。</param>
public sealed record StocktakeOtherAreaDto(
    string AreaGuid, string? AreaName, DateTime CountedAt, decimal CountedQuantity, decimal SoldQuantity, decimal MovedQuantity, decimal Remaining);

/// <summary>提交前核对。</summary>
public sealed record StocktakeReviewDto
{
    public required StocktakeCountSummaryDto Count { get; init; }

    /// <summary>提交时原样带回：核对之后单子又改过的，要重新核对。</summary>
    public required string Version { get; init; }
    public required StocktakeTotalsDto Totals { get; init; }

    /// <summary>差得多的在前，其余按差异从大到小。</summary>
    public IReadOnlyList<StocktakeLineDto> Lines { get; init; } = [];

    /// <summary>上次在这个区域盘到、这次没盘到的：每个都要选「记 0」还是「保持不变」。</summary>
    public IReadOnlyList<StocktakeMissingDto> Missing { get; init; } = [];

    /// <summary>这张单里扫到的不认识的码，还没处理的几个。不影响提交。</summary>
    public int PendingUnclaimedCount { get; init; }
}

public sealed record StocktakeMissingDto
{
    public required string ProductCode { get; init; }
    public required string SetCodeId { get; init; }
    public string? ItemNumber { get; init; }
    public string? ChildItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }

    /// <summary>上次在这个区域什么时候盘的、盘到几件。</summary>
    public required DateTime LastCountedAt { get; init; }
    public decimal LastQuantity { get; init; }
}

public sealed class SubmitStocktakeRequest
{
    public string? Version { get; set; }
    public List<StocktakeMissingChoice>? Missing { get; set; }
}

public sealed class StocktakeMissingChoice
{
    public string? ProductCode { get; set; }
    public string? SetCodeId { get; set; }

    /// <summary>zero 没货了，记 0 / keep 没盘，保持不变。</summary>
    public string? Action { get; set; }
}

public sealed class VoidStocktakeRequest
{
    /// <summary>页面上看到的状态（in-progress / submitted）：和现在不一样的不作废，免得把同事刚提交的单当成没提交的丢掉。</summary>
    public string? Status { get; set; }
    public string? Reason { get; set; }
}

public sealed class CreateStocktakeUnclaimedRequest
{
    public string? EntryId { get; set; }
    public string? Code { get; set; }
    public decimal? Quantity { get; set; }
    public string? PhotoKey { get; set; }
    public string? Note { get; set; }
}

public sealed record StocktakeUnclaimedDto
{
    public required string UnclaimedGuid { get; init; }
    public required string CountGuid { get; init; }
    public string? EntryId { get; init; }
    public string? AreaName { get; init; }
    public required string Code { get; init; }
    public decimal? Quantity { get; init; }
    public string? PhotoUrl { get; init; }
    public string? Note { get; init; }

    /// <summary>pending 待认领 / claimed 已认领 / dismissed 不用处理。</summary>
    public required string Status { get; init; }
    public string? ClaimedProductCode { get; init; }
    public string? ClaimedSetCodeId { get; init; }
    public string? ClaimedItemNumber { get; init; }
    public string? ClaimedProductName { get; init; }
    public DateTime? ResolvedAt { get; init; }
    public string? ResolvedByName { get; init; }
    public required DateTime CreatedAt { get; init; }
    public string? CreatedByName { get; init; }
}

public sealed class StocktakeUnclaimedQuery
{
    public string? StoreCode { get; set; }

    /// <summary>pending / claimed / dismissed；不传 = 全部。</summary>
    public string? Status { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

public sealed record StocktakeUnclaimedPageDto(IReadOnlyList<StocktakeUnclaimedDto> Items, int Total, int Page, int PageSize);

public sealed class ResolveStocktakeUnclaimedRequest
{
    /// <summary>claim 认领到一个商品 / dismiss 不用处理。认领只是记下是什么商品，不改库存。</summary>
    public string? Action { get; set; }
    public string? ProductCode { get; set; }
    public string? SetCodeId { get; set; }
}

/// <summary>「差得多」的门槛：差到这么多件，或按进货价差到这么多钱。</summary>
/// <param name="IsDefault">这家店没改过，用的是默认值。</param>
public sealed record StocktakeThresholdsDto(string StoreCode, decimal LargeQuantity, decimal LargeAmount, bool IsDefault);

public sealed class SaveStocktakeThresholdsRequest
{
    public string? StoreCode { get; set; }

    /// <summary>空 = 用默认的 3 件。</summary>
    public decimal? LargeQuantity { get; set; }

    /// <summary>空 = 用默认的 $20。</summary>
    public decimal? LargeAmount { get; set; }
}
