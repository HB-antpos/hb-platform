using System.Text.Json;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Wpf.Services;

public interface IProductSetCodeService
{
    /// <summary>把本机存着的那份载进内存，断网开机也能显示。</summary>
    Task LoadAsync(string storeCode, CancellationToken cancellationToken = default);

    /// <summary>问服务器有没有新的，有就换进内存并存到本机。拿不到会抛异常，手上那份照旧能用。</summary>
    Task SyncAsync(string storeCode, CancellationToken cancellationToken = default);
}

/// <summary>套装码清单（<see cref="ProductSetCodeDirectory"/>）的载入和更新。整份存成一个本机设置项，不单独建表。</summary>
public sealed class ProductSetCodeService(
    ICatalogApiClient catalogApiClient,
    ILocalAppSettingsRepository settings,
    ProductSetCodeDirectory directory) : IProductSetCodeService
{
    internal const string SettingsKey = "Catalog:ProductSetCodes";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    // 目录接口的 HttpClient 不设超时，这里自己限时：服务器不应答也不能一直拖着商品目录同步。
    internal TimeSpan RequestTimeout { get; init; } = TimeSpan.FromSeconds(60);

    public async Task LoadAsync(string storeCode, CancellationToken cancellationToken = default)
    {
        directory.Replace(await ReadStoredAsync(storeCode, cancellationToken).ConfigureAwait(false));
    }

    public async Task SyncAsync(string storeCode, CancellationToken cancellationToken = default)
    {
        // 每次都从本机库重新读：换过服务器时本机库也换了，不能拿内存里旧服务器那份的版本去问。
        var stored = await ReadStoredAsync(storeCode, cancellationToken).ConfigureAwait(false);
        directory.Replace(stored);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(RequestTimeout);
        var latest = await catalogApiClient
            .GetSetCodesAsync(storeCode, stored?.Version, timeout.Token)
            .ConfigureAwait(false);
        if (!latest.Changed)
        {
            return;
        }

        directory.Replace(latest);
        await settings
            .SetValueAsync(SettingsKey, JsonSerializer.Serialize(latest, JsonOptions), cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>没拉过、存坏了、或者是换店之前那家的，都返回 null，下次重新拿整份。</summary>
    private async Task<CatalogSetCodesResponse?> ReadStoredAsync(string storeCode, CancellationToken cancellationToken)
    {
        var json = await settings.GetValueAsync(SettingsKey, cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<CatalogSetCodesResponse>(json, JsonOptions) is { Items: not null } stored &&
                string.Equals(stored.StoreCode, storeCode.Trim(), StringComparison.OrdinalIgnoreCase)
                    ? stored
                    : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
