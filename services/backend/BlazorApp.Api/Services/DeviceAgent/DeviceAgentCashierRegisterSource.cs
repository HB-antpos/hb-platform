using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 收银端登记表里的一行，只带设备管家页面要用的几列。
/// 硬件识别码能换到设备授权码，这里刻意不取，也就不可能从设备管家的接口漏出去。
/// </summary>
public sealed class DeviceAgentCashierRegisterRow
{
    public string DeviceCode { get; set; } = string.Empty;
    public string? StoreCode { get; set; }

    /// <summary>-1 待确认、0 停用、1 启用、2 锁定、3 未注册。</summary>
    public int Status { get; set; }
    public bool IsOnline { get; set; }

    /// <summary>收银端最近一次运行状态心跳；库里存的就是 UTC。</summary>
    public DateTime? LastHeartbeatAt { get; set; }
}

/// <summary>按收银端 ID（如 POS_1042_0713）查收银端登记表。登记表在 POSM 库，设备管家自己的表在主库，所以单独抽出来。</summary>
public interface IDeviceAgentCashierRegisterSource
{
    Task<List<DeviceAgentCashierRegisterRow>> LoadAsync(IReadOnlyCollection<string> deviceCodes);
}

public sealed class PosmDeviceAgentCashierRegisterSource(ISqlSugarClient posmDb) : IDeviceAgentCashierRegisterSource
{
    /// <summary>
    /// POSM 连接默认的命令超时是 30 分钟（给统计用的）。这里只是给列表补一列，查不动就该早点放弃，
    /// 不能让整个设备管家页面陪着等。
    /// </summary>
    private const int CommandTimeoutSeconds = 5;

    public async Task<List<DeviceAgentCashierRegisterRow>> LoadAsync(IReadOnlyCollection<string> deviceCodes)
    {
        if (deviceCodes.Count == 0)
        {
            return new();
        }

        var codes = deviceCodes.ToList();
        var originalTimeout = posmDb.Ado.CommandTimeOut;
        posmDb.Ado.CommandTimeOut = CommandTimeoutSeconds;
        try
        {
            return await posmDb.Queryable<POSM_设备注册信息表>()
                .Where(item => codes.Contains(item.系统设备编号))
                .Select(item => new DeviceAgentCashierRegisterRow
                {
                    DeviceCode = item.系统设备编号,
                    StoreCode = item.分店代码,
                    Status = item.设备状态,
                    IsOnline = item.是否在线,
                    LastHeartbeatAt = item.最后心跳时间,
                })
                .ToListAsync();
        }
        finally
        {
            posmDb.Ado.CommandTimeOut = originalTimeout;
        }
    }
}
