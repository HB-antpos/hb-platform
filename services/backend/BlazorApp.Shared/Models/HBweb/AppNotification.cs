using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 通知平台的一条通知：内容只存一份，接收人另存在 <see cref="AppNotificationRecipient"/>。
/// 实时通道（SignalR）与后续的 App 推送都只是投递方式，站内消息以本表为准，客户端断线后按收件箱补齐。
/// </summary>
[SugarTable("AppNotification")]
public sealed class AppNotification
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 32)]
    public string NotificationId { get; set; } = string.Empty;

    /// <summary>业务类型，见 <see cref="AppNotificationTypes"/>；客户端据此决定图标与跳转页面。</summary>
    [SugarColumn(IsNullable = false, Length = 64)]
    public string Type { get; set; } = string.Empty;

    /// <summary>见 <see cref="AppNotificationPriorities"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Priority { get; set; } = AppNotificationPriorities.Normal;

    [SugarColumn(IsNullable = false, Length = 200)]
    public string Title { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 1000)]
    public string Body { get; set; } = string.Empty;

    /// <summary>跳转参数（JSON 对象，键值均为字符串，发布时限 4000 字符）；不放敏感数据，详情由客户端凭登录态另行拉取。</summary>
    [SugarColumn(IsNullable = true, Length = 4000)]
    public string? DataJson { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? StoreCode { get; set; }

    /// <summary>业务幂等键：同键重复发布只保留第一条，也是撤回时定位通知的依据。</summary>
    [SugarColumn(IsNullable = true, Length = 200)]
    public string? DedupeKey { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? ExpiresAtUtc { get; set; }

    /// <summary>业务已失效（如审批被系统自动取消）时撤回；撤回后不再出现在收件箱与未读数中。</summary>
    [SugarColumn(IsNullable = true)]
    public DateTime? RevokedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedBy { get; set; } = "System";
}

/// <summary>通知接收人：每人一行，已读状态按人记录。</summary>
[SugarTable("AppNotificationRecipient")]
public sealed class AppNotificationRecipient
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 32)]
    public string NotificationId { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string UserGUID { get; set; } = string.Empty;

    /// <summary>冗余通知创建时间，收件箱按人 + 时间倒序翻页时不必回表排序。</summary>
    [SugarColumn(IsNullable = false)]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? ReadAtUtc { get; set; }
}

public static class AppNotificationPriorities
{
    public const int Normal = 0;

    /// <summary>需要立即注意（如黑名单告警）：客户端弹窗并提示音，App 推送走高优先级通道。</summary>
    public const int High = 1;

    public static bool IsValid(int priority) => priority is Normal or High;
}

/// <summary>通知业务类型。新增类型时客户端按未知类型兜底展示，不会因为不认识而丢弃。</summary>
public static class AppNotificationTypes
{
    /// <summary>后台「发一条测试通知给自己」，用于验证各端接收链路。</summary>
    public const string Test = "system.test";

    /// <summary>不受欢迎人员名单疑似命中（需人工复核）；只发给该店持有 FaceMatch.Unwelcome.Notify 的人，文案不含姓名与事件细节。</summary>
    public const string FaceUnwelcomeHit = "face.unwelcome-hit";

    /// <summary>不受欢迎人员名单条目到期前 30 天的复核提醒（发给提交人与批准人，不含姓名与事件细节）。</summary>
    public const string FaceUnwelcomeExpiring = "face.unwelcome-expiring";

    /// <summary>考勤审批已提交（请假 / 补卡 / 用餐加工时），发给有权审该门店的审批人；文案为英文，不含原因、备注等个人信息。</summary>
    public const string ApprovalSubmitted = "approval.submitted";

    /// <summary>考勤审批已处理（通过 / 驳回），发给申请人；文案为英文，不含审批意见。</summary>
    public const string ApprovalDecided = "approval.decided";

    /// <summary>员工提交了头像照片，发给能审的店长或管理员；Data 只带 submissionId，不含照片。</summary>
    public const string AvatarSubmitted = "approval.avatar-submitted";

    /// <summary>头像审核完了（通过 / 退回），发给本人。</summary>
    public const string AvatarDecided = "approval.avatar-decided";

    /// <summary>
    /// 门店价格更新合并推送：仓库调价后本店有商品需要改价或换货架标签（同一门店窗口内多条任务合并为一条）。
    /// 只发给该店持有 StoreProducts.PriceUpdates 的人；正文为英文，只带数量，不含商品与价格明细。
    /// </summary>
    public const string StorePriceUpdates = "store.price_updates";

    /// <summary>新品到店每日推送（门店本地 8 点）：只发给该店持有 Container.MobileNewProductsView 的人，Data 只带门店、本地日期与新增数量。</summary>
    public const string ContainerNewProducts = "container.new_products";

    /// <summary>
    /// 供应商节日预订单：提醒还没提交订单的分店（截止前 72 / 24 小时自动发，采购也可手动发）。
    /// 发给下单人员授权里能替这些店下单的人；正文为英文，只含订单表名称、分店名与截止时间。Data 只带 formGuid。
    /// </summary>
    public const string SupplierPreorderReminder = "supplier-preorder.reminder";

    /// <summary>
    /// 设备管家远程拍照：某条拍照指令的第一张照片已传回（同一条指令只发一次），只发给下指令的人。
    /// Data 只带 deviceId 与 commandId，不含照片；<c>device-agent.</c> 是推送敏感前缀，锁屏上只显示通用文案。
    /// </summary>
    public const string DeviceAgentPhotoUploaded = "device-agent.photo-uploaded";

    /// <summary>
    /// 受管平板电池告警（过热 / 插电掉电 / 充不进电 / 电池健康新开或升到「告警」级），同台同类 24 小时最多一次。
    /// 只发给全公司持有 DeviceRegistration.DeviceAgent.BatteryAlert 的人；正文为英文。站内通知 Data 带 deviceId、storeCode、alertType；
    /// 虽以 <c>device-agent.</c> 开头，但在推送豁免表（Push:Expo:NonSensitiveTypes 的默认值）里：系统推送锁屏显示原文，
    /// data 带上这几项，员工 App 点开直达该台平板的电池页。
    /// </summary>
    public const string DeviceAgentBatteryAlert = "device-agent.battery-alert";

    /// <summary>
    /// 受管平板电池每日汇总（悉尼 8 点）：过去 24 小时开着过的电池告警（不含「快没电」），没有就不发。
    /// 收件人同上；正文为英文，只带数量与门店。Data 带 date（悉尼日期 yyyy-MM-dd）。同样在推送豁免表里，锁屏显示原文。
    /// </summary>
    public const string DeviceAgentBatteryDaily = "device-agent.battery-daily";

    /// <summary>
    /// 丢失模式：平板已设上解锁 PIN 并锁屏（每个案件一次），只发给标记人。正文为英文，Data 带 deviceId、caseId。
    /// 丢失模式三种通知都是推送敏感类型：系统推送只显示通用文案、不带 data，具体内容只在收件箱里。
    /// </summary>
    public const string DeviceAgentLostLocked = "device-agent.lost-locked";

    /// <summary>
    /// 丢失模式：断开 10 分钟以上的丢失平板重新联网，同一案件每小时最多一条。
    /// 发给标记人和全公司持有 DeviceRegistration.DeviceAgent.LostMode 的人。Data 带 deviceId、caseId。
    /// </summary>
    public const string DeviceAgentLostReconnected = "device-agent.lost-reconnected";

    /// <summary>
    /// 丢失模式：自动拍的照片第一张入库（同一条指令一次），发给上一种的收件人里同时持有
    /// DeviceRegistration.DeviceAgent.ViewPhoto 的人。Data 带 deviceId、caseId、commandId，不含照片。
    /// </summary>
    public const string DeviceAgentLostPhotoUploaded = "device-agent.lost-photo-uploaded";

    /// <summary>
    /// 收银屏消息已被收银设备确认，只发给发送人。「一台确认即可」的消息只在第一台确认时发一次，「每台都要确认」的每台各发一次。
    /// 正文为英文，只带确认人、设备编号与门店，不含消息正文。Data 带 messageId、storeCode、deviceCode，App 点开跳到该条消息的详情。
    /// </summary>
    public const string PosMessageAcknowledged = "pos-message.acknowledged";

    /// <summary>
    /// 贺卡填报任务：发给任务分店的店长（新任务、手动催办、截止前自动提醒），一人管几家店合并成一条。
    /// 正文为英文，只含节日、分店名与截止日期。Data 带 taskGuid、cardType，只涉及一家店时再带 storeCode，App 点开进贺卡任务页。
    /// </summary>
    public const string SeasonalCardTask = "seasonal-card.task";

    /// <summary>
    /// 群聊新消息。由群聊服务发起，只有系统推送、不进收件箱（见 IPushOnlyNotificationPublisher）；标题是群名，正文直接显示消息内容，
    /// 这是用户定的，所以不要把 <c>chat.</c> 加进推送敏感前缀。主库里的这份正文 7 天后删掉，见 ExpoPushSender。
    /// </summary>
    public const string ChatMessage = "chat.message";
}
