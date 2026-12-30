using System.Net;
using System.Text;
using System.Text.Json;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Api.Interfaces;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using Xunit;

namespace BlazorApp.Api.Tests;

public class ProductImageDescriptionTests
{
    private const string ImageUrl = "https://hbimgoss.hbupplier.com/productimg/HB001.jpg";

    // ---------------- 文字清洗与长度控制 ----------------

    [Theory]
    [InlineData("\"Ceramic Coffee Mug 350ml.\"", "Ceramic Coffee Mug 350ml")]
    [InlineData("  Stainless Steel\nWater Bottle  ", "Stainless Steel Water Bottle")]
    [InlineData("“Kids Plastic Storage Box”", "Kids Plastic Storage Box")]
    public void Normalize_去掉引号换行与结尾标点(string raw, string expected)
    {
        Assert.Equal(expected, ProductDescriptionText.Normalize(raw, 60));
    }

    [Theory]
    [InlineData("陶瓷杯")]
    [InlineData("Ceramic 杯子")]
    [InlineData("12345")]
    [InlineData("   ")]
    [InlineData(null)]
    public void Normalize_含中文或无英文字母_视为无效(string? raw)
    {
        Assert.Null(ProductDescriptionText.Normalize(raw, 60));
    }

    [Fact]
    public void Normalize_超长时按单词边界截断且不超过上限()
    {
        var raw = "Large Foldable Fabric Storage Box With Lid And Handles For Clothes Toys";

        var result = ProductDescriptionText.Normalize(raw, 40);

        Assert.NotNull(result);
        Assert.True(result!.Length <= 40, result);
        Assert.Equal("Large Foldable Fabric Storage Box", result);
    }

    [Fact]
    public void Normalize_截断后去掉末尾悬空的连接词()
    {
        // 27 字符处正好落在 "With" 之后，结果不应以 With 结尾。
        var result = ProductDescriptionText.Normalize("Ceramic Coffee Mug Set With Spoons", 27);

        Assert.Equal("Ceramic Coffee Mug Set", result);
    }

    [Fact]
    public void Normalize_单个超长单词_硬切到上限()
    {
        var result = ProductDescriptionText.Normalize(new string('A', 80), 60);

        Assert.Equal(60, result!.Length);
    }

    // ---------------- 业务编排 ----------------

    [Fact]
    public async Task DescribeAsync_有图_走看图并清洗结果()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), "陶瓷杯", 60, false, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("\"Ceramic Mug 350ml.\"", null));

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        var row = Assert.Single(result.Results);
        Assert.Equal("Ceramic Mug 350ml", row.Description);
        Assert.Equal(ProductImageDescriptionSources.Image, row.Source);
        Assert.Equal(1, result.ImageCount);
        harness.Translation.Verify(t => t.BatchTranslateToEnglishAsync(It.IsAny<List<string>>()), Times.Never);
    }

    [Fact]
    public async Task DescribeAsync_图片下载失败_退回中文名文字翻译并带原因()
    {
        var harness = new ServiceHarness();
        harness.Fetcher.Setup(f => f.FetchAsync(ImageUrl, It.IsAny<CancellationToken>()))
            .ThrowsAsync(new ProductImageFetchException("图片下载失败（HTTP 404）"));
        harness.TranslateReturns(new Dictionary<string, string> { ["陶瓷杯"] = "Ceramic Cup" });

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        var row = Assert.Single(result.Results);
        Assert.Equal("Ceramic Cup", row.Description);
        Assert.Equal(ProductImageDescriptionSources.Text, row.Source);
        Assert.Equal("图片下载失败（HTTP 404）", row.Reason);
        harness.Vision.Verify(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()), Times.Never);
    }

    [Fact]
    public async Task DescribeAsync_看图结果无效_退回文字翻译()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult(null, "模型拒绝处理该图片"));
        harness.TranslateReturns(new Dictionary<string, string> { ["陶瓷杯"] = "Ceramic Cup" });

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        var row = Assert.Single(result.Results);
        Assert.Equal(ProductImageDescriptionSources.Text, row.Source);
        Assert.Equal("模型拒绝处理该图片", row.Reason);
    }

    [Fact]
    public async Task DescribeAsync_看图服务未配置_不下载图片直接文字翻译()
    {
        var harness = new ServiceHarness(visionConfigured: false);
        harness.TranslateReturns(new Dictionary<string, string> { ["陶瓷杯"] = "Ceramic Cup" });

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        Assert.Equal(ProductImageDescriptionSources.Text, Assert.Single(result.Results).Source);
        harness.Fetcher.Verify(f => f.FetchAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()), Times.Never);
    }

    [Fact]
    public async Task DescribeAsync_没图也没中文名_判失败()
    {
        var harness = new ServiceHarness();

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", null, null) }, CancellationToken.None);

        var row = Assert.Single(result.Results);
        Assert.Equal(ProductImageDescriptionSources.Failed, row.Source);
        Assert.Null(row.Description);
        Assert.Equal(1, result.FailedCount);
    }

    [Fact]
    public async Task DescribeAsync_文字翻译抛异常_只让兜底条目失败()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Ceramic Mug", null));
        harness.Translation.Setup(t => t.BatchTranslateToEnglishAsync(It.IsAny<List<string>>()))
            .ThrowsAsync(new InvalidOperationException("DeepSeek ApiKey 未配置"));

        var result = await harness.Service.DescribeAsync(
            new[] { Item("with-image", ImageUrl, "陶瓷杯"), Item("no-image", null, "塑料盒") },
            CancellationToken.None
        );

        Assert.Equal(ProductImageDescriptionSources.Image, result.Results.Single(r => r.Key == "with-image").Source);
        var failed = result.Results.Single(r => r.Key == "no-image");
        Assert.Equal(ProductImageDescriptionSources.Failed, failed.Source);
        Assert.Equal("没有商品图片；文字翻译失败", failed.Reason);
    }

    [Fact]
    public async Task DescribeAsync_文字翻译结果仍含中文_判失败()
    {
        var harness = new ServiceHarness();
        harness.TranslateReturns(new Dictionary<string, string> { ["塑料盒"] = "塑料盒" });

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", null, "塑料盒") }, CancellationToken.None);

        Assert.Equal(ProductImageDescriptionSources.Failed, Assert.Single(result.Results).Source);
    }

    [Fact]
    public async Task DescribeAsync_同图同名多行_只调用一次模型且每行都回填()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Ceramic Mug", null));

        var result = await harness.Service.DescribeAsync(
            new[] { Item("a", ImageUrl, "陶瓷杯"), Item("b", ImageUrl, "陶瓷杯") },
            CancellationToken.None
        );

        Assert.Equal(new[] { "a", "b" }, result.Results.Select(r => r.Key).OrderBy(k => k));
        Assert.All(result.Results, r => Assert.Equal("Ceramic Mug", r.Description));
        harness.Vision.Verify(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()), Times.Once);
    }

    [Fact]
    public async Task DescribeAsync_第二次请求同图同名_命中缓存不再计费()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Ceramic Mug", null));

        await harness.Service.DescribeAsync(new[] { Item("a", ImageUrl, "陶瓷杯") }, CancellationToken.None);
        var second = await harness.Service.DescribeAsync(new[] { Item("b", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        Assert.Equal("Ceramic Mug", Assert.Single(second.Results).Description);
        harness.Fetcher.Verify(f => f.FetchAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()), Times.Once);
        harness.Vision.Verify(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()), Times.Once);
    }

    // ---------------- 拆开单卖的套装：只写单件名 ----------------

    [Theory]
    // 前几条是货柜明细页真实出现过的名字
    [InlineData("Woven Storage Baskets Set Of 3 With Fabric Lining", "Woven Storage Baskets With Fabric Lining")]
    [InlineData("Brown Woven Storage Baskets With Fabric Liner 4 Pack", "Brown Woven Storage Baskets With Fabric Liner")]
    [InlineData("Woven Storage Basket Set With Lids Pink", "Woven Storage Basket With Lids Pink")]
    [InlineData("Nesting Woven Storage Baskets Set Cream Fabric Lined", "Woven Storage Baskets Cream Fabric Lined")]
    [InlineData("Hot Stamp Gift Box Set Of 10", "Hot Stamp Gift Box")]
    [InlineData("3-Piece Set Storage Basket", "Storage Basket")]
    [InlineData("Storage Basket (Set of Three)", "Storage Basket")]
    [InlineData("Storage Basket, 3 Pcs, Brown", "Storage Basket, Brown")]
    [InlineData("NAT RECT WILLOW BASKET - 3 SET", "NAT RECT WILLOW BASKET")]
    [InlineData("Gift Box 3pc SET", "Gift Box")]
    [InlineData("Storage Basket In Set Of 3", "Storage Basket")]
    [InlineData("Set of Bucket Stools", "Bucket Stools")]
    [InlineData("GIFT BOX SET(10 BOXES)", "GIFT BOX")]
    [InlineData("WATER HYACINTH BASKET WITH HANDLES S/4", "WATER HYACINTH BASKET WITH HANDLES")]
    [InlineData("PAULOWNIA WOOD CRATE SET4 2ASST", "PAULOWNIA WOOD CRATE 2ASST")]
    [InlineData("Christmas Eve Giftbox Matte Foil Set/3", "Christmas Eve Giftbox Matte Foil")]
    // 不含套装字样、或只是长得像的词不能误伤
    [InlineData("Woven Storage Basket With Handles", "Woven Storage Basket With Handles")]
    [InlineData("Table Setting Backpack 350ml", "Table Setting Backpack 350ml")]
    [InlineData("Storage Jar Set (350ml)", "Storage Jar (350ml)")]
    public void Normalize_单件名_去掉件数和套装字样(string raw, string expected)
    {
        Assert.Equal(expected, ProductDescriptionText.Normalize(raw, 60, namesSinglePiece: true));
    }

    [Theory]
    [InlineData("AA Battery 4 Pack")]
    [InlineData("Pegs Soft Grip 16pcs 8.2cm")]
    [InlineData("Toilet Brush Set")]
    public void Normalize_普通商品_保留件数(string raw)
    {
        Assert.Equal(raw, ProductDescriptionText.Normalize(raw, 60));
    }

    [Theory]
    [InlineData("Set Of 3")]
    [InlineData("SET (10 BOXES)")]
    public void Normalize_单件名_只剩套装字样时视为无效(string raw)
    {
        Assert.Null(ProductDescriptionText.Normalize(raw, 60, namesSinglePiece: true));
    }

    [Fact]
    public void Normalize_单件名_先去字样再截断()
    {
        // 原文 48 字符，直接截到 40 会丢掉 Lining；先去掉 Set Of 3 就放得下。
        var result = ProductDescriptionText.Normalize("Woven Storage Basket Set Of 3 With Fabric Lining", 40, namesSinglePiece: true);

        Assert.Equal("Woven Storage Basket With Fabric Lining", result);
    }

    [Fact]
    public async Task DescribeAsync_拆开单卖的套装_要求单件名并清洗结果()
    {
        var harness = new ServiceHarness();
        harness.SeparatelySoldSets("P-SET");
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), "收纳筐", 60, true, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Woven Storage Basket 3 Pack", null));

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "收纳筐", " P-SET ") }, CancellationToken.None);

        Assert.Equal("Woven Storage Basket", Assert.Single(result.Results).Description);
        harness.SetLookup.Verify(
            l => l.FindAsync(It.Is<IReadOnlyCollection<string>>(codes => codes.Single() == "P-SET"), It.IsAny<CancellationToken>()),
            Times.Once
        );
    }

    [Fact]
    public async Task DescribeAsync_套装退回文字翻译时_也去掉件数()
    {
        var harness = new ServiceHarness();
        harness.SeparatelySoldSets("P-SET");
        harness.TranslateReturns(new Dictionary<string, string> { ["收纳筐 3件套"] = "3-Piece Set Storage Basket" });

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", null, "收纳筐 3件套", "P-SET") }, CancellationToken.None);

        var row = Assert.Single(result.Results);
        Assert.Equal("Storage Basket", row.Description);
        Assert.Equal(ProductImageDescriptionSources.Text, row.Source);
    }

    [Fact]
    public async Task DescribeAsync_同图同名的套装和普通商品_各用各的口径且互不读对方缓存()
    {
        var harness = new ServiceHarness();
        harness.SeparatelySoldSets("P-SET");
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), true, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Woven Storage Basket", null));
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), false, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("Woven Storage Baskets 3 Pack", null));
        var items = new[] { Item("set", ImageUrl, "收纳筐", "P-SET"), Item("pack", ImageUrl, "收纳筐", "P-PACK") };

        await harness.Service.DescribeAsync(items, CancellationToken.None);
        // 第二次全部走缓存，结果仍要各归各的。
        var second = await harness.Service.DescribeAsync(items, CancellationToken.None);

        Assert.Equal("Woven Storage Basket", second.Results.Single(r => r.Key == "set").Description);
        Assert.Equal("Woven Storage Baskets 3 Pack", second.Results.Single(r => r.Key == "pack").Description);
        harness.Vision.Verify(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()), Times.Exactly(2));
    }

    [Fact]
    public async Task DescribeAsync_没带商品编码_不查库并按普通商品处理()
    {
        var harness = new ServiceHarness();
        harness.Vision.Setup(v => v.DescribeAsync(It.IsAny<ProductImagePayload>(), It.IsAny<string?>(), It.IsAny<int>(), false, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ProductVisionResult("AA Battery 4 Pack", null));

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "电池") }, CancellationToken.None);

        Assert.Equal("AA Battery 4 Pack", Assert.Single(result.Results).Description);
        harness.SetLookup.Verify(l => l.FindAsync(It.IsAny<IReadOnlyCollection<string>>(), It.IsAny<CancellationToken>()), Times.Never);
    }

    [Fact]
    public async Task ClaudeClient_单件名和普通商品_用不同的提示词()
    {
        var pieceHandler = new CapturingHandler(MessageJson("end_turn", "{\"name\":\"Woven Storage Basket\"}"));
        var wholeHandler = new CapturingHandler(MessageJson("end_turn", "{\"name\":\"AA Battery 4 Pack\"}"));

        await CreateClaudeClient(pieceHandler).DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), "收纳筐", 60, true, CancellationToken.None);
        await CreateClaudeClient(wholeHandler).DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), "电池", 60, false, CancellationToken.None);

        using var pieceBody = JsonDocument.Parse(pieceHandler.Body!);
        var piecePrompt = pieceBody.RootElement.GetProperty("system").GetString();
        Assert.Contains("describe one piece", piecePrompt);
        Assert.Contains("60 characters", piecePrompt);
        Assert.DoesNotContain("pack count", piecePrompt);

        using var wholeBody = JsonDocument.Parse(wholeHandler.Body!);
        Assert.Contains("pack count", wholeBody.RootElement.GetProperty("system").GetString());
    }

    // ---------------- Claude 请求体与返回解析 ----------------

    [Fact]
    public async Task ClaudeClient_请求体_用SonnetBetweenTools结构化输出与默认兜底()
    {
        var handler = new CapturingHandler(MessageJson("end_turn", "{\"name\":\"Ceramic Mug 350ml\"}"));
        var client = CreateClaudeClient(handler);

        var result = await client.DescribeAsync(new ProductImagePayload(new byte[] { 1, 2, 3 }, "image/jpeg"), "陶瓷杯", 60, false, CancellationToken.None);

        Assert.Equal("Ceramic Mug 350ml", result.Text);
        Assert.Null(result.FailureReason);

        using var body = JsonDocument.Parse(handler.Body!);
        var root = body.RootElement;
        Assert.Equal("claude-sonnet-5-5", root.GetProperty("model").GetString());
        Assert.Equal("default", root.GetProperty("fallbacks").GetString());
        Assert.Equal("between_tools", root.GetProperty("thinking").GetProperty("type").GetString());
        Assert.Equal("low", root.GetProperty("output_config").GetProperty("effort").GetString());
        Assert.Equal("json_schema", root.GetProperty("output_config").GetProperty("format").GetProperty("type").GetString());
        Assert.Contains("60 characters", root.GetProperty("system").GetString());

        var content = root.GetProperty("messages")[0].GetProperty("content");
        var image = content[0];
        Assert.Equal("image", image.GetProperty("type").GetString());
        Assert.Equal("base64", image.GetProperty("source").GetProperty("type").GetString());
        Assert.Equal("image/jpeg", image.GetProperty("source").GetProperty("media_type").GetString());
        Assert.Equal(Convert.ToBase64String(new byte[] { 1, 2, 3 }), image.GetProperty("source").GetProperty("data").GetString());
        Assert.Contains("陶瓷杯", content[1].GetProperty("text").GetString());

        Assert.Contains("server-side-fallback-2026-07-01", handler.BetaHeader);
    }

    [Fact]
    public async Task DescribeAsync_图片404且文字翻译失败_保留图片失败的真因()
    {
        var harness = new ServiceHarness();
        harness.Fetcher.Setup(f => f.FetchAsync(ImageUrl, It.IsAny<CancellationToken>()))
            .ThrowsAsync(new ProductImageFetchException("图片下载失败（HTTP 404）"));
        harness.Translation.Setup(t => t.BatchTranslateToEnglishAsync(It.IsAny<List<string>>()))
            .ThrowsAsync(new InvalidOperationException("DeepSeek ApiKey 未配置"));

        var result = await harness.Service.DescribeAsync(new[] { Item("row-1", ImageUrl, "陶瓷杯") }, CancellationToken.None);

        Assert.Equal("图片下载失败（HTTP 404）；文字翻译失败", Assert.Single(result.Results).Reason);
    }

    [Theory]
    [InlineData("claude-sonnet-5-5", "between_tools")]
    [InlineData("claude-haiku-5-5", "disabled")]
    public async Task ClaudeClient_思考参数按模型选择(string model, string expectedThinking)
    {
        var handler = new CapturingHandler(MessageJson("end_turn", "{\"name\":\"Ceramic Mug\"}"));
        var options = Microsoft.Extensions.Options.Options.Create(new ProductImageDescriptionOptions
        {
            Anthropic = new ProductVisionAnthropicOptions { ApiKey = "test-key", Model = model },
        });
        var client = new ClaudeProductVisionClient(options, NullLogger<ClaudeProductVisionClient>.Instance, new HttpClient(handler));

        await client.DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), null, 60, false, CancellationToken.None);

        using var body = JsonDocument.Parse(handler.Body!);
        Assert.Equal(model, body.RootElement.GetProperty("model").GetString());
        Assert.Equal(expectedThinking, body.RootElement.GetProperty("thinking").GetProperty("type").GetString());
    }

    [Fact]
    public async Task ClaudeClient_Opus5_5_不传thinking字段()
    {
        // Opus 5.5 的思考关不掉，disabled 会 400；不传 thinking，靠 effort=low 控制深度。
        var handler = new CapturingHandler(MessageJson("end_turn", "{\"name\":\"Ceramic Mug\"}"));
        var options = Microsoft.Extensions.Options.Options.Create(new ProductImageDescriptionOptions
        {
            Anthropic = new ProductVisionAnthropicOptions { ApiKey = "test-key", Model = "claude-opus-5-5" },
        });
        var client = new ClaudeProductVisionClient(options, NullLogger<ClaudeProductVisionClient>.Instance, new HttpClient(handler));

        await client.DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), null, 60, false, CancellationToken.None);

        using var body = JsonDocument.Parse(handler.Body!);
        Assert.False(body.RootElement.TryGetProperty("thinking", out _));
        Assert.Equal("low", body.RootElement.GetProperty("output_config").GetProperty("effort").GetString());
    }

    [Theory]
    [InlineData("refusal", "模型拒绝处理该图片")]
    [InlineData("max_tokens", "模型输出被截断")]
    public async Task ClaudeClient_拒答或截断_返回失败不读内容(string stopReason, string expectedReason)
    {
        var client = CreateClaudeClient(new CapturingHandler(MessageJson(stopReason, "{\"name\":\"Ceramic\"}")));

        var result = await client.DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), null, 60, false, CancellationToken.None);

        Assert.Null(result.Text);
        Assert.Equal(expectedReason, result.FailureReason);
    }

    [Fact]
    public async Task ClaudeClient_网络异常_返回失败而不是抛出()
    {
        var client = CreateClaudeClient(new ThrowingHandler());

        var result = await client.DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), null, 60, false, CancellationToken.None);

        Assert.Null(result.Text);
        Assert.NotNull(result.FailureReason);
    }

    [Fact]
    public async Task ClaudeClient_未配置密钥_不发请求()
    {
        var handler = new CapturingHandler(MessageJson("end_turn", "{}"));
        var client = CreateClaudeClient(handler, apiKey: null);

        var result = await client.DescribeAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"), null, 60, false, CancellationToken.None);

        Assert.False(client.IsConfigured);
        Assert.Equal("看图服务未配置", result.FailureReason);
        Assert.Null(handler.Body);
    }

    // ---------------- 图片下载：内网防护与缩放 ----------------

    [Theory]
    [InlineData("10.0.0.8", false)]
    [InlineData("172.20.1.1", false)]
    [InlineData("192.168.1.10", false)]
    [InlineData("169.254.169.254", false)]
    [InlineData("127.0.0.1", false)]
    [InlineData("100.64.0.1", false)]
    [InlineData("::1", false)]
    [InlineData("fd00::1", false)]
    [InlineData("8.8.8.8", true)]
    [InlineData("43.159.37.55", true)]
    public void IsPublicAddress_拒绝内网与保留地址(string address, bool expected)
    {
        Assert.Equal(expected, ProductImageFetcher.IsPublicAddress(IPAddress.Parse(address)));
    }

    [Fact]
    public async Task FetchAsync_大图缩到长边上限并统一转JPEG()
    {
        using var source = new Image<Rgba32>(3000, 1000);
        using var png = new MemoryStream();
        await source.SaveAsPngAsync(png);
        var fetcher = CreateFetcher(new CapturingHandler(png.ToArray(), "image/png"));

        var payload = await fetcher.FetchAsync(ImageUrl, CancellationToken.None);

        Assert.Equal("image/jpeg", payload.MediaType);
        var info = Image.Identify(payload.Data);
        Assert.Equal(1568, info.Width);
        Assert.True(info.Height <= 1568);
    }

    [Fact]
    public async Task FetchAsync_不是图片_抛出可读原因()
    {
        var fetcher = CreateFetcher(new CapturingHandler(Encoding.UTF8.GetBytes("<html></html>"), "text/html"));

        var ex = await Assert.ThrowsAsync<ProductImageFetchException>(() => fetcher.FetchAsync(ImageUrl, CancellationToken.None));

        Assert.Equal("不是可识别的图片", ex.Message);
    }

    [Fact]
    public async Task FetchAsync_其它格式和畸形图片_按不是图片处理_不卡住()
    {
        // 只认 JPEG / PNG / WebP（见 UntrustedImage）：供应商外链偶尔给的 GIF、BMP、TIFF 按「不是可识别的图片」处理，
        // 调用方会退回文字翻译或把这一张记成失败，不再把文件交给已停止维护的解码器。
        foreach (var (name, bytes) in UntrustedImageTestSupport.OtherFormats())
        {
            var fetcher = CreateFetcher(new CapturingHandler(bytes, "application/octet-stream"));
            var ex = await Assert.ThrowsAsync<ProductImageFetchException>(() => fetcher.FetchAsync(ImageUrl, CancellationToken.None));
            Assert.True(ex.Message == "不是可识别的图片", $"{name}: {ex.Message}");
        }

        // 公告里的 BigTIFF（24 字节）：以前在识别阶段就空转不返回。
        var bigTiff = CreateFetcher(new CapturingHandler(UntrustedImageTestSupport.BigTiffWithHugeEntryCount(), "image/tiff"));
        await Assert.ThrowsAsync<ProductImageFetchException>(() =>
            UntrustedImageTestSupport.WithinBudgetAsync(() => bigTiff.FetchAsync(ImageUrl, CancellationToken.None)));

        // 带畸形文字块的 PNG：图片本身是好的，照常转成 JPEG，只是不能再卡住。
        var png = UntrustedImageTestSupport.PngWithStallingLegacyExif(UntrustedImageTestSupport.ValidPng(8, 6));
        var legacy = CreateFetcher(new CapturingHandler(png, "image/png"));
        var payload = await UntrustedImageTestSupport.WithinBudgetAsync(() => legacy.FetchAsync(ImageUrl, CancellationToken.None));
        Assert.Equal("image/jpeg", payload.MediaType);
    }

    [Theory]
    [InlineData("file:///etc/passwd")]
    [InlineData("not a url")]
    public async Task FetchAsync_非http地址_直接拒绝(string url)
    {
        var fetcher = CreateFetcher(new CapturingHandler(Array.Empty<byte>(), "image/png"));

        var ex = await Assert.ThrowsAsync<ProductImageFetchException>(() => fetcher.FetchAsync(url, CancellationToken.None));

        Assert.Equal("图片地址无效", ex.Message);
    }

    // ---------------- 测试辅助 ----------------

    private static ProductImageDescriptionItemDto Item(string key, string? imageUrl, string? chineseName, string? productCode = null) =>
        new() { Key = key, ImageUrl = imageUrl, ChineseName = chineseName, ProductCode = productCode };

    private static IOptions<ProductImageDescriptionOptions> Options(string? apiKey = "test-key") =>
        Microsoft.Extensions.Options.Options.Create(new ProductImageDescriptionOptions
        {
            Anthropic = new ProductVisionAnthropicOptions { ApiKey = apiKey },
        });

    private static ClaudeProductVisionClient CreateClaudeClient(HttpMessageHandler handler, string? apiKey = "test-key") =>
        new(Options(apiKey), NullLogger<ClaudeProductVisionClient>.Instance, new HttpClient(handler));

    private static ProductImageFetcher CreateFetcher(HttpMessageHandler handler)
    {
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(ProductImageFetcher.HttpClientName)).Returns(() => new HttpClient(handler, disposeHandler: false));
        return new ProductImageFetcher(factory.Object, Options());
    }

    private static string MessageJson(string stopReason, string text) =>
        JsonSerializer.Serialize(new
        {
            id = "msg_test",
            type = "message",
            role = "assistant",
            model = "claude-sonnet-5-5",
            content = new[] { new { type = "text", text } },
            stop_reason = stopReason,
            stop_sequence = (string?)null,
            stop_details = stopReason == "refusal" ? new { type = "refusal", category = (string?)null, explanation = (string?)null } : null,
            usage = new { input_tokens = 10, output_tokens = 5 },
        });

    private sealed class ServiceHarness
    {
        public Mock<IProductImageFetcher> Fetcher { get; } = new();
        public Mock<IProductVisionClient> Vision { get; } = new();
        public Mock<ITranslationService> Translation { get; } = new();
        public Mock<ISeparatelySoldSetLookup> SetLookup { get; } = new();
        public ProductImageDescriptionService Service { get; }

        public ServiceHarness(bool visionConfigured = true)
        {
            Vision.SetupGet(v => v.IsConfigured).Returns(visionConfigured);
            Fetcher.Setup(f => f.FetchAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new ProductImagePayload(new byte[] { 1 }, "image/jpeg"));
            SeparatelySoldSets();
            Service = new ProductImageDescriptionService(
                Fetcher.Object,
                Vision.Object,
                Translation.Object,
                SetLookup.Object,
                new MemoryCache(new MemoryCacheOptions()),
                Options(),
                NullLogger<ProductImageDescriptionService>.Instance
            );
        }

        public void SeparatelySoldSets(params string[] productCodes) =>
            SetLookup.Setup(l => l.FindAsync(It.IsAny<IReadOnlyCollection<string>>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new HashSet<string>(productCodes, StringComparer.OrdinalIgnoreCase));

        public void TranslateReturns(Dictionary<string, string> translations) =>
            Translation.Setup(t => t.BatchTranslateToEnglishAsync(It.IsAny<List<string>>())).ReturnsAsync(translations);
    }

    private sealed class ThrowingHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw new HttpRequestException("connection reset");
    }

    private sealed class CapturingHandler : HttpMessageHandler
    {
        private readonly byte[] _responseBody;
        private readonly string _contentType;

        public CapturingHandler(string json)
            : this(Encoding.UTF8.GetBytes(json), "application/json") { }

        public CapturingHandler(byte[] responseBody, string contentType)
        {
            _responseBody = responseBody;
            _contentType = contentType;
        }

        public string? Body { get; private set; }

        public string BetaHeader { get; private set; } = string.Empty;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Content != null)
            {
                Body = await request.Content.ReadAsStringAsync(cancellationToken);
            }

            if (request.Headers.TryGetValues("anthropic-beta", out var values))
            {
                BetaHeader = string.Join(",", values);
            }

            var content = new ByteArrayContent(_responseBody);
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(_contentType);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = content };
        }
    }
}
