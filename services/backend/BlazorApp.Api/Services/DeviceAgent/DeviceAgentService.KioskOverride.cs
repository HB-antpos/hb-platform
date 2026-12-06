using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 单台平板的锁机设置（设备级锁机）：跟随策略 / 强制锁机 / 强制不锁。
/// 只改主后台：管家每一轮同步都按下发的 kiosk.enabled 重新判定，所以设置改了之后最长一轮同步（约 15 分钟）生效，
/// 店员在桌面页点「立即同步」则马上生效，不用出新的管家安装包。
/// </summary>
public sealed partial class DeviceAgentService
{
    public const int MaxKioskOverrideNoteLength = 200;
    public const int MaxKioskOverrideHistory = 50;

    public async Task<ApiResponse<DeviceAgentDeviceDto>> SetKioskOverrideAsync(
        string? deviceId,
        DeviceAgentSetKioskOverrideRequest? request,
        string operatorName)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        // 只认三种取值；不像读库时那样把不认识的当跟随策略——请求写错了要明确报出来。
        var mode = request?.Mode?.Trim().ToLowerInvariant();
        if (mode is null || !DeviceAgentKioskOverrideModes.All.Contains(mode, StringComparer.Ordinal))
        {
            return Fail<DeviceAgentDeviceDto>(
                "锁机设置只能是跟随策略、强制锁机或强制不锁",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var note = request!.Note?.Trim();
        if (string.IsNullOrEmpty(note))
        {
            note = null;
        }
        else if (note.Length > MaxKioskOverrideNoteLength)
        {
            return Fail<DeviceAgentDeviceDto>(
                $"备注最多 {MaxKioskOverrideNoteLength} 个字",
                DeviceAgentErrorCodes.InvalidRequest);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentDeviceDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        // 吊销后的平板取不到策略，设置了也不会生效；锁着又被吊销的平板由管家自己解除（方案「退出与救援」第 4 条）。
        if (device.RevokedAtUtc is not null)
        {
            return Fail<DeviceAgentDeviceDto>("这台平板已被吊销，不能改锁机设置", DeviceAgentErrorCodes.DeviceRevoked);
        }

        var previous = DeviceAgentKioskOverrideModes.Normalize(device.KioskOverride);
        if (previous == mode && string.Equals(device.KioskOverrideNote, note, StringComparison.Ordinal))
        {
            // 什么都没变：不写记录，直接回当前状态（重复点保存不刷出一串记录）。
            return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
        }

        var now = UtcNow;
        // 跟随策略存成 null：库里「有值」就等于「这台平板被单独设置过」，与加列前的存量行一个意思。
        string? stored = mode == DeviceAgentKioskOverrideModes.Follow ? null : mode;
        var affected = 0;
        var transaction = await db.Ado.UseTranAsync(async () =>
        {
            // 要求这一刻仍未被吊销：同时有人点了吊销，以吊销为准，也就不写修改记录。
            affected = await db.Updateable<DeviceAgentDevice>()
                .SetColumns(item => new DeviceAgentDevice
                {
                    KioskOverride = stored,
                    KioskOverrideNote = note,
                    KioskOverrideChangedAtUtc = now,
                    KioskOverrideChangedBy = operatorName,
                    UpdatedAt = now,
                    UpdatedBy = operatorName,
                })
                .Where(item => item.Id == device.Id && item.RevokedAtUtc == null)
                .ExecuteCommandAsync();
            if (affected == 0)
            {
                return;
            }

            await db.Insertable(new DeviceAgentKioskOverrideChange
            {
                DeviceRowId = device.Id,
                DeviceId = device.DeviceId,
                StoreCode = device.StoreCode,
                FromMode = previous,
                ToMode = mode,
                Note = note,
                ChangedBy = operatorName,
                ChangedAtUtc = now,
                CreatedAt = now,
                CreatedBy = operatorName,
                UpdatedAt = now,
                UpdatedBy = operatorName,
            }).ExecuteCommandAsync();
        });
        if (!transaction.IsSuccess)
        {
            logger.LogError(
                transaction.ErrorException,
                "{Operator} 修改设备管家设备 {DeviceId} 的锁机设置失败",
                operatorName,
                normalizedId);
            return Fail<DeviceAgentDeviceDto>("保存锁机设置失败，请稍后重试", DeviceAgentErrorCodes.KioskOverrideSaveFailed);
        }

        device = await db.Queryable<DeviceAgentDevice>().FirstAsync(item => item.Id == device.Id);
        if (affected == 0)
        {
            return Fail<DeviceAgentDeviceDto>("这台平板已被吊销，不能改锁机设置", DeviceAgentErrorCodes.DeviceRevoked);
        }

        logger.LogInformation(
            "{Operator} 把设备管家设备 {DeviceId}（门店 {StoreCode}，序列号 {SerialNumber}）的锁机设置从 {FromMode} 改为 {ToMode}，备注 {Note}",
            operatorName,
            normalizedId,
            device.StoreCode,
            device.SerialNumber,
            previous,
            mode,
            note);
        return ApiResponse<DeviceAgentDeviceDto>.OK(await ToDtoAsync(device));
    }

    public async Task<ApiResponse<List<DeviceAgentKioskOverrideChangeDto>>> GetKioskOverrideHistoryAsync(string? deviceId)
    {
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<List<DeviceAgentKioskOverrideChangeDto>>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        // 吊销了的平板照样能看记录（追溯正是吊销前后最常用的时候）。
        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<List<DeviceAgentKioskOverrideChangeDto>>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var rows = await db.Queryable<DeviceAgentKioskOverrideChange>()
            .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id)
            .OrderBy(item => item.Id, SqlSugar.OrderByType.Desc)
            .Take(MaxKioskOverrideHistory)
            .ToListAsync();
        return ApiResponse<List<DeviceAgentKioskOverrideChangeDto>>.OK(rows
            .Select(item => new DeviceAgentKioskOverrideChangeDto
            {
                Id = item.Id,
                StoreCode = item.StoreCode,
                FromMode = DeviceAgentKioskOverrideModes.Normalize(item.FromMode),
                ToMode = DeviceAgentKioskOverrideModes.Normalize(item.ToMode),
                Note = item.Note,
                ChangedBy = item.ChangedBy,
                ChangedAtUtc = AsUtc(item.ChangedAtUtc),
            })
            .ToList());
    }

    /// <summary>当前策略里的「锁机」一节；还没存过策略、正文读不出来都按总开关关着。</summary>
    private async Task<DeviceAgentKioskPolicy?> LoadKioskPolicyAsync()
    {
        var row = await LoadPolicyRowAsync();
        return row is null ? null : ParseDocument(row.DocumentJson)?.Kiosk;
    }

    /// <summary>把本机锁机设置与「总部要求锁不锁、来源」填进设备 DTO。</summary>
    internal static DeviceAgentDeviceDto WithKioskOverride(
        DeviceAgentDeviceDto dto,
        DeviceAgentDevice device,
        DeviceAgentKioskPolicy? kiosk)
    {
        var decision = ResolveKiosk(kiosk, device.StoreCode, device.KioskOverride);
        dto.KioskOverride = DeviceAgentKioskOverrideModes.Normalize(device.KioskOverride);
        dto.KioskOverrideNote = device.KioskOverrideNote;
        dto.KioskOverrideChangedAtUtc = device.KioskOverrideChangedAtUtc is { } changedAt ? AsUtc(changedAt) : null;
        dto.KioskOverrideChangedBy = device.KioskOverrideChangedBy;
        dto.KioskEffectiveLocked = decision.Locked;
        dto.KioskEffectiveSource = decision.Source;
        return dto;
    }
}
