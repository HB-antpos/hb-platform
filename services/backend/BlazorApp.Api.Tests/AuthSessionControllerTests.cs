using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class AuthSessionControllerTests : IDisposable
{
    private readonly string _dbPath;
    private readonly SqliteConnection _sqliteConnection;
    private readonly SqlSugarClient _db;

    public AuthSessionControllerTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _sqliteConnection = new SqliteConnection($"Data Source={_dbPath}");
        _sqliteConnection.Open();

        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _sqliteConnection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });

        _db.CodeFirst.InitTables<User, Role, UserRole, SysRolePermission>();
        _db.CodeFirst.InitTables<SysUserPermission, SysPermission>();
        _db.CodeFirst.InitTables<UserPasswordChangeRequirement, RefreshToken, UserLoginRestriction>();
    }

    [Fact]
    public async Task SessionLogin_ReturnsCookieOnlySessionPayload()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "user-1",
                Username = "alice",
                Email = "alice@example.com",
                PasswordHash = "hashed",
                FullName = "Alice",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.LoginAsync(It.IsAny<LoginRequest>()))
            .ReturnsAsync(
                new LoginResponse
                {
                    Success = true,
                    User = new LoginUserDto
                    {
                        UserGUID = "user-1",
                        Username = "alice",
                        Email = "alice@example.com",
                    },
                }
            );
        authService
            .Setup(service =>
                service.GenerateTokensAsync(
                    It.Is<User>(user => user.UserGUID == "user-1"),
                    It.IsAny<string>(),
                    It.IsAny<string>()
                )
            )
            .ReturnsAsync(
                new TokenResponse
                {
                    AccessToken = "access-token",
                    RefreshToken = "refresh-token",
                    AccessTokenExpiry = DateTime.UtcNow.AddMinutes(15),
                    RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
                    Success = true,
                }
            );

        var controller = CreateController(authService.Object);

        var result = await InvokeAsync(controller, "SessionLogin", new LoginRequest
        {
            Username = "alice",
            Password = "Secret123",
        });

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));
        Assert.False(HasNestedProperty(result!, "Data", "AccessToken"));
        Assert.False(HasNestedProperty(result!, "Data", "RefreshToken"));

        var setCookieHeaders = controller.Response.Headers.SetCookie.ToArray();
        Assert.Contains(
            setCookieHeaders,
            header =>
                header != null
                && header.Contains("access_token=", StringComparison.OrdinalIgnoreCase)
                && header.Contains("httponly", StringComparison.OrdinalIgnoreCase)
        );
        Assert.Contains(
            setCookieHeaders,
            header =>
                header != null
                && header.Contains("refresh_token=", StringComparison.OrdinalIgnoreCase)
                && header.Contains("httponly", StringComparison.OrdinalIgnoreCase)
        );
    }

    [Fact]
    public async Task Login_AllowsMissingLocationForUserPasswordLogin()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "mobile-user-1",
                Username = "mobileuser",
                Email = "mobile@example.com",
                PasswordHash = "hashed",
                FullName = "Mobile User",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.LoginAsync(It.Is<LoginRequest>(request =>
                request.Username == "mobileuser" && !request.LocationLatitude.HasValue
            )))
            .ReturnsAsync(
                new LoginResponse
                {
                    Success = true,
                    User = new LoginUserDto
                    {
                        UserGUID = "mobile-user-1",
                        Username = "mobileuser",
                        Email = "mobile@example.com",
                    },
                }
            );
        authService
            .Setup(service =>
                service.GenerateTokensAsync(
                    It.Is<User>(user => user.UserGUID == "mobile-user-1"),
                    It.IsAny<string>(),
                    It.IsAny<string>()
                )
            )
            .ReturnsAsync(
                new TokenResponse
                {
                    AccessToken = "mobile-access-token",
                    RefreshToken = "mobile-refresh-token",
                    AccessTokenExpiry = DateTime.UtcNow.AddMinutes(15),
                    RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
                    Success = true,
                }
            );

        var controller = CreateController(authService.Object);

        var result = await InvokeAsync(controller, "Login", new LoginRequest
        {
            Username = "mobileuser",
            Password = "Secret123",
            PasswordFormat = "raw",
        });

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));
        Assert.True(HasNestedProperty(result!, "Data", "AccessToken"));
        authService.Verify(service => service.LoginAsync(It.IsAny<LoginRequest>()), Times.Once);
    }

    private static Mock<IAuthService> AuthServiceFailingWith(string errorCode, string message)
    {
        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.LoginAsync(It.IsAny<LoginRequest>()))
            .ReturnsAsync(new LoginResponse { Success = false, Message = message, ErrorCode = errorCode });
        return authService;
    }

    [Fact]
    public async Task Login_AfterFiveCredentialFailures_LocksAccountWithoutVerifyingPasswordAgain()
    {
        // 锁定期内连正确密码也不验证：否则攻击者继续猜，猜中就放行，锁定形同虚设。
        var authService = AuthServiceFailingWith(LoginErrorCodes.InvalidCredentials, "用户名或密码错误");
        var controller = CreateController(authService.Object, loginAttemptLimiter: new LoginAttemptLimiter());

        for (var i = 0; i < 5; i++)
        {
            var failed = await controller.Login(new LoginRequest { Username = "Victim", Password = "guess" + i });
            Assert.False(failed.Success);
            Assert.Equal("用户名或密码错误", failed.Message);
            // 普通的凭据错误对外仍是通用文案，不带错误码，保持原有行为。
            Assert.Null(failed.ErrorCode);
        }

        var locked = await controller.Login(new LoginRequest { Username = "  victim  ", Password = "guess5" });

        Assert.False(locked.Success);
        Assert.Equal(LoginErrorCodes.RateLimited, locked.ErrorCode);
        Assert.Contains("15 分钟", locked.Message);
        authService.Verify(service => service.LoginAsync(It.IsAny<LoginRequest>()), Times.Exactly(5));
    }

    [Fact]
    public async Task Login_WhenAccountLocked_DoesNotAffectOtherAccounts()
    {
        var authService = AuthServiceFailingWith(LoginErrorCodes.InvalidCredentials, "用户名或密码错误");
        var controller = CreateController(authService.Object, loginAttemptLimiter: new LoginAttemptLimiter());
        for (var i = 0; i < 5; i++)
        {
            await controller.Login(new LoginRequest { Username = "victim", Password = "guess" });
        }

        var other = await controller.Login(new LoginRequest { Username = "bystander", Password = "guess" });

        Assert.Null(other.ErrorCode);
        authService.Verify(service => service.LoginAsync(It.Is<LoginRequest>(r => r.Username == "bystander")), Times.Once);
    }

    [Theory]
    [InlineData(LoginErrorCodes.LoginRestricted, "该账号未开通登录权限，请联系店长")]
    [InlineData(LoginErrorCodes.Error, "登录过程中出现错误，请稍后重试")]
    public async Task Login_NonCredentialFailures_AreNotCountedAndStayGeneric(string errorCode, string message)
    {
        // 账号未开通登录、系统异常都不是密码猜测：不计入限流（避免误锁），对外仍是通用文案（保持原有行为）。
        var authService = AuthServiceFailingWith(errorCode, message);
        var limiter = new Mock<ILoginAttemptLimiter>();
        var controller = CreateController(authService.Object, loginAttemptLimiter: limiter.Object);

        var result = await controller.Login(new LoginRequest { Username = "someone", Password = "x" });

        Assert.False(result.Success);
        Assert.Equal("用户名或密码错误", result.Message);
        Assert.Null(result.ErrorCode);
        limiter.Verify(l => l.RecordFailure(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
    }

    [Fact]
    public async Task Login_CredentialFailure_IsRecordedWithNormalizedAccountKey()
    {
        var authService = AuthServiceFailingWith(LoginErrorCodes.InvalidCredentials, "用户名或密码错误");
        var limiter = new Mock<ILoginAttemptLimiter>();
        var controller = CreateController(authService.Object, loginAttemptLimiter: limiter.Object);

        await controller.Login(new LoginRequest { Username = "  Staff.One@Example.com ", Password = "x" });

        limiter.Verify(l => l.RecordFailure("staff.one@example.com", It.IsAny<string?>()), Times.Once);
    }

    [Theory]
    [InlineData("Login")]
    [InlineData("SessionLogin")]
    public async Task Login_WhenEmailedTemporaryPasswordExpired_TellsStaffToAskManager(string action)
    {
        // 密码对但临时密码过期：必须让员工知道是「过期」而不是「密码错」，并告诉他找店长重新发送；也不计入限流。
        var authService = AuthServiceFailingWith(LoginErrorCodes.TempPasswordExpired, "临时密码已过期，请联系店长重新发送");
        var limiter = new Mock<ILoginAttemptLimiter>();
        var controller = CreateController(authService.Object, loginAttemptLimiter: limiter.Object);

        var result = await InvokeAsync(controller, action, new LoginRequest { Username = "newhire", Password = "Ab3x" });

        Assert.NotNull(result);
        Assert.False(GetBoolean(result!, "Success"));
        Assert.Equal("临时密码已过期，请联系店长重新发送", result!.GetType().GetProperty("Message")!.GetValue(result));
        Assert.Equal(LoginErrorCodes.TempPasswordExpired, result.GetType().GetProperty("ErrorCode")!.GetValue(result));
        limiter.Verify(l => l.RecordFailure(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
    }

    [Fact]
    public async Task Login_WhenLimiterReportsLockout_RejectsBeforeCallingAuthService()
    {
        var authService = new Mock<IAuthService>();
        var limiter = new Mock<ILoginAttemptLimiter>();
        limiter.Setup(l => l.GetLockoutSeconds(It.IsAny<string>(), It.IsAny<string?>())).Returns(61);
        var controller = CreateController(authService.Object, loginAttemptLimiter: limiter.Object);

        var result = await controller.Login(new LoginRequest { Username = "victim", Password = "Right123" });

        Assert.Equal(LoginErrorCodes.RateLimited, result.ErrorCode);
        // 61 秒向上取整为 2 分钟。
        Assert.Contains("2 分钟", result.Message);
        authService.Verify(service => service.LoginAsync(It.IsAny<LoginRequest>()), Times.Never);
    }

    [Theory]
    [InlineData("Login")]
    [InlineData("SessionLogin")]
    public async Task Login_WhenLoginKeyIsEmail_IssuesTokensForTheAccountLoginAsyncResolved(string action)
    {
        // 回归：输入是邮箱（不等于用户名）时，LoginAsync 已通过，控制器不能再按输入的用户名重查用户，
        // 否则会密码正确却查不到人、返回「用户名或密码错误」。
        await _db.Insertable(
            new User
            {
                UserGUID = "email-user-1",
                Username = "test",
                Email = "someone@example.com",
                PasswordHash = "hashed",
                FullName = "Email User",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.LoginAsync(It.Is<LoginRequest>(request => request.Username == "someone@example.com")))
            .ReturnsAsync(
                new LoginResponse
                {
                    Success = true,
                    User = new LoginUserDto { UserGUID = "email-user-1", Username = "test", Email = "someone@example.com" },
                }
            );
        authService
            .Setup(service => service.GenerateTokensAsync(
                It.Is<User>(user => user.UserGUID == "email-user-1"),
                It.IsAny<string>(),
                It.IsAny<string>()
            ))
            .ReturnsAsync(
                new TokenResponse
                {
                    AccessToken = "email-access-token",
                    RefreshToken = "email-refresh-token",
                    AccessTokenExpiry = DateTime.UtcNow.AddMinutes(15),
                    RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
                    Success = true,
                }
            );

        var controller = CreateController(authService.Object);

        var result = await InvokeAsync(controller, action, new LoginRequest
        {
            Username = "someone@example.com",
            Password = "Secret123",
            PasswordFormat = "raw",
        });

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));
        authService.Verify(service => service.GenerateTokensAsync(
            It.Is<User>(user => user.UserGUID == "email-user-1"),
            It.IsAny<string>(),
            It.IsAny<string>()
        ), Times.Once);
    }

    [Fact]
    public async Task SessionLogin_RecordsResolvedLoginIpOnUser()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "ip-user-1",
                Username = "ipuser",
                Email = "ipuser@example.com",
                PasswordHash = "hashed",
                FullName = "IP User",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.LoginAsync(It.IsAny<LoginRequest>()))
            .ReturnsAsync(
                new LoginResponse
                {
                    Success = true,
                    User = new LoginUserDto
                    {
                        UserGUID = "ip-user-1",
                        Username = "ipuser",
                        Email = "ipuser@example.com",
                    },
                }
            );
        authService
            .Setup(service =>
                service.GenerateTokensAsync(
                    It.Is<User>(user => user.UserGUID == "ip-user-1"),
                    "8.8.8.9",
                    It.IsAny<string>()
                )
            )
            .ReturnsAsync(
                new TokenResponse
                {
                    AccessToken = "access-token",
                    RefreshToken = "refresh-token",
                    AccessTokenExpiry = DateTime.UtcNow.AddMinutes(15),
                    RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
                    Success = true,
                }
            );

        var controller = CreateController(authService.Object);
        controller.ControllerContext.HttpContext.Request.Headers["X-Forwarded-For"] =
            "8.8.8.9, 10.0.0.1";

        var result = await InvokeAsync(controller, "SessionLogin", new LoginRequest
        {
            Username = "ipuser",
            Password = "Secret123",
        });

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));

        var user = await _db.Queryable<User>().FirstAsync(item => item.UserGUID == "ip-user-1");
        Assert.Equal("8.8.8.9", user!.LastLoginIp);
        Assert.NotNull(user.LastLoginAt);
        authService.Verify(
            service => service.GenerateTokensAsync(
                It.Is<User>(item => item.UserGUID == "ip-user-1"),
                "8.8.8.9",
                It.IsAny<string>()
            ),
            Times.Once
        );
    }


    [Fact]
    public async Task SessionRefresh_ReturnsCookieOnlySessionPayload()
    {
        var authService = new Mock<IAuthService>();
        authService
            .Setup(service =>
                service.RefreshTokensAsync(
                    It.IsAny<HttpContext>(),
                    It.IsAny<string>(),
                    It.IsAny<string>()
                )
            )
            .ReturnsAsync(
                new TokenResponse
                {
                    AccessToken = "new-access",
                    RefreshToken = "new-refresh",
                    AccessTokenExpiry = DateTime.UtcNow.AddMinutes(15),
                    RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
                    Success = true,
                }
            );

        var controller = CreateController(authService.Object);
        controller.ControllerContext.HttpContext.Request.Headers.UserAgent = "xunit";
        controller.ControllerContext.HttpContext.Request.Headers.Cookie = "refresh_token=cookie-token";

        var result = await InvokeAsync(controller, "SessionRefresh");

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));
        Assert.False(HasNestedProperty(result!, "Data", "AccessToken"));
        Assert.False(HasNestedProperty(result!, "Data", "RefreshToken"));
    }

    [Fact]
    public async Task SessionRefresh_WhenConcurrentRotationLoses_DoesNotClearWinnerCookies()
    {
        var authService = new Mock<IAuthService>();
        authService
            .Setup(service =>
                service.RefreshTokensAsync(
                    It.IsAny<HttpContext>(),
                    It.IsAny<string>(),
                    It.IsAny<string>()
                )
            )
            .ReturnsAsync((TokenResponse?)null);

        var controller = CreateController(authService.Object);
        controller.ControllerContext.HttpContext.Request.Headers.Cookie =
            "access_token=expired-access; refresh_token=already-consumed";

        var result = await InvokeAsync(controller, "SessionRefresh");

        Assert.NotNull(result);
        Assert.False(GetBoolean(result!, "Success"));
        Assert.False(controller.Response.Headers.ContainsKey("Set-Cookie"));
    }

    [Fact]
    public async Task SessionLogout_RevokesRefreshTokenFromCookie()
    {
        var authService = new Mock<IAuthService>();
        authService
            .Setup(service => service.RevokeRefreshTokenAsync("refresh-cookie-token"))
            .ReturnsAsync(true);

        var controller = CreateController(authService.Object);
        controller.ControllerContext.HttpContext.Request.Headers.Cookie =
            "refresh_token=refresh-cookie-token";

        var result = await InvokeAsync(controller, "SessionLogout");

        Assert.NotNull(result);
        Assert.True(GetBoolean(result!, "Success"));
        authService.Verify(
            service => service.RevokeRefreshTokenAsync("refresh-cookie-token"),
            Times.Once
        );

        var setCookieHeaders = controller.Response.Headers.SetCookie.ToArray();
        Assert.Contains(
            setCookieHeaders,
            header => header != null && header.Contains("access_token=", StringComparison.OrdinalIgnoreCase)
        );
        Assert.Contains(
            setCookieHeaders,
            header => header != null && header.Contains("refresh_token=", StringComparison.OrdinalIgnoreCase)
        );
    }

    [Fact]
    public async Task GetCurrentUser_WhenLinkedStoreInactive_ReturnsStoreAndAllowsCurrentUserLoad()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "inactive-store-user",
                Username = "inactive-store-user",
                Email = "inactive-store-user@example.com",
                PasswordHash = "hashed",
                FullName = "Inactive Store User",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var userService = new Mock<IUserService>();
        userService
            .Setup(service => service.GetUserStoresAsync("inactive-store-user"))
            .ReturnsAsync(
                ApiResponse<List<UserStoreDto>>.OK(
                    new List<UserStoreDto>
                    {
                        new()
                        {
                            StoreGUID = "inactive-store",
                            StoreName = "Inactive Store",
                            StoreCode = "INACTIVE",
                            IsActive = false,
                            AssignedAt = DateTime.UtcNow,
                        },
                    },
                    "获取用户分店成功"
                )
            );

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: userService.Object
        );
        controller.ControllerContext.HttpContext.User = new ClaimsPrincipal(
            new ClaimsIdentity(
                new[]
                {
                    new Claim("userId", "inactive-store-user"),
                    new Claim(ClaimTypes.NameIdentifier, "inactive-store-user"),
                },
                "TestAuthType"
            )
        );

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        var store = Assert.Single(result.Data!.Stores!);
        Assert.Equal("Inactive Store", store.StoreName);
        Assert.False(store.IsActive);
    }

    [Fact]
    public async Task GetCurrentUser_WhenUserHasDirectDashboardPermission_ReturnsDirectPermission()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "direct-permission-user",
                Username = "whs2",
                Email = "whs2@example.com",
                PasswordHash = "hashed",
                FullName = "WHS2",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();
        await _db.Insertable(
            new SysUserPermission
            {
                Id = "direct-permission-user-dashboard",
                UserGuid = "direct-permission-user",
                PermissionCode = Permissions.Dashboard.View,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();

        var userService = new Mock<IUserService>();
        userService
            .Setup(service => service.GetUserStoresAsync("direct-permission-user"))
            .ReturnsAsync(ApiResponse<List<UserStoreDto>>.OK(new List<UserStoreDto>(), "获取用户分店成功"));

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: userService.Object
        );
        controller.ControllerContext.HttpContext.User = new ClaimsPrincipal(
            new ClaimsIdentity(
                new[]
                {
                    new Claim("userId", "direct-permission-user"),
                    new Claim(ClaimTypes.NameIdentifier, "direct-permission-user"),
                },
                "TestAuthType"
            )
        );

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.Contains(Permissions.Dashboard.View, result.Data!.Permissions);
    }

    [Fact]
    public async Task GetCurrentUser_ExactPermissions_ReturnsRawRoleCodeWithExpandedPermissions()
    {
        await SeedAuthUserAsync("exact-user-1", "role-user", "User");
        await InsertRolePermissionAsync("role-user", Permissions.Reports.View);

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "exact-user-1");

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.Contains(Permissions.Reports.View, result.Data!.Permissions);
        Assert.Contains(Permissions.Reports.ProductMovementView, result.Data.Permissions);
        Assert.Contains(Permissions.Reports.View, result.Data.ExactPermissions);
        Assert.DoesNotContain(
            Permissions.Reports.ProductMovementView,
            result.Data.ExactPermissions
        );
    }

    [Fact]
    public async Task GetCurrentUser_ExactPermissions_IncludesDirectUserPermission()
    {
        await SeedAuthUserAsync("exact-user-2", "role-user-2", "User");
        await _db.Insertable(
            new SysUserPermission
            {
                Id = "exact-user-2-product-movement",
                UserGuid = "exact-user-2",
                PermissionCode = Permissions.Reports.ProductMovementView,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "exact-user-2");

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.Contains(Permissions.Reports.ProductMovementView, result.Data!.ExactPermissions);
        Assert.Contains(Permissions.Reports.ProductMovementView, result.Data.Permissions);
    }

    [Fact]
    public async Task GetCurrentUser_TemporaryAccess_SeparateFromPermissionsAndSkipsFeaturesAlreadyOwned()
    {
        await SeedAuthUserAsync("temporary-user", "role-temporary", "StoreStaff");
        await InsertRolePermissionAsync("role-temporary", Permissions.StorePacking.Use);
        var temporaryAccess = new Mock<BlazorApp.Api.Features.TemporaryAccess.ITemporaryAccessService>();
        temporaryAccess
            .Setup(service => service.GetItemsAsync("temporary-user"))
            .ReturnsAsync(
            [
                new TemporaryAccessItemDto { FeatureKey = "product-query", RouteName = "product-query", StoreCode = "1002" },
                new TemporaryAccessItemDto { FeatureKey = "packing", RouteName = "packing", StoreCode = "1002" },
            ]);
        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService(),
            temporaryAccessService: temporaryAccess.Object
        );
        SetCurrentUser(controller, "temporary-user");

        var result = await controller.GetCurrentUser();

        // 本来就能用分店打包，不列成临时；临时功能也不混进正式权限，Web 后台不受影响。
        Assert.Equal("product-query", Assert.Single(result.Data!.TemporaryAccess!).FeatureKey);
        Assert.DoesNotContain(Permissions.StoreProducts.View, result.Data.Permissions);

        // 临时权限查不到时，登录会话照常返回。
        temporaryAccess
            .Setup(service => service.GetItemsAsync("temporary-user"))
            .ThrowsAsync(new InvalidOperationException("boom"));
        var afterFailure = await controller.GetCurrentUser();
        Assert.True(afterFailure.Success);
        Assert.Empty(afterFailure.Data!.TemporaryAccess!);
    }

    [Fact]
    public async Task GetCurrentUser_WhenPasswordChangeRequired_ReturnsMustChangePassword()
    {
        await SeedAuthUserAsync("first-login-user", "role-user-first", "User");
        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "first-login-user");

        var before = await controller.GetCurrentUser();
        await _db.Insertable(new UserPasswordChangeRequirement
        {
            UserGUID = "first-login-user",
            Reason = UserPasswordChangeRequirement.ReasonCreated,
            RequiredAtUtc = DateTime.UtcNow,
        }).ExecuteCommandAsync();
        var after = await controller.GetCurrentUser();

        Assert.True(before.Success);
        Assert.False(before.Data!.MustChangePassword);
        Assert.True(after.Success);
        Assert.True(after.Data!.MustChangePassword);
    }

    [Fact]
    public async Task GetCurrentUser_SuperAdmin_ExactReturnsAllPermissions()
    {
        await SeedAuthUserAsync("exact-admin-1", "role-admin", "管理员");
        await InsertPermissionAsync(Permissions.Reports.View);
        await InsertPermissionAsync(Permissions.Reports.ProductMovementView);

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "exact-admin-1");

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.Contains(Permissions.Reports.View, result.Data!.ExactPermissions);
        Assert.Contains(Permissions.Reports.ProductMovementView, result.Data.ExactPermissions);
    }

    [Fact]
    public async Task GetCurrentUser_DisabledRole_ExcludesRoleAndPermissionsFromMenuFields()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "disabled-role-user",
                Username = "disabled-role-user",
                Email = "disabled-role-user@example.com",
                PasswordHash = "hashed",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();
        await _db.Insertable(
            new Role
            {
                RoleGUID = "disabled-role",
                RoleName = "MenuRole",
                IsActive = false,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
        await _db.Insertable(
            new UserRole
            {
                UserRoleGUID = "disabled-role-user-disabled-role",
                UserGUID = "disabled-role-user",
                RoleGUID = "disabled-role",
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
        await InsertRolePermissionAsync("disabled-role", Permissions.Reports.ProductMovementView);

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "disabled-role-user");

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.DoesNotContain("MenuRole", result.Data!.RoleNames);
        Assert.Empty(result.Data.Roles);
        Assert.DoesNotContain(Permissions.Reports.ProductMovementView, result.Data.Permissions);
        Assert.DoesNotContain(Permissions.Reports.ProductMovementView, result.Data.ExactPermissions);
    }

    [Fact]
    public async Task GetCurrentUser_SoftDeletedUserRole_ExcludesRoleAndPermissionsFromMenuFields()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "soft-deleted-role-user",
                Username = "soft-deleted-role-user",
                Email = "soft-deleted-role-user@example.com",
                PasswordHash = "hashed",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();
        await _db.Insertable(
            new Role
            {
                RoleGUID = "soft-deleted-role",
                RoleName = "MenuRole",
                IsActive = true,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
        await _db.Insertable(
            new UserRole
            {
                UserRoleGUID = "soft-deleted-role-user-soft-deleted-role",
                UserGUID = "soft-deleted-role-user",
                RoleGUID = "soft-deleted-role",
                IsDeleted = true,
            }
        ).ExecuteCommandAsync();
        await InsertRolePermissionAsync("soft-deleted-role", Permissions.Reports.ProductMovementView);

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "soft-deleted-role-user");

        var result = await controller.GetCurrentUser();

        Assert.True(result.Success);
        Assert.DoesNotContain("MenuRole", result.Data!.RoleNames);
        Assert.Empty(result.Data.Roles);
        Assert.DoesNotContain(Permissions.Reports.ProductMovementView, result.Data.Permissions);
        Assert.DoesNotContain(Permissions.Reports.ProductMovementView, result.Data.ExactPermissions);
    }

    [Fact]
    public async Task GetCurrentUser_InactiveUser_FailsClosed()
    {
        await _db.Insertable(
            new User
            {
                UserGUID = "inactive-user",
                Username = "inactive-user",
                Email = "inactive-user@example.com",
                PasswordHash = "hashed",
                IsActive = false,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        var controller = CreateController(
            Mock.Of<IAuthService>(),
            roleService: CreateRoleService(),
            userService: CreateEmptyUserService()
        );
        SetCurrentUser(controller, "inactive-user");

        var result = await controller.GetCurrentUser();

        Assert.False(result.Success);
    }

    public void Dispose()
    {
        _db.Dispose();
        _sqliteConnection.Dispose();

        if (File.Exists(_dbPath))
        {
            SqliteTempFileCleanup.DeleteIfExists(_dbPath);
        }
    }

    private AuthController CreateController(
        IAuthService authService,
        IRoleService? roleService = null,
        IUserService? userService = null,
        ILoginAttemptLimiter? loginAttemptLimiter = null,
        BlazorApp.Api.Features.TemporaryAccess.ITemporaryAccessService? temporaryAccessService = null
    )
    {
        var controller = new AuthController(
            authService,
            CreateSqlSugarContext(_db),
            roleService ?? Mock.Of<IRoleService>(),
            userService ?? Mock.Of<IUserService>(),
            Mock.Of<ILogger<AuthController>>(),
            loginAttemptLimiter: loginAttemptLimiter,
            temporaryAccessService: temporaryAccessService
        );

        var httpContext = new DefaultHttpContext();
        httpContext.Connection.RemoteIpAddress = IPAddress.Loopback;
        httpContext.Response.Body = new MemoryStream();
        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
        {
            HttpContext = httpContext,
        };

        return controller;
    }

    private static async Task<object?> InvokeAsync(
        AuthController controller,
        string methodName,
        params object?[] args
    )
    {
        var method = typeof(AuthController).GetMethod(methodName);
        Assert.NotNull(method);

        var task = Assert.IsAssignableFrom<Task>(method!.Invoke(controller, args));
        await task;

        return task.GetType().GetProperty("Result")?.GetValue(task);
    }

    private static bool GetBoolean(object instance, string propertyName)
    {
        var property = instance.GetType().GetProperty(propertyName);
        Assert.NotNull(property);
        return Assert.IsType<bool>(property!.GetValue(instance));
    }

    private static bool HasNestedProperty(object instance, string outerProperty, string nestedProperty)
    {
        var outer = instance.GetType().GetProperty(outerProperty);
        Assert.NotNull(outer);

        var outerValue = outer!.GetValue(instance);
        Assert.NotNull(outerValue);

        return outerValue!.GetType().GetProperty(nestedProperty) != null;
    }

    private static SqlSugarContext CreateSqlSugarContext(ISqlSugarClient db)
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(
            typeof(SqlSugarContext)
        );

        var dbField = typeof(SqlSugarContext).GetField(
            "_db",
            BindingFlags.Instance | BindingFlags.NonPublic
        );
        dbField!.SetValue(context, db);

        return context;
    }

    private async Task SeedAuthUserAsync(string userGuid, string roleGuid, string roleName)
    {
        await _db.Insertable(
            new User
            {
                UserGUID = userGuid,
                Username = userGuid,
                Email = $"{userGuid}@example.test",
                PasswordHash = "hashed",
                IsActive = true,
                IsDeleted = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            }
        ).ExecuteCommandAsync();

        await _db.Insertable(
            new Role
            {
                RoleGUID = roleGuid,
                RoleName = roleName,
                IsActive = true,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();

        await _db.Insertable(
            new UserRole
            {
                UserRoleGUID = $"{userGuid}-{roleGuid}",
                UserGUID = userGuid,
                RoleGUID = roleGuid,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
    }

    private async Task InsertRolePermissionAsync(string roleGuid, string permissionCode)
    {
        await _db.Insertable(
            new SysRolePermission
            {
                Id = $"{roleGuid}-{permissionCode}",
                RoleGuid = roleGuid,
                PermissionCode = permissionCode,
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
    }

    private async Task InsertPermissionAsync(string code)
    {
        await _db.Insertable(
            new SysPermission
            {
                Id = code,
                Code = code,
                Name = code,
                Category = "test",
                IsDeleted = false,
            }
        ).ExecuteCommandAsync();
    }

    private static void SetCurrentUser(AuthController controller, string userGuid)
    {
        controller.ControllerContext.HttpContext.User = new ClaimsPrincipal(
            new ClaimsIdentity(
                new[]
                {
                    new Claim("userId", userGuid),
                    new Claim(ClaimTypes.NameIdentifier, userGuid),
                },
                "TestAuthType"
            )
        );
    }

    private RoleService CreateRoleService()
    {
        return new RoleService(
            CreateSqlSugarContext(_db),
            NullLogger<RoleService>.Instance,
            new HttpContextAccessor()
        );
    }

    private static IUserService CreateEmptyUserService()
    {
        var userService = new Mock<IUserService>();
        userService
            .Setup(service => service.GetUserStoresAsync(It.IsAny<string>()))
            .ReturnsAsync(
                ApiResponse<List<UserStoreDto>>.OK(
                    new List<UserStoreDto>(),
                    "获取用户分店成功"
                )
            );
        return userService.Object;
    }
}
