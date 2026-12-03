using System.Data;
using System.Globalization;
using System.Text;
using Microsoft.Data.SqlClient;

namespace BlazorApp.FaceIngest;

/// <summary>FaceCaptureEvent 一行（字段长度已在处理器里截断到列宽）。</summary>
internal sealed record CaptureEventRecord
{
    public required string CaptureId { get; init; }

    public required string CameraId { get; init; }

    public required string StoreCode { get; init; }

    /// <summary>服务端 UTC 接收时间（Kind=Utc）。</summary>
    public required DateTime ReceivedAtUtc { get; init; }

    public DateTimeOffset? CameraEventTime { get; init; }

    public string? EventType { get; init; }

    public string? EventState { get; init; }

    public string? CameraMac { get; init; }

    public int? CameraChannel { get; init; }

    public required string BodySha256 { get; init; }

    public required long BodyBytes { get; init; }

    public bool? IsRetransmission { get; init; }

    public required int FaceCount { get; init; }

    public required CaptureParseStatus ParseStatus { get; init; }

    public string? ParseNote { get; init; }

    public required string RawStorage { get; init; }

    public string? RawObjectKey { get; init; }

    public required DateTime CreatedAtUtc { get; init; }
}

/// <summary>FaceCaptureImage 一行。</summary>
internal sealed record CaptureImageRecord
{
    public required string ImageId { get; init; }

    public required string CaptureId { get; init; }

    public required CaptureImageKind Kind { get; init; }

    public required int PartIndex { get; init; }

    public int? FaceIndex { get; init; }

    public required string Storage { get; init; }

    public required string ObjectKey { get; init; }

    public string? ContentType { get; init; }

    public required int ByteSize { get; init; }

    public required string Sha256 { get; init; }

    public int? Width { get; init; }

    public int? Height { get; init; }

    public decimal? RectX { get; init; }

    public decimal? RectY { get; init; }

    public decimal? RectW { get; init; }

    public decimal? RectH { get; init; }

    public bool? RectNormalized { get; init; }

    public decimal? FaceScore { get; init; }

    public string? CameraFaceId { get; init; }

    public string? AttributesJson { get; init; }

    public required DateTime CreatedAtUtc { get; init; }
}

/// <summary>写库结果：事件行是否本次新插入、新插入的图片行数、判定出的重复来源（本次或已有行里的值）。</summary>
internal sealed record CaptureWriteOutcome(bool EventInserted, int ImagesInserted, string? DuplicateOfCaptureId);

/// <summary>
/// 事件入库。抽成接口便于处理器测试用内存假实现；SqlClient 实现见 <see cref="SqlCaptureEventWriter"/>。
/// </summary>
internal interface ICaptureEventWriter
{
    /// <summary>
    /// 同一事务内：按 CaptureId 幂等写事件行（已存在则不动）、判定 DuplicateOfCaptureId、按 ImageId 幂等写图片行。
    /// 失败抛异常（处理器按退避重试）。
    /// </summary>
    Task<CaptureWriteOutcome> WriteAsync(
        CaptureEventRecord captureEvent,
        IReadOnlyList<CaptureImageRecord> images,
        CancellationToken cancellationToken);

    /// <summary>更新摄像机最近一次推送时间（只前进不后退）。在事务外调用，失败不影响该条处理结果。</summary>
    Task TouchCameraLastSeenAsync(string cameraId, DateTime seenAtUtc, CancellationToken cancellationToken);
}

/// <summary>
/// 基于 Microsoft.Data.SqlClient 的写入实现（受限账号 face_ingest_app：FaceCaptureEvent / FaceCaptureImage 只有 SELECT + INSERT，
/// FaceCamera 只有 SELECT + UPDATE(LastSeenAtUtc)）。所有 SQL 参数化、写成常量便于审查；不用 MERGE / DELETE。
/// </summary>
internal sealed class SqlCaptureEventWriter : ICaptureEventWriter
{
    /// <summary>重复报文判定窗口：同一摄像机 24 小时内相同请求体哈希。</summary>
    internal static readonly TimeSpan DuplicateWindow = TimeSpan.FromHours(24);

    /// <summary>事件行是否已存在（加更新锁 + 范围锁，同一 CaptureId 的并发写入会串行化）。</summary>
    internal const string SelectExistingEventSql = """
SELECT [DuplicateOfCaptureId]
FROM [dbo].[FaceCaptureEvent] WITH (UPDLOCK, HOLDLOCK)
WHERE [CaptureId] = @CaptureId;
""";

    /// <summary>重复来源：窗口内（接收时间不晚于本条）最早到达的同摄像机同哈希事件。</summary>
    internal const string FindDuplicateSql = """
SELECT TOP (1) [CaptureId]
FROM [dbo].[FaceCaptureEvent]
WHERE [CameraId] = @CameraId
  AND [BodySha256] = @BodySha256
  AND [CaptureId] <> @CaptureId
  AND [ReceivedAtUtc] >= @WindowStartUtc
  AND [ReceivedAtUtc] <= @ReceivedAtUtc
ORDER BY [ReceivedAtUtc] ASC, [CaptureId] ASC;
""";

    internal const string InsertEventSql = """
IF NOT EXISTS (SELECT 1 FROM [dbo].[FaceCaptureEvent] WHERE [CaptureId] = @CaptureId)
INSERT INTO [dbo].[FaceCaptureEvent]
    ([CaptureId], [CameraId], [StoreCode], [ReceivedAtUtc], [CameraEventTime], [EventType], [EventState],
     [CameraMac], [CameraChannel], [BodySha256], [BodyBytes], [IsRetransmission], [DuplicateOfCaptureId],
     [FaceCount], [ParseStatus], [ParseNote], [RawStorage], [RawObjectKey], [MatchStatus], [CreatedAtUtc])
VALUES
    (@CaptureId, @CameraId, @StoreCode, @ReceivedAtUtc, @CameraEventTime, @EventType, @EventState,
     @CameraMac, @CameraChannel, @BodySha256, @BodyBytes, @IsRetransmission, @DuplicateOfCaptureId,
     @FaceCount, @ParseStatus, @ParseNote, @RawStorage, @RawObjectKey, 0, @CreatedAtUtc);
""";

    internal const string InsertImageSql = """
IF NOT EXISTS (SELECT 1 FROM [dbo].[FaceCaptureImage] WHERE [ImageId] = @ImageId)
INSERT INTO [dbo].[FaceCaptureImage]
    ([ImageId], [CaptureId], [Kind], [PartIndex], [FaceIndex], [Storage], [ObjectKey], [ContentType],
     [ByteSize], [Sha256], [Width], [Height], [RectX], [RectY], [RectW], [RectH], [RectNormalized],
     [FaceScore], [CameraFaceId], [AttributesJson], [CreatedAtUtc])
VALUES
    (@ImageId, @CaptureId, @Kind, @PartIndex, @FaceIndex, @Storage, @ObjectKey, @ContentType,
     @ByteSize, @Sha256, @Width, @Height, @RectX, @RectY, @RectW, @RectH, @RectNormalized,
     @FaceScore, @CameraFaceId, @AttributesJson, @CreatedAtUtc);
""";

    /// <summary>
    /// 一次往返写完一条抓拍（合并写库，docs/plans/2026-12-03-face-match-aws-self-hosted.md）：开事务 → 查是否已存在（加锁）→
    /// 不存在则查重复来源并插事件行 → 逐张图片「不存在才插」→ 提交 → 返回三个结果。逻辑与逐条发送的旧写法一一对应，
    /// 只是从「每步一次往返」变成「整段一次发过去」。服务搬到悉尼、库留在新加坡后，每次往返约 240 毫秒，这一步省下约 1.5 秒。
    /// 图片部分按张数把 <see cref="WriteEventImageSqlTemplate"/> 重复拼接，每张用带序号的参数（@ImageId0、@ImageId1…）；
    /// 拼接的只有固定模板与序号，没有任何外部值。
    /// </summary>
    internal const string WriteEventHeadSql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @Exists bit = 0, @DuplicateOf char(32) = NULL, @EventInserted bit = 0, @ImagesInserted int = 0;
BEGIN TRANSACTION;
SELECT @Exists = 1, @DuplicateOf = [DuplicateOfCaptureId]
FROM [dbo].[FaceCaptureEvent] WITH (UPDLOCK, HOLDLOCK)
WHERE [CaptureId] = @CaptureId;
IF @Exists = 0
BEGIN
    SELECT TOP (1) @DuplicateOf = [CaptureId]
    FROM [dbo].[FaceCaptureEvent]
    WHERE [CameraId] = @CameraId
      AND [BodySha256] = @BodySha256
      AND [CaptureId] <> @CaptureId
      AND [ReceivedAtUtc] >= @WindowStartUtc
      AND [ReceivedAtUtc] <= @ReceivedAtUtc
    ORDER BY [ReceivedAtUtc] ASC, [CaptureId] ASC;
    INSERT INTO [dbo].[FaceCaptureEvent]
        ([CaptureId], [CameraId], [StoreCode], [ReceivedAtUtc], [CameraEventTime], [EventType], [EventState],
         [CameraMac], [CameraChannel], [BodySha256], [BodyBytes], [IsRetransmission], [DuplicateOfCaptureId],
         [FaceCount], [ParseStatus], [ParseNote], [RawStorage], [RawObjectKey], [MatchStatus], [CreatedAtUtc])
    VALUES
        (@CaptureId, @CameraId, @StoreCode, @ReceivedAtUtc, @CameraEventTime, @EventType, @EventState,
         @CameraMac, @CameraChannel, @BodySha256, @BodyBytes, @IsRetransmission, @DuplicateOf,
         @FaceCount, @ParseStatus, @ParseNote, @RawStorage, @RawObjectKey, 0, @CreatedAtUtc);
    SET @EventInserted = 1;
END;
""";

    /// <summary>一张图片的模板；<c>{i}</c> 换成图片序号。</summary>
    internal const string WriteEventImageSqlTemplate = """
IF NOT EXISTS (SELECT 1 FROM [dbo].[FaceCaptureImage] WHERE [ImageId] = @ImageId{i})
BEGIN
    INSERT INTO [dbo].[FaceCaptureImage]
        ([ImageId], [CaptureId], [Kind], [PartIndex], [FaceIndex], [Storage], [ObjectKey], [ContentType],
         [ByteSize], [Sha256], [Width], [Height], [RectX], [RectY], [RectW], [RectH], [RectNormalized],
         [FaceScore], [CameraFaceId], [AttributesJson], [CreatedAtUtc])
    VALUES
        (@ImageId{i}, @ImageCaptureId{i}, @Kind{i}, @PartIndex{i}, @FaceIndex{i}, @Storage{i}, @ObjectKey{i}, @ContentType{i},
         @ByteSize{i}, @Sha256{i}, @Width{i}, @Height{i}, @RectX{i}, @RectY{i}, @RectW{i}, @RectH{i}, @RectNormalized{i},
         @FaceScore{i}, @CameraFaceId{i}, @AttributesJson{i}, @CreatedAtUtc{i});
    SET @ImagesInserted += 1;
END;
""";

    internal const string WriteEventTailSql = """
COMMIT TRANSACTION;
SELECT @EventInserted AS [EventInserted], @ImagesInserted AS [ImagesInserted], @DuplicateOf AS [DuplicateOf];
""";

    /// <summary>
    /// 一次往返最多带的图片张数。每张 21 个参数、事件 20 个，SQL Server 单个请求最多 2100 个参数；
    /// 海康正常一条两张（人脸 + 背景），超过这个数的异常报文退回逐条发送的旧写法，结果相同、只是慢。
    /// </summary>
    internal const int MaxImagesPerBatch = 64;

    /// <summary>拼出 N 张图片的整段 SQL。</summary>
    internal static string BuildWriteEventSql(int imageCount)
    {
        var builder = new StringBuilder(WriteEventHeadSql, WriteEventHeadSql.Length + (imageCount * WriteEventImageSqlTemplate.Length) + WriteEventTailSql.Length);
        for (var i = 0; i < imageCount; i++)
        {
            builder.Append(WriteEventImageSqlTemplate.Replace("{i}", i.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal));
        }

        return builder.Append(WriteEventTailSql).ToString();
    }

    internal const string TouchLastSeenSql = """
UPDATE [dbo].[FaceCamera]
SET [LastSeenAtUtc] = @SeenAtUtc
WHERE [CameraId] = @CameraId
  AND ([LastSeenAtUtc] IS NULL OR [LastSeenAtUtc] < @SeenAtUtc);
""";

    private const int CommandTimeoutSeconds = 30;

    private readonly string _connectionString;

    public SqlCaptureEventWriter(string connectionString)
    {
        _connectionString = connectionString;
    }

    public async Task<CaptureWriteOutcome> WriteAsync(
        CaptureEventRecord captureEvent,
        IReadOnlyList<CaptureImageRecord> images,
        CancellationToken cancellationToken)
    {
        if (images.Count > MaxImagesPerBatch)
        {
            return await WriteWithRoundTripsAsync(captureEvent, images, cancellationToken);
        }

        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = CreateCommand(connection, null, BuildWriteEventSql(images.Count));
        AddEventParameters(command, captureEvent, duplicateOf: null, includeDuplicateOf: false);
        command.Parameters.Add(Parameter("@WindowStartUtc", SqlDbType.DateTime2, 0, captureEvent.ReceivedAtUtc - DuplicateWindow));
        for (var i = 0; i < images.Count; i++)
        {
            AddImageParameters(command, images[i], i.ToString(CultureInfo.InvariantCulture));
        }

        // 关键逻辑：XACT_ABORT ON 下批处理里任何一步出错，SQL Server 都会回滚整个事务并把错误抛回来，
        // 不会留下「事件行写了、图片行没写」的半截状态；连接断开时事务同样由服务器回滚。
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
        {
            throw new InvalidOperationException("Capture write batch returned no result row.");
        }

        return new CaptureWriteOutcome(
            reader.GetBoolean(0),
            reader.GetInt32(1),
            reader.IsDBNull(2) ? null : reader.GetString(2));
    }

    /// <summary>逐条发送的旧写法：只用于图片张数超过 <see cref="MaxImagesPerBatch"/> 的异常报文。</summary>
    private async Task<CaptureWriteOutcome> WriteWithRoundTripsAsync(
        CaptureEventRecord captureEvent,
        IReadOnlyList<CaptureImageRecord> images,
        CancellationToken cancellationToken)
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        try
        {
            var (exists, existingDuplicateOf) = await ReadExistingAsync(connection, transaction, captureEvent.CaptureId, cancellationToken);
            var eventInserted = false;
            var duplicateOf = existingDuplicateOf;
            if (!exists)
            {
                duplicateOf = await FindDuplicateAsync(connection, transaction, captureEvent, cancellationToken);
                await using var insert = CreateCommand(connection, transaction, InsertEventSql);
                AddEventParameters(insert, captureEvent, duplicateOf);
                eventInserted = await insert.ExecuteNonQueryAsync(cancellationToken) > 0;
            }

            var imagesInserted = 0;
            foreach (var image in images)
            {
                await using var insertImage = CreateCommand(connection, transaction, InsertImageSql);
                AddImageParameters(insertImage, image);
                imagesInserted += await insertImage.ExecuteNonQueryAsync(cancellationToken) > 0 ? 1 : 0;
            }

            await transaction.CommitAsync(cancellationToken);
            return new CaptureWriteOutcome(eventInserted, imagesInserted, duplicateOf);
        }
        catch
        {
            try
            {
                await transaction.RollbackAsync(CancellationToken.None);
            }
            catch (Exception rollbackError) when (rollbackError is InvalidOperationException or SqlException)
            {
                // 连接已断开时事务已由服务器回滚，忽略。
            }

            throw;
        }
    }

    public async Task TouchCameraLastSeenAsync(string cameraId, DateTime seenAtUtc, CancellationToken cancellationToken)
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = CreateCommand(connection, null, TouchLastSeenSql);
        command.Parameters.Add(Parameter("@CameraId", SqlDbType.NVarChar, 64, cameraId));
        command.Parameters.Add(Parameter("@SeenAtUtc", SqlDbType.DateTime2, 0, seenAtUtc));
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<(bool Exists, string? DuplicateOf)> ReadExistingAsync(
        SqlConnection connection,
        SqlTransaction transaction,
        string captureId,
        CancellationToken cancellationToken)
    {
        await using var command = CreateCommand(connection, transaction, SelectExistingEventSql);
        command.Parameters.Add(Parameter("@CaptureId", SqlDbType.Char, 32, captureId));
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
        {
            return (false, null);
        }

        return (true, reader.IsDBNull(0) ? null : reader.GetString(0));
    }

    private static async Task<string?> FindDuplicateAsync(
        SqlConnection connection,
        SqlTransaction transaction,
        CaptureEventRecord captureEvent,
        CancellationToken cancellationToken)
    {
        await using var command = CreateCommand(connection, transaction, FindDuplicateSql);
        command.Parameters.Add(Parameter("@CameraId", SqlDbType.NVarChar, 64, captureEvent.CameraId));
        command.Parameters.Add(Parameter("@BodySha256", SqlDbType.Char, 64, captureEvent.BodySha256));
        command.Parameters.Add(Parameter("@CaptureId", SqlDbType.Char, 32, captureEvent.CaptureId));
        command.Parameters.Add(Parameter("@WindowStartUtc", SqlDbType.DateTime2, 0, captureEvent.ReceivedAtUtc - DuplicateWindow));
        command.Parameters.Add(Parameter("@ReceivedAtUtc", SqlDbType.DateTime2, 0, captureEvent.ReceivedAtUtc));
        var result = await command.ExecuteScalarAsync(cancellationToken);
        return result is string id ? id : null;
    }

    private static void AddEventParameters(SqlCommand command, CaptureEventRecord e, string? duplicateOf, bool includeDuplicateOf = true)
    {
        var p = command.Parameters;
        p.Add(Parameter("@CaptureId", SqlDbType.Char, 32, e.CaptureId));
        p.Add(Parameter("@CameraId", SqlDbType.NVarChar, 64, e.CameraId));
        p.Add(Parameter("@StoreCode", SqlDbType.NVarChar, 32, e.StoreCode));
        p.Add(Parameter("@ReceivedAtUtc", SqlDbType.DateTime2, 0, e.ReceivedAtUtc));
        p.Add(Parameter("@CameraEventTime", SqlDbType.DateTimeOffset, 0, e.CameraEventTime));
        p.Add(Parameter("@EventType", SqlDbType.NVarChar, 64, e.EventType));
        p.Add(Parameter("@EventState", SqlDbType.NVarChar, 32, e.EventState));
        p.Add(Parameter("@CameraMac", SqlDbType.NVarChar, 32, e.CameraMac));
        p.Add(Parameter("@CameraChannel", SqlDbType.Int, 0, e.CameraChannel));
        p.Add(Parameter("@BodySha256", SqlDbType.Char, 64, e.BodySha256));
        p.Add(Parameter("@BodyBytes", SqlDbType.BigInt, 0, e.BodyBytes));
        p.Add(Parameter("@IsRetransmission", SqlDbType.Bit, 0, e.IsRetransmission));
        if (includeDuplicateOf)
        {
            p.Add(Parameter("@DuplicateOfCaptureId", SqlDbType.Char, 32, duplicateOf));
        }
        p.Add(Parameter("@FaceCount", SqlDbType.Int, 0, e.FaceCount));
        p.Add(Parameter("@ParseStatus", SqlDbType.TinyInt, 0, (byte)e.ParseStatus));
        p.Add(Parameter("@ParseNote", SqlDbType.NVarChar, 500, e.ParseNote));
        p.Add(Parameter("@RawStorage", SqlDbType.NVarChar, 16, e.RawStorage));
        p.Add(Parameter("@RawObjectKey", SqlDbType.NVarChar, 400, e.RawObjectKey));
        p.Add(Parameter("@CreatedAtUtc", SqlDbType.DateTime2, 0, e.CreatedAtUtc));
    }

    /// <summary>图片参数；<paramref name="suffix"/> 是一次往返写法里的图片序号（逐条写法为空）。</summary>
    private static void AddImageParameters(SqlCommand command, CaptureImageRecord i, string suffix = "")
    {
        var p = command.Parameters;
        p.Add(Parameter("@ImageId" + suffix, SqlDbType.Char, 32, i.ImageId));
        p.Add(Parameter(suffix.Length == 0 ? "@CaptureId" : "@ImageCaptureId" + suffix, SqlDbType.Char, 32, i.CaptureId));
        p.Add(Parameter("@Kind" + suffix, SqlDbType.TinyInt, 0, (byte)i.Kind));
        p.Add(Parameter("@PartIndex" + suffix, SqlDbType.Int, 0, i.PartIndex));
        p.Add(Parameter("@FaceIndex" + suffix, SqlDbType.Int, 0, i.FaceIndex));
        p.Add(Parameter("@Storage" + suffix, SqlDbType.NVarChar, 16, i.Storage));
        p.Add(Parameter("@ObjectKey" + suffix, SqlDbType.NVarChar, 400, i.ObjectKey));
        p.Add(Parameter("@ContentType" + suffix, SqlDbType.NVarChar, 64, i.ContentType));
        p.Add(Parameter("@ByteSize" + suffix, SqlDbType.Int, 0, i.ByteSize));
        p.Add(Parameter("@Sha256" + suffix, SqlDbType.Char, 64, i.Sha256));
        p.Add(Parameter("@Width" + suffix, SqlDbType.Int, 0, i.Width));
        p.Add(Parameter("@Height" + suffix, SqlDbType.Int, 0, i.Height));
        p.Add(DecimalParameter("@RectX" + suffix, i.RectX));
        p.Add(DecimalParameter("@RectY" + suffix, i.RectY));
        p.Add(DecimalParameter("@RectW" + suffix, i.RectW));
        p.Add(DecimalParameter("@RectH" + suffix, i.RectH));
        p.Add(Parameter("@RectNormalized" + suffix, SqlDbType.Bit, 0, i.RectNormalized));
        p.Add(DecimalParameter("@FaceScore" + suffix, i.FaceScore));
        p.Add(Parameter("@CameraFaceId" + suffix, SqlDbType.NVarChar, 64, i.CameraFaceId));
        p.Add(Parameter("@AttributesJson" + suffix, SqlDbType.NVarChar, 2000, i.AttributesJson));
        p.Add(Parameter("@CreatedAtUtc" + suffix, SqlDbType.DateTime2, 0, i.CreatedAtUtc));
    }

    private static SqlCommand CreateCommand(SqlConnection connection, SqlTransaction? transaction, string sql)
        => new(sql, connection, transaction) { CommandTimeout = CommandTimeoutSeconds };

    private static SqlParameter Parameter(string name, SqlDbType type, int size, object? value)
    {
        var parameter = new SqlParameter(name, type) { Value = value ?? DBNull.Value };
        if (size > 0)
        {
            parameter.Size = size;
        }

        return parameter;
    }

    private static SqlParameter DecimalParameter(string name, decimal? value)
        => new(name, SqlDbType.Decimal) { Precision = 9, Scale = 4, Value = (object?)value ?? DBNull.Value };
}
