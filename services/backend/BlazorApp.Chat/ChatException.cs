namespace BlazorApp.Chat;

/// <summary>要原样告诉 App 的业务错误。其他异常一律 500，细节只进日志。</summary>
public sealed class ChatException(int statusCode, string errorCode, string message) : Exception(message)
{
    public int StatusCode { get; } = statusCode;

    public string ErrorCode { get; } = errorCode;

    public static ChatException Invalid(string message) =>
        new(StatusCodes.Status400BadRequest, ChatErrorCodes.InvalidRequest, message);

    public static ChatException Forbidden(string message) =>
        new(StatusCodes.Status403Forbidden, ChatErrorCodes.Forbidden, message);

    /// <summary>不是成员也用这一条，不透露群是否存在。</summary>
    public static ChatException ConversationNotFound() =>
        new(StatusCodes.Status404NotFound, ChatErrorCodes.ConversationNotFound, "群聊不存在，或者你不在这个群里");

    public static ChatException MessageNotFound() =>
        new(StatusCodes.Status404NotFound, ChatErrorCodes.MessageNotFound, "消息不存在");

    public static ChatException Conflict(string errorCode, string message) =>
        new(StatusCodes.Status409Conflict, errorCode, message);

    public static ChatException AuthUnavailable() =>
        new(StatusCodes.Status503ServiceUnavailable, ChatErrorCodes.AuthUnavailable, "暂时无法确认登录状态，请稍后重试");
}
