using System.Net;
using System.Net.Http.Json;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Health;

namespace Hbpos.Client.Tests;

/// <summary>
/// 联网三态探测：服务器通就是在线；服务器不通时再看设备有没有网络，分成「服务器断开」和「没有网络」。
/// 探测会写进程级的连接日志状态，与其它改日志全局状态的测试串行运行。
/// </summary>
[Collection(ConsoleLogGlobalStateTestCollection.Name)]
public sealed class ConnectivityLinkStateTests : IDisposable
{
    public ConnectivityLinkStateTests() => ConnectivityLogState.ResetForTests();

    public void Dispose() => ConnectivityLogState.ResetForTests();

    [Fact]
    public async Task Reachable_server_is_online_without_probing_the_device_network()
    {
        var deviceNetwork = new FakeDeviceNetwork(hasNetwork: false);
        var client = new ConnectivityApiClient(CreateHttpClient(serverReachable: true), deviceNetwork);

        Assert.Equal(PosLinkState.Online, await client.CheckLinkStateAsync());
        // 在线时不多发任何探测。
        Assert.Equal(0, deviceNetwork.CallCount);
    }

    [Theory]
    [InlineData(true, PosLinkState.ServerUnreachable)]
    [InlineData(false, PosLinkState.NoNetwork)]
    public async Task Unreachable_server_is_split_by_whether_the_device_has_network(
        bool deviceHasNetwork,
        PosLinkState expected)
    {
        var deviceNetwork = new FakeDeviceNetwork(deviceHasNetwork);
        var client = new ConnectivityApiClient(CreateHttpClient(serverReachable: false), deviceNetwork);

        Assert.Equal(expected, await client.CheckLinkStateAsync());
        Assert.Equal(1, deviceNetwork.CallCount);
    }

    [Fact]
    public async Task Without_a_device_network_check_an_unreachable_server_is_never_reported_as_no_network()
    {
        var client = new ConnectivityApiClient(CreateHttpClient(serverReachable: false));

        Assert.Equal(PosLinkState.ServerUnreachable, await client.CheckLinkStateAsync());
    }

    [Theory]
    [InlineData(true, PosLinkState.Online)]
    [InlineData(false, PosLinkState.ServerUnreachable)]
    public async Task Clients_that_only_know_online_or_offline_default_to_server_unreachable(
        bool online,
        PosLinkState expected)
    {
        // 只实现了 CheckOnlineAsync 的旧实现 / 测试替身走接口默认实现。
        IConnectivityApiClient client = new OnlineOnlyClient(online);

        Assert.Equal(expected, await client.CheckLinkStateAsync());
    }

    private static HttpClient CreateHttpClient(bool serverReachable) =>
        new(new StubHandler(serverReachable))
        {
            BaseAddress = new Uri("https://pos.example.test/")
        };

    private sealed class StubHandler(bool serverReachable) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            if (!serverReachable)
            {
                return Task.FromException<HttpResponseMessage>(new HttpRequestException("network down"));
            }

            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(ApiResult<HealthCheckResponse>.Ok(
                    new HealthCheckResponse(true, DateTimeOffset.UtcNow, "ok")))
            });
        }
    }

    private sealed class FakeDeviceNetwork(bool hasNetwork) : IDeviceNetworkStatus
    {
        public int CallCount { get; private set; }

        public Task<bool> HasNetworkAsync(CancellationToken cancellationToken = default)
        {
            CallCount++;
            return Task.FromResult(hasNetwork);
        }
    }

    private sealed class OnlineOnlyClient(bool online) : IConnectivityApiClient
    {
        public Task<bool> CheckOnlineAsync(CancellationToken cancellationToken = default) => Task.FromResult(online);
    }
}
