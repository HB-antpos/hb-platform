using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 开通码与本机凭据的生成和规范化。
/// 开通码可能要在平板上手敲（用 adb 开通的平板没有二维码参数），所以用 20 位去歧义字符
/// （没有 0/1/I/O，约 100 bit），显示时按 5 位一组加连字符；它一次性、限时、登记接口按 IP 限流。
/// </summary>
public static class DeviceAgentCredentials
{
    public const int EnrollmentTokenLength = 20;
    private const string EnrollmentTokenAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

    public static string NewEnrollmentToken()
    {
        Span<char> buffer = stackalloc char[EnrollmentTokenLength];
        for (var index = 0; index < buffer.Length; index++)
        {
            buffer[index] = EnrollmentTokenAlphabet[RandomNumberGenerator.GetInt32(EnrollmentTokenAlphabet.Length)];
        }

        return new string(buffer);
    }

    /// <summary>显示用：XXXXX-XXXXX-XXXXX-XXXXX。</summary>
    public static string FormatEnrollmentToken(string token) =>
        string.Join('-', Enumerable.Range(0, token.Length / 5).Select(group => token.Substring(group * 5, 5)));

    /// <summary>去掉连字符与空白、转大写；形状不对返回 null。</summary>
    public static string? NormalizeEnrollmentToken(string? input)
    {
        if (string.IsNullOrWhiteSpace(input) || input.Length > 64)
        {
            return null;
        }

        Span<char> buffer = stackalloc char[EnrollmentTokenLength];
        var length = 0;
        foreach (var raw in input)
        {
            if (raw == '-' || char.IsWhiteSpace(raw))
            {
                continue;
            }

            var character = char.ToUpperInvariant(raw);
            if (length == buffer.Length || !EnrollmentTokenAlphabet.Contains(character))
            {
                return null;
            }

            buffer[length++] = character;
        }

        return length == buffer.Length ? new string(buffer) : null;
    }

    public static string NewDeviceId() => Guid.NewGuid().ToString("N");

    /// <summary>本机凭据：32 字节随机数，URL 安全的 Base64（43 位）。</summary>
    public static string NewDeviceKey() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static bool IsDeviceIdShapeValid(string? deviceId) =>
        deviceId is { Length: 32 } && deviceId.All(character => character is (>= '0' and <= '9') or (>= 'a' and <= 'f'));
}

/// <summary>
/// 锁机的一次性应答码。平板离线时店员把桌面页上的 8 位口令报给总部，总部在 Web 上生成应答码，店员输入后进维护模式或解除锁机。
/// 两边共用的密钥就是库里的 KeyHash（本机凭据 UTF-8 的 SHA-256）：管家手里有凭据原文、自己算得出同一个值，
/// 所以不用新增任何密钥，平板也不用联网。算法与管家 core/UnlockCode 逐字节一致，改动等于改接口。
/// </summary>
public static class DeviceAgentKioskUnlock
{
    public const int ChallengeLength = 8;
    public const int CodeLength = 8;
    private const string ChallengeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private const string MessagePrefix = "hb-kiosk-unlock:v1:";

    /// <summary>去首尾空格、转大写；不是 8 个字母表内的字符返回 null。</summary>
    public static string? NormalizeChallenge(string? input)
    {
        var challenge = input?.Trim().ToUpperInvariant();
        return challenge is { Length: ChallengeLength } && challenge.All(ChallengeAlphabet.Contains)
            ? challenge
            : null;
    }

    public static bool IsKnownAction(string? action) =>
        action is not null && DeviceAgentKioskValues.UnlockActions.Contains(action, StringComparer.Ordinal);

    /// <summary>
    /// 应答码 = HMAC-SHA256(KeyHash 的 32 字节, "hb-kiosk-unlock:v1:" + 口令 + ":" + 动作)，
    /// 按 RFC 4226 的动态截断取 31 位整数，模 10^8 补零到 8 位。
    /// </summary>
    public static string ComputeCode(byte[] key, string challenge, string action)
    {
        var message = System.Text.Encoding.UTF8.GetBytes(MessagePrefix + challenge + ":" + action);
        var hash = HMACSHA256.HashData(key, message);
        var offset = hash[^1] & 0x0F;
        var binary = ((hash[offset] & 0x7F) << 24)
            | (hash[offset + 1] << 16)
            | (hash[offset + 2] << 8)
            | hash[offset + 3];
        return (binary % 100_000_000).ToString("D8", System.Globalization.CultureInfo.InvariantCulture);
    }
}

/// <summary>登记接口不带任何凭据，按来源 IP 限流，挡住对开通码的穷举。</summary>
public static class DeviceAgentRateLimits
{
    public const string EnrollPolicy = "device-agent-enroll";
    public const int PermitLimit = 10;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);

    /// <summary>远程照片上传：每台平板每分钟 10 次（一条指令只有前后两张，余量留给重试）。</summary>
    public const string PhotoUploadPolicy = "device-agent-photo-upload";
    public const int PhotoUploadPermitLimit = 10;
    public static readonly TimeSpan PhotoUploadWindow = TimeSpan.FromMinutes(1);

    /// <summary>丢失期间补传位置：每台平板每分钟 10 次。断网一天攒的几百条分几批传，正常在线时两分钟才一次。</summary>
    public const string LostLocationPolicy = "device-agent-lost-location";
    public const int LostLocationPermitLimit = 10;
    public static readonly TimeSpan LostLocationWindow = TimeSpan.FromMinutes(1);

    public static void Configure(RateLimiterOptions options)
    {
        options.AddPolicy(
            EnrollPolicy,
            context => RateLimitPartition.GetFixedWindowLimiter(ResolvePartitionKey(context), _ => CreateOptions()));
        options.AddPolicy(
            PhotoUploadPolicy,
            context => RateLimitPartition.GetFixedWindowLimiter(
                ResolvePhotoPartitionKey(context),
                _ => new FixedWindowRateLimiterOptions
                {
                    AutoReplenishment = true,
                    PermitLimit = PhotoUploadPermitLimit,
                    QueueLimit = 0,
                    QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
                    Window = PhotoUploadWindow,
                }));
        options.AddPolicy(
            LostLocationPolicy,
            context => RateLimitPartition.GetFixedWindowLimiter(
                ResolveLostLocationPartitionKey(context),
                _ => new FixedWindowRateLimiterOptions
                {
                    AutoReplenishment = true,
                    PermitLimit = LostLocationPermitLimit,
                    QueueLimit = 0,
                    QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
                    Window = LostLocationWindow,
                }));

        // 照片、丢失位置上传被限流回 429（管家见 429 留着下一轮重试）；别的策略照旧交给之前注册的处理。
        var previousOnRejected = options.OnRejected;
        options.OnRejected = async (context, cancellationToken) =>
        {
            if (context.HttpContext.GetEndpoint()?.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName
                is not (PhotoUploadPolicy or LostLocationPolicy))
            {
                if (previousOnRejected is not null)
                {
                    await previousOnRejected(context, cancellationToken);
                }

                return;
            }

            context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            context.HttpContext.Response.Headers.RetryAfter = "60";
            await context.HttpContext.Response.WriteAsJsonAsync(
                new { success = false, message = "上传过于频繁，请稍后再试", errorCode = "RATE_LIMITED" },
                cancellationToken);
        };
    }

    /// <summary>
    /// 照片上传按平板分区（请求头里的设备编号，限流在认证之前，所以只取形状合法的编号），
    /// 编号不合法的按来源 IP 分区，免得乱填编号绕开限流。
    /// </summary>
    public static string ResolvePhotoPartitionKey(HttpContext context) =>
        ResolveDevicePartitionKey(context, "device-agent-photo");

    /// <summary>丢失位置补传的分区：规则同照片，前缀不同，两边的次数互不占用。</summary>
    public static string ResolveLostLocationPartitionKey(HttpContext context) =>
        ResolveDevicePartitionKey(context, "device-agent-lost-location");

    private static string ResolveDevicePartitionKey(HttpContext context, string prefix)
    {
        var deviceId = context.Request.Headers["X-Device-Agent-Id"].ToString().Trim().ToLowerInvariant();
        return DeviceAgentCredentials.IsDeviceIdShapeValid(deviceId)
            ? $"{prefix}:{deviceId}"
            : $"{prefix}-{ResolvePartitionKey(context)}";
    }

    public static string ResolvePartitionKey(HttpContext context)
    {
        var resolver = context.RequestServices.GetService<IClientIpResolver>();
        var clientIp = resolver?.Resolve(context);
        if (string.IsNullOrWhiteSpace(clientIp))
        {
            clientIp = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        }

        return $"device-agent-ip:{clientIp}";
    }

    private static FixedWindowRateLimiterOptions CreateOptions() =>
        new()
        {
            AutoReplenishment = true,
            PermitLimit = PermitLimit,
            QueueLimit = 0,
            QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
            Window = Window,
        };
}

public sealed record DeviceAgentRustdeskArtifact(long VersionCode, string Sha256, string Path, string FileName, long SizeBytes);

/// <summary>公司版 RustDesk 安卓安装包从哪里来。单独抽出来是为了测试时不必搭整套远程维护服务。</summary>
public interface IDeviceAgentRustdeskArtifactProvider
{
    /// <summary>未配置或未通过就绪校验时返回 null。</summary>
    DeviceAgentRustdeskArtifact? Get();

    /// <summary>试点安装包：只给策略里的 RustDesk 试点门店。未配置或未通过就绪校验时返回 null。</summary>
    DeviceAgentRustdeskArtifact? GetPilot() => null;
}

/// <summary>
/// 直接复用远程维护已有的安卓安装包配置与就绪校验（功能开关、包名、签名指纹、文件大小与 SHA-256），
/// 不另配一份，也不另写一套校验——收银 App 引导安装和管家静默安装拿到的永远是同一个文件。
/// </summary>
public sealed class RemoteMaintenanceRustdeskArtifactProvider(
    RemoteMaintenanceService remoteMaintenance,
    IOptions<RemoteMaintenanceOptions> options) : IDeviceAgentRustdeskArtifactProvider
{
    public DeviceAgentRustdeskArtifact? Get() =>
        ToArtifact(
            remoteMaintenance.GetArtifactFile(RemoteMaintenanceService.AndroidRustdeskArtifactKind),
            options.Value.AndroidRustdeskArtifact);

    public DeviceAgentRustdeskArtifact? GetPilot() =>
        ToArtifact(remoteMaintenance.GetAndroidPilotArtifactFile(), options.Value.AndroidRustdeskPilotArtifact);

    private static DeviceAgentRustdeskArtifact? ToArtifact(
        RemoteMaintenanceResult<RemoteMaintenanceArtifactFile> file,
        RemoteMaintenanceAndroidArtifactOptions? configured)
    {
        if (!file.Success || file.Data is null || configured is null)
        {
            return null;
        }

        return new DeviceAgentRustdeskArtifact(
            configured.VersionCode,
            file.Data.Sha256.Trim().ToLowerInvariant(),
            file.Data.Path,
            file.Data.FileName,
            file.Data.SizeBytes);
    }
}

/// <summary>
/// 扫码开通：新平板（或恢复出厂后的平板）在开机向导欢迎页连点 6 次、扫 Web 上生成的二维码，
/// 系统按二维码里的地址下载管家、核对签名证书、把它设为设备所有者，再把附加参数交给管家去登记。
/// 这里只负责拼二维码内容，字段全是安卓的标准字段；用的是 2026-12-05 在联想上实测通过的那一组（不带 Wi-Fi，向导会让人自己选）。
/// </summary>
public static class DeviceAgentProvisioning
{
    /// <summary>写进二维码的设备管理员组件名，与管家清单里的一致，发出去之后不能改。</summary>
    public const string AdminComponent = DeviceAgentPackages.Agent + "/.AdminReceiver";

    /// <summary>管家正式包里写死的服务器地址；二维码里的下载地址必须是同一个站点。</summary>
    public const string PublicBaseUrl = "https://hotbargain.vip";

    /// <summary>开机向导下载管家用的匿名地址（控制器路由里的那一段）。</summary>
    public const string AnonymousDownloadRoute = "provisioning/agent.apk";
    public const string AnonymousDownloadUrl = PublicBaseUrl + "/api/device-agent/" + AnonymousDownloadRoute;

    /// <summary>
    /// 管家正式签名证书的 SHA-256（公开信息）。这张证书永远不能换，所以写死在这里；
    /// 与 apps/device-agent-android/scripts/release-apk-info.sh 里的是同一个值，有测试把两处锁在一起。
    /// </summary>
    public const string ReleaseCertificateSha256 = "7658bb33e263bcb86e67b1b6caa095aca1deaca303a0e9a14f4df407b6bcc664";

    // 二维码不是网页内容，不需要把 / 之类转义成 \u 形式；内容越短，二维码越好扫。
    private static readonly JsonSerializerOptions QrJsonOptions = new()
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>安卓要的校验值格式：证书 SHA-256 的原始字节做 URL 安全的 Base64，去掉末尾的等号。</summary>
    public static string SignatureChecksum { get; } =
        Convert.ToBase64String(Convert.FromHexString(ReleaseCertificateSha256))
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');

    /// <param name="plainToken">不带分隔符的 20 位开通码。</param>
    public static string BuildQrPayload(string plainToken, string storeCode) =>
        JsonSerializer.Serialize(
            new Dictionary<string, object>
            {
                ["android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME"] = AdminComponent,
                ["android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION"] = AnonymousDownloadUrl,
                ["android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM"] = SignatureChecksum,
                // 不写这一项的话，开通时系统会停用一批它认为「不必需」的自带应用。
                ["android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED"] = true,
                // 键名与管家 EnrollmentParams 读的一致。
                ["android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE"] = new Dictionary<string, string>
                {
                    ["enrollToken"] = plainToken,
                    ["storeCode"] = storeCode,
                },
            },
            QrJsonOptions);
}

public sealed class DeviceAgentOptions
{
    public const string SectionName = "DeviceAgent";

    /// <summary>安装包写相对路径时从这个目录找。</summary>
    public string? ArtifactRootPath { get; set; }

    /// <summary>
    /// 管家自己的安装包，给已经受管的平板升级管家用。可选：不配（或配得不完整、文件对不上）时
    /// 策略里不能启用管家自升级，其它功能不受影响。
    /// </summary>
    public DeviceAgentSelfArtifactOptions? AgentArtifact { get; set; }
}

public sealed class DeviceAgentSelfArtifactOptions
{
    /// <summary>APK 内的 versionCode，管家据此判断要不要升级。</summary>
    public long VersionCode { get; set; }
    public string FileName { get; set; } = string.Empty;
    public string Path { get; set; } = string.Empty;
    public string Sha256 { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
}

public sealed record DeviceAgentSelfArtifact(long VersionCode, string Sha256, string Path, string FileName, long SizeBytes);

/// <summary>管家自己的安装包从哪里来。抽成接口是为了测试时不必在磁盘上放真文件。</summary>
public interface IDeviceAgentSelfArtifactProvider
{
    /// <summary>未配置或未通过就绪校验时返回 null。</summary>
    DeviceAgentSelfArtifact? Get();
}

/// <summary>
/// 按配置读管家安装包，并核对文件确实是配置里说的那一个（大小与 SHA-256）。
/// 服务端不解析 APK：包名、版本号、签名证书由管家安装前自己核对（只接受与自己同一张证书签的包），
/// 这里把住的是「配置和磁盘上的文件对得上」，避免下发一个注定校验不过的策略。
/// </summary>
public sealed class ConfiguredDeviceAgentSelfArtifactProvider(IOptions<DeviceAgentOptions> options)
    : IDeviceAgentSelfArtifactProvider
{
    private readonly object _hashCacheLock = new();
    private string? _verifiedHashKey;

    public DeviceAgentSelfArtifact? Get()
    {
        var configured = options.Value.AgentArtifact;
        var sha256 = configured?.Sha256?.Trim() ?? string.Empty;
        var fileName = configured?.FileName?.Trim() ?? string.Empty;
        if (configured is null
            || configured.VersionCode <= 0
            || configured.SizeBytes <= 0
            || fileName.Length == 0
            || string.IsNullOrWhiteSpace(configured.Path)
            || sha256.Length != 64
            || !sha256.All(Uri.IsHexDigit))
        {
            return null;
        }

        var configuredPath = configured.Path.Trim();
        var path = Path.IsPathRooted(configuredPath)
            ? configuredPath
            : Path.Combine(options.Value.ArtifactRootPath ?? string.Empty, configuredPath);
        var info = new FileInfo(path);
        if (!info.Exists || info.Length != configured.SizeBytes)
        {
            return null;
        }

        // 整个文件的 SHA-256 只在文件或配置变了之后重算一次：取策略的请求每 15 分钟每台平板来一次。
        var cacheKey = string.Join('|', info.FullName, info.Length, info.LastWriteTimeUtc.Ticks, sha256.ToUpperInvariant());
        lock (_hashCacheLock)
        {
            if (!string.Equals(_verifiedHashKey, cacheKey, StringComparison.Ordinal))
            {
                string actual;
                using (var stream = File.OpenRead(path))
                {
                    actual = Convert.ToHexString(SHA256.HashData(stream));
                }

                if (!string.Equals(actual, sha256, StringComparison.OrdinalIgnoreCase))
                {
                    return null;
                }

                _verifiedHashKey = cacheKey;
            }
        }

        return new DeviceAgentSelfArtifact(configured.VersionCode, sha256.ToLowerInvariant(), info.FullName, fileName, info.Length);
    }
}
