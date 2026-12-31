using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 贺卡填报任务（迁移 20261231.002-seasonal-card-task）：后台发一次任务 = 一行，指定节日、供应商、分店和截止日期。
    /// 同一年份 + 节日最多一个进行中的任务，由带条件的唯一索引保证。
    /// 「完成没有」不存在这里：始终从填报记录（SeasonalCardRemainingSubmission）推算，避免两边对不上。
    /// </summary>
    [SugarTable("SeasonalCardTask")]
    public sealed class SeasonalCardTask
    {
        [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
        public string TaskGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false)]
        public int SeasonYear { get; set; }

        [SugarColumn(IsNullable = false)]
        public SeasonalCardType CardType { get; set; }

        /// <summary>截止日期（按门店本地日期理解，含当天）；不晚于填报开放窗口的最后一天。</summary>
        [SugarColumn(IsNullable = false, ColumnDataType = "date")]
        public DateTime DueDate { get; set; }

        /// <summary>给店长的话，选填，原样显示在 App 弹窗里。</summary>
        [SugarColumn(IsNullable = true, Length = 300)]
        public string? Message { get; set; }

        /// <summary>见 <see cref="SeasonalCardTaskStatuses"/>。</summary>
        [SugarColumn(IsNullable = false, Length = 20)]
        public string Status { get; set; } = SeasonalCardTaskStatuses.Active;

        [SugarColumn(IsNullable = false)]
        public DateTime SentAtUtc { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string SentByUserGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false, Length = 100)]
        public string SentByName { get; set; } = string.Empty;

        [SugarColumn(IsNullable = true)]
        public DateTime? UpdatedAtUtc { get; set; }

        [SugarColumn(IsNullable = true, Length = 100)]
        public string? UpdatedByName { get; set; }

        [SugarColumn(IsNullable = true)]
        public DateTime? ClosedAtUtc { get; set; }

        [SugarColumn(IsNullable = true, Length = 100)]
        public string? ClosedByName { get; set; }
    }

    public static class SeasonalCardTaskStatuses
    {
        public const string Active = "Active";
        public const string Closed = "Closed";
    }

    /// <summary>任务要求填报的供应商；一家分店要填的供应商都有生效的填报批次，这家分店才算完成。</summary>
    [SugarTable("SeasonalCardTaskSupplier")]
    public sealed class SeasonalCardTaskSupplier
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string TaskGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false, Length = 64)]
        public string LocalSupplierCode { get; set; } = string.Empty;

        /// <summary>发送时的供应商名称快照。</summary>
        [SugarColumn(IsNullable = false, Length = 128)]
        public string SupplierName { get; set; } = string.Empty;

        /// <summary>只有这些分店要填（逗号分隔的分店编码，迁移 20261231.003）；空 = 任务里的所有分店都要填。</summary>
        [SugarColumn(IsNullable = true, Length = 2000)]
        public string? StoreCodes { get; set; }
    }

    /// <summary>任务发给的分店。收件人不存：谁是店长按当前授权实时判断，换店长后新店长自动接手。</summary>
    [SugarTable("SeasonalCardTaskStore")]
    public sealed class SeasonalCardTaskStore
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string TaskGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false, Length = 50)]
        public string StoreCode { get; set; } = string.Empty;

        /// <summary>这家店加进任务的时间（发送时或之后修改任务时）；在此之前就填完的店不弹窗。</summary>
        [SugarColumn(IsNullable = false)]
        public DateTime AddedAtUtc { get; set; }

        /// <summary>店长第一次看到弹窗的时间，由 App 上报；只记第一次。</summary>
        [SugarColumn(IsNullable = true)]
        public DateTime? FirstSeenAtUtc { get; set; }

        [SugarColumn(IsNullable = true, Length = 100)]
        public string? FirstSeenByName { get; set; }

        /// <summary>最近一次催办（手动或自动）；App 看到比上次弹窗更新的催办就立刻再弹。</summary>
        [SugarColumn(IsNullable = true)]
        public DateTime? LastRemindedAtUtc { get; set; }
    }
}
