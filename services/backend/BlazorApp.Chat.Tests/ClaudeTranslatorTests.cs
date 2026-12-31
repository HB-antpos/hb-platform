using System.Text.Json;
using BlazorApp.Chat.Tests.Infrastructure;
using BlazorApp.Chat.Translation;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Tests;

/// <summary>发给 Claude 的请求长什么样、词表怎么读、哪些词不发出去。不连外网，不要数据库。</summary>
public sealed class ClaudeTranslatorTests
{
    [Fact]
    public async Task 换成Haiku_关思考的写法不同_不带拒答兜底()
    {
        var (body, key, beta) = await SendAsync("claude-haiku-5-5", "补货了吗？", TranslationTargets.English);

        Assert.Equal(FakeClaude.ApiKey, key);
        Assert.Null(beta);
        Assert.False(body.TryGetProperty("fallbacks", out _));
        Assert.Equal(("claude-haiku-5-5", "disabled", "low", "json_schema"), (
            body.GetProperty("model").GetString(),
            body.GetProperty("thinking").GetProperty("type").GetString(),
            body.GetProperty("output_config").GetProperty("effort").GetString(),
            body.GetProperty("output_config").GetProperty("format").GetProperty("type").GetString()));
        var system = body.GetProperty("system")[0];
        Assert.Equal("ephemeral", system.GetProperty("cache_control").GetProperty("type").GetString());
        Assert.Contains("- 补货 = restock", system.GetProperty("text").GetString());
        Assert.Equal(
            "Translate into Australian English:\n<message>\n补货了吗？\n</message>",
            body.GetProperty("messages")[0].GetProperty("content").GetString());
    }

    [Fact]
    public async Task 默认用Sonnet_只关掉开头的思考_带上拒答兜底()
    {
        var (body, _, beta) = await SendAsync(new ChatOptions.TranslateOptions().Model, "Where is it?", TranslationTargets.Chinese);

        Assert.Equal("claude-sonnet-5-5", body.GetProperty("model").GetString());
        Assert.Equal("between_tools", body.GetProperty("thinking").GetProperty("type").GetString());
        Assert.Equal("default", body.GetProperty("fallbacks").GetString());
        Assert.Contains("server-side-fallback-2026-07-01", beta);
        Assert.StartsWith("Translate into Simplified Chinese:", body.GetProperty("messages")[0].GetProperty("content").GetString());
    }

    [Theory]
    [InlineData("@Mary Ann 和 @Mary 去收银台", "[[1]] 和 [[2]] 去收银台")]
    [InlineData("看https://a.com/x?y=1，还有 www.b.com。", "看[[1]]，还有 [[2]]。")]
    [InlineData("HB168、hb168-2 和 XD0001513 还有 9312345678907", "[[1]]、[[2]] 和 [[3]] 还有 [[4]]")]
    [InlineData("3 号货架 100ml 的 $12.50 到 3pm", "3 号货架 100ml 的 $12.50 到 3pm")]
    [InlineData("发到 a.b@c.com.au 就行", "发到 [[1]] 就行")]
    [InlineData("本来就写着 [[1]] 和 HB168", "本来就写着 [[1]] 和 [[2]]")]
    [InlineData("打 0412 345 678 或 (02) 9876 5432，+61 412 345 678", "打 [[1]] 或 [[2]]，[[3]]")]
    [InlineData("客服 1300 123 456，供应商 138 1234 5678", "客服 [[1]]，供应商 [[2]]")]
    [InlineData("BSB 062-000 Account No: 1234 5678", "BSB [[1]] Account No: [[2]]")]
    [InlineData("bsb: 062 000，账号 12 3456 78，卡 4111 1111 1111 1111", "bsb: [[1]]，账号 [[2]]，卡 [[3]]")]
    [InlineData("2026-12-16 上午 10 点，12 箱 24 个，$1,250.00", "2026-12-16 上午 10 点，12 箱 24 个，$1,250.00")]
    public void 名字_网址_邮箱_货号换成代号_还能换回来(string text, string masked)
    {
        var source = ProtectedText.Create(text, ["Mary", "Mary Ann", " "]);

        Assert.Equal(masked, source.Masked);
        Assert.Equal(text, source.Restore(source.Masked));
    }

    [Fact]
    public void 代号少了多了都算没翻好_名字后面紧跟着字要隔开()
    {
        var source = ProtectedText.Create("@Liam 看一下 HB168", ["Liam"]);

        Assert.Equal("看一下 HB168，@Liam", source.Restore("看一下 [[ 2 ]]，[[1]]"));
        Assert.Equal("请@Liam 看一下HB168", source.Restore("请[[1]]看一下[[2]]"));
        Assert.Null(source.Restore("[[1]] have a look"));
        Assert.Null(source.Restore("[[1]] [[2]] [[3]]"));
        Assert.Null(source.Restore("[[1]] [[2]] [[99999999999999]]"));
    }

    [Fact]
    public void 分几栏译的_代号在哪一栏都算_少的说出是哪个_参考文字里的直接盖掉()
    {
        var source = ProtectedText.Create("HB168 和 XD0001513", []);

        Assert.Equal(["HB168", "看 XD0001513"], source.Restore(["[[1]]", "看 [[2]]"], out var missing)!);
        Assert.Empty(missing);
        Assert.Equal(["", "只有 HB168"], source.Restore(["", "只有 [[1]]"], out missing)!);
        Assert.Equal(["XD0001513"], missing);
        Assert.Null(source.Restore(["[[1]]", "[[3]]"], out _));
        Assert.Equal("call [...] about [...]", ProtectedText.Redact("call 0412 345 678 about HB168"));
    }

    [Fact]
    public void 词表_服务器上的可以加词改词_写错的行跳过并提醒()
    {
        var path = Path.GetTempFileName();
        try
        {
            File.WriteAllText(path, "﻿# 说明\r\n端架=promo end\r\n\r\n彩灯 = fairy lights\r\n写错了\r\n=x\r\n");
            var glossary = TranslationGlossary.Load(path);

            Assert.Equal(("promo end", "fairy lights", "restock"), (glossary.Terms["端架"], glossary.Terms["彩灯"], glossary.Terms["补货"]));
            Assert.Equal(2, glossary.Warnings.Count);
            Assert.Contains("第 5 行", glossary.Warnings[0]);
            Assert.DoesNotContain("写错了", glossary.Warnings[0]);
        }
        finally
        {
            File.Delete(path);
        }

        var builtIn = TranslationGlossary.Load("/no/such/file.txt");
        Assert.Empty(builtIn.Warnings);
        Assert.InRange(builtIn.Terms.Count, 40, 80);
    }

    [Fact]
    public void 启动检查_密钥或模型写错要报错_不带密钥()
    {
        Assert.True(Validate(_ => { }).Succeeded);
        Assert.True(Validate(translate => translate.ApiKey = FakeClaude.ApiKey).Succeeded);
        foreach (var breakIt in new Action<ChatOptions.TranslateOptions>[]
        {
            translate => translate.ApiKey = "not-a-claude-key",
            translate => translate.Model = "gpt-6",
            translate => translate.Model = "",
            translate => translate.DailyLimit = -1,
        })
        {
            var result = Validate(breakIt);
            Assert.True(result.Failed);
            Assert.DoesNotContain("not-a-claude-key", result.FailureMessage);
        }

        static ValidateOptionsResult Validate(Action<ChatOptions.TranslateOptions> change)
        {
            var options = new ChatOptions
            {
                Database = { ConnectionString = "Host=db" },
                MainApi = { BaseUrl = "http://10.0.0.2:5002", Token = "hbsvc_x" },
            };
            change(options.Translate);
            return new ChatOptionsValidator().Validate(null, options);
        }
    }

    private static async Task<(JsonElement Body, string? Key, string? Beta)> SendAsync(string model, string text, string target)
    {
        var claude = new FakeClaude();
        var options = Options.Create(new ChatOptions { Translate = { ApiKey = FakeClaude.ApiKey, Model = model } });
        var translator = new ClaudeTranslator(new HttpClient(claude), options, TranslationGlossary.Load(null));
        Assert.Equal("译：" + text, await translator.TranslateAsync(text, target, CancellationToken.None));
        return Assert.Single(claude.Requests);
    }
}
