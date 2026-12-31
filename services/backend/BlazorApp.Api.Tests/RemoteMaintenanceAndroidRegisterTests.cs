using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.RustDeskCompat;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 安卓平板 POS 登记公司版 RustDesk（android-register）：写入、重放、换操作号覆盖、心跳与公司地址簿。
/// 主库与 POSM 用真实 SQLite；只有 SQL Server 专用的迁移就绪检查单独替换成「已就绪」。
/// </summary>
public sealed class RemoteMaintenanceAndroidRegisterTests : IDisposable
{
    private const string HardwareId = "android-hw-0047";
    private const string RustdeskId = "1242514838";
    private const string Password = "tablet-random-password-1";
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly RemoteMaintenanceSecretProtector _protector =
        RemoteMaintenanceDataProtection.CreateProtector(new EphemeralDataProtectionProvider());
    private DateTime _now = new(2026, 12, 1, 4, 0, 0, DateTimeKind.Utc);

    public RemoteMaintenanceAndroidRegisterTests()
    {
        _connection = new SqliteConnection($"Data Source={_path}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString, DbType = DbType.Sqlite, IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
            ConfigureExternalServices = new ConfigureExternalServices
            {
                EntityService = (_, column) =>
                {
                    if (column.DataType?.Contains("(max)", StringComparison.OrdinalIgnoreCase) == true) column.DataType = "TEXT";
                },
            },
        });
        _db.CodeFirst.InitTables<User, Role, UserRole>();
        _db.CodeFirst.InitTables<Store>();
        _db.CodeFirst.InitTables<RustDeskClientSession, RustDeskManagedDevice, RemoteMaintenanceDevice>();
        _db.CodeFirst.InitTables<POSM_设备注册信息表>();
    }

    [Fact]
    public async Task Register_安卓平板首次登记_加密保存密码_令牌可发心跳_地址簿出现安卓行并带密码()
    {
        await AddRegistrationAsync("AndroidTablet", status: 1);
        await _db.Insertable(new Store { StoreCode = "1042", StoreName = "TestStore", IsDeleted = false }).ExecuteCommandAsync();
        var service = CreateService();

        var result = await service.RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, Password));

        Assert.True(result.Success, result.Code);
        var row = await _db.Queryable<RemoteMaintenanceDevice>().SingleAsync();
        Assert.Equal(result.Data!.DeviceId, row.Id);
        Assert.Equal(RustdeskId, row.RustdeskId);
        Assert.Equal("SM-X820", row.ComputerName);
        Assert.Equal("POS_1042_0047", row.DeviceCode);
        // 密码只以密文入库。
        Assert.NotEqual(Password, row.CredentialCiphertext);
        Assert.Equal(Password, _protector.UnprotectPassword(row.CredentialCiphertext!));
        Assert.True((await service.HeartbeatAsync(row.Id, result.Data.MonitorToken, Heartbeat(1))).Success);

        var peer = Assert.Single((await CreateAddressBook().GetAddressBookPeersAsync(await SeedAdminAsync(), 1, 100, CancellationToken.None)).Data);
        Assert.Equal(RustdeskId, peer.Id);
        Assert.Equal("Android", peer.Platform);
        Assert.Equal("TestStore POS_1042_0047", peer.Hostname);
        Assert.Contains("1042", peer.Tags);
        Assert.Equal(Password, peer.Password);
    }

    [Fact]
    public async Task Register_总开关关闭_拒绝登记_已有安卓行也不进地址簿()
    {
        await AddRegistrationAsync("AndroidTablet", status: 1);
        var registered = await CreateService().RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, Password));
        Assert.True(registered.Success, registered.Code);

        var rejected = await CreateService(androidRegistration: false).RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, Password));

        Assert.Equal(RemoteMaintenanceService.AndroidRegistrationDisabledCode, rejected.Code);
        Assert.Empty((await CreateAddressBook(androidRegistration: false).GetAddressBookPeersAsync(await SeedAdminAsync(), 1, 100, CancellationToken.None)).Data);
    }

    [Theory]
    [InlineData("Windows", 1)]
    [InlineData("AndroidTablet", 0)]
    [InlineData("Android", 1)]
    public async Task Register_不是启用中的安卓平板POS_拒绝(string deviceSystem, int status)
    {
        await AddRegistrationAsync(deviceSystem, status);

        var result = await CreateService().RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, Password));

        Assert.Equal("REMOTE_MAINTENANCE_DEVICE_NOT_ELIGIBLE", result.Code);
        Assert.Equal(0, await _db.Queryable<RemoteMaintenanceDevice>().CountAsync());
    }

    [Theory]
    [InlineData("12345", "short")]
    [InlineData("12 345", Password)]
    [InlineData("", Password)]
    public async Task Register_ID或密码不合法_拒绝(string rustdeskId, string password)
    {
        await AddRegistrationAsync("AndroidTablet", status: 1);

        var result = await CreateService().RegisterAndroidAsync(Request(Guid.NewGuid(), rustdeskId, password));

        Assert.Equal("REMOTE_MAINTENANCE_INVALID_REQUEST", result.Code);
    }

    [Fact]
    public async Task Register_同一操作号重放_返回原令牌_ID变化时刷新_密码不同拒绝()
    {
        await AddRegistrationAsync("AndroidTablet", status: 1);
        var service = CreateService();
        var operationId = Guid.NewGuid();
        var first = await service.RegisterAndroidAsync(Request(operationId, RustdeskId, Password));

        // RustDesk 被卸载重装换了 ID：同一操作号、同一密码重新提交。
        var replay = await service.RegisterAndroidAsync(Request(operationId, "1987654321", Password));
        var mismatch = await service.RegisterAndroidAsync(Request(operationId, "1987654321", "another-password-2"));

        Assert.True(replay.Success, replay.Code);
        Assert.Equal(first.Data!.MonitorToken, replay.Data!.MonitorToken);
        Assert.Equal("1987654321", (await _db.Queryable<RemoteMaintenanceDevice>().SingleAsync()).RustdeskId);
        Assert.Equal("REMOTE_MAINTENANCE_PASSWORD_MISMATCH", mismatch.Code);
    }

    [Fact]
    public async Task Register_换操作号_覆盖密码与令牌_旧令牌失效_心跳序号清零()
    {
        await AddRegistrationAsync("AndroidTablet", status: 1);
        var service = CreateService();
        var first = await service.RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, Password));
        Assert.True((await service.HeartbeatAsync(first.Data!.DeviceId, first.Data.MonitorToken, Heartbeat(50))).Success);
        _now = _now.AddMinutes(1);

        // 收银 App 数据被清：新操作号、新密码重新登记同一台平板。
        var second = await service.RegisterAndroidAsync(Request(Guid.NewGuid(), RustdeskId, "fresh-password-after-reset"));

        Assert.True(second.Success, second.Code);
        Assert.Equal(first.Data.DeviceId, second.Data!.DeviceId);
        Assert.NotEqual(first.Data.MonitorToken, second.Data.MonitorToken);
        var row = await _db.Queryable<RemoteMaintenanceDevice>().SingleAsync();
        Assert.Equal("fresh-password-after-reset", _protector.UnprotectPassword(row.CredentialCiphertext!));
        Assert.Equal(0, row.LastAcceptedSequence);
        Assert.Null(row.LastAcceptedAtUtc);
        Assert.Equal("REMOTE_MAINTENANCE_TOKEN_INVALID", (await service.HeartbeatAsync(row.Id, first.Data.MonitorToken, Heartbeat(51))).Code);
        // 重装后的收银 App 从 1 重新计数。
        Assert.True((await service.HeartbeatAsync(row.Id, second.Data.MonitorToken, Heartbeat(1))).Success);
    }

    private RemoteMaintenanceAndroidRegisterInternalRequest Request(Guid operationId, string rustdeskId, string password) =>
        new(operationId, HardwareId, rustdeskId, "1.4.9-hb5", password, "SM-X820");

    private static RemoteMaintenanceHeartbeatRequestDto Heartbeat(long sequence) => new()
    {
        Sequence = sequence, AgentVersion = "pos-android", RustdeskId = RustdeskId, ClientVersion = "1.4.9",
        ServiceStatus = RemoteMaintenanceServiceStatuses.Running,
    };

    private async Task AddRegistrationAsync(string deviceSystem, int status)
    {
        await _db.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = HardwareId, 系统设备编号 = "POS_1042_0047", 分店代码 = "1042", 设备类型 = "POS",
            设备系统 = deviceSystem, 设备状态 = status, 设备授权码 = "test-auth", 创建时间 = _now,
        }).ExecuteReturnIdentityAsync();
    }

    private RemoteMaintenanceService CreateService(bool androidRegistration = true)
    {
        // 迁移就绪检查是 SQL Server 专用 SQL，单独给它一个只回答「已就绪」的上下文。
        var ado = new Mock<IAdo>(MockBehavior.Strict);
        ado.Setup(x => x.GetIntAsync(It.IsAny<string>(), It.Is<SugarParameter[]>(p => p.Length == 0))).ReturnsAsync(1);
        var readinessDb = new Mock<ISqlSugarClient>(MockBehavior.Strict);
        readinessDb.SetupGet(x => x.Ado).Returns(ado.Object);
        return new RemoteMaintenanceService(
            CreateContext<SqlSugarContext>(_db),
            CreateContext<POSMSqlSugarContext>(_db),
            _protector,
            Options.Create(new RemoteMaintenanceOptions { Enabled = true, PublicKey = "test", AndroidRegistrationEnabled = androidRegistration }),
            NullLogger<RemoteMaintenanceService>.Instance,
            new RemoteMaintenanceSchemaReadiness(CreateContext<SqlSugarContext>(readinessDb.Object), NullLogger<RemoteMaintenanceSchemaReadiness>.Instance),
            () => _now);
    }

    private RustDeskCompatService CreateAddressBook(bool androidRegistration = true) => new(
        CreateContext<SqlSugarContext>(_db),
        CreateContext<POSMSqlSugarContext>(_db),
        new RustDeskCompatSchemaReadiness(CreateContext<SqlSugarContext>(_db)),
        _protector,
        Options.Create(new RemoteMaintenanceOptions { Enabled = true, AndroidRegistrationEnabled = androidRegistration }),
        NullLogger<RustDeskCompatService>.Instance,
        TimeProvider.System);

    private async Task<RustDeskAuthenticatedUser> SeedAdminAsync()
    {
        var user = new User
        {
            UserGUID = Guid.NewGuid().ToString(), Username = "admin", Email = "admin@example.test", PasswordHash = "unused",
            FullName = "Admin User", IsActive = true, IsDeleted = false, CreatedAt = _now, UpdatedAt = _now,
        };
        await _db.Insertable(user).ExecuteCommandAsync();
        var role = new Role { RoleGUID = Guid.NewGuid().ToString(), RoleName = "Admin", IsActive = true, IsDeleted = false, CreatedAt = _now };
        await _db.Insertable(role).ExecuteCommandAsync();
        await _db.Insertable(new UserRole { UserRoleGUID = Guid.NewGuid().ToString(), UserGUID = user.UserGUID, RoleGUID = role.RoleGUID, IsDeleted = false, CreatedAt = _now }).ExecuteCommandAsync();
        return new RustDeskAuthenticatedUser(user.UserGUID, user.Username, user.FullName!);
    }

    private static T CreateContext<T>(ISqlSugarClient db)
    {
        // 仅替换数据库边界，真实业务方法照常运行。
        var context = (T)RuntimeHelpers.GetUninitializedObject(typeof(T));
        typeof(T).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, db);
        return context;
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_path);
    }
}
