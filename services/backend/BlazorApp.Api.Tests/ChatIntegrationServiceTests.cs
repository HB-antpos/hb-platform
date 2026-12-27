using System.IdentityModel.Tokens.Jwt;
using System.Reflection;
using System.Security.Claims;
using System.Text;
using BlazorApp.Api.Authentication;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.MobileDeviceActivation;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 群聊服务用的内部接口：确认登录令牌、人员目录、查在班。
/// 门店、员工和打卡沿用临时权限的测试宿主：1002、1003 都在悉尼，默认时刻 2026-12-07 13:00。
/// </summary>
public sealed class ChatIntegrationServiceTests : IDisposable
{
    private const string JwtKey = "chat-tests-signing-key-at-least-32-bytes-long";
    private readonly TemporaryAccessTestHost _host = new();

    public ChatIntegrationServiceTests()
    {
        _host.Main.CodeFirst.InitTables<RefreshToken, UserLoginRestriction>();
    }

    public void Dispose() => _host.Dispose();

    // ------------------------------------------------------------------ 确认登录令牌

    [Fact]
    public async Task 令牌_员工本人登录且会话有效_返回账号和到期时间()
    {
        AddSession("session-1");
        var expires = DateTime.UtcNow.AddMinutes(10);

        var result = await Verifier().VerifyAsync(Token("staff", "session-1", expires), default);

        Assert.True(result.IsValid);
        Assert.Equal("staff", result.UserGuid);
        Assert.Equal(ChatTokenKinds.PersonalAccount, result.TokenKind);
        Assert.Equal(expires, result.ExpiresAtUtc!.Value, TimeSpan.FromSeconds(1));
        Assert.Equal(DateTimeKind.Utc, result.ExpiresAtUtc.Value.Kind);
        Assert.Null(result.Reason);
    }

    [Theory]
    [InlineData("停用")]
    [InlineData("限制登录")]
    [InlineData("会话吊销")]
    [InlineData("会话过期")]
    [InlineData("会话是别人的")]
    public async Task 令牌_账号或会话已失效_与主后台鉴权一样拒绝(string scenario)
    {
        _host.AddUser("other", "Other");
        AddSession(
            "session-1",
            userGuid: scenario == "会话是别人的" ? "other" : "staff",
            revoked: scenario == "会话吊销",
            expiresAt: scenario == "会话过期" ? DateTime.UtcNow.AddMinutes(-1) : null);
        if (scenario == "停用")
        {
            Disable("staff");
        }
        else if (scenario == "限制登录")
        {
            RestrictLogin("staff");
        }

        var result = await Verifier().VerifyAsync(Token("staff", "session-1"), default);

        AssertRejected(result, ChatTokenRejectReasons.SessionInactive);
        // 与员工直接请求主后台时用的是同一个检查。
        Assert.False((await new AuthSessionValidator(_host.MainContext)
            .ValidateWebAccessSessionAsync("staff", "session-1")).IsValid);
    }

    [Fact]
    public async Task 令牌_验签不过_过期_乱码_空值_都算无效()
    {
        AddSession("session-1");
        var verifier = Verifier();

        AssertRejected(await verifier.VerifyAsync(Token("staff", "session-1", DateTime.UtcNow.AddHours(-1)), default), ChatTokenRejectReasons.InvalidToken);
        AssertRejected(await verifier.VerifyAsync(Token("staff", "session-1", key: "another-signing-key-at-least-32-bytes!!"), default), ChatTokenRejectReasons.InvalidToken);
        AssertRejected(await verifier.VerifyAsync("not-a-token", default), ChatTokenRejectReasons.InvalidToken);
        AssertRejected(await verifier.VerifyAsync(" ", default), ChatTokenRejectReasons.InvalidToken);
    }

    [Theory]
    [InlineData(MobileDeviceAccountTokenIssuer.TokenUse)]
    [InlineData("browser_extension")]
    public async Task 令牌_设备账号和浏览器扩展_即使会话有效也拒绝(string tokenUse)
    {
        AddSession("session-1");

        AssertRejected(
            await Verifier().VerifyAsync(Token("staff", "session-1", tokenUse: tokenUse), default),
            ChatTokenRejectReasons.NotPersonalAccount);
        AssertRejected(
            await Verifier().VerifyAsync(Token("staff", sessionId: null), default),
            ChatTokenRejectReasons.NotPersonalAccount);
    }

    // ------------------------------------------------------------------ 人员目录

    [Fact]
    public async Task 目录_名字是昵称加姓的首字母_没有昵称用名()
    {
        _host.AddUser("boss", "Boss Middle Name", "s-1002");
        _host.Main.Updateable<User>()
            .SetColumns(user => new User { GivenName = "Boss", FamilyName = "name" })
            .Where(user => user.UserGUID == "boss").ExecuteCommand();

        Assert.Equal("Boss N", (await Directory().GetUserAsync("boss", default)).User!.DisplayName);

        _host.Main.Updateable<User>().SetColumns(user => user.Nickname == "Bossy").Where(user => user.UserGUID == "boss").ExecuteCommand();
        Assert.Equal("Bossy N", (await Directory().GetUserAsync("boss", default)).User!.DisplayName);
    }

    [Fact]
    public async Task 目录_只含能用App的账号和启用的分店_带主分店标记和群聊权限()
    {
        _host.AddUser("boss", "  Boss Name ", "s-1002");
        _host.AddUser("gone", "Gone", "s-1002");
        _host.AddUser("blocked", "Blocked", "s-1002");
        Disable("gone");
        RestrictLogin("blocked");
        _host.Main.Updateable<UserStore>().SetColumns(link => link.IsPrimary == true)
            .Where(link => link.UserStoreGUID == "staff-s-1003").ExecuteCommand();
        _host.Main.Insertable(new Store { StoreGUID = "s-old", StoreCode = "1099", StoreName = "Closed", IsActive = false }).ExecuteCommand();
        Grant("staff", Permissions.Chat.Use);
        Grant("staff", Permissions.Chat.Intercom);
        Grant("boss", Permissions.Chat.ManageMembers);
        Grant("boss", Permissions.Chat.Call);

        var directory = await Directory().GetDirectoryAsync(default);

        Assert.Equal(_host.Now.UtcDateTime, directory.GeneratedAtUtc);
        Assert.Equal(["1002", "1003"], directory.Stores.Select(store => store.StoreCode));
        Assert.Equal(["boss", "staff"], directory.Users.Select(user => user.UserGuid));
        Assert.Equal("Boss N", directory.Users[0].DisplayName);
        Assert.Equal([Permissions.Chat.Call, Permissions.Chat.ManageMembers], directory.Users[0].Permissions.Order());
        Assert.Equal(
            [new ChatDirectoryUserStoreDto("1002", false), new ChatDirectoryUserStoreDto("1003", true)],
            directory.Users[1].Stores);
        // 对讲权限不进目录：目录一小时才整份同步一次，收回后要能很快生效。
        Assert.Equal([Permissions.Chat.Use], directory.Users[1].Permissions);
    }

    [Fact]
    public async Task 目录_管理好几家店的店长_每一家都标成可管理()
    {
        _host.AddUser("boss", "Boss", "s-1002", "s-1003");
        _host.Main.Updateable<UserStore>().SetColumns(link => link.IsPrimary == true)
            .Where(link => link.UserGUID == "boss").ExecuteCommand();

        // 群聊里店长的选人范围只看这个标记，少一家就少一家店的人。
        Assert.Equal(
            [new ChatDirectoryUserStoreDto("1002", true), new ChatDirectoryUserStoreDto("1003", true)],
            (await Directory().GetUserAsync("boss", default)).User!.Stores);
    }

    [Fact]
    public async Task 目录_带角色等级_多个角色取最高_停用的角色不算_没角色是0()
    {
        _host.AddUser("boss", "Boss", "s-1002");
        _host.AddUser("old", "Old", "s-1002");
        _host.AddUser("plain", "Plain", "s-1002");
        AddRole("r-staff", "StoreStaff", "boss");
        AddRole("r-manager", "StoreManager", "boss");
        AddRole("r-off", "StoreManager", "old", active: false);

        var levels = (await Directory().GetDirectoryAsync(default)).Users.ToDictionary(user => user.UserGuid, user => user.Level);

        // 和后台「不能改等级不低于自己的账号」是同一个数：群聊里按人禁言靠它判断谁能禁谁。
        Assert.Equal(Permissions.RoleLevels.StoreManager, levels["boss"]);
        Assert.Equal(0, levels["old"]);
        Assert.Equal(0, levels["plain"]);
        Assert.Equal(Permissions.RoleLevels.StoreManager, (await Directory().GetUserAsync("boss", default)).User!.Level);
    }

    [Fact]
    public async Task 目录_单人刷新_停用和不存在都返回未启用()
    {
        Grant("staff", Permissions.Chat.Use);
        var found = await Directory().GetUserAsync("staff", default);
        Assert.True(found.IsEnabled);
        Assert.Equal([Permissions.Chat.Use], found.User!.Permissions);

        Disable("staff");
        Assert.Equal(new ChatDirectoryUserLookupDto("staff", false, null), await Directory().GetUserAsync("staff", default));
        Assert.Equal(new ChatDirectoryUserLookupDto("nobody", false, null), await Directory().GetUserAsync("nobody", default));
    }

    [Fact]
    public async Task 权限_批量查询与RoleService逐人查询结果一致()
    {
        foreach (var user in new[] { "admin", "role-user", "disabled-role", "deleted-grant", "lower-case", "alias", "none" })
        {
            _host.AddUser(user, user);
        }

        AddRole("r-admin", "Admin", "admin");
        AddRole("r-on", "StoreManager", "role-user", grants: [Permissions.Chat.Use, Permissions.Chat.ManageMembers]);
        AddRole("r-off", "OldRole", "disabled-role", active: false, grants: [Permissions.Chat.Use]);
        Grant("deleted-grant", Permissions.Chat.Use, deleted: true);
        Grant("lower-case", Permissions.Chat.Use.ToLowerInvariant());
        // 等价码：有「管理」就自动有「查看」。群聊目前没有等价码，用陈列图的来验证这条路径。
        Grant("alias", Permissions.Planogram.Manage);
        string[] codes = [Permissions.Chat.Use, Permissions.Chat.ManageMembers, Permissions.Chat.Admin, Permissions.Planogram.View];
        string[] users = ["admin", "role-user", "disabled-role", "deleted-grant", "lower-case", "alias", "none"];
        var roleService = new RoleService(_host.MainContext, NullLogger<RoleService>.Instance, new HttpContextAccessor());

        var actual = await new ChatAccountReader(_host.MainContext).GetPermissionsAsync(users, codes, default);

        foreach (var user in users)
        {
            var expected = new List<string>();
            foreach (var code in codes)
            {
                if ((await roleService.UserHasPermissionAsync(user, code)).Data)
                {
                    expected.Add(code);
                }
            }

            Assert.Equal(expected, actual.GetValueOrDefault(user) ?? []);
        }

        // 防止两边一起查不到也算一致。
        Assert.Equal(codes, actual["admin"]);
        Assert.Equal([Permissions.Planogram.View], actual["alias"]);
        Assert.Equal([Permissions.Chat.Use], actual["lower-case"]);
        Assert.False(actual.ContainsKey("disabled-role"));
    }

    // ------------------------------------------------------------------ 查在班

    [Fact]
    public async Task 在班_上班_午休离店_回来_下班_每一步的结果和上班卡编号()
    {
        Assert.Equal(ChatOffShiftReasons.WaitingClockIn, (await OnShiftAsync()).Reason);

        var morning = _host.AddPunch("ClockIn", "09:00");
        var first = await OnShiftAsync();
        Assert.True(first.OnShift);
        Assert.Equal("1002", first.StoreCode);
        Assert.Equal(morning, first.ClockInPunchGuid);
        Assert.Equal(new DateTime(2026, 12, 6, 22, 0, 0), first.ClockedInAtUtc);
        Assert.Equal(DateTimeKind.Utc, first.ClockedInAtUtc!.Value.Kind);

        _host.AddPunch("ClockOut", "12:00");
        var lunch = await OnShiftAsync();
        Assert.Equal((false, ChatOffShiftReasons.ClockedOut), (lunch.OnShift, lunch.Reason));
        Assert.Null(lunch.StoreCode);
        Assert.Null(lunch.ClockInPunchGuid);

        // 午休回来是一张新的上班卡，对讲要再提示一次。
        var afternoon = _host.AddPunch("ClockIn", "12:30");
        Assert.Equal(afternoon, (await OnShiftAsync()).ClockInPunchGuid);
    }

    [Fact]
    public async Task 在班_上班卡被补卡替换后_返回补的那张()
    {
        var original = _host.AddPunch("ClockIn", "09:30");
        var corrected = _host.AddPunch("ClockIn", "09:00", supersedes: original);

        Assert.Equal(corrected, (await OnShiftAsync()).ClockInPunchGuid);
    }

    [Fact]
    public async Task 在班_当天换店_以最后一张有效卡所在的分店为准()
    {
        _host.AddPunch("ClockIn", "09:00", storeCode: "1002");
        _host.AddPunch("ClockOut", "11:00", storeCode: "1002");
        _host.AddPunch("ClockIn", "11:30", storeCode: "1003");
        Assert.Equal("1003", (await OnShiftAsync()).StoreCode);

        // 在第二家店下了班就是下班，不会因为别的店留着旧卡又算回在班。
        _host.AddPunch("ClockOut", "12:30", storeCode: "1003");
        Assert.Equal(ChatOffShiftReasons.ClockedOut, (await OnShiftAsync()).Reason);
    }

    [Fact]
    public async Task 在班_昨天忘打下班卡不算今天在班_日结后算闭店()
    {
        _host.AddPunch("ClockIn", "09:00", workDate: "2026-12-06");
        Assert.Equal(ChatOffShiftReasons.WaitingClockIn, (await OnShiftAsync()).Reason);

        _host.AddPunch("ClockIn", "09:00");
        _host.AddOrder("POS1", "12:00");
        _host.AddDailyClose("POS1", "12:30");
        Assert.Equal(ChatOffShiftReasons.StoreClosed, (await OnShiftAsync()).Reason);
    }

    [Fact]
    public async Task 在班_同一家店的结论与上班期间临时权限一致()
    {
        _host.AddGrant("packing");
        (string Type, string Time)[] steps = [("ClockIn", "09:00"), ("ClockOut", "12:00"), ("ClockIn", "12:30")];
        foreach (var (type, time) in steps)
        {
            await AssertSameAsync();
            _host.AddPunch(type, time);
        }

        await AssertSameAsync();

        async Task AssertSameAsync()
        {
            var mine = await OnShiftAsync();
            Assert.Equal(await _host.StatusAsync(), mine.OnShift ? TemporaryAccessStatuses.Active : mine.Reason);
        }
    }

    [Fact]
    public async Task 在班_停用的账号_对讲权限要两个码都有_每个传入的账号都有一条结果()
    {
        _host.AddUser("half", "Half");
        _host.AddUser("gone", "Gone");
        Disable("gone");
        Grant("staff", Permissions.Chat.Use);
        Grant("staff", Permissions.Chat.Intercom);
        Grant("half", Permissions.Chat.Intercom);
        Grant("gone", Permissions.Chat.Use);
        Grant("gone", Permissions.Chat.Intercom);

        var rows = await OnShift().QueryAsync(["gone", " staff ", "half", "nobody", "staff"], default);

        Assert.Equal(["gone", "staff", "half", "nobody"], rows.Select(row => row.UserGuid));
        Assert.Equal([false, true, false, false], rows.Select(row => row.HasIntercomPermission));
        Assert.Equal([false, true, true, false], rows.Select(row => row.AccountEnabled));
        Assert.Equal(ChatOffShiftReasons.AccountDisabled, rows[0].Reason);
        Assert.Equal(ChatOffShiftReasons.AccountDisabled, rows[3].Reason);
    }

    // ------------------------------------------------------------------ 接口与服务令牌

    [Fact]
    public void 接口_只认服务令牌_每个接口各自一个范围_且不允许匿名()
    {
        var controller = typeof(InternalChatController);
        Assert.Equal("api/internal/v1/chat", controller.GetCustomAttribute<RouteAttribute>()!.Template);
        Assert.Equal(
            ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
            controller.GetCustomAttribute<AuthorizeAttribute>()!.AuthenticationSchemes);

        var actual = controller
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(method => method.GetCustomAttribute<HttpMethodAttribute>() != null)
            .ToDictionary(
                method => method.GetCustomAttribute<HttpMethodAttribute>()!.Template!,
                method =>
                {
                    Assert.Null(method.GetCustomAttribute<AllowAnonymousAttribute>());
                    var authorize = method.GetCustomAttribute<AuthorizeAttribute>()!;
                    Assert.Equal(ServiceApiTokenAuthenticationDefaults.AuthenticationScheme, authorize.AuthenticationSchemes);
                    return authorize.Policy;
                });

        Assert.Equal(
            new Dictionary<string, string?>
            {
                ["tokens/verify"] = ServiceApiScopes.ChatVerifyTokens,
                ["directory"] = ServiceApiScopes.ChatReadDirectory,
                ["directory/users/{userGuid}"] = ServiceApiScopes.ChatReadDirectory,
                ["on-shift/query"] = ServiceApiScopes.ChatReadOnShift,
                ["push"] = ServiceApiScopes.ChatSendPush,
            },
            actual);
    }

    [Fact]
    public void 服务令牌_群聊用途只有四个范围()
    {
        var map = (IReadOnlyDictionary<string, string[]>)typeof(ServiceApiTokenService)
            .GetField("PurposeScopes", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;

        Assert.Equal(
            new[]
            {
                ServiceApiScopes.ChatVerifyTokens, ServiceApiScopes.ChatReadDirectory,
                ServiceApiScopes.ChatSendPush, ServiceApiScopes.ChatReadOnShift,
            },
            map[ServiceApiTokenPurposes.ChatService]);
    }

    [Fact]
    public async Task 接口_一次查的人数超限或为空_返回400()
    {
        var controller = new InternalChatController(Verifier(), Directory(), OnShift(), Mock.Of<IChatPushService>(MockBehavior.Strict));
        var tooMany = Enumerable.Range(0, 201).Select(index => $"u{index}").ToList();

        foreach (var ids in new IReadOnlyList<string>?[] { null, [], tooMany })
        {
            Assert.IsType<BadRequestObjectResult>(await controller.QueryOnShift(new ChatOnShiftQueryRequest(ids), default));
            Assert.IsType<BadRequestObjectResult>(await controller.Push(
                new ChatPushRequest(ids?.Count == 201 ? Enumerable.Repeat("u", 501).ToList() : ids, "t", "b", null, null, null), default));
        }

        Assert.IsType<OkObjectResult>(await controller.QueryOnShift(new ChatOnShiftQueryRequest(["staff"]), default));
    }

    // ------------------------------------------------------------------ 造数

    private ChatDirectoryService Directory() =>
        new(_host.MainContext, new ChatAccountReader(_host.MainContext), _host.TimeProvider);

    private ChatOnShiftService OnShift() =>
        new(_host.MainContext, new ChatAccountReader(_host.MainContext), _host.ClosingReader(), _host.TimeProvider);

    private async Task<ChatOnShiftDto> OnShiftAsync() => Assert.Single(await OnShift().QueryAsync(["staff"], default));

    private ChatTokenVerifier Verifier()
    {
        // 与 Program.cs 里 JwtBearer 的校验项一致；解析器用 JwtBearerOptions 自带的默认值。
        var options = new JwtBearerOptions
        {
            TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidateAudience = true,
                ValidateLifetime = true,
                ValidateIssuerSigningKey = true,
                ValidIssuer = "issuer",
                ValidAudience = "audience",
                IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(JwtKey)),
            },
        };
        var monitor = new Mock<IOptionsMonitor<JwtBearerOptions>>();
        monitor.Setup(item => item.Get(JwtBearerDefaults.AuthenticationScheme)).Returns(options);
        return new ChatTokenVerifier(monitor.Object, new AuthSessionValidator(_host.MainContext));
    }

    /// <summary>声明与 AuthService.GenerateAccessToken 签发的一致。</summary>
    private static string Token(
        string userGuid,
        string? sessionId,
        DateTime? expiresAt = null,
        string? tokenUse = null,
        string key = JwtKey)
    {
        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, userGuid),
            new(ClaimTypes.Name, "login-name"),
            new(ClaimTypes.NameIdentifier, userGuid),
            new("userId", userGuid),
        };
        if (sessionId != null)
        {
            claims.Add(new Claim("sessionId", sessionId));
        }

        if (tokenUse != null)
        {
            claims.Add(new Claim("token_use", tokenUse));
        }

        var expires = expiresAt ?? DateTime.UtcNow.AddMinutes(15);
        return new JwtSecurityTokenHandler().WriteToken(new JwtSecurityToken(
            "issuer",
            "audience",
            claims,
            notBefore: expires.AddHours(-1),
            expires: expires,
            signingCredentials: new SigningCredentials(
                new SymmetricSecurityKey(Encoding.UTF8.GetBytes(key)), SecurityAlgorithms.HmacSha256)));
    }

    private static void AssertRejected(ChatTokenVerifyResult result, string reason) =>
        Assert.Equal(new ChatTokenVerifyResult(false, null, null, null, reason), result);

    private void AddSession(string sessionId, string userGuid = "staff", bool revoked = false, DateTime? expiresAt = null) =>
        _host.Main.Insertable(new RefreshToken
        {
            RefreshTokenGUID = sessionId,
            UserGUID = userGuid,
            Token = $"token-{sessionId}",
            ExpiresAt = expiresAt ?? DateTime.UtcNow.AddDays(1),
            IsRevoked = revoked,
        }).ExecuteCommand();

    private void Disable(string userGuid) =>
        _host.Main.Updateable<User>().SetColumns(user => user.IsActive == false)
            .Where(user => user.UserGUID == userGuid).ExecuteCommand();

    private void RestrictLogin(string userGuid) =>
        _host.Main.Insertable(new UserLoginRestriction { UserGUID = userGuid, RestrictedAtUtc = DateTime.UtcNow }).ExecuteCommand();

    private void Grant(string userGuid, string code, bool deleted = false) =>
        _host.Main.Insertable(new SysUserPermission
        {
            Id = Guid.NewGuid().ToString(), UserGuid = userGuid, PermissionCode = code, IsDeleted = deleted,
        }).ExecuteCommand();

    private void AddRole(string roleGuid, string name, string userGuid, bool active = true, string[]? grants = null)
    {
        _host.Main.Insertable(new Role { RoleGUID = roleGuid, RoleName = name, IsActive = active }).ExecuteCommand();
        _host.Main.Insertable(new UserRole { UserRoleGUID = $"{userGuid}-{roleGuid}", UserGUID = userGuid, RoleGUID = roleGuid }).ExecuteCommand();
        foreach (var code in grants ?? [])
        {
            _host.Main.Insertable(new SysRolePermission { Id = Guid.NewGuid().ToString(), RoleGuid = roleGuid, PermissionCode = code }).ExecuteCommand();
        }
    }
}
