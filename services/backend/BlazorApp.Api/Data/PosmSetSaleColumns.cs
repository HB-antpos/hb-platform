using System.Collections.Concurrent;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Data;

/// <summary>
/// 收银库的小票明细、退货记录有没有「卖的是套装哪个子项」三列（<see cref="SalesOrderDetailSetSale"/>）。
/// 列由 POS 接口加，主后台可能先上线：还没有的时候当作都没记过，查小票、算库存照旧，不报错。
/// </summary>
internal static class PosmSetSaleColumns
{
    private static readonly TimeSpan RecheckAfter = TimeSpan.FromMinutes(5);

    // 键是连接串。查到有就不再查；没有的隔几分钟再看一眼，POS 接口升级后主后台不用重启。
    private static readonly ConcurrentDictionary<string, (bool Exist, long CheckedAt)> Checked = new(StringComparer.Ordinal);

    public static bool Exist(ISqlSugarClient posm)
    {
        var key = posm.CurrentConnectionConfig.ConnectionString;
        var now = Environment.TickCount64;
        if (Checked.TryGetValue(key, out var last)
            && (last.Exist || now - last.CheckedAt < RecheckAfter.TotalMilliseconds))
        {
            return last.Exist;
        }

        // 每张表的三列是一条语句加上的，看一列就够。
        var exist = HasMark(posm, "sales_order_detail") && HasMark(posm, "sales_return_record");
        Checked[key] = (exist, now);
        return exist;
    }

    /// <summary>
    /// 在投影里取这三列的写法，配合 SqlFunc.MappingColumn 用：还没加列时取空值，同一条查询加没加列都能跑。
    /// </summary>
    /// <param name="alias">联表查询里这张表的别名，也就是 lambda 的参数名；单表查询不用给。</param>
    public static (string Kind, string SetCodeId, string SetItemNumber) Select(bool exist, string? alias = null)
    {
        if (!exist)
        {
            return ("CAST(NULL AS tinyint)", "CAST(NULL AS nvarchar(50))", "CAST(NULL AS nvarchar(50))");
        }
        var prefix = alias == null ? string.Empty : $"[{alias}].";
        return (
            $"{prefix}[{nameof(SalesOrderDetailSetSale.SetSaleKind)}]",
            $"{prefix}[{nameof(SalesOrderDetailSetSale.SetCodeId)}]",
            $"{prefix}[{nameof(SalesOrderDetailSetSale.SetItemNumber)}]");
    }

    private static bool HasMark(ISqlSugarClient posm, string table) =>
        posm.DbMaintenance.IsAnyColumn(table, nameof(SalesOrderDetailSetSale.SetSaleKind), false);
}
