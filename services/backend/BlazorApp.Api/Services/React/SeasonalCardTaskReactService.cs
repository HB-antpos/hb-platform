using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 贺卡填报任务。规则见 docs/plans/2026-12-31-seasonal-card-tasks.md：
    /// - 只有填报窗口开放中的节日能发，同一年份 + 节日最多一个进行中的任务（数据库唯一索引兜底）；
    /// - 完成情况始终从填报记录推算（SeasonalCardTaskState），不另存；
    /// - 供应商可以只指定给部分分店，其余的店不用填它，完成判断、进度和弹窗都不算；
    /// - 店长是谁按当前授权实时判断（SeasonalCardTaskManagers）；
    /// - 通知在事务提交之后才发，发送失败不影响任务。
    /// </summary>
    public class SeasonalCardTaskReactService : ISeasonalCardTaskReactService
    {
        private const int MaxMessageLength = 300;

        /// <summary>任务列表最多返回的条数；一年最多五个节日，够看好几年。</summary>
        private const int MaxListedTasks = 30;

        private readonly ISqlSugarClient _db;
        private readonly ICurrentUserService _currentUserService;
        private readonly ICurrentUserManageableStoreScopeService _scopeService;
        private readonly SeasonalCardTaskNotifier _notifier;
        private readonly HashSet<string> _excludedStoreCodes;
        private readonly ILogger<SeasonalCardTaskReactService> _logger;
        private readonly TimeProvider _timeProvider;

        public SeasonalCardTaskReactService(
            SqlSugarContext context,
            ICurrentUserService currentUserService,
            ICurrentUserManageableStoreScopeService scopeService,
            SeasonalCardTaskNotifier notifier,
            IConfiguration configuration,
            ILogger<SeasonalCardTaskReactService> logger,
            TimeProvider? timeProvider = null
        )
        {
            _db = context.Db;
            _currentUserService = currentUserService;
            _scopeService = scopeService;
            _notifier = notifier;
            _logger = logger;
            _timeProvider = timeProvider ?? TimeProvider.System;
            // 应填报分店与「分店填报统计」同一口径：不含测试店和仓库。
            _excludedStoreCodes = (configuration.GetSection("SeasonalCards:StatsExcludedStoreCodes").Get<string[]>()
                    ?? SeasonalCardStatsReactService.DefaultExcludedStoreCodes.ToArray())
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code.Trim())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
        }

        private DateTime NowUtc => _timeProvider.GetUtcNow().UtcDateTime;

        /// <summary>后台口径的今天（悉尼）；店长端按各店本地日期算。</summary>
        private DateOnly SydneyToday => StoreCashClock.GetStoreToday(null, _timeProvider.GetUtcNow());

        // ---- 后台 ----

        public async Task<ApiResponse<SeasonalCardTaskOptionsDto>> GetOptionsAsync()
        {
            var today = SydneyToday;
            var stores = await LoadEligibleStoresAsync();
            var storeCodes = stores.Select(item => item.StoreCode).ToList();
            var managers = await SeasonalCardTaskManagers.LoadAsync(_db, storeCodes);
            var reachable = await SeasonalCardTaskManagers.LoadPushReachableAsync(_db, managers);
            var managersByStore = managers.ToLookup(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
            var activeTasks = await _db.Queryable<SeasonalCardTask>()
                .Where(item => item.Status == SeasonalCardTaskStatuses.Active)
                .ToListAsync();

            var holidays = new List<SeasonalCardTaskHolidayOptionDto>();
            foreach (var window in Enum.GetValues<SeasonalCardType>()
                .Select(cardType => SeasonalCardHolidayCalendar.Resolve(cardType, today))
                .OrderByDescending(item => item.IsOpen)
                .ThenBy(item => item.HolidayDate))
            {
                var filled = window.IsOpen
                    ? await SeasonalCardTaskState.LoadSubmissionsAsync(_db, window.SeasonYear, window.CardType, storeCodes)
                    : null;
                holidays.Add(new SeasonalCardTaskHolidayOptionDto
                {
                    CardType = window.CardType,
                    CardTypeName = SeasonalCardCatalogSeedData.GetCardTypeName(window.CardType),
                    SeasonYear = window.SeasonYear,
                    IsOpen = window.IsOpen,
                    OpensOn = FormatDate(window.OpensOn),
                    ClosesOn = FormatDate(window.ClosesOn),
                    ActiveTaskGuid = activeTasks
                        .FirstOrDefault(item => item.CardType == window.CardType && item.SeasonYear == window.SeasonYear)
                        ?.TaskGuid,
                    FilledStores = filled == null
                        ? new List<SeasonalCardTaskFilledStoreDto>()
                        : filled
                            .Select(group => new SeasonalCardTaskFilledStoreDto
                            {
                                StoreCode = group.Key,
                                LocalSupplierCodes = group
                                    .Select(item => SeasonalCardBatchResolver.SupplierKey(item.LocalSupplierCode))
                                    .Where(code => code.Length > 0)
                                    .Distinct(StringComparer.OrdinalIgnoreCase)
                                    .Order(StringComparer.OrdinalIgnoreCase)
                                    .ToList(),
                            })
                            .Where(item => item.LocalSupplierCodes.Count > 0)
                            .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                            .ToList(),
                });
            }

            var suppliers = await _db.Queryable<HBLocalSupplier>()
                .Where(item => !item.IsDeleted && item.Status == 1)
                .OrderBy(item => item.Name)
                .Select(item => new SeasonalCardTaskSupplierRefDto
                {
                    LocalSupplierCode = item.LocalSupplierCode,
                    SupplierName = item.Name,
                })
                .ToListAsync();
            return ApiResponse<SeasonalCardTaskOptionsDto>.OK(new SeasonalCardTaskOptionsDto
            {
                Today = FormatDate(today),
                Holidays = holidays,
                Suppliers = suppliers,
                Stores = stores
                    .Select(item => new SeasonalCardTaskStoreOptionDto
                    {
                        StoreCode = item.StoreCode,
                        StoreName = item.StoreName,
                        ManagerNames = managersByStore[item.StoreCode].Select(manager => manager.Name).ToList(),
                        CanSend = managersByStore[item.StoreCode].Any(),
                        HasPushDevice = managersByStore[item.StoreCode].Any(manager => reachable.Contains(manager.UserGuid)),
                    })
                    .ToList(),
            });
        }

        public async Task<ApiResponse<List<SeasonalCardTaskSummaryDto>>> GetTasksAsync()
        {
            var tasks = await _db.Queryable<SeasonalCardTask>()
                .OrderByDescending(item => item.SentAtUtc)
                .Take(MaxListedTasks)
                .ToListAsync();
            var states = await SeasonalCardTaskState.LoadAsync(_db, tasks);
            var today = SydneyToday;
            return ApiResponse<List<SeasonalCardTaskSummaryDto>>.OK(
                states.Select(state => FillSummary(new SeasonalCardTaskSummaryDto(), state, today)).ToList()
            );
        }

        public async Task<ApiResponse<SeasonalCardTaskDetailDto>> GetTaskAsync(string taskGuid)
        {
            var state = await FindStateAsync(taskGuid);
            return state == null
                ? NotFound<SeasonalCardTaskDetailDto>()
                : ApiResponse<SeasonalCardTaskDetailDto>.OK(await BuildDetailAsync(state));
        }

        public async Task<ApiResponse<SeasonalCardTaskSaveResultDto>> CreateAsync(SaveSeasonalCardTaskDto request)
        {
            if (!Enum.IsDefined(request.CardType))
            {
                return Fail("请选择节日", "INVALID_CARD_TYPE");
            }

            var today = SydneyToday;
            var window = SeasonalCardHolidayCalendar.Resolve(request.CardType, today);
            var holiday = SeasonalCardCatalogSeedData.GetCardTypeName(request.CardType);
            if (!window.IsOpen)
            {
                return Fail(
                    $"{holiday}还不能发任务，{FormatDate(window.OpensOn)} 至 {FormatDate(window.ClosesOn)} 才能填报",
                    "SEASONAL_CARD_WINDOW_CLOSED"
                );
            }

            var input = await ValidateAsync(request, window.ClosesOn, today, null);
            if (input.Error != null)
            {
                return input.Error;
            }

            var seasonYear = window.SeasonYear;
            var cardType = request.CardType;
            var duplicateMessage = $"{seasonYear} {holiday}已经有一个进行中的任务，请直接修改那个任务";
            if (await _db.Queryable<SeasonalCardTask>().AnyAsync(item =>
                item.SeasonYear == seasonYear && item.CardType == cardType && item.Status == SeasonalCardTaskStatuses.Active))
            {
                return Fail(duplicateMessage, "TASK_ALREADY_ACTIVE");
            }

            var now = NowUtc;
            var task = new SeasonalCardTask
            {
                TaskGuid = Guid.NewGuid().ToString(),
                SeasonYear = seasonYear,
                CardType = cardType,
                DueDate = StoreCashClock.ToColumn(input.DueDate),
                Message = input.Message,
                Status = SeasonalCardTaskStatuses.Active,
                SentAtUtc = now,
                SentByUserGuid = _currentUserService.GetCurrentUserGuid(),
                SentByName = _currentUserService.GetCurrentUsername(),
            };
            await _db.Ado.BeginTranAsync();
            try
            {
                await _db.Insertable(task).ExecuteCommandAsync();
                await _db.Insertable(NewSuppliers(task.TaskGuid, input)).ExecuteCommandAsync();
                await _db.Insertable(NewStores(task.TaskGuid, input.StoreCodes, now)).ExecuteCommandAsync();
                await _db.Ado.CommitTranAsync();
            }
            catch (Exception ex)
            {
                await _db.Ado.RollbackTranAsync();
                // 两个人同时点发送时，上面的查询都查不到对方，由唯一索引挡下后到的那个。
                if (SqlErrorClassifier.IsUniqueViolation(ex))
                {
                    return Fail(duplicateMessage, "TASK_ALREADY_ACTIVE");
                }

                throw;
            }

            _logger.LogInformation("贺卡填报任务已发送: Task={TaskGuid}, {SeasonYear} {CardType}, 分店 {StoreCount} 家",
                task.TaskGuid, seasonYear, cardType, input.StoreCodes.Count);
            var state = (await FindStateAsync(task.TaskGuid))!;
            var pending = state.Stores.Where(item => !item.IsCompleted).ToList();
            return await BuildSaveResultAsync(state, pending, "new", "任务已发送");
        }

        public async Task<ApiResponse<SeasonalCardTaskSaveResultDto>> UpdateAsync(string taskGuid, SaveSeasonalCardTaskDto request)
        {
            var before = await FindStateAsync(taskGuid);
            if (before == null)
            {
                return NotFound<SeasonalCardTaskSaveResultDto>();
            }

            var today = SydneyToday;
            var closed = CheckChangeable(before, today);
            if (closed != null)
            {
                return Fail(closed.Value.Message, closed.Value.Code);
            }

            var input = await ValidateAsync(request, before.ClosesOn, today, before);
            if (input.Error != null)
            {
                return input.Error;
            }

            var guid = before.Task.TaskGuid;
            var now = NowUtc;
            var dueDate = StoreCashClock.ToColumn(input.DueDate);
            var message = input.Message;
            var username = _currentUserService.GetCurrentUsername();
            var addedStores = input.StoreCodes
                .Except(before.Stores.Select(item => item.Row.StoreCode), StringComparer.OrdinalIgnoreCase)
                .ToList();
            var removedStores = before.Stores
                .Where(item => !input.StoreCodes.Contains(item.Row.StoreCode, StringComparer.OrdinalIgnoreCase))
                .Select(item => item.Row.Id)
                .ToList();
            var removedSuppliers = before.Suppliers
                .Where(item => !input.SupplierCodes.Contains(item.LocalSupplierCode, StringComparer.OrdinalIgnoreCase))
                .Select(item => item.Id)
                .ToList();
            // 保留下来的供应商里，指定的分店有变化的。
            var reassignedSuppliers = before.Suppliers
                .Where(item => input.SupplierStores.TryGetValue(item.LocalSupplierCode, out var stores)
                    && SeasonalCardTaskSupplierStores.Format(stores) != item.StoreCodes)
                .ToList();
            await _db.Ado.BeginTranAsync();
            try
            {
                // 带上状态条件：别人刚好结束了任务时不再改它。
                var updated = await _db.Updateable<SeasonalCardTask>()
                    .SetColumns(item => item.DueDate == dueDate)
                    .SetColumns(item => item.Message == message)
                    .SetColumns(item => item.UpdatedAtUtc == now)
                    .SetColumns(item => item.UpdatedByName == username)
                    .Where(item => item.TaskGuid == guid && item.Status == SeasonalCardTaskStatuses.Active)
                    .ExecuteCommandAsync();
                if (updated == 0)
                {
                    await _db.Ado.RollbackTranAsync();
                    return Fail("任务已经结束，不能再修改", "TASK_CLOSED");
                }

                if (removedStores.Count > 0)
                {
                    await _db.Deleteable<SeasonalCardTaskStore>()
                        .Where(item => item.TaskGuid == guid && removedStores.Contains(item.Id))
                        .ExecuteCommandAsync();
                }

                if (removedSuppliers.Count > 0)
                {
                    await _db.Deleteable<SeasonalCardTaskSupplier>()
                        .Where(item => item.TaskGuid == guid && removedSuppliers.Contains(item.Id))
                        .ExecuteCommandAsync();
                }

                if (addedStores.Count > 0)
                {
                    await _db.Insertable(NewStores(guid, addedStores, now)).ExecuteCommandAsync();
                }

                if (input.AddedSuppliers.Count > 0)
                {
                    await _db.Insertable(NewSuppliers(guid, input)).ExecuteCommandAsync();
                }

                foreach (var supplier in reassignedSuppliers)
                {
                    var supplierId = supplier.Id;
                    var assigned = SeasonalCardTaskSupplierStores.Format(input.SupplierStores[supplier.LocalSupplierCode]);
                    await _db.Updateable<SeasonalCardTaskSupplier>()
                        .SetColumns(item => item.StoreCodes == assigned)
                        .Where(item => item.Id == supplierId)
                        .ExecuteCommandAsync();
                }

                await _db.Ado.CommitTranAsync();
            }
            catch (Exception ex)
            {
                await _db.Ado.RollbackTranAsync();
                if (SqlErrorClassifier.IsUniqueViolation(ex))
                {
                    return Fail("任务刚被别人改过，请刷新后再改", "TASK_CHANGED");
                }

                throw;
            }

            // 只通知三种店，其余的不打扰：新加的；原来已经填完、因为加了供应商又变成没填完的；
            // 有供应商专门指定给它、而它还没填的（冲着这几家店加的，本来就没填完也要知道）。
            var after = (await FindStateAsync(guid))!;
            var completedBefore = before.Stores
                .Where(item => item.IsCompleted)
                .Select(item => item.Row.StoreCode)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var suppliersBefore = before.Stores.ToDictionary(
                item => item.Row.StoreCode,
                item => item.Suppliers.Select(supplier => supplier.Supplier.LocalSupplierCode).ToHashSet(StringComparer.OrdinalIgnoreCase),
                StringComparer.OrdinalIgnoreCase
            );
            var askedAgain = after.Stores
                .Where(item => !item.IsCompleted
                    && suppliersBefore.TryGetValue(item.Row.StoreCode, out var known)
                    && (completedBefore.Contains(item.Row.StoreCode)
                        || item.Suppliers.Any(supplier => supplier.CurrentBatch == null
                            && supplier.Supplier.StoreCodes != null
                            && !known.Contains(supplier.Supplier.LocalSupplierCode))))
                .Select(item => item.Row.StoreCode)
                .ToList();
            if (askedAgain.Count > 0)
            {
                // 这些店的店长可能从没弹过窗，或者刚点过「稍后」：记一次催办时间，App 才会立刻弹。
                await _notifier.MarkRemindedAsync(guid, askedAgain, now);
                after = (await FindStateAsync(guid))!;
            }

            var toNotify = after.Stores
                .Where(item => !item.IsCompleted
                    && askedAgain.Concat(addedStores).Contains(item.Row.StoreCode, StringComparer.OrdinalIgnoreCase))
                .ToList();
            return await BuildSaveResultAsync(after, toNotify, $"update-{now:yyyyMMddHHmmss}", "任务已修改");
        }

        public async Task<ApiResponse<SeasonalCardTaskNotifyResultDto>> RemindAsync(string taskGuid, RemindSeasonalCardTaskDto request)
        {
            var state = await FindStateAsync(taskGuid);
            if (state == null)
            {
                return NotFound<SeasonalCardTaskNotifyResultDto>();
            }

            var closed = CheckChangeable(state, SydneyToday);
            if (closed != null)
            {
                return ApiResponse<SeasonalCardTaskNotifyResultDto>.Error(closed.Value.Message, closed.Value.Code);
            }

            var requested = Normalize(request?.StoreCodes);
            var pending = state.Stores
                .Where(item => !item.IsCompleted
                    && (requested.Count == 0 || requested.Contains(item.Row.StoreCode, StringComparer.OrdinalIgnoreCase)))
                .ToList();
            if (pending.Count == 0)
            {
                return ApiResponse<SeasonalCardTaskNotifyResultDto>.Error("这些分店都已经填完，不用催办", "NOTHING_TO_REMIND");
            }

            // 先记催办时间再推送：推送失败时，店长打开 App 仍会立刻弹窗。
            var now = NowUtc;
            var codes = pending.Select(item => item.Row.StoreCode).ToList();
            await _notifier.MarkRemindedAsync(state.Task.TaskGuid, codes, now);
            // 同一分钟内对同一批店重复点只发一次；分店名单进幂等键，连着催两家不同的店时同一位店长两条都能收到。
            var batch = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join(',', codes).ToUpperInvariant())))[..8];
            var outcome = await _notifier.NotifyAsync(
                state,
                pending,
                SeasonalCardTaskNoticeKind.Reminder,
                $"manual-{now:yyyyMMddHHmm}-{batch}"
            );
            _logger.LogInformation("贺卡填报任务已催办: Task={TaskGuid}, 分店 {StoreCount} 家, 通知 {UserCount} 人",
                state.Task.TaskGuid, pending.Count, outcome.NotifiedUserCount);
            return ApiResponse<SeasonalCardTaskNotifyResultDto>.OK(ToNotifyResult(pending.Count, outcome), "已催办");
        }

        public async Task<ApiResponse<SeasonalCardTaskDetailDto>> CloseAsync(string taskGuid)
        {
            var guid = taskGuid?.Trim() ?? string.Empty;
            var now = NowUtc;
            var username = _currentUserService.GetCurrentUsername();
            // 重复结束不改第一次的结束人和时间。
            await _db.Updateable<SeasonalCardTask>()
                .SetColumns(item => item.Status == SeasonalCardTaskStatuses.Closed)
                .SetColumns(item => item.ClosedAtUtc == now)
                .SetColumns(item => item.ClosedByName == username)
                .Where(item => item.TaskGuid == guid && item.Status == SeasonalCardTaskStatuses.Active)
                .ExecuteCommandAsync();
            var state = await FindStateAsync(guid);
            return state == null
                ? NotFound<SeasonalCardTaskDetailDto>()
                : ApiResponse<SeasonalCardTaskDetailDto>.OK(await BuildDetailAsync(state), "任务已结束");
        }

        // ---- 店长 App ----

        public async Task<ApiResponse<SeasonalCardMyTasksDto>> GetMyTasksAsync()
        {
            var now = _timeProvider.GetUtcNow();
            var result = new SeasonalCardMyTasksDto();
            foreach (var state in await LoadMyStatesAsync(null))
            {
                var stores = state.Stores
                    .Where(item => item.IsActiveStore && state.IsWindowOpen(StoreCashClock.GetStoreToday(item.Store, now)))
                    .Select(item => new SeasonalCardMyTaskStoreDto
                    {
                        StoreCode = item.Row.StoreCode,
                        StoreName = item.StoreName,
                        IsCompleted = item.IsCompleted,
                        DaysLeft = state.DueDate.DayNumber - StoreCashClock.GetStoreToday(item.Store, now).DayNumber,
                        AlertedAt = StoreCashClock.AsUtc(item.Row.LastRemindedAtUtc ?? item.Row.AddedAtUtc),
                        Suppliers = item.Suppliers.Select(ToSupplierProgress).ToList(),
                    })
                    .ToList();
                if (stores.Count == 0)
                {
                    continue;
                }

                result.PendingCount += stores.Count(item => !item.IsCompleted);
                result.Tasks.Add(new SeasonalCardMyTaskDto
                {
                    TaskGuid = state.Task.TaskGuid,
                    SeasonYear = state.Task.SeasonYear,
                    CardType = state.Task.CardType,
                    CardTypeName = SeasonalCardCatalogSeedData.GetCardTypeName(state.Task.CardType),
                    DueDate = FormatDate(state.DueDate),
                    ClosesOn = FormatDate(state.ClosesOn),
                    Message = state.Task.Message,
                    Stores = stores,
                });
            }

            return ApiResponse<SeasonalCardMyTasksDto>.OK(result);
        }

        public async Task<ApiResponse<bool>> MarkSeenAsync(string taskGuid)
        {
            var guid = taskGuid?.Trim() ?? string.Empty;
            var state = (await LoadMyStatesAsync(guid)).FirstOrDefault();
            var codes = state?.Stores
                .Where(item => !item.IsCompleted && item.Row.FirstSeenAtUtc == null)
                .Select(item => item.Row.StoreCode)
                .ToList() ?? new List<string>();
            if (codes.Count == 0)
            {
                return ApiResponse<bool>.OK(false);
            }

            var now = NowUtc;
            var username = _currentUserService.GetCurrentUsername();
            // 只记第一次：同店两位店长同时打开时，条件里的 null 保证后到的不覆盖先到的。
            var updated = await _db.Updateable<SeasonalCardTaskStore>()
                .SetColumns(item => item.FirstSeenAtUtc == now)
                .SetColumns(item => item.FirstSeenByName == username)
                .Where(item => item.TaskGuid == guid && codes.Contains(item.StoreCode) && item.FirstSeenAtUtc == null)
                .ExecuteCommandAsync();
            return ApiResponse<bool>.OK(updated > 0);
        }

        /// <summary>当前账号可管理分店的进行中任务；管理员、仓库经理、没有可管理分店的账号都是空，App 就不弹窗。</summary>
        private async Task<List<SeasonalCardTaskState>> LoadMyStatesAsync(string? taskGuid)
        {
            // App 每次回到前台都会调用，平时没有任务，先查任务、没有就不再往下查。
            var tasks = await _db.Queryable<SeasonalCardTask>()
                .Where(item => item.Status == SeasonalCardTaskStatuses.Active)
                .WhereIF(taskGuid != null, item => item.TaskGuid == taskGuid)
                .OrderBy(item => item.DueDate)
                .ToListAsync();
            if (tasks.Count == 0)
            {
                return new List<SeasonalCardTaskState>();
            }

            var scope = await _scopeService.GetScopeAsync();
            return !scope.IsAllowed || scope.IsAdmin || scope.IsWarehouseWide || scope.StoreCodes.Count == 0
                ? new List<SeasonalCardTaskState>()
                : await SeasonalCardTaskState.LoadAsync(_db, tasks, scope.StoreCodes);
        }

        // ---- 公共部分 ----

        private async Task<SeasonalCardTaskState?> FindStateAsync(string taskGuid)
        {
            var guid = taskGuid?.Trim() ?? string.Empty;
            var tasks = await _db.Queryable<SeasonalCardTask>().Where(item => item.TaskGuid == guid).ToListAsync();
            return (await SeasonalCardTaskState.LoadAsync(_db, tasks)).FirstOrDefault();
        }

        private async Task<List<Store>> LoadEligibleStoresAsync() =>
            (await _db.Queryable<Store>()
                .Where(item => !item.IsDeleted && item.IsActive)
                .OrderBy(item => item.StoreCode)
                .ToListAsync())
            .Where(item => !_excludedStoreCodes.Contains(item.StoreCode))
            .ToList();

        private static (string Message, string Code)? CheckChangeable(SeasonalCardTaskState state, DateOnly today)
        {
            if (state.Task.Status != SeasonalCardTaskStatuses.Active)
            {
                return ("任务已经结束，不能再操作", "TASK_CLOSED");
            }

            return state.IsWindowOpen(today)
                ? null
                : ($"填报已在 {FormatDate(state.ClosesOn)} 关闭，不能再操作", "SEASONAL_CARD_WINDOW_CLOSED");
        }

        private sealed record ValidatedInput(
            DateOnly DueDate,
            string? Message,
            List<string> SupplierCodes,
            List<HBLocalSupplier> AddedSuppliers,
            List<string> StoreCodes,
            // 每家供应商指定的分店；值为 null = 所有分店都要填。
            Dictionary<string, List<string>?> SupplierStores,
            ApiResponse<SeasonalCardTaskSaveResultDto>? Error = null
        );

        /// <summary>
        /// 发送和修改共用的校验。existing 非空表示修改：任务里原有的分店、供应商、截止日期原样保留时不再校验，
        /// 免得某家店后来没了店长、或已经过了截止日，就连「给店长的话」都改不了。
        /// </summary>
        private async Task<ValidatedInput> ValidateAsync(
            SaveSeasonalCardTaskDto request,
            DateOnly closesOn,
            DateOnly today,
            SeasonalCardTaskState? existing
        )
        {
            static ValidatedInput Invalid(string message, string code) =>
                new(default, null, new(), new(), new(), new(), Fail(message, code));

            if (!DateOnly.TryParseExact(request.DueDate?.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dueDate))
            {
                return Invalid("请选择截止日期", "INVALID_DUE_DATE");
            }

            if (dueDate != existing?.DueDate && (dueDate < today || dueDate > closesOn))
            {
                return Invalid($"截止日期要在 {FormatDate(today)} 至 {FormatDate(closesOn)} 之间", "INVALID_DUE_DATE");
            }

            var message = string.IsNullOrWhiteSpace(request.Message) ? null : request.Message.Trim();
            if (message?.Length > MaxMessageLength)
            {
                return Invalid($"给店长的话不能超过 {MaxMessageLength} 个字", "MESSAGE_TOO_LONG");
            }

            var supplierCodes = Normalize(request.LocalSupplierCodes);
            if (supplierCodes.Count == 0)
            {
                return Invalid("请至少选择一家供应商", "SUPPLIER_REQUIRED");
            }

            var newSupplierCodes = supplierCodes
                .Except(existing?.Suppliers.Select(item => item.LocalSupplierCode) ?? [], StringComparer.OrdinalIgnoreCase)
                .ToList();
            // 名称快照以服务端查到的启用供应商为准，不信任客户端传入。
            var suppliers = newSupplierCodes.Count == 0
                ? new List<HBLocalSupplier>()
                : await _db.Queryable<HBLocalSupplier>()
                    .Where(item => !item.IsDeleted && item.Status == 1 && newSupplierCodes.Contains(item.LocalSupplierCode))
                    .ToListAsync();
            var suppliersByCode = suppliers.ToDictionary(item => item.LocalSupplierCode, StringComparer.OrdinalIgnoreCase);
            if (newSupplierCodes.Any(code => !suppliersByCode.ContainsKey(code)))
            {
                return Invalid("有供应商不存在或已停用，请刷新后重选", "SUPPLIER_NOT_FOUND");
            }

            var storeCodes = Normalize(request.StoreCodes);
            if (storeCodes.Count == 0)
            {
                return Invalid("请至少选择一家分店", "STORE_REQUIRED");
            }

            var newStoreCodes = storeCodes
                .Except(existing?.Stores.Select(item => item.Row.StoreCode) ?? [], StringComparer.OrdinalIgnoreCase)
                .ToList();
            var eligible = (newStoreCodes.Count == 0 ? new List<Store>() : await LoadEligibleStoresAsync())
                .ToDictionary(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
            var unknown = newStoreCodes.Where(code => !eligible.ContainsKey(code)).ToList();
            if (unknown.Count > 0)
            {
                return Invalid($"这些分店不存在、已停用或不参加填报：{string.Join("、", unknown)}", "STORE_NOT_FOUND");
            }

            var covered = (await SeasonalCardTaskManagers.LoadAsync(_db, newStoreCodes))
                .Select(item => item.StoreCode)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var withoutManager = newStoreCodes.Where(code => !covered.Contains(code)).ToList();
            if (withoutManager.Count > 0)
            {
                return Invalid(
                    $"这些分店没有店长账号，发不了：{string.Join("、", withoutManager.Select(code => $"{code} {eligible[code].StoreName}"))}",
                    "STORE_WITHOUT_MANAGER"
                );
            }

            // 统一成分店表里的写法。
            storeCodes = storeCodes.Select(code => eligible.TryGetValue(code, out var store) ? store.StoreCode : code).ToList();
            var assignedStores = ResolveAssignedStores(request.SupplierStores, existing);
            var supplierStores = new Dictionary<string, List<string>?>(StringComparer.OrdinalIgnoreCase);
            foreach (var code in supplierCodes)
            {
                // 只留任务里有的分店：从任务里去掉一家店时，不用再逐个供应商改一遍。
                var stores = assignedStores.GetValueOrDefault(code) is { } assigned
                    ? storeCodes.Where(storeCode => SeasonalCardTaskSupplierStores.Includes(assigned, storeCode)).ToList()
                    : null;
                if (stores is { Count: 0 })
                {
                    // 不能当成「所有分店」：那样会让不相干的店突然多一项要填。
                    return Invalid($"请选择哪些分店要填供应商 {code}", "SUPPLIER_STORE_REQUIRED");
                }

                supplierStores[code] = stores;
            }

            // 一家供应商都不用填的店永远完成不了，不能留在任务里。
            var idleStores = storeCodes
                .Where(code => !supplierStores.Values.Any(stores => SeasonalCardTaskSupplierStores.Includes(stores, code)))
                .ToList();
            if (idleStores.Count > 0)
            {
                return Invalid($"这些分店没有要填的供应商：{string.Join("、", idleStores)}", "STORE_WITHOUT_SUPPLIER");
            }

            return new ValidatedInput(
                dueDate,
                message,
                supplierCodes,
                // 按请求里的顺序落库，后台表格和 App 清单就按发送人选的顺序显示。
                newSupplierCodes.Select(code => suppliersByCode[code]).ToList(),
                storeCodes,
                supplierStores
            );
        }

        /// <summary>请求里没带「供应商指定分店」时沿用任务原来的：旧版网页改个截止日期，不能把只给几家店的供应商变成所有店都要填。</summary>
        private static Dictionary<string, List<string>?> ResolveAssignedStores(
            List<SeasonalCardTaskSupplierStoresDto>? requested,
            SeasonalCardTaskState? existing
        ) => requested == null
            ? (existing?.Suppliers ?? []).ToDictionary(
                item => item.LocalSupplierCode,
                item => SeasonalCardTaskSupplierStores.Parse(item.StoreCodes),
                StringComparer.OrdinalIgnoreCase)
            : requested
                .Where(item => !string.IsNullOrWhiteSpace(item?.LocalSupplierCode))
                .GroupBy(item => item.LocalSupplierCode.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => (List<string>?)Normalize(group.SelectMany(item => item.StoreCodes ?? [])),
                    StringComparer.OrdinalIgnoreCase);

        private async Task<ApiResponse<SeasonalCardTaskSaveResultDto>> BuildSaveResultAsync(
            SeasonalCardTaskState state,
            IReadOnlyCollection<SeasonalCardTaskStoreState> toNotify,
            string dedupeSuffix,
            string message
        )
        {
            var notify = new SeasonalCardTaskNotifyResultDto();
            try
            {
                var outcome = await _notifier.NotifyAsync(state, toNotify, SeasonalCardTaskNoticeKind.New, dedupeSuffix);
                notify = ToNotifyResult(toNotify.Count, outcome);
            }
            catch (Exception ex)
            {
                // 任务已经提交，通知整个失败也要如实返回「已发送」，否则用户会再点一次。
                notify.PendingStoreCount = toNotify.Count;
                _logger.LogWarning(ex, "贺卡任务通知失败，任务已生效: Task={TaskGuid}", state.Task.TaskGuid);
            }

            return ApiResponse<SeasonalCardTaskSaveResultDto>.OK(
                new SeasonalCardTaskSaveResultDto { Task = await BuildDetailAsync(state), Notify = notify },
                message
            );
        }

        private async Task<SeasonalCardTaskDetailDto> BuildDetailAsync(SeasonalCardTaskState state)
        {
            var managers = await SeasonalCardTaskManagers.LoadAsync(_db, state.Stores.Select(item => item.Row.StoreCode));
            var reachable = await SeasonalCardTaskManagers.LoadPushReachableAsync(_db, managers);
            var managersByStore = managers.ToLookup(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
            var detail = FillSummary(new SeasonalCardTaskDetailDto(), state, SydneyToday);
            detail.Stores = state.Stores
                // 填了一部分的排最前，其次没开始的，最后是已完成的；同组按分店编码（LoadAsync 已排好）。
                .OrderBy(item => item.IsCompleted ? 2 : item.DoneCount > 0 ? 0 : 1)
                .Select(item =>
                {
                    var suppliers = item.Suppliers.Select(ToSupplierProgress).ToList();
                    var completedAt = item.CompletedAtUtc;
                    return new SeasonalCardTaskStoreRowDto
                    {
                        StoreCode = item.Row.StoreCode,
                        StoreName = item.StoreName,
                        IsCompleted = item.IsCompleted,
                        DoneSupplierCount = item.DoneCount,
                        Suppliers = suppliers,
                        TotalQuantity = suppliers.Sum(supplier => supplier.TotalQuantity ?? 0),
                        TotalAmount = suppliers.Sum(supplier => supplier.TotalAmount ?? 0m),
                        CompletedAt = StoreCashClock.AsUtc(completedAt),
                        CompletedBeforeSent = completedAt < item.Row.AddedAtUtc,
                        CompletedLate = completedAt != null
                            && StoreCashClock.GetStoreToday(item.Store, new DateTimeOffset(StoreCashClock.AsUtc(completedAt.Value))) > state.DueDate,
                        FirstSeenAt = StoreCashClock.AsUtc(item.Row.FirstSeenAtUtc),
                        FirstSeenByName = item.Row.FirstSeenByName,
                        LastRemindedAt = StoreCashClock.AsUtc(item.Row.LastRemindedAtUtc),
                        ManagerNames = managersByStore[item.Row.StoreCode].Select(manager => manager.Name).ToList(),
                        HasPushDevice = managersByStore[item.Row.StoreCode].Any(manager => reachable.Contains(manager.UserGuid)),
                    };
                })
                .ToList();
            return detail;
        }

        private static T FillSummary<T>(T dto, SeasonalCardTaskState state, DateOnly today)
            where T : SeasonalCardTaskSummaryDto
        {
            dto.TaskGuid = state.Task.TaskGuid;
            dto.SeasonYear = state.Task.SeasonYear;
            dto.CardType = state.Task.CardType;
            dto.CardTypeName = SeasonalCardCatalogSeedData.GetCardTypeName(state.Task.CardType);
            dto.DueDate = FormatDate(state.DueDate);
            dto.ClosesOn = FormatDate(state.ClosesOn);
            dto.DaysLeft = state.DueDate.DayNumber - today.DayNumber;
            dto.Status = state.Task.Status;
            dto.IsWindowOpen = state.IsWindowOpen(today);
            dto.Message = state.Task.Message;
            dto.SentAt = StoreCashClock.AsUtc(state.Task.SentAtUtc);
            dto.SentByName = state.Task.SentByName;
            dto.ClosedAt = StoreCashClock.AsUtc(state.Task.ClosedAtUtc);
            dto.ClosedByName = state.Task.ClosedByName;
            dto.Suppliers = state.Suppliers
                .Select(item => new SeasonalCardTaskSupplierDto
                {
                    LocalSupplierCode = item.LocalSupplierCode,
                    SupplierName = item.SupplierName,
                    StoreCodes = SeasonalCardTaskSupplierStores.Parse(item.StoreCodes),
                })
                .ToList();
            dto.StoreCount = state.Stores.Count;
            dto.CompletedStoreCount = state.Stores.Count(item => item.IsCompleted);
            dto.PartialStoreCount = state.Stores.Count(item => !item.IsCompleted && item.DoneCount > 0);
            dto.NotStartedStoreCount = state.Stores.Count(item => item.DoneCount == 0);
            return dto;
        }

        private static SeasonalCardTaskSupplierProgressDto ToSupplierProgress(SeasonalCardTaskSupplierState item)
        {
            var latest = item.CurrentBatch?.MaxBy(row => row.SubmittedAt);
            return new SeasonalCardTaskSupplierProgressDto
            {
                LocalSupplierCode = item.Supplier.LocalSupplierCode,
                SupplierName = item.Supplier.SupplierName,
                IsDone = latest != null,
                TotalQuantity = item.CurrentBatch?.Sum(row => row.RemainingQuantity),
                TotalAmount = item.CurrentBatch?.Sum(SeasonalCardBatchResolver.LineAmount),
                SubmittedAt = StoreCashClock.AsUtc(latest?.SubmittedAt),
                SubmittedByName = latest?.SubmittedByName,
            };
        }

        private static SeasonalCardTaskNotifyResultDto ToNotifyResult(int pendingCount, SeasonalCardTaskNotifyOutcome outcome) => new()
        {
            PendingStoreCount = pendingCount,
            NotifiedUserCount = outcome.NotifiedUserCount,
            FailedUserCount = outcome.FailedUserCount,
            StoresWithoutManager = outcome.StoresWithoutManager.Select(item => item.StoreName).ToList(),
        };

        private static List<SeasonalCardTaskSupplier> NewSuppliers(string taskGuid, ValidatedInput input) =>
            input.AddedSuppliers
                .Select(item => new SeasonalCardTaskSupplier
                {
                    TaskGuid = taskGuid,
                    LocalSupplierCode = item.LocalSupplierCode,
                    SupplierName = item.Name,
                    StoreCodes = SeasonalCardTaskSupplierStores.Format(input.SupplierStores.GetValueOrDefault(item.LocalSupplierCode)),
                })
                .ToList();

        private static List<SeasonalCardTaskStore> NewStores(string taskGuid, IEnumerable<string> storeCodes, DateTime nowUtc) =>
            storeCodes
                .Select(code => new SeasonalCardTaskStore { TaskGuid = taskGuid, StoreCode = code, AddedAtUtc = nowUtc })
                .ToList();

        private static List<string> Normalize(IEnumerable<string>? codes) =>
            (codes ?? [])
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

        private static ApiResponse<SeasonalCardTaskSaveResultDto> Fail(string message, string code) =>
            ApiResponse<SeasonalCardTaskSaveResultDto>.Error(message, code);

        private static ApiResponse<T> NotFound<T>() => ApiResponse<T>.Error("任务不存在", "TASK_NOT_FOUND");

        private static string FormatDate(DateOnly date) => date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    }
}
