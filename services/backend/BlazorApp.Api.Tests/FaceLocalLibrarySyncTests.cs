using System.Net;
using System.Text;
using System.Text.Json;
using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 把名单库 / 员工库核对到人脸接收服务本机特征库：配置解析、请求签名、客户端、核对逻辑。
/// 「今天」固定为 <see cref="FaceMatchTestDatabase.Now"/>。
/// </summary>
public sealed class FaceLocalLibrarySyncTests : IDisposable
{
    private const string Key = "test-admin-key-0123456789-abcdefghij";

    private readonly FaceMatchTestHarness _h = new();
    private readonly FakeLocalLibrary _local = new();
    private readonly FaceLocalLibrarySyncState _state = new();

    public void Dispose() => _h.Dispose();

    private FaceLocalLibrarySync CreateSync()
        => new(_h.Database.Context, _local, _h.Store, _state, _h.Time, _h.Logs.CreateLogger<FaceLocalLibrarySync>());

    // ------------------------------------------------------------------ 替身与造数

    /// <summary>内存版本机库：记录全部调用，可注入失败，可模拟「照片里没有可用人脸」。</summary>
    private sealed class FakeLocalLibrary : IFaceLocalLibraryClient
    {
        public bool Configured { get; set; } = true;

        public Dictionary<string, Dictionary<string, (string Tag, int Faces)>> Groups { get; } = new(StringComparer.Ordinal);

        public HashSet<string> Synced { get; } = new(StringComparer.Ordinal);

        public List<string> Calls { get; } = [];

        /// <summary>参数是「动作:库[:人员编号]」，返回非 null 即抛出。</summary>
        public Func<string, Exception?>? FailOn { get; set; }

        /// <summary>这些人的照片一律判为「没有可用人脸」。</summary>
        public HashSet<string> NoUsableFace { get; } = new(StringComparer.Ordinal);

        public List<(string PersonId, int Photos)> Puts { get; } = [];

        public bool IsConfigured => Configured;

        public void Seed(string groupId, string personId, string tag, int faces = 1)
        {
            if (!Groups.TryGetValue(groupId, out var persons))
            {
                Groups[groupId] = persons = new Dictionary<string, (string, int)>(StringComparer.Ordinal);
            }

            persons[personId] = (tag, faces);
        }

        public Task<FaceLocalLibraryListing> ListAsync(string groupId, CancellationToken cancellationToken = default)
        {
            Record("list:" + groupId);
            var exists = Groups.TryGetValue(groupId, out var persons);
            return Task.FromResult(new FaceLocalLibraryListing(
                exists,
                Synced.Contains(groupId),
                [.. (persons ?? []).Select(static pair => new FaceLocalLibraryPerson(pair.Key, pair.Value.Tag, pair.Value.Faces))]));
        }

        public Task<FaceLocalLibraryPutResult> PutPersonAsync(
            string groupId, string personId, string tag, IReadOnlyList<byte[]> images, CancellationToken cancellationToken = default)
        {
            Record($"put:{groupId}:{personId}");
            Puts.Add((personId, images.Count));
            if (NoUsableFace.Contains(personId))
            {
                return Task.FromResult(new FaceLocalLibraryPutResult(false, 0, [.. Enumerable.Range(0, images.Count)]));
            }

            Seed(groupId, personId, tag, images.Count);
            return Task.FromResult(new FaceLocalLibraryPutResult(true, images.Count, []));
        }

        public Task DeletePersonAsync(string groupId, string personId, CancellationToken cancellationToken = default)
        {
            Record($"delete:{groupId}:{personId}");
            if (Groups.TryGetValue(groupId, out var persons))
            {
                persons.Remove(personId);
            }

            return Task.CompletedTask;
        }

        public Task MarkSyncedAsync(string groupId, CancellationToken cancellationToken = default)
        {
            Record("synced:" + groupId);
            Synced.Add(groupId);
            if (!Groups.ContainsKey(groupId))
            {
                Groups[groupId] = new Dictionary<string, (string, int)>(StringComparer.Ordinal);
            }

            return Task.CompletedTask;
        }

        private void Record(string call)
        {
            Calls.Add(call);
            if (FailOn?.Invoke(call) is { } failure)
            {
                throw failure;
            }
        }
    }

    private string SeedEntry(byte status = FaceUnwelcomeEntryStatus.Active, int expiresInDays = 60, int photos = 2)
    {
        var id = FaceMatchRules.NewId();
        var keys = Enumerable.Range(0, photos).Select(i => FaceMatchObjectKeys.Unwelcome(id, i, "jpg")).ToList();
        foreach (var key in keys)
        {
            _h.Store.Objects[key] = FaceImageTestData.Jpeg;
        }

        _h.Db.Insertable(new FaceUnwelcomeEntry
        {
            EntryId = id,
            TencentPersonId = $"uw_{id}",
            IncidentCategory = FaceIncidentCategory.ViolenceOrThreat,
            EvidenceRef = "EVID-SEED",
            StoreScope = "1013",
            SubmittedBy = "sub-1",
            SubmittedAtUtc = FaceMatchTestDatabase.Now.AddDays(-50),
            ReviewDueAtUtc = FaceMatchTestDatabase.Now.AddDays(expiresInDays - 30),
            ExpiresAtUtc = FaceMatchTestDatabase.Now.AddDays(expiresInDays),
            Status = status,
            PhotoObjectKeysJson = FaceMatchRules.SerializeKeys(keys),
        }).ExecuteCommand();
        return $"uw_{id}";
    }

    private string SeedEnrollment(bool consentWithdrawn = false, byte status = FaceEnrollmentStatus.Active, int photos = 3)
    {
        var consentId = FaceMatchRules.NewId();
        _h.Db.Insertable(new FaceConsentRecord
        {
            ConsentId = consentId,
            UserGuid = "user-" + consentId,
            ConsentVersion = "v1",
            SignedAtUtc = FaceMatchTestDatabase.Now.AddDays(-20),
            Method = "paper",
            WithdrawnAtUtc = consentWithdrawn ? FaceMatchTestDatabase.Now.AddDays(-1) : null,
            CreatedAtUtc = FaceMatchTestDatabase.Now.AddDays(-20),
            CreatedBy = "seed",
        }).ExecuteCommand();

        var id = FaceMatchRules.NewId();
        var keys = Enumerable.Range(0, photos).Select(i => $"face-match/enrollment/{id}/{i}.jpg").ToList();
        foreach (var key in keys)
        {
            _h.Store.Objects[key] = FaceImageTestData.Jpeg;
        }

        _h.Db.Insertable(new FaceEnrollment
        {
            EnrollmentId = id,
            UserGuid = "user-" + consentId,
            ConsentId = consentId,
            TencentPersonId = $"st_{id}",
            PhotoObjectKeysJson = FaceMatchRules.SerializeKeys(keys),
            Status = status,
            EnrolledAtUtc = FaceMatchTestDatabase.Now.AddDays(-10),
            EnrolledBy = "seed",
        }).ExecuteCommand();
        return $"st_{id}";
    }

    private IEnumerable<string> PersonsIn(string groupId)
        => _local.Groups.TryGetValue(groupId, out var persons) ? persons.Keys.Order(StringComparer.Ordinal) : [];

    // ------------------------------------------------------------------ 核对逻辑

    [Fact]
    public async Task 核对_没配置时空转_不读库也不发请求()
    {
        _local.Configured = false;
        SeedEntry();

        var summary = await CreateSync().SyncOnceAsync();

        Assert.False(summary.Ran);
        Assert.Empty(_local.Calls);
        Assert.Empty(_h.Store.Reads);
    }

    [Fact]
    public async Task 核对_补上该有的人_只算生效中未到期的名单与同意有效的员工_然后标记已核对()
    {
        var active = SeedEntry(photos: 2);
        SeedEntry(status: FaceUnwelcomeEntryStatus.Pending);
        SeedEntry(status: FaceUnwelcomeEntryStatus.Withdrawn);
        SeedEntry(status: FaceUnwelcomeEntryStatus.Expired);
        // 状态还是生效中，但到期时间已过（后台任务最多晚约 10 分钟才改状态）：不该进库。
        SeedEntry(expiresInDays: -1);
        var staff = SeedEnrollment(photos: 3);
        // 同意已撤回、腾讯云那边还没删成功的登记保持 Active：本机库里不该有。
        SeedEnrollment(consentWithdrawn: true);
        SeedEnrollment(status: FaceEnrollmentStatus.Withdrawn);

        var summary = await CreateSync().SyncOnceAsync();

        Assert.Equal(new FaceLocalLibrarySyncSummary(true, 2, 0, 0, 2), summary);
        Assert.Equal([active], PersonsIn("unwelcome"));
        Assert.Equal([staff], PersonsIn("staff"));
        Assert.Equal([(active, 2), (staff, 3)], _local.Puts);
        Assert.Equal(["staff", "unwelcome"], _local.Synced.Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task 核对_标签没变就跳过_不重读照片不重传_但每一轮都重新标记已核对()
    {
        SeedEntry();
        var sync = CreateSync();
        await sync.SyncOnceAsync();
        var readsAfterFirst = _h.Store.Reads.Count;
        _local.Calls.Clear();
        // 模拟接收服务重启：「已核对」只在它内存里，重启后丢了，库里的人还在。
        _local.Synced.Clear();

        var summary = await sync.SyncOnceAsync();

        Assert.Equal(new FaceLocalLibrarySyncSummary(true, 0, 0, 0, 2), summary);
        Assert.Equal(readsAfterFirst, _h.Store.Reads.Count);
        Assert.Equal(["list:unwelcome", "synced:unwelcome", "list:staff", "synced:staff"], _local.Calls);
        Assert.Contains("unwelcome", _local.Synced);
    }

    [Fact]
    public async Task 核对_照片变了就整体重建_撤回或到期的人被删掉()
    {
        var kept = SeedEntry(photos: 1);
        var withdrawn = SeedEntry();
        var sync = CreateSync();
        await sync.SyncOnceAsync();
        var oldTag = _local.Groups["unwelcome"][kept].Tag;

        // kept 多了一张参考照片；withdrawn 被撤回。
        var keptEntryId = kept["uw_".Length..];
        var newKeys = new[] { FaceMatchObjectKeys.Unwelcome(keptEntryId, 0, "jpg"), FaceMatchObjectKeys.Unwelcome(keptEntryId, 1, "jpg") };
        _h.Store.Objects[newKeys[1]] = FaceImageTestData.Jpeg;
        var newKeysJson = FaceMatchRules.SerializeKeys(newKeys);
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => new FaceUnwelcomeEntry { PhotoObjectKeysJson = newKeysJson })
            .Where(e => e.EntryId == keptEntryId).ExecuteCommandAsync();
        var withdrawnEntryId = withdrawn["uw_".Length..];
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => new FaceUnwelcomeEntry { Status = FaceUnwelcomeEntryStatus.Withdrawn })
            .Where(e => e.EntryId == withdrawnEntryId).ExecuteCommandAsync();
        _local.Puts.Clear();

        var summary = await sync.SyncOnceAsync();

        Assert.Equal(new FaceLocalLibrarySyncSummary(true, 1, 1, 0, 2), summary);
        Assert.Equal([kept], PersonsIn("unwelcome"));
        Assert.Equal([(kept, 2)], _local.Puts);
        Assert.NotEqual(oldTag, _local.Groups["unwelcome"][kept].Tag);
    }

    [Fact]
    public async Task 核对_本机多出来的人没删干净_不标记已核对_下一轮删成功后才标记()
    {
        SeedEntry();
        _local.Seed("unwelcome", "uw_stale_withdrawn", "old");
        _local.FailOn = call => call == "delete:unwelcome:uw_stale_withdrawn" ? new FaceLocalLibraryException("http-500", 500) : null;
        var sync = CreateSync();

        var first = await sync.SyncOnceAsync();

        // 关键：撤回的人还留在本机时，名单库不能被标成「已核对」——否则他会继续被比对。员工库不受影响。
        Assert.DoesNotContain("unwelcome", _local.Synced);
        Assert.Contains("staff", _local.Synced);
        Assert.Equal((1, 0, 1, 1), (first.Stored, first.Removed, first.Failed, first.GroupsMarkedSynced));

        _local.FailOn = null;
        var second = await sync.SyncOnceAsync();

        Assert.Contains("unwelcome", _local.Synced);
        Assert.DoesNotContain("uw_stale_withdrawn", PersonsIn("unwelcome"));
        Assert.Equal((0, 1, 0, 2), (second.Stored, second.Removed, second.Failed, second.GroupsMarkedSynced));
    }

    [Fact]
    public async Task 核对_补人失败只是少认一个人_仍然标记已核对_下一轮重试()
    {
        var ok = SeedEntry();
        var unreadable = SeedEntry();
        var unreadableKey = FaceMatchObjectKeys.Unwelcome(unreadable["uw_".Length..], 0, "jpg");
        _h.Store.FailOn = (operation, key) => operation == "read" && key == unreadableKey
            ? new FaceMatchStoreException(FaceMatchStoreFailureKind.NotFound, "missing")
            : null;
        var sync = CreateSync();

        var first = await sync.SyncOnceAsync();

        Assert.Equal([ok], PersonsIn("unwelcome"));
        Assert.Contains("unwelcome", _local.Synced);
        Assert.Equal((1, 1), (first.Stored, first.Failed));
        Assert.Contains(_h.Logs.Entries, entry => entry.Level == LogLevel.Error && entry.Message.Contains("补人失败", StringComparison.Ordinal));

        _h.Store.FailOn = null;
        var second = await sync.SyncOnceAsync();

        Assert.Equal(new[] { ok, unreadable }.Order(StringComparer.Ordinal), PersonsIn("unwelcome"));
        Assert.Equal((1, 0), (second.Stored, second.Failed));
    }

    [Fact]
    public async Task 核对_照片里没有可用人脸_记Error_同一组照片不再每轮重传_照片换了才重试()
    {
        var person = SeedEntry(photos: 1);
        _local.NoUsableFace.Add(person);
        var sync = CreateSync();

        var first = await sync.SyncOnceAsync();
        var second = await sync.SyncOnceAsync();

        Assert.Equal((0, 1), (first.Stored, first.Failed));
        Assert.Equal((0, 0), (second.Stored, second.Failed));
        Assert.Single(_local.Puts);
        Assert.Empty(PersonsIn("unwelcome"));
        Assert.Contains(_h.Logs.Entries, entry => entry.Level == LogLevel.Error && entry.Message.Contains("没有可用的人脸", StringComparison.Ordinal));

        // 换了参考照片（标签变了）：重新试一次。
        var entryId = person["uw_".Length..];
        var newKey = FaceMatchObjectKeys.Unwelcome(entryId, 5, "jpg");
        _h.Store.Objects[newKey] = FaceImageTestData.Jpeg;
        var newKeysJson = FaceMatchRules.SerializeKeys([newKey]);
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => new FaceUnwelcomeEntry { PhotoObjectKeysJson = newKeysJson })
            .Where(e => e.EntryId == entryId).ExecuteCommandAsync();
        _local.NoUsableFace.Clear();

        await sync.SyncOnceAsync();

        Assert.Equal([person], PersonsIn("unwelcome"));
    }

    [Theory]
    [InlineData("network")]
    [InlineData("http-503")]
    [InlineData("http-401")]
    public async Task 核对_连不上或对端不可用_这一轮什么都不改_只在刚出问题时记一次日志_恢复后继续(string code)
    {
        var person = SeedEntry();
        _local.Seed("unwelcome", "uw_stale", "old");
        _local.FailOn = call => call.StartsWith("list:", StringComparison.Ordinal) ? new FaceLocalLibraryException(code) : null;
        var sync = CreateSync();

        await sync.SyncOnceAsync();
        await sync.SyncOnceAsync();
        await sync.SyncOnceAsync();

        // 列不出本机现状时绝不删人、不补人、不标记。
        Assert.Equal(["uw_stale"], PersonsIn("unwelcome"));
        Assert.Empty(_local.Synced);
        Assert.Empty(_local.Puts);
        Assert.Single(_h.Logs.Entries, entry => entry.Level == LogLevel.Warning && entry.Message.Contains("核对已暂停", StringComparison.Ordinal));

        _local.FailOn = null;
        await sync.SyncOnceAsync();

        Assert.Equal([person], PersonsIn("unwelcome"));
        Assert.Single(_h.Logs.Entries, entry => entry.Message.Contains("核对已恢复", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 核对_读数据库失败时整轮放弃_绝不把本机的人当成多余的删掉()
    {
        _local.Seed("unwelcome", "uw_existing", "tag");
        _local.Seed("staff", "st_existing", "tag");
        // 把员工登记表弄没：名单能读、员工读不了。
        _h.Db.Ado.ExecuteCommand("DROP TABLE FaceEnrollment");

        await Assert.ThrowsAnyAsync<Exception>(() => CreateSync().SyncOnceAsync());

        Assert.Equal(["uw_existing"], PersonsIn("unwelcome"));
        Assert.Equal(["st_existing"], PersonsIn("staff"));
        Assert.Empty(_local.Calls);
    }

    [Fact]
    public async Task 核对_日志不含人员编号与对象键()
    {
        var person = SeedEntry();
        _local.Seed("unwelcome", "uw_stale_person", "old");
        var failing = SeedEntry();
        _local.NoUsableFace.Add(failing);

        await CreateSync().SyncOnceAsync();

        var dump = _h.Logs.Dump();
        Assert.Contains("核对完成", dump, StringComparison.Ordinal);
        Assert.DoesNotContain(person, dump, StringComparison.Ordinal);
        Assert.DoesNotContain(failing, dump, StringComparison.Ordinal);
        Assert.DoesNotContain("uw_stale_person", dump, StringComparison.Ordinal);
        Assert.DoesNotContain("face-match/unwelcome/", dump, StringComparison.Ordinal);
    }

    [Fact]
    public async Task 调度_配置了才按间隔跑核对_没配置时一次都不跑()
    {
        SeedEntry();
        // 只登记核对任务需要的服务：调度里其它任务缺依赖会各自被捕获并记日志，不影响本任务（每个任务单独 try/catch）。
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection();
        Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddSingleton(services, CreateSync());
        using var provider = Microsoft.Extensions.DependencyInjection.ServiceCollectionContainerBuilderExtensions.BuildServiceProvider(services);
        var scheduler = new FaceMatchBackgroundService(
            Microsoft.Extensions.DependencyInjection.ServiceProviderServiceExtensions.GetRequiredService<Microsoft.Extensions.DependencyInjection.IServiceScopeFactory>(provider),
            _h.Settings,
            _h.Time,
            _h.Logs.CreateLogger<FaceMatchBackgroundService>());

        // 没配 FaceMatch:Local：过多久都不跑。
        await scheduler.TickAsync(default);
        _h.Time.Now = _h.Time.Now.AddMinutes(10);
        await scheduler.TickAsync(default);
        Assert.Empty(_local.Calls);

        // 配上之后：第一次见到这个任务先排到一个间隔之后，到点才跑；之后每个间隔一次。
        _h.Settings.Options.Local = new FaceMatchLocalOptions { BaseUrl = "http://hb-face-ingest:8080", AdminKey = Key, SyncIntervalSeconds = 60 };
        await scheduler.TickAsync(default);
        Assert.Empty(_local.Calls);
        _h.Time.Now = _h.Time.Now.AddSeconds(60);
        await scheduler.TickAsync(default);
        Assert.Contains("synced:unwelcome", _local.Calls);
        var callsAfterFirstRun = _local.Calls.Count;
        _h.Time.Now = _h.Time.Now.AddSeconds(30);
        await scheduler.TickAsync(default);
        Assert.Equal(callsAfterFirstRun, _local.Calls.Count);
        _h.Time.Now = _h.Time.Now.AddSeconds(30);
        await scheduler.TickAsync(default);
        Assert.True(_local.Calls.Count > callsAfterFirstRun);
    }

    [Fact]
    public void 标签_只由照片对象键决定_顺序与内容变了都会变_字符集符合接收服务的要求()
    {
        var tag = FaceLocalLibrarySync.BuildTag(["a/0.jpg", "a/1.jpg"]);

        Assert.Equal(tag, FaceLocalLibrarySync.BuildTag(["a/0.jpg", "a/1.jpg"]));
        Assert.NotEqual(tag, FaceLocalLibrarySync.BuildTag(["a/1.jpg", "a/0.jpg"]));
        Assert.NotEqual(tag, FaceLocalLibrarySync.BuildTag(["a/0.jpg"]));
        Assert.Matches(@"^k[0-9a-f]{32}\z", tag);
    }

    // ------------------------------------------------------------------ 配置

    [Fact]
    public void 配置_都没配是未启用_配齐才启用()
    {
        Assert.Equal(
            (false, FaceLocalLibrarySettings.NotConfigured),
            (FaceLocalLibrarySettingsResolver.Resolve(new FaceMatchOptions()).Enabled, FaceLocalLibrarySettingsResolver.Resolve(new FaceMatchOptions()).DisabledReason));

        var settings = FaceLocalLibrarySettingsResolver.Resolve(Options("http://hb-face-ingest:8080", " " + Key + " "));

        Assert.True(settings.Enabled);
        Assert.Equal("http://hb-face-ingest:8080/", settings.BaseUri!.AbsoluteUri);
        Assert.Equal(Key, settings.AdminKey);
        // 密钥不能被日志解构带出。
        Assert.DoesNotContain(Key, settings.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("https://face.example.com/face-ingest", true)]
    [InlineData("http://localhost:5080", true)]
    [InlineData("http://127.0.0.1:5080", true)]
    [InlineData("http://hb-face-ingest:8080", true)]
    // 走公网的明文地址不接受：请求体里是名单与员工的参考照片。
    [InlineData("http://face.example.com", false)]
    [InlineData("http://13.211.103.232:8080", false)]
    [InlineData("ftp://hb-face-ingest", false)]
    [InlineData("hb-face-ingest:8080/x y", false)]
    [InlineData("https://user:pass@face.example.com", false)]
    [InlineData("https://face.example.com/?a=b", false)]
    public void 配置_地址必须是https_只有同机服务名或回环地址允许http(string baseUrl, bool expected)
    {
        var settings = FaceLocalLibrarySettingsResolver.Resolve(Options(baseUrl, Key));

        Assert.Equal(expected, settings.Enabled);
        if (!expected)
        {
            Assert.Equal(FaceLocalLibrarySettings.BaseUrlInvalid, settings.DisabledReason);
        }
    }

    [Theory]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("0123456789abcdef 0123456789abcdef")]
    public void 配置_密钥缺失或不合格_关闭(string key)
    {
        var settings = FaceLocalLibrarySettingsResolver.Resolve(Options("http://hb-face-ingest:8080", key));

        Assert.False(settings.Enabled);
        Assert.Equal(FaceLocalLibrarySettings.AdminKeyInvalid, settings.DisabledReason);
    }

    [Fact]
    public void 部署契约_compose把两项同步配置从服务器env传进容器_都带空默认值()
    {
        // 主后台 compose 没有 env_file：不在 environment 里映射，服务器 .env 里写了也传不进容器（2026-12-05 部署时发现漏了）。
        var compose = File.ReadAllText(Path.Combine(ApiRoot(), "..", "docker-compose.yml"));
        var lines = compose.Split('\n')
            .Where(line => line.Contains("FaceMatch__Local__", StringComparison.Ordinal) && !line.TrimStart().StartsWith('#'))
            .Select(line => line.Trim())
            .ToList();

        // 默认空 = 同步任务不运行；不能是 :?required，否则没配的部署会直接起不来。
        Assert.Equal(
            ["- FaceMatch__Local__BaseUrl=${FACE_MATCH_LOCAL_BASE_URL:-}", "- FaceMatch__Local__AdminKey=${FACE_MATCH_LOCAL_ADMIN_KEY:-}"],
            lines);
    }

    [Fact]
    public async Task 日志_同步请求的地址不进日志_HttpClient默认日志过滤到Warning()
    {
        const string personId = "uw_0123456789abcdef0123456789abcdef";
        var url = "https://face.example.com/face-ingest/internal/face-library/groups/unwelcome/persons/" + personId;

        // 对照：不加过滤时，HttpClient 默认日志会把带人员编号的完整地址按 Information 记下来——同时证明类别名对得上。
        Assert.Contains(personId, await SendThroughDefaultHttpClientLogging(url, filtered: false), StringComparison.Ordinal);
        // 加上 Program.cs 里同一条过滤后，地址不再进日志。
        Assert.DoesNotContain(personId, await SendThroughDefaultHttpClientLogging(url, filtered: true), StringComparison.Ordinal);
    }

    [Fact]
    public void 日志_Program登记了这条过滤()
    {
        var program = File.ReadAllText(Path.Combine(ApiRoot(), "Program.cs"));
        var compact = string.Concat(program.Where(c => !char.IsWhiteSpace(c)));

        Assert.Contains(
            "builder.Logging.AddFilter(BlazorApp.Api.Features.FaceMatch.FaceLocalLibraryClient.HttpClientLogCategory,LogLevel.Warning);",
            compact,
            StringComparison.Ordinal);
    }

    private static async Task<string> SendThroughDefaultHttpClientLogging(string url, bool filtered)
    {
        var capture = new AuditCapturingLoggerProvider();
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection();
        Microsoft.Extensions.DependencyInjection.LoggingServiceCollectionExtensions.AddLogging(services, logging =>
        {
            logging.SetMinimumLevel(LogLevel.Trace);
            logging.AddProvider(capture);
            if (filtered)
            {
                logging.AddFilter(FaceLocalLibraryClient.HttpClientLogCategory, LogLevel.Warning);
            }
        });
        Microsoft.Extensions.DependencyInjection.HttpClientBuilderExtensions.ConfigurePrimaryHttpMessageHandler(
            Microsoft.Extensions.DependencyInjection.HttpClientFactoryServiceCollectionExtensions.AddHttpClient(services, FaceLocalLibraryClient.HttpClientName),
            () => new RecordingHandler());
        using var provider = Microsoft.Extensions.DependencyInjection.ServiceCollectionContainerBuilderExtensions.BuildServiceProvider(services);
        var factory = Microsoft.Extensions.DependencyInjection.ServiceProviderServiceExtensions.GetRequiredService<IHttpClientFactory>(provider);

        using var response = await factory.CreateClient(FaceLocalLibraryClient.HttpClientName).GetAsync(url);
        return capture.Dump();
    }

    private static string ApiRoot([System.Runtime.CompilerServices.CallerFilePath] string testFilePath = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(testFilePath)!, "..", "BlazorApp.Api"));

    private static FaceMatchOptions Options(string? baseUrl, string? key)
        => new() { Local = new FaceMatchLocalOptions { BaseUrl = baseUrl, AdminKey = key } };

    // ------------------------------------------------------------------ 签名与客户端

    [Fact]
    public void 签名_固定测试向量_与人脸接收服务那份实现算出同一个值()
    {
        // 这组输入与期望值在 BlazorApp.FaceIngest.Tests/FaceLibraryAdminEndpointsTests.cs 里逐字出现；
        // 期望值是用 Python 的 hmac / hashlib 独立算出来的。两边任何一边改了算法，都会有一边的测试红。
        var signature = FaceLocalLibrarySignature.Compute(
            "0123456789abcdef0123456789abcdef",
            "put",
            "/internal/face-library/groups/unwelcome/persons/uw_0123456789abcdef0123456789abcdef",
            1765000000,
            FaceLocalLibrarySignature.HashBody("{\"tag\":\"t1\",\"images\":[\"AQID\"]}"u8));

        Assert.Equal("c2b6982c71735160189b7bdf5878bda6a118f3beb3023deab0ad39d7b114127a", signature);
    }

    private sealed class RecordingHandler : HttpMessageHandler
    {
        public List<(HttpRequestMessage Request, byte[] Body)> Requests { get; } = [];

        public Func<HttpRequestMessage, HttpResponseMessage> Respond { get; set; } = static _ => new HttpResponseMessage(HttpStatusCode.NoContent);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync(cancellationToken);
            Requests.Add((request, body));
            return Respond(request);
        }
    }

    private sealed class SingleClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private (FaceLocalLibraryClient Client, RecordingHandler Handler) CreateClient(string baseUrl = "https://face.example.com/face-ingest/")
    {
        _h.Settings.Options.Local = new FaceMatchLocalOptions { BaseUrl = baseUrl, AdminKey = Key };
        var handler = new RecordingHandler();
        return (new FaceLocalLibraryClient(new SingleClientFactory(handler), _h.Settings, _h.Time), handler);
    }

    private static HttpResponseMessage Json(HttpStatusCode status, string json)
        => new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };

    [Fact]
    public async Task 客户端_每个请求带时间戳_请求体哈希_签名_签名用的是不含地址前缀的路径()
    {
        var (client, handler) = CreateClient();
        handler.Respond = static _ => Json(HttpStatusCode.OK, """{"faces":2,"rejected":[1]}""");

        var result = await client.PutPersonAsync("unwelcome", "uw_abc", "ktag", [[1, 2, 3], [4, 5], [6]]);

        Assert.Equal((true, 2), (result.Stored, result.Faces));
        Assert.Equal([1], result.RejectedPhotoIndexes);
        var (request, body) = Assert.Single(handler.Requests);
        Assert.Equal(HttpMethod.Put, request.Method);
        // 地址里的 /face-ingest 前缀保留在请求地址里（Nginx 转发时去掉），但不参与签名。
        Assert.Equal("https://face.example.com/face-ingest/internal/face-library/groups/unwelcome/persons/uw_abc", request.RequestUri!.AbsoluteUri);
        var timestamp = long.Parse(request.Headers.GetValues(FaceLocalLibrarySignature.TimestampHeader).Single(), System.Globalization.CultureInfo.InvariantCulture);
        Assert.Equal(_h.Time.GetUtcNow().ToUnixTimeSeconds(), timestamp);
        var bodyHash = request.Headers.GetValues(FaceLocalLibrarySignature.ContentHashHeader).Single();
        Assert.Equal(FaceLocalLibrarySignature.HashBody(body), bodyHash);
        Assert.Equal(
            FaceLocalLibrarySignature.Compute(Key, "PUT", "/internal/face-library/groups/unwelcome/persons/uw_abc", timestamp, bodyHash),
            request.Headers.GetValues(FaceLocalLibrarySignature.SignatureHeader).Single());
        using var document = JsonDocument.Parse(body);
        Assert.Equal("ktag", document.RootElement.GetProperty("tag").GetString());
        Assert.Equal(["AQID", "BAU=", "Bg=="], document.RootElement.GetProperty("images").EnumerateArray().Select(static item => item.GetString()));
    }

    [Fact]
    public async Task 客户端_列人_删人_标记已核对_没有可用人脸时返回未入库()
    {
        var (client, handler) = CreateClient("http://hb-face-ingest:8080");
        handler.Respond = request => request.Method.Method switch
        {
            "GET" => Json(HttpStatusCode.OK, """{"groupId":"staff","exists":true,"synced":false,"persons":[{"personId":"st_1","tag":"k1","faces":3},{"tag":"no-id"}]}"""),
            "PUT" => Json(HttpStatusCode.UnprocessableEntity, """{"error":"no-usable-face","rejected":[0,1]}"""),
            _ => new HttpResponseMessage(HttpStatusCode.NoContent),
        };

        var listing = await client.ListAsync("staff");
        var put = await client.PutPersonAsync("staff", "st_2", "k2", [[1], [2]]);
        await client.DeletePersonAsync("staff", "st_1");
        await client.MarkSyncedAsync("staff");

        Assert.Equal((true, false), (listing.Exists, listing.Synced));
        Assert.Equal([new FaceLocalLibraryPerson("st_1", "k1", 3)], listing.Persons);
        Assert.Equal((false, 0), (put.Stored, put.Faces));
        Assert.Equal([0, 1], put.RejectedPhotoIndexes);
        Assert.Equal(
            [
                "GET http://hb-face-ingest:8080/internal/face-library/groups/staff",
                "PUT http://hb-face-ingest:8080/internal/face-library/groups/staff/persons/st_2",
                "DELETE http://hb-face-ingest:8080/internal/face-library/groups/staff/persons/st_1",
                "POST http://hb-face-ingest:8080/internal/face-library/groups/staff/synced",
            ],
            handler.Requests.Select(static item => $"{item.Request.Method} {item.Request.RequestUri}"));
        // 没有请求体的请求也带哈希（空串的哈希）与签名。
        Assert.All(handler.Requests, item => Assert.Single(item.Request.Headers.GetValues(FaceLocalLibrarySignature.SignatureHeader)));
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "http-401")]
    [InlineData(HttpStatusCode.NotFound, "http-404")]
    [InlineData(HttpStatusCode.ServiceUnavailable, "http-503")]
    [InlineData(HttpStatusCode.Redirect, "http-302")]
    public async Task 客户端_意外的状态码_抛分类异常_不带对端正文(HttpStatusCode status, string expectedCode)
    {
        var (client, handler) = CreateClient();
        handler.Respond = _ => Json(status, """{"error":"secret detail from peer"}""");

        var error = await Assert.ThrowsAsync<FaceLocalLibraryException>(() => client.ListAsync("unwelcome"));

        Assert.Equal((expectedCode, (int?)status), (error.Code, error.StatusCode));
        Assert.DoesNotContain("secret detail", error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(Key, error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task 客户端_连不上归为network_没配置时不发请求()
    {
        var (client, handler) = CreateClient();
        handler.Respond = static _ => throw new HttpRequestException("connection refused to https://face.example.com");

        Assert.Equal("network", (await Assert.ThrowsAsync<FaceLocalLibraryException>(() => client.MarkSyncedAsync("staff"))).Code);

        _h.Settings.Options.Local = new FaceMatchLocalOptions();
        handler.Requests.Clear();
        Assert.False(client.IsConfigured);
        Assert.Equal(
            FaceLocalLibrarySettings.NotConfigured,
            (await Assert.ThrowsAsync<FaceLocalLibraryException>(() => client.ListAsync("staff"))).Code);
        Assert.Empty(handler.Requests);
    }
}
