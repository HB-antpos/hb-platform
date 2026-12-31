using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

public enum BalloonRegisterField
{
    Pickup,
    Name,
    Phone,
    Note
}

/// <summary>登记页左边的一项：点一下，右边换成这一项的输入。</summary>
public sealed partial class BalloonRegisterFieldItem : ObservableObject
{
    [ObservableProperty]
    private string _label = string.Empty;

    /// <summary>填好的内容；没填时是提示文字。</summary>
    [ObservableProperty]
    private string _displayText = string.Empty;

    [ObservableProperty]
    private bool _isEmpty = true;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsDoneMarkVisible))]
    private bool _isActive;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsDoneMarkVisible))]
    private bool _isDone;

    internal BalloonRegisterFieldItem(BalloonRegisterField field, string icon, Action<BalloonRegisterField> select)
    {
        Field = field;
        Icon = icon;
        SelectCommand = new RelayCommand(() => select(field));
    }

    public BalloonRegisterField Field { get; }

    /// <summary>MaterialDesign 图标名。</summary>
    public string Icon { get; }

    public IRelayCommand SelectCommand { get; }

    /// <summary>当前这一项显示箭头，填好的其他项打绿勾。</summary>
    public bool IsDoneMarkVisible => IsDone && !IsActive;
}

/// <summary>登记页：左边是订单和四项内容，右边是当前这一项的输入。先存好再打印，打印失败不影响预定。</summary>
public sealed partial class BalloonBookingRegisterViewModel : ObservableObject, IBalloonBookingPage
{
    private readonly BalloonBookingUiContext _context;
    private readonly BalloonBookingOrder _order;
    private readonly Action<BalloonBookingDto> _done;
    private readonly string? _timeZoneId;
    private string _phone = string.Empty;
    private BalloonBookingDto? _savedBooking;
    private bool _isSavedOffline;

    [ObservableProperty]
    private BalloonRegisterField _activeField = BalloonRegisterField.Pickup;

    /// <summary>正在保存或打印：整页不能再点。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsEditable))]
    private bool _isBusy;

    [ObservableProperty]
    private string _confirmText = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    private string _errorText = string.Empty;

    [ObservableProperty]
    private string _registeredByText = string.Empty;

    [ObservableProperty]
    private string _orderTitleText = string.Empty;

    [ObservableProperty]
    private string _paidText = string.Empty;

    [ObservableProperty]
    private IReadOnlyList<BalloonItemLine> _orderLines = [];

    [ObservableProperty]
    private string _phoneDisplayText = string.Empty;

    [ObservableProperty]
    private BalloonPill? _phonePill;

    [ObservableProperty]
    private string _noteCounterText = string.Empty;

    [ObservableProperty]
    private string _panelHintText = string.Empty;

    [ObservableProperty]
    private string _nextText = string.Empty;

    /// <summary>已存好但没打出来：留在这一页让店员决定再打还是算了。</summary>
    [ObservableProperty]
    private bool _isNotPrinted;

    [ObservableProperty]
    private string _savedBookingText = string.Empty;

    [ObservableProperty]
    private bool _isSavedOfflineVisible;

    internal BalloonBookingRegisterViewModel(
        BalloonBookingUiContext context,
        BalloonBookingOrder order,
        Action back,
        Action<BalloonBookingDto> done)
    {
        _context = context;
        _order = order;
        _done = done;
        _timeZoneId = context.TimeZoneId;
        Picker = new BalloonPickupPickerViewModel(context, _timeZoneId, BalloonBookingPickup.Initial(context.Now, _timeZoneId));
        Picker.SelectionChanged += (_, _) =>
        {
            ErrorText = string.Empty;
            RefreshForm();
        };
        NameKeyboard = new BalloonTextKeyboardViewModel(
            isName: true,
            BalloonBookingContractConstants.MaximumCustomerNameLength,
            RefreshForm);
        NoteKeyboard = new BalloonTextKeyboardViewModel(
            isName: false,
            BalloonBookingContractConstants.MaximumNoteLength,
            RefreshForm);
        PickupField = new BalloonRegisterFieldItem(BalloonRegisterField.Pickup, "CalendarClock", SelectField);
        NameField = new BalloonRegisterFieldItem(BalloonRegisterField.Name, "AccountOutline", SelectField);
        PhoneField = new BalloonRegisterFieldItem(BalloonRegisterField.Phone, "PhoneOutline", SelectField);
        NoteField = new BalloonRegisterFieldItem(BalloonRegisterField.Note, "NoteTextOutline", SelectField);
        Fields = [PickupField, NameField, PhoneField, NoteField];
        NotePhrases = BalloonBookingForm.NotePhrases
            .Select(phrase => new BalloonOptionItem(
                () => NoteKeyboard.SetValue(BalloonBookingForm.AppendNotePhrase(NoteKeyboard.Value, phrase)),
                phrase))
            .ToList();
        BackCommand = new RelayCommand(back, () => IsEditable);
        PhoneKeyCommand = new RelayCommand<string>(PressPhoneKey);
        NextCommand = new RelayCommand(() => ActiveField++, CanGoNext);
        ConfirmCommand = new AsyncRelayCommand(ConfirmAsync, () => IsEditable && IsReady);
        PrintAgainCommand = new AsyncRelayCommand(PrintSavedAsync, () => IsNotPrinted && !IsBusy);
        SkipPrintCommand = new RelayCommand(Finish, () => IsNotPrinted && !IsBusy);
        Refresh();
    }

    public BalloonPickupPickerViewModel Picker { get; }

    public BalloonTextKeyboardViewModel NameKeyboard { get; }

    public BalloonTextKeyboardViewModel NoteKeyboard { get; }

    public BalloonRegisterFieldItem PickupField { get; }

    public BalloonRegisterFieldItem NameField { get; }

    public BalloonRegisterFieldItem PhoneField { get; }

    public BalloonRegisterFieldItem NoteField { get; }

    public IReadOnlyList<BalloonRegisterFieldItem> Fields { get; }

    /// <summary>备注的常用短语；印在小票上，所以固定用英文。</summary>
    public IReadOnlyList<BalloonOptionItem> NotePhrases { get; }

    public IRelayCommand BackCommand { get; }

    /// <summary>参数：0–9、backspace、clear。</summary>
    public IRelayCommand<string> PhoneKeyCommand { get; }

    public IRelayCommand NextCommand { get; }

    public IAsyncRelayCommand ConfirmCommand { get; }

    public IAsyncRelayCommand PrintAgainCommand { get; }

    public IRelayCommand SkipPrintCommand { get; }

    public bool HasError => ErrorText.Length > 0;

    public bool IsEditable => !IsBusy && _savedBooking is null;

    private BalloonBookingText Text => _context.Text;

    private bool IsPhoneReady => BalloonBookingForm.IsPhoneValid(_phone);

    private bool IsReady =>
        Picker.PickupAt is not null &&
        BalloonBookingForm.IsCustomerNameValid(NameKeyboard.Value) &&
        IsPhoneReady;

    public void Refresh()
    {
        Picker.Refresh();
        OrderTitleText = Text.F("order", _order.OrderNo);
        PaidText = Text.F("paid", BalloonBookingText.Money(_order.Total));
        OrderLines = BalloonBookingText.Lines(_order.Items, _context.Service.IsInflationItem);
        RegisteredByText = BalloonBookingText.Joined(
            Text.F("new.by", _context.Cashier?.Name ?? string.Empty),
            _context.Shell.DeviceCode);
        RefreshForm();
        RefreshSaved();
    }

    partial void OnActiveFieldChanged(BalloonRegisterField value) => RefreshForm();

    partial void OnIsBusyChanged(bool value) => RefreshCommands();

    partial void OnIsNotPrintedChanged(bool value) => RefreshCommands();

    private void SelectField(BalloonRegisterField field)
    {
        if (IsEditable)
        {
            ActiveField = field;
        }
    }

    private void RefreshForm()
    {
        Show(PickupField, "field.pickup", "field.pickup.empty", Picker.HasValue ? Picker.ValueText : string.Empty, Picker.HasValue);
        Show(
            NameField,
            "field.name",
            "required",
            NameKeyboard.Value,
            BalloonBookingForm.IsCustomerNameValid(NameKeyboard.Value));
        Show(PhoneField, "field.phone", "required", BalloonBookingForm.FormatPhone(_phone), IsPhoneReady);
        Show(
            NoteField,
            "field.note",
            "field.note.empty",
            NoteKeyboard.Value,
            BalloonBookingForm.NormalizeSingleLine(NoteKeyboard.Value).Length > 0);

        PhoneDisplayText = BalloonBookingForm.FormatPhone(_phone);
        PhonePill = IsPhoneReady
            ? new BalloonPill(Text.T("phone.valid"), BalloonPillTone.Good)
            : IsPhoneWrong(_phone) ? new BalloonPill(Text.T("phone.invalid"), BalloonPillTone.Danger) : null;
        NoteCounterText = $"{NoteKeyboard.Value.Length} / {BalloonBookingContractConstants.MaximumNoteLength}";
        foreach (var phrase in NotePhrases)
        {
            phrase.IsSelected = NoteKeyboard.Value.Contains(phrase.Label, StringComparison.OrdinalIgnoreCase);
        }

        (PanelHintText, NextText) = ActiveField switch
        {
            BalloonRegisterField.Pickup => (Picker.HintText, Text.T("next.name")),
            BalloonRegisterField.Name => (Text.T("name.hint"), Text.T("next.phone")),
            BalloonRegisterField.Phone => (Text.T("phone.hint"), Text.T("next.note")),
            _ => (Text.T("note.hint"), string.Empty)
        };
        RefreshCommands();
    }

    private void Show(BalloonRegisterFieldItem item, string labelKey, string placeholderKey, string value, bool isDone)
    {
        item.Label = Text.T(labelKey);
        item.IsEmpty = value.Length == 0;
        item.DisplayText = item.IsEmpty ? Text.T(placeholderKey) : value;
        item.IsDone = isDone;
        item.IsActive = item.Field == ActiveField;
    }

    private void RefreshSaved()
    {
        if (_savedBooking is { } saved)
        {
            SavedBookingText = BalloonBookingText.Joined(
                BalloonBookingTime.FormatDayClock(saved.PickupAtUtc, _context.Now, saved.TimeZoneId, Text.IsChinese),
                saved.CustomerName);
        }
    }

    private void RefreshCommands()
    {
        // 存好以后（_savedBooking 有值）还忙着，就是在打印。
        ConfirmText = Text.T(IsBusy ? _savedBooking is null ? "new.saving" : "new.printing" : "new.confirm");
        BackCommand.NotifyCanExecuteChanged();
        NextCommand.NotifyCanExecuteChanged();
        ConfirmCommand.NotifyCanExecuteChanged();
        PrintAgainCommand.NotifyCanExecuteChanged();
        SkipPrintCommand.NotifyCanExecuteChanged();
    }

    private bool CanGoNext() => IsEditable && ActiveField switch
    {
        BalloonRegisterField.Pickup => PickupField.IsDone,
        BalloonRegisterField.Name => NameField.IsDone,
        BalloonRegisterField.Phone => PhoneField.IsDone,
        _ => false
    };

    private void PressPhoneKey(string? key)
    {
        _phone = key switch
        {
            "clear" => string.Empty,
            "backspace" => BalloonBookingForm.Backspace(_phone),
            { Length: 1 } when char.IsAsciiDigit(key[0]) && _phone.Length < BalloonBookingForm.PhoneLength => _phone + key,
            _ => _phone
        };
        RefreshForm();
    }

    // 前两位就不对，或填满 10 位仍不对，马上提示，不等点「下一项」。
    private static bool IsPhoneWrong(string phone) =>
        phone.Length == BalloonBookingForm.PhoneLength ||
        (phone.Length > 0 && phone[0] != '0') ||
        (phone.Length > 1 && phone[1] is not ('2' or '3' or '4' or '7' or '8'));

    private async Task ConfirmAsync()
    {
        if (!IsEditable || !IsReady || Picker.PickupAt is not { } pickupAt)
        {
            return;
        }

        ErrorText = string.Empty;
        if (_context.Cashier is not { } cashier)
        {
            ErrorText = Text.T("error.cashierRequired");
            return;
        }

        if (!BalloonBookingPickup.IsSubmittable(pickupAt, _context.Now))
        {
            // 选好以后填得太久，时间已经不够了：回到选时间那一项重选。
            Picker.Reset(BalloonBookingPickup.Initial(_context.Now, _timeZoneId));
            ActiveField = BalloonRegisterField.Pickup;
            RefreshForm();
            ErrorText = Text.T("pickup.tooSoon");
            return;
        }

        IsBusy = true;
        try
        {
            var result = await _context.Service.RegisterAsync(new BalloonBookingRegisterInput(
                _order,
                pickupAt,
                NameKeyboard.Value,
                _phone,
                NoteKeyboard.Value,
                cashier));
            if (result is { Status: BalloonBookingRegisterStatus.Saved, Booking: { } booking })
            {
                _savedBooking = booking;
                _isSavedOffline = !result.Synced;
            }
            else
            {
                ErrorText = result.Status == BalloonBookingRegisterStatus.AlreadyBooked
                    ? Text.AlreadyBooked(result.Booking, _context.Now)
                    : Text.T("error.rejected");
            }
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("register", _order.OrderGuid, ex);
            ErrorText = Text.T("error.unexpected");
        }

        if (_savedBooking is null)
        {
            IsBusy = false;
            return;
        }

        await PrintSavedAsync();
    }

    private async Task PrintSavedAsync()
    {
        if (_savedBooking is not { } booking)
        {
            return;
        }

        IsBusy = true;
        IsNotPrinted = false;
        RefreshCommands();
        var printed = await _context.PrintAsync(booking, _order.SoldAt, isReprint: false);
        if (printed)
        {
            Finish();
            return;
        }

        IsSavedOfflineVisible = _isSavedOffline;
        RefreshSaved();
        IsNotPrinted = true;
        IsBusy = false;
    }

    private void Finish()
    {
        if (_savedBooking is { } booking)
        {
            _done(booking);
        }
    }
}
