using BlazorApp.Api.Features.StoreOrders.Common;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Features.StoreOrders.PasteReplace;

internal sealed class PasteReplaceOrderLinesHandler(
    PasteReplaceOrderLinesValidator validator,
    PasteReplaceOrderLinesQuery query,
    PasteReplaceOrderLinesCommand command,
    ILogger<PasteReplaceOrderLinesHandler> logger
) : IStoreOrderPasteReplaceExecutor
{
    public Task<ApiResponse<bool>> PasteReplaceOrderLinesAsync(
        PasteReplaceOrderLinesDto request
    ) => PasteReplaceOrderLinesAsync(request, canRecordReturns: false);

    public async Task<ApiResponse<bool>> PasteReplaceOrderLinesAsync(
        PasteReplaceOrderLinesDto request,
        bool canRecordReturns
    )
    {
        try
        {
            // 保持旧入口的错误优先级：先判断订单，再验证目标字段和动作。
            var order = await query.GetEditableOrderAsync(request.OrderGUID);
            if (order == null)
            {
                return new ApiResponse<bool>
                {
                    Success = false,
                    Message = "Order not found or not editable",
                };
            }

            var validation = validator.Validate(request);
            if (!validation.IsValid)
            {
                return new ApiResponse<bool>
                {
                    Success = false,
                    Message = validation.ErrorMessage,
                };
            }

            var plan = await query.PrepareAsync(
                order,
                request.Items,
                request.TargetField,
                canRecordReturns
            );
            await command.ExecuteAsync(plan);
            return new ApiResponse<bool> { Success = true, Data = true };
        }
        catch (StoreOrderReturnRuleException ex)
        {
            // 退货行不合规（缺原因、本单已有订货等）是业务校验失败，不是系统错误：
            // 此时还没写库，整批不落库，中文原因原样回给前端，不记错误日志。
            return new ApiResponse<bool> { Success = false, Message = ex.Message };
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "PasteReplaceOrderLinesAsync failed");
            return new ApiResponse<bool> { Success = false, Message = ex.Message };
        }
    }
}
