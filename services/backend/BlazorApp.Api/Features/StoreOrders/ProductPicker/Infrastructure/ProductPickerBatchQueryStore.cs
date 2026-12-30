using System.Linq.Expressions;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreOrders.ProductPicker.Domain;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreOrders.ProductPicker.Infrastructure;

internal sealed class ProductPickerBatchQueryStore(SqlSugarContext context)
{
    private readonly ISqlSugarClient _db = context.Db;

    internal async Task<List<StoreOrderProductDto>> LookupAsync(
        ProductPickerBatchLookupInput input
    )
    {
        var codes = input.Codes.ToList();
        return await _db.Queryable<Product>()
            .InnerJoin<WarehouseProduct>(
                (product, warehouseProduct) =>
                    product.ProductCode == warehouseProduct.ProductCode
            )
            .LeftJoin<WarehouseCategory>(
                (product, warehouseProduct, category) =>
                    product.WarehouseCategoryGUID == category.CategoryGUID
            )
            .LeftJoin<ProductGrade>(
                (product, warehouseProduct, category, grade) =>
                    product.ProductCode == grade.ProductCode && !grade.IsDeleted
            )
            .Where(
                (product, warehouseProduct, category, grade) =>
                    !product.IsDeleted && !warehouseProduct.IsDeleted
            )
            .Where(
                (product, warehouseProduct, category, grade) =>
                    (product.ItemNumber != null && codes.Contains(product.ItemNumber))
                    || (product.Barcode != null && codes.Contains(product.Barcode))
                    || (
                        product.ProductCode != null
                        && codes.Contains(product.ProductCode)
                    )
            )
            .Select(
                (product, warehouseProduct, category, grade) =>
                    new StoreOrderProductDto
                    {
                        ProductCode = product.ProductCode ?? string.Empty,
                        ItemNumber = product.ItemNumber,
                        Barcode = product.Barcode,
                        ProductName = product.ProductName,
                        ProductImage = product.ProductImage,
                        CategoryName = category.CategoryName,
                        WarehouseCategoryGUID = product.WarehouseCategoryGUID,
                        OEMPrice = warehouseProduct.OEMPrice,
                        MinOrderQuantity = warehouseProduct.MinOrderQuantity ?? 1,
                        StockQuantity = warehouseProduct.StockQuantity ?? 0,
                        PackQty = product.MiddlePackageQuantity,
                        ImportPrice = warehouseProduct.ImportPrice,
                        Grade = grade.Grade,
                    }
            )
            .ToListAsync();
    }

    /// <summary>
    /// 在商品主档里按单列精确匹配非仓库商品（没有未删除的仓库商品记录）。
    /// 一次只查一列：三列用 OR 拼在一起走不了索引，500 个码在 17 万行主档上要 4～6 秒，拆开后不到 1 秒。
    /// 价格口径与 Excel 粘贴写入一致：进口价取主档进货价，零售价取主档零售价，最小订货量为 1。
    /// </summary>
    internal async Task<List<StoreOrderProductDto>> LookupNonWarehouseAsync(
        IReadOnlyList<string> lookupCodes,
        ProductPickerLookupKey key
    )
    {
        var codes = lookupCodes.ToList();
        Expression<Func<Product, HBLocalSupplier, bool>> matchesKey = key switch
        {
            ProductPickerLookupKey.ItemNumber => (product, supplier) =>
                codes.Contains(product.ItemNumber!),
            ProductPickerLookupKey.Barcode => (product, supplier) =>
                codes.Contains(product.Barcode!),
            _ => (product, supplier) => codes.Contains(product.ProductCode!),
        };

        return await _db.Queryable<Product>()
            .LeftJoin<HBLocalSupplier>(
                (product, supplier) =>
                    product.LocalSupplierCode == supplier.LocalSupplierCode
                    && !supplier.IsDeleted
            )
            .Where(
                (product, supplier) =>
                    !product.IsDeleted
                    && product.ProductCode != null
                    && !SqlFunc.Subqueryable<WarehouseProduct>()
                        .Where(warehouseProduct =>
                            warehouseProduct.ProductCode == product.ProductCode
                            && !warehouseProduct.IsDeleted
                        )
                        .Any()
            )
            .Where(matchesKey)
            .Select(
                (product, supplier) =>
                    new StoreOrderProductDto
                    {
                        ProductCode = product.ProductCode ?? string.Empty,
                        ItemNumber = product.ItemNumber,
                        Barcode = product.Barcode,
                        ProductName = product.ProductName,
                        ProductImage = product.ProductImage,
                        WarehouseCategoryGUID = product.WarehouseCategoryGUID,
                        LocalSupplierCode = product.LocalSupplierCode,
                        LocalSupplierName = supplier.Name,
                        OEMPrice = product.RetailPrice ?? 0,
                        MinOrderQuantity = 1,
                        StockQuantity = 0,
                        PackQty = product.MiddlePackageQuantity,
                        ImportPrice = product.PurchasePrice ?? 0,
                    }
            )
            .ToListAsync();
    }
}
