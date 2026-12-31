namespace Hbpos.Contracts.BalloonBookings;

/// <summary>
/// 气球充气预定：顾客付完款后在收银机上登记取货时间、姓名和电话，取货前全店收银机弹窗提醒。
/// WPF、大屏与 Hbpos.Api 必须使用同一份口径。新增字段只能追加在末尾并带默认值。
/// </summary>
public static class BalloonBookingContractConstants
{
    /// <summary>取货时间最早 30 分钟后；填表花了几分钟的，服务端放宽 5 分钟。</summary>
    public const int MinimumLeadMinutes = 30;
    public const int LeadToleranceMinutes = 5;

    /// <summary>取货时间最晚 14 天后。</summary>
    public const int MaximumLeadDays = 14;

    /// <summary>轮询只带「过点的和未来 48 小时内」的待充气预定，更远的不用现在就发给每台机器。</summary>
    public const int PendingHorizonHours = 48;

    /// <summary>已经过了取货时间的预定，一次最多延后 30 分钟。</summary>
    public const int MaximumOverdueSnoozeMinutes = 30;

    public const int MaximumCustomerNameLength = 40;
    public const int MaximumNoteLength = 80;
    public const int MaximumOrderNoLength = 64;
    public const int MaximumItems = 200;

    /// <summary>列表 / 搜索一次最多返回的条数。</summary>
    public const int MaximumSearchResults = 200;
}

/// <summary>预定的三种状态。</summary>
public static class BalloonBookingStatuses
{
    public const string Pending = "Pending";
    public const string Completed = "Completed";
    public const string Cancelled = "Cancelled";

    public static IReadOnlyList<string> All { get; } = [Pending, Completed, Cancelled];
}

/// <summary>取消原因。只取消预定，不退钱。</summary>
public static class BalloonBookingCancelReasons
{
    public const string CustomerDeclined = "CustomerDeclined";
    public const string WrongEntry = "WrongEntry";
    public const string Duplicate = "Duplicate";
    public const string Other = "Other";

    public static IReadOnlyList<string> All { get; } = [CustomerDeclined, WrongEntry, Duplicate, Other];
}

public static class BalloonBookingErrorCodes
{
    /// <summary>请求内容不合规（400）：姓名、电话、时间等，Message 里说明是哪一项。</summary>
    public const string Invalid = "BALLOON_BOOKING_INVALID";

    /// <summary>取货时间不在 30 分钟到 14 天之内（400）。</summary>
    public const string PickupTimeInvalid = "BALLOON_BOOKING_PICKUP_TIME_INVALID";

    /// <summary>延后到的时间不允许（400）：已经过去、取货前延过了取货时间，或过点后延得太久。</summary>
    public const string SnoozeTimeInvalid = "BALLOON_BOOKING_SNOOZE_TIME_INVALID";

    public const string NotFound = "BALLOON_BOOKING_NOT_FOUND";

    /// <summary>预定已被别的收银机处理过（409）：Data 里是最新状态。</summary>
    public const string Conflict = "BALLOON_BOOKING_CONFLICT";

    /// <summary>这张订单已经有一个没取消的预定（409）：Data 里是那一个。</summary>
    public const string OrderAlreadyBooked = "BALLOON_BOOKING_ORDER_ALREADY_BOOKED";
}

/// <summary>登记时的商品快照，只用于显示和打印。</summary>
public sealed record BalloonBookingItemDto(
    string ProductCode,
    string? ItemNumber,
    string Name,
    decimal Quantity,
    decimal? LineTotal = null);

public sealed record BalloonBookingDto(
    Guid BookingGuid,
    Guid OrderGuid,
    string OrderNo,
    DateTimeOffset PickupAtUtc,
    // 门店所在时区（IANA）：显示和打印都按它换算，不按收银机自己的时区。
    string TimeZoneId,
    // 取货 90 天后姓名和电话会被清空，清空后是空串。
    string CustomerName,
    string CustomerPhone,
    string? Note,
    IReadOnlyList<BalloonBookingItemDto> Items,
    decimal? OrderTotal,
    string Status,
    // 取货时间是什么时候定下来的（登记，或最近一次改时间）。各收银机据此算「哪几次提醒在定下来时已经错过」。
    DateTimeOffset ScheduledAtUtc,
    // 全店一起延后到什么时候；这之前原定的提醒都跳过。
    DateTimeOffset? SnoozedUntilUtc,
    string? CancelReason,
    // 每次改动加 1；操作时带上手里的 Revision，对不上说明别的收银机先处理了。
    int Revision,
    DateTimeOffset CreatedAtUtc,
    string CreatedByDeviceCode,
    string CreatedByCashierName,
    // 最近一次操作（已充好 / 延后 / 改时间 / 取消 / 恢复）是哪台机器、谁、什么时候。没有登录时收银员为空。
    DateTimeOffset UpdatedAtUtc,
    string UpdatedByDeviceCode,
    string? UpdatedByCashierName);

/// <summary>
/// 登记。BookingGuid 由收银机生成，重复提交返回第一次的结果。
/// RegisteredAtUtc 是店员点「确认」的时间：断网时先存本机，联网补传时「至少 30 分钟后」要按登记那一刻算。
/// </summary>
public sealed record BalloonBookingCreateRequest(
    Guid BookingGuid,
    Guid OrderGuid,
    string OrderNo,
    DateTimeOffset PickupAtUtc,
    string CustomerName,
    string CustomerPhone,
    string? Note,
    IReadOnlyList<BalloonBookingItemDto> Items,
    decimal? OrderTotal,
    DateTimeOffset RegisteredAtUtc,
    string CashierId,
    string CashierName);

/// <summary>
/// 「已充好」和「改回待充气」。ActionGuid 由收银机为每次点击生成：响应丢了重发时，
/// 服务端靠它认出「这一次其实已经成功了」，不会误报「已被别人处理」。
/// </summary>
public sealed record BalloonBookingActionRequest(
    Guid ActionGuid,
    int Revision,
    string? CashierId = null,
    string? CashierName = null);

/// <summary>延后。取货前不能延过取货时间；「下一次提醒」由收银机换算成具体时间再传。</summary>
public sealed record BalloonBookingSnoozeRequest(
    Guid ActionGuid,
    int Revision,
    DateTimeOffset SnoozedUntilUtc,
    string? CashierId = null,
    string? CashierName = null);

/// <summary>改取货时间：必须有收银员登录。</summary>
public sealed record BalloonBookingRescheduleRequest(
    Guid ActionGuid,
    int Revision,
    DateTimeOffset PickupAtUtc,
    string CashierId,
    string CashierName);

/// <summary>取消预定：必须有收银员登录。Reason 见 <see cref="BalloonBookingCancelReasons"/>。</summary>
public sealed record BalloonBookingCancelRequest(
    Guid ActionGuid,
    int Revision,
    string Reason,
    string CashierId,
    string CashierName);

/// <summary>补打登记：只留记录，不改预定，也不需要 Revision。</summary>
public sealed record BalloonBookingReprintRequest(
    Guid ActionGuid,
    string? CashierId = null,
    string? CashierName = null);

/// <summary>
/// 列表和搜索。用 POST 是有意的：关键字可能是顾客的姓名或电话，放进网址会留在访问日志里。
/// Keyword 匹配姓名、电话、订单号；条件都可不填，只看本店。
/// </summary>
public sealed record BalloonBookingSearchRequest(
    string? Status = null,
    DateTimeOffset? PickupFromUtc = null,
    DateTimeOffset? PickupToUtc = null,
    string? Keyword = null,
    Guid? OrderGuid = null,
    int? Limit = null);

/// <summary>待充气的按取货时间从早到晚，其余从晚到早。HasMore 表示还有没返回的。</summary>
public sealed record BalloonBookingListDto(
    IReadOnlyList<BalloonBookingDto> Bookings,
    bool HasMore,
    DateTimeOffset ServerTimeUtc);

/// <summary>
/// 充气商品清单（总部维护，全部门店共用）。订单里有其中任意一个商品，付款完成页才出现「充气预定」。
/// 用商品编码而不是货号：同一个货号可能属于好几家供应商。Changed 为 false 时不带 ProductCodes。
/// TimeZoneId 是本店时区（每次都带）：昆士兰和新州夏令时差 1 小时，收银机选取货时间要按门店的，不能按机器自己的。
/// </summary>
public sealed record BalloonInflationItemSyncDto(
    bool Changed,
    string Hash,
    IReadOnlyList<string>? ProductCodes,
    string? TimeZoneId = null);
