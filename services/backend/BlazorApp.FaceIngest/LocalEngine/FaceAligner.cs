namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>
/// 人脸对齐：按五个关键点把脸摆正成 112×112（ArcFace 系列模型约定的标准姿态）。
/// 算法与 InsightFace 的对齐代码一致（其代码为 MIT 许可；这里是按公开算法独立实现，没有用它的模型文件）：
/// 先求把五个点搬到标准位置的「相似变换」（只允许旋转、等比缩放、平移，最小二乘），再按这个变换从原图取像素。
/// </summary>
internal static class FaceAligner
{
    public const int OutputSize = 112;

    /// <summary>标准位置：左眼、右眼、鼻尖、左嘴角、右嘴角（左右指图上的左右）。</summary>
    internal static readonly float[] Template =
    [
        38.2946f, 51.6963f,
        73.5318f, 51.5014f,
        56.0252f, 71.7366f,
        41.5493f, 92.3655f,
        70.7299f, 92.2041f,
    ];

    /// <summary>相似变换：x' = A·x − B·y + Tx，y' = B·x + A·y + Ty。</summary>
    internal readonly record struct Similarity(double A, double B, double Tx, double Ty);

    /// <summary>
    /// 求把 <paramref name="source"/> 的点搬到 <paramref name="target"/> 的最小二乘相似变换。点全部重合（无法确定缩放）时返回 null。
    /// </summary>
    internal static Similarity? Estimate(ReadOnlySpan<float> source, ReadOnlySpan<float> target)
    {
        var count = source.Length / 2;
        double meanSourceX = 0, meanSourceY = 0, meanTargetX = 0, meanTargetY = 0;
        for (var i = 0; i < count; i++)
        {
            meanSourceX += source[i * 2];
            meanSourceY += source[(i * 2) + 1];
            meanTargetX += target[i * 2];
            meanTargetY += target[(i * 2) + 1];
        }

        meanSourceX /= count;
        meanSourceY /= count;
        meanTargetX /= count;
        meanTargetY /= count;

        double dot = 0, cross = 0, variance = 0;
        for (var i = 0; i < count; i++)
        {
            var sourceX = source[i * 2] - meanSourceX;
            var sourceY = source[(i * 2) + 1] - meanSourceY;
            var targetX = target[i * 2] - meanTargetX;
            var targetY = target[(i * 2) + 1] - meanTargetY;
            dot += (sourceX * targetX) + (sourceY * targetY);
            cross += (sourceX * targetY) - (sourceY * targetX);
            variance += (sourceX * sourceX) + (sourceY * sourceY);
        }

        if (variance < 1e-9)
        {
            return null;
        }

        var a = dot / variance;
        var b = cross / variance;
        return new Similarity(a, b, meanTargetX - ((a * meanSourceX) - (b * meanSourceY)), meanTargetY - ((b * meanSourceX) + (a * meanSourceY)));
    }

    /// <summary>
    /// 按五个关键点从原图取出摆正后的 112×112 人脸（BGR）。关键点不可用时返回 null。
    /// 取像素用双线性插值，落在原图之外的部分按黑色处理（与评测脚本里 OpenCV 的 warpAffine 默认行为一致）。
    /// </summary>
    public static BgrImage? Align(BgrImage image, ReadOnlySpan<float> landmarks)
    {
        if (Estimate(landmarks, Template) is not { } transform)
        {
            return null;
        }

        // 输出图的每个像素要回到原图去取，所以用逆变换。
        var scaleSquared = (transform.A * transform.A) + (transform.B * transform.B);
        if (scaleSquared < 1e-12)
        {
            return null;
        }

        var inverseA = transform.A / scaleSquared;
        var inverseB = -transform.B / scaleSquared;
        var output = new byte[OutputSize * OutputSize * 3];
        for (var y = 0; y < OutputSize; y++)
        {
            for (var x = 0; x < OutputSize; x++)
            {
                var shiftedX = x - transform.Tx;
                var shiftedY = y - transform.Ty;
                var sourceX = (inverseA * shiftedX) - (inverseB * shiftedY);
                var sourceY = (inverseB * shiftedX) + (inverseA * shiftedY);
                Sample(image, sourceX, sourceY, output.AsSpan(((y * OutputSize) + x) * 3, 3));
            }
        }

        return new BgrImage(OutputSize, OutputSize, output);
    }

    private static void Sample(BgrImage image, double x, double y, Span<byte> pixel)
    {
        var x0 = (int)Math.Floor(x);
        var y0 = (int)Math.Floor(y);
        var weightX = x - x0;
        var weightY = y - y0;
        for (var channel = 0; channel < 3; channel++)
        {
            var value =
                (At(image, x0, y0, channel) * (1 - weightX) * (1 - weightY))
                + (At(image, x0 + 1, y0, channel) * weightX * (1 - weightY))
                + (At(image, x0, y0 + 1, channel) * (1 - weightX) * weightY)
                + (At(image, x0 + 1, y0 + 1, channel) * weightX * weightY);
            pixel[channel] = (byte)Math.Clamp((int)Math.Round(value), 0, 255);
        }
    }

    private static double At(BgrImage image, int x, int y, int channel)
        => x < 0 || y < 0 || x >= image.Width || y >= image.Height ? 0 : image.Pixels[(((y * image.Width) + x) * 3) + channel];
}
