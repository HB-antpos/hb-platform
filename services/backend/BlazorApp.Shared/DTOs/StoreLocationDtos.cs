namespace BlazorApp.Shared.DTOs
{
    /// <summary>已设置位置的分店；没设置的分店不返回。</summary>
    public class StoreLocationDto
    {
        public string StoreGuid { get; set; } = string.Empty;
        public double Latitude { get; set; }
        public double Longitude { get; set; }
        public DateTime UpdatedAtUtc { get; set; }
        public string? UpdatedBy { get; set; }
    }

    public class SetStoreLocationDto
    {
        /// <summary>可空只为区分「没传」和 0；两项都必填。</summary>
        public double? Latitude { get; set; }
        public double? Longitude { get; set; }
    }
}
