using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>
/// 到期删照片：退回、换下的 7 天后，本人撤回、撤下的马上，离职停用的 30 天后。只删照片，审核记录留着。
/// 不看功能开关：开关关了，该删的也要继续删。
/// </summary>
internal static class EmployeeAvatarCleanup
{
    internal const int EndedRetentionDays = 7;
    internal const int LeaverRetentionDays = 30;

    public static async Task RunAsync(ISqlSugarClient db, IEmployeeAvatarStore store, DateTime utcNow, CancellationToken cancellationToken)
    {
        // 停用没有单独的时间列，用账号最后修改时间：之后又改过资料的只会晚删，不会早删。
        var leftBefore = utcNow.AddDays(-LeaverRetentionDays);
        var leavers = await db.Queryable<EmployeeAvatarSubmission>()
            .LeftJoin<User>((item, user) => item.UserGUID == user.UserGUID)
            .Where((item, user) => (item.Status == EmployeeAvatarStatuses.Pending || item.Status == EmployeeAvatarStatuses.Approved)
                && (user.UserGUID == null || ((!user.IsActive || user.IsDeleted) && (user.UpdatedAt == null || user.UpdatedAt <= leftBefore))))
            .Select((item, user) => item.Id)
            .Take(200)
            .ToListAsync(cancellationToken);
        if (leavers.Count > 0)
        {
            await db.Updateable<EmployeeAvatarSubmission>()
                .SetColumns(item => item.Status == EmployeeAvatarStatuses.Removed)
                .SetColumns(item => item.EndedAtUtc == utcNow)
                .Where(item => leavers.Contains(item.Id)
                    && (item.Status == EmployeeAvatarStatuses.Pending || item.Status == EmployeeAvatarStatuses.Approved))
                .ExecuteCommandAsync(cancellationToken);
        }

        var endedBefore = utcNow.AddDays(-EndedRetentionDays);
        var due = await db.Queryable<EmployeeAvatarSubmission>()
            .Where(item => item.PhotosDeletedAtUtc == null && item.EndedAtUtc != null
                && (item.EndedAtUtc <= endedBefore
                    || item.Status == EmployeeAvatarStatuses.Withdrawn || item.Status == EmployeeAvatarStatuses.Removed))
            .OrderBy(item => item.EndedAtUtc)
            .Take(200)
            .ToListAsync(cancellationToken);
        foreach (var row in due)
        {
            await DeletePhotosAsync(db, store, row, utcNow, cancellationToken);
        }
    }

    /// <summary>两张都删成了才记「已删」，否则下一轮再删。</summary>
    public static async Task DeletePhotosAsync(
        ISqlSugarClient db, IEmployeeAvatarStore store, EmployeeAvatarSubmission row, DateTime utcNow, CancellationToken cancellationToken)
    {
        var photo = await store.DeleteAsync(row.PhotoKey, cancellationToken);
        var thumb = await store.DeleteAsync(row.ThumbKey, cancellationToken);
        if (photo && thumb)
        {
            await db.Updateable<EmployeeAvatarSubmission>()
                .SetColumns(item => item.PhotosDeletedAtUtc == utcNow)
                .Where(item => item.Id == row.Id)
                .ExecuteCommandAsync(cancellationToken);
        }
    }
}

internal sealed class EmployeeAvatarCleanupBackgroundService(
    IServiceScopeFactory scopeFactory, TimeProvider timeProvider, ILogger<EmployeeAvatarCleanupBackgroundService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // 启动后先等 5 分钟，避开启动时的高峰；之后每小时一次。
        var delay = TimeSpan.FromMinutes(5);
        try
        {
            while (true)
            {
                await Task.Delay(delay, timeProvider, stoppingToken);
                delay = TimeSpan.FromHours(1);
                try
                {
                    await using var scope = scopeFactory.CreateAsyncScope();
                    await EmployeeAvatarCleanup.RunAsync(
                        scope.ServiceProvider.GetRequiredService<SqlSugarContext>().Db,
                        scope.ServiceProvider.GetRequiredService<IEmployeeAvatarStore>(),
                        timeProvider.GetUtcNow().UtcDateTime,
                        stoppingToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogError(ex, "清理到期的头像照片失败，下一轮再试");
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 进程正在退出。
        }
    }
}
