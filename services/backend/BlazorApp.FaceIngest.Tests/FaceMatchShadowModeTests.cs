using System.Text.Json;
using BlazorApp.FaceIngest.LocalEngine;
using BlazorApp.FaceIngest.Tests.Infrastructure;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.FaceIngest.Tests.Infrastructure.MatchSamples;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 影子模式（docs/plans/2026-12-03-face-match-aws-self-hosted.md 阶段 2）：这台机器收到的是生产抓拍的镜像副本，
/// 只用本地引擎判定并把结果记到本机文件。核心要求：<b>任何情况下都不写生产库、不存图、不建任务、不更新摄像机在线时间</b>，
/// 配置写错时宁可什么都不做，也绝不退回正常入库。
/// </summary>
public sealed class FaceMatchShadowModeTests : IDisposable
{
    private static readonly DateTimeOffset Now = MatchHarness.Now;

    private readonly string _root = Path.Combine(Path.GetTempPath(), "hb-face-shadow-tests-" + Guid.NewGuid().ToString("N"));

    private string ResultDirectory => Path.Combine(_root, "results");

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }

    /// <summary>影子模式的标准配置：开影子、配本地引擎的两个目录与结果目录。腾讯云凭据由各用例决定。</summary>
    private Action<Dictionary<string, string?>> Shadow(string enabled = "true", bool local = true) => settings =>
    {
        settings["FaceMatch:Shadow:Enabled"] = enabled;
        settings["FaceMatch:Shadow:ResultDirectory"] = ResultDirectory;
        if (local)
        {
            settings["FaceMatch:Local:ModelDirectory"] = Path.Combine(_root, "models");
            settings["FaceMatch:Local:LibraryDirectory"] = Path.Combine(_root, "library");
        }
    };

    private List<JsonElement> Results()
    {
        if (!Directory.Exists(ResultDirectory))
        {
            return [];
        }

        return [.. Directory.GetFiles(ResultDirectory, "shadow-*.jsonl")
            .Order(StringComparer.Ordinal)
            .SelectMany(File.ReadAllLines)
            .Where(static line => line.Length > 0)
            .Select(static line => JsonDocument.Parse(line).RootElement.Clone())];
    }

    /// <summary>生产侧一点痕迹都没有：没存图、没写事件行与摄像机在线时间、没写计数 / 访客库行 / 评估 / 任务、没存命中图、本地报文已删。</summary>
    private static void AssertNothingWrittenToProduction(MatchHarness harness)
    {
        Assert.Empty(harness.Images.Calls);
        Assert.Equal(0, harness.Writer.WriteCalls);
        Assert.Empty(harness.Writer.Touches);
        Assert.Equal(0, harness.Store.ApplyCalls);
        Assert.Empty(harness.Store.Buckets);
        Assert.Empty(harness.Store.VisitGroups);
        Assert.Empty(harness.Store.Evaluations);
        Assert.Empty(harness.Store.Tasks);
        Assert.Empty(harness.Hits.Saved);
        Assert.Empty(harness.Engine.Searches);
        Assert.Empty(harness.Engine.CreatedPersons);
        Assert.Empty(harness.Http.Requests);
        Assert.Empty(harness.LeftoverFiles());
    }

    // ------------------------------------------------------------------ 处理流程

    [Fact]
    public async Task Match门店_用本地引擎判定_生产侧一点不写_本地报文删掉_判定记到本机()
    {
        using var harness = await MatchHarness.CreateAsync(
            [Profile(staff: true, dedup: true, unwelcome: true)],
            credentials: false,
            configure: Shadow(),
            localEngine: true);
        // 影子模式不存命中图，所以不要求 COS。
        harness.Hits.Available = false;
        await harness.PostAsync(Capture(Face(2)));

        var summary = await harness.RunAsync();

        Assert.Equal(new ProcessingSummary(1, 1, 0, 0), summary);
        AssertNothingWrittenToProduction(harness);
        // 本地引擎照常工作：搜一次、新访客建在本机的当日访客库里。
        Assert.Equal(["staff", "unwelcome", "vS1001_20261012"], Assert.Single(harness.LocalEngine.Searches).GroupIds);
        Assert.Single(harness.LocalEngine.CreatedPersons);
        var result = Assert.Single(Results());
        Assert.Equal("S1001", result.GetProperty("storeCode").GetString());
        Assert.Equal("cam-front-01", result.GetProperty("cameraId").GetString());
        Assert.Equal("NewVisitor", result.GetProperty("decision").GetString());
        Assert.Equal((1, 1, 0, 0), (result.GetProperty("faces").GetInt32(), result.GetProperty("uniqueVisitor").GetInt32(), result.GetProperty("repeat").GetInt32(), result.GetProperty("failure").GetInt32()));
        Assert.False(result.GetProperty("duplicate").GetBoolean());
        // 与生产事件行对照的键：摄像机 + 报文哈希。
        Assert.Matches("^[0-9a-f]{64}$", result.GetProperty("bodySha256").GetString());
        Assert.Contains(harness.Factory.LogEntries, log => log.Message.Contains("matched in shadow mode", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 同一个人第二次来_判为回头客_每条抓拍一行结果()
    {
        using var harness = await MatchHarness.CreateAsync([Profile(dedup: true)], credentials: false, configure: Shadow(), localEngine: true);
        await harness.PostAsync(Capture(Face(2), 1));
        await harness.PostAsync(Capture(Face(2), 2), Now.AddSeconds(1));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        Assert.Equal(
            ["NewVisitor", "RepeatVisitor"],
            Results().Select(static result => result.GetProperty("decision").GetString()));
    }

    [Fact]
    public async Task 名单命中只记会命中_不存命中图_不建任务_店员收不到提醒()
    {
        using var harness = await MatchHarness.CreateAsync([Profile(unwelcome: true)], credentials: false, configure: Shadow(), localEngine: true);
        harness.Hits.Available = false;
        var face = Face(3);
        var personId = harness.LocalEngine.Enroll(FaceGroups.Unwelcome, face);
        harness.Store.Entries[personId] = new UnwelcomeEntryInfo(new string('e', 32), null, Now.UtcDateTime.AddDays(30));
        await harness.PostAsync(Capture(face));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        Assert.Equal(1, Assert.Single(Results()).GetProperty("unwelcomeHits").GetInt32());
        Assert.Contains(harness.Factory.LogEntries, log => log.Message.Contains("list hit in shadow mode", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 摄像机评分低于门槛_客流记低质量_名单照常比对_记会命中()
    {
        using var harness = await MatchHarness.CreateAsync(
            [Profile(dedup: true, unwelcome: true)],
            credentials: false,
            configure: settings =>
            {
                Shadow()(settings);
                settings["FaceMatch:Quality:MinCameraScore"] = "40";
            },
            localEngine: true);
        var face = Face(3);
        var personId = harness.LocalEngine.Enroll(FaceGroups.Unwelcome, face);
        harness.Store.Entries[personId] = new UnwelcomeEntryInfo(new string('e', 32), null, Now.UtcDateTime.AddDays(30));
        await harness.PostAsync(Capture(face, 1, "36"));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        var result = Assert.Single(Results());
        Assert.Equal("LowQuality", result.GetProperty("decision").GetString());
        Assert.Equal(1, result.GetProperty("unwelcomeHits").GetInt32());
    }

    [Fact]
    public async Task 名单条目已过期_不算会命中()
    {
        using var harness = await MatchHarness.CreateAsync([Profile(unwelcome: true)], credentials: false, configure: Shadow(), localEngine: true);
        var face = Face(3);
        var personId = harness.LocalEngine.Enroll(FaceGroups.Unwelcome, face);
        harness.Store.Entries[personId] = new UnwelcomeEntryInfo(new string('e', 32), null, Now.UtcDateTime.AddSeconds(-1));
        await harness.PostAsync(Capture(face));

        await harness.RunAsync();

        Assert.Equal(0, Assert.Single(Results()).GetProperty("unwelcomeHits").GetInt32());
    }

    [Theory]
    [InlineData((byte)0)]
    [InlineData((byte)1)]
    public async Task Off与Capture门店_也不入库_Off直接丢弃不比对(byte mode)
    {
        // Capture 门店在正常模式下会存图、写事件行；影子模式下同样一点不写。
        using var harness = await MatchHarness.CreateAsync([Profile(mode: mode)], credentials: false, configure: Shadow(), localEngine: true);
        await harness.PostAsync(Capture(Face(2)));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        Assert.Empty(harness.LocalEngine.Searches);
        Assert.Equal(mode == 0 ? 0 : 1, Results().Count);
    }

    [Fact]
    public async Task 本地引擎不可用_不比对_不写计数_结果记为失败()
    {
        // localEngine: false = 用真实的装配：模型目录不存在 → 本地引擎不可用。
        using var harness = await MatchHarness.CreateAsync([Profile(dedup: true)], credentials: false, configure: Shadow());
        await harness.PostAsync(Capture(Face(2)));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        var result = Assert.Single(Results());
        Assert.Equal(1, result.GetProperty("failure").GetInt32());
        Assert.Equal(JsonValueKind.Null, result.GetProperty("decision").ValueKind);
    }

    [Theory]
    [InlineData("yes", true, true)]
    [InlineData("TRUE ", false, true)]
    [InlineData("1", true, false)]
    public async Task 影子配置写错_比对整体关闭_也绝不退回正常入库(string enabled, bool local, bool credentials)
    {
        foreach (var mode in new byte[] { 1, 2 })
        {
            using var harness = await MatchHarness.CreateAsync(
                [Profile(mode: mode, dedup: true)], credentials: credentials, configure: Shadow(enabled, local), localEngine: true);
            Assert.True(harness.Factory.GetService<FaceMatchSettings>().ShadowEnabled);
            await harness.PostAsync(Capture(Face(2)));

            await harness.RunAsync();

            // 关键：镜像过来的抓拍如果走了正常入库，会在生产库里被写第二遍。
            AssertNothingWrittenToProduction(harness);
            Assert.Empty(harness.LocalEngine.Searches);
        }
    }

    [Fact]
    public async Task 不需要腾讯云凭据_也不会创建腾讯云客户端()
    {
        using var harness = await MatchHarness.CreateAsync(
            [Profile(staff: true, dedup: true)], credentials: false, realTencentClient: true, configure: Shadow(), localEngine: true);
        var settings = harness.Factory.GetService<FaceMatchSettings>();

        Assert.True(settings.MatcherEnabled);
        Assert.False(settings.TencentAvailable);
        Assert.IsType<DisabledFaceMatchService>(harness.Factory.GetService<IFaceMatcher>());

        await harness.PostAsync(Capture(Face(2)));
        await harness.RunAsync();

        Assert.Empty(harness.Http.Requests);
        Assert.Single(harness.LocalEngine.Searches);
        Assert.Contains(harness.Factory.LogEntries, log => log.Level == LogLevel.Warning && log.Message.Contains("SHADOW MODE", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 门店档案选了腾讯云_影子模式下仍然只用本地引擎()
    {
        using var harness = await MatchHarness.CreateAsync(
            [Profile(dedup: true, engine: 1)],
            configure: settings =>
            {
                Shadow()(settings);
                settings["FaceMatch:Engine"] = "tencent";
            },
            localEngine: true);
        await harness.PostAsync(Capture(Face(2)));

        await harness.RunAsync();

        AssertNothingWrittenToProduction(harness);
        Assert.Single(harness.LocalEngine.Searches);
    }

    // ------------------------------------------------------------------ 配置

    private static FaceMatchSettings Settings(Action<Dictionary<string, string?>> configure)
    {
        var data = new Dictionary<string, string?> { ["FaceMatch:Tencent:Region"] = "ap-guangzhou" };
        configure(data);
        return FaceMatchSettings.Create(new ConfigurationBuilder().AddInMemoryCollection(data).Build());
    }

    [Fact]
    public void 配置_默认不开影子_腾讯云配齐时腾讯云可用()
    {
        var settings = Settings(data =>
        {
            data["FaceMatch:Tencent:SecretId"] = FakeSecretId;
            data["FaceMatch:Tencent:SecretKey"] = FakeSecretKey;
        });

        Assert.False(settings.ShadowEnabled);
        Assert.True(settings.MatcherEnabled);
        Assert.True(settings.TencentAvailable);
        // 正常模式下缺腾讯云凭据仍然整体关闭（行为不变）。
        Assert.False(Settings(_ => { }).MatcherEnabled);
    }

    [Fact]
    public void 配置_影子模式不要求腾讯云_功能算已配置_默认保留30天()
    {
        var settings = Settings(Shadow());

        Assert.True(settings.ShadowEnabled);
        Assert.True(settings.MatcherEnabled);
        Assert.False(settings.TencentAvailable);
        Assert.True(settings.CredentialsConfigured);
        Assert.Equal((ResultDirectory, 30), (settings.ShadowResultDirectory, settings.ShadowRetentionDays));

        var withTencent = Settings(data =>
        {
            Shadow()(data);
            data["FaceMatch:Tencent:SecretId"] = FakeSecretId;
            data["FaceMatch:Tencent:SecretKey"] = FakeSecretKey;
            data["FaceMatch:Shadow:RetentionDays"] = "7";
        });
        Assert.True(withTencent.TencentAvailable);
        Assert.Equal(7, withTencent.ShadowRetentionDays);
    }

    [Fact]
    public void 配置_明确写false等于没开()
    {
        var settings = Settings(data =>
        {
            Shadow("false")(data);
            data["FaceMatch:Tencent:SecretId"] = FakeSecretId;
            data["FaceMatch:Tencent:SecretKey"] = FakeSecretKey;
        });

        Assert.False(settings.ShadowEnabled);
        Assert.True(settings.MatcherEnabled);
    }

    [Theory]
    [InlineData("FaceMatch:Shadow:Enabled", "yes", "FaceMatch:Shadow:Enabled must be true or false")]
    [InlineData("FaceMatch:Shadow:ResultDirectory", "results", "FaceMatch:Shadow:ResultDirectory must be an absolute path")]
    [InlineData("FaceMatch:Shadow:ResultDirectory", "", "FaceMatch:Shadow:ResultDirectory must be an absolute path")]
    [InlineData("FaceMatch:Shadow:RetentionDays", "0", "FaceMatch:Shadow:RetentionDays")]
    [InlineData("FaceMatch:Local:ModelDirectory", "", "requires the local engine")]
    public void 配置_影子模式下写错一项_比对整体关闭_但仍是影子模式(string key, string value, string expected)
    {
        var settings = Settings(data =>
        {
            Shadow()(data);
            data[key] = value;
        });

        Assert.True(settings.ShadowEnabled);
        Assert.False(settings.MatcherEnabled);
        Assert.Contains(expected, settings.DisabledReason, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ 结果文件

    private ShadowResultLog CreateLog(FakeTimeProvider time, int retentionDays = 30)
        => new(
            Settings(data =>
            {
                Shadow()(data);
                data["FaceMatch:Shadow:RetentionDays"] = retentionDays.ToString(System.Globalization.CultureInfo.InvariantCulture);
            }),
            time,
            NullLogger<ShadowResultLog>.Instance);

    private static ShadowResult Sample(string camera = "cam-1")
        => new(Now, camera, "1013", new string('a', 64), false, 1, "NewVisitor", null, 41.5m, 0, 1, 0, 0, 0, 0, 512.3);

    [Fact]
    public void 结果文件_每天一个_一行一条_超过保留天数的换天时删掉_别的文件不动()
    {
        var time = new FakeTimeProvider(Now);
        var log = CreateLog(time, retentionDays: 2);
        Directory.CreateDirectory(ResultDirectory);
        File.WriteAllText(Path.Combine(ResultDirectory, "shadow-20261001.jsonl"), "{}\n");
        File.WriteAllText(Path.Combine(ResultDirectory, "notes.txt"), "keep");

        log.Append(Sample("cam-1"));
        log.Append(Sample("cam-2"));
        time.Advance(TimeSpan.FromDays(1));
        log.Append(Sample("cam-3"));

        Assert.Equal(
            ["notes.txt", "shadow-20261012.jsonl", "shadow-20261013.jsonl"],
            Directory.GetFiles(ResultDirectory).Select(Path.GetFileName).Order(StringComparer.Ordinal));
        Assert.Equal(2, File.ReadAllLines(Path.Combine(ResultDirectory, "shadow-20261012.jsonl")).Length);
        var line = JsonDocument.Parse(File.ReadAllLines(Path.Combine(ResultDirectory, "shadow-20261013.jsonl")).Single()).RootElement;
        Assert.Equal(("cam-3", 41.5m), (line.GetProperty("cameraId").GetString(), line.GetProperty("visitScore").GetDecimal()));

        // 再过两天：12 号的文件超过保留期被删，13 号的还在保留期内。
        time.Advance(TimeSpan.FromDays(2));
        log.Append(Sample());
        Assert.Equal(
            ["notes.txt", "shadow-20261013.jsonl", "shadow-20261015.jsonl"],
            Directory.GetFiles(ResultDirectory).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void 结果文件_写不进去时不抛异常()
    {
        Directory.CreateDirectory(_root);
        // 结果目录的位置被一个同名文件占了：创建目录会失败。
        File.WriteAllText(ResultDirectory, "not a directory");
        var log = CreateLog(new FakeTimeProvider(Now));

        log.Append(Sample());

        Assert.True(File.Exists(ResultDirectory));
    }
}
