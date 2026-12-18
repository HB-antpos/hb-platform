using System.Diagnostics;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Wpf.Services;

public interface IRemoteLookupRefreshService
{
    Task<RemoteLookupRefreshResult> RefreshLookupAsync(
        string storeCode,
        string lookupCode,
        CancellationToken cancellationToken = default);
}

public sealed record RemoteLookupRefreshResult(
    string StoreCode,
    string LookupCode,
    bool Found,
    SellableItemDto? Item,
    int DeletedCount,
    IReadOnlyList<SellableItemDto>? Candidates = null)
{
    /// <summary>
    /// 这个码当前可售的全部候选：一码多品时是服务端带回的整组，否则（含旧版服务端）只有 Item 一条。
    /// </summary>
    public IReadOnlyList<SellableItemDto> AvailableCandidates =>
        Candidates is { Count: > 1 } ? Candidates : Item is null ? [] : [Item];

    public bool Updated => Found && Item is not null;

    public bool Deleted => !Found;
}

public sealed class RemoteLookupRefreshService(
    ILocalCatalogRepository localCatalogRepository,
    ICatalogApiClient catalogApiClient) : IRemoteLookupRefreshService
{
    public async Task<RemoteLookupRefreshResult> RefreshLookupAsync(
        string storeCode,
        string lookupCode,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(storeCode);
        ArgumentException.ThrowIfNullOrWhiteSpace(lookupCode);

        var stopwatch = Stopwatch.StartNew();
        Log($"refresh start storeCode={storeCode} lookupCode={lookupCode}");
        try
        {
            Log($"catalog api lookup dispatch storeCode={storeCode} lookupCode={lookupCode}");
            var response = await catalogApiClient.LookupSellableItemAsync(storeCode, lookupCode, cancellationToken);
            if (response is { Found: true })
            {
                if (response.Item is null)
                {
                    throw new CatalogApiException("Catalog lookup response was found but did not include an item.");
                }

                var item = response.Item.ToSellableItemDto();
                // 中文注释：HTTP 返回后续体回到调用方上下文（扫码加购链路是 UI 线程），而目录写事务（BEGIN IMMEDIATE）
                // 遇上目录同步提交最长会等锁 5 秒（busy_timeout）。本地写库放进线程池；返回值不变，
                // 调用方 PosTerminalWorkflowService 在它自己 await 之后的上下文（UI 线程）回写购物车。
                await Task.Run(() => localCatalogRepository.UpsertSellableItemsAsync([item], cancellationToken));
                stopwatch.Stop();
                Log($"refresh completed storeCode={storeCode} lookupCode={lookupCode} found=True upserted=1 deleted=0 productCode={item.ProductCode} referenceCode={item.ReferenceCode ?? "<null>"} elapsedMs={stopwatch.ElapsedMilliseconds}");
                // 本地主目录每个码只存胜出项；其它候选只用来刷新内存索引、待选卡片和购物车，本地候选表仍由目录同步整店替换。
                var candidates = response.Candidates is { Count: > 1 }
                    ? response.Candidates.Select(candidate => candidate.ToSellableItemDto()).ToArray()
                    : null;
                return new RemoteLookupRefreshResult(storeCode, lookupCode, true, item, 0, candidates);
            }

            var deleteLookupCode = response is null
                ? lookupCode
                : GetDeleteLookupCode(response);
            // 删除本地失效条目同样是写事务，理由同上，放进线程池。
            var deletedCount = await Task.Run(() => localCatalogRepository.DeleteByLookupCodesAsync(
                storeCode,
                [deleteLookupCode],
                cancellationToken));

            stopwatch.Stop();
            Log($"refresh completed storeCode={storeCode} lookupCode={lookupCode} found=False upserted=0 deleted={deletedCount} deleteLookupCode={deleteLookupCode} elapsedMs={stopwatch.ElapsedMilliseconds}");
            return new RemoteLookupRefreshResult(storeCode, lookupCode, false, null, deletedCount);
        }
        catch (OperationCanceledException ex)
        {
            stopwatch.Stop();
            Log($"refresh canceled storeCode={storeCode} lookupCode={lookupCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
            throw;
        }
        catch (Exception ex)
        {
            stopwatch.Stop();
            Log($"refresh failed storeCode={storeCode} lookupCode={lookupCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
            throw;
        }
    }

    private static string GetDeleteLookupCode(CatalogLookupResponse response)
    {
        if (!string.IsNullOrWhiteSpace(response.LookupCodeNormalized))
        {
            return response.LookupCodeNormalized;
        }

        return response.LookupCode;
    }

    private static void Log(string message)
    {
        ConsoleLog.Write("RemoteLookupRefresh", message);
    }
}
