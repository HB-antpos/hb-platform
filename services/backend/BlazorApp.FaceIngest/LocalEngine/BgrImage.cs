using SkiaSharp;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>
/// 一张解码后的图片：按行排列的 BGR 三通道字节（与评测脚本里 OpenCV 的内存布局一致，方便逐像素对照）。
/// SkiaSharp 只在这里用来解码与缩放；补边、摆正等像素运算都自己做，结果不随图像库版本变化。
/// </summary>
internal sealed class BgrImage
{
    public BgrImage(int width, int height, byte[] pixels)
    {
        if (width <= 0 || height <= 0 || pixels.Length != checked(width * height * 3))
        {
            throw new ArgumentException("Pixel buffer does not match the image size.", nameof(pixels));
        }

        Width = width;
        Height = height;
        Pixels = pixels;
    }

    public int Width { get; }

    public int Height { get; }

    /// <summary>长度 = 宽 × 高 × 3，顺序 B、G、R。</summary>
    public byte[] Pixels { get; }

    /// <summary>
    /// 解码 JPEG / PNG。解不开、尺寸为 0 或任一边超过 <paramref name="maxEdge"/> 时返回 null（不抛异常：坏图是常态，由调用方计低质量）。
    /// 关键逻辑：带 EXIF 方向的照片（手机上传的名单参考照片）要先转正，否则人脸是横着的，检测不到。
    /// </summary>
    public static BgrImage? TryDecode(ReadOnlySpan<byte> encoded, int maxEdge = 8192)
    {
        if (encoded.IsEmpty)
        {
            return null;
        }

        try
        {
            using var data = SKData.CreateCopy(encoded);
            using var codec = SKCodec.Create(data);
            if (codec is null)
            {
                return null;
            }

            var width = codec.Info.Width;
            var height = codec.Info.Height;
            if (width <= 0 || height <= 0 || width > maxEdge || height > maxEdge)
            {
                return null;
            }

            // 不带色彩空间：按文件里的原始数值取像素，不做色彩管理换算（与 OpenCV 的做法一致）。
            var info = new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Opaque);
            using var bitmap = new SKBitmap(info);
            var result = codec.GetPixels(info, bitmap.GetPixels());
            if (result is not (SKCodecResult.Success or SKCodecResult.IncompleteInput))
            {
                return null;
            }

            var decoded = FromBgra(bitmap.GetPixelSpan(), width, height, bitmap.RowBytes);
            return ApplyOrigin(decoded, codec.EncodedOrigin);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return null;
        }
    }

    /// <summary>四周各补 <paramref name="pad"/> 像素，补的是最近的边缘像素（OpenCV 的 BORDER_REPLICATE）。</summary>
    public BgrImage PadReplicate(int pad)
    {
        if (pad <= 0)
        {
            return this;
        }

        var width = Width + (pad * 2);
        var height = Height + (pad * 2);
        var pixels = new byte[checked(width * height * 3)];
        for (var y = 0; y < height; y++)
        {
            var sourceY = Math.Clamp(y - pad, 0, Height - 1);
            for (var x = 0; x < width; x++)
            {
                var sourceX = Math.Clamp(x - pad, 0, Width - 1);
                var source = ((sourceY * Width) + sourceX) * 3;
                var target = ((y * width) + x) * 3;
                pixels[target] = Pixels[source];
                pixels[target + 1] = Pixels[source + 1];
                pixels[target + 2] = Pixels[source + 2];
            }
        }

        return new BgrImage(width, height, pixels);
    }

    /// <summary>缩放到指定尺寸。只给「检测」用（放大小图 / 缩小大图）；摆正人脸永远从原图取像素，不经过这里。</summary>
    public BgrImage Resize(int width, int height)
    {
        if (width == Width && height == Height)
        {
            return this;
        }

        var sourceInfo = new SKImageInfo(Width, Height, SKColorType.Bgra8888, SKAlphaType.Opaque);
        using var source = new SKBitmap(sourceInfo);
        ToBgra(source.GetPixelSpan(), source.RowBytes);
        // 放大用三次插值（细节更顺），缩小用线性 + 多级缩略（避免锯齿）。
        var sampling = width >= Width && height >= Height
            ? new SKSamplingOptions(SKCubicResampler.CatmullRom)
            : new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear);
        using var resized = source.Resize(new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Opaque), sampling)
            ?? throw new InvalidOperationException("Image resize failed.");
        return FromBgra(resized.GetPixelSpan(), width, height, resized.RowBytes);
    }

    private static BgrImage FromBgra(ReadOnlySpan<byte> bgra, int width, int height, int rowBytes)
    {
        var pixels = new byte[checked(width * height * 3)];
        for (var y = 0; y < height; y++)
        {
            var row = bgra.Slice(y * rowBytes, width * 4);
            var target = y * width * 3;
            for (var x = 0; x < width; x++)
            {
                pixels[target++] = row[x * 4];
                pixels[target++] = row[(x * 4) + 1];
                pixels[target++] = row[(x * 4) + 2];
            }
        }

        return new BgrImage(width, height, pixels);
    }

    private void ToBgra(Span<byte> bgra, int rowBytes)
    {
        for (var y = 0; y < Height; y++)
        {
            var row = bgra.Slice(y * rowBytes, Width * 4);
            var source = y * Width * 3;
            for (var x = 0; x < Width; x++)
            {
                row[x * 4] = Pixels[source++];
                row[(x * 4) + 1] = Pixels[source++];
                row[(x * 4) + 2] = Pixels[source++];
                row[(x * 4) + 3] = 255;
            }
        }
    }

    /// <summary>按 EXIF 方向把图转正。八种取值分别是：原样、左右翻、转 180°、上下翻、沿主对角线翻、顺时针 90°、沿副对角线翻、逆时针 90°。</summary>
    internal static BgrImage ApplyOrigin(BgrImage image, SKEncodedOrigin origin)
    {
        if (origin is SKEncodedOrigin.TopLeft or SKEncodedOrigin.Default)
        {
            return image;
        }

        var swap = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
        var width = swap ? image.Height : image.Width;
        var height = swap ? image.Width : image.Height;
        var pixels = new byte[image.Pixels.Length];
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                // (x, y) 是转正后的坐标，算出它在原图里的位置。
                var (sourceX, sourceY) = origin switch
                {
                    SKEncodedOrigin.TopRight => (image.Width - 1 - x, y),
                    SKEncodedOrigin.BottomRight => (image.Width - 1 - x, image.Height - 1 - y),
                    SKEncodedOrigin.BottomLeft => (x, image.Height - 1 - y),
                    SKEncodedOrigin.LeftTop => (y, x),
                    SKEncodedOrigin.RightTop => (y, image.Height - 1 - x),
                    SKEncodedOrigin.RightBottom => (image.Width - 1 - y, image.Height - 1 - x),
                    SKEncodedOrigin.LeftBottom => (image.Width - 1 - y, x),
                    _ => (x, y),
                };
                var source = ((sourceY * image.Width) + sourceX) * 3;
                var target = ((y * width) + x) * 3;
                pixels[target] = image.Pixels[source];
                pixels[target + 1] = image.Pixels[source + 1];
                pixels[target + 2] = image.Pixels[source + 2];
            }
        }

        return new BgrImage(width, height, pixels);
    }
}
