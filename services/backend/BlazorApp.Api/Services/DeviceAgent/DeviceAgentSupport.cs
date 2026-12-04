using System.Security.Cryptography;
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

/// <summary>登记接口不带任何凭据，按来源 IP 限流，挡住对开通码的穷举。</summary>
public static class DeviceAgentRateLimits
{
    public const string EnrollPolicy = "device-agent-enroll";
    public const int PermitLimit = 10;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);

    public static void Configure(RateLimiterOptions options)
    {
        options.AddPolicy(
            EnrollPolicy,
            context => RateLimitPartition.GetFixedWindowLimiter(ResolvePartitionKey(context), _ => CreateOptions()));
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
}

/// <summary>
/// 直接复用远程维护已有的安卓安装包配置与就绪校验（功能开关、包名、签名指纹、文件大小与 SHA-256），
/// 不另配一份，也不另写一套校验——收银 App 引导安装和管家静默安装拿到的永远是同一个文件。
/// </summary>
public sealed class RemoteMaintenanceRustdeskArtifactProvider(
    RemoteMaintenanceService remoteMaintenance,
    IOptions<RemoteMaintenanceOptions> options) : IDeviceAgentRustdeskArtifactProvider
{
    public DeviceAgentRustdeskArtifact? Get()
    {
        var file = remoteMaintenance.GetArtifactFile(RemoteMaintenanceService.AndroidRustdeskArtifactKind);
        var configured = options.Value.AndroidRustdeskArtifact;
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
