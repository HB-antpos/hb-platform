using System.Text.RegularExpressions;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.PosMessages;

public static class PosMessageErrorCodes
{
    public const string InvalidRequest = "POS_MESSAGE_INVALID_REQUEST";
    public const string Forbidden = "POS_MESSAGE_FORBIDDEN";
    public const string NotFound = "POS_MESSAGE_NOT_FOUND";

    /// <summary>图片无效（不是本人上传、已被使用、已过期、没传成功、内容不是图片）。HTTP 400。</summary>
    public const string ImageInvalid = "POS_MESSAGE_IMAGE_INVALID";

    /// <summary>消息已经结束（已确认完成或已过期），没有可撤回的了。HTTP 400。</summary>
    public const string NotRevocable = "POS_MESSAGE_NOT_REVOCABLE";
}

public static class PosMessageAckModes
{
    /// <summary>一台确认即全店收起。</summary>
    public const string Any = "any";

    /// <summary>每台都要确认。</summary>
    public const string Each = "each";

    public static bool IsValid(string? value) => value is Any or Each;
}

public static class PosMessageExpiries
{
    /// <summary>该店当地今天 23:59:59。</summary>
    public const string Today = "today";

    public const string Hours24 = "24h";

    /// <summary>不主动过期，实际按 7 天封顶。</summary>
    public const string UntilRevoked = "untilRevoked";

    public static bool IsValid(string? value) => value is Today or Hours24 or UntilRevoked;
}

public static class PosMessageStatuses
{
    public const string Active = "active";
    public const string Acked = "acked";
    public const string Expired = "expired";
    public const string Revoked = "revoked";
}

public static class PosMessageReceiptStates
{
    public const string Acked = "acked";
    public const string DismissedByPeer = "dismissedByPeer";
    public const string Showing = "showing";
    public const string Undelivered = "undelivered";
}

/// <summary>收银屏消息的纯规则：收银设备的判定、截止时间、状态推导、图片对象键与校验。不碰数据库和网络。</summary>
internal static class PosMessageRules
{
    public const int MaxBodyLength = 300;
    public const int MaxImages = 3;
    public const int MaxTargetDevices = 50;
    public const int MaxClientRequestIdLength = 64;
    public const int MaxSenderNameLength = 100;

    /// <summary>「撤回前一直显示」的封顶时长。</summary>
    public static readonly TimeSpan UntilRevokedLifetime = TimeSpan.FromDays(7);

    /// <summary>给收银端的图片下载地址比消息截止时间多留 1 小时，避免快到期时收银机时钟略有偏差就下不到图。</summary>
    public static readonly TimeSpan DownloadUrlGrace = TimeSpan.FromHours(1);

    /// <summary>收银程序多久内轮询过消息接口才算「支持本功能」。</summary>
    public static readonly TimeSpan SupportedWindow = TimeSpan.FromDays(7);

    /// <summary>申请直传后多久内必须随消息发出（写消息、反复修改留足时间）。</summary>
    public static readonly TimeSpan UploadTicketLifetime = TimeSpan.FromHours(2);

    public const int UploadSignatureLifetimeSeconds = 900;

    /// <summary>给员工 App 列表 / 详情用的图片地址有效期（秒）。</summary>
    public const int AppImageUrlLifetimeSeconds = 900;

    public const int MaxPendingUploadsPerUser = 40;

    public const string ObjectKeyPrefix = "pos-messages/";

    /// <summary>直传时写进对象元数据的业务标记，发送时核对，防止拿别的业务的对象来冒充。</summary>
    public const string ObjectKind = "pos-message";

    private const string PosDeviceType = "POS";
    private const int EnabledDeviceStatus = 1;

    private static readonly Regex ClientRequestIdPattern = new("^[A-Za-z0-9_-]{1,64}$", RegexOptions.Compiled);

    private static readonly Dictionary<string, string> Extensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ["image/jpeg"] = ".jpg",
        ["image/png"] = ".png",
        ["image/webp"] = ".webp",
    };

    private static readonly string[] CashierSystems =
    [
        DeviceRegistrationDeviceSystems.Windows,
        DeviceRegistrationDeviceSystems.AndroidTablet,
        DeviceRegistrationDeviceSystems.IpadOs,
    ];

    public static bool IsValidClientRequestId(string? value) =>
        value is not null && ClientRequestIdPattern.IsMatch(value);

    /// <summary>
    /// 是不是系统生成的名单比对提醒。App 提交的幂等键不允许带冒号（见 <see cref="ClientRequestIdPattern"/>），
    /// 所以带「face-hit:」前缀的一定是系统生成的，人工发送冒充不了。
    /// </summary>
    public static bool IsFaceHitRequestId(string? value) =>
        value?.StartsWith(Features.FaceMatch.FaceHitAlerts.ClientRequestIdPrefix, StringComparison.Ordinal) == true;

    /// <summary>
    /// 收银设备的系统类型：Windows / AndroidTablet / iPadOS 原样返回（统一成标准大小写）；
    /// 手持机（Android / iOS）和其他系统返回 null。旧设备没记录系统时按 Windows 处理，与「设备管理」页的展示口径一致。
    /// </summary>
    public static string? NormalizeCashierSystem(string? deviceSystem)
    {
        var normalized = DeviceRegistrationDeviceSystems.NormalizeForDisplay(deviceSystem);
        return CashierSystems.FirstOrDefault(item => string.Equals(item, normalized, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// 是否算「收银设备」：已启用、设备类型为 POS、系统是 Windows / AndroidTablet / iPadOS。
    /// 设备类型这一条用来排除同一张登记表里的员工 App 设备（类型 Mobile，iPad 上装员工 App 时系统也是 iPadOS）。
    /// </summary>
    public static bool IsCashierDevice(int deviceStatus, string? deviceType, string? deviceSystem) =>
        deviceStatus == EnabledDeviceStatus
        && string.Equals(deviceType?.Trim(), PosDeviceType, StringComparison.OrdinalIgnoreCase)
        && NormalizeCashierSystem(deviceSystem) is not null;

    /// <summary>正文长度按 Unicode 字符（码位）数：一个表情算 1 个，客户端按 UTF-16 长度限 300 时一定不会被这里拒绝。</summary>
    public static int CountCharacters(string value) => value.EnumerateRunes().Count();

    /// <summary>
    /// 截止时间（UTC）。today = 门店当地今天 23:59:59（按门店时区，不用服务器或手机时区）；
    /// 24h = 24 小时后；untilRevoked = 7 天后。取值无效返回 null。
    /// </summary>
    public static DateTime? ComputeExpiresAtUtc(string? expiry, DateTime nowUtc, TimeZoneInfo storeTimeZone)
    {
        var now = DateTime.SpecifyKind(nowUtc, DateTimeKind.Utc);
        switch (expiry)
        {
            case PosMessageExpiries.Hours24:
                return now.AddHours(24);
            case PosMessageExpiries.UntilRevoked:
                return now.Add(UntilRevokedLifetime);
            case PosMessageExpiries.Today:
                var localDate = TimeZoneInfo.ConvertTimeFromUtc(now, storeTimeZone).Date;
                var endOfDay = EndOfLocalDayUtc(localDate, storeTimeZone);
                // 正好卡在当地 23:59:59 之后的那一秒内发送：算到第二天结束，不能发出一条一出生就过期的消息。
                return endOfDay > now ? endOfDay : EndOfLocalDayUtc(localDate.AddDays(1), storeTimeZone);
            default:
                return null;
        }
    }

    private static DateTime EndOfLocalDayUtc(DateTime localDate, TimeZoneInfo timeZone)
    {
        var local = DateTime.SpecifyKind(localDate.Date.AddDays(1).AddSeconds(-1), DateTimeKind.Unspecified);
        // 夏令时切换不会落在 23:59:59，这里只是防御：万一是不存在的本地时间，就往后挪到存在为止。
        while (timeZone.IsInvalidTime(local))
        {
            local = local.AddMinutes(30);
        }

        return TimeZoneInfo.ConvertTimeToUtc(local, timeZone);
    }

    /// <summary>目标设备是否已经「完成」：any 模式有一台确认即可；each 模式要全部目标设备都确认。</summary>
    public static bool IsCompleted(string ackMode, int totalTargets, int ackedTargets) =>
        ackMode == PosMessageAckModes.Any
            ? ackedTargets >= 1
            : totalTargets > 0 && ackedTargets >= totalTargets;

    /// <summary>
    /// 消息状态。判定顺序：撤回 → 已完成确认 → 过期 → 显示中。
    /// 已完成的消息过了截止时间仍算 acked；截止时间这一刻（ExpiresAtUtc == now）算过期，与收银端「ExpiresAtUtc &gt; now 才显示」一致。
    /// </summary>
    public static string ResolveStatus(PosScreenMessage message, int totalTargets, int ackedTargets, DateTime nowUtc)
    {
        if (message.RevokedAtUtc is not null)
        {
            return PosMessageStatuses.Revoked;
        }

        if (IsCompleted(message.AckMode, totalTargets, ackedTargets))
        {
            return PosMessageStatuses.Acked;
        }

        return message.ExpiresAtUtc <= nowUtc ? PosMessageStatuses.Expired : PosMessageStatuses.Active;
    }

    /// <summary>
    /// 单台设备的回执状态：自己确认过 = acked；any 模式下别的设备已确认、这台已送达 = dismissedByPeer；
    /// 已送达没确认 = showing；没有回执行 = undelivered（即使别的设备已确认，没送达的仍算没送达）。
    /// </summary>
    public static string ResolveReceiptState(string ackMode, PosScreenMessageReceipt? receipt, bool anyTargetAcked)
    {
        if (receipt is null)
        {
            return PosMessageReceiptStates.Undelivered;
        }

        if (receipt.AckedAtUtc is not null)
        {
            return PosMessageReceiptStates.Acked;
        }

        return ackMode == PosMessageAckModes.Any && anyTargetAcked
            ? PosMessageReceiptStates.DismissedByPeer
            : PosMessageReceiptStates.Showing;
    }

    // ───────────────────────── 图片 ─────────────────────────

    public static bool IsValidImage(string? contentType, long sizeBytes) =>
        StoreCashImageRules.IsValid(contentType, sizeBytes);

    /// <summary>对象键：pos-messages/{年月}/{图片 id}.{扩展名}，私有桶。</summary>
    public static string BuildObjectKey(DateTime utcNow, string imageId, string contentType) =>
        $"{ObjectKeyPrefix}{utcNow:yyyyMM}/{imageId.Replace("-", string.Empty, StringComparison.Ordinal)}{Extensions[contentType.Trim()]}";

    /// <summary>实际对象与申请时声明的一致：大小、类型、上传人、业务标记都对得上。</summary>
    public static bool MatchesMetadata(
        PosScreenMessageImage image,
        TencentCloudUploadService.CosObjectMetadata metadata
    ) =>
        metadata.ContentLength == image.SizeBytes
        && metadata.DeclaredFileSize == image.SizeBytes
        && string.Equals(metadata.ContentType?.Trim(), image.ContentType, StringComparison.OrdinalIgnoreCase)
        && string.Equals(metadata.DeclaredContentType?.Trim(), image.ContentType, StringComparison.OrdinalIgnoreCase)
        && string.Equals(metadata.Owner, image.UploadedBy, StringComparison.Ordinal)
        && string.Equals(metadata.Kind, ObjectKind, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// 校验内容确实是声明类型的图片（完整解码一次，规则与现金单据照片相同），通过后返回实际宽高；不是有效图片返回 null。
    /// 宽高以实际解码为准，不信客户端报的数。
    /// </summary>
    public static (int Width, int Height)? ReadImageSize(byte[] bytes, string contentType)
    {
        if (!StoreCashImageRules.MatchesImageContent(bytes, contentType))
        {
            return null;
        }

        // 和上面的校验用同一套受限解码器（UntrustedImage），不走 ImageSharp 的默认配置。
        var info = UntrustedImage.Identify(bytes);
        return info is null ? null : (info.Width, info.Height);
    }
}
