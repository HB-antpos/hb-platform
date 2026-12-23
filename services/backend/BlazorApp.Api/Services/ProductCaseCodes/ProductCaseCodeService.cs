using BlazorApp.Api.Data;
using BlazorApp.Api.Utils;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.ProductCaseCodes;

/// <summary>外箱箱码对应的件数：读取和记住。件数只由人输入，系统不推测。</summary>
public interface IProductCaseCodeService
{
    Task<ApiResponse<ProductCaseCodeDto>> GetAsync(string? caseCode);
    Task<ApiResponse<ProductCaseCodeDto>> SetAsync(string? caseCode, SetProductCaseCodeDto? request, string? updatedBy);
}

public sealed class ProductCaseCodeService : IProductCaseCodeService
{
    // 与装箱、拣货的单商品件数上限一致。
    internal const int MaxPiecesPerCase = 100000;
    private const int MaxUpdatedByLength = 100;

    private readonly ISqlSugarClient _db;
    private readonly TimeProvider _timeProvider;

    public ProductCaseCodeService(SqlSugarContext context, TimeProvider timeProvider)
        : this(context.Db, timeProvider) { }

    internal ProductCaseCodeService(ISqlSugarClient db, TimeProvider timeProvider)
    {
        _db = db;
        _timeProvider = timeProvider;
    }

    public async Task<ApiResponse<ProductCaseCodeDto>> GetAsync(string? caseCode)
    {
        var code = caseCode?.Trim();
        if (BarcodeVariants.GetCaseCodeItemBarcode(code) == null)
        {
            return InvalidCode();
        }

        var row = await _db.Queryable<ProductCaseCode>().Where(item => item.CaseCode == code).FirstAsync();
        // 没记过不是错误：返回空件数，界面据此让人输入。
        return ApiResponse<ProductCaseCodeDto>.OK(row == null ? new ProductCaseCodeDto { CaseCode = code! } : ToDto(row));
    }

    public async Task<ApiResponse<ProductCaseCodeDto>> SetAsync(
        string? caseCode,
        SetProductCaseCodeDto? request,
        string? updatedBy)
    {
        var code = caseCode?.Trim();
        // 校验位不对的码多半是扫错，记下来只会误导下一个人。
        if (BarcodeVariants.GetCaseCodeItemBarcode(code) == null)
        {
            return InvalidCode();
        }
        if (request?.PiecesPerCase is not (> 0 and <= MaxPiecesPerCase))
        {
            return ApiResponse<ProductCaseCodeDto>.Error("件数超出范围", "CASE_CODE_PIECES_OUT_OF_RANGE");
        }

        var operatorName = updatedBy?.Trim();
        var row = new ProductCaseCode
        {
            CaseCode = code!,
            PiecesPerCase = request.PiecesPerCase.Value,
            UpdatedAtUtc = _timeProvider.GetUtcNow().UtcDateTime,
            UpdatedBy = operatorName?.Length > MaxUpdatedByLength ? operatorName[..MaxUpdatedByLength] : operatorName,
        };
        if (await UpdateAsync(row) == 0)
        {
            try
            {
                await _db.Insertable(row).ExecuteCommandAsync();
            }
            catch (Exception) when (_db.Queryable<ProductCaseCode>().Any(item => item.CaseCode == row.CaseCode))
            {
                // 两个人同时第一次记同一个箱码：后到的撞主键，改成更新，以后写的为准。
                await UpdateAsync(row);
            }
        }

        return ApiResponse<ProductCaseCodeDto>.OK(ToDto(row), "已记住这个箱码的件数");
    }

    private Task<int> UpdateAsync(ProductCaseCode row) => _db.Updateable(row).ExecuteCommandAsync();

    private static ApiResponse<ProductCaseCodeDto> InvalidCode() =>
        ApiResponse<ProductCaseCodeDto>.Error("不是有效的外箱箱码", "CASE_CODE_INVALID");

    private static ProductCaseCodeDto ToDto(ProductCaseCode row) => new()
    {
        CaseCode = row.CaseCode,
        PiecesPerCase = row.PiecesPerCase,
        UpdatedAtUtc = DateTime.SpecifyKind(row.UpdatedAtUtc, DateTimeKind.Utc),
        UpdatedBy = row.UpdatedBy,
    };
}
