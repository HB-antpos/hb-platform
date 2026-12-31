using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.Attendance;

/// <summary>工资表的工时档位：平日 / 周六 / 周日 / 公假四档按实际工时计；带薪假（病假、年假、带薪公假、年假发放）单列一档。</summary>
public enum PayrollBucket
{
    Weekday,
    Saturday,
    Sunday,
    PublicHoliday,
    Leave,
}

/// <summary>一个已闭合（或系统自动闭合）的打卡段，时间为门店本地墙钟。</summary>
public sealed record PayrollSegment(DateTime StartLocal, DateTime EndLocal, bool IsSystemAutoClockOut = false);

/// <summary>某个排班当天的计薪输入。</summary>
public sealed record PayrollDayInput(
    DateTime ScheduleStartLocal,
    DateTime ScheduleEndLocal,
    IReadOnlyList<PayrollSegment> Segments,
    int EffectiveMealBreakCount,
    int ApprovedOvertimeMinutes = 0,
    int ApprovedMealAddBackMinutes = 0);

/// <summary>当天计薪结果（分钟）。</summary>
public sealed record PayrollDayResult(
    int WorkedMinutes,
    int InScheduleMinutes,
    int MealDeductionMinutes,
    int MealAddBackMinutes,
    int OvertimeMinutes,
    int PaidMinutes,
    int EarlyOutsideMinutes)
{
    /// <summary>落在排班时段外的实际分钟（早到 + 晚走），不计薪。</summary>
    public int OutsideScheduleMinutes => WorkedMinutes - InScheduleMinutes;

    /// <summary>晚走分钟：用合计减早到得出，两项相加一定等于合计（分别取整可能差 1 分钟）。</summary>
    public int LateOutsideMinutes => OutsideScheduleMinutes - EarlyOutsideMinutes;
}

/// <summary>某天、某档的计薪工时（分钟），工资按这一天有效的时薪记录定价。</summary>
public sealed record PayrollWorkItem(DateTime Date, PayrollBucket Bucket, int Minutes);

/// <summary>带薪假工时（小时，已是十进制）；Date 用来挑当天有效的时薪记录。</summary>
public sealed record PayrollLeaveItem(DateTime Date, decimal Hours);

/// <summary>工资计算用的时薪记录（EmployeePayRate 的纯数据投影）。</summary>
public sealed record PayrollRate(
    string RateKey,
    DateTime EffectiveFrom,
    string PayMode,
    decimal FixedTransferHoursPerWeek,
    decimal? TransferWeekdayRate,
    decimal? TransferSaturdayRate,
    decimal? TransferSundayRate,
    decimal? TransferPublicHolidayRate,
    decimal? CashRate,
    decimal CashAllowancePerPeriod,
    decimal? MinimumRate)
{
    public static PayrollRate From(EmployeePayRate item) => new(
        item.RateGuid,
        item.EffectiveFrom.Date,
        item.PayMode,
        item.FixedTransferHoursPerWeek,
        item.TransferWeekdayRate,
        item.TransferSaturdayRate,
        item.TransferSundayRate,
        item.TransferPublicHolidayRate,
        item.CashRate,
        item.CashAllowancePerPeriod,
        item.MinimumRate);
}

public sealed class PayrollPayInput
{
    public DateTime PeriodStart { get; init; }
    public int Weeks { get; init; } = 1;
    public IReadOnlyList<PayrollRate> Rates { get; init; } = Array.Empty<PayrollRate>();
    public IReadOnlyList<PayrollWorkItem> WorkItems { get; init; } = Array.Empty<PayrollWorkItem>();
    public IReadOnlyList<PayrollLeaveItem> LeaveItems { get; init; } = Array.Empty<PayrollLeaveItem>();

    /// <summary>
    /// 手填的「公假」现金金额：**覆盖**该档的系统现金金额（现金工时 × 现金时薪），不是叠加；null = 不覆盖。
    /// 只在该档确实有现金工时时生效（工时已全部在转账里的档位没有现金部分，忽略并给出 CASH_OVERRIDE_IGNORED 警告）。
    /// </summary>
    public decimal? PublicHolidayCashOverride { get; init; }

    /// <summary>手填的「带薪假」现金金额，规则同 <see cref="PublicHolidayCashOverride"/>。</summary>
    public decimal? LeaveCashOverride { get; init; }
}

/// <summary>按档位汇总的小时数（转账 / 现金桶用同一形状）。</summary>
public sealed class PayrollBucketHours
{
    public decimal Weekday { get; set; }
    public decimal Saturday { get; set; }
    public decimal Sunday { get; set; }
    public decimal PublicHoliday { get; set; }
    public decimal Leave { get; set; }

    public decimal Total => Weekday + Saturday + Sunday + PublicHoliday + Leave;

    internal void Add(PayrollBucket bucket, decimal hours)
    {
        switch (bucket)
        {
            case PayrollBucket.Weekday: Weekday += hours; break;
            case PayrollBucket.Saturday: Saturday += hours; break;
            case PayrollBucket.Sunday: Sunday += hours; break;
            case PayrollBucket.PublicHoliday: PublicHoliday += hours; break;
            default: Leave += hours; break;
        }
    }
}

public sealed class PayrollPayResult
{
    /// <summary>本期主记录（期末当天有效的那条）决定发放方式、固定转账工时和补贴；没有任何记录时为 null。</summary>
    public string? PayMode { get; init; }
    public decimal FixedTransferHoursPerWeek { get; init; }
    public decimal TransferCapacityHours { get; init; }
    public PayrollBucketHours Hours { get; init; } = new();
    public PayrollBucketHours TransferHours { get; init; } = new();
    public PayrollBucketHours CashHours { get; init; } = new();
    public decimal TransferAmount { get; init; }
    /// <summary>现金金额（含手填覆盖，不含补贴）。</summary>
    public decimal CashAmount { get; init; }
    /// <summary>「公假」档的系统现金金额（现金工时 × 现金时薪，不含手填）；展示与留痕用。</summary>
    public decimal PublicHolidayCashSystemAmount { get; init; }
    /// <summary>「带薪假」档的系统现金金额，规则同上。</summary>
    public decimal LeaveCashSystemAmount { get; init; }
    /// <summary>「公假」档的手填金额是否已生效（有手填且该档有现金工时）。</summary>
    public bool PublicHolidayCashOverridden { get; init; }
    /// <summary>「带薪假」档的手填金额是否已生效。</summary>
    public bool LeaveCashOverridden { get; init; }
    /// <summary>现金单一时薪（主记录）；仅展示，计算按每天有效记录。</summary>
    public decimal? CashRate { get; init; }
    public decimal Allowance { get; init; }
    public decimal GrossPay { get; init; }
    public List<string> Warnings { get; init; } = new();
}

/// <summary>
/// 工时统计与工资的纯计算（规格 docs/plans/2026-10-21-attendance-payroll-leave.md 第 0.2、3 节，后端为准）：
/// - 当天计薪分钟 = Σ 已闭合段与排班窗口的重叠 + 已批准加班 − 扣餐 + 已批准加回；系统自动下班段不计；
/// - 扣餐 = max(0, min(排班有效次数, ⌊实际工时 / 4h⌋) − 段间满 30 分钟空档数) × 30；
/// - 小时 = round(分钟 / 60, 2)，金额 = round(小时 × 时薪, 2)，逐档相加，一律四舍五入（AwayFromZero）；
/// - 周末、公假按实际工时不乘系数，转账时薪分四档，带薪假用平日转账时薪；现金时薪只有一个价；
/// - 转账 + 现金：转账容量 = 固定工时/周 × 周数，按 周日 → 周六 → 带薪假 → 公假 → 平日 依次装入，剩下的 × 现金时薪，再 ± 补贴；
///   2026-11-23 起的周期，公假上班先装且整档进转账（可超出限额、按公假倍率价、不落现金），见 <see cref="IsPublicHolidayTransferOnly"/>。
/// 不读数据库，所有输入由服务层准备好。
/// </summary>
public static class PayrollCalculator
{
    public const string PayModeTransfer = "Transfer";
    public const string PayModeCash = "Cash";
    public const string PayModeMixed = "Mixed";

    /// <summary>年假（休息 / 发放）每个工作日记 8 h（10-26 定）。</summary>
    public const int AnnualLeaveHoursPerWorkday = 8;

    public const string WarningNoRate = "NO_RATE";
    public const string WarningMissingTransferRate = "MISSING_TRANSFER_RATE";
    public const string WarningMissingCashRate = "MISSING_CASH_RATE";
    public const string WarningBelowMinimumRate = "BELOW_MINIMUM_RATE";
    /// <summary>有手填的公假 / 带薪假现金金额，但该档已没有现金工时（例如工时后来改过），手填值不生效。</summary>
    public const string WarningCashOverrideIgnored = "CASH_OVERRIDE_IGNORED";

    /// <summary>转账装填顺序（10-26 定）。</summary>
    public static readonly IReadOnlyList<PayrollBucket> TransferFillOrder = new[]
    {
        PayrollBucket.Sunday,
        PayrollBucket.Saturday,
        PayrollBucket.Leave,
        PayrollBucket.PublicHoliday,
        PayrollBucket.Weekday,
    };

    /// <summary>
    /// 「公假上班一律走转账」新规则的生效周期（2026-11-23 定）：周期起始日不早于这一天才生效，更早的周期（含已提交的）保持旧算法，
    /// 否则工资表是每次打开实时重算的，历史周期的数字会被悄悄改掉。
    /// </summary>
    public static readonly DateTime PublicHolidayTransferOnlyFrom = new(2026, 11, 23);

    /// <summary>
    /// 这个周期、这种发放方式下，公假上班工时是否「先占转账限额并全部进转账、按公假倍率价付，不落现金」。
    /// 只有「转账 + 现金」才有意义：全转账本来就全进转账；全现金没有公假价（保存时存空），公假工时仍按现金时薪付，不变。
    /// 工资表（<see cref="CalculatePay"/>）与 MYOB 推送规划器必须用同一个判断，两边转账总工时才一致。
    /// </summary>
    public static bool IsPublicHolidayTransferOnly(string? payMode, DateTime periodStart) =>
        payMode == PayModeMixed && periodStart.Date >= PublicHolidayTransferOnlyFrom;

    public static bool IsValidPayMode(string? payMode) =>
        payMode is PayModeTransfer or PayModeCash or PayModeMixed;

    /// <summary>分钟 → 十进制小时，最多 2 位小数（7:59 → 7.98）。</summary>
    public static decimal RoundHours(int minutes) =>
        Math.Round(minutes / 60m, 2, MidpointRounding.AwayFromZero);

    public static decimal Round2(decimal value) =>
        Math.Round(value, 2, MidpointRounding.AwayFromZero);

    /// <summary>档位：公假优先，其次按门店本地日期的星期。</summary>
    public static PayrollBucket ResolveTier(DateTime workDate, bool isPublicHoliday) =>
        isPublicHoliday
            ? PayrollBucket.PublicHoliday
            : workDate.DayOfWeek switch
            {
                DayOfWeek.Saturday => PayrollBucket.Saturday,
                DayOfWeek.Sunday => PayrollBucket.Sunday,
                _ => PayrollBucket.Weekday,
            };

    /// <summary>区间内（含首尾）周一至周五且不是公共假期的天数。</summary>
    public static int CountLeaveWorkdays(DateTime startDate, DateTime endDate, ISet<DateTime> publicHolidays)
    {
        var count = 0;
        for (var day = startDate.Date; day <= endDate.Date; day = day.AddDays(1))
        {
            if (day.DayOfWeek is not DayOfWeek.Saturday and not DayOfWeek.Sunday
                && !publicHolidays.Contains(day))
            {
                count++;
            }
        }
        return count;
    }

    /// <summary>年假休息 / 发放的申请工时 = 区间内工作日（排除公假）× 8 h。</summary>
    public static decimal AnnualLeaveRequestedHours(DateTime startDate, DateTime endDate, ISet<DateTime> publicHolidays) =>
        CountLeaveWorkdays(startDate, endDate, publicHolidays) * AnnualLeaveHoursPerWorkday;

    /// <summary>
    /// 把带薪年假的「合计小时数」摊到区间内的每个工作日（周末 / 公共假期为 0，不出现在结果里）。
    /// - 合计为空（旧数据没记）：每个工作日 8 h，与改造前一致；
    /// - 否则平均摊，每天向下取到 2 位小数，余数全部补到最后一个工作日，保证各天相加正好等于合计
    ///   （老数据合计 = 工作日 × 8，摊出来仍是每天 8，历史工资不变）。
    /// 工资表与 MYOB 推送都按这里摊出的每天小时数走，所以摊算必须只有这一处实现。
    /// </summary>
    public static IReadOnlyDictionary<DateTime, decimal> SpreadAnnualLeaveHours(
        DateTime startDate, DateTime endDate, ISet<DateTime> publicHolidays, decimal? totalHours)
    {
        var workdays = new List<DateTime>();
        for (var day = startDate.Date; day <= endDate.Date; day = day.AddDays(1))
        {
            if (day.DayOfWeek is not DayOfWeek.Saturday and not DayOfWeek.Sunday && !publicHolidays.Contains(day))
            {
                workdays.Add(day);
            }
        }
        var result = new Dictionary<DateTime, decimal>();
        if (workdays.Count == 0)
        {
            return result;
        }
        if (totalHours is not { } total)
        {
            foreach (var day in workdays)
            {
                result[day] = AnnualLeaveHoursPerWorkday;
            }
            return result;
        }
        var perDay = Math.Floor(total / workdays.Count * 100m) / 100m;
        var allocated = 0m;
        for (var index = 0; index < workdays.Count; index++)
        {
            var isLast = index == workdays.Count - 1;
            var hours = isLast ? Round2(total - allocated) : perDay;
            result[workdays[index]] = hours;
            allocated += hours;
        }
        return result;
    }

    /// <summary>当天计薪分钟。PaidMinutes（排班 DTO 上的旧字段）的含义不变，这里是工资口径的独立计算。</summary>
    public static PayrollDayResult CalculateDay(PayrollDayInput input)
    {
        var segments = input.Segments.OrderBy(item => item.StartLocal).ToList();
        var worked = 0;
        var inSchedule = 0;
        var early = 0;
        foreach (var segment in segments)
        {
            // 午夜自动下班段的 24:00 不是真实下班时间：既不算实际工时，也不算排班内工时。
            if (segment.IsSystemAutoClockOut || segment.EndLocal <= segment.StartLocal)
            {
                continue;
            }
            worked += RoundMinutes(segment.EndLocal - segment.StartLocal);
            var overlapStart = segment.StartLocal > input.ScheduleStartLocal ? segment.StartLocal : input.ScheduleStartLocal;
            var overlapEnd = segment.EndLocal < input.ScheduleEndLocal ? segment.EndLocal : input.ScheduleEndLocal;
            if (overlapEnd > overlapStart)
            {
                inSchedule += RoundMinutes(overlapEnd - overlapStart);
            }
            // 早到：这一段落在排班开始之前的部分（整段都在开始之前时就是整段）。
            var earlyEnd = segment.EndLocal < input.ScheduleStartLocal ? segment.EndLocal : input.ScheduleStartLocal;
            if (earlyEnd > segment.StartLocal)
            {
                early += RoundMinutes(earlyEnd - segment.StartLocal);
            }
        }

        var gaps = 0;
        for (var index = 1; index < segments.Count; index++)
        {
            if ((segments[index].StartLocal - segments[index - 1].EndLocal).TotalMinutes
                >= AttendanceMealBreakRules.QualifyingGapMinutes)
            {
                gaps++;
            }
        }

        var deduction = AttendanceMealBreakRules.DeductionMinutes(input.EffectiveMealBreakCount, worked, gaps);
        // 加回不能超过扣除（与 ApplyMealPayFields 同口径）。
        var addBack = Math.Clamp(input.ApprovedMealAddBackMinutes, 0, deduction);
        var overtime = Math.Max(0, input.ApprovedOvertimeMinutes);
        var paid = Math.Max(0, inSchedule + overtime - deduction + addBack);
        // 各段分别取整，早到最多等于排班外合计，避免晚走出现负数。
        early = Math.Clamp(early, 0, worked - inSchedule);
        return new PayrollDayResult(worked, inSchedule, deduction, addBack, overtime, paid, early);
    }

    /// <summary>当天时薪记录：生效日期不晚于该天的最新一条。</summary>
    public static PayrollRate? ResolveRate(IReadOnlyList<PayrollRate> rates, DateTime date) =>
        rates
            .Where(item => item.EffectiveFrom.Date <= date.Date)
            .OrderByDescending(item => item.EffectiveFrom)
            .FirstOrDefault();

    public static PayrollPayResult CalculatePay(PayrollPayInput input)
    {
        var weeks = Math.Max(1, input.Weeks);
        var periodEnd = input.PeriodStart.Date.AddDays(weeks * 7 - 1);
        var warnings = new List<string>();
        // 主记录：期末当天有效的那条；没有时退到本期内最早生效的那条（期中才开始有时薪）。
        var primary = ResolveRate(input.Rates, periodEnd)
            ?? input.Rates.OrderBy(item => item.EffectiveFrom).FirstOrDefault();

        // 按 (档位, 当天有效时薪记录) 分组：同一组先合计再舍到 2 位小数。只有一条时薪记录时与样例逐档口径完全一致。
        var groups = new Dictionary<(PayrollBucket Bucket, string RateKey), PayrollGroup>();
        foreach (var item in input.WorkItems.Where(item => item.Minutes > 0))
        {
            var rate = ResolveRate(input.Rates, item.Date);
            var group = GetGroup(groups, item.Bucket, rate);
            group.Minutes += item.Minutes;
        }
        foreach (var item in input.LeaveItems.Where(item => item.Hours > 0))
        {
            var rate = ResolveRate(input.Rates, item.Date);
            var group = GetGroup(groups, PayrollBucket.Leave, rate);
            group.LeaveHours += item.Hours;
        }
        foreach (var group in groups.Values)
        {
            group.Hours = group.Bucket == PayrollBucket.Leave
                ? Round2(group.LeaveHours) + RoundHours(group.Minutes)
                : RoundHours(group.Minutes);
        }

        var hours = new PayrollBucketHours();
        foreach (var group in groups.Values)
        {
            hours.Add(group.Bucket, group.Hours);
        }

        if (primary == null)
        {
            if (groups.Count > 0)
            {
                warnings.Add(WarningNoRate);
            }
            return new PayrollPayResult
            {
                Hours = hours,
                CashHours = new PayrollBucketHours(),
                TransferHours = new PayrollBucketHours(),
                Warnings = warnings,
            };
        }

        if (groups.Values.Any(item => item.Rate == null))
        {
            warnings.Add(WarningNoRate);
        }

        var payMode = IsValidPayMode(primary.PayMode) ? primary.PayMode : PayModeTransfer;
        var capacity = payMode switch
        {
            PayModeTransfer => decimal.MaxValue,
            PayModeCash => 0m,
            _ => Round2(Math.Max(0, primary.FixedTransferHoursPerWeek) * weeks),
        };

        var left = capacity;
        var transferHours = new PayrollBucketHours();
        var cashHours = new PayrollBucketHours();
        var transferAmount = 0m;
        // 现金工时按（档位，时薪记录）记下来：先全部记录，装填结束后再决定哪些档位被手填金额覆盖。
        var cashByBucketAndRate = new Dictionary<(PayrollBucket Bucket, string RateKey), (PayrollRate? Rate, decimal Hours)>();
        // 新规则（见 IsPublicHolidayTransferOnly）：公假上班先装、整档进转账（按公假倍率价），装完仍占用转账限额，
        // 其余档位按原顺序装剩下的额度；公假超过限额时额度记为 0，其它档位全部落现金，但公假本身一分钱现金都没有。
        var publicHolidayFirst = IsPublicHolidayTransferOnly(payMode, input.PeriodStart);
        var fillOrder = publicHolidayFirst
            ? TransferFillOrder.Where(item => item == PayrollBucket.PublicHoliday)
                .Concat(TransferFillOrder.Where(item => item != PayrollBucket.PublicHoliday))
                .ToList()
            : TransferFillOrder;
        foreach (var bucket in fillOrder)
        {
            // 同一档内按时薪记录的生效先后装入（多条记录时早的先进转账）。
            foreach (var group in groups.Values
                .Where(item => item.Bucket == bucket)
                .OrderBy(item => item.Rate?.EffectiveFrom ?? DateTime.MaxValue))
            {
                var forcedTransfer = publicHolidayFirst && bucket == PayrollBucket.PublicHoliday;
                var take = forcedTransfer ? group.Hours : Round2(Math.Min(group.Hours, Math.Max(0, left)));
                var cash = Round2(group.Hours - take);
                // 强制转账的公假可以超出限额：剩余额度最低扣到 0，不能变成负数去影响后面的档位。
                left = forcedTransfer ? Math.Max(0m, left - take) : left - take;
                transferHours.Add(bucket, take);
                cashHours.Add(bucket, cash);
                if (take > 0)
                {
                    var rate = ResolveTransferRate(group.Rate, bucket);
                    if (rate == null)
                    {
                        AddWarning(warnings, group.Rate == null ? WarningNoRate : WarningMissingTransferRate);
                    }
                    else
                    {
                        transferAmount += Round2(take * rate.Value);
                    }
                }
                if (cash > 0)
                {
                    // 同一（档位，时薪记录）只会出现一个分组，直接记录即可。
                    cashByBucketAndRate[(bucket, group.RateKey)] = (group.Rate, cash);
                }
            }
        }

        // 手填的公假 / 带薪假现金金额：只在该档确实有现金工时时生效；否则忽略并提示（例如工时后来改成全在转账里）。
        var publicHolidayOverridden = input.PublicHolidayCashOverride.HasValue && cashHours.PublicHoliday > 0;
        var leaveOverridden = input.LeaveCashOverride.HasValue && cashHours.Leave > 0;
        if ((input.PublicHolidayCashOverride.HasValue && !publicHolidayOverridden)
            || (input.LeaveCashOverride.HasValue && !leaveOverridden))
        {
            AddWarning(warnings, WarningCashOverrideIgnored);
        }

        // 现金单一时薪：同一条时薪记录下的现金工时先合计（舍 2 位）再乘现金时薪。被手填覆盖的档位不参与这里的合计，
        // 它的金额改由手填值给出；没有手填时所有档位都进来，结果与引入手填前完全一致。
        var cashHoursByRate = new Dictionary<string, (PayrollRate? Rate, decimal Hours)>();
        var publicHolidaySystemAmount = 0m;
        var leaveSystemAmount = 0m;
        foreach (var ((bucket, key), (rate, groupHours)) in cashByBucketAndRate)
        {
            // 「系统值」= 该档自己的现金工时 × 现金时薪（展示 / 留痕用）；没有现金时薪就是 0，缺时薪的警告由下面的合计统一给出。
            if (bucket is PayrollBucket.PublicHoliday or PayrollBucket.Leave && rate?.CashRate is { } bucketRate)
            {
                var bucketAmount = Round2(Round2(groupHours) * bucketRate);
                if (bucket == PayrollBucket.PublicHoliday) publicHolidaySystemAmount += bucketAmount;
                else leaveSystemAmount += bucketAmount;
            }

            var overridden = bucket == PayrollBucket.PublicHoliday ? publicHolidayOverridden
                : bucket == PayrollBucket.Leave && leaveOverridden;
            if (overridden)
            {
                continue;
            }
            var existingHours = cashHoursByRate.TryGetValue(key, out var existing) ? existing.Hours : 0m;
            cashHoursByRate[key] = (rate, existingHours + groupHours);
        }

        var cashAmount = 0m;
        foreach (var (rate, cashTotal) in cashHoursByRate.Values)
        {
            if (rate?.CashRate is { } cashRate)
            {
                cashAmount += Round2(Round2(cashTotal) * cashRate);
            }
            else
            {
                AddWarning(warnings, rate == null ? WarningNoRate : WarningMissingCashRate);
            }
        }
        if (publicHolidayOverridden)
        {
            cashAmount += Round2(input.PublicHolidayCashOverride!.Value);
        }
        if (leaveOverridden)
        {
            cashAmount += Round2(input.LeaveCashOverride!.Value);
        }

        var usedRates = groups.Values
            .Select(item => item.Rate)
            .Append(primary)
            .Where(item => item != null)
            .Select(item => item!)
            .DistinctBy(item => item.RateKey)
            .ToList();
        if (usedRates.Any(IsBelowMinimum))
        {
            warnings.Add(WarningBelowMinimumRate);
        }

        transferAmount = Round2(transferAmount);
        cashAmount = Round2(cashAmount);
        var allowance = Round2(primary.CashAllowancePerPeriod);
        return new PayrollPayResult
        {
            PayMode = payMode,
            FixedTransferHoursPerWeek = primary.FixedTransferHoursPerWeek,
            TransferCapacityHours = payMode == PayModeTransfer ? hours.Total : capacity,
            Hours = hours,
            TransferHours = transferHours,
            CashHours = cashHours,
            TransferAmount = transferAmount,
            CashAmount = cashAmount,
            PublicHolidayCashSystemAmount = Round2(publicHolidaySystemAmount),
            LeaveCashSystemAmount = Round2(leaveSystemAmount),
            PublicHolidayCashOverridden = publicHolidayOverridden,
            LeaveCashOverridden = leaveOverridden,
            CashRate = primary.CashRate,
            Allowance = allowance,
            GrossPay = Round2(transferAmount + cashAmount + allowance),
            Warnings = warnings,
        };
    }

    /// <summary>转账时薪：带薪假用平日转账时薪。</summary>
    private static decimal? ResolveTransferRate(PayrollRate? rate, PayrollBucket bucket) => rate == null
        ? null
        : bucket switch
        {
            PayrollBucket.Saturday => rate.TransferSaturdayRate,
            PayrollBucket.Sunday => rate.TransferSundayRate,
            PayrollBucket.PublicHoliday => rate.TransferPublicHolidayRate,
            _ => rate.TransferWeekdayRate,
        };

    /// <summary>任一实际会用到的时薪低于自填的最低时薪就提示（全现金只看现金时薪，全转账只看转账四档）。</summary>
    private static bool IsBelowMinimum(PayrollRate rate)
    {
        if (rate.MinimumRate is not { } minimum)
        {
            return false;
        }
        var candidates = new List<decimal?>();
        if (rate.PayMode != PayModeCash)
        {
            candidates.AddRange(new[]
            {
                rate.TransferWeekdayRate,
                rate.TransferSaturdayRate,
                rate.TransferSundayRate,
                rate.TransferPublicHolidayRate,
            });
        }
        if (rate.PayMode != PayModeTransfer)
        {
            candidates.Add(rate.CashRate);
        }
        return candidates.Any(item => item.HasValue && item.Value < minimum);
    }

    private static void AddWarning(List<string> warnings, string code)
    {
        if (!warnings.Contains(code))
        {
            warnings.Add(code);
        }
    }

    private static PayrollGroup GetGroup(
        Dictionary<(PayrollBucket Bucket, string RateKey), PayrollGroup> groups,
        PayrollBucket bucket,
        PayrollRate? rate)
    {
        var key = (bucket, rate?.RateKey ?? string.Empty);
        if (!groups.TryGetValue(key, out var group))
        {
            group = new PayrollGroup(bucket, rate);
            groups[key] = group;
        }
        return group;
    }

    private static int RoundMinutes(TimeSpan value) =>
        (int)Math.Round(value.TotalMinutes, MidpointRounding.AwayFromZero);

    private sealed class PayrollGroup(PayrollBucket bucket, PayrollRate? rate)
    {
        public PayrollBucket Bucket { get; } = bucket;
        public PayrollRate? Rate { get; } = rate;
        public string RateKey => Rate?.RateKey ?? string.Empty;
        public int Minutes { get; set; }
        public decimal LeaveHours { get; set; }
        public decimal Hours { get; set; }
    }
}
