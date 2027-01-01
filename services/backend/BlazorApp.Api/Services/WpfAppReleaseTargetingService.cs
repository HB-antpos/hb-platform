using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Services;

/// <summary>
/// 把 WPF 更新的严格设备认证、定向策略和后台选择项集中在独立服务中，避免改变通用设备认证的兼容语义。
/// </summary>
public sealed class WpfAppReleaseTargetingService(
    WpfAppReleaseService releaseService,
    SqlSugarContext mainContext,
    POSMSqlSugarContext posmContext
) : IWpfAppReleaseTargetingService
{
    public async Task<ApiResponse<WpfUpdatePolicyDto>> SetPolicyAsync(
        WpfUpdatePolicyRequest request,
        string currentUser
    )
    {
        var targetScope = NormalizeOptional(request.TargetScope)?.ToLowerInvariant() ?? "all";
        if (targetScope == "stores")
        {
            var canonicalStoreGuids = await ResolveCanonicalStoreGuidsAsync(request.TargetStoreGuids);
            if (canonicalStoreGuids == null)
            {
                return ApiResponse<WpfUpdatePolicyDto>.Error(
                    "Every target store must be active and available.",
                    "TARGET_STORES_INVALID"
                );
            }

            if (canonicalStoreGuids.Count > 0)
            {
                request.TargetStoreGuids = canonicalStoreGuids;
            }
        }
        else if (targetScope == "devices")
        {
            if (!await AreTargetDevicesValidAsync(request.TargetDeviceRegistrationIds))
            {
                return ApiResponse<WpfUpdatePolicyDto>.Error(
                    "Every target device must be an enabled Windows POS device.",
                    "TARGET_DEVICES_INVALID"
                );
            }
        }

        return await releaseService.SetTargetedPolicyAsync(request, currentUser);
    }

    public async Task<ApiResponse<WpfUpdateCheckResponse>> CheckUpdateAsync(
        string? channel,
        string? currentVersion,
        string? deviceId,
        string? authCode
    )
    {
        var identity = await ResolveStrictDeviceIdentityAsync(deviceId, authCode);
        return await releaseService.CheckTargetedUpdateAsync(channel, currentVersion, identity);
    }

    public async Task<ApiResponse<WpfUpdateRuleListResponse>> GetRulesAsync(string? channel)
    {
        IReadOnlyList<WpfUpdateRosterDevice>? roster;
        try
        {
            roster = await LoadRosterAsync();
        }
        catch (Exception)
        {
            // 机器名单只用于「命中机器」统计；POSM 读不到时规则本身仍然要能看、能改。
            roster = null;
        }

        return await releaseService.GetRulesAsync(channel, roster);
    }

    public async Task<ApiResponse<WpfUpdateRuleDto>> SaveRuleAsync(
        string? channel,
        Guid? ruleId,
        WpfUpdateRuleRequest request,
        string currentUser
    )
    {
        var targetError = await NormalizeRuleTargetsAsync(request);
        if (targetError is { } error)
        {
            return ApiResponse<WpfUpdateRuleDto>.Error(error.Message, error.Code);
        }

        // 保存要算「会不会有机器被降级」，机器名单读不到就直接失败，不能在看不到影响的情况下放行。
        return await releaseService.SaveRuleAsync(channel, ruleId, request, currentUser, await LoadRosterAsync());
    }

    public async Task<ApiResponse<bool>> DeleteRuleAsync(
        string? channel,
        Guid ruleId,
        bool downgradeConfirmed,
        string currentUser
    )
    {
        return await releaseService.DeleteRuleAsync(
            channel, ruleId, downgradeConfirmed, currentUser, await LoadRosterAsync());
    }

    public async Task<ApiResponse<WpfUpdateRuleImpactDto>> PreviewRuleImpactAsync(
        string? channel,
        WpfUpdateRuleImpactRequest request
    )
    {
        if (request.Rule is not null && !string.Equals(request.Action?.Trim(), "delete", StringComparison.OrdinalIgnoreCase))
        {
            var targetError = await NormalizeRuleTargetsAsync(request.Rule);
            if (targetError is { } error)
            {
                return ApiResponse<WpfUpdateRuleImpactDto>.Error(error.Message, error.Code);
            }
        }

        return await releaseService.PreviewRuleImpactAsync(channel, request, await LoadRosterAsync());
    }

    /// <summary>
    /// 规则请求里的分店 / 机器目标校验，口径与默认策略完全一致：分店必须有效（并换成库里的 canonical StoreGUID），
    /// 机器必须是同一硬件最新一条登记、启用中的 Windows POS。
    /// </summary>
    private async Task<(string Message, string Code)?> NormalizeRuleTargetsAsync(WpfUpdateRuleRequest request)
    {
        var scope = NormalizeOptional(request.TargetScope)?.ToLowerInvariant();
        if (scope == "stores")
        {
            var canonicalStoreGuids = await ResolveCanonicalStoreGuidsAsync(request.TargetStoreGuids);
            if (canonicalStoreGuids == null)
            {
                return ("Every target store must be active and available.", "TARGET_STORES_INVALID");
            }

            request.TargetStoreGuids = canonicalStoreGuids;
        }
        else if (scope == "devices" && !await AreTargetDevicesValidAsync(request.TargetDeviceRegistrationIds))
        {
            return ("Every target device must be an enabled Windows POS device.", "TARGET_DEVICES_INVALID");
        }

        return null;
    }

    /// <summary>
    /// 全部可被推送的 Windows 收银机（同一硬件只取最新一条登记、且启用中），带当前分店和最近一次上报的版本。
    /// 口径与更新检查的严格设备认证、目标机器选项一致。
    /// </summary>
    private async Task<IReadOnlyList<WpfUpdateRosterDevice>> LoadRosterAsync()
    {
        var devices = await posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(device =>
                device.设备硬件识别码.Trim() != string.Empty
                && !SqlFunc.Subqueryable<POSM_设备注册信息表>()
                    .Where(newerDevice =>
                        newerDevice.设备硬件识别码 == device.设备硬件识别码
                        && newerDevice.ID > device.ID)
                    .Any()
                && device.设备状态 == (int)DeviceStatus.启用
                && device.设备类型 == "POS"
                && device.设备系统 == "Windows"
            )
            .ToListAsync();
        // 只带出注册主键、机器编号、分店和版本，不把硬件识别码和授权码带出这个服务。
        return devices
            .Select(device => new WpfUpdateRosterDevice
            {
                DeviceRegistrationId = device.ID,
                SystemDeviceNumber = device.系统设备编号,
                StoreCode = NormalizeOptional(device.分店代码),
                AppVersion = NormalizeOptional(device.应用版本),
            })
            .ToList();
    }

    /// <summary>
    /// 把请求里的分店 GUID 换成库里有效分店的 canonical StoreGUID（保证大小写变体不会保存成不可匹配的旧值）；
    /// 有任何一家不是有效分店时返回 null。
    /// </summary>
    private async Task<List<string>?> ResolveCanonicalStoreGuidsAsync(IEnumerable<string>? storeGuids)
    {
        var requestedStoreGuids = (storeGuids ?? Array.Empty<string>())
            .Select(NormalizeOptional)
            .Where(value => value is not null)
            .Select(value => value!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (requestedStoreGuids.Count == 0)
        {
            return requestedStoreGuids;
        }

        var activeStores = await mainContext.Db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .ToListAsync();
        var storesByGuid = activeStores.ToDictionary(
            store => store.StoreGUID,
            StringComparer.OrdinalIgnoreCase
        );
        if (requestedStoreGuids.Any(guid => !storesByGuid.ContainsKey(guid)))
        {
            return null;
        }

        return requestedStoreGuids.Select(guid => storesByGuid[guid].StoreGUID).ToList();
    }

    /// <summary>目标机器是否都是「同一硬件最新一条登记、启用中的 Windows POS」。</summary>
    private async Task<bool> AreTargetDevicesValidAsync(IEnumerable<int>? deviceRegistrationIds)
    {
        var requestedDeviceIds = (deviceRegistrationIds ?? Array.Empty<int>())
            .Where(id => id > 0)
            .Distinct()
            .ToList();
        if (requestedDeviceIds.Count == 0)
        {
            return true;
        }

        var devices = await posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(device => requestedDeviceIds.Contains(device.ID))
            .ToListAsync();
        var hardwareIds = devices
            .Select(device => device.设备硬件识别码)
            .Where(hardwareId => !string.IsNullOrWhiteSpace(hardwareId))
            .Distinct(StringComparer.Ordinal)
            .ToList();
        var latestDeviceIds = await GetLatestDeviceRegistrationIdsAsync(hardwareIds);
        var validDeviceIds = devices
            .Where(device =>
                !string.IsNullOrWhiteSpace(device.设备硬件识别码)
                && latestDeviceIds.Contains(device.ID)
                && device.设备状态 == (int)DeviceStatus.启用
                && string.Equals(device.设备类型, "POS", StringComparison.OrdinalIgnoreCase)
                && string.Equals(device.设备系统, "Windows", StringComparison.OrdinalIgnoreCase)
            )
            .Select(device => device.ID)
            .ToHashSet();
        return requestedDeviceIds.All(validDeviceIds.Contains);
    }

    public async Task<ApiResponse<WpfUpdateTargetStoreOptionsResponse>> GetStoreOptionsAsync()
    {
        var items = await mainContext.Db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .OrderBy(store => store.StoreCode)
            .Select(store => new WpfUpdateTargetStoreOptionDto
            {
                StoreGuid = store.StoreGUID,
                StoreCode = store.StoreCode,
                StoreName = store.StoreName,
            })
            .ToListAsync();

        return ApiResponse<WpfUpdateTargetStoreOptionsResponse>.OK(
            new WpfUpdateTargetStoreOptionsResponse { Items = items }
        );
    }

    public async Task<ApiResponse<PagedResult<WpfUpdateTargetDeviceOptionDto>>> GetDeviceOptionsAsync(
        int page,
        int pageSize,
        string? keyword
    )
    {
        var normalizedKeyword = NormalizeOptional(keyword);
        var normalizedPage = Math.Max(page, 1);
        var normalizedPageSize = Math.Clamp(pageSize, 1, 100);
        var query = posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(device =>
                device.设备硬件识别码.Trim() != string.Empty
                && !SqlFunc.Subqueryable<POSM_设备注册信息表>()
                    .Where(newerDevice =>
                        newerDevice.设备硬件识别码 == device.设备硬件识别码
                        && newerDevice.ID > device.ID)
                    .Any()
                && device.设备状态 == (int)DeviceStatus.启用
                && device.设备类型 == "POS"
                && device.设备系统 == "Windows"
            );
        if (normalizedKeyword is not null)
        {
            query = query.Where(device =>
                device.系统设备编号.Contains(normalizedKeyword)
                || (device.分店代码 ?? string.Empty).Contains(normalizedKeyword)
                || (device.备注 ?? string.Empty).Contains(normalizedKeyword)
            );
        }

        var total = await query.CountAsync();
        var devices = await query
            .OrderByDescending(device => device.创建时间)
            .Skip((normalizedPage - 1) * normalizedPageSize)
            .Take(normalizedPageSize)
            .ToListAsync();
        var storeCodes = devices
            .Select(device => NormalizeOptional(device.分店代码))
            .Where(code => code is not null)
            .Select(code => code!)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        var stores = storeCodes.Count == 0
            ? new List<Store>()
            : await mainContext.Db.Queryable<Store>()
                .Where(store => storeCodes.Contains(store.StoreCode) && !store.IsDeleted)
                .ToListAsync();
        var storeNames = stores.ToDictionary(
            store => store.StoreCode,
            store => store.StoreName,
            StringComparer.OrdinalIgnoreCase
        );

        // 目标选择接口只返回注册主键和展示信息，绝不向后台界面泄露授权码或完整硬件识别码。
        var items = devices.Select(device => new WpfUpdateTargetDeviceOptionDto
        {
            DeviceRegistrationId = device.ID,
            SystemDeviceNumber = device.系统设备编号,
            StoreCode = device.分店代码,
            StoreName = NormalizeOptional(device.分店代码) is { } storeCode
                && storeNames.TryGetValue(storeCode, out var storeName)
                    ? storeName
                    : null,
            Remarks = device.备注,
        }).ToList();

        return ApiResponse<PagedResult<WpfUpdateTargetDeviceOptionDto>>.OK(
            new PagedResult<WpfUpdateTargetDeviceOptionDto>
            {
                Items = items,
                Total = total,
                Page = normalizedPage,
                PageSize = normalizedPageSize,
            }
        );
    }

    private async Task<WpfUpdateCheckDeviceIdentity?> ResolveStrictDeviceIdentityAsync(
        string? deviceId,
        string? authCode
    )
    {
        var normalizedDeviceId = NormalizeOptional(deviceId);
        var normalizedAuthCode = NormalizeOptional(authCode);
        if (normalizedDeviceId is null || normalizedAuthCode is null)
        {
            return null;
        }

        // 只按 hardwareId 取全局最新登记记录，再在内存逐字段校验。若先按旧授权码、状态等过滤，
        // 同一硬件换码或禁用后会错误回退命中较旧的启用记录。
        var device = await posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(item => item.设备硬件识别码 == normalizedDeviceId)
            .OrderByDescending(item => item.ID)
            .FirstAsync();
        if (
            device == null
            || !string.Equals(device.设备硬件识别码, normalizedDeviceId, StringComparison.Ordinal)
            || !string.Equals(device.设备授权码, normalizedAuthCode, StringComparison.Ordinal)
            || device.设备状态 != (int)DeviceStatus.启用
            || !string.Equals(device.设备类型, "POS", StringComparison.OrdinalIgnoreCase)
            || !string.Equals(device.设备系统, "Windows", StringComparison.OrdinalIgnoreCase)
        )
        {
            return null;
        }

        return new WpfUpdateCheckDeviceIdentity
        {
            DeviceRegistrationId = device.ID,
            StoreCode = NormalizeOptional(device.分店代码),
        };
    }

    private async Task<HashSet<int>> GetLatestDeviceRegistrationIdsAsync(
        List<string>? hardwareIds = null
    )
    {
        var query = posmContext.Db.Queryable<POSM_设备注册信息表>()
            .Where(device => device.设备硬件识别码.Trim() != string.Empty);
        if (hardwareIds is not null)
        {
            query = query.Where(device => hardwareIds.Contains(device.设备硬件识别码));
        }

        var latestDeviceIds = await query
            .GroupBy(device => device.设备硬件识别码)
            .Select(device => SqlFunc.AggregateMax(device.ID))
            .ToListAsync();
        return latestDeviceIds.ToHashSet();
    }

    private static string? NormalizeOptional(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

}
