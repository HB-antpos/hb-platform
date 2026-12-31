using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>充气预定单两联的版式，与大屏、设计图同一份内容。</summary>
public sealed class BalloonBookingPrintingTests
{
    private const int LineWidth = 42;
    private static readonly string Rule = new('-', LineWidth);
    private static readonly DateTimeOffset SoldAt = At("2026-12-30T23:43:00Z");

    private static readonly BalloonBookingDto Sample = Booking(At("2027-01-02T04:30:00Z")) with
    {
        OrderNo = "8F2C41D7",
        TimeZoneId = Sydney,
        CustomerName = "Sarah Chen",
        CustomerPhone = "0412345678",
        Note = "Numbers 3 and 0, tie together. Pink ribbon.",
        Items =
        [
            new BalloonBookingItemDto("1", "F86", "86CM NUMBER FOIL INFLATION", 2m, 16m),
            new BalloonBookingItemDto("2", "L303", "3 LATEX BALLOON BOUQUET (PREMIUM HELIUM)", 2m, 11m),
            new BalloonBookingItemDto("3", null, "PARTY PLATES 23CM 20PK", 1m, 3.5m)
        ],
        OrderTotal = 30.5m,
        CreatedAtUtc = At("2026-12-30T23:44:00Z"),
        CreatedByCashierName = "Mia"
    };

    private static readonly ReceiptPrinterSettings Settings = ReceiptPrinterSettings.Default with
    {
        BrandName = "",
        StoreName = "HOT BARGAIN BANKSTOWN",
        StorePhone = "(02) 0000 0000"
    };

    [Fact]
    public void Customer_copy_matches_the_design_in_store_local_time()
    {
        Assert.Equal(
            [
                "<>HOT BARGAIN BANKSTOWN",
                "<>*** BALLOON BOOKING ***",
                "<>CUSTOMER COPY",
                Rule,
                "PICK UP",
                "## Sat 2 Jan 2027",
                "## 3:30 PM",
                Rule,
                "Name    Sarah Chen",
                "Phone   0412 345 678",
                "Note    Numbers 3 and 0, tie together.",
                "        Pink ribbon.",
                Rule,
                "Order   8F2C41D7       31/12/2026 10:43 AM",
                "",
                "2 x 86CM NUMBER FOIL INFLATION       16.00",
                "2 x 3 LATEX BALLOON BOUQUET (PREMIUM 11.00",
                "1 x PARTY PLATES 23CM 20PK            3.50",
                Rule,
                "TOTAL PAID                          $30.50",
                "",
                "Please bring this slip when you pick up.",
                "Need another time? Call (02) 0000 0000",
                Rule,
                "[8F2C41D7]",
                "<>Booked by Mia  31/12/2026 10:44 AM",
                "<>NOT A TAX INVOICE"
            ],
            Copies(Sample, SoldAt, false, Settings).Customer);
    }

    [Fact]
    public void Store_copy_enlarges_the_customer_and_leaves_room_for_handwriting()
    {
        var lines = Copies(Sample, SoldAt, false, Settings).Store;
        Assert.Contains("<>STORE COPY", lines);
        Assert.Contains("## Sat 2 Jan 2027", lines);
        Assert.Contains("## Sarah Chen", lines);
        Assert.Contains("## 0412 345 678", lines);
        Assert.Contains("[ ] Inflated     by ______  at ______", lines);
        Assert.Contains("[ ] Picked up    by ______  at ______", lines);
        Assert.Contains("<>NOT A TAX INVOICE", lines);
        Assert.DoesNotContain(lines, line => line.Contains("bring this slip", StringComparison.Ordinal));
    }

    [Fact]
    public void Reprint_is_marked_and_unknown_details_are_left_out()
    {
        var (customer, store) = Copies(Sample, null, true, Settings with { StorePhone = " " });
        Assert.Contains("<>*** REPRINT ***", customer);
        Assert.Contains("<>*** REPRINT ***", store);
        Assert.Contains("Order   8F2C41D7", customer);
        Assert.DoesNotContain(customer, line => line.Contains("Call", StringComparison.Ordinal));
    }

    [Fact]
    public void Brand_heading_adds_the_store_name_only_when_they_differ()
    {
        Assert.Equal(
            ["<>HotBargain", "<>HOT BARGAIN BANKSTOWN"],
            Copies(Sample, SoldAt, false, Settings with { BrandName = "HotBargain" }).Customer.Take(2));
        Assert.Equal(
            ["<>Hot Bargain Bankstown", "<>*** BALLOON BOOKING ***"],
            Copies(Sample, SoldAt, false, Settings with { BrandName = "Hot Bargain Bankstown" }).Customer.Take(2));
    }

    [Fact]
    public void Longest_details_never_run_past_the_paper()
    {
        var longest = Sample with
        {
            CustomerName = "Maximiliana-Alexandrina Featherstonehaugh",
            Note = $"{new string('W', 60)} 中文备注",
            CreatedByCashierName = "A very long cashier display name for testing",
            Items = [new BalloonBookingItemDto("1", null, "中文商品名称很长很长很长很长很长很长很长很长", 12.5m, 1234.5m)]
        };
        var document = BalloonBookingSlipFormatter.Build(longest, SoldAt, true, Settings);
        foreach (var element in document.Elements.Where(element => element.Kind == ReceiptPrintElementKind.Text))
        {
            var columns = ReceiptTextFormatter.DisplayWidth(element.Text) * (element.IsLarge ? 2 : 1);
            Assert.True(columns <= LineWidth, $"{columns} 列：{element.Text}");
        }
    }

    [Fact]
    public void Both_copies_share_one_job_with_a_single_cut_between_them_and_no_control_characters()
    {
        var document = BalloonBookingSlipFormatter.Build(
            Sample with { CustomerName = "Sarah\u001b@Chen", Note = "a\r\nb" }, SoldAt, false, Settings);
        // 末尾那一刀由打印机驱动自己切。
        Assert.Single(document.Elements, element => element.Kind == ReceiptPrintElementKind.Cut);
        Assert.NotEqual(ReceiptPrintElementKind.Cut, document.Elements[^1].Kind);
        Assert.DoesNotContain(document.Elements, element => element.Text.Any(char.IsControl));
        Assert.Contains(document.Elements, element => element.Text == "Name    Sarah @Chen");
        // 条码与销售小票的单号条码一样粗，退货时能照常扫。
        Assert.All(
            document.Elements.Where(element => element.Kind == ReceiptPrintElementKind.Barcode),
            element => Assert.Equal((3, 80), (element.BarcodeModuleWidth, element.BarcodeHeight)));
    }

    [Fact]
    public void Large_text_uses_the_double_width_and_height_printer_size()
    {
        ReceiptPrintElement Text(bool emphasized, bool large) =>
            new(ReceiptPrintElementKind.Text, "x", IsEmphasized: emphasized, IsLarge: large);
        Assert.Equal(0x11, XpReceiptPrinterDriver.TextSizeOf(Text(false, true)));
        Assert.Equal(0x01, XpReceiptPrinterDriver.TextSizeOf(Text(true, false)));
        Assert.Equal(0x00, XpReceiptPrinterDriver.TextSizeOf(Text(false, false)));
    }

    [Fact]
    public async Task Print_failures_are_reported_instead_of_thrown()
    {
        var driver = new FakeDriver();
        var service = new BalloonBookingPrintService(new FakeSettingsStore(), driver);
        Assert.True(await service.PrintAsync(Sample, SoldAt, isReprint: false));
        Assert.Equal(Settings, Assert.Single(driver.Jobs).Settings);

        driver.Handler = () => new ReceiptPrinterDriverResult(false, "offline");
        Assert.False(await service.PrintAsync(Sample, SoldAt, isReprint: false));
        driver.Handler = () => throw new InvalidOperationException("sdk");
        Assert.False(await service.PrintAsync(Sample, SoldAt, isReprint: false));
    }

    private static (IReadOnlyList<string> Customer, IReadOnlyList<string> Store) Copies(
        BalloonBookingDto booking,
        DateTimeOffset? soldAt,
        bool isReprint,
        ReceiptPrinterSettings settings)
    {
        var elements = BalloonBookingSlipFormatter.Build(booking, soldAt, isReprint, settings).Elements;
        var cut = elements.ToList().FindIndex(element => element.Kind == ReceiptPrintElementKind.Cut);
        return (Render(elements.Take(cut)), Render(elements.Skip(cut + 1)));
    }

    // <> 居中、## 双倍字号、[] 条码。
    private static IReadOnlyList<string> Render(IEnumerable<ReceiptPrintElement> elements) =>
        elements.Select(element => element.Kind == ReceiptPrintElementKind.Barcode
            ? $"[{element.Text}]"
            : $"{(element.IsLarge ? "## " : "")}{(element.Alignment == ReceiptPrintAlignment.Center ? "<>" : "")}{element.Text}")
            .ToList();

    private sealed class FakeSettingsStore : IReceiptPrinterSettingsStore
    {
        public Task<ReceiptPrinterSettings> LoadAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(Settings);

        public Task SaveAsync(ReceiptPrinterSettings settings, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakeDriver : IReceiptPrinterDriver
    {
        public List<(ReceiptPrintDocument Document, ReceiptPrinterSettings Settings)> Jobs { get; } = [];

        public Func<ReceiptPrinterDriverResult> Handler { get; set; } = () => new ReceiptPrinterDriverResult(true, "ok");

        public Task<ReceiptPrinterDriverResult> PrintAsync(
            ReceiptPrintDocument document,
            ReceiptPrinterSettings settings,
            CancellationToken cancellationToken = default)
        {
            Jobs.Add((document, settings));
            return Task.FromResult(Handler());
        }

        public Task<ReceiptPrinterDriverResult> TestAsync(ReceiptPrinterSettings settings, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<ReceiptPrinterDriverResult> OpenCashDrawerAsync(ReceiptPrinterSettings settings, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
