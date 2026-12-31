using System.Security.Claims;
using Hbpos.Api.Controllers;
using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.ScreenMessages;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace Hbpos.Api.Tests;

/// <summary>
/// 气球预定搭收银屏消息的轮询一起下发：旧版收银端不受影响、改时间和延后也算变化、
/// 预定查不到时不连累消息，也不会让收银端一直留着已经处理完的预定。
/// </summary>
public sealed class ScreenMessageBalloonBookingTests
{
    private const string Store = "1042";
    private const string Device = "POS_1042_01";

    // 空列表的旧指纹：空串的 SHA-256。旧版收银端必须一直拿到它。
    private const string LegacyEmptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    private static readonly DateTimeOffset Now = new(2026, 12, 31, 1, 0, 0, TimeSpan.Zero);
    private static readonly BalloonBookingScope Scope = new(Store, Device);

    private readonly FakeBalloonBookingRepository repository = new();
    private readonly BalloonBookingClock clock = new(Now);
    private readonly BalloonBookingService bookings;
    private readonly StubMessageRepository messages = new();
    private readonly ScreenMessageService service;

    public ScreenMessageBalloonBookingTests()
    {
        bookings = new BalloonBookingService(repository, new StubStoreTimeZoneResolver(TimeZoneInfo.FindSystemTimeZoneById("Australia/Brisbane")), clock);
        service = new ScreenMessageService(messages, new ScreenMessageClientThrottle(), clock, null, bookings);
    }

    [Fact]
    public async Task 没声明支持的旧版收银端_结果和指纹都和以前一样()
    {
        await CreateAsync();

        var sync = await PollAsync(null, supports: false);

        Assert.Equal(LegacyEmptyHash, sync.Hash);
        Assert.Null(sync.Bookings);
        Assert.Null(repository.LastPendingBefore);
    }

    [Fact]
    public async Task 声明支持的_没变化不回内容_延后和改时间都算变化()
    {
        var booking = await CreateAsync();
        var first = await PollAsync(null);
        Assert.True(first.Changed);
        Assert.Equal(booking.BookingGuid, Assert.Single(first.Bookings!).BookingGuid);
        Assert.Empty(first.Messages!);

        var same = await PollAsync(first.Hash);
        Assert.False(same.Changed);
        Assert.Null(same.Bookings);

        await bookings.SnoozeAsync(
            Scope, booking.BookingGuid, new BalloonBookingSnoozeRequest(Guid.NewGuid(), 1, Now.AddMinutes(10)), CancellationToken.None);
        var snoozed = await PollAsync(first.Hash);
        Assert.True(snoozed.Changed);
        Assert.Equal(Now.AddMinutes(10), snoozed.Bookings![0].SnoozedUntilUtc);

        await bookings.CompleteAsync(
            Scope, booking.BookingGuid, new BalloonBookingActionRequest(Guid.NewGuid(), 2), CancellationToken.None);
        var completed = await PollAsync(snoozed.Hash);
        Assert.True(completed.Changed);
        Assert.Empty(completed.Bookings!);
    }

    [Fact]
    public async Task 预定查不到时_消息照常下发_恢复后哪怕预定已处理完也会通知收起()
    {
        var booking = await CreateAsync();
        messages.Add("msg-1");
        var first = await PollAsync(null);

        repository.PendingFailure = new InvalidOperationException("POSM 暂时连不上");
        var broken = await PollAsync(first.Hash);
        Assert.True(broken.Changed);
        Assert.Equal("msg-1", Assert.Single(broken.Messages!).Id);
        // null = 没查到，收银端要保留手里的；不能回空列表把待充气的都收掉。
        Assert.Null(broken.Bookings);

        // 出问题期间预定在别的机器上处理完了。恢复后指纹必须和「没查到」那次不同，否则收银端会一直留着它。
        repository.PendingFailure = null;
        await bookings.CompleteAsync(
            Scope, booking.BookingGuid, new BalloonBookingActionRequest(Guid.NewGuid(), 1), CancellationToken.None);
        var recovered = await PollAsync(broken.Hash);
        Assert.True(recovered.Changed);
        Assert.Empty(recovered.Bookings!);
    }

    [Fact]
    public async Task 取货时间进入48小时内时_轮询会带出来()
    {
        await CreateAsync(Now.AddHours(50));
        var far = await PollAsync(null);
        Assert.Empty(far.Bookings!);

        clock.Now = Now.AddHours(3);
        var near = await PollAsync(far.Hash);
        Assert.True(near.Changed);
        Assert.Single(near.Bookings!);
    }

    [Theory]
    [InlineData(null, false, false)]
    [InlineData("face-hit", true, false)]
    [InlineData("face-hit, booking", true, true)]
    [InlineData("booking", false, true)]
    [InlineData("bookings", false, false)]
    public async Task 控制器按caps声明传给服务(string? caps, bool faceHit, bool booking)
    {
        var recording = new RecordingService();
        var controller = new ScreenMessagesController(recording)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(DeviceAuthConstants.StoreCodeClaim, Store), new Claim(DeviceAuthConstants.DeviceCodeClaim, Device)],
                        DeviceAuthConstants.Scheme))
                }
            }
        };

        await controller.Pending(null, CancellationToken.None, caps);

        Assert.Equal((faceHit, booking), recording.Capabilities);
    }

    private Task<PosScreenMessageSyncDto> PollAsync(string? knownHash, bool supports = true) =>
        service.GetPendingAsync(
            Store, Device, DeviceSystems.Windows, knownHash, CancellationToken.None, supportsBalloonBooking: supports);

    private async Task<BalloonBookingDto> CreateAsync(DateTimeOffset? pickup = null) =>
        (await bookings.CreateAsync(
            Scope,
            new BalloonBookingCreateRequest(
                Guid.NewGuid(), Guid.NewGuid(), "A-1", pickup ?? Now.AddHours(3), "Amy", "0412345678", null, [], null, Now, "C1", "Leo"),
            CancellationToken.None)).Booking!;

    private sealed class StubMessageRepository : IScreenMessageRepository
    {
        private readonly List<ScreenMessageCandidate> candidates = [];

        public void Add(string id) => candidates.Add(new ScreenMessageCandidate(
            id, Store, true, "消息", false, "any", Now.AddDays(1).UtcDateTime, "总部", Now.UtcDateTime, null, false, null, null, false));

        public Task<IReadOnlyList<ScreenMessageCandidate>> GetStoreCandidatesAsync(
            string storeCode, string deviceCode, DateTime nowUtc, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ScreenMessageCandidate>>(candidates);

        public Task<ScreenMessageCandidate?> FindAsync(
            string messageId, string storeCode, string deviceCode, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task<IReadOnlyList<ScreenMessageImageRow>> GetImagesAsync(
            IReadOnlyList<string> messageIds, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ScreenMessageImageRow>>([]);

        public Task<IReadOnlyList<ScreenMessageFaceHitRow>> GetFaceHitsAsync(
            string storeCode, DateTime nowUtc, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ScreenMessageFaceHitRow>>([]);

        public Task MarkDeliveredAsync(ScreenMessageDeliveryWrite write, CancellationToken cancellationToken) => Task.CompletedTask;

        public Task<DateTime?> AckAsync(ScreenMessageAckWrite write, CancellationToken cancellationToken) =>
            throw new NotSupportedException();

        public Task TouchClientAsync(ScreenMessageClientWrite write, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private sealed class RecordingService : IScreenMessageService
    {
        public (bool FaceHit, bool Booking) Capabilities { get; private set; }

        public Task<PosScreenMessageSyncDto> GetPendingAsync(
            string storeCode,
            string deviceCode,
            string? deviceSystem,
            string? knownHash,
            CancellationToken cancellationToken,
            bool supportsFaceHit = false,
            bool supportsBalloonBooking = false)
        {
            Capabilities = (supportsFaceHit, supportsBalloonBooking);
            return Task.FromResult(new PosScreenMessageSyncDto(false, LegacyEmptyHash, null, Now));
        }

        public Task<PosScreenMessageAckLookupResult> AckAsync(
            string storeCode,
            string deviceCode,
            string? deviceSystem,
            string? messageId,
            PosScreenMessageAckRequest request,
            CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
