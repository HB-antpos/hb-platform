namespace BlazorApp.Shared.DTOs
{
    // 贺卡填报任务：后台发任务、看进度，店长 App 弹窗去填。填数量仍用 SeasonalCardRemainingDtos 里的整组提交。
    // 日期（截止日、窗口首末日）一律 yyyy-MM-dd；时间一律 UTC。

    // ---- 发送抽屉 ----

    public class SeasonalCardTaskOptionsDto
    {
        /// <summary>悉尼今天，yyyy-MM-dd。</summary>
        public string Today { get; set; } = string.Empty;
        public List<SeasonalCardTaskHolidayOptionDto> Holidays { get; set; } = new();
        public List<SeasonalCardTaskSupplierRefDto> Suppliers { get; set; } = new();
        public List<SeasonalCardTaskStoreOptionDto> Stores { get; set; } = new();
    }

    public class SeasonalCardTaskHolidayOptionDto
    {
        public SeasonalCardType CardType { get; set; }
        public string CardTypeName { get; set; } = string.Empty;
        public int SeasonYear { get; set; }

        /// <summary>今天能不能发：只有填报窗口开放中的节日能发。</summary>
        public bool IsOpen { get; set; }
        public string OpensOn { get; set; } = string.Empty;

        /// <summary>窗口最后一天，也是截止日期能选的最晚一天。</summary>
        public string ClosesOn { get; set; } = string.Empty;

        /// <summary>这个节日已有进行中的任务时给出任务号，此时只能去修改，不能再发一个。</summary>
        public string? ActiveTaskGuid { get; set; }

        /// <summary>开放中的节日已经填过的分店和供应商，抽屉据此实时算「几家会弹窗、几家已经填完」。</summary>
        public List<SeasonalCardTaskFilledStoreDto> FilledStores { get; set; } = new();
    }

    public class SeasonalCardTaskFilledStoreDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public List<string> LocalSupplierCodes { get; set; } = new();
    }

    public class SeasonalCardTaskSupplierRefDto
    {
        public string LocalSupplierCode { get; set; } = string.Empty;
        public string SupplierName { get; set; } = string.Empty;
    }

    public class SeasonalCardTaskStoreOptionDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
        public List<string> ManagerNames { get; set; } = new();

        /// <summary>没有店长账号的店发不了：没有人能看到弹窗。</summary>
        public bool CanSend { get; set; }

        /// <summary>至少有一位店长的手机能收到推送；false 时打开 App 仍会弹窗。</summary>
        public bool HasPushDevice { get; set; }
    }

    // ---- 发送、修改、催办 ----

    public class SaveSeasonalCardTaskDto
    {
        /// <summary>只在发送时使用；修改任务不能换节日。年份由开放窗口决定，不由客户端传。</summary>
        public SeasonalCardType CardType { get; set; }
        public string DueDate { get; set; } = string.Empty;
        public string? Message { get; set; }
        public List<string> LocalSupplierCodes { get; set; } = new();
        public List<string> StoreCodes { get; set; } = new();

        /// <summary>
        /// 只指定给部分分店的供应商；没列出的供应商所有分店都要填。
        /// 整个不传（旧版网页）= 修改时沿用原来的指定，发送时都不指定；要取消指定须传空列表。
        /// </summary>
        public List<SeasonalCardTaskSupplierStoresDto>? SupplierStores { get; set; }
    }

    public class SeasonalCardTaskSupplierStoresDto
    {
        public string LocalSupplierCode { get; set; } = string.Empty;
        public List<string> StoreCodes { get; set; } = new();
    }

    public class RemindSeasonalCardTaskDto
    {
        /// <summary>空 = 催办全部没完成的店。</summary>
        public List<string>? StoreCodes { get; set; }
    }

    public class SeasonalCardTaskNotifyResultDto
    {
        /// <summary>这次涉及的、还没填完的分店数。</summary>
        public int PendingStoreCount { get; set; }
        public int NotifiedUserCount { get; set; }

        /// <summary>推送没发出去的人数。任务照常生效，这些人打开 App 仍会弹窗。</summary>
        public int FailedUserCount { get; set; }

        /// <summary>现在没有店长账号、谁也通知不到的分店。</summary>
        public List<string> StoresWithoutManager { get; set; } = new();
    }

    public class SeasonalCardTaskSaveResultDto
    {
        public SeasonalCardTaskDetailDto Task { get; set; } = new();
        public SeasonalCardTaskNotifyResultDto Notify { get; set; } = new();
    }

    // ---- 后台列表和进度 ----

    public class SeasonalCardTaskSummaryDto
    {
        public string TaskGuid { get; set; } = string.Empty;
        public int SeasonYear { get; set; }
        public SeasonalCardType CardType { get; set; }
        public string CardTypeName { get; set; } = string.Empty;
        public string DueDate { get; set; } = string.Empty;
        public string ClosesOn { get; set; } = string.Empty;

        /// <summary>距截止日还有几天（按悉尼今天）；负数 = 已超期。</summary>
        public int DaysLeft { get; set; }

        /// <summary>Active / Closed。</summary>
        public string Status { get; set; } = string.Empty;

        /// <summary>填报窗口是否还开着；关闭后即使任务没结束也不再弹窗、不能催办。</summary>
        public bool IsWindowOpen { get; set; }
        public string? Message { get; set; }
        public DateTime SentAt { get; set; }
        public string SentByName { get; set; } = string.Empty;
        public DateTime? ClosedAt { get; set; }
        public string? ClosedByName { get; set; }
        public List<SeasonalCardTaskSupplierDto> Suppliers { get; set; } = new();
        public int StoreCount { get; set; }
        public int CompletedStoreCount { get; set; }

        /// <summary>填了一部分供应商的分店数。</summary>
        public int PartialStoreCount { get; set; }
        public int NotStartedStoreCount { get; set; }
    }

    public class SeasonalCardTaskSupplierDto : SeasonalCardTaskSupplierRefDto
    {
        /// <summary>只有这些分店要填；null = 任务里的所有分店都要填。</summary>
        public List<string>? StoreCodes { get; set; }
    }

    public class SeasonalCardTaskDetailDto : SeasonalCardTaskSummaryDto
    {
        /// <summary>没完成的排在前面。</summary>
        public List<SeasonalCardTaskStoreRowDto> Stores { get; set; } = new();
    }

    public class SeasonalCardTaskStoreRowDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
        public bool IsCompleted { get; set; }
        public int DoneSupplierCount { get; set; }

        /// <summary>这家店要填的供应商，按任务的供应商顺序；没指定给这家店的不在内。</summary>
        public List<SeasonalCardTaskSupplierProgressDto> Suppliers { get; set; } = new();
        public int TotalQuantity { get; set; }
        public decimal TotalAmount { get; set; }

        /// <summary>最后一家供应商第一次填上的时间；之后改数量不影响它。</summary>
        public DateTime? CompletedAt { get; set; }

        /// <summary>加进任务之前就已经填完，没有弹过窗。</summary>
        public bool CompletedBeforeSent { get; set; }
        public bool CompletedLate { get; set; }
        public DateTime? FirstSeenAt { get; set; }
        public string? FirstSeenByName { get; set; }
        public DateTime? LastRemindedAt { get; set; }
        public List<string> ManagerNames { get; set; } = new();
        public bool HasPushDevice { get; set; }
    }

    public class SeasonalCardTaskSupplierProgressDto
    {
        public string LocalSupplierCode { get; set; } = string.Empty;
        public string SupplierName { get; set; } = string.Empty;
        public bool IsDone { get; set; }

        /// <summary>当前生效批次的合计；没填为 null，填了 0 张是 0。</summary>
        public int? TotalQuantity { get; set; }
        public decimal? TotalAmount { get; set; }
        public DateTime? SubmittedAt { get; set; }
        public string? SubmittedByName { get; set; }
    }

    // ---- 店长 App ----

    public class SeasonalCardMyTasksDto
    {
        /// <summary>没填完的「任务 × 分店」数，首页红色数字用它。</summary>
        public int PendingCount { get; set; }
        public List<SeasonalCardMyTaskDto> Tasks { get; set; } = new();
    }

    public class SeasonalCardMyTaskDto
    {
        public string TaskGuid { get; set; } = string.Empty;
        public int SeasonYear { get; set; }
        public SeasonalCardType CardType { get; set; }
        public string CardTypeName { get; set; } = string.Empty;
        public string DueDate { get; set; } = string.Empty;
        public string ClosesOn { get; set; } = string.Empty;
        public string? Message { get; set; }

        /// <summary>我管的、发到这个任务里的分店；填完的也在内，弹窗只看没填完的。</summary>
        public List<SeasonalCardMyTaskStoreDto> Stores { get; set; } = new();
    }

    public class SeasonalCardMyTaskStoreDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
        public bool IsCompleted { get; set; }

        /// <summary>距截止日还有几天，按这家店的本地日期；0 = 今天截止，负数 = 已超期。</summary>
        public int DaysLeft { get; set; }

        /// <summary>最近一次发送或催办的时间。App 记住弹过哪个值，值变了就立刻再弹，不用拿手机时钟比较。</summary>
        public DateTime AlertedAt { get; set; }
        public List<SeasonalCardTaskSupplierProgressDto> Suppliers { get; set; } = new();
    }
}
