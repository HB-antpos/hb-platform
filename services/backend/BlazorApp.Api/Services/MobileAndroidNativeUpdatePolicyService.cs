using System.Globalization;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Services;

/// <summary>
/// 安卓原生「最低支持构建号」策略的作用域。Mobile 安卓与安卓 Pad POS 共用同一张表与同一套逻辑，
/// 按 PolicyKey 隔离行、按锁资源隔离写入，公开包按各自 AppKey 读取。
/// </summary>
public sealed class AndroidNativeUpdatePolicyScope
{
    private AndroidNativeUpdatePolicyScope(
        string policyKey,
        string mutationLockResource,
        string buildAppKey,
        string policyLabel,
        string packageLabel,
        string saveFailedErrorCode
    )
    {
        PolicyKey = policyKey;
        MutationLockResource = mutationLockResource;
        BuildAppKey = buildAppKey;
        PolicyLabel = policyLabel;
        PackageLabel = packageLabel;
        SaveFailedErrorCode = saveFailedErrorCode;
    }

    public static readonly AndroidNativeUpdatePolicyScope Mobile = new(
        AppUpdateApps.MobileAndroid,
        "app-update-policy:native:mobile-android",
        MobileAppKeys.Mobile,
        "Mobile 安卓原生策略",
        "安卓包",
        MobileAndroidNativeUpdatePolicyErrorCodes.SaveFailed
    );

    public static readonly AndroidNativeUpdatePolicyScope PosIpadAndroid = new(
        AppUpdateApps.PosIpadAndroid,
        "app-update-policy:native:pos-ipad-android",
        MobileAppKeys.PosIpad,
        "安卓 Pad POS 原生策略",
        "安卓 Pad POS 安装包",
        MobileAndroidNativeUpdatePolicyErrorCodes.PosIpadAndroidSaveFailed
    );

    /// <summary>策略行的 PolicyKey。</summary>
    public string PolicyKey { get; }

    /// <summary>写入时事务 applock 的资源名。</summary>
    public string MutationLockResource { get; }

    /// <summary>读取最新严格公开包时用的构建 AppKey。</summary>
    public string BuildAppKey { get; }

    /// <summary>日志与保存失败文案里的策略名。</summary>
    public string PolicyLabel { get; }

    /// <summary>「没有公开包」等文案里的安装包名。</summary>
    public string PackageLabel { get; }

    public string SaveFailedErrorCode { get; }
}

/// <summary>
/// 安卓原生「最低支持构建号」强制更新策略（按 <see cref="AndroidNativeUpdatePolicyScope"/> 区分终端）。
/// 写入沿用 iOS 原生策略的事务 applock、幂等与乐观锁；判定只给出 none / required，
/// 可选更新仍由各终端的匿名 android-latest 流程负责。
/// </summary>
public abstract class AndroidNativeUpdatePolicyServiceBase(
    ISqlSugarClient db,
    IMobileAppBuildService mobileAppBuildService,
    ILogger logger,
    AndroidNativeUpdatePolicyScope scope,
    bool publicBuildsEnabled
)
{
    private const string PublicProfile = "production";
    private const int ReleaseMessageMaxLength = 1000;

    public async Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> GetPolicyAsync()
    {
        var policy = await LoadPolicyAsync();
        var latest = await LoadLatestPublicBuildAsync();
        return ApiResponse<MobileAndroidNativeUpdatePolicyDto>.OK(MapPolicy(policy, latest));
    }

    public async Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> SetPolicyAsync(
        MobileAndroidNativeUpdatePolicyRequest request,
        string currentUser
    )
    {
        if (!request.ExpectedPolicyVersion.HasValue)
        {
            var current = await LoadPolicyAsync();
            return PolicyVersionError(
                AppUpdatePolicyErrorCodes.VersionRequired,
                request.ExpectedPolicyVersion,
                current?.PolicyVersion ?? 0
            );
        }

        var releaseMessage = NormalizeOptional(request.ReleaseMessage);
        if (releaseMessage?.Length > ReleaseMessageMaxLength)
        {
            return ValidationError(
                MobileAndroidNativeUpdatePolicyErrorCodes.ReleaseMessageTooLong,
                "更新说明不能超过 1000 个字符"
            );
        }

        if (request.Enabled && request.MinimumSupportedBuildNumber is null)
        {
            return ValidationError(
                MobileAndroidNativeUpdatePolicyErrorCodes.MinimumBuildRequired,
                "启用强制更新必须填写最低支持构建号"
            );
        }

        if (request.MinimumSupportedBuildNumber < 1)
        {
            return ValidationError(
                MobileAndroidNativeUpdatePolicyErrorCodes.MinimumBuildInvalid,
                "最低支持构建号必须是正整数"
            );
        }

        var latest = await LoadLatestPublicBuildAsync();
        if (
            request.Enabled
            && (latest is null || request.MinimumSupportedBuildNumber > latest.AppBuildVersion)
        )
        {
            // 关键防线：最低构建号不能高于当前可安装的公开包，否则所有设备会被锁死在一个装不上的版本。
            return ValidationError(
                MobileAndroidNativeUpdatePolicyErrorCodes.MinimumBuildAboveLatest,
                latest is null
                    ? $"当前没有可公开安装的 production {scope.PackageLabel}，无法启用强制更新"
                    : $"最低支持构建号不能高于当前公开安装包的构建号 {latest.AppBuildVersion}"
            );
        }

        // 停用时清空最低构建号与说明，避免残留值在下次启用时被误用。
        var minimumBuildNumber = request.Enabled ? request.MinimumSupportedBuildNumber : null;
        var savedReleaseMessage = request.Enabled ? releaseMessage : null;

        for (var attempt = 0; attempt < 2; attempt++)
        {
            MobileAndroidNativeUpdatePolicyDto? saved = null;
            ApiResponse<MobileAndroidNativeUpdatePolicyDto>? mutationError = null;
            var transaction = await db.Ado.UseTranAsync(async () =>
            {
                await AppUpdatePolicyMutationLock.AcquireAsync(db, scope.MutationLockResource);
                var existing = await LoadPolicyAsync();
                var actualPolicyVersion = existing?.PolicyVersion ?? 0;

                // 内容与库内相同（含"无行且提交停用"）时幂等返回，不推进 PolicyVersion。
                if (
                    existing is null
                        ? !request.Enabled
                        : IsSamePolicy(existing, request.Enabled, minimumBuildNumber, savedReleaseMessage)
                )
                {
                    saved = MapPolicy(existing, latest);
                    return;
                }

                if (request.ExpectedPolicyVersion.Value != actualPolicyVersion)
                {
                    mutationError = PolicyVersionError(
                        AppUpdatePolicyErrorCodes.VersionConflict,
                        request.ExpectedPolicyVersion,
                        actualPolicyVersion
                    );
                    return;
                }

                var now = DateTime.UtcNow;
                var user = NormalizeUser(currentUser);
                var entity = existing ?? new MobileAndroidNativeUpdatePolicy
                {
                    Id = Guid.NewGuid(),
                    PolicyKey = scope.PolicyKey,
                    CreatedAt = now,
                    CreatedBy = user,
                    IsDeleted = false,
                };
                entity.Enabled = request.Enabled;
                entity.MinimumSupportedBuildNumber = minimumBuildNumber;
                entity.ReleaseMessage = savedReleaseMessage;
                entity.PolicyVersion = actualPolicyVersion + 1;
                entity.UpdatedAt = now;
                entity.UpdatedBy = user;

                if (existing is null)
                {
                    await db.Insertable(entity).ExecuteCommandAsync();
                }
                else
                {
                    await db.Updateable(entity).ExecuteCommandAsync();
                }

                saved = MapPolicy(entity, latest);
            });

            if (mutationError is not null)
            {
                return mutationError;
            }

            if (transaction.IsSuccess && saved is not null)
            {
                return ApiResponse<MobileAndroidNativeUpdatePolicyDto>.OK(saved);
            }

            // 首次插入时两个实例可能同时撞唯一索引；锁内重读一次即可收敛到幂等或版本冲突。
            if (
                attempt == 0
                && AppUpdatePolicyMutationLock.IsUniqueConflict(transaction.ErrorException)
            )
            {
                logger.LogInformation(
                    transaction.ErrorException,
                    "{PolicyLabel}首次并发写入冲突，锁内重读后重试",
                    scope.PolicyLabel
                );
                continue;
            }

            logger.LogError(
                transaction.ErrorException,
                "{PolicyLabel}事务保存失败",
                scope.PolicyLabel
            );
            return ApiResponse<MobileAndroidNativeUpdatePolicyDto>.Error(
                $"{scope.PolicyLabel}保存失败",
                scope.SaveFailedErrorCode
            );
        }

        throw new InvalidOperationException($"{scope.PolicyLabel}重试状态无效");
    }

    public async Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(string? build)
    {
        var policy = await LoadPolicyAsync();
        if (policy is null)
        {
            // 无策略：policyVersion = "none"，其余字段全部 null。
            return new MobileAndroidNativeUpdateDecisionDto();
        }

        var latest = await LoadLatestPublicBuildAsync();
        var decision = new MobileAndroidNativeUpdateDecisionDto
        {
            State = AppUpdateStates.None,
            PolicyVersion = policy.PolicyVersion.ToString(CultureInfo.InvariantCulture),
            MinimumSupportedBuildNumber = policy.MinimumSupportedBuildNumber,
            LatestVersion = latest?.AppVersion,
            LatestBuildNumber = latest?.AppBuildVersion,
            ReleaseMessage = policy.ReleaseMessage,
        };

        // required 必须同时满足：启用、有最低构建号、设备构建号合法且更低、公开包已达到最低构建号。
        // 其余一律 none（含 build 缺失或非法的 fail-open），保证不会把设备拦在一个装不上的版本前。
        if (
            policy.Enabled
            && policy.MinimumSupportedBuildNumber is { } minimum
            && TryParsePositiveInt(build, out var installedBuild)
            && installedBuild < minimum
            && latest is not null
            && latest.AppBuildVersion >= minimum
        )
        {
            decision.State = AppUpdateStates.Required;
        }

        return decision;
    }

    private async Task<MobileAndroidNativeUpdatePolicy?> LoadPolicyAsync() =>
        await db.Queryable<MobileAndroidNativeUpdatePolicy>()
            .FirstAsync(item => item.PolicyKey == scope.PolicyKey && !item.IsDeleted);

    /// <summary>
    /// 复用 Mobile 匿名 android-latest（profile=production、integrity=sha256-v1）的同一严格筛选，按作用域 AppKey 读取：
    /// 公开包开关关闭时视为没有公开包；versionCode 无法解析为正整数时同样视为不可用。
    /// </summary>
    private async Task<MobileAndroidLatestBuildDto?> LoadLatestPublicBuildAsync()
    {
        if (!publicBuildsEnabled)
        {
            return null;
        }

        var result = await mobileAppBuildService.GetLatestPublicAndroidAsync(
            scope.BuildAppKey,
            PublicProfile
        );
        if (!result.Success || result.Data is null)
        {
            return null;
        }

        if (!TryParsePositiveInt(result.Data.AppBuildVersion, out var versionCode))
        {
            logger.LogWarning(
                "公开{PackageLabel} versionCode 无法解析为正整数，EasBuildId: {EasBuildId}, AppBuildVersion: {AppBuildVersion}",
                scope.PackageLabel,
                result.Data.EasBuildId,
                result.Data.AppBuildVersion
            );
            return null;
        }

        return new MobileAndroidLatestBuildDto
        {
            EasBuildId = result.Data.EasBuildId,
            AppVersion = result.Data.AppVersion,
            AppBuildVersion = versionCode,
            CompletedAt = AsUtc(result.Data.CompletedAt),
        };
    }

    private static MobileAndroidNativeUpdatePolicyDto MapPolicy(
        MobileAndroidNativeUpdatePolicy? policy,
        MobileAndroidLatestBuildDto? latest
    ) =>
        policy is null
            ? new MobileAndroidNativeUpdatePolicyDto { LatestBuild = latest }
            : new MobileAndroidNativeUpdatePolicyDto
            {
                Enabled = policy.Enabled,
                MinimumSupportedBuildNumber = policy.MinimumSupportedBuildNumber,
                ReleaseMessage = policy.ReleaseMessage,
                PolicyVersion = policy.PolicyVersion,
                UpdatedAt = AsUtc(policy.UpdatedAt),
                UpdatedBy = policy.UpdatedBy,
                LatestBuild = latest,
            };

    private static bool IsSamePolicy(
        MobileAndroidNativeUpdatePolicy existing,
        bool enabled,
        int? minimumBuildNumber,
        string? releaseMessage
    ) =>
        existing.Enabled == enabled
        && existing.MinimumSupportedBuildNumber == minimumBuildNumber
        && string.Equals(existing.ReleaseMessage, releaseMessage, StringComparison.Ordinal);

    /// <summary>
    /// 只接受纯数字且大于 0 的 Int32；前后空白、符号、小数、溢出都视为非法。
    /// </summary>
    private static bool TryParsePositiveInt(string? value, out int parsed) =>
        int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out parsed)
        && parsed > 0;

    // 构建完成时间与策略更新时间都按 UTC 写入，读回后补上 Kind 让 JSON 带 Z。
    private static DateTime? AsUtc(DateTime? value) =>
        value is { Kind: DateTimeKind.Unspecified } unspecified
            ? DateTime.SpecifyKind(unspecified, DateTimeKind.Utc)
            : value?.ToUniversalTime();

    private static ApiResponse<MobileAndroidNativeUpdatePolicyDto> ValidationError(
        string errorCode,
        string message
    ) => ApiResponse<MobileAndroidNativeUpdatePolicyDto>.Error(message, errorCode);

    private static ApiResponse<MobileAndroidNativeUpdatePolicyDto> PolicyVersionError(
        string errorCode,
        long? expectedPolicyVersion,
        long actualPolicyVersion
    ) =>
        ApiResponse<MobileAndroidNativeUpdatePolicyDto>.Error(
            errorCode == AppUpdatePolicyErrorCodes.VersionRequired
                ? "expectedPolicyVersion 不能为空"
                : "更新策略版本已变化，请刷新后重试",
            errorCode,
            new
            {
                ExpectedPolicyVersion = expectedPolicyVersion,
                ActualPolicyVersion = actualPolicyVersion,
            }
        );

    private static string NormalizeUser(string? value) => NormalizeOptional(value) ?? "System";

    private static string? NormalizeOptional(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}

/// <summary>
/// Mobile 安卓原生最低构建号策略：PolicyKey mobile-android，公开包受 PublicAndroidUpdatesEnabled 开关控制。
/// </summary>
public sealed class MobileAndroidNativeUpdatePolicyService(
    ISqlSugarClient db,
    IMobileAppBuildService mobileAppBuildService,
    ILogger<MobileAndroidNativeUpdatePolicyService> logger,
    IOptions<MobileAppBuildOptions>? mobileAppBuildOptions = null
)
    : AndroidNativeUpdatePolicyServiceBase(
        db,
        mobileAppBuildService,
        logger,
        AndroidNativeUpdatePolicyScope.Mobile,
        (mobileAppBuildOptions?.Value ?? new MobileAppBuildOptions()).PublicAndroidUpdatesEnabled
    ),
        IMobileAndroidNativeUpdatePolicyService;

/// <summary>
/// 安卓 Pad POS（EAS 项目 hb-pos-ipad 的安卓 APK）原生最低构建号策略：PolicyKey pos-ipad-android，
/// 公开包取 AppKey pos-ipad 的严格公开 production 包。平板的 android-latest 本来就不看
/// PublicAndroidUpdatesEnabled，所以这里也不受该开关影响。
/// </summary>
public sealed class PosIpadAndroidNativeUpdatePolicyService(
    ISqlSugarClient db,
    IMobileAppBuildService mobileAppBuildService,
    ILogger<PosIpadAndroidNativeUpdatePolicyService> logger
)
    : AndroidNativeUpdatePolicyServiceBase(
        db,
        mobileAppBuildService,
        logger,
        AndroidNativeUpdatePolicyScope.PosIpadAndroid,
        publicBuildsEnabled: true
    ),
        IPosIpadAndroidNativeUpdatePolicyService;
