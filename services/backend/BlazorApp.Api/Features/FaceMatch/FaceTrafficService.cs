using System.Globalization;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>
/// 客流统计与审计查询。统计只读计数桶（没有任何生物信息）：桶按整点 UTC 存，这里按门店时区归到本地营业日 / 小时，
/// 不依赖运行机器的时区。非管理员只能看自己所属门店；「唯一访客数」恒标注为估算。
/// </summary>
public sealed class FaceTrafficService(
    SqlSugarContext context,
    TimeProvider timeProvider
) : IFaceTrafficService
{
    public const int MaxRangeDays = 92;
    public const int DefaultDays = 7;
    public const int MaxAuditPageSize = 100;

    private readonly ISqlSugarClient _db = context.Db;

    public async Task<FaceTrafficDto> GetTrafficAsync(
        string storeCode, string? from, string? to, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var code = storeCode?.Trim();
        if (!BlazorApp.Api.Features.FaceCameras.FaceCameraRules.IsValidStoreCode(code))
        {
            throw FaceMatchErrors.Invalid("store", "请选择门店。");
        }

        var store = await FaceMatchStoreInfo.FindAsync(_db, code!, cancellationToken)
            ?? throw new FaceMatchException(404, "FACE_MATCH_STORE_NOT_FOUND", "门店不存在或已停用。");
        await EnsureStoreAccessAsync(actor, store.StoreCode, cancellationToken);

        var profile = await _db.Queryable<FaceStoreProfile>().FirstAsync(p => p.StoreCode == store.StoreCode, cancellationToken);
        var timeZoneId = FaceMatchRules.ResolveTimeZoneId(profile?.TimeZoneId, store.TimeZoneId, store.Address);
        var today = FaceMatchRules.LocalDate(timeProvider.GetUtcNow().UtcDateTime, timeZoneId);

        if (!FaceMatchRules.TryParseDate(to, out var toDate) || !FaceMatchRules.TryParseDate(from, out var fromDate))
        {
            throw FaceMatchErrors.Invalid("from", "日期必须是 yyyy-MM-dd 格式。");
        }

        var end = toDate ?? today;
        var start = fromDate ?? end.AddDays(-(DefaultDays - 1));
        if (start > end)
        {
            throw FaceMatchErrors.Invalid("from", "开始日期不能晚于结束日期。");
        }

        if ((end - start).TotalDays + 1 > MaxRangeDays)
        {
            throw FaceMatchErrors.Invalid("from", $"一次最多查询 {MaxRangeDays} 天。");
        }

        var startUtc = FaceMatchRules.LocalMidnightToUtc(start, timeZoneId);
        var endUtc = FaceMatchRules.LocalMidnightToUtc(end.AddDays(1), timeZoneId);
        var buckets = await _db.Queryable<FaceTrafficBucket>()
            .Where(b => b.StoreCode == store.StoreCode && b.BucketStartUtc >= startUtc && b.BucketStartUtc < endUtc)
            .ToListAsync(cancellationToken);

        var zone = FaceMatchRules.FindTimeZone(timeZoneId);
        var local = buckets
            .Select(b => (Local: TimeZoneInfo.ConvertTimeFromUtc(FaceMatchRules.AsUtc(b.BucketStartUtc), zone), Bucket: b))
            .ToList();

        var days = new List<FaceTrafficDayDto>();
        for (var day = start; day <= end; day = day.AddDays(1))
        {
            var date = day;
            days.Add(new FaceTrafficDayDto
            {
                Date = FaceMatchRules.FormatDate(date)!,
                Counts = Sum(local.Where(item => item.Local.Date == date).Select(item => item.Bucket)),
            });
        }

        var hours = new List<FaceTrafficHourDto>();
        if (start == end)
        {
            for (var hour = 0; hour < 24; hour++)
            {
                var h = hour;
                hours.Add(new FaceTrafficHourDto
                {
                    Hour = h,
                    Counts = Sum(local.Where(item => item.Local.Hour == h).Select(item => item.Bucket)),
                });
            }
        }

        return new FaceTrafficDto
        {
            StoreCode = store.StoreCode,
            StoreName = store.StoreName,
            TimeZoneId = timeZoneId,
            From = FaceMatchRules.FormatDate(start)!,
            To = FaceMatchRules.FormatDate(end)!,
            Days = days,
            Hours = hours,
            Total = Sum(buckets),
        };
    }

    /// <summary>总览允许的最早锚点日期：防止月 / 周回退时 DateTime 下溢成 500。</summary>
    private static readonly DateTime MinOverviewAnchor = new(2000, 1, 1);

    public async Task<FaceTrafficOverviewDto> GetOverviewAsync(
        string storeCode, string? period, string? anchor, FaceMatchActor actor, string? compare = null, bool includeSales = false,
        CancellationToken cancellationToken = default)
    {
        var code = storeCode?.Trim();
        if (!BlazorApp.Api.Features.FaceCameras.FaceCameraRules.IsValidStoreCode(code))
        {
            throw FaceMatchErrors.Invalid("store", "请选择门店。");
        }

        // period 缺省按 day；其余只认 day / week / month。
        var periodName = string.IsNullOrWhiteSpace(period) ? "day" : period.Trim().ToLowerInvariant();
        if (periodName is not ("day" or "week" or "month"))
        {
            throw FaceMatchErrors.Invalid("period", "统计周期必须是 day、week 或 month。");
        }

        // compare 缺省 = 上一个相邻周期。lastWeek 只改 day 的对照日（上周同一天）；week / month 的对照期不受影响。
        // 必须由客户端显式传：已安装的旧版 App 不传，且把对照日固定写成「昨天」，默认值一改它们就会标错。
        var compareName = compare?.Trim();
        var compareLastWeek = string.Equals(compareName, "lastWeek", StringComparison.OrdinalIgnoreCase);
        if (!string.IsNullOrEmpty(compareName) && !compareLastWeek)
        {
            throw FaceMatchErrors.Invalid("compare", "对照方式只支持 lastWeek。");
        }

        var store = await FaceMatchStoreInfo.FindAsync(_db, code!, cancellationToken)
            ?? throw new FaceMatchException(404, "FACE_MATCH_STORE_NOT_FOUND", "门店不存在或已停用。");
        await EnsureStoreAccessAsync(actor, store.StoreCode, cancellationToken);

        var profile = await _db.Queryable<FaceStoreProfile>().FirstAsync(p => p.StoreCode == store.StoreCode, cancellationToken);
        var timeZoneId = FaceMatchRules.ResolveTimeZoneId(profile?.TimeZoneId, store.TimeZoneId, store.Address);
        var zone = FaceMatchRules.FindTimeZone(timeZoneId);
        var nowLocal = TimeZoneInfo.ConvertTimeFromUtc(FaceMatchRules.AsUtc(timeProvider.GetUtcNow().UtcDateTime), zone);
        var today = nowLocal.Date;

        // anchor 缺省 = 门店本地今天；不能晚于今天（页面不能翻到未来）。
        if (!FaceMatchRules.TryParseDate(anchor, out var anchorDate))
        {
            throw FaceMatchErrors.Invalid("anchor", "日期必须是 yyyy-MM-dd 格式。");
        }

        var anchorDay = anchorDate ?? today;
        if (anchorDay > today)
        {
            throw FaceMatchErrors.Invalid("anchor", "不能查询未来的日期。");
        }

        if (anchorDay < MinOverviewAnchor)
        {
            throw FaceMatchErrors.Invalid("anchor", "日期过早，无法查询。");
        }

        var (from, to) = ResolveOverviewPeriod(periodName, anchorDay);
        var (prevFrom, prevTo) = periodName switch
        {
            "day" when compareLastWeek => (from.AddDays(-7), from.AddDays(-7)),
            "day" => (from.AddDays(-1), from.AddDays(-1)),
            "week" => (from.AddDays(-7), from.AddDays(-1)),
            // 上一整月：to 之前一天就是上月最后一天，再取其所在月。
            _ => ResolveOverviewPeriod("month", from.AddDays(-1)),
        };

        // 一次查询覆盖 [对照期开始, 当期结束 + 1 天)，再在内存里分到两段（两段合计 ≤ 62 天）。
        var startUtc = FaceMatchRules.LocalMidnightToUtc(prevFrom, timeZoneId);
        var endUtc = FaceMatchRules.LocalMidnightToUtc(to.AddDays(1), timeZoneId);
        var buckets = await _db.Queryable<FaceTrafficBucket>()
            .Where(b => b.StoreCode == store.StoreCode && b.BucketStartUtc >= startUtc && b.BucketStartUtc < endUtc)
            .ToListAsync(cancellationToken);

        // 与老接口同一做法：UTC 整点桶换算成门店本地时间后按本地日期 / 小时归并（夏令时结束日 02 点两个 UTC 小时落到同一小时）。
        var byDate = buckets
            .Select(b => (Local: TimeZoneInfo.ConvertTimeFromUtc(FaceMatchRules.AsUtc(b.BucketStartUtc), zone), Bucket: b))
            .GroupBy(item => item.Local.Date)
            .ToDictionary(group => group.Key, group => group.ToList());

        // 营业额：收银分时统计本身就是门店本地日期 + 小时（BranchCode = 门店编码），直接按同一组日期取，不做时区换算。
        // 没有营业额权限时不查、不返回（null），页面保持只看客流。
        var sales = includeSales
            ? await LoadOverviewSalesAsync(store.StoreCode, prevFrom, to, cancellationToken)
            : null;
        var isCurrent = from <= today && today <= to;
        var salesPublishedUtc = includeSales && isCurrent ? await LoadSalesPublishedAtUtcAsync(today, cancellationToken) : null;

        return new FaceTrafficOverviewDto
        {
            StoreCode = store.StoreCode,
            StoreName = store.StoreName,
            TimeZoneId = timeZoneId,
            Period = periodName,
            From = FaceMatchRules.FormatDate(from)!,
            To = FaceMatchRules.FormatDate(to)!,
            PrevFrom = FaceMatchRules.FormatDate(prevFrom)!,
            PrevTo = FaceMatchRules.FormatDate(prevTo)!,
            Today = FaceMatchRules.FormatDate(today)!,
            AsOfLocal = nowLocal.ToString("yyyy-MM-dd'T'HH:mm", CultureInfo.InvariantCulture),
            IsCurrent = isCurrent,
            CountingEnabled = profile?.Mode == FaceStoreMode.Match,
            TrafficDedupEnabled = profile?.TrafficDedupEnabled ?? false,
            SalesIncluded = sales is not null,
            SalesUpdatedLocal = salesPublishedUtc is DateTime published
                ? TimeZoneInfo.ConvertTimeFromUtc(published, zone).ToString("yyyy-MM-dd'T'HH:mm", CultureInfo.InvariantCulture)
                : null,
            Current = BuildOverviewSegment(byDate, sales, from, to, periodName, today),
            Previous = BuildOverviewSegment(byDate, sales, prevFrom, prevTo, periodName, today),
        };
    }

    /// <summary>收银分时统计的一行（只取页面需要的三列）。</summary>
    private sealed class OverviewSalesRow
    {
        public DateTime Date { get; set; }
        public int Hour { get; set; }
        public decimal TotalAmount { get; set; }
        public int? OrderCount { get; set; }
    }

    /// <summary>按本地日期 → 小时 → 营业额 / 客单数 取 [from, to] 的收银分时统计（同一小时多行时相加）。</summary>
    private async Task<Dictionary<DateTime, Dictionary<int, (decimal Amount, int Orders)>>> LoadOverviewSalesAsync(
        string storeCode, DateTime from, DateTime to, CancellationToken cancellationToken)
    {
        var endExclusive = to.AddDays(1);
        var rows = await _db.Queryable<HourlySalesStatistic>()
            .Where(s => s.BranchCode == storeCode && s.Date >= from && s.Date < endExclusive)
            .Select(s => new OverviewSalesRow { Date = s.Date, Hour = s.Hour, TotalAmount = s.TotalAmount, OrderCount = s.OrderCount })
            .ToListAsync(cancellationToken);

        var result = new Dictionary<DateTime, Dictionary<int, (decimal Amount, int Orders)>>();
        foreach (var row in rows)
        {
            if (row.Hour is < 0 or > 23)
            {
                continue;
            }

            if (!result.TryGetValue(row.Date.Date, out var hours))
            {
                hours = new Dictionary<int, (decimal Amount, int Orders)>();
                result[row.Date.Date] = hours;
            }

            (decimal Amount, int Orders) previous = hours.TryGetValue(row.Hour, out var existing) ? existing : (0m, 0);
            hours[row.Hour] = (previous.Amount + row.TotalAmount, previous.Orders + (row.OrderCount ?? 0));
        }

        return result;
    }

    /// <summary>
    /// 收银统计最近一次成功发布的时刻（UTC）：与报表中心 GetStatisticsFreshnessAsync 同一张状态表、同一个发布类型。
    /// 半点任务先写分时统计、再写发布记录，所以发布时刻之前结束的小时都已统计完整。只看最近一周（按类型 + 日期走索引）。
    /// </summary>
    private async Task<DateTime?> LoadSalesPublishedAtUtcAsync(DateTime today, CancellationToken cancellationToken)
    {
        var since = today.AddDays(-7);
        var latest = await _db.Queryable<SalesStatisticRefreshState>()
            .Where(state => state.StatisticType == SalesStatisticType.RevenueReportPublished
                && state.Status == SalesStatisticRefreshStatus.Fresh
                && state.CompletedAtUtc != null
                && state.Date >= since)
            .OrderByDescending(state => state.CompletedAtUtc)
            .FirstAsync(cancellationToken);
        return latest?.CompletedAtUtc is DateTime completed ? DateTime.SpecifyKind(completed, DateTimeKind.Utc) : null;
    }

    private static FaceTrafficOverviewSalesDto ToSalesDto(decimal amount, int orders) => new()
    {
        Amount = amount,
        OrderCount = orders,
    };

    private static FaceTrafficOverviewSalesDto SumSales(
        Dictionary<DateTime, Dictionary<int, (decimal Amount, int Orders)>> sales, DateTime date, int? hour = null)
    {
        if (!sales.TryGetValue(date, out var hours))
        {
            return ToSalesDto(0m, 0);
        }

        if (hour is int h)
        {
            return hours.TryGetValue(h, out var value) ? ToSalesDto(value.Amount, value.Orders) : ToSalesDto(0m, 0);
        }

        return ToSalesDto(hours.Values.Sum(v => v.Amount), hours.Values.Sum(v => v.Orders));
    }

    /// <summary>锚点所在周期的完整起止日：day 为当天；week 为周一到周日；month 为 1 日到月末。</summary>
    private static (DateTime From, DateTime To) ResolveOverviewPeriod(string period, DateTime anchor)
    {
        switch (period)
        {
            case "week":
                var monday = anchor.AddDays(-(((int)anchor.DayOfWeek + 6) % 7));
                return (monday, monday.AddDays(6));
            case "month":
                var first = new DateTime(anchor.Year, anchor.Month, 1);
                return (first, first.AddMonths(1).AddDays(-1));
            default:
                return (anchor, anchor);
        }
    }

    private static FaceTrafficOverviewSegmentDto BuildOverviewSegment(
        Dictionary<DateTime, List<(DateTime Local, FaceTrafficBucket Bucket)>> byDate,
        Dictionary<DateTime, Dictionary<int, (decimal Amount, int Orders)>>? sales,
        DateTime from, DateTime to, string period, DateTime today)
    {
        var days = new List<FaceTrafficOverviewDayDto>();
        var all = new List<FaceTrafficBucket>();
        // 参与分小时汇总的日子：day 周期取该日（进行中也算，只要有抓拍）；week / month 只取「已完整结束且有抓拍」的日子，
        // 这样客户端用 总和 / HourlyDays 得到的日均不会被今天未走完的小时拉低。
        var hourlyDates = new List<DateTime>();

        for (var day = from; day <= to; day = day.AddDays(1))
        {
            var items = byDate.TryGetValue(day, out var found) ? found : [];
            var dayBuckets = items.Select(item => item.Bucket).ToList();
            all.AddRange(dayBuckets);
            days.Add(new FaceTrafficOverviewDayDto
            {
                Date = FaceMatchRules.FormatDate(day)!,
                Counts = SumOverview(dayBuckets),
                Sales = sales is null ? null : SumSales(sales, day),
            });

            var hasCapture = dayBuckets.Any(b => b.CaptureCount > 0);
            if (hasCapture && (period == "day" || day < today))
            {
                hourlyDates.Add(day);
            }
        }

        var hourItems = hourlyDates.SelectMany(date => byDate[date]).ToList();
        var hours = new List<FaceTrafficOverviewHourDto>();
        for (var hour = 0; hour < 24; hour++)
        {
            var h = hour;
            hours.Add(new FaceTrafficOverviewHourDto
            {
                Hour = h,
                Counts = SumOverview(hourItems.Where(item => item.Local.Hour == h).Select(item => item.Bucket)),
                // 分小时营业额只给 day：周 / 月页面只用每日营业额，不画各时段平均营业额。
                Sales = sales is not null && period == "day" ? SumSales(sales, from, h) : null,
            });
        }

        return new FaceTrafficOverviewSegmentDto
        {
            Days = days,
            Hours = hours,
            Total = SumOverview(all),
            SalesTotal = sales is null
                ? null
                : ToSalesDto(days.Sum(day => day.Sales!.Amount), days.Sum(day => day.Sales!.OrderCount)),
            HourlyDays = hourlyDates.Count,
        };
    }

    /// <summary>先按桶累加，再对聚合后的数值算进店人次（与 FaceTrafficHourly.VisitCount 同口径，不对每个桶先取 0 再相加）。</summary>
    private static FaceTrafficOverviewCountsDto SumOverview(IEnumerable<FaceTrafficBucket> buckets)
    {
        long capture = 0, staff = 0, unique = 0, repeat = 0, low = 0, failure = 0;
        foreach (var b in buckets)
        {
            capture += b.CaptureCount;
            staff += b.StaffMatchCount;
            unique += b.UniqueVisitorCount;
            repeat += b.RepeatCount;
            low += b.LowQualityCount;
            failure += b.ApiFailureCount;
        }

        return new FaceTrafficOverviewCountsDto
        {
            VisitCount = Clamp(Math.Max(0, capture - staff - low - failure)),
            CaptureCount = Clamp(capture),
            StaffMatchCount = Clamp(staff),
            UniqueVisitorCount = Clamp(unique),
            RepeatCount = Clamp(repeat),
            LowQualityCount = Clamp(low),
            ApiFailureCount = Clamp(failure),
        };
    }

    public async Task<FaceMatchPageDto<FaceAuditItemDto>> ListAuditAsync(
        string? storeCode, string? action, DateTime? fromUtc, DateTime? toUtc, int page, int pageSize,
        CancellationToken cancellationToken = default)
    {
        var size = Math.Clamp(pageSize <= 0 ? 20 : pageSize, 1, MaxAuditPageSize);
        var number = Math.Max(1, page);
        var code = string.IsNullOrWhiteSpace(storeCode) ? null : storeCode.Trim();
        var act = string.IsNullOrWhiteSpace(action) ? null : action.Trim();
        var fromValue = fromUtc.HasValue ? FaceMatchRules.AsUtc(fromUtc.Value.ToUniversalTime()) : DateTime.MinValue;
        var toValue = toUtc.HasValue ? FaceMatchRules.AsUtc(toUtc.Value.ToUniversalTime()) : DateTime.MaxValue;

        var rows = await _db.Queryable<FaceAuditLog>()
            .WhereIF(code != null, a => a.StoreCode == code)
            .WhereIF(act != null, a => a.Action == act)
            .WhereIF(fromUtc.HasValue, a => a.AtUtc >= fromValue)
            .WhereIF(toUtc.HasValue, a => a.AtUtc < toValue)
            .OrderBy(a => a.AuditId, OrderByType.Desc)
            .Skip((number - 1) * size)
            .Take(size + 1)
            .ToListAsync(cancellationToken);

        return new FaceMatchPageDto<FaceAuditItemDto>
        {
            Items = rows.Take(size).Select(a => new FaceAuditItemDto
            {
                AuditId = a.AuditId,
                AtUtc = FaceMatchRules.AsUtc(a.AtUtc),
                ActorId = a.ActorId,
                ActorName = a.ActorName,
                Action = a.Action,
                StoreCode = a.StoreCode,
                TargetRef = a.TargetRef,
                Result = a.Result,
            }).ToList(),
            Page = number,
            PageSize = size,
            HasMore = rows.Count > size,
        };
    }

    private async Task EnsureStoreAccessAsync(FaceMatchActor actor, string storeCode, CancellationToken cancellationToken)
    {
        if (actor.IsAdmin)
        {
            return;
        }

        var linked = await _db.Queryable<UserStore>()
            .InnerJoin<Store>((link, store) => link.StoreGUID == store.StoreGUID)
            .Where((link, store) => link.UserGUID == actor.Id && !link.IsDeleted && !store.IsDeleted && store.StoreCode == storeCode)
            .AnyAsync(cancellationToken);
        if (!linked)
        {
            throw new FaceMatchException(403, "FACE_MATCH_STORE_FORBIDDEN", "没有权限查看该门店的客流统计。");
        }
    }

    private static FaceTrafficCountsDto Sum(IEnumerable<FaceTrafficBucket> buckets)
    {
        long capture = 0, staff = 0, unique = 0, repeat = 0, low = 0, failure = 0;
        foreach (var b in buckets)
        {
            capture += b.CaptureCount;
            staff += b.StaffMatchCount;
            unique += b.UniqueVisitorCount;
            repeat += b.RepeatCount;
            low += b.LowQualityCount;
            failure += b.ApiFailureCount;
        }

        return new FaceTrafficCountsDto
        {
            CaptureCount = Clamp(capture),
            StaffMatchCount = Clamp(staff),
            UniqueVisitorCount = Clamp(unique),
            RepeatCount = Clamp(repeat),
            LowQualityCount = Clamp(low),
            ApiFailureCount = Clamp(failure),
        };
    }

    private static int Clamp(long value) => (int)Math.Min(value, int.MaxValue);
}
