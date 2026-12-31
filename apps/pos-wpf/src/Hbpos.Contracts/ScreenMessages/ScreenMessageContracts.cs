using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Contracts.ScreenMessages;

/// <summary>
/// 收银屏消息的接口数据结构：总部 / 店长在员工 App 里给门店收银设备发文字和图片，
/// 收银端（Windows 收银、大屏平板）轮询拉取并常驻显示，店员按住确认后回执。
/// 新增字段只能追加在末尾并带默认值，保证新旧客户端与服务端互相兼容。
/// </summary>
public sealed record PosScreenMessageImageDto(
    string Id,
    // 发送时由主后台签好的私有下载地址，有效期覆盖消息的显示截止时间；收银端直接下载，不带设备凭据。
    string Url,
    int? Width,
    int? Height,
    // 只有名单比对提醒才有：见 PosScreenMessageImageRoles。
    string? Role = null);

/// <summary>名单比对提醒里两张照片各是什么；收银端固定左边名单原始照片、右边当前抓拍照片。</summary>
public static class PosScreenMessageImageRoles
{
    public const string Reference = "reference";
    public const string Capture = "capture";
}

public static class PosScreenMessageKinds
{
    /// <summary>
    /// 名单比对提醒：带两张人脸照片，只能放内存、不能上客显，没人登录或正在收银时不显示照片。
    /// 只下发给在轮询参数 caps 里声明了同名能力的收银端，旧版收银端收不到。
    /// </summary>
    public const string FaceHit = "face-hit";
}

/// <summary>轮询参数 caps 里除消息种类之外的能力声明。</summary>
public static class PosScreenMessageCapabilities
{
    /// <summary>同一次轮询顺带返回待充气的气球预定；不声明的旧版收银端结果和指纹都不变。</summary>
    public const string BalloonBooking = "booking";
}

public sealed record PosScreenMessageDto(
    string Id,
    string Body,
    bool IsUrgent,
    string SenderName,
    // true = 发给本店全部收银设备；false = 只发给指定的几台（本机在其中）。只用于卡片上的说明文字。
    bool TargetAllDevices,
    DateTimeOffset CreatedAtUtc,
    DateTimeOffset ExpiresAtUtc,
    IReadOnlyList<PosScreenMessageImageDto> Images,
    // 空 = 普通消息；见 PosScreenMessageKinds。以下三项只有名单比对提醒才有。
    string? Kind = null,
    // 相似度 0–100，不等于是同一个人的概率。
    int? ScorePercent = null,
    DateTimeOffset? CapturedAtUtc = null);

/// <summary>
/// 待确认消息的轮询响应。Changed 为 false 表示客户端手里的指纹已是最新，不带 Messages；
/// 为 true 时 Messages 是本机当前应当显示的全部消息（最早的在前），不在列表里的要从屏幕上撤掉
/// （已被撤回、已过期，或「一台确认即可」的消息已被同店另一台确认）。
/// </summary>
public sealed record PosScreenMessageSyncDto(
    bool Changed,
    string Hash,
    IReadOnlyList<PosScreenMessageDto>? Messages,
    DateTimeOffset ServerTimeUtc,
    // 只有声明了 booking 能力才可能有值：本店过点的和未来 48 小时内的待充气预定，按取货时间从早到晚。
    // Changed 为 true 而这里是 null，表示预定这次没查到（不是没有预定）：收银端保留手里的，等下一轮。
    IReadOnlyList<BalloonBookingDto>? Bookings = null);

/// <summary>
/// 确认回执。收银员信息取本机当前登录的收银员，登录页（没人登录）确认时两项都为空。
/// MinimizeCount 是这条消息在本机被手动点「先收银」收起的次数。
/// </summary>
public sealed record PosScreenMessageAckRequest(
    string? CashierId,
    string? CashierName,
    int MinimizeCount = 0,
    string? AppVersion = null);

public sealed record PosScreenMessageAckResultDto(
    string Id,
    DateTimeOffset AckedAtUtc);
