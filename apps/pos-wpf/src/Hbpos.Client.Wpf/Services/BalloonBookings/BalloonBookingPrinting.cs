using System.Text;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

public interface IBalloonBookingPrintService
{
    /// <summary>打印两联（顾客联、留店联）。不抛异常；失败不影响已经存好的预定。</summary>
    /// <param name="soldAt">原订单的付款时间；不知道就传 null，不印。</param>
    Task<bool> PrintAsync(
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        CancellationToken cancellationToken = default);
}

public sealed class BalloonBookingPrintService(
    IReceiptPrinterSettingsStore settingsStore,
    IReceiptPrinterDriver driver) : IBalloonBookingPrintService
{
    public async Task<bool> PrintAsync(
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var settings = await settingsStore.LoadAsync(cancellationToken).ConfigureAwait(false);
            var document = BalloonBookingSlipFormatter.Build(booking, soldAt, isReprint, settings);
            var result = await driver.PrintAsync(document, settings, cancellationToken).ConfigureAwait(false);
            return result.Succeeded;
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("BalloonBooking", $"print failed id={booking.BookingGuid:D} error={ex.GetType().Name}");
            return false;
        }
    }
}

/// <summary>
/// 充气预定单（英文，80mm 42 列）：第 1 联给顾客，第 2 联留店贴在气球上。
/// 取货时间在两联上都是双倍字号，留店联的姓名、电话也放大。
/// 两联放在一个打印任务里，中间切一刀：不会出现只打出一联就被别的小票插队。
/// 这张不是税务小票，底部写明 NOT A TAX INVOICE。
/// </summary>
public static class BalloonBookingSlipFormatter
{
    private const int LineWidth = 42;
    // 双倍宽：一行只放得下一半的字。
    private const int LargeLineWidth = LineWidth / 2;
    private const int LabelWidth = 8;
    // 与销售小票的单号条码一致：3 点宽、80 点高，扫码枪读取更稳。
    private const int BarcodeModuleWidth = 3;
    private const int BarcodeHeight = 80;

    public static ReceiptPrintDocument Build(
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        ReceiptPrinterSettings settings)
    {
        var slip = new Slip();
        AppendCopy(slip, booking, soldAt, isReprint, settings, isCustomerCopy: true);
        slip.Cut();
        AppendCopy(slip, booking, soldAt, isReprint, settings, isCustomerCopy: false);
        return new ReceiptPrintDocument(slip.Elements, slip.PreviewRows);
    }

    private static void AppendCopy(
        Slip slip,
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        ReceiptPrinterSettings settings,
        bool isCustomerCopy)
    {
        var zone = booking.TimeZoneId;
        var brand = Clean(settings.BrandName);
        var store = Clean(settings.StoreName);
        slip.Center(brand.Length > 0 ? brand : store, emphasized: true);
        // 抬头是品牌时再补一行店名，看得出是哪家店（两个一样就不重复）。
        if (brand.Length > 0 && store.Length > 0 && !string.Equals(brand, store, StringComparison.OrdinalIgnoreCase))
        {
            slip.Center(store);
        }

        slip.Center("*** BALLOON BOOKING ***", emphasized: true);
        slip.Center(isCustomerCopy ? "CUSTOMER COPY" : "STORE COPY");
        if (isReprint)
        {
            slip.Center("*** REPRINT ***");
        }

        slip.Separator();
        slip.Text("PICK UP");
        slip.Large(BalloonBookingTime.FormatSlipDate(booking.PickupAtUtc, zone));
        slip.Large(BalloonBookingTime.FormatClock(booking.PickupAtUtc, zone));
        slip.Separator();

        var name = Clean(booking.CustomerName);
        var phone = BalloonBookingForm.FormatPhone(booking.CustomerPhone);
        if (isCustomerCopy)
        {
            slip.Field("Name", name);
            slip.Field("Phone", phone);
        }
        else
        {
            slip.Large(name);
            slip.Large(phone);
        }

        if (Clean(booking.Note) is { Length: > 0 } note)
        {
            slip.Field("Note", note);
        }

        slip.Separator();
        slip.TwoColumns(
            $"{"Order".PadRight(LabelWidth)}{Clean(booking.OrderNo)}",
            soldAt is { } paidAt ? BalloonBookingTime.FormatSlipDateTime(paidAt, zone) : string.Empty);
        slip.Text(string.Empty);
        foreach (var item in booking.Items)
        {
            slip.TwoColumns(
                $"{BalloonBookingItems.FormatQuantity(item.Quantity)} x {Clean(item.Name)}",
                item.LineTotal is { } lineTotal ? Money(lineTotal) : string.Empty);
        }

        slip.Separator();
        if (booking.OrderTotal is { } total)
        {
            slip.TwoColumns("TOTAL PAID", $"${Money(total)}", emphasized: true);
            slip.Text(string.Empty);
        }

        if (isCustomerCopy)
        {
            slip.Wrapped("Please bring this slip when you pick up.");
            // 没填门店电话就不印这句，免得印出一个空号码。
            if (Clean(settings.StorePhone) is { Length: > 0 } storePhone)
            {
                slip.Wrapped($"Need another time? Call {storePhone}");
            }
        }
        else
        {
            // 谁充的、谁交给顾客的，手写就行。
            slip.Text(string.Empty);
            slip.Text("[ ] Inflated     by ______  at ______");
            slip.Text(string.Empty);
            slip.Text("[ ] Picked up    by ______  at ______");
        }

        slip.Separator();
        // 条码是原订单号，退货时可以照常扫。
        if (ReceiptOrderShortCode.TryNormalize(booking.OrderNo, out var shortCode))
        {
            slip.Barcode(shortCode);
        }

        slip.Center(
            $"Booked by {Clean(booking.CreatedByCashierName)}  {BalloonBookingTime.FormatSlipDateTime(booking.CreatedAtUtc, zone)}");
        slip.Center("NOT A TAX INVOICE", emphasized: true);
    }

    private static string Money(decimal amount) =>
        amount.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>控制字符会打乱打印机状态：换成空格，压成一行。</summary>
    private static string Clean(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return string.Empty;
        }

        var builder = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            builder.Append(char.IsControl(character) ? ' ' : character);
        }

        return BalloonBookingForm.NormalizeSingleLine(builder.ToString());
    }

    private sealed class Slip
    {
        public List<ReceiptPrintElement> Elements { get; } = [];

        public List<ReceiptPreviewRow> PreviewRows { get; } = [];

        public void Text(
            string text,
            ReceiptPrintAlignment alignment = ReceiptPrintAlignment.Left,
            bool emphasized = false,
            bool large = false)
        {
            Elements.Add(new ReceiptPrintElement(ReceiptPrintElementKind.Text, text, alignment, emphasized, IsLarge: large));
            PreviewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Text, text, alignment, emphasized || large));
        }

        public void Center(string text, bool emphasized = false)
        {
            foreach (var line in Wrap(text, LineWidth))
            {
                Text(line, ReceiptPrintAlignment.Center, emphasized);
            }
        }

        public void Large(string text)
        {
            foreach (var line in Wrap(text, LargeLineWidth))
            {
                Text(line, large: true);
            }
        }

        public void Wrapped(string text)
        {
            foreach (var line in Wrap(text, LineWidth))
            {
                Text(line);
            }
        }

        /// <summary>左边固定 8 列的栏目名，右边换行时对齐。</summary>
        public void Field(string label, string value)
        {
            var prefix = label.PadRight(LabelWidth);
            foreach (var line in Wrap(value, LineWidth - LabelWidth))
            {
                Text(prefix + line);
                prefix = new string(' ', LabelWidth);
            }
        }

        /// <summary>左右两栏；左边太长就截断，右边的金额、时间始终完整。</summary>
        public void TwoColumns(string left, string right, bool emphasized = false)
        {
            if (right.Length == 0)
            {
                Text(Truncate(left, LineWidth), emphasized: emphasized);
                return;
            }

            var fitted = Truncate(left, LineWidth - right.Length - 1);
            var gap = LineWidth - ReceiptTextFormatter.DisplayWidth(fitted) - right.Length;
            Text(fitted + new string(' ', gap) + right, emphasized: emphasized);
        }

        public void Separator()
        {
            var line = new string('-', LineWidth);
            Elements.Add(new ReceiptPrintElement(ReceiptPrintElementKind.Separator, line));
            PreviewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Separator, line));
        }

        public void Barcode(string value)
        {
            Elements.Add(new ReceiptPrintElement(
                ReceiptPrintElementKind.Barcode,
                value,
                ReceiptPrintAlignment.Center,
                BarcodeModuleWidth: BarcodeModuleWidth,
                BarcodeHeight: BarcodeHeight));
            PreviewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Barcode, value, ReceiptPrintAlignment.Center));
        }

        public void Cut()
        {
            Elements.Add(new ReceiptPrintElement(ReceiptPrintElementKind.Cut, string.Empty));
            PreviewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Separator, new string('=', LineWidth)));
        }

        // 放得下就原样印：折行会把连续空格并成一个。
        private static IReadOnlyList<string> Wrap(string text, int width) =>
            ReceiptTextFormatter.DisplayWidth(text) <= width ? [text] : ReceiptTextFormatter.WrapByDisplayWidth(text, width);

        private static string Truncate(string text, int width)
        {
            var builder = new StringBuilder();
            var used = 0;
            foreach (var rune in text.EnumerateRunes())
            {
                var next = used + ReceiptTextFormatter.DisplayWidth(rune.ToString());
                if (next > width)
                {
                    break;
                }

                builder.Append(rune);
                used = next;
            }

            return builder.ToString();
        }
    }
}
