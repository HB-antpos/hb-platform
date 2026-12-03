using System.Security.Cryptography;
using BlazorApp.Api.Data.SchemaMigrations;
using Microsoft.Data.SqlClient;
using Xunit;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 接收服务写库 SQL 在真实 SQL Server 上的行为（合并写库后的事件写入、计数 + 评估行）。
///
/// 关键说明：本文件默认<b>不参与编译</b>（与 LocalFaceEngineModelTests 同理）：CI 上没有 SQL Server，
/// 而 CI 不允许出现「跳过」的测试。需要时显式开启：
///   1. 起一个一次性的 SQL Server（例如 docker 的 mcr.microsoft.com/mssql/server:2022-latest）；
///   2. 设置 HB_FACE_SQLSERVER_TEST_CONNECTION 为一个有建库 / 建登录权限的管理员连接串（不要指向任何真实环境）；
///   3. dotnet test BlazorApp.FaceIngest.Tests -p:HbFaceSqlServerTests=true --filter FaceIngestSqlServerTests
/// 每个用例新建一个临时库，表结构直接用主后台迁移里的建表脚本；接收服务的代码用一个与生产 face_ingest_app 权限相同的
/// 临时登录执行（权限照抄 SqlScripts/face-ingest-db-login.sql 与 face-match-db-grants.sql），用完删库删登录。
/// </summary>
public sealed class FaceIngestSqlServerTests : IAsyncLifetime
{
    private const string ConnectionVariable = "HB_FACE_SQLSERVER_TEST_CONNECTION";

    private static readonly DateTime Now = new(2026, 12, 4, 1, 0, 0, DateTimeKind.Utc);

    private readonly string _database = "hb_face_ingest_test_" + Guid.NewGuid().ToString("N")[..12];
    private readonly string _login = "face_ingest_test_" + Guid.NewGuid().ToString("N")[..12];
    private readonly string _password = "P" + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)) + "!a";
    private string _admin = string.Empty;

    /// <summary>在临时库里、以管理员身份执行（建表、核对结果）。</summary>
    private string AdminDatabase => new SqlConnectionStringBuilder(_admin) { InitialCatalog = _database }.ConnectionString;

    /// <summary>与生产 face_ingest_app 权限相同的受限连接：被测代码一律用它。</summary>
    private string Restricted => new SqlConnectionStringBuilder(_admin)
    {
        InitialCatalog = _database,
        UserID = _login,
        Password = _password,
        IntegratedSecurity = false,
    }.ConnectionString;

    public async Task InitializeAsync()
    {
        _admin = Environment.GetEnvironmentVariable(ConnectionVariable) ?? string.Empty;
        Assert.False(string.IsNullOrWhiteSpace(_admin), $"环境变量 {ConnectionVariable} 没有设置；用法见本文件顶部说明。");

        await ExecuteAsync(_admin, $"CREATE DATABASE [{_database}];");
        await ExecuteAsync(_admin, $"CREATE LOGIN [{_login}] WITH PASSWORD = N'{_password}', CHECK_POLICY = OFF;");
        await ExecuteAsync(AdminDatabase, FaceCaptureSchema.ApplySql);
        await ExecuteAsync(AdminDatabase, FaceMatchSchema.ApplySql);
        await ExecuteAsync(AdminDatabase, $"""
CREATE USER [{_login}] FOR LOGIN [{_login}] WITH DEFAULT_SCHEMA = [dbo];
GRANT SELECT ON OBJECT::[dbo].[FaceCamera] TO [{_login}];
GRANT UPDATE ([LastSeenAtUtc]) ON OBJECT::[dbo].[FaceCamera] TO [{_login}];
GRANT SELECT, INSERT ON OBJECT::[dbo].[FaceCaptureEvent] TO [{_login}];
GRANT SELECT, INSERT ON OBJECT::[dbo].[FaceCaptureImage] TO [{_login}];
GRANT SELECT ON OBJECT::[dbo].[FaceStoreProfile] TO [{_login}];
GRANT SELECT, INSERT, UPDATE ON OBJECT::[dbo].[FaceTrafficBucket] TO [{_login}];
GRANT SELECT, INSERT ON OBJECT::[dbo].[FaceVisitGroup] TO [{_login}];
GRANT UPDATE ([VisitorCount]) ON OBJECT::[dbo].[FaceVisitGroup] TO [{_login}];
GRANT INSERT ON OBJECT::[dbo].[FaceMatchEvaluation] TO [{_login}];
GRANT SELECT ON OBJECT::[dbo].[FaceUnwelcomeEntry] TO [{_login}];
GRANT SELECT, INSERT ON OBJECT::[dbo].[FaceMatchTask] TO [{_login}];
""");
    }

    public async Task DisposeAsync()
    {
        if (string.IsNullOrWhiteSpace(_admin))
        {
            return;
        }

        SqlConnection.ClearAllPools();
        await ExecuteAsync(_admin, $"""
IF DB_ID(N'{_database}') IS NOT NULL
BEGIN
    ALTER DATABASE [{_database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
    DROP DATABASE [{_database}];
END;
IF SUSER_ID(N'{_login}') IS NOT NULL DROP LOGIN [{_login}];
""");
    }

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection) { CommandTimeout = 120 };
        await command.ExecuteNonQueryAsync();
    }

    private async Task<T> ScalarAsync<T>(string sql)
    {
        await using var connection = new SqlConnection(AdminDatabase);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    private static string Id(char c) => new(c, 32);

    private static CaptureEventRecord Event(string captureId, DateTime receivedAtUtc, string bodySha256 = "")
        => new()
        {
            CaptureId = captureId,
            CameraId = "cam-1",
            StoreCode = "1013",
            ReceivedAtUtc = receivedAtUtc,
            BodySha256 = bodySha256.Length > 0 ? bodySha256 : new string('b', 64),
            BodyBytes = 1234,
            FaceCount = 1,
            ParseStatus = CaptureParseStatus.Parsed,
            RawStorage = "cos",
            RawObjectKey = "face-ingest/raw/" + captureId,
            CreatedAtUtc = receivedAtUtc,
        };

    private static CaptureImageRecord Image(string captureId, int partIndex, string? overrideCaptureId = null)
        => new()
        {
            ImageId = captureId[..30] + partIndex.ToString("D2", System.Globalization.CultureInfo.InvariantCulture),
            CaptureId = overrideCaptureId ?? captureId,
            Kind = partIndex == 0 ? CaptureImageKind.Face : CaptureImageKind.Background,
            PartIndex = partIndex,
            FaceIndex = partIndex == 0 ? 0 : null,
            Storage = "cos",
            ObjectKey = $"face-ingest/images/{captureId}/{partIndex}.jpg",
            ContentType = "image/jpeg",
            ByteSize = 1000 + partIndex,
            Sha256 = new string('c', 64),
            Width = 120,
            Height = 160,
            RectX = 0.1234m,
            RectNormalized = true,
            FaceScore = 87.5m,
            AttributesJson = "{\"age\":30}",
            CreatedAtUtc = Now,
        };

    // ------------------------------------------------------------------ 事件写入（一次往返）

    [Fact]
    public async Task 事件写入_一次往返写事件与图片_重复报文判定_重处理幂等()
    {
        var writer = new SqlCaptureEventWriter(Restricted);

        var first = await writer.WriteAsync(Event(Id('1'), Now), [Image(Id('1'), 0), Image(Id('1'), 1)], CancellationToken.None);
        // 同摄像机、同报文哈希、晚到 10 秒：判为第一条的重复。
        var second = await writer.WriteAsync(Event(Id('2'), Now.AddSeconds(10)), [Image(Id('2'), 0)], CancellationToken.None);
        // 第一条重处理（上次写成功但没留下 .processed）：什么都不新增，带回原来的判定。
        var reprocessFirst = await writer.WriteAsync(Event(Id('1'), Now), [Image(Id('1'), 0), Image(Id('1'), 1)], CancellationToken.None);
        var reprocessSecond = await writer.WriteAsync(Event(Id('2'), Now.AddSeconds(10)), [Image(Id('2'), 0)], CancellationToken.None);
        // 超出 24 小时窗口的同哈希不算重复。
        var later = await writer.WriteAsync(Event(Id('3'), Now.AddHours(25)), [], CancellationToken.None);

        Assert.Equal(new CaptureWriteOutcome(true, 2, null), first);
        Assert.Equal(new CaptureWriteOutcome(true, 1, Id('1')), second);
        Assert.Equal(new CaptureWriteOutcome(false, 0, null), reprocessFirst);
        Assert.Equal(new CaptureWriteOutcome(false, 0, Id('1')), reprocessSecond);
        Assert.Equal(new CaptureWriteOutcome(true, 0, null), later);
        Assert.Equal(3, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureEvent"));
        Assert.Equal(3, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureImage"));
        // 各列原样写进去（抽查几列，含小数精度与可空列）。
        Assert.Equal(1, await ScalarAsync<int>($"""
SELECT COUNT(*) FROM dbo.FaceCaptureImage
WHERE ImageId = '{Image(Id('1'), 0).ImageId}' AND CaptureId = '{Id('1')}' AND Kind = 0 AND FaceIndex = 0
  AND RectX = 0.1234 AND RectY IS NULL AND FaceScore = 87.5 AND RectNormalized = 1 AND AttributesJson = N'{"{\"age\":30}"}'
"""));
        Assert.Equal(1, await ScalarAsync<int>($"SELECT COUNT(*) FROM dbo.FaceCaptureEvent WHERE CaptureId = '{Id('2')}' AND DuplicateOfCaptureId = '{Id('1')}' AND MatchStatus = 0"));
    }

    [Fact]
    public async Task 事件写入_中途出错整段回滚_不留半截()
    {
        var writer = new SqlCaptureEventWriter(Restricted);

        // 第二张图片指向一个不存在的事件：外键冲突。事件行与第一张图片都必须被回滚。
        await Assert.ThrowsAsync<SqlException>(() => writer.WriteAsync(
            Event(Id('4'), Now),
            [Image(Id('4'), 0), Image(Id('4'), 1, overrideCaptureId: Id('9'))],
            CancellationToken.None));

        Assert.Equal(0, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureEvent"));
        Assert.Equal(0, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureImage"));
        // 连接回到池里后照常可用（没有留下打开的事务）。
        Assert.Equal(new CaptureWriteOutcome(true, 1, null), await writer.WriteAsync(Event(Id('4'), Now), [Image(Id('4'), 0)], CancellationToken.None));
    }

    [Fact]
    public async Task 事件写入_图片超过一次往返的上限时走逐条写法_结果一样()
    {
        var writer = new SqlCaptureEventWriter(Restricted);
        var images = Enumerable.Range(0, SqlCaptureEventWriter.MaxImagesPerBatch + 6).Select(i => Image(Id('5'), i)).ToList();
        var atLimit = Enumerable.Range(0, SqlCaptureEventWriter.MaxImagesPerBatch).Select(i => Image(Id('6'), i)).ToList();

        Assert.Equal(new CaptureWriteOutcome(true, images.Count, null), await writer.WriteAsync(Event(Id('5'), Now), images, CancellationToken.None));
        Assert.Equal(new CaptureWriteOutcome(true, atLimit.Count, null), await writer.WriteAsync(Event(Id('6'), Now, new string('d', 64)), atLimit, CancellationToken.None));
        Assert.Equal(images.Count + atLimit.Count, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureImage"));
    }

    [Fact]
    public async Task 事件写入_同一条并发写两次_只插一次()
    {
        var writer = new SqlCaptureEventWriter(Restricted);
        var images = new[] { Image(Id('7'), 0), Image(Id('7'), 1) };

        var outcomes = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => writer.WriteAsync(Event(Id('7'), Now), images, CancellationToken.None)));

        Assert.Single(outcomes, outcome => outcome.EventInserted);
        Assert.Equal(2, outcomes.Sum(outcome => outcome.ImagesInserted));
        Assert.Equal(1, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceCaptureEvent"));
    }

    // ------------------------------------------------------------------ 计数 + 评估行（一次往返）

    private static TrafficUpdate Traffic(int unique = 1, string? group = null, int visitorsAdded = 0)
        => new("1013", Now, new TrafficDelta { Capture = 1, UniqueVisitor = unique }, group, visitorsAdded);

    [Fact]
    public async Task 计数与评估行_一次往返写入_评估行重复视为成功_计数照加()
    {
        var store = new SqlFaceMatchStore(Restricted);
        await store.EnsureVisitGroupAsync(new VisitGroupRecord("v1013_20261204", "1013", new DateOnly(2026, 12, 4), Now, Now.AddHours(17)), CancellationToken.None);
        var evaluation = new EvaluationRecord(Id('a'), null, 41.25m, EvaluationDecision.NewVisitor);

        Assert.True(await store.ApplyTrafficAsync(Traffic(group: "v1013_20261204", visitorsAdded: 1), evaluation, CancellationToken.None));
        Assert.True(await store.ApplyTrafficAsync(Traffic(), evaluation, CancellationToken.None));
        Assert.True(await store.ApplyTrafficAsync(Traffic(), null, CancellationToken.None));

        Assert.Equal(3, await ScalarAsync<int>("SELECT CaptureCount FROM dbo.FaceTrafficBucket WHERE StoreCode = N'1013'"));
        Assert.Equal(3, await ScalarAsync<int>("SELECT UniqueVisitorCount FROM dbo.FaceTrafficBucket WHERE StoreCode = N'1013'"));
        Assert.Equal(1, await ScalarAsync<int>("SELECT VisitorCount FROM dbo.FaceVisitGroup WHERE GroupId = N'v1013_20261204'"));
        Assert.Equal(1, await ScalarAsync<int>($"SELECT COUNT(*) FROM dbo.FaceMatchEvaluation WHERE CaptureId = '{Id('a')}' AND StaffScore IS NULL AND VisitScore = 41.25 AND Decision = {(byte)EvaluationDecision.NewVisitor}"));
    }

    [Fact]
    public async Task 计数与评估行_评估行写失败_不抛异常_计数已提交不回滚()
    {
        var store = new SqlFaceMatchStore(Restricted);
        // 收回评估表的写权限：评估行那一段必然失败（权限错误，不是主键冲突）。
        await ExecuteAsync(AdminDatabase, $"REVOKE INSERT ON OBJECT::[dbo].[FaceMatchEvaluation] FROM [{_login}];");

        var stored = await store.ApplyTrafficAsync(Traffic(), new EvaluationRecord(Id('b'), 90m, null, EvaluationDecision.Staff), CancellationToken.None);

        Assert.False(stored);
        Assert.Equal(1, await ScalarAsync<int>("SELECT CaptureCount FROM dbo.FaceTrafficBucket WHERE StoreCode = N'1013'"));
        Assert.Equal(0, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceMatchEvaluation"));
    }

    [Fact]
    public async Task 计数_失败时整段回滚_评估行那段不执行()
    {
        var store = new SqlFaceMatchStore(Restricted);
        // 收回计数表的更新权限：计数事务失败，异常抛出；评估行在提交之后才执行，所以不会被写进去。
        await ExecuteAsync(AdminDatabase, $"INSERT dbo.FaceTrafficBucket (StoreCode, BucketStartUtc, CaptureCount, StaffMatchCount, UniqueVisitorCount, RepeatCount, LowQualityCount, ApiFailureCount) VALUES (N'1013', '{Now:yyyy-MM-ddTHH:mm:ss}', 5, 0, 0, 0, 0, 0);");
        await ExecuteAsync(AdminDatabase, $"REVOKE UPDATE ON OBJECT::[dbo].[FaceTrafficBucket] FROM [{_login}];");

        await Assert.ThrowsAsync<SqlException>(() => store.ApplyTrafficAsync(Traffic(), new EvaluationRecord(Id('c'), null, null, EvaluationDecision.LowQuality), CancellationToken.None));

        Assert.Equal(5, await ScalarAsync<int>("SELECT CaptureCount FROM dbo.FaceTrafficBucket WHERE StoreCode = N'1013'"));
        Assert.Equal(0, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceMatchEvaluation"));
    }

    [Fact]
    public async Task 计数_并发累加同一个桶_不丢更新()
    {
        var store = new SqlFaceMatchStore(Restricted);

        await Task.WhenAll(Enumerable.Range(0, 20).Select(i =>
            store.ApplyTrafficAsync(Traffic(), new EvaluationRecord(i.ToString("D32", System.Globalization.CultureInfo.InvariantCulture), null, null, EvaluationDecision.NoMatch), CancellationToken.None)));

        Assert.Equal(20, await ScalarAsync<int>("SELECT CaptureCount FROM dbo.FaceTrafficBucket WHERE StoreCode = N'1013'"));
        Assert.Equal(20, await ScalarAsync<int>("SELECT COUNT(*) FROM dbo.FaceMatchEvaluation"));
    }
}
