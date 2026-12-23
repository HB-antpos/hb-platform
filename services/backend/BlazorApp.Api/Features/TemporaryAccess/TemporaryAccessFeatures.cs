using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Http;

namespace BlazorApp.Api.Features.TemporaryAccess;

/// <param name="Key">功能标识，存进 TemporaryAccessGrant.FeatureKey，上线后不能改名。</param>
/// <param name="RouteName">移动端页面路由名，与 NavigationService 的 FullAppMenu 一致。</param>
/// <param name="Permission">这个功能的正式权限码：店长必须自己持有才能授予，店员已持有就不需要临时授权。</param>
/// <param name="ApiPrefixes">临时权限只在这些接口前缀下放行 Permission；空 = 不在任何接口上放行。</param>
internal sealed record TemporaryAccessFeature(
    string Key,
    string RouteName,
    string Permission,
    IReadOnlyList<PathString> ApiPrefixes
);

/// <summary>
/// 店长能临时授予的功能清单，写死在服务端：清单外的功能一律授不出去，也不会生效。
/// 按「页面 + 接口前缀」放行而不是只看权限码，是因为一个权限码常常管着好几个页面
/// （StoreProducts.View 同时管扫码查询、商品进销和分店价格列表）。
/// 往清单里加功能前要确认：接口按分店收口（见 TemporaryAccessRequest），并且页面不显示店员不该看的数据。
/// </summary>
internal static class TemporaryAccessFeatures
{
    public static IReadOnlyList<TemporaryAccessFeature> All { get; } =
    [
        // 扫码查询的读接口登录即可用，不靠 StoreProducts.View 放行，所以接口前缀留空：
        // 临时授权只让页面出现，分店价格等靠同一权限码拦截的接口照样不通，读接口也照样不返回进货价。
        new("product-query", "product-query", Permissions.StoreProducts.View, []),
        // 商品进销与扫码查询共用正式权限码，但要单独授予。它的单店接口同样登录即可用（只含数量与零售额，没有进货价），
        // 前缀也留空；「各分店销量」要另一个权限（Reports.ProductMovementView），临时授权打不开。
        new("product-insights", "product-insights", Permissions.StoreProducts.View, []),
        // 季节商品只读，不含进货价；但会显示其他分店的进货、销量和理论存货，这是该功能本身的内容。
        new(
            "seasonal-product-insights",
            "seasonal-product-insights",
            Permissions.SeasonalProductInsights.View,
            ["/api/react/v1/seasonal-product-insights"]
        ),
        new(
            "price-updates",
            "price-updates",
            Permissions.StoreProducts.PriceUpdates,
            ["/api/react/v1/store-product-maintenance/price-update-tasks"]
        ),
        new("packing", "packing", Permissions.StorePacking.Use, ["/api/react/v1/packing"]),
    ];

    public static TemporaryAccessFeature? Find(string? key) =>
        All.FirstOrDefault(feature => string.Equals(feature.Key, key?.Trim(), StringComparison.Ordinal));

    /// <summary>权限码有没有可能被临时放行；鉴权处理器先用它挡掉绝大多数请求，不查库。</summary>
    public static bool IsTemporaryPermission(string permission) =>
        All.Any(feature =>
            feature.ApiPrefixes.Count > 0
            && string.Equals(feature.Permission, permission, StringComparison.OrdinalIgnoreCase));

    public static TemporaryAccessFeature? FindForRequest(string permission, PathString path) =>
        All.FirstOrDefault(feature =>
            string.Equals(feature.Permission, permission, StringComparison.OrdinalIgnoreCase)
            && feature.ApiPrefixes.Any(prefix =>
                path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase)));
}

/// <summary>
/// 本次请求是靠临时权限放行的，以及只能碰哪几家分店。
/// 正式权限的分店范围是「账号关联的全部分店」，临时权限只在授权的那家店有效；
/// 鉴权处理器放行时记下来，打包和价格更新据此把范围收窄，否则在 A 店上班的人能顺带操作 B 店。
/// </summary>
internal static class TemporaryAccessRequest
{
    private static string Key(string permission) => $"TemporaryAccess:{permission}";

    public static void Record(HttpContext context, string permission, IReadOnlyCollection<string> storeCodes) =>
        context.Items[Key(permission)] = storeCodes;

    /// <summary>null = 不是靠临时权限放行的，不用收窄。</summary>
    public static IReadOnlyCollection<string>? FindStoreCodes(HttpContext? context, string permission) =>
        context?.Items.TryGetValue(Key(permission), out var value) == true
            ? value as IReadOnlyCollection<string>
            : null;
}
