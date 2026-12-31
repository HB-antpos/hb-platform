using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>店长授予、改期限、收回临时权限，以及各种不该授出去的情况。</summary>
public sealed class TemporaryAccessGrantServiceTests : IDisposable
{
    private readonly TemporaryAccessTestHost _host = new();

    public TemporaryAccessGrantServiceTests()
    {
        _host.AddUser("manager", "Mary Manager");
        _host.Main.Insertable(new UserStore
        {
            UserStoreGUID = "manager-1002",
            UserGUID = "manager",
            StoreGUID = "s-1002",
            IsPrimary = true,
        }).ExecuteCommand();
        AddRole("role-manager", "StoreManager", 50, "manager");
        AddRole("role-staff", "StoreStaff", 10, "staff");
        AddPermission("role-manager", Permissions.StoreProducts.View);
        AddPermission("role-manager", Permissions.StorePacking.Use);
    }

    [Fact]
    public async Task 不传日期是仅今天_设了日期到那天为止_记下谁授的()
    {
        var today = await Service().GrantAsync("staff", "product-query", Request());
        Assert.True(today.Success, today.Message);
        Assert.Equal("2026-12-07", today.Data!.StoreToday);
        var grant = Feature(today, "product-query").Grant!;
        Assert.Equal("2026-12-07", grant.ExpiresOn);
        Assert.True(grant.ExpiresToday);
        Assert.Equal("Mary Manager", grant.GrantedByName);
        Assert.Equal(TemporaryAccessStatuses.WaitingClockIn, grant.Status);
        Assert.Null(Feature(today, "packing").Grant);

        _host.AddPunch("ClockIn", "09:00");
        var dated = await Service().GrantAsync("staff", "packing", Request("2026-12-20"));
        Assert.Equal("2026-12-20", Feature(dated, "packing").Grant!.ExpiresOn);
        Assert.False(Feature(dated, "packing").Grant!.ExpiresToday);
        Assert.Equal(TemporaryAccessStatuses.Active, Feature(dated, "packing").Grant!.Status);
    }

    [Fact]
    public async Task 改期限_收回旧授权再新建一条_历史留着()
    {
        await Service().GrantAsync("staff", "packing", Request("2026-12-20"));
        var changed = await Service().GrantAsync("staff", "packing", Request());

        Assert.Equal("2026-12-07", Feature(changed, "packing").Grant!.ExpiresOn);
        var rows = await _host.Main.Queryable<TemporaryAccessGrant>().ToListAsync();
        Assert.Equal(2, rows.Count);
        var revoked = Assert.Single(rows, row => row.RevokedAtUtc != null);
        Assert.Equal(new DateTime(2026, 12, 20), revoked.ExpiresOn);
        Assert.Equal("manager", revoked.RevokedByUserGuid);
    }

    [Fact]
    public async Task 收回立即生效_重复收回也成功_已过期的记录不动()
    {
        _host.AddGrant("packing", validFrom: "2026-12-01", expiresOn: "2026-12-02");
        await Service().GrantAsync("staff", "packing", Request("2026-12-20"));
        _host.AddPunch("ClockIn", "09:00");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        var revoked = await Service().RevokeAsync("staff", "packing", "1002");
        Assert.True(revoked.Success);
        Assert.Null(Feature(revoked, "packing").Grant);
        Assert.Empty(await _host.Service().GetItemsAsync("staff"));
        Assert.True((await Service().RevokeAsync("staff", "packing", "1002")).Success);

        var expired = await _host.Main.Queryable<TemporaryAccessGrant>()
            .SingleAsync(row => row.ValidFrom == new DateTime(2026, 12, 1));
        Assert.Null(expired.RevokedAtUtc);
    }

    [Theory]
    [InlineData("2026-12-06")]
    [InlineData("2027-12-08")]
    [InlineData("07/12/2026")]
    public async Task 到期日期早于今天_超过一年_格式不对_都拒绝(string expiresOn)
    {
        var result = await Service().GrantAsync("staff", "packing", Request(expiresOn));

        Assert.False(result.Success);
        Assert.Equal("TEMPORARY_ACCESS_EXPIRY_INVALID", result.ErrorCode);
        Assert.Equal(0, await _host.Main.Queryable<TemporaryAccessGrant>().CountAsync());
    }

    [Fact]
    public async Task 店长自己没有的功能授不出去_清单外的功能授不出去()
    {
        var state = await Service().GetAsync("staff", "1002");
        Assert.True(Feature(state, "packing").CanGrant);
        Assert.False(Feature(state, "price-updates").CanGrant);

        Assert.Equal(
            "TEMPORARY_ACCESS_FEATURE_NOT_OWNED",
            (await Service().GrantAsync("staff", "price-updates", Request())).ErrorCode);
        Assert.Equal(
            "TEMPORARY_ACCESS_FEATURE_INVALID",
            (await Service().GrantAsync("staff", "reports", Request())).ErrorCode);
        Assert.Equal(0, await _host.Main.Queryable<TemporaryAccessGrant>().CountAsync());
    }

    [Fact]
    public async Task 别的分店_授给自己_授给别的店长_不在这家店的人_都拒绝()
    {
        _host.AddUser("manager-2", "Other Manager", "s-1002");
        AddUserRole("role-manager", "manager-2");
        _host.AddUser("outsider", "Outsider", "s-1003");
        AddUserRole("role-staff", "outsider");

        Assert.Equal("STORE_SCOPE_DENIED", (await Service().GrantAsync("staff", "packing", Request(storeCode: "1003"))).ErrorCode);
        Assert.Equal("STORE_NOT_FOUND", (await Service().GrantAsync("staff", "packing", Request(storeCode: "9999"))).ErrorCode);
        Assert.Equal("SELF_ACCESS_MANAGEMENT_DENIED", (await Service().GrantAsync("manager", "packing", Request())).ErrorCode);
        Assert.Equal("HIGH_PRIVILEGE_TARGET_DENIED", (await Service().GrantAsync("manager-2", "packing", Request())).ErrorCode);
        Assert.Equal("USER_SCOPE_DENIED", (await Service().GrantAsync("outsider", "packing", Request())).ErrorCode);
        Assert.Equal("STORE_SCOPE_DENIED", (await Service().GetAsync("staff", "1003")).ErrorCode);
        Assert.Equal(0, await _host.Main.Queryable<TemporaryAccessGrant>().CountAsync());
    }

    [Fact]
    public async Task 店员本来就有正式权限时标出来()
    {
        AddPermission("role-staff", Permissions.StorePacking.Use);

        var state = await Service().GetAsync("staff", "1002");
        Assert.True(Feature(state, "packing").HasPermanentAccess);
        Assert.False(Feature(state, "product-query").HasPermanentAccess);
    }

    [Fact]
    public async Task 总开关关闭_不能新授_仍能查看和收回()
    {
        await Service().GrantAsync("staff", "packing", Request("2026-12-20"));

        Assert.Equal("TEMPORARY_ACCESS_DISABLED", (await Service(enabled: false).GrantAsync("staff", "packing", Request())).ErrorCode);
        var state = await Service(enabled: false).GetAsync("staff", "1002");
        Assert.False(state.Data!.Enabled);
        Assert.NotNull(Feature(state, "packing").Grant);
        Assert.Null(Feature(await Service(enabled: false).RevokeAsync("staff", "packing", "1002"), "packing").Grant);
    }

    public void Dispose() => _host.Dispose();

    private TemporaryAccessGrantService Service(bool enabled = true)
    {
        var scope = new Mock<ICurrentUserManageableStoreScopeService>();
        scope.Setup(item => item.GetScopeAsync()).ReturnsAsync(new CurrentUserManageableStoreScope
        {
            IsAllowed = true,
            IsAuthenticated = true,
            IsStoreManager = true,
            UserGuid = "manager",
            ActorLabel = "manager",
            StoreGuids = ["s-1002"],
            StoreCodes = ["1002"],
        });
        return new TemporaryAccessGrantService(
            _host.MainContext,
            _host.Service(enabled),
            scope.Object,
            _host.TimeProvider
        );
    }

    private static GrantTemporaryAccessRequest Request(string? expiresOn = null, string storeCode = "1002") =>
        new() { StoreCode = storeCode, ExpiresOn = expiresOn };

    private static StoreUserTemporaryAccessFeatureDto Feature(
        ApiResponse<StoreUserTemporaryAccessDto> response,
        string featureKey
    ) => Assert.Single(response.Data!.Features, feature => feature.FeatureKey == featureKey);

    private void AddRole(string roleGuid, string roleName, int level, string userGuid)
    {
        _host.Main.Insertable(new Role { RoleGUID = roleGuid, RoleName = roleName, Level = level, IsActive = true }).ExecuteCommand();
        AddUserRole(roleGuid, userGuid);
    }

    private void AddUserRole(string roleGuid, string userGuid) =>
        _host.Main.Insertable(new UserRole
        {
            UserRoleGUID = $"{userGuid}-{roleGuid}",
            UserGUID = userGuid,
            RoleGUID = roleGuid,
        }).ExecuteCommand();

    private void AddPermission(string roleGuid, string permissionCode) =>
        _host.Main.Insertable(new SysRolePermission
        {
            Id = $"{roleGuid}-{permissionCode}",
            RoleGuid = roleGuid,
            PermissionCode = permissionCode,
        }).ExecuteCommand();
}
