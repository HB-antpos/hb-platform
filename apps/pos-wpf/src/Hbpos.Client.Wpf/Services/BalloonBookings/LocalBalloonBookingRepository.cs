using System.Globalization;
using System.Text.Json;
using Hbpos.Contracts.BalloonBookings;
using Microsoft.Data.Sqlite;

namespace Hbpos.Client.Wpf.Services;

/// <summary>本机存的一条预定。Booking 是屏幕上看到的样子，已经包含还没传上去的操作。</summary>
public sealed record BalloonBookingRow(
    string StoreCode,
    BalloonBookingDto Booking,
    // 服务器最后一次确认过的版本号；null = 服务器还没收到登记。
    // 补传只用它，不用本机估计的版本：对不上就说明别的收银机先处理了。
    int? ServerRevision,
    BalloonBookingSyncState Sync,
    // 最后一次由服务器确认的本机时间；轮询结果比它旧就不能拿来删这一条。
    DateTimeOffset? ConfirmedAt);

/// <summary>操作种类。没传上去的操作按数值存在本机，新增只能加在末尾。</summary>
public enum BalloonBookingActionKind
{
    Create,
    Complete,
    Reopen,
    Snooze,
    Cancel,
    Reprint
}

/// <summary>一次操作的内容；用不到的项为 null。</summary>
public sealed record BalloonBookingActionPayload(
    BalloonBookingActionKind Kind,
    BalloonBookingCashier? Cashier,
    DateTimeOffset? RegisteredAt = null,
    DateTimeOffset? SnoozedUntil = null,
    string? Reason = null);

/// <summary>一次还没传上去的操作，按 Seq 从小到大逐个补传。</summary>
public sealed record BalloonBookingQueuedAction(
    long Seq,
    string StoreCode,
    Guid BookingGuid,
    // 每次点击生成一个，重发不变：服务器靠它认出「这一次其实已经成功了」。
    Guid ActionGuid,
    BalloonBookingActionPayload Payload);

/// <summary>一次原子改动：要么全写进去，要么全不写。次序是先删，再存，再动队列。</summary>
public sealed record BalloonBookingChange
{
    /// <summary>删除预定，连同它没传的操作。</summary>
    public IReadOnlyList<Guid> Remove { get; init; } = [];

    public IReadOnlyList<BalloonBookingRow> Upsert { get; init; } = [];

    public IReadOnlyList<long> Dequeue { get; init; } = [];

    public IReadOnlyList<BalloonBookingQueuedAction> Enqueue { get; init; } = [];
}

/// <summary>充气商品清单快照。清单全部门店共用，时区不是，换店后要重新拿。</summary>
public sealed record BalloonInflationItemSnapshot(
    string Hash,
    IReadOnlyList<string> ProductCodes,
    string? TimeZoneStoreCode,
    string? TimeZoneId);

/// <param name="LastSeq">全部门店里用过的最大序号：换过店的收银机上，旧店没传的操作还占着号。</param>
public sealed record BalloonBookingLocalState(
    IReadOnlyList<BalloonBookingRow> Rows,
    IReadOnlyList<BalloonBookingQueuedAction> Actions,
    long LastSeq);

public interface ILocalBalloonBookingRepository
{
    Task<BalloonBookingLocalState> LoadAsync(string storeCode, CancellationToken cancellationToken = default);

    Task ApplyAsync(BalloonBookingChange change, CancellationToken cancellationToken = default);

    /// <summary>清掉取货时间早于这一刻的预定：姓名、电话不在本机长期保留。</summary>
    Task PurgeBeforeAsync(DateTimeOffset pickupBefore, CancellationToken cancellationToken = default);

    Task<BalloonInflationItemSnapshot?> LoadInflationItemsAsync(CancellationToken cancellationToken = default);

    Task SaveInflationItemsAsync(BalloonInflationItemSnapshot snapshot, CancellationToken cancellationToken = default);
}

/// <summary>
/// 充气预定的本机存储：LocalBalloonBookings（预定）与 LocalBalloonBookingActions（没传上去的操作）。
/// SQLite 的异步方法其实是同步执行的，所以都放到线程池里跑，不占界面线程。
/// </summary>
public sealed class LocalBalloonBookingRepository(
    LocalSqliteStore store,
    ILocalAppSettingsRepository settings) : ILocalBalloonBookingRepository
{
    internal const string InflationItemsKey = "BalloonBooking:InflationItems";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public Task<BalloonBookingLocalState> LoadAsync(string storeCode, CancellationToken cancellationToken = default) =>
        Task.Run(() => LoadCoreAsync(storeCode, cancellationToken), cancellationToken);

    public Task ApplyAsync(BalloonBookingChange change, CancellationToken cancellationToken = default) =>
        Task.Run(() => ApplyCoreAsync(change, cancellationToken), cancellationToken);

    public Task PurgeBeforeAsync(DateTimeOffset pickupBefore, CancellationToken cancellationToken = default) =>
        Task.Run(() => PurgeCoreAsync(pickupBefore, cancellationToken), cancellationToken);

    public async Task<BalloonInflationItemSnapshot?> LoadInflationItemsAsync(CancellationToken cancellationToken = default)
    {
        var json = await Task
            .Run(() => settings.GetValueAsync(InflationItemsKey, cancellationToken), cancellationToken)
            .ConfigureAwait(false);
        // 存坏了当没拉过：下一轮会重新拿整份。
        return TryDeserialize<BalloonInflationItemSnapshot>(json) is { ProductCodes: not null } snapshot ? snapshot : null;
    }

    public Task SaveInflationItemsAsync(BalloonInflationItemSnapshot snapshot, CancellationToken cancellationToken = default)
    {
        var json = JsonSerializer.Serialize(snapshot, JsonOptions);
        return Task.Run(() => settings.SetValueAsync(InflationItemsKey, json, cancellationToken), cancellationToken);
    }

    private async Task<BalloonBookingLocalState> LoadCoreAsync(string storeCode, CancellationToken cancellationToken)
    {
        await using var connection = await store.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        var rows = new List<BalloonBookingRow>();
        await using (var command = connection.CreateCommand())
        {
            command.CommandText = """
                SELECT BookingJson, ServerRevision, SyncState, ConfirmedAt
                FROM LocalBalloonBookings
                WHERE StoreCode = $StoreCode;
                """;
            command.Parameters.AddWithValue("$StoreCode", storeCode);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                // 一条坏数据只丢它自己，不能让整个列表打不开。
                if (TryDeserialize<BalloonBookingDto>(reader.GetString(0)) is not { Items: not null } booking ||
                    !Enum.TryParse<BalloonBookingSyncState>(reader.GetString(2), out var sync))
                {
                    continue;
                }

                rows.Add(new BalloonBookingRow(
                    storeCode,
                    booking,
                    reader.IsDBNull(1) ? null : reader.GetInt32(1),
                    sync,
                    reader.IsDBNull(3) ? null : ParseTime(reader.GetString(3))));
            }
        }

        var actions = new List<BalloonBookingQueuedAction>();
        await using (var command = connection.CreateCommand())
        {
            command.CommandText = """
                SELECT Seq, BookingGuid, ActionGuid, PayloadJson
                FROM LocalBalloonBookingActions
                WHERE StoreCode = $StoreCode
                ORDER BY Seq;
                """;
            command.Parameters.AddWithValue("$StoreCode", storeCode);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                if (TryDeserialize<BalloonBookingActionPayload>(reader.GetString(3)) is { } payload)
                {
                    actions.Add(new BalloonBookingQueuedAction(
                        reader.GetInt64(0),
                        storeCode,
                        Guid.Parse(reader.GetString(1)),
                        Guid.Parse(reader.GetString(2)),
                        payload));
                }
            }
        }

        await using var maximum = connection.CreateCommand();
        maximum.CommandText = "SELECT COALESCE(MAX(Seq), 0) FROM LocalBalloonBookingActions;";
        var lastSeq = Convert.ToInt64(
            await maximum.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false),
            CultureInfo.InvariantCulture);
        return new BalloonBookingLocalState(rows, actions, lastSeq);
    }

    private async Task ApplyCoreAsync(BalloonBookingChange change, CancellationToken cancellationToken)
    {
        await using var connection = await store.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var transaction = connection.BeginTransaction();
        foreach (var bookingGuid in change.Remove)
        {
            await ExecuteAsync(
                connection,
                transaction,
                """
                DELETE FROM LocalBalloonBookingActions WHERE BookingGuid = $BookingGuid;
                DELETE FROM LocalBalloonBookings WHERE BookingGuid = $BookingGuid;
                """,
                cancellationToken,
                ("$BookingGuid", bookingGuid.ToString("D"))).ConfigureAwait(false);
        }

        foreach (var row in change.Upsert)
        {
            await ExecuteAsync(
                connection,
                transaction,
                """
                INSERT INTO LocalBalloonBookings
                    (BookingGuid, StoreCode, PickupAtMs, BookingJson, ServerRevision, SyncState, ConfirmedAt)
                VALUES
                    ($BookingGuid, $StoreCode, $PickupAtMs, $BookingJson, $ServerRevision, $SyncState, $ConfirmedAt)
                ON CONFLICT (BookingGuid) DO UPDATE SET
                    StoreCode = excluded.StoreCode,
                    PickupAtMs = excluded.PickupAtMs,
                    BookingJson = excluded.BookingJson,
                    ServerRevision = excluded.ServerRevision,
                    SyncState = excluded.SyncState,
                    ConfirmedAt = excluded.ConfirmedAt;
                """,
                cancellationToken,
                ("$BookingGuid", row.Booking.BookingGuid.ToString("D")),
                ("$StoreCode", row.StoreCode),
                ("$PickupAtMs", row.Booking.PickupAtUtc.ToUnixTimeMilliseconds()),
                ("$BookingJson", JsonSerializer.Serialize(row.Booking, JsonOptions)),
                ("$ServerRevision", row.ServerRevision),
                ("$SyncState", row.Sync.ToString()),
                ("$ConfirmedAt", row.ConfirmedAt?.ToString("O", CultureInfo.InvariantCulture))).ConfigureAwait(false);
        }

        foreach (var seq in change.Dequeue)
        {
            await ExecuteAsync(
                connection,
                transaction,
                "DELETE FROM LocalBalloonBookingActions WHERE Seq = $Seq;",
                cancellationToken,
                ("$Seq", seq)).ConfigureAwait(false);
        }

        foreach (var action in change.Enqueue)
        {
            await ExecuteAsync(
                connection,
                transaction,
                """
                INSERT INTO LocalBalloonBookingActions (Seq, StoreCode, BookingGuid, ActionGuid, PayloadJson)
                VALUES ($Seq, $StoreCode, $BookingGuid, $ActionGuid, $PayloadJson);
                """,
                cancellationToken,
                ("$Seq", action.Seq),
                ("$StoreCode", action.StoreCode),
                ("$BookingGuid", action.BookingGuid.ToString("D")),
                ("$ActionGuid", action.ActionGuid.ToString("D")),
                ("$PayloadJson", JsonSerializer.Serialize(action.Payload, JsonOptions))).ConfigureAwait(false);
        }

        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task PurgeCoreAsync(DateTimeOffset pickupBefore, CancellationToken cancellationToken)
    {
        await using var connection = await store.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var transaction = connection.BeginTransaction();
        await ExecuteAsync(
            connection,
            transaction,
            """
            DELETE FROM LocalBalloonBookingActions
            WHERE BookingGuid IN (SELECT BookingGuid FROM LocalBalloonBookings WHERE PickupAtMs < $PickupBefore);
            DELETE FROM LocalBalloonBookings WHERE PickupAtMs < $PickupBefore;
            """,
            cancellationToken,
            ("$PickupBefore", pickupBefore.ToUnixTimeMilliseconds())).ConfigureAwait(false);
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task ExecuteAsync(
        SqliteConnection connection,
        SqliteTransaction transaction,
        string sql,
        CancellationToken cancellationToken,
        params (string Name, object? Value)[] parameters)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    private static DateTimeOffset ParseTime(string value) =>
        DateTimeOffset.Parse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);

    private static T? TryDeserialize<T>(string? json)
        where T : class
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<T>(json, JsonOptions);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
