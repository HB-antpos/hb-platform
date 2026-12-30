using BlazorApp.Api.Features.EmployeeAvatars;
using BlazorApp.FaceIngest.LocalEngine;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>头像自动检查。仓库里不放真人照片：判断规则用假的检测结果测，模型本身只测能加载、没有脸时认得出来。</summary>
public sealed class EmployeeAvatarPhotoInspectorTests
{
    [Fact]
    public void 没有脸的照片认得出来_裁出两张指定比例的图_不带拍摄信息()
    {
        using var source = new Image<Bgr24>(1080, 1440, new Bgr24(120, 130, 140));
        source.Metadata.ExifProfile = new();
        source.Metadata.ExifProfile.SetValue(SixLabors.ImageSharp.Metadata.Profiles.Exif.ExifTag.Model, "SECRET-PHONE");
        using var inspector = CreateInspector();
        var result = inspector.Inspect(ToJpeg(source))!;

        Assert.True(result.AutoChecked);
        Assert.Equal([EmployeeAvatarIssues.NoFace], result.Issues);
        using var photo = Image.Load(result.Photo);
        using var thumb = Image.Load(result.Thumb);
        Assert.Equal((900, 1200, 256, 256), (photo.Width, photo.Height, thumb.Width, thumb.Height));
        Assert.DoesNotContain("SECRET-PHONE", System.Text.Encoding.Latin1.GetString(result.Photo) + System.Text.Encoding.Latin1.GetString(result.Thumb));
    }

    [Fact]
    public void 打不开的和太小的都不收()
    {
        using var inspector = CreateInspector();
        Assert.Null(inspector.Inspect([1, 2, 3]));
        Assert.Null(inspector.Inspect([]));
        using var small = new Image<Bgr24>(300, 400);
        Assert.Null(inspector.Inspect(ToJpeg(small)));
    }

    [Theory]
    [InlineData(300, 260, 300, "")]
    [InlineData(300, 260, 110, EmployeeAvatarIssues.TooFar)]
    [InlineData(60, 100, 760, EmployeeAvatarIssues.TooClose)]
    [InlineData(20, 260, 300, EmployeeAvatarIssues.OffCentre)]
    [InlineData(300, 850, 300, EmployeeAvatarIssues.OffCentre)]
    public void 脸的大小和位置(int x, int y, int height, string expected)
    {
        using var image = Textured(900, 1200);
        Assert.Equal(expected, string.Join(',', Issues(image, Face(x, y, height))));
    }

    [Fact]
    public void 侧脸_歪头_合影_路人不算合影()
    {
        using var image = Textured(900, 1200);
        Assert.Equal([EmployeeAvatarIssues.NotFrontal], Issues(image, Face(300, 260, 300, noseShift: 0.45f)));
        Assert.Equal([EmployeeAvatarIssues.NotFrontal], Issues(image, Face(300, 260, 300, eyeDrop: 0.5f)));
        Assert.Equal([EmployeeAvatarIssues.MultipleFaces], Issues(image, Face(300, 260, 300), Face(620, 260, 220)));
        Assert.Empty(Issues(image, Face(300, 260, 300), Face(20, 60, 60)));
    }

    [Fact]
    public void 太暗_太亮_太糊()
    {
        using var dark = Textured(900, 1200, 0.1f);
        Assert.Contains(EmployeeAvatarIssues.TooDark, Issues(dark, Face(300, 260, 300)));
        using var bright = new Image<Bgr24>(900, 1200, new Bgr24(250, 250, 250));
        Assert.Equal([EmployeeAvatarIssues.TooBright, EmployeeAvatarIssues.Blurry], Issues(bright, Face(300, 260, 300)));
    }

    [Fact]
    public void 裁切_脸靠边或离顶很近时不超出照片_小图里脸约占六成()
    {
        foreach (var face in new[] { Face(0, 0, 300), Face(650, 900, 300), Face(300, 260, 300) })
        {
            foreach (var area in new[]
                     { EmployeeAvatarPhotoInspector.PhotoCrop(900, 1200, face), EmployeeAvatarPhotoInspector.ThumbCrop(900, 1200, face) })
            {
                Assert.True(area.Left >= 0 && area.Top >= 0 && area.Right <= 900 && area.Bottom <= 1200, area.ToString());
            }
        }

        var thumb = EmployeeAvatarPhotoInspector.ThumbCrop(900, 1200, Face(300, 260, 300));
        Assert.Equal(thumb.Width, thumb.Height);
        Assert.InRange(300.0 / thumb.Height, 0.58, 0.62);
        var wide = EmployeeAvatarPhotoInspector.PhotoCrop(1600, 1200, null);
        Assert.Equal((900, 1200, 350), (wide.Width, wide.Height, wide.X));
    }

    private static List<string> Issues(Image<Bgr24> image, params DetectedFace[] faces) =>
        EmployeeAvatarPhotoInspector.FindIssues(image, faces, faces[0], new EmployeeAvatarCheckOptions());

    /// <summary>一张宽是高的四分之三的脸；五个点按正脸摆。</summary>
    private static DetectedFace Face(float x, float y, float height, float noseShift = 0, float eyeDrop = 0)
    {
        var width = height * 0.75f;
        var eyes = width * 0.45f;
        var middle = x + (width / 2);
        var eyeY = y + (height * 0.4f);
        return new DetectedFace(x, y, width, height,
        [
            middle - (eyes / 2), eyeY, middle + (eyes / 2), eyeY + (eyes * eyeDrop), middle + (eyes * noseShift), y + (height * 0.6f),
            middle - (eyes / 3), y + (height * 0.8f), middle + (eyes / 3), y + (height * 0.8f),
        ], 0.9f);
    }

    /// <summary>有明暗纹理的底图，清晰度够高。</summary>
    private static Image<Bgr24> Textured(int width, int height, float level = 1)
    {
        var image = new Image<Bgr24>(width, height);
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                var value = (byte)(((x / 12) + (y / 12)) % 2 == 0 ? 170 * level : 90 * level);
                image[x, y] = new Bgr24(value, value, value);
            }
        }

        return image;
    }

    private static byte[] ToJpeg(Image image)
    {
        using var stream = new MemoryStream();
        image.SaveAsJpeg(stream);
        return stream.ToArray();
    }

    private static EmployeeAvatarPhotoInspector CreateInspector() => new(
        Mock.Of<IOptionsMonitor<EmployeeAvatarOptions>>(item => item.CurrentValue == new EmployeeAvatarOptions()),
        NullLogger<EmployeeAvatarPhotoInspector>.Instance);
}
