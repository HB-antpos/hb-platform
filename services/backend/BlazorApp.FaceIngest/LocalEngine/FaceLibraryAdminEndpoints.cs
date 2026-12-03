using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>
/// 内部管理接口的请求签名（主后台那边有一份逐字相同的实现，两边用同一组测试向量对照）。
/// 待签名串：<c>方法大写 \n 路径 \n 时间戳（Unix 秒）\n 请求体 SHA-256 的小写十六进制</c>；
/// 签名 = HMAC-SHA256(密钥, 待签名串) 的小写十六进制。路径是本服务看到的路径（<c>/internal/face-library/...</c>），不含查询串。
/// 请求体哈希另放在一个请求头里：服务端先凭请求头验签、通过后才读请求体并核对哈希，
/// 这样没有密钥的人无法让服务端白白缓冲几十兆的请求体。
/// </summary>
internal static class FaceLibraryAdminSignature
{
    public const string TimestampHeader = "X-HB-Timestamp";

    public const string ContentHashHeader = "X-HB-Content-SHA256";

    public const string SignatureHeader = "X-HB-Signature";

    public static string HashBody(ReadOnlySpan<byte> body) => Convert.ToHexStringLower(SHA256.HashData(body));

    public static string Compute(string key, string method, string path, long unixSeconds, string bodySha256Hex)
    {
        var canonical = string.Create(
            CultureInfo.InvariantCulture,
            $"{method.ToUpperInvariant()}\n{path}\n{unixSeconds}\n{bodySha256Hex}");
        return Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes(canonical)));
    }
}

/// <summary>
/// 给主后台用的内部管理接口：维护本机的名单库（unwelcome）与员工库（staff）。
/// 业务口径：
/// - 主后台是这两个库的唯一维护方：它按数据库里「此刻应该在库里的人」定期核对本机——列出本机有谁、补上缺的、删掉多的，
///   核对完再标记「已核对」。本服务自己不读名单 / 员工的数据库表，也不读参考照片；
/// - 只允许操作 staff 与 unwelcome；当日访客库由流水线自己维护，这里碰不到；
/// - 没配签名密钥（<c>FaceMatch:Local:AdminKey</c>）时整组接口一律 404，就像不存在；
/// - 每个请求都要带时间戳与签名，时间戳偏差超过 5 分钟、签名不对一律 401，不说明原因；
/// - 能往名单库里加人，就能让店员收到针对任意顾客的提醒——所以除了签名，部署时还必须在入口（Nginx）上
///   只放行主后台访问 <c>/internal/</c>；
/// - 日志只记库名、张数与结论，不记人员编号、图片与特征。
/// </summary>
internal static partial class FaceLibraryAdminEndpoints
{
    /// <summary>请求体上限：一个人最多 <see cref="MaxImages"/> 张参考照片，每张最多 5MB，Base64 后约 1.34 倍。</summary>
    internal const long MaxBodyBytes = 64L * 1024 * 1024;

    internal const int MaxImages = 8;

    internal const int MaxImageBytes = 5 * 1024 * 1024;

    internal static readonly TimeSpan MaxClockSkew = TimeSpan.FromMinutes(5);

    private const string GroupRoute = "/internal/face-library/groups/{groupId}";

    public static IEndpointRouteBuilder MapFaceLibraryAdminEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet(GroupRoute, static context => HandleAsync(context, ListAsync));
        endpoints.MapPost(GroupRoute + "/synced", static context => HandleAsync(context, MarkSyncedAsync));
        endpoints.MapPut(GroupRoute + "/persons/{personId}", static context => HandleAsync(context, PutPersonAsync));
        endpoints.MapDelete(GroupRoute + "/persons/{personId}", static context => HandleAsync(context, DeletePersonAsync));
        return endpoints;
    }

    private sealed record AdminCall(HttpContext Context, string GroupId, byte[] Body, LocalFaceLibrary Library, IFaceEmbeddingExtractor Extractor, ILogger Logger);

    /// <summary>公共前置：开关 → 验签（不读请求体）→ 读请求体并核对哈希 → 本地引擎可用 → 库名白名单。全部通过才进入具体操作。</summary>
    private static async Task HandleAsync(HttpContext context, Func<AdminCall, Task> action)
    {
        var settings = context.RequestServices.GetRequiredService<FaceMatchSettings>();
        if (settings.LocalAdminKey.Length == 0)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        // 关键逻辑：先验签、后读请求体。签名覆盖的是请求头里声明的请求体哈希，验签通过说明对方持有密钥，
        // 这时才值得把（可能几十兆的）请求体读进内存，读完再核对实际哈希与声明的是否一致。
        var timeProvider = context.RequestServices.GetRequiredService<TimeProvider>();
        if (!IsAuthentic(context.Request, settings.LocalAdminKey, timeProvider.GetUtcNow(), out var declaredHash))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }

        var body = await ReadBodyAsync(context);
        if (body is null)
        {
            context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
            return;
        }

        if (!CryptographicOperations.FixedTimeEquals(
                Encoding.ASCII.GetBytes(FaceLibraryAdminSignature.HashBody(body)),
                Encoding.ASCII.GetBytes(declaredHash)))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }

        var host = context.RequestServices.GetRequiredService<LocalFaceEngineHost>();
        if (host.Library is not { } library || host.Extractor is not { } extractor)
        {
            // 本地引擎没配置或加载失败：明确告诉主后台，别当成「库是空的」。
            await WriteAsync(context, StatusCodes.Status503ServiceUnavailable, new { error = "local-engine-unavailable" });
            return;
        }

        var groupId = context.Request.RouteValues["groupId"] as string ?? string.Empty;
        if (groupId is not (FaceGroups.Staff or FaceGroups.Unwelcome))
        {
            await WriteAsync(context, StatusCodes.Status400BadRequest, new { error = "group-not-allowed" });
            return;
        }

        var logger = context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("BlazorApp.FaceIngest.FaceLibraryAdmin");
        await action(new AdminCall(context, groupId, body, library, extractor, logger));
    }

    private static Task ListAsync(AdminCall call)
    {
        var persons = call.Library.ListPersons(call.GroupId);
        return WriteAsync(call.Context, StatusCodes.Status200OK, new
        {
            groupId = call.GroupId,
            exists = persons is not null,
            synced = call.Library.GetState(call.GroupId) == LibraryGroupState.Ready,
            persons = (persons ?? []).Select(static person => new { personId = person.PersonId, tag = person.Tag, faces = person.FaceCount }),
        });
    }

    private static Task MarkSyncedAsync(AdminCall call)
    {
        var wasReady = call.Library.GetState(call.GroupId) == LibraryGroupState.Ready;
        call.Library.MarkSynced(call.GroupId);
        if (!wasReady)
        {
            call.Logger.LogInformation(
                "Local face library group is now synced and usable for matching group={Group} persons={Persons}",
                call.GroupId,
                call.Library.ListPersons(call.GroupId)?.Count ?? 0);
        }

        call.Context.Response.StatusCode = StatusCodes.Status204NoContent;
        return Task.CompletedTask;
    }

    private static async Task PutPersonAsync(AdminCall call)
    {
        var personId = call.Context.Request.RouteValues["personId"] as string ?? string.Empty;
        if (!IdPattern().IsMatch(personId) || !TryParsePerson(call.Body, out var tag, out var images))
        {
            await WriteAsync(call.Context, StatusCodes.Status400BadRequest, new { error = "invalid-request" });
            return;
        }

        // 逐张算特征（纯 CPU，每张约半秒，放线程池）。算不出来的那几张记下序号，不影响其余照片。
        var embeddings = new List<float[]>(images.Count);
        var rejected = new List<int>();
        for (var index = 0; index < images.Count; index++)
        {
            var image = images[index];
            var result = await Task.Run(() => call.Extractor.Extract(image), call.Context.RequestAborted);
            if (result.Status == LocalFaceStatus.Ok && result.Embedding is { } embedding)
            {
                embeddings.Add(embedding);
            }
            else
            {
                rejected.Add(index);
            }
        }

        if (embeddings.Count == 0)
        {
            // 关键逻辑：一张可用的都没有时不动库里现有的人（如果有），并明确报错——不能存一个「没有脸」的人。
            call.Logger.LogWarning("Local face library person rejected: no usable face in any photo group={Group} photos={Photos}", call.GroupId, images.Count);
            await WriteAsync(call.Context, StatusCodes.Status422UnprocessableEntity, new { error = "no-usable-face", rejected });
            return;
        }

        call.Library.EnsureGroup(call.GroupId, null);
        call.Library.ReplacePerson(call.GroupId, personId, tag, embeddings);
        call.Logger.LogInformation(
            "Local face library person stored group={Group} faces={Faces} rejectedPhotos={Rejected}",
            call.GroupId,
            embeddings.Count,
            rejected.Count);
        await WriteAsync(call.Context, StatusCodes.Status200OK, new { faces = embeddings.Count, rejected });
    }

    private static Task DeletePersonAsync(AdminCall call)
    {
        var personId = call.Context.Request.RouteValues["personId"] as string ?? string.Empty;
        if (!IdPattern().IsMatch(personId))
        {
            return WriteAsync(call.Context, StatusCodes.Status400BadRequest, new { error = "invalid-request" });
        }

        // 人或库不存在都算成功（幂等）：主后台重试删除不该报错。
        if (call.Library.RemovePerson(call.GroupId, personId))
        {
            call.Logger.LogInformation("Local face library person removed group={Group}", call.GroupId);
        }

        call.Context.Response.StatusCode = StatusCodes.Status204NoContent;
        return Task.CompletedTask;
    }

    /// <summary>请求体：<c>{"tag":"…","images":["Base64",…]}</c>。标签是主后台算的不透明串，用来判断本机这个人是不是最新的。</summary>
    private static bool TryParsePerson(byte[] body, out string tag, out List<byte[]> images)
    {
        tag = string.Empty;
        images = [];
        try
        {
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("tag", out var tagElement) || tagElement.ValueKind != JsonValueKind.String
                || !root.TryGetProperty("images", out var imagesElement) || imagesElement.ValueKind != JsonValueKind.Array)
            {
                return false;
            }

            tag = tagElement.GetString() ?? string.Empty;
            if (!TagPattern().IsMatch(tag) || imagesElement.GetArrayLength() is 0 or > MaxImages)
            {
                return false;
            }

            foreach (var element in imagesElement.EnumerateArray())
            {
                if (element.ValueKind != JsonValueKind.String || !element.TryGetBytesFromBase64(out var bytes) || bytes.Length is 0 or > MaxImageBytes)
                {
                    return false;
                }

                images.Add(bytes);
            }

            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>
    /// 验签。时间戳必须在当前时间前后 5 分钟内（挡住把截获的旧请求过很久再重放）；比较用常数时间，不泄露「对了几位」。
    /// </summary>
    internal static bool IsAuthentic(HttpRequest request, string key, DateTimeOffset now, out string declaredHash)
    {
        var timestampText = request.Headers[FaceLibraryAdminSignature.TimestampHeader].ToString();
        var signature = request.Headers[FaceLibraryAdminSignature.SignatureHeader].ToString();
        declaredHash = request.Headers[FaceLibraryAdminSignature.ContentHashHeader].ToString();
        if (!long.TryParse(timestampText, NumberStyles.None, CultureInfo.InvariantCulture, out var timestamp)
            || signature.Length != 64
            || !Sha256HexPattern().IsMatch(declaredHash))
        {
            return false;
        }

        var skewSeconds = Math.Abs(now.ToUnixTimeSeconds() - timestamp);
        if (skewSeconds > (long)MaxClockSkew.TotalSeconds)
        {
            return false;
        }

        var expected = FaceLibraryAdminSignature.Compute(key, request.Method, request.Path.Value ?? string.Empty, timestamp, declaredHash);
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(signature));
    }

    /// <summary>把请求体整个读进内存（要核对整体哈希）；超过上限返回 null。只在验签通过后调用。</summary>
    private static async Task<byte[]?> ReadBodyAsync(HttpContext context)
    {
        // 这组接口的请求体可以比抓拍报文大（多张参考照片），单独放宽 Kestrel 的上限；TestServer 没有这个特性。
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } sizeFeature)
        {
            sizeFeature.MaxRequestBodySize = MaxBodyBytes;
        }

        if (context.Request.ContentLength > MaxBodyBytes)
        {
            return null;
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await context.Request.Body.ReadAsync(chunk, context.RequestAborted)) > 0)
        {
            if (buffer.Length + read > MaxBodyBytes)
            {
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static Task WriteAsync(HttpContext context, int statusCode, object payload)
    {
        context.Response.StatusCode = statusCode;
        return context.Response.WriteAsJsonAsync(payload, context.RequestAborted);
    }

    [GeneratedRegex(@"^[A-Za-z0-9_-]{1,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    [GeneratedRegex(@"^[A-Za-z0-9_.:-]{0,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex TagPattern();

    [GeneratedRegex(@"^[0-9a-f]{64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Sha256HexPattern();
}
