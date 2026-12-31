using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    /// <summary>任务里一家供应商在一家店的填报情况；没填时 CurrentBatch 为 null。</summary>
    internal sealed record SeasonalCardTaskSupplierState(
        SeasonalCardTaskSupplier Supplier,
        IReadOnlyList<SeasonalCardRemainingSubmission>? CurrentBatch,
        DateTime? FirstFilledAtUtc
    );

    /// <summary>供应商指定给哪些分店（SeasonalCardTaskSupplier.StoreCodes 的读写）；null = 任务里的所有分店。</summary>
    internal static class SeasonalCardTaskSupplierStores
    {
        public static List<string>? Parse(string? stored) => string.IsNullOrWhiteSpace(stored)
            ? null
            : stored.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

        public static string? Format(IReadOnlyCollection<string>? storeCodes) =>
            storeCodes == null ? null : string.Join(',', storeCodes);

        /// <summary>这家供应商要不要这家店填。</summary>
        public static bool Includes(IReadOnlyCollection<string>? supplierStores, string storeCode) =>
            supplierStores == null || supplierStores.Contains(storeCode, StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>
    /// 任务里一家店的完成情况。Suppliers 只含这家店要填的供应商。口径：这些供应商都有生效批次才算完成；
    /// 直接从填报记录推算，所以发送前填的、旧版 App 填的都算数，另外加填的供应商不影响完成。
    /// </summary>
    internal sealed record SeasonalCardTaskStoreState(
        SeasonalCardTaskStore Row,
        Store? Store,
        IReadOnlyList<SeasonalCardTaskSupplierState> Suppliers
    )
    {
        public int DoneCount => Suppliers.Count(item => item.CurrentBatch != null);
        public bool IsCompleted => Suppliers.Count > 0 && DoneCount == Suppliers.Count;

        /// <summary>最后一家供应商第一次填上的时间；之后改数量只产生新批次，不推迟完成时间。</summary>
        public DateTime? CompletedAtUtc => IsCompleted ? Suppliers.Max(item => item.FirstFilledAtUtc) : null;

        public string StoreName => Store?.StoreName ?? Row.StoreCode;
        public bool IsActiveStore => Store is { IsDeleted: false, IsActive: true };
    }

    internal sealed record SeasonalCardTaskState(
        SeasonalCardTask Task,
        IReadOnlyList<SeasonalCardTaskSupplier> Suppliers,
        IReadOnlyList<SeasonalCardTaskStoreState> Stores
    )
    {
        public DateOnly DueDate => StoreCashClock.FromColumn(Task.DueDate);
        public DateOnly OpensOn => SeasonalCardHolidayCalendar.GetHolidayDate(Task.CardType, Task.SeasonYear);
        public DateOnly ClosesOn => OpensOn.AddDays(SeasonalCardHolidayCalendar.OpenDaysAfterHoliday);

        public bool IsWindowOpen(DateOnly today) => today >= OpensOn && today <= ClosesOn;

        /// <summary>一次取齐几个任务的供应商、分店和填报记录；storeCodes 非空时只取这些分店。</summary>
        public static async Task<List<SeasonalCardTaskState>> LoadAsync(
            ISqlSugarClient db,
            IReadOnlyCollection<SeasonalCardTask> tasks,
            IReadOnlyCollection<string>? storeCodes = null
        )
        {
            if (tasks.Count == 0)
            {
                return new List<SeasonalCardTaskState>();
            }

            var taskGuids = tasks.Select(item => item.TaskGuid).ToList();
            var suppliers = (await db.Queryable<SeasonalCardTaskSupplier>()
                    .Where(item => taskGuids.Contains(item.TaskGuid))
                    .OrderBy(item => item.Id)
                    .ToListAsync())
                .ToLookup(item => item.TaskGuid, StringComparer.OrdinalIgnoreCase);
            var onlyStores = storeCodes?.ToList() ?? new List<string>();
            var filterStores = storeCodes != null;
            var taskStores = await db.Queryable<SeasonalCardTaskStore>()
                .Where(item => taskGuids.Contains(item.TaskGuid))
                .WhereIF(filterStores, item => onlyStores.Contains(item.StoreCode))
                .ToListAsync();
            var storesByTask = taskStores.ToLookup(item => item.TaskGuid, StringComparer.OrdinalIgnoreCase);
            var codes = taskStores.Select(item => item.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var stores = codes.Count == 0
                ? new Dictionary<string, Store>(StringComparer.OrdinalIgnoreCase)
                : (await db.Queryable<Store>().Where(item => codes.Contains(item.StoreCode)).ToListAsync())
                    // 编码理论上唯一；万一有同编码的已删旧行，认没删的那一行。
                    .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(
                        group => group.Key,
                        group => group.OrderBy(item => item.IsDeleted).ThenByDescending(item => item.IsActive).First(),
                        StringComparer.OrdinalIgnoreCase
                    );

            var result = new List<SeasonalCardTaskState>();
            foreach (var task in tasks)
            {
                var taskSuppliers = suppliers[task.TaskGuid].ToList();
                var rows = storesByTask[task.TaskGuid].ToList();
                var submissions = await LoadSubmissionsAsync(db, task.SeasonYear, task.CardType, rows.Select(item => item.StoreCode));
                result.Add(new SeasonalCardTaskState(
                    task,
                    taskSuppliers,
                    rows
                        .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                        .Select(item => new SeasonalCardTaskStoreState(
                            item,
                            stores.GetValueOrDefault(item.StoreCode),
                            ResolveSuppliers(
                                taskSuppliers.Where(supplier => SeasonalCardTaskSupplierStores.Includes(
                                    SeasonalCardTaskSupplierStores.Parse(supplier.StoreCodes), item.StoreCode)),
                                submissions[item.StoreCode]
                            )
                        ))
                        .ToList()
                ));
            }

            return result;
        }

        public static async Task<ILookup<string, SeasonalCardRemainingSubmission>> LoadSubmissionsAsync(
            ISqlSugarClient db,
            int seasonYear,
            SeasonalCardType cardType,
            IEnumerable<string> storeCodes
        )
        {
            var codes = storeCodes.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var rows = codes.Count == 0
                ? new List<SeasonalCardRemainingSubmission>()
                : await db.Queryable<SeasonalCardRemainingSubmission>()
                    .Where(item =>
                        !item.IsDeleted
                        && item.SeasonYear == seasonYear
                        && item.CardType == cardType
                        && codes.Contains(item.StoreCode)
                    )
                    .ToListAsync();
            return rows.ToLookup(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
        }

        private static List<SeasonalCardTaskSupplierState> ResolveSuppliers(
            IEnumerable<SeasonalCardTaskSupplier> suppliers,
            IEnumerable<SeasonalCardRemainingSubmission> submissions
        )
        {
            // 批量填报之前的历史行没有供应商，归不到任何一家，不算完成。
            var bySupplier = submissions.ToLookup(
                item => SeasonalCardBatchResolver.SupplierKey(item.LocalSupplierCode),
                StringComparer.OrdinalIgnoreCase
            );
            return suppliers
                .Select(supplier =>
                {
                    var rows = bySupplier[SeasonalCardBatchResolver.SupplierKey(supplier.LocalSupplierCode)].ToList();
                    return new SeasonalCardTaskSupplierState(
                        supplier,
                        SeasonalCardBatchResolver.FindLatestBatch(rows),
                        rows.Count == 0 ? null : rows.Min(item => item.SubmittedAt)
                    );
                })
                .ToList();
        }
    }

    /// <summary>能在 App 里看到弹窗的店长。</summary>
    internal sealed record SeasonalCardTaskManager(string StoreCode, string UserGuid, string Name);

    internal static class SeasonalCardTaskManagers
    {
        /// <summary>
        /// 每家店现在的店长：店长角色 + 「可管理」这家店（UserStore.IsPrimary）+ 账号启用。
        /// 兼任管理员或仓库经理的不算：App 端对这些账号不弹窗（见 GetMyTasksAsync），算进来会出现「发出去却没人看到」。
        /// </summary>
        public static async Task<List<SeasonalCardTaskManager>> LoadAsync(
            ISqlSugarClient db,
            IEnumerable<string> storeCodes
        )
        {
            var codes = storeCodes.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (codes.Count == 0)
            {
                return new List<SeasonalCardTaskManager>();
            }

            var roleNames = Permissions.StoreManagerRoleNames
                .Concat(Permissions.SuperAdminRoleNames)
                .Concat(Permissions.WarehouseManagerRoleNames)
                .ToList();
            var roles = await db.Queryable<UserRole>()
                .InnerJoin<Role>((link, role) => link.RoleGUID == role.RoleGUID)
                .Where((link, role) =>
                    !link.IsDeleted && !role.IsDeleted && role.IsActive && roleNames.Contains(role.RoleName))
                .Select((link, role) => new { link.UserGUID, role.RoleName })
                .ToListAsync();
            var managerGuids = roles
                .GroupBy(item => item.UserGUID, StringComparer.OrdinalIgnoreCase)
                .Where(group => group.All(item => Permissions.IsStoreManagerRole(item.RoleName)))
                .Select(group => group.Key)
                .ToList();
            if (managerGuids.Count == 0)
            {
                return new List<SeasonalCardTaskManager>();
            }

            var links = await db.Queryable<UserStore>()
                .InnerJoin<Store>((link, store) => link.StoreGUID == store.StoreGUID)
                .InnerJoin<User>((link, store, user) => link.UserGUID == user.UserGUID)
                .Where((link, store, user) =>
                    link.IsPrimary
                    && !link.IsDeleted
                    && !store.IsDeleted
                    && user.IsActive
                    && !user.IsDeleted
                    && codes.Contains(store.StoreCode)
                    && managerGuids.Contains(user.UserGUID))
                .Select((link, store, user) => new
                {
                    store.StoreCode,
                    user.UserGUID,
                    user.Nickname,
                    user.GivenName,
                    user.FamilyName,
                    user.FullName,
                    user.Username,
                })
                .ToListAsync();
            return links
                .DistinctBy(item => (item.StoreCode.ToUpperInvariant(), item.UserGUID.ToUpperInvariant()))
                .Select(item => new SeasonalCardTaskManager(
                    item.StoreCode,
                    item.UserGUID,
                    PersonNameFormatter.ChatName(item.Nickname, item.GivenName, item.FamilyName, item.FullName, item.Username)
                ))
                .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ThenBy(item => item.Name, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        /// <summary>这些人里手机能收到推送的（有没撤销的推送令牌）。</summary>
        public static async Task<HashSet<string>> LoadPushReachableAsync(
            ISqlSugarClient db,
            IEnumerable<SeasonalCardTaskManager> managers
        )
        {
            var guids = managers.Select(item => item.UserGuid).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var reachable = guids.Count == 0
                ? new List<string>()
                : await db.Queryable<AppPushDevice>()
                    .Where(item => item.RevokedAtUtc == null && guids.Contains(item.UserGUID))
                    .Select(item => item.UserGUID)
                    .Distinct()
                    .ToListAsync();
            return reachable.ToHashSet(StringComparer.OrdinalIgnoreCase);
        }
    }
}
