using System.IO;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.BalloonBookings;
using MaterialDesignThemes.Wpf;

namespace Hbpos.Client.Tests;

/// <summary>
/// 充气预定界面的结构约束：层级和收银屏消息一致、任何按钮都不抢键盘焦点（扫码枪尾部的回车碰不到）、
/// 绑定名和图标名没写错、文案两种语言都有。只读源码文本，不需要界面线程。
/// </summary>
public sealed class BalloonBookingXamlTests
{
    private static readonly XNamespace Presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
    private static readonly XNamespace Xaml = "http://schemas.microsoft.com/winfx/2006/xaml";
    private static readonly XNamespace Controls = "clr-namespace:Hbpos.Client.Wpf.Views.Controls";

    // 每个界面文件里会出现的数据类型。绑定名写错时 WPF 只在运行时静默落空，所以逐个对一遍。
    private static readonly Dictionary<string, Type[]> Screens = new()
    {
        ["Views/Controls/BalloonBookings/BalloonBookingStyles.xaml"] =
            [typeof(BalloonOptionItem), typeof(BalloonPill), typeof(BalloonItemLine), typeof(BalloonReminderViewModel)],
        ["Views/Controls/BalloonBookings/BalloonNumberPad.xaml"] = [],
        ["Views/Controls/BalloonBookings/BalloonTextKeyboard.xaml"] = [typeof(BalloonTextKeyboardViewModel), typeof(BalloonLetterKey)],
        ["Views/Controls/BalloonBookings/BalloonPickupPicker.xaml"] = [typeof(BalloonPickupPickerViewModel), typeof(BalloonOptionItem)],
        ["Views/Controls/BalloonBookings/BalloonMinuteEntry.xaml"] = [typeof(BalloonPickupPickerViewModel)],
        ["Views/Controls/BalloonBookings/BalloonHoldButton.xaml"] = [typeof(HoldToConfirmViewModel)],
        ["Views/Controls/BalloonBookings/BalloonBookingActionCard.xaml"] =
            [typeof(BalloonBookingActionViewModel), typeof(BalloonPickupPickerViewModel), typeof(BalloonOptionItem)],
        ["Views/Controls/BalloonBookings/BalloonReminderOverlay.xaml"] = [typeof(BalloonReminderViewModel), typeof(PaymentSuccessViewModel), typeof(BalloonPickupPickerViewModel)],
        ["Views/Controls/BalloonBookings/BalloonReminderStrip.xaml"] = [typeof(BalloonReminderViewModel)],
        ["Views/Screens/BalloonBookingRegisterView.xaml"] =
            [typeof(BalloonBookingRegisterViewModel), typeof(BalloonRegisterFieldItem), typeof(BalloonItemLine), typeof(BalloonOptionItem), typeof(BalloonPickupPickerViewModel)],
        ["Views/Screens/BalloonBookingOrderPickerView.xaml"] = [typeof(BalloonBookingOrderPickerViewModel), typeof(BalloonOrderRow)],
        ["Views/Screens/BalloonBookingListView.xaml"] =
            [typeof(BalloonBookingListViewModel), typeof(BalloonListRow), typeof(BalloonListHeader), typeof(BalloonBookingDetailViewModel), typeof(BalloonFactLine), typeof(BalloonOptionItem), typeof(BalloonBookingActionViewModel), typeof(BalloonPickupPickerViewModel)]
    };

    public static TheoryData<string> ScreenFiles => new(Screens.Keys);

    [Fact]
    public void Reminder_sits_exactly_where_store_messages_do()
    {
        var shell = Assert.Single(Load("MainWindow.xaml").Elements(Presentation + "Grid"));
        var children = shell.Elements().ToList();
        var card = Assert.Single(shell.Elements(Controls + "BalloonReminderOverlay"));
        var messageCard = Assert.Single(shell.Elements(Controls + "ScreenMessageOverlay"));
        foreach (var attribute in new[] { "Grid.RowSpan", "Panel.ZIndex", "Visibility" })
        {
            Assert.Equal((string?)messageCard.Attribute(attribute), (string?)card.Attribute(attribute));
        }

        // 没配置时（绑定落空）必须是收起的，不能露出一块空遮罩。
        Assert.Contains("FallbackValue=Collapsed", (string?)card.Attribute("Visibility"), StringComparison.Ordinal);
        var login = Assert.Single(shell.Descendants(), element => AutomationId(element) == "CashierLoginOverlay");
        Assert.True(children.IndexOf(card) > children.IndexOf(login));
        Assert.Equal((string?)login.Attribute("Panel.ZIndex"), (string?)card.Attribute("Panel.ZIndex"));

        var strip = Assert.Single(shell.Elements(Controls + "BalloonReminderStrip"));
        var messageStrip = Assert.Single(shell.Elements(Controls + "ScreenMessageStrip"));
        Assert.Equal("2", (string?)strip.Attribute("Grid.Row"));
        Assert.Equal((string?)messageStrip.Attribute("Visibility"), (string?)strip.Attribute("Visibility"));
        Assert.Equal(ZIndexSetters(messageStrip), ZIndexSetters(strip));
        Assert.True(children.IndexOf(strip) > children.IndexOf(login));
        foreach (var board in new[] { card, strip })
        {
            Assert.Equal("{Binding BalloonBookings.Reminder}", (string?)board.Attribute("DataContext"));
        }

        Assert.NotNull(PropertyPath(typeof(MainViewModel), "BalloonBookings.Reminder.IsCardVisible"));
    }

    [Fact]
    public void Main_window_code_and_customer_display_know_nothing_about_bookings()
    {
        // 弹窗不拦扫码、不占 Esc；顾客姓名电话绝不上客显。
        foreach (var file in new[]
                 {
                     "MainWindow.xaml.cs",
                     "Views/Windows/CustomerDisplayWindow.xaml",
                     "Views/Screens/CustomerDisplayView.xaml",
                     "ViewModels/CustomerDisplayViewModel.cs"
                 })
        {
            Assert.DoesNotContain("Balloon", File.ReadAllText(PathOf(file)), StringComparison.Ordinal);
        }
    }

    [Theory]
    [MemberData(nameof(ScreenFiles))]
    public void Nothing_can_take_keyboard_focus(string file)
    {
        var root = Load(file);
        foreach (var forbidden in new[] { "TextBox", "PasswordBox", "ComboBox", "ListBox", "ListView", "DataGrid", "KeyBinding", "MouseBinding", "Popup" })
        {
            Assert.Empty(root.Descendants(Presentation + forbidden));
        }

        Assert.DoesNotContain(root.DescendantsAndSelf(), element =>
            element.Attribute("IsDefault") is not null ||
            element.Attribute("IsCancel") is not null ||
            element.Attribute("FocusManager.FocusedElement") is not null);
        var styles = root.Descendants(Presentation + "Style").Concat(SharedStyles()).ToList();
        foreach (var button in root.Descendants(Presentation + "Button"))
        {
            var isDirect = (string?)button.Attribute("Focusable") == "False" && (string?)button.Attribute("IsTabStop") == "False";
            var inline = button.Element(Presentation + "Button.Style")?.Element(Presentation + "Style");
            var style = inline ?? FindStyle((string?)button.Attribute("Style"), styles);
            Assert.True(isDirect || IsUnfocusable(style, styles), $"{file} 的按钮必须 Focusable=False 且 IsTabStop=False: {button}");
        }
    }

    [Theory]
    [MemberData(nameof(ScreenFiles))]
    public void Every_binding_names_a_real_property(string file)
    {
        var types = Screens[file];
        foreach (var attribute in Load(file).DescendantsAndSelf().SelectMany(element => element.Attributes()))
        {
            var match = Regex.Match(attribute.Value, @"^\{(?:Binding|loc:LocKey)\s+(?:Path=)?([A-Za-z_][\w.]*)\s*(?=[,}])");
            if (!match.Success)
            {
                continue;
            }

            var path = match.Groups[1].Value;
            if (attribute.Value.Contains("RelativeSource", StringComparison.Ordinal) ||
                attribute.Value.Contains("ElementName", StringComparison.Ordinal))
            {
                // 绑到别的控件：只有绕回数据的那一种要核对。
                if (!path.StartsWith("DataContext.", StringComparison.Ordinal))
                {
                    continue;
                }

                path = path["DataContext.".Length..];
            }

            Assert.True(
                types.Any(type => PropertyPath(type, path) is not null),
                $"{file}: {attribute.Parent!.Name.LocalName}.{attribute.Name.LocalName} 绑定的 {path} 不存在。");
        }
    }

    [Theory]
    [MemberData(nameof(ScreenFiles))]
    public void Every_static_resource_and_icon_exists(string file)
    {
        var root = Load(file);
        var keys = root.DescendantsAndSelf()
            .Concat(Load("Views/Controls/BalloonBookings/BalloonBookingStyles.xaml").Descendants())
            .Concat(Load("App.xaml").Descendants())
            .Concat(Directory.EnumerateFiles(PathOf("Themes"), "*.xaml", SearchOption.AllDirectories).SelectMany(theme => XDocument.Load(theme).Descendants()))
            .Select(element => (string?)element.Attribute(Xaml + "Key"))
            .OfType<string>()
            .ToHashSet(StringComparer.Ordinal);
        foreach (var attribute in root.DescendantsAndSelf().SelectMany(element => element.Attributes()))
        {
            foreach (Match match in Regex.Matches(attribute.Value, @"\{(?:Static|Dynamic)Resource (\w+)\}"))
            {
                Assert.True(keys.Contains(match.Groups[1].Value), $"{file} 用了不存在的资源 {match.Groups[1].Value}。");
            }

            if (attribute.Name.LocalName == "Kind" && !attribute.Value.StartsWith('{'))
            {
                Assert.True(Enum.TryParse<PackIconKind>(attribute.Value, out _), $"{file} 用了不存在的图标 {attribute.Value}。");
            }
        }
    }

    [Theory]
    [MemberData(nameof(ScreenFiles))]
    public void Colours_follow_the_selected_theme(string file)
    {
        foreach (var element in Load(file).DescendantsAndSelf())
        {
            var values = element.Attributes()
                .Where(attribute => attribute.Name.LocalName is "Background" or "Foreground" or "BorderBrush" or "Fill")
                .Select(attribute => attribute.Value);
            if (element.Name == Presentation + "Setter" &&
                (string?)element.Attribute("Property") is "Background" or "Foreground" or "BorderBrush")
            {
                values = values.Append((string?)element.Attribute("Value") ?? string.Empty);
            }

            foreach (var value in values)
            {
                var isAllowed = value.StartsWith("{DynamicResource Pos", StringComparison.Ordinal) ||
                    value.StartsWith("{TemplateBinding", StringComparison.Ordinal) ||
                    value.StartsWith("{Binding Foreground, RelativeSource", StringComparison.Ordinal) ||
                    value is "Transparent" or "White" ||
                    Regex.IsMatch(value, "^#[0-9A-F]{2}(000000|FFFFFF)$");
                Assert.True(isAllowed, $"{file} 里的颜色必须跟随配色: {value}");
            }
        }
    }

    [Fact]
    public void Done_button_only_forwards_press_and_release()
    {
        var root = Load("Views/Controls/BalloonBookings/BalloonHoldButton.xaml");
        Assert.Empty(root.Descendants(Presentation + "Button"));
        var surface = Assert.Single(root.Elements(Presentation + "Grid"));
        foreach (var press in new[] { "PreviewMouseLeftButtonDown", "TouchDown" })
        {
            Assert.Equal("OnHoldPressed", (string?)surface.Attribute(press));
        }

        foreach (var release in new[] { "PreviewMouseLeftButtonUp", "MouseLeave", "TouchUp", "TouchLeave", "LostTouchCapture" })
        {
            Assert.Equal("OnHoldReleased", (string?)surface.Attribute(release));
        }

        Assert.Equal("False", (string?)surface.Attribute("Stylus.IsPressAndHoldEnabled"));
    }

    [Fact]
    public void Register_page_field_icons_exist()
    {
        // 图标名写在界面逻辑里，不在 XAML 里。
        var source = File.ReadAllText(PathOf("ViewModels/BalloonBookings/BalloonBookingRegisterViewModel.cs"));
        var icons = Regex.Matches(source, @"new BalloonRegisterFieldItem\([\w.]+, ""(\w+)""").Select(match => match.Groups[1].Value).ToList();
        Assert.Equal(4, icons.Count);
        Assert.All(icons, icon => Assert.True(Enum.TryParse<PackIconKind>(icon, out _), icon));
    }

    [Fact]
    public void Texts_exist_in_both_languages_and_none_is_left_over()
    {
        var used = UsedTextKeys();
        Assert.True(used.Count > 100);
        var languages = new[] { "Strings.resx", "Strings.zh-CN.resx" }.Select(DefinedTexts).ToList();
        foreach (var texts in languages)
        {
            Assert.Empty(used.Except(texts.Keys));
            Assert.Empty(texts.Keys.Except(used));
            Assert.All(texts.Values, value => Assert.False(string.IsNullOrWhiteSpace(value)));
        }

        // 两种语言的占位符要一样多，否则切到另一种语言就报格式错误。
        foreach (var (key, english) in languages[0])
        {
            Assert.Equal(Placeholders(english), Placeholders(languages[1][key]));
        }
    }

    [Fact]
    public void Return_page_only_shows_a_line_of_text_fed_by_the_shell()
    {
        var notice = Assert.Single(
            Load("Views/Screens/ReceiptReturnsView.xaml").Descendants(Presentation + "Border"),
            element => (string?)element.Attribute(Xaml + "Name") == "BalloonBookingReturnNotice");
        Assert.Contains("DataContext.BalloonBookings", (string?)notice.Attribute("DataContext"), StringComparison.Ordinal);
        // 没配置时（绑定落空）必须是收起的。
        Assert.Contains("FallbackValue=Collapsed", (string?)notice.Attribute("Visibility"), StringComparison.Ordinal);
        Assert.Empty(notice.Descendants(Presentation + "Button"));
        var bindings = notice.DescendantsAndSelf().Attributes()
            .Where(attribute => attribute.Name.LocalName is "Visibility" or "Text")
            .Select(attribute => Regex.Match(attribute.Value, @"^\{Binding (\w+)").Groups[1].Value)
            .ToList();
        Assert.Equal(["HasReturnNotice", "ReturnNoticeText"], bindings);
        Assert.All(bindings, name => Assert.NotNull(PropertyPath(typeof(BalloonBookingsViewModel), name)));
    }

    private static HashSet<string> UsedTextKeys()
    {
        var used = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in Screens.Keys.Append("Views/Screens/SpecialProductsView.xaml").Append("Views/Screens/PosTerminalView.xaml"))
        {
            foreach (Match match in Regex.Matches(File.ReadAllText(PathOf(file)), @"\{loc:Loc balloonBooking\.([\w.-]+)\}"))
            {
                used.Add(match.Groups[1].Value);
            }
        }

        foreach (var file in Directory.EnumerateFiles(PathOf("ViewModels/BalloonBookings"), "*.cs"))
        {
            // 键都写成字符串常量：小写开头、点分段；拼出来的在下面补。
            foreach (Match match in Regex.Matches(File.ReadAllText(file), "\"([a-z]+[A-Za-z]*(?:\\.[A-Za-z-]+)*)\""))
            {
                used.Add(match.Groups[1].Value);
            }
        }

        used.IntersectWith(DefinedTexts("Strings.resx").Keys.Concat(used.Where(key => key.Contains('.', StringComparison.Ordinal))).ToList());
        used.UnionWith(BalloonBookingCancelReasons.All.Select(reason => $"cancel.reason.{reason}"));
        used.UnionWith(BalloonBookingStatuses.All.Select(status => $"list.empty.{status}"));
        // 主界面的页标题。
        Assert.Contains("\"balloonBooking.title\"", File.ReadAllText(PathOf("ViewModels/MainViewModel.cs")), StringComparison.Ordinal);
        used.Add("title");
        return used;
    }

    private static Dictionary<string, string> DefinedTexts(string resource) =>
        XDocument.Load(PathOf($"Resources/{resource}")).Descendants("data")
            .Where(element => ((string)element.Attribute("name")!).StartsWith("balloonBooking.", StringComparison.Ordinal))
            .ToDictionary(
                element => ((string)element.Attribute("name")!)["balloonBooking.".Length..],
                element => element.Element("value")?.Value ?? string.Empty,
                StringComparer.Ordinal);

    private static IEnumerable<string> Placeholders(string text) =>
        Regex.Matches(text, @"\{\d\}").Select(match => match.Value).Order(StringComparer.Ordinal);

    private static Type? PropertyPath(Type type, string path)
    {
        Type? current = type;
        foreach (var name in path.Split('.'))
        {
            current = current?.GetProperty(name)?.PropertyType;
        }

        return current;
    }

    private static IEnumerable<string?> ZIndexSetters(XElement strip) => strip.Descendants(Presentation + "Setter")
        .Where(setter => (string?)setter.Attribute("Property") == "Panel.ZIndex")
        .Select(setter => (string?)setter.Attribute("Value"));

    private static IEnumerable<XElement> SharedStyles() =>
        Load("Views/Controls/BalloonBookings/BalloonBookingStyles.xaml").Descendants(Presentation + "Style");

    private static XElement? FindStyle(string? reference, IReadOnlyList<XElement> styles)
    {
        var match = Regex.Match(reference ?? string.Empty, @"^\{StaticResource (\w+)\}$");
        return match.Success
            ? styles.FirstOrDefault(style => (string?)style.Attribute(Xaml + "Key") == match.Groups[1].Value)
            : null;
    }

    private static bool IsUnfocusable(XElement? style, IReadOnlyList<XElement> styles)
    {
        if (style is null)
        {
            return false;
        }

        bool Sets(string property) => style.Elements(Presentation + "Setter").Any(setter =>
            (string?)setter.Attribute("Property") == property && (string?)setter.Attribute("Value") == "False");
        return (Sets("Focusable") && Sets("IsTabStop")) ||
            IsUnfocusable(FindStyle((string?)style.Attribute("BasedOn"), styles), styles);
    }

    private static string? AutomationId(XElement element) =>
        (string?)element.Attribute("AutomationProperties.AutomationId");

    private static XElement Load(string file) => XDocument.Load(PathOf(file)).Root!;

    private static string PathOf(string file) =>
        Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", file.Replace('/', Path.DirectorySeparatorChar));

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            if (Path.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, "hb-platform.sln")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
