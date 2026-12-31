using Npgsql;

namespace BlazorApp.Chat;

internal static class HealthEndpoint
{
    /// <summary>
    /// 不用登录。只看自己的数据库：主后台连不上时已登录的人还能聊天，不能因此把容器判成不健康。
    /// 失败原因只进日志，不返回给公网。
    /// </summary>
    public static async Task<IResult> HandleAsync(
        NpgsqlDataSource dataSource,
        ILoggerFactory loggerFactory,
        CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            await using var command = dataSource.CreateCommand("SELECT max(version) FROM schema_migration");
            var version = await command.ExecuteScalarAsync(timeout.Token);
            return Results.Json(new { status = "healthy", schemaVersion = version as int? });
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            loggerFactory.CreateLogger("Health").LogError("数据库检查失败：{Reason}", ex.GetType().Name);
            return Results.Json(new { status = "unhealthy" }, statusCode: StatusCodes.Status503ServiceUnavailable);
        }
    }
}
