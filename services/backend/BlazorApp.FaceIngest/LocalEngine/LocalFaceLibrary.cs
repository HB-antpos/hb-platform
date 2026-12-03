using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>某个库里最像的一张脸：相似度是余弦值（−1 到 1）。</summary>
internal readonly record struct LibraryMatch(string PersonId, float Similarity);

/// <summary>一个人员库的概况（不含任何特征内容）。</summary>
internal sealed record LibraryGroupInfo(string GroupId, int PersonCount, int FaceCount, DateTime? DeleteAfterUtc);

/// <summary>往库里加人的结果。</summary>
internal enum LibraryAddResult
{
    Added,

    /// <summary>这个人已经在库里（重试 / 重处理）：不重复加。</summary>
    AlreadyExists,

    /// <summary>库不存在或已到期。</summary>
    GroupNotFound,
}

/// <summary>
/// 本地人脸特征库（docs/plans/2026-12-03-face-match-aws-self-hosted.md「人脸特征存在哪」）。
/// 业务口径：
/// - 一个人员库 = 内存里的一组特征 + 磁盘上一个追加写的文件（<c>{库编号}.faces</c>），进程白天重启不会把当天访客全忘掉；
/// - 当日访客库带到期时间（门店本地次日 02:00），到期后查不到、也会被清掉；名单库 / 员工库没有到期时间；
/// - 库不存在时搜索与加人都明确报「库不存在」，<b>绝不</b>当成空库悄悄放行——名单库还没同步好就去比对，等于名单失效而没人知道；
/// - 文件头记了特征维度与模型指纹：换了模型后旧特征不能再比，加载时整个文件删掉（这份库可以用参考照片重建）；
/// - 特征属于生物识别信息：目录必须放在加密硬盘上，文件权限只给本进程用户，日志里不出现特征与人员编号。
/// 线程安全。数据量很小（单库几千人），搜索就是逐个算相似度，不需要向量数据库。
/// </summary>
internal sealed partial class LocalFaceLibrary
{
    internal const string FileExtension = ".faces";

    /// <summary>模型指纹长度（字节）。</summary>
    internal const int FingerprintLength = 16;

    // 文件头（40 字节）：标记 4 + 版本 2 + 维度 2 + 到期时间 8（0 = 不到期）+ 模型指纹 16 + 保留 8。
    private const int HeaderLength = 40;
    private const ushort FormatVersion = 1;
    private const int ChecksumLength = 4;

    private static readonly byte[] Magic = "HBFL"u8.ToArray();

    private readonly string _directory;
    private readonly int _dimension;
    private readonly byte[] _fingerprint;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger _logger;
    private readonly object _gate = new();
    private readonly Dictionary<string, Group> _groups = new(StringComparer.Ordinal);

    public LocalFaceLibrary(string directory, int dimension, ReadOnlySpan<byte> modelFingerprint, TimeProvider timeProvider, ILogger logger)
    {
        if (dimension is < 1 or > ushort.MaxValue)
        {
            throw new ArgumentOutOfRangeException(nameof(dimension));
        }

        if (modelFingerprint.Length != FingerprintLength)
        {
            throw new ArgumentException("Model fingerprint must be 16 bytes.", nameof(modelFingerprint));
        }

        _directory = Path.GetFullPath(directory);
        _dimension = dimension;
        _fingerprint = modelFingerprint.ToArray();
        _timeProvider = timeProvider;
        _logger = logger;
    }

    public int Dimension => _dimension;

    /// <summary>
    /// 启动时把磁盘上的库读进内存。读不了的文件（格式不对、换过模型、已到期）直接删掉；
    /// 文件尾部写了一半的记录（上次进程被强杀）截掉，前面完整的记录照常使用。
    /// </summary>
    public void Load()
    {
        lock (_gate)
        {
            EnsureDirectory();
            _groups.Clear();
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            foreach (var path in Directory.GetFiles(_directory, "*" + FileExtension))
            {
                var groupId = Path.GetFileNameWithoutExtension(path);
                if (!IdPattern().IsMatch(groupId))
                {
                    // 不是本库写出来的文件名：不认、不动。
                    continue;
                }

                var group = TryReadGroup(path, now, out var reason);
                if (group is null)
                {
                    _logger.LogWarning("Local face library file dropped on load reason={Reason}", reason);
                    File.Delete(path);
                    continue;
                }

                _groups[groupId] = group;
            }

            _logger.LogInformation(
                "Local face library loaded groups={Groups} faces={Faces}",
                _groups.Count,
                _groups.Values.Sum(static group => group.FaceCount));
        }
    }

    public bool GroupExists(string groupId)
    {
        lock (_gate)
        {
            return FindLiveGroup(groupId) is not null;
        }
    }

    /// <summary>建库（已存在视为成功）。<paramref name="deleteAfterUtc"/> 为 null 表示不到期（名单库 / 员工库）。</summary>
    public void EnsureGroup(string groupId, DateTime? deleteAfterUtc)
    {
        EnsureValidId(groupId, nameof(groupId));
        lock (_gate)
        {
            if (FindLiveGroup(groupId) is not null)
            {
                return;
            }

            EnsureDirectory();
            var header = new byte[HeaderLength];
            Magic.CopyTo(header, 0);
            BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(4), FormatVersion);
            BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(6), (ushort)_dimension);
            BinaryPrimitives.WriteInt64LittleEndian(header.AsSpan(8), deleteAfterUtc?.ToUniversalTime().Ticks ?? 0);
            _fingerprint.CopyTo(header, 16);

            // 关键逻辑：先写临时文件再改名，进程在这中间被强杀也不会留下半个文件头。
            var path = PathOf(groupId);
            var temp = path + ".tmp";
            File.WriteAllBytes(temp, header);
            RestrictToOwner(temp);
            File.Move(temp, path, overwrite: true);
            _groups[groupId] = new Group(deleteAfterUtc?.ToUniversalTime(), _dimension);
        }
    }

    /// <summary>
    /// 往库里加一个人（一组特征）。同一个人员编号已存在时不重复加：访客编号由抓拍编号确定性生成，重试不会多建人。
    /// 先写磁盘、成功后才进内存，两边不会不一致；写盘失败抛异常，由上层按「这一条失败」处理。
    /// </summary>
    public LibraryAddResult AddPerson(string groupId, string personId, ReadOnlySpan<float> embedding)
    {
        EnsureValidId(personId, nameof(personId));
        EnsureValidEmbedding(embedding);
        lock (_gate)
        {
            if (FindLiveGroup(groupId) is not { } group)
            {
                return LibraryAddResult.GroupNotFound;
            }

            if (group.Persons.Contains(personId))
            {
                return LibraryAddResult.AlreadyExists;
            }

            AppendRecord(PathOf(groupId), personId, embedding);
            group.Add(personId, embedding);
            return LibraryAddResult.Added;
        }
    }

    /// <summary>
    /// 在一个库里找最像的一张脸。库不存在（或已到期）返回 false；库是空的返回 true 且 <paramref name="best"/> 为 null。
    /// </summary>
    public bool TryFindBest(string groupId, ReadOnlySpan<float> embedding, out LibraryMatch? best)
    {
        EnsureValidEmbedding(embedding);
        best = null;
        lock (_gate)
        {
            if (FindLiveGroup(groupId) is not { } group)
            {
                return false;
            }

            var bestIndex = -1;
            var bestScore = float.NegativeInfinity;
            var vectors = group.Vectors.AsSpan();
            for (var i = 0; i < group.FaceCount; i++)
            {
                var score = LocalFaceEngine.Cosine(embedding, vectors.Slice(i * _dimension, _dimension));
                if (score > bestScore)
                {
                    bestScore = score;
                    bestIndex = i;
                }
            }

            if (bestIndex >= 0)
            {
                best = new LibraryMatch(group.FacePersonIds[bestIndex], bestScore);
            }

            return true;
        }
    }

    /// <summary>删掉整个库（内存与磁盘）。库不存在返回 false。</summary>
    public bool DeleteGroup(string groupId)
    {
        EnsureValidId(groupId, nameof(groupId));
        lock (_gate)
        {
            var existed = _groups.Remove(groupId);
            File.Delete(PathOf(groupId));
            return existed;
        }
    }

    /// <summary>删掉所有已到期的库，返回删掉的个数。由后台定时调用；搜索与加人时也会顺手检查，不依赖这个定时。</summary>
    public int DeleteExpiredGroups()
    {
        lock (_gate)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var expired = _groups.Where(pair => pair.Value.IsExpired(now)).Select(static pair => pair.Key).ToList();
            foreach (var groupId in expired)
            {
                _groups.Remove(groupId);
                File.Delete(PathOf(groupId));
            }

            return expired.Count;
        }
    }

    public IReadOnlyList<LibraryGroupInfo> ListGroups()
    {
        lock (_gate)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            return [.. _groups
                .Where(pair => !pair.Value.IsExpired(now))
                .Select(static pair => new LibraryGroupInfo(pair.Key, pair.Value.Persons.Count, pair.Value.FaceCount, pair.Value.DeleteAfterUtc))
                .OrderBy(static info => info.GroupId, StringComparer.Ordinal)];
        }
    }

    // ---------------------------------------------------------------- 内部

    /// <summary>取一个还没到期的库；到期的当场清掉（不等后台定时）。调用方必须持有锁。</summary>
    private Group? FindLiveGroup(string groupId)
    {
        if (!_groups.TryGetValue(groupId, out var group))
        {
            return null;
        }

        if (group.IsExpired(_timeProvider.GetUtcNow().UtcDateTime))
        {
            _groups.Remove(groupId);
            File.Delete(PathOf(groupId));
            return null;
        }

        return group;
    }

    private Group? TryReadGroup(string path, DateTime nowUtc, out string reason)
    {
        var bytes = File.ReadAllBytes(path);
        if (bytes.Length < HeaderLength
            || !bytes.AsSpan(0, Magic.Length).SequenceEqual(Magic)
            || BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(4)) != FormatVersion)
        {
            reason = "bad-header";
            return null;
        }

        if (BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(6)) != _dimension
            || !bytes.AsSpan(16, FingerprintLength).SequenceEqual(_fingerprint))
        {
            // 换过模型：旧特征和新模型算出来的不在一个空间里，不能比。
            reason = "model-changed";
            return null;
        }

        var ticks = BinaryPrimitives.ReadInt64LittleEndian(bytes.AsSpan(8));
        if (ticks < 0 || ticks > DateTime.MaxValue.Ticks)
        {
            reason = "bad-header";
            return null;
        }

        var group = new Group(ticks == 0 ? null : new DateTime(ticks, DateTimeKind.Utc), _dimension);
        if (group.IsExpired(nowUtc))
        {
            reason = "expired";
            return null;
        }

        var offset = HeaderLength;
        var embedding = new float[_dimension];
        while (offset < bytes.Length)
        {
            var idLength = bytes[offset];
            var recordLength = 1 + idLength + (_dimension * sizeof(float)) + ChecksumLength;
            if (idLength == 0 || offset + recordLength > bytes.Length)
            {
                break;
            }

            var record = bytes.AsSpan(offset, recordLength);
            var body = record[..^ChecksumLength];
            if (!Checksum(body).AsSpan().SequenceEqual(record[^ChecksumLength..]))
            {
                break;
            }

            var personId = Encoding.ASCII.GetString(body.Slice(1, idLength));
            var raw = body[(1 + idLength)..];
            for (var i = 0; i < _dimension; i++)
            {
                embedding[i] = BinaryPrimitives.ReadSingleLittleEndian(raw[(i * sizeof(float))..]);
            }

            group.Add(personId, embedding);
            offset += recordLength;
        }

        if (offset < bytes.Length)
        {
            // 关键逻辑：尾部有写了一半或校验不过的记录（进程被强杀 / 磁盘写满）。截到最后一条完整记录，
            // 否则后面再追加的记录会排在坏记录之后，下次加载全读不到。
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.None);
            stream.SetLength(offset);
            _logger.LogWarning(
                "Local face library file had a damaged tail and was truncated keptFaces={Faces} droppedBytes={DroppedBytes}",
                group.FaceCount,
                bytes.Length - offset);
        }

        reason = string.Empty;
        return group;
    }

    private void AppendRecord(string path, string personId, ReadOnlySpan<float> embedding)
    {
        var idBytes = Encoding.ASCII.GetBytes(personId);
        var record = new byte[1 + idBytes.Length + (_dimension * sizeof(float)) + ChecksumLength];
        record[0] = (byte)idBytes.Length;
        idBytes.CopyTo(record, 1);
        var raw = record.AsSpan(1 + idBytes.Length);
        for (var i = 0; i < _dimension; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(raw[(i * sizeof(float))..], embedding[i]);
        }

        Checksum(record.AsSpan(0, record.Length - ChecksumLength)).CopyTo(record, record.Length - ChecksumLength);

        // FileMode.Open：文件被人删了就报错，而不是悄悄新建一个没有文件头的文件。
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.Read);
        var start = stream.Seek(0, SeekOrigin.End);
        try
        {
            stream.Write(record);
            stream.Flush();
        }
        catch
        {
            // 写了一半就失败（多半是磁盘满）：把这半条截掉，保证文件里永远只有完整记录。
            try
            {
                stream.SetLength(start);
            }
            catch (IOException)
            {
                // 截不掉也没关系：下次加载时会按校验截尾。
            }

            throw;
        }
    }

    private static byte[] Checksum(ReadOnlySpan<byte> body) => SHA256.HashData(body)[..ChecksumLength];

    private string PathOf(string groupId) => Path.Combine(_directory, groupId + FileExtension);

    private void EnsureDirectory()
    {
        if (Directory.Exists(_directory))
        {
            return;
        }

        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(_directory);
        }
        else
        {
            Directory.CreateDirectory(_directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    private static void RestrictToOwner(string path)
    {
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
    }

    private static void EnsureValidId(string id, string parameterName)
    {
        // 库编号会拼进文件名，人员编号按单字节长度存：只允许字母数字与 _-，同时挡住路径穿越。
        if (id is null || !IdPattern().IsMatch(id))
        {
            throw new ArgumentException("Invalid identifier.", parameterName);
        }
    }

    private void EnsureValidEmbedding(ReadOnlySpan<float> embedding)
    {
        if (embedding.Length != _dimension)
        {
            throw new ArgumentException("Embedding has the wrong dimension.", nameof(embedding));
        }

        foreach (var value in embedding)
        {
            if (!float.IsFinite(value))
            {
                throw new ArgumentException("Embedding contains a non-finite value.", nameof(embedding));
            }
        }
    }

    [GeneratedRegex(@"^[A-Za-z0-9_-]{1,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    /// <summary>内存里的一个库：特征连续存放（逐个比时缓存友好），每张脸对应一个人员编号。</summary>
    private sealed class Group(DateTime? deleteAfterUtc, int dimension)
    {
        public DateTime? DeleteAfterUtc { get; } = deleteAfterUtc;

        public HashSet<string> Persons { get; } = new(StringComparer.Ordinal);

        public List<string> FacePersonIds { get; } = [];

        public float[] Vectors { get; private set; } = [];

        public int FaceCount => FacePersonIds.Count;

        public bool IsExpired(DateTime nowUtc) => DeleteAfterUtc is DateTime deadline && nowUtc >= deadline;

        public void Add(string personId, ReadOnlySpan<float> embedding)
        {
            var needed = (FaceCount + 1) * dimension;
            if (Vectors.Length < needed)
            {
                var grown = new float[Math.Max(needed, Math.Max(Vectors.Length * 2, dimension * 64))];
                Vectors.AsSpan(0, FaceCount * dimension).CopyTo(grown);
                Vectors = grown;
            }

            embedding.CopyTo(Vectors.AsSpan(FaceCount * dimension, dimension));
            FacePersonIds.Add(personId);
            Persons.Add(personId);
        }
    }
}
