using System.Net.Http.Json;
using System.Text.Json;
using Hbpos.Contracts.RemoteMaintenance;
using Microsoft.Extensions.Options;

namespace Hbpos.Api.Services;

public sealed class RemoteMaintenanceGatewayOptions
{
    public const string SectionName = "RemoteMaintenance";
    public bool Enabled { get; set; }
    public string CenterBaseUrl { get; set; } = string.Empty;
    public string InterApiKey { get; set; } = string.Empty;
}

public sealed record RemoteMaintenanceGatewayResult<T>(bool Success, T? Data, string? Code, string? Message, int StatusCode = 0)
{
    public static RemoteMaintenanceGatewayResult<T> Ok(T data) => new(true, data, null, null, 200);
    public static RemoteMaintenanceGatewayResult<T> Fail(string code, string message, int statusCode = 0) => new(false, default, code, message, statusCode);
}

/// <summary>
/// 安卓 RustDesk APK 的一次下载（整包或分段）。StatusCode 为中心原状态码（200 / 206 / 416），
/// 与 Content-Length、Content-Range、Accept-Ranges、ETag、Last-Modified 一起原样透传给平板；
/// Content 释放时一并释放中心响应。
/// </summary>
public sealed record RemoteMaintenanceArtifactDownload(
    Stream Content,
    int StatusCode,
    long? ContentLength,
    string? ContentRange,
    string? AcceptRanges,
    string? ETag,
    DateTimeOffset? LastModified);

public interface IRemoteMaintenanceGateway
{
    Task<RemoteMaintenanceGatewayResult<RemoteMaintenancePrepareResponse>> PrepareAsync(
        string hardwareId, RemoteMaintenancePrepareRequest request, CancellationToken cancellationToken);
    Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> CommitAsync(
        string hardwareId, RemoteMaintenanceCommitRequest request, CancellationToken cancellationToken);
    Task<RemoteMaintenanceGatewayResult<Stream>> DownloadArtifactAsync(
        string hardwareId, string kind, CancellationToken cancellationToken);
    /// <summary>安卓平板 POS 拉取 RustDesk 配置与 APK 信息（转发中心 GET android-client）。</summary>
    Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>> GetAndroidClientAsync(
        string hardwareId, CancellationToken cancellationToken);
    /// <summary>下载安卓 RustDesk APK；Range / If-Range 原样转发给中心，支持平板分段续传。</summary>
    Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>> DownloadAndroidArtifactAsync(
        string hardwareId, string? range, string? ifRange, CancellationToken cancellationToken);
    /// <summary>安卓平板 POS 登记 RustDesk ID 与固定密码（转发中心 POST android-register）。</summary>
    Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> RegisterAndroidAsync(
        string hardwareId, RemoteMaintenanceAndroidRegisterRequest request, CancellationToken cancellationToken);
    /// <summary>安卓平板 POS 心跳：monitor token 作为 Bearer 转发到中心 devices/{deviceId}/heartbeat。</summary>
    Task<RemoteMaintenanceGatewayResult<bool>> SendAndroidHeartbeatAsync(
        RemoteMaintenanceAndroidHeartbeatRequest request, CancellationToken cancellationToken);
}

public sealed class RemoteMaintenanceGateway(
    HttpClient httpClient,
    IOptions<RemoteMaintenanceGatewayOptions> options,
    ILogger<RemoteMaintenanceGateway> logger) : IRemoteMaintenanceGateway
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    public const string AndroidRustdeskArtifactKind = "rustdesk-android";

    public Task<RemoteMaintenanceGatewayResult<RemoteMaintenancePrepareResponse>> PrepareAsync(
        string hardwareId, RemoteMaintenancePrepareRequest request, CancellationToken cancellationToken) =>
        SendAsync<RemoteMaintenancePrepareResponse>(hardwareId, HttpMethod.Post, "prepare", request, cancellationToken);

    public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> CommitAsync(
        string hardwareId, RemoteMaintenanceCommitRequest request, CancellationToken cancellationToken) =>
        SendAsync<RemoteMaintenanceCommitResponse>(hardwareId, HttpMethod.Post, "commit", request, cancellationToken);

    public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>> GetAndroidClientAsync(
        string hardwareId, CancellationToken cancellationToken) =>
        SendAsync<RemoteMaintenanceAndroidClientResponse>(hardwareId, HttpMethod.Get, "android-client", null, cancellationToken);

    public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> RegisterAndroidAsync(
        string hardwareId, RemoteMaintenanceAndroidRegisterRequest request, CancellationToken cancellationToken) =>
        SendAsync<RemoteMaintenanceCommitResponse>(hardwareId, HttpMethod.Post, "android-register", request, cancellationToken);

    public async Task<RemoteMaintenanceGatewayResult<bool>> SendAndroidHeartbeatAsync(
        RemoteMaintenanceAndroidHeartbeatRequest request, CancellationToken cancellationToken)
    {
        var configuration = options.Value;
        if (!configuration.Enabled || string.IsNullOrWhiteSpace(configuration.CenterBaseUrl))
            return RemoteMaintenanceGatewayResult<bool>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未配置", 503);
        if (!Uri.TryCreate(configuration.CenterBaseUrl, UriKind.Absolute, out var baseUri))
            return RemoteMaintenanceGatewayResult<bool>.Fail("REMOTE_MAINTENANCE_GATEWAY_INVALID", "远程维护中心地址无效", 503);
        // 中心心跳接口只认 monitor token（与 WPF 状态服务相同），不用内部密钥；token 不进日志。
        using var message = new HttpRequestMessage(HttpMethod.Post, new Uri(baseUri, $"api/remote-maintenance/devices/{request.DeviceId:D}/heartbeat"))
        {
            Content = JsonContent.Create(new
            {
                sequence = request.Sequence,
                agentVersion = AndroidHeartbeatAgent,
                rustdeskId = string.Empty,
                clientVersion = request.ClientVersion,
                serviceStatus = request.ServiceStatus,
            }, options: JsonOptions)
        };
        message.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", request.MonitorToken.Trim());
        try
        {
            using var response = await httpClient.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (response.IsSuccessStatusCode) return RemoteMaintenanceGatewayResult<bool>.Ok(true);
            var code = await TryReadCodeAsync(response, cancellationToken);
            return RemoteMaintenanceGatewayResult<bool>.Fail(code ?? "REMOTE_MAINTENANCE_GATEWAY_REJECTED", "远程维护中心拒绝心跳", (int)response.StatusCode);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Remote maintenance gateway android heartbeat failed");
            return RemoteMaintenanceGatewayResult<bool>.Fail("REMOTE_MAINTENANCE_GATEWAY_UNAVAILABLE", "远程维护中心暂不可用", 503);
        }
    }

    /// <summary>心跳里的 agentVersion：区分安卓平板收银 App 与 WPF 状态服务。</summary>
    public const string AndroidHeartbeatAgent = "pos-android";

    public async Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>> DownloadAndroidArtifactAsync(
        string hardwareId, string? range, string? ifRange, CancellationToken cancellationToken)
    {
        var configuration = options.Value;
        if (!configuration.Enabled || string.IsNullOrWhiteSpace(configuration.CenterBaseUrl) || string.IsNullOrWhiteSpace(configuration.InterApiKey))
            return RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未配置", 503);
        if (!Uri.TryCreate(configuration.CenterBaseUrl, UriKind.Absolute, out var baseUri))
            return RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Fail("REMOTE_MAINTENANCE_GATEWAY_INVALID", "远程维护中心地址无效", 503);
        HttpResponseMessage? response = null;
        using var message = new HttpRequestMessage(HttpMethod.Get, new Uri(baseUri, "api/remote-maintenance/artifacts/" + AndroidRustdeskArtifactKind));
        message.Headers.TryAddWithoutValidation("X-HBPOS-Remote-Maintenance-Key", configuration.InterApiKey);
        message.Headers.TryAddWithoutValidation("X-HBPOS-Hardware-Id", hardwareId.Trim());
        // 分段下载：Range / If-Range 原样交给中心（PhysicalFile + enableRangeProcessing）判断，网关不自行解析。
        if (!string.IsNullOrWhiteSpace(range)) message.Headers.TryAddWithoutValidation("Range", range);
        if (!string.IsNullOrWhiteSpace(ifRange)) message.Headers.TryAddWithoutValidation("If-Range", ifRange);
        try
        {
            response = await httpClient.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            var status = (int)response.StatusCode;
            // 200 整包、206 分段、416 范围越界都按中心原样回给平板（416 要带 Content-Range: bytes */总长，平板据此重来）。
            if (status is 200 or 206 or 416)
            {
                var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
                var download = new RemoteMaintenanceArtifactDownload(
                    new ResponseOwnedStream(stream, response),
                    status,
                    response.Content.Headers.ContentLength,
                    RawHeader(response.Content.Headers, "Content-Range"),
                    RawHeader(response.Headers, "Accept-Ranges"),
                    RawHeader(response.Headers, "ETag"),
                    response.Content.Headers.LastModified);
                return RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Ok(download);
            }
            var code = await TryReadCodeAsync(response, cancellationToken);
            response.Dispose();
            return RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Fail(code ?? "REMOTE_MAINTENANCE_GATEWAY_REJECTED", "远程维护文件下载失败", status);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { response?.Dispose(); throw; }
        catch (Exception ex)
        {
            response?.Dispose();
            logger.LogWarning(ex, "Remote maintenance gateway android artifact download failed");
            return RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Fail("REMOTE_MAINTENANCE_GATEWAY_UNAVAILABLE", "远程维护中心暂不可用", 503);
        }
    }

    private static string? RawHeader(System.Net.Http.Headers.HttpHeaders headers, string name) =>
        headers.TryGetValues(name, out var values) ? string.Join(", ", values) : null;

    public async Task<RemoteMaintenanceGatewayResult<Stream>> DownloadArtifactAsync(
        string hardwareId, string kind, CancellationToken cancellationToken)
    {
        var configuration = options.Value;
        if (!configuration.Enabled || string.IsNullOrWhiteSpace(configuration.CenterBaseUrl) || string.IsNullOrWhiteSpace(configuration.InterApiKey))
            return RemoteMaintenanceGatewayResult<Stream>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未配置", 503);
        if (kind is not ("rustdesk" or "status-agent"))
            return RemoteMaintenanceGatewayResult<Stream>.Fail("REMOTE_MAINTENANCE_ARTIFACT_KIND_INVALID", "artifact 类型无效", 400);
        if (!Uri.TryCreate(configuration.CenterBaseUrl, UriKind.Absolute, out var baseUri))
            return RemoteMaintenanceGatewayResult<Stream>.Fail("REMOTE_MAINTENANCE_GATEWAY_INVALID", "远程维护中心地址无效", 503);
        HttpResponseMessage? response = null;
        using var message = new HttpRequestMessage(HttpMethod.Get, new Uri(baseUri, "api/remote-maintenance/artifacts/" + kind));
        message.Headers.TryAddWithoutValidation("X-HBPOS-Remote-Maintenance-Key", configuration.InterApiKey);
        message.Headers.TryAddWithoutValidation("X-HBPOS-Hardware-Id", hardwareId.Trim());
        try
        {
            response = await httpClient.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                var code = await TryReadCodeAsync(response, cancellationToken);
                response.Dispose();
                return RemoteMaintenanceGatewayResult<Stream>.Fail(code ?? "REMOTE_MAINTENANCE_GATEWAY_REJECTED", "远程维护文件下载失败", (int)response.StatusCode);
            }
            var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            return RemoteMaintenanceGatewayResult<Stream>.Ok(new ResponseOwnedStream(stream, response));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            response?.Dispose();
            logger.LogWarning(ex, "Remote maintenance gateway artifact download failed {Kind}", kind);
            return RemoteMaintenanceGatewayResult<Stream>.Fail("REMOTE_MAINTENANCE_GATEWAY_UNAVAILABLE", "远程维护中心暂不可用", 503);
        }
    }

    private async Task<RemoteMaintenanceGatewayResult<TResponse>> SendAsync<TResponse>(
        string hardwareId, HttpMethod method, string operation, object? request, CancellationToken cancellationToken)
    {
        var configuration = options.Value;
        if (!configuration.Enabled || string.IsNullOrWhiteSpace(configuration.CenterBaseUrl) || string.IsNullOrWhiteSpace(configuration.InterApiKey))
            return RemoteMaintenanceGatewayResult<TResponse>.Fail("REMOTE_MAINTENANCE_DISABLED", "远程维护功能未配置");
        if (!Uri.TryCreate(configuration.CenterBaseUrl, UriKind.Absolute, out var baseUri))
            return RemoteMaintenanceGatewayResult<TResponse>.Fail("REMOTE_MAINTENANCE_GATEWAY_INVALID", "远程维护中心地址无效");
        var endpoint = new Uri(baseUri, "api/remote-maintenance/" + operation);
        // GET（android-client）不带请求体；POST 维持原来的 JSON 请求体。
        using var message = new HttpRequestMessage(method, endpoint)
        {
            Content = request is null ? null : JsonContent.Create(request, options: JsonOptions)
        };
        message.Headers.TryAddWithoutValidation("X-HBPOS-Remote-Maintenance-Key", configuration.InterApiKey);
        message.Headers.TryAddWithoutValidation("X-HBPOS-Hardware-Id", hardwareId.Trim());
        try
        {
            using var response = await httpClient.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (response.IsSuccessStatusCode)
            {
                var data = await response.Content.ReadFromJsonAsync<TResponse>(JsonOptions, cancellationToken);
                return data is null
                    ? RemoteMaintenanceGatewayResult<TResponse>.Fail("REMOTE_MAINTENANCE_EMPTY_RESPONSE", "远程维护中心返回为空")
                    : RemoteMaintenanceGatewayResult<TResponse>.Ok(data);
            }
            logger.LogWarning("Remote maintenance gateway rejected {Operation}. StatusCode={StatusCode}", operation, (int)response.StatusCode);
            var code = await TryReadCodeAsync(response, cancellationToken);
            return RemoteMaintenanceGatewayResult<TResponse>.Fail(code ?? "REMOTE_MAINTENANCE_GATEWAY_REJECTED", "远程维护中心拒绝请求", (int)response.StatusCode);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Remote maintenance gateway failed {Operation}", operation);
            return RemoteMaintenanceGatewayResult<TResponse>.Fail("REMOTE_MAINTENANCE_GATEWAY_UNAVAILABLE", "远程维护中心暂不可用", 503);
        }
    }

    private static async Task<string?> TryReadCodeAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        if (response.IsSuccessStatusCode || response.Content.Headers.ContentLength is > 16_384) return null;
        try
        {
            using var document = JsonDocument.Parse(await response.Content.ReadAsStreamAsync(cancellationToken));
            return document.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
        }
        catch (JsonException) { return null; }
    }

    private sealed class ResponseOwnedStream(Stream inner, HttpResponseMessage response) : Stream
    {
        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                inner.Dispose();
                response.Dispose();
            }
            base.Dispose(disposing);
        }

        public override async ValueTask DisposeAsync()
        {
            await inner.DisposeAsync();
            response.Dispose();
            GC.SuppressFinalize(this);
        }

        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => inner.CanSeek;
        public override bool CanWrite => false;
        public override long Length => inner.Length;
        public override long Position { get => inner.Position; set => inner.Position = value; }
        public override void Flush() => inner.Flush();
        public override Task FlushAsync(CancellationToken cancellationToken) => inner.FlushAsync(cancellationToken);
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => inner.ReadAsync(buffer, cancellationToken);
        public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);
        public override void SetLength(long value) => inner.SetLength(value);
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
