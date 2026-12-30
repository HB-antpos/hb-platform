using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreOrders.PasteReplace.Domain;

internal readonly record struct PasteReplaceValidationResult(
    bool IsValid,
    string ErrorMessage
)
{
    internal static PasteReplaceValidationResult Valid() => new(true, string.Empty);

    internal static PasteReplaceValidationResult Invalid(string errorMessage) =>
        new(false, errorMessage);
}

internal sealed record PasteReplaceMutationPlan(
    string OrderGuid,
    IReadOnlyList<string> DetailGuidsToDelete,
    IReadOnlyList<WareHouseOrderDetails> DetailsToUpdate,
    IReadOnlyList<WareHouseOrderDetails> DetailsToInsert
);

internal static class PasteReplaceOrderLinesRules
{
    internal static bool IsSupportedTargetField(string targetField)
    {
        return string.Equals(
                targetField,
                StoreOrderPasteTargetFields.Quantity,
                StringComparison.OrdinalIgnoreCase
            )
            || string.Equals(
                targetField,
                StoreOrderPasteTargetFields.AllocQuantity,
                StringComparison.OrdinalIgnoreCase
            );
    }

    internal static bool IsSupportedAction(string? action)
    {
        if (string.IsNullOrWhiteSpace(action))
        {
            return true;
        }

        return string.Equals(
                action,
                StoreOrderPasteActions.Replace,
                StringComparison.OrdinalIgnoreCase
            )
            || string.Equals(
                action,
                StoreOrderPasteActions.Append,
                StringComparison.OrdinalIgnoreCase
            )
            || string.Equals(
                action,
                StoreOrderPasteActions.Skip,
                StringComparison.OrdinalIgnoreCase
            );
    }

    internal static string NormalizeAction(string? action)
    {
        if (string.IsNullOrWhiteSpace(action))
        {
            return StoreOrderPasteActions.Replace;
        }

        if (
            string.Equals(
                action,
                StoreOrderPasteActions.Append,
                StringComparison.OrdinalIgnoreCase
            )
        )
        {
            return StoreOrderPasteActions.Append;
        }

        if (
            string.Equals(
                action,
                StoreOrderPasteActions.Skip,
                StringComparison.OrdinalIgnoreCase
            )
        )
        {
            return StoreOrderPasteActions.Skip;
        }

        return StoreOrderPasteActions.Replace;
    }

    /// <summary>
    /// 粘贴里的负数只有「写入发货数量」才有意义（负数发货 = 退货行）；
    /// 写入订货数量时订货数量永远 ≥ 0，负数照旧过滤。
    /// </summary>
    internal static bool IsAllocQuantityTarget(string? targetField)
    {
        return string.Equals(
            targetField?.Trim(),
            StoreOrderPasteTargetFields.AllocQuantity,
            StringComparison.OrdinalIgnoreCase
        );
    }

    /// <summary>
    /// 本次粘贴是否放行退货行：必须同时满足「写入发货数量」和「有分店订单退货权限」。
    /// </summary>
    internal static bool AllowsReturnLines(string? targetField, bool canRecordReturns)
    {
        return canRecordReturns && IsAllocQuantityTarget(targetField);
    }

    /// <summary>
    /// 请求里是否带了退货行（写入发货数量、数量为负、没有标成跳过）。
    /// 控制器用它决定要不要查退货权限：普通粘贴不会多一次授权查询。
    /// </summary>
    internal static bool ContainsReturnLines(PasteReplaceOrderLinesDto request)
    {
        return IsAllocQuantityTarget(request.TargetField)
            && request.Items.Any(item => IsImportableItem(item, allowReturnLines: true) && item.Quantity < 0);
    }

    /// <summary>
    /// 一行是否会被写入：有商品编码、没标成跳过、数量 ≥ 0（0 用于清零已有明细）；
    /// 负数只有在放行退货行时才写入，否则照旧过滤。任务的导入 / 跳过计数与实际写入共用这一个判定。
    /// </summary>
    internal static bool IsImportableItem(ProductQuantityDto item, bool allowReturnLines)
    {
        return !string.IsNullOrWhiteSpace(item.ProductCode)
            && (item.Quantity >= 0 || allowReturnLines)
            && !string.Equals(
                NormalizeAction(item.Action),
                StoreOrderPasteActions.Skip,
                StringComparison.OrdinalIgnoreCase
            );
    }

    internal static List<ProductQuantityDto> NormalizeImportableItems(
        IReadOnlyCollection<ProductQuantityDto> items,
        bool allowReturnLines = false
    )
    {
        return items
            .Where(item => IsImportableItem(item, allowReturnLines))
            .Select(item =>
            {
                // 退货字段只随负数行带入；正数 / 0 的行即使带了也丢弃，保持原有口径。
                var isReturnItem = item.Quantity < 0;
                return new ProductQuantityDto
                {
                    ProductCode = item.ProductCode.Trim(),
                    Quantity = item.Quantity,
                    ImportPrice = item.ImportPrice,
                    Action = NormalizeAction(item.Action),
                    ReturnReason = isReturnItem ? item.ReturnReason : null,
                    ReturnDisposition = isReturnItem ? item.ReturnDisposition : null,
                    ReturnNote = isReturnItem ? item.ReturnNote : null,
                };
            })
            .ToList();
    }

    internal static decimal CalculateImportAmount(decimal? quantity, decimal? importPrice)
    {
        return (quantity ?? 0) * (importPrice ?? 0);
    }
}
