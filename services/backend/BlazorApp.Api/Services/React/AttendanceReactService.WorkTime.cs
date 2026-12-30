using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 原始打卡与计入工时分开。
    /// AttendancePunch 只由员工扫码写入，店长补录、修改、审核都不改它，也不再往里插卡；
    /// 店长改的时间记在 AttendancePunchAdjustment（IsWorkTimeOnly = true），算工时时在这里合成「虚拟卡」并进来。
    /// 虚拟卡用 SupersedesPunchGuid 顶替原卡，工时计算器、计薪引擎本来就认这个关系，不用改。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const string ManualAdjustmentPunchSource = "ManualAdjustment";
        internal const string AdjustmentStatusApplied = "Applied";
        /// <summary>同一个时间点后来又改过，被新的一条顶替。</summary>
        internal const string AdjustmentStatusSuperseded = "Superseded";
        /// <summary>撤销补录，或恢复按打卡计算。</summary>
        internal const string AdjustmentStatusRevoked = "Revoked";

        /// <summary>按排班取「计入工时」口径的打卡：原始打卡 + 店长改过的时间。</summary>
        internal static async Task<List<AttendancePunch>> LoadWorkTimePunchesAsync(
            ISqlSugarClient db,
            IReadOnlyCollection<string> scheduleGuids)
        {
            if (scheduleGuids.Count == 0)
            {
                return new List<AttendancePunch>();
            }
            var guids = scheduleGuids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var punches = await db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && item.ScheduleGuid != null && guids.Contains(item.ScheduleGuid))
                .ToListAsync();
            var adjustments = await db.Queryable<AttendancePunchAdjustment>()
                .Where(item => !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied
                    && item.ScheduleGuid != null && guids.Contains(item.ScheduleGuid))
                .ToListAsync();
            punches.AddRange(adjustments.Select(ToWorkTimePunch));
            return punches;
        }

        /// <summary>
        /// 按员工和考勤日取「计入工时」口径的打卡（含未挂排班的）；<paramref name="until"/> 不含当天。
        /// <paramref name="storeCodes"/> 为空表示不限分店。
        /// </summary>
        internal static async Task<List<AttendancePunch>> LoadWorkTimePunchesAsync(
            ISqlSugarClient db,
            IReadOnlyCollection<string> userGuids,
            IReadOnlyCollection<string>? storeCodes,
            DateTime from,
            DateTime until,
            CancellationToken cancellationToken = default)
        {
            if (userGuids.Count == 0)
            {
                return new List<AttendancePunch>();
            }
            var users = userGuids.ToList();
            var stores = storeCodes?.ToList() ?? new List<string>();
            var punches = await db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && users.Contains(item.UserGuid)
                    && item.WorkDate >= from && item.WorkDate < until)
                .WhereIF(stores.Count > 0, item => stores.Contains(item.StoreCode))
                .ToListAsync(cancellationToken);
            var adjustments = await db.Queryable<AttendancePunchAdjustment>()
                .Where(item => !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied
                    && users.Contains(item.UserGuid)
                    && item.WorkDate != null && item.WorkDate >= from && item.WorkDate < until)
                .WhereIF(stores.Count > 0, item => stores.Contains(item.StoreCode))
                .ToListAsync(cancellationToken);
            punches.AddRange(adjustments.Select(ToWorkTimePunch));
            return punches;
        }

        /// <summary>这些排班里，哪些已经有工时依据（员工打过卡，或店长录过时间）。</summary>
        private async Task<HashSet<string>> LoadScheduleGuidsWithWorkTimeAsync(IReadOnlyCollection<string> scheduleGuids) =>
            (await LoadWorkTimePunchesAsync(_db, scheduleGuids))
                .Select(item => item.ScheduleGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

        /// <summary>把一条「只改计入工时」的记录合成虚拟卡；不落库。PunchGuid 就是 AdjustmentGuid。</summary>
        internal static AttendancePunch ToWorkTimePunch(AttendancePunchAdjustment adjustment) => new()
        {
            PunchGuid = adjustment.AdjustmentGuid,
            AdjustmentGuid = adjustment.AdjustmentGuid,
            SupersedesPunchGuid = adjustment.OriginalPunchGuid,
            ScheduleGuid = adjustment.ScheduleGuid,
            StoreCode = adjustment.StoreCode,
            UserGuid = adjustment.UserGuid,
            WorkDate = adjustment.WorkDate ?? adjustment.RequestedPunchTimeLocal.Date,
            PunchType = adjustment.PunchType,
            PunchTimeLocal = adjustment.RequestedPunchTimeLocal,
            PunchTimeUtc = adjustment.RequestedPunchTimeUtc,
            Status = "Normal",
            Source = adjustment.EntrySource ?? ManualAdjustmentPunchSource,
            Remark = adjustment.Reason,
            CreatedAt = adjustment.ReviewedAt ?? adjustment.CreatedAt,
            CreatedBy = adjustment.UpdatedBy ?? adjustment.CreatedBy,
        };

        /// <summary>虚拟卡：店长改过的计入工时，不是员工打的卡。</summary>
        internal static bool IsWorkTimePunch(string punchGuid, string? adjustmentGuid) =>
            punchGuid.Equals(adjustmentGuid, StringComparison.OrdinalIgnoreCase);

        /// <summary>要改的时间点：最初那张原始卡（店长新加的时间点没有），以及它现在生效的修改（没改过则为空）。</summary>
        private sealed record WorkTimeTarget(string? RootPunchGuid, AttendancePunchAdjustment? Previous);

        /// <summary>
        /// 传进来的可能是原始卡，也可能是已经改过的虚拟卡；两种都落到同一个时间点上，这样同一处能反复修改。
        /// </summary>
        private async Task<WorkTimeTarget> ResolveWorkTimeTargetAsync(string punchGuid)
        {
            var previous = await _db.Queryable<AttendancePunchAdjustment>().FirstAsync(item =>
                !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied
                && (item.AdjustmentGuid == punchGuid || item.OriginalPunchGuid == punchGuid));
            return previous == null
                ? new WorkTimeTarget(punchGuid, null)
                : new WorkTimeTarget(previous.OriginalPunchGuid, previous);
        }

        /// <summary>
        /// 让一条修改生效：只登记到计入工时，不碰打卡表。同一时间点之前的修改标成「被顶替」，留痕不删。
        /// 必须在员工锁和事务内调用；调用前 adjustment 已插入。
        /// </summary>
        private async Task ApplyWorkTimeAdjustmentAsync(
            AttendancePunchAdjustment adjustment,
            DateTime workDate,
            string entrySource)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var updatedBy = _currentUserService.GetCurrentUsername();
            var requestedGuid = adjustment.OriginalPunchGuid;
            if (!string.IsNullOrWhiteSpace(requestedGuid))
            {
                var target = await ResolveWorkTimeTargetAsync(requestedGuid);
                if (target.Previous != null
                    && !target.Previous.AdjustmentGuid.Equals(adjustment.AdjustmentGuid, StringComparison.OrdinalIgnoreCase))
                {
                    var previousGuid = target.Previous.AdjustmentGuid;
                    var replacedBy = adjustment.AdjustmentGuid;
                    // 先让出原卡，再由新的一条接手：同一张原卡只能有一条生效的修改（唯一索引）。
                    await _db.Updateable<AttendancePunchAdjustment>()
                        .SetColumns(item => item.Status == AdjustmentStatusSuperseded)
                        .SetColumns(item => item.ReplacedByAdjustmentGuid == replacedBy)
                        .SetColumns(item => item.UpdatedAt == now)
                        .SetColumns(item => item.UpdatedBy == updatedBy)
                        .Where(item => item.AdjustmentGuid == previousGuid && item.Status == AdjustmentStatusApplied)
                        .ExecuteCommandAsync();
                }
                adjustment.OriginalPunchGuid = target.RootPunchGuid;
            }
            adjustment.Status = AdjustmentStatusApplied;
            adjustment.IsWorkTimeOnly = true;
            adjustment.WorkDate = workDate.Date;
            adjustment.EntrySource = entrySource;
            adjustment.UpdatedAt = now;
            adjustment.UpdatedBy = updatedBy;
            // 刚插入的对象没有回填自增 Id，按主键更新会一行都改不到，必须按编号更新。
            await _db.Updateable(adjustment).WhereColumns(item => new { item.AdjustmentGuid }).ExecuteCommandAsync();

            var rootPunchGuid = adjustment.OriginalPunchGuid;
            if (string.IsNullOrWhiteSpace(rootPunchGuid))
            {
                return;
            }
            // 这个时间点已经改过，原卡的打卡异常待审不再有可批准的来源，必须同事务取消。
            await CancelPendingApprovalsAsync("Punch", rootPunchGuid, "计入工时已由店长修改，待审异常已自动取消");
            var replacedAutoClockOut = await _db.Queryable<AttendancePunch>().AnyAsync(item =>
                item.PunchGuid == rootPunchGuid && item.IsSystemAutoClockOut);
            if (replacedAutoClockOut && !string.IsNullOrWhiteSpace(adjustment.ScheduleGuid))
            {
                await CloseMissingClockOutAfterActualTimeAsync(adjustment);
            }
        }
    }
}
