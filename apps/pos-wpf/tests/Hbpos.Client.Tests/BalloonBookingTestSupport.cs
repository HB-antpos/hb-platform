using System.ComponentModel;
using System.Globalization;
using System.IO;
using BlazorApp.Shared.Constants;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Tests;

/// <summary>充气预定测试共用的样例数据。</summary>
internal static class BalloonBookingTestData
{
    public const string Brisbane = "Australia/Brisbane";
    public const string Sydney = "Australia/Sydney";

    public static readonly BalloonBookingCashier Amy = new("c1", "Amy");

    public static IReadOnlyList<BalloonBookingItemDto> SampleItems { get; } =
    [
        new("P-BALLOON", "L301", "Bouquet", 2m, 39.98m),
        new("P-PLATES", "N120", "Party plates", 1m, 4.99m)
    ];

    public static DateTimeOffset At(string iso) => DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture);

    public static BalloonBookingDto Booking(DateTimeOffset pickupAt, DateTimeOffset? scheduledAt = null)
    {
        var createdAt = scheduledAt ?? pickupAt.AddDays(-1);
        return new BalloonBookingDto(
            Guid.NewGuid(),
            Guid.NewGuid(),
            "6E0F13AB",
            pickupAt,
            Brisbane,
            "Sarah Chen",
            "0412345678",
            Note: null,
            SampleItems,
            44.97m,
            BalloonBookingStatuses.Pending,
            createdAt,
            SnoozedUntilUtc: null,
            CancelReason: null,
            Revision: 1,
            createdAt,
            "POS_2",
            "Mia",
            createdAt,
            "POS_2",
            "Mia");
    }

    public static BalloonBookingOrder Order(DateTimeOffset soldAt, Guid? orderGuid = null)
    {
        var guid = orderGuid ?? Guid.NewGuid();
        return new BalloonBookingOrder(guid, ReceiptOrderShortCode.Create(guid), soldAt, 44.97m, SampleItems);
    }
}

/// <summary>「充气预定」开关可以随时切换的业务开关替身。</summary>
internal sealed class FakeBalloonSwitch : IPosSettingsService
{
    public event EventHandler? Changed;

    public PosSettingsView Current { get; private set; } = ViewOf(true);

    public bool IsCashMovementEnabled => false;

    public void Set(bool enabled)
    {
        Current = ViewOf(enabled);
        Changed?.Invoke(this, EventArgs.Empty);
    }

    public Task<PosSettingsView> RefreshAsync(CancellationToken cancellationToken = default) => Task.FromResult(Current);

    public Task<PosSettingChangeOutcome> TrySetAsync(
        string key,
        bool value,
        Hbpos.Contracts.Cashiers.CashierSessionDto? actor,
        CancellationToken cancellationToken = default) => throw new NotSupportedException();

    public Task<PosSettingsSyncResult> SyncNowAsync(CancellationToken cancellationToken = default) =>
        throw new NotSupportedException();

    public Task<PosSettingsSyncResult?> RunScheduledTickAsync(CancellationToken cancellationToken = default) =>
        throw new NotSupportedException();

    public void ReportConnectivity(bool isOnline)
    {
    }

    private static PosSettingsView ViewOf(bool enabled) => new(
        [new PosSettingState(PosSettingKeys.BalloonBookingEnabled, enabled, "store", true, true, false)],
        true,
        null);
}

/// <summary>
/// 按服务端规则写的假服务器：先认重发、再比版本和状态、最后看内容，与 Hbpos.Api 的 BalloonBookingService 同一个次序。
/// 补传在线程池里跑，所有成员都加锁。
/// </summary>
internal sealed class FakeBalloonServer(TimeProvider clock) : IBalloonBookingApiClient
{
    private static readonly TimeSpan MinimumLead = TimeSpan.FromMinutes(25);
    private readonly object _sync = new();
    private readonly Dictionary<Guid, BalloonBookingDto> _bookings = [];
    private readonly HashSet<Guid> _actions = [];
    private readonly List<string> _calls = [];

    public bool Offline { get; set; }

    /// <summary>处理了但响应丢在路上：服务器已经改了，客户端只看到断网。</summary>
    public bool LoseNextResponse { get; set; }

    /// <summary>设了以后，登记请求等它完成才有结果。</summary>
    public Task? CreateGate { get; set; }

    public IReadOnlyList<string> ProductCodes { get; set; } = ["P-BALLOON"];

    public string? TimeZoneId { get; set; } = BalloonBookingTestData.Sydney;

    public IReadOnlyList<string> Calls
    {
        get
        {
            lock (_sync)
            {
                return [.. _calls];
            }
        }
    }

    public int Count
    {
        get
        {
            lock (_sync)
            {
                return _bookings.Count;
            }
        }
    }

    private DateTimeOffset Now => clock.GetUtcNow();

    public void ClearCalls()
    {
        lock (_sync)
        {
            _calls.Clear();
        }
    }

    public BalloonBookingDto Get(Guid bookingGuid)
    {
        lock (_sync)
        {
            return _bookings[bookingGuid];
        }
    }

    public void Delete(Guid bookingGuid)
    {
        lock (_sync)
        {
            _bookings.Remove(bookingGuid);
        }
    }

    /// <summary>轮询带回的那一份：待充气的，过点的和未来 48 小时内的。</summary>
    public IReadOnlyList<BalloonBookingDto> List()
    {
        lock (_sync)
        {
            return _bookings.Values
                .Where(booking => booking.Status == BalloonBookingStatuses.Pending && booking.PickupAtUtc <= Now.AddHours(48))
                .ToList();
        }
    }

    public async Task<BalloonBookingApiResult> CreateAsync(
        BalloonBookingCreateRequest request,
        CancellationToken cancellationToken = default)
    {
        if (CreateGate is { } gate)
        {
            await gate;
        }

        return Reply("create", () =>
        {
            if (_bookings.TryGetValue(request.BookingGuid, out var same))
            {
                return new BalloonBookingApiResult(same);
            }

            var booked = _bookings.Values.FirstOrDefault(booking =>
                booking.OrderGuid == request.OrderGuid && booking.Status != BalloonBookingStatuses.Cancelled);
            if (booked is not null)
            {
                return new BalloonBookingApiResult(booked, BalloonBookingFailure.OrderAlreadyBooked);
            }

            var registeredAt = request.RegisteredAtUtc < Now ? request.RegisteredAtUtc : Now;
            if (request.PickupAtUtc < registeredAt + MinimumLead)
            {
                return new BalloonBookingApiResult(null, BalloonBookingFailure.PickupTimeInvalid);
            }

            var created = new BalloonBookingDto(
                request.BookingGuid,
                request.OrderGuid,
                request.OrderNo,
                request.PickupAtUtc,
                BalloonBookingTestData.Brisbane,
                request.CustomerName,
                request.CustomerPhone,
                request.Note,
                request.Items,
                request.OrderTotal,
                BalloonBookingStatuses.Pending,
                registeredAt,
                null,
                null,
                1,
                Now,
                "SERVER",
                request.CashierName,
                Now,
                "SERVER",
                request.CashierName);
            _bookings.Add(created.BookingGuid, created);
            return new BalloonBookingApiResult(created);
        });
    }

    public Task<BalloonBookingApiResult> CompleteAsync(Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken = default) =>
        ActAsync("complete", bookingGuid, request.ActionGuid, request.Revision, request.CashierName, BalloonBookingStatuses.Pending,
            booking => booking with { Status = BalloonBookingStatuses.Completed, SnoozedUntilUtc = null });

    public Task<BalloonBookingApiResult> ReopenAsync(Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken = default) =>
        ActAsync("reopen", bookingGuid, request.ActionGuid, request.Revision, request.CashierName, BalloonBookingStatuses.Completed,
            booking => booking with { Status = BalloonBookingStatuses.Pending });

    public Task<BalloonBookingApiResult> SnoozeAsync(Guid bookingGuid, BalloonBookingSnoozeRequest request, CancellationToken cancellationToken = default) =>
        ActAsync("snooze", bookingGuid, request.ActionGuid, request.Revision, request.CashierName, BalloonBookingStatuses.Pending,
            booking => booking with { SnoozedUntilUtc = request.SnoozedUntilUtc },
            request.SnoozedUntilUtc > Now ? null : BalloonBookingFailure.SnoozeTimeInvalid);

    public Task<BalloonBookingApiResult> RescheduleAsync(Guid bookingGuid, BalloonBookingRescheduleRequest request, CancellationToken cancellationToken = default) =>
        ActAsync("reschedule", bookingGuid, request.ActionGuid, request.Revision, request.CashierName, BalloonBookingStatuses.Pending,
            booking => booking with { PickupAtUtc = request.PickupAtUtc, ScheduledAtUtc = Now, SnoozedUntilUtc = null },
            request.PickupAtUtc >= Now + MinimumLead ? null : BalloonBookingFailure.PickupTimeInvalid);

    public Task<BalloonBookingApiResult> CancelAsync(Guid bookingGuid, BalloonBookingCancelRequest request, CancellationToken cancellationToken = default) =>
        ActAsync("cancel", bookingGuid, request.ActionGuid, request.Revision, request.CashierName, BalloonBookingStatuses.Pending,
            booking => booking with { Status = BalloonBookingStatuses.Cancelled, CancelReason = request.Reason });

    public Task<BalloonBookingApiResult> ReprintAsync(Guid bookingGuid, BalloonBookingReprintRequest request, CancellationToken cancellationToken = default) =>
        ReplyAsync("reprint", () => _bookings.TryGetValue(bookingGuid, out var booking)
            ? new BalloonBookingApiResult(booking)
            : new BalloonBookingApiResult(null, BalloonBookingFailure.NotFound));

    public Task<BalloonBookingListDto> SearchAsync(BalloonBookingSearchRequest request, CancellationToken cancellationToken = default)
    {
        lock (_sync)
        {
            return Offline
                ? Task.FromException<BalloonBookingListDto>(new IOException("offline"))
                : Task.FromResult(new BalloonBookingListDto(
                    _bookings.Values.Where(booking => booking.Status == request.Status).ToList(),
                    false,
                    Now));
        }
    }

    public Task<BalloonInflationItemSyncDto> GetInflationItemsAsync(string? knownHash, CancellationToken cancellationToken = default)
    {
        lock (_sync)
        {
            _calls.Add("inflation-items");
            var hash = string.Join(',', ProductCodes);
            var changed = knownHash != hash;
            return Task.FromResult(new BalloonInflationItemSyncDto(changed, hash, changed ? ProductCodes : null, TimeZoneId));
        }
    }

    private Task<BalloonBookingApiResult> ActAsync(
        string name,
        Guid bookingGuid,
        Guid actionGuid,
        int revision,
        string? cashierName,
        string requiredStatus,
        Func<BalloonBookingDto, BalloonBookingDto> patch,
        BalloonBookingFailure? invalid = null) =>
        ReplyAsync(name, () =>
        {
            if (!_bookings.TryGetValue(bookingGuid, out var current))
            {
                return new BalloonBookingApiResult(null, BalloonBookingFailure.NotFound);
            }

            if (current.Revision != revision || current.Status != requiredStatus)
            {
                return _actions.Contains(actionGuid)
                    ? new BalloonBookingApiResult(current)
                    : new BalloonBookingApiResult(current, BalloonBookingFailure.Conflict);
            }

            if (invalid is not null)
            {
                return new BalloonBookingApiResult(current, invalid);
            }

            var next = patch(current) with
            {
                Revision = current.Revision + 1,
                UpdatedAtUtc = Now,
                UpdatedByCashierName = cashierName
            };
            _actions.Add(actionGuid);
            _bookings[bookingGuid] = next;
            return new BalloonBookingApiResult(next);
        });

    private Task<BalloonBookingApiResult> ReplyAsync(string name, Func<BalloonBookingApiResult> run)
    {
        try
        {
            return Task.FromResult(Reply(name, run));
        }
        catch (IOException ex)
        {
            return Task.FromException<BalloonBookingApiResult>(ex);
        }
    }

    private BalloonBookingApiResult Reply(string name, Func<BalloonBookingApiResult> run)
    {
        lock (_sync)
        {
            _calls.Add(name);
            if (Offline)
            {
                throw new IOException("offline");
            }

            var result = run();
            if (LoseNextResponse)
            {
                LoseNextResponse = false;
                throw new IOException("timeout");
            }

            return result;
        }
    }
}

/// <summary>界面测试用的预定服务：操作立刻生效，不联网也不落盘；真实的存储和补传由 BalloonBookingServiceTests 覆盖。</summary>
internal sealed class FakeBalloonBookingService(TimeProvider clock) : IBalloonBookingService
{
    private readonly List<BalloonBookingRecord> _records = [];

    public event EventHandler? Changed;

    public bool IsEnabled { get; private set; } = true;

    public string? TimeZoneId { get; set; } = BalloonBookingTestData.Brisbane;

    public BalloonBookingNotice? Notice { get; set; }

    public HashSet<string> InflationItems { get; } = ["P-BALLOON"];

    public BalloonBookingSnapshot Snapshot => new([.. _records], TimeZoneId, Notice);

    public DateTimeOffset ServerNow => clock.GetUtcNow();

    /// <summary>最近几次操作，例如「complete:Amy」。</summary>
    public List<string> Actions { get; } = [];

    public List<BalloonBookingRegisterInput> Registered { get; } = [];

    public List<BalloonBookingSearchRequest> Searches { get; } = [];

    /// <summary>设了以后，下一次操作抛出它。</summary>
    public Exception? NextFailure { get; set; }

    public Func<BalloonBookingRegisterInput, Task<BalloonBookingRegisterResult>>? RegisterHandler { get; set; }

    public Func<BalloonBookingDto, DateTimeOffset, BalloonBookingRescheduleResult>? RescheduleHandler { get; set; }

    public Func<BalloonBookingSearchRequest, Task<BalloonBookingListDto>>? SearchHandler { get; set; }

    public int LoadCount { get; private set; }

    public BalloonBookingDto Add(BalloonBookingDto booking, BalloonBookingSyncState sync = BalloonBookingSyncState.Synced)
    {
        _records.RemoveAll(record => record.Booking.BookingGuid == booking.BookingGuid);
        _records.Add(new BalloonBookingRecord(booking, sync));
        _records.Sort((left, right) => left.Booking.PickupAtUtc.CompareTo(right.Booking.PickupAtUtc));
        Publish();
        return booking;
    }

    public void Remove(BalloonBookingDto booking)
    {
        _records.RemoveAll(record => record.Booking.BookingGuid == booking.BookingGuid);
        Publish();
    }

    public void SetEnabled(bool enabled)
    {
        IsEnabled = enabled;
        Publish();
    }

    public void Publish() => Changed?.Invoke(this, EventArgs.Empty);

    public bool IsInflationItem(string? productCode) => productCode is not null && InflationItems.Contains(productCode);

    public BalloonBookingRecord? FindByOrder(Guid orderGuid) => _records.FirstOrDefault(record =>
        record.Booking.OrderGuid == orderGuid && record.Booking.Status != BalloonBookingStatuses.Cancelled);

    public void DismissNotice()
    {
        Notice = null;
        Publish();
    }

    public Task LoadAsync(CancellationToken cancellationToken = default)
    {
        LoadCount++;
        return Task.CompletedTask;
    }

    public Task<BalloonBookingRegisterResult> RegisterAsync(
        BalloonBookingRegisterInput input,
        CancellationToken cancellationToken = default)
    {
        Registered.Add(input);
        if (RegisterHandler is not null)
        {
            return RegisterHandler(input);
        }

        return Task.FromResult(new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.Saved, Save(input), Synced: true));
    }

    public BalloonBookingDto Save(BalloonBookingRegisterInput input) => Add(
        BalloonBookingTestData.Booking(input.PickupAt, ServerNow) with
        {
            OrderGuid = input.Order.OrderGuid,
            OrderNo = input.Order.OrderNo,
            CustomerName = input.CustomerName,
            CustomerPhone = input.CustomerPhone,
            Note = input.Note
        });

    public Task CompleteAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier) => ActAsync(
        $"complete:{cashier?.Name ?? "-"}",
        () => Remove(booking));

    public Task ReopenAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier) => ActAsync(
        $"reopen:{cashier?.Name ?? "-"}",
        () => Add(booking with { Status = BalloonBookingStatuses.Pending, Revision = booking.Revision + 1 }));

    public Task SnoozeAsync(BalloonBookingDto booking, DateTimeOffset until, BalloonBookingCashier? cashier) => ActAsync(
        $"snooze {(until - ServerNow).TotalMinutes:0}:{cashier?.Name ?? "-"}",
        () => Add(booking with { SnoozedUntilUtc = until, Revision = booking.Revision + 1 }));

    public Task CancelAsync(BalloonBookingDto booking, string reason, BalloonBookingCashier cashier) => ActAsync(
        $"cancel {reason}:{cashier.Name}",
        () => Remove(booking));

    public Task<BalloonBookingRescheduleResult> RescheduleAsync(
        BalloonBookingDto booking,
        DateTimeOffset pickupAt,
        BalloonBookingCashier cashier,
        CancellationToken cancellationToken = default)
    {
        Actions.Add($"reschedule {(pickupAt - booking.PickupAtUtc).TotalMinutes:0}:{cashier.Name}");
        if (RescheduleHandler is not null)
        {
            return Task.FromResult(RescheduleHandler(booking, pickupAt));
        }

        var saved = Add(booking with
        {
            PickupAtUtc = pickupAt,
            ScheduledAtUtc = ServerNow,
            SnoozedUntilUtc = null,
            Revision = booking.Revision + 1
        });
        return Task.FromResult(new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Saved, saved));
    }

    public Task RecordReprintAsync(BalloonBookingDto booking, BalloonBookingCashier? cashier) =>
        ActAsync($"reprint:{cashier?.Name ?? "-"}", () => { });

    public Task<BalloonBookingListDto> SearchAsync(
        BalloonBookingSearchRequest request,
        CancellationToken cancellationToken = default)
    {
        Searches.Add(request);
        return SearchHandler is not null
            ? SearchHandler(request)
            : Task.FromResult(new BalloonBookingListDto(
                _records.Select(record => record.Booking).Where(booking => booking.Status == request.Status).ToList(),
                false,
                ServerNow));
    }

    public Task AcceptServerListAsync(
        IReadOnlyList<BalloonBookingDto>? bookings,
        DateTimeOffset requestedAt,
        DateTimeOffset? serverTime,
        CancellationToken cancellationToken = default)
    {
        Actions.Add($"accept {bookings?.Count.ToString() ?? "null"}");
        return TakeFailure() is { } failure ? Task.FromException(failure) : Task.CompletedTask;
    }

    public void SyncInBackground() => Actions.Add("sync");

    public Task FlushAsync() => Task.CompletedTask;

    private Task ActAsync(string action, Action apply)
    {
        Actions.Add(action);
        if (TakeFailure() is { } failure)
        {
            return Task.FromException(failure);
        }

        apply();
        return Task.CompletedTask;
    }

    private Exception? TakeFailure()
    {
        var failure = NextFailure;
        NextFailure = null;
        return failure;
    }
}

internal sealed class FakeBalloonOrders : IBalloonBookingOrderService
{
    public Dictionary<Guid, BalloonBookingOrder> Orders { get; } = [];

    public Func<string, Task<BalloonBookingOrderLookup>> Lookup { get; set; } =
        _ => Task.FromResult(new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound));

    public BalloonBookingOrder Add(BalloonBookingOrder order) => Orders[order.OrderGuid] = order;

    public Task<BalloonBookingOrder?> LoadOrderAsync(Guid orderGuid, CancellationToken cancellationToken = default) =>
        Task.FromResult(Orders.GetValueOrDefault(orderGuid));

    public Task<IReadOnlyList<BalloonBookingOrder>> ListTodayOrdersAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult<IReadOnlyList<BalloonBookingOrder>>(Orders.Values.OrderByDescending(order => order.SoldAt).ToList());

    public Task<BalloonBookingOrderLookup> FindByReceiptCodeAsync(string code, CancellationToken cancellationToken = default) =>
        Lookup(code);
}

internal sealed class FakeBalloonPrinter : IBalloonBookingPrintService
{
    public bool Succeeds { get; set; } = true;

    public List<(BalloonBookingDto Booking, DateTimeOffset? SoldAt, bool IsReprint)> Jobs { get; } = [];

    /// <summary>设了以后，打印等它完成才结束。</summary>
    public Task? Gate { get; set; }

    public async Task<bool> PrintAsync(
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        CancellationToken cancellationToken = default)
    {
        Jobs.Add((booking, soldAt, isReprint));
        if (Gate is { } gate)
        {
            await gate;
        }

        return Succeeds;
    }
}

/// <summary>主界面状态：在不在收银、刚收完哪一单、谁在登录。</summary>
internal sealed class FakeBalloonShell : IScreenMessageShellState
{
    public event EventHandler? ActivityChanged;

    public bool IsIdle => !IsSelling;

    public bool IsSelling { get; set; }

    public bool IsCardPaymentInProgress { get; set; }

    public PaymentSuccessViewModel? CompletedSale { get; set; }

    public ScreenMessageCashier? CurrentCashier { get; set; } = new("c1", "Amy");

    public string DeviceCode => "POS_1";

    /// <summary>购物车变化会立刻通知，不等下一秒的节拍。</summary>
    public void SetSelling(bool isSelling)
    {
        IsSelling = isSelling;
        ActivityChanged?.Invoke(this, EventArgs.Empty);
    }
}

/// <summary>手动推进的界面定时器：虚拟时间往前走时，到点的才回调。</summary>
internal sealed class ManualUiTimers : IUiTimerFactory
{
    private readonly List<Entry> _entries = [];

    public int Running => _entries.Count;

    public IDisposable Start(TimeSpan interval, Action tick)
    {
        var entry = new Entry(this, interval, tick);
        _entries.Add(entry);
        return entry;
    }

    public void Advance(TimeSpan elapsed)
    {
        foreach (var entry in _entries.ToList())
        {
            entry.Elapsed += elapsed;
            while (_entries.Contains(entry) && entry.Elapsed >= entry.Interval)
            {
                entry.Elapsed -= entry.Interval;
                entry.Tick();
            }
        }
    }

    private sealed class Entry(ManualUiTimers owner, TimeSpan interval, Action tick) : IDisposable
    {
        public TimeSpan Interval { get; } = interval;

        public Action Tick { get; } = tick;

        public TimeSpan Elapsed { get; set; }

        public void Dispose() => owner._entries.Remove(this);
    }
}

/// <summary>直接读 resx 的本地化替身：不改线程文化，不影响并行测试；可以中途换语言。</summary>
internal sealed class ResxLocalization(string cultureName = "zh-CN") : ILocalizationService
{
    private CultureInfo _culture = CultureInfo.GetCultureInfo(cultureName);

    public event EventHandler? CultureChanged;

    public event PropertyChangedEventHandler? PropertyChanged
    {
        add { }
        remove { }
    }

    public IReadOnlyList<CultureInfo> AvailableCultures => [_culture];

    public CultureInfo CurrentCulture => _culture;

    public void SetCulture(string cultureName) => SetCulture(CultureInfo.GetCultureInfo(cultureName));

    public void SetCulture(CultureInfo culture)
    {
        _culture = culture;
        CultureChanged?.Invoke(this, EventArgs.Empty);
    }

    public Task SetCultureAsync(string cultureName, CancellationToken cancellationToken = default)
    {
        SetCulture(cultureName);
        return Task.CompletedTask;
    }

    public string T(string key) => LocalizationService.Translate(key, _culture);
}
