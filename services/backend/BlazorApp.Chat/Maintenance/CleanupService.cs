using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.Roster;
using Npgsql;

namespace BlazorApp.Chat.Maintenance;

/// <summary>每小时清理一次：文字保留 12 个月，图片、语音和文件保留 90 天。管理操作记录不清。</summary>
internal sealed class CleanupService(
    AttachmentService attachments, IntercomService intercom, CallService calls, RosterService roster, NpgsqlDataSource dataSource,
    TimeProvider timeProvider, ILogger<CleanupService> logger)
    : BackgroundService
{
    public static readonly TimeSpan FileRetention = TimeSpan.FromDays(90);
    public const int MessageRetentionMonths = 12;

    private static readonly TimeSpan Interval = TimeSpan.FromHours(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            while (true)
            {
                await Task.Delay(Interval, timeProvider, stoppingToken);
                await RunAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。
        }
    }

    /// <summary>几件事互不影响：对象存储坏了，过期的文字照样清。</summary>
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        await RunStepAsync("过期文件", () => attachments.DeleteDueFilesAsync(FileRetention, cancellationToken), cancellationToken);
        await RunStepAsync("文件已过期的置顶", () => UnpinExpiredFilesAsync(cancellationToken), cancellationToken);
        await RunStepAsync("过期消息", () => DeleteOldMessagesAsync(cancellationToken), cancellationToken);
        await RunStepAsync("过期的对讲记录", () => intercom.DeleteOldRecordsAsync(cancellationToken), cancellationToken);
        await RunStepAsync("过期的通话记录", () => calls.DeleteOldRecordsAsync(cancellationToken), cancellationToken);
        await RunStepAsync("过去的排班", () => roster.DeleteOldAsync(cancellationToken), cancellationToken);
    }

    /// <summary>
    /// 图片、文件删掉以后，置顶栏上只剩一个打不开的，所以置顶跟着取消。要长期挂着的规矩写进群公告，群公告不过期。
    /// 消息本身到期被删时不用管：置顶表的外键会跟着删。
    /// </summary>
    private async Task<int> UnpinExpiredFilesAsync(CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.ExecuteAsync(
            """
            DELETE FROM message_pin p USING attachment a
            WHERE a.conversation_id = p.conversation_id AND a.message_seq = p.seq AND a.file_deleted_at IS NOT NULL
            """,
            [],
            cancellationToken);
    }

    private async Task<int> DeleteOldMessagesAsync(CancellationToken cancellationToken)
    {
        var before = timeProvider.GetUtcNow().AddMonths(-MessageRetentionMonths);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 只删文件已经删掉的附件记录：记录没了，就再也找不到要删的文件。
        await connection.ExecuteAsync(
            "DELETE FROM attachment WHERE created_at < $1 AND file_deleted_at IS NOT NULL", [before], cancellationToken);
        return await connection.ExecuteAsync("DELETE FROM message WHERE created_at < $1", [before], cancellationToken);
    }

    private async Task RunStepAsync(string what, Func<Task<int>> step, CancellationToken cancellationToken)
    {
        try
        {
            var count = await step();
            if (count > 0)
            {
                logger.LogInformation("已清理{What} {Count} 个", what, count);
            }
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            // 后台任务里的异常会让整个服务退出，所以全部接住，下一轮再试。
            logger.LogError(ex, "清理{What}失败，一小时后再试", what);
        }
    }
}
