using BlazorApp.Chat.Auth;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;

namespace BlazorApp.Chat.Tests;

public sealed class ChatTokenValidatorTests : IDisposable
{
    private const string Token = "header.payload.signature";
    private readonly FakeMainApi _mainApi = new();
    private readonly ManualTimeProvider _time = new(new DateTimeOffset(2026, 12, 14, 1, 0, 0, TimeSpan.Zero));
    private readonly ChatTokenValidator _validator;

    public ChatTokenValidatorTests() =>
        _validator = new ChatTokenValidator(_mainApi, _time, NullLogger<ChatTokenValidator>.Instance);

    public void Dispose() => _validator.Dispose();

    [Fact]
    public async Task 有效结论缓存5分钟_到点重新确认_停用后被拒绝()
    {
        _mainApi.Accept("mia", _time.Now.AddMinutes(15));
        Assert.Equal((TokenVerdict.Valid, "mia"), await ValidateAsync());

        _mainApi.Reject();
        _time.Now += ChatTokenValidator.ValidFor - TimeSpan.FromSeconds(1);
        Assert.Equal((TokenVerdict.Valid, "mia"), await ValidateAsync());
        Assert.Equal(1, _mainApi.Calls);

        _time.Now += TimeSpan.FromSeconds(1);
        Assert.Equal((TokenVerdict.Rejected, null), await ValidateAsync());
        Assert.Equal(2, _mainApi.Calls);
    }

    [Fact]
    public async Task 令牌自己到期后_缓存立刻不算数()
    {
        _mainApi.Accept("mia", _time.Now.AddMinutes(1));
        await ValidateAsync();

        _mainApi.Reject();
        _time.Now += TimeSpan.FromMinutes(1);
        Assert.Equal(TokenVerdict.Rejected, (await ValidateAsync()).Verdict);
    }

    [Fact]
    public async Task 无效结论只缓存30秒()
    {
        _mainApi.Reject();
        await ValidateAsync();
        await ValidateAsync();
        Assert.Equal(1, _mainApi.Calls);

        _mainApi.Accept("mia", _time.Now.AddMinutes(15));
        _time.Now += ChatTokenValidator.RejectedFor;
        Assert.Equal(TokenVerdict.Valid, (await ValidateAsync()).Verdict);
    }

    [Fact]
    public async Task 主后台连不上_确认过的沿用到令牌到期_期间每30秒才重试一次()
    {
        _mainApi.Accept("mia", _time.Now.AddMinutes(15));
        await ValidateAsync();

        _mainApi.GoDown();
        _time.Now += ChatTokenValidator.ValidFor;
        Assert.Equal((TokenVerdict.Valid, "mia"), await ValidateAsync());
        Assert.Equal((TokenVerdict.Valid, "mia"), await ValidateAsync());
        Assert.Equal(2, _mainApi.Calls);

        _time.Now += ChatTokenValidator.RetryUnavailableAfter;
        Assert.Equal(TokenVerdict.Valid, (await ValidateAsync()).Verdict);
        Assert.Equal(3, _mainApi.Calls);

        _time.Now += TimeSpan.FromMinutes(10);
        Assert.Equal(TokenVerdict.Unavailable, (await ValidateAsync()).Verdict);
    }

    [Fact]
    public async Task 主后台连不上_没确认过的令牌返回暂时不知道_而且不缓存()
    {
        Assert.Equal(TokenVerdict.Unavailable, (await ValidateAsync()).Verdict);

        _mainApi.Accept("mia", _time.Now.AddMinutes(15));
        Assert.Equal(TokenVerdict.Valid, (await ValidateAsync()).Verdict);
    }

    [Fact]
    public async Task 同一个令牌同时来很多请求_只问一次主后台()
    {
        var answer = new TaskCompletionSource<MainApiTokenResult>();
        _mainApi.OnVerify = _ => answer.Task;

        var requests = Enumerable.Range(0, 20).Select(_ => ValidateAsync()).ToList();
        answer.SetResult(new MainApiTokenResult(true, "mia", _time.Now.AddMinutes(15), null));

        Assert.All(await Task.WhenAll(requests), result => Assert.Equal((TokenVerdict.Valid, "mia"), result));
        Assert.Equal(1, _mainApi.Calls);
    }

    [Fact]
    public async Task 发起的请求中途取消_不影响别人_也不留下旧结论()
    {
        var answer = new TaskCompletionSource<MainApiTokenResult>();
        _mainApi.OnVerify = _ => answer.Task;
        using var cancelled = new CancellationTokenSource();
        var first = _validator.ValidateAsync(Token, cancelled.Token);
        await cancelled.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);

        var second = ValidateAsync();
        answer.SetResult(new MainApiTokenResult(true, "mia", _time.Now.AddMinutes(15), null));
        Assert.Equal(TokenVerdict.Valid, (await second).Verdict);

        _mainApi.Reject();
        _time.Now += ChatTokenValidator.ValidFor;
        Assert.Equal(TokenVerdict.Rejected, (await ValidateAsync()).Verdict);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(" ")]
    [InlineData("hbsvc_service-token")]
    [InlineData("a.b")]
    [InlineData("a.b.c.d")]
    public async Task 明显不是登录令牌的内容_不去问主后台(string? token)
    {
        Assert.Equal(TokenVerdict.Rejected, (await _validator.ValidateAsync(token, default)).Verdict);
        Assert.Equal(TokenVerdict.Rejected, (await _validator.ValidateAsync(new string('x', 9000) + "..", default)).Verdict);
        Assert.Equal(0, _mainApi.Calls);
    }

    private async Task<(TokenVerdict Verdict, string? UserGuid)> ValidateAsync()
    {
        var result = await _validator.ValidateAsync(Token, default);
        return (result.Verdict, result.UserGuid);
    }
}
