using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Common;

namespace Hbpos.Client.Wpf.Services;

public enum BalloonBookingFailure
{
    /// <summary>别的收银机先处理了：Booking 是最新状态。</summary>
    Conflict,

    /// <summary>这张订单已经有一个没取消的预定：Booking 是那一个。</summary>
    OrderAlreadyBooked,
    NotFound,
    PickupTimeInvalid,
    SnoozeTimeInvalid,
    Invalid
}

/// <summary>
/// 服务器给出了结论：<see cref="Failure"/> 为 null 就是成功（此时一定有 Booking）。
/// 没有结论（断网、超时、5xx、限流、凭据失效）时接口直接抛异常，由调用方稍后重试。
/// </summary>
public sealed record BalloonBookingApiResult(BalloonBookingDto? Booking, BalloonBookingFailure? Failure = null);

/// <summary>充气预定接口。只认设备凭据（由消息处理器统一带上），没人登录时也能补传。</summary>
public interface IBalloonBookingApiClient
{
    Task<BalloonBookingApiResult> CreateAsync(BalloonBookingCreateRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> CompleteAsync(Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> ReopenAsync(Guid bookingGuid, BalloonBookingActionRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> SnoozeAsync(Guid bookingGuid, BalloonBookingSnoozeRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> RescheduleAsync(Guid bookingGuid, BalloonBookingRescheduleRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> CancelAsync(Guid bookingGuid, BalloonBookingCancelRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingApiResult> ReprintAsync(Guid bookingGuid, BalloonBookingReprintRequest request, CancellationToken cancellationToken = default);

    Task<BalloonBookingListDto> SearchAsync(BalloonBookingSearchRequest request, CancellationToken cancellationToken = default);

    Task<BalloonInflationItemSyncDto> GetInflationItemsAsync(string? knownHash, CancellationToken cancellationToken = default);
}

public sealed class BalloonBookingApiClient(HttpClient httpClient) : IBalloonBookingApiClient
{
    internal const string BasePath = "api/v1/stores/current/balloon-bookings";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public Task<BalloonBookingApiResult> CreateAsync(
        BalloonBookingCreateRequest request,
        CancellationToken cancellationToken = default) =>
        PostForResultAsync(BasePath, request, cancellationToken);

    public Task<BalloonBookingApiResult> CompleteAsync(
        Guid bookingGuid,
        BalloonBookingActionRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "complete", request, cancellationToken);

    public Task<BalloonBookingApiResult> ReopenAsync(
        Guid bookingGuid,
        BalloonBookingActionRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "reopen", request, cancellationToken);

    public Task<BalloonBookingApiResult> SnoozeAsync(
        Guid bookingGuid,
        BalloonBookingSnoozeRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "snooze", request, cancellationToken);

    public Task<BalloonBookingApiResult> RescheduleAsync(
        Guid bookingGuid,
        BalloonBookingRescheduleRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "reschedule", request, cancellationToken);

    public Task<BalloonBookingApiResult> CancelAsync(
        Guid bookingGuid,
        BalloonBookingCancelRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "cancel", request, cancellationToken);

    public Task<BalloonBookingApiResult> ReprintAsync(
        Guid bookingGuid,
        BalloonBookingReprintRequest request,
        CancellationToken cancellationToken = default) =>
        ActAsync(bookingGuid, "reprint", request, cancellationToken);

    public async Task<BalloonBookingListDto> SearchAsync(
        BalloonBookingSearchRequest request,
        CancellationToken cancellationToken = default)
    {
        // 用 POST：关键字可能是顾客的姓名或电话，放进网址会留在访问日志里。
        using var content = ToJson(request);
        using var response = await httpClient.PostAsync($"{BasePath}/search", content, cancellationToken).ConfigureAwait(false);
        var list = await ReadDataAsync<BalloonBookingListDto>(response, cancellationToken).ConfigureAwait(false);
        return list with { Bookings = NormalizeAll(list.Bookings) ?? [] };
    }

    public async Task<BalloonInflationItemSyncDto> GetInflationItemsAsync(
        string? knownHash,
        CancellationToken cancellationToken = default)
    {
        var query = string.IsNullOrWhiteSpace(knownHash)
            ? string.Empty
            : $"?knownHash={Uri.EscapeDataString(knownHash.Trim())}";
        using var response = await httpClient.GetAsync($"{BasePath}/inflation-items{query}", cancellationToken).ConfigureAwait(false);
        return await ReadDataAsync<BalloonInflationItemSyncDto>(response, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>轮询和搜索带回来的列表；null = 服务端没查到（或没带），调用方应保留本机手里的。一条坏数据只丢它自己。</summary>
    internal static IReadOnlyList<BalloonBookingDto>? NormalizeAll(IReadOnlyList<BalloonBookingDto>? bookings) =>
        bookings?.Select(Normalize).OfType<BalloonBookingDto>().ToList();

    internal static BalloonBookingDto? Normalize(BalloonBookingDto? booking)
    {
        if (booking is null ||
            booking.BookingGuid == Guid.Empty ||
            booking.OrderGuid == Guid.Empty ||
            booking.PickupAtUtc == default ||
            booking.ScheduledAtUtc == default ||
            booking.Revision < 1 ||
            !BalloonBookingStatuses.All.Contains(booking.Status))
        {
            return null;
        }

        return booking with
        {
            OrderNo = booking.OrderNo?.Trim() ?? string.Empty,
            TimeZoneId = booking.TimeZoneId?.Trim() ?? string.Empty,
            CustomerName = booking.CustomerName?.Trim() ?? string.Empty,
            CustomerPhone = BalloonBookingForm.NormalizePhone(booking.CustomerPhone),
            Note = string.IsNullOrWhiteSpace(booking.Note) ? null : booking.Note.Trim(),
            Items = (booking.Items ?? [])
                .Where(item => item is not null && !string.IsNullOrWhiteSpace(item.Name))
                .Select(item => item with { ProductCode = item.ProductCode?.Trim() ?? string.Empty })
                .ToList(),
            CreatedByDeviceCode = booking.CreatedByDeviceCode ?? string.Empty,
            CreatedByCashierName = booking.CreatedByCashierName ?? string.Empty,
            UpdatedByDeviceCode = booking.UpdatedByDeviceCode ?? string.Empty
        };
    }

    private Task<BalloonBookingApiResult> ActAsync<TRequest>(
        Guid bookingGuid,
        string action,
        TRequest request,
        CancellationToken cancellationToken) =>
        PostForResultAsync($"{BasePath}/{bookingGuid:D}/{action}", request, cancellationToken);

    private async Task<BalloonBookingApiResult> PostForResultAsync<TRequest>(
        string path,
        TRequest request,
        CancellationToken cancellationToken)
    {
        using var content = ToJson(request);
        using var response = await httpClient.PostAsync(path, content, cancellationToken).ConfigureAwait(false);
        // 这三种状态码带着服务端的业务结论（409 里还有最新的那条），正文要读出来，不能当网络错误。
        var isConclusive = response.IsSuccessStatusCode ||
            response.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.NotFound or HttpStatusCode.Conflict;
        var envelope = isConclusive
            ? await ReadEnvelopeAsync<BalloonBookingDto>(response, cancellationToken).ConfigureAwait(false)
            : null;
        if (envelope is null)
        {
            // 网关 / 认证页回的内容不是服务端对这个预定的结论：当作没传成，稍后重试。
            throw new CatalogApiException(
                $"Balloon booking API request failed with HTTP {(int)response.StatusCode}.",
                response.StatusCode,
                errorCode: null);
        }

        var booking = Normalize(envelope.Data);
        if (!envelope.Success)
        {
            return new BalloonBookingApiResult(booking, FailureOf(response.StatusCode, envelope.ErrorCode));
        }

        return booking is not null
            ? new BalloonBookingApiResult(booking)
            : throw new CatalogApiException("Balloon booking API returned an invalid booking.", response.StatusCode, errorCode: null);
    }

    private static BalloonBookingFailure FailureOf(HttpStatusCode status, string? errorCode) => errorCode switch
    {
        BalloonBookingErrorCodes.Conflict => BalloonBookingFailure.Conflict,
        BalloonBookingErrorCodes.OrderAlreadyBooked => BalloonBookingFailure.OrderAlreadyBooked,
        BalloonBookingErrorCodes.NotFound => BalloonBookingFailure.NotFound,
        BalloonBookingErrorCodes.PickupTimeInvalid => BalloonBookingFailure.PickupTimeInvalid,
        BalloonBookingErrorCodes.SnoozeTimeInvalid => BalloonBookingFailure.SnoozeTimeInvalid,
        _ => status switch
        {
            HttpStatusCode.NotFound => BalloonBookingFailure.NotFound,
            HttpStatusCode.Conflict => BalloonBookingFailure.Conflict,
            _ => BalloonBookingFailure.Invalid
        }
    };

    private static async Task<T> ReadDataAsync<T>(HttpResponseMessage response, CancellationToken cancellationToken)
        where T : class
    {
        var envelope = await ReadEnvelopeAsync<T>(response, cancellationToken).ConfigureAwait(false);
        return response.IsSuccessStatusCode && envelope is { Success: true, Data: { } data }
            ? data
            : throw new CatalogApiException(
                envelope?.Message ?? $"Balloon booking API request failed with HTTP {(int)response.StatusCode}.",
                response.StatusCode,
                envelope?.ErrorCode);
    }

    /// <summary>正文不是接口信封（没有 success 字段，例如网关错误页）时返回 null。</summary>
    private static async Task<ApiResult<T>?> ReadEnvelopeAsync<T>(
        HttpResponseMessage response,
        CancellationToken cancellationToken)
        where T : class
    {
        var content = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(content))
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(content);
            return document.RootElement.ValueKind == JsonValueKind.Object &&
                document.RootElement.TryGetProperty("success", out var success) &&
                success.ValueKind is JsonValueKind.True or JsonValueKind.False
                ? document.RootElement.Deserialize<ApiResult<T>>(JsonOptions)
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static StringContent ToJson<T>(T request) =>
        new(JsonSerializer.Serialize(request, JsonOptions), Encoding.UTF8, "application/json");
}
