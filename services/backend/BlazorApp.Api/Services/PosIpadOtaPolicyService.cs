using System.Globalization;
using System.Text.RegularExpressions;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Services;

public sealed partial class PosIpadOtaPolicyService(
    ISqlSugarClient db,
    ILogger<PosIpadOtaPolicyService> logger,
    // 设备注册信息在 POSM 库；未注入时设备覆盖层自动关闭，行为与改造前一致（单测与旧调用方不受影响）。
    ISqlSugarClient? posmDb = null
) : IPosIpadOtaPolicyService
{
    private const string ProductionEnvironment = "production";
    private const string ReleaseChannelPrefix = "pos-ipad-release-";

    // 安卓平板发布的 channel 统一带这个前缀（仍满足 POS API 的 pos-ipad-release- 校验），
    // 一眼能分出平台，也防止把 iOS 发布登记成安卓或反过来。
    private const string AndroidReleaseChannelPrefix = "pos-ipad-release-android-";
    private static readonly Regex ChannelPattern = new(
        "^pos-ipad-release-[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$",
        RegexOptions.Compiled
    );
    private static readonly Regex RuntimeVersionPattern = new(
        "^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$",
        RegexOptions.Compiled
    );
    private static readonly Regex GitCommitPattern = new(
        "^[0-9a-f]{7,120}$",
        RegexOptions.Compiled | RegexOptions.IgnoreCase
    );

    public async Task<ApiResponse<List<PosIpadOtaReleaseDto>>> GetReleasesAsync(
        string? platform = null
    )
    {
        if (!PosIpadOtaPlatforms.TryNormalize(platform, out var normalizedPlatform))
        {
            return ApiResponse<List<PosIpadOtaReleaseDto>>.Error(
                PlatformInvalidMessage,
                PlatformInvalidCode
            );
        }

        var releases = await db.Queryable<PosIpadOtaRelease>()
            .Where(item =>
                item.Environment == ProductionEnvironment
                && item.Platform == normalizedPlatform
                && !item.IsDeleted
            )
            .OrderByDescending(item => item.PublishedAtUtc)
            .Take(200)
            .ToListAsync();
        return ApiResponse<List<PosIpadOtaReleaseDto>>.OK(releases.Select(MapRelease).ToList());
    }

    public async Task<ApiResponse<PosIpadOtaChannelPreflightDto>> PreflightReleaseChannelAsync(
        PosIpadOtaChannelPreflightRequest request
    )
    {
        if (!TryNormalizeReleaseChannel(request.Channel, out var channel))
        {
            return ApiResponse<PosIpadOtaChannelPreflightDto>.Error(
                "OTA channel 无效",
                "OTA_CHANNEL_INVALID"
            );
        }

        var registered = await db.Queryable<PosIpadOtaRelease>()
            .AnyAsync(item =>
                item.Environment == ProductionEnvironment
                && item.Channel == channel
                && !item.IsDeleted
            );
        if (registered)
        {
            return ApiResponse<PosIpadOtaChannelPreflightDto>.Error(
                "OTA channel 已登记",
                "OTA_CHANNEL_ALREADY_REGISTERED"
            );
        }

        return ApiResponse<PosIpadOtaChannelPreflightDto>.OK(
            new PosIpadOtaChannelPreflightDto
            {
                Channel = channel,
                Available = true,
            }
        );
    }

    public async Task<ApiResponse<PosIpadOtaReleaseDto>> CreateReleaseAsync(
        PosIpadOtaReleaseCreateRequest request,
        string currentUser
    )
    {
        if (!PosIpadOtaPlatforms.TryNormalize(request.Platform, out var platform))
        {
            return ReleaseError(PlatformInvalidCode, PlatformInvalidMessage);
        }

        // 一条发布只属于一个平台：本平台的 update ID 必填，另一平台的必须为空。
        var android = platform == PosIpadOtaPlatforms.Android;
        var updateGroupId = NormalizeGuid(request.UpdateGroupId);
        var platformUpdateId = NormalizeGuid(
            android ? request.AndroidUpdateId : request.IosUpdateId
        );
        if (updateGroupId is null || platformUpdateId is null)
        {
            return ReleaseError(
                "OTA_RELEASE_ID_INVALID",
                android
                    ? "Update group ID 和 Android update ID 必须是 UUID"
                    : "Update group ID 和 iOS update ID 必须是 UUID"
            );
        }

        if (NormalizeOptional(android ? request.IosUpdateId : request.AndroidUpdateId) is not null)
        {
            return ReleaseError(
                "OTA_RELEASE_PLATFORM_ID_UNEXPECTED",
                android
                    ? "安卓发布不能带 iOS update ID"
                    : "iOS 发布不能带 Android update ID"
            );
        }

        if (!TryNormalizeReleaseChannel(request.Channel, out var channel))
        {
            return ReleaseError("OTA_CHANNEL_INVALID", "OTA channel 无效");
        }

        if (
            channel.StartsWith(AndroidReleaseChannelPrefix, StringComparison.Ordinal)
            != android
        )
        {
            return ReleaseError(
                "OTA_CHANNEL_PLATFORM_MISMATCH",
                android
                    ? $"安卓发布的 channel 必须以 {AndroidReleaseChannelPrefix} 开头"
                    : $"iOS 发布的 channel 不能以 {AndroidReleaseChannelPrefix} 开头"
            );
        }

        var runtimeVersion = NormalizeOptional(request.RuntimeVersion);
        if (runtimeVersion is null || !RuntimeVersionPattern.IsMatch(runtimeVersion))
        {
            return ReleaseError("OTA_RUNTIME_INVALID", "OTA runtimeVersion 无效");
        }

        var gitCommit = NormalizeOptional(request.GitCommitHash)?.ToLowerInvariant();
        if (gitCommit is not null && !GitCommitPattern.IsMatch(gitCommit))
        {
            return ReleaseError("OTA_GIT_COMMIT_INVALID", "Git commit hash 无效");
        }

        var dashboardUrl = NormalizeOptional(request.DashboardUrl);
        if (dashboardUrl is not null && !TryNormalizeHttpsUrl(dashboardUrl, out dashboardUrl))
        {
            return ReleaseError("OTA_DASHBOARD_URL_INVALID", "OTA dashboard URL 必须使用 HTTPS");
        }

        PosIpadOtaRelease? rollbackOf = null;
        if (request.IsRollback)
        {
            if (request.RollbackOfReleaseId is null)
            {
                return ReleaseError(
                    "OTA_ROLLBACK_SOURCE_REQUIRED",
                    "回退发布必须指定原发布"
                );
            }

            rollbackOf = await db.Queryable<PosIpadOtaRelease>()
                .FirstAsync(item =>
                    item.Id == request.RollbackOfReleaseId.Value
                    && item.Environment == ProductionEnvironment
                    && item.Platform == platform
                    && !item.IsDeleted
                );
            if (rollbackOf is null)
            {
                return ReleaseError(
                    "OTA_ROLLBACK_SOURCE_INVALID",
                    "回退原发布不存在"
                );
            }
        }
        else if (request.RollbackOfReleaseId is not null)
        {
            return ReleaseError(
                "OTA_ROLLBACK_SOURCE_UNEXPECTED",
                "非回退发布不能指定回退原发布"
            );
        }

        var explicitPublishedAt = request.PublishedAtUtc.HasValue;
        var publishedAt = explicitPublishedAt
            ? NormalizeUtc(request.PublishedAtUtc!.Value)
            : DateTime.UtcNow;
        var facts = new NormalizedOtaReleaseFacts(
            platform,
            updateGroupId,
            android ? null : platformUpdateId,
            android ? platformUpdateId : null,
            channel,
            runtimeVersion!,
            gitCommit,
            dashboardUrl,
            publishedAt,
            explicitPublishedAt,
            request.IsRollback,
            rollbackOf?.Id
        );
        var existing = await FindReleaseConflictsAsync(
            updateGroupId,
            platformUpdateId,
            channel
        );
        if (existing.Count > 0)
        {
            if (
                existing.Count == 1
                && IsSameReleaseFacts(existing[0], facts)
            )
            {
                return ApiResponse<PosIpadOtaReleaseDto>.OK(
                    MapRelease(existing[0]),
                    "OTA 发布事实已登记"
                );
            }

            return ReleaseError(
                "OTA_RELEASE_CONFLICT",
                "Update group、update ID 或 channel 已登记不同的不可变发布事实"
            );
        }

        var now = DateTime.UtcNow;
        var entity = new PosIpadOtaRelease
        {
            Id = Guid.NewGuid(),
            Environment = ProductionEnvironment,
            Platform = facts.Platform,
            UpdateGroupId = facts.UpdateGroupId,
            IosUpdateId = facts.IosUpdateId,
            AndroidUpdateId = facts.AndroidUpdateId,
            Channel = facts.Channel,
            RuntimeVersion = facts.RuntimeVersion,
            GitCommitHash = facts.GitCommitHash,
            DashboardUrl = facts.DashboardUrl,
            PublishedAtUtc = facts.PublishedAtUtc,
            IsRollback = facts.IsRollback,
            RollbackOfReleaseId = facts.RollbackOfReleaseId,
            CreatedAt = now,
            CreatedBy = NormalizeUser(currentUser),
            UpdatedAt = null,
            IsDeleted = false,
        };

        try
        {
            await db.Insertable(entity).ExecuteCommandAsync();
        }
        catch (Exception ex) when (AppUpdatePolicyMutationLock.IsUniqueConflict(ex))
        {
            logger.LogInformation(ex, "OTA 发布事实并发重复登记，转为读取既有记录");
            existing = await FindReleaseConflictsAsync(
                updateGroupId,
                platformUpdateId,
                channel
            );
            if (
                existing.Count == 1
                && IsSameReleaseFacts(existing[0], facts)
            )
            {
                return ApiResponse<PosIpadOtaReleaseDto>.OK(
                    MapRelease(existing[0]),
                    "OTA 发布事实已登记"
                );
            }

            return ReleaseError(
                "OTA_RELEASE_CONFLICT",
                "Update group、update ID 或 channel 已登记不同的不可变发布事实"
            );
        }

        return ApiResponse<PosIpadOtaReleaseDto>.OK(
            MapRelease(entity),
            android ? "安卓平板 OTA 发布事实登记成功" : "iPad OTA 发布事实登记成功"
        );
    }

    public async Task<ApiResponse<PosIpadOtaRolloutDto>> GetRolloutAsync(string? platform = null)
    {
        if (!PosIpadOtaPlatforms.TryNormalize(platform, out var normalizedPlatform))
        {
            return RolloutError(PlatformInvalidCode, PlatformInvalidMessage);
        }

        var rollout = await db.Queryable<PosIpadOtaRollout>()
            .Where(item =>
                item.Environment == ProductionEnvironment
                && item.Platform == normalizedPlatform
                && !item.IsDeleted
            )
            .OrderByDescending(item => item.PolicyVersion)
            .FirstAsync();
        return ApiResponse<PosIpadOtaRolloutDto>.OK(
            rollout is null
                ? EmptyRollout(normalizedPlatform)
                : await MapRolloutAsync(rollout)
        );
    }

    public async Task<ApiResponse<PosIpadOtaRolloutDto>> SetRolloutAsync(
        PosIpadOtaRolloutRequest request,
        string currentUser,
        string? platform = null
    )
    {
        if (!PosIpadOtaPlatforms.TryNormalize(platform, out var normalizedPlatform))
        {
            return RolloutError(PlatformInvalidCode, PlatformInvalidMessage);
        }

        if (!request.ExpectedPolicyVersion.HasValue)
        {
            var current = await db.Queryable<PosIpadOtaRollout>()
                .Where(item =>
                    item.Environment == ProductionEnvironment
                    && item.Platform == normalizedPlatform
                    && !item.IsDeleted
                )
                .OrderByDescending(item => item.PolicyVersion)
                .FirstAsync();
            return RolloutVersionError(
                AppUpdatePolicyErrorCodes.VersionRequired,
                request.ExpectedPolicyVersion,
                current?.PolicyVersion ?? 0
            );
        }

        if (!request.Enabled)
        {
            return await DisableRolloutAsync(
                currentUser,
                request.ExpectedPolicyVersion.Value,
                normalizedPlatform
            );
        }

        if (request.ReleaseId is null)
        {
            return RolloutError(
                "OTA_RELEASE_REQUIRED",
                "启用 rollout 必须选择已登记的 OTA 发布"
            );
        }

        var message = NormalizeOptional(request.ReleaseMessage);
        if (message?.Length > 1000)
        {
            return RolloutError(
                "RELEASE_MESSAGE_TOO_LONG",
                "更新说明不能超过 1000 个字符"
            );
        }

        PosIpadOtaRolloutDto? saved = null;
        ApiResponse<PosIpadOtaRolloutDto>? validationError = null;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            await AppUpdatePolicyMutationLock.AcquireAsync(
                db,
                $"app-update-policy:ota-rollout:{ProductionEnvironment}"
            );
            var release = await db.Queryable<PosIpadOtaRelease>()
                .FirstAsync(item =>
                    item.Id == request.ReleaseId.Value
                    && item.Environment == ProductionEnvironment
                    && !item.IsDeleted
                );
            if (release is null)
            {
                validationError = RolloutError(
                    "OTA_RELEASE_INVALID",
                    "OTA 发布不存在"
                );
                return;
            }

            // 基线只能指向本平台的发布：iPad 基线指到安卓包（或反过来）会让设备下载到别的平台的更新。
            if (release.Platform != normalizedPlatform)
            {
                validationError = RolloutError(
                    ReleasePlatformMismatchCode,
                    ReleasePlatformMismatchMessage
                );
                return;
            }

            var targetValidation = await ValidateTargetsAsync(
                request.TargetScope,
                request.TargetStoreGuids
            );
            if (!targetValidation.Success)
            {
                validationError = RolloutError(
                    targetValidation.ErrorCode!,
                    targetValidation.Message!
                );
                return;
            }

            // 乐观并发只比对本平台的版本；新版本号仍取全环境最大值 + 1（PolicyVersion 在环境内唯一）。
            var allRows = await db.Queryable<PosIpadOtaRollout>()
                .Where(item => item.Environment == ProductionEnvironment && !item.IsDeleted)
                .ToListAsync();
            var rows = allRows.Where(item => item.Platform == normalizedPlatform).ToList();
            var activeRows = rows.Where(item => item.Enabled).ToList();
            var actualPolicyVersion = rows.Count == 0
                ? 0
                : rows.Max(item => item.PolicyVersion);
            if (activeRows.Count == 1)
            {
                var active = activeRows[0];
                var activeTargets = await db.Queryable<PosIpadOtaRolloutTarget>()
                    .Where(item =>
                        item.RolloutId == active.Id && !item.IsDeleted
                    )
                    .Select(item => item.StoreGuid)
                    .ToListAsync();
                if (
                    IsSameRollout(
                        active,
                        activeTargets,
                        release.Id,
                        request.ForceUpdate,
                        targetValidation.TargetScope,
                        targetValidation.StoreGuids,
                        message
                    )
                )
                {
                    saved = await MapRolloutAsync(active, release);
                    return;
                }
            }

            if (request.ExpectedPolicyVersion.Value != actualPolicyVersion)
            {
                validationError = RolloutVersionError(
                    AppUpdatePolicyErrorCodes.VersionConflict,
                    request.ExpectedPolicyVersion,
                    actualPolicyVersion
                );
                return;
            }

            var now = DateTime.UtcNow;
            foreach (var active in activeRows)
            {
                active.Enabled = false;
                active.UpdatedAt = now;
                active.UpdatedBy = NormalizeUser(currentUser);
            }

            if (activeRows.Count > 0)
            {
                await db.Updateable(activeRows).ExecuteCommandAsync();
            }

            var rollout = new PosIpadOtaRollout
            {
                Id = Guid.NewGuid(),
                Environment = ProductionEnvironment,
                Platform = normalizedPlatform,
                ReleaseId = release.Id,
                ForceUpdate = request.ForceUpdate,
                TargetScope = targetValidation.TargetScope,
                ReleaseMessage = message,
                Enabled = true,
                PolicyVersion = allRows.Count == 0 ? 1 : allRows.Max(item => item.PolicyVersion) + 1,
                CreatedAt = now,
                CreatedBy = NormalizeUser(currentUser),
                UpdatedAt = now,
                UpdatedBy = NormalizeUser(currentUser),
                IsDeleted = false,
            };
            await db.Insertable(rollout).ExecuteCommandAsync();

            if (targetValidation.StoreGuids.Count > 0)
            {
                var targets = targetValidation.StoreGuids.Select(storeGuid =>
                    new PosIpadOtaRolloutTarget
                    {
                        Id = Guid.NewGuid(),
                        RolloutId = rollout.Id,
                        StoreGuid = storeGuid,
                        CreatedAt = now,
                        CreatedBy = NormalizeUser(currentUser),
                        UpdatedAt = null,
                        IsDeleted = false,
                    }
                ).ToList();
                await db.Insertable(targets).ExecuteCommandAsync();
            }

            saved = await MapRolloutAsync(rollout, release);
        });

        if (validationError is not null)
        {
            return validationError;
        }

        if (!transaction.IsSuccess || saved is null)
        {
            logger.LogError(transaction.ErrorException, "iPad OTA rollout 事务保存失败");
            return RolloutError(
                "OTA_ROLLOUT_SAVE_FAILED",
                "iPad OTA rollout 保存失败"
            );
        }

        return ApiResponse<PosIpadOtaRolloutDto>.OK(saved);
    }

    public async Task<PosIpadOtaDecisionDto> GetDecisionAsync(
        PosIpadOtaDecisionRequest request
    )
    {
        var selected = await ResolveDecisionAsync(request, PosIpadOtaPlatforms.Ios);
        return selected is null
            ? NoOtaDecision()
            : new PosIpadOtaDecisionDto
            {
                State = selected.State,
                PolicyVersion = selected.PolicyVersion,
                Channel = selected.Release.Channel,
                RuntimeVersion = selected.Release.RuntimeVersion,
                IosUpdateId = selected.Release.IosUpdateId,
                UpdateGroupId = selected.Release.UpdateGroupId,
                ReleaseMessage = selected.ReleaseMessage,
            };
    }

    public async Task<PosIpadAndroidOtaDecisionDto> GetAndroidDecisionAsync(
        PosIpadOtaDecisionRequest request
    )
    {
        var selected = await ResolveDecisionAsync(request, PosIpadOtaPlatforms.Android);
        return selected is null
            ? new PosIpadAndroidOtaDecisionDto()
            : new PosIpadAndroidOtaDecisionDto
            {
                State = selected.State,
                PolicyVersion = selected.PolicyVersion,
                Channel = selected.Release.Channel,
                RuntimeVersion = selected.Release.RuntimeVersion,
                AndroidUpdateId = selected.Release.AndroidUpdateId,
                UpdateGroupId = selected.Release.UpdateGroupId,
                ReleaseMessage = selected.ReleaseMessage,
            };
    }

    /// <summary>
    /// 某平台的 OTA 决策；null 表示「不需要更新」。平台由调用入口决定（iPad / 安卓平板各一个内部接口），
    /// 设备层、分店层、基线层与最终发布全部只看本平台的行，iPad 的覆盖不会遮住同店安卓平板，反之亦然。
    /// </summary>
    private async Task<SelectedOtaDecision?> ResolveDecisionAsync(
        PosIpadOtaDecisionRequest request,
        string platform
    )
    {
        var store = await ResolveActiveStoreAsync(request.StoreCode);
        if (store is null)
        {
            return null;
        }

        // 关键：三层按 设备 → 分店 → 全局基线 依次查找，先命中的层就是最终结论，
        // 即使该层结论是「已是目标版本 / runtime 不符」也不再回落到下一层，
        // 否则被钉在旧版本的设备一到目标就会立刻被基线拉走。
        var layer = await ResolveDecisionLayerAsync(request, store, platform);
        if (layer is null)
        {
            return null;
        }

        var release = await db.Queryable<PosIpadOtaRelease>()
            .FirstAsync(item =>
                item.Id == layer.ReleaseId
                && item.Environment == ProductionEnvironment
                && item.Platform == platform
                && !item.IsDeleted
            );
        var targetUpdateId = release is null
            ? null
            : platform == PosIpadOtaPlatforms.Android
                ? release.AndroidUpdateId
                : release.IosUpdateId;
        if (
            release is null
            || targetUpdateId is null
            || !string.Equals(
                NormalizeOptional(request.RuntimeVersion),
                release.RuntimeVersion,
                StringComparison.Ordinal
            )
            || string.Equals(
                NormalizeOptional(request.CurrentUpdateId),
                targetUpdateId,
                StringComparison.OrdinalIgnoreCase
            )
            || string.Equals(
                NormalizeOptional(request.CurrentUpdateGroupId),
                release.UpdateGroupId,
                StringComparison.OrdinalIgnoreCase
            )
        )
        {
            return null;
        }

        return new SelectedOtaDecision(
            layer.ForceUpdate ? AppUpdateStates.Required : AppUpdateStates.Optional,
            layer.PolicyVersion.ToString(CultureInfo.InvariantCulture),
            release,
            layer.ReleaseMessage
        );
    }

    private async Task<OtaDecisionLayer?> ResolveDecisionLayerAsync(
        PosIpadOtaDecisionRequest request,
        Store store,
        string platform
    )
    {
        var now = DateTime.UtcNow;

        // ① 设备覆盖：同硬件、同分店的所有注册记录都算同一台设备（重新激活会产生新注册 ID）。
        var deviceIds = await ResolveDeviceRegistrationIdsAsync(request, store, platform);
        if (deviceIds.Count > 0)
        {
            var deviceAssignment = await db.Queryable<PosIpadOtaAssignment>()
                .Where(item =>
                    item.Environment == ProductionEnvironment
                    && item.Platform == platform
                    && item.Enabled
                    && !item.IsDeleted
                    && item.TargetType == PosIpadOtaAssignmentTargetTypes.Device
                    && item.DeviceRegistrationId != null
                    && deviceIds.Contains(item.DeviceRegistrationId.Value)
                    && (item.ExpiresAtUtc == null || item.ExpiresAtUtc > now)
                )
                .OrderByDescending(item => item.PolicyVersion)
                .FirstAsync();
            if (deviceAssignment is not null)
            {
                return OtaDecisionLayer.From(deviceAssignment);
            }
        }

        // ② 分店覆盖（只看本平台的覆盖）
        var storeAssignment = await db.Queryable<PosIpadOtaAssignment>()
            .Where(item =>
                item.Environment == ProductionEnvironment
                && item.Platform == platform
                && item.Enabled
                && !item.IsDeleted
                && item.TargetType == PosIpadOtaAssignmentTargetTypes.Store
                && item.StoreGuid == store.StoreGUID
                && (item.ExpiresAtUtc == null || item.ExpiresAtUtc > now)
            )
            .OrderByDescending(item => item.PolicyVersion)
            .FirstAsync();
        if (storeAssignment is not null)
        {
            return OtaDecisionLayer.From(storeAssignment);
        }

        // ③ 全局基线（每个平台各自一条）
        var rollout = await db.Queryable<PosIpadOtaRollout>()
            .FirstAsync(item =>
                item.Environment == ProductionEnvironment
                && item.Platform == platform
                && item.Enabled
                && !item.IsDeleted
            );
        if (rollout is null || !await MatchesTargetAsync(rollout, store.StoreGUID))
        {
            return null;
        }

        return OtaDecisionLayer.From(rollout);
    }

    private async Task<ApiResponse<PosIpadOtaRolloutDto>> DisableRolloutAsync(
        string currentUser,
        long expectedPolicyVersion,
        string platform
    )
    {
        PosIpadOtaRolloutDto? saved = null;
        ApiResponse<PosIpadOtaRolloutDto>? validationError = null;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            await AppUpdatePolicyMutationLock.AcquireAsync(
                db,
                $"app-update-policy:ota-rollout:{ProductionEnvironment}"
            );
            var allRows = await db.Queryable<PosIpadOtaRollout>()
                .Where(item =>
                    item.Environment == ProductionEnvironment && !item.IsDeleted
                )
                .ToListAsync();
            var rows = allRows.Where(item => item.Platform == platform).ToList();
            var activeRows = rows
                .Where(item => item.Enabled)
                .OrderByDescending(item => item.PolicyVersion)
                .ToList();
            var actualPolicyVersion = rows.Count == 0
                ? 0
                : rows.Max(item => item.PolicyVersion);
            if (activeRows.Count == 0)
            {
                var latest = rows
                    .OrderByDescending(item => item.PolicyVersion)
                    .FirstOrDefault();
                saved = latest is null
                    ? EmptyRollout(platform)
                    : await MapRolloutAsync(latest);
                return;
            }

            if (expectedPolicyVersion != actualPolicyVersion)
            {
                validationError = RolloutVersionError(
                    AppUpdatePolicyErrorCodes.VersionConflict,
                    expectedPolicyVersion,
                    actualPolicyVersion
                );
                return;
            }

            var source = activeRows[0];
            var sourceTargets = await db.Queryable<PosIpadOtaRolloutTarget>()
                .Where(item =>
                    item.RolloutId == source.Id && !item.IsDeleted
                )
                .Select(item => item.StoreGuid)
                .ToListAsync();
            var now = DateTime.UtcNow;
            foreach (var active in activeRows)
            {
                active.Enabled = false;
                active.UpdatedAt = now;
                active.UpdatedBy = NormalizeUser(currentUser);
            }
            await db.Updateable(activeRows).ExecuteCommandAsync();

            var disabledEvent = new PosIpadOtaRollout
            {
                Id = Guid.NewGuid(),
                Environment = ProductionEnvironment,
                Platform = platform,
                ReleaseId = source.ReleaseId,
                ForceUpdate = source.ForceUpdate,
                TargetScope = source.TargetScope,
                ReleaseMessage = source.ReleaseMessage,
                Enabled = false,
                PolicyVersion = allRows.Max(item => item.PolicyVersion) + 1,
                CreatedAt = now,
                CreatedBy = NormalizeUser(currentUser),
                UpdatedAt = now,
                UpdatedBy = NormalizeUser(currentUser),
                IsDeleted = false,
            };
            await db.Insertable(disabledEvent).ExecuteCommandAsync();
            if (sourceTargets.Count > 0)
            {
                var targets = sourceTargets.Select(storeGuid =>
                    new PosIpadOtaRolloutTarget
                    {
                        Id = Guid.NewGuid(),
                        RolloutId = disabledEvent.Id,
                        StoreGuid = storeGuid,
                        CreatedAt = now,
                        CreatedBy = NormalizeUser(currentUser),
                        UpdatedAt = null,
                        IsDeleted = false,
                    }
                ).ToList();
                await db.Insertable(targets).ExecuteCommandAsync();
            }

            saved = await MapRolloutAsync(disabledEvent);
        });

        if (validationError is not null)
        {
            return validationError;
        }

        if (!transaction.IsSuccess || saved is null)
        {
            logger.LogError(transaction.ErrorException, "iPad OTA rollout 停用事务保存失败");
            return RolloutError(
                "OTA_ROLLOUT_SAVE_FAILED",
                "iPad OTA rollout 停用失败"
            );
        }

        return ApiResponse<PosIpadOtaRolloutDto>.OK(saved);
    }

    private async Task<TargetValidation> ValidateTargetsAsync(
        string? requestedScope,
        IReadOnlyCollection<string>? requestedStoreGuids
    )
    {
        var scope = NormalizeOptional(requestedScope)?.ToLowerInvariant()
            ?? AppUpdateTargetScopes.All;
        if (scope == AppUpdateTargetScopes.All)
        {
            return TargetValidation.All;
        }

        if (scope != AppUpdateTargetScopes.Stores)
        {
            return TargetValidation.Fail(
                "TARGET_SCOPE_INVALID",
                "目标范围必须是 all 或 stores"
            );
        }

        var requested = (requestedStoreGuids ?? Array.Empty<string>())
            .Select(NormalizeOptional)
            .Where(item => item is not null)
            .Select(item => NormalizeStoreGuid(item!))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (requested.Count == 0)
        {
            return TargetValidation.Fail(
                "TARGET_STORES_REQUIRED",
                "按分店投放时至少选择一个活动分店"
            );
        }

        var activeStores = await db.Queryable<Store>()
            .Where(item =>
                item.IsActive
                && !item.IsDeleted
                && requested.Contains(item.StoreGUID)
            )
            .ToListAsync();
        var canonical = activeStores.ToDictionary(
            item => item.StoreGUID,
            item => item.StoreGUID,
            StringComparer.OrdinalIgnoreCase
        );
        if (requested.Any(item => !canonical.ContainsKey(item)))
        {
            return TargetValidation.Fail(
                "TARGET_STORES_INVALID",
                "目标分店必须全部处于活动状态"
            );
        }

        return TargetValidation.Stores(requested.Select(item => canonical[item]).ToList());
    }

    private async Task<bool> MatchesTargetAsync(PosIpadOtaRollout rollout, string storeGuid)
    {
        if (rollout.TargetScope == AppUpdateTargetScopes.All)
        {
            return true;
        }

        if (rollout.TargetScope != AppUpdateTargetScopes.Stores)
        {
            return false;
        }

        return await db.Queryable<PosIpadOtaRolloutTarget>()
            .AnyAsync(item =>
                item.RolloutId == rollout.Id
                && item.StoreGuid == storeGuid
                && !item.IsDeleted
        );
    }

    private async Task<Store?> ResolveActiveStoreAsync(string? storeCode)
    {
        var normalized = NormalizeOptional(storeCode);
        if (normalized is null)
        {
            return null;
        }

        var normalizedLower = normalized.ToLowerInvariant();
        return await db.Queryable<Store>()
            .FirstAsync(item =>
                item.IsActive
                && !item.IsDeleted
                && item.StoreCode.ToLower() == normalizedLower
            );
    }

    private async Task<List<PosIpadOtaRelease>> FindReleaseConflictsAsync(
        string updateGroupId,
        string platformUpdateId,
        string channel
    ) =>
        // 每个发布事实同时独占 group、update ID 和 channel；任一维度复用都必须核对完整事实。
        // update ID 两个平台列都查：同一个 EAS update 不能被同时登记成 iOS 与安卓发布。
        await db.Queryable<PosIpadOtaRelease>()
            .Where(item =>
                item.Environment == ProductionEnvironment
                && (
                    item.UpdateGroupId == updateGroupId
                    || item.IosUpdateId == platformUpdateId
                    || item.AndroidUpdateId == platformUpdateId
                    || item.Channel == channel
                )
                && !item.IsDeleted
            )
            .ToListAsync();

    private static bool IsSameReleaseFacts(
        PosIpadOtaRelease existing,
        NormalizedOtaReleaseFacts expected
    ) =>
        string.Equals(existing.Platform, expected.Platform, StringComparison.Ordinal)
        && string.Equals(
            existing.UpdateGroupId,
            expected.UpdateGroupId,
            StringComparison.Ordinal
        )
        && string.Equals(
            existing.IosUpdateId,
            expected.IosUpdateId,
            StringComparison.Ordinal
        )
        && string.Equals(
            existing.AndroidUpdateId,
            expected.AndroidUpdateId,
            StringComparison.Ordinal
        )
        && string.Equals(existing.Channel, expected.Channel, StringComparison.Ordinal)
        && string.Equals(
            existing.RuntimeVersion,
            expected.RuntimeVersion,
            StringComparison.Ordinal
        )
        && string.Equals(
            existing.GitCommitHash,
            expected.GitCommitHash,
            StringComparison.OrdinalIgnoreCase
        )
        && string.Equals(
            existing.DashboardUrl,
            expected.DashboardUrl,
            StringComparison.Ordinal
        )
        && (
            !expected.HasExplicitPublishedAt
            || NormalizeUtc(existing.PublishedAtUtc)
                == expected.PublishedAtUtc
        )
        && existing.IsRollback == expected.IsRollback
        && existing.RollbackOfReleaseId == expected.RollbackOfReleaseId;

    private static bool IsSameRollout(
        PosIpadOtaRollout existing,
        IReadOnlyCollection<string> existingTargets,
        Guid releaseId,
        bool forceUpdate,
        string targetScope,
        IReadOnlyCollection<string> targetStoreGuids,
        string? releaseMessage
    ) =>
        existing.Enabled
        && existing.ReleaseId == releaseId
        && existing.ForceUpdate == forceUpdate
        && string.Equals(
            existing.TargetScope,
            targetScope,
            StringComparison.Ordinal
        )
        && string.Equals(
            existing.ReleaseMessage,
            releaseMessage,
            StringComparison.Ordinal
        )
        && HaveSameStores(existingTargets, targetStoreGuids);

    private static bool HaveSameStores(
        IEnumerable<string> left,
        IEnumerable<string> right
    ) =>
        new HashSet<string>(left, StringComparer.OrdinalIgnoreCase).SetEquals(right);

    private async Task<PosIpadOtaRolloutDto> MapRolloutAsync(
        PosIpadOtaRollout rollout,
        PosIpadOtaRelease? release = null
    )
    {
        release ??= await db.Queryable<PosIpadOtaRelease>()
            .FirstAsync(item => item.Id == rollout.ReleaseId && !item.IsDeleted);
        var targets = await db.Queryable<PosIpadOtaRolloutTarget>()
            .Where(item => item.RolloutId == rollout.Id && !item.IsDeleted)
            .ToListAsync();
        return new PosIpadOtaRolloutDto
        {
            Id = rollout.Id,
            Platform = rollout.Platform,
            Enabled = rollout.Enabled,
            PolicyVersion = rollout.PolicyVersion,
            ReleaseId = rollout.ReleaseId,
            ForceUpdate = rollout.ForceUpdate,
            TargetScope = rollout.TargetScope,
            TargetStoreGuids = targets.Select(item => item.StoreGuid).ToList(),
            ReleaseMessage = rollout.ReleaseMessage,
            Release = release is null ? null : MapRelease(release),
            UpdatedAt = rollout.UpdatedAt,
            UpdatedBy = rollout.UpdatedBy,
        };
    }

    private static PosIpadOtaReleaseDto MapRelease(PosIpadOtaRelease item) =>
        new()
        {
            Id = item.Id,
            Environment = item.Environment,
            Platform = item.Platform,
            UpdateGroupId = item.UpdateGroupId,
            IosUpdateId = item.IosUpdateId,
            AndroidUpdateId = item.AndroidUpdateId,
            Channel = item.Channel,
            RuntimeVersion = item.RuntimeVersion,
            GitCommitHash = item.GitCommitHash,
            DashboardUrl = item.DashboardUrl,
            PublishedAtUtc = item.PublishedAtUtc,
            IsRollback = item.IsRollback,
            RollbackOfReleaseId = item.RollbackOfReleaseId,
            CreatedAt = item.CreatedAt,
            CreatedBy = item.CreatedBy,
        };

    private static PosIpadOtaRolloutDto EmptyRollout(string platform) =>
        new() { Platform = platform };

    private const string PlatformInvalidCode = "OTA_PLATFORM_INVALID";
    private const string PlatformInvalidMessage = "OTA 平台只能是 ios 或 android";
    private const string ReleasePlatformMismatchCode = "OTA_RELEASE_PLATFORM_MISMATCH";
    private const string ReleasePlatformMismatchMessage = "所选 OTA 发布不属于这个平台";

    /// <summary>平台对应的设备注册系统：ios → iPadOS，android → AndroidTablet。</summary>
    private static string DeviceSystemFor(string platform) =>
        platform == PosIpadOtaPlatforms.Android
            ? DeviceRegistrationDeviceSystems.AndroidTablet
            : DeviceRegistrationDeviceSystems.IpadOs;

    private static PosIpadOtaDecisionDto NoOtaDecision() => new();

    private static string? NormalizeGuid(string? value) =>
        Guid.TryParse(NormalizeOptional(value), out var parsed)
            ? parsed.ToString()
            : null;

    private static bool TryNormalizeReleaseChannel(string? value, out string channel)
    {
        channel = NormalizeOptional(value)?.ToLowerInvariant() ?? string.Empty;
        return channel.Length <= 120
            && channel.StartsWith(ReleaseChannelPrefix, StringComparison.Ordinal)
            && ChannelPattern.IsMatch(channel);
    }

    private static string NormalizeStoreGuid(string value) =>
        Guid.TryParse(value, out var parsed) ? parsed.ToString() : value.Trim();

    private static DateTime NormalizeUtc(DateTime value) =>
        value.Kind switch
        {
            DateTimeKind.Utc => value,
            DateTimeKind.Local => value.ToUniversalTime(),
            _ => DateTime.SpecifyKind(value, DateTimeKind.Utc),
        };

    private static bool TryNormalizeHttpsUrl(string value, out string normalized)
    {
        normalized = string.Empty;
        if (
            !Uri.TryCreate(value, UriKind.Absolute, out var uri)
            || uri.Scheme != Uri.UriSchemeHttps
            || !string.IsNullOrEmpty(uri.UserInfo)
        )
        {
            return false;
        }

        normalized = uri.ToString();
        return true;
    }

    private static string NormalizeUser(string? value) =>
        NormalizeOptional(value) ?? "System";

    private static string? NormalizeOptional(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static ApiResponse<PosIpadOtaReleaseDto> ReleaseError(
        string code,
        string message
    ) => ApiResponse<PosIpadOtaReleaseDto>.Error(message, code);

    private static ApiResponse<PosIpadOtaRolloutDto> RolloutError(
        string code,
        string message
    ) => ApiResponse<PosIpadOtaRolloutDto>.Error(message, code);

    private static ApiResponse<PosIpadOtaRolloutDto> RolloutVersionError(
        string errorCode,
        long? expectedPolicyVersion,
        long actualPolicyVersion
    ) =>
        ApiResponse<PosIpadOtaRolloutDto>.Error(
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

    /// <summary>三层决策里被选中的那一层，统一成决策需要的四个字段。</summary>
    private sealed record OtaDecisionLayer(
        Guid ReleaseId,
        bool ForceUpdate,
        string? ReleaseMessage,
        long PolicyVersion
    )
    {
        public static OtaDecisionLayer From(PosIpadOtaRollout rollout) =>
            new(rollout.ReleaseId, rollout.ForceUpdate, rollout.ReleaseMessage, rollout.PolicyVersion);

        public static OtaDecisionLayer From(PosIpadOtaAssignment assignment) =>
            new(
                assignment.ReleaseId,
                assignment.ForceUpdate,
                assignment.ReleaseMessage,
                assignment.PolicyVersion
            );
    }

    /// <summary>决策命中的层与发布；由调用入口映射成各平台自己的响应结构。</summary>
    private sealed record SelectedOtaDecision(
        string State,
        string PolicyVersion,
        PosIpadOtaRelease Release,
        string? ReleaseMessage
    );

    private sealed record NormalizedOtaReleaseFacts(
        string Platform,
        string UpdateGroupId,
        string? IosUpdateId,
        string? AndroidUpdateId,
        string Channel,
        string RuntimeVersion,
        string? GitCommitHash,
        string? DashboardUrl,
        DateTime PublishedAtUtc,
        bool HasExplicitPublishedAt,
        bool IsRollback,
        Guid? RollbackOfReleaseId
    );

    private sealed record TargetValidation(
        bool Success,
        string TargetScope,
        List<string> StoreGuids,
        string? ErrorCode,
        string? Message
    )
    {
        public static TargetValidation All { get; } =
            new(true, AppUpdateTargetScopes.All, new(), null, null);

        public static TargetValidation Stores(List<string> storeGuids) =>
            new(true, AppUpdateTargetScopes.Stores, storeGuids, null, null);

        public static TargetValidation Fail(string code, string message) =>
            new(false, string.Empty, new(), code, message);
    }
}
