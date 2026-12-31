namespace BlazorApp.Chat;

/// <summary>
/// 把业务错误和请求格式错误转成统一的返回格式。放在框架的异常处理里面一层：
/// 「没有权限」「发得太快」是正常情况，不该在日志里记成未处理的异常。
/// </summary>
internal sealed class ChatErrorMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (ChatException ex) when (!context.Response.HasStarted)
        {
            if (ex.StatusCode == StatusCodes.Status503ServiceUnavailable)
            {
                context.Response.Headers.RetryAfter = "5";
            }

            await WriteAsync(context, ex.StatusCode, ChatResponse.Error(ex.ErrorCode, ex.Message));
        }
        catch (BadHttpRequestException ex) when (!context.Response.HasStarted)
        {
            await WriteAsync(context, ex.StatusCode, ChatResponse.Error(ChatErrorCodes.InvalidRequest, "请求格式不对"));
        }
    }

    private static Task WriteAsync(HttpContext context, int status, ChatResponse<object> response)
    {
        context.Response.StatusCode = status;
        return context.Response.WriteAsJsonAsync(response);
    }
}
