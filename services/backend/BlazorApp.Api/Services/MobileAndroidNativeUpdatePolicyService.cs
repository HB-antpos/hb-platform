using System.Globalization;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Services;

/// <summary>目标表 TargetType 取值。</summary>
internal static class AndroidNativeUpdateTargetTypes
{
    public const string Store = "store";
    public const string Device = "device";
}

/// <summary>
/// 策略当前的投放范围：作用域加目标列表。目标已排序，便于幂等比较与稳定输出。
/// </summary>
internal sealed record AndroidPolicyTargets(
    string Scope,
    IReadOnlyList<string> StoreGuids,
    IReadOnlyList<int> DeviceRegistrationIds
)
{
    public static readonly AndroidPolicyTargets All = new(
        AppUpdateTargetScopes.All,
        Array.Empty<string>(),
        Array.Empty<int>()
    );

    /// <summary>作用域之外的目标集合是否相同（门店不分大小写）。</summary>
    public bool SameTargets(AndroidPolicyTargets other) =>
        StoreGuids.OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .SequenceEqual(
                other.StoreGuids.OrderBy(item => item, StringComparer.OrdinalIgnoreCase),
                StringComparer.OrdinalIgnoreCase
            )
        && DeviceRegistrationIds.OrderBy(item => item)
            .SequenceEqual(other.DeviceRegistrationIds.OrderBy(item => item));
}

internal sealed record AndroidTargetValidation(
    AndroidPolicyTargets Targets,
    ApiResponse<MobileAndroidNativeUpdatePolicyDto>? Error
)
{
    public static AndroidTargetValidation Ok(AndroidPolicyTargets targets) => new(targets, null);

    public static AndroidTargetValidation Fail(ApiResponse<MobileAndroidNativeUpdatePolicyDto> error) =>
        new(AndroidPolicyTargets.All, error);
}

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
        string saveFailedErrorCode,
        bool supportsTargeting
    )
    {
        PolicyKey = policyKey;
        MutationLockResource = mutationLockResource;
        BuildAppKey = buildAppKey;
        PolicyLabel = policyLabel;
        PackageLabel = packageLabel;
        SaveFailedErrorCode = saveFailedErrorCode;
        SupportsTargeting = supportsTargeting;
    }

    public static readonly AndroidNativeUpdatePolicyScope Mobile = new(
        AppUpdateApps.MobileAndroid,
        "app-update-policy:native:mobile-android",
        MobileAppKeys.Mobile,
        "Mobile 安卓原生策略",
        "安卓包",
        MobileAndroidNativeUpdatePolicyErrorCodes.SaveFailed,
        supportsTargeting: false
    );

    public static readonly AndroidNativeUpdatePolicyScope PosIpadAndroid = new(
        AppUpdateApps.PosIpadAndroid,
        "app-update-policy:native:pos-ipad-android",
        MobileAppKeys.PosIpad,
        "安卓 Pad POS 原生策略",
        "安卓 Pad POS 安装包",
        MobileAndroidNativeUpdatePolicyErrorCodes.PosIpadAndroidSaveFailed,
        supportsTargeting: true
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

    /// <summary>
    /// 是否支持按门店 / 设备投放。只有安卓 Pad POS 支持（灰度强制安装）；Mobile 安卓恒为全量，
    /// 保存时拒绝非 all 作用域，判定时也不查目标表。
    /// </summary>
    public bool SupportsTargeting { get; }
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
    bool publicBuildsEnabled,
    // 设备注册信息在 POSM 库；未注入时 devices 作用域无法校验与匹配（保存报错、判定按不强制）。
    ISqlSugarClient? posmDb = null
)
{
    private const string PublicProfile = "production";
    private const int ReleaseMessageMaxLength = 1000;

    public async Task<ApiResponse<MobileAndroidNativeUpdatePolicyDto>> GetPolicyAsync()
    {
        var policy = await LoadPolicyAsync();
        var latest = await LoadLatestPublicBuildAsync();
        var targets = await LoadTargetsAsync(policy);
        return ApiResponse<MobileAndroidNativeUpdatePolicyDto>.OK(
            await WithTargetDeviceDetailsAsync(MapPolicy(policy, latest, targets))
        );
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

        // 投放作用域：启用时校验目标有效；停用时与最低构建号一样整体复位为 all 并清空目标。
        var targetValidation = await ValidateTargetsAsync(request, await LoadPolicyAsync());
        if (targetValidation.Error is not null)
        {
            return targetValidation.Error;
        }

        var savedTargets = targetValidation.Targets;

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

                var existingTargets = await LoadTargetsAsync(existing);

                // 内容与库内相同（含"无行且提交停用"）时幂等返回，不推进 PolicyVersion。
                if (
                    existing is null
                        ? !request.Enabled
                        : IsSamePolicy(
                            existing,
                            existingTargets,
                            request.Enabled,
                            minimumBuildNumber,
                            savedReleaseMessage,
                            savedTargets
                        )
                )
                {
                    saved = MapPolicy(existing, latest, existingTargets);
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
                entity.TargetScope = savedTargets.Scope;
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

                // 目标随策略整体替换：先删后插，与 iOS 原生策略的目标表写法一致。
                // 不支持投放的作用域（Mobile）永远没有目标，不碰目标表。
                if (scope.SupportsTargeting)
                {
                    await db.Deleteable<MobileAndroidNativeUpdatePolicyTarget>()
                        .Where(item => item.PolicyId == entity.Id)
                        .ExecuteCommandAsync();
                    var targetRows = BuildTargetRows(entity.Id, savedTargets, now, user);
                    if (targetRows.Count > 0)
                    {
                        await db.Insertable(targetRows).ExecuteCommandAsync();
                    }
                }

                saved = MapPolicy(entity, latest, savedTargets);
            });

            if (mutationError is not null)
            {
                return mutationError;
            }

            if (transaction.IsSuccess && saved is not null)
            {
                return ApiResponse<MobileAndroidNativeUpdatePolicyDto>.OK(
                    await WithTargetDeviceDetailsAsync(saved)
                );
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

    public Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(string? build) =>
        GetDecisionAsync(build, null);

    public async Task<MobileAndroidNativeUpdateDecisionDto> GetDecisionAsync(
        string? build,
        AndroidApkDecisionIdentity? identity
    )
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
            // 作用域放最后：前面条件都满足才值得查目标表；不在灰度范围内的设备一律 none。
            && await MatchesScopeAsync(policy, identity)
        )
        {
            decision.State = AppUpdateStates.Required;
        }

        return decision;
    }

    /// <summary>
    /// 设备是否落在策略的投放范围内。全量直接命中；stores / devices 需要设备带来的身份，
    /// 身份缺失、对不上或设备库不可用一律按「不在范围」处理（fail-open，不会误伤未灰度的设备）。
    /// </summary>
    private async Task<bool> MatchesScopeAsync(
        MobileAndroidNativeUpdatePolicy policy,
        AndroidApkDecisionIdentity? identity
    )
    {
        // Mobile 安卓不支持投放，恒为全量，也不查目标表。
        if (!scope.SupportsTargeting || policy.TargetScope == AppUpdateTargetScopes.All)
        {
            return true;
        }

        if (policy.TargetScope == AppUpdateTargetScopes.Stores)
        {
            var store = await ResolveActiveStoreAsync(identity?.StoreCode);
            return store is not null
                && await db.Queryable<MobileAndroidNativeUpdatePolicyTarget>()
                    .AnyAsync(item =>
                        item.PolicyId == policy.Id
                        && item.TargetType == AndroidNativeUpdateTargetTypes.Store
                        && item.StoreGuid == store.StoreGUID
                        && !item.IsDeleted
                    );
        }

        if (policy.TargetScope == AppUpdateTargetScopes.Devices)
        {
            var registrationIds = await ResolveDeviceRegistrationIdsAsync(identity);
            return registrationIds.Count > 0
                && await db.Queryable<MobileAndroidNativeUpdatePolicyTarget>()
                    .AnyAsync(item =>
                        item.PolicyId == policy.Id
                        && item.TargetType == AndroidNativeUpdateTargetTypes.Device
                        && item.DeviceRegistrationId != null
                        && registrationIds.Contains(item.DeviceRegistrationId.Value)
                        && !item.IsDeleted
                    );
        }

        // 未知作用域值（人工改库等）不强制。
        return false;
    }

    private async Task<Store?> ResolveActiveStoreAsync(string? storeCode)
    {
        var normalized = NormalizeOptional(storeCode)?.ToLowerInvariant();
        return normalized is null
            ? null
            : await db.Queryable<Store>()
                .FirstAsync(item =>
                    item.IsActive && !item.IsDeleted && item.StoreCode.ToLower() == normalized
                );
    }

    /// <summary>
    /// 把设备身份（系统设备编号 + 硬件识别码 SHA-256）还原成这台设备在 POSM 里的所有注册 ID。
    /// 请求里没有硬件识别码原文：先按设备编号取候选注册行，再在内存里比对硬件识别码的哈希找回原文；
    /// 然后校验该硬件最新一条注册记录与请求一致（设备编号、启用、安卓平板；带了门店编号时必须同店），
    /// 任何一项不符都不命中；通过后取同硬件同分店的全部注册 ID，
    /// 让重新激活后的设备沿用旧注册 ID 的灰度配置，而换店后不再命中。
    /// </summary>
    private async Task<List<int>> ResolveDeviceRegistrationIdsAsync(AndroidApkDecisionIdentity? identity)
    {
        var deviceCode = NormalizeOptional(identity?.DeviceCode);
        var hardwareHash = NormalizeOptional(identity?.HardwareIdSha256)?.ToLowerInvariant();
        if (posmDb is null || deviceCode is null || hardwareHash is null)
        {
            return new List<int>();
        }

        var candidates = await posmDb.Queryable<POSM_设备注册信息表>()
            .Where(item => item.系统设备编号 == deviceCode)
            .ToListAsync();
        var hardwareId = candidates
            .Select(item => item.设备硬件识别码)
            .FirstOrDefault(item =>
                !string.IsNullOrWhiteSpace(item) && HardwareIdSha256(item) == hardwareHash
            );
        if (hardwareId is null)
        {
            return new List<int>();
        }

        var latest = await posmDb.Queryable<POSM_设备注册信息表>()
            .Where(item => item.设备硬件识别码 == hardwareId)
            .OrderByDescending(item => item.ID)
            .FirstAsync();
        var requestedStoreCode = NormalizeOptional(identity?.StoreCode);
        if (
            latest is null
            || !string.Equals(latest.系统设备编号, deviceCode, StringComparison.OrdinalIgnoreCase)
            || latest.设备状态 != (int)DeviceStatus.启用
            || !string.Equals(
                latest.设备系统,
                DeviceRegistrationDeviceSystems.AndroidTablet,
                StringComparison.OrdinalIgnoreCase
            )
            || (
                requestedStoreCode is not null
                && !string.Equals(
                    NormalizeOptional(latest.分店代码),
                    requestedStoreCode,
                    StringComparison.OrdinalIgnoreCase
                )
            )
        )
        {
            return new List<int>();
        }

        var latestStoreCode = NormalizeOptional(latest.分店代码);
        if (latestStoreCode is null)
        {
            return new List<int> { latest.ID };
        }

        return await posmDb.Queryable<POSM_设备注册信息表>()
            .Where(item => item.设备硬件识别码 == hardwareId && item.分店代码 == latest.分店代码)
            .Select(item => item.ID)
            .ToListAsync();
    }

    /// <summary>
    /// 校验并规范化请求里的作用域与目标。启用时 stores / devices 必须至少选一个有效目标；
    /// 停用时直接复位为 all 并清空目标，与最低构建号、更新说明的清理口径一致。
    /// </summary>
    private async Task<AndroidTargetValidation> ValidateTargetsAsync(
        MobileAndroidNativeUpdatePolicyRequest request,
        MobileAndroidNativeUpdatePolicy? current
    )
    {
        // 缺省作用域 = 保持现有灰度范围（只在启用保存时；停用本来就会整体复位）。
        // 关键防线：不认识作用域的旧管理页只改说明再保存，不能把灰度中的强制安装悄悄放大到全量。
        if (
            NormalizeOptional(request.TargetScope) is null
            && request.Enabled
            && scope.SupportsTargeting
            && current is not null
            && current.TargetScope != AppUpdateTargetScopes.All
        )
        {
            return AndroidTargetValidation.Ok(await LoadTargetsAsync(current));
        }

        var requestedScope =
            NormalizeOptional(request.TargetScope)?.ToLowerInvariant()
            ?? AppUpdateTargetScopes.All;
        if (
            requestedScope
            is not (
                AppUpdateTargetScopes.All
                or AppUpdateTargetScopes.Stores
                or AppUpdateTargetScopes.Devices
            )
        )
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetScopeInvalid,
                    "目标范围必须是 all、stores 或 devices"
                )
            );
        }

        if (requestedScope != AppUpdateTargetScopes.All && !scope.SupportsTargeting)
        {
            // 明确拒绝而不是静默忽略，避免有人以为灰度生效、实际却对全量设备强制。
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetScopeNotSupported,
                    $"{scope.PolicyLabel}不支持按门店或设备投放"
                )
            );
        }

        if (!request.Enabled || requestedScope == AppUpdateTargetScopes.All)
        {
            return AndroidTargetValidation.Ok(AndroidPolicyTargets.All);
        }

        return requestedScope == AppUpdateTargetScopes.Stores
            ? await ValidateStoreTargetsAsync(request.TargetStoreGuids)
            : await ValidateDeviceTargetsAsync(request.TargetDeviceRegistrationIds);
    }

    private async Task<AndroidTargetValidation> ValidateStoreTargetsAsync(
        IReadOnlyCollection<string>? requestedStoreGuids
    )
    {
        var requested = (requestedStoreGuids ?? Array.Empty<string>())
            .Select(NormalizeOptional)
            .Where(item => item is not null)
            // 与 iOS 原生策略一致：合法 GUID 先规范化成小写标准格式再查库，不依赖数据库排序规则的大小写行为。
            .Select(item => NormalizeStoreGuid(item!))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (requested.Count == 0)
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetStoresRequired,
                    "按分店投放时至少选择一个活动分店"
                )
            );
        }

        var activeStores = await db.Queryable<Store>()
            .Where(item => item.IsActive && !item.IsDeleted && requested.Contains(item.StoreGUID))
            .ToListAsync();
        // 保存库内 canonical 的 StoreGUID，避免大小写变体存成匹配不上的旧值。
        var canonical = activeStores.ToDictionary(
            item => item.StoreGUID,
            item => item.StoreGUID,
            StringComparer.OrdinalIgnoreCase
        );
        if (requested.Any(item => !canonical.ContainsKey(item)))
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetStoresInvalid,
                    "目标分店必须全部处于活动状态"
                )
            );
        }

        return AndroidTargetValidation.Ok(
            new AndroidPolicyTargets(
                AppUpdateTargetScopes.Stores,
                requested.Select(item => canonical[item]).ToList(),
                new List<int>()
            )
        );
    }

    private async Task<AndroidTargetValidation> ValidateDeviceTargetsAsync(
        IReadOnlyCollection<int>? requestedDeviceIds
    )
    {
        var requested = (requestedDeviceIds ?? Array.Empty<int>())
            .Where(item => item > 0)
            .Distinct()
            .OrderBy(item => item)
            .ToList();
        if (requested.Count == 0)
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetDevicesRequired,
                    "按设备投放时至少选择一台设备"
                )
            );
        }

        if (posmDb is null)
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.DeviceDbUnavailable,
                    "设备库不可用，无法按设备投放"
                )
            );
        }

        var devices = await posmDb.Queryable<POSM_设备注册信息表>()
            .Where(item => requested.Contains(item.ID))
            .ToListAsync();
        var validIds = devices
            .Where(item =>
                item.设备状态 == (int)DeviceStatus.启用
                && string.Equals(
                    item.设备系统,
                    DeviceRegistrationDeviceSystems.AndroidTablet,
                    StringComparison.OrdinalIgnoreCase
                )
            )
            .Select(item => item.ID)
            .ToHashSet();
        if (requested.Any(item => !validIds.Contains(item)))
        {
            return AndroidTargetValidation.Fail(
                ValidationError(
                    MobileAndroidNativeUpdatePolicyErrorCodes.TargetDevicesInvalid,
                    "目标设备必须全部是已启用的安卓平板"
                )
            );
        }

        return AndroidTargetValidation.Ok(
            new AndroidPolicyTargets(
                AppUpdateTargetScopes.Devices,
                new List<string>(),
                requested
            )
        );
    }

    /// <summary>
    /// 给响应附上已选设备的设备编号 / 门店 / 备注。只读展示用：查不到（设备库不可用、记录被清理）就不附，
    /// 不影响策略本身；失败也不能拖垮读取或保存的结果。
    /// </summary>
    private async Task<MobileAndroidNativeUpdatePolicyDto> WithTargetDeviceDetailsAsync(
        MobileAndroidNativeUpdatePolicyDto dto
    )
    {
        if (posmDb is null || dto.TargetDeviceRegistrationIds.Count == 0)
        {
            return dto;
        }

        try
        {
            var ids = dto.TargetDeviceRegistrationIds;
            var devices = await posmDb.Queryable<POSM_设备注册信息表>()
                .Where(item => ids.Contains(item.ID))
                .ToListAsync();
            dto.TargetDevices = devices
                .OrderBy(item => item.ID)
                .Select(item => new AndroidNativeTargetDeviceDto
                {
                    DeviceRegistrationId = item.ID,
                    SystemDeviceNumber = item.系统设备编号,
                    StoreCode = NormalizeOptional(item.分店代码),
                    Remarks = NormalizeOptional(item.备注),
                })
                .ToList();
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "{PolicyLabel}读取目标设备详情失败，响应不附带设备详情", scope.PolicyLabel);
        }

        return dto;
    }

    private async Task<AndroidPolicyTargets> LoadTargetsAsync(MobileAndroidNativeUpdatePolicy? policy)
    {
        // 不支持投放的作用域不读目标表；没有策略行也没有目标。
        if (policy is null || !scope.SupportsTargeting)
        {
            return AndroidPolicyTargets.All;
        }

        var rows = await db.Queryable<MobileAndroidNativeUpdatePolicyTarget>()
            .Where(item => item.PolicyId == policy.Id && !item.IsDeleted)
            .ToListAsync();
        return new AndroidPolicyTargets(
            policy.TargetScope,
            rows
                .Where(item => item.TargetType == AndroidNativeUpdateTargetTypes.Store && item.StoreGuid is not null)
                .Select(item => item.StoreGuid!)
                .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
                .ToList(),
            rows
                .Where(item => item.TargetType == AndroidNativeUpdateTargetTypes.Device && item.DeviceRegistrationId is not null)
                .Select(item => item.DeviceRegistrationId!.Value)
                .OrderBy(item => item)
                .ToList()
        );
    }

    private static List<MobileAndroidNativeUpdatePolicyTarget> BuildTargetRows(
        Guid policyId,
        AndroidPolicyTargets targets,
        DateTime now,
        string user
    ) =>
        targets
            .StoreGuids.Select(storeGuid => new MobileAndroidNativeUpdatePolicyTarget
            {
                Id = Guid.NewGuid(),
                PolicyId = policyId,
                TargetType = AndroidNativeUpdateTargetTypes.Store,
                StoreGuid = storeGuid,
                CreatedAt = now,
                CreatedBy = user,
                IsDeleted = false,
            })
            .Concat(
                targets.DeviceRegistrationIds.Select(deviceId => new MobileAndroidNativeUpdatePolicyTarget
                {
                    Id = Guid.NewGuid(),
                    PolicyId = policyId,
                    TargetType = AndroidNativeUpdateTargetTypes.Device,
                    DeviceRegistrationId = deviceId,
                    CreatedAt = now,
                    CreatedBy = user,
                    IsDeleted = false,
                })
            )
            .ToList();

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
        MobileAndroidLatestBuildDto? latest,
        AndroidPolicyTargets targets
    ) =>
        policy is null
            ? new MobileAndroidNativeUpdatePolicyDto { LatestBuild = latest }
            : new MobileAndroidNativeUpdatePolicyDto
            {
                Enabled = policy.Enabled,
                MinimumSupportedBuildNumber = policy.MinimumSupportedBuildNumber,
                ReleaseMessage = policy.ReleaseMessage,
                TargetScope = targets.Scope,
                TargetStoreGuids = targets.StoreGuids.ToList(),
                TargetDeviceRegistrationIds = targets.DeviceRegistrationIds.ToList(),
                PolicyVersion = policy.PolicyVersion,
                UpdatedAt = AsUtc(policy.UpdatedAt),
                UpdatedBy = policy.UpdatedBy,
                LatestBuild = latest,
            };

    private static bool IsSamePolicy(
        MobileAndroidNativeUpdatePolicy existing,
        AndroidPolicyTargets existingTargets,
        bool enabled,
        int? minimumBuildNumber,
        string? releaseMessage,
        AndroidPolicyTargets targets
    ) =>
        existing.Enabled == enabled
        && existing.MinimumSupportedBuildNumber == minimumBuildNumber
        && string.Equals(existing.ReleaseMessage, releaseMessage, StringComparison.Ordinal)
        && string.Equals(existing.TargetScope, targets.Scope, StringComparison.Ordinal)
        && existingTargets.SameTargets(targets);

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

    /// <summary>
    /// 硬件识别码的 SHA-256：对 trim 并转小写后的原文取 UTF-8，输出小写 hex。平板端必须用同一口径。
    /// </summary>
    internal static string HardwareIdSha256(string hardwareId) =>
        Convert
            .ToHexString(
                System.Security.Cryptography.SHA256.HashData(
                    System.Text.Encoding.UTF8.GetBytes(hardwareId.Trim().ToLowerInvariant())
                )
            )
            .ToLowerInvariant();

    private static string NormalizeStoreGuid(string value) =>
        Guid.TryParse(value, out var parsed) ? parsed.ToString() : value.Trim();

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
    ILogger<PosIpadAndroidNativeUpdatePolicyService> logger,
    // 设备注册信息在 POSM 库；未注入时只能按全量或按门店投放，按设备投放会被拒绝。
    ISqlSugarClient? posmDb = null
)
    : AndroidNativeUpdatePolicyServiceBase(
        db,
        mobileAppBuildService,
        logger,
        AndroidNativeUpdatePolicyScope.PosIpadAndroid,
        publicBuildsEnabled: true,
        posmDb
    ),
        IPosIpadAndroidNativeUpdatePolicyService;
