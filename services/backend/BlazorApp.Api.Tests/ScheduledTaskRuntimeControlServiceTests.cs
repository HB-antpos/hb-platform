using BlazorApp.Api.Data;
using BlazorApp.Api.Services.Background;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class ScheduledTaskRuntimeControlServiceTests : IDisposable
{
    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;

    public ScheduledTaskRuntimeControlServiceTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = _connection.ConnectionString,
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = false,
                InitKeyType = InitKeyType.Attribute,
            }
        );
        _db.CodeFirst.InitTables<ScheduledTaskRuntimeControl, ScheduledTaskInstanceState, ScheduledTaskLease>();
    }

    [Fact]
    public async Task GetStatusAsync_控制记录不存在时_只返回只读状态且不创建控制记录()
    {
        var service = CreateService("api-a");

        var status = await service.GetStatusAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();

        Assert.Null(status.ActiveInstanceId);
        Assert.False(status.EffectiveSchedulerEnabled);
        Assert.Null(control);
        Assert.Empty(await _db.Queryable<ScheduledTaskInstanceState>().ToListAsync());
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_控制记录不存在且配置启用时_应把当前实例写为调度实例()
    {
        var service = CreateService("api-a");

        var enabled = await service.IsCurrentInstanceSchedulerEnabledAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();

        Assert.True(enabled);
        Assert.Equal("api-a", control.ActiveInstanceId);
        Assert.Single(await _db.Queryable<ScheduledTaskInstanceState>().ToListAsync());
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_当前实例配置禁用时_不创建控制记录()
    {
        var service = CreateService("api-a", enabled: false);

        var enabled = await service.IsCurrentInstanceSchedulerEnabledAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();

        Assert.False(enabled);
        Assert.Null(control);
        Assert.Single(await _db.Queryable<ScheduledTaskInstanceState>().ToListAsync());
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_控制记录未指定调度实例时_当前实例不可执行调度()
    {
        await _db.Insertable(new ScheduledTaskRuntimeControl
        {
            Id = ScheduledTaskRuntimeControl.DefaultId,
            SchedulerEnabled = true,
            ActiveInstanceId = null,
            UpdatedAtUtc = DateTime.UtcNow,
        }).ExecuteCommandAsync();
        var service = CreateService("api-a");

        var enabled = await service.IsCurrentInstanceSchedulerEnabledAsync();
        var status = await service.GetStatusAsync();

        Assert.False(enabled);
        Assert.False(status.EffectiveSchedulerEnabled);
        Assert.Null(status.ActiveInstanceId);
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_多实例场景下_只有调度实例可执行调度()
    {
        var activeService = CreateService("api-a");
        var passiveService = CreateService("api-b");

        var activeEnabled = await activeService.IsCurrentInstanceSchedulerEnabledAsync();
        var passiveEnabled = await passiveService.IsCurrentInstanceSchedulerEnabledAsync();
        var passiveStatus = await passiveService.GetStatusAsync();

        Assert.True(activeEnabled);
        Assert.False(passiveEnabled);
        Assert.Equal("api-a", passiveStatus.ActiveInstanceId);
        Assert.False(passiveStatus.EffectiveSchedulerEnabled);
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_重复触达同一实例时_不应抛出主键冲突()
    {
        var service = CreateService("api-a");

        var firstEnabled = await service.IsCurrentInstanceSchedulerEnabledAsync();
        var secondEnabled = await service.IsCurrentInstanceSchedulerEnabledAsync();

        Assert.True(firstEnabled);
        Assert.True(secondEnabled);
        Assert.Single(await _db.Queryable<ScheduledTaskInstanceState>().ToListAsync());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 心跳更新失败时_应按持久化开关判断而不是跳过任务(bool schedulerEnabled)
    {
        var service = CreateService("api-a");
        await service.UpdateControlAsync(
            new ScheduledTaskRuntimeControlUpdateDto
            {
                SchedulerEnabled = schedulerEnabled,
                ActiveInstanceId = "api-a",
            },
            "admin"
        );
        // 用触发器让心跳 UPDATE 必定失败，模拟两个定时器同一秒写同一行时的快照更新冲突。
        await _db.Ado.ExecuteCommandAsync(
            """
            CREATE TRIGGER FailHeartbeat BEFORE UPDATE ON "ScheduledTaskInstanceState"
            BEGIN SELECT RAISE(ABORT, 'snapshot update conflict'); END;
            """
        );

        Assert.Equal(schedulerEnabled, await service.IsCurrentInstanceSchedulerEnabledAsync());
        Assert.Equal(schedulerEnabled, await service.IsLeaseManagedWorkerEnabledAsync());
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_选中其他实例时_当前实例不可执行调度()
    {
        var service = CreateService("api-a");

        await service.UpdateControlAsync(
            new ScheduledTaskRuntimeControlUpdateDto
            {
                SchedulerEnabled = true,
                ActiveInstanceId = "api-b",
            },
            "admin"
        );

        var enabled = await service.IsCurrentInstanceSchedulerEnabledAsync();

        Assert.False(enabled);
    }

    [Fact]
    public async Task IsLeaseManagedWorkerEnabledAsync_旧实例为通用调度实例时_新实例仍可参与且不切换选主()
    {
        await _db.Insertable(new ScheduledTaskRuntimeControl
        {
            Id = ScheduledTaskRuntimeControl.DefaultId,
            SchedulerEnabled = true,
            ActiveInstanceId = "legacy-api",
            UpdatedAtUtc = DateTime.UtcNow,
        }).ExecuteCommandAsync();
        var service = CreateService("discount-worker-new");

        var enabled = await service.IsLeaseManagedWorkerEnabledAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();
        var heartbeat = await _db.Queryable<ScheduledTaskInstanceState>()
            .Where(x => x.InstanceId == "discount-worker-new")
            .FirstAsync();

        Assert.True(enabled);
        Assert.Equal("legacy-api", control.ActiveInstanceId);
        Assert.NotNull(heartbeat);
    }

    [Fact]
    public async Task IsLeaseManagedWorkerEnabledAsync_控制记录不存在时_允许参与但不创建或切换选主()
    {
        var service = CreateService("discount-worker-new");

        var enabled = await service.IsLeaseManagedWorkerEnabledAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();
        var heartbeat = await _db.Queryable<ScheduledTaskInstanceState>()
            .Where(x => x.InstanceId == "discount-worker-new")
            .FirstAsync();

        Assert.True(enabled);
        Assert.Null(control);
        Assert.NotNull(heartbeat);
    }

    [Fact]
    public async Task IsLeaseManagedWorkerEnabledAsync_配置或持久化总开关关闭时_不得参与()
    {
        var configDisabled = CreateService("config-disabled", enabled: false);
        Assert.False(await configDisabled.IsLeaseManagedWorkerEnabledAsync());

        await _db.Insertable(new ScheduledTaskRuntimeControl
        {
            Id = ScheduledTaskRuntimeControl.DefaultId,
            SchedulerEnabled = false,
            ActiveInstanceId = "legacy-api",
            UpdatedAtUtc = DateTime.UtcNow,
        }).ExecuteCommandAsync();
        var globallyPaused = CreateService("globally-paused");

        Assert.False(await globallyPaused.IsLeaseManagedWorkerEnabledAsync());
    }

    [Fact]
    public async Task IsCurrentInstanceSchedulerEnabledAsync_选中实例心跳过期时_当前实例应自动接管()
    {
        await _db.Insertable(new ScheduledTaskRuntimeControl
        {
            Id = ScheduledTaskRuntimeControl.DefaultId,
            SchedulerEnabled = true,
            ActiveInstanceId = "api-old",
            UpdatedAtUtc = DateTime.UtcNow.AddHours(-2),
        }).ExecuteCommandAsync();
        await _db.Insertable(new ScheduledTaskInstanceState
        {
            InstanceId = "api-old",
            HostName = "old-host",
            ProcessId = 1,
            SchedulerEnabledByConfig = true,
            LastSeenAtUtc = DateTime.UtcNow.AddHours(-2),
        }).ExecuteCommandAsync();
        var service = CreateService("api-new");

        var enabled = await service.IsCurrentInstanceSchedulerEnabledAsync();
        var control = await _db.Queryable<ScheduledTaskRuntimeControl>()
            .Where(x => x.Id == ScheduledTaskRuntimeControl.DefaultId)
            .FirstAsync();

        Assert.True(enabled);
        Assert.Equal("api-new", control.ActiveInstanceId);
        Assert.Equal("auto-stale-failover", control.UpdatedByUser);
    }

    [Fact]
    public async Task UpdateControlAsync_切换到当前实例后_状态返回当前实例可执行调度()
    {
        var service = CreateService("api-a");

        var status = await service.UpdateControlAsync(
            new ScheduledTaskRuntimeControlUpdateDto
            {
                SchedulerEnabled = true,
                ActiveInstanceId = "api-a",
            },
            "admin"
        );

        Assert.True(status.EffectiveSchedulerEnabled);
        Assert.Equal("api-a", status.ActiveInstanceId);
        Assert.Contains(status.KnownInstances, instance => instance.InstanceId == "api-a");
    }

    [Fact]
    public async Task TryAcquireAsync_同一任务范围未过期时_只允许一个租约运行()
    {
        var service = CreateLeaseService("api-a");

        var first = await service.TryAcquireAsync("DailyRefresh", "2026-07-05", TimeSpan.FromMinutes(30));
        var second = await service.TryAcquireAsync("DailyRefresh", "2026-07-05", TimeSpan.FromMinutes(30));
        var lease = await _db.Queryable<ScheduledTaskLease>()
            .Where(x => x.TaskType == "DailyRefresh" && x.ScopeKey == "2026-07-05")
            .FirstAsync();

        Assert.True(first.Acquired);
        Assert.False(string.IsNullOrWhiteSpace(first.Lease?.LeaseToken));
        Assert.False(second.Acquired);
        Assert.Equal(ScheduledTaskLeaseStatus.Running, lease.Status);
        Assert.Equal(1, lease.DuplicateSkipCount);
    }

    [Fact]
    public async Task TryAcquireAsync_折扣Worker全局范围仅允许一个实例()
    {
        var firstInstance = CreateLeaseService("discount-worker-a");
        var secondInstance = CreateLeaseService("discount-worker-b");

        var first = await firstInstance.TryAcquireAsync("BatchProductSalesDiscountWorker", "daily-format-2", TimeSpan.FromMinutes(15));
        var second = await secondInstance.TryAcquireAsync("BatchProductSalesDiscountWorker", "daily-format-2", TimeSpan.FromMinutes(15));

        Assert.True(first.Acquired);
        Assert.False(second.Acquired);
    }

    [Fact]
    public async Task TryAcquireAsync_运行租约过期后_允许新实例接管()
    {
        await _db.Insertable(new ScheduledTaskLease
        {
            TaskType = "DailyRefresh",
            ScopeKey = "2026-07-05",
            Status = ScheduledTaskLeaseStatus.Running,
            OwnerInstanceId = "api-a",
            LeaseUntilUtc = DateTime.UtcNow.AddMinutes(-1),
            StartedAtUtc = DateTime.UtcNow.AddHours(-1),
            UpdatedAtUtc = DateTime.UtcNow.AddHours(-1),
        }).ExecuteCommandAsync();
        var service = CreateLeaseService("api-b");

        var result = await service.TryAcquireAsync("DailyRefresh", "2026-07-05", TimeSpan.FromMinutes(30));
        var lease = await _db.Queryable<ScheduledTaskLease>()
            .Where(x => x.TaskType == "DailyRefresh" && x.ScopeKey == "2026-07-05")
            .FirstAsync();

        Assert.True(result.Acquired);
        Assert.Equal("api-b", lease.OwnerInstanceId);
        Assert.True(lease.LeaseUntilUtc > DateTime.UtcNow);
    }

    [Fact]
    public async Task CompleteAsync_旧Token完成时_不应覆盖新租约()
    {
        var service = CreateLeaseService("api-a");
        var first = await service.TryAcquireAsync("DailyRefresh", "2026-07-05", TimeSpan.FromMilliseconds(1));
        Assert.True(first.Acquired);
        var oldToken = first.Lease!.LeaseToken!;
        await Task.Delay(10);
        var second = await service.TryAcquireAsync("DailyRefresh", "2026-07-05", TimeSpan.FromMinutes(30));
        Assert.True(second.Acquired);

        var completed = await service.CompleteAsync("DailyRefresh", "2026-07-05", oldToken, true);
        var lease = await _db.Queryable<ScheduledTaskLease>()
            .Where(x => x.TaskType == "DailyRefresh" && x.ScopeKey == "2026-07-05")
            .FirstAsync();

        Assert.False(completed);
        Assert.Equal(ScheduledTaskLeaseStatus.Running, lease.Status);
        Assert.Equal(second.Lease!.LeaseToken, lease.LeaseToken);
        Assert.NotNull(lease.LeaseUntilUtc);
    }

    [Fact]
    public async Task RenewAsync_旧租约过期并被接管后_旧Token不能续租()
    {
        await _db.Insertable(new ScheduledTaskLease
        {
            TaskType = "DailyRefresh",
            ScopeKey = "2026-07-05",
            Status = ScheduledTaskLeaseStatus.Running,
            OwnerInstanceId = "api-a",
            LeaseToken = "old-token",
            LeaseUntilUtc = DateTime.UtcNow.AddMinutes(-1),
            StartedAtUtc = DateTime.UtcNow.AddHours(-1),
            UpdatedAtUtc = DateTime.UtcNow.AddHours(-1),
        }).ExecuteCommandAsync();
        var newOwnerService = CreateLeaseService("api-b");
        var oldOwnerService = CreateLeaseService("api-a");

        var newLease = await newOwnerService.TryAcquireAsync(
            "DailyRefresh",
            "2026-07-05",
            TimeSpan.FromMinutes(30)
        );
        var oldRenewed = await oldOwnerService.RenewAsync(
            "DailyRefresh",
            "2026-07-05",
            "old-token",
            TimeSpan.FromMinutes(30)
        );
        var lease = await _db.Queryable<ScheduledTaskLease>()
            .Where(x => x.TaskType == "DailyRefresh" && x.ScopeKey == "2026-07-05")
            .FirstAsync();

        Assert.True(newLease.Acquired);
        Assert.False(oldRenewed);
        Assert.Equal("api-b", lease.OwnerInstanceId);
        Assert.Equal(newLease.Lease!.LeaseToken, lease.LeaseToken);
        Assert.Equal(ScheduledTaskLeaseStatus.Running, lease.Status);
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    private ScheduledTaskRuntimeControlService CreateService(string instanceId, bool enabled = true)
    {
        var options = Options.Create(
            new ScheduledTaskOptions
            {
                Enabled = enabled,
                InstanceId = instanceId,
            }
        );

        return new ScheduledTaskRuntimeControlService(
            CreateSqlSugarContext(_db),
            options,
            NullLogger<ScheduledTaskRuntimeControlService>.Instance
        );
    }

    private ScheduledTaskLeaseService CreateLeaseService(string instanceId)
    {
        return new ScheduledTaskLeaseService(
            CreateSqlSugarContext(_db),
            Options.Create(new ScheduledTaskOptions { InstanceId = instanceId }),
            NullLogger<ScheduledTaskLeaseService>.Instance
        );
    }

    private static SqlSugarContext CreateSqlSugarContext(ISqlSugarClient db)
    {
        var context = (SqlSugarContext)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(
            typeof(SqlSugarContext)
        );
        typeof(SqlSugarContext)
            .GetField("_db", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(context, db);
        return context;
    }
}
