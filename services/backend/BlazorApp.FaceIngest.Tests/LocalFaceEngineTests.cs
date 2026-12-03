using BlazorApp.FaceIngest.LocalEngine;
using SkiaSharp;
using Xunit;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 本地比对引擎核心的测试（纯计算：对齐、输出解码、补边、坐标换算），不需要模型文件，CI 上始终运行。
/// 需要模型文件的测试在 <c>LocalFaceEngineModelTests.cs</c>，默认不参与编译（见该文件开头的说明）。
/// </summary>
public sealed class LocalFaceEngineTests
{
    // ------------------------------------------------------------------ 对齐

    [Fact]
    public void 对齐_能还原已知的旋转缩放平移()
    {
        // 把标准位置的五个点按「缩小到 0.6 倍、逆时针转 20 度、再平移」搬走，求回来的变换应把它们搬回标准位置。
        const double scale = 0.6;
        var angle = 20 * Math.PI / 180;
        var moved = new float[10];
        for (var i = 0; i < 5; i++)
        {
            var x = FaceAligner.Template[i * 2];
            var y = FaceAligner.Template[(i * 2) + 1];
            moved[i * 2] = (float)((scale * ((Math.Cos(angle) * x) - (Math.Sin(angle) * y))) + 31.5);
            moved[(i * 2) + 1] = (float)((scale * ((Math.Sin(angle) * x) + (Math.Cos(angle) * y))) - 12.25);
        }

        var transform = FaceAligner.Estimate(moved, FaceAligner.Template);

        Assert.NotNull(transform);
        for (var i = 0; i < 5; i++)
        {
            var x = (transform.Value.A * moved[i * 2]) - (transform.Value.B * moved[(i * 2) + 1]) + transform.Value.Tx;
            var y = (transform.Value.B * moved[i * 2]) + (transform.Value.A * moved[(i * 2) + 1]) + transform.Value.Ty;
            Assert.Equal(FaceAligner.Template[i * 2], x, 3);
            Assert.Equal(FaceAligner.Template[(i * 2) + 1], y, 3);
        }
    }

    [Fact]
    public void 对齐_五个点重合时无法确定缩放_返回空()
    {
        var same = new float[] { 5, 5, 5, 5, 5, 5, 5, 5, 5, 5 };

        Assert.Null(FaceAligner.Estimate(same, FaceAligner.Template));
        Assert.Null(FaceAligner.Align(Gradient(40, 40), same));
    }

    [Fact]
    public void 对齐_关键点已在标准位置时_输出就是原图()
    {
        var image = Gradient(FaceAligner.OutputSize, FaceAligner.OutputSize);

        var aligned = FaceAligner.Align(image, FaceAligner.Template);

        Assert.NotNull(aligned);
        Assert.Equal(image.Pixels, aligned.Pixels);
    }

    [Fact]
    public void 对齐_落在原图之外的部分是黑色()
    {
        // 一张 20×20 的全白小图，关键点按标准位置的 0.3 倍摆放：摆正后输出图的 (x, y) 对应原图的 (0.3x, 0.3y)，
        // 所以左上角落在原图内（白），右下角对应原图的 (33, 33)，超出了 20×20（黑）。
        var image = Solid(20, 20, 255);
        var landmarks = new float[10];
        for (var i = 0; i < 10; i++)
        {
            landmarks[i] = FaceAligner.Template[i] * 0.3f;
        }

        var aligned = FaceAligner.Align(image, landmarks);

        Assert.NotNull(aligned);
        Assert.Equal(255, aligned.Pixels[0]);
        Assert.Equal(0, aligned.Pixels[^1]);
        var inside = ((30 * FaceAligner.OutputSize) + 30) * 3;
        Assert.Equal(255, aligned.Pixels[inside]);
    }

    // ------------------------------------------------------------------ 检测输出解码

    [Fact]
    public void 检测解码_单个格子的外框与关键点换算回像素()
    {
        const int stride = 16;
        const int columns = 4;
        const int rows = 4;
        var cls = new float[columns * rows];
        var obj = new float[columns * rows];
        var bbox = new float[columns * rows * 4];
        var kps = new float[columns * rows * 10];
        var index = (2 * columns) + 1; // 第 2 行第 1 列
        cls[index] = 0.81f;
        obj[index] = 1f;
        bbox[index * 4] = 0.5f;                 // 中心在格子里再往右半格
        bbox[(index * 4) + 1] = 0.25f;
        bbox[(index * 4) + 2] = MathF.Log(2f);  // 宽 = 2 格
        bbox[(index * 4) + 3] = MathF.Log(3f);  // 高 = 3 格
        for (var point = 0; point < 5; point++)
        {
            kps[(index * 10) + (point * 2)] = point * 0.1f;
            kps[(index * 10) + (point * 2) + 1] = -point * 0.1f;
        }

        var results = new List<DetectedFace>();
        YuNetDetector.Decode(cls, obj, bbox, kps, stride, columns, rows, 0.5f, results);

        var face = Assert.Single(results);
        Assert.Equal(0.9f, face.Score, 4);
        Assert.Equal(32f, face.Width, 3);
        Assert.Equal(48f, face.Height, 3);
        Assert.Equal(((1 + 0.5f) * stride) - 16f, face.X, 3);
        Assert.Equal(((2 + 0.25f) * stride) - 24f, face.Y, 3);
        Assert.Equal((1 + 0.2f) * stride, face.Landmarks[4], 3);
        Assert.Equal((2 - 0.2f) * stride, face.Landmarks[5], 3);
    }

    [Fact]
    public void 检测解码_低于置信度门槛的格子不输出()
    {
        var results = new List<DetectedFace>();

        YuNetDetector.Decode([0.2f], [1f], new float[4], new float[10], 8, 1, 1, 0.5f, results);

        Assert.Empty(results);
    }

    [Theory]
    [InlineData(1, 32)]
    [InlineData(32, 32)]
    [InlineData(33, 64)]
    [InlineData(118, 128)]
    [InlineData(640, 640)]
    public void 检测输入_宽高向上取到32的倍数(int size, int expected)
        => Assert.Equal(expected, YuNetDetector.PadTo32(size));

    [Fact]
    public void 检测去重_重叠的框只留置信度最高的_不重叠的都留()
    {
        var landmarks = new float[10];
        var best = new DetectedFace(10, 10, 40, 40, landmarks, 0.95f);
        var overlapping = new DetectedFace(14, 12, 40, 40, landmarks, 0.80f);
        var elsewhere = new DetectedFace(200, 200, 30, 30, landmarks, 0.70f);

        var kept = YuNetDetector.NonMaxSuppression([overlapping, elsewhere, best], 0.3f);

        Assert.Equal([best, elsewhere], kept);
    }

    // ------------------------------------------------------------------ 图片

    [Fact]
    public void 图片_无损格式解码后像素与写入的一致_顺序为蓝绿红()
    {
        using var bitmap = new SKBitmap(new SKImageInfo(3, 2, SKColorType.Bgra8888, SKAlphaType.Opaque));
        bitmap.SetPixel(0, 0, new SKColor(red: 10, green: 20, blue: 30));
        bitmap.SetPixel(2, 1, new SKColor(red: 200, green: 100, blue: 50));
        using var encoded = bitmap.Encode(SKEncodedImageFormat.Png, 100);

        var image = BgrImage.TryDecode(encoded.AsSpan());

        Assert.NotNull(image);
        Assert.Equal((3, 2), (image.Width, image.Height));
        Assert.Equal([30, 20, 10], image.Pixels[..3]);
        Assert.Equal([50, 100, 200], image.Pixels[^3..]);
    }

    [Fact]
    public void 图片_解不开或过大的返回空_不抛异常()
    {
        Assert.Null(BgrImage.TryDecode([]));
        Assert.Null(BgrImage.TryDecode([1, 2, 3, 4, 5, 6, 7, 8]));

        using var bitmap = new SKBitmap(new SKImageInfo(64, 8, SKColorType.Bgra8888, SKAlphaType.Opaque));
        using var encoded = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        Assert.Null(BgrImage.TryDecode(encoded.AsSpan(), maxEdge: 32));
    }

    [Fact]
    public void 图片_补边用的是最近的边缘像素()
    {
        var image = new BgrImage(2, 1, [1, 1, 1, 9, 9, 9]);

        var padded = image.PadReplicate(2);

        Assert.Equal((6, 5), (padded.Width, padded.Height));
        // 每一行都是：左边三个取左边缘像素，右边三个取右边缘像素。
        for (var y = 0; y < 5; y++)
        {
            for (var x = 0; x < 6; x++)
            {
                Assert.Equal(x < 3 ? 1 : 9, padded.Pixels[((y * 6) + x) * 3]);
            }
        }
    }

    [Fact]
    public void 图片_带方向标记的照片会被转正()
    {
        // 2×1 的图：左边像素 1、右边像素 9。标记为「需顺时针转 90 度才是正的」时，转正后应是 1×2：上 1 下 9。
        var image = new BgrImage(2, 1, [1, 1, 1, 9, 9, 9]);

        var rotated = BgrImage.ApplyOrigin(image, SKEncodedOrigin.RightTop);
        var flipped = BgrImage.ApplyOrigin(image, SKEncodedOrigin.BottomRight);

        Assert.Equal((1, 2), (rotated.Width, rotated.Height));
        Assert.Equal([1, 1, 1, 9, 9, 9], rotated.Pixels);
        Assert.Equal([9, 9, 9, 1, 1, 1], flipped.Pixels);
        Assert.Same(image, BgrImage.ApplyOrigin(image, SKEncodedOrigin.TopLeft));
    }

    // ------------------------------------------------------------------ 引擎里的小工具

    [Fact]
    public void 补边放大后检出的坐标能换算回原图()
    {
        var landmarks = new float[] { 100, 60, 140, 60, 120, 80, 104, 100, 136, 100 };
        var face = new DetectedFace(80, 40, 80, 100, landmarks, 0.9f);

        var mapped = LocalFaceEngine.MapBack(face, pad: 30);

        Assert.Equal((10f, -10f, 40f, 50f), (mapped.X, mapped.Y, mapped.Width, mapped.Height));
        Assert.Equal(20f, mapped.Landmarks[0]);
        Assert.Equal(0f, mapped.Landmarks[1]);
        Assert.Equal(0.9f, mapped.Score);
        Assert.Equal(20f, mapped.EyeDistance, 3);
    }

    [Fact]
    public void 特征归一化后与自身的相似度为一()
    {
        var a = new float[] { 3, 4, 0 };
        var b = new float[] { 0, 0, 5 };
        LocalFaceEngine.NormalizeInPlace(a);
        LocalFaceEngine.NormalizeInPlace(b);

        Assert.Equal(1f, LocalFaceEngine.Cosine(a, a), 5);
        Assert.Equal(0f, LocalFaceEngine.Cosine(a, b), 5);
        Assert.Throws<ArgumentException>(() => LocalFaceEngine.Cosine(a, new float[2]));
    }

    private static BgrImage Gradient(int width, int height)
    {
        var pixels = new byte[width * height * 3];
        for (var i = 0; i < pixels.Length; i++)
        {
            pixels[i] = (byte)((i * 7) % 251);
        }

        return new BgrImage(width, height, pixels);
    }

    private static BgrImage Solid(int width, int height, byte value)
    {
        var pixels = new byte[width * height * 3];
        Array.Fill(pixels, value);
        return new BgrImage(width, height, pixels);
    }
}
