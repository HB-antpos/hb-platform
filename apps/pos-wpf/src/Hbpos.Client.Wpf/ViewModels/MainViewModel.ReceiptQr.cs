using System.Windows.Threading;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 客显小票二维码：成功卡片上的「显示 / 隐藏小票二维码」按钮与客显画面之间的接线。
/// 交互是「点击才显示」——不点按钮，客显与原来完全一样。收起的时机有五个：
/// 再点一次、成功卡片收起（下一单开始 / 点关闭）、显示满 60 秒、客显被关闭、开关被关掉。
/// </summary>
public sealed partial class MainViewModel
{
    /// <summary>二维码最多显示这么久：顾客扫码只要几秒，超时后把客显还给广告，也避免上一位顾客的小票一直亮着。</summary>
    private static readonly TimeSpan ReceiptQrDisplayDuration = TimeSpan.FromSeconds(60);

    private IReceiptShareLinkService? _receiptShareLinks;
    private DispatcherTimer? _receiptQrTimer;

    /// <summary>注入小票链接服务并挂上成功卡片的事件；与 ConfigurePosSettings 一样由组合根在创建后调用。</summary>
    public void ConfigureReceiptShareLinks(IReceiptShareLinkService service)
    {
        _receiptShareLinks = service;
        PaymentSuccess.ToggleReceiptQrRequested += OnPaymentSuccessToggleReceiptQrRequested;
        PaymentSuccess.HideReceiptQrRequested += OnPaymentSuccessHideReceiptQrRequested;
        if (_posSettingsService is { } posSettings)
        {
            // 开关可能被总部下发或在设置页改掉：按钮要跟着出现 / 消失。
            posSettings.Changed += OnPosSettingsChangedForReceiptQr;
        }

        RefreshReceiptQrAvailability();
    }

    private void DisposeReceiptQr()
    {
        PaymentSuccess.ToggleReceiptQrRequested -= OnPaymentSuccessToggleReceiptQrRequested;
        PaymentSuccess.HideReceiptQrRequested -= OnPaymentSuccessHideReceiptQrRequested;
        if (_posSettingsService is { } posSettings)
        {
            posSettings.Changed -= OnPosSettingsChangedForReceiptQr;
        }

        StopReceiptQrTimer();
    }

    // 设置变化事件来自线程池：成功卡片的绑定属性与客显只能在 UI 线程改，先切回去。
    private void OnPosSettingsChangedForReceiptQr(object? sender, EventArgs e)
    {
        var dispatcher = _uiDispatcher;
        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            _ = dispatcher.InvokeAsync(RefreshReceiptQrAvailability, DispatcherPriority.Background);
            return;
        }

        RefreshReceiptQrAvailability();
    }

    /// <summary>
    /// 按「开关是否开」「客显是否开着」刷新成功卡片上的按钮状态；任何一个条件不再满足时，把还亮着的二维码收起。
    /// </summary>
    private void RefreshReceiptQrAvailability()
    {
        if (IsLifetimeEnding)
        {
            return;
        }

        var enabled = _receiptShareLinks?.IsEnabled == true;
        var displayOpen = CustomerDisplayWindowMode != CustomerDisplayWindowMode.Closed;
        PaymentSuccess.IsReceiptQrButtonVisible = enabled;
        PaymentSuccess.IsCustomerDisplayAvailable = displayOpen;
        if (!enabled || !displayOpen)
        {
            HideReceiptQr();
        }
    }

    private void OnPaymentSuccessToggleReceiptQrRequested(object? sender, EventArgs e)
    {
        if (PaymentSuccess.IsReceiptQrShowing)
        {
            HideReceiptQr();
            return;
        }

        _ = ShowReceiptQrAsync();
    }

    private void OnPaymentSuccessHideReceiptQrRequested(object? sender, EventArgs e) => HideReceiptQr();

    private async Task ShowReceiptQrAsync()
    {
        try
        {
            if (_receiptShareLinks is not { IsEnabled: true } links
                || PaymentSuccess.TransactionId is not { } orderGuid
                || CustomerDisplayWindowMode == CustomerDisplayWindowMode.Closed)
            {
                return;
            }

            var url = await links.TryCreateUrlAsync(orderGuid);
            // 等链接期间收银员可能已经扫了下一件（成功卡片换了单或收起了）：这时不能再把旧单亮到客显上。
            if (IsLifetimeEnding
                || PaymentSuccess.TransactionId != orderGuid
                || !_cart.IsEmpty
                || CustomerDisplayWindowMode == CustomerDisplayWindowMode.Closed)
            {
                return;
            }

            if (url is null)
            {
                PaymentSuccess.IsReceiptQrFailed = true;
                return;
            }

            PaymentSuccess.IsReceiptQrFailed = false;
            _customerDisplayShellController.ShowReceiptQr(CreateCustomerDisplayReceiptQr(PaymentSuccess, url));
            PaymentSuccess.IsReceiptQrShowing = true;
            StartReceiptQrTimer();

            // 顾客马上就要扫码：订单若还在等 15 秒一次（夜间 5 分钟一次）的自动上传，这里先推一把，
            // 否则顾客打开链接时服务器上还没有这张单。上传本身按订单号幂等，与定时上传撞上也只会多一次空转。
            _ = KickOrderUploadForReceiptQrAsync();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 二维码只是附加功能：任何异常都不能冒到收银主流程，记日志并让按钮回到可再点的状态。
            ConsoleLog.Write("ReceiptShare", $"show receipt qr failed error={ex.GetType().Name}: {ex.Message}");
            PaymentSuccess.IsReceiptQrFailed = true;
            HideReceiptQr();
        }
    }

    private void HideReceiptQr()
    {
        StopReceiptQrTimer();
        PaymentSuccess.IsReceiptQrShowing = false;
        if (_customerDisplayShellController.IsReceiptQrShowing)
        {
            _customerDisplayShellController.HideReceiptQr();
        }
    }

    private async Task KickOrderUploadForReceiptQrAsync()
    {
        try
        {
            await TryAutoRetryPendingOrdersAsync(CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 推不动（离线等）没关系：定时上传会接着做，顾客页面也会自动重试并提示稍后再看。
            ConsoleLog.Write("ReceiptShare", $"upload kick skipped error={ex.GetType().Name}");
        }
    }

    private void StartReceiptQrTimer()
    {
        StopReceiptQrTimer();
        var timer = new DispatcherTimer(DispatcherPriority.Background, _uiDispatcher ?? Dispatcher.CurrentDispatcher)
        {
            Interval = ReceiptQrDisplayDuration
        };
        timer.Tick += OnReceiptQrTimerTick;
        _receiptQrTimer = timer;
        timer.Start();
    }

    private void StopReceiptQrTimer()
    {
        if (_receiptQrTimer is not { } timer)
        {
            return;
        }

        timer.Stop();
        timer.Tick -= OnReceiptQrTimerTick;
        _receiptQrTimer = null;
    }

    private void OnReceiptQrTimerTick(object? sender, EventArgs e) => HideReceiptQr();

    /// <summary>
    /// 把成功卡片上的这张已完成订单转成客显要展示的内容。购物车此时已经清空，商品行只能取自订单本身。
    /// </summary>
    internal static CustomerDisplayReceiptQr CreateCustomerDisplayReceiptQr(PaymentSuccessViewModel sale, string url)
    {
        var lines = sale.ReceiptLines
            .Select(line =>
            {
                var grossAmount = line.ActualAmount + line.DiscountAmount;
                var hasDiscount = line.DiscountAmount > 0m && grossAmount > 0m;
                return new CustomerDisplayLine(
                    line.DisplayName,
                    line.LookupCode,
                    line.Quantity,
                    line.UnitPrice,
                    line.ActualAmount)
                {
                    ItemNumber = line.ItemNumber,
                    ProductImage = line.ProductImage,
                    GrossAmount = grossAmount,
                    HasDiscount = hasDiscount,
                    // 与购物车行同一种写法：-20%。四舍五入到整数百分比，只用于展示。
                    DiscountRateText = hasDiscount
                        ? $"-{decimal.Round(line.DiscountAmount / grossAmount * 100m, 0, MidpointRounding.AwayFromZero):0}%"
                        : string.Empty
                };
            })
            .ToList();
        var savings = sale.DiscountTotal;
        return new CustomerDisplayReceiptQr(
            url,
            sale.TransactionIdDisplay,
            lines,
            // 客显的「应付」= 折前合计 − 优惠；这里反推折前合计，保证客显上的实付金额与成功卡片一致。
            Subtotal: sale.TotalAmountPaid + savings,
            SavingsAmount: savings,
            ChangeAmount: sale.IsCashChangeVisible ? sale.ChangeAmount : null,
            IsRefund: sale.CardSummary.IsRefund);
    }
}
