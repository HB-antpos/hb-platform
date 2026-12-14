namespace BlazorApp.Chat;

/// <summary>返回格式与主后台的 ApiResponse 一致，App 可以用同一套解包和错误提示。</summary>
public sealed record ChatResponse<T>(bool Success, T? Data, string? Message = null, string? ErrorCode = null);

public static class ChatResponse
{
    public static ChatResponse<T> Ok<T>(T data) => new(true, data);

    public static ChatResponse<object> Error(string errorCode, string message) => new(false, null, message, errorCode);
}

public static class ChatErrorCodes
{
    /// <summary>没带令牌、令牌无效或登录已失效。App 走刷新令牌的流程。</summary>
    public const string Unauthorized = "CHAT_UNAUTHORIZED";

    /// <summary>暂时没法确认登录（主后台连不上）。App 稍后重试，不能当成登录失效。</summary>
    public const string AuthUnavailable = "CHAT_AUTH_UNAVAILABLE";

    public const string Forbidden = "CHAT_FORBIDDEN";

    public const string InvalidRequest = "CHAT_INVALID_REQUEST";

    public const string ConversationNotFound = "CHAT_CONVERSATION_NOT_FOUND";

    public const string MessageNotFound = "CHAT_MESSAGE_NOT_FOUND";

    /// <summary>这家店已经有门店群了。</summary>
    public const string StoreGroupExists = "CHAT_STORE_GROUP_EXISTS";

    /// <summary>同一个客户端消息编号已经用在另一个群里。</summary>
    public const string DuplicateClientMessage = "CHAT_DUPLICATE_CLIENT_MESSAGE";

    /// <summary>全员禁言，或公司公告群只有总部能发。</summary>
    public const string SendNotAllowed = "CHAT_SEND_NOT_ALLOWED";

    public const string RecallExpired = "CHAT_RECALL_EXPIRED";

    public const string AttachmentNotFound = "CHAT_ATTACHMENT_NOT_FOUND";

    /// <summary>文件已撤回，或超过 90 天被清掉。App 显示「已过期」，不要重试。</summary>
    public const string AttachmentGone = "CHAT_ATTACHMENT_GONE";

    /// <summary>对象存储没配置或暂时连不上。文字聊天不受影响。</summary>
    public const string StorageUnavailable = "CHAT_STORAGE_UNAVAILABLE";

    public const string TooManyRequests = "CHAT_TOO_MANY_REQUESTS";

    public const string ServerError = "CHAT_SERVER_ERROR";
}
