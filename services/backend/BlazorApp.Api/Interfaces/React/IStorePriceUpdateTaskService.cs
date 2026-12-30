using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React;

/// <summary>改价发起人信息，冗余写入任务表供移动端与 Web 直接展示。</summary>
public sealed record PriceTaskInitiator(
    string Name,
    string Source,
    string? Reference = null,
    DateTime? OccurredAtUtc = null
);

/// <summary>分店价格被覆盖前的旧值（即货架标签上的价格）。必须在覆盖发生时采集，事后无法推断。</summary>
public sealed record StorePriceOverwrite(
    string StoreCode,
    string ProductCode,
    decimal? OldRetailPrice,
    decimal? OldDiscountRate
);

/// <summary>分店 + 商品，用来限定「允许新建任务」的组合。</summary>
public sealed record StorePriceTaskKey(string StoreCode, string ProductCode);

/// <summary>任务引擎眼里的「目标价」：零售价取仓库零售价（OEMPrice）优先、其次商品主档；折扣取建议折扣（null = 未设置，不比较）。</summary>
public sealed record StorePriceTarget(decimal? RetailPrice, decimal? DiscountRate);

/// <summary>某店某商品当前未完成的价格任务（预览用：形态与货架基准）。</summary>
public sealed record StorePendingPriceTask(
    string StoreCode,
    string ProductCode,
    string Kind,
    decimal? ShelfRetailPrice,
    decimal? ShelfDiscountRate
);

/// <summary>
/// 请求级（scoped）的通知汇总收集器：任务服务写入，controller 在响应前读取。
/// 这样改价链路上的方法签名都不需要为了"回传通知了几家店"而改动。
/// </summary>
public interface IPriceNotificationSummaryAccessor
{
    void Record(string storeCode, string productCode, PriceNotificationOutcome outcome);

    /// <summary>有任何评估发生过就返回汇总（可能全为 0，表示"未产生通知"）；从未评估过返回 null。</summary>
    PriceNotificationSummaryDto? GetSummary();
}

public enum PriceNotificationOutcome
{
    /// <summary>评估过但无需通知。</summary>
    None = 0,
    NeedsPriceUpdate = 1,
    LabelOnly = 2,
    Cancelled = 3,
    SkippedSpecial = 4,
}

public interface IStorePriceUpdateTaskService
{
    // ---------- 任务生成 ----------

    /// <summary>仓库零售价或建议折扣变化后，逐店比对并新建/刷新/取消任务。</summary>
    Task OnWarehousePriceChangedAsync(
        IReadOnlyCollection<string> productCodes,
        PriceTaskInitiator initiator,
        CancellationToken cancellationToken = default
    );

    /// <summary>分店价被覆盖（仓库自动下发、同步其它分店）后登记「待换标签」。须在覆盖写库之后调用。</summary>
    Task RecordStoreOverwritesAsync(
        IReadOnlyCollection<StorePriceOverwrite> overwrites,
        PriceTaskInitiator initiator,
        CancellationToken cancellationToken = default
    );

    /// <summary>
    /// 分店价已被改写但调用方选择「不创建价格和标签更改任务」：只按新价格刷新 / 取消这些商品已有的未完成任务，
    /// 不新建任何任务。须在改写写库之后调用。
    /// </summary>
    Task RefreshPendingForProductsAsync(
        IReadOnlyCollection<string> productCodes,
        PriceTaskInitiator initiator,
        CancellationToken cancellationToken = default
    );

    /// <summary>
    /// 商品管理「同步到分店」用：只评估 storeCodes 里的分店（未选中的分店不动、不发任务）。
    /// 已有未完成任务照常刷新 / 结束；只有 createKeys 里的组合才允许新建任务。
    /// overwrites 是被覆盖前的旧值（货架价），须在覆盖写库之后调用。任务表不可用时返回 null。
    /// </summary>
    Task<SyncProductsToStoresPriceTaskSummary?> EvaluateSelectedStoresAsync(
        IReadOnlyCollection<string> productCodes,
        IReadOnlyCollection<string> storeCodes,
        IReadOnlyCollection<StorePriceOverwrite> overwrites,
        IReadOnlyCollection<StorePriceTaskKey> createKeys,
        PriceTaskInitiator initiator,
        CancellationToken cancellationToken = default
    );

    /// <summary>读取商品的任务目标价（与任务比较同一口径），没有主档的商品不在结果里。</summary>
    Task<IReadOnlyDictionary<string, StorePriceTarget>> GetPriceTargetsAsync(
        IReadOnlyCollection<string> productCodes,
        CancellationToken cancellationToken = default
    );

    /// <summary>读取指定分店 × 商品的未完成任务；任务表不可用时返回 null。</summary>
    Task<IReadOnlyList<StorePendingPriceTask>?> GetPendingTasksAsync(
        IReadOnlyCollection<string> productCodes,
        IReadOnlyCollection<string> storeCodes,
        CancellationToken cancellationToken = default
    );

    /// <summary>用实时价格复核未完成任务（形态流转、自动取消）。storeCode 为空表示全部分店。</summary>
    Task<int> ReconcilePendingAsync(string? storeCode, CancellationToken cancellationToken = default);

    Task<int> PurgeExpiredAsync(CancellationToken cancellationToken = default);

    Task<PriceNotificationPreviewDto> PreviewAsync(
        string productCode,
        decimal? retailPrice,
        bool suggestedDiscountSpecified,
        decimal? suggestedDiscountRate,
        CancellationToken cancellationToken = default
    );

    // ---------- 建议折扣 ----------

    Task<IReadOnlyDictionary<string, decimal?>> GetSuggestedDiscountsAsync(
        IReadOnlyCollection<string> productCodes,
        CancellationToken cancellationToken = default
    );

    /// <summary>写入建议折扣；须在采集 after 快照之前调用，变更才会进入审计历史。返回值表示是否发生变化。</summary>
    Task<bool> SetSuggestedDiscountAsync(
        string productCode,
        decimal? suggestedDiscountRate,
        string updatedBy,
        CancellationToken cancellationToken = default
    );

    /// <summary>
    /// 批量设置建议折扣并走完整审计流程（快照 → 写入 → 记录历史），历史收口会同步生成分店通知。
    /// 返回实际发生变化的商品数。
    /// </summary>
    Task<int> SetSuggestedDiscountsWithHistoryAsync(
        IReadOnlyCollection<string> productCodes,
        decimal? suggestedDiscountRate,
        string updatedBy,
        string source,
        CancellationToken cancellationToken = default
    );

    // ---------- 移动端 ----------

    Task<StorePriceUpdateTaskPageDto> GetPageAsync(
        StorePriceUpdateTaskQueryDto query,
        IReadOnlyCollection<string>? accessibleStoreCodes,
        CancellationToken cancellationToken = default
    );

    Task<int> GetPendingCountAsync(
        string storeCode,
        CancellationToken cancellationToken = default
    );

    /// <summary>
    /// 按分店汇总未完成数量与超期数量（超期从任务首次发起起算）。
    /// accessibleStoreCodes 为 null 表示不限分店（管理员），否则只返回名单内的分店。
    /// 移动端每小时提醒、分店切换条、工作台角标、报表锁定都读这一份，避免逐店查询。
    /// </summary>
    Task<StorePriceUpdateTaskStoreSummaryListDto> GetStoreSummariesAsync(
        IReadOnlyCollection<string>? accessibleStoreCodes,
        CancellationToken cancellationToken = default
    );

    Task<StorePriceUpdateTaskBatchResultDto> ApplyAsync(
        ApplyStorePriceUpdateTasksRequestDto request,
        string updatedBy,
        string actorDisplayName,
        List<string>? accessibleStoreCodes,
        CancellationToken cancellationToken = default
    );

    Task<StorePriceUpdateTaskBatchResultDto> KeepStorePriceAsync(
        StorePriceUpdateTaskIdsRequestDto request,
        string actorDisplayName,
        CancellationToken cancellationToken = default
    );

    Task<StorePriceUpdateTaskBatchResultDto> MarkLabelsAsync(
        MarkStorePriceUpdateTaskLabelsRequestDto request,
        string actorDisplayName,
        CancellationToken cancellationToken = default
    );

    // ---------- Web 监控 ----------

    /// <summary>
    /// 手动撤销未完成任务：只把 Pending 改为 Cancelled（ManualCancel）并留痕，不改任何价格、不影响 HQ 同步；
    /// 并发安全（更新带 Status = Pending 条件，分店同时处理时先到先得）。
    /// </summary>
    Task<CancelStorePriceUpdateTasksResultDto> CancelAsync(
        CancelStorePriceUpdateTasksRequestDto request,
        string actorDisplayName,
        CancellationToken cancellationToken = default
    );

    /// <summary>
    /// 读取页面设置（任务超期天数）。设置表不存在或没有记录时返回配置默认值（IsCustomized=false），不会抛错。
    /// </summary>
    Task<StorePriceUpdateTaskSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// 保存页面设置。超天数范围（1～90）抛 <see cref="ArgumentOutOfRangeException"/>，设置表尚未创建抛
    /// <see cref="InvalidOperationException"/>（需先执行 --schema=migrate）。保存后缓存立即失效，
    /// 移动端锁定 / 红标与 Web 监控页下一次请求就按新天数计算；任务本身的创建时间不变，不会重新计时。
    /// </summary>
    Task<StorePriceUpdateTaskSettingsDto> UpdateSettingsAsync(
        UpdateStorePriceUpdateTaskSettingsRequestDto request,
        string actorDisplayName,
        CancellationToken cancellationToken = default
    );

    Task<StorePriceUpdateTaskSummaryDto> GetSummaryAsync(
        StorePriceUpdateTaskQueryDto query,
        CancellationToken cancellationToken = default
    );

    Task<List<StorePriceUpdateTaskStoreRowDto>> GetByStoreAsync(
        StorePriceUpdateTaskQueryDto query,
        CancellationToken cancellationToken = default
    );

    Task<StorePriceUpdateTaskProductPageDto> GetByProductAsync(
        StorePriceUpdateTaskQueryDto query,
        bool onlyIncomplete,
        CancellationToken cancellationToken = default
    );

    bool IsHqSyncEnabled { get; }
}
