using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>
/// 配置节 <c>FaceMatch</c>（环境变量 <c>FaceMatch__*</c>）：门店人脸比对服务（主 API 管理端）。
/// 全部默认关闭：没有地域或管理凭据时功能整体关闭（管理接口返回 503，后台任务空转）。
/// </summary>
public sealed class FaceMatchOptions
{
    public const string SectionName = "FaceMatch";

    public FaceMatchTencentOptions Tencent { get; set; } = new();
    public FaceMatchUnwelcomeOptions Unwelcome { get; set; } = new();

    /// <summary>本地人脸特征库（人脸接收服务本机）的同步配置；默认不启用。</summary>
    public FaceMatchLocalOptions Local { get; set; } = new();

    /// <summary>Capture 模式的 FaceCaptureEvent / FaceCaptureImage 行保留天数（设计 13.4）；小于 1 视为 7。</summary>
    public int CaptureRetentionDays { get; set; } = 7;

    /// <summary>员工登记照的腾讯云质量控制等级（0 不控制、1 低 … 4 很高）；默认 2。</summary>
    public int EnrollmentQualityControl { get; set; } = 2;

    /// <summary>后台任务总开关（紧急停用用）；默认开启，但没有门店启用 / 没有管理凭据时各任务本身就是空转。</summary>
    public bool BackgroundEnabled { get; set; } = true;

    /// <summary>后台任务节拍（秒）；小于 10 视为 10。默认 10：命中提醒要尽快到手机和收银端，其它任务各有自己的间隔，不受影响。</summary>
    public int BackgroundTickSeconds { get; set; } = 10;

    /// <summary>收银端读取比对照片用的公开基址；必须来自配置，不能取请求 Host。</summary>
    public string PosPhotoBaseUrl { get; set; } = DefaultPosPhotoBaseUrl;

    public const string DefaultPosPhotoBaseUrl = "https://hotbargain.vip";

    /// <summary>规范化后的基址（不带末尾斜杠）：必须是 https、没有路径与参数，否则用默认值。</summary>
    public string ResolvePosPhotoBaseUrl() =>
        Uri.TryCreate(PosPhotoBaseUrl?.Trim(), UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps
        && uri.AbsolutePath == "/"
        && string.IsNullOrEmpty(uri.Query)
        && string.IsNullOrEmpty(uri.Fragment)
        && string.IsNullOrEmpty(uri.UserInfo)
            ? uri.GetLeftPart(UriPartial.Authority)
            : DefaultPosPhotoBaseUrl;
}

/// <summary>
/// 腾讯云人脸识别（IAI）管理客户端配置。凭据只认 AdminSecretId / AdminSecretKey，
/// <b>绝不回退</b>到 TencentCloud:SecretId / SecretKey 主密钥（设计第 15 节）。
/// </summary>
public sealed class FaceMatchTencentOptions
{
    /// <summary>处理地域，只允许 <see cref="FaceMatchSettings.AllowedRegions"/>；缺省或不在白名单时功能整体关闭，不回退任何别的地域。</summary>
    public string? Region { get; set; }

    public string? AdminSecretId { get; set; }
    public string? AdminSecretKey { get; set; }
}

/// <summary>
/// 本地人脸特征库的同步配置（环境变量 <c>FaceMatch__Local__*</c>）。地址与密钥都配了才启用，见 <see cref="FaceLocalLibrarySettingsResolver"/>。
/// </summary>
public sealed class FaceMatchLocalOptions
{
    /// <summary>
    /// 人脸接收服务的地址，例如同机 Docker 网络里的 <c>http://hb-face-ingest:8080</c>，或跨机房的 <c>https://face.example.com/face-ingest</c>。
    /// 必须是 https；只有主机名不含点的服务名或本机回环地址才允许 http。
    /// </summary>
    public string? BaseUrl { get; set; }

    /// <summary>内部管理接口的签名密钥（32–256 位可见字符），与接收服务的 <c>FaceMatch:Local:AdminKey</c> 同值。属于密钥。</summary>
    public string? AdminKey { get; set; }

    /// <summary>核对间隔（秒）；小于 30 视为 30。新批准 / 撤回的名单最晚这么久之后在本机生效。</summary>
    public int SyncIntervalSeconds { get; set; } = 60;
}

public sealed class FaceMatchUnwelcomeOptions
{
    /// <summary>复核页「较高」档位的相似度下限（0–100）；标定前取偏严的默认值，试点标定后由配置覆盖。</summary>
    public decimal HighBandScore { get; set; } = 90m;

    /// <summary>
    /// 名单条目到期后参考照片的宽限期（天，默认 30，上限 90）：到期当时就删腾讯云人员（停止比对），
    /// 参考照片留在私有桶到宽限期结束，期内可以续期；0 = 到期即删（不可续期），负数视为默认值。
    /// </summary>
    public int ExpiredGraceDays { get; set; } = FaceMatchRules.DefaultUnwelcomeExpiredGraceDays;
}

/// <summary>功能关闭的原因（也是 GET /config 的 disabledReason 取值）。</summary>
public static class FaceMatchDisabledReasons
{
    public const string RegionMissing = "region-missing";
    public const string RegionNotAllowed = "region-not-allowed";
    public const string CredentialsMissing = "credentials-missing";
    public const string CredentialsInvalid = "credentials-invalid";
}

/// <summary>
/// 解析后的运行配置快照。ToString 被覆盖：record 默认会把所有成员（含密钥）打印出来，不能被日志解构带出。
/// </summary>
public sealed record FaceMatchResolvedSettings(
    bool Enabled,
    string? DisabledReason,
    string? Region,
    string? SecretId,
    string? SecretKey)
{
    public override string ToString() => $"FaceMatchResolvedSettings {{ Enabled = {Enabled}, Reason = {DisabledReason}, Region = {Region}, *** }}";
}

public static partial class FaceMatchSettings
{
    /// <summary>地域白名单（设计 13.2）。</summary>
    public static readonly IReadOnlyList<string> AllowedRegions = ["ap-guangzhou", "ap-shanghai", "ap-singapore"];

    // SecretId 会进 Authorization 请求头：限定字符集，杜绝换行等头注入。
    [GeneratedRegex(@"^[A-Za-z0-9_.-]{1,128}\z", RegexOptions.CultureInvariant)]
    private static partial Regex SecretIdPattern();

    /// <summary>
    /// 解析配置。顺序：地域（缺省 / 不在白名单即关闭）→ 管理凭据（缺失 / 只配一个 / 含非法字符即关闭）。
    /// 不读取 TencentCloud:* 主密钥，也不回退到别的地域。
    /// </summary>
    public static FaceMatchResolvedSettings Resolve(FaceMatchOptions options)
    {
        var region = options.Tencent.Region?.Trim();
        if (string.IsNullOrEmpty(region))
        {
            return Disabled(FaceMatchDisabledReasons.RegionMissing);
        }

        // 精确匹配白名单（区分大小写，不做「修正」）：配置写错就关闭，不静默改成别的地域。
        if (!AllowedRegions.Contains(region, StringComparer.Ordinal))
        {
            return Disabled(FaceMatchDisabledReasons.RegionNotAllowed);
        }

        var secretId = options.Tencent.AdminSecretId?.Trim();
        var secretKey = options.Tencent.AdminSecretKey?.Trim();
        if (string.IsNullOrEmpty(secretId) || string.IsNullOrEmpty(secretKey))
        {
            return Disabled(FaceMatchDisabledReasons.CredentialsMissing, region);
        }

        if (!SecretIdPattern().IsMatch(secretId) || secretKey.Any(char.IsControl))
        {
            return Disabled(FaceMatchDisabledReasons.CredentialsInvalid, region);
        }

        return new FaceMatchResolvedSettings(true, null, region, secretId, secretKey);
    }

    private static FaceMatchResolvedSettings Disabled(string reason, string? region = null) =>
        new(false, reason, region, null, null);
}

/// <summary>每次调用都读最新配置（IOptionsMonitor），改环境变量重启后生效。</summary>
public interface IFaceMatchSettingsProvider
{
    FaceMatchOptions Options { get; }
    FaceMatchResolvedSettings Resolved { get; }
}

internal sealed class FaceMatchSettingsProvider(IOptionsMonitor<FaceMatchOptions> monitor) : IFaceMatchSettingsProvider
{
    public FaceMatchOptions Options => monitor.CurrentValue;
    public FaceMatchResolvedSettings Resolved => FaceMatchSettings.Resolve(monitor.CurrentValue);
}
