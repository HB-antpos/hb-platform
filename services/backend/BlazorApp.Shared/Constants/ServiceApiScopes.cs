namespace BlazorApp.Shared.Constants;

public static class ServiceApiScopes
{
    public const string ReadAppUpdateDecisions = "Service.ReadAppUpdateDecisions";
    public const string WritePerformanceMetrics = "Service.WritePerformanceMetrics";
    public const string WriteReleaseEvents = "Service.WriteReleaseEvents";
    public const string RemoteMaintenance = "Service.RemoteMaintenance";

    /// <summary>POS API 为已登记的大屏收银设备换取「订货助手」短期设备令牌。</summary>
    public const string IssuePosDeviceSupplierAssistantTokens =
        "Service.IssuePosDeviceSupplierAssistantTokens";

    /// <summary>群聊服务：确认一个员工登录令牌现在是否有效。</summary>
    public const string ChatVerifyTokens = "Service.Chat.VerifyTokens";

    /// <summary>群聊服务：读取人员目录（姓名、分店、群聊权限）。</summary>
    public const string ChatReadDirectory = "Service.Chat.ReadDirectory";

    /// <summary>群聊服务：给指定账号发只推送、不进收件箱的通知。</summary>
    public const string ChatSendPush = "Service.Chat.SendPush";

    /// <summary>群聊服务：查一批账号此刻是否在班、在哪家店。</summary>
    public const string ChatReadOnShift = "Service.Chat.ReadOnShift";
}

public static class ServiceApiTokenPurposes
{
    public const string MobileOtaPublisher = "mobile-ota-publisher";
    public const string PosIpadUpdateDecisionReader = "pos-ipad-update-decision-reader";
    public const string QualityCiReporter = "quality-ci-reporter";
    public const string DeploymentAcceptanceReporter = "deployment-acceptance-reporter";
    public const string RemoteMaintenanceGateway = "remote-maintenance-gateway";
    public const string PosSupplierAssistantTokenIssuer = "pos-supplier-assistant-token-issuer";
    public const string ChatService = "chat-service";
}
