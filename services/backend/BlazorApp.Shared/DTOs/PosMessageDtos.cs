using System.Text.Json.Serialization;

namespace BlazorApp.Shared.DTOs;

// 收银屏消息：员工 App 管理接口的数据结构。路由前缀 api/react/v1/pos-messages。
// 全局 JSON 设置会省略值为 null 的字段；这里契约写明「可为 null」的字段都标了 JsonIgnoreCondition.Never，
// 保证字段始终出现在响应里（值为 null），客户端不用区分「没有这个字段」和「null」。
// 所有时间都是 UTC（序列化后带 Z）。

/// <summary>当前账号可以发消息的分店。</summary>
public sealed class PosMessageStoreDto
{
    public string StoreCode { get; set; } = string.Empty;
    public string StoreName { get; set; } = string.Empty;
}

/// <summary>一家分店的一台收银设备（Windows 收银、安卓平板、iPad；手持机不在范围内）。</summary>
public sealed class PosMessageDeviceDto
{
    /// <summary>设备编号，如 POS_1013_0256。</summary>
    public string DeviceCode { get; set; } = string.Empty;

    /// <summary>Windows / AndroidTablet / iPadOS。</summary>
    public string DeviceSystem { get; set; } = string.Empty;

    /// <summary>在线口径与「设备管理」页相同：在线标记为真且心跳没过期。</summary>
    public bool IsOnline { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? LastHeartbeatAt { get; set; }

    /// <summary>当前登录的收银员；设备不在线或没人登录时为 null。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? CurrentCashierName { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AppVersion { get; set; }

    /// <summary>收银程序是否支持本功能：7 天内轮询过消息接口。false 时 App 标「版本太旧，暂时收不到」。</summary>
    public bool Supported { get; set; }
}

public sealed class PosMessageUploadSignatureRequest
{
    public string? FileName { get; set; }

    /// <summary>image/jpeg、image/png 或 image/webp。</summary>
    public string? ContentType { get; set; }

    /// <summary>单张不超过 5 MiB。</summary>
    public long SizeBytes { get; set; }

    public int? Width { get; set; }
    public int? Height { get; set; }
}

/// <summary>客户端用 Method + Headers 把文件 PUT 到 UploadUrl，成功后发送时带上 ImageId。</summary>
public sealed class PosMessageUploadSignatureDto
{
    public string ImageId { get; set; } = string.Empty;
    public string UploadUrl { get; set; } = string.Empty;
    public string Method { get; set; } = "PUT";

    /// <summary>上传时必须原样带上的全部请求头（含 Content-Type）。</summary>
    public Dictionary<string, string> Headers { get; set; } = new();

    public DateTime ExpiresAtUtc { get; set; }
}

public sealed class SendPosMessageRequest
{
    /// <summary>客户端生成的 uuid，重复提交返回同一条消息。</summary>
    public string? ClientRequestId { get; set; }

    public string? StoreCode { get; set; }
    public bool TargetAllDevices { get; set; }

    /// <summary>TargetAllDevices = false 时 1–50 台，必须都是该店的收银设备。</summary>
    public List<string>? DeviceCodes { get; set; }

    /// <summary>trim 后 1–300 个字符。</summary>
    public string? Body { get; set; }

    public bool IsUrgent { get; set; }

    /// <summary>any = 一台确认即全店收起；each = 每台都要确认。</summary>
    public string? AckMode { get; set; }

    /// <summary>today = 该店当地今天 23:59:59；24h；untilRevoked = 7 天后。</summary>
    public string? Expiry { get; set; }

    /// <summary>0–3 张，必须是本人上传、还没用过的。</summary>
    public List<string>? ImageIds { get; set; }
}

public sealed class PosMessageImageDto
{
    public string Id { get; set; } = string.Empty;

    /// <summary>给 App 看的短时效签名地址（5 分钟），过期后重新拉列表或详情。</summary>
    public string Url { get; set; } = string.Empty;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public int? Width { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public int? Height { get; set; }
}

public sealed class PosMessageCountsDto
{
    /// <summary>目标设备数。</summary>
    public int Total { get; set; }

    /// <summary>自己按了确认的设备数。</summary>
    public int Acked { get; set; }

    /// <summary>已送达、没确认、也没被同店确认带走的设备数。</summary>
    public int Showing { get; set; }

    /// <summary>还没送达的设备数（离线或版本太旧）。</summary>
    public int Undelivered { get; set; }
}

public class PosMessageSummaryDto
{
    public string Id { get; set; } = string.Empty;
    public string StoreCode { get; set; } = string.Empty;
    public string StoreName { get; set; } = string.Empty;
    public bool TargetAllDevices { get; set; }

    /// <summary>TargetAllDevices = false 时的目标设备；发给全部设备时为空数组。</summary>
    public List<string> DeviceCodes { get; set; } = [];

    public string Body { get; set; } = string.Empty;
    public bool IsUrgent { get; set; }

    /// <summary>any / each。</summary>
    public string AckMode { get; set; } = string.Empty;

    public string SenderName { get; set; } = string.Empty;
    public DateTime CreatedAtUtc { get; set; }
    public DateTime ExpiresAtUtc { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? RevokedAtUtc { get; set; }

    /// <summary>
    /// active = 没撤回、没过期、还没「完成」；acked = any 模式已有一台确认，或 each 模式全部目标设备已确认；
    /// expired / revoked。判定顺序：revoked → acked → expired → active。
    /// </summary>
    public string Status { get; set; } = string.Empty;

    public List<PosMessageImageDto> Images { get; set; } = [];
    public PosMessageCountsDto Counts { get; set; } = new();
}

public sealed class PosMessageReceiptDto
{
    public string DeviceCode { get; set; } = string.Empty;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? DeviceSystem { get; set; }

    /// <summary>
    /// acked = 这台有人确认；dismissedByPeer = any 模式下同店别的设备已确认，这台已送达、随之收起；
    /// showing = 已送达、没确认（消息还有效时就是还在屏幕上）；undelivered = 还没送达（离线或版本太旧）。
    /// </summary>
    public string State { get; set; } = string.Empty;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? DeliveredAtUtc { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? AckedAtUtc { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AckedByCashierName { get; set; }

    /// <summary>这条消息在这台设备上被手动点「先收银」收起的次数。</summary>
    public int MinimizeCount { get; set; }

    public bool IsOnline { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? LastHeartbeatAt { get; set; }

    public bool Supported { get; set; }
}

public sealed class PosMessageDetailDto : PosMessageSummaryDto
{
    public List<PosMessageReceiptDto> Receipts { get; set; } = [];

    /// <summary>消息还是 active 且当前账号有发送权限时为 true。</summary>
    public bool CanRevoke { get; set; }
}

public sealed class PosMessageListDto
{
    public List<PosMessageSummaryDto> Items { get; set; } = [];
    public int Total { get; set; }
    public int Page { get; set; }
    public int PageSize { get; set; }
}
