using SqlSugar;

namespace BlazorApp.Shared.Models.POSM;

/// <summary>
/// 销售明细，外加「卖的是套装的哪个子项」三列。
/// 三列不直接加进 <see cref="SalesOrderDetail"/>：收单按那个实体整行写、报表按它整行读，
/// 收银库还没加列就换上新接口的话，订单会落不了库。要用这三列的地方先确认列已经加好，再用这个类。
/// </summary>
[SugarTable("sales_order_detail"), Tenant("HBPOSM")]
public class SalesOrderDetailSetSale : SalesOrderDetail
{
    /// <summary>卖的是哪个子项（主库 ProductSetCode.SetCodeId）；整套、没分出子项的为空。</summary>
    [SugarColumn(Length = 50, IsNullable = true)]
    public string? SetCodeId { get; set; }

    /// <summary>上面那个子项在卖的那一刻的货号（档案里没录货号的是它的条码），之后档案改了也不变。</summary>
    [SugarColumn(Length = 50, IsNullable = true)]
    public string? SetItemNumber { get; set; }

    /// <summary>套装标记，见 BlazorApp.Shared.Helper.ProductSetSaleKinds；不是套装、还没认过的为空。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? SetSaleKind { get; set; }
}

/// <summary>退货记录，外加同样的三列，说明见 <see cref="SalesOrderDetailSetSale"/>。</summary>
[SugarTable("sales_return_record"), Tenant("HBPOSM")]
public class SalesReturnRecordSetSale : SalesReturnRecord
{
    [SugarColumn(Length = 50, IsNullable = true)]
    public string? SetCodeId { get; set; }

    [SugarColumn(Length = 50, IsNullable = true)]
    public string? SetItemNumber { get; set; }

    [SugarColumn(IsNullable = true)]
    public byte? SetSaleKind { get; set; }
}
