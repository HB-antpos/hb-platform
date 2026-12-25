using System.Collections.Concurrent;
using System.Net;
using System.Reflection;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class ProductImageVersionServiceTests
{
    private const string ShanghaiHost = "https://hotbargain-yw-2023-1300114625.cos.ap-shanghai.myqcloud.com";
    private const string SingaporeHost = "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com";
    private static readonly DateTimeOffset Now = new(2026, 9, 30, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task GetRecentVersionsAsync_只返回最近换过的白名单图片()
    {
        var recentlyReplaced = Now.AddHours(-1);
        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>
        {
            [$"{ShanghaiHost}/YW200/HB312-003.jpg"] = (HttpStatusCode.OK, recentlyReplaced),
            [$"{SingaporeHost}/250/OLD.jpg"] = (HttpStatusCode.OK, Now.AddDays(-45)),
            [$"{SingaporeHost}/250/MISSING.jpg"] = (HttpStatusCode.NotFound, null),
        });
        var service = CreateService(handler, new MemoryCache(new MemoryCacheOptions()));

        var versions = await service.GetRecentVersionsAsync(new[]
        {
            $"{ShanghaiHost}/YW200/HB312-003.jpg",
            $"{SingaporeHost}/250/OLD.jpg",
            $"{SingaporeHost}/250/MISSING.jpg",
            "https://img.supplier.example.com/a.jpg",
            "not a url",
            null,
        });

        var only = Assert.Single(versions);
        Assert.Equal($"{ShanghaiHost}/YW200/HB312-003.jpg", only.Key);
        Assert.Equal(recentlyReplaced.ToUnixTimeSeconds().ToString(), only.Value);
        // 非白名单地址绝不发请求，避免被当作任意地址探测器。
        Assert.DoesNotContain(handler.Requests.Keys, url => url.Contains("supplier.example.com"));
        Assert.All(handler.Requests.Keys, url => Assert.StartsWith("https://", url));
    }

    [Fact]
    public async Task GetRecentVersionsAsync_同一张图不同写法只探测一次且按原始地址回填()
    {
        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>
        {
            [$"{ShanghaiHost}/YW200/A.jpg"] = (HttpStatusCode.OK, Now.AddMinutes(-5)),
        });
        var service = CreateService(handler, new MemoryCache(new MemoryCacheOptions()));
        var httpSpelling = $"http://hotbargain-yw-2023-1300114625.cos.ap-shanghai.myqcloud.com/YW200/A.jpg";
        var paddedSpelling = $" {ShanghaiHost}/YW200/A.jpg?imageMogr2/thumbnail/72x72 ";

        var versions = await service.GetRecentVersionsAsync(new[] { httpSpelling, paddedSpelling });

        Assert.Equal(2, versions.Count);
        Assert.Equal(versions[httpSpelling], versions[paddedSpelling]);
        Assert.Equal(1, handler.Requests[$"{ShanghaiHost}/YW200/A.jpg"]);
    }

    [Fact]
    public async Task GetRecentVersionsAsync_成功结果进缓存_临时失败不进缓存()
    {
        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>
        {
            [$"{ShanghaiHost}/YW200/OK.jpg"] = (HttpStatusCode.OK, Now.AddMinutes(-5)),
            [$"{ShanghaiHost}/YW200/BUSY.jpg"] = (HttpStatusCode.ServiceUnavailable, null),
        });
        var service = CreateService(handler, new MemoryCache(new MemoryCacheOptions()));
        var urls = new[] { $"{ShanghaiHost}/YW200/OK.jpg", $"{ShanghaiHost}/YW200/BUSY.jpg" };

        await service.GetRecentVersionsAsync(urls);
        var second = await service.GetRecentVersionsAsync(urls);

        Assert.Single(second);
        Assert.Equal(1, handler.Requests[$"{ShanghaiHost}/YW200/OK.jpg"]);
        // 503 这类临时失败下次要重新探测，不能把“没版本号”缓存 10 分钟。
        Assert.Equal(2, handler.Requests[$"{ShanghaiHost}/YW200/BUSY.jpg"]);
    }

    [Fact]
    public async Task GetLastModifiedAsync_很久没改过的也返回_文件不存在的单独列出_查不到的两边都没有()
    {
        var longAgo = Now.AddDays(-400);
        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>
        {
            [$"{ShanghaiHost}/YW200/OLD.jpg"] = (HttpStatusCode.OK, longAgo),
            [$"{ShanghaiHost}/YW200/NEW.jpg"] = (HttpStatusCode.OK, Now.AddMinutes(-5)),
            [$"{ShanghaiHost}/YW200/GONE.jpg"] = (HttpStatusCode.NotFound, null),
            [$"{ShanghaiHost}/YW200/BUSY.jpg"] = (HttpStatusCode.ServiceUnavailable, null),
        });
        var service = CreateService(handler, new MemoryCache(new MemoryCacheOptions()));

        var result = await service.GetLastModifiedAsync(new[]
        {
            $"{ShanghaiHost}/YW200/OLD.jpg", $"{ShanghaiHost}/YW200/NEW.jpg", $"{ShanghaiHost}/YW200/GONE.jpg",
            $"{ShanghaiHost}/YW200/GONE.jpg", $"{ShanghaiHost}/YW200/BUSY.jpg", "https://img.supplier.example.com/a.jpg", null,
        });

        Assert.Equal(
            new Dictionary<string, string>
            {
                [$"{ShanghaiHost}/YW200/OLD.jpg"] = longAgo.ToUnixTimeSeconds().ToString(),
                [$"{ShanghaiHost}/YW200/NEW.jpg"] = Now.AddMinutes(-5).ToUnixTimeSeconds().ToString(),
            },
            result.Versions);
        Assert.Equal(new[] { $"{ShanghaiHost}/YW200/GONE.jpg" }, result.Missing);
        Assert.DoesNotContain(handler.Requests.Keys, url => url.Contains("supplier.example.com"));

        // 与只看 31 天的那个查询共用同一份缓存，不会对同一张图多发一次请求。
        Assert.Equal(new[] { $"{ShanghaiHost}/YW200/NEW.jpg" }, (await service.GetRecentVersionsAsync(result.Versions.Keys)).Keys);
        Assert.Equal(1, handler.Requests[$"{ShanghaiHost}/YW200/NEW.jpg"]);
    }

    [Fact]
    public async Task GetLastModifiedAsync_现查时不用缓存_结果写回缓存()
    {
        var url = $"{ShanghaiHost}/YW200/A.jpg";
        var objects = new Dictionary<string, (HttpStatusCode, DateTimeOffset?)> { [url] = (HttpStatusCode.OK, Now.AddDays(-100)) };
        var handler = new FakeCosHandler(objects);
        var controller = new ReactProductImageVersionsController(CreateService(handler, new MemoryCache(new MemoryCacheOptions())));
        async Task<string> QueryAsync(bool fresh)
        {
            var ok = Assert.IsType<OkObjectResult>(await controller.GetLastModified(new ProductImageVersionsRequest { Urls = new List<string?> { url }, Fresh = fresh }));
            return Assert.IsType<ApiResponse<ProductImageLastModified>>(ok.Value).Data!.Versions[url];
        }

        var before = await QueryAsync(fresh: false);
        // 同名覆盖：地址没变，只有修改时间变了
        objects[url] = (HttpStatusCode.OK, Now.AddMinutes(-1));

        Assert.Equal(before, await QueryAsync(fresh: false));
        var after = await QueryAsync(fresh: true);
        Assert.Equal(Now.AddMinutes(-1).ToUnixTimeSeconds().ToString(), after);
        Assert.Equal(after, await QueryAsync(fresh: false));
        Assert.Equal(2, handler.Requests[url]);

        // 现查时网络正好不通：先用几分钟内查到的，不能反过来把好好的缓存弄丢
        objects[url] = (HttpStatusCode.ServiceUnavailable, null);
        Assert.Equal(after, await QueryAsync(fresh: true));
        Assert.Equal(after, await QueryAsync(fresh: false));
        Assert.Equal(3, handler.Requests[url]);
    }

    [Fact]
    public async Task GetLastModifiedAsync_现查失败又没有缓存_如实返回查不到_不会重复再等一次()
    {
        var url = $"{ShanghaiHost}/YW200/BUSY.jpg";
        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)> { [url] = (HttpStatusCode.ServiceUnavailable, null) });

        var result = await CreateService(handler, new MemoryCache(new MemoryCacheOptions())).GetLastModifiedAsync(new[] { url }, fresh: true);

        Assert.Empty(result.Versions);
        Assert.Empty(result.Missing);
        Assert.Equal(1, handler.Requests[url]);
    }

    [Fact]
    public async Task Controller_修改时间查询_限制单次数量_空请求返回空结果()
    {
        var controller = new ReactProductImageVersionsController(CreateService(
            new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>()), new MemoryCache(new MemoryCacheOptions())));
        var tooMany = Enumerable.Range(0, ProductImageVersionService.MaxUrlsPerRequest + 1).Select(i => (string?)$"{ShanghaiHost}/{i}.jpg").ToList();

        Assert.IsType<BadRequestObjectResult>(await controller.GetLastModified(new ProductImageVersionsRequest { Urls = tooMany }));
        var empty = Assert.IsType<OkObjectResult>(await controller.GetLastModified(null));
        var payload = Assert.IsType<ApiResponse<ProductImageLastModified>>(empty.Value);
        Assert.Empty(payload.Data!.Versions);
        Assert.Empty(payload.Data.Missing);
    }

    [Fact]
    public async Task Controller_登录即可调用且限制单次数量()
    {
        Assert.NotNull(typeof(ReactProductImageVersionsController).GetCustomAttribute<AuthorizeAttribute>());

        var handler = new FakeCosHandler(new Dictionary<string, (HttpStatusCode, DateTimeOffset?)>());
        var controller = new ReactProductImageVersionsController(
            CreateService(handler, new MemoryCache(new MemoryCacheOptions())));
        var tooMany = Enumerable.Range(0, ProductImageVersionService.MaxUrlsPerRequest + 1)
            .Select(i => (string?)$"{ShanghaiHost}/YW200/{i}.jpg")
            .ToList();

        var result = await controller.GetVersions(new ProductImageVersionsRequest { Urls = tooMany });

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Empty(handler.Requests);

        var empty = Assert.IsType<OkObjectResult>(await controller.GetVersions(null));
        var payload = Assert.IsType<ApiResponse<ProductImageVersionsResult>>(empty.Value);
        Assert.Empty(payload.Data!.Versions);
    }

    private static ProductImageVersionService CreateService(FakeCosHandler handler, IMemoryCache cache) =>
        new(new HttpClient(handler), cache, new FixedTimeProvider(Now), NullLogger<ProductImageVersionService>.Instance);

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private sealed class FakeCosHandler(IReadOnlyDictionary<string, (HttpStatusCode Status, DateTimeOffset? LastModified)> objects)
        : HttpMessageHandler
    {
        public ConcurrentDictionary<string, int> Requests { get; } = new();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Assert.Equal(HttpMethod.Head, request.Method);
            var url = request.RequestUri!.ToString();
            Requests.AddOrUpdate(url, 1, (_, count) => count + 1);

            var (status, lastModified) = objects.TryGetValue(url, out var found) ? found : (HttpStatusCode.NotFound, null);
            var response = new HttpResponseMessage(status) { Content = new ByteArrayContent(Array.Empty<byte>()) };
            response.Content.Headers.LastModified = lastModified;
            return Task.FromResult(response);
        }
    }
}
