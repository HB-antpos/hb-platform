using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using BlazorApp.Api.Models;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 查找设备 · 丢失模式的常量。方案 docs/plans/2026-12-06-android-device-agent-lost-mode.md，用户 12-06 拍板 10 项全按推荐。
/// 字符串取值与管家、Web、员工 App 一致，改名等于改接口。
/// </summary>
public static class DeviceAgentLostValues
{
    // 案件状态。OPEN 丢失中；RELEASING 已点「已找回」、等平板确认清掉 PIN；CLOSED 已结案。
    public const string StatusOpen = "OPEN";
    public const string StatusReleasing = "RELEASING";
    public const string StatusClosed = "CLOSED";

    // 标记理由。
    public const string ReasonStolen = "STOLEN";
    public const string ReasonMissing = "MISSING";
    /// <summary>员工未归还：只锁屏和留言，不高频定位、不能勾自动拍照（拍板第 10 条，等法务口径）。</summary>
    public const string ReasonNotReturned = "NOT_RETURNED";
    public const string ReasonOther = "OTHER";
    public static readonly string[] ReasonCodes = [ReasonStolen, ReasonMissing, ReasonNotReturned, ReasonOther];

    public const string FoundReasonFound = "FOUND";
    public const string FoundReasonMistaken = "MISTAKEN";
    public static readonly string[] FoundReasonCodes = [FoundReasonFound, FoundReasonMistaken];

    public const string AutoPhotoActionExtend = "extend";
    public const string AutoPhotoActionStop = "stop";

    // 不能标记的原因（设备 DTO 的 LostUnavailableReason，顺序即优先级）。
    public const string UnavailableRevoked = "REVOKED";
    public const string UnavailableAlreadyLost = "ALREADY_LOST";
    public const string UnavailableNotSupported = "NOT_SUPPORTED";
    public const string UnavailableNotInScope = "NOT_IN_SCOPE";

    public const string ConfirmBySerial = "SERIAL";
    public const string ConfirmByDeviceId = "DEVICE_ID";
    public const int ConfirmCodeLength = 4;

    public const int MinOtherNoteLength = 10;
    public const int MaxNoteLength = 200;
    public const int MaxMessageLength = 120;
    public const int MaxPhoneLength = 30;

    // 全屏页的大标题。再长就要缩到看不清，与管家的排版上限一致。
    public const int MaxTitleEnLength = 40;
    public const int MaxTitleZhLength = 20;

    public const int PinLength = 8;

    // ---- 高频定位（拍板第 4 条）。随策略下发，改这里就行，不用出管家安装包。
    public const int LocationIntervalSeconds = 120;
    public const int LowBatteryIntervalSeconds = 600;
    public const int LowBatteryPercent = 20;

    /// <summary>位置批量接口一次最多多少条，与管家的上限一致。</summary>
    public const int MaxLocationBatch = 100;

    /// <summary>批量接口的正文上限。100 条全填满约 40 KB。</summary>
    public const int MaxLocationBodyBytes = 64 * 1024;

    /// <summary>取到的时间离现在多近才算「当时就在这个网络上」：更旧的点是离线时攒的，上传时的公网 IP 说明不了当时在哪。</summary>
    public static readonly TimeSpan LivePointMaxAge = TimeSpan.FromMinutes(5);

    /// <summary>案件轨迹一次最多给多少点。</summary>
    public const int MaxCaseLocations = 5000;

    // ---- 重新联网
    /// <summary>
    /// 断开多久后再联系算「重新联网」。在线时唤醒通道每 25 秒一次、定位每 2 分钟一次，断了 10 分钟一定是真离线。
    /// </summary>
    public static readonly TimeSpan ReconnectAfter = TimeSpan.FromMinutes(10);

    /// <summary>
    /// 平板重启后还没解锁时用的阈值。那时唤醒通道和定位服务都不能跑，只剩 15 分钟一轮的同步；
    /// 还按 10 分钟算的话，每一轮同步都会被当成「重新联网」，一小时推一次。
    /// </summary>
    public static readonly TimeSpan ReconnectAfterWhileLocked = TimeSpan.FromMinutes(40);

    /// <summary>距上次写库不到这么久就不更新「最近联系」，免得唤醒通道每 25 秒写一次库。</summary>
    public static readonly TimeSpan ContactWriteInterval = TimeSpan.FromSeconds(60);

    /// <summary>平板在门店网络上、而且这么久之内联系过，就当它「很可能正在使用」，标记时要多勾一项。</summary>
    public static readonly TimeSpan LikelyInUseWithin = TimeSpan.FromMinutes(10);

    // ---- 自动拍照（拍板第 6 条）
    public static readonly TimeSpan AutoPhotoValidFor = TimeSpan.FromHours(72);
    public static readonly TimeSpan AutoPhotoMinInterval = TimeSpan.FromMinutes(60);

    /// <summary>自动拍照指令的「下达人」。不是任何人的登录名：名额、推送、保全都靠它认出是自动拍的。</summary>
    public const string AutoPhotoRequester = "lost-mode";

    /// <summary>自动拍照在照片审计流水里的理由代码。</summary>
    public const string AutoPhotoReasonCode = "LOST_MODE_AUTO";

    // 没拍的原因（AUTO_PHOTO_SKIPPED 的说明）。
    public const string SkipExpired = "EXPIRED";
    public const string SkipNotUnlocked = "NOT_UNLOCKED";
    public const string SkipInStore = "IN_STORE";
    public const string SkipRecent = "RECENT";
    public const string SkipCommandPending = "COMMAND_PENDING";
    public const string SkipStorage = "STORAGE";
    public const string SkipUnavailablePrefix = "UNAVAILABLE:";

    /// <summary>结案后，这个案件的位置和自动拍的照片再留多少天（拍板第 9 条）。</summary>
    public const int RetentionDaysAfterClose = 90;

    /// <summary>
    /// 「已找回」时下的清密码指令最长有效多久。比平时的 24 小时长得多：离线的平板可能过几天才回来，案件结案前它都得有效。
    /// </summary>
    public static readonly TimeSpan ReleaseCommandValidFor = TimeSpan.FromDays(30);

    public const int DefaultListDays = 90;
    public const int MaxListDays = 366;
    public const int MaxListItems = 200;
    public const int MaxEvents = 500;

    public const string CancelledByLostMode = "CANCELLED_BY_LOST_MODE";
    public const string CancelledByRelease = "CANCELLED_BY_RELEASE";
}

/// <summary>丢失案件的事件类型。</summary>
public static class DeviceAgentLostEventTypes
{
    public const string Marked = "MARKED";
    public const string PinApplied = "PIN_APPLIED";
    public const string PinFailed = "PIN_FAILED";
    public const string Locked = "LOCKED";
    public const string Edited = "EDITED";
    public const string Reconnected = "RECONNECTED";
    public const string Notified = "NOTIFIED";
    public const string AutoPhotoRequested = "AUTO_PHOTO_REQUESTED";
    public const string AutoPhotoSkipped = "AUTO_PHOTO_SKIPPED";
    public const string AutoPhotoExtended = "AUTO_PHOTO_EXTENDED";
    public const string AutoPhotoStopped = "AUTO_PHOTO_STOPPED";
    public const string PinViewed = "PIN_VIEWED";
    public const string Acknowledged = "ACKNOWLEDGED";
    public const string Found = "FOUND";
    public const string Released = "RELEASED";
    /// <summary>没等到平板确认，总部手动结案。说明里是操作人写的原因。</summary>
    public const string ForceClosed = "FORCE_CLOSED";
    public const string PinErased = "PIN_ERASED";
}

// -------------------------------------------------------------------- 平板端接口

/// <summary>
/// 下发给管家的丢失模式。每份策略都带；不在丢失中只写出 {"active": false}，其余字段为 null 不写出。
/// 管家只有看到明确的 active=false 才解除，缺了这一节或读不懂都维持现状，所以这里绝不能因为出错而少发或误发 false。
/// </summary>
public sealed class DeviceAgentWireLostMode
{
    public static readonly DeviceAgentWireLostMode Inactive = new() { Active = false };

    public bool Active { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? CaseId { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? Rev { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Message { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Phone { get; init; }

    /// <summary>全屏页的大标题（英 / 中）。没有全屏页的旧版管家不认识，直接忽略。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TitleEn { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TitleZh { get; init; }

    /// <summary>解锁 PIN 明文。只在平板确认「已设上」之前带，之后为 null 不写出。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Pin { get; init; }

    /// <summary>要不要高频定位。「员工未归还」为 false：只锁屏和留言。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? TrackLocation { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? LocationIntervalSeconds { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? LowBatteryIntervalSeconds { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? LowBatteryPercent { get; init; }
}

/// <summary>位置批量接口的回答：AckSeq 以内的平板可以删了；Active=false 时平板停掉高频定位（锁屏仍只看策略）。</summary>
public sealed record DeviceAgentLostLocationsResponse(long AckSeq, bool Active);

// -------------------------------------------------------------------- 管理端接口

public sealed class DeviceAgentLostPrecheckDto
{
    public bool CanMarkLost { get; init; }

    /// <summary>REVOKED / ALREADY_LOST / NOT_SUPPORTED / NOT_IN_SCOPE；能标记为 null。</summary>
    public string? UnavailableReason { get; init; }

    /// <summary>重置令牌生效、能远程设 PIN。false 时仍可标记，但锁不住，只能定位。</summary>
    public bool CanSetPin { get; init; }
    public DateTime? LastContactAtUtc { get; init; }

    /// <summary>STORE / AWAY / UNKNOWN。只给结论，不给 Wi-Fi 名与坐标。</summary>
    public string Network { get; init; } = DeviceAgentPhotoValues.NetworkUnknown;

    /// <summary>在门店网络上、而且 10 分钟内联系过：很可能正在使用，标记时要多勾一项。</summary>
    public bool LikelyInUse { get; init; }
    public string? KioskState { get; init; }

    /// <summary>这台平板在远程拍照的范围内，可以勾自动拍照。</summary>
    public bool AutoPhotoAvailable { get; init; }

    /// <summary>二次确认输什么的后 4 位：SERIAL 序列号 / DEVICE_ID 设备编号（平板没报序列号时）。</summary>
    public string ConfirmCodeSource { get; init; } = DeviceAgentLostValues.ConfirmBySerial;

    /// <summary>策略里设的丢失提示（缺的已补默认文字），标记时按理由预填电话和留言。</summary>
    public DeviceAgentLostNoticePolicy Notice { get; init; } = new();
}

public sealed class DeviceAgentMarkLostRequest
{
    public string? ReasonCode { get; init; }
    public string? ReasonNote { get; init; }
    public string? ContactPhone { get; init; }
    public string? Message { get; init; }
    public bool AutoPhoto { get; init; }

    /// <summary>勾自动拍照时的再次确认：平板很可能已不在员工手里，自动拍照只用于找回它。</summary>
    public bool AcknowledgedAutoPhoto { get; init; }
    public string? SerialLast4 { get; init; }

    /// <summary>「我知道平板会立刻锁上，门店不能再用它收银，直到总部解除」。</summary>
    public bool Acknowledged { get; init; }

    /// <summary>平板很可能正在使用时（预检的 LikelyInUse）要多勾的一项。</summary>
    public bool AcknowledgedInStore { get; init; }
}

public sealed class DeviceAgentEditLostCaseRequest
{
    public string? ContactPhone { get; init; }
    public string? Message { get; init; }
}

public sealed class DeviceAgentLostAutoPhotoRequest
{
    /// <summary>extend 续期 72 小时 / stop 停止。</summary>
    public string? Action { get; init; }

    /// <summary>续期时要再确认一次。</summary>
    public bool Acknowledged { get; init; }
}

public sealed class DeviceAgentLostFoundRequest
{
    /// <summary>FOUND 已找回 / MISTAKEN 误标。</summary>
    public string? ReasonCode { get; init; }
    public string? Note { get; init; }
}

public sealed class DeviceAgentLostForceCloseRequest
{
    /// <summary>为什么不等平板确认，必填，记进案件时间线。</summary>
    public string? Note { get; init; }

    /// <summary>「平板已经解锁，或者不再需要解锁」：结案会删掉 PIN，之后谁都看不到。</summary>
    public bool Acknowledged { get; init; }
}

/// <summary>设备列表里的案件摘要。没有开着的案件时设备 DTO 的 LostCase 为 null。</summary>
public sealed class DeviceAgentLostCaseSummaryDto
{
    public long CaseId { get; init; }

    /// <summary>OPEN / RELEASING。</summary>
    public string Status { get; init; } = string.Empty;
    public string ReasonCode { get; init; } = string.Empty;
    public DateTime MarkedAtUtc { get; init; }
    public DateTime? PinAppliedAtUtc { get; init; }
    public DateTime? LockedAtUtc { get; init; }
    public DateTime? LastContactAtUtc { get; init; }
    public DateTime? LastReconnectAtUtc { get; init; }
    public bool ReconnectUnacknowledged { get; init; }
    public bool AutoPhoto { get; init; }
    public DateTime? AutoPhotoUntilUtc { get; init; }
}

/// <summary>丢失案件。不含 PIN：PIN 只走要单独权限的接口。</summary>
public class DeviceAgentLostCaseDto
{
    public long CaseId { get; init; }
    public string DeviceId { get; init; } = string.Empty;
    public string? SerialNumber { get; init; }
    public string? Model { get; init; }

    /// <summary>标记时平板登记的门店。</summary>
    public string StoreCode { get; init; } = string.Empty;
    public string Status { get; init; } = string.Empty;
    public string ReasonCode { get; init; } = string.Empty;
    public string? ReasonNote { get; init; }
    public string ContactPhone { get; init; } = string.Empty;
    public string Message { get; init; } = string.Empty;
    public int Rev { get; init; }
    public bool TrackLocation { get; init; }

    /// <summary>库里还有 PIN 可看（结案后清掉）。</summary>
    public bool PinAvailable { get; init; }
    public DateTime? PinAppliedAtUtc { get; init; }
    public DateTime? LockedAtUtc { get; init; }
    public bool AutoPhoto { get; init; }
    public DateTime? AutoPhotoUntilUtc { get; init; }
    public DateTime? LastAutoPhotoAtUtc { get; init; }
    public DateTime? LastContactAtUtc { get; init; }
    public DateTime? LastReconnectAtUtc { get; init; }
    public int ReconnectCount { get; init; }
    public bool ReconnectUnacknowledged { get; init; }
    public string MarkedBy { get; init; } = string.Empty;
    public DateTime MarkedAtUtc { get; init; }
    public string? FoundBy { get; init; }
    public DateTime? FoundAtUtc { get; init; }
    public string? FoundReason { get; init; }
    public string? FoundNote { get; init; }
    public DateTime? ClosedAtUtc { get; init; }
    public DateTime? RetainUntilUtc { get; init; }
}

public sealed class DeviceAgentLostCaseDetailDto : DeviceAgentLostCaseDto
{
    /// <summary>平板最近一次心跳自己报的执行情况；心跳里没有这一节为 null。</summary>
    public DeviceAgentLostAgentStatusDto? Agent { get; set; }

    /// <summary>案件事件，新的在前，最多 500 条。</summary>
    public List<DeviceAgentLostEventDto> Events { get; set; } = new();
}

public sealed class DeviceAgentLostAgentStatusDto
{
    public string? State { get; init; }
    public long? CaseId { get; init; }
    public long? Rev { get; init; }
    public bool? UserUnlocked { get; init; }
    public bool? PinApplied { get; init; }
    public string? PinError { get; init; }
    public bool? LockInfoApplied { get; init; }
    public bool? KeyguardInLockTask { get; init; }
    public string? Service { get; init; }
    public long? IntervalSeconds { get; init; }
    public long? Queued { get; init; }
    public DateTime? OldestQueuedAtUtc { get; init; }
    public DateTime? LastFixAtUtc { get; init; }
    public bool? PinCleared { get; init; }

    /// <summary>这份状态是哪次心跳报的。</summary>
    public DateTime? ReportedAtUtc { get; init; }
}

public sealed class DeviceAgentLostEventDto
{
    public long Id { get; init; }
    public string EventType { get; init; } = string.Empty;
    public string Actor { get; init; } = string.Empty;
    public string? ClientIp { get; init; }
    public string? Detail { get; init; }
    public long? CommandId { get; init; }
    public DateTime AtUtc { get; init; }
}

public sealed record DeviceAgentLostPinDto(string Pin, DateTime? PinAppliedAtUtc);

/// <summary>一个案件的轨迹（新的在前，最多 5000 点）。坐标属于敏感信息，只走要「看位置」权限的接口。</summary>
public sealed class DeviceAgentLostLocationsDto
{
    public long CaseId { get; init; }
    public string DeviceId { get; init; } = string.Empty;
    public string StoreCode { get; init; } = string.Empty;
    public List<DeviceAgentLocationDto> Items { get; init; } = new();

    /// <summary>超过 5000 点，只给了最新的。</summary>
    public bool Truncated { get; init; }
}

// -------------------------------------------------------------------- 纯规则

/// <summary>心跳 lostMode 一节解析后的结果。平板报上来的一律当不可信输入，读不懂的字段为 null。</summary>
internal sealed record DeviceAgentLostReport(
    string? State,
    long? CaseId,
    long? Rev,
    bool? UserUnlocked,
    bool? PinApplied,
    string? PinError,
    bool? LockInfoApplied,
    bool? KeyguardInLockTask,
    DateTime? LockedAtUtc,
    string? Service,
    long? IntervalSeconds,
    long? Queued,
    DateTime? OldestQueuedAtUtc,
    DateTime? LastFixAtUtc,
    long? ReleasedCaseId,
    bool? PinCleared)
{
    public const string StateNone = "NONE";
    public const string StateActive = "ACTIVE";
}

/// <summary>批量接口里的一个位置点：序号 + 与心跳 location 一节同一套字段。</summary>
internal sealed record DeviceAgentLostPoint(long Seq, DeviceAgentReportedLocation Location);

/// <summary>标记丢失校验通过后的规范化内容。</summary>
internal sealed record DeviceAgentLostMark(string ReasonCode, string? ReasonNote, string ContactPhone, string Message);

/// <summary>
/// 策略正文 findDevice.lostNotice 一节的默认文字、保存校验与读取。
/// 默认文字与管家的 LostNoticeText、Web 和员工 App 的预填一致，改一处要四处一起改。
/// </summary>
internal static class DeviceAgentLostNoticeRules
{
    public static readonly DeviceAgentLostNoticeText DefaultLost = new()
    {
        TitleEn = "Lost tablet",
        TitleZh = "丢失的平板",
        Message = "This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。",
    };

    public static readonly DeviceAgentLostNoticeText DefaultNotReturned = new()
    {
        TitleEn = "Please call us",
        TitleZh = "请联系我们",
        Message = "This tablet belongs to the store. Please bring it back, or call the number below. 这是门店的平板，请送回或拨打下方电话。",
    };

    /// <summary>返回 (规整后的一节, null) 或 (null, 中文原因)。留空的文字补成默认，电话允许留空。</summary>
    public static (DeviceAgentLostNoticePolicy? Policy, string? Error) Normalize(DeviceAgentLostNoticePolicy? input)
    {
        var notice = OrDefault(input);
        if (notice.ContactPhone.Length > 0 && DeviceAgentLostRules.ValidatePhone(notice.ContactPhone).Problem is { } phoneProblem)
        {
            return (null, $"丢失提示：{phoneProblem}");
        }

        var error = TextProblem(notice.Lost, "丢失提示") ?? TextProblem(notice.NotReturned, "员工未归还提示");
        return error is null ? (notice, null) : (null, error);
    }

    /// <summary>去掉首尾空格，没有或留空的文字补成默认。读库、下发、预填都走这里，拿到的一节总是完整的。</summary>
    public static DeviceAgentLostNoticePolicy OrDefault(DeviceAgentLostNoticePolicy? stored) => new()
    {
        ContactPhone = stored?.ContactPhone?.Trim() ?? string.Empty,
        Lost = Fill(stored?.Lost, DefaultLost),
        NotReturned = Fill(stored?.NotReturned, DefaultNotReturned),
    };

    /// <summary>这个标记理由用哪一套文字。</summary>
    public static DeviceAgentLostNoticeText For(DeviceAgentLostNoticePolicy? stored, string reasonCode)
    {
        var notice = OrDefault(stored);
        return reasonCode == DeviceAgentLostValues.ReasonNotReturned ? notice.NotReturned : notice.Lost;
    }

    private static DeviceAgentLostNoticeText Fill(DeviceAgentLostNoticeText? text, DeviceAgentLostNoticeText fallback) => new()
    {
        TitleEn = OneLine(text?.TitleEn) ?? fallback.TitleEn,
        TitleZh = OneLine(text?.TitleZh) ?? fallback.TitleZh,
        Message = string.IsNullOrWhiteSpace(text?.Message) ? fallback.Message : text.Message.Trim(),
    };

    /// <summary>标题只占一行：换行和连续空格并成一个空格；空的返回 null。</summary>
    private static string? OneLine(string? text)
    {
        var line = string.Join(' ', (text ?? string.Empty).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return line.Length == 0 ? null : line;
    }

    private static string? TextProblem(DeviceAgentLostNoticeText text, string name)
    {
        if (text.TitleEn.Length > DeviceAgentLostValues.MaxTitleEnLength)
        {
            return $"{name}：英文标题最多 {DeviceAgentLostValues.MaxTitleEnLength} 个字符";
        }

        if (text.TitleZh.Length > DeviceAgentLostValues.MaxTitleZhLength)
        {
            return $"{name}：中文标题最多 {DeviceAgentLostValues.MaxTitleZhLength} 个字";
        }

        return DeviceAgentLostRules.ValidateMessage(text.Message).Problem is { } problem ? $"{name}：{problem}" : null;
    }
}

/// <summary>丢失模式的纯规则（解析、校验、PIN、判定），便于单测。</summary>
internal static partial class DeviceAgentLostRules
{
    // 澳洲号码：+61 / 0 开头的座机与手机、1300 / 1800、13 xx xx。先去掉空格、连字符、括号再比。
    [GeneratedRegex(@"^(?:(?:\+61|0)[2-478][0-9]{8}|1[38]00[0-9]{6}|13[0-9]{4})\z")]
    private static partial Regex PhonePattern();

    [GeneratedRegex("^[A-Z][A-Z_]{0,39}$")]
    private static partial Regex CodePattern();

    /// <summary>这个案件要不要高频定位：「员工未归还」不要（拍板第 10 条）。</summary>
    public static bool TracksLocation(DeviceAgentLostCase lostCase) =>
        lostCase.ReasonCode != DeviceAgentLostValues.ReasonNotReturned;

    public static bool IsOpenStatus(DeviceAgentLostCase? lostCase) =>
        lostCase is { Status: DeviceAgentLostValues.StatusOpen };

    /// <summary>
    /// 现在能不能标记丢失；能返回 null，否则返回原因。
    /// 「支不支持」看心跳里有没有 lostMode 一节：支持的管家每次都带，不在丢失中也带。
    /// </summary>
    public static string? UnavailableReason(
        DeviceAgentDevice device,
        DeviceAgentFindDevicePolicy? findDevice,
        JsonElement? heartbeat,
        bool hasOpenCase)
    {
        if (device.RevokedAtUtc is not null)
        {
            return DeviceAgentLostValues.UnavailableRevoked;
        }

        if (hasOpenCase)
        {
            return DeviceAgentLostValues.UnavailableAlreadyLost;
        }

        if (ParseReport(heartbeat) is null)
        {
            return DeviceAgentLostValues.UnavailableNotSupported;
        }

        return DeviceAgentService.IsFindDeviceInScope(findDevice, device.StoreCode)
            ? null
            : DeviceAgentLostValues.UnavailableNotInScope;
    }

    public static string UnavailableMessage(string reason) => reason switch
    {
        DeviceAgentLostValues.UnavailableRevoked => "这台设备已被吊销，不能标记丢失",
        DeviceAgentLostValues.UnavailableAlreadyLost => "这台平板已经在丢失模式中",
        DeviceAgentLostValues.UnavailableNotSupported => "平板上的管家版本太旧，还不支持丢失模式",
        DeviceAgentLostValues.UnavailableNotInScope => "策略的「查找设备」没有覆盖这台平板",
        _ => "这台平板现在不能标记丢失",
    };

    // ---------------------------------------------------------------- PIN

    /// <summary>生成 8 位数字 PIN，用密码学随机数；碰上弱码就重抽。</summary>
    public static string NewPin()
    {
        Span<char> digits = stackalloc char[DeviceAgentLostValues.PinLength];
        while (true)
        {
            for (var index = 0; index < digits.Length; index++)
            {
                digits[index] = (char)('0' + RandomNumberGenerator.GetInt32(10));
            }

            var pin = new string(digits);
            if (!IsWeakPin(pin))
            {
                return pin;
            }
        }
    }

    /// <summary>弱码：不同的数字少于 3 种（含全同、两个数字交替），或整串递增 / 递减（含 9 接 0，如 34567890）。</summary>
    public static bool IsWeakPin(string pin)
    {
        if (pin.Distinct().Count() < 3)
        {
            return true;
        }

        var ascending = true;
        var descending = true;
        for (var index = 1; index < pin.Length; index++)
        {
            var step = (pin[index] - pin[index - 1] + 10) % 10;
            ascending &= step == 1;
            descending &= step == 9;
        }

        return ascending || descending;
    }

    // ---------------------------------------------------------------- 校验

    /// <summary>二次确认输的是序列号后 4 位；平板没报序列号（或太短）时改用设备编号后 4 位。</summary>
    public static (string Source, string Code) ConfirmCode(DeviceAgentDevice device)
    {
        var serial = device.SerialNumber?.Trim();
        return serial is { Length: >= DeviceAgentLostValues.ConfirmCodeLength }
            ? (DeviceAgentLostValues.ConfirmBySerial, serial[^DeviceAgentLostValues.ConfirmCodeLength..])
            : (DeviceAgentLostValues.ConfirmByDeviceId, device.DeviceId[^DeviceAgentLostValues.ConfirmCodeLength..]);
    }

    /// <summary>锁屏上显示的电话：格式不对就锁住了也没人打得通，所以按澳洲号码校验。返回去掉首尾空格的原文。</summary>
    public static (string? Phone, string? Problem) ValidatePhone(string? input)
    {
        var phone = input?.Trim();
        if (string.IsNullOrEmpty(phone))
        {
            return (null, "请填写联系电话");
        }

        var digits = new string(phone.Where(character => character is not (' ' or '-' or '(' or ')')).ToArray());
        return phone.Length > DeviceAgentLostValues.MaxPhoneLength || !PhonePattern().IsMatch(digits)
            ? (null, "联系电话格式不对，请填澳洲的座机、手机或 13 / 1300 / 1800 号码")
            : (phone, null);
    }

    public static (string? Message, string? Problem) ValidateMessage(string? input)
    {
        var message = input?.Trim();
        if (string.IsNullOrEmpty(message))
        {
            return (null, "请填写锁屏留言");
        }

        return message.Length > DeviceAgentLostValues.MaxMessageLength
            ? (null, $"锁屏留言最多 {DeviceAgentLostValues.MaxMessageLength} 个字")
            : (message, null);
    }

    /// <summary>
    /// 校验标记丢失的请求（防误标，拍板第 8 条）：理由必选、「其它」要写说明、电话与留言、序列号后 4 位、知情勾选，
    /// 很可能正在使用时多勾一项，勾自动拍照时再确认一句、且「员工未归还」不能勾。
    /// </summary>
    public static (DeviceAgentLostMark? Mark, string? Problem) ValidateMark(
        DeviceAgentMarkLostRequest? request,
        DeviceAgentDevice device,
        bool likelyInUse)
    {
        if (request is null)
        {
            return (null, "缺少请求正文");
        }

        var reason = request.ReasonCode?.Trim();
        if (reason is null || !DeviceAgentLostValues.ReasonCodes.Contains(reason, StringComparer.Ordinal))
        {
            return (null, "请选择标记理由");
        }

        var note = string.IsNullOrWhiteSpace(request.ReasonNote) ? null : request.ReasonNote.Trim();
        if (note is { Length: > DeviceAgentLostValues.MaxNoteLength })
        {
            return (null, $"说明最多 {DeviceAgentLostValues.MaxNoteLength} 个字");
        }

        if (reason == DeviceAgentLostValues.ReasonOther && (note?.Length ?? 0) < DeviceAgentLostValues.MinOtherNoteLength)
        {
            return (null, $"选「其它」时说明至少 {DeviceAgentLostValues.MinOtherNoteLength} 个字");
        }

        var (phone, phoneProblem) = ValidatePhone(request.ContactPhone);
        if (phoneProblem is not null)
        {
            return (null, phoneProblem);
        }

        var (message, messageProblem) = ValidateMessage(request.Message);
        if (messageProblem is not null)
        {
            return (null, messageProblem);
        }

        var (source, code) = ConfirmCode(device);
        if (!string.Equals(request.SerialLast4?.Trim(), code, StringComparison.OrdinalIgnoreCase))
        {
            return (null, source == DeviceAgentLostValues.ConfirmBySerial ? "序列号后 4 位不对" : "设备编号后 4 位不对");
        }

        if (!request.Acknowledged)
        {
            return (null, "请先勾选「我知道平板会立刻锁上，门店不能再用它收银，直到总部解除」");
        }

        if (likelyInUse && !request.AcknowledgedInStore)
        {
            return (null, "这台平板此刻在门店网络上，很可能正在使用，请确认后再标记");
        }

        if (request.AutoPhoto)
        {
            if (reason == DeviceAgentLostValues.ReasonNotReturned)
            {
                return (null, "「员工未归还」不能开自动拍照");
            }

            if (!request.AcknowledgedAutoPhoto)
            {
                return (null, "请确认自动拍照只用于找回这台平板");
            }
        }

        return (new DeviceAgentLostMark(reason, note, phone!, message!), null);
    }

    // ---------------------------------------------------------------- 判定

    /// <summary>这一次联系算不算「重新联网」。lockedBefore：上一次心跳说平板重启后还没解锁，那时本来就 15 分钟才联系一次。</summary>
    public static bool IsReconnect(DateTime? lastContactAtUtc, bool lockedBefore, DateTime nowUtc) =>
        lastContactAtUtc is not { } last || nowUtc - last >= ReconnectThreshold(lockedBefore);

    public static TimeSpan ReconnectThreshold(bool lockedBefore) =>
        lockedBefore ? DeviceAgentLostValues.ReconnectAfterWhileLocked : DeviceAgentLostValues.ReconnectAfter;

    /// <summary>这次重新联网还没判过「要不要自动拍」。</summary>
    public static bool NeedsAutoPhotoCheck(DeviceAgentLostCase lostCase) =>
        IsOpenStatus(lostCase)
        && lostCase.AutoPhoto
        && lostCase.LastReconnectAtUtc is { } reconnectedAt
        && (lostCase.AutoPhotoCheckedAtUtc is not { } checkedAt || checkedAt < reconnectedAt);

    /// <summary>
    /// 管家唤醒通道带上来的 lostRev 该是什么：丢失中是「案件号.版本」，否则 0.0。
    /// 和管家报的不一样，就叫它立刻同步一轮。
    /// </summary>
    public static string ExpectedRev(DeviceAgentLostCase? lostCase) =>
        lostCase is { Status: DeviceAgentLostValues.StatusOpen }
            ? string.Create(CultureInfo.InvariantCulture, $"{lostCase.Id}.{lostCase.Rev}")
            : "0.0";

    /// <summary>旧版管家不带 lostRev（反正也不支持丢失模式），不叫它同步，免得每次等待都立刻返回。</summary>
    public static bool NeedsSync(string? reportedRev, DeviceAgentLostCase? lostCase) =>
        !string.IsNullOrWhiteSpace(reportedRev)
        && !string.Equals(reportedRev.Trim(), ExpectedRev(lostCase), StringComparison.Ordinal);

    /// <summary>
    /// 平板确认解除了吗（案件要在「等平板确认」状态）：平板说自己不在丢失中，并且
    /// 这个案件从没设上过 PIN，或者平板明确说本案的 PIN 已清掉。
    /// </summary>
    public static bool IsReleaseConfirmed(DeviceAgentLostCase lostCase, DeviceAgentLostReport report) =>
        lostCase.Status == DeviceAgentLostValues.StatusReleasing
        && report.State == DeviceAgentLostReport.StateNone
        && (lostCase.PinAppliedAtUtc is null || (report.ReleasedCaseId == lostCase.Id && report.PinCleared == true));

    // ---------------------------------------------------------------- 解析

    /// <summary>心跳里没有 lostMode 对象（旧版管家）时返回 null。</summary>
    public static DeviceAgentLostReport? ParseReport(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("lostMode", out var section)
            || section.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        return new DeviceAgentLostReport(
            State: ReadCode(section, "state"),
            CaseId: ReadLong(section, "caseId"),
            Rev: ReadLong(section, "rev"),
            UserUnlocked: ReadBool(section, "userUnlocked"),
            PinApplied: ReadBool(section, "pinApplied"),
            PinError: ReadCode(section, "pinError"),
            LockInfoApplied: ReadBool(section, "lockInfoApplied"),
            KeyguardInLockTask: ReadBool(section, "keyguardInLockTask"),
            LockedAtUtc: ReadEpochMs(section, "lockedAtMs"),
            Service: ReadCode(section, "service"),
            IntervalSeconds: ReadLong(section, "intervalSeconds"),
            Queued: ReadLong(section, "queued"),
            OldestQueuedAtUtc: ReadEpochMs(section, "oldestQueuedAtMs"),
            LastFixAtUtc: ReadEpochMs(section, "lastFixAtMs"),
            ReleasedCaseId: ReadLong(section, "releasedCaseId"),
            PinCleared: ReadBool(section, "pinCleared"));
    }

    /// <summary>
    /// 解析位置批量接口的正文。返回 (案件号, 位置点, 本批最大序号, 问题)。
    /// 有序号但内容读不懂的点照样计入最大序号：让平板删掉它，免得一个坏点卡住整条队列。
    /// </summary>
    public static (long CaseId, List<DeviceAgentLostPoint> Points, long MaxSeq, string? Problem) ParseLocations(JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object
            || ReadLong(body, "caseId") is not (long caseId and > 0)
            || !body.TryGetProperty("points", out var points)
            || points.ValueKind != JsonValueKind.Array)
        {
            return (0, [], 0, "正文必须带 caseId 和 points");
        }

        if (points.GetArrayLength() > DeviceAgentLostValues.MaxLocationBatch)
        {
            return (0, [], 0, $"一次最多 {DeviceAgentLostValues.MaxLocationBatch} 个位置");
        }

        var parsed = new Dictionary<long, DeviceAgentLostPoint>();
        long maxSeq = 0;
        foreach (var item in points.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object || ReadLong(item, "seq") is not (long seq and > 0))
            {
                continue;
            }

            maxSeq = Math.Max(maxSeq, seq);
            parsed.TryAdd(seq, new DeviceAgentLostPoint(seq, DeviceAgentLocationRules.ParseLostPoint(item)));
        }

        return (caseId, parsed.Values.OrderBy(item => item.Seq).ToList(), maxSeq, null);
    }

    /// <summary>这个点是不是「刚取的」：平板时钟可能快一点，所以两边都放 5 分钟。</summary>
    public static bool IsLivePoint(DeviceAgentReportedLocation location, DateTime nowUtc) =>
        location.CapturedAtUtc is { } capturedAt
        && (nowUtc - capturedAt).Duration() <= DeviceAgentLostValues.LivePointMaxAge;

    private static bool? ReadBool(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value)
            ? value.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => null,
            }
            : null;

    private static long? ReadLong(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt64(out var number)
            ? number
            : null;

    /// <summary>平板报的代码类字段只认大写字母加下划线，别的当没报：这些值会显示在管理端、写进事件流水。</summary>
    private static string? ReadCode(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.String
        && value.GetString()?.Trim() is { Length: > 0 } text
        && CodePattern().IsMatch(text)
            ? text
            : null;

    private static DateTime? ReadEpochMs(JsonElement source, string name) =>
        DeviceAgentLocationRules.ReadEpochMs(source, name);
}
