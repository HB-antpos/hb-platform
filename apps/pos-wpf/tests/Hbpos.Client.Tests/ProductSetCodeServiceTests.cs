using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using InMemoryAppSettingsRepository = Hbpos.Client.Tests.CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository;

namespace Hbpos.Client.Tests;

public sealed class ProductSetCodeServiceTests
{
    private const string Store = "1042";

    [Fact]
    public async Task First_sync_asks_without_a_version_then_shows_and_stores_the_list()
    {
        var api = new SetCodesApiClient { Response = List("v1", "S-RED") };
        var settings = new InMemoryAppSettingsRepository();
        var directory = new ProductSetCodeDirectory();

        await new ProductSetCodeService(api, settings, directory).SyncAsync(Store);

        Assert.Equal([(Store, (string?)null)], api.Requests);
        Assert.Equal("S-RED", ItemNumber(directory));

        // 断网重启：内存是空的，只读本机那份也能显示。
        var afterRestart = new ProductSetCodeDirectory();
        await new ProductSetCodeService(new SetCodesApiClient(), settings, afterRestart).LoadAsync(Store);
        Assert.Equal("S-RED", ItemNumber(afterRestart));
    }

    [Fact]
    public async Task Later_sync_sends_the_stored_version_and_keeps_the_list_when_nothing_changed()
    {
        var api = new SetCodesApiClient { Response = List("v1", "S-RED") };
        var settings = new InMemoryAppSettingsRepository();
        var directory = new ProductSetCodeDirectory();
        var service = new ProductSetCodeService(api, settings, directory);
        await service.SyncAsync(Store);

        // 没变化：不写库（写就会抛），清单原样留着。
        api.Response = new CatalogSetCodesResponse(Store, "v1", Changed: false, []);
        settings.FailWrites = true;
        await service.SyncAsync(Store);

        Assert.Equal([(Store, null), (Store, "v1")], api.Requests);
        Assert.Equal("S-RED", ItemNumber(directory));

        // 有新的：换掉内存和本机那份。
        api.Response = List("v2", "S-RED-NEW");
        settings.FailWrites = false;
        await service.SyncAsync(Store);

        Assert.Equal("S-RED-NEW", ItemNumber(directory));
        Assert.Contains("v2", settings.Values[ProductSetCodeService.SettingsKey], StringComparison.Ordinal);
    }

    [Fact]
    public async Task Another_stores_list_is_dropped_and_downloaded_again()
    {
        var api = new SetCodesApiClient { Response = List("v1", "S-RED") };
        var settings = new InMemoryAppSettingsRepository();
        var directory = new ProductSetCodeDirectory();
        var service = new ProductSetCodeService(api, settings, directory);
        await service.SyncAsync(Store);

        await service.LoadAsync("1013");
        Assert.Null(directory.Find(Store, "100", "P-SET", null));

        api.Response = new CatalogSetCodesResponse("1013", "v1", Changed: true, [new("100", "P-SET", SetCodeId: "set-1", SetItemNumber: "S-1013")]);
        await service.SyncAsync("1013");

        Assert.Equal(("1013", null), api.Requests[^1]);
        Assert.Equal("S-1013", directory.Find("1013", "100", "P-SET", null)?.SetItemNumber);
    }

    [Theory]
    [InlineData("{ broken")]
    [InlineData("null")]
    [InlineData("""{"storeCode":"1042","version":"v1","changed":true}""")]
    public async Task Unreadable_stored_list_counts_as_missing(string stored)
    {
        var api = new SetCodesApiClient { Response = List("v2", "S-RED") };
        var settings = new InMemoryAppSettingsRepository();
        settings.Values[ProductSetCodeService.SettingsKey] = stored;
        var directory = new ProductSetCodeDirectory();
        var service = new ProductSetCodeService(api, settings, directory);

        await service.LoadAsync(Store);
        Assert.Null(directory.Find(Store, "100", "P-SET", null));

        await service.SyncAsync(Store);
        Assert.Equal([(Store, (string?)null)], api.Requests);
        Assert.Equal("S-RED", ItemNumber(directory));
    }

    [Fact]
    public async Task Failed_sync_throws_but_keeps_showing_the_stored_list()
    {
        var api = new SetCodesApiClient { Response = List("v1", "S-RED") };
        var settings = new InMemoryAppSettingsRepository();
        await new ProductSetCodeService(api, settings, new ProductSetCodeDirectory()).SyncAsync(Store);
        var directory = new ProductSetCodeDirectory();

        api.Exception = new HttpRequestException("network down");
        await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ProductSetCodeService(api, settings, directory).SyncAsync(Store));

        Assert.Equal("S-RED", ItemNumber(directory));
    }

    [Fact]
    public async Task Request_gives_up_by_itself_when_the_server_never_answers()
    {
        // 目录接口的 HttpClient 不设超时：服务器一直不应答时要自己放弃，不能拖住目录同步。
        var service = new ProductSetCodeService(
            new SetCodesApiClient { HangUntilCanceled = true },
            new InMemoryAppSettingsRepository(),
            new ProductSetCodeDirectory())
        {
            RequestTimeout = TimeSpan.FromMilliseconds(50)
        };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.SyncAsync(Store).WaitAsync(TimeSpan.FromSeconds(20)));
    }

    [Fact]
    public async Task Canceling_the_caller_stops_the_request_without_waiting_for_its_own_limit()
    {
        using var caller = new CancellationTokenSource();
        var service = new ProductSetCodeService(
            new SetCodesApiClient { HangUntilCanceled = true },
            new InMemoryAppSettingsRepository(),
            new ProductSetCodeDirectory());

        var sync = service.SyncAsync(Store, caller.Token);
        await caller.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => sync.WaitAsync(TimeSpan.FromSeconds(20)));
    }

    private static string? ItemNumber(ProductSetCodeDirectory directory) =>
        directory.Find(Store, "100", "P-SET", null)?.SetItemNumber;

    private static CatalogSetCodesResponse List(string version, string itemNumber) =>
        new(Store, version, Changed: true, [new CatalogSetCodeDto("100", "P-SET", SetCodeId: "set-1", SetItemNumber: itemNumber)]);

    private sealed class SetCodesApiClient : ICatalogApiClient
    {
        public CatalogSetCodesResponse? Response { get; set; }

        public Exception? Exception { get; set; }

        public bool HangUntilCanceled { get; set; }

        public List<(string StoreCode, string? KnownVersion)> Requests { get; } = [];

        public async Task<CatalogSetCodesResponse> GetSetCodesAsync(
            string storeCode,
            string? knownVersion,
            CancellationToken cancellationToken = default)
        {
            Requests.Add((storeCode, knownVersion));
            if (HangUntilCanceled)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken);
            }

            return Exception is null ? Response! : throw Exception;
        }

        public Task<CatalogSyncPageResponse> GetSellableItemsPageAsync(string storeCode, string? cursor, int pageSize, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogCompareResponse> CompareSellableItemsAsync(CatalogCompareRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogPromotionsResponse> GetPromotionRulesAsync(string storeCode, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogSpecialProductsPageResponse> GetSpecialProductsPageAsync(string storeCode, string? cursor, int pageSize, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogCodeConflictsResponse> GetCodeConflictsAsync(string storeCode, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogLookupResponse?> LookupSellableItemAsync(string storeCode, string lookupCode, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<CatalogSpecialProductMarkResponse> MarkSpecialProductAsync(CatalogSpecialProductMarkRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
