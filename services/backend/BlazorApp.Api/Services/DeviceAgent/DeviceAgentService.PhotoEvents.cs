using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 远程拍照第 2 期：拍照审计明细（谁在什么时候下了拍照、看了 / 下载 / 保全 / 删除了哪张，平板何时传上来、系统何时清掉）。
/// 只读查询，要 ViewPhoto 权限；查审计本身不再记审计。流水不自动清（保留年限等法务定）。
/// </summary>
public sealed partial class DeviceAgentService
{
    public async Task<ApiResponse<DeviceAgentPhotoEventPageDto>> GetPhotoEventsAsync(DeviceAgentPhotoEventQuery? query)
    {
        query ??= new DeviceAgentPhotoEventQuery();

        var days = query.Days ?? DeviceAgentPhotoValues.AuditDefaultDays;
        if (days is < 1 or > DeviceAgentPhotoValues.AuditMaxDays)
        {
            return Fail<DeviceAgentPhotoEventPageDto>(
                $"天数要在 1 到 {DeviceAgentPhotoValues.AuditMaxDays} 之间",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var page = query.Page ?? 1;
        var pageSize = query.PageSize ?? DeviceAgentPhotoValues.AuditDefaultPageSize;
        if (page < 1 || pageSize is < 1 or > DeviceAgentPhotoValues.AuditMaxPageSize)
        {
            return Fail<DeviceAgentPhotoEventPageDto>(
                $"页码从 1 开始，每页 1 到 {DeviceAgentPhotoValues.AuditMaxPageSize} 条",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var storeCode = TrimToNull(query.StoreCode);
        var deviceId = TrimToNull(query.DeviceId);
        var actor = TrimToNull(query.Actor);
        if (storeCode is { Length: > 40 } || deviceId is { Length: > 64 } || actor is { Length: > 100 })
        {
            return Fail<DeviceAgentPhotoEventPageDto>("筛选条件太长", DeviceAgentErrorCodes.InvalidRequest);
        }

        string? eventType = null;
        if (TrimToNull(query.EventType) is { } rawType)
        {
            eventType = DeviceAgentPhotoValues.EventTypes
                .FirstOrDefault(type => string.Equals(type, rawType, StringComparison.OrdinalIgnoreCase));
            if (eventType is null)
            {
                return Fail<DeviceAgentPhotoEventPageDto>("不认识的审计事件类型", DeviceAgentErrorCodes.InvalidRequest);
            }
        }

        if (query.CommandId is < 1)
        {
            return Fail<DeviceAgentPhotoEventPageDto>("指令号要是正整数", DeviceAgentErrorCodes.InvalidRequest);
        }

        var empty = new DeviceAgentPhotoEventPageDto { Days = days, Page = page, PageSize = pageSize };

        // 按平板筛：设备编号（32 位十六进制，按小写比）或序列号都认，先换成设备行主键（含已吊销的平板），
        // 一个都没有就直接回空页。店里习惯报序列号，所以两种都收。
        var deviceRowIds = new List<Guid>();
        if (deviceId is not null)
        {
            var deviceIdLower = deviceId.ToLowerInvariant();
            deviceRowIds = await db.Queryable<DeviceAgentDevice>()
                .Where(device => device.DeviceId == deviceIdLower || device.SerialNumber == deviceId)
                .Select(device => device.Id)
                .ToListAsync();
            if (deviceRowIds.Count == 0)
            {
                return ApiResponse<DeviceAgentPhotoEventPageDto>.OK(empty);
            }
        }

        var since = UtcNow.AddDays(-days);
        var commandId = query.CommandId ?? 0;
        // 操作人不分大小写：两边都转小写比较（流水量很小，不在乎用不上索引）。
        var actorLower = actor?.ToLowerInvariant() ?? string.Empty;
        var total = new RefAsync<int>(0);
        var rows = await db.Queryable<DeviceAgentPhotoEvent>()
            .Where(item => item.AtUtc >= since)
            .WhereIF(storeCode is not null, item => item.StoreCode == storeCode)
            .WhereIF(deviceId is not null, item => deviceRowIds.Contains(item.DeviceRowId))
            .WhereIF(eventType is not null, item => item.EventType == eventType)
            .WhereIF(actor is not null, item => item.Actor.ToLower() == actorLower)
            .WhereIF(query.CommandId is not null, item => item.CommandId == commandId)
            .OrderBy(item => item.AtUtc, OrderByType.Desc)
            .OrderBy(item => item.Id, OrderByType.Desc)
            .ToPageListAsync(page, pageSize, total);
        if (rows.Count == 0)
        {
            return ApiResponse<DeviceAgentPhotoEventPageDto>.OK(new DeviceAgentPhotoEventPageDto
            {
                Days = days,
                Page = page,
                PageSize = pageSize,
                Total = total.Value,
            });
        }

        // 补设备编号、序列号与照片编号 / 镜头：流水里只存了内部主键，一页最多 200 行，各补查一次。
        var rowDeviceIds = rows.Select(item => item.DeviceRowId).Distinct().ToList();
        var devicesByRow = (await db.Queryable<DeviceAgentDevice>()
                .Where(device => rowDeviceIds.Contains(device.Id))
                .Select(device => new { device.Id, device.DeviceId, device.SerialNumber })
                .ToListAsync())
            .ToDictionary(device => device.Id, device => (device.DeviceId, device.SerialNumber));

        var photoRowIds = rows.Where(item => item.PhotoId is not null).Select(item => item.PhotoId!.Value).Distinct().ToList();
        var photosById = photoRowIds.Count == 0
            ? new Dictionary<long, (Guid PhotoGuid, string Lens)>()
            : (await db.Queryable<DeviceAgentPhoto>()
                    .Where(photo => photoRowIds.Contains(photo.Id))
                    .Select(photo => new { photo.Id, photo.PhotoGuid, photo.Lens })
                    .ToListAsync())
                .ToDictionary(photo => photo.Id, photo => (photo.PhotoGuid, photo.Lens));

        var items = rows.Select(item =>
        {
            (Guid PhotoGuid, string Lens)? photo = item.PhotoId is { } photoId && photosById.TryGetValue(photoId, out var found)
                ? found
                : null;
            var hasDevice = devicesByRow.TryGetValue(item.DeviceRowId, out var deviceRow);
            return new DeviceAgentPhotoEventDto
            {
                Id = item.Id,
                AtUtc = AsUtc(item.AtUtc),
                EventType = item.EventType,
                Actor = item.Actor,
                ClientIp = item.ClientIp,
                CommandId = item.CommandId,
                DeviceId = hasDevice ? deviceRow.DeviceId : string.Empty,
                SerialNumber = hasDevice && !string.IsNullOrWhiteSpace(deviceRow.SerialNumber) ? deviceRow.SerialNumber.Trim() : null,
                StoreCode = item.StoreCode,
                ReasonCode = item.ReasonCode,
                Detail = item.Detail,
                PhotoId = photo?.PhotoGuid,
                Lens = photo?.Lens,
            };
        }).ToList();

        return ApiResponse<DeviceAgentPhotoEventPageDto>.OK(new DeviceAgentPhotoEventPageDto
        {
            Days = days,
            Page = page,
            PageSize = pageSize,
            Total = total.Value,
            Items = items,
        });
    }

    private static string? TrimToNull(string? value)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }
}
