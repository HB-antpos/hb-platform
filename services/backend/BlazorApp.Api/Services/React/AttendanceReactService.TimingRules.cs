using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 迟到 / 早退 / 早到 / 晚走 / 严重迟到五项规则：全公司默认 + 个别分店单独覆盖，按生效日管理。
    /// 考勤结果每次查看都会按规则重算，所以生效日最早只能是明天——今天及以前的判定永远不会被改动。
    /// 加班候选门槛、审核开关、段数上限等仍是全公司统一设置，不在这里。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const int MaxTimingRuleMinutes = 120;
        internal const int MaxTimingRuleAdvanceDays = 366;

        private async Task<AttendanceTimingRuleBook> LoadTimingRuleBookAsync(AttendanceSettings settings) =>
            new(settings, await _db.Queryable<AttendanceTimingRule>()
                .Where(item => !item.IsDeleted)
                .ToListAsync());

        /// <summary>规则的「今天」统一按悉尼日期：允许的门店时区里它最早跨天，各店的今天都不会晚于它。</summary>
        private DateTime GetTimingRuleToday() =>
            ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, DefaultStoreTimeZone).Date;

        public async Task<ApiResponse<AttendanceTimingRulesDto>> GetTimingRulesAsync()
        {
            var access = await ResolveManagedStoreAccessAsync(null);
            return access.Success
                ? ApiResponse<AttendanceTimingRulesDto>.OK(await BuildTimingRulesDtoAsync(access.StoreCodes))
                : ApiResponse<AttendanceTimingRulesDto>.Error(access.Message, access.ErrorCode);
        }

        public async Task<ApiResponse<AttendanceTimingRulesDto>> SaveTimingRuleAsync(SaveAttendanceTimingRuleDto request)
        {
            var (storeCode, effectiveDate, error) = await ValidateTimingRuleTargetAsync(request.StoreCode, request.EffectiveDate);
            if (error != null)
            {
                return error;
            }

            var values = new[]
            {
                request.LateGraceMinutes,
                request.EarlyLeaveGraceMinutes,
                request.EarlyArrivalTagMinutes,
                request.LateLeaveTagMinutes,
                request.SevereLateMinutes,
            };
            var isCompany = storeCode == AttendanceTimingRule.CompanyScope;
            if (isCompany && values.Any(item => item == null))
            {
                return TimingRuleError("全公司默认的五项都要填写", "TIMING_RULE_REQUIRED");
            }
            if (!isCompany && values.All(item => item == null))
            {
                return TimingRuleError("请至少单独设置一项；要全部跟随默认请用「恢复默认」", "TIMING_RULE_REQUIRED");
            }
            if (new[] { request.LateGraceMinutes, request.EarlyLeaveGraceMinutes }.Any(item => item is < 0 or > MaxTimingRuleMinutes))
            {
                return TimingRuleError($"迟到 / 早退宽限须为 0–{MaxTimingRuleMinutes} 分钟的整数", "INVALID_TIMING_RULE");
            }
            // 最小 1 分钟：准点上班不能算严重迟到。
            if (request.SevereLateMinutes is < 1 or > MaxTimingRuleMinutes)
            {
                return TimingRuleError($"严重迟到须为 1–{MaxTimingRuleMinutes} 分钟的整数", "INVALID_TIMING_RULE");
            }
            // 标签阈值不能是 0：否则准点打卡也会显示「早到」「晚走」。
            if (new[] { request.EarlyArrivalTagMinutes, request.LateLeaveTagMinutes }.Any(item => item is < 1 or > MaxTimingRuleMinutes))
            {
                return TimingRuleError($"早到 / 晚走标签阈值须为 1–{MaxTimingRuleMinutes} 分钟的整数", "INVALID_TIMING_RULE");
            }

            return await WriteTimingRuleVersionAsync(
                storeCode,
                effectiveDate,
                replaceLaterVersions: false,
                new AttendanceTimingRule
                {
                    LateGraceMinutes = request.LateGraceMinutes,
                    EarlyLeaveGraceMinutes = request.EarlyLeaveGraceMinutes,
                    EarlyArrivalTagMinutes = request.EarlyArrivalTagMinutes,
                    LateLeaveTagMinutes = request.LateLeaveTagMinutes,
                    SevereLateMinutes = request.SevereLateMinutes,
                },
                "考勤规则已保存");
        }

        public async Task<ApiResponse<AttendanceTimingRulesDto>> RestoreTimingRuleDefaultAsync(RestoreAttendanceTimingRuleDto request)
        {
            var (storeCode, effectiveDate, error) = await ValidateTimingRuleTargetAsync(request.StoreCode, request.EffectiveDate);
            if (error != null)
            {
                return error;
            }
            if (storeCode == AttendanceTimingRule.CompanyScope)
            {
                return TimingRuleError("请选择要恢复默认的分店", "STORE_REQUIRED");
            }

            var book = await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync());
            if (!book.GetVersions(storeCode).Any(HasTimingOverride))
            {
                return TimingRuleError("该分店没有单独设置过规则", "TIMING_RULE_NOT_FOUND");
            }

            // 恢复默认 = 从生效日起写一版「五项都跟随默认」，并撤掉排在它后面的待生效版本；以前的版本不动，历史照旧。
            return await WriteTimingRuleVersionAsync(
                storeCode,
                effectiveDate,
                replaceLaterVersions: true,
                new AttendanceTimingRule(),
                "已安排恢复全公司默认");
        }

        public async Task<ApiResponse<AttendanceTimingRulesDto>> CancelScheduledTimingRuleAsync(string ruleGuid)
        {
            if (!IsAdmin())
            {
                return TimingRuleAdminRequired();
            }

            var today = GetTimingRuleToday();
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var username = _currentUserService.GetCurrentUsername();
            // 条件写在 UPDATE 里：已经生效的版本在任何时序下都撤不掉。
            var affected = await _db.Updateable<AttendanceTimingRule>()
                .SetColumns(item => item.IsDeleted == true)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == username)
                .Where(item => item.RuleGuid == ruleGuid && !item.IsDeleted && item.EffectiveDate > today)
                .ExecuteCommandAsync();
            return affected == 0
                ? TimingRuleError("这条规则已生效或已撤销，不能再撤销", "TIMING_RULE_NOT_CANCELLABLE")
                : ApiResponse<AttendanceTimingRulesDto>.OK(await BuildTimingRulesDtoAsync(Array.Empty<string>()), "已撤销");
        }

        private async Task<(string StoreCode, DateTime EffectiveDate, ApiResponse<AttendanceTimingRulesDto>? Error)>
            ValidateTimingRuleTargetAsync(string? requestedStoreCode, DateTime? requestedDate)
        {
            if (!IsAdmin())
            {
                return (string.Empty, default, TimingRuleAdminRequired());
            }

            var earliest = GetTimingRuleToday().AddDays(1);
            var effectiveDate = requestedDate?.Date ?? default;
            if (effectiveDate < earliest || effectiveDate > earliest.AddDays(MaxTimingRuleAdvanceDays))
            {
                return (string.Empty, default, TimingRuleError(
                    $"生效日最早为 {earliest:yyyy-MM-dd}，最晚为一年内；已经发生的考勤不会重算",
                    "INVALID_EFFECTIVE_DATE"));
            }

            var storeCode = requestedStoreCode?.Trim() ?? AttendanceTimingRule.CompanyScope;
            if (storeCode.Length == 0)
            {
                return (AttendanceTimingRule.CompanyScope, effectiveDate, null);
            }
            var store = await _db.Queryable<Store>().FirstAsync(item => !item.IsDeleted && item.StoreCode == storeCode);
            return store == null
                ? (string.Empty, default, TimingRuleError("分店不存在", "STORE_NOT_FOUND"))
                : (store.StoreCode, effectiveDate, null);
        }

        private async Task<ApiResponse<AttendanceTimingRulesDto>> WriteTimingRuleVersionAsync(
            string storeCode,
            DateTime effectiveDate,
            bool replaceLaterVersions,
            AttendanceTimingRule version,
            string message)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var username = _currentUserService.GetCurrentUsername();
            version.StoreCode = storeCode;
            version.EffectiveDate = effectiveDate;
            version.CreatedAt = now;
            version.CreatedBy = username;
            version.UpdatedAt = null;

            await _db.Ado.BeginTranAsync();
            try
            {
                // 同一天的旧版软删后再插入新版，谁在什么时候安排过什么都留得住。
                // 生效日已校验过晚于今天，这里碰不到已经生效的版本。
                await _db.Updateable<AttendanceTimingRule>()
                    .SetColumns(item => item.IsDeleted == true)
                    .SetColumns(item => item.UpdatedAt == now)
                    .SetColumns(item => item.UpdatedBy == username)
                    .Where(item => !item.IsDeleted && item.StoreCode == storeCode)
                    .WhereIF(replaceLaterVersions, item => item.EffectiveDate >= effectiveDate)
                    .WhereIF(!replaceLaterVersions, item => item.EffectiveDate == effectiveDate)
                    .ExecuteCommandAsync();
                await _db.Insertable(version).ExecuteCommandAsync();
                await _db.Ado.CommitTranAsync();
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                await _db.Ado.RollbackTranAsync();
                return TimingRuleError("这家店同一天的规则刚被其他人改过，请刷新后重试", "TIMING_RULE_CONFLICT");
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            _logger.LogInformation(
                "考勤时间规则已修改: StoreCode={StoreCode}, EffectiveDate={EffectiveDate}, Late={Late}, EarlyLeave={EarlyLeave}, EarlyTag={EarlyTag}, LateLeaveTag={LateLeaveTag}, SevereLate={SevereLate}, By={By}",
                storeCode.Length == 0 ? "(company)" : storeCode,
                effectiveDate.ToString("yyyy-MM-dd"),
                version.LateGraceMinutes,
                version.EarlyLeaveGraceMinutes,
                version.EarlyArrivalTagMinutes,
                version.LateLeaveTagMinutes,
                version.SevereLateMinutes,
                username);
            return ApiResponse<AttendanceTimingRulesDto>.OK(await BuildTimingRulesDtoAsync(Array.Empty<string>()), message);
        }

        /// <param name="visibleStoreCodes">非 Admin 能看到的分店；Admin 忽略此参数，看全部。</param>
        private async Task<AttendanceTimingRulesDto> BuildTimingRulesDtoAsync(IReadOnlyCollection<string> visibleStoreCodes)
        {
            var today = GetTimingRuleToday();
            var isAdmin = IsAdmin();
            var book = await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync());
            var storeCodes = book.StoreCodesWithVersions
                .Where(item => isAdmin || visibleStoreCodes.Contains(item, StringComparer.OrdinalIgnoreCase))
                .OrderBy(item => item, StringComparer.OrdinalIgnoreCase)
                .ToList();
            var storeNames = storeCodes.Count == 0
                ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<Store>().Where(item => storeCodes.Contains(item.StoreCode)).ToListAsync())
                    .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => group.First().StoreName, StringComparer.OrdinalIgnoreCase);
            return new AttendanceTimingRulesDto
            {
                CanEdit = isAdmin,
                EarliestEffectiveDate = today.AddDays(1),
                Company = ToTimingRuleScopeDto(book, AttendanceTimingRule.CompanyScope, null, today),
                Stores = storeCodes
                    .Select(item => ToTimingRuleScopeDto(book, item, storeNames.GetValueOrDefault(item), today))
                    .ToList(),
            };
        }

        private static AttendanceTimingRuleScopeDto ToTimingRuleScopeDto(
            AttendanceTimingRuleBook book,
            string storeCode,
            string? storeName,
            DateTime today)
        {
            var isCompany = storeCode == AttendanceTimingRule.CompanyScope;
            var rules = isCompany ? book.ResolveCompany(today) : book.Resolve(storeCode, today);
            var current = new AttendanceTimingRuleValuesDto
            {
                LateGraceMinutes = rules.LateGraceMinutes,
                EarlyLeaveGraceMinutes = rules.EarlyLeaveGraceMinutes,
                EarlyArrivalTagMinutes = rules.EarlyArrivalTagMinutes,
                LateLeaveTagMinutes = rules.LateLeaveTagMinutes,
                SevereLateMinutes = rules.SevereLateMinutes,
            };
            var active = book.FindVersion(storeCode, today);
            return new AttendanceTimingRuleScopeDto
            {
                StoreCode = storeCode,
                StoreName = storeName,
                Current = current,
                Overrides = isCompany
                    ? current
                    : new AttendanceTimingRuleValuesDto
                    {
                        LateGraceMinutes = active?.LateGraceMinutes,
                        EarlyLeaveGraceMinutes = active?.EarlyLeaveGraceMinutes,
                        EarlyArrivalTagMinutes = active?.EarlyArrivalTagMinutes,
                        LateLeaveTagMinutes = active?.LateLeaveTagMinutes,
                        SevereLateMinutes = active?.SevereLateMinutes,
                    },
                Versions = book.GetVersions(storeCode)
                    .Select(item => new AttendanceTimingRuleVersionDto
                    {
                        RuleGuid = item.RuleGuid,
                        EffectiveDate = item.EffectiveDate.Date,
                        State = item.EffectiveDate.Date > today ? "Scheduled" : ReferenceEquals(item, active) ? "Current" : "Past",
                        LateGraceMinutes = item.LateGraceMinutes,
                        EarlyLeaveGraceMinutes = item.EarlyLeaveGraceMinutes,
                        EarlyArrivalTagMinutes = item.EarlyArrivalTagMinutes,
                        LateLeaveTagMinutes = item.LateLeaveTagMinutes,
                        SevereLateMinutes = item.SevereLateMinutes,
                        CreatedBy = item.CreatedBy,
                        CreatedAt = item.CreatedAt,
                    })
                    .ToList(),
            };
        }

        private static bool HasTimingOverride(AttendanceTimingRule item) =>
            item.LateGraceMinutes.HasValue
            || item.EarlyLeaveGraceMinutes.HasValue
            || item.EarlyArrivalTagMinutes.HasValue
            || item.LateLeaveTagMinutes.HasValue
            || item.SevereLateMinutes.HasValue;

        private static ApiResponse<AttendanceTimingRulesDto> TimingRuleAdminRequired() =>
            TimingRuleError("只有 Admin 可以修改考勤规则", "ADMIN_REQUIRED");

        private static ApiResponse<AttendanceTimingRulesDto> TimingRuleError(string message, string errorCode) =>
            ApiResponse<AttendanceTimingRulesDto>.Error(message, errorCode);
    }
}
