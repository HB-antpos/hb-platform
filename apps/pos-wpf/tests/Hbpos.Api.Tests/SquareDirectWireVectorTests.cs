using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hbpos.Api.Services;
using Hbpos.Contracts.Square;

namespace Hbpos.Api.Tests;

/// <summary>
/// 直连 Square 的跨端样例：与大屏收银的 square-direct-wire.test.ts 共用 test-fixtures/square-direct/vectors.json。
/// 平板直连没成功时会用同一个幂等键改走 POS API，Square 只认「同键同内容」，
/// 任何一边改了创建结账的请求体（包括多一个、少一个 null 字段）都会在这里或 TS 侧失败。
/// </summary>
public sealed class SquareDirectWireVectorTests
{
    private static readonly JsonSerializerOptions WebOptions = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task Create_checkout_body_matches_the_shared_vectors()
    {
        using var document = LoadVectors();
        var cases = document.RootElement.GetProperty("createCheckout").EnumerateArray().ToArray();
        Assert.True(cases.Length >= 5);
        Assert.Equal(
            document.RootElement.GetProperty("squareVersion").GetString(),
            SquareTerminalRestOptions.DefaultApiVersion);

        foreach (var item in cases)
        {
            var handler = new RecordingHandler("""{ "checkout": { "id": "checkout-vector" } }""");
            using var httpClient = new HttpClient(handler);
            var service = new SquareTerminalBackendService(
                new StaticSquareTokenService(),
                new HttpSquareTerminalRestClient(httpClient));
            var request = item.GetProperty("request").Deserialize<SquareCreateCheckoutRequest>(WebOptions)!;

            await service.CreateCheckoutAsync(request, CancellationToken.None);

            var name = item.GetProperty("name").GetString();
            Assert.Equal(item.GetProperty("url").GetString(), handler.Url);
            // DeepEquals 区分「字段为 null」和「没有这个字段」，正好是这里要守住的差别。
            Assert.True(
                JsonNode.DeepEquals(
                    JsonNode.Parse(item.GetProperty("body").GetRawText()),
                    JsonNode.Parse(handler.Body!)),
                $"{name}: {handler.Body}");
        }
    }

    [Fact]
    public async Task Checkout_and_payment_responses_map_to_the_shared_vectors()
    {
        using var document = LoadVectors();
        foreach (var item in document.RootElement.GetProperty("checkouts").EnumerateArray())
        {
            using var httpClient = new HttpClient(new RecordingHandler(item.GetProperty("response").GetRawText()));
            var actual = await new HttpSquareTerminalRestClient(httpClient).GetCheckoutAsync(
                item.GetProperty("environment").GetString()!, "token", "checkout", CancellationToken.None);
            var expected = item.GetProperty("expected").Deserialize<SquareCheckoutStatusResponse>(WebOptions)!;

            Assert.NotNull(actual);
            Assert.Equal(expected.CheckoutId, actual!.CheckoutId);
            Assert.Equal(expected.Environment, actual.Environment);
            Assert.Equal(expected.Status, actual.Status);
            Assert.Equal(expected.DeviceId, actual.DeviceId);
            Assert.Equal(expected.LocationId, actual.LocationId);
            Assert.Equal(expected.AmountMoney, actual.AmountMoney);
            Assert.Equal(expected.PaymentIds, actual.PaymentIds);
            Assert.Equal(expected.CancelReason, actual.CancelReason);
            Assert.Equal(expected.UpdatedAt, actual.UpdatedAt);
        }

        foreach (var item in document.RootElement.GetProperty("payments").EnumerateArray())
        {
            using var httpClient = new HttpClient(new RecordingHandler(item.GetProperty("response").GetRawText()));
            var actual = await new HttpSquareTerminalRestClient(httpClient).GetPaymentAsync(
                item.GetProperty("environment").GetString()!, "token", "payment", CancellationToken.None);
            var expected = item.GetProperty("expected").Deserialize<SquarePaymentStatusDto>(WebOptions)!;

            Assert.NotNull(actual);
            Assert.Equal(expected with { RefundIds = null }, actual! with { RefundIds = null });
            Assert.Equal(expected.RefundIds, actual.RefundIds);
        }
    }

    /// <summary>
    /// 平板退款先走 POS API，连不上才用同一个幂等键直连，所以退款请求体也必须两边相同（没有原因时发 null）。
    /// </summary>
    [Fact]
    public async Task Refund_body_and_response_match_the_shared_vectors()
    {
        using var document = LoadVectors();
        var requests = document.RootElement.GetProperty("createRefund").EnumerateArray().ToArray();
        Assert.True(requests.Length >= 2);
        foreach (var item in requests)
        {
            var handler = new RecordingHandler("""{ "refund": { "id": "refund-vector" } }""");
            using var httpClient = new HttpClient(handler);
            var request = item.GetProperty("request").Deserialize<SquareRefundRequest>(WebOptions)!;

            await new SquareTerminalBackendService(
                new StaticSquareTokenService(),
                new HttpSquareTerminalRestClient(httpClient)).CreateRefundAsync(request, CancellationToken.None);

            Assert.Equal(item.GetProperty("url").GetString(), handler.Url);
            Assert.True(
                JsonNode.DeepEquals(
                    JsonNode.Parse(item.GetProperty("body").GetRawText()),
                    JsonNode.Parse(handler.Body!)),
                $"{item.GetProperty("name").GetString()}: {handler.Body}");
        }

        var responses = document.RootElement.GetProperty("refunds").EnumerateArray().ToArray();
        Assert.True(responses.Length >= 2);
        foreach (var item in responses)
        {
            using var httpClient = new HttpClient(new RecordingHandler(item.GetProperty("response").GetRawText()));
            var actual = await new HttpSquareTerminalRestClient(httpClient).GetRefundAsync(
                item.GetProperty("environment").GetString()!, "token", "refund", CancellationToken.None);

            Assert.Equal(item.GetProperty("expected").Deserialize<SquareRefundResponse>(WebOptions), actual);
        }
    }

    private static JsonDocument LoadVectors()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            var candidate = Path.Combine(current.FullName, "test-fixtures", "square-direct", "vectors.json");
            if (File.Exists(candidate))
            {
                return JsonDocument.Parse(File.ReadAllText(candidate));
            }

            current = current.Parent;
        }

        throw new InvalidOperationException(
            "未找到 test-fixtures/square-direct/vectors.json：" + AppContext.BaseDirectory);
    }

    private sealed class StaticSquareTokenService : ISquareTokenService
    {
        public Task<SquareTokenResponse?> GetActiveTokenAsync(string environment, CancellationToken cancellationToken) =>
            Task.FromResult<SquareTokenResponse?>(new SquareTokenResponse(environment, "token", DateTimeOffset.UtcNow));
    }

    private sealed class RecordingHandler(string responseJson) : HttpMessageHandler
    {
        public string? Url { get; private set; }

        public string? Body { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            Url = request.RequestUri!.AbsoluteUri;
            Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(responseJson, Encoding.UTF8, "application/json")
            };
        }
    }
}
