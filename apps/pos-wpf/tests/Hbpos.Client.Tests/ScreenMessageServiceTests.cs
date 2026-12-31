using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows.Media;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Tests;

/// <summary>
/// 收银屏消息的接口客户端与业务编排：请求路径、指纹怎么带、确认回执的内容、
/// 404 与网络失败怎么区分、设备没认证时不发请求。
/// </summary>
public sealed class ScreenMessageServiceTests
{
    private static readonly DateTimeOffset ServerTime = new(2026, 12, 9, 4, 8, 0, TimeSpan.Zero);

    // ---- 接口客户端 ----

    [Fact]
    public async Task Pending_request_uses_the_device_scoped_path_and_sends_no_hash_on_first_poll()
    {
        var requests = new List<HttpRequestMessage>();
        var client = CreateClient(request =>
        {
            requests.Add(request);
            return Json(HttpStatusCode.OK, new
            {
                success = true,
                data = new
                {
                    changed = true,
                    hash = "abc123",
                    messages = new[]
                    {
                        new
                        {
                            id = "m1",
                            body = "hello",
                            isUrgent = true,
                            senderName = "Sean",
                            targetAllDevices = false,
                            createdAtUtc = "2026-12-09T04:05:00Z",
                            expiresAtUtc = "2026-12-09T13:59:59Z",
                            images = new[] { new { id = "i1", url = "https://files.example.test/a.jpg?sign=x", width = 800, height = 600 } }
                        }
                    },
                    serverTimeUtc = "2026-12-09T04:08:00Z"
                }
            });
        });

        var sync = await client.GetPendingAsync(knownHash: null);

        var request = Assert.Single(requests);
        Assert.Equal(HttpMethod.Get, request.Method);
        Assert.Equal("/api/v1/stores/current/screen-messages/pending", request.RequestUri?.AbsolutePath);
        Assert.Equal("?caps=face-hit", request.RequestUri?.Query);
        Assert.True(sync.Changed);
        Assert.Equal("abc123", sync.Hash);
        Assert.Equal(ServerTime, sync.ServerTimeUtc);
        var message = Assert.Single(sync.Messages!);
        Assert.Equal("m1", message.Id);
        Assert.True(message.IsUrgent);
        Assert.False(message.TargetAllDevices);
        Assert.Equal("i1", Assert.Single(message.Images).Id);
    }

    [Fact]
    public async Task Pending_request_carries_the_known_hash()
    {
        Uri? requested = null;
        var client = CreateClient(request =>
        {
            requested = request.RequestUri;
            return Json(HttpStatusCode.OK, new
            {
                success = true,
                data = new { changed = false, hash = "abc123", messages = (object?)null, serverTimeUtc = "2026-12-09T04:08:00Z" }
            });
        });

        var sync = await client.GetPendingAsync("abc123");

        Assert.Equal("?caps=face-hit&knownHash=abc123", requested?.Query);
        Assert.False(sync.Changed);
        Assert.Null(sync.Messages);
    }

    [Theory]
    [InlineData(HttpStatusCode.InternalServerError)]
    [InlineData(HttpStatusCode.NotFound)]
    [InlineData(HttpStatusCode.Unauthorized)]
    public async Task Pending_failure_throws_so_the_caller_keeps_the_screen(HttpStatusCode statusCode)
    {
        var client = CreateClient(_ => new HttpResponseMessage(statusCode));

        var exception = await Assert.ThrowsAsync<CatalogApiException>(() => client.GetPendingAsync("abc"));

        Assert.Equal(statusCode, exception.StatusCode);
    }

    [Fact]
    public async Task Ack_posts_cashier_minimise_count_and_version_to_the_message_path()
    {
        HttpRequestMessage? captured = null;
        string? body = null;
        var client = CreateClient(request =>
        {
            captured = request;
            body = request.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
            return Json(HttpStatusCode.OK, new
            {
                success = true,
                data = new { id = "m 1", ackedAtUtc = "2026-12-09T04:08:10Z" }
            });
        });

        var result = await client.AckAsync("m 1", new PosScreenMessageAckRequest("C007", "Jason", 2, "1.0.122"));

        Assert.Equal(HttpMethod.Post, captured?.Method);
        Assert.Equal("/api/v1/stores/current/screen-messages/m%201/ack", captured?.RequestUri?.AbsolutePath);
        using var json = JsonDocument.Parse(body!);
        Assert.Equal("C007", json.RootElement.GetProperty("cashierId").GetString());
        Assert.Equal("Jason", json.RootElement.GetProperty("cashierName").GetString());
        Assert.Equal(2, json.RootElement.GetProperty("minimizeCount").GetInt32());
        Assert.Equal("1.0.122", json.RootElement.GetProperty("appVersion").GetString());
        Assert.Equal(new DateTimeOffset(2026, 12, 9, 4, 8, 10, TimeSpan.Zero), result?.AckedAtUtc);
    }

    [Fact]
    public async Task Ack_not_found_with_the_api_envelope_means_the_message_is_gone()
    {
        var client = CreateClient(_ => Json(HttpStatusCode.NotFound, new
        {
            success = false,
            errorCode = "SCREEN_MESSAGE_NOT_FOUND",
            message = "gone"
        }));

        Assert.Null(await client.AckAsync("m1", new PosScreenMessageAckRequest(null, null)));
    }

    [Fact]
    public async Task Ack_not_found_without_an_envelope_is_a_failure_not_a_withdrawal()
    {
        // 路由不存在（入口切到了还没部署本功能的服务端）：不能把卡片当成已撤回撤掉。
        var client = CreateClient(_ => new HttpResponseMessage(HttpStatusCode.NotFound));

        var exception = await Assert.ThrowsAsync<CatalogApiException>(() =>
            client.AckAsync("m1", new PosScreenMessageAckRequest(null, null)));

        Assert.Equal(HttpStatusCode.NotFound, exception.StatusCode);
    }

    [Fact]
    public async Task Ack_server_error_throws()
    {
        var client = CreateClient(_ => new HttpResponseMessage(HttpStatusCode.BadGateway)
        {
            Content = new StringContent("<html>bad gateway</html>", Encoding.UTF8, "text/html")
        });

        await Assert.ThrowsAsync<CatalogApiException>(() =>
            client.AckAsync("m1", new PosScreenMessageAckRequest(null, null)));
    }

    // ---- 业务编排 ----

    [Fact]
    public async Task Service_does_not_poll_until_the_device_is_authorised()
    {
        var api = new FakeApiClient();
        var service = new ScreenMessageService(api, new FakeImageLoader(), new DeviceAuthorizationState());

        Assert.Null(await service.PollAsync());

        Assert.Empty(api.KnownHashes);
    }

    [Fact]
    public async Task Service_starts_with_an_empty_hash_then_reuses_the_latest_one()
    {
        var api = new FakeApiClient();
        var service = CreateService(api);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [Message("m1")], ServerTime));
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(false, "h1", null, ServerTime));
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h2", [], ServerTime));
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(false, "h2", null, ServerTime));

        var first = await service.PollAsync();
        var second = await service.PollAsync();
        var third = await service.PollAsync();
        await service.PollAsync();

        Assert.Equal(["", "h1", "h1", "h2"], api.KnownHashes);
        Assert.True(first!.Changed);
        Assert.Equal("m1", Assert.Single(first.Messages).Id);
        Assert.Equal(ServerTime, first.ServerTimeUtc);
        Assert.False(second!.Changed);
        Assert.True(third!.Changed);
        Assert.Empty(third.Messages);
    }

    [Fact]
    public async Task Failed_poll_keeps_the_previous_hash_for_the_next_attempt()
    {
        var api = new FakeApiClient();
        var service = CreateService(api);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [Message("m1")], ServerTime));
        api.Pending.Enqueue(() => throw new HttpRequestException("offline"));
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(false, "h1", null, ServerTime));

        await service.PollAsync();
        await Assert.ThrowsAsync<HttpRequestException>(() => service.PollAsync());
        await service.PollAsync();

        Assert.Equal(["", "h1", "h1"], api.KnownHashes);
    }

    [Fact]
    public async Task Changed_response_without_a_list_is_treated_as_an_empty_list()
    {
        var api = new FakeApiClient();
        var service = CreateService(api);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", null, default));

        var result = await service.PollAsync();

        Assert.True(result!.Changed);
        Assert.Empty(result.Messages);
        Assert.Null(result.ServerTimeUtc);
    }

    // ---- 顺带拉充气预定 ----

    [Fact]
    public async Task Balloon_capability_is_only_declared_for_stores_that_switched_it_on()
    {
        Uri? requested = null;
        var client = CreateClient(request =>
        {
            requested = request.RequestUri;
            return Json(HttpStatusCode.OK, new { success = true, data = new { changed = false, hash = "h1" } });
        });

        await client.GetPendingAsync("h1", includeBalloonBookings: true);
        Assert.Equal("?caps=face-hit,booking&knownHash=h1", requested?.Query);
        await client.GetPendingAsync("h1");
        Assert.Equal("?caps=face-hit&knownHash=h1", requested?.Query);
    }

    [Fact]
    public async Task Bookings_ride_along_with_the_poll_and_an_unchanged_answer_keeps_the_local_copy()
    {
        var api = new FakeApiClient();
        var bookings = new FakeBalloonBookingService(TimeProvider.System);
        var service = CreateService(api, bookings: bookings);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [], ServerTime)
        {
            Bookings = [BalloonBookingTestData.Booking(ServerTime)]
        });
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(false, "h1", null, ServerTime));

        await service.PollAsync();
        await service.PollAsync();

        Assert.Equal([true, true], api.BalloonBookingRequests);
        // 没变 = null：不是「一个都没有」，本机的不能删。
        Assert.Equal(["accept 1", "sync", "accept null", "sync"], bookings.Actions);
    }

    [Fact]
    public async Task Bookings_that_could_not_be_stored_are_asked_for_again()
    {
        var api = new FakeApiClient();
        var bookings = new FakeBalloonBookingService(TimeProvider.System) { NextFailure = new InvalidOperationException("disk") };
        var service = CreateService(api, bookings: bookings);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [], ServerTime));
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [], ServerTime));

        await Assert.ThrowsAsync<InvalidOperationException>(() => service.PollAsync());
        await service.PollAsync();

        // 指纹没有更新，下一轮拿到的是整份。
        Assert.Equal(["", ""], api.KnownHashes);
    }

    [Fact]
    public async Task Switched_off_store_does_not_ask_for_bookings_but_still_sends_unfinished_actions()
    {
        var api = new FakeApiClient();
        var bookings = new FakeBalloonBookingService(TimeProvider.System);
        bookings.SetEnabled(false);
        var service = CreateService(api, bookings: bookings);
        api.Pending.Enqueue(() => new PosScreenMessageSyncDto(true, "h1", [], ServerTime));

        await service.PollAsync();

        Assert.Equal([false], api.BalloonBookingRequests);
        Assert.Equal(["sync"], bookings.Actions);
    }

    [Fact]
    public async Task Ack_sends_cashier_minimise_count_and_app_version()
    {
        var api = new FakeApiClient();
        var service = CreateService(api, new FakeVersion("1.0.122"));

        var outcome = await service.AckAsync("m1", " C007 ", "Jason", 3);

        Assert.Equal(ScreenMessageAckOutcome.Acked, outcome);
        var (id, request) = Assert.Single(api.Acks);
        Assert.Equal("m1", id);
        Assert.Equal(new PosScreenMessageAckRequest("C007", "Jason", 3, "1.0.122"), request);
    }

    [Fact]
    public async Task Ack_without_a_cashier_sends_nulls()
    {
        var api = new FakeApiClient();
        var service = CreateService(api);

        await service.AckAsync("m1", null, "  ", -4);

        var (_, request) = Assert.Single(api.Acks);
        Assert.Null(request.CashierId);
        Assert.Null(request.CashierName);
        Assert.Equal(0, request.MinimizeCount);
    }

    [Fact]
    public async Task Ack_maps_not_found_to_gone_and_errors_to_failed_without_throwing()
    {
        var api = new FakeApiClient();
        var service = CreateService(api);

        api.AckHandler = () => null;
        Assert.Equal(ScreenMessageAckOutcome.Gone, await service.AckAsync("m1", null, null, 0));

        api.AckHandler = () => throw new HttpRequestException("offline");
        Assert.Equal(ScreenMessageAckOutcome.Failed, await service.AckAsync("m1", null, null, 0));

        api.AckHandler = () => throw new TaskCanceledException("timeout");
        Assert.Equal(ScreenMessageAckOutcome.Failed, await service.AckAsync("m1", null, null, 0));
    }

    [Theory]
    [InlineData("https://files.example.test/a.jpg?sign=x", true)]
    [InlineData("http://files.example.test/a.jpg", true)]
    [InlineData("file:///C:/Windows/win.ini", false)]
    [InlineData("pos-messages/a.jpg", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Image_loader_only_downloads_absolute_http_addresses(string? url, bool expected)
    {
        Assert.Equal(expected, ScreenMessageImageLoader.TryCreateRemoteUri(url, out _));
    }

    [Theory]
    [InlineData(1, 0)]
    [InlineData(3, 180)]
    [InlineData(6, 90)]
    [InlineData(8, 270)]
    [InlineData(2, 0)]
    public void Image_loader_turns_phone_photos_upright(int exifOrientation, int expectedDegrees)
    {
        var rotation = ScreenMessageImageLoader.MapExifOrientation((ushort)exifOrientation);

        Assert.Equal(expectedDegrees, (int)rotation * 90);
    }

    private static ScreenMessageService CreateService(
        FakeApiClient api,
        IAppVersionProvider? version = null,
        IBalloonBookingService? bookings = null)
    {
        var authorization = new DeviceAuthorizationState();
        authorization.Set(new DeviceAuthorizationContext("POS_1013_0931", "1013", "HW", "AUTH"));
        return new ScreenMessageService(api, new FakeImageLoader(), authorization, version, bookings);
    }

    private static PosScreenMessageDto Message(string id) =>
        new(id, "body", false, "Sean", true, ServerTime.AddMinutes(-3), ServerTime.AddDays(1), []);

    private static ScreenMessageApiClient CreateClient(Func<HttpRequestMessage, HttpResponseMessage> responder) =>
        new(new HttpClient(new StubHttpMessageHandler(responder))
        {
            BaseAddress = new Uri("https://pos.example.test/")
        });

    private static HttpResponseMessage Json(HttpStatusCode statusCode, object payload) =>
        new(statusCode)
        {
            Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
        };

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> responder)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken) =>
            Task.FromResult(responder(request));
    }

    private sealed class FakeApiClient : IScreenMessageApiClient
    {
        public Queue<Func<PosScreenMessageSyncDto>> Pending { get; } = new();

        public List<string> KnownHashes { get; } = [];

        public List<(string MessageId, PosScreenMessageAckRequest Request)> Acks { get; } = [];

        public Func<PosScreenMessageAckResultDto?> AckHandler { get; set; } =
            () => new PosScreenMessageAckResultDto("m1", ServerTime);

        /// <summary>每次拉取有没有顺带要充气预定。</summary>
        public List<bool> BalloonBookingRequests { get; } = [];

        public Task<PosScreenMessageSyncDto> GetPendingAsync(
            string? knownHash,
            bool includeBalloonBookings = false,
            CancellationToken cancellationToken = default)
        {
            KnownHashes.Add(knownHash ?? string.Empty);
            BalloonBookingRequests.Add(includeBalloonBookings);
            try
            {
                return Task.FromResult(Pending.Dequeue()());
            }
            catch (Exception ex)
            {
                return Task.FromException<PosScreenMessageSyncDto>(ex);
            }
        }

        public Task<PosScreenMessageAckResultDto?> AckAsync(
            string messageId,
            PosScreenMessageAckRequest request,
            CancellationToken cancellationToken = default)
        {
            Acks.Add((messageId, request));
            try
            {
                return Task.FromResult(AckHandler());
            }
            catch (Exception ex)
            {
                return Task.FromException<PosScreenMessageAckResultDto?>(ex);
            }
        }
    }

    private sealed class FakeImageLoader : IScreenMessageImageLoader
    {
        public Task<ImageSource?> LoadAsync(
            PosScreenMessageImageDto image,
            CancellationToken cancellationToken = default) =>
            Task.FromResult<ImageSource?>(null);
    }

    private sealed class FakeVersion(string version) : IAppVersionProvider
    {
        public string CurrentVersion => version;
    }
}
