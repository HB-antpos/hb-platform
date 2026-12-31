using Hbpos.Api.Data;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>POSM_BalloonBooking 一行（已校验、已规整）。时间都是 UTC。</summary>
public sealed record BalloonBookingRecord
{
    public Guid BookingGuid { get; set; }
    public string StoreCode { get; set; } = string.Empty;
    public Guid OrderGuid { get; set; }
    public string OrderNo { get; set; } = string.Empty;
    public DateTime PickupAtUtc { get; set; }
    public string TimeZoneId { get; set; } = string.Empty;
    public string CustomerName { get; set; } = string.Empty;
    public string CustomerPhone { get; set; } = string.Empty;
    public string? Note { get; set; }
    public string ItemsJson { get; set; } = "[]";
    public decimal? OrderTotal { get; set; }
    public string Status { get; set; } = string.Empty;
    public DateTime ScheduledAtUtc { get; set; }
    public DateTime? SnoozedUntilUtc { get; set; }
    public string? CancelReason { get; set; }
    public int Revision { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public string CreatedByDeviceCode { get; set; } = string.Empty;
    public string CreatedByCashierId { get; set; } = string.Empty;
    public string CreatedByCashierName { get; set; } = string.Empty;
    public DateTime UpdatedAtUtc { get; set; }
    public string UpdatedByDeviceCode { get; set; } = string.Empty;
    public string? UpdatedByCashierId { get; set; }
    public string? UpdatedByCashierName { get; set; }
}

/// <summary>操作记录的种类，写进 POSM_BalloonBookingEvent.EventType。</summary>
public static class BalloonBookingEventTypes
{
    public const string Created = "Created";
    public const string Completed = "Completed";
    public const string Reopened = "Reopened";
    public const string Snoozed = "Snoozed";
    public const string Rescheduled = "Rescheduled";
    public const string Cancelled = "Cancelled";
    public const string Reprinted = "Reprinted";
}

/// <summary>一次操作的记录。操作之后的取货时间、延后时间等由仓储从预定本身取，不在这里重复传。</summary>
public sealed record BalloonBookingEventWrite(
    Guid ActionGuid,
    string EventType,
    string DeviceCode,
    string? CashierId,
    string? CashierName,
    DateTime NowUtc);

public sealed record BalloonBookingSearchCriteria(
    string StoreCode,
    string? Status,
    DateTime? PickupFromUtc,
    DateTime? PickupToUtc,
    // 姓名、订单号按包含匹配；PhoneKeyword 是关键字里的数字部分，不足 3 位时为空，不拿去配电话。
    string? Keyword,
    string? PhoneKeyword,
    Guid? OrderGuid,
    int Take);

public interface IBalloonBookingRepository
{
    /// <summary>按编号读取，不带门店条件：由服务判断是不是本店的。</summary>
    Task<BalloonBookingRecord?> GetAsync(Guid bookingGuid, CancellationToken cancellationToken);

    /// <summary>这张订单当前没取消的预定（最多一个）。</summary>
    Task<BalloonBookingRecord?> GetActiveByOrderAsync(string storeCode, Guid orderGuid, CancellationToken cancellationToken);

    /// <summary>本店取货时间早于 <paramref name="pickupBeforeUtc"/> 的待充气预定，从早到晚。</summary>
    Task<IReadOnlyList<BalloonBookingRecord>> GetPendingAsync(
        string storeCode,
        DateTime pickupBeforeUtc,
        CancellationToken cancellationToken);

    Task<IReadOnlyList<BalloonBookingRecord>> SearchAsync(BalloonBookingSearchCriteria criteria, CancellationToken cancellationToken);

    /// <summary>写预定和「登记」记录（同一事务）。编号或订单已被占用时返回 false，什么都不写。</summary>
    Task<bool> TryInsertAsync(BalloonBookingRecord booking, BalloonBookingEventWrite write, CancellationToken cancellationToken);

    /// <summary>
    /// 仅当库里的 Revision 仍等于 <paramref name="expectedRevision"/> 时更新，并写操作记录（同一事务）。
    /// 已被别人先改、或这次点击已经写过，返回 false。
    /// </summary>
    Task<bool> TryUpdateAsync(
        BalloonBookingRecord booking,
        int expectedRevision,
        BalloonBookingEventWrite write,
        CancellationToken cancellationToken);

    /// <summary>这次点击是不是已经成功写过。</summary>
    Task<bool> HasActionAsync(Guid bookingGuid, Guid actionGuid, CancellationToken cancellationToken);

    /// <summary>只写操作记录（补打）；同一次点击重复提交不重复写。</summary>
    Task AppendEventAsync(BalloonBookingRecord booking, BalloonBookingEventWrite write, CancellationToken cancellationToken);

    /// <summary>清空取货时间早于 <paramref name="pickupBeforeUtc"/> 的姓名和电话，一次最多 <paramref name="take"/> 行，返回行数。</summary>
    Task<int> ClearPersonalDataAsync(DateTime pickupBeforeUtc, DateTime nowUtc, int take, CancellationToken cancellationToken);

    /// <summary>充气商品清单里启用的商品编码。清单由主后台维护，表还没建时按空清单处理。</summary>
    Task<IReadOnlyList<string>> GetInflationProductCodesAsync(CancellationToken cancellationToken);
}

/// <summary>SQL Server 实现。预定两张表在 POSM 库；充气商品清单在主库 HBweb，这里只读。</summary>
public sealed class SqlSugarBalloonBookingRepository(HbposSqlSugarContext dbContext) : IBalloonBookingRepository
{
    private const string Columns = """
        [BookingGuid], [StoreCode], [OrderGuid], [OrderNo], [PickupAtUtc], [TimeZoneId], [CustomerName], [CustomerPhone],
            [Note], [ItemsJson], [OrderTotal], [Status], [ScheduledAtUtc], [SnoozedUntilUtc], [CancelReason], [Revision],
            [CreatedAtUtc], [CreatedByDeviceCode], [CreatedByCashierId], [CreatedByCashierName],
            [UpdatedAtUtc], [UpdatedByDeviceCode], [UpdatedByCashierId], [UpdatedByCashierName]
        """;

    internal const string GetSql = $"""
        SELECT {Columns}
        FROM [dbo].[POSM_BalloonBooking]
        WHERE [BookingGuid] = @BookingGuid;
        """;

    internal const string GetActiveByOrderSql = $"""
        SELECT {Columns}
        FROM [dbo].[POSM_BalloonBooking]
        WHERE [StoreCode] = @StoreCode AND [OrderGuid] = @OrderGuid AND [Status] <> N'Cancelled';
        """;

    // 上限只防异常数据：正常一家店同时待充气的不过几十个。
    internal const string PendingSql = $"""
        SELECT TOP (200) {Columns}
        FROM [dbo].[POSM_BalloonBooking]
        WHERE [StoreCode] = @StoreCode AND [Status] = N'Pending' AND [PickupAtUtc] < @PickupBeforeUtc
        ORDER BY [PickupAtUtc], [BookingGuid];
        """;

    // 条件都可选，按本次实际条件重新编译执行计划。待充气的从早到晚，其余从晚到早。
    internal const string SearchSql = $"""
        SELECT TOP (@Take) {Columns}
        FROM [dbo].[POSM_BalloonBooking]
        WHERE [StoreCode] = @StoreCode
          AND (@Status IS NULL OR [Status] = @Status)
          AND (@PickupFromUtc IS NULL OR [PickupAtUtc] >= @PickupFromUtc)
          AND (@PickupToUtc IS NULL OR [PickupAtUtc] < @PickupToUtc)
          AND (@OrderGuid IS NULL OR [OrderGuid] = @OrderGuid)
          AND (@Keyword IS NULL
               OR CHARINDEX(@Keyword, [CustomerName]) > 0
               OR CHARINDEX(@Keyword, [OrderNo]) > 0
               OR (@PhoneKeyword IS NOT NULL AND CHARINDEX(@PhoneKeyword, [CustomerPhone]) > 0))
        ORDER BY
            CASE WHEN @Status = N'Pending' THEN [PickupAtUtc] END ASC,
            CASE WHEN @Status = N'Pending' THEN NULL ELSE [PickupAtUtc] END DESC,
            [BookingGuid]
        OPTION (RECOMPILE);
        """;

    private const string InsertEventStatement = """
        INSERT INTO [dbo].[POSM_BalloonBookingEvent] (
                [BookingGuid], [ActionGuid], [StoreCode], [EventType], [Revision], [PickupAtUtc], [SnoozedUntilUtc],
                [CancelReason], [DeviceCode], [CashierId], [CashierName], [CreatedAtUtc])
            VALUES (
                @BookingGuid, @ActionGuid, @StoreCode, @EventType, @Revision, @PickupAtUtc, @SnoozedUntilUtc,
                @CancelReason, @EventDeviceCode, @EventCashierId, @EventCashierName, @EventAtUtc);
        """;

    // XACT_ABORT：任何一条失败（包括唯一索引冲突）都整笔回滚，不会留下没有操作记录的预定。
    internal const string InsertSql = $"""
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;
            INSERT INTO [dbo].[POSM_BalloonBooking] ({Columns})
            VALUES (
                @BookingGuid, @StoreCode, @OrderGuid, @OrderNo, @PickupAtUtc, @TimeZoneId, @CustomerName, @CustomerPhone,
                @Note, @ItemsJson, @OrderTotal, @Status, @ScheduledAtUtc, @SnoozedUntilUtc, @CancelReason, @Revision,
                @CreatedAtUtc, @CreatedByDeviceCode, @CreatedByCashierId, @CreatedByCashierName,
                @UpdatedAtUtc, @UpdatedByDeviceCode, @UpdatedByCashierId, @UpdatedByCashierName);
            {InsertEventStatement}
        COMMIT TRANSACTION;
        """;

    // 比对 Revision 的更新是并发的唯一闸门：两台收银机同时处理，只有先到的那台更新到 1 行。
    // 不更新姓名、电话、订单和商品：这些登记后不能改，也免得把已清空的个人信息写回去。
    internal const string UpdateSql = $"""
        SET NOCOUNT ON;
        SET XACT_ABORT ON;
        DECLARE @Updated INT;
        BEGIN TRANSACTION;
            UPDATE [dbo].[POSM_BalloonBooking]
            SET [PickupAtUtc] = @PickupAtUtc,
                [Status] = @Status,
                [ScheduledAtUtc] = @ScheduledAtUtc,
                [SnoozedUntilUtc] = @SnoozedUntilUtc,
                [CancelReason] = @CancelReason,
                [Revision] = @Revision,
                [UpdatedAtUtc] = @UpdatedAtUtc,
                [UpdatedByDeviceCode] = @UpdatedByDeviceCode,
                [UpdatedByCashierId] = @UpdatedByCashierId,
                [UpdatedByCashierName] = @UpdatedByCashierName
            WHERE [BookingGuid] = @BookingGuid AND [StoreCode] = @StoreCode AND [Revision] = @ExpectedRevision;
            SET @Updated = @@ROWCOUNT;
            IF @Updated = 1
            BEGIN
                {InsertEventStatement}
            END;
        COMMIT TRANSACTION;
        SELECT @Updated;
        """;

    internal const string HasActionSql = """
        SELECT COUNT(*)
        FROM [dbo].[POSM_BalloonBookingEvent]
        WHERE [BookingGuid] = @BookingGuid AND [ActionGuid] = @ActionGuid;
        """;

    // UPDATE 自带行数上限和到期条件，已清过的不再碰。
    internal const string ClearPersonalDataSql = """
        UPDATE TOP (@Take) [dbo].[POSM_BalloonBooking]
        SET [CustomerName] = N'', [CustomerPhone] = N'', [PersonalDataClearedAtUtc] = @NowUtc
        WHERE [PersonalDataClearedAtUtc] IS NULL AND [PickupAtUtc] < @PickupBeforeUtc;
        """;

    // 清单表由主后台迁移创建；部署先后顺序出错时不能让收银机的同步一直报 500。
    internal const string InflationProductCodesSql = """
        IF OBJECT_ID(N'[dbo].[PosBalloonInflationItem]', N'U') IS NOT NULL
            SELECT [ProductCode]
            FROM [dbo].[PosBalloonInflationItem]
            WHERE [IsActive] = 1
        ELSE
            SELECT CAST(N'' AS nvarchar(50)) AS [ProductCode] WHERE 1 = 0;
        """;

    public Task<BalloonBookingRecord?> GetAsync(Guid bookingGuid, CancellationToken cancellationToken) =>
        SingleAsync(GetSql, cancellationToken, new SugarParameter("@BookingGuid", bookingGuid));

    public Task<BalloonBookingRecord?> GetActiveByOrderAsync(
        string storeCode,
        Guid orderGuid,
        CancellationToken cancellationToken) =>
        SingleAsync(
            GetActiveByOrderSql,
            cancellationToken,
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@OrderGuid", orderGuid));

    public async Task<IReadOnlyList<BalloonBookingRecord>> GetPendingAsync(
        string storeCode,
        DateTime pickupBeforeUtc,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return await dbContext.PosmDb.Ado.SqlQueryAsync<BalloonBookingRecord>(
            PendingSql,
            new SugarParameter("@StoreCode", storeCode),
            Utc("@PickupBeforeUtc", pickupBeforeUtc));
    }

    public async Task<IReadOnlyList<BalloonBookingRecord>> SearchAsync(
        BalloonBookingSearchCriteria criteria,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return await dbContext.PosmDb.Ado.SqlQueryAsync<BalloonBookingRecord>(
            SearchSql,
            new SugarParameter("@Take", criteria.Take),
            new SugarParameter("@StoreCode", criteria.StoreCode),
            Text("@Status", criteria.Status),
            Utc("@PickupFromUtc", criteria.PickupFromUtc),
            Utc("@PickupToUtc", criteria.PickupToUtc),
            Text("@Keyword", criteria.Keyword),
            Text("@PhoneKeyword", criteria.PhoneKeyword),
            new SugarParameter("@OrderGuid", criteria.OrderGuid) { DbType = System.Data.DbType.Guid });
    }

    public async Task<bool> TryInsertAsync(
        BalloonBookingRecord booking,
        BalloonBookingEventWrite write,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            await dbContext.PosmDb.Ado.ExecuteCommandAsync(
                InsertSql,
                Parameters(booking, write));
            return true;
        }
        catch (Exception exception) when (IsUniqueViolation(exception))
        {
            return false;
        }
    }

    public async Task<bool> TryUpdateAsync(
        BalloonBookingRecord booking,
        int expectedRevision,
        BalloonBookingEventWrite write,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            return await dbContext.PosmDb.Ado.GetIntAsync(
                UpdateSql,
                Parameters(booking, write, new SugarParameter("@ExpectedRevision", expectedRevision))) == 1;
        }
        catch (Exception exception) when (IsUniqueViolation(exception))
        {
            // 同一次点击的两个请求同时到：后一个撞操作记录的唯一索引，整笔回滚。
            return false;
        }
    }

    public async Task<bool> HasActionAsync(Guid bookingGuid, Guid actionGuid, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return await dbContext.PosmDb.Ado.GetIntAsync(
            HasActionSql,
            new SugarParameter("@BookingGuid", bookingGuid),
            new SugarParameter("@ActionGuid", actionGuid)) > 0;
    }

    public async Task AppendEventAsync(
        BalloonBookingRecord booking,
        BalloonBookingEventWrite write,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            await dbContext.PosmDb.Ado.ExecuteCommandAsync(
                InsertEventStatement,
                Parameters(booking, write));
        }
        catch (Exception exception) when (IsUniqueViolation(exception))
        {
            // 同一次补打重复提交：已经记过了。
        }
    }

    public async Task<int> ClearPersonalDataAsync(
        DateTime pickupBeforeUtc,
        DateTime nowUtc,
        int take,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return await dbContext.PosmDb.Ado.ExecuteCommandAsync(
            ClearPersonalDataSql,
            new SugarParameter("@Take", take),
            Utc("@NowUtc", nowUtc),
            Utc("@PickupBeforeUtc", pickupBeforeUtc));
    }

    public async Task<IReadOnlyList<string>> GetInflationProductCodesAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return await dbContext.MainDb.Ado.SqlQueryAsync<string>(InflationProductCodesSql);
    }

    private async Task<BalloonBookingRecord?> SingleAsync(
        string sql,
        CancellationToken cancellationToken,
        params SugarParameter[] parameters)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var rows = await dbContext.PosmDb.Ado.SqlQueryAsync<BalloonBookingRecord>(sql, parameters);
        return rows.Count > 0 ? rows[0] : null;
    }

    private static SugarParameter[] Parameters(
        BalloonBookingRecord booking,
        BalloonBookingEventWrite write,
        params SugarParameter[] extra) =>
        [.. BookingParameters(booking), .. EventParameters(write), .. extra];

    private static SugarParameter[] BookingParameters(BalloonBookingRecord booking) =>
    [
        new("@BookingGuid", booking.BookingGuid),
        new("@StoreCode", booking.StoreCode),
        new("@OrderGuid", booking.OrderGuid),
        new("@OrderNo", booking.OrderNo),
        Utc("@PickupAtUtc", booking.PickupAtUtc),
        new("@TimeZoneId", booking.TimeZoneId),
        new("@CustomerName", booking.CustomerName),
        new("@CustomerPhone", booking.CustomerPhone),
        Text("@Note", booking.Note),
        new("@ItemsJson", booking.ItemsJson),
        new("@OrderTotal", booking.OrderTotal) { DbType = System.Data.DbType.Decimal },
        new("@Status", booking.Status),
        Utc("@ScheduledAtUtc", booking.ScheduledAtUtc),
        Utc("@SnoozedUntilUtc", booking.SnoozedUntilUtc),
        Text("@CancelReason", booking.CancelReason),
        new("@Revision", booking.Revision),
        Utc("@CreatedAtUtc", booking.CreatedAtUtc),
        new("@CreatedByDeviceCode", booking.CreatedByDeviceCode),
        new("@CreatedByCashierId", booking.CreatedByCashierId),
        new("@CreatedByCashierName", booking.CreatedByCashierName),
        Utc("@UpdatedAtUtc", booking.UpdatedAtUtc),
        new("@UpdatedByDeviceCode", booking.UpdatedByDeviceCode),
        Text("@UpdatedByCashierId", booking.UpdatedByCashierId),
        Text("@UpdatedByCashierName", booking.UpdatedByCashierName)
    ];

    private static SugarParameter[] EventParameters(BalloonBookingEventWrite write) =>
    [
        new("@ActionGuid", write.ActionGuid),
        new("@EventType", write.EventType),
        new("@EventDeviceCode", write.DeviceCode),
        Text("@EventCashierId", write.CashierId),
        Text("@EventCashierName", write.CashierName),
        Utc("@EventAtUtc", write.NowUtc)
    ];

    // NULL 也要带类型；时间显式用 datetime2，默认按 datetime 发送会丢精度。
    private static SugarParameter Text(string name, string? value) =>
        new(name, value) { DbType = System.Data.DbType.String };

    private static SugarParameter Utc(string name, DateTime? value) =>
        new(name, value) { DbType = System.Data.DbType.DateTime2 };

    private static bool IsUniqueViolation(Exception exception)
    {
        for (var current = exception; current is not null; current = current.InnerException)
        {
            if (current is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
            {
                return true;
            }
        }

        return false;
    }
}
