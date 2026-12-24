using System.Globalization;
using System.Text;

namespace Hbpos.Client.Wpf.Services;

public interface IDailyClosePrintService
{
    Task<ReceiptPrintDocument> BuildDocumentAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default);

    Task<ReceiptPrintResult> PrintAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default);
}

public sealed class DailyClosePrintService(
    IReceiptPrinterSettingsStore settingsStore,
    IReceiptPrinterDriver driver) : IDailyClosePrintService, IDisposable
{
    // 打印机驱动只能串行写入，日结打印和普通小票保持同样的互斥策略。
    private readonly SemaphoreSlim _printLock = new(1, 1);

    public async Task<ReceiptPrintDocument> BuildDocumentAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default)
    {
        var settings = await settingsStore.LoadAsync(cancellationToken);
        // 预览按实际出纸顺序展示日结单与现金单，中间标出切纸位置。
        return DailyCloseTextFormatter.BuildPreview(archive, settings, reason);
    }

    public async Task<ReceiptPrintResult> PrintAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default)
    {
        await _printLock.WaitAsync(cancellationToken);
        try
        {
            var settings = await settingsStore.LoadAsync(cancellationToken);
            var reportResult = await driver.PrintAsync(
                DailyCloseTextFormatter.Build(archive, settings, reason),
                settings,
                cancellationToken);
            if (!reportResult.Succeeded)
            {
                LogPrintFailure(archive, reason, "report", reportResult.Message);
                return new ReceiptPrintResult(false, reportResult.Message);
            }

            // 驱动每打完一张都会切纸；现金单单独出一张，方便随现金一起封存交接。
            var cashSlipResult = await driver.PrintAsync(
                DailyCloseTextFormatter.BuildCashSlip(archive, settings, reason),
                settings,
                cancellationToken);
            if (!cashSlipResult.Succeeded)
            {
                LogPrintFailure(archive, reason, "cash-slip", cashSlipResult.Message);
            }

            return cashSlipResult.Succeeded
                ? new ReceiptPrintResult(true, "Daily close report and cash slip printed.")
                : new ReceiptPrintResult(false, $"Daily close report printed, but the cash slip failed: {cashSlipResult.Message}");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogPrintFailure(archive, reason, "exception", ex.Message, ex);
            return new ReceiptPrintResult(false, ex.Message);
        }
        finally
        {
            _printLock.Release();
        }
    }

    /// <summary>
    /// 日结单打印失败进中心日志：保存日结时随带的打印失败没有单独审计，重打失败虽有审计却不带存档与是哪一张失败。
    /// 驱动层另有一条 Printer 日志给出卡住的步骤和 SDK 返回码，两条按时间对照即可。
    /// </summary>
    private static void LogPrintFailure(
        DailyCloseArchive archive,
        ReceiptPrintReason reason,
        string part,
        string error,
        Exception? exception = null)
    {
        var businessDate = archive.Report.BusinessDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var dailyCloseGuid = archive.DailyCloseGuid.ToString("D");
        var message =
            $"daily close print failed part={part} reason={reason} archive={dailyCloseGuid} businessDate={businessDate}";
        var context = new ApplicationLogContext(
            Properties: new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase)
            {
                ["part"] = part,
                ["reason"] = reason.ToString(),
                ["dailyCloseGuid"] = dailyCloseGuid,
                ["businessDate"] = businessDate,
                ["error"] = error
            });
        if (exception is null)
        {
            ConsoleLog.WriteWarning("DailyClosePrint", message, context);
        }
        else
        {
            ConsoleLog.WriteError("DailyClosePrint", message, context, exception);
        }
    }

    public void Dispose()
    {
        _printLock.Dispose();
    }
}

public sealed class NoopDailyClosePrintService : IDailyClosePrintService
{
    public static NoopDailyClosePrintService Instance { get; } = new();

    private NoopDailyClosePrintService()
    {
    }

    public Task<ReceiptPrintDocument> BuildDocumentAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default)
    {
        return Task.FromResult(DailyCloseTextFormatter.BuildPreview(archive, ReceiptPrinterSettings.Default, reason));
    }

    public Task<ReceiptPrintResult> PrintAsync(
        DailyCloseArchive archive,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        CancellationToken cancellationToken = default)
    {
        return Task.FromResult(new ReceiptPrintResult(false, "Daily close printer is not configured."));
    }
}

public static class DailyCloseTextFormatter
{
    private const int LineWidth = 42;
    private const int PaymentLabelWidth = 14;
    private const int AmountColumnWidth = 9;
    // 中文注释：日结条码与销售小票条码同一组参数（3 点模块宽、80 点高）：8 位 Code128 约 429 点，80mm 纸（576 点）放得下；
    // 放不下或打印机不支持时，驱动按「原生条码 → 位图 → 文字单号」三级降级，不会因条码打不出而整张单失败。
    internal const int ArchiveBarcodeModuleWidth = 3;
    internal const int ArchiveBarcodeHeight = 80;
    public const string CutMarker = "- - - - - - - - CUT - - - - - - - -";

    public static ReceiptPrintDocument Build(
        DailyCloseArchive archive,
        ReceiptPrinterSettings settings,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        DateTimeOffset? printTime = null)
    {
        var report = archive.Report;
        var printedAt = (printTime ?? DateTimeOffset.Now).ToLocalTime();
        var builder = new DailyCloseDocumentBuilder();
        AppendStoreHeader(builder, settings, report.StoreCode);

        builder.Blank();
        builder.Text(GetTitle(reason), ReceiptPrintAlignment.Center, isEmphasized: true);
        AppendBusinessDate(builder, archive);
        AppendArchiveIdentity(builder, archive, settings);
        builder.Text($"Print Time: {printedAt:yyyy-MM-dd HH:mm:ss}");
        builder.Separator();
        builder.Text(FitPaymentHeader());
        builder.Separator();

        foreach (var payment in report.PaymentSummaries)
        {
            builder.Text(FitPaymentColumns(
                payment.MethodLabel,
                payment.SalesAmount,
                payment.RefundAmount,
                payment.NetAmount));
        }

        if (report.HasInstallmentPayments)
        {
            // 分期（Lay-by）收款不属于销售订单，单列：Sales 列是收到的定金和续付，Refund 列是取消分期的退款。
            builder.Separator();
            builder.Text(FitTwoColumns("Lay-by Payments", report.InstallmentPaymentCount.ToString(CultureInfo.InvariantCulture)));
            foreach (var payment in report.InstallmentPayments)
            {
                builder.Text(FitPaymentColumns(
                    $"LB {payment.MethodLabel}",
                    payment.SalesAmount,
                    payment.RefundAmount,
                    payment.NetAmount));
            }

            builder.Text(FitTwoColumns("Lay-by Net", Money(report.InstallmentNetAmount)), isEmphasized: true);
        }

        builder.Separator();
        builder.Text(FitTwoColumns("Orders", report.OrderCount.ToString(CultureInfo.InvariantCulture)));
        builder.Text(FitTwoColumns("Sales Amount", Money(report.SalesAmount)));
        builder.Text(FitTwoColumns("Refund Amount", Money(report.RefundAmount)));
        builder.Text(FitTwoColumns("Return Qty", report.ReturnQuantity.ToString("0.##", CultureInfo.InvariantCulture)));
        builder.Text(FitTwoColumns("Net Amount", Money(report.NetAmount)), isEmphasized: true);
        builder.Separator();
        // 现金进位（5 分进位）单独一行：Cash 行是订单精确金额，Cash Expected = Cash 净额 + 分期现金净额 + 进位。
        builder.Text(FitTwoColumns("Cash Rounding", SignedMoney(report.CashRoundingAmount)));
        // 收银端现金存入 / 取出（冲正已抵消）：没有时整段不打，旧格式不变。
        var movements = report.CashMovementTotals;
        if (movements.HasAny)
        {
            builder.Text(FitTwoColumns("Cash In", SignedMoney(movements.CashIn)));
            AppendMovementDetail(builder, "  Change top-up", movements.ChangeTopUp);
            AppendMovementDetail(builder, "  Other cash in", movements.OtherIn);
            builder.Text(FitTwoColumns("Cash Out", SignedMoney(-movements.CashOut)));
            AppendMovementDetail(builder, "  Safe drop", movements.SafeDrop);
            AppendMovementDetail(builder, "  Paid out", movements.PaidOut);
        }

        builder.Text(FitTwoColumns("Cash Expected", Money(report.ExpectedCashAmount)));
        builder.Text(FitTwoColumns("Cash Counted", Money(archive.CountedCashAmount)), isEmphasized: true);
        builder.Text(FitTwoColumns("Cash Difference", SignedMoney(archive.CashDifference)), isEmphasized: true);

        AppendCashGroup(builder, "Notes", NormalizeCashGroup(archive.CashCounts, CashDenominationKind.Note), archive.NoteSubtotal);
        AppendCashGroup(builder, "Coins", NormalizeCashGroup(archive.CashCounts, CashDenominationKind.Coin), archive.CoinSubtotal);

        builder.Separator();
        builder.Text("END OF REPORT", ReceiptPrintAlignment.Center);
        builder.Blank();

        return builder.Build();
    }

    /// <summary>
    /// 现金单：点钞明细，加应有 / 实点 / 长短款三行对账，单独出纸后随现金封存交接；不含销售汇总。
    /// </summary>
    public static ReceiptPrintDocument BuildCashSlip(
        DailyCloseArchive archive,
        ReceiptPrinterSettings settings,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual)
    {
        var builder = new DailyCloseDocumentBuilder();
        AppendStoreHeader(builder, settings, archive.Report.StoreCode);
        builder.Blank();
        builder.Text(GetCashSlipTitle(reason), ReceiptPrintAlignment.Center, isEmphasized: true);
        AppendBusinessDate(builder, archive);
        AppendArchiveIdentity(builder, archive, settings);

        AppendCashGroup(builder, "Notes", NormalizeCashGroup(archive.CashCounts, CashDenominationKind.Note), archive.NoteSubtotal);
        AppendCashGroup(builder, "Coins", NormalizeCashGroup(archive.CashCounts, CashDenominationKind.Coin), archive.CoinSubtotal);

        builder.Separator();
        builder.Text(FitTwoColumns("Cash Expected", Money(archive.Report.ExpectedCashAmount)));
        builder.Text(FitTwoColumns("Cash Counted", Money(archive.CountedCashAmount)), isEmphasized: true);
        // 差额直接取存档值，与日结单同源；平账也照印 $0.00（不带正号），说明已经对过账。
        builder.Text(
            FitTwoColumns(
                GetCashDifferenceLabel(archive.CashDifference),
                archive.CashDifference == 0m ? Money(0m) : SignedMoney(archive.CashDifference)),
            isEmphasized: true);
        builder.Separator();
        builder.Text("KEEP THIS SLIP", ReceiptPrintAlignment.Center, isEmphasized: true);
        builder.Text("WITH THE CASH", ReceiptPrintAlignment.Center, isEmphasized: true);
        builder.Blank();
        builder.Text("Counted by: ______________________");
        builder.Blank();
        builder.Text("Checked by: ______________________");
        builder.Blank();

        return builder.Build();
    }

    /// <summary>
    /// 预览：日结单 + 切纸标记 + 现金单，与实际出纸顺序一致。
    /// </summary>
    public static ReceiptPrintDocument BuildPreview(
        DailyCloseArchive archive,
        ReceiptPrinterSettings settings,
        ReceiptPrintReason reason = ReceiptPrintReason.Manual,
        DateTimeOffset? printTime = null)
    {
        var report = Build(archive, settings, reason, printTime);
        var cashSlip = BuildCashSlip(archive, settings, reason);
        var cut = new ReceiptPrintElement(ReceiptPrintElementKind.Text, CutMarker, ReceiptPrintAlignment.Center);
        var cutRow = new ReceiptPreviewRow(ReceiptPreviewRowKind.Text, CutMarker, ReceiptPrintAlignment.Center);
        return new ReceiptPrintDocument(
            [.. report.Elements, cut, .. cashSlip.Elements],
            [.. report.PreviewRows, cutRow, .. cashSlip.PreviewRows]);
    }

    private static void AppendStoreHeader(
        DailyCloseDocumentBuilder builder,
        ReceiptPrinterSettings settings,
        string storeCode)
    {
        var headerName = FirstNonBlank(settings.BrandName, settings.StoreName, storeCode);
        builder.Text(headerName, ReceiptPrintAlignment.Center, isEmphasized: true);
        if (!string.IsNullOrWhiteSpace(settings.StoreName) &&
            !string.Equals(settings.StoreName.Trim(), headerName, StringComparison.OrdinalIgnoreCase))
        {
            builder.Text(settings.StoreName.Trim(), ReceiptPrintAlignment.Center);
        }

        foreach (var addressLine in WrapByWord(settings.StoreAddress, 35))
        {
            builder.Text(addressLine, ReceiptPrintAlignment.Center);
        }

        if (!string.IsNullOrWhiteSpace(settings.StorePhone))
        {
            builder.Text($"Tel: {settings.StorePhone.Trim()}", ReceiptPrintAlignment.Center);
        }

        if (!string.IsNullOrWhiteSpace(settings.Abn))
        {
            builder.Text($"ABN: {settings.Abn.Trim()}", ReceiptPrintAlignment.Center);
        }
    }

    /// <summary>
    /// 营业日期单独成块并加粗；保存当天与营业日期不一致时追加核对提示（如隔夜未重启按旧日期日结）。
    /// </summary>
    private static void AppendBusinessDate(DailyCloseDocumentBuilder builder, DailyCloseArchive archive)
    {
        var businessDate = archive.Report.BusinessDate.Date;
        var savedDate = archive.SavedAt.ToLocalTime().Date;

        builder.Separator();
        builder.Text("BUSINESS DATE", ReceiptPrintAlignment.Center);
        builder.Text(FormatBusinessDate(businessDate), ReceiptPrintAlignment.Center, isEmphasized: true);
        if (savedDate != businessDate)
        {
            builder.Text("** CHECK DATE **", ReceiptPrintAlignment.Center, isEmphasized: true);
            builder.Text(
                string.Create(CultureInfo.InvariantCulture, $"Saved on {savedDate:yyyy-MM-dd}, not the business date"),
                ReceiptPrintAlignment.Center);
        }

        builder.Separator();
    }

    private static void AppendArchiveIdentity(
        DailyCloseDocumentBuilder builder,
        DailyCloseArchive archive,
        ReceiptPrinterSettings settings)
    {
        var report = archive.Report;
        builder.Text($"Archive: {archive.ShortArchiveId}");
        // 中文注释：Archive 文字行保留（条码降级为文字时仍能看到单号），其下紧跟一维条码，内容就是同一个 8 位短码
        // （日结 GUID 去横杠前 8 位，与 Web 后台 #XXXXXXXX 同口径）；日结单与现金单共用本方法，所以两张纸都带条码，
        // 重打使用同一个 DailyCloseGuid，条码不变。条码下方的可读码由打印机原生印出（与销售小票一致）。
        builder.Barcode(archive.ShortArchiveId, ArchiveBarcodeModuleWidth, ArchiveBarcodeHeight);
        // 中文注释：门店名称与代码共用显示规则，并按纸宽换行，保证手动打印和重打预览一致。
        foreach (var storeLine in WrapByWord(
                     $"Store: {FormatStoreDisplay(settings.StoreName, report.StoreCode)}",
                     LineWidth))
        {
            builder.Text(storeLine);
        }

        builder.Text($"Terminal: {Fallback(report.DeviceCode)}");
        // 中文注释：与客户小票同一规则，不印员工全名；日结存档只有全名，查不到本机员工时按原文打印。
        builder.Text($"Cashier: {Fallback(ReceiptStaffDirectory.Shared.ResolveDisplayName(report.CashierName))}");
        builder.Text($"Saved: {archive.SavedAt.ToLocalTime():yyyy-MM-dd HH:mm:ss}");
    }

    public static string FormatBusinessDate(DateTime businessDate)
    {
        return businessDate.ToString("yyyy-MM-dd ddd", CultureInfo.InvariantCulture).ToUpperInvariant();
    }

    private static void AppendCashGroup(
        DailyCloseDocumentBuilder builder,
        string title,
        IReadOnlyList<CashDenominationCount> counts,
        decimal subtotal)
    {
        builder.Separator();
        builder.Text(title, ReceiptPrintAlignment.Center, isEmphasized: true);
        foreach (var count in counts.OrderByDescending(count => count.Value))
        {
            builder.Text(FitDenominationColumns(count.Label, count.Quantity, count.Amount));
        }

        builder.Text(FitTwoColumns($"{title} Total", Money(subtotal)));
    }

    private static IReadOnlyList<CashDenominationCount> NormalizeCashGroup(
        IReadOnlyList<CashDenominationCount> counts,
        CashDenominationKind kind)
    {
        return DailyCloseService.AustralianDenominations
            .Where(denomination => denomination.Kind == kind)
            .Select(denomination =>
            {
                var count = counts.FirstOrDefault(item => item.Kind == denomination.Kind && item.Value == denomination.Value);
                return count ?? new CashDenominationCount(denomination.Value, denomination.Label, denomination.Kind, 0);
            })
            .ToList();
    }

    private static string GetTitle(ReceiptPrintReason reason)
    {
        return reason switch
        {
            ReceiptPrintReason.Reprint => "==== DAILY CLOSE REPRINT ====",
            ReceiptPrintReason.Test => "==== DAILY CLOSE TEST ====",
            _ => "==== DAILY CLOSE ===="
        };
    }

    private static void AppendMovementDetail(DailyCloseDocumentBuilder builder, string label, decimal amount)
    {
        if (amount != 0m)
        {
            builder.Text(FitTwoColumns(label, Money(amount)));
        }
    }

    /// <summary>
    /// 长短款标签：负为短款、正为长款、0 为平账。热敏纸没有颜色，靠文字加正负号区分。
    /// </summary>
    private static string GetCashDifferenceLabel(decimal cashDifference)
    {
        return cashDifference switch
        {
            < 0m => "CASH SHORT",
            > 0m => "CASH OVER",
            _ => "CASH BALANCED"
        };
    }

    private static string GetCashSlipTitle(ReceiptPrintReason reason)
    {
        return reason switch
        {
            ReceiptPrintReason.Reprint => "==== CASH COUNT REPRINT ====",
            ReceiptPrintReason.Test => "==== CASH COUNT TEST ====",
            _ => "==== CASH COUNT ===="
        };
    }

    private static string FitPaymentHeader()
    {
        return FitColumns("Payment", "Sales", "Refund", "Net");
    }

    private static string FitPaymentColumns(string method, decimal sales, decimal refund, decimal net)
    {
        return FitColumns(method, Money(sales), Money(refund), Money(net));
    }

    private static string FitColumns(string first, string second, string third, string fourth)
    {
        return TrimTo(first, PaymentLabelWidth).PadRight(PaymentLabelWidth) +
            TrimTo(second, AmountColumnWidth).PadLeft(AmountColumnWidth) +
            TrimTo(third, AmountColumnWidth).PadLeft(AmountColumnWidth) +
            TrimTo(fourth, AmountColumnWidth + 1).PadLeft(AmountColumnWidth + 1);
    }

    private static string FitDenominationColumns(string label, int quantity, decimal amount)
    {
        var quantityText = $"x{quantity.ToString(CultureInfo.InvariantCulture)}";
        return TrimTo(label, 18).PadRight(18) +
            TrimTo(quantityText, 6).PadLeft(6) +
            Money(amount).PadLeft(18);
    }

    private static string FitTwoColumns(string left, string right)
    {
        left = TrimTo(left, 18);
        right = TrimTo(right, 20);
        return left + new string(' ', Math.Max(1, LineWidth - left.Length - right.Length)) + right;
    }

    private static string FirstNonBlank(params string[] values)
    {
        return values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? string.Empty;
    }

    private static string FormatStoreDisplay(string? storeName, string? storeCode)
    {
        var name = storeName?.Trim() ?? string.Empty;
        var code = storeCode?.Trim() ?? string.Empty;
        if (name.Length == 0)
        {
            return code.Length == 0 ? "-" : code;
        }

        if (code.Length == 0)
        {
            return name;
        }

        return string.Equals(name, code, StringComparison.OrdinalIgnoreCase)
            ? code
            : $"{name} ({code})";
    }

    private static string Fallback(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ? "-" : value.Trim();
    }

    // 金额格式与日结页面共用 DailyCloseMoneyFormat，两处符号写法必须一致。
    private static string Money(decimal amount) => DailyCloseMoneyFormat.Money(amount);

    private static string SignedMoney(decimal amount)
    {
        return DailyCloseMoneyFormat.SignedMoney(amount);
    }

    private static string TrimTo(string value, int maxChars)
    {
        if (string.IsNullOrEmpty(value) || value.Length <= maxChars)
        {
            return value;
        }

        return maxChars <= 3 ? value[..maxChars] : value[..(maxChars - 3)] + "...";
    }

    private static IReadOnlyList<string> WrapByWord(string? text, int maxChars)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return [];
        }

        var lines = new List<string>();
        foreach (var paragraph in text.Replace("\r\n", "\n").Split('\n'))
        {
            var words = paragraph.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            var current = new StringBuilder();
            foreach (var word in words)
            {
                if (word.Length > maxChars)
                {
                    if (current.Length > 0)
                    {
                        lines.Add(current.ToString());
                        current.Clear();
                    }

                    for (var index = 0; index < word.Length; index += maxChars)
                    {
                        lines.Add(word.Substring(index, Math.Min(maxChars, word.Length - index)));
                    }

                    continue;
                }

                var nextLength = current.Length == 0 ? word.Length : current.Length + 1 + word.Length;
                if (nextLength > maxChars)
                {
                    lines.Add(current.ToString());
                    current.Clear();
                }

                if (current.Length > 0)
                {
                    current.Append(' ');
                }

                current.Append(word);
            }

            if (current.Length > 0)
            {
                lines.Add(current.ToString());
            }
        }

        return lines;
    }

    private sealed class DailyCloseDocumentBuilder
    {
        private readonly List<ReceiptPrintElement> _elements = [];
        private readonly List<ReceiptPreviewRow> _previewRows = [];

        public void Text(
            string text,
            ReceiptPrintAlignment alignment = ReceiptPrintAlignment.Left,
            bool isEmphasized = false)
        {
            var normalized = text ?? string.Empty;
            _elements.Add(new ReceiptPrintElement(ReceiptPrintElementKind.Text, normalized, alignment, isEmphasized));
            _previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Text, normalized, alignment, isEmphasized));
        }

        public void Blank()
        {
            Text(string.Empty);
        }

        public void Separator()
        {
            var text = new string('-', LineWidth);
            _elements.Add(new ReceiptPrintElement(ReceiptPrintElementKind.Separator, text));
            _previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Separator, text));
        }

        // 中文注释：与销售小票的 ReceiptDocumentBuilder.Barcode 同构：元素居中，预览行写成 "BARCODE <内容>"。
        public void Barcode(string text, int moduleWidth, int height)
        {
            _elements.Add(new ReceiptPrintElement(
                ReceiptPrintElementKind.Barcode,
                text,
                ReceiptPrintAlignment.Center,
                BarcodeModuleWidth: moduleWidth,
                BarcodeHeight: height));
            _previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Barcode, $"BARCODE {text}", ReceiptPrintAlignment.Center));
        }

        public ReceiptPrintDocument Build()
        {
            return new ReceiptPrintDocument(_elements, _previewRows);
        }
    }
}
