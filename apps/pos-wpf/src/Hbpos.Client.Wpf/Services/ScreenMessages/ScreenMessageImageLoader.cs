using System.IO;
using System.Net.Http;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Wpf.Services;

public interface IScreenMessageImageLoader
{
    /// <summary>下载并解码一张消息图片。失败返回 null；调用方取消时抛 <see cref="OperationCanceledException"/>。</summary>
    Task<ImageSource?> LoadAsync(PosScreenMessageImageDto image, CancellationToken cancellationToken = default);
}

/// <summary>
/// 收银屏消息图片：地址是发送时签好的私有下载地址，直接下载、不带设备凭据（和客显广告素材同一做法）。
/// 图片只放在内存里，消息撤掉后随界面状态一起释放，不落盘。
/// 签名地址很长且带查询串，任何日志都只写图片 id，不写地址。
/// </summary>
public sealed class ScreenMessageImageLoader(HttpClient httpClient) : IScreenMessageImageLoader
{
    /// <summary>App 端限制单张 5 MiB，这里留一点余量；超过就不下载，避免异常大文件占满内存。</summary>
    internal const long MaximumImageBytes = 8L * 1024 * 1024;

    /// <summary>解码时长边最多这么多像素：全屏看图够用，三张手机原图也不会占掉上百兆内存。</summary>
    internal const int MaximumDecodePixels = 1920;

    public async Task<ImageSource?> LoadAsync(
        PosScreenMessageImageDto image,
        CancellationToken cancellationToken = default)
    {
        if (!TryCreateRemoteUri(image.Url, out var uri))
        {
            ConsoleLog.Write("ScreenMessage", $"image skipped id={image.Id} reason=invalid-url");
            return null;
        }

        try
        {
            var bytes = await DownloadAsync(image.Id, uri, cancellationToken).ConfigureAwait(false);
            if (bytes is null)
            {
                return null;
            }

            // 解码放到线程池：手机拍的大图解码要几十到上百毫秒，不能卡住收银界面。冻结后的位图可以跨线程使用。
            return await Task.Run(() => Decode(bytes), cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 只记异常类型：HttpRequestException 等的消息里可能带地址。
            ConsoleLog.Write("ScreenMessage", $"image load failed id={image.Id} error={ex.GetType().Name}");
            return null;
        }
    }

    internal static bool TryCreateRemoteUri(string? url, out Uri uri)
    {
        if (Uri.TryCreate(url?.Trim(), UriKind.Absolute, out var parsed) &&
            (parsed.Scheme == Uri.UriSchemeHttps || parsed.Scheme == Uri.UriSchemeHttp))
        {
            uri = parsed;
            return true;
        }

        uri = null!;
        return false;
    }

    private async Task<byte[]?> DownloadAsync(string imageId, Uri uri, CancellationToken cancellationToken)
    {
        using var response = await httpClient.GetAsync(
            uri,
            HttpCompletionOption.ResponseHeadersRead,
            cancellationToken).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode)
        {
            ConsoleLog.Write("ScreenMessage", $"image download failed id={imageId} status={(int)response.StatusCode}");
            return null;
        }

        if (response.Content.Headers.ContentLength is > MaximumImageBytes)
        {
            ConsoleLog.Write("ScreenMessage", $"image skipped id={imageId} reason=too-large");
            return null;
        }

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) > 0)
        {
            // 响应头没给长度时也要守住上限。
            if (buffer.Length + read > MaximumImageBytes)
            {
                ConsoleLog.Write("ScreenMessage", $"image skipped id={imageId} reason=too-large");
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    /// <summary>
    /// 把图片字节解码成冻结的位图：长边超过上限时按比例缩小，并按照片里记录的方向转正
    /// （WPF 默认不理会手机照片的方向标记，竖着拍的照片会横过来）。
    /// </summary>
    internal static ImageSource Decode(byte[] bytes)
    {
        int pixelWidth;
        int pixelHeight;
        Rotation rotation;
        using (var probe = new MemoryStream(bytes, writable: false))
        {
            // 只读文件头：拿到尺寸和方向，不解码像素。
            var decoder = BitmapDecoder.Create(
                probe,
                BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile,
                BitmapCacheOption.None);
            var frame = decoder.Frames[0];
            pixelWidth = frame.PixelWidth;
            pixelHeight = frame.PixelHeight;
            rotation = ReadRotation(frame);
        }

        var bitmap = new BitmapImage();
        using (var stream = new MemoryStream(bytes, writable: false))
        {
            bitmap.BeginInit();
            // OnLoad：EndInit 时就把像素读进内存，之后不再依赖这个流。
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.CreateOptions = BitmapCreateOptions.IgnoreColorProfile;
            bitmap.StreamSource = stream;
            if (pixelWidth >= pixelHeight && pixelWidth > MaximumDecodePixels)
            {
                bitmap.DecodePixelWidth = MaximumDecodePixels;
            }
            else if (pixelHeight > pixelWidth && pixelHeight > MaximumDecodePixels)
            {
                bitmap.DecodePixelHeight = MaximumDecodePixels;
            }

            bitmap.Rotation = rotation;
            bitmap.EndInit();
        }

        // 冻结后可跨线程访问（解码在线程池，显示在 UI 线程）。
        bitmap.Freeze();
        return bitmap;
    }

    private static Rotation ReadRotation(BitmapFrame frame)
    {
        const string OrientationQuery = "/app1/ifd/{ushort=274}";
        try
        {
            if (frame.Metadata is BitmapMetadata metadata &&
                metadata.ContainsQuery(OrientationQuery) &&
                metadata.GetQuery(OrientationQuery) is ushort orientation)
            {
                return MapExifOrientation(orientation);
            }
        }
        catch (Exception)
        {
            // PNG / WebP 等格式没有这项信息，或解码器不支持读取：按不旋转处理。
        }

        return Rotation.Rotate0;
    }

    /// <summary>照片方向标记（EXIF Orientation）到旋转角度；镜像类取值很少见，按不旋转处理。</summary>
    internal static Rotation MapExifOrientation(ushort orientation) => orientation switch
    {
        3 => Rotation.Rotate180,
        6 => Rotation.Rotate90,
        8 => Rotation.Rotate270,
        _ => Rotation.Rotate0
    };
}
