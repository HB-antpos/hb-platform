using BlazorApp.Api.Security;
using BlazorApp.FaceIngest.LocalEngine;
using Microsoft.Extensions.Options;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;

namespace BlazorApp.Api.Features.EmployeeAvatars;

public static class EmployeeAvatarIssues
{
    public const string NoFace = "NoFace";
    public const string MultipleFaces = "MultipleFaces";
    public const string TooFar = "TooFar";
    public const string TooClose = "TooClose";
    public const string OffCentre = "OffCentre";
    public const string NotFrontal = "NotFrontal";
    public const string TooDark = "TooDark";
    public const string TooBright = "TooBright";
    public const string Blurry = "Blurry";
}

/// <summary>检查结果和裁好的两张 JPEG：3:4 半身图、1:1 头肩小图，都不带任何元数据。</summary>
public sealed record EmployeeAvatarInspection(bool AutoChecked, IReadOnlyList<string> Issues, byte[] Photo, byte[] Thumb);

public interface IEmployeeAvatarPhotoInspector
{
    /// <summary>检查并裁好两张图。返回 null = 不是能用的照片（解不开、太小）。</summary>
    EmployeeAvatarInspection? Inspect(byte[] content);
}

/// <summary>
/// 头像照片的自动检查和裁切，全在本进程里做，照片不发给任何外部服务。
/// 只用 YuNet 找出「脸在哪儿」（外框和五个点），不算人脸特征，也不和人脸登记、抓拍比对。
/// 检测器出故障时放行并标成「没检查」，不能因为它坏了让全店交不了照片。
/// </summary>
internal sealed class EmployeeAvatarPhotoInspector(
    IOptionsMonitor<EmployeeAvatarOptions> options,
    ILogger<EmployeeAvatarPhotoInspector> logger
) : IEmployeeAvatarPhotoInspector, IDisposable
{
    internal const int MinimumEdge = 480;
    internal const int ThumbSize = 256;
    // App 交来的约 1200×1600；上限留了几倍余量，再大的不解码，免得一张图吃掉上百 MB 内存。
    private const int MaximumSourceEdge = 4096;
    private const long MaximumSourcePixels = 8_000_000;
    private const int WorkingEdge = 1600;
    private const int PhotoWidth = 900;

    // 找脸前先缩到这么大：半身照的脸在大图上太大，直接找会在衣服、背景上误报出「第二张脸」（实测 1440 误报，960 以下都正常）。
    private const int DetectionEdge = 640;

    // 小图里脸高约占六成，头顶和肩膀刚好进来；圆形和圆角方形都够用。
    private const float ThumbFaceShare = 0.6f;

    // PublicationOnly：加载失败不记住异常，下一张照片会重新加载，不用重启。
    private readonly Lazy<YuNetDetector> _detector = new(() => new YuNetDetector(
        Path.Combine(AppContext.BaseDirectory, "Assets", "FaceDetect", "yunet_dynamic.onnx"),
        new Microsoft.ML.OnnxRuntime.SessionOptions { IntraOpNumThreads = 2 },
        scoreThreshold: 0.6f), LazyThreadSafetyMode.PublicationOnly);

    public EmployeeAvatarInspection? Inspect(byte[] content)
    {
        using var image = Decode(content);
        if (image == null)
        {
            return null;
        }

        IReadOnlyList<DetectedFace>? faces = null;
        try
        {
            faces = Detect(image);
        }
        catch (Exception ex)
        {
            // 只记异常类型，不记照片的任何信息。
            logger.LogError("头像自动检查不可用，本次放行交人工审核: {ErrorType}", ex.GetType().Name);
        }

        var face = faces?.MaxBy(static item => item.Area);
        var issues = faces == null ? [] : FindIssues(image, faces, face, options.CurrentValue.Check);
        return new EmployeeAvatarInspection(
            faces != null, issues, Encode(image, PhotoCrop(image.Width, image.Height, face), PhotoWidth, 85),
            Encode(image, ThumbCrop(image.Width, image.Height, face), ThumbSize, 82));
    }

    private List<DetectedFace> Detect(Image<Bgr24> image)
    {
        var scale = Math.Min(1f, (float)DetectionEdge / Math.Max(image.Width, image.Height));
        using var small = image.Clone(context => context.Resize((int)(image.Width * scale), (int)(image.Height * scale)));
        var back = 1f / scale;
        return [.. _detector.Value.Detect(BgrImage.From(small)).Select(face => new DetectedFace(
            face.X * back, face.Y * back, face.Width * back, face.Height * back, [.. face.Landmarks.Select(value => value * back)], face.Score))];
    }

    private static Image<Bgr24>? Decode(byte[] content)
    {
        try
        {
            // 先只看头部：几百 KB 的文件也可能声明极大的尺寸，超过上限的不解码。
            // 读图一律走 UntrustedImage：只认 JPEG / PNG / WebP，畸形的 TIFF、BMP 在这里就被当成「不是图片」。
            var info = UntrustedImage.Identify(content);
            if (info == null || Math.Min(info.Width, info.Height) < MinimumEdge
                || Math.Max(info.Width, info.Height) > MaximumSourceEdge
                || (long)info.Width * info.Height > MaximumSourcePixels)
            {
                return null;
            }

            var image = UntrustedImage.Load<Bgr24>(content);
            // 手机照片靠 EXIF 标方向，先转正再找脸；缩到工作尺寸，检测和裁切都用这一张。
            image.Mutate(static context => context.AutoOrient());
            if (Math.Max(image.Width, image.Height) > WorkingEdge)
            {
                image.Mutate(static context => context.Resize(new ResizeOptions
                {
                    Mode = ResizeMode.Max,
                    Size = new Size(WorkingEdge, WorkingEdge),
                }));
            }

            return image;
        }
        catch (Exception ex) when (ex is ImageFormatException or InvalidImageContentException or NotSupportedException)
        {
            return null;
        }
    }

    internal static List<string> FindIssues(
        Image<Bgr24> image, IReadOnlyList<DetectedFace> faces, DetectedFace? face, EmployeeAvatarCheckOptions check)
    {
        if (face == null)
        {
            return [EmployeeAvatarIssues.NoFace];
        }

        var issues = new List<string>();
        // 远处路过的人脸很小，不算；差不多大的第二张脸才算合影。
        if (faces.Any(other => !ReferenceEquals(other, face) && other.Score >= 0.7f && other.Area >= face.Area * 0.25f))
        {
            issues.Add(EmployeeAvatarIssues.MultipleFaces);
        }

        var share = face.Height / image.Height;
        if (share < check.MinFaceHeight)
        {
            issues.Add(EmployeeAvatarIssues.TooFar);
        }
        else if (share > check.MaxFaceHeight)
        {
            issues.Add(EmployeeAvatarIssues.TooClose);
        }

        var centreX = (face.X + (face.Width / 2)) / image.Width;
        var centreY = (face.Y + (face.Height / 2)) / image.Height;
        var slack = face.Width * 0.1f;
        if (centreX is < 0.22f or > 0.78f || centreY > 0.68f || face.Y < -slack
            || face.X < -slack || face.X + face.Width > image.Width + slack)
        {
            issues.Add(EmployeeAvatarIssues.OffCentre);
        }

        // 五个点：两只眼、鼻尖、两个嘴角。正脸时鼻尖在两眼正中，转头就会偏向一边。
        var points = face.Landmarks;
        var turn = Math.Abs(points[4] - ((points[0] + points[2]) / 2)) / Math.Max(1f, face.EyeDistance);
        var tilt = Math.Abs(Math.Atan2(points[3] - points[1], points[2] - points[0])) * 180 / Math.PI;
        if (turn > check.MaxTurn || tilt > check.MaxTiltDegrees)
        {
            issues.Add(EmployeeAvatarIssues.NotFrontal);
        }

        var (brightness, sharpness) = MeasureFace(image, face);
        if (brightness < check.MinBrightness)
        {
            issues.Add(EmployeeAvatarIssues.TooDark);
        }
        else if (brightness > check.MaxBrightness)
        {
            issues.Add(EmployeeAvatarIssues.TooBright);
        }

        if (sharpness < check.MinSharpness)
        {
            issues.Add(EmployeeAvatarIssues.Blurry);
        }

        return issues;
    }

    /// <summary>脸部的平均亮度和清晰度。先缩到固定大小，否则同一张脸拍得大小不同，清晰度没法用一个门槛比。</summary>
    internal static (double Brightness, double Sharpness) MeasureFace(Image<Bgr24> image, DetectedFace face)
    {
        const int size = 96;
        var area = Rectangle.Intersect(
            new Rectangle((int)face.X, (int)face.Y, Math.Max(1, (int)face.Width), Math.Max(1, (int)face.Height)), image.Bounds());
        if (area.Width < 2 || area.Height < 2)
        {
            return (0, 0);
        }

        using var gray = image.Clone(context => context.Crop(area).Resize(size, size)).CloneAs<L8>();
        var pixels = new L8[size * size];
        gray.CopyPixelDataTo(pixels);
        var brightness = pixels.Average(static pixel => (double)pixel.PackedValue);

        double sum = 0, squares = 0;
        var count = (size - 2) * (size - 2);
        for (var y = 1; y < size - 1; y++)
        {
            for (var x = 1; x < size - 1; x++)
            {
                var index = (y * size) + x;
                double value = (4 * pixels[index].PackedValue) - pixels[index - 1].PackedValue - pixels[index + 1].PackedValue
                    - pixels[index - size].PackedValue - pixels[index + size].PackedValue;
                sum += value;
                squares += value * value;
            }
        }

        var mean = sum / count;
        return (brightness, (squares / count) - (mean * mean));
    }

    /// <summary>3:4 半身图：取能放下的最大一块，左右对着脸，上下从顶上开始。没检测到脸时取正中。</summary>
    internal static Rectangle PhotoCrop(int width, int height, DetectedFace? face)
    {
        var cropWidth = Math.Min(width, height * 3 / 4);
        var cropHeight = Math.Min(height, cropWidth * 4 / 3);
        var centreX = face == null ? width / 2f : face.X + (face.Width / 2);
        var faceTop = face == null ? 0f : face.Y - (face.Height * 0.8f);
        return new Rectangle(
            Math.Clamp((int)(centreX - (cropWidth / 2f)), 0, width - cropWidth),
            Math.Clamp((int)faceTop, 0, height - cropHeight),
            cropWidth, cropHeight);
    }

    /// <summary>1:1 头肩小图。没检测到脸时取上半部正中，交给审核的人看。</summary>
    internal static Rectangle ThumbCrop(int width, int height, DetectedFace? face)
    {
        var side = Math.Min(Math.Min(width, height), face == null ? (int)(width * 0.7f) : (int)(face.Height / ThumbFaceShare));
        side = Math.Max(1, side);
        var centreX = face == null ? width / 2f : face.X + (face.Width / 2);
        // 检测框从额头到下巴，不含头发，所以正中稍微往上让一点。
        var centreY = face == null ? side / 2f : face.Y + (face.Height * 0.46f);
        return new Rectangle(
            Math.Clamp((int)(centreX - (side / 2f)), 0, width - side),
            Math.Clamp((int)(centreY - (side / 2f)), 0, height - side),
            side, side);
    }

    private static byte[] Encode(Image<Bgr24> source, Rectangle area, int width, int quality)
    {
        using var output = source.Clone(context =>
        {
            context.Crop(area);
            if (area.Width > width)
            {
                context.Resize(width, 0);
            }
        });
        // 重新编码并去掉拍摄地点、时间、机型等所有附带信息。
        output.Metadata.ExifProfile = null;
        output.Metadata.IptcProfile = null;
        output.Metadata.XmpProfile = null;
        output.Metadata.IccProfile = null;
        using var stream = new MemoryStream();
        output.SaveAsJpeg(stream, new JpegEncoder { Quality = quality });
        return stream.ToArray();
    }

    public void Dispose()
    {
        if (_detector.IsValueCreated)
        {
            _detector.Value.Dispose();
        }
    }
}
