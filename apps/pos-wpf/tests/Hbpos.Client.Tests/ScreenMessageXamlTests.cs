using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Hbpos.Client.Tests;

/// <summary>
/// 收银屏消息在主窗口里的层级和「乱按关不掉」的结构性约束（契约第 4 节「不能做的事」）：
/// 高于收银员登录遮罩、低于主管授权 / 确认框 / 强制更新；不上客显；按钮不接收键盘焦点；不拦扫码。
/// 这些用例只读源码文本，不需要界面线程。
/// </summary>
public sealed class ScreenMessageXamlTests
{
    private static readonly XNamespace Presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
    private static readonly XNamespace Xaml = "http://schemas.microsoft.com/winfx/2006/xaml";
    private static readonly XNamespace Controls = "clr-namespace:Hbpos.Client.Wpf.Views.Controls";

    [Fact]
    public void Card_sits_above_the_cashier_login_overlay_and_below_approval_confirmation_and_forced_update()
    {
        var shellGrid = LoadShellGrid();
        var children = shellGrid.Elements().ToList();

        var card = Assert.Single(shellGrid.Elements(Controls + "ScreenMessageOverlay"));
        Assert.Equal("3", (string?)card.Attribute("Grid.RowSpan"));
        Assert.Equal("{Binding ScreenMessages}", (string?)card.Attribute("DataContext"));
        Assert.Contains("IsCardVisible", (string?)card.Attribute("Visibility"));
        // 没配置消息功能时（绑定落空）必须是收起的，不能露出一块空遮罩。
        Assert.Contains("FallbackValue=Collapsed", (string?)card.Attribute("Visibility"));

        var login = FindByAutomationId(shellGrid, "CashierLoginOverlay");
        var cardZ = ZIndex(card);
        Assert.Equal(ZIndex(login), cardZ);
        // 同层级时后写的画在上面：没人登录时也要看得到。
        Assert.True(children.IndexOf(card) > children.IndexOf(login));

        var approval = FindByAutomationId(shellGrid, "OperationAuthorizationOverlay");
        var forcedUpdate = FindByAutomationId(shellGrid, "ForceUpdateOverlay");
        var confirmation = Assert.Single(shellGrid.Elements(Presentation + "Grid"), grid =>
            ((string?)grid.Attribute("Visibility"))?.Contains("ConfirmationDialog.IsOpen", StringComparison.Ordinal) == true);
        Assert.True(cardZ < ZIndex(approval));
        Assert.True(cardZ < ZIndex(confirmation));
        Assert.True(cardZ < ZIndex(forcedUpdate));
    }

    [Fact]
    public void Strip_covers_only_the_status_bar_row_and_stays_under_every_dialog_except_on_the_login_page()
    {
        var shellGrid = LoadShellGrid();
        var children = shellGrid.Elements().ToList();

        var strip = Assert.Single(shellGrid.Elements(Controls + "ScreenMessageStrip"));
        Assert.Equal("2", (string?)strip.Attribute("Grid.Row"));
        Assert.Null(strip.Attribute("Grid.RowSpan"));
        Assert.Equal("{Binding ScreenMessages}", (string?)strip.Attribute("DataContext"));
        Assert.Contains("IsStripVisible", (string?)strip.Attribute("Visibility"));
        Assert.Contains("FallbackValue=Collapsed", (string?)strip.Attribute("Visibility"));

        var style = Assert.Single(strip.Descendants(Presentation + "Style"));
        var defaultZ = int.Parse((string)Assert.Single(
            style.Elements(Presentation + "Setter"),
            setter => (string?)setter.Attribute("Property") == "Panel.ZIndex").Attribute("Value")!);
        var linkly = Assert.Single(shellGrid.Elements(Presentation + "Border"), border =>
            ((string?)border.Attribute("Visibility"))?.Contains("LinklyTerminalDialog.IsOpen", StringComparison.Ordinal) == true);
        // 平时在刷卡终端弹窗（以及所有更高的弹窗）之下。
        Assert.True(defaultZ < ZIndex(linkly));

        // 只有停在收银员登录页时才提到登录遮罩那一层，并且写在登录遮罩之后。
        var trigger = Assert.Single(style.Descendants(Presentation + "DataTrigger"));
        Assert.Contains("IsCashierLoginOverlayOpen", (string?)trigger.Attribute("Binding"));
        var login = FindByAutomationId(shellGrid, "CashierLoginOverlay");
        var raisedZ = int.Parse((string)Assert.Single(trigger.Elements(Presentation + "Setter")).Attribute("Value")!);
        Assert.Equal(ZIndex(login), raisedZ);
        Assert.True(children.IndexOf(strip) > children.IndexOf(login));
        Assert.True(raisedZ < ZIndex(FindByAutomationId(shellGrid, "OperationAuthorizationOverlay")));
    }

    [Fact]
    public void Messages_never_reach_the_customer_display_and_do_not_open_their_own_window()
    {
        var clientRoot = Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf");
        foreach (var file in new[]
                 {
                     Path.Combine(clientRoot, "Views", "Windows", "CustomerDisplayWindow.xaml"),
                     Path.Combine(clientRoot, "Views", "Screens", "CustomerDisplayView.xaml"),
                     Path.Combine(clientRoot, "ViewModels", "CustomerDisplayViewModel.cs")
                 })
        {
            Assert.DoesNotContain("ScreenMessage", File.ReadAllText(file), StringComparison.Ordinal);
        }

        foreach (var control in new[] { "ScreenMessageOverlay.xaml", "ScreenMessageStrip.xaml" })
        {
            var root = XDocument.Load(Path.Combine(clientRoot, "Views", "Controls", control)).Root!;
            Assert.Equal(Presentation + "UserControl", root.Name);
            Assert.Empty(root.Descendants(Presentation + "Popup"));
        }
    }

    [Fact]
    public void Scanner_and_keyboard_handling_in_the_main_window_is_not_extended_for_messages()
    {
        var clientRoot = Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf");

        // 主窗口代码里只有强制更新和确认遮罩会吞扫码；消息卡片不加入，扫码照常进购物车。
        Assert.DoesNotContain(
            "ScreenMessage",
            File.ReadAllText(Path.Combine(clientRoot, "MainWindow.xaml.cs")),
            StringComparison.Ordinal);

        // 窗口级 Esc 仍只绑定到确认框的取消，消息卡片不借用它。
        var window = XDocument.Load(Path.Combine(clientRoot, "MainWindow.xaml")).Root!;
        var windowBindings = Assert.Single(window.Elements(Presentation + "Window.InputBindings"));
        var keyBinding = Assert.Single(windowBindings.Elements(Presentation + "KeyBinding"));
        Assert.Equal("Escape", (string?)keyBinding.Attribute("Key"));
        Assert.Equal("{Binding ConfirmationDialog.CancelCommand}", (string?)keyBinding.Attribute("Command"));
    }

    [Theory]
    [InlineData("ScreenMessageOverlay.xaml")]
    [InlineData("ScreenMessageStrip.xaml")]
    public void Nothing_on_the_card_or_strip_can_take_keyboard_focus(string controlFile)
    {
        var root = LoadControl(controlFile);

        Assert.Equal("False", (string?)root.Attribute("Focusable"));
        Assert.Equal("False", (string?)root.Attribute("IsTabStop"));
        Assert.Equal("None", (string?)root.Attribute("KeyboardNavigation.TabNavigation"));

        // 没有输入框，没有键盘绑定，没有默认 / 取消按钮：回车、Esc、扫码枪都触发不了任何东西。
        foreach (var forbidden in new[] { "TextBox", "PasswordBox", "ComboBox", "KeyBinding", "MouseBinding" })
        {
            Assert.Empty(root.Descendants(Presentation + forbidden));
        }

        Assert.DoesNotContain(root.DescendantsAndSelf(), element =>
            element.Attribute("IsDefault") is not null ||
            element.Attribute("IsCancel") is not null ||
            element.Attribute("FocusManager.FocusedElement") is not null);

        // 每个按钮都不接收焦点：直接写在按钮上，或由它用的样式统一设置。
        var unfocusableStyles = root.Descendants(Presentation + "Style")
            .Where(style => (string?)style.Attribute("TargetType") == "Button")
            .Where(style => SetsUnfocusable(style, root))
            .Select(style => $"{{StaticResource {(string?)style.Attribute(Xaml + "Key")}}}")
            .ToHashSet(StringComparer.Ordinal);
        var buttons = root.Descendants(Presentation + "Button").ToList();
        Assert.NotEmpty(buttons);
        foreach (var button in buttons)
        {
            var direct = (string?)button.Attribute("Focusable") == "False" &&
                (string?)button.Attribute("IsTabStop") == "False";
            var viaStyle = unfocusableStyles.Contains((string?)button.Attribute("Style") ?? string.Empty);
            Assert.True(direct || viaStyle, $"按钮必须 Focusable=False 且 IsTabStop=False: {button}");
        }
    }

    [Fact]
    public void Confirm_control_is_not_a_button_and_only_forwards_press_and_release()
    {
        var root = LoadControl("ScreenMessageOverlay.xaml");
        var hold = FindByAutomationId(root, "ScreenMessageHoldButton");

        // 不是 Button：没有 Click，单击、回车、空格都触发不了；只有按下 / 松开 / 移出事件。
        Assert.NotEqual(Presentation + "Button", hold.Name);
        Assert.Null(hold.Attribute("Command"));
        Assert.Equal("False", (string?)hold.Attribute("Focusable"));
        Assert.Equal("OnHoldPressed", (string?)hold.Attribute("PreviewMouseLeftButtonDown"));
        Assert.Equal("OnHoldPressed", (string?)hold.Attribute("TouchDown"));
        foreach (var release in new[] { "PreviewMouseLeftButtonUp", "MouseLeave", "TouchUp", "TouchLeave", "LostTouchCapture" })
        {
            Assert.Equal("OnHoldReleased", (string?)hold.Attribute(release));
        }

        // 触屏长按不能被系统当成右键手势。
        Assert.Equal("False", (string?)hold.Attribute("Stylus.IsPressAndHoldEnabled"));

        // 计时在 ViewModel：代码后置只转发，不自己开定时器、不直接发确认。
        var codeBehind = File.ReadAllText(Path.Combine(ControlsDirectory(), "ScreenMessageOverlay.xaml.cs"));
        Assert.Contains("ViewModel?.BeginHold()", codeBehind, StringComparison.Ordinal);
        Assert.Contains("ViewModel?.CancelHold()", codeBehind, StringComparison.Ordinal);
        Assert.DoesNotContain("DispatcherTimer", codeBehind, StringComparison.Ordinal);
        Assert.DoesNotContain(".Focus(", codeBehind, StringComparison.Ordinal);

        // 「先收银」是普通按钮，只绑定收起命令。
        var later = FindByAutomationId(root, "ScreenMessageLaterButton");
        Assert.Equal("{Binding MinimizeCommand}", (string?)later.Attribute("Command"));
    }

    [Fact]
    public void The_sale_just_finished_stays_visible_on_the_card_with_its_receipt_button()
    {
        var root = LoadControl("ScreenMessageOverlay.xaml");
        var sale = FindByAutomationId(root, "ScreenMessageCompletedSale");

        // 收完就弹的卡片会盖住支付成功卡片：找零和打印小票必须在卡片上照样有。
        Assert.Equal("{Binding CompletedSale}", (string?)sale.Attribute("DataContext"));
        Assert.Contains("HasCompletedSale", (string?)sale.Attribute("Visibility"));
        Assert.Contains("FallbackValue=Collapsed", (string?)sale.Attribute("Visibility"));
        Assert.Equal(
            "{Binding CardSummary.HeroAmountDisplay}",
            (string?)FindByAutomationId(sale, "ScreenMessageCompletedSaleHero").Attribute("Text"));
        Assert.Equal(
            "{Binding PrintReceiptCommand}",
            (string?)FindByAutomationId(sale, "ScreenMessagePrintReceiptButton").Attribute("Command"));
    }

    [Fact]
    public void Card_and_strip_follow_the_colour_themes_instead_of_fixed_colours()
    {
        foreach (var controlFile in new[] { "ScreenMessageOverlay.xaml", "ScreenMessageStrip.xaml" })
        {
            var root = LoadControl(controlFile);
            var brushAttributes = root.DescendantsAndSelf()
                .SelectMany(element => element.Attributes())
                .Where(attribute => attribute.Name.LocalName is "Background" or "Foreground" or "BorderBrush" or "Fill")
                .Select(attribute => attribute.Value)
                .ToList();
            Assert.NotEmpty(brushAttributes);
            foreach (var value in brushAttributes)
            {
                // 允许：配色键、模板绑定、透明、白字（压在主色 / 危险色 / 图片遮罩上），以及半透明黑白遮罩。
                var allowed = value.StartsWith("{DynamicResource Pos", StringComparison.Ordinal) ||
                    value.StartsWith("{TemplateBinding", StringComparison.Ordinal) ||
                    value is "Transparent" or "White" ||
                    Regex.IsMatch(value, "^#[0-9A-F]{2}(000000|FFFFFF)$");
                Assert.True(allowed, $"{controlFile} 里的颜色必须跟随配色: {value}");
            }
        }
    }

    [Fact]
    public void Every_message_text_exists_in_both_languages()
    {
        var clientRoot = Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf");
        var usedKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in new[]
                 {
                     Path.Combine(clientRoot, "Views", "Controls", "ScreenMessageOverlay.xaml"),
                     Path.Combine(clientRoot, "Views", "Controls", "ScreenMessageStrip.xaml"),
                     Path.Combine(clientRoot, "ViewModels", "ScreenMessageViewModel.cs")
                 })
        {
            foreach (Match match in Regex.Matches(File.ReadAllText(file), @"screenMessage\.[A-Za-z]+(\.[A-Za-z]+)*"))
            {
                usedKeys.Add(match.Value);
            }
        }

        // 「刚刚 / 分钟 / 小时 / 天」四档是拼出来的键。
        usedKeys.Remove("screenMessage.age");
        usedKeys.Remove("screenMessage.unconfirmed");
        foreach (var prefix in new[] { "screenMessage.age", "screenMessage.unconfirmed" })
        {
            foreach (var suffix in new[] { "justNow", "minutes", "hours", "days" })
            {
                usedKeys.Add($"{prefix}.{suffix}");
            }
        }

        Assert.True(usedKeys.Count >= 20);
        var perLanguage = new List<HashSet<string>>();
        foreach (var resourceName in new[] { "Strings.resx", "Strings.zh-CN.resx" })
        {
            var resource = XDocument.Load(Path.Combine(clientRoot, "Resources", resourceName));
            var defined = resource.Descendants("data")
                .Where(element => ((string?)element.Attribute("name"))?.StartsWith("screenMessage.", StringComparison.Ordinal) == true)
                .Where(element => !string.IsNullOrWhiteSpace(element.Element("value")?.Value))
                .Select(element => (string)element.Attribute("name")!)
                .ToHashSet(StringComparer.Ordinal);
            perLanguage.Add(defined);
            foreach (var key in usedKeys)
            {
                Assert.True(defined.Contains(key), $"{resourceName} 缺少文案 {key}");
            }
        }

        Assert.True(perLanguage[0].SetEquals(perLanguage[1]));
    }

    private static bool SetsUnfocusable(XElement style, XElement root)
    {
        bool Sets(string property) => style.Elements(Presentation + "Setter").Any(setter =>
            (string?)setter.Attribute("Property") == property && (string?)setter.Attribute("Value") == "False");

        if (Sets("Focusable") && Sets("IsTabStop"))
        {
            return true;
        }

        // 样式可以继承另一个已经设置好的样式。
        var basedOn = (string?)style.Attribute("BasedOn");
        var match = basedOn is null ? Match.Empty : Regex.Match(basedOn, @"^\{StaticResource (\w+)\}$");
        if (!match.Success)
        {
            return false;
        }

        var parent = root.Descendants(Presentation + "Style")
            .FirstOrDefault(candidate => (string?)candidate.Attribute(Xaml + "Key") == match.Groups[1].Value);
        return parent is not null && SetsUnfocusable(parent, root);
    }

    private static XElement LoadShellGrid()
    {
        var document = XDocument.Load(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "MainWindow.xaml"));
        return Assert.Single(document.Root!.Elements(Presentation + "Grid"));
    }

    private static XElement LoadControl(string fileName) =>
        XDocument.Load(Path.Combine(ControlsDirectory(), fileName)).Root!;

    private static string ControlsDirectory() =>
        Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Views", "Controls");

    private static XElement FindByAutomationId(XElement scope, string automationId) =>
        Assert.Single(scope.Descendants(), element =>
            (string?)element.Attribute("AutomationProperties.AutomationId") == automationId);

    private static int ZIndex(XElement element) => int.Parse((string)element.Attribute("Panel.ZIndex")!);

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, "hb-platform.sln")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
