using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>影子模式下一条抓拍的判定记录（一行 JSON）。只有标识、计数、判定与分数，不含图片、特征与人员编号。</summary>
internal sealed record ShadowResult(
    DateTimeOffset ReceivedAtUtc,
    string CameraId,
    string StoreCode,
    string BodySha256,
    bool Duplicate,
    int Faces,
    string? Decision,
    decimal? StaffScore,
    decimal? VisitScore,
    int StaffMatch,
    int UniqueVisitor,
    int Repeat,
    int LowQuality,
    int Failure,
    int UnwelcomeHits,
    double DurationMs);

/// <summary>
/// 影子模式的结果记录（docs/plans/2026-12-03-face-match-aws-self-hosted.md 阶段 2）。
/// 影子模式下本服务照常收抓拍、照常用本地引擎判定，但<b>不写生产库、不存图</b>，只把每条抓拍的判定追加到本机的文件里，
/// 事后与线上（腾讯云）的判定逐条对比。对比的键是「摄像机编号 + 报文哈希」：同一条抓拍在生产库的事件行里有相同的哈希。
/// - 每天（UTC）一个文件 <c>shadow-yyyyMMdd.jsonl</c>，一行一条；
/// - 超过保留天数的文件在换天时删掉；
/// - 写失败只记节流日志、不抛出：记录丢一条不该让抓拍处理失败重试。
/// </summary>
internal sealed class ShadowResultLog
{
    internal const string FilePrefix = "shadow-";

    internal const string FileExtension = ".jsonl";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    private readonly string _directory;
    private readonly int _retentionDays;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<ShadowResultLog> _logger;
    private readonly ThrottledLogGate _failureGate;
    private readonly object _gate = new();
    private string? _currentDate;

    public ShadowResultLog(FaceMatchSettings settings, TimeProvider timeProvider, ILogger<ShadowResultLog> logger)
    {
        _directory = settings.ShadowResultDirectory;
        _retentionDays = settings.ShadowRetentionDays;
        _timeProvider = timeProvider;
        _logger = logger;
        _failureGate = new ThrottledLogGate(timeProvider, TimeSpan.FromMinutes(5));
    }

    public void Append(ShadowResult result)
    {
        if (_directory.Length == 0)
        {
            return;
        }

        try
        {
            var date = _timeProvider.GetUtcNow().UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
            var line = JsonSerializer.Serialize(result, JsonOptions) + "\n";
            lock (_gate)
            {
                if (_currentDate != date)
                {
                    Directory.CreateDirectory(_directory);
                    DeleteExpiredFiles(date);
                    _currentDate = date;
                }

                File.AppendAllText(Path.Combine(_directory, FilePrefix + date + FileExtension), line);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (_failureGate.TryAcquire("append", out var suppressed))
            {
                _logger.LogError(
                    "Shadow result could not be written ({ExceptionType}) suppressedSinceLastLog={SuppressedCount}",
                    ex.GetType().Name,
                    suppressed);
            }
        }
    }

    /// <summary>删掉超过保留天数的结果文件。只认本类自己写的文件名，目录里别的文件不动。</summary>
    private void DeleteExpiredFiles(string today)
    {
        var cutoff = DateTime.ParseExact(today, "yyyyMMdd", CultureInfo.InvariantCulture).AddDays(-_retentionDays);
        foreach (var path in Directory.GetFiles(_directory, FilePrefix + "*" + FileExtension))
        {
            var name = Path.GetFileNameWithoutExtension(path);
            if (name.Length == FilePrefix.Length + 8
                && DateTime.TryParseExact(name[FilePrefix.Length..], "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var fileDate)
                && fileDate < cutoff)
            {
                File.Delete(path);
            }
        }
    }
}
