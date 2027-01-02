using BlazorApp.Api.Features.StoreInventory;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>分店库存接口的外壳：先算出当前操作人，再执行；失败按服务给的状态码和错误码返回，异常只记日志不外露。</summary>
internal static class StoreInventoryActionRunner
{
    public static async Task<IActionResult> RunAsync<T>(
        ControllerBase controller,
        IStoreInventoryAccessService accessService,
        ILogger logger,
        string operation,
        Func<StoreInventoryOperator, Task<StoreInventoryResult<T>>> action)
    {
        try
        {
            var access = await accessService.ResolveAsync(controller.User);
            if (!access.Success)
            {
                return Failure(controller, access);
            }
            var result = await action(access.Data!);
            return result.Success
                ? controller.Ok(new { success = true, data = result.Data })
                : Failure(controller, result);
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "分店库存接口失败: {Operation}", operation);
            return controller.StatusCode(500, new { success = false, message = "服务器内部错误" });
        }
    }

    private static ObjectResult Failure<T>(ControllerBase controller, StoreInventoryResult<T> result) =>
        controller.StatusCode(result.StatusCode, new { success = false, errorCode = result.ErrorCode, message = result.Message });
}
