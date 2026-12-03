using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>「一张图 → 一组特征」的能力。单独成接口是为了测试时不必加载两百多兆的模型。</summary>
internal interface IFaceEmbeddingExtractor
{
    int EmbeddingDimension { get; }

    LocalFaceResult Extract(ReadOnlySpan<byte> encodedImage);
}

/// <summary>
/// 本地引擎对 <see cref="IFaceMatcher"/> 与 <see cref="IVisitorRegistry"/> 的实现，与 <see cref="TencentFaceClient"/> 并列。
/// 业务口径：
/// - 分数刻度：返回「余弦相似度 × 100」（负数按 0），与腾讯云一样落在 0–100，但两者<b>不可互相比较</b>——
///   本地引擎用自己的一套阈值（<c>FaceMatch:Local:*</c>，阶段 0 标定：名单 45、去重 48）；
/// - 图里没有可用人脸：搜索返回 <see cref="FaceSearchStatus.NoUsableFace"/>，建人抛质量类错误（计低质量，不重试）；
/// - 要搜的库不存在，或名单库 / 员工库还没被主后台核对过：抛请求级错误（计失败并告警），不当成空库——没同步好时必须看得见；
/// - 与腾讯云实现一样，这里只允许写当日访客库，名单库 / 员工库由管理接口维护；
/// - 流水线对同一张图先搜索、判为新访客后再建人：两次用的是同一张图，特征只算一次（按图片哈希短暂缓存），
///   否则每位新访客要多花一倍的推理时间；
/// - 日志与异常里不出现图片、特征、人员编号。
/// </summary>
internal sealed partial class LocalFaceMatchService : IFaceMatcher, IVisitorRegistry
{
    /// <summary>特征缓存条数：只需要盖住「搜索 → 建人」这一小段，按门店并行时每店一条在途，32 足够。</summary>
    internal const int CacheCapacity = 32;

    private readonly IFaceEmbeddingExtractor _extractor;
    private readonly LocalFaceLibrary _library;
    private readonly object _cacheGate = new();
    private readonly Dictionary<Guid, float[]?> _cache = [];
    private readonly Queue<Guid> _cacheOrder = new();

    public LocalFaceMatchService(IFaceEmbeddingExtractor extractor, LocalFaceLibrary library)
    {
        if (extractor.EmbeddingDimension != library.Dimension)
        {
            throw new ArgumentException("The extractor and the library use different embedding dimensions.");
        }

        _extractor = extractor;
        _library = library;
    }

    public async Task<FaceSearchResult> SearchAsync(FaceSearchRequest request, CancellationToken cancellationToken)
    {
        if (request.GroupIds.Count == 0)
        {
            return FaceSearchResult.Empty;
        }

        // 先确认库都在，再花时间算特征：库没准备好时每条抓拍都会走到这里，不能白白占半秒 CPU。
        foreach (var groupId in request.GroupIds)
        {
            switch (_library.GetState(groupId))
            {
                case LibraryGroupState.Missing:
                    throw GroupNotFound("Search");
                case LibraryGroupState.NotSynced:
                    // 名单库 / 员工库在本进程启动后还没被主后台核对过：里面可能有该删没删的人，不能拿来比对。
                    throw new FaceMatchApiException(FaceMatchErrorKind.RequestFatal, "Local.GroupNotSynced", "Search");
            }
        }

        var embedding = await ExtractAsync(request.Image, cancellationToken);
        if (embedding is null)
        {
            return FaceSearchResult.NoUsableFace;
        }

        var hits = new List<FaceSearchHit>(request.GroupIds.Count);
        foreach (var groupId in request.GroupIds)
        {
            if (!_library.TryFindBest(groupId, embedding, out var best))
            {
                // 算特征的这半秒里库刚好到期被清：按库不存在处理。
                throw GroupNotFound("Search");
            }

            if (best is not { } match)
            {
                continue;
            }

            var score = ToScore(match.Similarity);
            if (request.MinScore is double minScore && score < minScore)
            {
                continue;
            }

            hits.Add(new FaceSearchHit(groupId, match.PersonId, score));
        }

        return new FaceSearchResult(FaceSearchStatus.Ok, hits);
    }

    public Task CreateGroupAsync(string groupId, DateTime deleteAfterUtc, CancellationToken cancellationToken)
    {
        EnsureVisitorGroup(groupId);
        _library.EnsureGroup(groupId, deleteAfterUtc);
        return Task.CompletedTask;
    }

    public async Task CreatePersonAsync(string groupId, string personId, ReadOnlyMemory<byte> image, CancellationToken cancellationToken)
    {
        EnsureVisitorGroup(groupId);
        if (!_library.GroupExists(groupId))
        {
            throw GroupNotFound("CreatePerson");
        }

        var embedding = await ExtractAsync(image, cancellationToken)
            ?? throw new FaceMatchApiException(FaceMatchErrorKind.Quality, "Local.NoUsableFace", "CreatePerson");
        if (_library.AddPerson(groupId, personId, embedding) == LibraryAddResult.GroupNotFound)
        {
            throw GroupNotFound("CreatePerson");
        }
    }

    /// <summary>余弦相似度 → 0–100 的分数。负相似度（完全不像）按 0。</summary>
    internal static double ToScore(float similarity)
        => Math.Round(Math.Clamp((double)similarity, 0d, 1d) * 100d, 4, MidpointRounding.AwayFromZero);

    /// <summary>算特征；图里没有可用人脸返回 null。结果按图片哈希短暂缓存（含「没有人脸」这个结论）。</summary>
    private async Task<float[]?> ExtractAsync(ReadOnlyMemory<byte> image, CancellationToken cancellationToken)
    {
        var key = new Guid(SHA256.HashData(image.Span).AsSpan(0, 16));
        lock (_cacheGate)
        {
            if (_cache.TryGetValue(key, out var cached))
            {
                return cached;
            }
        }

        // 推理是纯 CPU 计算（约半秒），放到线程池，不占住调用方的线程。
        var result = await Task.Run(() => _extractor.Extract(image.Span), cancellationToken);
        var embedding = result.Status == LocalFaceStatus.Ok ? result.Embedding : null;
        lock (_cacheGate)
        {
            if (_cache.TryAdd(key, embedding))
            {
                _cacheOrder.Enqueue(key);
                while (_cacheOrder.Count > CacheCapacity)
                {
                    _cache.Remove(_cacheOrder.Dequeue());
                }
            }
        }

        return embedding;
    }

    private static FaceMatchApiException GroupNotFound(string action)
        => new(FaceMatchErrorKind.RequestFatal, "Local.GroupNotFound", action);

    private static void EnsureVisitorGroup(string groupId)
    {
        if (!VisitorGroupRegex().IsMatch(groupId))
        {
            throw new ArgumentException("The receiver may only operate on daily visitor groups.", nameof(groupId));
        }
    }

    [GeneratedRegex(TencentFaceClient.VisitorGroupPattern, RegexOptions.CultureInvariant)]
    private static partial Regex VisitorGroupRegex();
}
