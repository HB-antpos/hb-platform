using System.Net;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Tests;

public sealed class CosObjectStoreTests
{
    private const string Key = "mobile-app-builds/production/build-123.apk";

    [Fact]
    public void 上传地址的签名与主后台的实现逐字一致()
    {
        // 期望值来自 BlazorApp.Api.Tests/TencentCloudUploadServiceTests.cs（同一组假凭据、时间和文件）。
        Assert.Equal(
            "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com/mobile-app-builds/production/build-123.apk?q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1782172800%3B1782173700&q-key-time=1782172800%3B1782173700&q-header-list=content-type%3Bhost&q-url-param-list=&q-signature=8f1d72f7dee4b67d038564b34d71299f8a5ddf52",
            Create(_ => throw new InvalidOperationException()).CreateUploadUrl(
                Key, "application/vnd.android.package-archive", TimeSpan.FromMinutes(15)));
    }

    [Fact]
    public async Task 查大小和删除_签名放请求头不放地址_文件不存在不算错()
    {
        var requests = new List<HttpRequestMessage>();
        var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(new byte[7]) };
        var store = Create(request =>
        {
            requests.Add(request);
            return response;
        });

        Assert.Equal(7, await store.GetSizeAsync(Key, default));
        response = new HttpResponseMessage(HttpStatusCode.NotFound);
        Assert.Null(await store.GetSizeAsync(Key, default));
        await store.DeleteAsync(Key, default);
        response = new HttpResponseMessage(HttpStatusCode.NoContent);
        await store.DeleteAsync(Key, default);

        Assert.Equal(["HEAD", "HEAD", "DELETE", "DELETE"], requests.Select(request => request.Method.Method));
        Assert.All(requests, request =>
        {
            Assert.Equal($"https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com/{Key}", request.RequestUri!.ToString());
            Assert.Matches(
                "^q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1782172800;1782173100&q-key-time=1782172800;1782173100&q-header-list=host&q-url-param-list=&q-signature=[0-9a-f]{40}$",
                Assert.Single(request.Headers.GetValues("Authorization")));
        });
    }

    [Fact]
    public async Task 拒绝和连不上都报对象存储出错_不带地址和密钥()
    {
        foreach (var respond in new Func<HttpRequestMessage, HttpResponseMessage>[]
                 {
                     _ => new HttpResponseMessage(HttpStatusCode.Forbidden),
                     _ => throw new HttpRequestException("refused"),
                     _ => throw new TaskCanceledException("timeout"),
                 })
        {
            foreach (var act in new Func<CosObjectStore, Task>[] { s => s.GetSizeAsync(Key, default), s => s.DeleteAsync(Key, default) })
            {
                var error = await Assert.ThrowsAsync<ObjectStoreException>(() => act(Create(respond)));
                Assert.DoesNotContain("secret", error.Message);
                Assert.DoesNotContain("myqcloud", error.Message);
            }
        }
    }

    private static CosObjectStore Create(Func<HttpRequestMessage, HttpResponseMessage> respond) => new(
        new HttpClient(new StubHandler(respond)),
        Options.Create(new ChatOptions
        {
            Storage = new ChatOptions.StorageOptions
            {
                Bucket = "hb-sales-2019-1300114625", Region = "ap-singapore", SecretId = "secret-id", SecretKey = "secret-key",
            },
        }),
        new ManualTimeProvider(DateTimeOffset.FromUnixTimeSeconds(1782172800)));

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(respond(request));
    }
}
