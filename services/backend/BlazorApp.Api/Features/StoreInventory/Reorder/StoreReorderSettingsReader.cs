using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>一个供应商在一家店的订货参数（方案 3.9）。</summary>
/// <param name="MinOrderAmount">整单起订金额；没有要求为空。</param>
internal sealed record ReorderParameters(int OrderCycleDays, int LeadTimeDays, int SafetyDays, decimal? MinOrderAmount)
{
    public static readonly ReorderParameters Default = new(
        StoreReorderRules.DefaultOrderCycleDays, StoreReorderRules.DefaultLeadTimeDays, StoreReorderRules.DefaultSafetyDays, null);

    /// <summary>覆盖天数 = 订货周期 + 到货天数 + 安全天数：这次订的货要撑到下次订的货到店。</summary>
    public int CoverDays => OrderCycleDays + LeadTimeDays + SafetyDays;

    /// <summary>库存撑不到「到货 + 安全」天就是「该订了」。</summary>
    public int LeadSafetyDays => LeadTimeDays + SafetyDays;
}

/// <summary>「别店好卖」的门槛，总部可改。</summary>
/// <param name="MinStores">近 28 天至少几家店在卖。</param>
/// <param name="MinAverageSales">在卖的店近 28 天店均至少卖几件。</param>
/// <param name="DismissDays">分店点「不要」之后几天内不再出现。</param>
internal sealed record OpportunityThresholds(int MinStores, decimal MinAverageSales, int DismissDays)
{
    public static readonly OpportunityThresholds Default = new(
        StoreReorderRules.DefaultOpportunityMinStores,
        StoreReorderRules.DefaultOpportunityMinAverageSales,
        StoreReorderRules.DefaultOpportunityDismissDays);
}

/// <summary>一家店的全部订货参数：分店自己设的 → 供应商的默认 → 14 / 7 / 7。</summary>
internal sealed class StoreReorderSettings(
    IReadOnlyDictionary<string, LocalSupplierReorderSetting> supplierDefaults,
    IReadOnlyDictionary<string, LocalSupplierReorderSetting> storeOverrides,
    OpportunityThresholds thresholds)
{
    public OpportunityThresholds Thresholds { get; } = thresholds;

    public ReorderParameters For(string? supplierCode)
    {
        var code = supplierCode?.Trim() ?? string.Empty;
        var store = storeOverrides.GetValueOrDefault(code);
        var supplier = supplierDefaults.GetValueOrDefault(code);
        return new ReorderParameters(
            store?.OrderCycleDays ?? supplier?.OrderCycleDays ?? ReorderParameters.Default.OrderCycleDays,
            store?.LeadTimeDays ?? supplier?.LeadTimeDays ?? ReorderParameters.Default.LeadTimeDays,
            store?.SafetyDays ?? supplier?.SafetyDays ?? ReorderParameters.Default.SafetyDays,
            store?.MinOrderAmount ?? supplier?.MinOrderAmount);
    }

    /// <summary>这家店自己设过参数的供应商（页面上标「本店单独设置」）。</summary>
    public LocalSupplierReorderSetting? StoreOverride(string? supplierCode) =>
        storeOverrides.GetValueOrDefault(supplierCode?.Trim() ?? string.Empty);

    public LocalSupplierReorderSetting? SupplierDefault(string? supplierCode) =>
        supplierDefaults.GetValueOrDefault(supplierCode?.Trim() ?? string.Empty);
}

/// <summary>
/// 读 LocalSupplierReorderSetting。一张表放三种行：供应商的默认（StoreCode 空串）、某家店的覆盖、
/// 「别店好卖」的门槛（两个编码都是空串）。
/// </summary>
internal sealed class StoreReorderSettingsReader(ISqlSugarClient db)
{
    public async Task<StoreReorderSettings> LoadAsync(string storeCode)
    {
        var rows = await db.Queryable<LocalSupplierReorderSetting>()
            .Where(row => row.StoreCode == "" || row.StoreCode == storeCode)
            .ToListAsync();
        return new StoreReorderSettings(
            ByKey(rows.Where(row => row.StoreCode.Length == 0 && row.SupplierCode.Length > 0)),
            ByKey(rows.Where(row => row.StoreCode.Length > 0 && row.SupplierCode.Length > 0)),
            ToThresholds(rows.FirstOrDefault(row => row.StoreCode.Length == 0 && row.SupplierCode.Length == 0)));
    }

    public async Task<OpportunityThresholds> LoadThresholdsAsync() =>
        ToThresholds(await db.Queryable<LocalSupplierReorderSetting>().FirstAsync(row => row.StoreCode == "" && row.SupplierCode == ""));

    private static OpportunityThresholds ToThresholds(LocalSupplierReorderSetting? row) =>
        new(
            row?.OpportunityMinStores is > 0 ? row.OpportunityMinStores.Value : OpportunityThresholds.Default.MinStores,
            row?.OpportunityMinAverageSales is > 0 ? row.OpportunityMinAverageSales.Value : OpportunityThresholds.Default.MinAverageSales,
            row?.OpportunityDismissDays is > 0 ? row.OpportunityDismissDays.Value : OpportunityThresholds.Default.DismissDays);

    private static Dictionary<string, LocalSupplierReorderSetting> ByKey(IEnumerable<LocalSupplierReorderSetting> rows) =>
        rows.GroupBy(row => row.SupplierCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);
}

/// <summary>
/// 一家店的订货推荐同一时刻只有一处在写：每日重算、手工刷新、标「已下单」、加入订货都先拿这把锁。
/// 和分店库存的那把锁不是同一把：这里只读库存，不会挡住店里点入库。锁跟着事务走。
/// </summary>
internal static class StoreReorderLock
{
    private const int DefaultTimeoutMs = 10_000;

    private const string AcquireSql = """
        DECLARE @result int;
        EXEC @result = sys.sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
            @LockOwner = 'Transaction', @LockTimeout = @timeoutMs;
        SELECT @result;
        """;

    /// <returns>false = 等了一会儿还没轮到。</returns>
    public static async Task<bool> TryAcquireAsync(ISqlSugarClient db, string storeCode, int timeoutMs = DefaultTimeoutMs)
    {
        if (!db.Ado.IsAnyTran())
        {
            throw new InvalidOperationException("订货推荐的分店锁必须在事务里申请");
        }
        // SQLite（测试）同一时刻只有一个写事务，不需要这把锁。
        if (db.CurrentConnectionConfig.DbType != DbType.SqlServer)
        {
            return true;
        }
        return await db.Ado.GetIntAsync(
            AcquireSql,
            new SugarParameter("@resource", $"StoreReorder:{storeCode.Trim().ToUpperInvariant()}"),
            new SugarParameter("@timeoutMs", timeoutMs)) >= 0;
    }
}
