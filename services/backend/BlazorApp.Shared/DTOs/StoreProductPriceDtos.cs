using System;

namespace BlazorApp.Shared.DTOs
{
    public class StoreProductPriceListDto
    {
        public string? ProductCode { get; set; }
        public string? ProductName { get; set; }
        public string? ProductImage { get; set; }
        public string? ItemNumber { get; set; }
        public string? Barcode { get; set; }
        public string? LocalSupplierCode { get; set; }
        public string? LocalSupplierName { get; set; }
        public int? ProductType { get; set; }
        public int? MiddlePackageQuantity { get; set; }
        public bool IsActive { get; set; }
        public DateTime? UpdatedAt { get; set; }
        public string? UpdatedBy { get; set; }

        public string? StoreCode { get; set; }
        public decimal? StorePurchasePrice { get; set; }
        public decimal? StoreRetailPrice { get; set; }
        public bool IsStoreAutoPricing { get; set; }
        public bool IsStoreSpecialProduct { get; set; }
        public decimal? DiscountRate { get; set; }

        /// <summary>
        /// 未删除的子码数量（多码条码 / 套装子项，含停用），列表「套装 · N」「多码 · N」用。
        /// </summary>
        public int SetCodeCount { get; set; }

        /// <summary>
        /// 关键字只通过子项条码命中本商品时，命中的子码条码（优先完整匹配、其次启用）；按货号、名称、主条码命中时为空。
        /// </summary>
        public string? MatchedSetBarcode { get; set; }

        /// <summary>
        /// 命中子码的类型：1 = 套装子项，2 = 多码条码。
        /// </summary>
        public int? MatchedSetType { get; set; }

        /// <summary>
        /// 命中子码是否启用；停用的子码也能搜到，列表会标「已停用」。
        /// </summary>
        public bool? MatchedSetActive { get; set; }

        /// <summary>
        /// 命中的子码总数（含 MatchedSetBarcode），大于 1 时列表显示「等 N 个」。
        /// </summary>
        public int MatchedSetCount { get; set; }
    }

    public class StoreProductPriceQueryDto
    {
        public string? StoreCode { get; set; }

        /// <summary>
        /// 多选分店；与 StoreCode 合并去重，选了多个分店时每个商品在每个分店各占一行。
        /// </summary>
        public List<string>? StoreCodes { get; set; }
        public string? Search { get; set; }
        public string? LocalSupplierCode { get; set; }
        public int PageNumber { get; set; } = 1;
        public int PageSize { get; set; } = 50;
        public string? SortBy { get; set; }
        public string? SortOrder { get; set; }

        public string? ProductName { get; set; }
        public string? ProductCode { get; set; }
        public string? ItemNumber { get; set; }
        public string? Barcode { get; set; }
        public int? ProductType { get; set; }
        public bool? IsActive { get; set; }
        public bool? IsSpecialProduct { get; set; }
        public decimal? PurchasePriceGt { get; set; }
        public decimal? PurchasePriceLt { get; set; }
        public decimal? RetailPriceGt { get; set; }
        public decimal? RetailPriceLt { get; set; }
    }
}
