namespace BlazorApp.Shared.DTOs;

// 充气商品清单（全部门店共用）管理接口的数据结构。路由前缀 api/react/v1/pos-settings/balloon-items。
// 商品一律用商品编码（ProductCode）识别；货号只用于录入和显示，同一个货号可能属于好几家供应商。

/// <summary>清单里的一个商品。货号、名称、供应商取商品主档当前值，主档查不到时用加入时的快照。</summary>
public sealed class PosBalloonItemDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? ProductName { get; set; }
    public string? SupplierName { get; set; }

    /// <summary>最近一次加入清单的时间和操作人。</summary>
    public DateTime AddedAtUtc { get; set; }
    public string AddedByName { get; set; } = string.Empty;
}

public sealed class PosBalloonItemLookupRequest
{
    /// <summary>一批货号，去掉首尾空格、不分大小写去重后最多 200 个。</summary>
    public List<string> ItemNumbers { get; set; } = [];
}

/// <summary>一个货号的查找结果：Matches 为空 = 没找到；多于一个 = 几家供应商都有这个货号，由用户选。</summary>
public sealed class PosBalloonItemLookupDto
{
    /// <summary>用户录入的货号（去掉首尾空格）。</summary>
    public string ItemNumber { get; set; } = string.Empty;

    public List<PosBalloonItemCandidateDto> Matches { get; set; } = [];
}

public sealed class PosBalloonItemCandidateDto
{
    public string ProductCode { get; set; } = string.Empty;
    public string? ItemNumber { get; set; }
    public string? ProductName { get; set; }
    public string? SupplierName { get; set; }

    /// <summary>已经在清单里，不用再加。</summary>
    public bool AlreadyAdded { get; set; }
}

public sealed class AddPosBalloonItemsRequest
{
    /// <summary>一批商品编码，去重后最多 200 个。</summary>
    public List<string> ProductCodes { get; set; } = [];
}

public sealed class AddPosBalloonItemsResultDto
{
    /// <summary>新加入（含移除后重新加入）的个数。</summary>
    public int AddedCount { get; set; }

    /// <summary>原来就在清单里、跳过的个数。</summary>
    public int SkippedCount { get; set; }

    /// <summary>商品不存在或已删除、没有加入的商品编码。</summary>
    public List<string> InvalidProductCodes { get; set; } = [];
}

public sealed class RemovePosBalloonItemRequest
{
    public string ProductCode { get; set; } = string.Empty;
}
