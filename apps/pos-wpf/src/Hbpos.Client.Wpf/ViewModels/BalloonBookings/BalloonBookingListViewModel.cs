using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>列表里的分组标题：「今天 1月2日 周六 · 3」。</summary>
public sealed record BalloonListHeader(string Text);

public sealed partial class BalloonListRow : ObservableObject
{
    [ObservableProperty]
    private string _clockText = string.Empty;

    /// <summary>不是今天取货的才写日期。</summary>
    [ObservableProperty]
    private string _dayText = string.Empty;

    [ObservableProperty]
    private BalloonPill? _state;

    [ObservableProperty]
    private string _nameText = string.Empty;

    [ObservableProperty]
    private string _summaryText = string.Empty;

    [ObservableProperty]
    private bool _isSelected;

    internal BalloonListRow(Guid bookingGuid, Action<Guid> select)
    {
        SelectCommand = new RelayCommand(() => select(bookingGuid));
    }

    public IRelayCommand SelectCommand { get; }
}

/// <summary>全店共用的预定列表：左边选，右边看明细并处理。</summary>
public sealed partial class BalloonBookingListViewModel : ObservableObject, IBalloonBookingPage
{
    private const int MaximumKeywordLength = 40;

    /// <summary>打字停下来这么久才去查。</summary>
    internal static readonly TimeSpan SearchDelay = TimeSpan.FromMilliseconds(300);

    private readonly BalloonBookingUiContext _context;
    private readonly Dictionary<Guid, BalloonListRow> _rows = [];
    private string _status;
    private Guid? _selectedGuid;
    private string _recordsKey = string.Empty;
    private int _searchId;
    private IDisposable? _searchTimer;

    // 当前条件下服务器查到的；IsLoaded 为 false 时还没回来，先显示本机存着的。
    private bool _isLoaded;
    private IReadOnlyList<BalloonBookingDto>? _found;
    private bool _hasMore;

    // 「待充气」标签上的数字：不带关键字查到的那一份。
    private IReadOnlyList<BalloonBookingDto>? _pendingFromServer;

    [ObservableProperty]
    private string _keyword = string.Empty;

    [ObservableProperty]
    private bool _isKeyboardOpen;

    [ObservableProperty]
    private IReadOnlyList<object> _listItems = [];

    [ObservableProperty]
    private string _emptyText = string.Empty;

    [ObservableProperty]
    private string _moreText = string.Empty;

    /// <summary>没连上服务器：只显示这台机器上存着的。</summary>
    [ObservableProperty]
    private bool _isOffline;

    [ObservableProperty]
    private BalloonBookingDetailViewModel? _detail;

    /// <summary>打开着的「改时间 / 取消」面板。</summary>
    [ObservableProperty]
    private BalloonBookingActionViewModel? _action;

    internal BalloonBookingListViewModel(
        BalloonBookingUiContext context,
        Guid? selectedGuid,
        Action back,
        Action createNew)
    {
        _context = context;
        _selectedGuid = selectedGuid;
        _status = Records.FirstOrDefault(record => record.Booking.BookingGuid == selectedGuid)?.Booking.Status
            ?? BalloonBookingStatuses.Pending;
        BackCommand = new RelayCommand(back);
        NewCommand = new RelayCommand(createNew);
        RetryCommand = new RelayCommand(() => StartSearch(TimeSpan.Zero));
        ClearKeywordCommand = new RelayCommand(() => Keyword = string.Empty);
        ToggleKeyboardCommand = new RelayCommand(() => IsKeyboardOpen = !IsKeyboardOpen);
        Tabs = BalloonBookingStatuses.All.Select(status => new BalloonOptionItem(() => SelectTab(status))).ToList();
        Keyboard = new BalloonTextKeyboardViewModel(isName: false, MaximumKeywordLength, ApplyKeyboard);
        _recordsKey = CreateRecordsKey();
        RefreshContent();
        StartSearch(TimeSpan.Zero);
    }

    public IRelayCommand BackCommand { get; }

    public IRelayCommand NewCommand { get; }

    public IRelayCommand RetryCommand { get; }

    public IRelayCommand ClearKeywordCommand { get; }

    public IRelayCommand ToggleKeyboardCommand { get; }

    /// <summary>待充气、已充好、已取消。</summary>
    public IReadOnlyList<BalloonOptionItem> Tabs { get; }

    public BalloonTextKeyboardViewModel Keyboard { get; }

    /// <summary>最近一次查询；测试用它等待结束。</summary>
    internal Task PendingSearch { get; private set; } = Task.CompletedTask;

    private BalloonBookingText Text => _context.Text;

    private IReadOnlyList<BalloonBookingRecord> Records => _context.Service.Snapshot.Records;

    private string Query => Keyword.Trim();

    public void Refresh()
    {
        // 本机或别的收银机动过预定，就重新查一次。
        var recordsKey = CreateRecordsKey();
        if (recordsKey != _recordsKey)
        {
            _recordsKey = recordsKey;
            StartSearch(Query.Length > 0 ? SearchDelay : TimeSpan.Zero, keepResults: true);
        }

        RefreshContent();
    }

    partial void OnKeywordChanged(string value)
    {
        if (value.Length > MaximumKeywordLength)
        {
            Keyword = value[..MaximumKeywordLength];
            return;
        }

        if (Keyboard.Value != value)
        {
            Keyboard.SetValue(value);
        }

        StartSearch(Query.Length > 0 ? SearchDelay : TimeSpan.Zero);
        RefreshContent();
    }

    private void ApplyKeyboard() => Keyword = Keyboard.Value;

    private void SelectTab(string status)
    {
        if (_status != status)
        {
            _status = status;
            StartSearch(TimeSpan.Zero);
            RefreshContent();
        }
    }

    private void Select(Guid bookingGuid)
    {
        _selectedGuid = bookingGuid;
        RefreshContent();
    }

    private void OpenAction(BalloonBookingDto booking, BalloonBookingActionPanel panel)
    {
        IsKeyboardOpen = false;
        Action = new BalloonBookingActionViewModel(_context, booking, panel, () => Action = null);
    }

    // —— 查询 ——

    /// <param name="keepResults">条件没变，只是重新查：旧结果先留着，免得列表闪一下。</param>
    private void StartSearch(TimeSpan delay, bool keepResults = false)
    {
        var searchId = ++_searchId;
        _searchTimer?.Dispose();
        _searchTimer = null;
        if (!keepResults)
        {
            _isLoaded = false;
            _found = null;
            _hasMore = false;
        }

        if (delay == TimeSpan.Zero)
        {
            PendingSearch = SearchAsync(searchId);
            return;
        }

        _searchTimer = _context.Timers.Start(delay, () =>
        {
            _searchTimer?.Dispose();
            _searchTimer = null;
            PendingSearch = SearchAsync(searchId);
        });
    }

    private async Task SearchAsync(int searchId)
    {
        var status = _status;
        var query = Query;
        BalloonBookingListDto? result = null;
        try
        {
            result = await _context.Service.SearchAsync(new BalloonBookingSearchRequest(
                status,
                Keyword: query.Length > 0 ? query : null,
                Limit: BalloonBookingContractConstants.MaximumSearchResults));
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("search", Guid.Empty, ex);
        }

        // 换了标签或关键字，旧结果就不再用。
        if (searchId != _searchId)
        {
            return;
        }

        _isLoaded = true;
        _found = result?.Bookings;
        _hasMore = result?.HasMore ?? false;
        if (result is not null && status == BalloonBookingStatuses.Pending && query.Length == 0)
        {
            _pendingFromServer = result.Bookings;
        }

        RefreshContent();
    }

    private string CreateRecordsKey() => string.Join(
        '|',
        Records.Select(record => $"{record.Booking.BookingGuid:N}:{record.Booking.Revision}:{record.Sync}"));

    // —— 显示 ——

    private void RefreshContent()
    {
        var now = _context.Now;
        var records = Records;
        var shown = BalloonBookingList.Merge(_found, records, _status, Query);
        RefreshTabs(records);
        IsOffline = _isLoaded && _found is null;
        EmptyText = shown.Count > 0
            ? string.Empty
            : Text.T(!_isLoaded ? "list.loading" : Query.Length > 0 ? "list.empty.search" : $"list.empty.{_status}");
        MoreText = _hasMore ? Text.F("list.more", shown.Count) : string.Empty;

        var selected = shown.FirstOrDefault(record => record.Booking.BookingGuid == _selectedGuid) ?? shown.FirstOrDefault();
        var items = CreateItems(shown, selected, now);
        if (!items.SequenceEqual(ListItems))
        {
            ListItems = items;
        }

        RefreshDetail(selected);
        RefreshAction(records);
    }

    private void RefreshTabs(IReadOnlyList<BalloonBookingRecord> records)
    {
        var pendingCount = BalloonBookingList.Merge(
            _pendingFromServer,
            records,
            BalloonBookingStatuses.Pending,
            keyword: null).Count;
        for (var index = 0; index < Tabs.Count; index++)
        {
            var status = BalloonBookingStatuses.All[index];
            Tabs[index].IsSelected = status == _status;
            Tabs[index].Label = status switch
            {
                BalloonBookingStatuses.Pending => Text.T("list.pending"),
                BalloonBookingStatuses.Completed => Text.T("list.completed"),
                _ => Text.T("list.cancelled")
            };
            Tabs[index].Note = status == BalloonBookingStatuses.Pending && pendingCount > 0
                ? pendingCount.ToString()
                : string.Empty;
        }
    }

    private List<object> CreateItems(
        IReadOnlyList<BalloonBookingRecord> shown,
        BalloonBookingRecord? selected,
        DateTimeOffset now)
    {
        var items = new List<object>();
        if (_status == BalloonBookingStatuses.Pending)
        {
            foreach (var (group, records) in BalloonBookingList.GroupByDay(shown, now, _context.TimeZoneId))
            {
                items.Add(new BalloonListHeader(CreateHeader(group, records.Count, now)));
                items.AddRange(records.Select(record => UpdateRow(record, selected, now)));
            }
        }
        else
        {
            items.AddRange(shown.Select(record => UpdateRow(record, selected, now)));
        }

        var visible = shown.Select(record => record.Booking.BookingGuid).ToHashSet();
        foreach (var gone in _rows.Keys.Where(guid => !visible.Contains(guid)).ToList())
        {
            _rows.Remove(gone);
        }

        return items;
    }

    private string CreateHeader(BalloonBookingDayGroup group, int count, DateTimeOffset now)
    {
        if (group != BalloonBookingDayGroup.Today)
        {
            return Text.F(group == BalloonBookingDayGroup.Earlier ? "list.overdueGroup" : "list.later", count);
        }

        var today = BalloonBookingTime.DateOf(now, _context.TimeZoneId);
        var date = $"{BalloonBookingTime.MonthDayLabel(today, Text.IsChinese)} {BalloonBookingTime.WeekdayLabel(today, Text.IsChinese)}";
        return Text.F("list.today", date, count);
    }

    private BalloonListRow UpdateRow(BalloonBookingRecord record, BalloonBookingRecord? selected, DateTimeOffset now)
    {
        var booking = record.Booking;
        var zone = booking.TimeZoneId;
        if (!_rows.TryGetValue(booking.BookingGuid, out var row))
        {
            row = new BalloonListRow(booking.BookingGuid, Select);
            _rows.Add(booking.BookingGuid, row);
        }

        var (inflation, _) = BalloonBookingItems.Split(booking.Items, _context.Service.IsInflationItem);
        var isToday = BalloonBookingTime.DateOf(booking.PickupAtUtc, zone) == BalloonBookingTime.DateOf(now, zone);
        row.ClockText = BalloonBookingTime.FormatClock(booking.PickupAtUtc, zone);
        row.DayText = isToday ? string.Empty : BalloonBookingTime.FormatDay(booking.PickupAtUtc, now, zone, Text.IsChinese);
        row.State = Text.State(record, now);
        row.NameText = booking.CustomerName.Length > 0 ? booking.CustomerName : Text.T("detail.purged");
        row.SummaryText = BalloonBookingText.Joined(
            BalloonBookingForm.FormatPhone(booking.CustomerPhone),
            Text.Items(inflation));
        row.IsSelected = ReferenceEquals(record, selected);
        return row;
    }

    private void RefreshDetail(BalloonBookingRecord? selected)
    {
        if (selected is null)
        {
            Detail = null;
        }
        else if (Detail?.Record.Booking.BookingGuid == selected.Booking.BookingGuid)
        {
            Detail.Update(selected);
        }
        else
        {
            Detail = new BalloonBookingDetailViewModel(_context, selected, OpenAction);
        }
    }

    // 面板单独拿着那个预定：改完时间它可能换了位置，但还要等打印结果。
    private void RefreshAction(IReadOnlyList<BalloonBookingRecord> records)
    {
        if (Action is not { } action)
        {
            return;
        }

        var latest = records.FirstOrDefault(record => record.Booking.BookingGuid == action.Booking.BookingGuid);
        action.Update(latest is not null && latest.Booking.Revision >= action.Booking.Revision ? latest.Booking : action.Booking);
    }
}
