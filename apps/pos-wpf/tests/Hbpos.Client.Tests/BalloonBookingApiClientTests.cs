using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Common;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>充气预定接口：服务器的业务结论和「没传成」要分清，顾客信息不进网址。</summary>
public sealed class BalloonBookingApiClientTests
{
    private static readonly DateTimeOffset Pickup = At("2027-01-02T05:30:00Z");
    private static readonly BalloonBookingActionRequest Action = new(Guid.NewGuid(), 3, "1", "Amy");

    private readonly List<(HttpMethod Method, Uri Uri, string Body)> _requests = [];

    [Fact]
    public async Task Conflict_carries_the_latest_booking_and_the_two_kinds_are_told_apart()
    {
        var latest = Booking(Pickup) with { Status = BalloonBookingStatuses.Completed, Revision = 4 };
        var client = CreateClient(HttpStatusCode.Conflict, Failed(BalloonBookingErrorCodes.Conflict, latest));

        var result = await client.CompleteAsync(latest.BookingGuid, Action);

        Assert.Equal(BalloonBookingFailure.Conflict, result.Failure);
        Assert.Equal((BalloonBookingStatuses.Completed, 4), (result.Booking!.Status, result.Booking.Revision));
        var request = Assert.Single(_requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal(
            $"/api/v1/stores/current/balloon-bookings/{latest.BookingGuid:D}/complete",
            request.Uri.AbsolutePath);
        using var body = JsonDocument.Parse(request.Body);
        Assert.Equal(3, body.RootElement.GetProperty("revision").GetInt32());
        Assert.Equal("Amy", body.RootElement.GetProperty("cashierName").GetString());

        var booked = await CreateClient(HttpStatusCode.Conflict, Failed(BalloonBookingErrorCodes.OrderAlreadyBooked, latest))
            .CreateAsync(CreateRequest());
        Assert.Equal(BalloonBookingFailure.OrderAlreadyBooked, booked.Failure);
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest, BalloonBookingErrorCodes.PickupTimeInvalid, BalloonBookingFailure.PickupTimeInvalid)]
    [InlineData(HttpStatusCode.BadRequest, BalloonBookingErrorCodes.SnoozeTimeInvalid, BalloonBookingFailure.SnoozeTimeInvalid)]
    [InlineData(HttpStatusCode.BadRequest, "SOMETHING_NEW", BalloonBookingFailure.Invalid)]
    [InlineData(HttpStatusCode.NotFound, BalloonBookingErrorCodes.NotFound, BalloonBookingFailure.NotFound)]
    public async Task Refusals_from_the_server_are_conclusions_not_network_errors(
        HttpStatusCode status,
        string errorCode,
        BalloonBookingFailure expected)
    {
        var result = await CreateClient(status, Failed(errorCode, null)).CompleteAsync(Guid.NewGuid(), Action);

        Assert.Equal(expected, result.Failure);
        Assert.Null(result.Booking);
    }

    [Theory]
    [InlineData(HttpStatusCode.NotFound, "<html>blocked</html>")]
    [InlineData(HttpStatusCode.BadRequest, "{\"title\":\"Bad Request\"}")]
    [InlineData(HttpStatusCode.OK, "")]
    [InlineData(HttpStatusCode.Unauthorized, "{\"success\":false}")]
    [InlineData(HttpStatusCode.TooManyRequests, "{\"success\":false}")]
    [InlineData(HttpStatusCode.InternalServerError, "{\"success\":false}")]
    public async Task Gateway_pages_and_server_faults_throw_so_the_action_is_retried(HttpStatusCode status, string body)
    {
        // 当成「服务器说没有这个预定」的话，没传上去的操作就丢了。
        var error = await Assert.ThrowsAsync<CatalogApiException>(
            () => CreateClient(status, body).CompleteAsync(Guid.NewGuid(), Action));

        Assert.Equal(status, error.StatusCode);
    }

    [Fact]
    public async Task Search_keeps_customer_details_out_of_the_address()
    {
        var good = Booking(Pickup) with { CustomerPhone = " 0412 345 678 ", CustomerName = " Sarah " };
        var client = CreateClient(
            HttpStatusCode.OK,
            Ok(new BalloonBookingListDto([good, good with { Revision = 0 }, good with { Status = "Lost" }], true, Pickup)));

        var result = await client.SearchAsync(new BalloonBookingSearchRequest(BalloonBookingStatuses.Pending, Keyword: "0400 000"));

        // 一条坏数据只丢它自己。
        var booking = Assert.Single(result.Bookings);
        Assert.Equal(("Sarah", "0412345678"), (booking.CustomerName, booking.CustomerPhone));
        Assert.True(result.HasMore);
        var request = Assert.Single(_requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Empty(request.Uri.Query);
        Assert.Contains("0400 000", request.Body, StringComparison.Ordinal);
    }

    [Fact]
    public void Missing_list_means_unknown_while_an_empty_list_means_none()
    {
        Assert.Null(BalloonBookingApiClient.NormalizeAll(null));
        Assert.Empty(BalloonBookingApiClient.NormalizeAll([])!);
        // 90 天后清空了姓名电话的旧预定照样能显示。
        var purged = Booking(Pickup) with { CustomerName = null!, CustomerPhone = null!, Items = null!, Note = " " };
        var booking = Assert.Single(BalloonBookingApiClient.NormalizeAll([purged])!);
        Assert.Equal((string.Empty, string.Empty, null), (booking.CustomerName, booking.CustomerPhone, booking.Note));
        Assert.Empty(booking.Items);
    }

    [Fact]
    public async Task Inflation_items_send_the_known_hash_only_when_there_is_one()
    {
        var client = CreateClient(HttpStatusCode.OK, Ok(new BalloonInflationItemSyncDto(false, "h1", null, Brisbane)));

        var result = await client.GetInflationItemsAsync("h1");
        await client.GetInflationItemsAsync(null);

        Assert.Equal((false, "h1", Brisbane), (result.Changed, result.Hash, result.TimeZoneId));
        Assert.Equal(["?knownHash=h1", string.Empty], _requests.Select(request => request.Uri.Query));
    }

    private static BalloonBookingCreateRequest CreateRequest() => new(
        Guid.NewGuid(),
        Guid.NewGuid(),
        "6E0F13AB",
        Pickup,
        "Test Customer",
        "0400000000",
        null,
        SampleItems,
        44.97m,
        Pickup.AddHours(-3),
        "1",
        "Amy");

    private static string Ok<T>(T data) =>
        JsonSerializer.Serialize(new { success = true, data }, new JsonSerializerOptions(JsonSerializerDefaults.Web));

    private static string Failed(string errorCode, BalloonBookingDto? data) =>
        JsonSerializer.Serialize(new { success = false, errorCode, data }, new JsonSerializerOptions(JsonSerializerDefaults.Web));

    private BalloonBookingApiClient CreateClient(HttpStatusCode status, string body) =>
        new(new HttpClient(new StubHandler(this, status, body)) { BaseAddress = new Uri("https://pos.example.test/") });

    private sealed class StubHandler(BalloonBookingApiClientTests owner, HttpStatusCode status, string body) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            var sent = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken);
            owner._requests.Add((request.Method, request.RequestUri!, sent));
            return new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }
}
