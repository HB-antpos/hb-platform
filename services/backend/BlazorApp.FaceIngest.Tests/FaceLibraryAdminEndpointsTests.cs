using System.Net;
using System.Text;
using System.Text.Json;
using BlazorApp.FaceIngest.LocalEngine;
using BlazorApp.FaceIngest.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 内部管理接口（主后台维护本机名单库 / 员工库）：没配密钥等于不存在；签名不对一律拒绝；
/// 加人 / 删人 / 列人 / 标记已核对的行为；只能碰 staff 与 unwelcome。
/// </summary>
public sealed class FaceLibraryAdminEndpointsTests : IDisposable
{
    private const int Dimension = 4;
    private const string Key = "test-admin-key-0123456789-abcdefghij";
    private const string UnwelcomePath = "/internal/face-library/groups/unwelcome";

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "hb-face-admin-tests-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    /// <summary>提特征的替身：图片第一个字节 0–3 对应四个互不相像的人，255 表示图里没有脸。</summary>
    private sealed class FakeExtractor : IFaceEmbeddingExtractor
    {
        public int EmbeddingDimension => Dimension;

        public LocalFaceResult Extract(ReadOnlySpan<byte> encodedImage)
        {
            if (encodedImage[0] == 255)
            {
                return LocalFaceResult.NoFace;
            }

            var vector = new float[Dimension];
            vector[encodedImage[0]] = 1f;
            return new LocalFaceResult(LocalFaceStatus.Ok, vector, 0.9f, 30f, false);
        }
    }

    private sealed record Host(FaceIngestAppFactory Factory, HttpClient Client, LocalFaceLibrary? Library, LocalFaceMatchService? Matcher) : IDisposable
    {
        public void Dispose()
        {
            Client.Dispose();
            Factory.Dispose();
        }
    }

    private Host Create(bool adminKey = true, bool engineAvailable = true)
    {
        LocalFaceLibrary? library = null;
        LocalFaceMatchService? matcher = null;
        var factory = new FaceIngestAppFactory(options =>
        {
            options.Settings["FaceMatch:Tencent:SecretId"] = MatchSamples.FakeSecretId;
            options.Settings["FaceMatch:Tencent:SecretKey"] = MatchSamples.FakeSecretKey;
            if (adminKey)
            {
                options.Settings["FaceMatch:Local:AdminKey"] = Key;
            }

            options.ConfigureServices = services =>
            {
                services.RemoveAll<LocalFaceEngineHost>();
                services.AddSingleton(provider =>
                {
                    if (!engineAvailable)
                    {
                        return new LocalFaceEngineHost(null);
                    }

                    var extractor = new FakeExtractor();
                    library = new LocalFaceLibrary(_directory, Dimension, new byte[16], provider.GetRequiredService<TimeProvider>(), NullLogger.Instance);
                    library.Load();
                    matcher = new LocalFaceMatchService(extractor, library);
                    return new LocalFaceEngineHost(new LocalFaceEngineSet(matcher, matcher), library, extractor);
                });
            };
        });
        var client = factory.CreateClient();
        // 触发宿主构造，拿到库与比对实现。
        factory.GetService<LocalFaceEngineHost>();
        return new Host(factory, client, library, matcher);
    }

    private static string PersonBody(string tag, params byte[][] images)
        => JsonSerializer.Serialize(new { tag, images = images.Select(Convert.ToBase64String) });

    private static byte[] Image(byte person) => [person, 9, 9, 9];

    private static async Task<HttpResponseMessage> SendAsync(
        Host host,
        HttpMethod method,
        string path,
        string? body = null,
        string? key = Key,
        TimeSpan? clockOffset = null,
        string? signedPath = null,
        string? signedBody = null)
    {
        var bytes = body is null ? [] : Encoding.UTF8.GetBytes(body);
        var request = new HttpRequestMessage(method, path);
        if (body is not null)
        {
            request.Content = new ByteArrayContent(bytes);
            request.Content.Headers.ContentType = new("application/json");
        }

        if (key is not null)
        {
            var timestamp = (host.Factory.Time.GetUtcNow() + (clockOffset ?? TimeSpan.Zero)).ToUnixTimeSeconds();
            var signatureBody = signedBody is null ? bytes : Encoding.UTF8.GetBytes(signedBody);
            var declaredHash = FaceLibraryAdminSignature.HashBody(signatureBody);
            request.Headers.Add(FaceLibraryAdminSignature.TimestampHeader, timestamp.ToString(System.Globalization.CultureInfo.InvariantCulture));
            request.Headers.Add(FaceLibraryAdminSignature.ContentHashHeader, declaredHash);
            request.Headers.Add(
                FaceLibraryAdminSignature.SignatureHeader,
                FaceLibraryAdminSignature.Compute(key, method.Method, signedPath ?? path, timestamp, declaredHash));
        }

        return await host.Client.SendAsync(request);
    }

    private static async Task<JsonElement> JsonAsync(HttpResponseMessage response)
        => JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();

    // ------------------------------------------------------------------ 开关与签名

    [Fact]
    public void 签名_固定测试向量_主后台那份实现必须算出同一个值()
    {
        // 这组输入与期望值在主后台的测试里逐字出现：两边任何一边改了算法，都会有一边的测试红。
        // 期望值是用 Python 的 hmac / hashlib 独立算出来的，不是拿本实现的输出回填。
        var signature = FaceLibraryAdminSignature.Compute(
            "0123456789abcdef0123456789abcdef",
            "put",
            "/internal/face-library/groups/unwelcome/persons/uw_0123456789abcdef0123456789abcdef",
            1765000000,
            FaceLibraryAdminSignature.HashBody("{\"tag\":\"t1\",\"images\":[\"AQID\"]}"u8));

        Assert.Equal("c2b6982c71735160189b7bdf5878bda6a118f3beb3023deab0ad39d7b114127a", signature);
    }

    [Fact]
    public async Task 没配密钥_整组接口不存在()
    {
        using var host = Create(adminKey: false);

        Assert.Equal(HttpStatusCode.NotFound, (await SendAsync(host, HttpMethod.Get, UnwelcomePath)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("t", Image(0)))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await SendAsync(host, HttpMethod.Post, UnwelcomePath + "/synced")).StatusCode);
        Assert.Null(host.Library!.ListPersons("unwelcome"));
    }

    [Fact]
    public async Task 签名不对_时间戳过期_路径或内容被换过_一律401且不动库()
    {
        using var host = Create();
        var path = UnwelcomePath + "/persons/uw_1";
        var body = PersonBody("t", Image(0));

        var attempts = new[]
        {
            await SendAsync(host, HttpMethod.Put, path, body, key: null),
            await SendAsync(host, HttpMethod.Put, path, body, key: "another-admin-key-0123456789-abcdefgh"),
            await SendAsync(host, HttpMethod.Put, path, body, clockOffset: TimeSpan.FromMinutes(-6)),
            await SendAsync(host, HttpMethod.Put, path, body, clockOffset: TimeSpan.FromMinutes(6)),
            // 拿给别人的签名来加另一个人；签名与声明的哈希都对得上、但实际发的图片被换过。
            await SendAsync(host, HttpMethod.Put, path, body, signedPath: UnwelcomePath + "/persons/uw_2"),
            await SendAsync(host, HttpMethod.Put, path, body, signedBody: PersonBody("t", Image(1))),
            await SendAsync(host, HttpMethod.Post, UnwelcomePath + "/synced", signedPath: UnwelcomePath),
        };

        Assert.All(attempts, response => Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode));
        Assert.Null(host.Library!.ListPersons("unwelcome"));
        Assert.Equal(LibraryGroupState.Missing, host.Library.GetState("unwelcome"));

        // 时间戳在允许的偏差内（4 分钟）可以通过。
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(host, HttpMethod.Put, path, body, clockOffset: TimeSpan.FromMinutes(4))).StatusCode);
    }

    [Fact]
    public async Task 本地引擎不可用_明确返回503_不当成空库()
    {
        using var host = Create(engineAvailable: false);

        var response = await SendAsync(host, HttpMethod.Get, UnwelcomePath);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("local-engine-unavailable", (await JsonAsync(response)).GetProperty("error").GetString());
    }

    // ------------------------------------------------------------------ 加人、列人、核对、删人

    [Fact]
    public async Task 加人后要等标记已核对才能比对_列表带标签与张数()
    {
        using var host = Create();

        // 三张照片里第三张没有脸：其余两张照常入库，返回里指出是第几张不行。
        var put = await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("tag-1", Image(0), Image(1), Image(255)));
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        var stored = await JsonAsync(put);
        Assert.Equal(2, stored.GetProperty("faces").GetInt32());
        Assert.Equal([2], stored.GetProperty("rejected").EnumerateArray().Select(static item => item.GetInt32()));

        var list = await JsonAsync(await SendAsync(host, HttpMethod.Get, UnwelcomePath));
        Assert.True(list.GetProperty("exists").GetBoolean());
        Assert.False(list.GetProperty("synced").GetBoolean());
        var person = Assert.Single(list.GetProperty("persons").EnumerateArray());
        Assert.Equal(("uw_1", "tag-1", 2), (person.GetProperty("personId").GetString(), person.GetProperty("tag").GetString(), person.GetProperty("faces").GetInt32()));

        // 还没核对：流水线去比对会明确失败，而不是「没命中」。
        var notSynced = await Assert.ThrowsAsync<FaceMatchApiException>(
            () => host.Matcher!.SearchAsync(new FaceSearchRequest(["unwelcome"], Image(1), null), CancellationToken.None));
        Assert.Equal("Local.GroupNotSynced", notSynced.Code);

        Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(host, HttpMethod.Post, UnwelcomePath + "/synced")).StatusCode);
        Assert.True((await JsonAsync(await SendAsync(host, HttpMethod.Get, UnwelcomePath))).GetProperty("synced").GetBoolean());
        var hit = (await host.Matcher!.SearchAsync(new FaceSearchRequest(["unwelcome"], Image(1), 45), CancellationToken.None)).BestIn("unwelcome");
        Assert.Equal(("uw_1", 100d), (hit!.PersonId, hit.Score));
    }

    [Fact]
    public async Task 库是空的也能标记已核对_之后比对是没命中而不是报错()
    {
        using var host = Create();

        var before = await JsonAsync(await SendAsync(host, HttpMethod.Get, "/internal/face-library/groups/staff"));
        Assert.False(before.GetProperty("exists").GetBoolean());
        Assert.Empty(before.GetProperty("persons").EnumerateArray());

        Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(host, HttpMethod.Post, "/internal/face-library/groups/staff/synced")).StatusCode);

        var result = await host.Matcher!.SearchAsync(new FaceSearchRequest(["staff"], Image(0), null), CancellationToken.None);
        Assert.Equal(FaceSearchStatus.Ok, result.Status);
        Assert.Empty(result.Hits);
    }

    [Fact]
    public async Task 再次加同一个人是整体替换_一张可用的都没有时不动原来的人()
    {
        using var host = Create();
        await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("v1", Image(0), Image(1)));

        var replaced = await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("v2", Image(2)));
        Assert.Equal(HttpStatusCode.OK, replaced.StatusCode);
        Assert.Equal([new LibraryPersonInfo("uw_1", "v2", 1)], host.Library!.ListPersons("unwelcome"));

        var rejected = await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("v3", Image(255), Image(255)));
        Assert.Equal((HttpStatusCode)422, rejected.StatusCode);
        Assert.Equal("no-usable-face", (await JsonAsync(rejected)).GetProperty("error").GetString());
        Assert.Equal([new LibraryPersonInfo("uw_1", "v2", 1)], host.Library.ListPersons("unwelcome"));

        // 库里没有的人、照片又全不可用：不会存一个「没有脸」的人。
        Assert.Equal((HttpStatusCode)422, (await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_9", PersonBody("x", Image(255)))).StatusCode);
        Assert.Single(host.Library.ListPersons("unwelcome")!);
    }

    [Fact]
    public async Task 删人_幂等_删完比对不到()
    {
        using var host = Create();
        await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", PersonBody("a", Image(0)));
        await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_2", PersonBody("b", Image(1)));
        await SendAsync(host, HttpMethod.Post, UnwelcomePath + "/synced");

        Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(host, HttpMethod.Delete, UnwelcomePath + "/persons/uw_1")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(host, HttpMethod.Delete, UnwelcomePath + "/persons/uw_1")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(host, HttpMethod.Delete, "/internal/face-library/groups/staff/persons/st_1")).StatusCode);

        Assert.Equal("uw_2", Assert.Single(host.Library!.ListPersons("unwelcome")!).PersonId);
        var hit = (await host.Matcher!.SearchAsync(new FaceSearchRequest(["unwelcome"], Image(0), null), CancellationToken.None)).BestIn("unwelcome");
        Assert.Equal(("uw_2", 0d), (hit!.PersonId, hit.Score));
    }

    // ------------------------------------------------------------------ 拒绝的请求

    [Theory]
    [InlineData("v1013_20261012")]
    [InlineData("visitors")]
    [InlineData("UNWELCOME")]
    public async Task 只能操作员工库与名单库_访客库碰不到(string groupId)
    {
        using var host = Create();
        host.Library!.EnsureGroup("v1013_20261012", host.Factory.Time.GetUtcNow().UtcDateTime.AddHours(10));
        var basePath = "/internal/face-library/groups/" + groupId;

        var responses = new[]
        {
            await SendAsync(host, HttpMethod.Get, basePath),
            await SendAsync(host, HttpMethod.Put, basePath + "/persons/p1", PersonBody("t", Image(0))),
            await SendAsync(host, HttpMethod.Delete, basePath + "/persons/p1"),
            await SendAsync(host, HttpMethod.Post, basePath + "/synced"),
        };

        Assert.All(responses, response => Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode));
        Assert.Equal(0, Assert.Single(host.Library.ListGroups()).FaceCount);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("{\"tag\":\"t\",\"images\":[]}")]
    [InlineData("{\"tag\":\"t\",\"images\":[\"not base64!\"]}")]
    [InlineData("{\"tag\":\"有中文\",\"images\":[\"AAEC\"]}")]
    [InlineData("{\"tag\":\"t\",\"images\":[\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\",\"AAEC\"]}")]
    public async Task 请求体不合法_400且不改库(string body)
    {
        using var host = Create();

        var response = await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_1", body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(host.Library!.ListPersons("unwelcome"));
    }

    [Fact]
    public async Task 日志不含人员编号()
    {
        using var host = Create();
        await SendAsync(host, HttpMethod.Put, UnwelcomePath + "/persons/uw_secret_person", PersonBody("tag-secret", Image(0)));
        await SendAsync(host, HttpMethod.Post, UnwelcomePath + "/synced");
        await SendAsync(host, HttpMethod.Delete, UnwelcomePath + "/persons/uw_secret_person");

        Assert.Contains(host.Factory.LogEntries, log => log.Message.Contains("person stored", StringComparison.Ordinal));
        Assert.DoesNotContain(host.Factory.LogEntries, log => log.Message.Contains("uw_secret_person", StringComparison.Ordinal));
        Assert.DoesNotContain(host.Factory.LogEntries, log => log.Message.Contains(Key, StringComparison.Ordinal));
    }
}
