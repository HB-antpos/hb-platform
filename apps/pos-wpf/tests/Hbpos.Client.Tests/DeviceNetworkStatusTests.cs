using System.Reflection;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.Services.NetworkDiagnostics;

namespace Hbpos.Client.Tests;

/// <summary>设备本身有没有网络：没有启用的网卡直接算没有；否则对几个公共地址各连一次，任意一个连上就算有。</summary>
public sealed class DeviceNetworkStatusTests
{
    [Fact]
    public async Task No_enabled_adapter_means_no_network_without_probing()
    {
        var (probe, script) = CreateProbe((_, _) => new ConnectProbeResult(5, false));

        var hasNetwork = await new DeviceNetworkStatus(probe, () => false).HasNetworkAsync();

        Assert.False(hasNetwork);
        Assert.Empty(script.Calls);
    }

    [Fact]
    public async Task Every_public_address_failing_means_no_network()
    {
        var (probe, script) = CreateProbe((_, _) => new ConnectProbeResult(3000, true));

        var hasNetwork = await new DeviceNetworkStatus(probe, () => true).HasNetworkAsync();

        Assert.False(hasNetwork);
        Assert.Equal(
            DeviceNetworkStatus.Targets.OrderBy(target => target.Address).ThenBy(target => target.Port),
            script.Calls.OrderBy(call => call.Address).ThenBy(call => call.Port));
    }

    [Fact]
    public async Task One_reachable_public_address_is_enough()
    {
        // 只有一个地址的一个端口通（其余被门店路由器或运营商挡掉）也算有网络，直连的刷卡机不该被禁用。
        var (probe, _) = CreateProbe((address, port) =>
            new ConnectProbeResult(20, Failed: !(address == "8.8.8.8" && port == 53)));

        Assert.True(await new DeviceNetworkStatus(probe, () => true).HasNetworkAsync());
    }

    [Fact]
    public async Task Probe_errors_count_as_unreachable_instead_of_throwing()
    {
        var (probe, _) = CreateProbe((_, _) => throw new InvalidOperationException("socket failure"));

        Assert.False(await new DeviceNetworkStatus(probe, () => true).HasNetworkAsync());
    }

    [Fact]
    public async Task Unreadable_adapter_state_falls_through_to_the_real_connection_check()
    {
        var (probe, script) = CreateProbe((_, _) => new ConnectProbeResult(20, false));

        var hasNetwork = await new DeviceNetworkStatus(
            probe,
            () => throw new InvalidOperationException("adapter query failed")).HasNetworkAsync();

        Assert.True(hasNetwork);
        Assert.NotEmpty(script.Calls);
    }

    [Fact]
    public async Task Cancellation_is_reported_instead_of_being_mistaken_for_no_network()
    {
        var (probe, _) = CreateProbe((_, _) => new ConnectProbeResult(0, true));
        using var cancellation = new CancellationTokenSource();
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => new DeviceNetworkStatus(probe, () => true).HasNetworkAsync(cancellation.Token));
    }

    private static (INetworkProbe Probe, ScriptedProbe Script) CreateProbe(Func<string, int, ConnectProbeResult> connect)
    {
        var probe = DispatchProxy.Create<INetworkProbe, ScriptedProbe>();
        var script = (ScriptedProbe)(object)probe;
        script.Connect = connect;
        return (probe, script);
    }

    // 只脚本化 ConnectAsync：判断设备网络不应该用到探测接口的其它动作。
    public class ScriptedProbe : DispatchProxy
    {
        private readonly List<(string Address, int Port)> _calls = [];

        public Func<string, int, ConnectProbeResult> Connect { get; set; } = (_, _) => new ConnectProbeResult(0, true);

        public IReadOnlyList<(string Address, int Port)> Calls
        {
            get
            {
                lock (_calls)
                {
                    return _calls.ToArray();
                }
            }
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name != nameof(INetworkProbe.ConnectAsync))
            {
                throw new NotSupportedException($"Device network check must not use {targetMethod?.Name}.");
            }

            var address = (string)args![0]!;
            var port = (int)args[1]!;
            lock (_calls)
            {
                _calls.Add((address, port));
            }

            try
            {
                return Task.FromResult(Connect(address, port));
            }
            catch (Exception ex)
            {
                return Task.FromException<ConnectProbeResult>(ex);
            }
        }
    }
}
