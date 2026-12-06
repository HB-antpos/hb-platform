using System.Text.Json;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 设备管家页面上的「收银端」：平板报的收银端 ID 对到收银端登记表，算出状态与要不要处理；
/// 没报上来时说清原因；登记表查不动时列表照常打开；硬件识别码与授权码不出现在返回里。
/// </summary>
public sealed partial class DeviceAgentServiceTests
{
    private const string RegisterCode = "POS_1042_0713";
    private const string HardwareId = "hardware-uuid-must-not-leak";
    private const string AuthCode = "auth-code-must-not-leak";

    [Fact]
    public async Task 收银端_报上来且登记启用_显示ID与在线_不带硬件码和授权码()
    {
        var service = CreateServiceWithRegisters();
        await SeedRegisterAsync(RegisterCode, StoreCode, status: 1, online: true, lastHeartbeat: Now.AddSeconds(-20));
        var device = await AuthenticatedDeviceAsync(service);
        await ReportCashierAsync(service, device, $" {RegisterCode} ", reportedAt: Now.AddMinutes(-10));

        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        var register = listed.CashierRegister;
        Assert.Equal(RegisterCode, register.DeviceCode);
        Assert.Equal(DeviceAgentCashierRegisterStates.Ok, register.State);
        Assert.False(register.NeedsAttention);
        Assert.True(register.Online);
        Assert.Equal(StoreCode, register.StoreCode);
        Assert.Equal(Now.AddSeconds(-20), register.LastSeenAtUtc);
        Assert.Equal(DateTimeKind.Utc, register.LastSeenAtUtc!.Value.Kind);
        Assert.Equal(Now.AddMinutes(-10), register.ReportedAtUtc);
        Assert.Equal(22, register.InstalledAppVersionCode);

        var json = JsonSerializer.Serialize(listed);
        Assert.DoesNotContain(HardwareId, json, StringComparison.Ordinal);
        Assert.DoesNotContain(AuthCode, json, StringComparison.Ordinal);

        // 管理动作返回的单台结果走另一条路，要和列表一致。
        var single = (await service.SetKioskOverrideAsync(
            device.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = DeviceAgentKioskOverrideModes.Lock },
            "admin")).Data!;
        Assert.Equal(JsonSerializer.Serialize(register), JsonSerializer.Serialize(single.CashierRegister));
    }

    [Fact]
    public async Task 收银端_断电后在线标记还是真_按心跳时间判离线()
    {
        var service = CreateServiceWithRegisters();
        await SeedRegisterAsync(RegisterCode, StoreCode, status: 1, online: true, lastHeartbeat: Now.AddHours(-2));
        var device = await AuthenticatedDeviceAsync(service);
        await ReportCashierAsync(service, device, RegisterCode);

        var register = Assert.Single((await service.ListDevicesAsync()).Data!).CashierRegister;
        Assert.Equal(DeviceAgentCashierRegisterStates.Ok, register.State);
        Assert.False(register.Online);
        Assert.Equal(Now.AddHours(-2), register.LastSeenAtUtc);
    }

    [Theory]
    [InlineData(0, DeviceAgentCashierRegisterStates.Disabled)]
    [InlineData(2, DeviceAgentCashierRegisterStates.Locked)]
    [InlineData(-1, DeviceAgentCashierRegisterStates.Pending)]
    [InlineData(3, DeviceAgentCashierRegisterStates.NotRegistered)]
    [InlineData(null, DeviceAgentCashierRegisterStates.NotRegistered)]
    public async Task 收银端_登记不是启用_说明是哪种并标需处理(int? status, string expected)
    {
        var service = CreateServiceWithRegisters();
        if (status is { } value)
        {
            // 门店也不一致：收不了银更要紧，先说登记状态。
            await SeedRegisterAsync(RegisterCode, "1012", value);
        }

        var device = await AuthenticatedDeviceAsync(service);
        await ReportCashierAsync(service, device, RegisterCode);

        var register = Assert.Single((await service.ListDevicesAsync()).Data!).CashierRegister;
        Assert.Equal(RegisterCode, register.DeviceCode);
        Assert.Equal(expected, register.State);
        Assert.True(register.NeedsAttention);
    }

    [Fact]
    public async Task 收银端_登记在别的店_门店以登记表为准并标需处理()
    {
        var service = CreateServiceWithRegisters();
        await SeedRegisterAsync(RegisterCode, "1012", status: 1);
        var device = await AuthenticatedDeviceAsync(service);
        // 平板上次报的时候还是 1042，后来在后台改到了 1012。
        await ReportCashierAsync(service, device, RegisterCode, storeCode: StoreCode);

        var register = Assert.Single((await service.ListDevicesAsync()).Data!).CashierRegister;
        Assert.Equal(DeviceAgentCashierRegisterStates.StoreMismatch, register.State);
        Assert.Equal("1012", register.StoreCode);
        Assert.True(register.NeedsAttention);
    }

    [Fact]
    public async Task 收银端_登记表查不动_列表照常返回_状态未知并记日志()
    {
        var logger = new CapturingLogger();
        var service = CreateServiceWithRegisters(new FailingRegisters(), logger);
        var device = await AuthenticatedDeviceAsync(service);
        await ReportCashierAsync(service, device, RegisterCode);

        var listed = await service.ListDevicesAsync();
        Assert.True(listed.Success);
        var register = Assert.Single(listed.Data!).CashierRegister;
        Assert.Equal(RegisterCode, register.DeviceCode);
        Assert.Equal(DeviceAgentCashierRegisterStates.Unknown, register.State);
        Assert.False(register.NeedsAttention);
        Assert.False(register.Online);
        Assert.Contains(logger.Messages, message => message.Contains("查收银端登记表失败", StringComparison.Ordinal));

        // 登记表不通时，平板自己报的门店对不上仍然看得出来。
        await ReportCashierAsync(service, device, RegisterCode, storeCode: "1012");
        register = Assert.Single((await service.ListDevicesAsync()).Data!).CashierRegister;
        Assert.Equal(DeviceAgentCashierRegisterStates.StoreMismatch, register.State);
        Assert.Equal("1012", register.StoreCode);
    }

    [Fact]
    public async Task 收银端_同一个ID在两条管家记录里_以最近报的为准_旧的吊销后不再抢()
    {
        var service = CreateServiceWithRegisters();
        await SeedRegisterAsync(RegisterCode, StoreCode, status: 1);
        var older = await AuthenticatedDeviceAsync(service);
        var newer = await AuthenticatedDeviceAsync(service);
        await ReportCashierAsync(service, older, RegisterCode, reportedAt: Now.AddDays(-2));
        // 大小写不同也是同一个收银端（SQL Server 的列不分大小写）。
        await ReportCashierAsync(service, newer, RegisterCode.ToLowerInvariant(), reportedAt: Now.AddHours(-1));

        var listed = (await service.ListDevicesAsync()).Data!.ToDictionary(item => item.DeviceId);
        Assert.Equal(DeviceAgentCashierRegisterStates.Superseded, listed[older.DeviceId].CashierRegister.State);
        Assert.False(listed[older.DeviceId].CashierRegister.NeedsAttention);
        Assert.NotEqual(DeviceAgentCashierRegisterStates.Superseded, listed[newer.DeviceId].CashierRegister.State);

        // 单台结果也要知道别的记录在用它。
        var single = (await service.SetKioskOverrideAsync(
            older.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = DeviceAgentKioskOverrideModes.Lock },
            "admin")).Data!;
        Assert.Equal(DeviceAgentCashierRegisterStates.Superseded, single.CashierRegister.State);

        // 较新的那条吊销后，它留下的 ID 只能当历史看，不再挡着旧的那条。
        var revoked = (await service.RevokeDeviceAsync(newer.DeviceId, "admin")).Data!;
        Assert.Equal(DeviceAgentCashierRegisterStates.Revoked, revoked.CashierRegister.State);
        Assert.NotNull(revoked.CashierRegister.DeviceCode);
        Assert.False(revoked.CashierRegister.NeedsAttention);
        listed = (await service.ListDevicesAsync()).Data!.ToDictionary(item => item.DeviceId);
        Assert.Equal(DeviceAgentCashierRegisterStates.Ok, listed[older.DeviceId].CashierRegister.State);
    }

    [Theory]
    [InlineData(null, DeviceAgentCashierRegisterStates.NoHeartbeat, null)]
    [InlineData("""{"agentVersionCode":5,"cashier":null,"apps":[]}""", DeviceAgentCashierRegisterStates.AppMissing, null)]
    [InlineData(
        """{"cashier":null,"apps":[{"package":"com.hbweb.posipad","installedVersionCode":null}]}""",
        DeviceAgentCashierRegisterStates.AppMissing,
        null)]
    [InlineData(
        """{"cashier":null,"apps":[{"package":"com.hbweb.posipad","installedVersionCode":21}]}""",
        DeviceAgentCashierRegisterStates.AppTooOld,
        21L)]
    [InlineData(
        """{"cashier":null,"apps":[{"package":"com.hbweb.posipad","installedVersionCode":22}]}""",
        DeviceAgentCashierRegisterStates.NotReported,
        22L)]
    // 读不懂的 cashier 一律当没报，不能让列表崩掉。
    [InlineData(
        """{"cashier":{"deviceCode":"  ","reportedAtMs":"x"},"apps":[{"package":"com.hbweb.posipad","installedVersionCode":23}]}""",
        DeviceAgentCashierRegisterStates.NotReported,
        23L)]
    [InlineData("""{"cashier":"POS_1042_0713","apps":"oops"}""", DeviceAgentCashierRegisterStates.AppMissing, null)]
    public void 收银端_没报上来_说明原因且不算需处理(string? heartbeat, string expected, long? installedVersion)
    {
        var device = new DeviceAgentDevice { StoreCode = StoreCode, LastHeartbeatJson = heartbeat };
        var register = DeviceAgentService.BuildCashierRegister(
            device,
            new DeviceAgentService.CashierRegisterLookup(
                new Dictionary<string, DeviceAgentCashierRegisterRow>(),
                new Dictionary<string, Guid>()),
            Now);

        Assert.Null(register.DeviceCode);
        Assert.Equal(expected, register.State);
        Assert.False(register.NeedsAttention);
        Assert.Equal(installedVersion, register.InstalledAppVersionCode);
        Assert.Equal(22, register.MinimumAppVersionCode);
        Assert.Null(register.LastSeenAtUtc);
    }

    private DateTime Now => _time.GetUtcNow().UtcDateTime;

    /// <summary>登记表放在同一个 SQLite 文件里，走真正的读取实现。</summary>
    private DeviceAgentService CreateServiceWithRegisters(
        IDeviceAgentCashierRegisterSource? source = null,
        ILogger<DeviceAgentService>? logger = null)
    {
        _db.CodeFirst.InitTables(typeof(POSM_设备注册信息表));
        // 用例拿「改锁机设置」当返回单台结果的代表，它要写修改记录表。
        CreateKioskOverrideChangeTable();
        return new DeviceAgentService(
            _db,
            _rustdesk,
            _agent,
            logger ?? NullLogger<DeviceAgentService>.Instance,
            _time,
            cashierRegisters: source ?? new PosmDeviceAgentCashierRegisterSource(_db));
    }

    private async Task SeedRegisterAsync(
        string deviceCode,
        string storeCode,
        int status,
        bool online = false,
        DateTime? lastHeartbeat = null) =>
        await _db.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = HardwareId,
            系统设备编号 = deviceCode,
            分店代码 = storeCode,
            设备类型 = "POS",
            设备系统 = "AndroidTablet",
            设备状态 = status,
            设备授权码 = AuthCode,
            是否在线 = online,
            最后心跳时间 = lastHeartbeat,
        }).ExecuteCommandAsync();

    private async Task ReportCashierAsync(
        DeviceAgentService service,
        DeviceAgentDevice device,
        string deviceCode,
        string storeCode = StoreCode,
        DateTime? reportedAt = null)
    {
        var heartbeat = JsonSerializer.Serialize(new
        {
            agentVersionCode = 5,
            apps = new[] { new { package = "com.hbweb.posipad", installedVersionCode = 22 } },
            cashier = new
            {
                storeCode,
                deviceCode,
                reportedAtMs = new DateTimeOffset(reportedAt ?? Now).ToUnixTimeMilliseconds(),
            },
        });
        Assert.True((await service.RecordHeartbeatAsync(device, Json(heartbeat))).Success);
    }

    private sealed class FailingRegisters : IDeviceAgentCashierRegisterSource
    {
        public Task<List<DeviceAgentCashierRegisterRow>> LoadAsync(IReadOnlyCollection<string> deviceCodes) =>
            throw new InvalidOperationException("POSM 库不通");
    }
}
