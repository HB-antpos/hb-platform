using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;

// 命名空间故意和人脸接收服务一致：检测器 YuNetDetector.cs 是直接把那边的源码编进来的（见 BlazorApp.Api.csproj），
// 它只用到这个类的宽、高、像素和缩放。那边的 BgrImage 依赖 SkiaSharp，主后台已经有 ImageSharp，不再多带一个图像库。
namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>一张解码后的图片：按行排列的 B、G、R 三通道字节。</summary>
internal sealed class BgrImage(int width, int height, byte[] pixels)
{
    public int Width { get; } = width;

    public int Height { get; } = height;

    public byte[] Pixels { get; } = pixels;

    public static BgrImage From(Image<Bgr24> image)
    {
        var pixels = new byte[checked(image.Width * image.Height * 3)];
        image.CopyPixelDataTo(pixels);
        return new BgrImage(image.Width, image.Height, pixels);
    }

    public BgrImage Resize(int width, int height)
    {
        using var image = Image.LoadPixelData<Bgr24>(Pixels, Width, Height);
        image.Mutate(context => context.Resize(width, height));
        return From(image);
    }
}
