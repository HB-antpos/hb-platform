using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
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
/// WPF 收银端额外推送规则：匹配顺序（机器规则 → 分店规则 → 默认策略）、范围冲突、降级确认、影响预览和命中统计。
/// </summary>
public sealed class WpfUpdateRuleTests : IDisposable
{
    private readonly string _mainDbPath = Path.Combine(Path.GetTempPath(), $"wpf-rule-main-{Guid.NewGuid():N}.db");
    private readonly string _posmDbPath = Path.Combine(Path.GetTempPath(), $"wpf-rule-posm-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _mainDb;
    private readonly ISqlSugarClient _posmDb;
    private readonly WpfAppReleaseService _releaseService;
    private readonly WpfAppReleaseTargetingService _service;

    public WpfUpdateRuleTests()
    {
        _mainDb = CreateSqliteClient(_mainDbPath);
        _posmDb = CreateSqliteClient(_posmDbPath);
        _mainDb.CodeFirst.InitTables<WpfAppRelease, WpfUpdatePolicy, WpfUpdatePolicyTarget, Store>();
        _mainDb.CodeFirst.InitTables<WpfUpdateRule, WpfUpdateRuleTarget>();
        _posmDb.CodeFirst.InitTables<POSM_设备注册信息表>();
        _releaseService = new WpfAppReleaseService(_mainDb, NullLogger<WpfAppReleaseService>.Instance, posmDb: _posmDb);
        _service = new WpfAppReleaseTargetingService(
            _releaseService,
            CreateContext<SqlSugarContext>(_mainDb),
            CreateContext<POSMSqlSugarContext>(_posmDb)
        );
    }

    [Fact]
    public async Task 检查更新_机器规则优先于分店规则_分店规则优先于默认策略_删掉规则后退回下一级()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0", "1.3.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI");
        await AddDeviceAsync("hw-bri-2", "BRI");
        await AddDeviceAsync("hw-syd-1", "SYD");
        await SetDefaultPolicyAsync("1.1.0");
        var storeRule = await SaveRuleAsync(StoreRule("Brisbane 试点", "1.2.0", "store-BRI"));
        var deviceRule = await SaveRuleAsync(DeviceRule("钉住一台", "1.3.0", pinned));

        Assert.Equal("1.3.0", await TargetVersionAsync("hw-bri-1"));
        Assert.Equal("1.2.0", await TargetVersionAsync("hw-bri-2"));
        Assert.Equal("1.1.0", await TargetVersionAsync("hw-syd-1"));
        // 身份缺失或授权码不对的请求认不出是哪台机器，只能按默认策略走，不会碰到任何规则。
        var anonymous = await _service.CheckUpdateAsync("production", "1.0.0", null, null);
        var wrongAuth = await _service.CheckUpdateAsync("production", "1.0.0", "hw-bri-1", "wrong");
        Assert.Equal("1.1.0", anonymous.Data!.TargetVersion);
        Assert.Equal("1.1.0", wrongAuth.Data!.TargetVersion);

        Assert.True((await _service.DeleteRuleAsync("production", deviceRule.Id, false, "admin")).Success);
        Assert.Equal("1.2.0", await TargetVersionAsync("hw-bri-1"));
        Assert.True((await _service.DeleteRuleAsync("production", storeRule.Id, false, "admin")).Success);
        Assert.Equal("1.1.0", await TargetVersionAsync("hw-bri-1"));
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRuleTarget>().ToListAsync());
    }

    [Fact]
    public async Task 检查更新_规则带自己的最低支持版本和强制开关_安装包取规则的目标版本()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        var device = await AddDeviceAsync("hw-bri-1", "BRI");
        await SetDefaultPolicyAsync("1.1.0");
        await SaveRuleAsync(DeviceRule("强制到 1.2.0", "1.2.0", device, minimum: "1.1.0"));

        var belowMinimum = await _service.CheckUpdateAsync("production", "1.0.0", "hw-bri-1", "auth-hw-bri-1");
        var atMinimum = await _service.CheckUpdateAsync("production", "1.1.0", "hw-bri-1", "auth-hw-bri-1");
        var onTarget = await _service.CheckUpdateAsync("production", "1.2.0", "hw-bri-1", "auth-hw-bri-1");

        Assert.True(belowMinimum.Data!.UpdateAvailable);
        Assert.True(belowMinimum.Data.ForceUpdate);
        Assert.Equal("1.1.0", belowMinimum.Data.MinimumSupportedVersion);
        Assert.Equal("https://example.test/wpf/hbpos-1.2.0.exe", belowMinimum.Data.DownloadUrl);
        Assert.True(atMinimum.Data!.UpdateAvailable);
        Assert.False(atMinimum.Data.ForceUpdate);
        Assert.False(onTarget.Data!.UpdateAvailable);
        Assert.Null(onTarget.Data.DownloadUrl);
    }

    [Fact]
    public async Task 检查更新_默认策略只放量到别的分店时_命中规则的机器照样更新_其余机器不更新()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI");
        await AddDeviceAsync("hw-bri-2", "BRI");
        await SetDefaultPolicyAsync("1.1.0", scope: "stores", storeGuids: ["store-SYD"]);
        await SaveRuleAsync(DeviceRule("单台试装", "1.2.0", pinned));

        Assert.Equal("1.2.0", await TargetVersionAsync("hw-bri-1"));
        var outside = await _service.CheckUpdateAsync("production", "1.0.0", "hw-bri-2", "auth-hw-bri-2");
        Assert.False(outside.Data!.UpdateAvailable);
        Assert.Null(outside.Data.TargetVersion);
    }

    [Fact]
    public async Task 保存规则_同一家分店或同一台机器已在别的规则里时拒绝并指出是哪条_改自己不算冲突()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var device = await AddDeviceAsync("hw-bri-1", "BRI");
        var storeRule = await SaveRuleAsync(StoreRule("Brisbane 试点", "1.1.0", "store-BRI"));
        var deviceRule = await SaveRuleAsync(DeviceRule("钉住一台", "1.2.0", device));

        var storeConflict = await _service.SaveRuleAsync(
            "production", null, StoreRule("另一条", "1.2.0", "STORE-bri", "store-SYD"), "admin");
        var deviceConflict = await _service.SaveRuleAsync(
            "production", null, DeviceRule("另一条", "1.1.0", device), "admin");

        Assert.Equal("WPF_RULE_TARGET_CONFLICT", storeConflict.Code);
        var storeDetail = Assert.Single(Assert.IsType<List<WpfUpdateRuleTargetConflictDto>>(storeConflict.Details));
        Assert.Equal("store-BRI", storeDetail.StoreGuid);
        Assert.Equal("Brisbane 试点", storeDetail.RuleName);
        Assert.Equal("WPF_RULE_TARGET_CONFLICT", deviceConflict.Code);
        var deviceDetail = Assert.Single(Assert.IsType<List<WpfUpdateRuleTargetConflictDto>>(deviceConflict.Details));
        Assert.Equal(device, deviceDetail.DeviceRegistrationId);
        Assert.Equal(deviceRule.Id, deviceDetail.RuleId);
        Assert.Equal(2, await _mainDb.Queryable<WpfUpdateRule>().CountAsync());

        // 改自己这条：保留原来的分店再加一家，不算和自己冲突；目标名单整体替换。
        var updated = await _service.SaveRuleAsync(
            "production", storeRule.Id, StoreRule("Brisbane + Sydney", "1.2.0", "store-BRI", "store-SYD"), "admin2");
        Assert.True(updated.Success);
        Assert.Equal("Brisbane + Sydney", updated.Data!.Name);
        Assert.Equal(new[] { "store-BRI", "store-SYD" }, updated.Data.TargetStoreGuids.OrderBy(guid => guid).ToArray());
        Assert.Equal(
            2,
            await _mainDb.Queryable<WpfUpdateRuleTarget>().Where(target => target.RuleId == storeRule.Id).CountAsync());
        var stored = await _mainDb.Queryable<WpfUpdateRule>().FirstAsync(rule => rule.Id == storeRule.Id);
        Assert.Equal("admin", stored.CreatedBy);
        Assert.Equal("admin2", stored.UpdatedBy);

        // 另一个渠道互不影响：同一家分店可以在 preview 渠道另有一条规则。
        await SeedChannelReleasesAsync("preview", "1.0.0", "1.2.0");
        var previewRule = await _service.SaveRuleAsync(
            "preview", null, StoreRule("预览渠道", "1.2.0", "store-BRI"), "admin");
        Assert.True(previewRule.Success);
    }

    [Fact]
    public async Task 保存规则_有机器会被降级时必须确认_返回的名单就是会降级的机器_确认后收银机拿到回退包()
    {
        await SeedReleasesAsync("1.0.0", "1.2.0", "1.3.0");
        await AddStoreAsync("BRI");
        var ahead = await AddDeviceAsync("hw-bri-1", "BRI", appVersion: "1.3.0");
        await AddDeviceAsync("hw-bri-2", "BRI", appVersion: "1.0.0");
        await AddDeviceAsync("hw-bri-3", "BRI");
        await SetDefaultPolicyAsync("1.3.0");
        var request = StoreRule("退回 1.2.0", "1.2.0", "store-BRI");

        var blocked = await _service.SaveRuleAsync("production", null, request, "admin");

        Assert.False(blocked.Success);
        Assert.Equal("WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED", blocked.Code);
        var impact = Assert.IsType<WpfUpdateRuleImpactDto>(blocked.Details);
        Assert.Equal(1, impact.DowngradeCount);
        Assert.Equal(1, impact.UpgradeCount);
        Assert.Equal(1, impact.UnreportedCount);
        // 降级的排在最前面；没上报过版本的机器判断不了升降级，只计数、不进名单。
        Assert.Equal(new[] { "downgrade", "upgrade" }, impact.Items.Select(item => item.Change).ToArray());
        var downgraded = impact.Items[0];
        Assert.Equal(ahead, downgraded.DeviceRegistrationId);
        Assert.Equal("1.3.0", downgraded.CurrentVersion);
        Assert.Equal("default", downgraded.BeforeSource);
        Assert.Equal("1.3.0", downgraded.BeforeTargetVersion);
        Assert.Equal("rule", downgraded.AfterSource);
        Assert.Equal("退回 1.2.0", downgraded.AfterRuleName);
        Assert.Equal("1.2.0", downgraded.AfterTargetVersion);
        Assert.Equal("Store BRI", downgraded.StoreName);
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());

        request.DowngradeConfirmed = true;
        Assert.True((await _service.SaveRuleAsync("production", null, request, "admin")).Success);
        var check = await _service.CheckUpdateAsync("production", "1.3.0", "hw-bri-1", "auth-hw-bri-1");
        Assert.True(check.Data!.UpdateAvailable);
        Assert.True(check.Data.IsRollback);
        Assert.Equal("1.2.0", check.Data.TargetVersion);
    }

    [Fact]
    public async Task 删除规则_机器会降回更低的默认版本时必须确认_不确认什么都不删()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.3.0");
        await AddStoreAsync("BRI");
        var device = await AddDeviceAsync("hw-bri-1", "BRI", appVersion: "1.3.0");
        await SetDefaultPolicyAsync("1.1.0");
        var rule = await SaveRuleAsync(DeviceRule("钉在 1.3.0", "1.3.0", device));

        var blocked = await _service.DeleteRuleAsync("production", rule.Id, false, "admin");

        Assert.Equal("WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED", blocked.Code);
        var impact = Assert.IsType<WpfUpdateRuleImpactDto>(blocked.Details);
        var item = Assert.Single(impact.Items);
        Assert.Equal("downgrade", item.Change);
        Assert.Equal("rule", item.BeforeSource);
        Assert.Equal("default", item.AfterSource);
        Assert.Equal("1.1.0", item.AfterTargetVersion);
        Assert.Single(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());

        var missing = await _service.DeleteRuleAsync("production", Guid.NewGuid(), true, "admin");
        var wrongChannel = await _service.DeleteRuleAsync("preview", rule.Id, true, "admin");
        Assert.Equal("WPF_RULE_NOT_FOUND", missing.Code);
        Assert.Equal("WPF_RULE_NOT_FOUND", wrongChannel.Code);

        Assert.True((await _service.DeleteRuleAsync("production", rule.Id, true, "admin")).Success);
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRuleTarget>().ToListAsync());
    }

    [Fact]
    public async Task 保存规则_名称版本范围和目标逐项校验_不合格的一条都不落库()
    {
        await SeedReleasesAsync("1.0.0", "1.2.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("OLD", isActive: false);
        var device = await AddDeviceAsync("hw-bri-1", "BRI");
        var disabled = await AddDeviceAsync("hw-bri-off", "BRI", status: DeviceStatus.禁用);

        async Task<string?> CodeAsync(Action<WpfUpdateRuleRequest> mutate)
        {
            var request = StoreRule("规则", "1.2.0", "store-BRI");
            mutate(request);
            return (await _service.SaveRuleAsync("production", null, request, "admin")).Code;
        }

        Assert.Equal("WPF_RULE_NAME_REQUIRED", await CodeAsync(r => r.Name = "  "));
        Assert.Equal("WPF_RULE_NAME_TOO_LONG", await CodeAsync(r => r.Name = new string('规', 101)));
        Assert.Equal("INVALID_VERSION", await CodeAsync(r => r.TargetVersion = "abc"));
        Assert.Equal("MINIMUM_SUPPORTED_VERSION_REQUIRED", await CodeAsync(r => r.MinimumSupportedVersion = ""));
        Assert.Equal("INVALID_VERSION_RANGE", await CodeAsync(r =>
        {
            r.TargetVersion = "1.0.0";
            r.MinimumSupportedVersion = "1.2.0";
        }));
        // 「全部机器」只属于默认策略。
        Assert.Equal("WPF_RULE_SCOPE_INVALID", await CodeAsync(r => r.TargetScope = "all"));
        Assert.Equal("TARGET_STORES_REQUIRED", await CodeAsync(r => r.TargetStoreGuids = []));
        Assert.Equal("TARGET_STORES_INVALID", await CodeAsync(r => r.TargetStoreGuids = ["store-OLD"]));
        Assert.Equal("TARGET_DEVICES_REQUIRED", await CodeAsync(r => r.TargetScope = "devices"));
        Assert.Equal("TARGET_DEVICES_INVALID", await CodeAsync(r =>
        {
            r.TargetScope = "devices";
            r.TargetDeviceRegistrationIds = [device, disabled];
        }));
        Assert.Equal("TARGET_RELEASE_NOT_FOUND", await CodeAsync(r => r.TargetVersion = "1.9.0"));
        Assert.Equal("MINIMUM_SUPPORTED_RELEASE_NOT_FOUND", await CodeAsync(r => r.MinimumSupportedVersion = "1.1.0"));
        var missing = await _service.SaveRuleAsync(
            "production", Guid.NewGuid(), StoreRule("规则", "1.2.0", "store-BRI"), "admin");
        Assert.Equal("WPF_RULE_NOT_FOUND", missing.Code);

        Assert.Empty(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRuleTarget>().ToListAsync());
    }

    [Fact]
    public async Task 预览影响_只读不写库_只列出结果有变化的机器_改规则时按改之后的范围算()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var bri = await AddDeviceAsync("hw-bri-1", "BRI", appVersion: "1.1.0");
        var syd = await AddDeviceAsync("hw-syd-1", "SYD", appVersion: "1.1.0");
        await SetDefaultPolicyAsync("1.1.0");

        var create = await _service.PreviewRuleImpactAsync("production", new WpfUpdateRuleImpactRequest
        {
            Action = "save",
            Rule = StoreRule("Brisbane 试点", "1.2.0", "store-BRI"),
        });
        var createItem = Assert.Single(create.Data!.Items);
        Assert.Equal(bri, createItem.DeviceRegistrationId);
        Assert.Equal("upgrade", createItem.Change);
        Assert.Equal(1, create.Data.UpgradeCount);
        Assert.Empty(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());

        var rule = await SaveRuleAsync(StoreRule("Brisbane 试点", "1.2.0", "store-BRI"));
        await SetAppVersionAsync(bri, "1.2.0");
        // 把这条规则从 Brisbane 换到 Sydney：Brisbane 那台退回默认（降级），Sydney 那台升级。
        var move = await _service.PreviewRuleImpactAsync("production", new WpfUpdateRuleImpactRequest
        {
            Action = "save",
            RuleId = rule.Id,
            Rule = StoreRule("Brisbane 试点", "1.2.0", "store-SYD"),
        });
        Assert.Equal(1, move.Data!.DowngradeCount);
        Assert.Equal(1, move.Data.UpgradeCount);
        Assert.Equal(new[] { bri, syd }, move.Data.Items.Select(item => item.DeviceRegistrationId).ToArray());
        // 同一条规则只改名字和强制开关：没有机器的结果变化。
        var rename = await _service.PreviewRuleImpactAsync("production", new WpfUpdateRuleImpactRequest
        {
            Action = "save",
            RuleId = rule.Id,
            Rule = StoreRule("改个名字", "1.2.0", "store-BRI"),
        });
        Assert.Empty(rename.Data!.Items);

        var delete = await _service.PreviewRuleImpactAsync("production", new WpfUpdateRuleImpactRequest
        {
            Action = "delete",
            RuleId = rule.Id,
        });
        Assert.Equal("downgrade", Assert.Single(delete.Data!.Items).Change);
        var invalid = await _service.PreviewRuleImpactAsync(
            "production", new WpfUpdateRuleImpactRequest { Action = "save" });
        Assert.Equal("WPF_RULE_IMPACT_ACTION_INVALID", invalid.Code);
        Assert.Single(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());
    }

    [Fact]
    public async Task 预览影响_默认策略没覆盖到的机器删掉规则后不再推送_单独计数()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var device = await AddDeviceAsync("hw-bri-1", "BRI", appVersion: "1.2.0");
        await SetDefaultPolicyAsync("1.1.0", scope: "stores", storeGuids: ["store-SYD"]);
        var rule = await SaveRuleAsync(DeviceRule("单台试装", "1.2.0", device));

        var impact = (await _service.PreviewRuleImpactAsync("production", new WpfUpdateRuleImpactRequest
        {
            Action = "delete",
            RuleId = rule.Id,
        })).Data!;

        var item = Assert.Single(impact.Items);
        Assert.Equal("notTargeted", item.Change);
        Assert.Equal("none", item.AfterSource);
        Assert.Null(item.AfterTargetVersion);
        Assert.Equal(1, impact.NotTargetedCount);
        Assert.Equal(0, impact.DowngradeCount);
        // 不再推送不是降级：机器停在当前版本，删除不需要确认。
        Assert.True((await _service.DeleteRuleAsync("production", rule.Id, false, "admin")).Success);
    }

    [Fact]
    public async Task 规则列表_按匹配顺序排_带目标摘要和每条规则及默认策略的命中统计_不泄露硬件识别码()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0", "1.3.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI", appVersion: "1.3.0");
        await AddDeviceAsync("hw-bri-2", "BRI", appVersion: "1.0.0");
        await AddDeviceAsync("hw-bri-3", "BRI", appVersion: "1.2.0");
        await AddDeviceAsync("hw-bri-4", "BRI");
        await AddDeviceAsync("hw-syd-1", "SYD", appVersion: "1.1.0");
        await AddDeviceAsync("hw-syd-2", "SYD", appVersion: "1.2.0");
        // 禁用的机器、同一硬件的旧登记都不算可推送的机器。
        await AddDeviceAsync("hw-syd-off", "SYD", appVersion: "1.0.0", status: DeviceStatus.禁用);
        await SetDefaultPolicyAsync("1.1.0");
        // 先建分店规则、后建机器规则，列表仍按匹配顺序把机器规则排在前面。
        // 那台已经是 1.3.0 的机器落进 1.2.0 的分店规则算降级，要确认才能存。
        var storeRuleRequest = StoreRule("Brisbane 试点", "1.2.0", "store-BRI");
        storeRuleRequest.DowngradeConfirmed = true;
        await SaveRuleAsync(storeRuleRequest);
        await SaveRuleAsync(DeviceRule("钉住一台", "1.3.0", pinned));

        var result = await _service.GetRulesAsync("production");

        Assert.True(result.Success);
        Assert.Equal(new[] { "钉住一台", "Brisbane 试点" }, result.Data!.Rules.Select(rule => rule.Name).ToArray());
        var deviceRule = result.Data.Rules[0];
        Assert.Equal("devices", deviceRule.TargetScope);
        Assert.Equal(new[] { pinned }, deviceRule.TargetDeviceRegistrationIds.ToArray());
        Assert.Equal("POS-bri-1", Assert.Single(deviceRule.TargetDeviceSummaries).SystemDeviceNumber);
        Assert.Equal(1, deviceRule.Stats!.Total);
        Assert.Equal(1, deviceRule.Stats.Latest);
        var storeRule = result.Data.Rules[1];
        Assert.Equal("Store BRI", Assert.Single(storeRule.TargetStoreSummaries).StoreName);
        // Brisbane 剩下三台：一台待升级、一台已到位、一台没上报；被机器规则钉走的那台不算在这里。
        Assert.Equal(3, storeRule.Stats!.Total);
        Assert.Equal(1, storeRule.Stats.Behind);
        Assert.Equal(1, storeRule.Stats.Latest);
        Assert.Equal(1, storeRule.Stats.Unreported);
        Assert.Equal(2, result.Data.DefaultPolicyStats!.Total);
        Assert.Equal(1, result.Data.DefaultPolicyStats.Latest);
        Assert.Equal(1, result.Data.DefaultPolicyStats.Ahead);
        Assert.Equal(0, result.Data.NotTargetedCount);
        var json = System.Text.Json.JsonSerializer.Serialize(result.Data);
        Assert.DoesNotContain("hw-bri-1", json);
        Assert.DoesNotContain("auth-", json);
        Assert.Empty((await _service.GetRulesAsync("preview")).Data!.Rules);
    }

    [Fact]
    public async Task 禁用版本_被规则当作目标版本或最低支持版本时拒绝_删掉规则后才能禁用()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0");
        await AddStoreAsync("BRI");
        await SetDefaultPolicyAsync("1.1.0", minimum: "1.1.0");
        var rule = await SaveRuleAsync(StoreRule("Brisbane 试点", "1.2.0", "store-BRI"));
        var releases = await _mainDb.Queryable<WpfAppRelease>().ToListAsync();
        var target = releases.Single(release => release.Version == "1.2.0");
        var minimum = releases.Single(release => release.Version == "1.0.0");
        var disable = new WpfAppReleaseUpdateRequest { IsActive = false };

        var targetResult = await _releaseService.UpdateReleaseAsync(target.Id, disable, "admin");
        var minimumResult = await _releaseService.UpdateReleaseAsync(minimum.Id, disable, "admin");

        Assert.Equal("WPF_RELEASE_REFERENCED_BY_RULE", targetResult.Code);
        Assert.Equal(new[] { "Brisbane 试点" }, Assert.IsType<List<string>>(targetResult.Details).ToArray());
        Assert.Equal("WPF_RELEASE_REFERENCED_BY_RULE", minimumResult.Code);
        Assert.True((await _mainDb.Queryable<WpfAppRelease>().FirstAsync(release => release.Id == target.Id)).IsActive);

        Assert.True((await _service.DeleteRuleAsync("production", rule.Id, false, "admin")).Success);
        Assert.True((await _releaseService.UpdateReleaseAsync(target.Id, disable, "admin")).Success);
    }

    [Fact]
    public async Task 设备列表_每台机器按自己命中的规则显示目标版本和版本状态_和更新检查的结果一致()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0", "1.3.0");
        await AddStoreAsync("BRI");
        await AddStoreAsync("SYD");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI");
        var bri = await AddDeviceAsync("hw-bri-2", "BRI");
        var syd = await AddDeviceAsync("hw-syd-1", "SYD");
        await SetDefaultPolicyAsync("1.1.0");
        await SaveRuleAsync(StoreRule("Brisbane 试点", "1.2.0", "STORE-bri"));
        await SaveRuleAsync(DeviceRule("钉住一台", "1.3.0", pinned));
        var devices = new List<DeviceListItemDto>
        {
            new() { Id = pinned, StoreCode = "BRI", DeviceType = "POS", DeviceSystem = "Windows", AppVersion = "1.2.0" },
            new() { Id = bri, StoreCode = " bri ", DeviceType = "POS", DeviceSystem = "Windows", AppVersion = "1.2.0" },
            new() { Id = syd, StoreCode = "SYD", DeviceType = "POS", DeviceSystem = "Windows", AppVersion = "1.2.0" },
            new() { Id = 9001, StoreCode = "BRI", DeviceType = "PDA", DeviceSystem = "Android", AppVersion = "1.0.0" },
        };

        var snapshot = await _releaseService.GetPolicyTargetSnapshotAsync();
        DeviceVersionStateResolver.Annotate(devices, snapshot);

        Assert.Equal(new string?[] { "1.3.0", "1.2.0", "1.1.0", null }, devices.Select(d => d.TargetAppVersion).ToArray());
        Assert.Equal(
            new string?[]
            {
                DeviceVersionStateNames.Behind,
                DeviceVersionStateNames.Latest,
                DeviceVersionStateNames.Ahead,
                null,
            },
            devices.Select(d => d.VersionState).ToArray());
        Assert.Equal("1.3.0", await TargetVersionAsync("hw-bri-1"));
        Assert.Equal("1.2.0", await TargetVersionAsync("hw-bri-2"));
        Assert.Equal("1.1.0", await TargetVersionAsync("hw-syd-1"));
        // 汇总里的目标版本仍是默认策略的版本，老页面读到的含义不变。
        Assert.Equal("1.1.0", DeviceVersionStateResolver.BuildSummary(devices, snapshot).TargetVersion);
    }

    [Fact]
    public async Task 设备列表_没有默认策略只有规则时_规则外的机器算未放量_没有规则时和以前一样()
    {
        await SeedReleasesAsync("1.0.0", "1.2.0");
        await AddStoreAsync("BRI");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI");
        Assert.Null(await _releaseService.GetPolicyTargetSnapshotAsync());

        await SaveRuleAsync(DeviceRule("单台试装", "1.2.0", pinned));
        var snapshot = await _releaseService.GetPolicyTargetSnapshotAsync();

        Assert.NotNull(snapshot);
        Assert.False(snapshot!.HasDefaultPolicy);
        Assert.Equal(DeviceVersionStateNames.Behind, DeviceVersionStateResolver.Resolve(snapshot, "POS", "Windows", pinned, "BRI", "1.0.0"));
        Assert.Equal(DeviceVersionStateNames.NotTargeted, DeviceVersionStateResolver.Resolve(snapshot, "POS", "Windows", 9002, "BRI", "1.0.0"));
        Assert.Null(DeviceVersionStateResolver.BuildSummary(Array.Empty<DeviceListItemDto>(), snapshot).TargetVersion);
        // 没被规则命中、也没有默认策略的机器检查更新时照旧「无更新」。
        var check = await _service.CheckUpdateAsync("production", "1.0.0", null, null);
        Assert.False(check.Data!.UpdateAvailable);
    }

    [Fact]
    public async Task 默认策略接口_照旧保存_不动额外规则_规则命中的机器不受默认版本变化影响()
    {
        await SeedReleasesAsync("1.0.0", "1.1.0", "1.2.0", "1.3.0");
        await AddStoreAsync("BRI");
        var pinned = await AddDeviceAsync("hw-bri-1", "BRI");
        await AddDeviceAsync("hw-bri-2", "BRI");
        await SetDefaultPolicyAsync("1.1.0");
        await SaveRuleAsync(DeviceRule("钉在 1.2.0", "1.2.0", pinned));

        await SetDefaultPolicyAsync("1.3.0");

        Assert.Single(await _mainDb.Queryable<WpfUpdateRule>().ToListAsync());
        Assert.Equal("1.2.0", await TargetVersionAsync("hw-bri-1"));
        Assert.Equal("1.3.0", await TargetVersionAsync("hw-bri-2"));
    }

    private static WpfUpdateRuleRequest StoreRule(
        string name,
        string targetVersion,
        params string[] storeGuids
    )
    {
        return new WpfUpdateRuleRequest
        {
            Name = name,
            TargetVersion = targetVersion,
            MinimumSupportedVersion = "1.0.0",
            TargetScope = "stores",
            TargetStoreGuids = storeGuids.ToList(),
        };
    }

    private static WpfUpdateRuleRequest DeviceRule(
        string name,
        string targetVersion,
        int deviceId,
        string minimum = "1.0.0"
    )
    {
        return new WpfUpdateRuleRequest
        {
            Name = name,
            TargetVersion = targetVersion,
            MinimumSupportedVersion = minimum,
            TargetScope = "devices",
            TargetDeviceRegistrationIds = [deviceId],
        };
    }

    private async Task<WpfUpdateRuleDto> SaveRuleAsync(WpfUpdateRuleRequest request)
    {
        var result = await _service.SaveRuleAsync("production", null, request, "admin");
        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        return result.Data!;
    }

    private async Task SetDefaultPolicyAsync(
        string targetVersion,
        string scope = "all",
        List<string>? storeGuids = null,
        string minimum = "1.0.0"
    )
    {
        var result = await _service.SetPolicyAsync(
            new WpfUpdatePolicyRequest
            {
                Channel = "production",
                TargetVersion = targetVersion,
                MinimumSupportedVersion = minimum,
                TargetScope = scope,
                TargetStoreGuids = storeGuids ?? new List<string>(),
                RollbackConfirmed = true,
            },
            "admin"
        );
        Assert.True(result.Success, $"{result.Code}: {result.Message}");
    }

    /// <summary>以 1.0.0 的机器身份检查更新，返回它被推到的目标版本。</summary>
    private async Task<string?> TargetVersionAsync(string hardwareId)
    {
        var result = await _service.CheckUpdateAsync("production", "1.0.0", hardwareId, $"auth-{hardwareId}");
        Assert.True(result.Success, $"{result.Code}: {result.Message}");
        Assert.True(result.Data!.UpdateAvailable);
        return result.Data.TargetVersion;
    }

    private Task SeedReleasesAsync(params string[] versions)
    {
        return SeedChannelReleasesAsync("production", versions);
    }

    // 单独起名：和上面的重载同名时，SeedReleasesAsync("1.0.0", "1.1.0") 会把第一个版本号当成渠道。
    private async Task SeedChannelReleasesAsync(string channel, params string[] versions)
    {
        foreach (var version in versions)
        {
            var result = await _releaseService.CreateReleaseAsync(
                new WpfAppReleaseCreateRequest
                {
                    Channel = channel,
                    Version = version,
                    FileName = $"hbpos-{version}.exe",
                    FileSize = 100,
                    Sha256 = new string('a', 64),
                    DownloadUrl = $"https://example.test/wpf/hbpos-{version}.exe",
                    InstallerType = "exe",
                },
                "tester"
            );
            Assert.True(result.Success, $"{result.Code}: {result.Message}");
        }
    }

    private async Task AddStoreAsync(string storeCode, bool isActive = true)
    {
        await _mainDb.Insertable(new Store
        {
            StoreGUID = $"store-{storeCode}",
            StoreCode = storeCode,
            StoreName = $"Store {storeCode}",
            IsActive = isActive,
            CreatedAt = DateTime.UtcNow,
        }).ExecuteCommandAsync();
    }

    private async Task<int> AddDeviceAsync(
        string hardwareId,
        string storeCode,
        string? appVersion = null,
        DeviceStatus status = DeviceStatus.启用
    )
    {
        return await _posmDb.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = hardwareId,
            // 机器编号故意不带硬件识别码，这样才能断言接口没有把硬件识别码带出去。
            系统设备编号 = $"POS-{hardwareId.Replace("hw-", string.Empty)}",
            分店代码 = storeCode,
            设备类型 = "POS",
            设备系统 = "Windows",
            设备状态 = (int)status,
            设备授权码 = $"auth-{hardwareId}",
            应用版本 = appVersion,
            创建时间 = DateTime.UtcNow,
        }).ExecuteReturnIdentityAsync();
    }

    private async Task SetAppVersionAsync(int deviceId, string appVersion)
    {
        await _posmDb.Updateable<POSM_设备注册信息表>()
            .SetColumns(device => device.应用版本 == appVersion)
            .Where(device => device.ID == deviceId)
            .ExecuteCommandAsync();
    }

    private static ISqlSugarClient CreateSqliteClient(string path)
    {
        return new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"DataSource={path}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
    }

    private static TContext CreateContext<TContext>(ISqlSugarClient db)
        where TContext : class
    {
        var context = (TContext)RuntimeHelpers.GetUninitializedObject(typeof(TContext));
        typeof(TContext)
            .GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, db);
        return context;
    }

    public void Dispose()
    {
        _mainDb.Dispose();
        _posmDb.Dispose();
        if (File.Exists(_mainDbPath))
        {
            File.Delete(_mainDbPath);
        }

        if (File.Exists(_posmDbPath))
        {
            File.Delete(_posmDbPath);
        }
    }
}
