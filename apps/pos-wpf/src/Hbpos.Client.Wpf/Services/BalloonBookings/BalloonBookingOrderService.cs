using System.Globalization;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Orders;
using Microsoft.Data.Sqlite;

namespace Hbpos.Client.Wpf.Services;

public enum BalloonBookingOrderLookupStatus
{
    Found,
    NotFound,

    /// <summary>本机没有这张单，又连不上服务器：可能是别的收银机收的。</summary>
    Offline
}

public sealed record BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus Status, BalloonBookingOrder? Order = null);

/// <summary>找可以登记充气的已付款订单。只读，不改订单。</summary>
public interface IBalloonBookingOrderService
{
    /// <summary>本机的一张订单；没有、是退货单或分期单时返回 null。</summary>
    Task<BalloonBookingOrder?> LoadOrderAsync(Guid orderGuid, CancellationToken cancellationToken = default);

    /// <summary>本机今天（门店当地）有充气商品的订单，最近的在前。</summary>
    Task<IReadOnlyList<BalloonBookingOrder>> ListTodayOrdersAsync(CancellationToken cancellationToken = default);

    /// <summary>扫小票条码：先找本机，再找全店。</summary>
    Task<BalloonBookingOrderLookup> FindByReceiptCodeAsync(string code, CancellationToken cancellationToken = default);
}

public sealed class BalloonBookingOrderService(
    LocalSqliteStore store,
    IRemoteOrderHistoryService remoteOrders,
    IBalloonBookingService bookings,
    DeviceAuthorizationState deviceAuthorization) : IBalloonBookingOrderService
{
    // 短码只有 8 位，服务端按「包含」找：多取一批，在本机按末 8 位严格相等再筛。
    private const int ShortCodeCandidateTake = 20;
    private const int MaximumTodayOrders = 200;

    public async Task<BalloonBookingOrder?> LoadOrderAsync(Guid orderGuid, CancellationToken cancellationToken = default)
    {
        var orders = await QueryAsync(
            "o.OrderGuid = $OrderGuid",
            cancellationToken,
            ("$OrderGuid", orderGuid.ToString())).ConfigureAwait(false);
        return orders.FirstOrDefault();
    }

    public async Task<IReadOnlyList<BalloonBookingOrder>> ListTodayOrdersAsync(CancellationToken cancellationToken = default)
    {
        if (deviceAuthorization.Current is not { } scope)
        {
            return [];
        }

        var (from, to) = BalloonBookingTime.StoreDay(bookings.ServerNow, bookings.Snapshot.TimeZoneId);
        var orders = await QueryAsync(
            """
            o.StoreCode = $StoreCode AND o.DeviceCode = $DeviceCode
            AND julianday(o.SoldAt) >= julianday($From) AND julianday(o.SoldAt) < julianday($To)
            """,
            cancellationToken,
            ("$StoreCode", scope.StoreCode),
            ("$DeviceCode", scope.DeviceCode),
            ("$From", from.ToString("O", CultureInfo.InvariantCulture)),
            ("$To", to.ToString("O", CultureInfo.InvariantCulture))).ConfigureAwait(false);
        return orders
            .Where(order => order.Items.Any(item => bookings.IsInflationItem(item.ProductCode)))
            .OrderByDescending(order => order.SoldAt)
            .Take(MaximumTodayOrders)
            .ToList();
    }

    public async Task<BalloonBookingOrderLookup> FindByReceiptCodeAsync(string code, CancellationToken cancellationToken = default)
    {
        if (!ReceiptOrderShortCode.TryNormalize(code, out var shortCode) || deviceAuthorization.Current is not { } scope)
        {
            return new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound);
        }

        var local = await QueryAsync(
            "o.StoreCode = $StoreCode AND UPPER(SUBSTR(o.OrderGuid, -8)) = $ShortCode",
            cancellationToken,
            ("$StoreCode", scope.StoreCode),
            ("$ShortCode", shortCode)).ConfigureAwait(false);
        if (local.Count > 0)
        {
            return Found(local.MaxBy(order => order.SoldAt)!);
        }

        try
        {
            var candidates = await remoteOrders.QueryAsync(
                new RemoteOrderHistoryQuery(scope.StoreCode, null, null, null, shortCode, ShortCodeCandidateTake),
                cancellationToken).ConfigureAwait(false);
            // 末 8 位撞车极少见；撞了取最近的一张，登记页会显示订单金额和商品，店员看得出不对。
            var match = candidates.Orders
                .Where(order => ReceiptOrderShortCode.Matches(order.OrderGuid, shortCode))
                .OrderByDescending(order => order.SoldAt)
                .FirstOrDefault();
            if (match is null ||
                await remoteOrders.GetDetailsAsync(match.OrderGuid, cancellationToken).ConfigureAwait(false) is not { } details)
            {
                return new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound);
            }

            var items = details.Lines
                .Where(line => line.Quantity > 0m)
                .Select(line => new BalloonBookingItemDto(
                    line.ProductCode ?? string.Empty,
                    NullIfBlank(line.ItemNumber),
                    line.DisplayName,
                    line.Quantity,
                    line.ActualAmount))
                .ToList();
            return items.Count == 0 || details.ActualAmount < 0m
                ? new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound)
                : Found(new BalloonBookingOrder(details.OrderGuid, shortCode, details.SoldAt, details.ActualAmount, items));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("BalloonBooking", $"remote order lookup failed error={ex.GetType().Name}");
            return new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.Offline);
        }
    }

    private static BalloonBookingOrderLookup Found(BalloonBookingOrder order) =>
        new(BalloonBookingOrderLookupStatus.Found, order);

    /// <summary>
    /// 只取销售行；分期单（有 LocalOrderInstallments 记录）还没付清，不能登记，直接排除。
    /// SQLite 的异步方法其实是同步执行的，放到线程池里跑。
    /// </summary>
    private Task<IReadOnlyList<BalloonBookingOrder>> QueryAsync(
        string condition,
        CancellationToken cancellationToken,
        params (string Name, object Value)[] parameters) =>
        Task.Run<IReadOnlyList<BalloonBookingOrder>>(
            async () =>
            {
                await using var connection = await store.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
                await using var command = connection.CreateCommand();
                command.CommandText = $"""
                    SELECT o.OrderGuid, o.SoldAt, o.ActualAmount,
                           l.ProductCode, l.ItemNumber, l.DisplayName, l.Quantity, l.ActualAmount
                    FROM LocalOrders o
                    JOIN LocalOrderLines l ON l.OrderGuid = o.OrderGuid
                    WHERE {condition}
                      AND l.Kind = $SaleKind
                      AND NOT EXISTS (SELECT 1 FROM LocalOrderInstallments i WHERE i.OrderGuid = o.OrderGuid)
                    ORDER BY o.OrderGuid, l.rowid;
                    """;
                command.Parameters.AddWithValue("$SaleKind", (int)OrderLineKind.Sale);
                foreach (var (name, value) in parameters)
                {
                    command.Parameters.AddWithValue(name, value);
                }

                return await ReadOrdersAsync(command, cancellationToken).ConfigureAwait(false);
            },
            cancellationToken);

    private static async Task<IReadOnlyList<BalloonBookingOrder>> ReadOrdersAsync(
        SqliteCommand command,
        CancellationToken cancellationToken)
    {
        var orders = new List<BalloonBookingOrder>();
        List<BalloonBookingItemDto> items = [];
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            var orderGuid = Guid.Parse(reader.GetString(0));
            if (orders.Count == 0 || orders[^1].OrderGuid != orderGuid)
            {
                items = [];
                orders.Add(new BalloonBookingOrder(
                    orderGuid,
                    ReceiptOrderShortCode.Create(orderGuid),
                    DateTimeOffset.Parse(reader.GetString(1), CultureInfo.InvariantCulture),
                    ReadDecimal(reader, 2),
                    items));
            }

            items.Add(new BalloonBookingItemDto(
                reader.GetString(3),
                reader.IsDBNull(4) ? null : NullIfBlank(reader.GetString(4)),
                reader.GetString(5),
                ReadDecimal(reader, 6),
                ReadDecimal(reader, 7)));
        }

        // 换货单里退的比买的多，等于没付钱，不能登记。
        return orders.Where(order => order.Total >= 0m).ToList();
    }

    private static decimal ReadDecimal(SqliteDataReader reader, int ordinal) =>
        decimal.Parse(
            Convert.ToString(reader.GetValue(ordinal), CultureInfo.InvariantCulture)!,
            NumberStyles.Number,
            CultureInfo.InvariantCulture);

    private static string? NullIfBlank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
