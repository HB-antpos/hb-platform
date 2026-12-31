using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Api.Services;

/// <summary>发起操作的收银机：门店和设备编号只取认证声明。</summary>
public sealed record BalloonBookingScope(string StoreCode, string DeviceCode);

/// <summary>
/// 操作结果。成功时只有 Booking；失败时带错误码，冲突类（已被别人处理、订单已有预定）同时带上最新的那条，
/// 收银机不用再查一次就能告诉店员现在是什么情况。
/// </summary>
public sealed record BalloonBookingResult(
    BalloonBookingDto? Booking,
    string? ErrorCode = null,
    string? Message = null)
{
    public bool Success => ErrorCode is null;
}

public interface IBalloonBookingService
{
    Task<BalloonBookingResult> CreateAsync(BalloonBookingScope scope, BalloonBookingCreateRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> CompleteAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> ReopenAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> SnoozeAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingSnoozeRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> RescheduleAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingRescheduleRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> CancelAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingCancelRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingResult> RecordReprintAsync(BalloonBookingScope scope, Guid bookingGuid, BalloonBookingReprintRequest request, CancellationToken cancellationToken);

    Task<BalloonBookingListDto> SearchAsync(BalloonBookingScope scope, BalloonBookingSearchRequest request, CancellationToken cancellationToken);

    /// <summary>收银机轮询用：本店过点的和未来 48 小时内的待充气预定。</summary>
    Task<IReadOnlyList<BalloonBookingDto>> GetPendingAsync(string storeCode, CancellationToken cancellationToken);

    Task<BalloonInflationItemSyncDto> GetInflationItemsAsync(string storeCode, string? knownHash, CancellationToken cancellationToken);
}

/// <summary>
/// 气球充气预定的规则：校验登记内容、推进状态、处理并发和重发。
/// 「什么时候弹窗」不在这里，由各收银机按取货时间、ScheduledAtUtc 和 SnoozedUntilUtc 自己算，短时间断网也会弹。
/// 日志只记预定编号，不记顾客姓名和电话。
/// </summary>
public sealed partial class BalloonBookingService(
    IBalloonBookingRepository repository,
    IStoreTimeZoneResolver timeZoneResolver,
    TimeProvider? timeProvider = null,
    ILogger<BalloonBookingService>? logger = null) : IBalloonBookingService
{
    private const int CashierIdMaxLength = 64;
    private const int CashierNameMaxLength = 128;
    private const int ItemNameMaxLength = 200;
    private const int ProductCodeMaxLength = 50;

    // 收银机时钟和服务器差一点点时，「延后到」可能刚好擦过现在。
    private static readonly TimeSpan ClockTolerance = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan LeadTolerance = TimeSpan.FromMinutes(BalloonBookingContractConstants.LeadToleranceMinutes);

    private static readonly JsonSerializerOptions ItemsJsonOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };

    private readonly TimeProvider clock = timeProvider ?? TimeProvider.System;

    public async Task<BalloonBookingResult> CreateAsync(
        BalloonBookingScope scope,
        BalloonBookingCreateRequest request,
        CancellationToken cancellationToken)
    {
        // 先认重发，再校验内容：断网补传、响应丢失后重发的请求，此刻可能已经不满足「30 分钟后」了。
        if (request.BookingGuid != Guid.Empty
            && await repository.GetAsync(request.BookingGuid, cancellationToken) is { } existing)
        {
            return IsInStore(existing, scope) ? Ok(existing) : NotFound();
        }

        var now = clock.GetUtcNow();
        if (!TryBuildBooking(scope, request, now, out var booking, out var error))
        {
            return error!;
        }

        booking.TimeZoneId = (await timeZoneResolver.ResolveAsync(scope.StoreCode, cancellationToken)).Id;
        if (await repository.GetActiveByOrderAsync(scope.StoreCode, booking.OrderGuid, cancellationToken) is { } booked)
        {
            return OrderAlreadyBooked(booked);
        }

        var write = new BalloonBookingEventWrite(
            booking.BookingGuid,
            BalloonBookingEventTypes.Created,
            scope.DeviceCode,
            booking.CreatedByCashierId,
            booking.CreatedByCashierName,
            now.UtcDateTime);
        if (await repository.TryInsertAsync(booking, write, cancellationToken))
        {
            logger?.LogInformation(
                "Balloon booking created booking={BookingGuid} store={StoreCode} device={DeviceCode}",
                booking.BookingGuid,
                scope.StoreCode,
                scope.DeviceCode);
            return Ok(booking);
        }

        // 查完到写入之间被抢先：要么是自己的重发，要么是另一台机器给同一张订单登记了。
        if (await repository.GetAsync(booking.BookingGuid, cancellationToken) is { } raced)
        {
            return IsInStore(raced, scope) ? Ok(raced) : NotFound();
        }

        return await repository.GetActiveByOrderAsync(scope.StoreCode, booking.OrderGuid, cancellationToken) is { } winner
            ? OrderAlreadyBooked(winner)
            : throw new InvalidOperationException("Balloon booking insert was rejected but no conflicting row was found.");
    }

    public Task<BalloonBookingResult> CompleteAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingActionRequest request,
        CancellationToken cancellationToken) =>
        ApplyAsync(
            scope, bookingGuid, request.ActionGuid, request.Revision, request.CashierId, request.CashierName,
            BalloonBookingEventTypes.Completed,
            requiredStatus: BalloonBookingStatuses.Pending,
            (booking, _) =>
            {
                booking.Status = BalloonBookingStatuses.Completed;
                booking.SnoozedUntilUtc = null;
                return null;
            },
            cancellationToken);

    public Task<BalloonBookingResult> ReopenAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingActionRequest request,
        CancellationToken cancellationToken) =>
        // 只能把「已充好」点错的改回来。取消过的要重新登记：那张订单可能已经有新的预定了。
        ApplyAsync(
            scope, bookingGuid, request.ActionGuid, request.Revision, request.CashierId, request.CashierName,
            BalloonBookingEventTypes.Reopened,
            requiredStatus: BalloonBookingStatuses.Completed,
            (booking, _) =>
            {
                booking.Status = BalloonBookingStatuses.Pending;
                booking.SnoozedUntilUtc = null;
                return null;
            },
            cancellationToken);

    public Task<BalloonBookingResult> SnoozeAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingSnoozeRequest request,
        CancellationToken cancellationToken) =>
        ApplyAsync(
            scope, bookingGuid, request.ActionGuid, request.Revision, request.CashierId, request.CashierName,
            BalloonBookingEventTypes.Snoozed,
            requiredStatus: BalloonBookingStatuses.Pending,
            (booking, now) =>
            {
                var until = request.SnoozedUntilUtc.UtcDateTime;
                var nowUtc = now.UtcDateTime;
                // 取货前最晚延到取货时间；已经过点的，从现在起最多再延 30 分钟。
                var latest = nowUtc < booking.PickupAtUtc
                    ? booking.PickupAtUtc
                    : nowUtc.AddMinutes(BalloonBookingContractConstants.MaximumOverdueSnoozeMinutes) + ClockTolerance;
                if (until <= nowUtc - ClockTolerance || until > latest)
                {
                    return Fail(BalloonBookingErrorCodes.SnoozeTimeInvalid, "延后的时间不对，请重新选择", booking);
                }

                booking.SnoozedUntilUtc = until;
                return null;
            },
            cancellationToken);

    public async Task<BalloonBookingResult> RescheduleAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingRescheduleRequest request,
        CancellationToken cancellationToken)
    {
        if (!HasCashier(request.CashierId, request.CashierName))
        {
            return CashierRequired();
        }

        return await ApplyAsync(
            scope, bookingGuid, request.ActionGuid, request.Revision, request.CashierId, request.CashierName,
            BalloonBookingEventTypes.Rescheduled,
            requiredStatus: BalloonBookingStatuses.Pending,
            (booking, now) =>
            {
                if (!IsPickupTimeAllowed(request.PickupAtUtc, now))
                {
                    return PickupTimeInvalid();
                }

                // 重新定了时间：提醒从现在重新算，之前的延后作废。
                booking.PickupAtUtc = request.PickupAtUtc.UtcDateTime;
                booking.ScheduledAtUtc = now.UtcDateTime;
                booking.SnoozedUntilUtc = null;
                return null;
            },
            cancellationToken);
    }

    public async Task<BalloonBookingResult> CancelAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingCancelRequest request,
        CancellationToken cancellationToken)
    {
        if (!HasCashier(request.CashierId, request.CashierName))
        {
            return CashierRequired();
        }

        var reason = request.Reason?.Trim();
        if (reason is null || !BalloonBookingCancelReasons.All.Contains(reason, StringComparer.Ordinal))
        {
            return Fail(BalloonBookingErrorCodes.Invalid, "取消原因无效");
        }

        return await ApplyAsync(
            scope, bookingGuid, request.ActionGuid, request.Revision, request.CashierId, request.CashierName,
            BalloonBookingEventTypes.Cancelled,
            requiredStatus: BalloonBookingStatuses.Pending,
            (booking, _) =>
            {
                booking.Status = BalloonBookingStatuses.Cancelled;
                booking.CancelReason = reason;
                booking.SnoozedUntilUtc = null;
                return null;
            },
            cancellationToken);
    }

    public async Task<BalloonBookingResult> RecordReprintAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        BalloonBookingReprintRequest request,
        CancellationToken cancellationToken)
    {
        if (request.ActionGuid == Guid.Empty)
        {
            return ActionGuidRequired();
        }

        var booking = await repository.GetAsync(bookingGuid, cancellationToken);
        if (booking is null || !IsInStore(booking, scope))
        {
            return NotFound();
        }

        await repository.AppendEventAsync(
            booking,
            new BalloonBookingEventWrite(
                request.ActionGuid,
                BalloonBookingEventTypes.Reprinted,
                scope.DeviceCode,
                Clip(request.CashierId, CashierIdMaxLength),
                Clip(request.CashierName, CashierNameMaxLength),
                clock.GetUtcNow().UtcDateTime),
            cancellationToken);
        return Ok(booking);
    }

    public async Task<BalloonBookingListDto> SearchAsync(
        BalloonBookingScope scope,
        BalloonBookingSearchRequest request,
        CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var limit = Math.Clamp(
            request.Limit ?? BalloonBookingContractConstants.MaximumSearchResults,
            1,
            BalloonBookingContractConstants.MaximumSearchResults);
        var keyword = Clip(request.Keyword, BalloonBookingContractConstants.MaximumOrderNoLength);
        // 电话按数字匹配：店员可能输「0412 345 678」或只输末几位；数字太少时不拿去配电话，免得什么都匹配上。
        var digits = keyword is null ? string.Empty : NormalizePhone(keyword);
        // 多取一行，用来判断后面还有没有。
        var rows = await repository.SearchAsync(
            new BalloonBookingSearchCriteria(
                scope.StoreCode,
                BalloonBookingStatuses.All.FirstOrDefault(
                    status => string.Equals(status, request.Status?.Trim(), StringComparison.OrdinalIgnoreCase)),
                request.PickupFromUtc?.UtcDateTime,
                request.PickupToUtc?.UtcDateTime,
                keyword,
                digits.Length >= 3 && digits.All(char.IsAsciiDigit) ? digits : null,
                request.OrderGuid,
                limit + 1),
            cancellationToken);
        return new BalloonBookingListDto(rows.Take(limit).Select(ToDto).ToList(), rows.Count > limit, now);
    }

    public async Task<IReadOnlyList<BalloonBookingDto>> GetPendingAsync(string storeCode, CancellationToken cancellationToken)
    {
        var before = clock.GetUtcNow().AddHours(BalloonBookingContractConstants.PendingHorizonHours).UtcDateTime;
        var rows = await repository.GetPendingAsync(storeCode, before, cancellationToken);
        return rows.Select(ToDto).ToList();
    }

    public async Task<BalloonInflationItemSyncDto> GetInflationItemsAsync(
        string storeCode,
        string? knownHash,
        CancellationToken cancellationToken)
    {
        var timeZoneId = (await timeZoneResolver.ResolveAsync(storeCode, cancellationToken)).Id;
        var codes = (await repository.GetInflationProductCodesAsync(cancellationToken))
            .Select(code => code.Trim())
            .Where(code => code.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Order(StringComparer.Ordinal)
            .ToList();
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', codes)))).ToLowerInvariant();
        return string.Equals(knownHash?.Trim(), hash, StringComparison.Ordinal)
            ? new BalloonInflationItemSyncDto(false, hash, null, timeZoneId)
            : new BalloonInflationItemSyncDto(true, hash, codes, timeZoneId);
    }

    /// <summary>
    /// 推进一个预定。顺序很重要：先认「这次点击已经成功过」，再比 Revision，最后才看状态和内容。
    /// 反过来的话，响应丢了重发的请求会被当成「已被别人处理」。
    /// </summary>
    private async Task<BalloonBookingResult> ApplyAsync(
        BalloonBookingScope scope,
        Guid bookingGuid,
        Guid actionGuid,
        int revision,
        string? cashierId,
        string? cashierName,
        string eventType,
        string requiredStatus,
        Func<BalloonBookingRecord, DateTimeOffset, BalloonBookingResult?> change,
        CancellationToken cancellationToken)
    {
        if (actionGuid == Guid.Empty)
        {
            return ActionGuidRequired();
        }

        var current = await repository.GetAsync(bookingGuid, cancellationToken);
        if (current is null || !IsInStore(current, scope))
        {
            return NotFound();
        }

        if (current.Revision != revision || current.Status != requiredStatus)
        {
            return await repository.HasActionAsync(bookingGuid, actionGuid, cancellationToken)
                ? Ok(current)
                : Conflict(current);
        }

        var now = clock.GetUtcNow();
        var next = current with { };
        if (change(next, now) is { } error)
        {
            return error;
        }

        next.Revision = current.Revision + 1;
        next.UpdatedAtUtc = now.UtcDateTime;
        next.UpdatedByDeviceCode = scope.DeviceCode;
        next.UpdatedByCashierId = Clip(cashierId, CashierIdMaxLength);
        next.UpdatedByCashierName = Clip(cashierName, CashierNameMaxLength);
        var write = new BalloonBookingEventWrite(
            actionGuid,
            eventType,
            scope.DeviceCode,
            next.UpdatedByCashierId,
            next.UpdatedByCashierName,
            now.UtcDateTime);
        if (await repository.TryUpdateAsync(next, current.Revision, write, cancellationToken))
        {
            logger?.LogInformation(
                "Balloon booking {EventType} booking={BookingGuid} store={StoreCode} device={DeviceCode} revision={Revision}",
                eventType,
                bookingGuid,
                scope.StoreCode,
                scope.DeviceCode,
                next.Revision);
            return Ok(next);
        }

        // 读完到写入之间被抢先，或同一次点击的两个请求撞在一起。
        var latest = await repository.GetAsync(bookingGuid, cancellationToken);
        if (latest is null)
        {
            return NotFound();
        }

        return await repository.HasActionAsync(bookingGuid, actionGuid, cancellationToken)
            ? Ok(latest)
            : Conflict(latest);
    }

    private static bool TryBuildBooking(
        BalloonBookingScope scope,
        BalloonBookingCreateRequest request,
        DateTimeOffset now,
        out BalloonBookingRecord booking,
        out BalloonBookingResult? error)
    {
        booking = new BalloonBookingRecord();
        error = null;
        var orderNo = SingleLine(request.OrderNo);
        var name = SingleLine(request.CustomerName);
        var phone = NormalizePhone(request.CustomerPhone);
        var note = SingleLine(request.Note);
        if (request.BookingGuid == Guid.Empty || request.OrderGuid == Guid.Empty)
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "预定编号或订单编号缺失");
        }
        else if (orderNo.Length is 0 or > BalloonBookingContractConstants.MaximumOrderNoLength)
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "订单号缺失或过长");
        }
        else if (name.Length is 0 or > BalloonBookingContractConstants.MaximumCustomerNameLength)
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "请填写姓名，最多 40 个字");
        }
        else if (!AustralianPhoneRegex().IsMatch(phone))
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "电话不对：要 04 开头的 10 位手机号，或 02 / 03 / 07 / 08 开头的座机号");
        }
        else if (note.Length > BalloonBookingContractConstants.MaximumNoteLength)
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "备注最多 80 个字");
        }
        else if (!HasCashier(request.CashierId, request.CashierName))
        {
            error = CashierRequired();
        }
        else if (request.Items is null
                 || request.Items.Count > BalloonBookingContractConstants.MaximumItems
                 || request.Items.Any(item => item is null || string.IsNullOrWhiteSpace(item.ProductCode) || string.IsNullOrWhiteSpace(item.Name)))
        {
            error = Fail(BalloonBookingErrorCodes.Invalid, "商品明细无效");
        }

        if (error is not null)
        {
            return false;
        }

        // 收银机时钟快了也不能把登记时间记到将来，否则「至少 30 分钟后」会被放松。
        var registeredAt = request.RegisteredAtUtc < now ? request.RegisteredAtUtc : now;
        if (!IsPickupTimeAllowed(request.PickupAtUtc, registeredAt))
        {
            error = PickupTimeInvalid();
            return false;
        }

        var cashierId = Clip(request.CashierId, CashierIdMaxLength)!;
        var cashierName = Clip(request.CashierName, CashierNameMaxLength)!;
        booking = new BalloonBookingRecord
        {
            BookingGuid = request.BookingGuid,
            StoreCode = scope.StoreCode,
            OrderGuid = request.OrderGuid,
            OrderNo = orderNo,
            PickupAtUtc = request.PickupAtUtc.UtcDateTime,
            CustomerName = name,
            CustomerPhone = phone,
            Note = note.Length == 0 ? null : note,
            ItemsJson = JsonSerializer.Serialize(
                request.Items!.Select(item => item with
                {
                    ProductCode = Clip(item.ProductCode, ProductCodeMaxLength)!,
                    ItemNumber = Clip(item.ItemNumber, ProductCodeMaxLength),
                    Name = Clip(SingleLine(item.Name), ItemNameMaxLength) ?? string.Empty
                }),
                ItemsJsonOptions),
            OrderTotal = request.OrderTotal,
            Status = BalloonBookingStatuses.Pending,
            ScheduledAtUtc = registeredAt.UtcDateTime,
            Revision = 1,
            CreatedAtUtc = now.UtcDateTime,
            CreatedByDeviceCode = scope.DeviceCode,
            CreatedByCashierId = cashierId,
            CreatedByCashierName = cashierName,
            UpdatedAtUtc = now.UtcDateTime,
            UpdatedByDeviceCode = scope.DeviceCode,
            UpdatedByCashierId = cashierId,
            UpdatedByCashierName = cashierName
        };
        return true;
    }

    private static bool IsPickupTimeAllowed(DateTimeOffset pickupAt, DateTimeOffset scheduledAt) =>
        pickupAt >= scheduledAt.AddMinutes(BalloonBookingContractConstants.MinimumLeadMinutes) - LeadTolerance
        && pickupAt <= scheduledAt.AddDays(BalloonBookingContractConstants.MaximumLeadDays) + LeadTolerance;

    internal static BalloonBookingDto ToDto(BalloonBookingRecord booking) =>
        new(
            booking.BookingGuid,
            booking.OrderGuid,
            booking.OrderNo,
            AsUtc(booking.PickupAtUtc),
            booking.TimeZoneId,
            booking.CustomerName,
            booking.CustomerPhone,
            booking.Note,
            JsonSerializer.Deserialize<List<BalloonBookingItemDto>>(booking.ItemsJson, ItemsJsonOptions) ?? [],
            booking.OrderTotal,
            booking.Status,
            AsUtc(booking.ScheduledAtUtc),
            booking.SnoozedUntilUtc is { } snoozedUntil ? AsUtc(snoozedUntil) : null,
            booking.CancelReason,
            booking.Revision,
            AsUtc(booking.CreatedAtUtc),
            booking.CreatedByDeviceCode,
            booking.CreatedByCashierName,
            AsUtc(booking.UpdatedAtUtc),
            booking.UpdatedByDeviceCode,
            booking.UpdatedByCashierName);

    private static bool IsInStore(BalloonBookingRecord booking, BalloonBookingScope scope) =>
        string.Equals(booking.StoreCode.Trim(), scope.StoreCode, StringComparison.OrdinalIgnoreCase);

    private static bool HasCashier(string? cashierId, string? cashierName) =>
        !string.IsNullOrWhiteSpace(cashierId) && !string.IsNullOrWhiteSpace(cashierName);

    private static BalloonBookingResult Ok(BalloonBookingRecord booking) => new(ToDto(booking));

    private static BalloonBookingResult Fail(string code, string message, BalloonBookingRecord? booking = null) =>
        new(booking is null ? null : ToDto(booking), code, message);

    private static BalloonBookingResult NotFound() => Fail(BalloonBookingErrorCodes.NotFound, "预定不存在");

    private static BalloonBookingResult CashierRequired() => Fail(BalloonBookingErrorCodes.Invalid, "要先登录收银员");

    private static BalloonBookingResult ActionGuidRequired() => Fail(BalloonBookingErrorCodes.Invalid, "操作编号缺失");

    private static BalloonBookingResult PickupTimeInvalid() =>
        Fail(BalloonBookingErrorCodes.PickupTimeInvalid, "取货时间要在 30 分钟后到 14 天内");

    private static BalloonBookingResult Conflict(BalloonBookingRecord booking) =>
        Fail(BalloonBookingErrorCodes.Conflict, "这个预定已经被处理过了", booking);

    private static BalloonBookingResult OrderAlreadyBooked(BalloonBookingRecord booking) =>
        Fail(BalloonBookingErrorCodes.OrderAlreadyBooked, "这张订单已经有预定了", booking);

    private static DateTimeOffset AsUtc(DateTime value) => new(DateTime.SpecifyKind(value, DateTimeKind.Utc));

    // 去掉空格、横线、括号和点；+61 换成开头的 0。
    private static string NormalizePhone(string? value)
    {
        var compact = PhoneSeparatorRegex().Replace(value ?? string.Empty, string.Empty);
        return compact.StartsWith("+61", StringComparison.Ordinal) ? "0" + compact[3..].TrimStart('0') : compact;
    }

    // 小票上每项只占一行：换行、制表符和连续空格压成一个空格。
    private static string SingleLine(string? value) =>
        WhitespaceRegex().Replace(value ?? string.Empty, " ").Trim();

    private static string? Clip(string? value, int maximumLength)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrEmpty(trimmed))
        {
            return null;
        }

        return trimmed.Length > maximumLength ? trimmed[..maximumLength] : trimmed;
    }

    [GeneratedRegex(@"\A0[23478][0-9]{8}\z", RegexOptions.CultureInvariant)]
    private static partial Regex AustralianPhoneRegex();

    [GeneratedRegex(@"[\s\-().]", RegexOptions.CultureInvariant)]
    private static partial Regex PhoneSeparatorRegex();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex WhitespaceRegex();
}
