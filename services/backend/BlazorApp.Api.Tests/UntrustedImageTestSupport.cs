using System.Buffers.Binary;
using System.Text;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats;
using SixLabors.ImageSharp.Formats.Bmp;
using SixLabors.ImageSharp.Formats.Gif;
using SixLabors.ImageSharp.Formats.Pbm;
using SixLabors.ImageSharp.Formats.Png;
using SixLabors.ImageSharp.Formats.Tga;
using SixLabors.ImageSharp.Formats.Tiff;
using SixLabors.ImageSharp.PixelFormats;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 外来图片回归测试共用的样本和计时工具。
/// 畸形样本的构造方法照抄 ImageSharp 各条公开的安全公告（几十到一百多字节），只用来确认主后台不再把它们交给有问题的解码器；
/// 不要把这些字节传到任何线上环境。
/// </summary>
internal static class UntrustedImageTestSupport
{
    /// <summary>正常情况几毫秒就返回；给足余量，CI 机器再忙也不会误报。超过这个时间就当成「卡住了」。</summary>
    public static readonly TimeSpan Budget = TimeSpan.FromSeconds(30);

    /// <summary>解码这些小图只会用到很少的托管内存；公告里的样本会一次申请 1.8GB 以上。</summary>
    public const long AllocationLimitBytes = 64L * 1024 * 1024;

    // ---------------- 计时与内存 ----------------

    /// <summary>
    /// 放到线程池线程上跑（和处理请求时一样），限时返回。
    /// 卡住时测试线程不会跟着卡死，而是报「没有按时返回」；原来的异常原样抛出。
    /// </summary>
    public static async Task<T> WithinBudgetAsync<T>(Func<T> work)
    {
        var task = Task.Run(work);
        await AssertFinishedAsync(task);
        return await task;
    }

    /// <inheritdoc cref="WithinBudgetAsync{T}(Func{T})"/>
    public static async Task<T> WithinBudgetAsync<T>(Func<Task<T>> work)
    {
        // 异步方法在第一个真正的等待之前是同步执行的，解码正好在那一段，所以同样要挪到线程池上。
        var task = Task.Run(work);
        await AssertFinishedAsync(task);
        return await task;
    }

    /// <summary>这段代码在执行它的线程上申请了多少托管内存（字节）。</summary>
    public static Task<long> AllocatedByAsync(Action work) => WithinBudgetAsync(() =>
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        work();
        return GC.GetAllocatedBytesForCurrentThread() - before;
    });

    private static async Task AssertFinishedAsync(Task task)
    {
        var finished = await Task.WhenAny(task, Task.Delay(Budget));
        Assert.True(
            ReferenceEquals(finished, task),
            $"读图没有在 {Budget.TotalSeconds:0} 秒内返回：畸形图片又能让线程空转了，检查是不是绕开了 UntrustedImage，或者它的配置被改了。");
    }

    // ---------------- 正常图片 ----------------

    /// <summary>一张有内容的正常 PNG（带透明度的渐变）。</summary>
    public static byte[] ValidPng(int width, int height) => Encode(width, height, new PngEncoder());

    /// <summary>用指定编码器存一张有内容的正常图片。</summary>
    public static byte[] Encode(int width, int height, IImageEncoder encoder)
    {
        using var image = new Image<Rgba32>(width, height);
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                image[x, y] = new Rgba32((byte)(x * 255 / Math.Max(1, width - 1)), (byte)(y * 255 / Math.Max(1, height - 1)), 90, 255);
            }
        }

        using var stream = new MemoryStream();
        image.Save(stream, encoder);
        return stream.ToArray();
    }

    /// <summary>
    /// 文件本身没问题、但不在允许范围内的格式（ImageSharp 默认都能读）。
    /// 用来确认各入口只认 JPEG / PNG / WebP：这些格式的解码器已停止维护，不再让外来文件碰到。
    /// </summary>
    public static IReadOnlyList<(string Name, byte[] Bytes)> OtherFormats(int width = 8, int height = 6) =>
    [
        ("GIF", Encode(width, height, new GifEncoder())),
        ("BMP", Encode(width, height, new BmpEncoder())),
        ("TIFF", Encode(width, height, new TiffEncoder())),
        ("TGA", Encode(width, height, new TgaEncoder())),
        ("PBM", Encode(width, height, new PbmEncoder())),
    ];

    // ---------------- 公告里的畸形样本 ----------------

    /// <summary>
    /// GHSA-wmxv-xphr-5c9g：24 字节的 BigTIFF，目录条目数写成 50 亿。
    /// 修复前：识别和解码都空转不返回，占满一个 CPU 核。
    /// </summary>
    public static byte[] BigTiffWithHugeEntryCount()
    {
        var bytes = new byte[24];
        bytes[0] = 0x49;
        bytes[1] = 0x49;
        bytes[2] = 0x2B;
        bytes[4] = 0x08;
        BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(8), 16);
        BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(16), 5_000_000_000UL);
        return bytes;
    }

    /// <summary>
    /// GHSA-hh64-22wf-5398：140 字节的 TIFF，JPEG 压缩的数据条带指回文件头，解码器会一直套娃。
    /// 修复前：栈溢出，整个进程崩溃退出，try/catch 接不住。
    /// <b>只能喂给已经确认「没登记 TIFF」的入口</b>（先断言格式清单），否则会把测试进程一起带崩。
    /// </summary>
    public static byte[] SelfReferencingTiff(ushort size = 8)
    {
        var bytes = new byte[140];
        bytes[0] = 0x49;
        bytes[1] = 0x49;
        bytes[2] = 0x2A;
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(4), 8);
        // (标签, 类型, 个数, 值)：类型 3 = 16 位整数，4 = 32 位整数
        (ushort Tag, ushort Type, uint Count, uint Value)[] entries =
        [
            (256, 3, 1, size),   // 宽
            (257, 3, 1, size),   // 高
            (258, 3, 3, 134),    // 每通道位数 -> 文件末尾的 8,8,8
            (259, 3, 1, 7),      // 压缩方式 = JPEG
            (262, 3, 1, 2),      // 颜色 = RGB
            (273, 4, 1, 0),      // 条带位置 = 0，指回文件头
            (277, 3, 1, 3),      // 每像素通道数
            (278, 3, 1, size),   // 每条带行数
            (279, 4, 1, 140),    // 条带长度 = 整个文件
            (284, 3, 1, 1),      // 存储方式
        ];
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(8), (ushort)entries.Length);
        var position = 10;
        foreach (var entry in entries)
        {
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(position), entry.Tag);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(position + 2), entry.Type);
            BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(position + 4), entry.Count);
            if (entry is { Type: 3, Count: 1 })
            {
                BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(position + 8), (ushort)entry.Value);
            }
            else
            {
                BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(position + 8), entry.Value);
            }

            position += 12;
        }

        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(position), 0);   // 没有下一个目录
        position += 4;                                                           // = 134
        for (var i = 0; i < 3; i++)
        {
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(position + (i * 2)), 8);
        }

        return bytes;
    }

    /// <summary>
    /// GHSA-728h-j83x-rx28：62 字节的 BMP，调色板颜色数写成 0x1C000000。
    /// 修复前：先申请约 1.8GB 内存，然后才报「不是有效图片」。
    /// </summary>
    public static byte[] BmpWithHugePalette() => Convert.FromHexString(
        "424D3E00000000000000F0FFFF7F28000000020000000200000001000100000000000000000000000000"
        + "000000000000001C000000000000000000000000");

    /// <summary>
    /// GHSA-44ch-5xxf-8g8f：PNG 文字块里的旧式 EXIF，声明长度 7、实际数据在头部之后就没了。
    /// 修复前：识别和解码都空转不返回。图片本身（宽高、像素）是正常的。
    /// </summary>
    public static byte[] PngWithStallingLegacyExif(byte[] validPng) =>
        InsertTextChunk(validPng, "Raw profile type exif", "\nexif\n       7\n457869660000");

    /// <summary>同一条公告的另一种写法：声明长度 20 亿。修复前：一次申请近 2GB 内存。</summary>
    public static byte[] PngWithHugeLegacyExif(byte[] validPng) =>
        InsertTextChunk(validPng, "Raw profile type exif", "\nexif\n2000000000\n457869660000\n00");

    /// <summary>在 PNG 的文件头（IHDR）后面插一个文字块，校验和照规范算好，其余内容原样。</summary>
    private static byte[] InsertTextChunk(byte[] png, string keyword, string text)
    {
        const int headerEnd = 8 + 4 + 4 + 13 + 4;   // PNG 签名 + 整个 IHDR 块
        byte[] type = [.. "tEXt"u8];
        byte[] data = [.. Encoding.Latin1.GetBytes(keyword), 0, .. Encoding.Latin1.GetBytes(text)];
        Span<byte> word = stackalloc byte[4];

        using var output = new MemoryStream();
        output.Write(png, 0, headerEnd);
        BinaryPrimitives.WriteUInt32BigEndian(word, (uint)data.Length);
        output.Write(word);
        output.Write(type);
        output.Write(data);
        BinaryPrimitives.WriteUInt32BigEndian(word, Crc32([.. type, .. data]));
        output.Write(word);
        output.Write(png, headerEnd, png.Length - headerEnd);
        return output.ToArray();
    }

    private static uint Crc32(byte[] data)
    {
        var crc = 0xFFFFFFFFu;
        foreach (var value in data)
        {
            crc ^= value;
            for (var bit = 0; bit < 8; bit++)
            {
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
            }
        }

        return ~crc;
    }
}
