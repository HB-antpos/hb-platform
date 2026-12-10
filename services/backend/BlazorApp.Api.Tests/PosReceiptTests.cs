using BlazorApp.Api.Features.PosReceipts;
using BlazorApp.Shared.Constants;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 在线小票的纯逻辑：服务端按收银机 42 列规则排版、分享令牌、公开基址与有效期配置。
/// 排版断言用固定数据逐行锁住，改动任何一处版式都会在这里红。
/// </summary>
public sealed class PosReceiptTests
{
    private const string OrderGuid = "7e4c91d2-0b5a-4f3e-9a21-5c8d6e0f13ab";
    private const string ShareUrl = "https://hotbargain.vip/r/7K2M9QXD4TBH";

    private static PosReceiptSource Sale(Action<List<PosReceiptPaymentSource>>? tweakPayments = null)
    {
        var payments = new List<PosReceiptPaymentSource>
        {
            new(2, 20.00m, "VISA ****4321"),
            new(1, 3.85m, null),
        };
        tweakPayments?.Invoke(payments);
        return new PosReceiptSource(
            new PosReceiptStoreProfile(
                "1004", "HotBargain", "Bankstown", "Shop 12, 34 Rickard Rd Bankstown NSW 2200",
                "(02) 9000 0000", "12 345 678 901",
                "Refunds or exchanges within 14 days with receipt and unopened packaging. Clearance items are not refundable."),
            OrderGuid,
            new DateTime(2026, 10, 30, 14, 32, 8),
            "Amy L",
            "POS-04",
            24.75m,
            0.90m,
            [
                new("Kids Watercolour Paint Set 12pc", "HB196-022", 1, 3.50m, 0m),
                new("Red Plastic Forks 50pk", "HB210-105", 3, 8.85m, 0.90m),
                new("Gift Wrap Roll Assorted 5m", "6900123456", 2, 5.00m, 0m),
                new("Scotch Magic Tape 19mm x 33m Value 3 Pack", "HB305-018", 1, 6.50m, 0m),
            ],
            payments,
            ["PURCHASE                         AUD 20.00\nVISA CREDIT                 4111111111114321\nRRN 612345678901"]);
    }

    private static string[] TextOf(PosReceiptDocumentDto document) =>
        document.Lines.Select(line => line.Kind switch
        {
            "blank" => "",
            "barcode" => $"[barcode {line.Text}]",
            "qr" => $"[qr {line.Text}]",
            _ => line.Text,
        }).ToArray();

    [Fact]
    public void 小票逐行与收银机版式一致_单号条码取代Order行_底部只留二维码()
    {
        var document = PosReceiptBuilder.Build(Sale(), ShareUrl, includeBankReceipt: true);

        Assert.Equal("6E0F13AB", document.ShortCode);
        Assert.Equal("paid", document.StatusKind);
        Assert.Equal(
            [
                "HotBargain",
                "Bankstown",
                "Shop 12, 34 Rickard Rd Bankstown",
                "NSW 2200",
                "Tel: (02) 9000 0000",
                "ABN: 12 345 678 901",
                "",
                "===== TAX INVOICE =====",
                "",
                "*** Paid ***",
                "",
                "[barcode 6E0F13AB]",
                "6E0F13AB",
                "Date: 2026-10-30 14:32:08",
                "Cashier: Amy L",
                "Store: Bankstown (1004)",
                "Device: POS-04",
                "------------------------------------------",
                "ITEM                       QTY       PRICE",
                "------------------------------------------",
                "Kids Watercolour Paint Set 12pc",
                "HB196-022                    1       $3.50",
                "Red Plastic Forks 50pk",
                "HB210-105                    3       $8.85",
                "Dis                                 -$0.90",
                "Gift Wrap Roll Assorted 5m",
                "6900123456                   2       $5.00",
                "Scotch Magic Tape 19mm x 33m Value 3 Pack",
                "HB305-018                    1       $6.50",
                "------------------------------------------",
                "Subtotal                            $24.75",
                "Discount                            -$0.90",
                "GST                                  $2.17",
                "Total(inc GST)                      $23.85",
                "------------------------------------------",
                "Payment:",
                "Card                                $20.00",
                "  VISA ****4321",
                "Cash                                 $3.85",
                "------------------------------------------",
                "PURCHASE                         AUD 20.00",
                "VISA CREDIT                 ****4321",
                "RRN 612345678901",
                "",
                "------------------------------------------",
                "Refunds and returns",
                "Refunds or exchanges within 14 days with",
                "receipt and unopened packaging. Clearance",
                "items are not refundable.",
                "------------------------------------------",
                "[qr https://hotbargain.vip/r/7K2M9QXD4TBH]",
                "Scan to view this receipt online",
                "Print Time: 2026-10-30 14:32:08",
                "Device: POS-04",
                "",
                "Thank you for your purchase!",
                "",
            ],
            TextOf(document));

        // 纸面不出现完整 GUID：单号只用末 8 位。
        Assert.DoesNotContain(document.Lines, line => line.Text.Contains(OrderGuid, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void 每个文本行不超过42列_居中与加粗标记正确()
    {
        var document = PosReceiptBuilder.Build(Sale(), ShareUrl, includeBankReceipt: true);

        Assert.All(
            document.Lines.Where(line => line.Kind is "text" or "separator"),
            line => Assert.True(line.Text.Length <= PosReceiptBuilder.LineWidth, line.Text));

        var brand = document.Lines[0];
        Assert.True(brand.Bold);
        Assert.Equal("center", brand.Align);
        var total = document.Lines.Single(line => line.Text.StartsWith("Total(inc GST)", StringComparison.Ordinal));
        Assert.True(total.Bold);
        Assert.Equal("left", total.Align);
        Assert.Equal("center", document.Lines.Single(line => line.Text == "*** Paid ***").Align);
    }

    [Fact]
    public void 公开小票不含银行回单_员工小票含回单且整串卡号只留末四位()
    {
        var staff = TextOf(PosReceiptBuilder.Build(Sale(), ShareUrl, includeBankReceipt: true));
        var publicView = TextOf(PosReceiptBuilder.Build(Sale(), ShareUrl, includeBankReceipt: false));

        Assert.Contains("VISA CREDIT                 ****4321", staff);
        Assert.DoesNotContain(staff, line => line.Contains("4111111111114321", StringComparison.Ordinal));
        // 交易参考号行原样保留，便于对账。
        Assert.Contains("RRN 612345678901", staff);

        Assert.DoesNotContain(publicView, line => line.Contains("PURCHASE", StringComparison.Ordinal));
        Assert.DoesNotContain(publicView, line => line.Contains("RRN", StringComparison.Ordinal));
        Assert.DoesNotContain(publicView, line => line.Contains("VISA CREDIT", StringComparison.Ordinal));
        // 卡摘要（类型 + 末四位）属于付款行，两种视图都有。
        Assert.Contains("  VISA ****4321", publicView);
    }

    [Fact]
    public void 净额为负是退款单_状态与GST按远离零舍入_负数写成_美元符号加负号()
    {
        var source = Sale() with
        {
            TotalAmount = -2.95m,
            DiscountAmount = 0m,
            Lines = [new("Red Plastic Forks 50pk", "HB210-105", -1, -2.95m, 0m)],
            Payments = [new(2, -2.95m, "VISA ****4321")],
            BankReceiptTexts = [],
        };

        var document = PosReceiptBuilder.Build(source, ShareUrl, includeBankReceipt: true);
        var text = TextOf(document);

        Assert.Equal("refund", document.StatusKind);
        Assert.Contains("*** Refund ***", text);
        // 标题与收银机一致，退款单也是 TAX INVOICE，只有状态行变化。
        Assert.Contains("===== TAX INVOICE =====", text);
        Assert.Contains("HB210-105                   -1      $-2.95", text);
        Assert.Contains("GST                                 $-0.27", text);
        Assert.Contains("Total(inc GST)                      $-2.95", text);
        Assert.Contains("Card                                $-2.95", text);
    }

    [Fact]
    public void 没有分享链接时不出二维码_没有退货政策和银行回单时对应区块整体省略()
    {
        var source = Sale() with
        {
            Store = new PosReceiptStoreProfile("1004", "", "Bankstown", "", "", "", ""),
            BankReceiptTexts = [],
        };

        var text = TextOf(PosReceiptBuilder.Build(source, shareUrl: null, includeBankReceipt: true));

        Assert.DoesNotContain(text, line => line.StartsWith("[qr", StringComparison.Ordinal));
        Assert.DoesNotContain("Scan to view this receipt online", text);
        Assert.DoesNotContain("Refunds and returns", text);
        // 品牌名为空时回退到店名，且店名与品牌相同不重复印。
        Assert.Equal("Bankstown", text[0]);
        Assert.Equal("", text[1]);
        Assert.DoesNotContain("Tel:", string.Join('\n', text));
        Assert.DoesNotContain("ABN:", string.Join('\n', text));
    }

    [Theory]
    [InlineData("7e4c91d2-0b5a-4f3e-9a21-5c8d6e0f13ab", "6E0F13AB")]
    [InlineData("7E4C91D20B5A4F3E9A215C8D6E0F13AB", "6E0F13AB")]
    [InlineData("abc", "ABC")]
    public void 单号短码是GUID去横杠后末8位大写(string input, string expected)
    {
        Assert.Equal(expected, PosReceiptBuilder.CreateShortCode(input));
    }

    [Theory]
    [InlineData("VISA", "4111111111114321", "VISA ****4321")]
    [InlineData(null, "4111111111114321", "****4321")]
    [InlineData("VISA", null, "VISA")]
    [InlineData("VISA", "12", "VISA")]
    [InlineData(null, null, null)]
    public void 卡摘要只含类型与末四位(string? type, string? number, string? expected)
    {
        Assert.Equal(expected, PosReceiptBuilder.BuildCardSummary(type, number));
    }

    [Fact]
    public void 分享令牌_12位Crockford字母表_哈希稳定_规范化拒绝非法输入()
    {
        var tokens = Enumerable.Range(0, 200).Select(_ => PosReceiptShareTokens.Generate()).ToList();

        Assert.All(tokens, token =>
        {
            Assert.Equal(PosReceiptShareTokens.Length, token.Length);
            Assert.True(PosReceiptShareTokens.TryNormalize(token, out var normalized));
            Assert.Equal(token, normalized);
        });
        Assert.Equal(tokens.Count, tokens.Distinct().Count());

        var hash = PosReceiptShareTokens.Hash("7K2M9QXD4TBH");
        Assert.Equal(64, hash.Length);
        Assert.Equal(hash.ToLowerInvariant(), hash);
        Assert.Equal(hash, PosReceiptShareTokens.Hash("7K2M9QXD4TBH"));
        Assert.NotEqual(hash, PosReceiptShareTokens.Hash("7K2M9QXD4TBJ"));

        // 小写与前后空白按同一令牌处理；长度不对、含 I L O U 或符号的一律当不存在。
        Assert.True(PosReceiptShareTokens.TryNormalize("  7k2m9qxd4tbh ", out var lower));
        Assert.Equal("7K2M9QXD4TBH", lower);
        Assert.False(PosReceiptShareTokens.TryNormalize("7K2M9QXD4TB", out _));
        Assert.False(PosReceiptShareTokens.TryNormalize("7K2M9QXD4TBHH", out _));
        Assert.False(PosReceiptShareTokens.TryNormalize("7K2M9QXD4TBI", out _));
        Assert.False(PosReceiptShareTokens.TryNormalize("7K2M9QXD4TB!", out _));
        Assert.False(PosReceiptShareTokens.TryNormalize("", out _));
        Assert.False(PosReceiptShareTokens.TryNormalize(null, out _));

        Assert.Equal("https://hotbargain.vip/r/7K2M9QXD4TBH", PosReceiptShareTokens.BuildUrl("https://hotbargain.vip/", "7K2M9QXD4TBH"));
    }

    [Fact]
    public void 收银机派生令牌_固定测试向量_同单同令牌_换单或换密钥都不同()
    {
        // 测试向量：密钥为字节 0..31，订单 GUID 固定。大屏平板（TypeScript）的实现用同一组向量对齐，
        // 这里的期望值一旦要改，平板端必须同步改，否则两端算出的令牌对不上、二维码全部打不开。
        var secret = Enumerable.Range(0, 32).Select(value => (byte)value).ToArray();
        var orderGuid = Guid.Parse("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e");

        var token = PosReceiptTokenFormat.DeriveForOrder(secret, orderGuid);

        Assert.Equal("PVB5A3S1KCWH", token);
        Assert.Equal(
            "e053b655bf75d6aa9ae964d414955aa25380e60e502e88c229e044d5ecb91d83",
            PosReceiptTokenFormat.Hash(token));
        // 派生出来的令牌必须能通过公开接口的规范化检查。
        Assert.True(PosReceiptShareTokens.TryNormalize(token, out var normalized));
        Assert.Equal(token, normalized);

        // 同一台设备对同一张订单永远是同一个令牌（上传重试、事后再显示二维码都靠这一点）。
        Assert.Equal(token, PosReceiptTokenFormat.DeriveForOrder(secret, orderGuid));
        // 换一张订单、或换一台设备（密钥不同），令牌都不同。
        Assert.NotEqual(token, PosReceiptTokenFormat.DeriveForOrder(secret, Guid.Parse("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2f")));
        var otherSecret = secret.ToArray();
        otherSecret[0] ^= 0x01;
        Assert.NotEqual(token, PosReceiptTokenFormat.DeriveForOrder(otherSecret, orderGuid));

        // 密钥太短直接拒绝，避免弱密钥悄悄上线。
        Assert.Throws<ArgumentException>(() => PosReceiptTokenFormat.DeriveForOrder(new byte[16], orderGuid));
    }

    [Fact]
    public void 收银机令牌_未撤销且未超过有效天数才可用()
    {
        var created = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);
        var link = new PosReceiptDeviceLink("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e", created, RevokedAtUtc: null);

        Assert.True(PosReceiptDeviceLinkRules.IsUsable(link, created, lifetimeDays: 90));
        Assert.True(PosReceiptDeviceLinkRules.IsUsable(link, created.AddDays(90).AddSeconds(-1), lifetimeDays: 90));
        // 恰好到期那一刻起失效，与员工链接的 ExpiresAtUtc <= now 同一口径。
        Assert.False(PosReceiptDeviceLinkRules.IsUsable(link, created.AddDays(90), lifetimeDays: 90));
        // 员工「重新生成链接」会把它撤销，撤销后立即不可用。
        Assert.False(PosReceiptDeviceLinkRules.IsUsable(
            link with { RevokedAtUtc = created.AddMinutes(5) }, created.AddMinutes(6), lifetimeDays: 90));
    }

    [Fact]
    public void 现金单存有找零_付款行之后补实收与找零两行()
    {
        // 净额 23.85：刷卡 20.00 + 现金 3.85，顾客现金给了 5.00，找零 1.15。
        var source = Sale() with { CashSettlement = new PosOrderCashSettlement(5.00m, 1.15m) };

        var lines = TextOf(PosReceiptBuilder.Build(source, shareUrl: null, includeBankReceipt: false));

        var cashRow = Array.IndexOf(lines, "Cash".PadRight(30) + "$3.85".PadLeft(12));
        Assert.True(cashRow > 0);
        Assert.Equal("Cash Tendered".PadRight(30) + "$5.00".PadLeft(12), lines[cashRow + 1]);
        Assert.Equal("Change".PadRight(30) + "$1.15".PadLeft(12), lines[cashRow + 2]);
        // 只多出这两行，其余与没有找零数据时逐行一致。
        var withoutChange = TextOf(PosReceiptBuilder.Build(Sale(), shareUrl: null, includeBankReceipt: false));
        Assert.Equal(withoutChange, lines.Where((_, index) => index != cashRow + 1 && index != cashRow + 2).ToArray());
    }

    [Fact]
    public void 刚好付清印零找零_实收证明不了时只印找零()
    {
        var exact = TextOf(PosReceiptBuilder.Build(
            Sale() with { CashSettlement = new PosOrderCashSettlement(3.85m, 0m) }, shareUrl: null, includeBankReceipt: false));
        var changeOnly = TextOf(PosReceiptBuilder.Build(
            Sale() with { CashSettlement = new PosOrderCashSettlement(null, 1.15m) }, shareUrl: null, includeBankReceipt: false));
        // 实收小于找零是脏数据：不印实收，找零照印。
        var tenderedBelowChange = TextOf(PosReceiptBuilder.Build(
            Sale() with { CashSettlement = new PosOrderCashSettlement(1.00m, 1.15m) }, shareUrl: null, includeBankReceipt: false));

        Assert.Contains("Cash Tendered".PadRight(30) + "$3.85".PadLeft(12), exact);
        Assert.Contains("Change".PadRight(30) + "$0.00".PadLeft(12), exact);
        Assert.DoesNotContain(changeOnly, line => line.StartsWith("Cash Tendered", StringComparison.Ordinal));
        Assert.Contains("Change".PadRight(30) + "$1.15".PadLeft(12), changeOnly);
        Assert.DoesNotContain(tenderedBelowChange, line => line.StartsWith("Cash Tendered", StringComparison.Ordinal));
        Assert.Contains("Change".PadRight(30) + "$1.15".PadLeft(12), tenderedBelowChange);
    }

    [Fact]
    public void 没有现金付款_退款单_找零为负_都不印找零()
    {
        var settlement = new PosOrderCashSettlement(5.00m, 1.15m);
        // 纯刷卡单：即使库里有找零也不印。
        var cardOnly = Sale(payments =>
        {
            payments.Clear();
            payments.Add(new(2, 23.85m, "VISA ****4321"));
        }) with { CashSettlement = settlement };
        // 退款单：净额为负。
        var refund = Sale(payments =>
        {
            payments.Clear();
            payments.Add(new(1, -5.00m, null));
        }) with { TotalAmount = -5.00m, DiscountAmount = 0m, CashSettlement = settlement };
        var negativeChange = Sale() with { CashSettlement = new PosOrderCashSettlement(5.00m, -1.15m) };

        foreach (var source in new[] { cardOnly, refund, negativeChange })
        {
            var lines = TextOf(PosReceiptBuilder.Build(source, shareUrl: null, includeBankReceipt: false));
            Assert.DoesNotContain(lines, line => line.StartsWith("Cash Tendered", StringComparison.Ordinal));
            Assert.DoesNotContain(lines, line => line.StartsWith("Change", StringComparison.Ordinal));
        }
    }

    [Fact]
    public void 找零查询只按订单号取一行()
    {
        Assert.Contains("FROM [dbo].[POSM_OrderCashSettlement]", PosmOrderCashSettlementStore.FindSql);
        Assert.Contains("WHERE [OrderGuid] = @OrderGuid", PosmOrderCashSettlementStore.FindSql);
        Assert.Contains("TOP (1)", PosmOrderCashSettlementStore.FindSql);
    }

    [Fact]
    public void 收银机令牌查询只按哈希取一行_撤销只动未撤销的行()
    {
        Assert.Contains("WHERE [TokenHash] = @TokenHash", PosmReceiptDeviceLinkStore.FindSql);
        Assert.Contains("TOP (1)", PosmReceiptDeviceLinkStore.FindSql);
        Assert.Contains("WHERE [OrderGuid] = @OrderGuid AND [RevokedAtUtc] IS NULL", PosmReceiptDeviceLinkStore.RevokeSql);
    }

    [Theory]
    [InlineData("https://hotbargain.vip", "https://hotbargain.vip")]
    [InlineData("https://hotbargain.vip/", "https://hotbargain.vip")]
    [InlineData("https://shop.example.com:8443/", "https://shop.example.com:8443")]
    // 非 https、带路径 / query、带账号、不是 URL：一律回退默认基址，防止配置错误把二维码指到别处。
    [InlineData("http://hotbargain.vip", PosReceiptOptions.DefaultPublicBaseUrl)]
    [InlineData("https://hotbargain.vip/app", PosReceiptOptions.DefaultPublicBaseUrl)]
    [InlineData("https://hotbargain.vip/?x=1", PosReceiptOptions.DefaultPublicBaseUrl)]
    [InlineData("https://user:pw@hotbargain.vip", PosReceiptOptions.DefaultPublicBaseUrl)]
    [InlineData("not a url", PosReceiptOptions.DefaultPublicBaseUrl)]
    [InlineData("", PosReceiptOptions.DefaultPublicBaseUrl)]
    public void 公开基址只接受干净的https根地址(string configured, string expected)
    {
        Assert.Equal(expected, new PosReceiptOptions { PublicBaseUrl = configured }.ResolveBaseUrl());
    }

    [Theory]
    [InlineData(90, 90)]
    [InlineData(1, 1)]
    [InlineData(365, 365)]
    [InlineData(0, PosReceiptOptions.DefaultLinkLifetimeDays)]
    [InlineData(-5, PosReceiptOptions.DefaultLinkLifetimeDays)]
    [InlineData(366, PosReceiptOptions.DefaultLinkLifetimeDays)]
    public void 链接有效期越界回到默认90天(int configured, int expected)
    {
        Assert.Equal(expected, new PosReceiptOptions { LinkLifetimeDays = configured }.ResolveLifetimeDays());
    }
}
