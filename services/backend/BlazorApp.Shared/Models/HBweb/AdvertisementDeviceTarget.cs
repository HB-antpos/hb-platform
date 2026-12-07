using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Shared.Models.HBweb
{
    /// <summary>
    /// 广告投放设备：只有限制了设备的广告才有一行，没有行 = 全部设备。
    /// 两列二选一（CK_AdvertisementDeviceTarget_Mode）；格式统一由 AdvertisementDeviceTargets.Serialize 生成（",A,B,"），不要手工拼。
    ///
    /// 必须独立成表，不能加成 Advertisement 的列：POS API 启动时对 Advertisement 执行 CodeFirst.InitTables，
    /// SqlSugar 会删掉实体里没有的列，旧版 POS API 一重启或回滚，投放设备就全丢了。
    /// 同理，本实体也不要加进 POS API 的 InitTables 或 SqlSugarContext 的自动建表清单，
    /// 表只由迁移 20261207.002-advertisement-device-target 建。
    /// </summary>
    [SugarTable("AdvertisementDeviceTarget")]
    public class AdvertisementDeviceTarget
    {
        [SugarColumn(IsPrimaryKey = true, Length = 50)]
        public string AdvertisementId { get; set; } = string.Empty;

        /// <summary>按设备类型投放：Windows / iPadOS / AndroidTablet 的子集。</summary>
        [SugarColumn(Length = 100, IsNullable = true)]
        public string? TargetDeviceSystems { get; set; }

        /// <summary>指定单台：POS 设备编号（POSM_设备注册信息表.系统设备编号）；此时投放分店固定为这些设备所在分店。</summary>
        [SugarColumn(Length = 4000, IsNullable = true)]
        public string? TargetDeviceCodes { get; set; }
    }

    /// <summary>
    /// 广告投放设备的取值、存储格式与命中规则；主后台保存与 POS API 下发共用这一份，避免两边规则不一致。
    /// </summary>
    public static class AdvertisementDeviceTargets
    {
        /// <summary>有客显、会播广告的收银端；手持端（Android / iOS）不播广告，不能作为投放目标。</summary>
        public static IReadOnlyList<string> SupportedSystems { get; } =
        [
            DeviceRegistrationDeviceSystems.Windows,
            DeviceRegistrationDeviceSystems.AndroidTablet,
            DeviceRegistrationDeviceSystems.IpadOs,
        ];

        private const char Separator = ',';

        /// <summary>大小写不敏感地规范成登记表里的写法；不是可投放的设备类型返回 null。</summary>
        public static string? NormalizeSystem(string? value)
        {
            var trimmed = value?.Trim();
            return SupportedSystems.FirstOrDefault(system =>
                string.Equals(system, trimmed, StringComparison.OrdinalIgnoreCase));
        }

        /// <summary>存成首尾都带分隔符的 ",A,B,"，后台筛选可用 Contains(",A,") 精确匹配整项；空集合存 NULL。</summary>
        public static string? Serialize(IEnumerable<string> values)
        {
            var items = values.ToList();
            return items.Count == 0 ? null : $"{Separator}{string.Join(Separator, items)}{Separator}";
        }

        public static IReadOnlyList<string> Parse(string? stored)
        {
            return (stored ?? string.Empty).Split(
                Separator,
                StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        }

        /// <summary>
        /// 这台设备是否在广告的投放设备范围内（分店范围另行判断）。
        /// 指定了单台就只认设备编号；否则按设备类型；没有投放设备记录（target 为 null）则全部设备可播。
        /// 设备身份缺失时，有限制的广告一律不播。
        /// </summary>
        public static bool IsTargeted(AdvertisementDeviceTarget? target, string? deviceSystem, string? deviceCode)
        {
            var codes = Parse(target?.TargetDeviceCodes);
            if (codes.Count > 0)
            {
                return codes.Contains((deviceCode ?? string.Empty).Trim(), StringComparer.OrdinalIgnoreCase);
            }

            var systems = Parse(target?.TargetDeviceSystems);
            return systems.Count == 0
                || (NormalizeSystem(deviceSystem) is { } system
                    && systems.Contains(system, StringComparer.OrdinalIgnoreCase));
        }
    }
}
