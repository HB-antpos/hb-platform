using System.Security.Claims;
using System.Text.RegularExpressions;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 2026-11-30 人脸比对权限拆分：分店客流独立（StoreTraffic.View）、比对设置独立（FaceMatch.Settings.Manage）、
/// 只读看命中（Hits.View）与接收命中通知（Notify）。核对种子、使用端登记、角色模板、迁移脚本与后台菜单五处一致。
/// </summary>
public sealed class FacePermissionSplitTests
{
    private static readonly string[] NewCodes =
    [
        Permissions.StoreTraffic.View,
        Permissions.FaceMatch.Settings.Manage,
        Permissions.FaceMatch.Unwelcome.Hits.View,
        Permissions.FaceMatch.Unwelcome.Notify,
    ];

    private static readonly string[] FaceCodes =
    [
        Permissions.FaceCapture.Cameras.Manage,
        Permissions.FaceCapture.Images.View,
        Permissions.FaceMatch.Manage,
        Permissions.FaceMatch.Settings.Manage,
        Permissions.FaceMatch.Unwelcome.Manage,
        Permissions.FaceMatch.Unwelcome.Approve,
        Permissions.FaceMatch.Unwelcome.Review,
        Permissions.FaceMatch.Unwelcome.Hits.View,
        Permissions.FaceMatch.Unwelcome.Notify,
    ];

    private readonly NavigationService _navigation = new();

    [Fact]
    public void 新权限码已登记种子与使用端_旧客流码已下线()
    {
        var seedCodes = PermissionSeedData.AllPermissions.Select(item => item.Code).ToHashSet(StringComparer.Ordinal);
        Assert.All(NewCodes, code => Assert.Contains(code, seedCodes));
        Assert.All(NewCodes, code => Assert.True(PermissionSurfaceCatalog.IsRegistered(code), code));
        Assert.DoesNotContain("FaceMatch.Traffic.View", seedCodes);
        Assert.False(PermissionSurfaceCatalog.IsRegistered("FaceMatch.Traffic.View"));
    }

    [Fact]
    public void 分类_人脸相关归人脸比对_分店客流归报表()
    {
        var byCode = PermissionSeedData.AllPermissions.ToDictionary(item => item.Code, StringComparer.Ordinal);
        Assert.All(FaceCodes, code => Assert.Equal("人脸比对", byCode[code].Category));
        Assert.Equal("报表", byCode[Permissions.StoreTraffic.View].Category);
        Assert.Equal("管理员工人脸登记", byCode[Permissions.FaceMatch.Manage].Name);
        Assert.Equal("管理人脸比对设置", byCode[Permissions.FaceMatch.Settings.Manage].Name);
    }

    [Fact]
    public void 角色模板_分店客流只默认给StoreManager与店长_人脸权限不进任何模板()
    {
        var holders = PermissionSeedData.RolePermissionTemplates
            .Where(template => template.PermissionCodes.Contains(Permissions.StoreTraffic.View))
            .Select(template => template.RoleName)
            .OrderBy(name => name, StringComparer.Ordinal)
            .ToArray();
        Assert.Equal(new[] { "StoreManager", "店长" }.OrderBy(name => name, StringComparer.Ordinal), holders);
        Assert.All(PermissionSeedData.RolePermissionTemplates, template =>
            Assert.Empty(template.PermissionCodes.Intersect(FaceCodes)));
    }

    [Fact]
    public void 迁移脚本_名称说明分类与种子一致_复制授予_停用旧码_不硬删除()
    {
        var script = File.ReadAllText(ResolveMigrationPath());

        Assert.Contains("DB_NAME() <> N'HBweb'", script, StringComparison.Ordinal);
        Assert.Contains("SET XACT_ABORT ON", script, StringComparison.Ordinal);
        Assert.Contains("BEGIN TRANSACTION", script, StringComparison.Ordinal);
        Assert.Contains("@Actor nvarchar(100) = N'Migration_20261130_SplitFacePermissions'", script, StringComparison.Ordinal);
        Assert.DoesNotContain("GETDATE()", script, StringComparison.OrdinalIgnoreCase);
        // 只软删（IsDeleted = 1），不出现物理删除。
        Assert.DoesNotMatch(new Regex(@"\bDELETE\s+(FROM\s+)?dbo\.", RegexOptions.IgnoreCase), script);

        // 新码与改动过的人脸码：名称 / 分类 / 说明与种子逐字一致，避免种子与库里文案分叉。
        foreach (var code in NewCodes.Concat(FaceCodes).Distinct())
        {
            var seed = PermissionSeedData.AllPermissions.Single(item => item.Code == code);
            var row = $"(N'{seed.Code}', N'{seed.Name}', N'{seed.Category}',";
            Assert.Contains(row, script, StringComparison.Ordinal);
            Assert.Contains($"N'{seed.Description}'", script, StringComparison.Ordinal);
        }

        // 授予复制：复核人继续收提醒并能看命中，原档案管理人继续能改设置，旧客流授予转到新码。
        Assert.Contains("(N'FaceMatch.Unwelcome.Review', N'FaceMatch.Unwelcome.Notify')", script, StringComparison.Ordinal);
        Assert.Contains("(N'FaceMatch.Unwelcome.Review', N'FaceMatch.Unwelcome.Hits.View')", script, StringComparison.Ordinal);
        Assert.Contains("(N'FaceMatch.Manage', N'FaceMatch.Settings.Manage')", script, StringComparison.Ordinal);
        Assert.Contains("(N'FaceMatch.Traffic.View', N'StoreTraffic.View')", script, StringComparison.Ordinal);
        Assert.Contains("INSERT INTO dbo.HBwebSysUserPermissions", script, StringComparison.Ordinal);
        Assert.Contains("(N'StoreManager'), (N'店长')", script, StringComparison.Ordinal);
        Assert.Contains("@RetiredCode nvarchar(100) = N'FaceMatch.Traffic.View'", script, StringComparison.Ordinal);
    }

    [Fact]
    public void 后台菜单_分店客流独立入口在分店管理分组_人脸识别入口不再认客流()
    {
        var menu = _navigation.BuildMenu(CreateUser(new Claim("permission", Permissions.StoreTraffic.View)));

        var posAdmin = Assert.Single(menu, item => item.Path == "/pos-admin");
        var traffic = Assert.Single(posAdmin.Children!, item => item.Path == "/pos-admin/store-traffic");
        Assert.Equal("menu.storeTraffic", traffic.TitleKey);
        Assert.Equal(Permissions.StoreTraffic.View, traffic.Permission);
        Assert.DoesNotContain(menu.SelectMany(item => item.Children ?? []), item => item.Path == "/system/face-recognition");
    }

    [Theory]
    [InlineData(Permissions.FaceMatch.Settings.Manage)]
    [InlineData(Permissions.FaceMatch.Unwelcome.Hits.View)]
    [InlineData(Permissions.FaceMatch.Unwelcome.Notify)]
    public void 后台菜单_新人脸权限任一可见人脸识别入口(string permission)
    {
        var menu = _navigation.BuildMenu(CreateUser(new Claim("permission", permission)));

        var system = Assert.Single(menu, item => item.Path == "/system");
        Assert.Contains(system.Children!, item => item.Path == "/system/face-recognition");
    }

    private static ClaimsPrincipal CreateUser(params Claim[] claims) =>
        new(new ClaimsIdentity(claims.Append(new Claim(ClaimTypes.NameIdentifier, "u-1")), "TestAuth"));

    private static string ResolveMigrationPath()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory != null)
        {
            var candidate = Path.Combine(directory.FullName, "BlazorApp.Api", "Data", "Migrations", "20261130_SplitFacePermissions.sql");
            if (File.Exists(candidate))
            {
                return candidate;
            }

            directory = directory.Parent;
        }

        throw new FileNotFoundException("找不到 20261130_SplitFacePermissions.sql。");
    }
}
