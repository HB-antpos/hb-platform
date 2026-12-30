using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// iPad OTA 三层决策（设备 → 分店 → 全局基线）与覆盖管理的行为测试。
/// 主库与 POSM 设备库各用一份临时 SQLite，和生产「两库」结构一致。
/// </summary>
public sealed class PosIpadOtaAssignmentTests : IDisposable
{
    private const string Runtime = "3.0.0";
    private const string OldUpdateId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    private readonly string _mainPath =
        Path.Combine(Path.GetTempPath(), $"ota-assign-main-{Guid.NewGuid():N}.db");
    private readonly string _posmPath =
        Path.Combine(Path.GetTempPath(), $"ota-assign-posm-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;
    private readonly ISqlSugarClient _posm;

    public PosIpadOtaAssignmentTests()
    {
        _db = NewClient(_mainPath);
        _db.CodeFirst.InitTables(
            typeof(PosIpadOtaRelease),
            typeof(PosIpadOtaRollout),
            typeof(PosIpadOtaRolloutTarget),
            typeof(PosIpadOtaAssignment),
            typeof(Store)
        );
        _posm = NewClient(_posmPath);
        _posm.CodeFirst.InitTables(typeof(POSM_设备注册信息表));
    }

    [Fact]
    public async Task 分店覆盖优先于全局基线_其他分店仍走基线()
    {
        var bri = await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var baseline = await SeedReleaseAsync("11111111");
        var pinned = await SeedReleaseAsync("22222222");
        var service = CreateService();
        await EnableBaselineAsync(service, baseline);

        var created = await service.CreateAssignmentAsync(
            StoreAssignment(bri, pinned),
            "admin"
        );
        Assert.True(created.Success, created.Message);

        var briDecision = await service.GetDecisionAsync(Decision("BRI"));
        var sydDecision = await service.GetDecisionAsync(Decision("SYD"));

        Assert.Equal(pinned.IosUpdateId, briDecision.IosUpdateId);
        Assert.Equal(
            created.Data!.PolicyVersion.ToString(),
            briDecision.PolicyVersion
        );
        Assert.Equal(baseline.IosUpdateId, sydDecision.IosUpdateId);
    }

    [Fact]
    public async Task 设备覆盖优先于分店覆盖_同店其他设备走分店覆盖()
    {
        var bri = await SeedStoreAsync("BRI");
        var storeRelease = await SeedReleaseAsync("22222222");
        var deviceRelease = await SeedReleaseAsync("33333333");
        var pinnedDevice = await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        await SeedDeviceAsync("hw-2", "IPAD-2", "BRI");
        var service = CreateService();
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, storeRelease), "admin")).Success);
        Assert.True((await service.CreateAssignmentAsync(DeviceAssignment(pinnedDevice, deviceRelease), "admin")).Success);

        var pinned = await service.GetDecisionAsync(Decision("BRI", "IPAD-1", "hw-1"));
        var other = await service.GetDecisionAsync(Decision("BRI", "IPAD-2", "hw-2"));
        var noIdentity = await service.GetDecisionAsync(Decision("BRI"));

        Assert.Equal(deviceRelease.IosUpdateId, pinned.IosUpdateId);
        Assert.Equal(storeRelease.IosUpdateId, other.IosUpdateId);
        // 没带设备身份（旧客户端 / 旧 POS API）时只看分店层，不出错。
        Assert.Equal(storeRelease.IosUpdateId, noIdentity.IosUpdateId);
    }

    [Fact]
    public async Task 命中层已是目标版本时返回none_不回落到基线()
    {
        await SeedStoreAsync("BRI");
        var baseline = await SeedReleaseAsync("11111111");
        var pinnedRelease = await SeedReleaseAsync("33333333");
        var device = await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        var service = CreateService();
        await EnableBaselineAsync(service, baseline);
        Assert.True((await service.CreateAssignmentAsync(DeviceAssignment(device, pinnedRelease), "admin")).Success);

        var decision = await service.GetDecisionAsync(
            Decision("BRI", "IPAD-1", "hw-1", currentUpdateId: pinnedRelease.IosUpdateId)
        );

        // 设备已经在钉住的版本上：不能因为基线是另一个版本就把它拉走。
        Assert.Equal(AppUpdateStates.None, decision.State);
    }

    [Fact]
    public async Task 设备身份不符时不启用设备层_回落分店层()
    {
        var bri = await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var storeRelease = await SeedReleaseAsync("22222222");
        var deviceRelease = await SeedReleaseAsync("33333333");
        var device = await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        await SeedDeviceAsync("hw-win", "WIN-1", "BRI", system: "Windows");
        await SeedDeviceAsync("hw-tab", "TAB-1", "BRI", system: "AndroidTablet");
        var service = CreateService();
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, storeRelease), "admin")).Success);
        Assert.True((await service.CreateAssignmentAsync(DeviceAssignment(device, deviceRelease), "admin")).Success);

        var wrongCode = await service.GetDecisionAsync(Decision("BRI", "IPAD-9", "hw-1"));
        var wrongStore = await service.GetDecisionAsync(Decision("SYD", "IPAD-1", "hw-1"));
        var windowsDevice = await service.GetDecisionAsync(Decision("BRI", "WIN-1", "hw-win"));
        var androidTabletDevice = await service.GetDecisionAsync(Decision("BRI", "TAB-1", "hw-tab"));

        Assert.Equal(storeRelease.IosUpdateId, wrongCode.IosUpdateId);
        // 设备注册在 BRI，却用 SYD 的身份来问：设备层和 BRI 的分店层都不能命中。
        Assert.Equal(AppUpdateStates.None, wrongStore.State);
        Assert.Equal(storeRelease.IosUpdateId, windowsDevice.IosUpdateId);
        Assert.Equal(storeRelease.IosUpdateId, androidTabletDevice.IosUpdateId);
    }

    [Fact]
    public async Task 同硬件重新激活产生新注册ID_设备覆盖继续有效_换店后失效()
    {
        var bri = await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var storeRelease = await SeedReleaseAsync("22222222");
        var deviceRelease = await SeedReleaseAsync("33333333");
        var firstId = await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        var service = CreateService();
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, storeRelease), "admin")).Success);
        Assert.True((await service.CreateAssignmentAsync(DeviceAssignment(firstId, deviceRelease), "admin")).Success);

        // 重新激活：同硬件、同分店，新增一条注册记录。
        await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        var afterReactivate = await service.GetDecisionAsync(Decision("BRI", "IPAD-1", "hw-1"));
        Assert.Equal(deviceRelease.IosUpdateId, afterReactivate.IosUpdateId);

        // 换店：最新注册记录在 SYD，旧的 BRI 设备覆盖不再命中。
        await SeedDeviceAsync("hw-1", "IPAD-1", "SYD");
        var afterMove = await service.GetDecisionAsync(Decision("SYD", "IPAD-1", "hw-1"));
        Assert.Equal(AppUpdateStates.None, afterMove.State);
    }

    [Fact]
    public async Task 过期或停用的覆盖被忽略_回落到基线()
    {
        var bri = await SeedStoreAsync("BRI");
        var baseline = await SeedReleaseAsync("11111111");
        var pinned = await SeedReleaseAsync("22222222");
        var service = CreateService();
        await EnableBaselineAsync(service, baseline);
        var created = await service.CreateAssignmentAsync(StoreAssignment(bri, pinned), "admin");
        Assert.True(created.Success, created.Message);

        // 创建接口不允许直接写过期时间，这里模拟「时间流逝」：把到期时间改到过去。
        var past = DateTime.UtcNow.AddMinutes(-1);
        await _db.Updateable<PosIpadOtaAssignment>()
            .SetColumns(item => item.ExpiresAtUtc == past)
            .Where(item => item.Id == created.Data!.Id)
            .ExecuteCommandAsync();
        var expired = await service.GetDecisionAsync(Decision("BRI"));
        Assert.Equal(baseline.IosUpdateId, expired.IosUpdateId);

        var disabled = await service.UpdateAssignmentAsync(
            created.Data!.Id,
            new PosIpadOtaAssignmentRequest
            {
                ReleaseId = pinned.Id,
                Enabled = false,
                ExpectedPolicyVersion = created.Data.PolicyVersion,
            },
            "admin"
        );
        Assert.True(disabled.Success, disabled.Message);
        var afterDisable = await service.GetDecisionAsync(Decision("BRI"));
        Assert.Equal(baseline.IosUpdateId, afterDisable.IosUpdateId);
    }

    [Fact]
    public async Task 同一目标重复创建被拒_修改需要版本号_删除后可重建()
    {
        var bri = await SeedStoreAsync("BRI");
        var first = await SeedReleaseAsync("22222222");
        var second = await SeedReleaseAsync("33333333");
        var service = CreateService();

        var created = await service.CreateAssignmentAsync(StoreAssignment(bri, first), "admin");
        Assert.True(created.Success, created.Message);
        var duplicate = await service.CreateAssignmentAsync(StoreAssignment(bri, second), "admin");
        Assert.False(duplicate.Success);
        Assert.Equal("OTA_ASSIGNMENT_TARGET_EXISTS", duplicate.ErrorCode);

        var missingVersion = await service.UpdateAssignmentAsync(
            created.Data!.Id,
            new PosIpadOtaAssignmentRequest { ReleaseId = second.Id },
            "admin"
        );
        Assert.Equal(AppUpdatePolicyErrorCodes.VersionRequired, missingVersion.ErrorCode);

        var stale = await service.UpdateAssignmentAsync(
            created.Data.Id,
            new PosIpadOtaAssignmentRequest
            {
                ReleaseId = second.Id,
                ExpectedPolicyVersion = created.Data.PolicyVersion + 99,
            },
            "admin"
        );
        Assert.Equal(AppUpdatePolicyErrorCodes.VersionConflict, stale.ErrorCode);

        var updated = await service.UpdateAssignmentAsync(
            created.Data.Id,
            new PosIpadOtaAssignmentRequest
            {
                ReleaseId = second.Id,
                ForceUpdate = true,
                ExpectedPolicyVersion = created.Data.PolicyVersion,
            },
            "admin"
        );
        Assert.True(updated.Success, updated.Message);
        Assert.Equal(second.Id, updated.Data!.ReleaseId);
        Assert.True(updated.Data.PolicyVersion > created.Data.PolicyVersion);

        var deleted = await service.DeleteAssignmentAsync(
            created.Data.Id,
            updated.Data.PolicyVersion,
            "admin"
        );
        Assert.True(deleted.Success);
        Assert.Empty((await service.GetAssignmentsAsync()).Data!);

        var recreated = await service.CreateAssignmentAsync(StoreAssignment(bri, first), "admin");
        Assert.True(recreated.Success, recreated.Message);
        Assert.True(recreated.Data!.PolicyVersion > updated.Data.PolicyVersion);
    }

    [Fact]
    public async Task 设备覆盖创建校验_只接受已启用的iPad设备()
    {
        await SeedStoreAsync("BRI");
        var release = await SeedReleaseAsync("22222222");
        var windows = await SeedDeviceAsync("hw-win", "WIN-1", "BRI", system: "Windows");
        var disabled = await SeedDeviceAsync("hw-off", "IPAD-OFF", "BRI", status: 0);
        var androidTablet = await SeedDeviceAsync("hw-tab", "TAB-1", "BRI", system: "AndroidTablet");
        var service = CreateService();

        var androidTabletResult = await service.CreateAssignmentAsync(DeviceAssignment(androidTablet, release), "admin");
        Assert.Equal("TARGET_DEVICES_INVALID", androidTabletResult.ErrorCode);
        var windowsResult = await service.CreateAssignmentAsync(DeviceAssignment(windows, release), "admin");
        var disabledResult = await service.CreateAssignmentAsync(DeviceAssignment(disabled, release), "admin");
        var missingResult = await service.CreateAssignmentAsync(DeviceAssignment(9999, release), "admin");

        Assert.Equal("TARGET_DEVICES_INVALID", windowsResult.ErrorCode);
        Assert.Equal("TARGET_DEVICES_INVALID", disabledResult.ErrorCode);
        Assert.Equal("TARGET_DEVICES_INVALID", missingResult.ErrorCode);
    }

    [Fact]
    public async Task 设备选项只列启用的iPad_且每个硬件只取最新注册()
    {
        var bri = await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        var latest = await SeedDeviceAsync("hw-1", "IPAD-1", "BRI");
        await SeedDeviceAsync("hw-2", "IPAD-2", "SYD");
        await SeedDeviceAsync("hw-win", "WIN-1", "BRI", system: "Windows");
        // 安卓平板走手动 APK 升级，不能出现在 iPad OTA 设备选项里。
        await SeedDeviceAsync("hw-tab", "TAB-1", "BRI", system: "AndroidTablet");
        var service = CreateService();

        var all = await service.GetTargetDeviceOptionsAsync(null, null, 1, 20);
        var briOnly = await service.GetTargetDeviceOptionsAsync(bri.StoreGUID, null, 1, 20);

        Assert.True(all.Success);
        Assert.Equal(2, all.Data!.Total);
        Assert.Equal(new[] { "IPAD-1", "IPAD-2" }, all.Data.Items!.Select(item => item.SystemDeviceNumber).OrderBy(x => x));
        Assert.Single(briOnly.Data!.Items!);
        Assert.Equal(latest, briOnly.Data.Items![0].DeviceRegistrationId);
        Assert.Equal("Brisbane", briOnly.Data.Items[0].StoreName);
    }

    [Fact]
    public async Task 未注入设备库时设备层关闭_设备覆盖创建被拒()
    {
        var bri = await SeedStoreAsync("BRI");
        var release = await SeedReleaseAsync("22222222");
        var service = new PosIpadOtaPolicyService(
            _db,
            NullLogger<PosIpadOtaPolicyService>.Instance
        );
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, release), "admin")).Success);

        var deviceResult = await service.CreateAssignmentAsync(DeviceAssignment(1, release), "admin");
        var decision = await service.GetDecisionAsync(Decision("BRI", "IPAD-1", "hw-1"));

        Assert.Equal("OTA_DEVICE_DB_UNAVAILABLE", deviceResult.ErrorCode);
        Assert.Equal(release.IosUpdateId, decision.IosUpdateId);
    }

    public void Dispose()
    {
        foreach (var path in new[] { _mainPath, _posmPath })
        {
            try
            {
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
            }
            catch (IOException)
            {
                // 临时库删不掉不影响测试结论。
            }
        }
    }

    // ---- 平台维度（iPad = ios / 安卓平板 = android）：同一套表按平台隔离 ----

    [Fact]
    public async Task 同店iPad分店覆盖不遮安卓平板_安卓走安卓基线()
    {
        var bri = await SeedStoreAsync("BRI");
        var iosPinned = await SeedReleaseAsync("22222222");
        var androidBaseline = await SeedAndroidReleaseAsync("44444444");
        var service = CreateService();
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, iosPinned), "admin")).Success);
        await EnableBaselineAsync(service, androidBaseline, PosIpadOtaPlatforms.Android);

        var ios = await service.GetDecisionAsync(Decision("BRI"));
        var android = await service.GetAndroidDecisionAsync(Decision("BRI"));

        Assert.Equal(iosPinned.IosUpdateId, ios.IosUpdateId);
        Assert.Equal(AppUpdateStates.Optional, android.State);
        Assert.Equal(androidBaseline.AndroidUpdateId, android.AndroidUpdateId);
        Assert.Equal(androidBaseline.Channel, android.Channel);
        Assert.Equal(androidBaseline.UpdateGroupId, android.UpdateGroupId);
    }

    [Fact]
    public async Task 只有iPad基线时安卓决策为none_不会拿到iOS更新()
    {
        await SeedStoreAsync("BRI");
        var iosBaseline = await SeedReleaseAsync("11111111");
        var service = CreateService();
        await EnableBaselineAsync(service, iosBaseline);

        var android = await service.GetAndroidDecisionAsync(Decision("BRI"));

        Assert.Equal(AppUpdateStates.None, android.State);
        Assert.Equal(AppUpdateStates.None, android.PolicyVersion);
        Assert.Null(android.Channel);
        Assert.Null(android.RuntimeVersion);
        Assert.Null(android.AndroidUpdateId);
        Assert.Null(android.UpdateGroupId);
        Assert.Null(android.ReleaseMessage);
    }

    [Fact]
    public async Task 安卓已是目标版本时决策为none()
    {
        await SeedStoreAsync("BRI");
        var androidBaseline = await SeedAndroidReleaseAsync("44444444");
        var service = CreateService();
        await EnableBaselineAsync(service, androidBaseline, PosIpadOtaPlatforms.Android);

        var current = await service.GetAndroidDecisionAsync(
            Decision("BRI", currentUpdateId: androidBaseline.AndroidUpdateId)
        );

        Assert.Equal(AppUpdateStates.None, current.State);
    }

    [Fact]
    public async Task 两个平台各一条启用基线_互不停用_版本号环境内唯一()
    {
        await SeedStoreAsync("BRI");
        var iosRelease = await SeedReleaseAsync("11111111");
        var androidRelease = await SeedAndroidReleaseAsync("44444444");
        var service = CreateService();
        await EnableBaselineAsync(service, iosRelease);
        // 安卓平台还没有基线，期望版本仍是 0（乐观并发按平台比较）。
        await EnableBaselineAsync(service, androidRelease, PosIpadOtaPlatforms.Android);

        var ios = (await service.GetRolloutAsync(PosIpadOtaPlatforms.Ios)).Data!;
        var android = (await service.GetRolloutAsync(PosIpadOtaPlatforms.Android)).Data!;

        Assert.True(ios.Enabled);
        Assert.True(android.Enabled);
        Assert.Equal(PosIpadOtaPlatforms.Ios, ios.Platform);
        Assert.Equal(PosIpadOtaPlatforms.Android, android.Platform);
        Assert.Equal(iosRelease.Id, ios.ReleaseId);
        Assert.Equal(androidRelease.Id, android.ReleaseId);
        Assert.NotEqual(ios.PolicyVersion, android.PolicyVersion);
        Assert.Equal(2, await _db.Queryable<PosIpadOtaRollout>().CountAsync(item => item.Enabled));

        // 停用安卓基线不影响 iPad 基线。
        var disabled = await service.SetRolloutAsync(
            new PosIpadOtaRolloutRequest
            {
                ExpectedPolicyVersion = android.PolicyVersion,
                Enabled = false,
            },
            "admin",
            PosIpadOtaPlatforms.Android
        );
        Assert.True(disabled.Success, disabled.Message);
        Assert.False(disabled.Data!.Enabled);
        Assert.True((await service.GetRolloutAsync(PosIpadOtaPlatforms.Ios)).Data!.Enabled);
    }

    [Fact]
    public async Task 基线与覆盖都不能指向别的平台的发布()
    {
        var bri = await SeedStoreAsync("BRI");
        var iosRelease = await SeedReleaseAsync("11111111");
        var androidRelease = await SeedAndroidReleaseAsync("44444444");
        var service = CreateService();

        var rollout = await service.SetRolloutAsync(
            new PosIpadOtaRolloutRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                ReleaseId = iosRelease.Id,
                TargetScope = AppUpdateTargetScopes.All,
            },
            "admin",
            PosIpadOtaPlatforms.Android
        );
        Assert.False(rollout.Success);
        Assert.Equal("OTA_RELEASE_PLATFORM_MISMATCH", rollout.ErrorCode);

        var created = await service.CreateAssignmentAsync(StoreAssignment(bri, androidRelease), "admin");
        Assert.True(created.Success, created.Message);
        Assert.Equal(PosIpadOtaPlatforms.Android, created.Data!.Platform);

        var switched = await service.UpdateAssignmentAsync(
            created.Data.Id,
            new PosIpadOtaAssignmentRequest
            {
                ReleaseId = iosRelease.Id,
                Enabled = true,
                ExpectedPolicyVersion = created.Data.PolicyVersion,
            },
            "admin"
        );
        Assert.False(switched.Success);
        Assert.Equal("OTA_RELEASE_PLATFORM_MISMATCH", switched.ErrorCode);
    }

    [Fact]
    public async Task 同一分店iPad与安卓平板可各有一条启用覆盖_列表按平台过滤()
    {
        var bri = await SeedStoreAsync("BRI");
        var iosRelease = await SeedReleaseAsync("22222222");
        var androidRelease = await SeedAndroidReleaseAsync("44444444");
        var androidRelease2 = await SeedAndroidReleaseAsync("55555555");
        var service = CreateService();

        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, iosRelease), "admin")).Success);
        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, androidRelease), "admin")).Success);
        // 同平台同分店仍只能有一条启用覆盖。
        var duplicate = await service.CreateAssignmentAsync(StoreAssignment(bri, androidRelease2), "admin");
        Assert.False(duplicate.Success);
        Assert.Equal("OTA_ASSIGNMENT_TARGET_EXISTS", duplicate.ErrorCode);

        var ios = (await service.GetAssignmentsAsync(null)).Data!;
        var android = (await service.GetAssignmentsAsync(PosIpadOtaPlatforms.Android)).Data!;
        Assert.Equal(iosRelease.Id, Assert.Single(ios).ReleaseId);
        Assert.Equal(androidRelease.Id, Assert.Single(android).ReleaseId);
        Assert.Equal(PosIpadOtaPlatforms.Android, android[0].Platform);
        Assert.Equal(androidRelease.AndroidUpdateId, android[0].Release!.AndroidUpdateId);
        Assert.Null(android[0].Release!.IosUpdateId);
    }

    [Fact]
    public async Task 安卓设备覆盖_只认安卓平板设备_设备层优先于安卓分店覆盖()
    {
        var bri = await SeedStoreAsync("BRI");
        var iosRelease = await SeedReleaseAsync("22222222");
        var androidStore = await SeedAndroidReleaseAsync("44444444");
        var androidDevice = await SeedAndroidReleaseAsync("55555555");
        var tablet = await SeedDeviceAsync("hw-tab", "TAB-1", "BRI", DeviceRegistrationDeviceSystems.AndroidTablet);
        var ipad = await SeedDeviceAsync("hw-ipad", "IPAD-1", "BRI");
        var service = CreateService();

        // iPad 发布不能钉安卓平板，安卓发布也不能钉 iPad。
        var wrongRelease = await service.CreateAssignmentAsync(DeviceAssignment(tablet, iosRelease), "admin");
        Assert.False(wrongRelease.Success);
        Assert.Equal("TARGET_DEVICES_INVALID", wrongRelease.ErrorCode);
        var wrongDevice = await service.CreateAssignmentAsync(DeviceAssignment(ipad, androidDevice), "admin");
        Assert.False(wrongDevice.Success);
        Assert.Equal("TARGET_DEVICES_INVALID", wrongDevice.ErrorCode);

        Assert.True((await service.CreateAssignmentAsync(StoreAssignment(bri, androidStore), "admin")).Success);
        Assert.True((await service.CreateAssignmentAsync(DeviceAssignment(tablet, androidDevice), "admin")).Success);

        var pinned = await service.GetAndroidDecisionAsync(Decision("BRI", "TAB-1", "hw-tab"));
        var other = await service.GetAndroidDecisionAsync(Decision("BRI", "TAB-2", "hw-tab-2"));
        Assert.Equal(androidDevice.AndroidUpdateId, pinned.AndroidUpdateId);
        Assert.Equal(androidStore.AndroidUpdateId, other.AndroidUpdateId);

        // iPad 走 iPad 的决策链：没有 iPad 覆盖与基线 → none。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync(Decision("BRI", "IPAD-1", "hw-ipad"))).State);
    }

    [Fact]
    public async Task 设备选项按平台过滤()
    {
        await SeedStoreAsync("BRI");
        await SeedDeviceAsync("hw-tab", "TAB-1", "BRI", DeviceRegistrationDeviceSystems.AndroidTablet);
        await SeedDeviceAsync("hw-ipad", "IPAD-1", "BRI");
        var service = CreateService();

        var ios = (await service.GetTargetDeviceOptionsAsync(null, null, 1, 20)).Data!;
        var android = (await service.GetTargetDeviceOptionsAsync(null, null, 1, 20, PosIpadOtaPlatforms.Android)).Data!;
        var invalid = await service.GetTargetDeviceOptionsAsync(null, null, 1, 20, "windows");

        Assert.Equal("IPAD-1", Assert.Single(ios.Items).SystemDeviceNumber);
        Assert.Equal("TAB-1", Assert.Single(android.Items).SystemDeviceNumber);
        Assert.False(invalid.Success);
        Assert.Equal("OTA_PLATFORM_INVALID", invalid.ErrorCode);
    }

    [Fact]
    public async Task 发布登记_安卓要androidUpdateId与android前缀channel_平台互斥()
    {
        var service = CreateService();
        const string group = "66666666-0000-4000-8000-000000000001";
        const string updateId = "66666666-0000-4000-8000-000000000002";

        var withIosId = await service.CreateReleaseAsync(
            WithIosUpdateId(AndroidRelease(group, updateId, "pos-ipad-release-android-x1"), updateId),
            "admin"
        );
        Assert.False(withIosId.Success);
        Assert.Equal("OTA_RELEASE_PLATFORM_ID_UNEXPECTED", withIosId.ErrorCode);

        var wrongPrefix = await service.CreateReleaseAsync(
            AndroidRelease(group, updateId, "pos-ipad-release-x1"),
            "admin"
        );
        Assert.False(wrongPrefix.Success);
        Assert.Equal("OTA_CHANNEL_PLATFORM_MISMATCH", wrongPrefix.ErrorCode);

        var iosWithAndroidPrefix = await service.CreateReleaseAsync(
            new PosIpadOtaReleaseCreateRequest
            {
                UpdateGroupId = group,
                IosUpdateId = updateId,
                Channel = "pos-ipad-release-android-x1",
                RuntimeVersion = Runtime,
            },
            "admin"
        );
        Assert.False(iosWithAndroidPrefix.Success);
        Assert.Equal("OTA_CHANNEL_PLATFORM_MISMATCH", iosWithAndroidPrefix.ErrorCode);

        var invalidPlatform = await service.CreateReleaseAsync(
            WithPlatform(AndroidRelease(group, updateId, "pos-ipad-release-android-x1"), "web"),
            "admin"
        );
        Assert.False(invalidPlatform.Success);
        Assert.Equal("OTA_PLATFORM_INVALID", invalidPlatform.ErrorCode);

        var created = await service.CreateReleaseAsync(
            AndroidRelease(group, updateId, "pos-ipad-release-android-x1"),
            "admin"
        );
        Assert.True(created.Success, created.Message);
        Assert.Equal(PosIpadOtaPlatforms.Android, created.Data!.Platform);
        Assert.Equal(updateId, created.Data.AndroidUpdateId);
        Assert.Null(created.Data.IosUpdateId);

        // 重放同一事实幂等；同一个 update ID 不能再被登记成 iOS 发布。
        Assert.True((await service.CreateReleaseAsync(
            AndroidRelease(group, updateId, "pos-ipad-release-android-x1"),
            "admin"
        )).Success);
        var asIos = await service.CreateReleaseAsync(
            new PosIpadOtaReleaseCreateRequest
            {
                UpdateGroupId = "77777777-0000-4000-8000-000000000001",
                IosUpdateId = updateId,
                Channel = "pos-ipad-release-x2",
                RuntimeVersion = Runtime,
            },
            "admin"
        );
        Assert.False(asIos.Success);
        Assert.Equal("OTA_RELEASE_CONFLICT", asIos.ErrorCode);

        Assert.Single((await service.GetReleasesAsync(PosIpadOtaPlatforms.Android)).Data!);
        Assert.Empty((await service.GetReleasesAsync(null)).Data!);
        Assert.Equal("OTA_PLATFORM_INVALID", (await service.GetReleasesAsync("web")).ErrorCode);
    }

    private static PosIpadOtaReleaseCreateRequest WithIosUpdateId(
        PosIpadOtaReleaseCreateRequest request,
        string iosUpdateId
    )
    {
        request.IosUpdateId = iosUpdateId;
        return request;
    }

    private static PosIpadOtaReleaseCreateRequest WithPlatform(
        PosIpadOtaReleaseCreateRequest request,
        string platform
    )
    {
        request.Platform = platform;
        return request;
    }

    private static PosIpadOtaReleaseCreateRequest AndroidRelease(
        string group,
        string updateId,
        string channel
    ) =>
        new()
        {
            Platform = PosIpadOtaPlatforms.Android,
            UpdateGroupId = group,
            AndroidUpdateId = updateId,
            Channel = channel,
            RuntimeVersion = Runtime,
        };

    private PosIpadOtaPolicyService CreateService() =>
        new(_db, NullLogger<PosIpadOtaPolicyService>.Instance, _posm);

    private static ISqlSugarClient NewClient(string path) =>
        new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = $"DataSource={path}",
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            }
        );

    private static PosIpadOtaDecisionRequest Decision(
        string storeCode,
        string? deviceCode = null,
        string? hardwareId = null,
        string? currentUpdateId = OldUpdateId
    ) =>
        new()
        {
            StoreCode = storeCode,
            DeviceCode = deviceCode,
            HardwareId = hardwareId,
            RuntimeVersion = Runtime,
            CurrentUpdateId = currentUpdateId,
        };

    private static PosIpadOtaAssignmentRequest StoreAssignment(
        Store store,
        PosIpadOtaRelease release
    ) =>
        new()
        {
            TargetType = PosIpadOtaAssignmentTargetTypes.Store,
            StoreGuid = store.StoreGUID,
            ReleaseId = release.Id,
            Enabled = true,
        };

    private static PosIpadOtaAssignmentRequest DeviceAssignment(
        int deviceRegistrationId,
        PosIpadOtaRelease release
    ) =>
        new()
        {
            TargetType = PosIpadOtaAssignmentTargetTypes.Device,
            DeviceRegistrationId = deviceRegistrationId,
            ReleaseId = release.Id,
            Enabled = true,
        };

    private static async Task EnableBaselineAsync(
        PosIpadOtaPolicyService service,
        PosIpadOtaRelease release,
        string? platform = null
    )
    {
        var result = await service.SetRolloutAsync(
            new PosIpadOtaRolloutRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                ReleaseId = release.Id,
                TargetScope = AppUpdateTargetScopes.All,
            },
            "admin",
            platform
        );
        Assert.True(result.Success, result.Message);
    }

    private async Task<Store> SeedStoreAsync(string code)
    {
        var store = new Store
        {
            StoreGUID = Guid.NewGuid().ToString(),
            StoreCode = code,
            StoreName = code == "BRI" ? "Brisbane" : code == "SYD" ? "Sydney" : code,
            IsActive = true,
            IsDeleted = false,
        };
        await _db.Insertable(store).ExecuteCommandAsync();
        return store;
    }

    private async Task<PosIpadOtaRelease> SeedReleaseAsync(string seed)
    {
        var groupId = $"{seed}-0000-4000-8000-000000000001";
        var release = new PosIpadOtaRelease
        {
            Id = Guid.NewGuid(),
            Environment = "production",
            UpdateGroupId = groupId,
            IosUpdateId = $"{seed}-0000-4000-8000-000000000002",
            Channel = $"pos-ipad-release-{seed}",
            RuntimeVersion = Runtime,
            GitCommitHash = "abc123",
            PublishedAtUtc = DateTime.UtcNow,
            CreatedAt = DateTime.UtcNow,
            IsDeleted = false,
        };
        await _db.Insertable(release).ExecuteCommandAsync();
        return release;
    }

    private async Task<PosIpadOtaRelease> SeedAndroidReleaseAsync(string seed)
    {
        var release = new PosIpadOtaRelease
        {
            Id = Guid.NewGuid(),
            Environment = "production",
            Platform = PosIpadOtaPlatforms.Android,
            UpdateGroupId = $"{seed}-0000-4000-8000-000000000001",
            IosUpdateId = null,
            AndroidUpdateId = $"{seed}-0000-4000-8000-000000000003",
            Channel = $"pos-ipad-release-android-{seed}",
            RuntimeVersion = Runtime,
            GitCommitHash = "abc123",
            PublishedAtUtc = DateTime.UtcNow,
            CreatedAt = DateTime.UtcNow,
            IsDeleted = false,
        };
        await _db.Insertable(release).ExecuteCommandAsync();
        return release;
    }

    private async Task<int> SeedDeviceAsync(
        string hardwareId,
        string deviceCode,
        string storeCode,
        string system = "iPadOS",
        int status = 1
    )
    {
        var device = new POSM_设备注册信息表
        {
            设备硬件识别码 = hardwareId,
            系统设备编号 = deviceCode,
            分店代码 = storeCode,
            设备类型 = "POS",
            设备系统 = system,
            设备状态 = status,
            设备授权码 = "auth",
            创建时间 = DateTime.Now,
        };
        return await _posm.Insertable(device).ExecuteReturnIdentityAsync();
    }
}
