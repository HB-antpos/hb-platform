using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 查找设备 · 远程拍照第 1 期的常量。方案 docs/plans/2026-12-06-android-device-agent-remote-photo.md，用户 12-06 拍板 7 条全按推荐。
/// 字符串取值与管家 core/Photo.kt、Web、员工 App 一致，改名等于改接口。
/// </summary>
public static class DeviceAgentPhotoValues
{
    public const string LensFront = "front";
    public const string LensBack = "back";

    /// <summary>每台平板每 24 小时（按下达时间滚动，失败的也算）最多下几条 photo 指令。</summary>
    public const int QuotaLimit = 3;

    public static readonly TimeSpan QuotaWindow = TimeSpan.FromHours(24);

    /// <summary>photo 指令的有效期：和 locate 一样 30 分钟，拖得越久平板所处的场景越可能已经变了（拍板第 6 条）。</summary>
    public static readonly TimeSpan CommandValidFor = TimeSpan.FromMinutes(30);

    /// <summary>下发后多久内的照片还收：平板拍完没网，联网后补传，管家本机最多留 24 小时。</summary>
    public static readonly TimeSpan UploadAcceptWindow = TimeSpan.FromHours(24);

    /// <summary>照片默认保留天数（按收到时刻算），保全的不自动删（拍板第 3 条）。</summary>
    public const int RetentionDays = 30;

    /// <summary>单张照片的上限：管家保证长边 ≤1600、超过 600 KB 会再缩，每张单独一个请求，不超过 nginx 默认的 1 MB。</summary>
    public const int MaxUploadBytes = 600 * 1024;

    /// <summary>宽或高超过这个值一律拒收（管家只会给长边 ≤1600 的图）。</summary>
    public const int MaxDimension = 2048;

    public const int DefaultListDays = 30;
    public const int MaxListDays = 90;
    public const int MaxListGroups = 200;

    // 下指令的理由（拍板第 5 条：理由必填）。
    public const string ReasonNotFoundInStore = "NOT_FOUND_IN_STORE";
    public const string ReasonSuspectedStolen = "SUSPECTED_STOLEN";
    public const string ReasonOther = "OTHER";
    public static readonly string[] ReasonCodes = [ReasonNotFoundInStore, ReasonSuspectedStolen, ReasonOther];

    /// <summary>选「其它」时说明至少几个字。</summary>
    public const int MinOtherNoteLength = 10;
    public const int MaxNoteLength = 200;

    /// <summary>保全、取消保全、删除的理由至少几个字。</summary>
    public const int MinActionReasonLength = 4;

    // 审计事件。
    public const string EventRequested = "REQUESTED";
    public const string EventUploaded = "UPLOADED";
    public const string EventViewed = "VIEWED";
    public const string EventDownloaded = "DOWNLOADED";
    public const string EventHeld = "HELD";
    public const string EventUnheld = "UNHELD";
    public const string EventDeleted = "DELETED";
    public const string EventPurged = "PURGED";

    // 照片状态（管理端列表）。
    public const string StateAvailable = "AVAILABLE";
    public const string StateDeleted = "DELETED";
    public const string StateExpired = "EXPIRED";

    // 不能拍的原因（设备 DTO 的 PhotoUnavailableReason）。
    public const string UnavailableRevoked = "REVOKED";
    public const string UnavailableNotInScope = "NOT_IN_SCOPE";
    public const string UnavailableNotReporting = "NOT_REPORTING";
    public const string UnavailablePermission = "PERMISSION_NOT_GRANTED";
    public const string UnavailableCameraDisabled = "CAMERA_DISABLED";
    public const string UnavailableNoCamera = "NO_CAMERA";

    // 拍照前的「平板在不在门店」提示。
    public const string NetworkStore = "STORE";
    public const string NetworkAway = "AWAY";
    public const string NetworkUnknown = "UNKNOWN";

    /// <summary>判断在不在门店时，门店「常用网络」按这家店所有平板最近几天的位置记录算。</summary>
    public static readonly TimeSpan StoreNetworkLookback = TimeSpan.FromDays(7);

    /// <summary>这台平板最新一条位置记录比这更旧，就不下结论（UNKNOWN）。</summary>
    public static readonly TimeSpan NetworkObservationMaxAge = TimeSpan.FromHours(2);

    /// <summary>平板上传、到期清理在审计流水里的操作人。</summary>
    public const string DeviceActor = "device-agent";
    public const string SystemActor = "system";

    /// <summary>一次每日任务最多清多少张（量很小，只是防止某天 COS 异常时一口气卡太久）。</summary>
    public const int MaxPurgePerRun = 500;

    // ---- 第 2 期：拍照审计明细 ----
    public const int AuditDefaultDays = 30;
    /// <summary>审计明细最多往前查一年（含闰年）；流水本身不自动清，年限等法务定。</summary>
    public const int AuditMaxDays = 366;
    public const int AuditDefaultPageSize = 50;
    public const int AuditMaxPageSize = 200;

    /// <summary>审计事件类型全集，查询时只认这几个。</summary>
    public static readonly string[] EventTypes =
    [
        EventRequested,
        EventUploaded,
        EventViewed,
        EventDownloaded,
        EventHeld,
        EventUnheld,
        EventDeleted,
        EventPurged,
    ];

    /// <summary>照片传回推送的幂等键：同一条指令只推一次（第一张到就推，第二张命中幂等键不再推）。</summary>
    public static string PhotoUploadedDedupeKey(long commandId) =>
        string.Create(CultureInfo.InvariantCulture, $"device-agent-photo:{commandId}");
}

/// <summary>心跳 camera 一节解析后的结果。平板报上来的一律当不可信输入。</summary>
internal sealed record DeviceAgentCameraStatus(
    string? Permission,
    bool HasFront,
    bool HasBack,
    bool DisabledByPolicy);

/// <summary>远程拍照的纯规则（解析、校验、JPEG 尺寸、在不在门店），便于单测。</summary>
internal static class DeviceAgentPhotoRules
{
    /// <summary>心跳里没有 camera 对象（旧版管家、拍照没开、平板没解锁）时返回 null。</summary>
    public static DeviceAgentCameraStatus? ParseCamera(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("camera", out var camera)
            || camera.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var permission = camera.TryGetProperty("permission", out var permissionElement)
            && permissionElement.ValueKind == JsonValueKind.String
                ? permissionElement.GetString()
                : null;
        var lenses = camera.TryGetProperty("lenses", out var lensesElement) && lensesElement.ValueKind == JsonValueKind.Object
            ? lensesElement
            : (JsonElement?)null;
        return new DeviceAgentCameraStatus(
            Permission: permission,
            HasFront: lenses is { } f && f.TryGetProperty("front", out var front) && front.ValueKind == JsonValueKind.True,
            HasBack: lenses is { } b && b.TryGetProperty("back", out var back) && back.ValueKind == JsonValueKind.True,
            DisabledByPolicy: camera.TryGetProperty("disabledByPolicy", out var disabled) && disabled.ValueKind == JsonValueKind.True);
    }

    /// <summary>
    /// 拍照对这台平板生效吗：查找设备覆盖它，并且拍照子开关也覆盖它（拍照要先只在 1042 试，所以有自己的门店范围）。
    /// </summary>
    public static bool IsPhotoInScope(DeviceAgentFindDevicePolicy? findDevice, string storeCode) =>
        DeviceAgentService.IsFindDeviceInScope(findDevice, storeCode)
        && findDevice!.Photo is { Enabled: true } photo
        && (photo.AllStores
            || (photo.StoreCodes ?? []).Any(code => string.Equals(code, storeCode, StringComparison.OrdinalIgnoreCase)));

    /// <summary>
    /// 现在能不能下 photo 指令；能下返回 null，否则返回原因（顺序即优先级）。
    /// 和管家前置检查的口径一致：下了注定失败的指令就在这里拦住，不留记录。
    /// </summary>
    public static string? UnavailableReason(
        DeviceAgentDevice device,
        DeviceAgentFindDevicePolicy? findDevice,
        JsonElement? heartbeat)
    {
        if (device.RevokedAtUtc is not null)
        {
            return DeviceAgentPhotoValues.UnavailableRevoked;
        }

        if (!IsPhotoInScope(findDevice, device.StoreCode))
        {
            return DeviceAgentPhotoValues.UnavailableNotInScope;
        }

        if (ParseCamera(heartbeat) is not { } camera)
        {
            return DeviceAgentPhotoValues.UnavailableNotReporting;
        }

        if (!string.Equals(camera.Permission, "GRANTED", StringComparison.Ordinal))
        {
            return DeviceAgentPhotoValues.UnavailablePermission;
        }

        if (camera.DisabledByPolicy)
        {
            return DeviceAgentPhotoValues.UnavailableCameraDisabled;
        }

        return camera.HasFront || camera.HasBack ? null : DeviceAgentPhotoValues.UnavailableNoCamera;
    }

    public static string UnavailableMessage(string reason) => reason switch
    {
        DeviceAgentPhotoValues.UnavailableRevoked => "这台设备已被吊销，无法下达指令",
        DeviceAgentPhotoValues.UnavailableNotInScope => "这台平板不在策略「查找设备 · 远程拍照」的范围内",
        DeviceAgentPhotoValues.UnavailableNotReporting =>
            "平板还没开始上报相机状态：管家版本太旧、还没同步到新策略，或者重启后还没解锁",
        DeviceAgentPhotoValues.UnavailablePermission => "平板上的管家没拿到相机权限（开通时可能选了不允许管理员代授传感器权限）",
        DeviceAgentPhotoValues.UnavailableCameraDisabled => "这台平板的相机被策略停用了",
        DeviceAgentPhotoValues.UnavailableNoCamera => "这台平板没有可用的摄像头",
        _ => "这台平板现在不能远程拍照",
    };

    /// <summary>
    /// 校验下指令的请求：理由必填（三选一）；选「其它」时说明去首尾空格后至少 10 个字；说明最多 200 字；必须勾选知情。
    /// 返回 (规范化后的理由代码, 规范化后的说明, 问题)。
    /// </summary>
    public static (string? ReasonCode, string? Note, string? Problem) ValidateRequest(DeviceAgentPhotoRequest? request)
    {
        if (request is null)
        {
            return (null, null, "缺少请求正文");
        }

        var reason = request.ReasonCode?.Trim();
        if (reason is null || !DeviceAgentPhotoValues.ReasonCodes.Contains(reason, StringComparer.Ordinal))
        {
            return (null, null, "请选择拍照理由");
        }

        var note = string.IsNullOrWhiteSpace(request.ReasonNote) ? null : request.ReasonNote.Trim();
        if (note is not null && note.Length > DeviceAgentPhotoValues.MaxNoteLength)
        {
            return (null, null, $"说明最多 {DeviceAgentPhotoValues.MaxNoteLength} 个字");
        }

        if (reason == DeviceAgentPhotoValues.ReasonOther && (note?.Length ?? 0) < DeviceAgentPhotoValues.MinOtherNoteLength)
        {
            return (null, null, $"选「其它」时说明至少 {DeviceAgentPhotoValues.MinOtherNoteLength} 个字");
        }

        if (request.Acknowledged != true)
        {
            return (null, null, "请先勾选「我知道照片可能拍到员工或顾客，只用于查找这台平板」");
        }

        return (reason, note, null);
    }

    /// <summary>保全、取消保全、删除的理由：去首尾空格后 4–200 字。</summary>
    public static (string? Reason, string? Problem) ValidateActionReason(DeviceAgentPhotoActionRequest? request)
    {
        var reason = request?.Reason?.Trim();
        if (string.IsNullOrEmpty(reason) || reason.Length < DeviceAgentPhotoValues.MinActionReasonLength)
        {
            return (null, $"请填写理由（至少 {DeviceAgentPhotoValues.MinActionReasonLength} 个字）");
        }

        return reason.Length > DeviceAgentPhotoValues.MaxNoteLength
            ? (null, $"理由最多 {DeviceAgentPhotoValues.MaxNoteLength} 个字")
            : (reason, null);
    }

    public static bool IsValidLens(string? lens) =>
        lens is DeviceAgentPhotoValues.LensFront or DeviceAgentPhotoValues.LensBack;

    /// <summary>
    /// 读 JPEG 的宽高：必须以 SOI（FF D8）开头，然后逐段跳过，直到遇到 SOF 段（C0–CF，除去 C4 DHT、C8 JPG、CC DAC）。
    /// 遇到 SOS / EOI 还没见到 SOF、段长度不对、越界都当不是合格的 JPEG。只读头部，不解码图像。
    /// </summary>
    public static (int Width, int Height)? ReadJpegSize(ReadOnlySpan<byte> data)
    {
        if (data.Length < 4 || data[0] != 0xFF || data[1] != 0xD8)
        {
            return null;
        }

        var index = 2;
        while (index < data.Length)
        {
            if (data[index] != 0xFF)
            {
                return null;
            }

            // 段之间允许任意个 0xFF 填充字节。
            while (index < data.Length && data[index] == 0xFF)
            {
                index++;
            }

            if (index >= data.Length)
            {
                return null;
            }

            var marker = data[index++];
            if (marker is 0xD8 or 0x01 or (>= 0xD0 and <= 0xD7))
            {
                // 没有长度的独立标记。
                continue;
            }

            if (marker is 0xD9 or 0xDA)
            {
                return null;
            }

            if (index + 2 > data.Length)
            {
                return null;
            }

            var length = (data[index] << 8) | data[index + 1];
            if (length < 2 || index + length > data.Length)
            {
                return null;
            }

            var isStartOfFrame = marker is >= 0xC0 and <= 0xCF and not 0xC4 and not 0xC8 and not 0xCC;
            if (isStartOfFrame)
            {
                if (length < 7)
                {
                    return null;
                }

                var height = (data[index + 3] << 8) | data[index + 4];
                var width = (data[index + 5] << 8) | data[index + 6];
                return width > 0 && height > 0 ? (width, height) : null;
            }

            index += length;
        }

        return null;
    }

    /// <summary>
    /// COS 对象键：device-agent/photos/{yyyy}/{MM}/{deviceId}/{commandId}-{lens}-{随机 8 位}.jpg。
    /// 加随机段，是为了即使有人知道指令编号，也猜不出对象键。
    /// </summary>
    public static string BuildObjectKey(string deviceId, long commandId, string lens, DateTime nowUtc)
    {
        Span<byte> random = stackalloc byte[4];
        RandomNumberGenerator.Fill(random);
        return $"device-agent/photos/{nowUtc:yyyy}/{nowUtc:MM}/{deviceId}/{commandId}-{lens}-{Convert.ToHexString(random).ToLowerInvariant()}.jpg";
    }

    /// <summary>平板记下的拍照时刻：粗筛到 2020–2100 年，且不晚于服务器现在 + 1 天（平板时钟快得离谱的当没有）。</summary>
    public static DateTime? ParseCapturedAt(string? header, DateTime nowUtc)
    {
        if (!long.TryParse(header, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var ms))
        {
            return null;
        }

        var min = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var max = new DateTimeOffset(DateTime.SpecifyKind(nowUtc, DateTimeKind.Utc).AddDays(1)).ToUnixTimeMilliseconds();
        return ms >= min && ms < max ? DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime : null;
    }

    /// <summary>
    /// 拍照前提示「平板在不在门店」。只给结论，不给坐标或 Wi-Fi 名（下拍照指令的人不一定有看位置的权限）。
    /// STORE：最新一条位置记录的 BSSID 或公网 IP 与这家店所有平板近 7 天最常见的一致；
    /// AWAY：两项都对不上；UNKNOWN：没有记录、记录太旧、门店没有可比的记录，或最新一条两项都没有。
    /// </summary>
    public static string NetworkHint(
        DeviceAgentLocation? latest,
        IReadOnlyCollection<DeviceAgentLocation> storeRows,
        DateTime nowUtc)
    {
        if (latest is null || nowUtc - latest.ReceivedAtUtc > DeviceAgentPhotoValues.NetworkObservationMaxAge)
        {
            return DeviceAgentPhotoValues.NetworkUnknown;
        }

        var storeBssid = MostCommon(storeRows.Select(row => row.WifiBssid));
        var storeIp = MostCommon(storeRows.Select(row => row.ClientIp));
        if (storeBssid is null && storeIp is null)
        {
            return DeviceAgentPhotoValues.NetworkUnknown;
        }

        if ((latest.WifiBssid is not null && string.Equals(latest.WifiBssid, storeBssid, StringComparison.Ordinal))
            || (latest.ClientIp is not null && string.Equals(latest.ClientIp, storeIp, StringComparison.Ordinal)))
        {
            return DeviceAgentPhotoValues.NetworkStore;
        }

        return latest.WifiBssid is null && latest.ClientIp is null
            ? DeviceAgentPhotoValues.NetworkUnknown
            : DeviceAgentPhotoValues.NetworkAway;
    }

    /// <summary>出现次数最多的非空值；并列时取字典序最小的，保证结果稳定。</summary>
    private static string? MostCommon(IEnumerable<string?> values) =>
        values
            .Where(value => !string.IsNullOrWhiteSpace(value))
            .GroupBy(value => value!, StringComparer.Ordinal)
            .OrderByDescending(group => group.Count())
            .ThenBy(group => group.Key, StringComparer.Ordinal)
            .Select(group => group.Key)
            .FirstOrDefault();

    /// <summary>
    /// 给管理端设备列表的心跳原文删掉 camera.lastCapture：列表只要「设备注册 · 看」，
    /// 拍照记录走要 ViewPhoto 的照片接口；能力字段（权限、镜头、停用、开关锁定、待传张数）保留。
    /// </summary>
    public static JsonElement? WithoutLastCapture(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("camera", out var camera)
            || camera.ValueKind != JsonValueKind.Object
            || !camera.TryGetProperty("lastCapture", out _))
        {
            return heartbeat;
        }

        var node = System.Text.Json.Nodes.JsonNode.Parse(root.GetRawText())!.AsObject();
        node["camera"]!.AsObject().Remove("lastCapture");
        using var document = JsonDocument.Parse(node.ToJsonString());
        return document.RootElement.Clone();
    }

    public static string Sha256Hex(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    /// <summary>
    /// 照片现在的状态：没删是 AVAILABLE；删了的看审计流水里有没有这张的 DELETED（手动删）区分 DELETED / EXPIRED。
    /// </summary>
    public static string StateOf(DeviceAgentPhoto photo, bool deletedManually) =>
        photo.PurgedAtUtc is null
            ? DeviceAgentPhotoValues.StateAvailable
            : deletedManually ? DeviceAgentPhotoValues.StateDeleted : DeviceAgentPhotoValues.StateExpired;
}

// ---------- 照片的私有存储 ----------

/// <summary>远程照片的存储。照片属于个人信息，只放私有对象，不发预签名地址，浏览器与平板都只经主后台存取。</summary>
public interface IDeviceAgentPhotoStore
{
    /// <summary>存储配好了没有。没配时主后台连拍照指令都不让下，免得平板白拍。</summary>
    bool IsConfigured { get; }
    Task<ApiResponse<string>> SaveAsync(string objectKey, byte[] bytes, CancellationToken cancellationToken = default);
    Task<ApiResponse<byte[]>> ReadAsync(string objectKey, CancellationToken cancellationToken = default);
    Task<ApiResponse<bool>> DeleteAsync(string objectKey, CancellationToken cancellationToken = default);
}

/// <summary>
/// 腾讯云 COS 私有对象。照「未成年员工签署原件」（CosEmployeeMinorDocumentStore）的做法：
/// 主后台服务端直接 PUT，x-cos-acl: private 参与签名（不依赖桶的默认可见性），Cache-Control: no-store。
/// </summary>
public sealed class CosDeviceAgentPhotoStore(TencentCloudUploadService storage, IHttpClientFactory clients) : IDeviceAgentPhotoStore
{
    public const string HttpClientName = "device-agent-photos";

    public bool IsConfigured => storage.HasRequiredConfiguration();

    public async Task<ApiResponse<string>> SaveAsync(string objectKey, byte[] bytes, CancellationToken cancellationToken = default)
    {
        if (!IsConfigured)
        {
            return ApiResponse<string>.Error("照片存储未配置", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }

        // 关键位置：显式 private ACL 必须参与 COS 请求签名，不能依赖桶的默认可见性。
        var headers = new Dictionary<string, string> { ["x-cos-acl"] = "private", ["Cache-Control"] = "no-store" };
        var signature = storage.GetDirectUploadSignature(objectKey, "image/jpeg", 300, headers);
        using var request = new HttpRequestMessage(HttpMethod.Put, signature.Url) { Content = new ByteArrayContent(bytes) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        foreach (var header in headers)
        {
            request.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }

        try
        {
            using var client = clients.CreateClient(HttpClientName);
            using var response = await client.SendAsync(request, cancellationToken);
            return response.IsSuccessStatusCode
                ? ApiResponse<string>.OK(objectKey)
                : ApiResponse<string>.Error("照片保存失败", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }
        catch (HttpRequestException)
        {
            return ApiResponse<string>.Error("照片保存失败", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return ApiResponse<string>.Error("照片保存超时", DeviceAgentErrorCodes.PhotoStorageUnavailable);
        }
    }

    public Task<ApiResponse<byte[]>> ReadAsync(string objectKey, CancellationToken cancellationToken = default) =>
        // 上限留到 1 MB：主后台只收 ≤600 KB 的照片，多出来的余量防的是 COS 返回头里长度不准。
        storage.DownloadObjectBytesAsync(objectKey, 1024 * 1024, cancellationToken);

    public Task<ApiResponse<bool>> DeleteAsync(string objectKey, CancellationToken cancellationToken = default) =>
        storage.DeleteObjectAsync(objectKey, cancellationToken);
}

// ---------- 接口形状（四端约定见方案「第 1 期实现记录」） ----------

/// <summary>下拍照指令。</summary>
public sealed class DeviceAgentPhotoRequest
{
    /// <summary>NOT_FOUND_IN_STORE / SUSPECTED_STOLEN / OTHER。</summary>
    public string? ReasonCode { get; set; }

    /// <summary>说明；选 OTHER 时至少 10 个字，任何时候最多 200 字。</summary>
    public string? ReasonNote { get; set; }

    /// <summary>勾选了「我知道照片可能拍到员工或顾客，只用于查找这台平板」。</summary>
    public bool? Acknowledged { get; set; }
}

/// <summary>保全、取消保全、删除的理由。</summary>
public sealed class DeviceAgentPhotoActionRequest
{
    public string? Reason { get; set; }
}

/// <summary>拍照前查一下：能不能拍、还剩几次、平板在不在门店。</summary>
public sealed class DeviceAgentPhotoPrecheckDto
{
    public bool CanTakePhoto { get; init; }
    public string? UnavailableReason { get; init; }
    public int QuotaLimit { get; init; } = DeviceAgentPhotoValues.QuotaLimit;
    public int QuotaRemaining { get; init; }

    /// <summary>计入次数的最早一条过了 24 小时的时刻（之后多一次）；一条都没计入为 null。</summary>
    public DateTime? QuotaNextSlotAtUtc { get; init; }

    /// <summary>已经有一条 photo 在等这台平板执行。</summary>
    public bool CommandPending { get; init; }

    /// <summary>STORE / AWAY / UNKNOWN。</summary>
    public string Network { get; init; } = DeviceAgentPhotoValues.NetworkUnknown;

    /// <summary>判断所依据的那条位置记录的收到时间；没有为 null。</summary>
    public DateTime? NetworkObservedAtUtc { get; init; }
}

/// <summary>平板上传一张照片的结果。</summary>
public sealed record DeviceAgentPhotoUploadResult(Guid PhotoId, bool Duplicate);

/// <summary>一张照片的元数据（不含字节）。</summary>
public sealed class DeviceAgentPhotoDto
{
    public Guid PhotoId { get; init; }
    public long CommandId { get; init; }
    public string Lens { get; init; } = string.Empty;
    public DateTime? CapturedAtUtc { get; init; }
    public DateTime ReceivedAtUtc { get; init; }
    public int Width { get; init; }
    public int Height { get; init; }
    public int Bytes { get; init; }
    public bool IsDark { get; init; }
    public DateTime ExpiresAtUtc { get; init; }
    public bool Held { get; init; }
    public string? HeldBy { get; init; }
    public DateTime? HeldAtUtc { get; init; }
    public string? HoldReason { get; init; }

    /// <summary>AVAILABLE / DELETED（手动删）/ EXPIRED（到期自动删）。</summary>
    public string State { get; init; } = DeviceAgentPhotoValues.StateAvailable;

    /// <summary>COS 对象删除的时间；没删为 null。</summary>
    public DateTime? RemovedAtUtc { get; init; }
}

/// <summary>一条 photo 指令和它拍到的照片。</summary>
public sealed class DeviceAgentPhotoGroupDto
{
    public long CommandId { get; init; }

    /// <summary>与 DeviceAgentCommandDto.Status 同一套取值。</summary>
    public string Status { get; init; } = string.Empty;
    public string? ResultDetail { get; init; }
    public string RequestedBy { get; init; } = string.Empty;
    public DateTime RequestedAtUtc { get; init; }
    public DateTime? FinishedAtUtc { get; init; }
    public DateTime ExpiresAtUtc { get; init; }

    /// <summary>下指令时这台平板登记的门店。</summary>
    public string StoreCode { get; init; } = string.Empty;
    public string? ReasonCode { get; init; }
    public string? ReasonNote { get; init; }

    /// <summary>这组照片被看 + 下载的次数。</summary>
    public int ViewCount { get; init; }

    /// <summary>看过或下载过的人（去重，按第一次看的先后）。</summary>
    public List<string> Viewers { get; init; } = new();
    public List<DeviceAgentPhotoDto> Photos { get; init; } = new();
}

public sealed class DeviceAgentPhotoListDto
{
    public string DeviceId { get; init; } = string.Empty;
    public string StoreCode { get; init; } = string.Empty;
    public int RetentionDays { get; init; } = DeviceAgentPhotoValues.RetentionDays;
    public List<DeviceAgentPhotoGroupDto> Groups { get; init; } = new();
}

/// <summary>取图的结果：字节与下载时的文件名。</summary>
public sealed record DeviceAgentPhotoContent(byte[] Bytes, string FileName);

/// <summary>每日任务清理到期照片的结果。</summary>
public sealed record DeviceAgentPhotoPurgeResult(int Purged, int Failed);

/// <summary>拍照审计明细的查询条件（第 2 期，<c>GET admin/photo-events</c>）。都可选，校验在服务里做。</summary>
public sealed class DeviceAgentPhotoEventQuery
{
    /// <summary>往前查几天，1–366，默认 30。</summary>
    public int? Days { get; set; }
    public string? StoreCode { get; set; }
    public string? DeviceId { get; set; }
    /// <summary>REQUESTED / UPLOADED / VIEWED / DOWNLOADED / HELD / UNHELD / DELETED / PURGED 之一（不分大小写）。</summary>
    public string? EventType { get; set; }
    /// <summary>操作人登录名，精确匹配、不分大小写。平板上传为 device-agent，到期清理为 system。</summary>
    public string? Actor { get; set; }
    public long? CommandId { get; set; }
    /// <summary>从 1 开始，默认 1。</summary>
    public int? Page { get; set; }
    /// <summary>1–200，默认 50。</summary>
    public int? PageSize { get; set; }
}

/// <summary>一条拍照审计事件。REQUESTED 没有对应照片，PhotoId / Lens 为 null。</summary>
public sealed class DeviceAgentPhotoEventDto
{
    public long Id { get; init; }
    public DateTime AtUtc { get; init; }
    public string EventType { get; init; } = string.Empty;
    public string Actor { get; init; } = string.Empty;
    public string? ClientIp { get; init; }
    public long CommandId { get; init; }
    /// <summary>设备行找不到时为空字符串（吊销的平板设备行仍在，照样能查）。</summary>
    public string DeviceId { get; init; } = string.Empty;
    /// <summary>平板序列号（如 HA2PLL59），店里和各端列表都用它称呼平板；设备行找不到或没上报时为 null。</summary>
    public string? SerialNumber { get; init; }
    public string StoreCode { get; init; } = string.Empty;
    public string? ReasonCode { get; init; }
    /// <summary>REQUESTED：下指令时填的说明；UPLOADED：「宽x高 字节B[ dark]」；HELD / UNHELD / DELETED：当时填的理由；其余为 null。</summary>
    public string? Detail { get; init; }
    public Guid? PhotoId { get; init; }
    public string? Lens { get; init; }
}

/// <summary>拍照审计明细的一页：新的在前。</summary>
public sealed class DeviceAgentPhotoEventPageDto
{
    public int Days { get; init; }
    public int Page { get; init; }
    public int PageSize { get; init; }
    public int Total { get; init; }
    public List<DeviceAgentPhotoEventDto> Items { get; init; } = new();
}
