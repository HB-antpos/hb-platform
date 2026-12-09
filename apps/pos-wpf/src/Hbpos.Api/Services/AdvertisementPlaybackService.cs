using BlazorApp.Shared.Models.HBweb;
using Hbpos.Api.Data;
using Hbpos.Contracts.Advertisements;
using SqlSugar;

namespace Hbpos.Api.Services;

public interface IAdvertisementPlaybackService
{
    Task<AdvertisementPlaybackResponse> GetActiveAsync(
        string storeCode,
        string? deviceSystem,
        string? deviceCode,
        int take,
        CancellationToken cancellationToken);
}

public sealed class AdvertisementPlaybackService(HbposSqlSugarContext dbContext)
    : IAdvertisementPlaybackService
{
    private const int DefaultTake = 20;
    private const int MaxTake = 50;

    public async Task<AdvertisementPlaybackResponse> GetActiveAsync(
        string storeCode,
        string? deviceSystem,
        string? deviceCode,
        int take,
        CancellationToken cancellationToken)
    {
        var normalizedStoreCode = NormalizeStoreCode(storeCode);
        var generatedAt = DateTimeOffset.UtcNow;
        var normalizedTake = NormalizeTake(take);

        // 旧版 WPF 收银机不下发广告（规则见 AdvertisementClientEligibility），平板不受影响。
        if (!await IsClientEligibleAsync(normalizedStoreCode, deviceSystem, deviceCode))
        {
            return new AdvertisementPlaybackResponse(
                normalizedStoreCode,
                generatedAt,
                Array.Empty<AdvertisementPlaybackItemDto>());
        }

        // 直接查询管理主库，只返回当前门店可播放且仍在有效期内的广告。
        // 投放设备用同一条语句带出来：分两次查的话，中间恰好改了或删了广告，就会把「只投平板」误当成「全部设备」下发。
        var advertisements = await dbContext.MainDb.Queryable<Advertisement>()
            .LeftJoin<AdvertisementDeviceTarget>((ad, target) => target.AdvertisementId == ad.Id)
            .Where((ad, target) => !ad.IsDeleted
                && ad.IsEnabled
                && ad.EffectiveStart <= generatedAt.UtcDateTime
                && ad.EffectiveEnd >= generatedAt.UtcDateTime
                && (!SqlFunc.Subqueryable<AdvertisementStore>()
                    .Where(store => store.AdvertisementId == ad.Id)
                    .Any()
                    || SqlFunc.Subqueryable<AdvertisementStore>()
                    .Where(store => !store.IsDeleted
                        && store.AdvertisementId == ad.Id
                        && store.StoreCode == normalizedStoreCode)
                    .Any()))
            .OrderBy((ad, target) => ad.SortOrder, OrderByType.Asc)
            .OrderBy((ad, target) => ad.CreatedAt, OrderByType.Desc)
            .Select((ad, target) => new { Advertisement = ad, Target = target })
            .ToListAsync(cancellationToken);

        return new AdvertisementPlaybackResponse(
            normalizedStoreCode,
            generatedAt,
            // 先按投放设备过滤再截取条数，否则投给别的设备的广告会占掉名额，本机该播的反而下发不到。
            // 单店有效广告只有几十条，在内存里过滤即可，规则与主后台共用一份。
            advertisements
                .Where(item => AdvertisementDeviceTargets.IsTargeted(item.Target, deviceSystem, deviceCode))
                .Take(normalizedTake)
                .Select(item => MapToDto(item.Advertisement))
                .ToArray());
    }

    private async Task<bool> IsClientEligibleAsync(string storeCode, string? deviceSystem, string? deviceCode)
    {
        DeviceVersionRow? registration = null;
        var normalizedDeviceCode = deviceCode?.Trim();
        if (!string.IsNullOrEmpty(normalizedDeviceCode))
        {
            // 版本以心跳写进登记表的为准：旧版 WPF 拉广告时不带版本号，只能从登记表查。
            // （分店代码, 系统设备编号）在登记表上唯一，最多一行。
            registration = await dbContext.PosmDb.Ado.SqlQuerySingleAsync<DeviceVersionRow>(
                """
                SELECT [设备系统] AS DeviceSystem, [应用版本] AS AppVersion
                FROM [POSM_设备注册信息表]
                WHERE [分店代码] = @StoreCode
                  AND [系统设备编号] = @DeviceCode
                """,
                new SugarParameter("@StoreCode", storeCode),
                new SugarParameter("@DeviceCode", normalizedDeviceCode));
        }

        return AdvertisementClientEligibility.IsEligible(
            registration?.DeviceSystem,
            deviceSystem,
            registration?.AppVersion);
    }

    private sealed class DeviceVersionRow
    {
        public string? DeviceSystem { get; set; }

        public string? AppVersion { get; set; }
    }

    private static AdvertisementPlaybackItemDto MapToDto(Advertisement advertisement)
    {
        return new AdvertisementPlaybackItemDto(
            advertisement.Id,
            advertisement.Title,
            advertisement.Description,
            NormalizeMediaType(advertisement.MediaType),
            advertisement.MediaUrl,
            advertisement.ThumbnailUrl,
            advertisement.ObjectKey,
            advertisement.OriginalFileName,
            advertisement.ContentType,
            advertisement.FileSize,
            ToOffset(advertisement.EffectiveStart),
            ToOffset(advertisement.EffectiveEnd),
            advertisement.SortOrder,
            NormalizeOrientation(advertisement.Orientation),
            advertisement.MediaWidth,
            advertisement.MediaHeight);
    }

    private static string NormalizeOrientation(string? value)
    {
        // 客显协议用小写；库里存 PascalCase，空值或未知值一律按 any（两处都播），与加版式前的行为一致。
        return AdvertisementOrientations.Normalize(value) switch
        {
            AdvertisementOrientations.Landscape => "landscape",
            AdvertisementOrientations.Portrait => "portrait",
            _ => "any",
        };
    }

    private static string NormalizeMediaType(string value)
    {
        return string.Equals(value.Trim(), "video", StringComparison.OrdinalIgnoreCase)
            ? "video"
            : "image";
    }

    private static DateTimeOffset ToOffset(DateTime value)
    {
        return new DateTimeOffset(DateTime.SpecifyKind(value, DateTimeKind.Utc));
    }

    private static int NormalizeTake(int take)
    {
        // 客显轮播默认取 20 条，并限制上限，避免门店一次拉取过多素材。
        return take <= 0 ? DefaultTake : Math.Clamp(take, 1, MaxTake);
    }

    private static string NormalizeStoreCode(string? value)
    {
        return (value ?? string.Empty).Trim();
    }
}
