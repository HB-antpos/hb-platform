using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Hbpos.Api.Data;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.ScreenMessages;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>
/// 一条消息相对「某台设备」的状态：消息本身的字段，加上这台设备是否在指定目标里、这台设备的回执、
/// 以及这条消息是否已被任意一台设备确认。时间都是 UTC（数据库 datetime2，读出来 Kind 为 Unspecified）。
/// </summary>
public sealed record ScreenMessageCandidate(
    string Id,
    string StoreCode,
    bool TargetAllDevices,
    string Body,
    bool IsUrgent,
    string AckMode,
    DateTime ExpiresAtUtc,
    string SenderName,
    DateTime CreatedAtUtc,
    DateTime? RevokedAtUtc,
    // TargetAllDevices = 0 时，本机是否在 PosScreenMessageDevice 里。
    bool IsTargetDevice,
    // 本机回执：没有回执行时两项都为空。
    DateTime? DeviceDeliveredAtUtc,
    DateTime? DeviceAckedAtUtc,
    // 这条消息是否已有任意一台设备确认（「一台确认即可」模式下全店收起的依据）。
    bool AnyDeviceAcked);

public sealed record ScreenMessageImageRow(
    string Id,
    string MessageId,
    string? DownloadUrl,
    int? Width,
    int? Height,
    int SortOrder);

/// <summary>哪条消息是名单比对提醒（由主后台生成），以及相似度和抓拍时间。</summary>
public sealed record ScreenMessageFaceHitRow(string MessageId, int ScorePercent, DateTime CapturedAtUtc);

/// <summary>第一次把消息下发给某台设备时写的回执。</summary>
public sealed record ScreenMessageDeliveryWrite(
    string MessageId,
    string DeviceCode,
    string StoreCode,
    string? DeviceSystem,
    DateTime NowUtc);

public sealed record ScreenMessageAckWrite(
    string MessageId,
    string DeviceCode,
    string StoreCode,
    string? DeviceSystem,
    string? CashierId,
    string? CashierName,
    int MinimizeCount,
    string? AppVersion,
    DateTime NowUtc);

public sealed record ScreenMessageClientWrite(
    string DeviceCode,
    string StoreCode,
    string? DeviceSystem,
    DateTime NowUtc,
    // 库里的 LastSeenAtUtc 不晚于这个时间才更新（多实例 / 进程刚重启时也不会每次都写）。
    DateTime StaleBeforeUtc);

/// <summary>
/// 收银屏消息的数据读写。五张表由 HBweb 迁移 20261209.001-pos-screen-message 创建，Hbpos.Api 不建表；
/// 表尚不存在（部署先后顺序出错）时按「没有消息」处理，不能让每 15–30 秒一次的轮询报 500。
/// </summary>
public interface IScreenMessageRepository
{
    /// <summary>
    /// 本店还没过期、没撤回的消息（粗筛，只为缩小范围），每行带上本机的目标 / 回执状态。
    /// 「本机该不该显示」由 <see cref="ScreenMessageService"/> 判定，这里不做。
    /// </summary>
    Task<IReadOnlyList<ScreenMessageCandidate>> GetStoreCandidatesAsync(
        string storeCode,
        string deviceCode,
        DateTime nowUtc,
        CancellationToken cancellationToken);

    /// <summary>按消息编号取本店的一条消息（不筛撤回 / 过期，由服务判定）；没有返回 null。</summary>
    Task<ScreenMessageCandidate?> FindAsync(
        string messageId,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken);

    /// <summary>这些消息的图片，最多传 <see cref="ScreenMessageService.MaximumMessages"/> 个消息编号。</summary>
    Task<IReadOnlyList<ScreenMessageImageRow>> GetImagesAsync(
        IReadOnlyList<string> messageIds,
        CancellationToken cancellationToken);

    /// <summary>
    /// 本店近期消息里哪些是名单比对提醒。标记表由 HBweb 迁移 20261224.001-face-hit-photo-alert 创建，还没有时返回空。
    /// 必须在取完候选消息之后再查，且不筛撤回状态：否则两次查询之间刚撤回的提醒会被当成普通消息下发。
    /// </summary>
    Task<IReadOnlyList<ScreenMessageFaceHitRow>> GetFaceHitsAsync(
        string storeCode,
        DateTime nowUtc,
        CancellationToken cancellationToken);

    /// <summary>写「已下发」回执；这台设备对这条消息已有回执行时什么都不改。</summary>
    Task MarkDeliveredAsync(ScreenMessageDeliveryWrite write, CancellationToken cancellationToken);

    /// <summary>
    /// 写确认。已确认过的不覆盖；没有回执行时补一行。返回库里最终的确认时间（表不存在返回 null）。
    /// </summary>
    Task<DateTime?> AckAsync(ScreenMessageAckWrite write, CancellationToken cancellationToken);

    /// <summary>登记「这台设备的收银程序支持本功能」：没有行就插入，有行且够旧才刷新最近出现时间。</summary>
    Task TouchClientAsync(ScreenMessageClientWrite write, CancellationToken cancellationToken);
}

public sealed record PosScreenMessageAckLookupResult(
    PosScreenMessageAckResultDto? Result,
    string? ErrorCode = null,
    string? Message = null);

public interface IScreenMessageService
{
    Task<PosScreenMessageSyncDto> GetPendingAsync(
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        string? knownHash,
        CancellationToken cancellationToken,
        bool supportsFaceHit = false,
        bool supportsBalloonBooking = false);

    Task<PosScreenMessageAckLookupResult> AckAsync(
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        string? messageId,
        PosScreenMessageAckRequest request,
        CancellationToken cancellationToken);
}

/// <summary>
/// 每台设备上次写 PosScreenMessageClient 的时间（单例，进程内）。
/// 轮询每 15–30 秒一次，不能每次都写库：写过之后 10 分钟内不再写；写失败 5 分钟内不重试。
/// </summary>
public sealed class ScreenMessageClientThrottle
{
    internal static readonly TimeSpan RefreshInterval = TimeSpan.FromMinutes(10);
    internal static readonly TimeSpan FailureBackoff = TimeSpan.FromMinutes(5);

    // 设备数有限；这里只防御异常数据撑大字典。
    private const int MaxEntries = 20000;

    private readonly ConcurrentDictionary<string, DateTimeOffset> nextWriteAt = new(StringComparer.Ordinal);

    // 门店也进键：设备改挂到别的门店后第一次轮询就要立即写一次。
    public static string KeyOf(string storeCode, string deviceCode) => storeCode + "\u001f" + deviceCode;

    /// <summary>
    /// 到点了就占下这一轮并返回 true（先占再写：同一台设备并发的两次轮询只有一次去写库）。
    /// </summary>
    public bool TryBegin(string key, DateTimeOffset now)
    {
        if (nextWriteAt.TryGetValue(key, out var next) && now < next)
        {
            return false;
        }

        Set(key, now + RefreshInterval);
        return true;
    }

    public void MarkFailed(string key, DateTimeOffset now) => Set(key, now + FailureBackoff);

    private void Set(string key, DateTimeOffset next)
    {
        if (nextWriteAt.Count >= MaxEntries)
        {
            nextWriteAt.Clear();
        }

        nextWriteAt[key] = next;
    }
}

/// <summary>
/// 收银屏消息（设备侧）：算出本机当前应显示的消息、第一次下发时写回执、收银员按住确认后写确认。
/// 「该不该显示」的规则只在这里（<see cref="ShouldDisplay"/>），仓储的 SQL 只做缩小范围的粗筛。
/// 门店、设备编号、设备系统都只取认证声明，不接受客户端指定。
/// </summary>
public sealed class ScreenMessageService(
    IScreenMessageRepository repository,
    ScreenMessageClientThrottle clientThrottle,
    TimeProvider? timeProvider = null,
    ILogger<ScreenMessageService>? logger = null,
    IBalloonBookingService? balloonBookings = null) : IScreenMessageService
{
    public const string NotFoundCode = "SCREEN_MESSAGE_NOT_FOUND";

    /// <summary>一次最多下发的条数（最早的在前）。</summary>
    public const int MaximumMessages = 10;

    private const string AckModeEach = "each";
    private const int MessageIdMaxLength = 36;
    private const int DeviceSystemMaxLength = 32;
    private const int CashierIdMaxLength = 64;
    private const int CashierNameMaxLength = 100;
    private const int AppVersionMaxLength = 64;
    private const int MaximumMinimizeCount = 10_000;

    private readonly TimeProvider clock = timeProvider ?? TimeProvider.System;

    public async Task<PosScreenMessageSyncDto> GetPendingAsync(
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        string? knownHash,
        CancellationToken cancellationToken,
        bool supportsFaceHit = false,
        bool supportsBalloonBooking = false)
    {
        var now = clock.GetUtcNow();
        var store = storeCode?.Trim() ?? string.Empty;
        var device = deviceCode?.Trim() ?? string.Empty;

        // 手持机不在本功能范围内：永远是空列表，不读也不写任何表。
        if (store.Length == 0 || device.Length == 0 || IsHandheld(deviceSystem))
        {
            return BuildSync([], BookingSlice.NotRequested, knownHash, now);
        }

        var nowUtc = now.UtcDateTime;
        var system = Clip(deviceSystem, DeviceSystemMaxLength);
        var candidates = await repository.GetStoreCandidatesAsync(store, device, nowUtc, cancellationToken);
        var visible = candidates
            .Where(candidate => ShouldDisplay(candidate, store, nowUtc))
            .OrderBy(candidate => candidate.CreatedAtUtc)
            .ThenBy(candidate => candidate.Id, StringComparer.Ordinal)
            .ToList();

        // 名单比对提醒带人脸照片，只给声明支持的收银端；旧版会用普通消息的样式显示照片，所以干脆不下发。
        // 没有消息时不查（绝大多数轮询）。查询失败会让这次轮询失败：宁可晚一轮，也不能把照片当普通消息发出去。
        var faceHits = visible.Count == 0
            ? []
            : (await repository.GetFaceHitsAsync(store, nowUtc, cancellationToken))
                .ToDictionary(row => row.MessageId, StringComparer.OrdinalIgnoreCase);
        visible = visible
            .Where(candidate => supportsFaceHit || !faceHits.ContainsKey(candidate.Id))
            .Take(MaximumMessages)
            .ToList();

        await TouchClientAsync(store, device, system, now, cancellationToken);

        // 预定搭同一趟轮询：收银机不增加请求次数，这里也只多一条查询。
        var bookings = supportsBalloonBooking
            ? await GetBookingSliceAsync(store, cancellationToken)
            : BookingSlice.NotRequested;

        // 没有消息是绝大多数轮询的结果：到这里消息只跑了一条查询。
        if (visible.Count == 0)
        {
            return BuildSync([], bookings, knownHash, now);
        }

        var images = await repository.GetImagesAsync(
            visible.Select(candidate => candidate.Id).ToList(),
            cancellationToken);
        var messages = visible
            .Select(candidate =>
            {
                var faceHit = faceHits.GetValueOrDefault(candidate.Id);
                return new PosScreenMessageDto(
                    candidate.Id,
                    candidate.Body,
                    candidate.IsUrgent,
                    candidate.SenderName,
                    candidate.TargetAllDevices,
                    AsUtc(candidate.CreatedAtUtc),
                    AsUtc(candidate.ExpiresAtUtc),
                    images
                        .Where(image => string.Equals(image.MessageId, candidate.Id, StringComparison.OrdinalIgnoreCase)
                                        && !string.IsNullOrWhiteSpace(image.DownloadUrl))
                        .OrderBy(image => image.SortOrder)
                        .ThenBy(image => image.Id, StringComparer.Ordinal)
                        .Select(image => new PosScreenMessageImageDto(
                            image.Id, image.DownloadUrl!, image.Width, image.Height, faceHit is null ? null : RoleOf(image)))
                        .ToList(),
                    faceHit is null ? null : PosScreenMessageKinds.FaceHit,
                    faceHit?.ScorePercent,
                    faceHit is null ? null : AsUtc(faceHit.CapturedAtUtc));
            })
            .ToList();

        // 第一次下发给本机才写回执（没有回执行的那几条）；之后的轮询不再写库。
        // 即使这次指纹没变也补写：上一次写回执失败时，靠下一次轮询补上。
        foreach (var candidate in visible.Where(candidate => candidate.DeviceDeliveredAtUtc is null))
        {
            await MarkDeliveredAsync(
                new ScreenMessageDeliveryWrite(candidate.Id, device, store, system, nowUtc),
                cancellationToken);
        }

        return BuildSync(messages, bookings, knownHash, now);
    }

    public async Task<PosScreenMessageAckLookupResult> AckAsync(
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        string? messageId,
        PosScreenMessageAckRequest request,
        CancellationToken cancellationToken)
    {
        var store = storeCode?.Trim() ?? string.Empty;
        var device = deviceCode?.Trim() ?? string.Empty;
        var id = messageId?.Trim() ?? string.Empty;
        if (store.Length == 0
            || device.Length == 0
            || id.Length == 0
            || id.Length > MessageIdMaxLength
            || IsHandheld(deviceSystem))
        {
            return NotFound();
        }

        var now = clock.GetUtcNow();
        var nowUtc = now.UtcDateTime;
        var message = await repository.FindAsync(id, store, device, cancellationToken);

        // 只能确认发给本机的消息：门店、目标设备都要对得上。
        if (message is null || !IsAddressedTo(message, store))
        {
            return NotFound();
        }

        // 幂等：本机确认过就原样返回当时的确认时间，不覆盖确认人（重试的请求可能换了收银员）。
        // 放在撤回 / 过期判断之前：一次已经成功的确认，之后重试也仍然是成功。
        if (message.DeviceAckedAtUtc is { } alreadyAckedAt)
        {
            return Acked(message.Id, alreadyAckedAt);
        }

        // 已撤回 / 已过期：返回找不到，收银端收到后直接把卡片撤掉。
        if (message.RevokedAtUtc is not null || message.ExpiresAtUtc <= nowUtc)
        {
            return NotFound();
        }

        // 「一台确认即可」的消息被同店别的设备先确认了、本机卡片还没来得及收起时，这里照常记下本机的确认。
        var ackedAt = await repository.AckAsync(
            new ScreenMessageAckWrite(
                message.Id,
                device,
                store,
                Clip(deviceSystem, DeviceSystemMaxLength),
                Clip(request.CashierId, CashierIdMaxLength),
                Clip(request.CashierName, CashierNameMaxLength),
                Math.Clamp(request.MinimizeCount, 0, MaximumMinimizeCount),
                Clip(request.AppVersion, AppVersionMaxLength),
                nowUtc),
            cancellationToken);

        // 回执表不存在（部署顺序出错）时没有可返回的确认时间，按找不到处理。
        return ackedAt is { } storedAckedAt ? Acked(message.Id, storedAckedAt) : NotFound();
    }

    /// <summary>
    /// 本机当前该不该显示这条消息：本店、没撤回、没过期、发给本机（全店或点名本机）、本机没确认过，
    /// 且（每台都要确认，或者还没有任何一台确认过）。
    /// </summary>
    internal static bool ShouldDisplay(ScreenMessageCandidate candidate, string storeCode, DateTime nowUtc) =>
        IsAddressedTo(candidate, storeCode)
        && candidate.RevokedAtUtc is null
        && candidate.ExpiresAtUtc > nowUtc
        && candidate.DeviceAckedAtUtc is null
        && (string.Equals(candidate.AckMode?.Trim(), AckModeEach, StringComparison.OrdinalIgnoreCase)
            || !candidate.AnyDeviceAcked);

    /// <summary>
    /// 指纹：按下发顺序，每条消息一行 <c>m:{消息编号}</c>，后面跟它的每张图片一行 <c>i:{图片编号}</c>，
    /// 行尾都是 \n，整段按 UTF-8 算 SHA-256，输出小写十六进制。空列表是空串的 SHA-256。
    /// </summary>
    internal static string ComputeHash(IReadOnlyList<PosScreenMessageDto> messages) =>
        ComputeHash(messages, BookingSlice.NotRequested);

    /// <summary>
    /// 收银端声明支持预定时，在消息后面接一段：<c>bookings:{条数}</c>，再每个预定一行 <c>b:{编号}:{Revision}</c>。
    /// - 必须带 Revision：延后、改时间不换编号，只看编号的话别的收银机永远收不到变化；
    /// - 「没有预定」和「这次没查到」写法不同：否则没查到的那一轮之后，即使预定已经处理完，指纹也对得上，
    ///   收银端会一直留着旧的。
    /// 没声明支持的旧版收银端不接这一段，指纹与以前逐字节相同。
    /// </summary>
    private static string ComputeHash(IReadOnlyList<PosScreenMessageDto> messages, BookingSlice bookings)
    {
        var builder = new StringBuilder();
        foreach (var message in messages)
        {
            builder.Append("m:").Append(message.Id).Append('\n');
            foreach (var image in message.Images)
            {
                builder.Append("i:").Append(image.Id).Append('\n');
            }
        }

        if (bookings.Requested)
        {
            builder.Append("bookings:")
                .Append(bookings.Items?.Count.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "unavailable")
                .Append('\n');
            foreach (var booking in bookings.Items ?? [])
            {
                builder.Append("b:").Append(booking.BookingGuid.ToString("N"))
                    .Append(':').Append(booking.Revision).Append('\n');
            }
        }

        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(builder.ToString()))).ToLowerInvariant();
    }

    // 与主后台生成时的约定一致：第 0 张是名单原始照片，第 1 张是当前抓拍照片。
    private static string RoleOf(ScreenMessageImageRow image) =>
        image.SortOrder == 0 ? PosScreenMessageImageRoles.Reference : PosScreenMessageImageRoles.Capture;

    // 手持机按设备系统精确识别；安卓平板是 AndroidTablet，不会被这里误伤。
    private static bool IsHandheld(string? deviceSystem)
    {
        var system = deviceSystem?.Trim();
        return string.Equals(system, DeviceSystems.Android, StringComparison.OrdinalIgnoreCase)
               || string.Equals(system, DeviceSystems.Ios, StringComparison.OrdinalIgnoreCase);
    }

    // 门店比较不分大小写、忽略首尾空格，与 SQL Server 默认排序规则下 SQL 里的等值比较保持一致。
    private static bool IsAddressedTo(ScreenMessageCandidate candidate, string storeCode) =>
        string.Equals(candidate.StoreCode?.Trim(), storeCode, StringComparison.OrdinalIgnoreCase)
        && (candidate.TargetAllDevices || candidate.IsTargetDevice);

    private static PosScreenMessageSyncDto BuildSync(
        IReadOnlyList<PosScreenMessageDto> messages,
        BookingSlice bookings,
        string? knownHash,
        DateTimeOffset now)
    {
        var hash = ComputeHash(messages, bookings);

        // 指纹相同就不回内容。客户端启动后第一次拉取用空指纹，一定不相等，会拿到完整列表（可能是空列表）。
        return string.Equals(knownHash?.Trim(), hash, StringComparison.Ordinal)
            ? new PosScreenMessageSyncDto(false, hash, null, now)
            : new PosScreenMessageSyncDto(true, hash, messages, now, bookings.Items);
    }

    /// <summary>这次轮询的预定部分。Requested 为 false = 收银端没声明支持；Items 为 null = 声明了但没查到。</summary>
    private readonly record struct BookingSlice(bool Requested, IReadOnlyList<BalloonBookingDto>? Items)
    {
        public static BookingSlice NotRequested => default;
    }

    private async Task<BookingSlice> GetBookingSliceAsync(string storeCode, CancellationToken cancellationToken)
    {
        try
        {
            return new BookingSlice(
                true,
                balloonBookings is null ? null : await balloonBookings.GetPendingAsync(storeCode, cancellationToken));
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // 预定在另一个库：它查不到不能连累总部消息上屏。
            logger?.LogWarning(exception, "收银屏消息：查询气球预定失败，门店 {StoreCode}", storeCode);
            return new BookingSlice(true, null);
        }
    }

    private async Task TouchClientAsync(
        string storeCode,
        string deviceCode,
        string? deviceSystem,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var key = ScreenMessageClientThrottle.KeyOf(storeCode, deviceCode);
        if (!clientThrottle.TryBegin(key, now))
        {
            return;
        }

        try
        {
            await repository.TouchClientAsync(
                new ScreenMessageClientWrite(
                    deviceCode,
                    storeCode,
                    deviceSystem,
                    now.UtcDateTime,
                    (now - ScreenMessageClientThrottle.RefreshInterval).UtcDateTime),
                cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // 登记失败不影响消息下发；过几分钟再试，避免每次轮询都打一次失败的写入。
            clientThrottle.MarkFailed(key, now);
            logger?.LogWarning(exception, "收银屏消息：登记设备 {DeviceCode} 支持本功能失败", deviceCode);
        }
    }

    private async Task MarkDeliveredAsync(ScreenMessageDeliveryWrite write, CancellationToken cancellationToken)
    {
        try
        {
            await repository.MarkDeliveredAsync(write, cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // 回执写失败不能挡住消息上屏；这条仍然没有回执行，下一次轮询会再补写。
            logger?.LogWarning(
                exception,
                "收银屏消息：写下发回执失败，消息 {MessageId} 设备 {DeviceCode}",
                write.MessageId,
                write.DeviceCode);
        }
    }

    private static PosScreenMessageAckLookupResult NotFound() =>
        new(null, NotFoundCode, "消息不存在、已撤回或已过期");

    private static PosScreenMessageAckLookupResult Acked(string messageId, DateTime ackedAtUtc) =>
        new(new PosScreenMessageAckResultDto(messageId, AsUtc(ackedAtUtc)));

    private static DateTimeOffset AsUtc(DateTime value) =>
        new(DateTime.SpecifyKind(value, DateTimeKind.Utc));

    // 去首尾空格；空串当作没有；超过列宽就截断。
    private static string? Clip(string? value, int maximumLength)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrEmpty(trimmed))
        {
            return null;
        }

        return trimmed.Length > maximumLength ? trimmed[..maximumLength] : trimmed;
    }
}

/// <summary>SQL Server 实现：原生 SQL，每条语句先判断表是否存在。消息表在主库 HBweb。</summary>
public sealed class SqlSugarScreenMessageRepository(HbposSqlSugarContext dbContext) : IScreenMessageRepository
{
    // 三张表任一不存在就走 ELSE 分支返回空结果集（而不是抛「对象名无效」）。
    private const string MessageTablesExist = """
        OBJECT_ID(N'[dbo].[PosScreenMessage]', N'U') IS NOT NULL
           AND OBJECT_ID(N'[dbo].[PosScreenMessageDevice]', N'U') IS NOT NULL
           AND OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NOT NULL
        """;

    // 每行带上本机的状态：是否在指定目标里、本机回执（主键查找）、是否已有任意设备确认（主键前缀查找）。
    private const string CandidateSelect = """
        SELECT m.[Id], m.[StoreCode], m.[TargetAllDevices], m.[Body], m.[IsUrgent], m.[AckMode],
                   m.[ExpiresAtUtc], m.[SenderName], m.[CreatedAtUtc], m.[RevokedAtUtc],
                   CAST(CASE WHEN EXISTS (
                       SELECT 1 FROM [dbo].[PosScreenMessageDevice] AS d
                       WHERE d.[MessageId] = m.[Id] AND d.[DeviceCode] = @DeviceCode) THEN 1 ELSE 0 END AS bit) AS [IsTargetDevice],
                   r.[DeliveredAtUtc] AS [DeviceDeliveredAtUtc],
                   r.[AckedAtUtc] AS [DeviceAckedAtUtc],
                   CAST(CASE WHEN EXISTS (
                       SELECT 1 FROM [dbo].[PosScreenMessageReceipt] AS a
                       WHERE a.[MessageId] = m.[Id] AND a.[AckedAtUtc] IS NOT NULL) THEN 1 ELSE 0 END AS bit) AS [AnyDeviceAcked]
            FROM [dbo].[PosScreenMessage] AS m
            LEFT JOIN [dbo].[PosScreenMessageReceipt] AS r
                ON r.[MessageId] = m.[Id] AND r.[DeviceCode] = @DeviceCode
        """;

    private const string EmptyCandidateSelect = """
        SELECT CAST(N'' AS nvarchar(36)) AS [Id], CAST(N'' AS nvarchar(50)) AS [StoreCode],
                   CAST(0 AS bit) AS [TargetAllDevices], CAST(N'' AS nvarchar(1000)) AS [Body],
                   CAST(0 AS bit) AS [IsUrgent], CAST(N'' AS nvarchar(16)) AS [AckMode],
                   CAST(NULL AS datetime2) AS [ExpiresAtUtc], CAST(N'' AS nvarchar(100)) AS [SenderName],
                   CAST(NULL AS datetime2) AS [CreatedAtUtc], CAST(NULL AS datetime2) AS [RevokedAtUtc],
                   CAST(0 AS bit) AS [IsTargetDevice], CAST(NULL AS datetime2) AS [DeviceDeliveredAtUtc],
                   CAST(NULL AS datetime2) AS [DeviceAckedAtUtc], CAST(0 AS bit) AS [AnyDeviceAcked]
            WHERE 1 = 0
        """;

    // 轮询主查询。WHERE 走索引 IX_PosScreenMessage_Store (StoreCode, ExpiresAtUtc DESC)：门店等值 + 截止时间范围；
    // 没有消息时零行返回，后面的 EXISTS / LEFT JOIN 都不会执行。这里只粗筛（本店、没过期、没撤回），
    // 「发给谁、谁确认过」由服务按行上的状态判定。
    internal const string PendingSql = $"""
        IF {MessageTablesExist}
            {CandidateSelect}
            WHERE m.[StoreCode] = @StoreCode
              AND m.[ExpiresAtUtc] > @NowUtc
              AND m.[RevokedAtUtc] IS NULL
        ELSE
            {EmptyCandidateSelect}
        """;

    // 确认前按编号取一条：只限定本店，不筛撤回 / 过期（已确认过的要能原样返回确认时间）。
    internal const string FindSql = $"""
        IF {MessageTablesExist}
            {CandidateSelect}
            WHERE m.[Id] = @MessageId
              AND m.[StoreCode] = @StoreCode
        ELSE
            {EmptyCandidateSelect}
        """;

    // 固定 10 个参数（不足的传 NULL，IN 里的 NULL 不匹配任何行）：语句文本不变，走索引 IX_PosScreenMessageImage_Message。
    internal const string ImagesSql = """
        IF OBJECT_ID(N'[dbo].[PosScreenMessageImage]', N'U') IS NOT NULL
            SELECT [Id], [MessageId], [DownloadUrl], [Width], [Height], [SortOrder]
            FROM [dbo].[PosScreenMessageImage]
            WHERE [MessageId] IN (@Id0, @Id1, @Id2, @Id3, @Id4, @Id5, @Id6, @Id7, @Id8, @Id9)
            ORDER BY [MessageId], [SortOrder], [Id]
        ELSE
            SELECT CAST(N'' AS nvarchar(36)) AS [Id], CAST(N'' AS nvarchar(36)) AS [MessageId],
                   CAST(NULL AS nvarchar(2000)) AS [DownloadUrl], CAST(NULL AS int) AS [Width],
                   CAST(NULL AS int) AS [Height], CAST(0 AS int) AS [SortOrder]
            WHERE 1 = 0
        """;

    // 多留一小时、不筛撤回：候选消息先查，这里要覆盖到「两次查询之间刚撤回 / 刚过期」的那些。
    internal const string FaceHitsSql = """
        IF OBJECT_ID(N'[dbo].[PosScreenMessageFaceHit]', N'U') IS NOT NULL
           AND OBJECT_ID(N'[dbo].[PosScreenMessage]', N'U') IS NOT NULL
            SELECT f.[MessageId], f.[ScorePercent], f.[CapturedAtUtc]
            FROM [dbo].[PosScreenMessage] AS m
            INNER JOIN [dbo].[PosScreenMessageFaceHit] AS f ON f.[MessageId] = m.[Id]
            WHERE m.[StoreCode] = @StoreCode
              AND m.[ExpiresAtUtc] > DATEADD(hour, -1, @NowUtc)
        ELSE
            SELECT CAST(N'' AS nvarchar(36)) AS [MessageId], CAST(0 AS int) AS [ScorePercent],
                   CAST(NULL AS datetime2) AS [CapturedAtUtc]
            WHERE 1 = 0
        """;

    // MERGE + HOLDLOCK：同一台设备并发的两次轮询只会插入一行；已有回执行时什么都不改（不覆盖第一次下发时间）。
    internal const string MarkDeliveredSql = """
        SET NOCOUNT ON;
        IF OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NULL
            RETURN;
        MERGE [dbo].[PosScreenMessageReceipt] WITH (HOLDLOCK) AS target
        USING (SELECT @MessageId AS MessageId, @DeviceCode AS DeviceCode) AS source
            ON target.[MessageId] = source.[MessageId] AND target.[DeviceCode] = source.[DeviceCode]
        WHEN NOT MATCHED THEN INSERT
            ([MessageId], [DeviceCode], [StoreCode], [DeviceSystem], [DeliveredAtUtc], [MinimizeCount])
            VALUES (@MessageId, @DeviceCode, @StoreCode, @DeviceSystem, @NowUtc, 0);
        """;

    // MERGE + HOLDLOCK：并发确认只有一次生效。已确认过的行不匹配任何分支，保持原样（幂等，不覆盖确认人）；
    // 没有回执行时补一行，下发时间 = 确认时间。最后读回库里的确认时间作为返回值。
    internal const string AckSql = """
        SET NOCOUNT ON;
        IF OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NULL
        BEGIN
            SELECT CAST(NULL AS datetime2) AS [AckedAtUtc] WHERE 1 = 0;
            RETURN;
        END;
        MERGE [dbo].[PosScreenMessageReceipt] WITH (HOLDLOCK) AS target
        USING (SELECT @MessageId AS MessageId, @DeviceCode AS DeviceCode) AS source
            ON target.[MessageId] = source.[MessageId] AND target.[DeviceCode] = source.[DeviceCode]
        WHEN MATCHED AND target.[AckedAtUtc] IS NULL THEN UPDATE SET
            [AckedAtUtc] = @NowUtc,
            [AckedByCashierId] = @CashierId,
            [AckedByCashierName] = @CashierName,
            [MinimizeCount] = @MinimizeCount,
            [AppVersion] = @AppVersion,
            [DeviceSystem] = COALESCE(@DeviceSystem, target.[DeviceSystem])
        WHEN NOT MATCHED THEN INSERT
            ([MessageId], [DeviceCode], [StoreCode], [DeviceSystem], [DeliveredAtUtc], [AckedAtUtc],
             [AckedByCashierId], [AckedByCashierName], [MinimizeCount], [AppVersion])
            VALUES (@MessageId, @DeviceCode, @StoreCode, @DeviceSystem, @NowUtc, @NowUtc,
                    @CashierId, @CashierName, @MinimizeCount, @AppVersion);
        SELECT [AckedAtUtc]
        FROM [dbo].[PosScreenMessageReceipt]
        WHERE [MessageId] = @MessageId AND [DeviceCode] = @DeviceCode;
        """;

    // 没有行就插入；有行时只有「最近出现时间够旧」或「设备换了门店」才更新，其余情况不产生写入。
    // 版本号这里不知道（轮询请求不带），插入时留空，由别处写入的值不会被这里清掉。
    internal const string TouchClientSql = """
        SET NOCOUNT ON;
        IF OBJECT_ID(N'[dbo].[PosScreenMessageClient]', N'U') IS NULL
            RETURN;
        MERGE [dbo].[PosScreenMessageClient] WITH (HOLDLOCK) AS target
        USING (SELECT @DeviceCode AS DeviceCode) AS source
            ON target.[DeviceCode] = source.[DeviceCode]
        WHEN MATCHED AND (target.[LastSeenAtUtc] <= @StaleBeforeUtc OR target.[StoreCode] <> @StoreCode) THEN UPDATE SET
            [StoreCode] = @StoreCode,
            [DeviceSystem] = @DeviceSystem,
            [LastSeenAtUtc] = @NowUtc
        WHEN NOT MATCHED THEN INSERT
            ([DeviceCode], [StoreCode], [DeviceSystem], [AppVersion], [FirstSeenAtUtc], [LastSeenAtUtc])
            VALUES (@DeviceCode, @StoreCode, @DeviceSystem, NULL, @NowUtc, @NowUtc);
        """;

    private const int ImageIdParameterCount = 10;

    public async Task<IReadOnlyList<ScreenMessageCandidate>> GetStoreCandidatesAsync(
        string storeCode,
        string deviceCode,
        DateTime nowUtc,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var rows = await dbContext.MainDb.Ado.SqlQueryAsync<CandidateRow>(
            PendingSql,
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@DeviceCode", deviceCode),
            new SugarParameter("@NowUtc", nowUtc) { DbType = System.Data.DbType.DateTime2 });
        return rows.Select(ToCandidate).ToList();
    }

    public async Task<ScreenMessageCandidate?> FindAsync(
        string messageId,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var rows = await dbContext.MainDb.Ado.SqlQueryAsync<CandidateRow>(
            FindSql,
            new SugarParameter("@MessageId", messageId),
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@DeviceCode", deviceCode));
        return rows.Count > 0 ? ToCandidate(rows[0]) : null;
    }

    public async Task<IReadOnlyList<ScreenMessageImageRow>> GetImagesAsync(
        IReadOnlyList<string> messageIds,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (messageIds.Count == 0)
        {
            return [];
        }

        if (messageIds.Count > ImageIdParameterCount)
        {
            throw new ArgumentOutOfRangeException(nameof(messageIds), "一次最多查 10 条消息的图片");
        }

        var parameters = new SugarParameter[ImageIdParameterCount];
        for (var index = 0; index < ImageIdParameterCount; index++)
        {
            parameters[index] = new SugarParameter("@Id" + index, index < messageIds.Count ? messageIds[index] : null)
            {
                DbType = System.Data.DbType.String
            };
        }

        var rows = await dbContext.MainDb.Ado.SqlQueryAsync<ImageRow>(ImagesSql, parameters);
        return rows
            .Select(row => new ScreenMessageImageRow(row.Id, row.MessageId, row.DownloadUrl, row.Width, row.Height, row.SortOrder))
            .ToList();
    }

    public async Task<IReadOnlyList<ScreenMessageFaceHitRow>> GetFaceHitsAsync(
        string storeCode,
        DateTime nowUtc,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var rows = await dbContext.MainDb.Ado.SqlQueryAsync<FaceHitRow>(
            FaceHitsSql,
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@NowUtc", nowUtc) { DbType = System.Data.DbType.DateTime2 });
        return rows.Select(row => new ScreenMessageFaceHitRow(row.MessageId, row.ScorePercent, row.CapturedAtUtc)).ToList();
    }

    public async Task MarkDeliveredAsync(ScreenMessageDeliveryWrite write, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await dbContext.MainDb.Ado.ExecuteCommandAsync(
            MarkDeliveredSql,
            new SugarParameter("@MessageId", write.MessageId),
            new SugarParameter("@DeviceCode", write.DeviceCode),
            new SugarParameter("@StoreCode", write.StoreCode),
            new SugarParameter("@DeviceSystem", write.DeviceSystem) { DbType = System.Data.DbType.String },
            new SugarParameter("@NowUtc", write.NowUtc) { DbType = System.Data.DbType.DateTime2 });
    }

    public async Task<DateTime?> AckAsync(ScreenMessageAckWrite write, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var rows = await dbContext.MainDb.Ado.SqlQueryAsync<AckRow>(
            AckSql,
            new SugarParameter("@MessageId", write.MessageId),
            new SugarParameter("@DeviceCode", write.DeviceCode),
            new SugarParameter("@StoreCode", write.StoreCode),
            new SugarParameter("@DeviceSystem", write.DeviceSystem) { DbType = System.Data.DbType.String },
            new SugarParameter("@CashierId", write.CashierId) { DbType = System.Data.DbType.String },
            new SugarParameter("@CashierName", write.CashierName) { DbType = System.Data.DbType.String },
            new SugarParameter("@MinimizeCount", write.MinimizeCount),
            new SugarParameter("@AppVersion", write.AppVersion) { DbType = System.Data.DbType.String },
            new SugarParameter("@NowUtc", write.NowUtc) { DbType = System.Data.DbType.DateTime2 });
        return rows.Count > 0 ? rows[0].AckedAtUtc : null;
    }

    public async Task TouchClientAsync(ScreenMessageClientWrite write, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await dbContext.MainDb.Ado.ExecuteCommandAsync(
            TouchClientSql,
            new SugarParameter("@DeviceCode", write.DeviceCode),
            new SugarParameter("@StoreCode", write.StoreCode),
            new SugarParameter("@DeviceSystem", write.DeviceSystem) { DbType = System.Data.DbType.String },
            new SugarParameter("@NowUtc", write.NowUtc) { DbType = System.Data.DbType.DateTime2 },
            new SugarParameter("@StaleBeforeUtc", write.StaleBeforeUtc) { DbType = System.Data.DbType.DateTime2 });
    }

    private static ScreenMessageCandidate ToCandidate(CandidateRow row) => new(
        row.Id,
        row.StoreCode,
        row.TargetAllDevices,
        row.Body,
        row.IsUrgent,
        row.AckMode,
        row.ExpiresAtUtc,
        row.SenderName,
        row.CreatedAtUtc,
        row.RevokedAtUtc,
        row.IsTargetDevice,
        row.DeviceDeliveredAtUtc,
        row.DeviceAckedAtUtc,
        row.AnyDeviceAcked);

    private sealed class CandidateRow
    {
        public string Id { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public bool TargetAllDevices { get; set; }
        public string Body { get; set; } = string.Empty;
        public bool IsUrgent { get; set; }
        public string AckMode { get; set; } = string.Empty;
        public DateTime ExpiresAtUtc { get; set; }
        public string SenderName { get; set; } = string.Empty;
        public DateTime CreatedAtUtc { get; set; }
        public DateTime? RevokedAtUtc { get; set; }
        public bool IsTargetDevice { get; set; }
        public DateTime? DeviceDeliveredAtUtc { get; set; }
        public DateTime? DeviceAckedAtUtc { get; set; }
        public bool AnyDeviceAcked { get; set; }
    }

    private sealed class FaceHitRow
    {
        public string MessageId { get; set; } = string.Empty;
        public int ScorePercent { get; set; }
        public DateTime CapturedAtUtc { get; set; }
    }

    private sealed class ImageRow
    {
        public string Id { get; set; } = string.Empty;
        public string MessageId { get; set; } = string.Empty;
        public string? DownloadUrl { get; set; }
        public int? Width { get; set; }
        public int? Height { get; set; }
        public int SortOrder { get; set; }
    }

    private sealed class AckRow
    {
        public DateTime? AckedAtUtc { get; set; }
    }
}
