using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.Formats.Png;
using SixLabors.ImageSharp.Formats.Webp;
using SixLabors.ImageSharp.PixelFormats;

namespace BlazorApp.Api.Security;

/// <summary>
/// 解码「外面来的」图片字节的唯一入口：上传的、按网址下载的、Excel 里嵌的、从对象存储读回来的，都算外面来的。
/// 主后台里不要再直接调 <c>Image.Load</c> / <c>Image.Identify</c>（UntrustedImageDecodingTests 会扫源码拦住）。
/// <para>
/// 为什么要有它：ImageSharp 2.1.13 已停止维护，不会再出修复版；而默认配置会按文件头自动挑解码器，
/// 几十字节的畸形文件就能让线程空转不返回、一次申请近 2GB 内存，甚至让整个进程崩溃退出（栈溢出，try/catch 接不住）。
/// 这里把入口收窄到业务真正用到的范围：
/// </para>
/// <list type="number">
/// <item>只认 JPEG / PNG / WebP。TIFF、BMP、GIF、TGA、PBM 的解码器根本不登记，识别阶段就按「不是图片」拒绝。
/// 挡住 GHSA-hh64-22wf-5398（TIFF 自引用，进程崩溃）、GHSA-wmxv-xphr-5c9g（BigTIFF 空转）、
/// GHSA-728h-j83x-rx28（BMP 调色板，一次申请约 1.8GB）。</item>
/// <item>PNG 不读附带信息（文字块、EXIF、ICC）。挡住 GHSA-44ch-5xxf-8g8f（旧式 EXIF 文字块：空转 / 申请近 2GB）。
/// 代价：PNG 自带的 EXIF 方向不再生效；JPEG 的照常读（手机照片都是 JPEG）。</item>
/// </list>
/// <para>
/// 「先识别、再比对类型」挡不住这些：Identify 和 Load 用的是同一套按文件头挑解码器的逻辑，问题在识别阶段就会触发。
/// 所以各处原有的尺寸、类型检查都保留，只是把读图换成走这里。
/// </para>
/// </summary>
public static class UntrustedImage
{
    // 配置只建一次、只读共用：登记完就不再改，多线程同时解码是安全的。
    private static readonly Configuration Restricted = CreateConfiguration();

    /// <summary>允许解码的格式（MIME 类型），给测试核对用：必须正好是三种。</summary>
    internal static IReadOnlyList<string> AllowedMimeTypes { get; } =
        [.. Restricted.ImageFormats.Select(static format => format.DefaultMimeType).Order(StringComparer.Ordinal)];

    /// <summary>
    /// 只读文件头，拿宽高和格式，不解码像素。不是允许的三种格式时返回 null（<paramref name="format"/> 也是 null）。
    /// 内容损坏时和 ImageSharp 一样抛 <see cref="InvalidImageContentException"/>。
    /// </summary>
    public static IImageInfo? Identify(byte[] bytes, out IImageFormat? format) =>
        Image.Identify(Restricted, bytes, out format);

    /// <inheritdoc cref="Identify(byte[], out IImageFormat?)"/>
    public static IImageInfo? Identify(byte[] bytes) => Identify(bytes, out _);

    /// <summary>
    /// 完整解码。不是允许的三种格式时抛 <see cref="UnknownImageFormatException"/>，内容损坏时抛
    /// <see cref="InvalidImageContentException"/>，和各调用方原来接的异常一致。
    /// 解码前先用 <see cref="Identify(byte[])"/> 看尺寸、拒绝过大的图，这一步仍由调用方负责（各入口上限不同）。
    /// </summary>
    public static Image Load(byte[] bytes, out IImageFormat format) => Image.Load(Restricted, bytes, out format);

    /// <inheritdoc cref="Load(byte[], out IImageFormat)"/>
    public static Image Load(byte[] bytes) => Image.Load(Restricted, bytes);

    /// <inheritdoc cref="Load(byte[], out IImageFormat)"/>
    public static Image<TPixel> Load<TPixel>(byte[] bytes)
        where TPixel : unmanaged, IPixel<TPixel> => Image.Load<TPixel>(Restricted, bytes);

    private static Configuration CreateConfiguration()
    {
        // 每个模块只登记自己那一种格式的识别器、解码器和编码器；没列在这里的格式一律识别不出来。
        var configuration = new Configuration(
            new JpegConfigurationModule(),
            new PngConfigurationModule(),
            new WebpConfigurationModule());
        // 关键：PNG 解码不读附带信息，有问题的那段代码（旧式 EXIF 文字块）就走不到了。
        configuration.ImageFormatsManager.SetDecoder(PngFormat.Instance, new PngDecoder { IgnoreMetadata = true });
        return configuration;
    }
}
