using System.Text.Json;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services.PosApiEntry;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 设备管家页面上的「收银端」：这台平板当前注册的收银端 ID，以及它在收银端登记表里的状态。
/// ID 的唯一来源是平板自己：收银 App 登录后报给管家，管家随心跳带上来（心跳的 cashier 一节）。
/// 登记表里的硬件识别码是收银 App 随机生成的，和平板序列号没有任何关系，没法反过来按硬件去匹配。
/// </summary>
public sealed partial class DeviceAgentService
{
    /// <summary>平板自己报的收银端身份；<see cref="ReportedAtMs"/> 是收银 App 报给管家的时刻（平板时钟）。</summary>
    internal sealed record CashierLink(string DeviceCode, string? StoreCode, long ReportedAtMs);

    /// <summary>一次列表 / 单台查询要用的对照数据。<see cref="Registers"/> 为 null 表示登记表这次没查到（库不通或没接）。</summary>
    internal sealed record CashierRegisterLookup(
        IReadOnlyDictionary<string, DeviceAgentCashierRegisterRow>? Registers,
        IReadOnlyDictionary<string, Guid> CurrentHolders);

    /// <summary>读心跳里的 cashier 一节；没报过、读不懂或 ID 是空的都返回 null。</summary>
    internal static CashierLink? ReadCashierLink(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("cashier", out var cashier)
            || cashier.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        // 长度与登记表的 系统设备编号 / 分店代码 列一致。
        var deviceCode = ReadString(cashier, "deviceCode", 50);
        return deviceCode is null
            ? null
            : new CashierLink(deviceCode, ReadString(cashier, "storeCode", 50), ReadLong(cashier, "reportedAtMs") ?? 0);
    }

    /// <summary>
    /// 查这批平板报的收银端 ID 在登记表里的样子，并算出每个 ID 现在归哪条管家记录。
    /// 登记表查不到只影响「收银端」这一项：记日志、按「状态未知」显示，不能让整个设备列表打不开。
    /// </summary>
    private async Task<CashierRegisterLookup> LoadCashierRegistersAsync(IReadOnlyCollection<DeviceAgentDevice> devices)
    {
        var links = devices
            .Where(item => item.RevokedAtUtc is null)
            .Select(item => (Device: item, Link: ReadCashierLink(ParseHeartbeat(item.LastHeartbeatJson))))
            .Where(item => item.Link is not null)
            .ToList();

        // 同一个 ID 出现在两条没吊销的管家记录里（平板恢复出厂后重新开通、旧记录还没吊销）：以最近报的那条为准。
        var holders = links
            .GroupBy(item => item.Link!.DeviceCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group
                    .OrderByDescending(item => item.Link!.ReportedAtMs)
                    .ThenByDescending(item => item.Device.LastHeartbeatAtUtc)
                    .First()
                    .Device.Id,
                StringComparer.OrdinalIgnoreCase);

        if (cashierRegisters is null)
        {
            return new CashierRegisterLookup(null, holders);
        }

        try
        {
            var rows = await cashierRegisters.LoadAsync(holders.Keys.ToList());
            // 编号理论上唯一；历史数据真有重复时，取启用的、最近有心跳的那条。
            var registers = rows
                .GroupBy(item => item.DeviceCode.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => group
                        .OrderByDescending(item => item.Status == DeviceAgentCashierRegisterStates.EnabledStatus)
                        .ThenByDescending(item => item.LastHeartbeatAt)
                        .First(),
                    StringComparer.OrdinalIgnoreCase);
            return new CashierRegisterLookup(registers, holders);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "设备管家：查收银端登记表失败，本次列表里收银端的登记状态按未知显示");
            return new CashierRegisterLookup(null, holders);
        }
    }

    /// <summary>单台版本：要把报了同一个 ID 的其他管家记录也带上，才知道这个 ID 现在归谁。</summary>
    private async Task<CashierRegisterLookup> LoadCashierRegisterAsync(DeviceAgentDevice device)
    {
        var candidates = new List<DeviceAgentDevice> { device };
        if (device.RevokedAtUtc is null && ReadCashierLink(ParseHeartbeat(device.LastHeartbeatJson)) is { } link)
        {
            // 这里只是粗筛（心跳原文里出现过这个 ID），真正的判断在 LoadCashierRegistersAsync 里按解析结果做。
            candidates.AddRange(await db.Queryable<DeviceAgentDevice>()
                .Where(item => !item.IsDeleted
                    && item.RevokedAtUtc == null
                    && item.Id != device.Id
                    && item.LastHeartbeatJson != null
                    && item.LastHeartbeatJson.Contains(link.DeviceCode))
                .ToListAsync());
        }

        return await LoadCashierRegistersAsync(candidates);
    }

    private static DeviceAgentDeviceDto WithCashierRegister(
        DeviceAgentDeviceDto dto,
        DeviceAgentDevice device,
        CashierRegisterLookup lookup,
        DateTime now)
    {
        dto.CashierRegister = BuildCashierRegister(device, lookup, now);
        return dto;
    }

    internal static DeviceAgentCashierRegisterDto BuildCashierRegister(
        DeviceAgentDevice device,
        CashierRegisterLookup lookup,
        DateTime now)
    {
        var heartbeat = ParseHeartbeat(device.LastHeartbeatJson);
        var link = ReadCashierLink(heartbeat);
        var installedVersion = ReadInstalledCashierVersion(heartbeat);
        var row = link is null ? null : lookup.Registers?.GetValueOrDefault(link.DeviceCode);
        // 门店以登记表为准；登记表没查到时退回收银 App 自己报的。
        var storeCode = string.IsNullOrWhiteSpace(row?.StoreCode) ? link?.StoreCode : row.StoreCode.Trim();
        var state = ResolveCashierRegisterState(device, heartbeat, link, installedVersion, storeCode, row, lookup);
        return new DeviceAgentCashierRegisterDto
        {
            DeviceCode = link?.DeviceCode,
            State = state,
            NeedsAttention = DeviceAgentCashierRegisterStates.NeedsAttention.Contains(state),
            StoreCode = storeCode,
            // 库里的「是否在线」断电后会一直停在 true，必须连心跳时间一起看，口径与「设备管理」页相同。
            Online = row is not null && PosApiEntryRules.IsOnline(row.IsOnline, row.LastHeartbeatAt, now),
            LastSeenAtUtc = DeviceRuntimeTime.AsUtc(row?.LastHeartbeatAt),
            ReportedAtUtc = link is { ReportedAtMs: > 0 } ? FromUnixMilliseconds(link.ReportedAtMs) : null,
            InstalledAppVersionCode = installedVersion,
            MinimumAppVersionCode = DeviceAgentCashierRegisterStates.MinimumCashierVersionCode,
        };
    }

    private static string ResolveCashierRegisterState(
        DeviceAgentDevice device,
        JsonElement? heartbeat,
        CashierLink? link,
        long? installedVersion,
        string? storeCode,
        DeviceAgentCashierRegisterRow? row,
        CashierRegisterLookup lookup)
    {
        // 吊销后心跳进不来，留着的是吊销前最后一次报的，只能当历史看。
        if (device.RevokedAtUtc is not null)
        {
            return DeviceAgentCashierRegisterStates.Revoked;
        }

        if (link is null)
        {
            // 没报上来：按「先解决哪个」的顺序说清为什么。
            if (heartbeat is null)
            {
                return DeviceAgentCashierRegisterStates.NoHeartbeat;
            }

            if (installedVersion is null)
            {
                return DeviceAgentCashierRegisterStates.AppMissing;
            }

            return installedVersion < DeviceAgentCashierRegisterStates.MinimumCashierVersionCode
                ? DeviceAgentCashierRegisterStates.AppTooOld
                : DeviceAgentCashierRegisterStates.NotReported;
        }

        if (lookup.CurrentHolders.TryGetValue(link.DeviceCode, out var holder) && holder != device.Id)
        {
            return DeviceAgentCashierRegisterStates.Superseded;
        }

        if (lookup.Registers is not null)
        {
            switch (row?.Status)
            {
                case DeviceAgentCashierRegisterStates.EnabledStatus:
                    break;
                case 0:
                    return DeviceAgentCashierRegisterStates.Disabled;
                case 2:
                    return DeviceAgentCashierRegisterStates.Locked;
                case -1:
                    return DeviceAgentCashierRegisterStates.Pending;
                default:
                    // 登记表里没有这个 ID，或状态是「未注册」。
                    return DeviceAgentCashierRegisterStates.NotRegistered;
            }
        }

        if (!string.IsNullOrEmpty(storeCode)
            && !string.Equals(storeCode, device.StoreCode?.Trim(), StringComparison.OrdinalIgnoreCase))
        {
            return DeviceAgentCashierRegisterStates.StoreMismatch;
        }

        return lookup.Registers is null ? DeviceAgentCashierRegisterStates.Unknown : DeviceAgentCashierRegisterStates.Ok;
    }

    /// <summary>心跳里报的收银 App 已装版本；没装、或心跳里没有这个应用为 null。</summary>
    private static long? ReadInstalledCashierVersion(JsonElement? heartbeat)
    {
        if (heartbeat is not { ValueKind: JsonValueKind.Object } root
            || !root.TryGetProperty("apps", out var apps)
            || apps.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        foreach (var app in apps.EnumerateArray())
        {
            if (app.ValueKind == JsonValueKind.Object
                && ReadString(app, "package", MaxPackageNameLength) == DeviceAgentPackages.Cashier)
            {
                return ReadLong(app, "installedVersionCode");
            }
        }

        return null;
    }

    /// <summary>平板时钟可能离谱，超出日期范围的当没报。</summary>
    private static DateTime? FromUnixMilliseconds(long value)
    {
        try
        {
            return DateTimeOffset.FromUnixTimeMilliseconds(value).UtcDateTime;
        }
        catch (ArgumentOutOfRangeException)
        {
            return null;
        }
    }
}
