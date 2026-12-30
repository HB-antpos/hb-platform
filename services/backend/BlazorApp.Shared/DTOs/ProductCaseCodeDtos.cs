namespace BlazorApp.Shared.DTOs
{
    /// <summary>某个外箱箱码记住的件数；PiecesPerCase 为空表示还没人记过。</summary>
    public class ProductCaseCodeDto
    {
        public string CaseCode { get; set; } = string.Empty;
        public int? PiecesPerCase { get; set; }
        public DateTime? UpdatedAtUtc { get; set; }
        public string? UpdatedBy { get; set; }
    }

    public class SetProductCaseCodeDto
    {
        /// <summary>可空只为区分「没传」和 0；必填。</summary>
        public int? PiecesPerCase { get; set; }
    }
}
