using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.HBweb;

namespace BlazorApp.Api.Interfaces;

public sealed record AppleAppStoreLookupResult(
    string AppStoreId,
    string BundleIdentifier,
    string Version,
    string AppStoreUrl
);

public interface IAppleAppStoreLookupClient
{
    Task<AppleAppStoreLookupResult?> LookupAsync(
        string appStoreId,
        string storefront,
        CancellationToken cancellationToken = default
    );
}

public interface IIosAppStoreReleaseService
{
    Task<ApiResponse<List<IosAppStoreReleaseDto>>> GetAsync(IosAppStoreReleaseQuery query);

    Task<ApiResponse<IosAppStoreReleaseDto>> CreateAsync(
        IosAppStoreReleaseCreateRequest request,
        string currentUser,
        CancellationToken cancellationToken = default
    );
}

public interface INativeAppUpdatePolicyService
{
    Task<ApiResponse<NativeUpdatePolicyDto>> GetMobileIosPolicyAsync();

    Task<ApiResponse<NativeUpdatePolicyDto>> SetMobileIosPolicyAsync(
        MobileIosNativeUpdatePolicyRequest request,
        string currentUser
    );

    Task<ApiResponse<NativeUpdatePolicyDto>> GetPosIpadNativePolicyAsync();

    Task<ApiResponse<NativeUpdatePolicyDto>> SetPosIpadNativePolicyAsync(
        PosIpadNativeUpdatePolicyRequest request,
        string currentUser
    );

    Task<ApiResponse<List<AppUpdateTargetStoreOptionDto>>> GetStoreOptionsAsync();

    Task<NativeAppUpdateDecisionDto> GetMobileIosDecisionAsync(
        string? version,
        string? build
    );

    Task<NativeAppUpdateDecisionDto> GetPosIpadNativeDecisionAsync(
        PosIpadNativeDecisionRequest request
    );
}

/// <summary>
/// Mobile 安卓原生「最低支持构建号」强制更新策略。
/// </summary>
public interface IMobileAndroidNativeUpdatePolicyService
{
    Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> GetPolicyAsync();

    Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> SetPolicyAsync(
        MobileAndroidNativeUpdatePolicyRequest request,
        string currentUser
    );

    Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(string? build);
}

/// <summary>
/// 安卓 Pad POS（hb-pos-ipad 的安卓 APK）原生「最低支持构建号」强制更新策略。
/// 契约与 <see cref="IMobileAndroidNativeUpdatePolicyService"/> 相同，PolicyKey 为 pos-ipad-android。
/// </summary>
public interface IPosIpadAndroidNativeUpdatePolicyService
{
    Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> GetPolicyAsync();

    Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> SetPolicyAsync(
        MobileAndroidNativeUpdatePolicyRequest request,
        string currentUser
    );

    /// <summary>不带设备身份的判定：只对全量作用域的策略可能返回 required。</summary>
    Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(string? build);

    /// <summary>
    /// 带设备身份的判定：策略为 stores / devices 作用域时按身份匹配灰度范围，未命中一律 none。
    /// </summary>
    Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(
        string? build,
        AndroidApkDecisionIdentity? identity
    );
}

/// <summary>
/// 平板在匿名 APK 判定接口上自报的身份。接口在登录与设备认证之前调用，所以身份只用于灰度分流、
/// 不是安全凭据；缺失或对不上时一律按「不在灰度范围」处理。
/// 硬件识别码只传 SHA-256（小写 hex，对 trim 并转小写后的原文取 UTF-8）：匿名 GET 的查询串会进访问日志，
/// 而硬件识别码配合门店码与设备码可换出设备授权码，原文不能出现在 URL 里。
/// </summary>
public sealed record AndroidApkDecisionIdentity(
    string? StoreCode,
    string? DeviceCode,
    string? HardwareIdSha256
);

/// <summary>
/// HB POS 大屏收银 OTA（iPad 与安卓平板共用一套表，按 platform 隔离）。
/// 管理接口的 platform 取 ios / android，缺省（null）按 ios 处理，兼容平台维度上线前的调用方。
/// </summary>
public interface IPosIpadOtaPolicyService
{
    Task<ApiResponse<List<PosIpadOtaReleaseDto>>> GetReleasesAsync(string? platform);

    Task<ApiResponse<PosIpadOtaChannelPreflightDto>> PreflightReleaseChannelAsync(
        PosIpadOtaChannelPreflightRequest request
    );

    Task<ApiResponse<PosIpadOtaReleaseDto>> CreateReleaseAsync(
        PosIpadOtaReleaseCreateRequest request,
        string currentUser
    );

    Task<ApiResponse<PosIpadOtaRolloutDto>> GetRolloutAsync(string? platform);

    Task<ApiResponse<PosIpadOtaRolloutDto>> SetRolloutAsync(
        PosIpadOtaRolloutRequest request,
        string currentUser,
        string? platform
    );

    /// <summary>iPad 决策：响应保持原七字段（iosUpdateId）。</summary>
    Task<PosIpadOtaDecisionDto> GetDecisionAsync(PosIpadOtaDecisionRequest request);

    /// <summary>安卓平板决策：只看 android 平台的覆盖、基线与发布，响应用 androidUpdateId。</summary>
    Task<PosIpadAndroidOtaDecisionDto> GetAndroidDecisionAsync(PosIpadOtaDecisionRequest request);

    Task<ApiResponse<List<PosIpadOtaAssignmentDto>>> GetAssignmentsAsync(string? platform);

    Task<ApiResponse<PosIpadOtaAssignmentDto>> CreateAssignmentAsync(
        PosIpadOtaAssignmentRequest request,
        string currentUser
    );

    Task<ApiResponse<PosIpadOtaAssignmentDto>> UpdateAssignmentAsync(
        Guid id,
        PosIpadOtaAssignmentRequest request,
        string currentUser
    );

    Task<ApiResponse<bool>> DeleteAssignmentAsync(
        Guid id,
        long? expectedPolicyVersion,
        string currentUser
    );

    Task<ApiResponse<PagedResult<PosIpadOtaTargetDeviceOptionDto>>> GetTargetDeviceOptionsAsync(
        string? storeGuid,
        string? keyword,
        int page,
        int pageSize,
        string? platform
    );
}

public interface IPosHandheldUpdateDecisionService
{
    Task<PosHandheldNativeDecisionDto?> GetNativeDecisionAsync(
        PosHandheldNativeDecisionRequest request,
        CancellationToken cancellationToken = default
    );

    Task<PosHandheldOtaDecisionDto?> GetOtaDecisionAsync(
        PosHandheldOtaDecisionRequest request,
        CancellationToken cancellationToken = default
    );
}

public sealed class PosHandheldManagedLane
{
    public required PosHandheldUpdatePolicy Policy { get; init; }
    public PosHandheldUpdateCandidateDto? Candidate { get; init; }
    public bool CandidateValid { get; init; }
}

public interface IPosHandheldUpdatePolicyService
{
    Task<ApiResponse<List<PosHandheldUpdatePolicyDto>>> GetPoliciesAsync();

    Task<ApiResponse<List<PosHandheldUpdateCandidateDto>>> GetCandidatesAsync(string lane);

    Task<ApiResponse<PosHandheldUpdatePolicyDto>> SetLaneAsync(
        string lane,
        PosHandheldUpdatePolicyRequest request,
        string currentUser
    );

    Task<ApiResponse<List<PosHandheldUpdatePolicyRevisionDto>>> GetRevisionsAsync(
        string lane
    );

    Task<PosHandheldManagedLane?> ResolveManagedLaneAsync(string lane);
}

public interface IAppOtaReleaseService
{
    Task<ApiResponse<List<AppOtaReleaseDto>>> ListAsync(AppOtaReleaseQuery query);

    Task<ApiResponse<AppOtaReleasePreflightDto>> PreflightAsync(
        AppOtaReleasePreflightRequest request
    );

    Task<ApiResponse<AppOtaReleaseRegistrationResultDto>> RegisterAsync(
        AppOtaReleaseRegisterRequest request,
        string currentUser
    );
}

public interface IMobileOtaPolicyService
{
    Task<ApiResponse<MobileOtaPolicyDto>> GetAsync(
        string environment,
        string platform
    );

    Task<ApiResponse<MobileOtaPolicyDto>> SetAsync(
        string environment,
        string platform,
        MobileOtaPolicyRequest request,
        string currentUser
    );

    Task<ApiResponse<List<MobileOtaPolicyRevisionDto>>> GetRevisionsAsync(
        string environment,
        string platform
    );

    Task<MobileOtaDecisionDto?> GetDecisionAsync(MobileOtaDecisionRequest request);
}

public interface IPosHandheldOtaLegacyBackfillService
{
    Task<ApiResponse<PosHandheldOtaLegacyBackfillPreviewDto>> PrepareAsync();

    Task<ApiResponse<PosHandheldOtaLegacyBackfillApplyDto>> ApplyAsync(
        string expectedPreparationFingerprint,
        string currentUser
    );
}
