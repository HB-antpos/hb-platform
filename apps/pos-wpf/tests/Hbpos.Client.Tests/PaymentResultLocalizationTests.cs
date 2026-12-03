using System.IO;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Documents;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Tests;

/// <summary>
/// 支付结果弹窗（成功卡片、刷卡失败弹窗、客显小票二维码）里的文字必须跟随语言切换，
/// 不能出现同一张卡片中英混排。
/// </summary>
[Collection(WpfViewLifecycleTestCollection.Name)]
public sealed class PaymentResultLocalizationTests(PaymentViewRuntimeStaTestHost host)
{
    [Fact]
    public Task Key_bound_text_is_retranslated_when_the_language_changes() => host.RunAsync(_ =>
    {
        var localization = UseCulture("zh-CN");
        try
        {
            var text = new TextBlock { DataContext = new KeyProbe("success.card.noChange") };
            // Run.Text 默认是双向绑定，卡片里的支付方式明细就写在 Run 上，一起覆盖。
            var run = new Run { DataContext = new KeyProbe("success.card.cashReceived") };
            BindingOperations.SetBinding(text, TextBlock.TextProperty, LocKeyExtension.CreateBinding(nameof(KeyProbe.TitleKey)));
            BindingOperations.SetBinding(run, Run.TextProperty, LocKeyExtension.CreateBinding(nameof(KeyProbe.TitleKey)));
            PumpDispatcher();
            Assert.Equal("无需找零", text.Text);
            Assert.Equal("实收现金", run.Text);

            localization.SetCulture("en-US");
            PumpDispatcher();

            Assert.Equal("No change", text.Text);
            Assert.Equal("Cash received", run.Text);
        }
        finally
        {
            localization.SetCulture("en-US");
        }

        return Task.CompletedTask;
    });

    [Fact]
    public Task Success_card_date_follows_the_current_language() => host.RunAsync(_ =>
    {
        var localization = UseCulture("zh-CN");
        try
        {
            var sale = new PaymentSuccessViewModel
            {
                SoldAt = new DateTimeOffset(new DateTime(2026, 12, 3, 23, 31, 0, DateTimeKind.Local))
            };
            var changed = new List<string?>();
            sale.PropertyChanged += (_, args) => changed.Add(args.PropertyName);
            Assert.Equal("2026年12月3日 23:31", sale.SoldAtDisplay);

            localization.SetCulture("en-US");
            sale.RefreshLocalizedText();

            Assert.Equal("Dec 03, 2026 23:31", sale.SoldAtDisplay);
            Assert.Contains(nameof(PaymentSuccessViewModel.SoldAtDisplay), changed);
        }
        finally
        {
            localization.SetCulture("en-US");
        }

        return Task.CompletedTask;
    });

    // 这几处视图若退回单值转换器，切换语言后文字又会停在旧语言。
    [Theory]
    [InlineData("MainWindow.xaml")]
    [InlineData("Views/Screens/PosTerminalView.xaml")]
    [InlineData("Views/Screens/PaymentView.xaml")]
    [InlineData("Views/Screens/CustomerDisplayView.xaml")]
    public void Payment_result_views_bind_resource_keys_through_the_culture_aware_extension(string relativePath)
    {
        var xaml = File.ReadAllText(Path.Combine(
            [FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", .. relativePath.Split('/')]));

        Assert.DoesNotContain("Converter={StaticResource LocalizationKeyConverter}", xaml);
        Assert.Contains("{loc:LocKey ", xaml);
    }

    private static LocalizationService UseCulture(string cultureName)
    {
        var localization = new LocalizationService();
        localization.SetCulture(cultureName);
        LocalizationResourceProvider.Instance.Configure(localization);
        return localization;
    }

    private static void PumpDispatcher() =>
        Dispatcher.CurrentDispatcher.Invoke(static () => { }, DispatcherPriority.ApplicationIdle);

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            // worktree 里 .git 是文件，主检出里是目录。
            if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, ".git")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("找不到仓库根目录。");
    }

    public sealed record KeyProbe(string TitleKey);
}
