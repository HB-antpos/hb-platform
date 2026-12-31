using BlazorApp.Api.Data;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.PosSettings;

public interface IPosBalloonItemService
{
    Task<ApiResponse<List<PosBalloonItemDto>>> ListAsync(CancellationToken cancellationToken);

    Task<ApiResponse<List<PosBalloonItemLookupDto>>> LookupAsync(
        PosSettingsActor actor,
        PosBalloonItemLookupRequest request,
        CancellationToken cancellationToken);

    Task<ApiResponse<AddPosBalloonItemsResultDto>> AddAsync(
        PosSettingsActor actor,
        AddPosBalloonItemsRequest request,
        CancellationToken cancellationToken);

    Task<ApiResponse<bool>> RemoveAsync(
        PosSettingsActor actor,
        RemovePosBalloonItemRequest request,
        CancellationToken cancellationToken);
}

/// <summary>
/// 充气商品清单（全部门店共用一份）：后台查看、按货号查找、添加、移除。收银端由 POS 接口读同一张表下发。
/// 清单影响所有门店，所以「改」和全局层设置同一个门槛：只有管理员可以。查找只为添加服务，也按「改」处理。
/// </summary>
public sealed class PosBalloonItemService : IPosBalloonItemService
{
    /// <summary>一次查找或添加的上限。</summary>
    internal const int MaxBatchSize = 200;

    private readonly ISqlSugarClient _db;
    private readonly TimeProvider _timeProvider;

    public PosBalloonItemService(SqlSugarContext mainContext, TimeProvider timeProvider)
        : this(mainContext.Db, timeProvider) { }

    internal PosBalloonItemService(ISqlSugarClient db, TimeProvider timeProvider)
    {
        _db = db;
        _timeProvider = timeProvider;
    }

    public async Task<ApiResponse<List<PosBalloonItemDto>>> ListAsync(CancellationToken cancellationToken)
    {
        var rows = await _db.Queryable<PosBalloonInflationItem>()
            .Where(item => item.IsActive)
            .ToListAsync(cancellationToken);
        // 商品后来被删除也照样取主档的值，管理员才认得出是哪一个、要不要移除。
        var products = await LoadProductsAsync(rows.Select(row => row.ProductCode).ToList(), includeDeleted: true, cancellationToken);
        var suppliers = await LoadSupplierNamesAsync(products.Values, cancellationToken);
        var result = rows
            .Select(row =>
            {
                products.TryGetValue(row.ProductCode.Trim(), out var product);
                return new PosBalloonItemDto
                {
                    ProductCode = row.ProductCode,
                    ItemNumber = Clean(product?.ItemNumber) ?? row.ItemNumber,
                    ProductName = Clean(product?.ProductName) ?? row.ProductName,
                    SupplierName = SupplierNameOf(product, suppliers),
                    // 在清单里的行，最近一次改动就是「加入」（移除后重新加入会刷新），所以取 Updated 两列。
                    AddedAtUtc = DateTime.SpecifyKind(row.UpdatedAtUtc, DateTimeKind.Utc),
                    AddedByName = row.UpdatedBy,
                };
            })
            .OrderBy(item => item.ItemNumber, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.SupplierName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToList();
        return ApiResponse<List<PosBalloonItemDto>>.OK(result);
    }

    public async Task<ApiResponse<List<PosBalloonItemLookupDto>>> LookupAsync(
        PosSettingsActor actor,
        PosBalloonItemLookupRequest request,
        CancellationToken cancellationToken)
    {
        if (!actor.IsAdmin)
        {
            return AdminOnly<List<PosBalloonItemLookupDto>>();
        }

        var itemNumbers = Normalize(request?.ItemNumbers);
        if (itemNumbers.Count == 0)
        {
            return Fail<List<PosBalloonItemLookupDto>>("请输入货号", PosSettingsErrorCodes.InvalidRequest);
        }

        if (itemNumbers.Count > MaxBatchSize)
        {
            return Fail<List<PosBalloonItemLookupDto>>($"一次最多查找 {MaxBatchSize} 个货号", PosSettingsErrorCodes.InvalidRequest);
        }

        // 只忽略首尾空格和大小写，其他字符原样比较：L307 和 L307+ 是两个不同的货号。
        var keys = itemNumbers.Select(item => item.ToUpperInvariant()).ToList();
        var candidates = await _db.Queryable<Product>()
            .Where(product => !product.IsDeleted
                              && product.ProductCode != null
                              && product.ItemNumber != null
                              && keys.Contains(SqlFunc.ToUpper(product.ItemNumber.Trim())))
            .ToListAsync(cancellationToken);
        var suppliers = await LoadSupplierNamesAsync(candidates, cancellationToken);
        var codes = Normalize(candidates.Select(product => product.ProductCode!));
        var active = (await LoadRowsAsync(codes, cancellationToken)).Values
            .Where(row => row.IsActive)
            .Select(row => row.ProductCode.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        // 数据库的排序规则可能比这里宽（例如全角半角视为相同），所以按同一口径在内存里再对一次。
        var byItemNumber = candidates
            .Where(product => !string.IsNullOrWhiteSpace(product.ProductCode))
            .ToLookup(product => product.ItemNumber!.Trim(), StringComparer.OrdinalIgnoreCase);
        var result = itemNumbers
            .Select(itemNumber => new PosBalloonItemLookupDto
            {
                ItemNumber = itemNumber,
                Matches = byItemNumber[itemNumber]
                    .DistinctBy(product => product.ProductCode!.Trim(), StringComparer.OrdinalIgnoreCase)
                    .Select(product => new PosBalloonItemCandidateDto
                    {
                        ProductCode = product.ProductCode!.Trim(),
                        ItemNumber = Clean(product.ItemNumber),
                        ProductName = Clean(product.ProductName),
                        SupplierName = SupplierNameOf(product, suppliers),
                        AlreadyAdded = active.Contains(product.ProductCode!.Trim()),
                    })
                    .OrderBy(match => match.SupplierName, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(match => match.ProductCode, StringComparer.OrdinalIgnoreCase)
                    .ToList(),
            })
            .ToList();
        return ApiResponse<List<PosBalloonItemLookupDto>>.OK(result);
    }

    public async Task<ApiResponse<AddPosBalloonItemsResultDto>> AddAsync(
        PosSettingsActor actor,
        AddPosBalloonItemsRequest request,
        CancellationToken cancellationToken)
    {
        if (!actor.IsAdmin)
        {
            return AdminOnly<AddPosBalloonItemsResultDto>();
        }

        var codes = Normalize(request?.ProductCodes);
        if (codes.Count == 0)
        {
            return Fail<AddPosBalloonItemsResultDto>("请选择要添加的商品", PosSettingsErrorCodes.InvalidRequest);
        }

        if (codes.Count > MaxBatchSize)
        {
            return Fail<AddPosBalloonItemsResultDto>($"一次最多添加 {MaxBatchSize} 个商品", PosSettingsErrorCodes.InvalidRequest);
        }

        var products = await LoadProductsAsync(codes, includeDeleted: false, cancellationToken);
        var existing = await LoadRowsAsync(codes, cancellationToken);
        var now = _timeProvider.GetUtcNow().UtcDateTime;
        var userName = Truncate(actor.UserName, 100);

        var result = new AddPosBalloonItemsResultDto();
        var inserts = new List<PosBalloonInflationItem>();
        var updates = new List<PosBalloonInflationItem>();
        foreach (var code in codes)
        {
            existing.TryGetValue(code, out var row);
            if (row is { IsActive: true })
            {
                result.SkippedCount++;
                continue;
            }

            if (!products.TryGetValue(code, out var product))
            {
                result.InvalidProductCodes.Add(code);
                continue;
            }

            if (row is null)
            {
                // 编码存主档里的写法，POS 接口拿它和订单行的商品编码比对。
                row = new PosBalloonInflationItem { ProductCode = product.ProductCode!.Trim(), CreatedAtUtc = now, CreatedBy = userName };
                inserts.Add(row);
            }
            else
            {
                updates.Add(row);
            }

            row.ItemNumber = Clean(product.ItemNumber);
            row.ProductName = Clean(product.ProductName);
            row.IsActive = true;
            row.UpdatedAtUtc = now;
            row.UpdatedBy = userName;
        }

        result.AddedCount = inserts.Count + updates.Count;
        if (result.AddedCount == 0)
        {
            return ApiResponse<AddPosBalloonItemsResultDto>.OK(result);
        }

        await _db.Ado.BeginTranAsync();
        try
        {
            if (inserts.Count > 0)
            {
                await _db.Insertable(inserts).ExecuteCommandAsync(cancellationToken);
            }

            if (updates.Count > 0)
            {
                await _db.Updateable(updates).ExecuteCommandAsync(cancellationToken);
            }

            await _db.Ado.CommitTranAsync();
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }

        return ApiResponse<AddPosBalloonItemsResultDto>.OK(result);
    }

    public async Task<ApiResponse<bool>> RemoveAsync(
        PosSettingsActor actor,
        RemovePosBalloonItemRequest request,
        CancellationToken cancellationToken)
    {
        if (!actor.IsAdmin)
        {
            return AdminOnly<bool>();
        }

        var code = Clean(request?.ProductCode);
        if (code is null)
        {
            return Fail<bool>("请选择要移除的商品", PosSettingsErrorCodes.InvalidRequest);
        }

        var now = _timeProvider.GetUtcNow().UtcDateTime;
        var userName = Truncate(actor.UserName, 100);
        // 只停用不删行：留下谁在什么时候移除的，以后重新加入也接着用这一行。
        var affected = await _db.Updateable<PosBalloonInflationItem>()
            .SetColumns(item => new PosBalloonInflationItem { IsActive = false, UpdatedAtUtc = now, UpdatedBy = userName })
            .Where(item => item.ProductCode == code && item.IsActive)
            .ExecuteCommandAsync(cancellationToken);
        return affected == 0
            ? Fail<bool>("这个商品已经不在清单里", PosSettingsErrorCodes.NotFound)
            : ApiResponse<bool>.OK(true);
    }

    // ───────────────────────── 内部 ─────────────────────────

    private async Task<Dictionary<string, Product>> LoadProductsAsync(
        List<string> productCodes,
        bool includeDeleted,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, Product>(StringComparer.OrdinalIgnoreCase);
        foreach (var batch in productCodes.Chunk(500).Select(chunk => chunk.ToList()))
        {
            var rows = await _db.Queryable<Product>()
                .Where(product => batch.Contains(product.ProductCode!))
                .WhereIF(!includeDeleted, product => !product.IsDeleted)
                .ToListAsync(cancellationToken);
            // 主档的商品编码没有唯一约束：同一编码有多行时优先没删除的那行。
            foreach (var product in rows.OrderBy(product => product.IsDeleted))
            {
                result.TryAdd(product.ProductCode!.Trim(), product);
            }
        }

        return result;
    }

    private async Task<Dictionary<string, PosBalloonInflationItem>> LoadRowsAsync(
        List<string> productCodes,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, PosBalloonInflationItem>(StringComparer.OrdinalIgnoreCase);
        foreach (var batch in productCodes.Chunk(500).Select(chunk => chunk.ToList()))
        {
            foreach (var row in await _db.Queryable<PosBalloonInflationItem>()
                         .Where(item => batch.Contains(item.ProductCode))
                         .ToListAsync(cancellationToken))
            {
                result[row.ProductCode.Trim()] = row;
            }
        }

        return result;
    }

    private async Task<Dictionary<string, string>> LoadSupplierNamesAsync(
        IEnumerable<Product> products,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var codes = Normalize(products.Select(product => product.LocalSupplierCode ?? string.Empty));
        foreach (var batch in codes.Chunk(500).Select(chunk => chunk.ToList()))
        {
            foreach (var supplier in await _db.Queryable<HBLocalSupplier>()
                         .Where(item => batch.Contains(item.LocalSupplierCode))
                         .ToListAsync(cancellationToken))
            {
                result[supplier.LocalSupplierCode.Trim()] = supplier.Name;
            }
        }

        return result;
    }

    /// <summary>供应商没登记时返回 null，由页面显示「供应商未登记」；不拿供应商编号顶替名称。</summary>
    private static string? SupplierNameOf(Product? product, IReadOnlyDictionary<string, string> suppliers) =>
        Clean(product?.LocalSupplierCode) is { } code && suppliers.TryGetValue(code, out var name) ? Clean(name) : null;

    /// <summary>去掉首尾空格和空项，不分大小写去重，保持录入顺序。</summary>
    private static List<string> Normalize(IEnumerable<string>? values) =>
        (values ?? [])
            .Select(value => value?.Trim() ?? string.Empty)
            .Where(value => value.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string Truncate(string value, int maxLength) => value.Length <= maxLength ? value : value[..maxLength];

    private static ApiResponse<T> AdminOnly<T>() =>
        Fail<T>("充气商品清单会影响所有门店，只有管理员可以修改", PosSettingsErrorCodes.Forbidden);

    private static ApiResponse<T> Fail<T>(string message, string code) => ApiResponse<T>.Error(message, code);
}
