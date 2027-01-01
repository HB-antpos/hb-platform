using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using Hbpos.Client.Wpf;
using Hbpos.Client.Wpf.Converters;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Client.Wpf.Views.Screens;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.DependencyInjection;

namespace Hbpos.Client.Tests;

/// <summary>把购物车和交易历史明细真的渲染出来，看套装标签的字、位置和行高。</summary>
[Collection(WpfViewLifecycleTestCollection.Name)]
public sealed class SetSaleTagRuntimeTests(PaymentViewRuntimeStaTestHost host)
{
    private const string Store = "1042";

    [Theory]
    [InlineData(1080, 720, PosColorTheme.Blue, "en-US", "Set item", "Whole set", "1 each of 3 items")]
    [InlineData(1366, 768, PosColorTheme.Blue, "zh-CN", "子项", "整套", "3 个子项各 1 件")]
    // 长者主题字大，标签那一行放不进最小行高，行必须跟着变高。
    [InlineData(1080, 720, PosColorTheme.Elder, "en-US", "Set item", "Whole set", "1 each of 3 items")]
    [InlineData(1366, 768, PosColorTheme.Elder, "zh-CN", "子项", "整套", "3 个子项各 1 件")]
    public Task Cart_line_says_which_set_item_or_whole_set_is_being_sold(
        int width,
        int windowHeight,
        PosColorTheme theme,
        string culture,
        string childTag,
        string wholeSetTag,
        string wholeSetDetail) =>
        host.RunAsync(_ =>
        {
            UseCulture(culture);
            ShowSetCodes("v1", "S-RED-01");
            var themeApplier = new WpfColorThemeApplier();
            try
            {
                themeApplier.Apply(theme);
                var view = new PosTerminalView();
                Layout(view, width, windowHeight - 54 - 42);
                var grid = Assert.Single(Descendants<DataGrid>(view), element =>
                    AutomationProperties.GetAutomationId(element) == "CartItemsGrid");
                // 依次是：子项、整套、清单里分不出子项的码、普通商品。
                var lines = new[] { "690001", "690002", "690003", "690004" }
                    .Select(code => new PosCartService().AddItem(Item(code)))
                    .ToArray();
                grid.ItemsSource = lines;
                Layout(view, width, windowHeight - 54 - 42);

                AssertTag(Row(grid, lines[0]), "CartItemSetSale", childTag, "S-RED-01");
                AssertTag(Row(grid, lines[1]), "CartItemSetSale", wholeSetTag, wholeSetDetail);
                AssertNoTag(Row(grid, lines[2]), "CartItemSetSale");
                var ordinaryRow = Row(grid, lines[3]);
                AssertNoTag(ordinaryRow, "CartItemSetSale");
                // 普通行和以前一样高：最小行高加底部 1 像素分隔线。
                var minRowHeight = (double)view.FindResource("PosHomeCartMinRowHeight");
                Assert.InRange(ordinaryRow.ActualHeight, minRowHeight - 0.5, minRowHeight + 1.5);

                // 收银员改了价，就说不准还是不是卖整套了：标签当场收起。
                lines[1].SetManualPrice(true);
                PaymentViewRuntimeStaTestHost.PumpDispatcher();
                AssertNoTag(Row(grid, lines[1]), "CartItemSetSale");

                // 清单换新、切换语言：已经在购物车里的行当场跟着变。
                ShowSetCodes("v2", "S-RED-02");
                PaymentViewRuntimeStaTestHost.PumpDispatcher();
                AssertTag(Row(grid, lines[0]), "CartItemSetSale", childTag, "S-RED-02");
                UseCulture(culture == "en-US" ? "zh-CN" : "en-US");
                PaymentViewRuntimeStaTestHost.PumpDispatcher();
                AssertTag(Row(grid, lines[0]), "CartItemSetSale", culture == "en-US" ? "子项" : "Set item", "S-RED-02");
            }
            finally
            {
                ProductSetCodeDirectory.Shared.Replace(null);
                themeApplier.Apply(PosColorTheme.Blue);
            }

            return Task.CompletedTask;
        });

    [Theory]
    [InlineData(1080, 720, "en-US", "Set item", "Whole set", "1 each of 3 items", "Item unknown", "Items share a barcode or a price")]
    [InlineData(1366, 768, "zh-CN", "子项", "整套", "3 个子项各 1 件", "没分出子项", "几个子项的码或价格一样")]
    public Task Order_details_grow_only_the_set_lines_and_show_the_whole_tag(
        int width,
        int height,
        string culture,
        string childTag,
        string wholeSetTag,
        string wholeSetDetail,
        string unresolvedTag,
        string unresolvedDetail) =>
        host.RunAsync(_ =>
        {
            UseCulture(culture);
            using var viewModel = OrderDetailsWith(
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "S-RED-01"),
                new SetSaleMark(SetSaleKind.WholeSet, ChildCount: 3),
                new SetSaleMark(SetSaleKind.Unresolved),
                null);
            var view = new TransactionHistoryView { DataContext = viewModel };
            viewModel.OpenOrderDetailsCommand.Execute(viewModel.SelectedOrder);
            Layout(view, width, height);
            var grid = Assert.IsType<DataGrid>(view.FindName("OrderDetailsItemsGrid"));
            var lines = viewModel.OrderDetailLinesForTests;

            AssertTag(Row(grid, lines[0]), "OrderDetailItemSetSale", childTag, "S-RED-01");
            AssertTag(Row(grid, lines[1]), "OrderDetailItemSetSale", wholeSetTag, wholeSetDetail);
            AssertTag(Row(grid, lines[2]), "OrderDetailItemSetSale", unresolvedTag, unresolvedDetail);
            Assert.True(Row(grid, lines[0]).ActualHeight > 48.5, "套装行多一行标签，行高应该跟着变高。");
            var ordinaryRow = Row(grid, lines[3]);
            AssertNoTag(ordinaryRow, "OrderDetailItemSetSale");
            Assert.InRange(ordinaryRow.ActualHeight, 47.5, 48.5);

            view.DataContext = null;
            return Task.CompletedTask;
        });

    [Fact]
    public Task Tag_without_an_item_number_or_count_still_shows_what_was_sold() =>
        host.RunAsync(_ =>
        {
            UseCulture("en-US");

            Assert.Null(SetSaleLabel.Create(null));
            Assert.Equal(
                new SetSaleLabel(SetSaleKind.Child, "Set item", null),
                SetSaleLabel.Create(new SetSaleMark(SetSaleKind.Child)));
            Assert.Equal(
                new SetSaleLabel(SetSaleKind.WholeSet, "Whole set", null),
                SetSaleLabel.Create(new SetSaleMark(SetSaleKind.WholeSet)));
            return Task.CompletedTask;
        });

    [Fact]
    public void Services_and_the_cart_tag_share_one_set_code_list()
    {
        // 购物车标签由界面绑定直接查静态那一份；服务更新的要是另一份，标签就永远不显示。
        var services = new ServiceCollection();
        services.AddHbposClientServices(new AppStartupOptions([], PreviewMode: true, InitialScreen: null, InitialCulture: null));
        using var provider = services.BuildServiceProvider();
        var directory = provider.GetRequiredService<ProductSetCodeDirectory>();
        var updater = provider.GetRequiredService<IProductSetCodeService>();

        Assert.Same(ProductSetCodeDirectory.Shared, directory);
        Assert.IsType<ProductSetCodeService>(updater);
        // 这些都是可选参数：以后改成工厂注册时漏传，照样编译得过，标签和上传的子项编号就悄悄没了。
        AssertUses(provider.GetRequiredService<IOrderUploadService>(), directory);
        AssertUses(provider.GetRequiredService<IReceiptQueryService>(), directory);
        AssertUses(provider.GetRequiredService<IReceiptQueryService>(), provider.GetRequiredService<LocalSellableItemIndex>());
        AssertUses(provider.GetRequiredService<ILocalCatalogSyncService>(), updater);
        AssertUses(provider.GetRequiredService<IShellCatalogService>(), updater);
    }

    private static void AssertUses(object service, object dependency) =>
        Assert.Contains(
            service.GetType().GetFields(BindingFlags.Instance | BindingFlags.NonPublic),
            field => ReferenceEquals(field.GetValue(service), dependency));

    private static void UseCulture(string culture)
    {
        var localization = new LocalizationService();
        localization.SetCulture(culture);
        LocalizationResourceProvider.Instance.Configure(localization);
    }

    private static void ShowSetCodes(string version, string childItemNumber) =>
        ProductSetCodeDirectory.Shared.Replace(new CatalogSetCodesResponse(Store, version, Changed: true,
        [
            new CatalogSetCodeDto("690001", "P-SET", SetCodeId: "set-1", SetItemNumber: childItemNumber),
            new CatalogSetCodeDto("690002", "P-SET", SetChildCount: 3),
            new CatalogSetCodeDto("690003", "P-SET")
        ]));

    private static SellableItemDto Item(string lookupCode) =>
        new(
            StoreCode: Store,
            ProductCode: "P-SET",
            ReferenceCode: null,
            DisplayName: "Christmas ornament set",
            LookupCode: lookupCode,
            ItemNumber: "SET-500",
            Barcode: lookupCode,
            RetailPrice: 4.99m,
            PriceSource: PriceSourceKind.StoreRetailPrice,
            PriceSourceLabel: PriceSourceKind.StoreRetailPrice.ToString(),
            QuantityFactor: 1m,
            UpdatedAt: DateTimeOffset.UnixEpoch,
            ProductImage: null,
            DiscountRate: null);

    private static TransactionHistoryViewModel OrderDetailsWith(params SetSaleMark?[] marks)
    {
        var orderGuid = Guid.NewGuid();
        var soldAt = new DateTimeOffset(2027, 1, 1, 9, 30, 0, TimeSpan.Zero);
        var total = marks.Length * 4.99m;
        var order = new HistoryOrderListItem(
            orderGuid,
            TransactionHistorySource.LocalOrders,
            Store,
            "POS-01",
            "Alice",
            soldAt,
            total,
            0m,
            total,
            marks.Length,
            "Cash",
            "Synced",
            CanRecall: true,
            CanShare: true);
        var viewModel = new TransactionHistoryViewModel();
        viewModel.Orders.Add(order);
        viewModel.SelectedOrder = order;
        viewModel.SelectedReceipt = new ReceiptDetails(
            orderGuid,
            Store,
            "POS-01",
            "Alice",
            soldAt,
            total,
            0m,
            total,
            marks
                .Select((mark, index) => new ReceiptPreviewLine($"Christmas ornament set {index}", $"69000{index}", 1m, 4.99m, 0m, 4.99m)
                {
                    ProductCode = "P-SET",
                    ItemNumber = "SET-500",
                    SetSale = mark
                })
                .ToArray(),
            [new ReceiptPaymentLine(PaymentMethodKind.Cash, total, null)]);
        return viewModel;
    }

    private static void Layout(FrameworkElement view, double width, double height)
    {
        // 模板和行容器生成后再布局一次，断言才读得到最终尺寸。
        PaymentViewRuntimeStaTestHost.Realize(view, width, height);
        PaymentViewRuntimeStaTestHost.Realize(view, width, height);
    }

    private static DataGridRow Row(DataGrid grid, object item)
    {
        grid.ScrollIntoView(item);
        PaymentViewRuntimeStaTestHost.PumpDispatcher();
        grid.UpdateLayout();
        return Assert.IsType<DataGridRow>(grid.ItemContainerGenerator.ContainerFromItem(item));
    }

    private static void AssertTag(DataGridRow row, string elementName, string tag, string detail)
    {
        var element = TagElement(row, elementName);
        Assert.Equal(Visibility.Visible, element.Visibility);
        var texts = Descendants<TextBlock>(element).ToArray();
        Assert.Equal([tag, detail], texts.Select(text => text.Text));
        Assert.All(texts, text => Assert.True(
            text.ActualWidth >= NaturalWidth(text) - 0.5,
            $"「{text.Text}」被截断：{text.ActualWidth:0.##} < {NaturalWidth(text):0.##}。"));

        // 商品名、标签、货号三行都完整落在这一行里，没有被行高裁掉。
        foreach (var child in Assert.IsType<StackPanel>(element.Parent).Children.OfType<FrameworkElement>())
        {
            var bounds = child.TransformToAncestor(row).TransformBounds(new Rect(child.RenderSize));
            Assert.True(
                bounds.Top >= -0.5 && bounds.Bottom <= row.ActualHeight + 0.5,
                $"{child.Name} {bounds.Top:0.##}–{bounds.Bottom:0.##} 超出行高 {row.ActualHeight:0.##}。");
        }
    }

    private static void AssertNoTag(DataGridRow row, string elementName) =>
        Assert.Equal(Visibility.Collapsed, TagElement(row, elementName).Visibility);

    private static ContentControl TagElement(DataGridRow row, string elementName) =>
        Assert.Single(Descendants<ContentControl>(row), element => element.Name == elementName);

    private static double NaturalWidth(TextBlock text)
    {
        var probe = new TextBlock
        {
            Text = text.Text,
            FontFamily = text.FontFamily,
            FontSize = text.FontSize,
            FontWeight = text.FontWeight
        };
        probe.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        return probe.DesiredSize.Width;
    }

    private static IEnumerable<T> Descendants<T>(DependencyObject root)
        where T : DependencyObject => PaymentViewRuntimeStaTestHost.FindVisualDescendants<T>(root);
}
