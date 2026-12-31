using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Client.Wpf.Views.Controls;
using Hbpos.Client.Wpf.Views.Screens;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Time.Testing;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>
/// 充气预定界面按最挤的内容真实排版一遍：最长的姓名和备注、很多商品、错误提示同时出现时，
/// 每个按钮都要完整露在屏幕里、手指点得到。只能在 Windows 上运行。
/// 设环境变量 HBPOS_BALLOON_SCREENSHOTS 可以另存成图片。
/// </summary>
[Collection(WpfViewLifecycleTestCollection.Name)]
public sealed class BalloonBookingViewRuntimeTests(PaymentViewRuntimeStaTestHost host)
{
    // 布里斯班 2027-01-02 14:33。
    private static readonly DateTimeOffset Now = At("2027-01-02T04:33:00Z");

    // 主窗口标题栏 54、底部状态栏 42。
    private const double ChromeHeight = 54 + 42;

    public static TheoryData<int, int, string> Sizes => new()
    {
        { 1080, 720, "en-US" },
        { 1080, 720, "zh-CN" },
        { 1366, 768, "en-US" },
        { 1366, 768, "zh-CN" }
    };

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Register_page_fits_with_every_field_open(int width, int height, string culture) => host.RunAsync(async _ =>
    {
        var scene = new Scene(culture);
        var page = await scene.OpenRegisterAsync();
        foreach (var field in Enum.GetValues<BalloonRegisterField>())
        {
            page.ActiveField = field;
            Check(new BalloonBookingRegisterView { DataContext = page }, width, height - ChromeHeight, culture, $"register-{field}");
        }

        page.ActiveField = BalloonRegisterField.Pickup;
        page.Picker.OtherMinute.PressCommand.Execute(null);
        Check(new BalloonBookingRegisterView { DataContext = page }, width, height - ChromeHeight, culture, "register-minute");
        page.Picker.CloseMinuteCommand.Execute(null);
        scene.Printer.Succeeds = false;
        scene.Service.RegisterHandler = input => Task.FromResult(
            new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.Saved, scene.Service.Save(input)));
        await page.ConfirmCommand.ExecuteAsync(null);
        Assert.True(page.IsNotPrinted);
        Check(new BalloonBookingRegisterView { DataContext = page }, width, height - ChromeHeight, culture, "register-not-printed");
    });

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Order_picker_fits(int width, int height, string culture) => host.RunAsync(async _ =>
    {
        var scene = new Scene(culture);
        for (var index = 0; index < 12; index++)
        {
            scene.Orders.Add(Order(Now.AddMinutes(-index)) with { Items = scene.ManyItems });
        }

        scene.Root.OpenListCommand.Execute(null);
        ((BalloonBookingListViewModel)scene.CurrentScreen!).NewCommand.Execute(null);
        var picker = Assert.IsType<BalloonBookingOrderPickerViewModel>(scene.CurrentScreen);
        await picker.PendingLoad;
        picker.ProcessScannerBarcode("6E0F13AB", string.Empty, "test");
        await picker.PendingLookup;
        Assert.True(picker.HasMessage);
        Check(new BalloonBookingOrderPickerView { DataContext = picker }, width, height - ChromeHeight, culture, "picker");
    });

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Booking_list_fits_with_details_keyboard_and_panels(int width, int height, string culture) => host.RunAsync(async _ =>
    {
        var scene = new Scene(culture);
        for (var index = 0; index < 12; index++)
        {
            scene.Service.Add(scene.LongestBooking(Now.AddHours(index)), BalloonBookingSyncState.Pending);
        }

        scene.Service.SearchHandler = _ => Task.FromException<BalloonBookingListDto>(new IOException("offline"));
        scene.Printer.Succeeds = false;
        scene.Root.OpenListCommand.Execute(null);
        var list = Assert.IsType<BalloonBookingListViewModel>(scene.CurrentScreen);
        await list.PendingSearch;
        list.Detail!.ReprintCommand.Execute(null);
        await list.Detail.PendingWork;
        Assert.True(list is { IsOffline: true, Detail.IsFeedbackBad: true });
        Check(new BalloonBookingListView { DataContext = list }, width, height - ChromeHeight, culture, "list");

        list.IsKeyboardOpen = true;
        Check(new BalloonBookingListView { DataContext = list }, width, height - ChromeHeight, culture, "list-keyboard");
        list.IsKeyboardOpen = false;
        list.Detail.ChangeTimeCommand.Execute(null);
        CheckChangeTime(list, "list-change-time");

        // 没连上服务器：底部多出一行报错，选择器要让出这一行的高度。
        scene.Service.RescheduleHandler = (booking, _) =>
            new BalloonBookingRescheduleResult(BalloonBookingRescheduleStatus.Offline, booking);
        list.Action!.Picker!.Hours.First(hour => hour.Label == "5 PM").PressCommand.Execute(null);
        await list.Action.ConfirmRescheduleCommand.ExecuteAsync(null);
        Assert.True(list.Action is { IsReschedule: true, HasError: true });
        CheckChangeTime(list, "list-change-time-offline");
        list.Action.CloseCommand.Execute(null);
        list.Tabs[1].PressCommand.Execute(null);
        await list.PendingSearch;
        Assert.Null(list.Detail);
        Check(new BalloonBookingListView { DataContext = list }, width, height - ChromeHeight, culture, "list-empty");

        void CheckChangeTime(BalloonBookingListViewModel page, string name)
        {
            var view = new BalloonBookingListView { DataContext = page };
            Check(view, width, height - ChromeHeight, culture, name);
            // 选择器会跟着屏幕变矮：日期、点、分每一格仍要完整露在自己那一排里，不能互相压住。
            var picker = Assert.Single(PaymentViewRuntimeStaTestHost.FindVisualDescendants<BalloonPickupPicker>(view));
            var rows = PaymentViewRuntimeStaTestHost.FindVisualDescendants<ItemsControl>(picker).ToList();
            Assert.Equal(3, rows.Count);
            Assert.All(rows, row => Assert.All(
                PaymentViewRuntimeStaTestHost.FindVisualDescendants<Button>(row).Where(button => IsShown(button, view)),
                button => AssertInside(view, button, row)));
        }
    });

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Reminder_card_fits_with_the_finished_sale_on_top(int width, int height, string culture) => host.RunAsync(async _ =>
    {
        var scene = new Scene(culture);
        scene.Shell.CompletedSale = FinishedSale();
        scene.Service.Add(scene.LongestBooking(Now.AddMinutes(-10)));
        scene.Service.Add(Booking(Now.AddMinutes(20)));
        scene.Root.Tick();
        var reminder = scene.Root.Reminder;
        scene.Service.NextFailure = new IOException("disk");
        reminder.Done.BeginHold();
        scene.Hold();
        await reminder.PendingWork;
        Assert.True(reminder is { IsCardVisible: true, HasQueue: true, HasCompletedSale: true, HasError: true, IsOverdue: true });
        var overlay = new BalloonReminderOverlay { DataContext = reminder };
        Check(overlay, width, height, culture, "reminder");
        AssertInside(overlay, Find<FrameworkElement>(overlay, "BalloonReminderCard"), overlay);
        // 主操作最大：手指不用瞄准。
        Assert.True(Find<FrameworkElement>(overlay, "BalloonReminderDone").ActualHeight >= 70);

        reminder.SnoozeCommand.Execute(null);
        Check(new BalloonReminderOverlay { DataContext = reminder }, width, height, culture, "snooze");
        reminder.Action!.ChangeTimeCommand.Execute(null);
        Check(new BalloonReminderOverlay { DataContext = reminder }, width, height, culture, "change-time");
        reminder.Action.Picker!.OtherMinute.PressCommand.Execute(null);
        Check(new BalloonReminderOverlay { DataContext = reminder }, width, height, culture, "change-time-minute");
        reminder.Action.CloseCommand.Execute(null);
        scene.Shell.CurrentCashier = null;
        reminder.CancelBookingCommand.Execute(null);
        Assert.True(reminder.Action!.HasError);
        Check(new BalloonReminderOverlay { DataContext = reminder }, width, height, culture, "cancel");
    });

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Reminder_strip_shows_the_open_button_in_the_status_bar(int width, int height, string culture) => host.RunAsync(_ =>
    {
        var scene = new Scene(culture);
        scene.Shell.IsSelling = true;
        scene.Service.Add(scene.LongestBooking(Now.AddMinutes(57)));
        scene.Root.Tick();
        Assert.True(scene.Root.Reminder.IsStripVisible);
        Assert.True(height > 42);
        Check(new BalloonReminderStrip { DataContext = scene.Root.Reminder }, width, 42, culture, "strip");
        return Task.CompletedTask;
    });

    [Theory]
    [InlineData(1080, 720, "en-US", false, false)]
    [InlineData(1080, 720, "zh-CN", true, false)]
    [InlineData(1080, 720, "en-US", false, true)]
    [InlineData(1080, 720, "zh-CN", true, true)]
    [InlineData(1366, 768, "zh-CN", false, false)]
    [InlineData(1366, 768, "en-US", true, true)]
    public Task Paid_card_keeps_print_and_adds_booking(int width, int height, string culture, bool isBooked, bool hasReceiptQr) =>
        host.RunAsync(async _ =>
        {
            var scene = new Scene(culture);
            var sale = scene.Sale;
            sale.CardSummary = FinishedSale().CardSummary;
            sale.HasPostCommitWarning = true;
            sale.IsReceiptQrButtonVisible = hasReceiptQr;
            sale.IsCustomerDisplayAvailable = true;
            var order = scene.Orders.Add(Order(Now) with { Items = scene.ManyItems });
            if (isBooked)
            {
                scene.Service.Add(scene.LongestBooking(Now.AddDays(3)) with { OrderGuid = order.OrderGuid });
            }

            await scene.FinishSaleAsync(order.OrderGuid);
            Assert.True(scene.Root.IsSaleEntryVisible);
            Assert.Equal(isBooked, scene.Root.IsSaleBooked);
            var view = new PosTerminalView
            {
                DataContext = new PaidCardProbe(sale)
            };
            Realize(view, width, height - ChromeHeight);
            SaveScreenshot(view, width, (int)(height - ChromeHeight), culture, $"paid-booked-{isBooked}-qr-{hasReceiptQr}");
            var card = Find<Border>(view, "PaymentSuccessCard");
            AssertInside(view, card, view);
            // 本机开着小票二维码时三个按钮并排，没开时两个。
            var qr = Find<Button>(view, "PaymentSuccessCardReceiptQrButton");
            Assert.Equal(hasReceiptQr, qr.Visibility == Visibility.Visible);
            var booking = Find<Button>(view, "PaymentSuccessCardBalloonBookingButton");
            var print = Find<Button>(view, "PaymentSuccessCardPrintButton");
            var buttons = hasReceiptQr ? new[] { qr, booking, print } : [booking, print];
            foreach (var button in buttons)
            {
                AssertInside(view, button, card);
                Assert.False(button.Focusable);
                Assert.False(button.IsTabStop);
                // 和原有的付款完成卡片同一条规则：卡片缩小以后，按钮实际高度也不能低于 60。
                var bounds = BoundsIn(view, button);
                Assert.True(bounds.Height >= 60, $"{Describe(button)} 只有 {bounds.Height:0} 高。");
                Assert.All(buttons.Where(other => other != button), other => Assert.False(bounds.IntersectsWith(BoundsIn(view, other))));
                // 窄按钮里的字要完整，不能被按钮边裁掉。
                AssertInside(view, Assert.Single(PaymentViewRuntimeStaTestHost.FindVisualDescendants<TextBlock>(button)), button);
            }

            // 打印是最宽的那个。
            Assert.True(print.ActualWidth >= booking.ActualWidth);
            AssertInside(view, Find<TextBlock>(view, "PaymentSuccessCardBalloonBookingText"), card);
        });

    [Theory]
    [MemberData(nameof(Sizes))]
    public Task Special_products_header_keeps_the_title_and_the_booking_button(int width, int height, string culture) =>
        host.RunAsync(_ =>
        {
            var scene = new Scene(culture);
            for (var index = 0; index < 100; index++)
            {
                scene.Service.Add(Booking(Now.AddMinutes(index)));
            }

            var view = new SpecialProductsView();
            // 真机上从主窗口取；这里没有窗口，直接给它。
            var button = Assert.IsType<Button>(view.FindName("BalloonBookingsButton"));
            button.DataContext = scene.Root;
            Realize(view, width, height - ChromeHeight);
            SaveScreenshot(view, width, (int)(height - ChromeHeight), culture, "special-products");
            Assert.Equal(Visibility.Visible, button.Visibility);
            var header = Assert.IsType<Grid>(view.FindName("SpecialProductsHeader"));
            AssertInside(view, button, header);
            var others = header.Children.OfType<FrameworkElement>()
                .Where(element => element != button && element.Visibility == Visibility.Visible && element.ActualWidth > 0)
                .ToList();
            Assert.All(others, element =>
            {
                AssertInside(view, element, header);
                var overlap = Rect.Intersect(BoundsIn(view, button), BoundsIn(view, element));
                Assert.True(overlap.IsEmpty || overlap.Width < 1, $"{element.GetType().Name} 和充气预定按钮叠在一起。");
            });
            return Task.CompletedTask;
        });

    /// <summary>排版两次（字体和模板第二次才稳定），然后核对每个可见按钮：在屏幕里、够高、互不重叠。</summary>
    private static void Check(FrameworkElement view, double width, double height, string culture, string name)
    {
        Realize(view, width, height);
        SaveScreenshot(view, (int)width, (int)height, culture, name);
        var buttons = PaymentViewRuntimeStaTestHost.FindVisualDescendants<FrameworkElement>(view)
            .Where(element => element is ButtonBase or BalloonHoldButton)
            .Where(element => IsShown(element, view) && !IsInsideScroller(element, view))
            .ToList();
        Assert.NotEmpty(buttons);
        foreach (var button in buttons)
        {
            AssertInside(view, button, view);
            var bounds = BoundsIn(view, button);
            Assert.True(bounds.Height >= 36, $"{name}: {Describe(button)} 只有 {bounds.Height:0} 高，手指点不准。");
            Assert.False(button.Focusable, $"{name}: {Describe(button)} 会抢键盘焦点。");
        }
    }

    private static void Realize(FrameworkElement view, double width, double height)
    {
        PaymentViewRuntimeStaTestHost.Realize(view, width, height);
        PaymentViewRuntimeStaTestHost.Realize(view, width, height);
    }

    private static bool IsShown(DependencyObject element, DependencyObject root)
    {
        for (var current = element; current is not null && current != root; current = VisualTreeHelper.GetParent(current))
        {
            if (current is UIElement { Visibility: not Visibility.Visible })
            {
                return false;
            }
        }

        return true;
    }

    // 滚动区里的内容本来就可以超出屏幕。
    private static bool IsInsideScroller(DependencyObject element, DependencyObject root)
    {
        for (var current = VisualTreeHelper.GetParent(element); current is not null && current != root; current = VisualTreeHelper.GetParent(current))
        {
            if (current is ScrollViewer or ScrollBar)
            {
                return true;
            }
        }

        return false;
    }

    private static string Describe(FrameworkElement element) =>
        AutomationProperties.GetAutomationId(element) is { Length: > 0 } id
            ? id
            : AutomationProperties.GetName(element) is { Length: > 0 } name ? name : (element as ContentControl)?.Content?.ToString() ?? "?";

    private static T Find<T>(DependencyObject root, string id)
        where T : FrameworkElement =>
        Assert.Single(PaymentViewRuntimeStaTestHost.FindVisualDescendants<T>(root), element =>
            AutomationProperties.GetAutomationId(element) == id);

    private static Rect BoundsIn(FrameworkElement root, FrameworkElement element) =>
        element.TransformToAncestor(root).TransformBounds(new Rect(element.RenderSize));

    private static void AssertInside(FrameworkElement root, FrameworkElement element, FrameworkElement container)
    {
        var bounds = BoundsIn(root, element);
        var outer = container == root ? new Rect(root.RenderSize) : BoundsIn(root, container);
        outer.Inflate(0.5, 0.5);
        Assert.True(outer.Contains(bounds), $"{Describe(element)} {bounds} 超出 {outer}。");
    }

    private static void SaveScreenshot(FrameworkElement view, int width, int height, string culture, string name)
    {
        var output = Environment.GetEnvironmentVariable("HBPOS_BALLOON_SCREENSHOTS");
        if (string.IsNullOrWhiteSpace(output))
        {
            return;
        }

        Directory.CreateDirectory(output);
        var bitmap = new RenderTargetBitmap(width, height, 96, 96, PixelFormats.Pbgra32);
        bitmap.Render(view);
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream = File.Create(Path.Combine(output, $"{name}-{width}-{culture}.png"));
        encoder.Save(stream);
    }

    private static PaymentSuccessViewModel FinishedSale() => new()
    {
        TransactionId = Guid.NewGuid(),
        HasPostCommitWarning = true,
        CardSummary = PaymentSuccessCardSummary.Create(PaymentSuccessCardSummaryTests.CreateReceipt(
            1234.56m,
            [new ReceiptPaymentLine(PaymentMethodKind.Cash, 1234.56m, null)],
            tendered: 1300m,
            change: 65.44m))
    };

    /// <summary>真实的界面逻辑，只替换存储、打印和主界面。</summary>
    private sealed class Scene : IBalloonBookingNavigation
    {
        private readonly FakeTimeProvider _clock = new(Now);
        private readonly ManualUiTimers _timers = new();

        public Scene(string culture)
        {
            var localization = new LocalizationService();
            localization.SetCulture(culture);
            LocalizationResourceProvider.Instance.Configure(localization);
            Service = new FakeBalloonBookingService(_clock);
            Root = new BalloonBookingsViewModel(
                Service,
                Orders,
                Printer,
                Shell,
                localization,
                new RecordingUserFeedbackService(),
                new FloatingBoardCoordinator(),
                timers: _timers,
                timeProvider: _clock);
            Root.Attach(this, Sale);
        }

        public FakeBalloonBookingService Service { get; }

        public FakeBalloonOrders Orders { get; } = new();

        public FakeBalloonPrinter Printer { get; } = new();

        public FakeBalloonShell Shell { get; } = new();

        public PaymentSuccessViewModel Sale { get; } = new();

        public BalloonBookingsViewModel Root { get; }

        public object? CurrentScreen { get; private set; }

        public IReadOnlyList<BalloonBookingItemDto> ManyItems { get; } = Enumerable.Range(1, 12)
            .Select(index => new BalloonBookingItemDto(
                index <= 8 ? "P-BALLOON" : "P-PLATES",
                $"L{index}",
                "86CM NUMBER FOIL BALLOON ROSE GOLD WITH RIBBON",
                index,
                9.99m))
            .ToList();

        public void Show(object screen) => CurrentScreen = screen;

        public void ShowPos() => CurrentScreen = null;

        public void ShowSpecialProducts() => CurrentScreen = null;

        public BalloonBookingDto LongestBooking(DateTimeOffset pickupAt) => Booking(pickupAt) with
        {
            CustomerName = new string('W', BalloonBookingContractConstants.MaximumCustomerNameLength),
            Note = string.Concat(Enumerable.Repeat("Number 30 ", 8)).Trim(),
            Items = ManyItems
        };

        public Task FinishSaleAsync(Guid orderGuid)
        {
            Sale.TransactionId = orderGuid;
            return Root.PendingSaleLoad;
        }

        public async Task<BalloonBookingRegisterViewModel> OpenRegisterAsync()
        {
            await FinishSaleAsync(Orders.Add(Order(Now) with { Items = ManyItems }).OrderGuid);
            Root.SaleEntryCommand.Execute(null);
            var page = Assert.IsType<BalloonBookingRegisterViewModel>(CurrentScreen);
            page.Picker.Hours.First(hour => hour.Label == "5 PM").PressCommand.Execute(null);
            page.NameKeyboard.SetValue(new string('W', BalloonBookingContractConstants.MaximumCustomerNameLength));
            page.NoteKeyboard.SetValue(string.Concat(Enumerable.Repeat("Number 30 ", 8)).Trim());
            foreach (var digit in "0412345678")
            {
                page.PhoneKeyCommand.Execute(digit.ToString());
            }

            return page;
        }

        public void Hold()
        {
            _clock.Advance(HoldToConfirmViewModel.HoldDuration);
            _timers.Advance(TimeSpan.FromMilliseconds(50));
        }
    }

    private sealed class PaidCardProbe(PaymentSuccessViewModel sale)
    {
        public PaymentSuccessViewModel LastSale { get; } = sale;

        public bool IsLastSaleVisible => true;
    }
}
