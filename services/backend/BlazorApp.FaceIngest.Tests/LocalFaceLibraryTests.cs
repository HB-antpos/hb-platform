using BlazorApp.FaceIngest.LocalEngine;
using BlazorApp.FaceIngest.Tests.Infrastructure;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 本地人脸特征库与本地比对实现（不需要模型文件：特征由替身按图片内容给出）。
/// 关注点：重启后数据还在、到期必删、换模型后旧库作废、库不存在时明确报错而不是当成空库。
/// </summary>
public sealed class LocalFaceLibraryTests : IDisposable
{
    private const int Dimension = 4;
    private const string VisitorGroup = "v1013_20261012";

    private static readonly DateTimeOffset Now = FaceIngestAppFactory.DefaultUtcNow;
    /// <summary>很远的到期时间：用于「不关心到期」的访客库用例。没有到期时间的库是名单库 / 员工库，要先核对才能比对。</summary>
    private static readonly DateTime Far = Now.UtcDateTime.AddYears(10);

    private static readonly byte[] Fingerprint = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "hb-face-library-tests-" + Guid.NewGuid().ToString("N"));
    private readonly FakeTimeProvider _time = new(Now);

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private LocalFaceLibrary Open(byte[]? fingerprint = null, int dimension = Dimension)
    {
        var library = new LocalFaceLibrary(_directory, dimension, fingerprint ?? Fingerprint, _time, NullLogger.Instance);
        library.Load();
        return library;
    }

    private string FileOf(string groupId) => Path.Combine(_directory, groupId + LocalFaceLibrary.FileExtension);

    /// <summary>单位向量：第 <paramref name="axis"/> 维为 1，其余为 0。不同维度的两个向量相似度为 0。</summary>
    private static float[] Axis(int axis)
    {
        var vector = new float[Dimension];
        vector[axis] = 1f;
        return vector;
    }

    // ------------------------------------------------------------------ 特征库

    [Fact]
    public void 库_加人后能搜到最像的一个_同一个人重复加不会多一条()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Far);

        Assert.Equal(LibraryAddResult.Added, library.AddPerson(VisitorGroup, "vp-a", Axis(0)));
        Assert.Equal(LibraryAddResult.Added, library.AddPerson(VisitorGroup, "vp-b", Axis(1)));
        Assert.Equal(LibraryAddResult.AlreadyExists, library.AddPerson(VisitorGroup, "vp-a", Axis(2)));

        Assert.True(library.TryFindBest(VisitorGroup, [0.6f, 0.8f, 0f, 0f], out var best));
        Assert.Equal("vp-b", best!.Value.PersonId);
        Assert.Equal(0.8f, best.Value.Similarity, 4);
        var info = Assert.Single(library.ListGroups());
        Assert.Equal((2, 2), (info.PersonCount, info.FaceCount));
    }

    [Fact]
    public void 库_不存在与空库是两回事()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Far);

        // 空库：找得到库，没有人。
        Assert.True(library.TryFindBest(VisitorGroup, Axis(0), out var best));
        Assert.Null(best);

        // 库不存在：明确返回 false，加人也拒绝。
        Assert.False(library.TryFindBest("unwelcome", Axis(0), out _));
        Assert.False(library.GroupExists("unwelcome"));
        Assert.Equal(LibraryAddResult.GroupNotFound, library.AddPerson("unwelcome", "p1", Axis(0)));
    }

    [Fact]
    public void 库_重启后数据还在()
    {
        var deadline = Now.UtcDateTime.AddHours(15);
        var first = Open();
        first.EnsureGroup(VisitorGroup, deadline);
        first.EnsureGroup("unwelcome", null);
        first.AddPerson(VisitorGroup, "vp-a", Axis(0));
        first.AddPerson(VisitorGroup, "vp-b", Axis(1));

        var reopened = Open();

        Assert.True(reopened.TryFindBest(VisitorGroup, Axis(1), out var best));
        Assert.Equal("vp-b", best!.Value.PersonId);
        Assert.Equal(LibraryAddResult.AlreadyExists, reopened.AddPerson(VisitorGroup, "vp-a", Axis(0)));
        Assert.Equal(
            [("unwelcome", (DateTime?)null, 0), (VisitorGroup, deadline, 2)],
            reopened.ListGroups().Select(static info => (info.GroupId, info.DeleteAfterUtc, info.PersonCount)));
    }

    [Fact]
    public void 库_到期后查不到_文件也删掉()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Now.UtcDateTime.AddHours(15));
        library.MarkSynced("unwelcome");
        library.AddPerson(VisitorGroup, "vp-a", Axis(0));
        Assert.True(File.Exists(FileOf(VisitorGroup)));

        _time.Advance(TimeSpan.FromHours(15));

        // 不等后台定时：到期后的第一次访问就查不到，并且当场删掉。
        Assert.False(library.TryFindBest(VisitorGroup, Axis(0), out _));
        Assert.Equal(LibraryAddResult.GroupNotFound, library.AddPerson(VisitorGroup, "vp-b", Axis(1)));
        Assert.False(File.Exists(FileOf(VisitorGroup)));
        // 没有到期时间的库（名单库）不受影响。
        Assert.True(library.GroupExists("unwelcome"));
    }

    [Fact]
    public void 库_后台清理与重启加载都会删掉到期的库()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Now.UtcDateTime.AddHours(15));
        library.EnsureGroup("v1042_20261012", Now.UtcDateTime.AddHours(15));
        library.EnsureGroup("v1013_20261013", Now.UtcDateTime.AddHours(39));

        _time.Advance(TimeSpan.FromHours(16));
        Assert.Equal(2, library.DeleteExpiredGroups());
        Assert.Equal(["v1013_20261013"], library.ListGroups().Select(static info => info.GroupId));
        Assert.Equal([FileOf("v1013_20261013")], Directory.GetFiles(_directory));

        // 服务停机期间到期的库：重启加载时删掉。
        _time.Advance(TimeSpan.FromHours(24));
        Assert.Empty(Open().ListGroups());
        Assert.Empty(Directory.GetFiles(_directory));
    }

    [Fact]
    public void 库_换了模型或维度_旧库整个作废()
    {
        var first = Open();
        first.EnsureGroup("unwelcome", null);
        first.AddPerson("unwelcome", "p1", Axis(0));

        // 指纹不同（换了模型文件）：旧特征不能再比，文件删掉。
        var otherModel = Open(fingerprint: [.. Fingerprint.Reverse()]);
        Assert.False(otherModel.GroupExists("unwelcome"));
        Assert.Empty(Directory.GetFiles(_directory));

        first.EnsureGroup("staff", null);
        Assert.False(Open(dimension: 8).GroupExists("staff"));
    }

    [Fact]
    public void 库_文件尾部写了一半的记录被截掉_前面的照常用_之后还能继续追加()
    {
        var first = Open();
        first.EnsureGroup(VisitorGroup, Far);
        first.AddPerson(VisitorGroup, "vp-a", Axis(0));
        var goodLength = new FileInfo(FileOf(VisitorGroup)).Length;
        first.AddPerson(VisitorGroup, "vp-b", Axis(1));
        // 模拟进程在写第二条时被强杀：只写进去一半。
        using (var stream = new FileStream(FileOf(VisitorGroup), FileMode.Open, FileAccess.Write))
        {
            stream.SetLength(goodLength + 9);
        }

        var reopened = Open();

        Assert.Equal(1, Assert.Single(reopened.ListGroups()).PersonCount);
        Assert.Equal(goodLength, new FileInfo(FileOf(VisitorGroup)).Length);
        Assert.Equal(LibraryAddResult.Added, reopened.AddPerson(VisitorGroup, "vp-c", Axis(2)));
        Assert.Equal(2, Assert.Single(Open().ListGroups()).PersonCount);
    }

    [Fact]
    public void 库_记录内容被改坏_校验不过的那条及之后都不用()
    {
        var first = Open();
        first.EnsureGroup(VisitorGroup, Far);
        first.AddPerson(VisitorGroup, "vp-a", Axis(0));
        var goodLength = new FileInfo(FileOf(VisitorGroup)).Length;
        first.AddPerson(VisitorGroup, "vp-b", Axis(1));
        var bytes = File.ReadAllBytes(FileOf(VisitorGroup));
        bytes[goodLength + 8] ^= 0xFF;
        File.WriteAllBytes(FileOf(VisitorGroup), bytes);

        var reopened = Open();

        // 坏掉的特征绝不能进内存：一组乱码数值可能和任何人都「很像」。
        Assert.True(reopened.TryFindBest(VisitorGroup, Axis(1), out var best));
        Assert.Equal("vp-a", best!.Value.PersonId);
        Assert.Equal(1, Assert.Single(reopened.ListGroups()).FaceCount);
    }

    [Theory]
    [InlineData("../escape")]
    [InlineData("a/b")]
    [InlineData("")]
    [InlineData("有中文")]
    public void 库_编号只允许字母数字下划线短横线_挡住路径穿越(string badId)
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Far);

        Assert.Throws<ArgumentException>(() => library.EnsureGroup(badId, null));
        Assert.Throws<ArgumentException>(() => library.DeleteGroup(badId));
        Assert.Throws<ArgumentException>(() => library.AddPerson(VisitorGroup, badId, Axis(0)));
        Assert.Equal([FileOf(VisitorGroup)], Directory.GetFiles(_directory, "*", SearchOption.AllDirectories));
    }

    [Fact]
    public void 库_特征维度不对或含非数值_拒绝()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Far);

        Assert.Throws<ArgumentException>(() => library.AddPerson(VisitorGroup, "vp-a", new float[Dimension + 1]));
        Assert.Throws<ArgumentException>(() => library.AddPerson(VisitorGroup, "vp-a", [float.NaN, 0f, 0f, 0f]));
        Assert.Throws<ArgumentException>(() => library.TryFindBest(VisitorGroup, [float.PositiveInfinity, 0f, 0f, 0f], out _));
        Assert.Equal(0, Assert.Single(library.ListGroups()).FaceCount);
    }

    [Fact]
    public void 库_删库后内存与文件都没有()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Far);
        library.AddPerson(VisitorGroup, "vp-a", Axis(0));

        Assert.True(library.DeleteGroup(VisitorGroup));
        Assert.False(library.DeleteGroup(VisitorGroup));

        Assert.False(library.GroupExists(VisitorGroup));
        Assert.Empty(Directory.GetFiles(_directory));
    }

    // ------------------------------------------------------------------ 名单库 / 员工库：核对、替换、删除

    [Fact]
    public void 名单库_没核对过不能比对_核对后可以_重启后要重新核对()
    {
        var library = Open();
        library.EnsureGroup("unwelcome", null);
        library.ReplacePerson("unwelcome", "uw_1", "t1", [Axis(0)]);

        // 关键：停机期间可能有名单被撤回，磁盘上的旧特征在主后台核对之前不能生效。
        Assert.Equal(LibraryGroupState.NotSynced, library.GetState("unwelcome"));
        Assert.False(library.TryFindBest("unwelcome", Axis(0), out _));
        // 但主后台要能列出里面有谁，才能核对。
        Assert.Equal("uw_1", Assert.Single(library.ListPersons("unwelcome")!).PersonId);

        library.MarkSynced("unwelcome");
        Assert.Equal(LibraryGroupState.Ready, library.GetState("unwelcome"));
        Assert.True(library.TryFindBest("unwelcome", Axis(0), out var best));
        Assert.Equal("uw_1", best!.Value.PersonId);

        var reopened = Open();
        Assert.Equal(LibraryGroupState.NotSynced, reopened.GetState("unwelcome"));
        Assert.False(reopened.TryFindBest("unwelcome", Axis(0), out _));
        Assert.Equal(LibraryGroupState.Missing, reopened.GetState("staff"));
    }

    [Fact]
    public void 名单库_访客库不需要核对_建好就能用()
    {
        var library = Open();
        library.EnsureGroup(VisitorGroup, Now.UtcDateTime.AddHours(15));

        Assert.Equal(LibraryGroupState.Ready, library.GetState(VisitorGroup));
        Assert.Equal(LibraryGroupState.Ready, Open().GetState(VisitorGroup));
    }

    [Fact]
    public void 名单库_整体替换一个人的照片_多张取最像的_带同步标签_重启后还在()
    {
        var library = Open();
        library.MarkSynced("unwelcome");

        Assert.Equal(LibraryAddResult.Added, library.ReplacePerson("unwelcome", "uw_1", "tag-a", [Axis(0), Axis(1), Axis(2)]));
        Assert.Equal(LibraryAddResult.Added, library.ReplacePerson("unwelcome", "uw_2", "tag-b", [Axis(3)]));
        Assert.Equal(
            [new LibraryPersonInfo("uw_1", "tag-a", 3), new LibraryPersonInfo("uw_2", "tag-b", 1)],
            library.ListPersons("unwelcome"));
        // 三张照片里任何一张像都算这个人。
        Assert.True(library.TryFindBest("unwelcome", Axis(2), out var best));
        Assert.Equal(("uw_1", 1f), (best!.Value.PersonId, best.Value.Similarity));

        // 再次同步同一个人：旧的三张全部换掉，不是追加。
        library.ReplacePerson("unwelcome", "uw_1", "tag-c", [Axis(1)]);
        Assert.True(library.TryFindBest("unwelcome", Axis(0), out var afterReplace));
        Assert.Equal(0f, afterReplace!.Value.Similarity);

        var reopened = Open();
        Assert.Equal(
            [new LibraryPersonInfo("uw_1", "tag-c", 1), new LibraryPersonInfo("uw_2", "tag-b", 1)],
            reopened.ListPersons("unwelcome"));
        Assert.Null(reopened.ListPersons("staff"));
    }

    [Fact]
    public void 名单库_删掉一个人_内存与磁盘都没有_其他人不受影响()
    {
        var library = Open();
        library.MarkSynced("unwelcome");
        library.ReplacePerson("unwelcome", "uw_1", "a", [Axis(0), Axis(1)]);
        library.ReplacePerson("unwelcome", "uw_2", "b", [Axis(2)]);

        Assert.True(library.RemovePerson("unwelcome", "uw_1"));
        Assert.False(library.RemovePerson("unwelcome", "uw_1"));
        Assert.False(library.RemovePerson("staff", "st_1"));

        Assert.True(library.TryFindBest("unwelcome", Axis(0), out var best));
        Assert.Equal(("uw_2", 0f), (best!.Value.PersonId, best.Value.Similarity));
        // 名单被撤回后特征必须真的从磁盘上消失，重启也不会回来。
        Assert.Equal("uw_2", Assert.Single(Open().ListPersons("unwelcome")!).PersonId);
    }

    [Theory]
    [InlineData("有中文")]
    [InlineData("a b")]
    [InlineData("0123456789012345678901234567890123456789012345678901234567890123x")]
    public void 名单库_标签与特征数量不合法_拒绝且不改库(string badTag)
    {
        var library = Open();
        library.MarkSynced("unwelcome");
        library.ReplacePerson("unwelcome", "uw_1", "a", [Axis(0)]);

        Assert.Throws<ArgumentException>(() => library.ReplacePerson("unwelcome", "uw_1", badTag, [Axis(1)]));
        Assert.Throws<ArgumentException>(() => library.ReplacePerson("unwelcome", "uw_1", "b", []));
        Assert.Throws<ArgumentException>(() => library.ReplacePerson("unwelcome", "uw_1", "b", [new float[Dimension + 1]]));
        Assert.Equal(LibraryAddResult.GroupNotFound, library.ReplacePerson("staff", "st_1", "b", [Axis(1)]));
        Assert.Equal([new LibraryPersonInfo("uw_1", "a", 1)], library.ListPersons("unwelcome"));
    }

    [Fact]
    public async Task 比对_名单库还没核对过_明确报未核对_不当成没命中()
    {
        var (service, library, extractor) = CreateService();
        library.EnsureGroup("unwelcome", null);
        library.ReplacePerson("unwelcome", "uw_1", "a", [Axis(0)]);

        var error = await Assert.ThrowsAsync<FaceMatchApiException>(
            () => service.SearchAsync(new FaceSearchRequest(["unwelcome"], Image(0), null), CancellationToken.None));

        Assert.Equal((FaceMatchErrorKind.RequestFatal, "Local.GroupNotSynced"), (error.Kind, error.Code));
        Assert.Equal(0, extractor.Calls);
    }

    // ------------------------------------------------------------------ 本地比对实现

    /// <summary>提特征的替身：图片第一个字节决定「是谁」（0–3 对应四个互不相像的人），255 表示图里没有脸。</summary>
    private sealed class FakeExtractor : IFaceEmbeddingExtractor
    {
        public int Calls;

        public int EmbeddingDimension => Dimension;

        public LocalFaceResult Extract(ReadOnlySpan<byte> encodedImage)
        {
            Interlocked.Increment(ref Calls);
            return encodedImage[0] == 255
                ? LocalFaceResult.NoFace
                : new LocalFaceResult(LocalFaceStatus.Ok, Axis(encodedImage[0]), 0.9f, 30f, false);
        }
    }

    private static byte[] Image(byte person, byte variant = 0) => [person, variant, 7, 7];

    private (LocalFaceMatchService Service, LocalFaceLibrary Library, FakeExtractor Extractor) CreateService()
    {
        var library = Open();
        var extractor = new FakeExtractor();
        return (new LocalFaceMatchService(extractor, library), library, extractor);
    }

    [Fact]
    public async Task 比对_每个库返回最像的一个_分数是相似度乘一百()
    {
        var (service, library, _) = CreateService();
        library.MarkSynced("unwelcome");
        library.AddPerson("unwelcome", "entry-1", [0.6f, 0.8f, 0f, 0f]);
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);
        await service.CreatePersonAsync(VisitorGroup, "vp-a", Image(0), CancellationToken.None);

        var result = await service.SearchAsync(new FaceSearchRequest(["unwelcome", VisitorGroup], Image(0, 1), null), CancellationToken.None);

        Assert.Equal(FaceSearchStatus.Ok, result.Status);
        Assert.Equal(new FaceSearchHit("unwelcome", "entry-1", 60), result.BestIn("unwelcome"));
        Assert.Equal(new FaceSearchHit(VisitorGroup, "vp-a", 100), result.BestIn(VisitorGroup));
    }

    [Fact]
    public async Task 比对_低于最低分的候选不返回_完全不像按零分()
    {
        var (service, library, _) = CreateService();
        library.MarkSynced("unwelcome");
        library.AddPerson("unwelcome", "entry-1", [0.6f, 0.8f, 0f, 0f]);
        library.MarkSynced("staff");
        library.AddPerson("staff", "staff-1", [-1f, 0f, 0f, 0f]);

        var filtered = await service.SearchAsync(new FaceSearchRequest(["unwelcome", "staff"], Image(0), 60.5), CancellationToken.None);
        var all = await service.SearchAsync(new FaceSearchRequest(["unwelcome", "staff"], Image(0), null), CancellationToken.None);

        Assert.Empty(filtered.Hits);
        Assert.Equal(60, all.BestIn("unwelcome")!.Score);
        Assert.Equal(0, all.BestIn("staff")!.Score);
    }

    [Fact]
    public async Task 比对_图里没有脸_搜索返回无可用人脸_建人报质量类错误()
    {
        var (service, _, _) = CreateService();
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);

        var search = await service.SearchAsync(new FaceSearchRequest([VisitorGroup], Image(255), null), CancellationToken.None);
        var create = await Assert.ThrowsAsync<FaceMatchApiException>(
            () => service.CreatePersonAsync(VisitorGroup, "vp-a", Image(255, 1), CancellationToken.None));

        Assert.Equal(FaceSearchStatus.NoUsableFace, search.Status);
        Assert.Equal(FaceMatchErrorKind.Quality, create.Kind);
    }

    [Fact]
    public async Task 比对_要搜的库不存在_明确报错_而且不白算特征()
    {
        // 名单库 / 员工库还没同步到本机时就是这个状态：必须报错让人看见，不能当成「没命中」。
        var (service, _, extractor) = CreateService();
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);

        var error = await Assert.ThrowsAsync<FaceMatchApiException>(
            () => service.SearchAsync(new FaceSearchRequest([VisitorGroup, "unwelcome"], Image(0), null), CancellationToken.None));

        Assert.Equal((FaceMatchErrorKind.RequestFatal, "Local.GroupNotFound"), (error.Kind, error.Code));
        Assert.Equal(0, extractor.Calls);
    }

    [Fact]
    public async Task 比对_访客库到期后_搜索与建人都报库不存在()
    {
        var (service, _, _) = CreateService();
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);
        await service.CreatePersonAsync(VisitorGroup, "vp-a", Image(0), CancellationToken.None);

        _time.Advance(TimeSpan.FromHours(15));

        await Assert.ThrowsAsync<FaceMatchApiException>(
            () => service.SearchAsync(new FaceSearchRequest([VisitorGroup], Image(0), null), CancellationToken.None));
        await Assert.ThrowsAsync<FaceMatchApiException>(
            () => service.CreatePersonAsync(VisitorGroup, "vp-b", Image(1), CancellationToken.None));
    }

    [Theory]
    [InlineData("staff")]
    [InlineData("unwelcome")]
    [InlineData("v1013_2026101")]
    public async Task 比对_只允许写当日访客库(string groupId)
    {
        var (service, library, _) = CreateService();
        library.MarkSynced("staff");
        library.MarkSynced("unwelcome");

        await Assert.ThrowsAsync<ArgumentException>(() => service.CreateGroupAsync(groupId, Now.UtcDateTime.AddHours(15), CancellationToken.None));
        await Assert.ThrowsAsync<ArgumentException>(() => service.CreatePersonAsync(groupId, "vp-a", Image(0), CancellationToken.None));
        Assert.All(library.ListGroups(), static info => Assert.Equal(0, info.FaceCount));
    }

    [Fact]
    public async Task 比对_同一张图先搜索再建人_特征只算一次()
    {
        var (service, _, extractor) = CreateService();
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);
        var image = Image(2);

        await service.SearchAsync(new FaceSearchRequest([VisitorGroup], image, 48), CancellationToken.None);
        await service.CreatePersonAsync(VisitorGroup, "vp-a", image, CancellationToken.None);
        Assert.Equal(1, extractor.Calls);

        // 缓存只是短暂的：隔了很多张别的图之后，同一张图会重新算。
        for (var i = 0; i < LocalFaceMatchService.CacheCapacity; i++)
        {
            await service.SearchAsync(new FaceSearchRequest([VisitorGroup], Image(1, (byte)i), 48), CancellationToken.None);
        }

        await service.SearchAsync(new FaceSearchRequest([VisitorGroup], image, 48), CancellationToken.None);
        Assert.Equal(LocalFaceMatchService.CacheCapacity + 2, extractor.Calls);
    }

    [Fact]
    public async Task 比对_重试建同一个访客_不会多建人()
    {
        var (service, library, _) = CreateService();
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);
        await service.CreateGroupAsync(VisitorGroup, Now.UtcDateTime.AddHours(15), CancellationToken.None);

        await service.CreatePersonAsync(VisitorGroup, "vp-a", Image(0), CancellationToken.None);
        await service.CreatePersonAsync(VisitorGroup, "vp-a", Image(0), CancellationToken.None);

        Assert.Equal(1, Assert.Single(library.ListGroups()).PersonCount);
    }

    // ------------------------------------------------------------------ 装配

    [Fact]
    public void 装配_没配本地引擎或模型文件不在_本地引擎不可用但不抛异常()
    {
        static FaceMatchSettings Settings(Action<Dictionary<string, string?>>? configure = null)
        {
            var data = new Dictionary<string, string?>
            {
                ["FaceMatch:Tencent:Region"] = "ap-guangzhou",
                ["FaceMatch:Tencent:SecretId"] = MatchSamples.FakeSecretId,
                ["FaceMatch:Tencent:SecretKey"] = MatchSamples.FakeSecretKey,
            };
            configure?.Invoke(data);
            return FaceMatchSettings.Create(new ConfigurationBuilder().AddInMemoryCollection(data).Build());
        }

        using var notConfigured = new LocalFaceEngineHost(Settings(), _time, NullLoggerFactory.Instance);
        Assert.Null(notConfigured.EngineSet);
        Assert.Equal("not-configured", notConfigured.Status);

        using var missingModels = new LocalFaceEngineHost(
            Settings(data =>
            {
                data["FaceMatch:Local:ModelDirectory"] = Path.Combine(_directory, "models");
                data["FaceMatch:Local:LibraryDirectory"] = Path.Combine(_directory, "library");
            }),
            _time,
            NullLoggerFactory.Instance);
        Assert.Null(missingModels.EngineSet);
        Assert.Equal("model-files-missing", missingModels.Status);
        // 模型没加载成功就不该去建特征库目录。
        Assert.False(Directory.Exists(Path.Combine(_directory, "library")));
    }
}
