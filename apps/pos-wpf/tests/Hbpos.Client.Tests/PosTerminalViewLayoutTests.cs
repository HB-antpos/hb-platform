using System.Globalization;
using System.Runtime.CompilerServices;
using System.Xml.Linq;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Tests;

public sealed class PosTerminalViewLayoutTests
{
    [Fact]
    public void Pos_terminal_middle_controls_use_consistent_touch_and_brand_styles()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        // 钱箱弹窗（DataContext = CashMovement）自带一个数字键盘，同样绑定 KeypadInputCommand 且有退格键；
        // 这里只检查主收银区的退格键，所以排除弹窗里的按钮。
        var backspaceButton = Assert.Single(view.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute("CommandParameter") == "Back" &&
            ((string?)button.Attribute("Command"))?.Contains("KeypadInputCommand", StringComparison.Ordinal) == true &&
            !button.Ancestors().Any(ancestor => (string?)ancestor.Attribute("DataContext") == "{Binding CashMovement}")));
        Assert.Equal("44", Metric((string?)backspaceButton.Attribute("Height")));

        var inputBorder = Assert.Single(view.Descendants(presentation + "Border").Where(border =>
            border.Descendants(presentation + "TextBlock").Any(text =>
                ((string?)text.Attribute("Text"))?.Contains("pos.terminal.inputBuffer", StringComparison.Ordinal) == true)));
        Assert.Equal("78", Metric((string?)inputBorder.Attribute("Height")));
        Assert.Equal("12,6", (string?)inputBorder.Attribute("Padding"));
        Assert.Equal("13,10,13,8", (string?)inputBorder.Attribute("Margin"));
        Assert.Equal("6", (string?)inputBorder.Attribute("CornerRadius"));
        var inputLabel = Assert.Single(inputBorder.Descendants(presentation + "TextBlock").Where(text =>
            ((string?)text.Attribute("Text"))?.Contains("pos.terminal.inputBuffer", StringComparison.Ordinal) == true));
        Assert.Equal("11", Metric((string?)inputLabel.Attribute("FontSize")));
        var inputValue = Assert.Single(inputBorder.Descendants(presentation + "TextBlock").Where(text =>
            ((string?)text.Attribute("Text"))?.Contains("{Binding KeypadBuffer", StringComparison.Ordinal) == true));
        Assert.Equal("34", Metric((string?)inputValue.Attribute("FontSize")));
        Assert.Equal("Black", (string?)inputValue.Attribute("FontWeight"));

        // 键盘区 = 外层 5 等分行的 Grid：数字键 UniformGrid（3×4，跨 4 行）+ 底部 $0.50 / $0.99 各占半行（第 5 行）。
        // 整单开关已搬到下方操作区，键盘里不再有 ToggleButton；外层 Margin 与原来的 3×5 键盘一致，每键高度不变。
        var keypad = Assert.Single(view.Descendants(presentation + "UniformGrid").Where(grid =>
            (string?)grid.Attribute(x + "Name") == "CashierKeypad"));
        var keypadHost = Assert.IsType<XElement>(keypad.Parent);
        Assert.Equal(presentation + "Grid", keypadHost.Name);
        Assert.Equal("11,0,11,6", (string?)keypadHost.Attribute("Margin"));
        Assert.Equal(5, keypadHost.Element(presentation + "Grid.RowDefinitions")!.Elements().Count());
        Assert.Equal("0", (string?)keypad.Attribute("Grid.Row"));
        Assert.Equal("4", (string?)keypad.Attribute("Grid.RowSpan"));
        Assert.Equal(12, keypad.Elements(presentation + "Button").Count());
        Assert.Contains(keypad.Elements(presentation + "Button"), button =>
            (string?)button.Attribute("Style") == "{StaticResource CashierNumberKeyStyle}");
        Assert.Empty(keypad.Descendants(presentation + "ToggleButton"));

        var quickAmountKeys = Assert.Single(view.Descendants(presentation + "UniformGrid").Where(grid =>
            (string?)grid.Attribute(x + "Name") == "CashierQuickAmountKeys"));
        Assert.Same(keypadHost, quickAmountKeys.Parent);
        Assert.Equal("4", (string?)quickAmountKeys.Attribute("Grid.Row"));
        Assert.Equal("2", (string?)quickAmountKeys.Attribute("Columns"));
        Assert.Equal(
            ["QuickHalf", "QuickNinetyNine"],
            quickAmountKeys.Elements(presentation + "Button").Select(button => (string?)button.Attribute("CommandParameter")));
        Assert.All(quickAmountKeys.Elements(presentation + "Button"), button =>
            Assert.Equal("{StaticResource CashierQuickKeyStyle}", (string?)button.Attribute("Style")));

        var flatButtonBase = FindStyle(view, x, "CashierFlatButtonBaseStyle");
        // 键面 Root 之下多了一层「键帽厚度」KeyShadow（旧主题透明、PosHomeKeyDepth 为 0，视觉不变）。
        var flatButtonBorder = Assert.Single(flatButtonBase.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "Root"));
        Assert.Equal("5", (string?)flatButtonBorder.Attribute("CornerRadius"));
        Assert.Equal("0", Metric((string?)flatButtonBorder.Attribute("Margin")));
        var keyShadow = Assert.Single(flatButtonBase.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "KeyShadow"));
        Assert.Equal("{DynamicResource PosKeyShadowBrush}", (string?)keyShadow.Attribute("Background"));
        Assert.Empty(flatButtonBase.Descendants(presentation + "DropShadowEffect"));
        var numberStyle = FindStyle(view, x, "CashierNumberKeyStyle");
        AssertSetter(numberStyle, "MinHeight", "44");
        AssertSetter(numberStyle, "Margin", "2");
        AssertMetricSetter(numberStyle, "FontSize", "28");
        AssertSetter(numberStyle, "FontWeight", "Black");
        var clearStyle = FindStyle(view, x, "CashierClearKeyStyle");
        AssertMetricSetter(clearStyle, "FontSize", "18");
        AssertSetter(clearStyle, "FontWeight", "Medium");
        var quickStyle = FindStyle(view, x, "CashierQuickKeyStyle");
        AssertMetricSetter(quickStyle, "FontSize", "18");
        AssertSetter(quickStyle, "FontWeight", "SemiBold");

        var middleActionGrid = Assert.Single(view.Descendants(presentation + "Grid").Where(
            element => (string?)element.Attribute("Grid.Row") == "3" &&
                           element.Descendants(presentation + "Button").Any(button =>
                               ((string?)button.Attribute("Command"))?.Contains("ModifySelectedLineQuantityCommand", StringComparison.Ordinal) == true)));
        // 操作区外边距 12 = 原来 Grid 外边距 9 + 按钮外边距 3；底部 8 与改版前的功能区总占高（190）持平。
        Assert.Equal("12,0,12,8", (string?)middleActionGrid.Attribute("Margin"));
        Assert.Equal(
            ["52", "6", "52", "6", "Auto"],
            middleActionGrid.Element(presentation + "Grid.RowDefinitions")!.Elements().Select(row => Metric((string?)row.Attribute("Height"))));
        Assert.Equal(
            ["76", "6", "*", "6", "*"],
            middleActionGrid.Element(presentation + "Grid.ColumnDefinitions")!.Elements().Select(column => (string?)column.Attribute("Width")));

        // 整单开关是一次性的「就绪」开关：与折扣金额 / 折扣% 同在中行，开关在最左，直接绑定视图模型的 IsWholeOrderOperation。
        var wholeOrderToggle = Assert.Single(middleActionGrid.Elements(presentation + "ToggleButton"));
        Assert.Equal("2", (string?)wholeOrderToggle.Attribute("Grid.Row"));
        Assert.Equal("0", (string?)wholeOrderToggle.Attribute("Grid.Column"));
        Assert.Equal("{Binding IsWholeOrderOperation, Mode=TwoWay}", (string?)wholeOrderToggle.Attribute("IsChecked"));
        Assert.Equal("{StaticResource CashierWholeOrderToggleStyle}", (string?)wholeOrderToggle.Attribute("Style"));

        var wholeOrderStyle = FindStyle(view, x, "CashierWholeOrderToggleStyle");
        var checkedTrigger = Assert.Single(wholeOrderStyle.Descendants(presentation + "Trigger").Where(trigger =>
            (string?)trigger.Attribute("Property") == "IsChecked" && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(checkedTrigger, "Background", "{DynamicResource PosPrimarySoftBrush}");
        AssertTriggerSetter(checkedTrigger, "Foreground", "{DynamicResource PosPrimaryTextBrush}");
        // 就绪态用虚线框 + 箭头表示（不只靠颜色）：实线边框让位，虚线框和箭头显示，且都取主题主色。
        AssertTriggerSetter(checkedTrigger, "BorderThickness", "0");
        Assert.Contains(checkedTrigger.Elements(presentation + "Setter"), setter =>
            (string?)setter.Attribute("TargetName") == "ArmedFrame" &&
            (string?)setter.Attribute("Property") == "Visibility" &&
            (string?)setter.Attribute("Value") == "Visible");
        Assert.Contains(checkedTrigger.Elements(presentation + "Setter"), setter =>
            (string?)setter.Attribute("TargetName") == "ArmedArrow" &&
            (string?)setter.Attribute("Property") == "Visibility" &&
            (string?)setter.Attribute("Value") == "Visible");
        var armedFrame = Assert.Single(wholeOrderStyle.Descendants(presentation + "Rectangle"));
        Assert.Equal("ArmedFrame", (string?)armedFrame.Attribute(x + "Name"));
        Assert.Equal("{DynamicResource PosPrimaryBrush}", (string?)armedFrame.Attribute("Stroke"));
        Assert.Equal("Collapsed", (string?)armedFrame.Attribute("Visibility"));
        var armedArrow = Assert.Single(wholeOrderStyle.Descendants(presentation + "Polygon"));
        Assert.Equal("ArmedArrow", (string?)armedArrow.Attribute(x + "Name"));
        Assert.Equal("{DynamicResource PosPrimaryBrush}", (string?)armedArrow.Attribute("Fill"));
        Assert.Equal("Collapsed", (string?)armedArrow.Attribute("Visibility"));

        // 折扣两键与快速折扣条随开关描蓝：DataTrigger 绑 IsWholeOrderOperation，颜色取主题画刷。
        var scopedStyle = FindStyle(view, x, "CashierScopedFunctionButtonStyle");
        Assert.Equal("{StaticResource CashierFunctionButtonStyle}", (string?)scopedStyle.Attribute("BasedOn"));
        var scopedTrigger = Assert.Single(scopedStyle.Descendants(presentation + "DataTrigger"));
        Assert.Equal("{Binding IsWholeOrderOperation}", (string?)scopedTrigger.Attribute("Binding"));
        Assert.Equal("True", (string?)scopedTrigger.Attribute("Value"));
        AssertTriggerSetter(scopedTrigger, "BorderBrush", "{DynamicResource PosPrimaryBrush}");
        AssertTriggerSetter(scopedTrigger, "Background", "{DynamicResource PosPrimarySoftBrush}");

        var segmentStyle = FindStyle(view, x, "CashierQuickDiscountSegmentStyle");
        AssertSetter(segmentStyle, "Background", "{DynamicResource PosSurfaceBrush}");
        AssertSetter(segmentStyle, "BorderBrush", "{DynamicResource PosKeyBorderBrush}");
        var segmentTrigger = Assert.Single(segmentStyle.Descendants(presentation + "DataTrigger"));
        Assert.Equal("{Binding IsWholeOrderOperation}", (string?)segmentTrigger.Attribute("Binding"));
        AssertTriggerSetter(segmentTrigger, "BorderBrush", "{DynamicResource PosPrimaryBrush}");
        AssertTriggerSetter(segmentTrigger, "Background", "{DynamicResource PosPrimarySoftBrush}");

        var functionStyle = FindStyle(view, x, "CashierFunctionButtonStyle");
        AssertMetricSetter(functionStyle, "Height", "52");
        AssertSetter(functionStyle, "Margin", "0");

        var discountStyle = FindStyle(view, x, "CashierDiscountButtonStyle");
        AssertMetricSetter(discountStyle, "Height", "64");
        AssertSetter(discountStyle, "Margin", "0");
        AssertSetter(discountStyle, "Background", "Transparent");
        AssertSetter(discountStyle, "BorderThickness", "0,0,1,0");

        var quickDiscountButtons = view.Descendants(presentation + "Button").Where(button =>
            ((string?)button.Attribute("Command"))?.Contains("ApplyQuickDiscountPercentCommand", StringComparison.Ordinal) == true).ToArray();
        Assert.Equal(5, quickDiscountButtons.Length);
        Assert.Equal(["10", "20", "30", "40", "50"],
            quickDiscountButtons.Select(button => (string?)button.Attribute("CommandParameter")));
        Assert.All(quickDiscountButtons, button =>
        {
            Assert.Null(button.Attribute("Background"));
            Assert.Null(button.Attribute("Foreground"));
            Assert.Null(button.Attribute("IsChecked"));
        });
        Assert.Equal("0", (string?)quickDiscountButtons[^1].Attribute("BorderThickness"));

        var discountSegment = Assert.Single(view.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "QuickDiscountSegment"));
        // 快速折扣条占操作区最下一行、横跨五列；底色 / 边框写在样式里（本地值会盖住 DataTrigger），所以元素上不再有 Background / BorderBrush。
        Assert.Equal("4", (string?)discountSegment.Attribute("Grid.Row"));
        Assert.Equal("5", (string?)discountSegment.Attribute("Grid.ColumnSpan"));
        Assert.Null(discountSegment.Attribute("Margin"));
        Assert.Equal("{StaticResource CashierQuickDiscountSegmentStyle}", (string?)discountSegment.Attribute("Style"));
        Assert.Null(discountSegment.Attribute("Background"));
        Assert.Null(discountSegment.Attribute("BorderBrush"));
        Assert.Equal("5", (string?)discountSegment.Attribute("CornerRadius"));
        Assert.Null(discountSegment.Attribute("ClipToBounds"));
        Assert.Equal("1", (string?)discountSegment.Attribute("BorderThickness"));
        var opacityMask = Assert.Single(discountSegment.Elements(presentation + "Border.OpacityMask"));
        var visualBrush = Assert.Single(opacityMask.Elements(presentation + "VisualBrush"));
        var maskVisual = Assert.Single(visualBrush.Elements(presentation + "VisualBrush.Visual"));
        var maskBorder = Assert.Single(maskVisual.Elements(presentation + "Border"));
        Assert.Equal("5", (string?)maskBorder.Attribute("CornerRadius"));
        Assert.Equal("Black", (string?)maskBorder.Attribute("Background"));

        var noBarcodeButton = Assert.Single(view.Descendants(presentation + "Button").Where(button =>
            ((string?)button.Attribute("Command"))?.Contains("AddOpenItemCommand", StringComparison.Ordinal) == true));
        Assert.Equal("13,0,13,8", (string?)noBarcodeButton.Attribute("Margin"));
        const string ancestorForeground = "{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}";
        Assert.Empty(noBarcodeButton.Descendants().Where(element => element.Name.LocalName == "PackIcon"));
        Assert.Equal(ancestorForeground, (string?)Assert.Single(noBarcodeButton.Descendants(presentation + "TextBlock")).Attribute("Foreground"));
        Assert.Equal("{StaticResource CashierNoBarcodeButtonStyle}", (string?)noBarcodeButton.Attribute("Style"));
        var noBarcodeStyle = FindStyle(view, x, "CashierNoBarcodeButtonStyle");
        // 配色全部走 PosNoBarcode* 键：可用＝主色（长者深蓝）实心 + 白字；禁用＝灰块 + 灰字。
        AssertSetter(noBarcodeStyle, "Background", "{DynamicResource PosNoBarcodeBrush}");
        AssertSetter(noBarcodeStyle, "BorderBrush", "{DynamicResource PosNoBarcodeBrush}");
        AssertSetter(noBarcodeStyle, "Foreground", "{DynamicResource PosNoBarcodeForegroundBrush}");

        // 修改数量 / 价格只管选中行，用普通功能键样式；折扣金额 / 折扣% 受整单开关管辖，用会随开关描蓝的样式。
        var functionCommands = new[]
        {
            ("ModifySelectedLineQuantityCommand", "{StaticResource CashierFunctionButtonStyle}"),
            ("ModifySelectedLinePriceCommand", "{StaticResource CashierFunctionButtonStyle}"),
            ("ApplySelectedLineDiscountAmountCommand", "{StaticResource CashierScopedFunctionButtonStyle}"),
            ("ApplySelectedLineDiscountPercentCommand", "{StaticResource CashierScopedFunctionButtonStyle}")
        };
        Assert.All(functionCommands, expected =>
        {
            var button = Assert.Single(view.Descendants(presentation + "Button").Where(element =>
                ((string?)element.Attribute("Command"))?.Contains(expected.Item1, StringComparison.Ordinal) == true));
            Assert.Equal(expected.Item2, (string?)button.Attribute("Style"));
            Assert.Empty(button.Descendants().Where(element => element.Name.LocalName == "PackIcon"));
        });
    }

    [Fact]
    public void Discount_controls_never_take_keyboard_focus()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        // 回归：WPF 按钮持有键盘焦点时 Enter 等于点击。扫码枪条码被界面卡顿截断时，主窗口不会吞掉结尾的 Enter，
        // 焦点若停在折扣区按键上就会静默打折（或切换整单开关）。折扣区按键因此一律不可获得焦点、不进 Tab 序列。
        foreach (var styleKey in new[]
                 {
                     "CashierDiscountButtonStyle",
                     "CashierScopedFunctionButtonStyle",
                     "CashierWholeOrderToggleStyle"
                 })
        {
            var style = FindStyle(view, x, styleKey);
            AssertSetter(style, "Focusable", "False");
            AssertSetter(style, "IsTabStop", "False");
        }

        // 元素上的本地值会盖过样式，折扣区按键都不许在元素上重新打开焦点。
        var discountControls = view.Descendants()
            .Where(element => element.Name == presentation + "Button" || element.Name == presentation + "ToggleButton")
            .Where(element =>
            {
                var style = (string?)element.Attribute("Style");
                return style is "{StaticResource CashierDiscountButtonStyle}"
                    or "{StaticResource CashierScopedFunctionButtonStyle}"
                    or "{StaticResource CashierWholeOrderToggleStyle}";
            })
            .ToArray();
        // 5 个快速折扣键 + 折扣金额 / 折扣% + 整单开关。
        Assert.Equal(8, discountControls.Length);
        Assert.All(discountControls, element =>
        {
            Assert.Null(element.Attribute("Focusable"));
            Assert.Null(element.Attribute("IsTabStop"));
        });
    }

    [Fact]
    public void Cart_scrollbar_reserves_width_without_showing_inactive_chrome()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        var cartGrid = Assert.Single(view.Descendants(presentation + "DataGrid").Where(element =>
            (string?)element.Attribute("AutomationProperties.AutomationId") == "CartItemsGrid"));
        Assert.Equal("Visible", (string?)cartGrid.Attribute("ScrollViewer.VerticalScrollBarVisibility"));

        var scrollBarStyle = FindStyle(view, x, "CartTouchScrollBarStyle");
        AssertSetter(scrollBarStyle, "Width", "22");
        AssertSetter(scrollBarStyle, "MinWidth", "22");
        var inactiveTrigger = Assert.Single(scrollBarStyle.Descendants(presentation + "Trigger").Where(trigger =>
            (string?)trigger.Attribute("Property") == "Maximum" && (string?)trigger.Attribute("Value") == "0"));
        AssertTriggerSetter(inactiveTrigger, "Opacity", "0");
    }

    [Fact]
    public void Scan_match_candidate_cards_show_thumbnail_and_item_number()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        // 候选卡片模板抽成共享资源：手工搜索下拉（MatchesPopup）与「待选条」都引用同一份，卡片外观不会两边各改各的。
        var cardTemplate = Assert.Single(view.Descendants(presentation + "DataTemplate").Where(template =>
            (string?)template.Attribute(x + "Key") == "MatchCandidateCardTemplate"));
        var matchesPopup = Assert.Single(view.Descendants(presentation + "Popup").Where(popup =>
            (string?)popup.Attribute(x + "Name") == "MatchesPopup"));
        var popupItems = Assert.Single(matchesPopup.Descendants(presentation + "ItemsControl"));
        Assert.Equal("{StaticResource MatchCandidateCardTemplate}", (string?)popupItems.Attribute("ItemTemplate"));
        var pendingPanel = Assert.Single(view.Descendants(presentation + "StackPanel").Where(panel =>
            (string?)panel.Attribute("AutomationProperties.AutomationId") == "PendingScanChoicePanel"));
        var pendingCandidates = Assert.Single(pendingPanel.Descendants(presentation + "ItemsControl").Where(items =>
            (string?)items.Attribute("AutomationProperties.AutomationId") == "PendingChoiceCandidates"));
        Assert.Equal("{Binding CurrentCandidates}", (string?)pendingCandidates.Attribute("ItemsSource"));
        Assert.Equal("{StaticResource MatchCandidateCardTemplate}", (string?)pendingCandidates.Attribute("ItemTemplate"));
        var card = Assert.Single(cardTemplate.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute(x + "Name") == "MatchCandidateCard"));
        // 两处 ItemsControl 的 DataContext 各自提供同名命令（PosTerminalViewModel / PendingScanChoicePanelViewModel）。
        Assert.Contains("SelectMatchCommand", (string?)card.Attribute("Command"));

        // 码冲突时各候选的码相同，必须靠商品图与货号区分；图片走异步缩略图路径，不能同步加载阻塞扫码。
        var thumbnail = Assert.Single(card.Descendants(presentation + "ImageBrush"));
        Assert.Contains(thumbnail.Attributes(), attribute =>
            attribute.Name.LocalName.EndsWith(".AsyncSourceText", StringComparison.Ordinal) &&
            attribute.Value == "{Binding ProductImage}");
        Assert.Null(thumbnail.Attribute("ImageSource"));
        Assert.Contains(card.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{loc:Loc ItemNumber}");
        var itemNumberValue = Assert.Single(card.Descendants(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute("Text") == "{Binding ItemNumber}"));
        Assert.Equal(
            "{Binding ItemNumber, Converter={StaticResource StringHasValueToVis}}",
            (string?)itemNumberValue.Attribute("Visibility"));
        Assert.Contains(card.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "-" &&
            (string?)text.Attribute("Visibility") == "{Binding ItemNumber, Converter={StaticResource StringIsEmptyToVis}}");
        Assert.Contains(card.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{Binding LookupCode}");
        Assert.Contains(card.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{Binding RetailPrice, StringFormat={}{0:C2}}");
    }

    [Fact]
    public void Pending_scan_choice_strip_sits_in_the_layout_not_in_a_popup_and_has_a_blocking_prompt()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        // 待选条在搜索框所在的行里（占布局位置、不遮挡购物车），不是 Popup：Popup 点别处会关、还会浮在授权弹窗之上。
        var searchHost = Assert.Single(view.Descendants(presentation + "Border").Where(element =>
            (string?)element.Attribute(x + "Name") == "SearchBoxHost"));
        var pendingPanel = Assert.Single(view.Descendants(presentation + "StackPanel").Where(panel =>
            (string?)panel.Attribute("AutomationProperties.AutomationId") == "PendingScanChoicePanel"));
        Assert.Equal("{Binding PendingChoices}", (string?)pendingPanel.Attribute("DataContext"));
        Assert.Equal("{Binding HasPending, Converter={StaticResource BoolToVis}, FallbackValue=Collapsed}", (string?)pendingPanel.Attribute("Visibility"));
        Assert.Empty(pendingPanel.Ancestors(presentation + "Popup"));
        Assert.Same(
            searchHost.Ancestors(presentation + "Border").First(),
            pendingPanel.Ancestors(presentation + "Border").First());

        // 放弃按钮、收起按钮、条上的常驻状态徽章都有稳定的自动化标识，便于 UI 自动化与真机巡检。
        foreach (var id in new[]
                 {
                     "PendingChoiceCollapseButton",
                     "PendingChoiceAbandonButton",
                     "PendingChoiceAbandonAllButton",
                     "PendingChoiceCollapsedBar"
                 })
        {
            Assert.Contains(pendingPanel.Descendants(), element =>
                (string?)element.Attribute("AutomationProperties.AutomationId") == id);
        }

        Assert.Contains(view.Descendants(presentation + "Border"), border =>
            (string?)border.Attribute("AutomationProperties.AutomationId") == "PendingChoiceStatusBadge");

        // 付款 / 挂单 / 取单 / 退出被拦时的确认遮罩：盖住整个收银页，只有「放弃并继续」与「返回处理」两个出口。
        var prompt = Assert.Single(view.Descendants(presentation + "Grid").Where(grid =>
            (string?)grid.Attribute("AutomationProperties.AutomationId") == "PendingScanChoicePrompt"));
        Assert.Equal("3", (string?)prompt.Attribute("Grid.ColumnSpan"));
        Assert.Equal("{Binding IsPromptOpen, Converter={StaticResource BoolToVis}, FallbackValue=Collapsed}", (string?)prompt.Attribute("Visibility"));
        Assert.Equal(
            ["{Binding ConfirmPromptCommand}", "{Binding CancelPromptCommand}"],
            prompt.Descendants(presentation + "Button").Select(button => (string?)button.Attribute("Command")));
    }

    [Fact]
    public void Pos_terminal_prioritizes_cart_and_preserves_compact_sidebar_actions()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        var rootColumns = Assert.Single(view.Root!.Elements(presentation + "Grid"))
            .Element(presentation + "Grid.ColumnDefinitions")!
            .Elements(presentation + "ColumnDefinition")
            .ToArray();
        Assert.Equal(["58*", "26*", "16*"], rootColumns.Select(column => (string?)column.Attribute("Width")));
        Assert.Equal(["600", "280", "180"], rootColumns.Select(column => (string?)column.Attribute("MinWidth")));

        var searchHost = Assert.Single(view.Descendants(presentation + "Border").Where(element =>
            (string?)element.Attribute(x + "Name") == "SearchBoxHost"));
        Assert.Equal("{DynamicResource PosSurfaceBrush}", (string?)searchHost.Attribute("Background"));
        Assert.Equal("{DynamicResource PosKeyBorderBrush}", (string?)searchHost.Attribute("BorderBrush"));
        Assert.Equal("1", (string?)searchHost.Attribute("BorderThickness"));

        var itemColumn = Assert.Single(view.Descendants(presentation + "DataGridTemplateColumn").Where(column =>
            (string?)column.Attribute("Header") == "{loc:Loc Item}"));
        Assert.Equal("2.6*", (string?)itemColumn.Attribute("Width"));
        var itemImageBrush = Assert.Single(itemColumn.Descendants(presentation + "ImageBrush"));
        Assert.Contains(itemImageBrush.Attributes(), attribute =>
            attribute.Name.LocalName.EndsWith(".AsyncSourceText", StringComparison.Ordinal) &&
            attribute.Value == "{Binding ProductImage}");
        Assert.Contains(itemColumn.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{loc:Loc ItemNumber}");
        Assert.DoesNotContain(itemColumn.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{loc:Loc Barcode}");
        // 清仓标记：停靠在商品名左侧，名称占剩余宽度并负责省略，标记自身不省略；颜色走主题色名。
        var clearanceTag = Assert.Single(itemColumn.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "CartItemClearanceTag"));
        Assert.Equal("Left", (string?)clearanceTag.Attribute("DockPanel.Dock"));
        Assert.Equal(
            "{Binding IsClearanceLine, Converter={StaticResource BoolToVis}}",
            (string?)clearanceTag.Attribute("Visibility"));
        Assert.Equal("{DynamicResource PosWarningSoftBrush}", (string?)clearanceTag.Attribute("Background"));
        Assert.Equal("{DynamicResource PosWarningBorderBrush}", (string?)clearanceTag.Attribute("BorderBrush"));
        var clearanceTagText = Assert.Single(clearanceTag.Elements(presentation + "TextBlock"));
        Assert.Equal("{loc:Loc pos.terminal.cart.clearanceTag}", (string?)clearanceTagText.Attribute("Text"));
        Assert.Equal("{DynamicResource PosWarningTextBrush}", (string?)clearanceTagText.Attribute("Foreground"));
        Assert.Null(clearanceTagText.Attribute("TextTrimming"));
        var itemNameText = Assert.Single(clearanceTag.Parent!.Elements(presentation + "TextBlock"));
        Assert.Equal(presentation + "DockPanel", clearanceTag.Parent.Name);
        Assert.Equal("{Binding DisplayName}", (string?)itemNameText.Attribute("Text"));
        Assert.Equal("CharacterEllipsis", (string?)itemNameText.Attribute("TextTrimming"));
        // 两套字号里标记都比商品名小 2 号，不会撑高商品名那一行。
        Assert.Equal(2d, MetricDouble(itemNameText, "FontSize") - MetricDouble(clearanceTagText, "FontSize"));
        Assert.Equal(2d, ElderHomeMetric("PosHomeCartNameFontSize") - ElderHomeMetric("PosHomeCartTagFontSize"));
        var itemMetadataLine = Assert.Single(itemColumn.Descendants(presentation + "StackPanel").Where(panel =>
            (string?)panel.Attribute(x + "Name") == "CartItemMetadataLine"));
        Assert.Equal("Horizontal", (string?)itemMetadataLine.Attribute("Orientation"));
        // 套装标签：单独占商品名和货号之间的一行；不是套装的行内容为空，由共用样式收起。
        var setSaleTag = Assert.Single(itemColumn.Descendants(presentation + "ContentControl").Where(element =>
            (string?)element.Attribute(x + "Name") == "CartItemSetSale"));
        Assert.Equal("{StaticResource SetSaleTagStyle}", (string?)setSaleTag.Attribute("Style"));
        Assert.Equal("11", Metric((string?)setSaleTag.Attribute("FontSize")));
        Assert.Same(clearanceTag.Parent, setSaleTag.ElementsBeforeSelf().Last());
        Assert.Same(itemMetadataLine, setSaleTag.ElementsAfterSelf().First());
        // 转换器按位置取前五项，顺序不能变；后两项让清单换新、切换语言时重新算。
        Assert.Equal(
            ["StoreCode", "LookupCode", "ProductCode", "ReferenceCode", "IsManualPrice", "Revision", "CurrentCulture"],
            setSaleTag.Descendants(presentation + "Binding").Select(binding => (string?)binding.Attribute("Path")));
        var itemNumberValue = Assert.Single(itemColumn.Descendants(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute("Text") == "{Binding ItemNumber}" &&
            Metric((string?)text.Attribute("FontSize")) == "11"));
        Assert.Equal(
            "{Binding ItemNumber, Converter={StaticResource StringHasValueToVis}}",
            (string?)itemNumberValue.Attribute("Visibility"));
        Assert.Equal("NoWrap", (string?)itemNumberValue.Attribute("TextWrapping"));
        Assert.Null(itemNumberValue.Attribute("TextTrimming"));
        var barcodeValue = Assert.Single(itemColumn.Descendants(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute("Text") == "{Binding LookupCode}" &&
            Metric((string?)text.Attribute("FontSize")) == "11"));
        Assert.Equal(
            "{Binding LookupCode, Converter={StaticResource StringHasValueToVis}}",
            (string?)barcodeValue.Attribute("Visibility"));
        Assert.Equal("NoWrap", (string?)barcodeValue.Attribute("TextWrapping"));
        Assert.Null(barcodeValue.Attribute("TextTrimming"));
        Assert.Same(itemMetadataLine, itemNumberValue.Ancestors(presentation + "StackPanel").First(panel =>
            (string?)panel.Attribute(x + "Name") is not null));
        Assert.Same(itemMetadataLine, barcodeValue.Ancestors(presentation + "StackPanel").First(panel =>
            (string?)panel.Attribute(x + "Name") is not null));
        var missingMetadataValues = itemColumn.Descendants(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute("Text") == "-" &&
            Metric((string?)text.Attribute("FontSize")) == "11").ToArray();
        Assert.Equal(2, missingMetadataValues.Length);
        Assert.Contains(missingMetadataValues, text =>
            (string?)text.Attribute("Visibility") ==
            "{Binding ItemNumber, Converter={StaticResource StringIsEmptyToVis}}");
        Assert.Contains(missingMetadataValues, text =>
            (string?)text.Attribute("Visibility") ==
            "{Binding LookupCode, Converter={StaticResource StringIsEmptyToVis}}");
        var cartGrid = Assert.Single(view.Descendants(presentation + "DataGrid").Where(element =>
            (string?)element.Attribute("AutomationProperties.AutomationId") == "CartItemsGrid"));
        // 必须写 NaN（按内容）：不写的话用的是共用样式的 44，单元格停在最小行高，套装标签那一行会被裁掉。
        Assert.Equal("NaN", (string?)cartGrid.Attribute("RowHeight"));
        Assert.Equal("67", Metric((string?)cartGrid.Attribute("MinRowHeight")));
        Assert.Equal("36", Metric((string?)cartGrid.Attribute("ColumnHeaderHeight")));
        Assert.Equal("1000000", (string?)cartGrid.Attribute("AlternationCount"));
        var cartColumns = Assert.Single(cartGrid.Elements(presentation + "DataGrid.Columns"))
            .Elements()
            .ToArray();
        Assert.Equal(5, cartColumns.Length);
        var rowNumberColumn = cartColumns[0];
        Assert.Equal("#", (string?)rowNumberColumn.Attribute("Header"));
        Assert.Equal("44", (string?)rowNumberColumn.Attribute("Width"));
        Assert.Equal(
            "{StaticResource CartColumnHeaderCenterStyle}",
            (string?)rowNumberColumn.Attribute("HeaderStyle"));
        var rowNumberText = Assert.Single(rowNumberColumn.Descendants(presentation + "TextBlock"));
        Assert.Equal(
            "{Binding RelativeSource={RelativeSource AncestorType=DataGridRow}, Path=(ItemsControl.AlternationIndex), Converter={StaticResource RowNumberConverter}}",
            (string?)rowNumberText.Attribute("Text"));
        Assert.Equal("13", Metric((string?)rowNumberText.Attribute("FontSize")));
        Assert.Equal("SemiBold", (string?)rowNumberText.Attribute("FontWeight"));
        Assert.Equal("Center", (string?)rowNumberText.Attribute("TextAlignment"));
        Assert.Equal("Stretch", (string?)rowNumberText.Attribute("HorizontalAlignment"));
        Assert.Equal("Center", (string?)rowNumberText.Attribute("VerticalAlignment"));
        Assert.Equal("{loc:Loc Item}", (string?)cartColumns[1].Attribute("Header"));
        Assert.Equal("{loc:Loc Quantity}", (string?)cartColumns[3].Attribute("Header"));
        Assert.Equal("160", (string?)cartColumns[3].Attribute("MinWidth"));
        var finalAmount = Assert.Single(view.Descendants(presentation + "TextBlock").Where(text =>
            ((string?)text.Attribute("Text"))?.Contains("{Binding ActualAmount", StringComparison.Ordinal) == true &&
            Metric((string?)text.Attribute("FontSize")) == "24"));
        // 应付合计金额色改走 PosDueAmountBrush：旧主题取值＝PosAccentBrush，长者主题是近黑色。
        Assert.Equal("{DynamicResource PosDueAmountBrush}", (string?)finalAmount.Attribute("Foreground"));
        var summaryPanel = Assert.Single(view.Descendants(presentation + "Border").Where(element =>
            (string?)element.Attribute(x + "Name") == "CartSummaryPanel"));
        var summaryRows = Assert.Single(summaryPanel.Elements(presentation + "Grid"))
            .Element(presentation + "Grid.RowDefinitions")!
            .Elements(presentation + "RowDefinition")
            .ToArray();
        Assert.Equal(["34", "58"], summaryRows.Select(row => Metric((string?)row.Attribute("Height"))));
        var countSummaryRow = Assert.Single(view.Descendants(presentation + "Border").Where(element =>
            (string?)element.Attribute(x + "Name") == "CartCountSummaryRow"));
        Assert.Equal("0", (string?)countSummaryRow.Attribute("Grid.Row"));
        var countSummaryTexts = countSummaryRow.Descendants(presentation + "TextBlock").ToArray();
        Assert.Contains(countSummaryTexts, text =>
            (string?)text.Attribute("Text") == "{Binding CartItemQuantity, StringFormat={}{0:0.##}}");
        Assert.Contains(countSummaryTexts, text =>
            (string?)text.Attribute("Text") == "{Binding CartSkuCount}");
        var countSummaryGrid = Assert.Single(countSummaryRow.Elements(presentation + "Grid"));
        var countSummaryColumns = countSummaryGrid.Element(presentation + "Grid.ColumnDefinitions")!
            .Elements(presentation + "ColumnDefinition")
            .ToArray();
        Assert.Equal(["Auto", "Auto", "Auto", "Auto", "*"], countSummaryColumns.Select(column =>
            (string?)column.Attribute("Width")));
        var skuLabel = Assert.Single(countSummaryTexts.Where(text =>
            (string?)text.Attribute("Text") == "{loc:Loc pos.terminal.cart.skuCount}"));
        var skuValue = Assert.Single(countSummaryTexts.Where(text =>
            (string?)text.Attribute("Text") == "{Binding CartSkuCount}"));
        Assert.Equal("2", (string?)skuLabel.Attribute("Grid.Column"));
        Assert.Equal("3", (string?)skuValue.Attribute("Grid.Column"));
        var totalsSummaryRow = Assert.Single(view.Descendants(presentation + "Border").Where(element =>
            (string?)element.Attribute(x + "Name") == "CartTotalsSummaryRow"));
        Assert.Equal("1", (string?)totalsSummaryRow.Attribute("Grid.Row"));
        var totalsGrid = Assert.Single(totalsSummaryRow.Elements(presentation + "Grid"));
        var totalsColumns = totalsGrid.Element(presentation + "Grid.ColumnDefinitions")!
            .Elements(presentation + "ColumnDefinition")
            .ToArray();
        Assert.Equal(["0.9*", "0.9*", "1.2*"], totalsColumns.Select(column => (string?)column.Attribute("Width")));
        var totalsTexts = totalsSummaryRow.Descendants(presentation + "TextBlock").ToArray();
        Assert.Contains(totalsTexts, text =>
            ((string?)text.Attribute("Text"))?.Contains("{Binding TotalAmount", StringComparison.Ordinal) == true);
        Assert.Contains(totalsTexts, text =>
            ((string?)text.Attribute("Text"))?.Contains("{Binding DiscountAmount", StringComparison.Ordinal) == true);
        Assert.Contains(totalsTexts, text =>
            ((string?)text.Attribute("Text"))?.Contains("{Binding ActualAmount", StringComparison.Ordinal) == true);

        var sidebar = Assert.Single(view.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrSidebar"));
        var actionGrid = Assert.Single(sidebar.Elements(presentation + "UniformGrid"));
        // 功能区网格 2×6：Card Recovery / Attendance QR 与「设置」同款，已并入网格；底部不再有整行入口。
        Assert.Equal("2", (string?)actionGrid.Attribute("Columns"));
        Assert.Equal("6", (string?)actionGrid.Attribute("Rows"));
        Assert.Equal("8,13,8,8", (string?)actionGrid.Attribute("Margin"));
        var actionButtons = actionGrid.Elements(presentation + "Button").ToArray();
        Assert.Equal(
            [
                "{Binding OpenSpecialProductsCommand}",
                "{Binding OpenReturnsCommand}",
                "{Binding HoldOrderCommand}",
                "{Binding OpenHistoryCommand}",
                // 钱箱格：开启现金进出且已接入时打开钱箱面板，否则退回「开钱箱」。
                "{Binding CashDrawerTileCommand}",
                "{Binding PrintLastReceiptCommand}",
                "{Binding LockCashierCommand}",
                "{Binding OpenDailyCloseCommand}",
                "{Binding OpenCardRecoveryCenterCommand}",
                "{Binding OpenSettingsCommand}",
                "AttendanceQrLauncher_Click",
                "{Binding ExitApplicationCommand}",
            ],
            // Attendance QR 走代码后置的 Click 事件（没有 Command），其余按钮走 Command。
            actionButtons.Select(button => (string?)button.Attribute("Command") ?? (string?)button.Attribute("Click")));
        for (var index = 0; index < actionButtons.Length; index++)
        {
            var expectedStyle = index switch
            {
                8 => "{StaticResource PosSidebarCardRecoveryButtonStyle}",
                11 => "{StaticResource PosSidebarExitButtonStyle}",
                _ => "{StaticResource PosSidebarActionButtonStyle}",
            };
            Assert.Equal(expectedStyle, (string?)actionButtons[index].Attribute("Style"));
        }

        // 状态卡之外功能区不再有直接挂在侧栏上的按钮（旧的 Attendance QR 大条已撤掉）。
        Assert.Empty(sidebar.Elements(presentation + "Button"));

        var actionStyle = FindStyle(view, x, "PosSidebarActionButtonStyle");
        AssertSetter(actionStyle, "MinHeight", "62");
        AssertSetter(actionStyle, "Margin", "3");
        AssertSetter(actionStyle, "BorderBrush", "{DynamicResource PosKeyBorderBrush}");
        var labelStyle = FindStyle(view, x, "PosSidebarActionLabelStyle");
        AssertSetter(labelStyle, "TextAlignment", "Center");
        AssertSetter(labelStyle, "TextWrapping", "Wrap");
        var iconHostStyle = FindStyle(view, x, "PosSidebarActionIconHostStyle");
        AssertSetter(iconHostStyle, "Background", "Transparent");
        // 12 个功能键的文字标签都用同一个标签样式（Card Recovery 只是另外把前景色绑到所在按钮上）。
        Assert.Equal(12, actionGrid.Descendants(presentation + "TextBlock").Count(text =>
            (string?)text.Attribute("Style") == "{StaticResource PosSidebarActionLabelStyle}"));
    }

    [Fact]
    public void Card_recovery_center_entry_is_a_sidebar_tile_that_only_warns_for_open_attempts()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        var sidebar = Assert.Single(view.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrSidebar"));
        var actionGrid = Assert.Single(sidebar.Elements(presentation + "UniformGrid"));

        // 状态卡只留「Status 标题 + Synced / Pending 标签 + 状态消息」，高度走尺寸键（标准 96）。
        var statusCard = Assert.Single(sidebar.Elements(presentation + "ContentControl"));
        Assert.Equal("96", Metric((string?)statusCard.Attribute("Height")));
        Assert.Equal("96", Metric((string?)statusCard.Attribute("MaxHeight")));
        Assert.Equal("8,0,8,12", (string?)statusCard.Attribute("Margin"));
        Assert.Null(statusCard.Element(presentation + "ContentControl.Style"));
        Assert.Empty(statusCard.Descendants(presentation + "Button"));

        var statusLayout = Assert.Single(statusCard.Elements(presentation + "Grid").Where(grid =>
            (string?)grid.Attribute(x + "Name") == "PosTerminalStatusCardLayout"));
        Assert.Equal("True", (string?)statusLayout.Attribute("ClipToBounds"));
        var statusRows = statusLayout.Element(presentation + "Grid.RowDefinitions")!
            .Elements(presentation + "RowDefinition")
            .ToArray();
        Assert.Equal(["Auto", "*"], statusRows.Select(row => (string?)row.Attribute("Height")));
        var statusMessage = Assert.Single(statusLayout.Elements(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute(x + "Name") == "PosTerminalStatusMessage"));
        Assert.Equal("1", (string?)statusMessage.Attribute("Grid.Row"));
        Assert.Equal("Wrap", (string?)statusMessage.Attribute("TextWrapping"));
        Assert.Equal("CharacterEllipsis", (string?)statusMessage.Attribute("TextTrimming"));
        // 状态卡里仍保留待选商品徽章和同步标签。
        Assert.Contains(statusCard.Descendants(presentation + "Border"), border =>
            (string?)border.Attribute("AutomationProperties.AutomationId") == "PendingChoiceStatusBadge");
        Assert.Contains(statusCard.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{Binding PendingSyncText}");

        // 入口：网格里的功能键，AutomationId / 命令 / 自动化名称不变，始终可见。
        var entry = Assert.Single(view.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute("Command") == "{Binding OpenCardRecoveryCenterCommand}"));
        Assert.Same(actionGrid, entry.Parent);
        Assert.Equal("CardRecoveryCenterEntryButton", (string?)entry.Attribute(x + "Name"));
        Assert.Equal("CardRecoveryCenterEntryButton", (string?)entry.Attribute("AutomationProperties.AutomationId"));
        Assert.Equal("{Binding CardRecoveryCenterAutomationName}", (string?)entry.Attribute("AutomationProperties.Name"));
        Assert.Equal("{StaticResource PosSidebarCardRecoveryButtonStyle}", (string?)entry.Attribute("Style"));
        Assert.Equal("Stretch", (string?)entry.Attribute("HorizontalContentAlignment"));
        Assert.Null(entry.Attribute("Visibility"));
        Assert.Null(entry.Attribute("Grid.Row"));

        // 警示键：底 / 描边 / 字色取 PosSidebarWarn*，并换成悬停 / 按下取警示专用键的模板。
        var buttonStyle = FindStyle(view, x, "PosSidebarCardRecoveryButtonStyle");
        Assert.Equal("{StaticResource PosSidebarActionButtonStyle}", (string?)buttonStyle.Attribute("BasedOn"));
        var warningTrigger = Assert.Single(
            buttonStyle.Element(presentation + "Style.Triggers")!
                .Elements(presentation + "DataTrigger")
                .Where(trigger =>
                    (string?)trigger.Attribute("Binding") == "{Binding HasOpenCardRecoveryAttempts}"
                    && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(warningTrigger, "Background", "{DynamicResource PosSidebarWarnButtonBrush}");
        AssertTriggerSetter(warningTrigger, "BorderBrush", "{DynamicResource PosSidebarWarnBorderBrush}");
        AssertTriggerSetter(warningTrigger, "Foreground", "{DynamicResource PosSidebarWarnForegroundBrush}");
        AssertTriggerSetter(warningTrigger, "Template", "{StaticResource PosSidebarWarnButtonTemplate}");

        var warnTemplate = Assert.Single(view.Descendants(presentation + "ControlTemplate").Where(template =>
            (string?)template.Attribute(x + "Key") == "PosSidebarWarnButtonTemplate"));
        var hoverTrigger = Assert.Single(warnTemplate.Descendants(presentation + "Trigger").Where(trigger =>
            (string?)trigger.Attribute("Property") == "IsMouseOver" && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(hoverTrigger, "Background", "{DynamicResource PosSidebarWarnHoverBrush}");
        var pressedTrigger = Assert.Single(warnTemplate.Descendants(presentation + "Trigger").Where(trigger =>
            (string?)trigger.Attribute("Property") == "IsPressed" && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(pressedTrigger, "Background", "{DynamicResource PosSidebarWarnPressedBrush}");
        // 警示键的悬停 / 按下不能取普通功能键的悬停色（长者主题的普通键是深蓝，琥珀警示键悬停变深蓝会冲突语义）。
        var warnTemplateText = warnTemplate.ToString();
        Assert.DoesNotContain("PosSidebarButtonHoverBrush", warnTemplateText);
        Assert.DoesNotContain("PosSidebarButtonPressedBrush", warnTemplateText);

        // 标签：与其它功能键同一个标签样式，字色跟随所在按钮（警示时随按钮变成警示字色）。
        var title = Assert.Single(entry.Descendants(presentation + "TextBlock").Where(text =>
            (string?)text.Attribute(x + "Name") == "CardRecoveryCenterTitle"));
        Assert.Equal("{Binding CardRecoveryCenterText}", (string?)title.Attribute("Text"));
        Assert.Equal("{StaticResource PosSidebarActionLabelStyle}", (string?)title.Attribute("Style"));
        Assert.Equal(
            "{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}",
            (string?)title.Attribute("Foreground"));

        // 图标：平时 CreditCardSearchOutline，警示时 AlertCircleOutline + 警示字色（颜色走样式，不能写成本地值）。
        var leadingIcon = Assert.Single(entry.Descendants().Where(element =>
            element.Name.LocalName == "PackIcon"
            && (string?)element.Attribute(x + "Name") == "CardRecoveryCenterStateIcon"));
        Assert.Equal("{StaticResource PosSidebarCardRecoveryIconStyle}", (string?)leadingIcon.Attribute("Style"));
        Assert.Null(leadingIcon.Attribute("Foreground"));
        var leadingIconStyle = FindStyle(view, x, "PosSidebarCardRecoveryIconStyle");
        AssertSetter(leadingIconStyle, "Kind", "CreditCardSearchOutline");
        AssertSetter(leadingIconStyle, "Foreground", "{DynamicResource PosSidebarIconBrush}");
        AssertSetter(leadingIconStyle, "Width", "{DynamicResource PosHomeSidebarIconSize}");
        var warningIconTrigger = Assert.Single(leadingIconStyle.Descendants(presentation + "DataTrigger").Where(trigger =>
            (string?)trigger.Attribute("Binding") == "{Binding HasOpenCardRecoveryAttempts}"
            && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(warningIconTrigger, "Kind", "AlertCircleOutline");
        AssertTriggerSetter(warningIconTrigger, "Foreground", "{DynamicResource PosSidebarWarnForegroundBrush}");

        // 红色数量角标：右上角，平时折叠，仅存在待处理卡交易时显示；白字，不拦截点击。
        var badge = Assert.Single(entry.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "CardRecoveryOpenCountBadge"));
        Assert.Equal("{StaticResource PosSidebarCardRecoveryBadgeStyle}", (string?)badge.Attribute("Style"));
        var badgeStyle = FindStyle(view, x, "PosSidebarCardRecoveryBadgeStyle");
        Assert.Equal("{StaticResource PosSidebarBadgeStyle}", (string?)badgeStyle.Attribute("BasedOn"));
        AssertSetter(badgeStyle, "Visibility", "Collapsed");
        AssertSetter(badgeStyle, "Background", "{DynamicResource PosSidebarBadgeAlertBrush}");
        var badgeTrigger = Assert.Single(badgeStyle.Descendants(presentation + "DataTrigger").Where(trigger =>
            (string?)trigger.Attribute("Binding") == "{Binding HasOpenCardRecoveryAttempts}"
            && (string?)trigger.Attribute("Value") == "True"));
        AssertTriggerSetter(badgeTrigger, "Visibility", "Visible");
        var badgeText = Assert.Single(badge.Descendants(presentation + "TextBlock"));
        Assert.Equal("{Binding CardRecoveryOpenCount}", (string?)badgeText.Attribute("Text"));
        Assert.Equal("White", (string?)badgeText.Attribute("Foreground"));
        Assert.Equal("{StaticResource PosSidebarBadgeTextStyle}", (string?)badgeText.Attribute("Style"));
    }

    [Fact]
    public void Sidebar_badges_sit_at_the_top_right_and_never_intercept_clicks()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";

        // 三种角标共用同一个外形：右上角、22 高的圆形 / 胶囊、13 Black 字，不拦截点击。
        var badgeStyle = FindStyle(view, x, "PosSidebarBadgeStyle");
        AssertSetter(badgeStyle, "HorizontalAlignment", "Right");
        AssertSetter(badgeStyle, "VerticalAlignment", "Top");
        AssertSetter(badgeStyle, "Margin", "0,2,3,0");
        AssertSetter(badgeStyle, "MinWidth", "22");
        AssertSetter(badgeStyle, "Height", "22");
        AssertSetter(badgeStyle, "CornerRadius", "11");
        AssertSetter(badgeStyle, "IsHitTestVisible", "False");
        AssertSetter(badgeStyle, "Background", "{DynamicResource PosSidebarBadgeBrush}");
        var badgeTextStyle = FindStyle(view, x, "PosSidebarBadgeTextStyle");
        AssertSetter(badgeTextStyle, "FontSize", "13");
        AssertSetter(badgeTextStyle, "FontWeight", "Black");
        AssertSetter(badgeTextStyle, "Foreground", "{DynamicResource PosSidebarBadgeForegroundBrush}");

        // Recall Order：圆形数量角标绑定 HeldOrderBadgeText / IsHeldOrderBadgeVisible，缺失时折叠不显示。
        var recall = Assert.Single(view.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute("Command") == "{Binding OpenHistoryCommand}"));
        Assert.Equal("Stretch", (string?)recall.Attribute("HorizontalContentAlignment"));
        Assert.Equal("Stretch", (string?)recall.Attribute("VerticalContentAlignment"));
        var recallBadge = Assert.Single(recall.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "RecallOrderCountBadge"));
        Assert.Equal("{StaticResource PosSidebarBadgeStyle}", (string?)recallBadge.Attribute("Style"));
        Assert.Equal(
            "{Binding IsHeldOrderBadgeVisible, Converter={StaticResource BoolToVis}, FallbackValue=Collapsed}",
            (string?)recallBadge.Attribute("Visibility"));
        var recallBadgeText = Assert.Single(recallBadge.Elements(presentation + "TextBlock"));
        Assert.Equal("{Binding HeldOrderBadgeText}", (string?)recallBadgeText.Attribute("Text"));
        Assert.Equal("{StaticResource PosSidebarBadgeTextStyle}", (string?)recallBadgeText.Attribute("Style"));

        // Attendance QR：保留 x:Name / Click / 自动化名称；二维码正中的小圆标显示剩余秒数；原状态说明文字改放 ToolTip。
        var launcher = Assert.Single(view.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute(x + "Name") == "AttendanceQrLauncher"));
        Assert.Equal("AttendanceQrLauncher_Click", (string?)launcher.Attribute("Click"));
        Assert.Equal("{loc:Loc attendance.qr.open}", (string?)launcher.Attribute("AutomationProperties.Name"));
        Assert.Equal("{StaticResource PosSidebarActionButtonStyle}", (string?)launcher.Attribute("Style"));
        Assert.Null(launcher.Attribute("Height"));
        Assert.Equal("Stretch", (string?)launcher.Attribute("HorizontalContentAlignment"));
        Assert.Contains(launcher.Descendants(), element =>
            element.Name.LocalName == "PackIcon" && (string?)element.Attribute("Kind") == "Qrcode");
        Assert.Contains(launcher.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{loc:Loc attendance.qr.title}"
            && (string?)text.Attribute("Style") == "{StaticResource PosSidebarActionLabelStyle}");
        // 按钮里直接显示当前二维码：白底、整张图等比缩放、邻近采样（不模糊）；点击仍走 Click 打开放大弹窗，二维码本身不拦截点击。
        var launcherCode = Assert.Single(launcher.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "AttendanceQrLauncherCode"));
        Assert.Equal("White", (string?)launcherCode.Attribute("Background"));
        Assert.Equal("False", (string?)launcherCode.Attribute("IsHitTestVisible"));
        var launcherImage = Assert.Single(launcherCode.Elements(presentation + "Image"));
        Assert.Equal("{Binding AttendanceQrPanel.QrImage}", (string?)launcherImage.Attribute("Source"));
        Assert.Equal("Uniform", (string?)launcherImage.Attribute("Stretch"));
        Assert.Equal("NearestNeighbor", (string?)launcherImage.Attribute("RenderOptions.BitmapScalingMode"));
        // 二维码还没生成时退回图标 + 标题占位，生成后折叠。
        var placeholder = Assert.Single(launcher.Descendants(presentation + "StackPanel").Where(panel =>
            (string?)panel.Attribute(x + "Name") == "AttendanceQrLauncherPlaceholder"));
        Assert.Contains(placeholder.Descendants(), element =>
            element.Name.LocalName == "DataTrigger"
            && (string?)element.Attribute("Binding") == "{Binding AttendanceQrPanel.QrImage}");
        var secondsBadge = Assert.Single(launcher.Descendants(presentation + "Border").Where(border =>
            (string?)border.Attribute(x + "Name") == "AttendanceQrSecondsBadge"));
        Assert.Equal("{StaticResource PosSidebarBadgeStyle}", (string?)secondsBadge.Attribute("Style"));
        // 秒数小圆标压在二维码正中，只显示数字；放大弹窗里的二维码不加遮挡。
        Assert.Equal("Center", (string?)secondsBadge.Attribute("HorizontalAlignment"));
        Assert.Equal("Center", (string?)secondsBadge.Attribute("VerticalAlignment"));
        Assert.Equal("18", (string?)secondsBadge.Attribute("Height"));
        var secondsText = Assert.Single(secondsBadge.Elements(presentation + "TextBlock"));
        Assert.Equal(
            "{Binding AttendanceQrPanel.SecondsRemaining}",
            (string?)secondsText.Attribute("Text"));
        var toolTipRuns = Assert.Single(launcher.Elements(presentation + "Button.ToolTip"))
            .Descendants(presentation + "Run")
            .Select(run => (string?)run.Attribute("Text"))
            .ToArray();
        Assert.Equal(
            [
                "{Binding AttendanceQrPanel.VerificationStatusText, Mode=OneWay}",
                " ",
                "{Binding AttendanceQrPanel.MessageText, Mode=OneWay}",
            ],
            toolTipRuns);
        // 按钮本体上不再直接显示验证状态 / 提示文字（只在 ToolTip 里）。
        Assert.Empty(launcher.Descendants(presentation + "Run").Where(run =>
            !run.Ancestors(presentation + "Button.ToolTip").Any()));
    }

    [Theory]
    [InlineData(960, 540)]
    [InlineData(1024, 720)]
    [InlineData(1024, 728)]
    [InlineData(1080, 720)]
    [InlineData(1366, 768)]
    [InlineData(1920, 1080)]
    public void Attendance_sidebar_keeps_six_action_rows_touchable_at_supported_sizes(int width, int height)
    {
        var repoRoot = FindRepoRoot();
        var mainWindow = XDocument.Load(Path.Combine(repoRoot, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "MainWindow.xaml"));
        Assert.True(width >= (double)mainWindow.Root!.Attribute("MinWidth")!);
        Assert.True(height >= (double)mainWindow.Root.Attribute("MinHeight")!);

        // 小屏整体等比缩小后，页面按缩放前的逻辑尺寸排版。
        var scale = AdaptiveUiScale.Calculate(width, height);
        var logicalWidth = width / scale;
        var logicalHeight = height / scale;

        var view = XDocument.Load(Path.Combine(repoRoot, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Views", "Screens", "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var rootColumns = Assert.Single(view.Root!.Elements(presentation + "Grid"))
            .Element(presentation + "Grid.ColumnDefinitions")!
            .Elements(presentation + "ColumnDefinition")
            .ToArray();
        Assert.Equal(3, rootColumns.Length);
        Assert.True(rootColumns.Sum(column => (double)column.Attribute("MinWidth")!) <= logicalWidth);

        var actionStyle = FindStyle(view, x, "PosSidebarActionButtonStyle");
        AssertSetter(actionStyle, "MinHeight", "62");
        var actionButtonMargin = ParseVerticalMargin((string?)Assert.Single(actionStyle.Elements().Where(element =>
            element.Name.LocalName == "Setter" && (string?)element.Attribute("Property") == "Margin")).Attribute("Value"));

        var sidebar = Assert.Single(view.Descendants().Where(element => (string?)element.Attribute(x + "Name") == "AttendanceQrSidebar"));
        var actionGrid = Assert.Single(sidebar.Elements(presentation + "UniformGrid"));
        Assert.Equal(12, actionGrid.Elements(presentation + "Button").Count());
        Assert.Empty(sidebar.Elements(presentation + "Button"));
        var status = Assert.Single(sidebar.Elements(presentation + "ContentControl"));

        // 六行按钮（每行至少 62 + 上下外边距）+ 网格上下边距 + 状态卡（含外边距）必须放得进可用高度。
        // 标准主题和长者主题的状态卡高度不同（96 / 112），两套都要核对。
        var chromeHeight = 54 + 42;
        var gridAndRows = (6 * (62 + actionButtonMargin)) + ParseVerticalMargin((string?)actionGrid.Attribute("Margin"));
        var statusMargin = ParseVerticalMargin((string?)status.Attribute("Margin"));
        Assert.True(gridAndRows + MetricDouble(status, "MaxHeight") + statusMargin <= logicalHeight - chromeHeight);
        Assert.True(gridAndRows + ElderHomeMetric("PosHomeStatusCardHeight") + statusMargin <= logicalHeight - chromeHeight);
    }

    // 长者主题的尺寸字典：只放覆盖标准值的键；这里读出某个键的长者取值。
    private static double ElderHomeMetric(string key)
    {
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var document = XDocument.Load(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Themes", "Metrics", "Home.Elder.xaml"));
        var element = Assert.Single(document.Root!.Elements().Where(candidate => (string?)candidate.Attribute(x + "Key") == key));
        return double.Parse(element.Value.Trim(), CultureInfo.InvariantCulture);
    }

    private static double ParseVerticalMargin(string? value)
    {
        var parts = value!.Split(',').Select(double.Parse).ToArray();
        return parts.Length switch
        {
            1 => parts[0] * 2,
            2 => parts[1] * 2,
            4 => parts[1] + parts[3],
            _ => throw new FormatException("无效的 Thickness。"),
        };
    }

    [Fact]
    public void Cart_quantity_step_buttons_are_touch_sized_and_fit_their_column_and_row_in_every_metrics_set()
    {
        // 中文注释：收银员反馈购物车 ± 按钮太小。触控按钮至少 48，且按钮 + 数量框必须装进数量列的最小宽度、
        // 并留在行最小高度之内，否则放大后会被裁切或撑高每一行。
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        var view = XDocument.Load(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Views", "Screens", "PosTerminalView.xaml"));
        var cartGrid = Assert.Single(view.Descendants(presentation + "DataGrid").Where(element =>
            (string?)element.Attribute("AutomationProperties.AutomationId") == "CartItemsGrid"));
        var quantityColumn = Assert.Single(cartGrid.Elements(presentation + "DataGrid.Columns"))
            .Elements()
            .ElementAt(3);
        var columnMinWidth = double.Parse((string?)quantityColumn.Attribute("MinWidth")!, CultureInfo.InvariantCulture);

        double Standard(string key) => double.Parse(StandardHomeMetrics.Value[key], CultureInfo.InvariantCulture);
        foreach (var (name, metric) in new (string, Func<string, double>)[]
                 {
                     ("标准", Standard),
                     ("长者", ElderMetricOrStandard),
                 })
        {
            var step = metric("PosHomeCartStepButtonSize");
            var boxHeight = metric("PosHomeCartQtyBoxHeight");
            var qtyColumn = metric("PosHomeCartQtyColumnWidth");
            Assert.True(step >= 48, $"{name}主题的 ± 按钮应不小于 48，实际 {step}。");
            Assert.True(boxHeight >= step, $"{name}主题的数量框高度不应低于按钮高度。");
            Assert.True(
                2 * step + qtyColumn <= columnMinWidth,
                $"{name}主题的数量列最小宽度 {columnMinWidth} 装不下两个按钮加数量框（需要 {2 * step + qtyColumn}）。");
            Assert.True(
                boxHeight + 8 <= metric("PosHomeCartMinRowHeight"),
                $"{name}主题的按钮高度会撑高购物车行。");
            // 行高是按内容的：普通行（缩略图、商品名加货号两行字、上下外边距各 6）不能超过最小行高，否则每一行都会变高。
            var twoTextLines = ((metric("PosHomeCartNameFontSize") + metric("PosHomeCartMetaFontSize")) * 1.34) + 2;
            Assert.True(
                Math.Max(metric("PosHomeCartThumbSize"), twoTextLines) + 12 <= metric("PosHomeCartMinRowHeight"),
                $"{name}主题的普通购物车行会被内容撑高。");
        }

        double ElderMetricOrStandard(string key)
        {
            try
            {
                return ElderHomeMetric(key);
            }
            catch (Xunit.Sdk.SingleException)
            {
                return Standard(key);
            }
        }
    }

    [Fact]
    public void Cart_rows_reveal_delete_action_without_a_fixed_delete_column()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        XNamespace services = "clr-namespace:Hbpos.Client.Wpf.Services";

        var cartGrid = Assert.Single(view.Descendants(presentation + "DataGrid").Where(element =>
            (string?)element.Attribute("AutomationProperties.AutomationId") == "CartItemsGrid"));
        Assert.Equal("True", (string?)cartGrid.Attribute(services + "CartSwipeRevealBehavior.IsEnabled"));
        Assert.Equal("VerticalFirst", (string?)cartGrid.Attribute("ScrollViewer.PanningMode"));

        var cartColumns = Assert.Single(cartGrid.Elements(presentation + "DataGrid.Columns"))
            .Elements()
            .ToArray();
        Assert.Equal(5, cartColumns.Length);
        Assert.DoesNotContain(cartColumns, column => column.Descendants(presentation + "Button").Any(button =>
            ((string?)button.Attribute("Command"))?.Contains("RemoveLineCommand", StringComparison.Ordinal) == true));

        var rowStyle = FindStyle(view, x, "CartDataGridRowStyle");
        var rowTemplate = Assert.Single(rowStyle.Descendants(presentation + "ControlTemplate"));
        var swipeContent = Assert.Single(rowTemplate.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "PART_SwipeContent"));
        Assert.Equal("True", (string?)swipeContent.Attribute("ClipToBounds"));
        Assert.Single(swipeContent.Descendants(presentation + "DataGridCellsPresenter"));

        var deleteButton = Assert.Single(rowTemplate.Descendants(presentation + "Button").Where(button =>
            (string?)button.Attribute(x + "Name") == "PART_SwipeDeleteAction"));
        Assert.Equal("88", (string?)deleteButton.Attribute("Width"));
        Assert.Equal("Right", (string?)deleteButton.Attribute("HorizontalAlignment"));
        Assert.Equal("Stretch", (string?)deleteButton.Attribute("VerticalAlignment"));
        Assert.Equal("{DynamicResource PosDangerBrush}", (string?)deleteButton.Attribute("Background"));
        Assert.Equal(
            "{Binding DataContext.RemoveLineCommand, RelativeSource={RelativeSource AncestorType=DataGrid}}",
            (string?)deleteButton.Attribute("Command"));
        Assert.Equal("{Binding}", (string?)deleteButton.Attribute("CommandParameter"));
        Assert.Equal("Delete", (string?)deleteButton.Attribute(services + "ButtonFeedback.Cue"));
        Assert.Equal("{loc:Loc Remove}", (string?)deleteButton.Attribute("AutomationProperties.Name"));
        Assert.Contains(deleteButton.Descendants(), element =>
            element.Name.LocalName == "PackIcon" && (string?)element.Attribute("Kind") == "DeleteOutline");
        Assert.Contains(deleteButton.Descendants(presentation + "TextBlock"), text =>
            (string?)text.Attribute("Text") == "{loc:Loc Remove}");
    }

    [Fact]
    public void Attendance_qr_uses_compact_launcher_and_native_overlay_dialog()
    {
        var repoRoot = FindRepoRoot();
        var view = XDocument.Load(Path.Combine(repoRoot, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Views", "Screens", "PosTerminalView.xaml"));
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var sidebar = Assert.Single(view.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrSidebar"));
        // 底部只剩状态卡：不再有单独的 Attendance QR 大条，启动器是功能键网格里的一个同款功能键。
        var rows = Assert.Single(sidebar.Elements().Where(element => element.Name.LocalName == "Grid.RowDefinitions")).Elements().ToArray();
        Assert.Equal(["*", "Auto"], rows.Select(row => (string?)row.Attribute("Height")));

        Assert.DoesNotContain(sidebar.Descendants(), element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrCard");
        var actionGrid = Assert.Single(sidebar.Elements(presentation + "UniformGrid"));
        var launcher = Assert.Single(sidebar.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrLauncher"));
        Assert.Same(actionGrid, launcher.Parent);
        Assert.Null(launcher.Attribute("Height"));
        Assert.Equal("AttendanceQrLauncher_Click", (string?)launcher.Attribute("Click"));

        var overlay = Assert.Single(view.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrOverlay"));
        Assert.Equal("0", (string?)overlay.Attribute("Grid.Column"));
        Assert.Equal("3", (string?)overlay.Attribute("Grid.ColumnSpan"));
        Assert.Equal("AttendanceQrOverlay_Click", (string?)overlay.Attribute("MouseLeftButtonDown"));
        Assert.Equal("{loc:Loc attendance.qr.title}", (string?)overlay.Attribute("AutomationProperties.Name"));
        Assert.Equal("{loc:Loc attendance.qr.scanHint}", (string?)overlay.Attribute("AutomationProperties.HelpText"));
        var dialog = Assert.Single(overlay.Descendants().Where(element =>
            (string?)element.Attribute(x + "Name") == "AttendanceQrDialog"));
        Assert.Equal("360", (string?)dialog.Attribute("Width"));
        Assert.Equal("430", (string?)dialog.Attribute("Height"));

        var image = Assert.Single(dialog.Descendants().Where(element =>
            element.Name.LocalName == "Image"
            && ((string?)element.Attribute("Source"))?.Contains("AttendanceQrPanel.QrImage", StringComparison.Ordinal) == true));
        Assert.Equal("260", (string?)image.Attribute("Width"));
        Assert.Equal("260", (string?)image.Attribute("Height"));
        Assert.Equal("None", (string?)image.Attribute("Stretch"));
        Assert.Equal("NearestNeighbor", (string?)image.Attribute("RenderOptions.BitmapScalingMode"));
        var closeButton = Assert.Single(dialog.Descendants().Where(element => element.Name.LocalName == "Button"
            && (string?)element.Attribute("Click") == "AttendanceQrCloseButton_Click"));
        Assert.Equal("{loc:Loc attendance.qr.closeHelp}", (string?)closeButton.Attribute("AutomationProperties.HelpText"));
        Assert.Equal("AttendanceQrView_KeyDown", (string?)view.Root!.Attribute("KeyDown"));

        var panelRunBindings = view.Descendants(presentation + "Run")
            .Select(run => (string?)run.Attribute("Text"))
            .Where(text => text?.StartsWith("{Binding AttendanceQrPanel.", StringComparison.Ordinal) == true)
            .ToArray();
        Assert.Equal(
            [
                "{Binding AttendanceQrPanel.VerificationStatusText, Mode=OneWay}",
                "{Binding AttendanceQrPanel.MessageText, Mode=OneWay}",
                "{Binding AttendanceQrPanel.DeviceText, Mode=OneWay}",
            ],
            panelRunBindings);

        var english = XDocument.Load(Path.Combine(repoRoot, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Resources", "Strings.resx"));
        var chinese = XDocument.Load(Path.Combine(repoRoot, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Resources", "Strings.zh-CN.resx"));
        Assert.Contains(english.Descendants("data"), element => (string?)element.Attribute("name") == "attendance.qr.closeHelp");
        Assert.Contains(chinese.Descendants("data"), element => (string?)element.Attribute("name") == "attendance.qr.closeHelp");
    }

    // 首页的字号 / 行高 / 按钮高已改走 Themes/Metrics/Home.Standard.xaml 的 DynamicResource 键，
    // 标准值＝改版前的字面量。下面把 {DynamicResource PosHomeXxx} 解析回标准值，保持「老主题尺寸不变」的断言原意；
    // 色板画刷键（…Brush）不在尺寸字典里，原样返回。
    private static readonly Lazy<Dictionary<string, string>> StandardHomeMetrics = new(LoadStandardHomeMetrics);

    private static Dictionary<string, string> LoadStandardHomeMetrics()
    {
        XNamespace x = "http://schemas.microsoft.com/winfx/2006/xaml";
        var document = XDocument.Load(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Themes", "Metrics", "Home.Standard.xaml"));
        return document.Root!.Elements()
            .Where(element => element.Attribute(x + "Key") is not null)
            .ToDictionary(element => (string)element.Attribute(x + "Key")!, element => element.Value.Trim());
    }

    private static string? Metric(string? raw)
    {
        const string prefix = "{DynamicResource ";
        if (raw is null || !raw.StartsWith(prefix, StringComparison.Ordinal) || !raw.EndsWith('}'))
        {
            return raw;
        }

        var key = raw[prefix.Length..^1];
        return StandardHomeMetrics.Value.TryGetValue(key, out var value) ? value : raw;
    }

    private static double MetricDouble(XElement element, string attribute) =>
        double.Parse(Metric((string?)element.Attribute(attribute))!, CultureInfo.InvariantCulture);

    private static void AssertMetricSetter(XElement style, string property, string standardValue) =>
        Assert.Contains(style.Elements().Where(element => element.Name.LocalName == "Setter"), setter =>
            (string?)setter.Attribute("Property") == property && Metric((string?)setter.Attribute("Value")) == standardValue);

    private static XElement FindStyle(XDocument document, XNamespace x, string key) =>
        Assert.Single(document.Descendants().Where(element =>
            element.Name.LocalName == "Style" && (string?)element.Attribute(x + "Key") == key));

    private static void AssertStyleSetter(XDocument document, XNamespace x, string key, string property, string value) =>
        AssertSetter(FindStyle(document, x, key), property, value);

    private static void AssertSetter(XElement style, string property, string value) =>
        Assert.Contains(style.Elements().Where(element => element.Name.LocalName == "Setter"), setter =>
            (string?)setter.Attribute("Property") == property && (string?)setter.Attribute("Value") == value);

    private static void AssertTriggerSetter(XElement trigger, string property, string value) =>
        Assert.Contains(trigger.Elements().Where(element => element.Name.LocalName == "Setter"), setter =>
            (string?)setter.Attribute("Property") == property && (string?)setter.Attribute("Value") == value);

    private static string FindRepoRoot([CallerFilePath] string sourceFilePath = "")
    {
        foreach (var start in new[]
                 {
                     Path.GetDirectoryName(sourceFilePath),
                     Directory.GetCurrentDirectory(),
                     AppContext.BaseDirectory,
                 })
        {
            if (string.IsNullOrWhiteSpace(start))
            {
                continue;
            }

            var current = new DirectoryInfo(start);
            while (current is not null)
            {
                if (Directory.Exists(Path.Combine(current.FullName, "apps", "pos-wpf")))
                {
                    return current.FullName;
                }

                current = current.Parent;
            }
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
