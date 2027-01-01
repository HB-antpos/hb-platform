using System.Collections.Concurrent;
using BlazorApp.Shared.Constants;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

/// <summary>补传时服务器给出的不同结论，要让店员知道。</summary>
public enum BalloonBookingNoticeKind
{
    Conflict,
    OrderAlreadyBooked,
    NotFound,
    Rejected
}

/// <param name="Booking">最新状态（谁在哪台机器上处理的）；服务器没给时为 null。</param>
public sealed record BalloonBookingNotice(int Id, BalloonBookingNoticeKind Kind, BalloonBookingDto? Booking);

/// <param name="Records">本机存着的预定：待充气的，加上还没传上去的，按取货时间从早到晚。</param>
/// <param name="TimeZoneId">本店时区：选取货时间、显示钟点都按它；还没从服务器拿到时为 null，先用本机时区。</param>
/// <param name="Notice">最近一次「被别人先处理了」的提示；界面显示后调用 DismissNotice。</param>
public sealed record BalloonBookingSnapshot(
    IReadOnlyList<BalloonBookingRecord> Records,
    string? TimeZoneId,
    BalloonBookingNotice? Notice);

public sealed record BalloonBookingRegisterInput(
    BalloonBookingOrder Order,
    DateTimeOffset PickupAt,
    string CustomerName,
    string CustomerPhone,
    string Note,
    BalloonBookingCashier Cashier);

public enum BalloonBookingRegisterStatus
{
    /// <summary>已存好，可以打印。</summary>
    Saved,
    AlreadyBooked,
    Rejected
}

/// <param name="Synced">false 表示还没传到服务器，其他收银机暂时看不到。只在 Saved 时有意义。</param>
public sealed record BalloonBookingRegisterResult(
    BalloonBookingRegisterStatus Status,
    BalloonBookingDto? Booking,
    bool Synced = false,
    BalloonBookingFailure? Failure = null);

public enum BalloonBookingRescheduleStatus
{
    Saved,

    /// <summary>没连上服务器：改取货时间必须联网。</summary>
    Offline,
    Conflict,
    Rejected
}

public sealed record BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus Status, BalloonBookingDto? Booking = null);

public interface IBalloonBookingService
{
    /// <summary>总部按店下发的开关，默认关：关着时不出现按钮、不拉预定、不弹提醒。</summary>
    bool IsEnabled { get; }

    /// <summary>预定、清单、时区或开关有变化。可能在任意线程触发，订阅方自行切回界面线程。</summary>
    event EventHandler? Changed;

    BalloonBookingSnapshot Snapshot { get; }

    /// <summary>服务器时间（按最近一次轮询校正）。提醒按它算，收银机时钟不准也不会早弹、晚弹。</summary>
    DateTimeOffset ServerNow { get; }

    /// <summary>订单里有清单中的任意一个商品，付款完成卡片才出现「充气预定」。</summary>
    bool IsInflationItem(string? productCode);

    /// <summary>这张订单没取消的预定。</summary>
    BalloonBookingRecord? FindByOrder(Guid orderGuid);

    void DismissNotice();

    /// <summary>读回本机存的预定和清单；换了门店会重读一次，旧门店的不显示也不上传。</summary>
    Task LoadAsync(CancellationToken cancellationToken = default);

    Task<BalloonBookingRegisterResult> RegisterAsync(BalloonBookingRegisterInput input, CancellationToken cancellationToken = default);

    Task CompleteAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier);

    /// <summary>「已充好」点错了改回来。</summary>
    Task ReopenAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier);

    Task SnoozeAsync(BalloonBookingDto booking, DateTimeOffset until, BalloonBookingCashier? cashier);

    /// <summary>只取消预定，不退钱。</summary>
    Task CancelAsync(BalloonBookingDto booking, string reason, BalloonBookingCashier cashier);

    Task<BalloonBookingRescheduleResult> RescheduleAsync(
        BalloonBookingDto booking,
        DateTimeOffset pickupAt,
        BalloonBookingCashier cashier,
        CancellationToken cancellationToken = default);

    /// <summary>记一次补打：只留记录，传不上去也不影响打印。</summary>
    Task RecordReprintAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier);

    /// <summary>列表和搜索走服务器；断网时抛异常，界面改用本机存的那些。</summary>
    Task<BalloonBookingListDto> SearchAsync(BalloonBookingSearchRequest request, CancellationToken cancellationToken = default);

    /// <summary>
    /// 收下一次轮询带回来的待充气预定（过点的和未来 48 小时内的）。null 表示这次没有新列表，本机的原样保留。
    /// </summary>
    /// <param name="requestedAt">发出请求的本机时间：在那之后才由服务器确认过的，这份列表里可能还没有。</param>
    Task AcceptServerListAsync(
        IReadOnlyList<BalloonBookingDto>? bookings,
        DateTimeOffset requestedAt,
        DateTimeOffset? serverTime,
        CancellationToken cancellationToken = default);

    /// <summary>每次轮询成功后顺带做：补传没传的操作，到点了核一次充气商品清单。不等结果、不抛异常。</summary>
    void SyncInBackground();

    /// <summary>把没传的操作按先后传上去。同一时间只跑一趟；跑的过程中又有新操作就接着再跑一趟。</summary>
    Task FlushAsync();
}

/// <summary>
/// 充气预定的本机服务：存、传、合并，不碰界面和打印。
/// - 本机操作立即生效并落盘，再按先后逐个补传；断网时照常登记、处理；
/// - 两台同时操作以先到服务器的为准：补传时带上服务器最后确认过的版本号，
///   对不上（409）就丢掉本机没传的操作，换成服务器的最新状态；
/// - 所有改动排成一队依次做：先写库，再换内存里的整份状态，最后通知界面。
/// </summary>
public sealed class BalloonBookingService : IBalloonBookingService, IDisposable
{
    /// <summary>登记时最多等服务器这么久：等到了能当场发现「这张单已经登记过」，等不到就先打印，后台继续传。</summary>
    internal static readonly TimeSpan RegisterWait = TimeSpan.FromSeconds(6);

    /// <summary>
    /// 充气商品清单多久核一次。清单很少改，但后台加完货号常会马上到收银机上试，所以不能太久；
    /// 没变化时服务器只回「没变」。改这个值要同步改大屏的 BALLOON_INFLATION_ITEMS_INTERVAL_MS 和后台「充气商品」页的说明文字。
    /// </summary>
    internal static readonly TimeSpan InflationItemsInterval = TimeSpan.FromMinutes(5);

    /// <summary>48 小时边界两边的时钟差：贴着边界的预定宁可多留一会儿，不能误删。</summary>
    private static readonly TimeSpan HorizonMargin = TimeSpan.FromMinutes(5);

    /// <summary>姓名、电话在本机最多留到取货后 90 天，与服务端清空的口径一致。</summary>
    private static readonly TimeSpan Retention = TimeSpan.FromDays(90);
    private static readonly TimeSpan Horizon = TimeSpan.FromHours(BalloonBookingContractConstants.PendingHorizonHours);

    private readonly IBalloonBookingApiClient _api;
    private readonly ILocalBalloonBookingRepository _store;
    private readonly DeviceAuthorizationState _deviceAuthorization;
    private readonly IPosSettingsService _posSettings;
    private readonly TimeProvider _time;

    // 所有改动排队用的锁；State 只在拿着它时替换，读的一方拿到的永远是完整的一份。
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly object _flushSync = new();
    private readonly object _noticeSync = new();

    // 正在等登记结果的预定：被服务器拒绝时由登记页提示并删掉，不留在列表里。
    // 谁先把它取走谁说了算：超时先取走，之后服务器的结论按「没人在等」处理。
    private readonly ConcurrentDictionary<Guid, TaskCompletionSource<SettleOutcome>> _registering = new();

    private volatile State _state = State.Empty;
    private volatile Inflation _inflation = Inflation.Empty;
    private volatile BalloonBookingNotice? _notice;
    private long _clockOffsetTicks;
    private int _noticeSeq;
    private bool _lastEnabled;

    private Task _flushing = Task.CompletedTask;
    private bool _isFlushing;
    private bool _flushAgain;

    // 改时间重试要用同一个 ActionGuid：响应丢了再点一次，服务器才认得出是同一次。
    private (Guid BookingGuid, int Revision, DateTimeOffset PickupAt, Guid ActionGuid)? _lastReschedule;

    public BalloonBookingService(
        IBalloonBookingApiClient api,
        ILocalBalloonBookingRepository store,
        DeviceAuthorizationState deviceAuthorization,
        IPosSettingsService posSettings,
        TimeProvider? timeProvider = null)
    {
        _api = api;
        _store = store;
        _deviceAuthorization = deviceAuthorization;
        _posSettings = posSettings;
        _time = timeProvider ?? TimeProvider.System;
        _lastEnabled = IsEnabled;
        _posSettings.Changed += OnPosSettingsChanged;
    }

    public event EventHandler? Changed;

    public bool IsEnabled => _posSettings.Current.Find(PosSettingKeys.BalloonBookingEnabled)?.Value ?? false;

    public BalloonBookingSnapshot Snapshot
    {
        get
        {
            var records = _state.Records;
            return new BalloonBookingSnapshot(records, TimeZoneId, _notice);
        }
    }

    public DateTimeOffset ServerNow => _time.GetUtcNow() + ClockOffset;

    private TimeSpan ClockOffset => TimeSpan.FromTicks(Interlocked.Read(ref _clockOffsetTicks));

    private DeviceAuthorizationContext? Scope => _deviceAuthorization.Current;

    private string? TimeZoneId
    {
        get
        {
            var inflation = _inflation;
            return inflation.TimeZoneId is not null && inflation.TimeZoneStoreCode == Scope?.StoreCode
                ? inflation.TimeZoneId
                : null;
        }
    }

    public bool IsInflationItem(string? productCode) =>
        !string.IsNullOrWhiteSpace(productCode) && _inflation.Codes.Contains(productCode.Trim());

    public BalloonBookingRecord? FindByOrder(Guid orderGuid) =>
        _state.Records.FirstOrDefault(record =>
            record.Booking.OrderGuid == orderGuid && record.Booking.Status != BalloonBookingStatuses.Cancelled);

    public void DismissNotice()
    {
        lock (_noticeSync)
        {
            if (_notice is null)
            {
                return;
            }

            _notice = null;
        }

        Publish();
    }

    public void Dispose() => _posSettings.Changed -= OnPosSettingsChanged;

    public async Task LoadAsync(CancellationToken cancellationToken = default)
    {
        if (string.Equals(Scope?.StoreCode, _state.StoreCode, StringComparison.Ordinal))
        {
            return;
        }

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var storeCode = Scope?.StoreCode;
            if (string.Equals(storeCode, _state.StoreCode, StringComparison.Ordinal))
            {
                return;
            }

            if (storeCode is null)
            {
                _state = State.Empty;
            }
            else
            {
                await _store.PurgeBeforeAsync(_time.GetUtcNow() - Retention, cancellationToken).ConfigureAwait(false);
                var saved = await _store.LoadAsync(storeCode, cancellationToken).ConfigureAwait(false);
                var inflation = await _store.LoadInflationItemsAsync(cancellationToken).ConfigureAwait(false);
                if (inflation is not null)
                {
                    // CheckedAt 留空：换了门店马上重新核一次，时区可能不一样。
                    _inflation = Inflation.From(inflation, checkedAt: null);
                }
                else
                {
                    _inflation = _inflation with { CheckedAt = null };
                }

                _state = new State(
                    storeCode,
                    saved.Rows.ToDictionary(row => row.Booking.BookingGuid),
                    saved.Actions.OrderBy(action => action.Seq).ToList(),
                    saved.LastSeq + 1);
            }
        }
        finally
        {
            _gate.Release();
        }

        Publish();
    }

    // —— 本机操作 ——

    /// <summary>
    /// 登记：先存本机，再等服务器一小会儿。
    /// 等到「已经登记过」或「不合规」就把刚存的删掉，让店员改；断网或太慢都算存好了，照常打印。
    /// </summary>
    public async Task<BalloonBookingRegisterResult> RegisterAsync(
        BalloonBookingRegisterInput input,
        CancellationToken cancellationToken = default)
    {
        await LoadAsync(cancellationToken).ConfigureAwait(false);
        var scope = RequireScope();
        var now = ServerNow;
        // 48 小时以后的预定不在轮询里：别的收银机可能已经取消了，本机还不知道，这种交给服务器判断。
        if (FindByOrder(input.Order.OrderGuid) is { } existing &&
            (existing.Sync != BalloonBookingSyncState.Synced || existing.Booking.PickupAtUtc <= now + Horizon))
        {
            return new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.AlreadyBooked, existing.Booking);
        }

        var note = BalloonBookingForm.NormalizeSingleLine(input.Note);
        var booking = new BalloonBookingDto(
            Guid.NewGuid(),
            input.Order.OrderGuid,
            input.Order.OrderNo,
            input.PickupAt.ToUniversalTime(),
            TimeZoneId ?? LocalTimeZoneId(),
            BalloonBookingForm.NormalizeSingleLine(input.CustomerName),
            BalloonBookingForm.NormalizePhone(input.CustomerPhone),
            note.Length > 0 ? note : null,
            input.Order.Items.Take(BalloonBookingContractConstants.MaximumItems).ToList(),
            input.Order.Total,
            BalloonBookingStatuses.Pending,
            now,
            SnoozedUntilUtc: null,
            CancelReason: null,
            Revision: 0,
            now,
            scope.DeviceCode,
            input.Cashier.Name,
            now,
            scope.DeviceCode,
            input.Cashier.Name);

        var waiter = new TaskCompletionSource<SettleOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        _registering[booking.BookingGuid] = waiter;
        try
        {
            await EnqueueAsync(
                new BalloonBookingRow(scope.StoreCode, booking, null, BalloonBookingSyncState.Pending, null),
                new BalloonBookingActionPayload(BalloonBookingActionKind.Create, input.Cashier, RegisteredAt: now)).ConfigureAwait(false);
        }
        catch
        {
            _registering.TryRemove(booking.BookingGuid, out _);
            throw;
        }

        _ = FlushAsync();
        var outcome = await WaitForSettlementAsync(booking.BookingGuid, waiter).ConfigureAwait(false);
        if (outcome.Failure is { } failure)
        {
            return failure == BalloonBookingFailure.OrderAlreadyBooked
                ? new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.AlreadyBooked, outcome.Booking)
                : new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.Rejected, null, Failure: failure);
        }

        return new BalloonBookingRegisterResult(
            BalloonBookingRegisterStatus.Saved,
            _state.Rows.TryGetValue(booking.BookingGuid, out var row) ? row.Booking : booking,
            outcome.Synced);
    }

    public Task CompleteAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier) =>
        ActAsync(
            booking,
            cashier,
            new BalloonBookingActionPayload(BalloonBookingActionKind.Complete, cashier),
            current => current with { Status = BalloonBookingStatuses.Completed, SnoozedUntilUtc = null });

    public Task ReopenAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier) =>
        ActAsync(
            booking,
            cashier,
            new BalloonBookingActionPayload(BalloonBookingActionKind.Reopen, cashier),
            current => current with { Status = BalloonBookingStatuses.Pending, SnoozedUntilUtc = null });

    public Task SnoozeAsync(BalloonBookingDto booking, DateTimeOffset until, BalloonBookingCashier? cashier) =>
        ActAsync(
            booking,
            cashier,
            new BalloonBookingActionPayload(BalloonBookingActionKind.Snooze, cashier, SnoozedUntil: until.ToUniversalTime()),
            current => current with { SnoozedUntilUtc = until.ToUniversalTime() });

    public Task CancelAsync(BalloonBookingDto booking, string reason, BalloonBookingCashier cashier) =>
        ActAsync(
            booking,
            cashier,
            new BalloonBookingActionPayload(BalloonBookingActionKind.Cancel, cashier, Reason: reason),
            current => current with
            {
                Status = BalloonBookingStatuses.Cancelled,
                CancelReason = reason,
                SnoozedUntilUtc = null
            });

    public async Task RecordReprintAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier)
    {
        if (!_state.Rows.ContainsKey(booking.BookingGuid))
        {
            // 列表里搜出来的旧预定本机没有存：直接发一次，不为它在本机留一份顾客信息。
            await _api.ReprintAsync(
                booking.BookingGuid,
                new BalloonBookingReprintRequest(Guid.NewGuid(), cashier?.Id, cashier?.Name)).ConfigureAwait(false);
            return;
        }

        await ActAsync(
            booking,
            cashier,
            new BalloonBookingActionPayload(BalloonBookingActionKind.Reprint, cashier),
            patch: null).ConfigureAwait(false);
    }

    /// <summary>
    /// 改取货时间：必须联网。
    /// 服务器按收到那一刻算「至少 30 分钟后」，断网时改了、过几小时才补传，多半会被拒，
    /// 而那时顾客手里已经拿着印了新时间的单子。
    /// </summary>
    public async Task<BalloonBookingRescheduleResult> RescheduleAsync(
        BalloonBookingDto booking,
        DateTimeOffset pickupAt,
        BalloonBookingCashier cashier,
        CancellationToken cancellationToken = default)
    {
        await LoadAsync(cancellationToken).ConfigureAwait(false);
        var bookingGuid = booking.BookingGuid;
        // 之前还没传的操作先传完，服务器上的版本才对得上。
        if (_state.HasQueued(bookingGuid))
        {
            await FlushAsync().ConfigureAwait(false);
        }

        if (_state.HasQueued(bookingGuid))
        {
            return new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Offline);
        }

        var target = pickupAt.ToUniversalTime();
        var revision = _state.Rows.TryGetValue(bookingGuid, out var row)
            ? row.ServerRevision ?? booking.Revision
            : booking.Revision;
        var last = _lastReschedule;
        var actionGuid = last is { } previous &&
            previous.BookingGuid == bookingGuid &&
            previous.Revision == revision &&
            previous.PickupAt == target
            ? previous.ActionGuid
            : Guid.NewGuid();
        _lastReschedule = (bookingGuid, revision, target, actionGuid);

        BalloonBookingApiResult result;
        try
        {
            result = await _api.RescheduleAsync(
                bookingGuid,
                new BalloonBookingRescheduleRequest(actionGuid, revision, target, cashier.Id, cashier.Name),
                cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            Report("reschedule", bookingGuid, ex);
            return new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Offline);
        }

        if (result.Failure is null)
        {
            await AdoptAsync(result.Booking!).ConfigureAwait(false);
            return new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Saved, result.Booking);
        }

        if (result.Failure is BalloonBookingFailure.Conflict or BalloonBookingFailure.NotFound)
        {
            if (result.Booking is { } latest)
            {
                await AdoptAsync(latest).ConfigureAwait(false);
            }
            else
            {
                await MutateAsync(_ => new BalloonBookingChange { Remove = [bookingGuid] }).ConfigureAwait(false);
            }

            return new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Conflict, result.Booking);
        }

        return new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Rejected);
    }

    public async Task<BalloonBookingListDto> SearchAsync(
        BalloonBookingSearchRequest request,
        CancellationToken cancellationToken = default)
    {
        var result = await _api.SearchAsync(request, cancellationToken).ConfigureAwait(false);
        ApplyServerTime(result.ServerTimeUtc);
        return result;
    }

    // —— 与服务器同步 ——

    public async Task AcceptServerListAsync(
        IReadOnlyList<BalloonBookingDto>? bookings,
        DateTimeOffset requestedAt,
        DateTimeOffset? serverTime,
        CancellationToken cancellationToken = default)
    {
        await LoadAsync(cancellationToken).ConfigureAwait(false);
        ApplyServerTime(serverTime);
        // null = 服务端这次没查到预定（不是「一个都没有」）：本机的原样保留。
        if (BalloonBookingApiClient.NormalizeAll(bookings) is not { } incoming)
        {
            return;
        }

        await MutateAsync(state =>
        {
            if (Scope is not { } scope || scope.StoreCode != state.StoreCode)
            {
                return null;
            }

            var confirmedAt = _time.GetUtcNow();
            var incomingGuids = incoming.Select(booking => booking.BookingGuid).ToHashSet();
            var upsert = incoming
                // 还有操作没传：保留本机的样子和原来的版本号，让补传去分出先后。
                .Where(booking => !state.HasQueued(booking.BookingGuid))
                // 版本一样就没变；更旧的是在路上的旧列表，不能把刚确认过的新版本倒回去。
                .Where(booking => !state.Rows.TryGetValue(booking.BookingGuid, out var row) ||
                    booking.Revision > (row.ServerRevision ?? 0))
                .Select(booking => SyncedRow(scope.StoreCode, booking, confirmedAt))
                .ToList();
            // 48 小时以后的本来就不在这份列表里，不能当作被处理掉了。
            var horizon = ServerNow + Horizon - HorizonMargin;
            var remove = state.Rows.Values
                .Where(row =>
                    row.Sync == BalloonBookingSyncState.Synced &&
                    !incomingGuids.Contains(row.Booking.BookingGuid) &&
                    !state.HasQueued(row.Booking.BookingGuid) &&
                    (row.ConfirmedAt ?? DateTimeOffset.MinValue) < requestedAt &&
                    row.Booking.PickupAtUtc <= horizon)
                .Select(row => row.Booking.BookingGuid)
                .ToList();
            return upsert.Count == 0 && remove.Count == 0
                ? null
                : new BalloonBookingChange { Upsert = upsert, Remove = remove };
        }).ConfigureAwait(false);
    }

    public void SyncInBackground()
    {
        // 开关刚关掉时，之前没传完的操作也要传完。
        _ = FlushAsync();
        if (IsEnabled)
        {
            _ = RefreshInflationItemsSafelyAsync();
        }
    }

    public Task FlushAsync()
    {
        lock (_flushSync)
        {
            if (_isFlushing)
            {
                _flushAgain = true;
                return _flushing;
            }

            _isFlushing = true;
            _flushAgain = false;
            return _flushing = Task.Run(FlushLoopAsync);
        }
    }

    /// <summary>到时间了就核一次充气商品清单；失败下一轮再试，继续用本机那份。</summary>
    internal async Task RefreshInflationItemsAsync(CancellationToken cancellationToken = default)
    {
        await LoadAsync(cancellationToken).ConfigureAwait(false);
        var now = _time.GetUtcNow();
        var current = _inflation;
        if (Scope?.StoreCode is not { } storeCode ||
            (current.CheckedAt is { } checkedAt && now - checkedAt < InflationItemsInterval))
        {
            return;
        }

        var sync = await _api.GetInflationItemsAsync(current.Hash, cancellationToken).ConfigureAwait(false);
        // 请求途中换了门店：这份时区是旧店的，不采用，下一轮重新拿。
        if (Scope?.StoreCode != storeCode)
        {
            return;
        }

        // 说变了却没带清单（不该出现）时按没变处理，保留本机那一份。
        var listChanged = sync is { Changed: true, ProductCodes: not null };
        var hasTimeZone = BalloonBookingTime.IsSupportedTimeZone(sync.TimeZoneId);
        var next = new BalloonInflationItemSnapshot(
            listChanged ? sync.Hash ?? string.Empty : current.Hash,
            listChanged ? sync.ProductCodes! : current.Codes.ToList(),
            hasTimeZone ? storeCode : current.TimeZoneStoreCode,
            hasTimeZone ? sync.TimeZoneId!.Trim() : current.TimeZoneId);
        if (listChanged || next.TimeZoneId != current.TimeZoneId || next.TimeZoneStoreCode != current.TimeZoneStoreCode)
        {
            await _store.SaveInflationItemsAsync(next, cancellationToken).ConfigureAwait(false);
            _inflation = Inflation.From(next, now);
            Publish();
        }
        else
        {
            _inflation = current with { CheckedAt = now };
        }
    }

    private async Task RefreshInflationItemsSafelyAsync()
    {
        try
        {
            await RefreshInflationItemsAsync().ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            Report("inflation-items", null, ex);
        }
    }

    private async Task FlushLoopAsync()
    {
        while (true)
        {
            try
            {
                await FlushOnceAsync().ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                Report("flush", null, ex);
            }

            lock (_flushSync)
            {
                if (!_flushAgain)
                {
                    _isFlushing = false;
                    return;
                }

                // 刚好在收尾时又有新操作进来：接着再跑一趟，不用等下一次轮询。
                _flushAgain = false;
            }
        }
    }

    private async Task FlushOnceAsync()
    {
        await LoadAsync().ConfigureAwait(false);
        // 这一趟里没传成的预定：它后面的操作也先不传，次序不能乱。
        var blocked = new HashSet<Guid>();
        while (_state.Queue.FirstOrDefault(candidate => !blocked.Contains(candidate.BookingGuid)) is { } action)
        {
            if (Scope?.StoreCode != action.StoreCode)
            {
                return;
            }

            if (!_state.Rows.TryGetValue(action.BookingGuid, out var row))
            {
                await MutateAsync(_ => new BalloonBookingChange { Remove = [action.BookingGuid] }).ConfigureAwait(false);
                continue;
            }

            BalloonBookingApiResult result;
            try
            {
                result = await SendAsync(action, row).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                // 断网、超时、5xx、限流、凭据暂时失效：都留着，下一轮再传。
                Report(action.Payload.Kind.ToString(), action.BookingGuid, ex);
                blocked.Add(action.BookingGuid);
                if (_registering.TryRemove(action.BookingGuid, out var waiter))
                {
                    waiter.TrySetResult(SettleOutcome.RetryLater);
                }

                continue;
            }

            await ApplyResultAsync(action, result).ConfigureAwait(false);
        }
    }

    private Task<BalloonBookingApiResult> SendAsync(BalloonBookingQueuedAction action, BalloonBookingRow row)
    {
        var booking = row.Booking;
        var payload = action.Payload;
        var cashier = payload.Cashier;
        var revision = row.ServerRevision ?? booking.Revision;
        return payload.Kind switch
        {
            BalloonBookingActionKind.Create => _api.CreateAsync(new BalloonBookingCreateRequest(
                booking.BookingGuid,
                booking.OrderGuid,
                booking.OrderNo,
                booking.PickupAtUtc,
                booking.CustomerName,
                booking.CustomerPhone,
                booking.Note,
                booking.Items,
                booking.OrderTotal,
                payload.RegisteredAt ?? booking.CreatedAtUtc,
                cashier?.Id ?? string.Empty,
                cashier?.Name ?? string.Empty)),
            BalloonBookingActionKind.Complete => _api.CompleteAsync(
                booking.BookingGuid,
                new BalloonBookingActionRequest(action.ActionGuid, revision, cashier?.Id, cashier?.Name)),
            BalloonBookingActionKind.Reopen => _api.ReopenAsync(
                booking.BookingGuid,
                new BalloonBookingActionRequest(action.ActionGuid, revision, cashier?.Id, cashier?.Name)),
            BalloonBookingActionKind.Snooze => _api.SnoozeAsync(
                booking.BookingGuid,
                new BalloonBookingSnoozeRequest(
                    action.ActionGuid,
                    revision,
                    payload.SnoozedUntil ?? booking.PickupAtUtc,
                    cashier?.Id,
                    cashier?.Name)),
            BalloonBookingActionKind.Cancel => _api.CancelAsync(
                booking.BookingGuid,
                new BalloonBookingCancelRequest(
                    action.ActionGuid,
                    revision,
                    payload.Reason ?? BalloonBookingCancelReasons.Other,
                    cashier?.Id ?? string.Empty,
                    cashier?.Name ?? string.Empty)),
            _ => _api.ReprintAsync(
                booking.BookingGuid,
                new BalloonBookingReprintRequest(action.ActionGuid, cashier?.Id, cashier?.Name))
        };
    }

    private async Task ApplyResultAsync(BalloonBookingQueuedAction action, BalloonBookingApiResult result)
    {
        var bookingGuid = action.BookingGuid;
        TaskCompletionSource<SettleOutcome>? waiter = null;
        BalloonBookingNotice? notice = null;
        var outcome = SettleOutcome.RetryLater;
        try
        {
            await MutateAsync(state =>
            {
                // 取走等待者和决定怎么处理是同一步：取到了由登记页当场提示，取不到按没人在等处理。
                _registering.TryRemove(bookingGuid, out waiter);
                return Resolve(state, action, result, waiter is not null, out notice);
            }).ConfigureAwait(false);
            outcome = new SettleOutcome(result.Failure is null, result.Failure, result.Booking);
        }
        finally
        {
            // 写库失败也要放行登记页，不能让它一直等；操作还在队列里，下一轮再传。
            waiter?.TrySetResult(outcome);
        }

        if (notice is not null)
        {
            RaiseNotice(notice);
        }
    }

    /// <summary>服务器给了结论以后，本机要怎么改。</summary>
    private BalloonBookingChange Resolve(
        State state,
        BalloonBookingQueuedAction action,
        BalloonBookingApiResult result,
        bool isRegistering,
        out BalloonBookingNotice? notice)
    {
        notice = null;
        var bookingGuid = action.BookingGuid;
        var confirmedAt = _time.GetUtcNow();
        var kind = action.Payload.Kind;
        if (!state.Rows.TryGetValue(bookingGuid, out var row))
        {
            return new BalloonBookingChange { Remove = [bookingGuid] };
        }

        var remaining = state.Queue
            .Where(queued => queued.BookingGuid == bookingGuid && queued.Seq != action.Seq)
            .Select(queued => queued.Seq)
            .ToList();
        IReadOnlyList<long> thisOne = [action.Seq];
        IReadOnlyList<long> all = [action.Seq, .. remaining];

        if (result.Failure is null)
        {
            if (remaining.Count == 0)
            {
                return Settled(row.StoreCode, result.Booking!, confirmedAt) with { Dequeue = thisOne };
            }

            return new BalloonBookingChange
            {
                Dequeue = thisOne,
                Upsert =
                [
                    row with
                    {
                        // 补打不改预定，返回的可能是别人刚改过的版本：不能拿它给后面的操作当依据。
                        ServerRevision = kind == BalloonBookingActionKind.Reprint
                            ? row.ServerRevision
                            : result.Booking!.Revision,
                        ConfirmedAt = confirmedAt
                    }
                ]
            };
        }

        // 延后的时间在补传时已经过去了：这一次作废，后面的操作照传。
        if (result.Failure == BalloonBookingFailure.SnoozeTimeInvalid)
        {
            return remaining.Count > 0 || result.Booking is null
                ? new BalloonBookingChange { Dequeue = thisOne }
                : Settled(row.StoreCode, result.Booking, confirmedAt) with { Dequeue = thisOne };
        }

        if (kind == BalloonBookingActionKind.Create)
        {
            if (result.Failure == BalloonBookingFailure.OrderAlreadyBooked || isRegistering)
            {
                // 登记页还在等：由它当场提示。没人在等（断网补传）才另外发一条提示。
                if (!isRegistering)
                {
                    notice = new BalloonBookingNotice(0, BalloonBookingNoticeKind.OrderAlreadyBooked, result.Booking);
                }

                return new BalloonBookingChange
                {
                    Remove = [bookingGuid],
                    Upsert = result.Booking is { Status: BalloonBookingStatuses.Pending } other && !state.HasQueued(other.BookingGuid)
                        ? [SyncedRow(row.StoreCode, other, confirmedAt)]
                        : []
                };
            }

            // 已经打印给顾客了却传不上去：留在列表里标出来，不能悄悄消失。
            notice = new BalloonBookingNotice(0, BalloonBookingNoticeKind.Rejected, row.Booking);
            return new BalloonBookingChange
            {
                Dequeue = all,
                Upsert = [row with { Sync = BalloonBookingSyncState.Rejected }]
            };
        }

        if (kind != BalloonBookingActionKind.Reprint)
        {
            notice = new BalloonBookingNotice(
                0,
                result.Failure == BalloonBookingFailure.NotFound
                    ? BalloonBookingNoticeKind.NotFound
                    : BalloonBookingNoticeKind.Conflict,
                result.Booking);
        }
        else if (result.Failure != BalloonBookingFailure.NotFound)
        {
            // 补打的记录传不上去无关紧要，不打扰店员。
            return remaining.Count > 0
                ? new BalloonBookingChange { Dequeue = thisOne }
                : new BalloonBookingChange
                {
                    Dequeue = thisOne,
                    Upsert = [row with { Sync = BalloonBookingSyncState.Synced }]
                };
        }

        return result.Booking is { } latest
            ? Settled(row.StoreCode, latest, confirmedAt) with { Dequeue = all }
            : new BalloonBookingChange { Remove = [bookingGuid] };
    }

    // —— 内部 ——

    private async Task ActAsync(
        BalloonBookingDto booking,
        BalloonBookingCashier? cashier,
        BalloonBookingActionPayload payload,
        Func<BalloonBookingDto, BalloonBookingDto>? patch)
    {
        await LoadAsync().ConfigureAwait(false);
        var scope = RequireScope();
        var queued = false;
        await MutateAsync(state =>
        {
            state.Rows.TryGetValue(booking.BookingGuid, out var row);
            if (row?.Sync == BalloonBookingSyncState.Rejected)
            {
                // 服务器没收下这个登记，后面的操作也没处可传：只改本机，处理完就删掉。
                if (patch is null)
                {
                    return null;
                }

                var changed = patch(row.Booking);
                return changed.Status == BalloonBookingStatuses.Pending
                    ? new BalloonBookingChange { Upsert = [row with { Booking = changed }] }
                    : new BalloonBookingChange { Remove = [booking.BookingGuid] };
            }

            // 列表里搜出来、本机没存的预定：先按服务器的样子存一份，再走同一条路。
            var current = row ?? new BalloonBookingRow(
                scope.StoreCode,
                booking,
                booking.Revision,
                BalloonBookingSyncState.Synced,
                ConfirmedAt: null);
            var next = patch is null
                ? current.Booking
                : patch(current.Booking) with
                {
                    UpdatedAtUtc = ServerNow,
                    UpdatedByDeviceCode = scope.DeviceCode,
                    UpdatedByCashierName = cashier?.Name
                };
            queued = true;
            return new BalloonBookingChange
            {
                Upsert = [current with { Booking = next, Sync = BalloonBookingSyncState.Pending }],
                Enqueue = [NewAction(state, current.StoreCode, booking.BookingGuid, payload)]
            };
        }).ConfigureAwait(false);
        if (queued)
        {
            _ = FlushAsync();
        }
    }

    private Task EnqueueAsync(BalloonBookingRow row, BalloonBookingActionPayload payload) =>
        MutateAsync(state => new BalloonBookingChange
        {
            Upsert = [row],
            Enqueue = [NewAction(state, row.StoreCode, row.Booking.BookingGuid, payload)]
        });

    private static BalloonBookingQueuedAction NewAction(
        State state,
        string storeCode,
        Guid bookingGuid,
        BalloonBookingActionPayload payload) =>
        new(state.NextSeq, storeCode, bookingGuid, Guid.NewGuid(), payload);

    private Task AdoptAsync(BalloonBookingDto booking) =>
        MutateAsync(_ => Scope?.StoreCode is { } storeCode ? Settled(storeCode, booking, _time.GetUtcNow()) : null);

    /// <summary>服务器给出了最终样子：还待充气就存成已同步，处理完的本机不再留（姓名电话不多存）。</summary>
    private static BalloonBookingChange Settled(string storeCode, BalloonBookingDto booking, DateTimeOffset confirmedAt) =>
        booking.Status == BalloonBookingStatuses.Pending
            ? new BalloonBookingChange { Upsert = [SyncedRow(storeCode, booking, confirmedAt)] }
            : new BalloonBookingChange { Remove = [booking.BookingGuid] };

    private static BalloonBookingRow SyncedRow(string storeCode, BalloonBookingDto booking, DateTimeOffset confirmedAt) =>
        new(storeCode, booking, booking.Revision, BalloonBookingSyncState.Synced, confirmedAt);

    /// <summary>
    /// 排队执行一次改动：算出要改什么（同步），写库，写成了才换内存。
    /// 写库失败时内存保持原样，界面上不会出现「看着存了、重启就没了」的预定。
    /// </summary>
    private async Task MutateAsync(Func<State, BalloonBookingChange?> decide)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (decide(_state) is not { } change)
            {
                return;
            }

            await _store.ApplyAsync(change).ConfigureAwait(false);
            _state = _state.With(change);
        }
        finally
        {
            _gate.Release();
        }

        Publish();
    }

    private async Task<SettleOutcome> WaitForSettlementAsync(
        Guid bookingGuid,
        TaskCompletionSource<SettleOutcome> waiter)
    {
        try
        {
            return await waiter.Task.WaitAsync(RegisterWait, _time).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            // 取得到：真的没等到。取不到：补传那边刚刚拿到结论，马上就会给。
            return _registering.TryRemove(bookingGuid, out _)
                ? SettleOutcome.RetryLater
                : await waiter.Task.ConfigureAwait(false);
        }
    }

    private void RaiseNotice(BalloonBookingNotice notice)
    {
        lock (_noticeSync)
        {
            _noticeSeq++;
            _notice = notice with { Id = _noticeSeq };
        }

        Publish();
    }

    private void ApplyServerTime(DateTimeOffset? serverTime)
    {
        if (serverTime is not { Year: >= 2020 } value)
        {
            return;
        }

        var offset = value - _time.GetUtcNow();
        // 网络快慢会让差值每次都抖一点；一秒以内不算变，免得每次轮询都重画。
        if ((offset - ClockOffset).Duration() < TimeSpan.FromSeconds(1))
        {
            return;
        }

        Interlocked.Exchange(ref _clockOffsetTicks, offset.Ticks);
        Publish();
    }

    private void OnPosSettingsChanged(object? sender, EventArgs e)
    {
        var enabled = IsEnabled;
        if (enabled == _lastEnabled)
        {
            return;
        }

        _lastEnabled = enabled;
        Publish();
    }

    private void Publish()
    {
        try
        {
            Changed?.Invoke(this, EventArgs.Empty);
        }
        catch (Exception ex)
        {
            // 界面刷新出错不能让登记、补传跟着失败。
            Report("notify", null, ex);
        }
    }

    // 日志只记预定编号，不写顾客姓名和电话。
    private static void Report(string action, Guid? bookingGuid, Exception ex) =>
        ConsoleLog.Write("BalloonBooking", $"{action} failed id={bookingGuid?.ToString("D") ?? "-"} error={ex.GetType().Name}");

    private DeviceAuthorizationContext RequireScope() =>
        Scope ?? throw new InvalidOperationException("Balloon booking requires a registered device.");

    // 还没从服务器拿到本店时区：先记收银机自己的（Windows 时区名换成 IANA）。
    private static string LocalTimeZoneId()
    {
        var local = TimeZoneInfo.Local;
        return local.HasIanaId
            ? local.Id
            : TimeZoneInfo.TryConvertWindowsIdToIanaId(local.Id, out var iana) ? iana : string.Empty;
    }

    private sealed record SettleOutcome(bool Synced, BalloonBookingFailure? Failure, BalloonBookingDto? Booking)
    {
        public static SettleOutcome RetryLater { get; } = new(false, null, null);
    }

    private sealed record Inflation(
        string Hash,
        IReadOnlySet<string> Codes,
        string? TimeZoneStoreCode,
        string? TimeZoneId,
        DateTimeOffset? CheckedAt)
    {
        public static Inflation Empty { get; } = From(new BalloonInflationItemSnapshot(string.Empty, [], null, null), null);

        // 商品编码不分大小写：主库排序规则就不分。
        public static Inflation From(BalloonInflationItemSnapshot snapshot, DateTimeOffset? checkedAt) => new(
            snapshot.Hash,
            snapshot.ProductCodes
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code.Trim())
                .ToHashSet(StringComparer.OrdinalIgnoreCase),
            snapshot.TimeZoneStoreCode,
            snapshot.TimeZoneId,
            checkedAt);
    }

    /// <summary>内存里的整份状态；每次改动换一份新的，不就地修改。</summary>
    private sealed class State(
        string? storeCode,
        IReadOnlyDictionary<Guid, BalloonBookingRow> rows,
        IReadOnlyList<BalloonBookingQueuedAction> queue,
        long nextSeq)
    {
        public static State Empty { get; } = new(null, new Dictionary<Guid, BalloonBookingRow>(), [], 1);

        public string? StoreCode { get; } = storeCode;

        public IReadOnlyDictionary<Guid, BalloonBookingRow> Rows { get; } = rows;

        public IReadOnlyList<BalloonBookingQueuedAction> Queue { get; } = queue;

        public long NextSeq { get; } = nextSeq;

        public IReadOnlyList<BalloonBookingRecord> Records { get; } = rows.Values
            .Select(row => new BalloonBookingRecord(row.Booking, row.Sync))
            .OrderBy(record => record.Booking.PickupAtUtc)
            .ToList();

        public bool HasQueued(Guid bookingGuid) => Queue.Any(action => action.BookingGuid == bookingGuid);

        public State With(BalloonBookingChange change)
        {
            var nextRows = new Dictionary<Guid, BalloonBookingRow>(Rows);
            foreach (var bookingGuid in change.Remove)
            {
                nextRows.Remove(bookingGuid);
            }

            foreach (var row in change.Upsert)
            {
                nextRows[row.Booking.BookingGuid] = row;
            }

            var nextQueue = Queue
                .Where(action => !change.Remove.Contains(action.BookingGuid) && !change.Dequeue.Contains(action.Seq))
                .Concat(change.Enqueue)
                .ToList();
            var seq = change.Enqueue.Count == 0 ? NextSeq : change.Enqueue.Max(action => action.Seq) + 1;
            return new State(StoreCode, nextRows, nextQueue, seq);
        }
    }
}
