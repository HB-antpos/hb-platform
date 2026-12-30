using BlazorApp.Api.Models;
using BlazorApp.Api.Services.DeviceAgent;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 设备级锁机：单台平板的「跟随策略 / 强制锁机 / 强制不锁」与策略总开关、门店范围怎么叠，
/// 旧数据（列为空）等于跟随策略，以及每次修改都留记录。
/// </summary>
public sealed partial class DeviceAgentServiceTests
{
    // ------------------------------------------------------------ 设备级锁机

    /// <summary>
    /// 修改记录表的编号是自增列，同指令表一样手写建表（SQLite 只允许 INTEGER 主键自增）；
    /// 只有改设置、看记录两个接口用它，列表和下发策略不碰它，所以只在用到的测试里建。
    /// </summary>
    private void CreateKioskOverrideChangeTable() =>
        _db.Ado.ExecuteCommand("""
            CREATE TABLE IF NOT EXISTS DeviceAgentKioskOverrideChange (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL,
                StoreCode TEXT NOT NULL, FromMode TEXT NOT NULL, ToMode TEXT NOT NULL, Note TEXT NULL,
                ChangedBy TEXT NOT NULL, ChangedAtUtc DATETIME NOT NULL, CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL,
                UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL, IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);

    [Theory]
    // 总开关关着：任何设置都不锁，来源 policyOff——强制锁机也越不过「一键全解」。
    [InlineData(false, false, null, false, "policyOff")]
    [InlineData(false, true, null, false, "policyOff")]
    [InlineData(false, true, "lock", false, "policyOff")]
    [InlineData(false, false, "lock", false, "policyOff")]
    [InlineData(false, true, "unlock", false, "policyOff")]
    // 总开关开着、门店在范围内。
    [InlineData(true, true, null, true, "store")]
    [InlineData(true, true, "follow", true, "store")]
    [InlineData(true, true, "lock", true, "device")]
    [InlineData(true, true, "unlock", false, "device")]
    // 总开关开着、门店不在范围内。
    [InlineData(true, false, null, false, "store")]
    [InlineData(true, false, "follow", false, "store")]
    [InlineData(true, false, "lock", true, "device")]
    [InlineData(true, false, "unlock", false, "device")]
    // 库里的写法宽松读：大小写、空白不论；空字符串、不认识的值（手改过的库）都按跟随策略。
    [InlineData(true, false, " LOCK ", true, "device")]
    [InlineData(true, true, "Unlock", false, "device")]
    [InlineData(true, true, "", true, "store")]
    [InlineData(true, false, "always", false, "store")]
    public void 设备级锁机_三种设置与总开关和门店范围的组合(
        bool enabled,
        bool storeInScope,
        string? kioskOverride,
        bool expectedLocked,
        string expectedSource)
    {
        var kiosk = new DeviceAgentKioskPolicy { Enabled = enabled, StoreCodes = [StoreCode] };
        var storeCode = storeInScope ? StoreCode : "1012";

        var decision = DeviceAgentService.ResolveKiosk(kiosk, storeCode, kioskOverride);

        Assert.Equal(expectedLocked, decision.Locked);
        Assert.Equal(expectedSource, decision.Source);
        // 下发给管家的 enabled 与这份判断一致。
        var now = new DateTime(2026, 12, 6, 0, 0, 0, DateTimeKind.Utc);
        Assert.Equal(expectedLocked, DeviceAgentService.ToWireKiosk(kiosk, storeCode, now.AddDays(-1), now, kioskOverride).Enabled);
    }

    [Fact]
    public void 设备级锁机_没有kiosk一节按总开关关着_全部门店与名单留空()
    {
        Assert.Equal(new DeviceAgentKioskDecision(false, "policyOff"), DeviceAgentService.ResolveKiosk(null, StoreCode, "lock"));

        // 名单留空（12-06 起允许保存）：没有门店按门店锁，只有强制锁机的平板锁。
        var noStores = new DeviceAgentKioskPolicy { Enabled = true, StoreCodes = [] };
        Assert.False(DeviceAgentService.ResolveKiosk(noStores, StoreCode, null).Locked);
        Assert.True(DeviceAgentService.ResolveKiosk(noStores, StoreCode, "lock").Locked);

        // 全部门店：强制不锁照样能单独放开一台。
        var allStores = new DeviceAgentKioskPolicy { Enabled = true, AllStores = true };
        Assert.True(DeviceAgentService.ResolveKiosk(allStores, "1012", null).Locked);
        Assert.Equal(new DeviceAgentKioskDecision(false, "device"), DeviceAgentService.ResolveKiosk(allStores, "1012", "unlock"));
    }

    [Fact]
    public void 设备级锁机_强制锁机的平板收到的锁机内容与范围内的平板完全一样()
    {
        var enrolledAt = new DateTime(2026, 12, 6, 0, 0, 0, DateTimeKind.Utc);
        var now = enrolledAt.AddMinutes(30);
        var kiosk = new DeviceAgentKioskPolicy
        {
            Enabled = true,
            StoreCodes = [StoreCode],
            SettingsAccess = "none",
            SystemUi = ["systemInfo", "home"],
            EnrollGraceMinutes = 120,
            BlockDebugging = true,
            Browser = new DeviceAgentKioskBrowserPolicy { Enabled = true, StartUrl = "https://hotbargain.vip" },
            ExtraPackages = ["com.android.systemui"],
            MaintenancePackages = ["com.android.vending"],
        };

        var inScope = DeviceAgentService.ToWireKiosk(kiosk, StoreCode, enrolledAt, now);
        var forced = DeviceAgentService.ToWireKiosk(kiosk, "1012", enrolledAt, now, DeviceAgentKioskOverrideModes.Lock);

        Assert.True(forced.Enabled);
        // 登记宽限期同样按登记时间算；其余字段一字不差。
        Assert.Equal(new DateTimeOffset(enrolledAt.AddMinutes(120)).ToUnixTimeMilliseconds(), forced.NotBeforeMs);
        Assert.Equal(WireJson(inScope), WireJson(forced));
        Assert.Equal("""{"enabled":false}""", WireJson(DeviceAgentService.ToWireKiosk(kiosk, StoreCode, enrolledAt, now, "unlock")));
    }

    [Fact]
    public async Task 设备级锁机_旧数据为空等于跟随策略_下发与列表都按门店算()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        var inScope = await AuthenticatedDeviceAsync(service);
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");
        Assert.True((await SaveFirstAsync(service, KioskDocument())).Success);

        // 加列前登记的平板：四列都是 null。
        Assert.Null(inScope.KioskOverride);
        Assert.Null(outOfScope.KioskOverride);
        Assert.True((await service.GetDevicePolicyAsync(inScope)).Data!.Kiosk.Enabled);
        Assert.Equal("""{"enabled":false}""", WireJson((await service.GetDevicePolicyAsync(outOfScope)).Data!.Kiosk));

        var list = (await service.ListDevicesAsync()).Data!;
        var inDto = list.Single(item => item.DeviceId == inScope.DeviceId);
        Assert.Equal("follow", inDto.KioskOverride);
        Assert.True(inDto.KioskEffectiveLocked);
        Assert.Equal("store", inDto.KioskEffectiveSource);
        Assert.Null(inDto.KioskOverrideNote);
        Assert.Null(inDto.KioskOverrideChangedAtUtc);
        Assert.Null(inDto.KioskOverrideChangedBy);
        var outDto = list.Single(item => item.DeviceId == outOfScope.DeviceId);
        Assert.Equal("follow", outDto.KioskOverride);
        Assert.False(outDto.KioskEffectiveLocked);
        Assert.Equal("store", outDto.KioskEffectiveSource);
    }

    [Fact]
    public async Task 设备级锁机_强制锁机与强制不锁改变下发_每次修改记谁何时从什么改成什么()
    {
        CreateKioskOverrideChangeTable();
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        var inScope = await AuthenticatedDeviceAsync(service);
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");
        Assert.True((await SaveFirstAsync(service, KioskDocument())).Success);
        var policyVersion = (await service.GetPolicyAsync()).Data!.PolicyVersion;

        // 1012 的平板强制锁机：门店不在范围也锁。
        var locked = await service.SetKioskOverrideAsync(
            outOfScope.DeviceId.ToUpperInvariant(),
            new DeviceAgentSetKioskOverrideRequest { Mode = " LOCK ", Note = "  测试机  " },
            "hermes");
        Assert.True(locked.Success, locked.Message);
        Assert.Equal("lock", locked.Data!.KioskOverride);
        Assert.Equal("测试机", locked.Data.KioskOverrideNote);
        Assert.Equal("hermes", locked.Data.KioskOverrideChangedBy);
        Assert.Equal(_time.GetUtcNow().UtcDateTime, locked.Data.KioskOverrideChangedAtUtc);
        Assert.Equal(DateTimeKind.Utc, locked.Data.KioskOverrideChangedAtUtc!.Value.Kind);
        Assert.True(locked.Data.KioskEffectiveLocked);
        Assert.Equal("device", locked.Data.KioskEffectiveSource);
        Assert.True((await service.GetDevicePolicyAsync(await ReloadDeviceAsync(outOfScope))).Data!.Kiosk.Enabled);

        // 1042 的平板强制不锁：门店在范围也不锁。
        _time.Advance(TimeSpan.FromMinutes(5));
        var unlocked = await service.SetKioskOverrideAsync(
            inScope.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "unlock", Note = "屏幕坏了待修" },
            "admin");
        Assert.True(unlocked.Success, unlocked.Message);
        Assert.False(unlocked.Data!.KioskEffectiveLocked);
        Assert.Equal("device", unlocked.Data.KioskEffectiveSource);
        Assert.Equal("""{"enabled":false}""", WireJson((await service.GetDevicePolicyAsync(await ReloadDeviceAsync(inScope))).Data!.Kiosk));

        // 改本机设置不升策略版本：别的平板不会因此重套一遍策略。
        Assert.Equal(policyVersion, (await service.GetPolicyAsync()).Data!.PolicyVersion);

        // 改回跟随策略：库里存回 null（与加列前的存量行一个意思），下发回到按门店算。
        _time.Advance(TimeSpan.FromMinutes(5));
        var follow = await service.SetKioskOverrideAsync(
            inScope.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "follow", Note = " " },
            "admin");
        Assert.True(follow.Success, follow.Message);
        Assert.Equal("follow", follow.Data!.KioskOverride);
        Assert.Null(follow.Data.KioskOverrideNote);
        Assert.True(follow.Data.KioskEffectiveLocked);
        Assert.Equal("store", follow.Data.KioskEffectiveSource);
        var inRow = await ReloadDeviceAsync(inScope);
        Assert.Null(inRow.KioskOverride);
        Assert.Equal("admin", inRow.UpdatedBy);
        Assert.True((await service.GetDevicePolicyAsync(inRow)).Data!.Kiosk.Enabled);

        // 重复保存同样的设置和备注：不写记录。
        var same = await service.SetKioskOverrideAsync(
            inScope.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "follow" },
            "admin");
        Assert.True(same.Success, same.Message);
        // 只改备注也算一次修改。
        var noteOnly = await service.SetKioskOverrideAsync(
            outOfScope.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "lock", Note = "测试机（Kotara 借用）" },
            "hermes");
        Assert.True(noteOnly.Success, noteOnly.Message);

        var inHistory = (await service.GetKioskOverrideHistoryAsync(inScope.DeviceId)).Data!;
        Assert.Equal(2, inHistory.Count);
        // 新的在前。
        Assert.Equal(("unlock", "follow", "admin"), (inHistory[0].FromMode, inHistory[0].ToMode, inHistory[0].ChangedBy));
        Assert.Null(inHistory[0].Note);
        Assert.Equal(("follow", "unlock", "屏幕坏了待修"), (inHistory[1].FromMode, inHistory[1].ToMode, inHistory[1].Note));
        Assert.Equal(StoreCode, inHistory[1].StoreCode);
        Assert.True(inHistory[0].ChangedAtUtc > inHistory[1].ChangedAtUtc);
        Assert.Equal(DateTimeKind.Utc, inHistory[0].ChangedAtUtc.Kind);

        var outHistory = (await service.GetKioskOverrideHistoryAsync(outOfScope.DeviceId)).Data!;
        Assert.Equal(2, outHistory.Count);
        Assert.Equal(("lock", "lock", "测试机（Kotara 借用）"), (outHistory[0].FromMode, outHistory[0].ToMode, outHistory[0].Note));
        Assert.Equal(("follow", "lock", "1012", "hermes"), (outHistory[1].FromMode, outHistory[1].ToMode, outHistory[1].StoreCode, outHistory[1].ChangedBy));

        // 总开关关掉：本机强制锁机不再起作用（列表上看得出来源是总开关）。
        var current = (await service.GetPolicyAsync()).Data!;
        var off = KioskDocument(kiosk => kiosk.Enabled = false);
        Assert.True((await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = current.PolicyVersion, Document = off },
            "admin")).Success);
        var forcedButOff = (await service.ListDevicesAsync()).Data!.Single(item => item.DeviceId == outOfScope.DeviceId);
        Assert.Equal("lock", forcedButOff.KioskOverride);
        Assert.False(forcedButOff.KioskEffectiveLocked);
        Assert.Equal("policyOff", forcedButOff.KioskEffectiveSource);
        Assert.Equal("""{"enabled":false}""", WireJson((await service.GetDevicePolicyAsync(await ReloadDeviceAsync(outOfScope))).Data!.Kiosk));
    }

    [Fact]
    public async Task 设备级锁机_取值备注设备不对被拒_吊销后不能改但能看记录()
    {
        CreateKioskOverrideChangeTable();
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        foreach (var mode in new string?[] { null, "", "on", "force", "locked" })
        {
            var bad = await service.SetKioskOverrideAsync(device.DeviceId, new DeviceAgentSetKioskOverrideRequest { Mode = mode }, "admin");
            Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, bad.ErrorCode);
        }

        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.SetKioskOverrideAsync(device.DeviceId, null, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.SetKioskOverrideAsync(
                device.DeviceId,
                new DeviceAgentSetKioskOverrideRequest { Mode = "lock", Note = new string('字', 201) },
                "admin")).ErrorCode);
        Assert.True((await service.SetKioskOverrideAsync(
            device.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "lock", Note = new string('字', 200) },
            "admin")).Success);

        foreach (var id in new[] { "not-a-device", new string('0', 32) })
        {
            Assert.Equal(
                DeviceAgentErrorCodes.DeviceNotFound,
                (await service.SetKioskOverrideAsync(id, new DeviceAgentSetKioskOverrideRequest { Mode = "lock" }, "admin")).ErrorCode);
            Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await service.GetKioskOverrideHistoryAsync(id)).ErrorCode);
        }

        Assert.True((await service.RevokeDeviceAsync(device.DeviceId, "admin")).Success);
        var revoked = await service.SetKioskOverrideAsync(
            device.DeviceId,
            new DeviceAgentSetKioskOverrideRequest { Mode = "unlock" },
            "admin");
        Assert.Equal(DeviceAgentErrorCodes.DeviceRevoked, revoked.ErrorCode);
        // 被拒的那几次都没写记录；吊销后照样能看。
        var history = await service.GetKioskOverrideHistoryAsync(device.DeviceId);
        Assert.True(history.Success, history.Message);
        Assert.Single(history.Data!);
        Assert.Equal("lock", (await ReloadDeviceAsync(device)).KioskOverride);
    }

    private Task<DeviceAgentDevice> ReloadDeviceAsync(DeviceAgentDevice device) =>
        _db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == device.Id);
}
