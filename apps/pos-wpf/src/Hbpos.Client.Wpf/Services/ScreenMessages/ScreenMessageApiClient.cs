using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Wpf.Services;

public interface IScreenMessageApiClient
{
    /// <summary>
    /// 带上次的指纹拉取本机应显示的收银屏消息：指纹没变时服务端只回 <c>Changed=false</c>。
    /// 门店与设备由认证头决定，不传任何门店 / 设备参数。请求失败抛 <see cref="CatalogApiException"/> 或网络异常。
    /// <paramref name="includeBalloonBookings"/>：充气预定开着的店，同一趟把待充气的预定也带回来。
    /// </summary>
    Task<PosScreenMessageSyncDto> GetPendingAsync(
        string? knownHash,
        bool includeBalloonBookings = false,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 确认一条消息。返回 null 表示服务端明确回了 404（消息已撤回 / 已过期 / 不属于本机），调用方直接把卡片撤掉；
    /// 其余失败（断网、超时、5xx、没带信封的 404）一律抛异常，卡片保留。
    /// </summary>
    Task<PosScreenMessageAckResultDto?> AckAsync(
        string messageId,
        PosScreenMessageAckRequest request,
        CancellationToken cancellationToken = default);
}

/// <summary>收银屏消息接口（路径与 Hbpos.Api 的 screen-messages 控制器一致，只要求设备认证）。</summary>
public sealed class ScreenMessageApiClient(HttpClient httpClient) : IScreenMessageApiClient
{
    internal const string PendingPath = "api/v1/stores/current/screen-messages/pending";
    /// <summary>告诉服务端本机会显示比对提醒的两张照片；没有这一项的旧版收不到这类消息。</summary>
    internal const string CapabilitiesQuery = "?caps=face-hit";
    /// <summary>本机还会显示充气预定提醒。能力之间用逗号隔开，由服务端拆分。</summary>
    internal const string BalloonBookingCapability = $",{PosScreenMessageCapabilities.BalloonBooking}";
    internal const string NotFoundErrorCode = "SCREEN_MESSAGE_NOT_FOUND";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static string BuildAckPath(string messageId) =>
        $"api/v1/stores/current/screen-messages/{Uri.EscapeDataString(messageId.Trim())}/ack";

    public async Task<PosScreenMessageSyncDto> GetPendingAsync(
        string? knownHash,
        bool includeBalloonBookings = false,
        CancellationToken cancellationToken = default)
    {
        var capabilities = includeBalloonBookings ? CapabilitiesQuery + BalloonBookingCapability : CapabilitiesQuery;
        // 启动后第一次拉取指纹为空：不带指纹，服务端一定回完整列表。
        var query = string.IsNullOrWhiteSpace(knownHash)
            ? capabilities
            : $"{capabilities}&knownHash={Uri.EscapeDataString(knownHash.Trim())}";
        using var response = await httpClient.GetAsync(PendingPath + query, cancellationToken);
        var envelope = await ReadEnvelopeAsync<PosScreenMessageSyncDto>(response, cancellationToken);
        EnsureSuccess(response, envelope);

        // 成功但没有 data：按「没有变化、无指纹」处理，调用方不会动屏幕上已有的消息。
        return envelope?.Data ?? new PosScreenMessageSyncDto(false, string.Empty, null, default);
    }

    public async Task<PosScreenMessageAckResultDto?> AckAsync(
        string messageId,
        PosScreenMessageAckRequest request,
        CancellationToken cancellationToken = default)
    {
        var body = JsonSerializer.Serialize(request, JsonOptions);
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var response = await httpClient.PostAsync(BuildAckPath(messageId), content, cancellationToken);
        var envelope = await ReadEnvelopeAsync<PosScreenMessageAckResultDto>(response, cancellationToken);

        // 只有带接口信封的 404 才算「这条消息已经不在了」。没有信封的 404 多半是路由不存在
        // （入口切到了还没部署本功能的服务端），那种情况不能把卡片撤掉。
        if (response.StatusCode == HttpStatusCode.NotFound &&
            envelope is not null &&
            (!envelope.Success || string.Equals(envelope.ErrorCode, NotFoundErrorCode, StringComparison.OrdinalIgnoreCase)))
        {
            return null;
        }

        EnsureSuccess(response, envelope);

        // 成功但没有 data：服务端已经记下回执，确认时间用本机当前时间补上（只用于返回值，不影响显示）。
        return envelope?.Data ?? new PosScreenMessageAckResultDto(messageId, DateTimeOffset.UtcNow);
    }

    private static async Task<ApiResult<T>?> ReadEnvelopeAsync<T>(
        HttpResponseMessage response,
        CancellationToken cancellationToken)
        where T : class
    {
        var content = await response.Content.ReadAsStringAsync(cancellationToken);
        if (string.IsNullOrWhiteSpace(content))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<ApiResult<T>>(content, JsonOptions);
        }
        catch (JsonException ex)
        {
            if (!response.IsSuccessStatusCode)
            {
                // 失败响应的正文不是接口信封（网关错误页等）：按状态码处理即可。
                return null;
            }

            throw new CatalogApiException(
                "Screen message API returned invalid JSON.",
                response.StatusCode,
                errorCode: null,
                ex);
        }
    }

    private static void EnsureSuccess<T>(HttpResponseMessage response, ApiResult<T>? envelope)
    {
        if (!response.IsSuccessStatusCode)
        {
            throw new CatalogApiException(
                envelope?.Message ?? $"Screen message API request failed with HTTP {(int)response.StatusCode}.",
                response.StatusCode,
                envelope?.ErrorCode);
        }

        if (envelope is null || !envelope.Success)
        {
            throw new CatalogApiException(
                envelope?.Message ?? "Screen message API returned a failure response.",
                response.StatusCode,
                envelope?.ErrorCode);
        }
    }
}
