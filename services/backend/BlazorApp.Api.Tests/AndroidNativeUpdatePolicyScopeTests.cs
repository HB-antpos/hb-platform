using BlazorApp.Api.Controllers;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 安卓 Pad POS 强制安装策略的「按门店 / 按设备」灰度：保存校验、判定匹配、幂等与停用复位。
/// 主库与 POSM 设备库各用一份临时 SQLite，和生产「两库」结构一致；公开包走真实 MobileAppBuildService。
/// </summary>
public sealed class AndroidNativeUpdatePolicyScopeTests : IDisposable
{
    private readonly string _mainPath =
        Path.Combine(Path.GetTempPath(), $"android-scope-main-{Guid.NewGuid():N}.db");
    private readonly string _posmPath =
        Path.Combine(Path.GetTempPath(), $"android-scope-posm-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;
    private readonly ISqlSugarClient _posm;

    public AndroidNativeUpdatePolicyScopeTests()
    {
        _db = NewClient(_mainPath);
        _db.CodeFirst.InitTables(
            typeof(MobileAndroidNativeUpdatePolicy),
            typeof(MobileAndroidNativeUpdatePolicyTarget),
            typeof(MobileAppBuild),
            typeof(Store)
        );
        _posm = NewClient(_posmPath);
        _posm.CodeFirst.InitTables(typeof(POSM_设备注册信息表));
    }

    [Fact]
    public async Task 全量策略_带不带身份都required_行为与改造前一致()
    {
        await SeedPublicBuildAsync("12");
        var service = CreateService();
        await SaveAsync(service, 0, new MobileAndroidNativeUpdatePolicyRequest { Enabled = true, MinimumSupportedBuildNumber = 11 });

        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10")).State);
        Assert.Equal(
            AppUpdateStates.Required,
            (await service.GetDecisionAsync("10", new AndroidApkDecisionIdentity("BRI", "TAB-1", "hw-1"))).State
        );
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", null)).State);
        var policy = (await service.GetPolicyAsync()).Data!;
        Assert.Equal(AppUpdateTargetScopes.All, policy.TargetScope);
        Assert.Empty(policy.TargetStoreGuids);
        Assert.Empty(policy.TargetDeviceRegistrationIds);
    }

    [Fact]
    public async Task 按门店灰度_只有目标门店required_其余门店与缺身份都none()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );

        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity("BRI"))).State);
        // 门店编号大小写不敏感。
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity("bri"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("SYD"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("NOPE"))).State);
        // 旧版平板不传身份：灰度范围外，不强制。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10")).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity(null))).State);
        // 已是新版的门店内设备同样 none。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("11", Identity("BRI"))).State);
    }

    [Fact]
    public async Task 按设备灰度_只有目标设备required_同店其他设备与身份不符都none()
    {
        await SeedPublicBuildAsync("12");
        await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var target = await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        await SeedDeviceAsync("hw-2", "TAB-2", "BRI");
        await SeedDeviceAsync("hw-win", "WIN-1", "BRI", system: "Windows");
        await SeedDeviceAsync("hw-off", "TAB-OFF", "BRI", status: 0);
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [target],
            }
        );

        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-1", "hw-1"))).State);
        // 门店编号可选：不带时按设备身份本身匹配；带了就必须与注册门店一致。
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity(null, "TAB-1", "hw-1"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("SYD", "TAB-1", "hw-1"))).State);
        // 同店其他设备、设备编号对不上、缺硬件识别码或缺设备编号都不命中。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-2", "hw-2"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-9", "hw-1"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-1", null))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI", null, "hw-1"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10")).State);
    }

    [Fact]
    public async Task 按设备灰度_硬件识别码只认SHA256_原文与错误哈希都不命中_哈希大小写与原文大小写不敏感()
    {
        await SeedPublicBuildAsync("12");
        await SeedStoreAsync("BRI");
        var target = await SeedDeviceAsync("HW-Mixed-Case-1", "TAB-1", "BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [target],
            }
        );

        // 正确哈希命中；十六进制大小写、原文大小写与首尾空白都不影响（口径是 trim + 小写）。
        var hash = Sha("HW-Mixed-Case-1");
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", hash))).State);
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", hash.ToUpperInvariant()))).State);
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", $"  {hash}  "))).State);
        Assert.Equal(hash, Sha("  hw-mixed-case-1 "));
        // 固定向量：与平板端 android-apk-update-service.test.ts 里的 HW_MIXED_SHA 逐字节一致。
        // 服务端哈希能命中上面的判定，测试哈希等于这个常量，平板端哈希也等于这个常量，三端口径即闭合。
        Assert.Equal("b698ca14807858c960d36e06d66d78b802803662b1b3479564768b0fd6f6268b", hash);

        // 原文不是合法身份：就算把硬件识别码原文塞进来也不命中（防止有人以为可以直接传原文）。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", "HW-Mixed-Case-1"))).State);
        // 别的设备的哈希、乱写的哈希、空串都不命中。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", Sha("hw-other")))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", "deadbeef"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", new("BRI", "TAB-1", ""))).State);
        // 哈希对得上但设备编号不对：同样不命中。
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", new("BRI", "TAB-9", hash))).State);
    }

    [Fact]
    public async Task 按设备灰度_设备重新注册后沿用旧注册ID_换店后不再命中()
    {
        await SeedPublicBuildAsync("12");
        await SeedStoreAsync("BRI");
        await SeedStoreAsync("SYD");
        var oldRegistration = await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [oldRegistration],
            }
        );

        // 重新激活会产生新的注册 ID（同硬件同分店）：配置里是旧 ID，仍应命中。
        await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-1", "hw-1"))).State);

        // 设备被调拨到 SYD（最新注册换店）：旧门店的灰度配置不再跟着走。
        await SeedDeviceAsync("hw-1", "TAB-1", "SYD");
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("SYD", "TAB-1", "hw-1"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI", "TAB-1", "hw-1"))).State);
    }

    [Fact]
    public async Task 保存校验_非法作用域_缺目标_无效目标都被拒绝()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var inactive = await SeedStoreAsync("OLD", isActive: false);
        var tablet = await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        var windows = await SeedDeviceAsync("hw-win", "WIN-1", "BRI", system: "Windows");
        var disabled = await SeedDeviceAsync("hw-off", "TAB-OFF", "BRI", status: 0);
        var service = CreateService();

        async Task<string?> ErrorOf(MobileAndroidNativeUpdatePolicyRequest request)
        {
            request.ExpectedPolicyVersion = 0;
            request.Enabled = true;
            request.MinimumSupportedBuildNumber = 11;
            var result = await service.SetPolicyAsync(request, "admin");
            Assert.False(result.Success);
            return result.ErrorCode;
        }

        Assert.Equal("TARGET_SCOPE_INVALID", await ErrorOf(new() { TargetScope = "everyone" }));
        Assert.Equal("TARGET_STORES_REQUIRED", await ErrorOf(new() { TargetScope = "stores" }));
        Assert.Equal("TARGET_STORES_REQUIRED", await ErrorOf(new() { TargetScope = "stores", TargetStoreGuids = ["  "] }));
        Assert.Equal("TARGET_STORES_INVALID", await ErrorOf(new() { TargetScope = "stores", TargetStoreGuids = [bri.StoreGUID, Guid.NewGuid().ToString()] }));
        Assert.Equal("TARGET_STORES_INVALID", await ErrorOf(new() { TargetScope = "stores", TargetStoreGuids = [inactive.StoreGUID] }));
        Assert.Equal("TARGET_DEVICES_REQUIRED", await ErrorOf(new() { TargetScope = "devices" }));
        Assert.Equal("TARGET_DEVICES_REQUIRED", await ErrorOf(new() { TargetScope = "devices", TargetDeviceRegistrationIds = [0, -1] }));
        Assert.Equal("TARGET_DEVICES_INVALID", await ErrorOf(new() { TargetScope = "devices", TargetDeviceRegistrationIds = [tablet, 999999] }));
        // 只能选已启用的安卓平板：Windows 与已停用设备都不行。
        Assert.Equal("TARGET_DEVICES_INVALID", await ErrorOf(new() { TargetScope = "devices", TargetDeviceRegistrationIds = [windows] }));
        Assert.Equal("TARGET_DEVICES_INVALID", await ErrorOf(new() { TargetScope = "devices", TargetDeviceRegistrationIds = [disabled] }));

        // 全部被拒：库里没有写入任何策略或目标。
        Assert.Equal(0, await _db.Queryable<MobileAndroidNativeUpdatePolicy>().CountAsync());
        Assert.Equal(0, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());
    }

    [Fact]
    public async Task 保存校验_未注入设备库时按设备灰度被拒_按门店仍可用()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var service = CreateService(withPosmDb: false);

        var devices = await service.SetPolicyAsync(
            new MobileAndroidNativeUpdatePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [1],
            },
            "admin"
        );
        Assert.Equal("TARGET_DEVICE_DB_UNAVAILABLE", devices.ErrorCode);

        var stores = await service.SetPolicyAsync(
            new MobileAndroidNativeUpdatePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            },
            "admin"
        );
        Assert.True(stores.Success, stores.Message);
    }

    [Fact]
    public async Task Mobile安卓不支持投放_非all作用域被明确拒绝()
    {
        await SeedPublicBuildAsync("12", appKey: "mobile");
        var bri = await SeedStoreAsync("BRI");
        var mobile = new MobileAndroidNativeUpdatePolicyService(
            _db,
            NewBuildService(),
            NullLogger<MobileAndroidNativeUpdatePolicyService>.Instance,
            Options.Create(new MobileAppBuildOptions { PublicAndroidUpdatesEnabled = true })
        );

        var rejected = await mobile.SetPolicyAsync(
            new MobileAndroidNativeUpdatePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            },
            "admin"
        );
        Assert.Equal("TARGET_SCOPE_NOT_SUPPORTED", rejected.ErrorCode);

        // 缺省作用域仍按 all 保存，Mobile 的既有行为不变；也不会写目标表。
        var saved = await mobile.SetPolicyAsync(
            new MobileAndroidNativeUpdatePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
            },
            "admin"
        );
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(AppUpdateTargetScopes.All, saved.Data!.TargetScope);
        Assert.Equal(0, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());
        Assert.Equal(AppUpdateStates.Required, (await mobile.GetDecisionAsync("10")).State);
    }

    [Fact]
    public async Task 保存_目标整体替换_相同内容幂等_目标变化推进版本()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var syd = await SeedStoreAsync("SYD");
        var service = CreateService();
        MobileAndroidNativeUpdatePolicyRequest Stores(long version, params string[] guids) =>
            new()
            {
                ExpectedPolicyVersion = version,
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = guids.ToList(),
            };

        var first = await SaveAsync(service, 0, Stores(0, bri.StoreGUID));
        Assert.Equal(1, first.PolicyVersion);
        Assert.Equal([bri.StoreGUID], first.TargetStoreGuids);

        // 相同内容（门店 GUID 大小写变体、顺序不同）幂等：不推进版本，也不重写目标。
        var again = await SaveAsync(service, 1, Stores(1, bri.StoreGUID.ToUpperInvariant()));
        Assert.Equal(1, again.PolicyVersion);
        Assert.Equal(1, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());

        // 目标变化：整体替换并推进版本；库里存 canonical 的 GUID。
        var widened = await SaveAsync(service, 1, Stores(1, syd.StoreGUID, bri.StoreGUID));
        Assert.Equal(2, widened.PolicyVersion);
        Assert.Equal(
            new[] { bri.StoreGUID, syd.StoreGUID }.OrderBy(item => item, StringComparer.OrdinalIgnoreCase),
            widened.TargetStoreGuids
        );
        Assert.Equal(2, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());

        // 从门店换成全量：必须显式传 all；目标被清空，作用域复位为 all。
        var all = await SaveAsync(
            service,
            2,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "all",
            }
        );
        Assert.Equal(3, all.PolicyVersion);
        Assert.Equal(AppUpdateTargetScopes.All, all.TargetScope);
        Assert.Empty(all.TargetStoreGuids);
        Assert.Equal(0, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());
    }

    [Fact]
    public async Task 缺省作用域保存_保持现有灰度范围_不会被不认识作用域的旧管理页放大到全量()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var tablet = await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        var service = CreateService();

        // 按门店灰度后，旧管理页只改更新说明再保存（请求里没有 targetScope / 目标列表）。
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );
        var edited = await SaveAsync(
            service,
            1,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                ReleaseMessage = "请尽快更新",
            }
        );
        Assert.Equal(2, edited.PolicyVersion);
        Assert.Equal("请尽快更新", edited.ReleaseMessage);
        Assert.Equal(AppUpdateTargetScopes.Stores, edited.TargetScope);
        Assert.Equal([bri.StoreGUID], edited.TargetStoreGuids);
        // 判定仍然只对灰度门店生效。
        Assert.Equal(AppUpdateStates.Required, (await service.GetDecisionAsync("10", Identity("BRI"))).State);
        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("SYD"))).State);

        // 按设备灰度同样保持；原样重复保存是幂等的，不推进版本。
        var devices = await SaveAsync(
            service,
            2,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                ReleaseMessage = "请尽快更新",
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [tablet],
            }
        );
        Assert.Equal(3, devices.PolicyVersion);
        var kept = await SaveAsync(
            service,
            3,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                ReleaseMessage = "请尽快更新",
            }
        );
        Assert.Equal(3, kept.PolicyVersion);
        Assert.Equal(AppUpdateTargetScopes.Devices, kept.TargetScope);
        Assert.Equal([tablet], kept.TargetDeviceRegistrationIds);

        // 全新策略（没有现有范围可保持）缺省等同 all。
        var fresh = CreateService();
        await _db.Deleteable<MobileAndroidNativeUpdatePolicyTarget>().ExecuteCommandAsync();
        await _db.Deleteable<MobileAndroidNativeUpdatePolicy>().ExecuteCommandAsync();
        var created = await SaveAsync(
            fresh,
            0,
            new MobileAndroidNativeUpdatePolicyRequest { Enabled = true, MinimumSupportedBuildNumber = 11 }
        );
        Assert.Equal(AppUpdateTargetScopes.All, created.TargetScope);
    }

    [Fact]
    public async Task 停用_作用域复位为all并清空目标_重新启用不会带出旧灰度范围()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );

        // 停用时即使请求里还带着目标，也按停用处理：与最低构建号、更新说明一起清空。
        var disabled = await SaveAsync(
            service,
            1,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = false,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );
        Assert.False(disabled.Enabled);
        Assert.Equal(AppUpdateTargetScopes.All, disabled.TargetScope);
        Assert.Empty(disabled.TargetStoreGuids);
        Assert.Equal(0, await _db.Queryable<MobileAndroidNativeUpdatePolicyTarget>().CountAsync());

        // 重新启用且不指定范围：是全量，而不是回到停用前的灰度范围。
        var reenabled = await SaveAsync(
            service,
            2,
            new MobileAndroidNativeUpdatePolicyRequest { Enabled = true, MinimumSupportedBuildNumber = 11 }
        );
        Assert.Equal(AppUpdateTargetScopes.All, reenabled.TargetScope);
    }

    [Fact]
    public async Task 读取策略_按设备灰度时返回设备ID列表()
    {
        await SeedPublicBuildAsync("12");
        await SeedStoreAsync("BRI");
        var first = await SeedDeviceAsync("hw-1", "TAB-1", "BRI");
        var second = await SeedDeviceAsync("hw-2", "TAB-2", "BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "devices",
                TargetDeviceRegistrationIds = [second, first, second],
            }
        );

        var policy = (await service.GetPolicyAsync()).Data!;

        Assert.Equal(AppUpdateTargetScopes.Devices, policy.TargetScope);
        Assert.Equal(new[] { first, second }.OrderBy(item => item), policy.TargetDeviceRegistrationIds);
        Assert.Empty(policy.TargetStoreGuids);
        // 响应顺带带上已选设备的可读信息，管理页直接显示设备编号而不是注册 ID。
        Assert.Equal(["TAB-1", "TAB-2"], policy.TargetDevices.Select(item => item.SystemDeviceNumber));
        Assert.Equal(new[] { first, second }.OrderBy(item => item), policy.TargetDevices.Select(item => item.DeviceRegistrationId));
        Assert.All(policy.TargetDevices, item => Assert.Equal("BRI", item.StoreCode));
        // 没有设备目标时不带详情；设备库不可用时也不影响策略读取。
        var noPosm = (await CreateService(withPosmDb: false).GetPolicyAsync()).Data!;
        Assert.Equal(AppUpdateTargetScopes.Devices, noPosm.TargetScope);
        Assert.Empty(noPosm.TargetDevices);
    }

    [Fact]
    public async Task 灰度范围内但公开包低于最低构建号_仍然none()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 12,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );

        // 保存后最新公开包被撤下：作用域命中也不能把设备拦在装不上的版本前。
        var current = await _db.Queryable<MobileAppBuild>().FirstAsync(item => item.AppBuildVersion == "12");
        current.CosMirrorStatus = MobileAppBuildService.CosMirrorStatusUnsafe;
        await _db.Updateable(current).ExecuteCommandAsync();

        Assert.Equal(AppUpdateStates.None, (await service.GetDecisionAsync("10", Identity("BRI"))).State);
    }

    [Fact]
    public async Task 匿名控制器_把门店与设备身份传给服务()
    {
        await SeedPublicBuildAsync("12");
        var bri = await SeedStoreAsync("BRI");
        var service = CreateService();
        await SaveAsync(
            service,
            0,
            new MobileAndroidNativeUpdatePolicyRequest
            {
                Enabled = true,
                MinimumSupportedBuildNumber = 11,
                TargetScope = "stores",
                TargetStoreGuids = [bri.StoreGUID],
            }
        );
        var controller = new PosIpadAndroidAppUpdatesController(service);

        async Task<string> StateOf(IActionResult result) =>
            Assert
                .IsType<ApiResponse<MobileAndroidNativeUpdateDecisionDto>>(Assert.IsType<OkObjectResult>(result).Value)
                .Data!.State;

        Assert.Equal(AppUpdateStates.Required, await StateOf(await controller.Check("10", "BRI", "TAB-1", Sha("hw-1"))));
        Assert.Equal(AppUpdateStates.None, await StateOf(await controller.Check("10", "SYD", "TAB-1", Sha("hw-1"))));
        // 旧版平板只传 build：灰度范围外。
        Assert.Equal(AppUpdateStates.None, await StateOf(await controller.Check("10")));
    }

    // 平板只传硬件识别码的 SHA-256；测试里按同一口径（trim + 小写 + UTF-8）计算。
    private static string Sha(string hardwareId) =>
        Convert.ToHexString(
            System.Security.Cryptography.SHA256.HashData(
                System.Text.Encoding.UTF8.GetBytes(hardwareId.Trim().ToLowerInvariant())
            )
        ).ToLowerInvariant();

    private static AndroidApkDecisionIdentity Identity(
        string? storeCode,
        string? deviceCode = null,
        string? hardwareId = null
    ) => new(storeCode, deviceCode, hardwareId is null ? null : Sha(hardwareId));

    private static async Task<MobileAndroidNativeUpdatePolicyDto> SaveAsync(
        IPosIpadAndroidNativeUpdatePolicyService service,
        long expectedVersion,
        MobileAndroidNativeUpdatePolicyRequest request
    )
    {
        request.ExpectedPolicyVersion = expectedVersion;
        var result = await service.SetPolicyAsync(request, "admin");
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    private MobileAppBuildService NewBuildService() =>
        new(_db, Options.Create(new EasWebhookOptions()), NullLogger<MobileAppBuildService>.Instance);

    private PosIpadAndroidNativeUpdatePolicyService CreateService(bool withPosmDb = true) =>
        new(
            _db,
            NewBuildService(),
            NullLogger<PosIpadAndroidNativeUpdatePolicyService>.Instance,
            withPosmDb ? _posm : null
        );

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

    private async Task<Store> SeedStoreAsync(string code, bool isActive = true)
    {
        var store = new Store
        {
            StoreGUID = Guid.NewGuid().ToString(),
            StoreCode = code,
            StoreName = code,
            IsActive = isActive,
            IsDeleted = false,
        };
        await _db.Insertable(store).ExecuteCommandAsync();
        return store;
    }

    private async Task<int> SeedDeviceAsync(
        string hardwareId,
        string deviceCode,
        string storeCode,
        string system = "AndroidTablet",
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

    // 平板公开包的 AppKey 是 pos-ipad；Mobile 用例传 mobile。
    private async Task SeedPublicBuildAsync(string appBuildVersion, string appKey = "pos-ipad")
    {
        var id = $"eas-{Guid.NewGuid():N}";
        await _db.Insertable(
                new MobileAppBuild
                {
                    Id = Guid.NewGuid(),
                    AppKey = appKey,
                    EasBuildId = id,
                    AccountName = "hb",
                    ProjectName = "hb-pos-ipad",
                    Platform = "android",
                    Status = "finished",
                    BuildProfile = "production",
                    AppVersion = "0.2.0",
                    AppBuildVersion = appBuildVersion,
                    ArtifactUrl = $"https://expo.dev/artifacts/{id}.apk",
                    CosArtifactUrl = $"https://downloads.example/{id}.apk",
                    CosMirrorStatus = MobileAppBuildService.CosMirrorStatusSucceeded,
                    ArtifactSha256 = new string('a', 64),
                    ArtifactSize = 4096,
                    CompletedAt = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc),
                    ReceivedAt = DateTime.UtcNow,
                }
            )
            .ExecuteCommandAsync();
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
}
