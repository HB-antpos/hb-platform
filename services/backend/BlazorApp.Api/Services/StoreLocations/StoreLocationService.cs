using BlazorApp.Api.Data;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.StoreLocations;

/// <summary>分店位置（经纬度）的读取与维护。位置只由后台人工填写，系统不推测、不自动写入。</summary>
public interface IStoreLocationService
{
    Task<ApiResponse<List<StoreLocationDto>>> GetAllAsync();
    Task<ApiResponse<StoreLocationDto>> SetAsync(string storeGuid, SetStoreLocationDto request, string? updatedBy);
    Task<ApiResponse<bool>> ClearAsync(string storeGuid);
}

public sealed class StoreLocationService : IStoreLocationService
{
    // 分店都在澳大利亚。限定范围能当场拦下最常见的两种填错：经纬度填反、纬度漏了负号。
    private const double MinLatitude = -44;
    private const double MaxLatitude = -10;
    private const double MinLongitude = 112;
    private const double MaxLongitude = 154;
    private const int MaxUpdatedByLength = 100;

    private readonly ISqlSugarClient _db;
    private readonly TimeProvider _timeProvider;

    public StoreLocationService(SqlSugarContext context, TimeProvider timeProvider)
        : this(context.Db, timeProvider) { }

    internal StoreLocationService(ISqlSugarClient db, TimeProvider timeProvider)
    {
        _db = db;
        _timeProvider = timeProvider;
    }

    public async Task<ApiResponse<List<StoreLocationDto>>> GetAllAsync()
    {
        var rows = await _db.Queryable<StoreLocation>().ToListAsync();
        return ApiResponse<List<StoreLocationDto>>.OK(rows.Select(ToDto).ToList());
    }

    public async Task<ApiResponse<StoreLocationDto>> SetAsync(
        string storeGuid,
        SetStoreLocationDto request,
        string? updatedBy)
    {
        if (request.Latitude is not { } latitude || request.Longitude is not { } longitude)
        {
            return ApiResponse<StoreLocationDto>.Error("纬度和经度都要填写", "STORE_LOCATION_REQUIRED");
        }
        // NaN 与任何数比较都是 false，写成「在范围内才放行」可以一并挡住。
        if (!(latitude >= MinLatitude && latitude <= MaxLatitude
              && longitude >= MinLongitude && longitude <= MaxLongitude))
        {
            return ApiResponse<StoreLocationDto>.Error(
                "坐标不在澳大利亚范围内，请检查纬度和经度是否填反、纬度是否漏了负号",
                "STORE_LOCATION_OUT_OF_RANGE");
        }

        if (!await _db.Queryable<Store>().AnyAsync(item => item.StoreGUID == storeGuid && !item.IsDeleted))
        {
            return ApiResponse<StoreLocationDto>.Error("分店不存在", "STORE_NOT_FOUND");
        }

        var operatorName = updatedBy?.Trim();
        var row = new StoreLocation
        {
            StoreGUID = storeGuid,
            Latitude = latitude,
            Longitude = longitude,
            UpdatedAtUtc = _timeProvider.GetUtcNow().UtcDateTime,
            UpdatedBy = operatorName?.Length > MaxUpdatedByLength ? operatorName[..MaxUpdatedByLength] : operatorName,
        };
        // 有则改、无则加；一家店只有一行。
        await _db.Storageable(row).ExecuteCommandAsync();
        return ApiResponse<StoreLocationDto>.OK(ToDto(row), "分店位置已保存");
    }

    public async Task<ApiResponse<bool>> ClearAsync(string storeGuid)
    {
        await _db.Deleteable<StoreLocation>().Where(item => item.StoreGUID == storeGuid).ExecuteCommandAsync();
        return ApiResponse<bool>.OK(true, "分店位置已清除");
    }

    private static StoreLocationDto ToDto(StoreLocation item) => new()
    {
        StoreGuid = item.StoreGUID,
        Latitude = item.Latitude,
        Longitude = item.Longitude,
        UpdatedAtUtc = DateTime.SpecifyKind(item.UpdatedAtUtc, DateTimeKind.Utc),
        UpdatedBy = item.UpdatedBy,
    };
}
