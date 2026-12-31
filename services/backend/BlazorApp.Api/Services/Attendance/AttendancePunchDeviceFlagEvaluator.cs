using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.Attendance;

/// <summary>
/// 打卡「共用设备」标记：防止有人登录同事账号替人打卡。
///
/// 判断思路：手机端登录时会把本机安装 ID（HardwareId）写进 UserLoginDeviceRecord，打卡时也会带同一个 ID。
/// 如果打卡当天（门店当地日期）同一台手机上用过 2 个及以上账号，这台手机当天的打卡都打上标记交给店长复核。
/// 「用过」＝当天登录过，或当天用它打过卡：员工登录一次后会话可长期保持，只看登录记录会漏掉
/// 「A 早就登录、今天先打自己的卡，再换 B 的账号打卡」的情形。
/// 只看当天：以前偶尔借同事手机登录过一次，不会让之后的打卡一直带标记。
/// 只标记、不拦截：共用手机、一个人两个账号仍会命中，因此结果仅作为「需要看一眼」的线索，不能当作违规结论。
/// </summary>
public static class AttendancePunchDeviceFlagEvaluator
{
    private const string AppLoginSource = "AppLogin";
    private const string DeviceLoginSource = "DeviceLogin";
    /// <summary>证据来自打卡记录而不是登录审计表；只用来区分证据来源，不会写进数据库。</summary>
    public const string PunchSource = "Punch";
    private const int QueryChunkSize = 500;

    /// <summary>规则只需要的设备使用证据字段（一次登录或一次打卡），避免把整行实体带进纯规则里。</summary>
    public readonly record struct DeviceUsageEvidence(
        string HardwareId,
        string? UserGuid,
        string Source,
        DateTime UsedAtUtc);

    /// <summary>
    /// 纯规则：返回打卡当天在该设备上用过的不同账号（打卡人自己排第一，其余按最近使用时间倒序）；
    /// 不足 2 个、没有设备 ID、或这是门店登记设备（设备登录）时返回 null，表示不标记。
    /// </summary>
    public static IReadOnlyList<string>? FindSharedAccounts(
        string? punchUserGuid,
        string? deviceId,
        DateTime punchTimeUtc,
        DateTime punchTimeLocal,
        IEnumerable<DeviceUsageEvidence> deviceUsages)
    {
        var hardwareId = deviceId?.Trim();
        if (string.IsNullOrWhiteSpace(hardwareId) || string.IsNullOrWhiteSpace(punchUserGuid))
        {
            return null;
        }

        // 登录时间只有 UTC，用这次打卡自带的时差换算成门店当地日期再比较：直接比 UTC 日期会把早班和晚班拆到两天。
        // 夏令时切换当天凌晨会有 1 小时误差，不影响营业时间内的打卡。
        var storeOffset = punchTimeLocal - punchTimeUtc;
        var punchDate = punchTimeLocal.Date;
        var punchUser = punchUserGuid.Trim();
        // 除打卡人之外的账号 → 当天最近一次使用时间（排序用）。
        var otherAccounts = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

        foreach (var usage in deviceUsages)
        {
            var usedDate = (usage.UsedAtUtc + storeOffset).Date;
            if (!string.Equals(usage.HardwareId?.Trim(), hardwareId, StringComparison.OrdinalIgnoreCase)
                || usedDate > punchDate)
            {
                continue;
            }

            // 门店登记设备（设备登录）本来就是多人共用，不是借账号，整台设备不标记。
            // 设备登录很少发生，所以不限当天：打卡当天或以前登录过一次就算。
            if (string.Equals(usage.Source, DeviceLoginSource, StringComparison.Ordinal))
            {
                return null;
            }

            if (usedDate == punchDate
                && usage.Source is AppLoginSource or PunchSource
                && !string.IsNullOrWhiteSpace(usage.UserGuid))
            {
                var account = usage.UserGuid.Trim();
                if (!string.Equals(account, punchUser, StringComparison.OrdinalIgnoreCase)
                    && (!otherAccounts.TryGetValue(account, out var latest) || usage.UsedAtUtc > latest))
                {
                    otherAccounts[account] = usage.UsedAtUtc;
                }
            }
        }

        return otherAccounts.Count == 0
            ? null
            : otherAccounts
                .OrderByDescending(item => item.Value)
                .ThenBy(item => item.Key, StringComparer.OrdinalIgnoreCase)
                .Select(item => item.Key)
                .Prepend(punchUser)
                .ToList();
    }

    /// <summary>
    /// 批量给打卡 DTO 填 <see cref="AttendancePunchDto.SharedDeviceAccountCount"/> 与
    /// <see cref="AttendancePunchDto.SharedDeviceAccounts"/>。
    /// 登录记录和打卡记录各查一次（按设备 ID 分批 IN 查询）；有打卡被标记时再查一次用户表补姓名。
    /// </summary>
    public static async Task PopulateAsync(
        ISqlSugarClient db,
        IReadOnlyCollection<AttendancePunchDto> punches)
    {
        var candidates = punches
            .Where(item => !string.IsNullOrWhiteSpace(item.DeviceId))
            .ToList();
        if (candidates.Count == 0)
        {
            return;
        }

        var hardwareIds = candidates
            .Select(item => item.DeviceId!.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        // 查询只按前后各放宽 1 天粗筛，保证覆盖打卡当天的整个门店当地日；是否同一天由 FindSharedAccounts 精确判断。
        var earliestStart = candidates.Min(item => item.PunchTimeUtc).AddDays(-1);
        var latestEnd = candidates.Max(item => item.PunchTimeUtc).AddDays(1);

        var evidence = new List<DeviceUsageEvidence>();
        foreach (var chunk in hardwareIds.Chunk(QueryChunkSize))
        {
            var ids = chunk.ToList();
            // 设备登录不限当天（见 FindSharedAccounts），所以时间条件用 OR 放行它。
            var logins = await db.Queryable<UserLoginDeviceRecord>()
                .Where(item => !item.IsDeleted
                    && item.HardwareId != null
                    && ids.Contains(item.HardwareId)
                    && item.LoginAtUtc <= latestEnd
                    && (item.LoginAtUtc >= earliestStart || item.LoginSource == DeviceLoginSource))
                .Select(item => new { item.HardwareId, item.UserGuid, item.LoginSource, item.LoginAtUtc })
                .ToListAsync();
            evidence.AddRange(logins.Select(row => new DeviceUsageEvidence(
                row.HardwareId!,
                row.UserGuid,
                row.LoginSource,
                row.LoginAtUtc)));

            // 打卡要从表里重新查，不能只看传进来的这批：页面按员工、状态或分店筛选时，同事的那条打卡不在列表里。
            var devicePunches = await db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted
                    && item.DeviceId != null
                    && ids.Contains(item.DeviceId)
                    && item.PunchTimeUtc >= earliestStart
                    && item.PunchTimeUtc <= latestEnd)
                .Select(item => new { item.DeviceId, item.UserGuid, item.PunchTimeUtc })
                .ToListAsync();
            evidence.AddRange(devicePunches.Select(row => new DeviceUsageEvidence(
                row.DeviceId!,
                row.UserGuid,
                PunchSource,
                row.PunchTimeUtc)));
        }

        var byDevice = evidence
            .GroupBy(item => item.HardwareId.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.ToList(), StringComparer.OrdinalIgnoreCase);

        foreach (var punch in candidates)
        {
            if (!byDevice.TryGetValue(punch.DeviceId!.Trim(), out var usages))
            {
                // 这台设备在时间范围内没有任何登录或打卡证据：不标记。
                continue;
            }

            var accounts = FindSharedAccounts(
                punch.UserGuid,
                punch.DeviceId,
                punch.PunchTimeUtc,
                punch.PunchTimeLocal,
                usages);
            punch.SharedDeviceAccountCount = accounts?.Count;
            punch.SharedDeviceAccounts = accounts?
                .Select(userGuid => new AttendanceSharedDeviceAccountDto { UserGuid = userGuid })
                .ToList();
        }

        // 标记先填好再补姓名：用户表查询出错时由调用方记日志，标记和账号数仍然保留。
        await PopulateAccountNamesAsync(
            db,
            candidates.SelectMany(item => item.SharedDeviceAccounts ?? []).ToList());
    }

    /// <summary>按 UserGuid 补账号姓名；已删除、已离职、其它分店的账号也要能认出是谁，所以不过滤状态和分店。</summary>
    private static async Task PopulateAccountNamesAsync(
        ISqlSugarClient db,
        IReadOnlyCollection<AttendanceSharedDeviceAccountDto> accounts)
    {
        var byUser = accounts.ToLookup(item => item.UserGuid, StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in byUser.Select(group => group.Key).Chunk(QueryChunkSize))
        {
            var ids = chunk.ToList();
            var users = await db.Queryable<User>()
                .Where(item => ids.Contains(item.UserGUID))
                .Select(item => new { item.UserGUID, item.Username, item.FullName, item.GivenName, item.Nickname })
                .ToListAsync();
            foreach (var user in users)
            {
                foreach (var account in byUser[user.UserGUID])
                {
                    // 全名口径与打卡列表的员工列一致：没填全名用登录名。
                    account.EmployeeName = string.IsNullOrWhiteSpace(user.FullName) ? user.Username : user.FullName.Trim();
                    account.EmployeeNickname = string.IsNullOrWhiteSpace(user.Nickname) ? null : user.Nickname.Trim();
                    account.EmployeeGivenName = string.IsNullOrWhiteSpace(user.GivenName) ? null : user.GivenName.Trim();
                }
            }
        }
    }
}
