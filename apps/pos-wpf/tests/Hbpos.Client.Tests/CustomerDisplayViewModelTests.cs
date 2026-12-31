using System.Xml.Linq;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Client.Wpf.Views.Screens;
using Hbpos.Contracts.Advertisements;

namespace Hbpos.Client.Tests;

public sealed class CustomerDisplayViewModelTests
{
    [Fact]
    public void LoadLines_calculates_item_quantity_and_sku_count()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [
                new CustomerDisplayLine("Milk", "SKU-001", 2m, 3m, 6m),
                new CustomerDisplayLine("Bread", "SKU-002", 1.5m, 4m, 6m)
            ],
            subtotal: 35.94m,
            savingsAmount: 3.96m);

        Assert.Equal(3.5m, viewModel.TotalItemQuantity);
        Assert.Equal(2, viewModel.SkuCount);
        Assert.Equal(31.98m, viewModel.TotalToPay);
        Assert.Equal(2.91m, viewModel.TaxAmount);
    }

    [Fact]
    public void ShowReceiptQr_shows_the_completed_order_and_HideReceiptQr_clears_only_the_qr_fields()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadAdvertisements([]);
        Assert.False(viewModel.IsReceiptQrVisible);

        viewModel.ShowReceiptQr(new CustomerDisplayReceiptQr(
            "https://hotbargain.vip/r/PVB5A3S1KCWH",
            "#7F3A9C2E",
            [
                new CustomerDisplayLine("Water Bottle", "9341234500127", 1m, 7m, 7m),
                new CustomerDisplayLine("Gift Wrap", "9341234509120", 2m, 3m, 4.80m) { GrossAmount = 6m, HasDiscount = true, DiscountRateText = "-20%" }
            ],
            Subtotal: 13m,
            SavingsAmount: 1.20m,
            ChangeAmount: 2.20m,
            IsRefund: false));

        Assert.True(viewModel.IsReceiptQrVisible);
        Assert.Equal("https://hotbargain.vip/r/PVB5A3S1KCWH", viewModel.ReceiptQrUrl);
        Assert.Equal("#7F3A9C2E", viewModel.ReceiptShortCodeDisplay);
        // 左侧显示这张订单本身的商品行与金额（购物车此时已经清空）。
        Assert.Equal(2, viewModel.Lines.Count);
        Assert.Equal(11.80m, viewModel.TotalToPay);
        // 商品行非空，所以不会落进空闲全屏广告布局。
        Assert.False(viewModel.IsIdleAdvertisementVisible);
        Assert.True(viewModel.HasReceiptChange);
        Assert.Equal("$2.20", viewModel.ReceiptChangeDisplay);
        Assert.Equal("customer.totalPaid", viewModel.ReceiptTotalLabelKey);
        Assert.Equal("customer.paymentComplete", viewModel.ReceiptStatusTitleKey);

        viewModel.HideReceiptQr();

        Assert.False(viewModel.IsReceiptQrVisible);
        Assert.Null(viewModel.ReceiptQrUrl);
        Assert.Equal(string.Empty, viewModel.ReceiptShortCodeDisplay);
        Assert.False(viewModel.HasReceiptChange);
        // 只清二维码字段，不动商品行：调用方随后按当前购物车重新装载。
        Assert.Equal(2, viewModel.Lines.Count);
    }

    [Fact]
    public void Receipt_qr_suspends_advertisement_playback_until_it_is_hidden()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadAdvertisements([
            CreateAdvertisement("video-1", "video", "https://cdn.example.com/video-1.mp4"),
            CreateAdvertisement("image-1", "image", "https://cdn.example.com/image-1.png")
        ]);
        var changed = new List<string?>();
        viewModel.PropertyChanged += (_, e) => changed.Add(e.PropertyName);
        Assert.False(viewModel.IsAdvertisementPlaybackSuspended);

        viewModel.ShowReceiptQr(new CustomerDisplayReceiptQr(
            "https://hotbargain.vip/r/PVB5A3S1KCWH",
            "#7F3A9C2E",
            [new CustomerDisplayLine("Water Bottle", "9341234500127", 1m, 7m, 7m)],
            Subtotal: 7m,
            SavingsAmount: 0m,
            ChangeAmount: null,
            IsRefund: false));

        // 二维码一出现就要通知视图停广告：视频广告的原生子窗口画在 WPF 之上，不停就会把二维码盖住。
        Assert.True(viewModel.IsAdvertisementPlaybackSuspended);
        Assert.Contains(nameof(CustomerDisplayViewModel.IsAdvertisementPlaybackSuspended), changed);

        // 展示期间轮播照常能切到下一条（列表刷新、过期剔除都会触发），但暂停状态不变，视图不会开播。
        viewModel.AdvanceAdvertisement();
        Assert.True(viewModel.IsAdvertisementPlaybackSuspended);
        Assert.NotNull(viewModel.CurrentAdvertisement);

        changed.Clear();
        viewModel.HideReceiptQr();

        // 收起后要再通知一次，视图据此从当前这条广告重新开始播。
        Assert.False(viewModel.IsAdvertisementPlaybackSuspended);
        Assert.Contains(nameof(CustomerDisplayViewModel.IsAdvertisementPlaybackSuspended), changed);
        Assert.True(viewModel.IsAdvertisementAvailable);
        Assert.NotNull(viewModel.CurrentAdvertisement);
    }

    [Fact]
    public void CustomerDisplayView_stops_advertisement_playback_while_receipt_qr_is_showing()
    {
        var (_, codeBehind) = ReadCustomerDisplayViewFiles();

        // 暂停状态变化必须触发重新评估播放：出现时停、收起时恢复。
        Assert.Contains("or nameof(CustomerDisplayViewModel.IsAdvertisementPlaybackSuspended))", codeBehind);

        // 暂停判断要排在「按素材类型开播」之前，并且走停止分支（停播放器、销毁原生子窗口）。
        var refreshStart = codeBehind.IndexOf("private void RefreshAdvertisementPlayback()", StringComparison.Ordinal);
        var refreshEnd = codeBehind.IndexOf("private void ShowImageAdvertisement(", StringComparison.Ordinal);
        Assert.True(refreshStart >= 0 && refreshEnd > refreshStart);
        var refreshBody = codeBehind[refreshStart..refreshEnd];
        var suspendedCheck = refreshBody.IndexOf("_viewModel?.IsAdvertisementPlaybackSuspended == true", StringComparison.Ordinal);
        var stop = refreshBody.IndexOf("StopAdvertisementPlayback();", StringComparison.Ordinal);
        var showVideo = refreshBody.IndexOf("ShowVideoAdvertisement(mediaUrl);", StringComparison.Ordinal);
        var showImage = refreshBody.IndexOf("ShowImageAdvertisement(mediaUrl);", StringComparison.Ordinal);
        Assert.True(suspendedCheck >= 0, "RefreshAdvertisementPlayback 必须检查 IsAdvertisementPlaybackSuspended");
        Assert.True(suspendedCheck < stop && stop < showVideo && stop < showImage);
    }

    [Fact]
    public void Receipt_qr_screen_uses_refund_wording_and_no_change_for_card_payments()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.ShowReceiptQr(new CustomerDisplayReceiptQr(
            "https://hotbargain.vip/r/PVB5A3S1KCWH",
            "#7F3A9C2E",
            [new CustomerDisplayLine("Returned Item", "9341234500127", -1m, 7m, -7m)],
            Subtotal: -7m,
            SavingsAmount: 0m,
            ChangeAmount: null,
            IsRefund: true));

        Assert.False(viewModel.HasReceiptChange);
        Assert.Equal("success.card.refundTotal", viewModel.ReceiptTotalLabelKey);
        Assert.Equal("success.card.refundComplete", viewModel.ReceiptStatusTitleKey);
    }

    [Fact]
    public void LoadLines_rounds_and_applies_normal_positive_savings()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [new CustomerDisplayLine("Sale", "SKU-SALE", 1m, 50m, 50m)],
            subtotal: 50m,
            savingsAmount: 10.005m);

        AssertPaymentSummary(viewModel, 10.01m, 39.99m, 3.64m, isReadyForPayment: true);
    }

    [Fact]
    public void LoadLines_normalizes_zero_negative_and_sub_cent_savings_to_zero()
    {
        foreach (var savingsAmount in new[] { 0m, -2m, 0.001m })
        {
            var viewModel = new CustomerDisplayViewModel();

            viewModel.LoadLines(
                [new CustomerDisplayLine("Sale", "SKU-SALE", 1m, 11m, 11m)],
                subtotal: 11m,
                savingsAmount);

            AssertPaymentSummary(viewModel, 0m, 11m, 1m, isReadyForPayment: true);
        }
    }

    [Fact]
    public void LoadLines_caps_savings_above_original_price()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [new CustomerDisplayLine("Sale", "SKU-SALE", 1m, 25.50m, 25.50m)],
            subtotal: 25.50m,
            savingsAmount: 99m);

        AssertPaymentSummary(viewModel, 25.50m, 0m, 0m, isReadyForPayment: false);
    }

    [Fact]
    public void LoadLines_accepts_one_hundred_percent_savings()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [
                new CustomerDisplayLine("Sale one", "SKU-ONE", 1m, 10m, 10m),
                new CustomerDisplayLine("Sale two", "SKU-TWO", 1m, 5m, 5m)
            ],
            subtotal: 15m,
            savingsAmount: 15m);

        AssertPaymentSummary(viewModel, 15m, 0m, 0m, isReadyForPayment: false);
    }

    [Fact]
    public void LoadLines_disallows_savings_for_returns_only()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [new CustomerDisplayLine("Return", "SKU-RETURN", 1m, 11m, -11m)],
            subtotal: -11m,
            savingsAmount: 5m);

        AssertPaymentSummary(viewModel, 0m, -11m, -1m, isReadyForPayment: false);
    }

    [Fact]
    public void LoadLines_caps_mixed_cart_savings_using_positive_gross_amounts_only()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadLines(
            [
                new CustomerDisplayLine("Sale", "SKU-SALE", 1m, 100m, 100m),
                new CustomerDisplayLine("Return", "SKU-RETURN", 1m, 40m, -40m)
            ],
            subtotal: 60m,
            savingsAmount: 150m);

        AssertPaymentSummary(viewModel, 100m, -40m, -3.64m, isReadyForPayment: false);
    }

    [Fact]
    public void LoadLines_notifies_HasSavings_when_positive_savings_refresh_to_zero()
    {
        var viewModel = new CustomerDisplayViewModel();
        var lines = new[] { new CustomerDisplayLine("Sale", "SKU-SALE", 1m, 11m, 11m) };
        viewModel.LoadLines(lines, subtotal: 11m, savingsAmount: 1m);
        var changedProperties = new List<string?>();
        viewModel.PropertyChanged += (_, eventArgs) => changedProperties.Add(eventArgs.PropertyName);

        viewModel.LoadLines(lines, subtotal: 11m, savingsAmount: 0m);

        Assert.False(viewModel.HasSavings);
        Assert.Contains(nameof(CustomerDisplayViewModel.HasSavings), changedProperties);
    }

    [Fact]
    public void CustomerDisplayLine_exposes_item_number_presence()
    {
        var populated = new CustomerDisplayLine("Milk", "SKU-001", 1m, 3m, 3m)
        {
            ItemNumber = "ITEM-001"
        };
        var missing = new CustomerDisplayLine("Bread", "SKU-002", 1m, 4m, 4m);
        var whitespace = new CustomerDisplayLine("Eggs", "SKU-003", 1m, 5m, 5m)
        {
            ItemNumber = "   "
        };

        Assert.True(populated.HasItemNumber);
        Assert.False(missing.HasItemNumber);
        Assert.False(whitespace.HasItemNumber);
    }

    [Fact]
    public void CustomerDisplayView_keeps_promotion_on_right_when_cart_has_lines()
    {
        var (_, codeBehind) = ReadCustomerDisplayViewFiles();

        Assert.DoesNotContain("UsesCompactPromotionLayout", codeBehind);
        Assert.DoesNotContain("Grid.SetColumnSpan(CartPanel, 2)", codeBehind);
        Assert.DoesNotContain("PromotionBannerRow.Height = new GridLength(154)", codeBehind);
    }

    [Fact]
    public void CustomerDisplayView_scales_advertisement_media_inside_promotion_panel()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();
        var players = ReadAdvertisementVideoPlayersFile();

        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace xamlLanguage = "http://schemas.microsoft.com/winfx/2006/xaml";
        // 客显里现在有两张图：广告图与小票二维码。这条用例只约束广告图，所以按名字定位，
        // 不再假设整个视图只有一个 Image。
        var image = Assert.Single(
            document.Descendants(presentation + "Image"),
            element => element.Attribute(xamlLanguage + "Name")?.Value == "AdvertisementImage");

        Assert.Equal("Uniform", image.Attribute("Stretch")?.Value);
        // 视频播放器改由代码按条新建，XAML 里不再放固定的 MediaElement，缩放方式在代码里保持一致。
        Assert.Empty(document.Descendants(presentation + "MediaElement"));
        Assert.Contains("Stretch = Stretch.Uniform,", players);
        Assert.DoesNotContain("Stretch=\"UniformToFill\"", xaml);
    }

    [Fact]
    public void CustomerDisplayView_creates_fresh_video_player_per_advertisement_and_defers_switching()
    {
        var (_, codeBehind) = ReadCustomerDisplayViewFiles();
        var players = ReadAdvertisementVideoPlayersFile();

        // 复用同一个播放器换源会让硬解码器残留上一条的状态（多条视频轮播花屏/卡住），每条都要新建、播完 Close。
        Assert.Contains("var player = AdvertisementVideoPlayerFactory.Create(", codeBehind);
        Assert.Contains("new MediaElement", players);
        Assert.Contains("player.Close();", codeBehind);
        Assert.Contains("_player.Close();", players);
        Assert.Contains("AdvertisementVideoHost.Child = null;", codeBehind);
        // MediaEnded / MediaFailed 不能在事件里同步切换，要延后到事件处理完之后。
        Assert.Contains("DispatcherPriority.Background", codeBehind);
        Assert.Contains("RunAfterCurrentVideoEvent(AdvanceAdvertisementPlayback);", codeBehind);
        Assert.Contains("RunAfterCurrentVideoEvent(SkipCurrentAdvertisementPlayback);", codeBehind);
        // 失败、超时都要写日志，MediaFailed 要带上异常。
        Assert.Contains("reason=media-failed", codeBehind);
        Assert.Contains("exception: exception", codeBehind);
        Assert.Contains("Failed?.Invoke(this, e.ErrorException)", players);
        Assert.Contains("advertisement video timeout action=", codeBehind);
        Assert.Contains("advertisement video opened reason=", codeBehind);
    }

    [Fact]
    public void CustomerDisplayView_replaces_stuck_video_thread_instead_of_counting_an_open_failure()
    {
        var (_, codeBehind) = ReadCustomerDisplayViewFiles();

        // 线程卡死换一条就能恢复；若照样算「打不开」，连续两次就会整个进程回退到占满一个 CPU 核的 MediaElement。
        Assert.Matches(
            @"if \(!RecoverStuckVideoThread\(advertisement\)\)\s*\{\s*RecordNativeOpenFailure\(""open-timeout""\);",
            codeBehind);
        // 忙时购物车一直切换广告，30 秒超时总被重新计时，所以每次开新视频前也要检查，且要在新建播放器之前。
        Assert.Matches(
            @"RecoverStuckVideoThread\(advertisement\);(\s*//[^\n]*)*\s*var player = AdvertisementVideoPlayerFactory\.Create\(",
            codeBehind);
    }

    [Theory]
    // 没打开（卡在解码器）：第一次重试，重试过就移出本轮
    [InlineData(false, null, false, true, true)]
    [InlineData(false, null, true, true, false)]
    // 打开了但停在中途（时长短于上限）：同样先重试一次
    [InlineData(true, 8d, false, true, true)]
    // 素材本身超过 30 秒上限：重试也播不完，直接移出
    [InlineData(true, 45d, false, true, false)]
    // 不知道是哪条广告时无法记重试标记，直接移出
    [InlineData(false, null, false, false, false)]
    public void CustomerDisplayView_retries_stuck_video_once_before_removing_it(
        bool opened,
        double? durationSeconds,
        bool alreadyRetried,
        bool canRetry,
        bool expectRetry)
    {
        var duration = durationSeconds is { } seconds ? TimeSpan.FromSeconds(seconds) : (TimeSpan?)null;

        var action = CustomerDisplayView.ResolveVideoTimeoutAction(
            opened,
            duration,
            TimeSpan.FromSeconds(30),
            alreadyRetried,
            canRetry);

        Assert.Equal(
            expectRetry ? CustomerDisplayView.VideoTimeoutAction.RetryOnce : CustomerDisplayView.VideoTimeoutAction.Skip,
            action);
    }

    [Theory]
    // 主显示器（左上角在虚拟屏幕原点）：硬件渲染视频正常
    [InlineData(0, 0, false)]
    // 副屏在上方 / 右侧 / 左侧：硬件合成拿不到新帧，改软件渲染
    [InlineData(0, -1440, true)]
    [InlineData(1920, 0, true)]
    [InlineData(-1366, 0, true)]
    public void CustomerDisplayView_uses_software_video_rendering_only_off_primary_monitor(
        int monitorLeft,
        int monitorTop,
        bool expectSoftware)
    {
        var display = new Hbpos.Client.Wpf.Services.DisplayBounds(
            IntPtr.Zero, monitorLeft, monitorTop, 1920, 1080, monitorLeft, monitorTop, 1920, 1040);

        Assert.Equal(expectSoftware, CustomerDisplayView.ShouldUseSoftwareVideoRendering(display));
    }

    [Fact]
    public void CustomerDisplayView_keeps_hardware_video_rendering_when_monitor_is_unknown()
    {
        Assert.False(CustomerDisplayView.ShouldUseSoftwareVideoRendering(null));
    }

    [Fact]
    public void CustomerDisplayView_shows_discount_rate_and_original_total_for_discounted_lines()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();

        Assert.Contains("Text=\"{Binding DiscountRateText}\"", xaml);
        Assert.Contains("Text=\"{Binding GrossAmount, StringFormat={}{0:C2}}\"", xaml);
        Assert.Contains("TextDecorations=\"Strikethrough\"", xaml);
        Assert.Contains("<DataTrigger Binding=\"{Binding HasDiscount}\" Value=\"True\">", xaml);
    }

    [Fact]
    public void CustomerDisplayView_shows_product_thumbnail_item_number_and_lookup_code()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        XNamespace converters = "clr-namespace:Hbpos.Client.Wpf.Converters";
        XNamespace materialDesign = "http://materialdesigninxaml.net/winfx/xaml/themes";

        var lineDataGrid = Assert.Single(document
            .Descendants(presentation + "DataGrid")
            .Where(element => element.Attribute(x + "Name")?.Value == "LineDataGrid"));
        Assert.Equal("72", lineDataGrid.Attribute("RowHeight")?.Value);

        var productImageBrush = Assert.Single(document
            .Descendants(presentation + "ImageBrush")
            .Where(element => element.Attribute(
                converters + "ProductThumbnailImageSourceConverter.AsyncSourceText")?.Value ==
                "{Binding ProductImage}"));
        Assert.Equal(
            "72",
            productImageBrush.Attribute(
                converters + "ProductThumbnailImageSourceConverter.AsyncDecodePixelWidth")?.Value);
        Assert.Equal("Uniform", productImageBrush.Attribute("Stretch")?.Value);

        var thumbnailBorder = Assert.Single(productImageBrush
            .Ancestors(presentation + "Border")
            .Where(element =>
                element.Attribute("Width")?.Value == "52" &&
                element.Attribute("Height")?.Value == "52"));
        Assert.Contains(thumbnailBorder
            .Descendants(materialDesign + "PackIcon"),
            element => element.Attribute("Kind")?.Value == "Shopping");
        Assert.Contains(thumbnailBorder
            .Ancestors(presentation + "Grid"),
            grid => grid
                .Element(presentation + "Grid.ColumnDefinitions")?
                .Elements(presentation + "ColumnDefinition")
                .Select(column => column.Attribute("Width")?.Value)
                .SequenceEqual(["64", "*"]) == true);

        Assert.Contains(document.Descendants(presentation + "Run"),
            element => element.Attribute("Text")?.Value == "{loc:Loc ItemNumber}");
        Assert.Contains(document.Descendants(presentation + "Run"),
            element => element.Attribute("Text")?.Value == "{Binding ItemNumber}");
        Assert.Contains(document.Descendants(presentation + "TextBlock"),
            element => element.Attribute("Text")?.Value == "{Binding LookupCode}");

        var itemNumberTrigger = Assert.Single(document
            .Descendants(presentation + "DataTrigger")
            .Where(element =>
                element.Attribute("Binding")?.Value == "{Binding HasItemNumber}" &&
                element.Attribute("Value")?.Value == "True"));
        Assert.Contains(itemNumberTrigger
            .Ancestors(presentation + "Style")
            .SelectMany(style => style.Elements(presentation + "Setter")),
            setter =>
                setter.Attribute("Property")?.Value == "Visibility" &&
                setter.Attribute("Value")?.Value == "Collapsed");
    }

    [Fact]
    public void CustomerDisplayView_wraps_content_in_uniform_fixed_design_canvas()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";

        var userControl = document.Root!;
        var viewbox = Assert.Single(userControl.Elements(presentation + "Viewbox"));
        var designCanvas = Assert.Single(viewbox.Elements(presentation + "Grid"));

        Assert.Null(viewbox.Attribute("HorizontalAlignment"));
        Assert.Null(viewbox.Attribute("VerticalAlignment"));
        Assert.Equal("Uniform", viewbox.Attribute("Stretch")?.Value);
        Assert.Equal("Both", viewbox.Attribute("StretchDirection")?.Value);
        Assert.Equal("1366", designCanvas.Attribute("Width")?.Value);
        Assert.Equal("768", designCanvas.Attribute("Height")?.Value);
        Assert.Equal("True", userControl.Attribute("UseLayoutRounding")?.Value);
        Assert.Equal("True", userControl.Attribute("SnapsToDevicePixels")?.Value);
        Assert.Equal("True", designCanvas.Attribute("UseLayoutRounding")?.Value);
        Assert.Equal("True", designCanvas.Attribute("SnapsToDevicePixels")?.Value);
        Assert.Equal(
            "{StaticResource PosCustomerDisplayBackgroundBrush}",
            userControl.Attribute("Background")?.Value);
        Assert.Equal(
            "{StaticResource PosCustomerDisplayBackgroundBrush}",
            designCanvas.Attribute("Background")?.Value);
    }

    [Theory]
    // 4:3（常见 15" 客显）→ 画布 1024 宽，铺满不留白。
    [InlineData(1024d, 768d, 1024d)]
    [InlineData(800d, 600d, 1024d)]
    // 16:10（常见 10.1" 客显）→ 约 1229 宽。
    [InlineData(1280d, 800d, 1228.8d)]
    // 16:9 保持原设计宽度。
    [InlineData(1366d, 768d, 1366d)]
    [InlineData(1920d, 1080d, 1365.3333333333d)]
    // 更宽的带鱼屏与竖屏分别钳在上下限，由 Viewbox 留白。
    [InlineData(2560d, 1080d, 1366d)]
    [InlineData(1080d, 1920d, 1024d)]
    // 尚未布局。
    [InlineData(0d, 0d, 1366d)]
    [InlineData(double.PositiveInfinity, 768d, 1366d)]
    public void CustomerDisplayView_design_canvas_width_follows_host_aspect_ratio(
        double hostWidth,
        double hostHeight,
        double expectedWidth)
    {
        Assert.Equal(expectedWidth, CustomerDisplayView.ResolveDesignCanvasWidth(hostWidth, hostHeight), precision: 6);
    }

    [Theory]
    [InlineData(1366d, 0.60d)]
    [InlineData(1600d, 0.60d)]
    [InlineData(1024d, 0.68d)]
    [InlineData(1195d, 0.64d)]
    public void CustomerDisplayView_gives_cart_more_width_on_narrow_canvases(double canvasWidth, double expectedShare)
    {
        Assert.Equal(expectedShare, CustomerDisplayView.ResolveCartColumnShare(canvasWidth), precision: 6);
    }

    [Fact]
    public void CustomerDisplayView_resizes_design_canvas_and_cart_columns_with_the_host()
    {
        var (xaml, codeBehind) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var names = document.Descendants()
            .Select(element => (string?)element.Attribute(x + "Name"))
            .Where(name => name is not null)
            .ToHashSet();

        Assert.Contains("DesignCanvas", names);
        Assert.Contains("CartColumn", names);
        Assert.Contains("PromotionColumn", names);
        Assert.Contains("SizeChanged += CustomerDisplayViewSizeChanged;", codeBehind, StringComparison.Ordinal);
        Assert.Contains("DesignCanvas.Width = canvasWidth;", codeBehind, StringComparison.Ordinal);
    }

    [Fact]
    public void CustomerDisplayView_uses_compact_left_aligned_quantity_and_sku_grid()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";

        var compactStatsGrid = Assert.Single(document
            .Descendants(presentation + "Grid")
            .Where(grid => grid
                .Element(presentation + "Grid.ColumnDefinitions")?
                .Elements(presentation + "ColumnDefinition")
                .Select(column => column.Attribute("Width")?.Value)
                .SequenceEqual(["Auto", "Auto", "32", "Auto", "Auto"]) == true));

        Assert.Equal("Left", compactStatsGrid.Attribute("HorizontalAlignment")?.Value);

        var itemQuantity = Assert.Single(compactStatsGrid.Elements(presentation + "TextBlock")
            .Where(textBlock => textBlock.Attribute("Text")?.Value == "{loc:Loc customer.itemQuantity}"));
        var itemQuantityValue = Assert.Single(compactStatsGrid.Elements(presentation + "TextBlock")
            .Where(textBlock => textBlock.Attribute("Text")?.Value.Contains(
                "Binding TotalItemQuantity",
                StringComparison.Ordinal) == true));
        var skuCount = Assert.Single(compactStatsGrid.Elements(presentation + "TextBlock")
            .Where(textBlock => textBlock.Attribute("Text")?.Value == "{loc:Loc customer.skuCount}"));
        var skuCountValue = Assert.Single(compactStatsGrid.Elements(presentation + "TextBlock")
            .Where(textBlock => textBlock.Attribute("Text")?.Value == "{Binding SkuCount}"));

        Assert.Equal("8,0,0,0", itemQuantityValue.Attribute("Margin")?.Value);
        Assert.Equal("8,0,0,0", skuCountValue.Attribute("Margin")?.Value);
        Assert.Null(itemQuantity.Attribute("Grid.Column"));
        Assert.Equal("1", itemQuantityValue.Attribute("Grid.Column")?.Value);
        Assert.Equal("3", skuCount.Attribute("Grid.Column")?.Value);
        Assert.Equal("4", skuCountValue.Attribute("Grid.Column")?.Value);
    }

    [Fact]
    public void CustomerDisplayView_enlarges_summary_statistics_for_distance_reading()
    {
        var (xaml, codeBehind) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        var summaryRow = document
            .Descendants(presentation + "RowDefinition")
            .Single(element => element.Attribute(x + "Name")?.Value == "SummaryRow");
        var summaryPanel = document
            .Descendants(presentation + "Border")
            .Single(element => element.Attribute(x + "Name")?.Value == "SummaryPanel");

        Assert.Equal("152", summaryRow.Attribute("Height")?.Value);
        Assert.Equal("24,16", summaryPanel.Attribute("Padding")?.Value);
        Assert.Contains("VisibleSummaryRowHeight = new(152)", codeBehind);
        Assert.Equal("15", FindBoundTextBlock(document, presentation, "TotalItemQuantity").Attribute("FontSize")?.Value);
        Assert.Equal("15", FindBoundTextBlock(document, presentation, "SkuCount").Attribute("FontSize")?.Value);
        Assert.Equal("28", FindBoundTextBlock(document, presentation, "Subtotal").Attribute("FontSize")?.Value);
        Assert.Equal("28", FindBoundTextBlock(document, presentation, "TaxAmount").Attribute("FontSize")?.Value);
        Assert.Equal("28", FindBoundTextBlock(document, presentation, "SavingsAmount").Attribute("FontSize")?.Value);
        Assert.Equal("62", FindBoundTextBlock(document, presentation, "TotalToPay").Attribute("FontSize")?.Value);
        Assert.Equal("15", FindTextBlock(document, presentation, "{loc:Loc customer.itemQuantity}").Attribute("FontSize")?.Value);
        Assert.Equal("15", FindTextBlock(document, presentation, "{loc:Loc customer.skuCount}").Attribute("FontSize")?.Value);
        Assert.Equal("14", FindTextBlock(document, presentation, "{loc:Loc Subtotal}").Attribute("FontSize")?.Value);
        Assert.Equal("14", FindTextBlock(document, presentation, "{loc:Loc Tax}").Attribute("FontSize")?.Value);
        Assert.Equal("14", FindTextBlock(document, presentation, "{loc:Loc Savings}").Attribute("FontSize")?.Value);
        Assert.Equal("16", FindTextBlock(document, presentation, "{loc:Loc customer.totalToPay}").Attribute("FontSize")?.Value);
        Assert.Equal("18", FindTextBlock(document, presentation, "{loc:Loc customer.readyForPayment}").Attribute("FontSize")?.Value);
        Assert.Equal("15", FindTextBlock(document, presentation, "{loc:Loc customer.insertOrTap}").Attribute("FontSize")?.Value);
        Assert.Equal("38", FindBoundViewbox(document, presentation, "Subtotal").Attribute("MaxHeight")?.Value);
        Assert.Equal("38", FindBoundViewbox(document, presentation, "TaxAmount").Attribute("MaxHeight")?.Value);
        Assert.Equal("38", FindBoundViewbox(document, presentation, "SavingsAmount").Attribute("MaxHeight")?.Value);
        Assert.Equal("68", FindBoundViewbox(document, presentation, "TotalToPay").Attribute("MaxHeight")?.Value);
    }

    [Fact]
    public void CustomerDisplayView_hides_the_entire_savings_group_until_savings_exist()
    {
        var (xaml, _) = ReadCustomerDisplayViewFiles();
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";

        var savingsAmount = Assert.Single(document
            .Descendants(presentation + "TextBlock")
            .Where(element => element.Attribute("Text")?.Value ==
                "{Binding SavingsAmount, StringFormat=-{0:C2}}"));
        var savingsViewbox = Assert.IsType<XElement>(savingsAmount.Parent);
        Assert.Equal(presentation + "Viewbox", savingsViewbox.Name);
        var savingsPanel = Assert.IsType<XElement>(savingsViewbox.Parent);
        Assert.Equal(presentation + "StackPanel", savingsPanel.Name);
        Assert.Equal("2", savingsPanel.Attribute("Grid.Column")?.Value);
        Assert.Null(savingsPanel.Attribute("Visibility"));

        var summaryAmountsGrid = Assert.IsType<XElement>(savingsPanel.Parent);
        Assert.Equal(presentation + "Grid", summaryAmountsGrid.Name);
        Assert.True(summaryAmountsGrid
            .Element(presentation + "Grid.ColumnDefinitions")!
            .Elements(presentation + "ColumnDefinition")
            .Select(column => column.Attribute("Width")?.Value)
            .SequenceEqual(["*", "*", "*"]));

        var savingsStyle = Assert.Single(savingsPanel
            .Elements(presentation + "StackPanel.Style")
            .SelectMany(style => style.Elements(presentation + "Style")));
        Assert.Equal("{x:Type StackPanel}", savingsStyle.Attribute("TargetType")?.Value);
        var defaultVisibility = Assert.Single(savingsStyle
            .Elements(presentation + "Setter")
            .Where(setter => setter.Attribute("Property")?.Value == "Visibility"));
        Assert.Equal("Collapsed", defaultVisibility.Attribute("Value")?.Value);

        var hasSavingsTrigger = Assert.Single(savingsStyle
            .Elements(presentation + "Style.Triggers")
            .Elements(presentation + "DataTrigger")
            .Where(trigger =>
                trigger.Attribute("Binding")?.Value == "{Binding HasSavings}" &&
                trigger.Attribute("Value")?.Value == "True"));
        var visibleSetter = Assert.Single(hasSavingsTrigger
            .Elements(presentation + "Setter")
            .Where(setter => setter.Attribute("Property")?.Value == "Visibility"));
        Assert.Equal("Visible", visibleSetter.Attribute("Value")?.Value);

        var savingsLabel = Assert.Single(savingsPanel
            .Elements(presentation + "TextBlock")
            .Where(element => element.Attribute("Text")?.Value == "{loc:Loc Savings}"));
        Assert.Equal("14", savingsLabel.Attribute("FontSize")?.Value);
        Assert.Equal("Bold", savingsLabel.Attribute("FontWeight")?.Value);
        Assert.Null(savingsLabel.Attribute("Visibility"));
        Assert.Equal("38", savingsViewbox.Attribute("MaxHeight")?.Value);
        Assert.Equal("DownOnly", savingsViewbox.Attribute("StretchDirection")?.Value);
        Assert.Null(savingsViewbox.Attribute("Visibility"));
        Assert.Equal("28", savingsAmount.Attribute("FontSize")?.Value);
        Assert.Equal("Black", savingsAmount.Attribute("FontWeight")?.Value);
        Assert.Null(savingsAmount.Attribute("Visibility"));
    }

    [Fact]
    public void CustomerDisplayView_does_not_render_builtin_default_promotion_text()
    {
        var (xaml, codeBehind) = ReadCustomerDisplayViewFiles();

        // 默认促销文案（Deal of the Week 等）已取消：广告区只展示后台配置的广告素材。
        Assert.DoesNotContain("customer.promotion", xaml);
        Assert.DoesNotContain("PromotionTextPanel", xaml);
        Assert.DoesNotContain("PromotionTextPanel", codeBehind);
        Assert.DoesNotContain("PromotionFallbackSubtitleText", codeBehind);
        Assert.DoesNotContain("PromotionFallbackBodyText", codeBehind);
    }

    [Fact]
    public void CustomerDisplayView_hides_fallback_background_when_advertisement_media_is_available()
    {
        var (xaml, codeBehind) = ReadCustomerDisplayViewFiles();
        var fallbackBackgroundIndex = xaml.IndexOf("x:Name=\"PromotionFallbackBackground\"", StringComparison.Ordinal);
        var imageIndex = xaml.IndexOf("x:Name=\"AdvertisementImage\"", StringComparison.Ordinal);
        var videoIndex = xaml.IndexOf("x:Name=\"AdvertisementVideoHost\"", StringComparison.Ordinal);
        var dimOverlayIndex = xaml.IndexOf("Opacity=\"0.18\" Fill=\"#FF000000\"", StringComparison.Ordinal);

        Assert.Contains("x:Name=\"PromotionFallbackBackground\"", xaml);
        Assert.Contains("PromotionFallbackBackground.Visibility = hasAdvertisement ? Visibility.Collapsed : Visibility.Visible;", codeBehind);
        Assert.True(fallbackBackgroundIndex < imageIndex);
        Assert.True(fallbackBackgroundIndex < videoIndex);
        Assert.True(dimOverlayIndex > imageIndex);
        Assert.True(dimOverlayIndex > videoIndex);
    }

    [Fact]
    public void CustomerDisplayView_uses_ipad_dark_palette_across_content_and_window()
    {
        var repoRoot = FindRepoRoot();
        var (viewXaml, _) = ReadCustomerDisplayViewFiles();
        var themeXaml = File.ReadAllText(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Themes",
            "PosTheme.xaml"));
        var windowXaml = File.ReadAllText(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Windows",
            "CustomerDisplayWindow.xaml"));

        Assert.Contains("<Color x:Key=\"PosCustomerDisplayColorBackground\">#FF09111F</Color>", themeXaml);
        Assert.Contains("<Color x:Key=\"PosCustomerDisplayColorAccent\">#FF69E3C2</Color>", themeXaml);
        Assert.Contains("<Color x:Key=\"PosCustomerDisplayColorAmount\">#FFFFC73D</Color>", themeXaml);
        Assert.Contains("Background=\"{StaticResource PosCustomerDisplayBackgroundBrush}\"", viewXaml);
        Assert.Contains("Foreground=\"{StaticResource PosCustomerDisplayTextBrush}\"", viewXaml);
        Assert.Contains("Foreground=\"{StaticResource PosCustomerDisplayAccentBrush}\"", viewXaml);
        Assert.Contains("Foreground=\"{StaticResource PosCustomerDisplayAmountBrush}\"", viewXaml);
        Assert.DoesNotContain("Background=\"White\"", viewXaml);
        Assert.DoesNotContain("<LinearGradientBrush", viewXaml);
        // 只缩不放的 Viewbox 共 5 处：原有 4 处，加上小票二维码面板（小屏客显上整块等比缩小，不裁切二维码）。
        Assert.Equal(5, viewXaml.Split("StretchDirection=\"DownOnly\"", StringSplitOptions.None).Length - 1);
        Assert.Contains("Background=\"{StaticResource PosCustomerDisplayBackgroundBrush}\"", windowXaml);
        Assert.Contains("Foreground=\"{StaticResource PosCustomerDisplayTextBrush}\"", windowXaml);
    }

    [Fact]
    public void CustomerDisplayView_column_headers_are_bright_and_large_enough_to_read()
    {
        var (viewXaml, _) = ReadCustomerDisplayViewFiles();
        var themeXaml = File.ReadAllText(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Themes", "PosTheme.xaml"));
        var document = XDocument.Parse(viewXaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        var headerStyle = Assert.Single(document
            .Descendants(presentation + "Style")
            .Where(element => element.Attribute(x + "Key")?.Value == "CustomerDisplayHeaderBaseStyle"));
        string? SetterValue(string property) => headerStyle
            .Elements(presentation + "Setter")
            .Single(setter => setter.Attribute("Property")?.Value == property)
            .Attribute("Value")?.Value;

        // 列头用专用的更亮颜色（不是 64% 的弱化文字色）且字号不小于 16，客显上才读得清。
        Assert.Equal("{StaticResource PosCustomerDisplayHeaderTextBrush}", SetterValue("Foreground"));
        Assert.True(double.Parse(SetterValue("FontSize")!, System.Globalization.CultureInfo.InvariantCulture) >= 16d);
        Assert.Contains("<Color x:Key=\"PosCustomerDisplayColorHeaderText\">#E6FFFFFF</Color>", themeXaml);

        // 全局隐式 TextBlock 样式会盖掉列头传下去的 Foreground/FontSize（#668 因此在真机上没生效），
        // 所以列头文字必须在 ContentTemplate 里用局部值显式设置。
        var headerText = Assert.Single(headerStyle
            .Elements(presentation + "Setter")
            .Single(setter => setter.Attribute("Property")?.Value == "ContentTemplate")
            .Descendants(presentation + "TextBlock"));
        Assert.Equal("{Binding}", headerText.Attribute("Text")?.Value);
        Assert.Equal("{StaticResource PosCustomerDisplayHeaderTextBrush}", headerText.Attribute("Foreground")?.Value);
        Assert.True(double.Parse(headerText.Attribute("FontSize")!.Value, System.Globalization.CultureInfo.InvariantCulture) >= 16d);
        Assert.Equal("Bold", headerText.Attribute("FontWeight")?.Value);
    }

    [Fact]
    public void CustomerDisplayView_coalesces_pending_line_scrolls_without_forcing_layout()
    {
        var (_, codeBehind) = ReadCustomerDisplayViewFiles();

        Assert.Contains("private DispatcherOperation? _pendingScrollOperation;", codeBehind);
        Assert.Contains("DispatcherOperationStatus.Pending or DispatcherOperationStatus.Executing", codeBehind);
        Assert.Contains("CancelPendingScroll();", codeBehind);
        Assert.DoesNotContain("LineDataGrid.UpdateLayout();", codeBehind);
    }

    [Fact]
    public void LoadAdvertisements_filters_unplayable_items_and_marks_idle_visible_when_cart_is_empty()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.LoadAdvertisements(
            [
                CreateAdvertisement("ad-image", "image", "https://cdn.example.com/ad-image.png"),
                CreateAdvertisement("ad-video", "video", "https://cdn.example.com/ad-video.mp4"),
                CreateAdvertisement("ad-empty", "image", string.Empty),
                CreateAdvertisement("ad-audio", "audio", "https://cdn.example.com/ad-audio.mp3")
            ]);

        Assert.True(viewModel.IsAdvertisementAvailable);
        Assert.True(viewModel.IsIdleAdvertisementVisible);
        Assert.Equal("ad-image", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void LoadAdvertisements_filters_expired_items()
    {
        var now = new DateTimeOffset(2026, 6, 29, 10, 0, 0, TimeSpan.Zero);
        var viewModel = new CustomerDisplayViewModel { UtcNow = () => now };

        viewModel.LoadAdvertisements(
            [
                CreateAdvertisement("ad-expired", "image", "https://cdn.example.com/ad-expired.png", now.AddMinutes(-10), now.AddMinutes(-1)),
                CreateAdvertisement("ad-active", "image", "https://cdn.example.com/ad-active.png", now.AddMinutes(-1), now.AddMinutes(10))
            ]);

        Assert.True(viewModel.IsAdvertisementAvailable);
        Assert.Equal("ad-active", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void AdvanceAdvertisement_removes_expired_items_before_selecting_next_advertisement()
    {
        var now = new DateTimeOffset(2026, 6, 29, 10, 0, 0, TimeSpan.Zero);
        var viewModel = new CustomerDisplayViewModel { UtcNow = () => now };
        viewModel.LoadAdvertisements(
            [
                CreateAdvertisement("ad-first", "image", "https://cdn.example.com/ad-first.png", now.AddMinutes(-1), now.AddMinutes(1)),
                CreateAdvertisement("ad-second", "image", "https://cdn.example.com/ad-second.png", now.AddMinutes(-1), now.AddMinutes(1))
            ]);
        now = now.AddMinutes(2);

        viewModel.AdvanceAdvertisement();

        Assert.False(viewModel.IsAdvertisementAvailable);
        Assert.Null(viewModel.CurrentAdvertisement);
    }

    [Fact]
    public void AdvanceAdvertisement_skips_expired_item_and_keeps_active_item()
    {
        var now = new DateTimeOffset(2026, 6, 29, 10, 0, 0, TimeSpan.Zero);
        var viewModel = new CustomerDisplayViewModel { UtcNow = () => now };
        viewModel.LoadAdvertisements(
            [
                CreateAdvertisement("ad-current", "image", "https://cdn.example.com/ad-current.png", now.AddMinutes(-1), now.AddMinutes(1)),
                CreateAdvertisement("ad-expired-next", "image", "https://cdn.example.com/ad-expired-next.png", now.AddMinutes(-1), now.AddMinutes(1)),
                CreateAdvertisement("ad-active-next", "image", "https://cdn.example.com/ad-active-next.png", now.AddMinutes(-1), now.AddMinutes(10))
            ]);
        now = now.AddMinutes(2);

        viewModel.AdvanceAdvertisement();

        Assert.True(viewModel.IsAdvertisementAvailable);
        Assert.Equal("ad-active-next", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void AdvanceAdvertisement_with_single_item_raises_change_notifications_for_restart()
    {
        var viewModel = new CustomerDisplayViewModel();
        var changedProperties = new List<string>();
        viewModel.PropertyChanged += (_, e) =>
        {
            if (!string.IsNullOrWhiteSpace(e.PropertyName))
            {
                changedProperties.Add(e.PropertyName);
            }
        };
        viewModel.LoadAdvertisements([CreateAdvertisement("ad-image", "image", "https://cdn.example.com/ad-image.png")]);
        changedProperties.Clear();

        viewModel.AdvanceAdvertisement();

        Assert.Equal("ad-image", viewModel.CurrentAdvertisement?.Id);
        Assert.Equal(2, changedProperties.Count(name => name == nameof(CustomerDisplayViewModel.CurrentAdvertisement)));
    }

    [Fact]
    public void SkipCurrentAdvertisement_removes_failed_item_and_falls_back_when_last_item_is_skipped()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadAdvertisements([CreateAdvertisement("ad-image", "image", "https://cdn.example.com/ad-image.png")]);

        viewModel.SkipCurrentAdvertisement();

        Assert.False(viewModel.IsAdvertisementAvailable);
        Assert.Null(viewModel.CurrentAdvertisement);
        Assert.False(viewModel.IsIdleAdvertisementVisible);
    }

    [Theory]
    [InlineData("landscape", false, true)]
    [InlineData("landscape", true, false)]
    [InlineData("portrait", false, false)]
    [InlineData("portrait", true, true)]
    [InlineData("any", false, true)]
    [InlineData("any", true, true)]
    [InlineData("LANDSCAPE", true, false)]
    [InlineData("", true, true)]
    [InlineData("unknown", false, true)]
    public void MatchesSlot_plays_landscape_on_idle_portrait_on_checkout_and_any_on_both(
        string orientation,
        bool isCheckoutSlot,
        bool expected)
    {
        var advertisement = CreateOrientedAdvertisement("ad", orientation);

        Assert.Equal(expected, CustomerDisplayViewModel.MatchesSlot(advertisement, isCheckoutSlot));
    }

    [Fact]
    public void Idle_slot_rotates_only_landscape_and_any_advertisements()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadAdvertisements(
            [
                CreateOrientedAdvertisement("portrait-1", "portrait"),
                CreateOrientedAdvertisement("landscape-1", "landscape"),
                CreateOrientedAdvertisement("any-1", "any"),
                CreateOrientedAdvertisement("landscape-2", "landscape")
            ]);

        Assert.Equal("landscape-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("any-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("landscape-2", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("landscape-1", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void Cart_becoming_non_empty_switches_to_checkout_slot_advertisements_immediately()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadAdvertisements(
            [
                CreateOrientedAdvertisement("portrait-1", "portrait"),
                CreateOrientedAdvertisement("landscape-1", "landscape"),
                CreateOrientedAdvertisement("any-1", "any")
            ]);
        Assert.Equal("landscape-1", viewModel.CurrentAdvertisement?.Id);

        viewModel.LoadLines([new CustomerDisplayLine("Milk", "SKU-001", 1m, 3m, 3m)], subtotal: 3m, savingsAmount: 0m);

        // 横版不适合收银右侧，立即换成下一条可播的（通用），之后只在竖版与通用之间轮播。
        Assert.Equal("any-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("portrait-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("any-1", viewModel.CurrentAdvertisement?.Id);

        // 收银完成清空购物车后回到空闲全屏，竖版立即让位给横版/通用。
        viewModel.AdvanceAdvertisement();
        Assert.Equal("portrait-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.LoadLines([], subtotal: 0m, savingsAmount: 0m);
        Assert.Equal("landscape-1", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void Slot_without_matching_advertisement_falls_back_to_all_advertisements()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.LoadLines([new CustomerDisplayLine("Milk", "SKU-001", 1m, 3m, 3m)], subtotal: 3m, savingsAmount: 0m);

        viewModel.LoadAdvertisements(
            [
                CreateOrientedAdvertisement("landscape-1", "landscape"),
                CreateOrientedAdvertisement("landscape-2", "landscape")
            ]);

        Assert.Equal("landscape-1", viewModel.CurrentAdvertisement?.Id);
        viewModel.AdvanceAdvertisement();
        Assert.Equal("landscape-2", viewModel.CurrentAdvertisement?.Id);
    }

    [Fact]
    public void Advertisement_without_orientation_from_older_server_plays_on_both_slots()
    {
        // 旧服务端不返回版式时 DTO 取默认值 any，两种广告位都照常播放。
        var legacy = CreateAdvertisement("legacy", "image", "https://cdn.example.com/legacy.png");

        Assert.Equal("any", legacy.Orientation);
        Assert.True(CustomerDisplayViewModel.MatchesSlot(legacy, isCheckoutSlot: false));
        Assert.True(CustomerDisplayViewModel.MatchesSlot(legacy, isCheckoutSlot: true));
    }

    private static AdvertisementPlaybackItemDto CreateOrientedAdvertisement(string id, string orientation) =>
        CreateAdvertisement(id, "image", $"https://cdn.example.com/{id}.png") with { Orientation = orientation };

    private static AdvertisementPlaybackItemDto CreateAdvertisement(string id, string mediaType, string mediaUrl)
    {
        var now = DateTimeOffset.UtcNow;
        return CreateAdvertisement(id, mediaType, mediaUrl, now.AddMinutes(-5), now.AddMinutes(5));
    }

    private static AdvertisementPlaybackItemDto CreateAdvertisement(
        string id,
        string mediaType,
        string mediaUrl,
        DateTimeOffset effectiveStart,
        DateTimeOffset effectiveEnd)
    {
        return new AdvertisementPlaybackItemDto(
            id,
            $"Ad {id}",
            $"Description {id}",
            mediaType,
            mediaUrl,
            null,
            $"object/{id}",
            $"{id}.dat",
            "application/octet-stream",
            1024,
            effectiveStart,
            effectiveEnd,
            1);
    }

    private static void AssertPaymentSummary(
        CustomerDisplayViewModel viewModel,
        decimal savingsAmount,
        decimal totalToPay,
        decimal taxAmount,
        bool isReadyForPayment)
    {
        Assert.Equal(savingsAmount, viewModel.SavingsAmount);
        Assert.Equal(savingsAmount > 0m, viewModel.HasSavings);
        Assert.Equal(totalToPay, viewModel.TotalToPay);
        Assert.Equal(taxAmount, viewModel.TaxAmount);
        Assert.Equal(isReadyForPayment, viewModel.IsReadyForPayment);
    }

    [Theory]
    [InlineData("Emma Watson", "Emma")]
    [InlineData("  lily  ", "Lily")]
    [InlineData("Ann\tLee", "Ann")]
    [InlineData("mary-jane Smith", "Mary-jane")]
    [InlineData("张三", "张三")]
    [InlineData("alice@example.com", "")]
    [InlineData("   ", "")]
    [InlineData(null, "")]
    public void ResolveCashierFirstName_shows_only_first_name(string? cashierName, string expected)
    {
        Assert.Equal(expected, CustomerDisplayViewModel.ResolveCashierFirstName(cashierName));
    }

    [Fact]
    public void ApplyCashier_exposes_first_name_and_initial_for_badge()
    {
        var viewModel = new CustomerDisplayViewModel();

        viewModel.ApplyCashier(CreateSession("emma watson"));

        Assert.True(viewModel.HasCashier);
        Assert.Equal("Emma", viewModel.CashierFirstName);
        Assert.Equal("E", viewModel.CashierInitial);
    }

    [Fact]
    public void ApplyCashier_hides_cashier_for_logout_and_emergency_override()
    {
        var viewModel = new CustomerDisplayViewModel();
        viewModel.ApplyCashier(CreateSession("Emma"));

        viewModel.ApplyCashier(CreateSession(string.Empty));
        Assert.False(viewModel.HasCashier);
        Assert.Equal(string.Empty, viewModel.CashierInitial);

        var emergency = Hbpos.Client.Wpf.Services.CashierSessionContext.CreateEmergencyOverride(
            "1042",
            "POS_1042_0200",
            Guid.NewGuid(),
            DateTimeOffset.UtcNow.AddMinutes(30),
            "token");
        viewModel.ApplyCashier(CreateSession(emergency.CashierName) with { CashierSession = emergency });
        Assert.False(viewModel.HasCashier);
    }

    [Fact]
    public void CustomerDisplayView_has_no_served_by_or_terminal_badge()
    {
        // 右下角「Served by 名字 / 终端号」徽章已取消：它叠在广告上会盖住素材，汇总栏里又放不下。
        // 视图模型上的收银员 / 终端号属性仍保留（上面的测试覆盖），这里只守住视图不再展示。
        var (xaml, _) = ReadCustomerDisplayViewFiles();

        Assert.DoesNotContain("customer.servedBy", xaml, StringComparison.Ordinal);
        Assert.DoesNotContain("CashierInitial", xaml, StringComparison.Ordinal);
        Assert.DoesNotContain("CashierFirstName", xaml, StringComparison.Ordinal);
        Assert.DoesNotContain("TerminalName", xaml, StringComparison.Ordinal);
    }

    private static PosSessionState CreateSession(string cashierName) =>
        new("HB POS", "1042", "TestStore", "POS_1042_0200", "C001", cashierName, true, 0);

    private static string FindRepoRoot()
    {
        foreach (var start in new[] { AppContext.BaseDirectory, Directory.GetCurrentDirectory() })
        {
            var current = new DirectoryInfo(start);
            while (current is not null)
            {
                if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                    File.Exists(Path.Combine(current.FullName, ".git")) ||
                    File.Exists(Path.Combine(current.FullName, "hb-platform.sln")) ||
                    File.Exists(Path.Combine(current.FullName, "hb-platform.slnx")))
                {
                    return current.FullName;
                }

                current = current.Parent;
            }
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }

    private static XElement FindBoundTextBlock(XDocument document, XNamespace presentation, string propertyName)
    {
        return Assert.Single(document
            .Descendants(presentation + "TextBlock")
            .Where(element => element.Attribute("Text")?.Value.Contains(
                $"Binding {propertyName}",
                StringComparison.Ordinal) == true));
    }

    private static XElement FindTextBlock(XDocument document, XNamespace presentation, string text)
    {
        return Assert.Single(document
            .Descendants(presentation + "TextBlock")
            .Where(element => element.Attribute("Text")?.Value == text));
    }

    private static XElement FindBoundViewbox(XDocument document, XNamespace presentation, string propertyName)
    {
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var summaryPanel = Assert.Single(document
            .Descendants(presentation + "Border")
            .Where(element => element.Attribute(x + "Name")?.Value == "SummaryPanel"));

        return Assert.Single(summaryPanel
            .Descendants(presentation + "Viewbox")
            .Where(viewbox => viewbox
                .Descendants(presentation + "TextBlock")
                .Any(element => element.Attribute("Text")?.Value.Contains(
                    $"Binding {propertyName}",
                    StringComparison.Ordinal) == true)));
    }

    private static (string Xaml, string CodeBehind) ReadCustomerDisplayViewFiles()
    {
        var viewPath = Path.Combine(
            FindRepoRoot(),
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "CustomerDisplayView.xaml");

        return (File.ReadAllText(viewPath), File.ReadAllText(viewPath + ".cs"));
    }

    private static string ReadAdvertisementVideoPlayersFile()
    {
        return File.ReadAllText(Path.Combine(
            FindRepoRoot(),
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "AdvertisementVideoPlayers.cs"));
    }
}
