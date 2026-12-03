using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>一轮核对的结果（只有计数，不含任何人员编号）。</summary>
public sealed record FaceLocalLibrarySyncSummary(bool Ran, int Stored, int Removed, int Failed, int GroupsMarkedSynced)
{
    public static FaceLocalLibrarySyncSummary NotRun { get; } = new(false, 0, 0, 0, 0);
}

/// <summary>
/// 核对任务跨轮次要记住的少量状态（进程内，单例）：
/// - 哪些人的照片已经被本机判定「一张可用的人脸都没有」——同一组照片不必每分钟再传一遍、再算一遍；
/// - 上一轮是否连得上接收服务——连不上时只在刚断开的那一轮记日志，不每分钟刷一条。
/// </summary>
public sealed class FaceLocalLibrarySyncState
{
    private readonly ConcurrentDictionary<string, string> _rejected = new(StringComparer.Ordinal);
    private int _unreachable;

    public bool IsRejected(string groupId, string personId, string tag)
        => _rejected.TryGetValue(groupId + "|" + personId, out var rejectedTag) && rejectedTag == tag;

    public void MarkRejected(string groupId, string personId, string tag) => _rejected[groupId + "|" + personId] = tag;

    public void Forget(string groupId, string personId) => _rejected.TryRemove(groupId + "|" + personId, out _);

    /// <summary>记一次「连不上」。返回 true 表示这是从连得上变成连不上的那一刻（该记日志）。</summary>
    public bool ReportUnreachable() => Interlocked.Exchange(ref _unreachable, 1) == 0;

    /// <summary>记一次「连上了」。返回 true 表示这是恢复的那一刻。</summary>
    public bool ReportReachable() => Interlocked.Exchange(ref _unreachable, 0) == 1;
}

/// <summary>
/// 把名单库与员工库同步到人脸接收服务本机的特征库（docs/plans/2026-12-03-face-match-aws-self-hosted.md）。
/// 做法是<b>定期核对</b>，不是「写腾讯云时顺手再写一份」：每一轮都从数据库算出「此刻应该在库里的人」，
/// 和本机实际有的对一遍——多出来的删掉，缺的、照片变了的补上。新批准、撤回、到期、接收服务重启后特征库要重新确认，全走这一条路。
/// 业务口径：
/// - 名单库该有的人：条目生效中（Active）且还没到期、有参考照片；
/// - 员工库该有的人：登记有效（Active）且对应的同意没有撤回、有登记照；
/// - 每个人带一个由照片对象键算出的标签：本机的标签相同就跳过，不重传照片、不重算特征；
/// - <b>只有多出来的人全部删干净，才告诉接收服务「这个库已核对」</b>。这一步是为了保证撤回 / 到期的人不会继续被比对；
///   补人失败只是暂时少认一个人，会记 Error 并在下一轮重试，不因此让整个库不可用；
/// - 连不上接收服务、或接收服务的本地引擎没启用：这一轮什么都不做，下一轮再来；
/// - 没配 <c>FaceMatch:Local:BaseUrl</c> 与 <c>AdminKey</c> 时整个任务空转；
/// - 腾讯云那边的名单库 / 员工库照旧由原有流程维护，本任务不碰；
/// - 日志只有库名与计数，不含人员编号、对象键与图片。
/// </summary>
public sealed class FaceLocalLibrarySync(
    SqlSugarContext context,
    IFaceLocalLibraryClient client,
    IFaceMatchObjectStore objectStore,
    FaceLocalLibrarySyncState state,
    TimeProvider timeProvider,
    ILogger<FaceLocalLibrarySync> logger)
{
    /// <summary>与接收服务内部管理接口的上限一致：一个人最多传 8 张照片。</summary>
    internal const int MaxPhotosPerPerson = 8;

    private readonly ISqlSugarClient _db = context.Db;

    /// <summary>应该在某个库里的一个人。</summary>
    internal sealed record DesiredPerson(string PersonId, IReadOnlyList<string> PhotoKeys)
    {
        public string Tag { get; } = BuildTag(PhotoKeys);
    }

    /// <summary>
    /// 同步标签：照片对象键列表的哈希。照片增减、换过（续期重建、从抓拍追加登记照）标签就会变，本机那一份随之重建。
    /// </summary>
    internal static string BuildTag(IReadOnlyList<string> photoKeys)
        => "k" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', photoKeys))).AsSpan(0, 16));

    public async Task<FaceLocalLibrarySyncSummary> SyncOnceAsync(CancellationToken cancellationToken = default)
    {
        if (!client.IsConfigured)
        {
            return FaceLocalLibrarySyncSummary.NotRun;
        }

        var stored = 0;
        var removed = 0;
        var failed = 0;
        var marked = 0;
        try
        {
            // 关键逻辑：先把两个库「该有谁」都从数据库读出来，读失败就整轮放弃——绝不能因为没读到数据而把本机的人当成多余的删掉。
            var desiredByGroup = new (string GroupId, IReadOnlyList<DesiredPerson> Desired)[]
            {
                (FaceMatchRules.UnwelcomeGroupId, await LoadUnwelcomeAsync(cancellationToken)),
                (FaceMatchRules.StaffGroupId, await LoadStaffAsync(cancellationToken)),
            };

            foreach (var (groupId, desired) in desiredByGroup)
            {
                var result = await SyncGroupAsync(groupId, desired, cancellationToken);
                stored += result.Stored;
                removed += result.Removed;
                failed += result.Failed;
                marked += result.MarkedSynced ? 1 : 0;
            }
        }
        catch (FaceLocalLibraryException ex)
        {
            // 列不出本机现状（连不上 / 未授权 / 本地引擎没启用）：这一轮到此为止。只在刚出问题的那一轮记日志。
            if (state.ReportUnreachable())
            {
                logger.LogWarning("本地人脸特征库核对已暂停：接收服务不可用（{Code}），恢复后自动继续", ex.Code);
            }

            return new FaceLocalLibrarySyncSummary(true, stored, removed, failed + 1, marked);
        }

        if (state.ReportReachable())
        {
            logger.LogInformation("本地人脸特征库核对已恢复");
        }

        if (stored + removed + failed > 0)
        {
            logger.LogInformation(
                "本地人脸特征库核对完成: Stored={Stored}, Removed={Removed}, Failed={Failed}", stored, removed, failed);
        }

        return new FaceLocalLibrarySyncSummary(true, stored, removed, failed, marked);
    }

    private sealed record GroupResult(int Stored, int Removed, int Failed, bool MarkedSynced);

    private async Task<GroupResult> SyncGroupAsync(string groupId, IReadOnlyList<DesiredPerson> desired, CancellationToken cancellationToken)
    {
        // 列不出来会抛 FaceLocalLibraryException，由上层结束这一轮。
        var listing = await client.ListAsync(groupId, cancellationToken);
        var desiredById = desired.ToDictionary(static person => person.PersonId, StringComparer.Ordinal);
        var stored = 0;
        var removed = 0;
        var failed = 0;

        // 第一步：删掉本机多出来的人（已撤回 / 已到期 / 已撤回同意）。这一步全部成功才允许标记「已核对」。
        var allExtrasRemoved = true;
        foreach (var person in listing.Persons.Where(person => !desiredById.ContainsKey(person.PersonId)))
        {
            try
            {
                await client.DeletePersonAsync(groupId, person.PersonId, cancellationToken);
                state.Forget(groupId, person.PersonId);
                removed++;
            }
            catch (FaceLocalLibraryException ex)
            {
                allExtrasRemoved = false;
                failed++;
                logger.LogError("本地人脸特征库删人失败: Group={Group}, Code={Code}", groupId, ex.Code);
            }
        }

        // 第二步：补上缺的、照片变了的。标签相同的跳过。
        var existingTags = listing.Persons.ToDictionary(static person => person.PersonId, static person => person.Tag, StringComparer.Ordinal);
        foreach (var person in desired)
        {
            if (existingTags.TryGetValue(person.PersonId, out var tag) && tag == person.Tag)
            {
                continue;
            }

            if (state.IsRejected(groupId, person.PersonId, person.Tag))
            {
                // 这组照片上次已被判定没有可用人脸，照片没变就不再重试。
                continue;
            }

            try
            {
                var images = new List<byte[]>(person.PhotoKeys.Count);
                foreach (var key in person.PhotoKeys.Take(MaxPhotosPerPerson))
                {
                    images.Add(await objectStore.ReadAsync(key, FaceMatchRules.MaxImageBytes, cancellationToken));
                }

                var result = await client.PutPersonAsync(groupId, person.PersonId, person.Tag, images, cancellationToken);
                if (result.Stored)
                {
                    stored++;
                    if (result.RejectedPhotoIndexes.Count > 0)
                    {
                        logger.LogWarning(
                            "本地人脸特征库有照片不可用（其余照片已入库）: Group={Group}, Rejected={Rejected}, Photos={Photos}",
                            groupId, result.RejectedPhotoIndexes.Count, images.Count);
                    }
                }
                else
                {
                    // 一张可用的人脸都没有：本机不会存这个人，也就不会比对到。必须让人看见——这等于这条名单 / 这位员工在本地引擎下不生效。
                    state.MarkRejected(groupId, person.PersonId, person.Tag);
                    failed++;
                    logger.LogError(
                        "本地人脸特征库无法使用这个人的参考照片（没有可用的人脸），该人员在本地引擎下不生效: Group={Group}, Photos={Photos}",
                        groupId, images.Count);
                }
            }
            catch (Exception ex) when (ex is FaceLocalLibraryException or FaceMatchStoreException)
            {
                failed++;
                logger.LogError(
                    "本地人脸特征库补人失败，下一轮重试: Group={Group}, Error={Error}",
                    groupId,
                    ex is FaceLocalLibraryException local ? local.Code : "photo-" + ((FaceMatchStoreException)ex).Kind);
            }
        }

        if (!allExtrasRemoved)
        {
            return new GroupResult(stored, removed, failed, false);
        }

        // 每一轮都标记（幂等、很便宜）：接收服务重启后「已核对」会丢，靠这里补回来。
        await client.MarkSyncedAsync(groupId, cancellationToken);
        return new GroupResult(stored, removed, failed, true);
    }

    private async Task<IReadOnlyList<DesiredPerson>> LoadUnwelcomeAsync(CancellationToken cancellationToken)
    {
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        // 后台任务把到期条目改成 Expired 最多会晚约 10 分钟，所以这里自己再按到期时间挡一次。
        var rows = await _db.Queryable<FaceUnwelcomeEntry>()
            .Where(e => e.Status == FaceUnwelcomeEntryStatus.Active && e.ExpiresAtUtc > nowUtc)
            .Select(e => new { e.TencentPersonId, e.PhotoObjectKeysJson })
            .ToListAsync(cancellationToken);
        return ToDesired(rows.Select(static row => (row.TencentPersonId, row.PhotoObjectKeysJson)));
    }

    private async Task<IReadOnlyList<DesiredPerson>> LoadStaffAsync(CancellationToken cancellationToken)
    {
        var rows = await _db.Queryable<FaceEnrollment>()
            .Where(e => e.Status == FaceEnrollmentStatus.Active)
            .Select(e => new { e.TencentPersonId, e.PhotoObjectKeysJson, e.ConsentId })
            .ToListAsync(cancellationToken);
        if (rows.Count == 0)
        {
            return [];
        }

        // 同意已撤回但腾讯云那边还没删成功的登记会保持 Active（页面显示「待删除」）：这些人不该再出现在本机库里。
        var consentIds = rows.Select(static row => row.ConsentId).Distinct().ToList();
        var withdrawn = (await _db.Queryable<FaceConsentRecord>()
                .Where(c => consentIds.Contains(c.ConsentId) && c.WithdrawnAtUtc != null)
                .Select(c => c.ConsentId)
                .ToListAsync(cancellationToken))
            .ToHashSet(StringComparer.Ordinal);
        return ToDesired(rows
            .Where(row => !withdrawn.Contains(row.ConsentId))
            .Select(static row => (row.TencentPersonId, row.PhotoObjectKeysJson)));
    }

    private static IReadOnlyList<DesiredPerson> ToDesired(IEnumerable<(string PersonId, string? KeysJson)> rows)
    {
        var desired = new Dictionary<string, DesiredPerson>(StringComparer.Ordinal);
        foreach (var (personId, keysJson) in rows)
        {
            var keys = FaceMatchRules.ParseKeys(keysJson);
            // 没有编号或没有照片的行算不出特征，不算「该有的人」（本机若有同编号的旧数据会被当作多余删掉）。
            if (!string.IsNullOrWhiteSpace(personId) && keys.Count > 0)
            {
                desired[personId] = new DesiredPerson(personId, keys);
            }
        }

        return [.. desired.Values];
    }
}
