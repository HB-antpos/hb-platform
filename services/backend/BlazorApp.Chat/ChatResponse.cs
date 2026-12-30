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

    /// <summary>这个群的置顶已经满了。App 提示先取消一条，并打开置顶列表。</summary>
    public const string PinLimit = "CHAT_PIN_LIMIT";

    public const string AttachmentNotFound = "CHAT_ATTACHMENT_NOT_FOUND";

    /// <summary>文件已撤回，或超过 90 天被清掉。App 显示「已过期」，不要重试。</summary>
    public const string AttachmentGone = "CHAT_ATTACHMENT_GONE";

    /// <summary>对象存储没配置或暂时连不上。文字聊天不受影响。</summary>
    public const string StorageUnavailable = "CHAT_STORAGE_UNAVAILABLE";

    public const string TooManyRequests = "CHAT_TOO_MANY_REQUESTS";

    /// <summary>不在班、没权限或这家店没有门店群。App 重新取对讲状态，按里面的原因显示。</summary>
    public const string IntercomNotAvailable = "CHAT_INTERCOM_NOT_AVAILABLE";

    /// <summary>暂时没法确认是否在班（主后台连不上）。App 稍后重试，不能当成不在班。</summary>
    public const string IntercomUnconfirmed = "CHAT_INTERCOM_UNCONFIRMED";

    /// <summary>对讲令牌已经作废：对讲被关了。原生层退出频道。</summary>
    public const string IntercomSessionEnded = "CHAT_INTERCOM_SESSION_ENDED";

    /// <summary>有人正在说话，消息里写明是谁。</summary>
    public const string IntercomBusy = "CHAT_INTERCOM_BUSY";

    /// <summary>点名要找的人没开对讲（或者已经下班）。不会改成对全店说。</summary>
    public const string IntercomTargetOffline = "CHAT_INTERCOM_TARGET_OFFLINE";

    /// <summary>这次说话已经结束（松手、说满 30 秒或被关），手机停止录音。</summary>
    public const string IntercomNotSpeaking = "CHAT_INTERCOM_NOT_SPEAKING";

    public const string IntercomTalkNotFound = "CHAT_INTERCOM_TALK_NOT_FOUND";

    /// <summary>被禁言时连对讲一起禁了：不能说，照样能听。</summary>
    public const string IntercomMuted = "CHAT_INTERCOM_MUTED";

    /// <summary>点名要找的人正在通话，听不到对讲。</summary>
    public const string IntercomTargetInCall = "CHAT_INTERCOM_TARGET_IN_CALL";

    /// <summary>通话没配置、总开关关着，或者转发声音画面的服务器连不上。</summary>
    public const string CallUnavailable = "CHAT_CALL_UNAVAILABLE";

    /// <summary>通话已经结束，或者通话令牌不对。手机停止响铃、退出通话页。</summary>
    public const string CallEnded = "CHAT_CALL_ENDED";

    /// <summary>同一个账号已经在另一台手机上接了。</summary>
    public const string CallAnsweredElsewhere = "CHAT_CALL_ANSWERED_ELSEWHERE";

    /// <summary>自己正在另一台手机上通话，或者有人正在打给自己。</summary>
    public const string CallAlreadyInCall = "CHAT_CALL_ALREADY_IN_CALL";

    public const string CallFull = "CHAT_CALL_FULL";

    /// <summary>对方正在通话。他会收到一条未接。</summary>
    public const string CallTargetBusy = "CHAT_CALL_TARGET_BUSY";

    /// <summary>对方的 App 太旧，响不了。</summary>
    public const string CallTargetOutdated = "CHAT_CALL_TARGET_OUTDATED";

    /// <summary>对方没有通话权限。</summary>
    public const string CallTargetNotAllowed = "CHAT_CALL_TARGET_NOT_ALLOWED";

    /// <summary>等来电令牌作废：退出登录、停用或收回了权限。PDA 停掉常驻服务。</summary>
    public const string CallWaitRejected = "CHAT_CALL_WAIT_REJECTED";

    /// <summary>翻译没开放：总开关关着，或者他的店不在试用名单里。App 重取身份，收起翻译入口。</summary>
    public const string TranslateNotAllowed = "CHAT_TRANSLATE_NOT_ALLOWED";

    /// <summary>这一次没翻成：超时、Claude 连不上或拒绝了。可以重试。</summary>
    public const string TranslateFailed = "CHAT_TRANSLATE_FAILED";

    /// <summary>自己或全公司今天的翻译次数用完了，明天恢复。</summary>
    public const string TranslateLimit = "CHAT_TRANSLATE_LIMIT";

    public const string ServerError = "CHAT_SERVER_ERROR";
}
