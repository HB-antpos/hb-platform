using BlazorApp.FaceIngest.Tests.Infrastructure;
using Xunit;
using static BlazorApp.FaceIngest.Tests.Infrastructure.MatchSamples;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 按门店并行处理（FaceIngest:ProcessingParallelism）：不同门店的抓拍同时处理；同一家门店的抓拍仍一条接一条、按到达顺序处理
/// （去重判定依赖先后顺序：同一个人相邻两次抓拍，先到的那条才是新访客）。
/// </summary>
public sealed class CaptureProcessorParallelTests
{
    private static readonly DateTimeOffset Now = MatchHarness.Now;
    private const string S1001Group = "vS1001_20261012";
    private const string S2002Group = "vS2002_20261012";

    /// <summary>两家店各一台摄像机：S1001 用宿主默认的前门摄像机，S2002 另登记一台。</summary>
    private static async Task<(MatchHarness Harness, TestCamera Second)> CreateAsync(int? parallelism = null)
    {
        var harness = await MatchHarness.CreateAsync(
            [Profile(dedup: true), Profile("S2002", dedup: true)],
            configure: parallelism is int value
                ? settings => settings["FaceIngest:ProcessingParallelism"] = value.ToString(System.Globalization.CultureInfo.InvariantCulture)
                : null);
        var second = TestCamera.Create("cam-s2002-01", "S2002");
        harness.Cameras.Return(FakeFaceCameraRepository.Row(harness.Factory.FrontCamera), FakeFaceCameraRepository.Row(second));
        Assert.True(await harness.Factory.GetService<DatabaseCameraSource>().RefreshAsync(CancellationToken.None));
        return (harness, second);
    }

    private static async Task PostAsync(MatchHarness harness, TestCamera camera, byte[] body, DateTimeOffset at)
    {
        harness.Factory.Time.SetUtcNow(at);
        Assert.Equal(System.Net.HttpStatusCode.OK, await P1TestSupport.PostAsync(harness.Client, camera.Token, body, HikvisionSamples.MultipartContentType));
    }

    private static Func<FaceSearchRequest, Task> BlockStore(string groupId, Task released)
        => request => request.GroupIds.Contains(groupId) ? released : Task.CompletedTask;

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "condition not met in time");
            await Task.Delay(10);
        }
    }

    [Fact]
    public async Task 不同门店同时处理_一家店卡住不挡另一家()
    {
        var (harness, second) = await CreateAsync();
        using var _ = harness;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Engine.SearchGateFor = BlockStore(S1001Group, release.Task);
        await harness.PostAsync(Capture(Face(2), 1), Now);
        await PostAsync(harness, second, Capture(Face(3), 2), Now.AddSeconds(1));

        var run = harness.RunAsync();
        // S1001 那条卡在搜索里；S2002 那条照样搜完、计完数。
        await WaitUntilAsync(() => harness.Store.HasBucketFor("S2002"));
        Assert.False(run.IsCompleted);
        Assert.False(harness.Store.HasBucketFor("S1001"));

        release.SetResult();
        Assert.Equal(new ProcessingSummary(2, 2, 0, 0), await run);
        Assert.Equal(2, harness.Store.Total().UniqueVisitor);
        // 注意：不断言两次搜索在时间上重叠——S2002 那条可能在 S1001 那条走到搜索之前就已经搜完。
        // 上面的断言才是证明：逐条处理时 S1001 排在前面、卡住，S2002 永远等不到计数。
    }

    [Fact]
    public async Task 同一家店仍按到达顺序一条接一条_先到的是新访客()
    {
        var (harness, second) = await CreateAsync();
        using var _ = harness;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var firstS1001 = 1;
        // 只卡住 S1001 的第一次搜索：同店第二条必须排在它后面，不能抢先。
        harness.Engine.SearchGateFor = request =>
            request.GroupIds.Contains(S1001Group) && Interlocked.Exchange(ref firstS1001, 0) == 1 ? release.Task : Task.CompletedTask;
        var person = Face(2);
        await harness.PostAsync(Capture(person, 1), Now);
        await PostAsync(harness, second, Capture(Face(3), 2), Now.AddSeconds(1));
        await harness.PostAsync(Capture(person, 3), Now.AddSeconds(2));

        var run = harness.RunAsync();
        await WaitUntilAsync(() => harness.Engine.Searches.Count == 2);
        await Task.Delay(150);
        // S1001 第一条卡着、S2002 搜完了；S1001 第二条还没开始搜。
        Assert.Equal(2, harness.Engine.Searches.Count);

        release.SetResult();
        Assert.Equal(new ProcessingSummary(3, 3, 0, 0), await run);
        // 同一个人：先到的那条建人（新访客），后到的那条是回头客。
        var s1001 = harness.Writer.Events.Values
            .Where(item => item.Event.StoreCode == "S1001")
            .OrderBy(item => item.Event.ReceivedAtUtc)
            .Select(item => harness.Store.Evaluations.Single(evaluation => evaluation.CaptureId == item.Event.CaptureId).Decision);
        Assert.Equal([EvaluationDecision.NewVisitor, EvaluationDecision.RepeatVisitor], s1001);
        Assert.Single(harness.Engine.CreatedPersons, person => person.GroupId == S1001Group);
    }

    [Fact]
    public async Task 并行度设为1_退回逐条处理()
    {
        var (harness, second) = await CreateAsync(parallelism: 1);
        using var _ = harness;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Engine.SearchGateFor = BlockStore(S1001Group, release.Task);
        await harness.PostAsync(Capture(Face(2), 1), Now);
        await PostAsync(harness, second, Capture(Face(3), 2), Now.AddSeconds(1));

        var run = harness.RunAsync();
        await WaitUntilAsync(() => harness.Engine.Searches.Count == 1);
        await Task.Delay(150);
        // S1001 那条卡着，S2002 那条只能等。
        Assert.Single(harness.Engine.Searches);

        release.SetResult();
        Assert.Equal(new ProcessingSummary(2, 2, 0, 0), await run);
        Assert.Equal(1, harness.Engine.MaxConcurrentSearches);
    }

    [Fact]
    public async Task 并行处理时一家店入库失败_只影响它自己_其余照常()
    {
        var (harness, second) = await CreateAsync();
        using var _ = harness;
        harness.Writer.FailuresRemaining = 1;
        await harness.PostAsync(Capture(Face(2), 1), Now);
        await PostAsync(harness, second, Capture(Face(3), 2), Now.AddSeconds(1));

        var summary = await harness.RunAsync();

        // 两条里恰好一条入库失败、等退避重试；另一条照常处理完。计数不重复、不丢。
        Assert.Equal((2, 1, 1, 0), (summary.Candidates, summary.Processed, summary.Retried, summary.Failed));
        Assert.Equal(1, harness.Store.Total().Capture);
        harness.Factory.Time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal(new ProcessingSummary(1, 1, 0, 0), await harness.RunAsync());
        Assert.Equal(2, harness.Store.Total().Capture);
    }
}
