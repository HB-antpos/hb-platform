using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.ProductCosts;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using SqlSugar;

namespace BlazorApp.Api.Services
{
    public class ProductStoreSyncService : IProductStoreSyncService
    {
        /// <summary>价格任务来源代码：商品管理同步（Web 监控页、员工 App 按它显示「商品管理同步」）。</summary>
        public const string PriceTaskSource = "ProductSync";

        /// <summary>预览最多返回的行数（计数仍按全部组合计算）。</summary>
        private const int PreviewRowLimit = 300;

        private const int CodeBatchSize = 500;

        private readonly SqlSugarContext _db;
        private readonly IConfiguration _configuration;
        private readonly ILogger<ProductStoreSyncService> _logger;
        private readonly IStorePriceUpdateTaskService? _priceTaskService;

        public ProductStoreSyncService(
            SqlSugarContext db,
            IConfiguration configuration,
            ILogger<ProductStoreSyncService> logger,
            IStorePriceUpdateTaskService? priceTaskService = null
        )
        {
            _db = db;
            _configuration = configuration;
            _logger = logger;
            _priceTaskService = priceTaskService;
        }

        private ISqlSugarClient CreateIndependentConnection()
        {
            return SqlSugarContext.CreateConcurrentConnection(_configuration);
        }

        /// <summary>
        /// 同步商品到分店
        /// 将选中的商品（进货价、零售价、折扣、是否自动定价、是否特殊商品）同步到指定分店
        /// 同时同步 StoreMultiCodeProduct 和 StoreRetailPrice 两张表
        /// StoreMultiCodeProduct 数据来自 ProductSetCode（产品套装多码表）
        /// StoreRetailPrice 数据来自 Product（零售价按价格任务口径：仓库零售价优先）和建议折扣
        /// 两种模式：直接改价（立即写分店价，价格变了的分店收「待换标签」）；
        /// 通知分店改价（零售价 / 折扣不写，价格不同的分店收「需改价」）。
        /// 如果目标分店不存在该商品记录，则创建包含所选字段的新记录，不发任务
        /// </summary>
        /// <param name="request">同步请求参数</param>
        /// <returns>同步结果</returns>
        public async Task<ApiResponse<SyncProductsToStoresResult>> SyncProductsToStoresAsync(
            SyncProductsToStoresRequest request
        )
        {
            try
            {
                // 关键位置：兼容前端只传 fields 的新协议，避免 bool 默认值导致误同步。
                request.NormalizeFieldSelection();

                if (request.ProductCodes == null || request.ProductCodes.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresResult>.Error(
                        "商品编码列表不能为空",
                        "VALIDATION_ERROR"
                    );
                }

                if (request.StoreCodes == null || request.StoreCodes.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresResult>.Error(
                        "目标分店编码列表不能为空",
                        "VALIDATION_ERROR"
                    );
                }

                if (!HasAnySyncField(request))
                {
                    return ApiResponse<SyncProductsToStoresResult>.Error(
                        "请至少选择一个要同步的字段",
                        "VALIDATION_ERROR"
                    );
                }

                var result = new SyncProductsToStoresResult
                {
                    TotalProducts = request.ProductCodes.Count,
                    TotalStores = request.StoreCodes.Count,
                    Mode = request.Mode,
                };
                var failureDetails = new List<BatchOperationFailureDto>();

                var productDb = _db.ProductDb;
                var productSetCodeDb = _db.ProductSetCodeDb;

                var products = await productDb
                    .AsQueryable()
                    .Where(p => p.ProductCode != null && request.ProductCodes.Contains(p.ProductCode))
                    .Where(p => p.IsDeleted == false)
                    .ToListAsync();

                if (products.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresResult>.Error(
                        "未找到有效的商品",
                        "NOT_FOUND"
                    );
                }

                var allProductCodes = products
                    .Select(p => p.ProductCode)
                    .Where(code => !string.IsNullOrWhiteSpace(code))
                    .Select(code => code!)
                    .ToList();

                List<ProductSetCode> productSetCodes = new();
                if (allProductCodes.Count > 0)
                {
                    productSetCodes = await productSetCodeDb
                        .AsQueryable()
                        // 门店多码关系的唯一事实来源是有效 ProductSetCode，不能依赖主商品 ProductType。
                        .Where(p =>
                            (p.SetType == 1 || p.SetType == 2)
                            && allProductCodes.Contains(p.ProductCode)
                        )
                        .Where(p => p.IsActive == true && p.IsDeleted == false)
                        .ToListAsync();
                }

                // 零售价 / 建议折扣按价格任务的同一口径读取，保证同步完不会立刻被判「需改价」。
                var targets = await LoadPriceTargetsAsync(allProductCodes);
                var actor = ResolveActor(request);

                _logger.LogInformation(
                    "开始并发同步 {ProductCount} 个商品到 {StoreCount} 个分店，模式 {Mode}，操作人 {Actor}",
                    products.Count,
                    request.StoreCodes.Count,
                    request.Mode,
                    actor
                );

                var syncTasks = request.StoreCodes
                    .Select<string, Func<Task<StoreSyncResult>>>(storeCode =>
                        () => SyncToSingleStoreAsync(request, storeCode, products, productSetCodes, targets, actor)
                    )
                    .ToList();

                var storeResults = await RunStoreSyncTasksAsync(syncTasks);

                var overwrites = new List<StorePriceOverwrite>();
                var createKeys = new List<StorePriceTaskKey>();
                var succeededStoreCodes = new List<string>();
                foreach (var storeResult in storeResults)
                {
                    if (storeResult.Success)
                    {
                        result.CreatedCount += storeResult.CreatedCount;
                        result.UpdatedCount += storeResult.UpdatedCount;
                        result.StoreMultiCodeProductCreatedCount += storeResult.StoreMultiCodeProductCreatedCount;
                        result.StoreMultiCodeProductUpdatedCount += storeResult.StoreMultiCodeProductUpdatedCount;
                        result.StoreRetailPriceCreatedCount += storeResult.StoreRetailPriceCreatedCount;
                        result.StoreRetailPriceUpdatedCount += storeResult.StoreRetailPriceUpdatedCount;
                        result.SkippedSpecialCount += storeResult.SkippedSpecialCount;
                        overwrites.AddRange(storeResult.Overwrites);
                        createKeys.AddRange(storeResult.CreateKeys);
                        succeededStoreCodes.Add(storeResult.StoreCode);
                    }
                    else
                    {
                        result.FailedCount += storeResult.FailedCount;
                        if (storeResult.Errors != null)
                        {
                            result.Errors.AddRange(storeResult.Errors);
                        }
                        failureDetails.AddRange(storeResult.FailureDetails);
                        result.FailedStoreCodes.Add(storeResult.StoreCode);
                    }
                }

                await EvaluatePriceTasksAsync(
                    request,
                    result,
                    allProductCodes,
                    succeededStoreCodes,
                    overwrites,
                    createKeys,
                    actor
                );

                // 第一期不建同步历史表：进货价 / 自动定价等不进任务表的改动靠这条结构化日志追溯。
                _logger.LogInformation(
                    "商品同步到分店完成。操作人 {Actor}，模式 {Mode}，只补空值 {OnlyFillEmpty}，字段 进货价={SyncPurchase} 零售价={SyncRetail} 折扣={SyncDiscount} 自动定价={SyncAutoPricing} 特殊商品={SyncSpecial}，商品 {ProductCodes}，成功分店 {SucceededStores}，失败分店 {FailedStores}，新建 {CreatedCount}，更新 {UpdatedCount}，特殊商品跳过 {SkippedSpecial}，新增待换标签 {LabelOnlyCreated}，新增需改价 {PriceUpdateCreated}，引用 {Reference}",
                    actor,
                    request.Mode,
                    request.OnlyFillEmpty,
                    request.SyncPurchasePrice,
                    request.SyncRetailPrice,
                    request.SyncDiscountRate,
                    request.SyncIsAutoPricing,
                    request.SyncIsSpecialProduct,
                    string.Join(",", allProductCodes),
                    string.Join(",", succeededStoreCodes),
                    string.Join(",", result.FailedStoreCodes),
                    result.CreatedCount,
                    result.UpdatedCount,
                    result.SkippedSpecialCount,
                    result.PriceTasks?.LabelOnlyCreated,
                    result.PriceTasks?.PriceUpdateCreated,
                    request.PriceTaskReference
                );

                return BuildAggregateResponse(result, failureDetails, succeededStoreCodes.Count);
            }
            catch (Exception ex) when (
                SetChildPurchasePriceMutationLock.TryResolveConflict(ex, out _)
            )
            {
                _logger.LogWarning(ex, "同步商品到分店遇到套装成本业务锁冲突");
                return ApiResponse<SyncProductsToStoresResult>.Error(
                    "套装商品正在被其他操作修改，请稍后重试",
                    SetChildPurchasePriceMutationLock.BusyErrorCode
                );
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "同步商品到分店失败");
                return ApiResponse<SyncProductsToStoresResult>.Error(
                    "商品同步到分店失败，请稍后重试或联系管理员",
                    "DATABASE_ERROR"
                );
            }
        }

        /// <summary>
        /// 同步预览（只读）：按分店 × 商品列出「现值 → 新值」和提交后的结果（待换标签 / 需改价 / 不变 / 新建 / 跳过）。
        /// 与执行共用 <see cref="ProductStoreSyncPlanner"/>，预览数与提交后的数一致（以提交时库里最新值为准）。
        /// </summary>
        public async Task<ApiResponse<SyncProductsToStoresPreviewDto>> PreviewSyncProductsToStoresAsync(
            SyncProductsToStoresRequest request,
            CancellationToken cancellationToken = default
        )
        {
            try
            {
                request.NormalizeFieldSelection();
                var requestedCodes = NormalizeCodes(request.ProductCodes);
                if (requestedCodes.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresPreviewDto>.Error("商品编码列表不能为空", "VALIDATION_ERROR");
                }

                var db = _db.Db;
                var products = new List<Product>();
                foreach (var batch in requestedCodes.Chunk(CodeBatchSize))
                {
                    var batchCodes = batch.ToList();
                    products.AddRange(
                        await db.Queryable<Product>()
                            .Where(p => p.ProductCode != null && batchCodes.Contains(p.ProductCode) && !p.IsDeleted)
                            .ToListAsync()
                    );
                }
                if (products.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresPreviewDto>.Error("未找到有效的商品", "NOT_FOUND");
                }

                var productCodes = products.Select(p => p.ProductCode!).ToList();
                var targets = await LoadPriceTargetsAsync(productCodes);
                var sources = products.ToDictionary(
                    p => p.ProductCode!,
                    p => BuildSource(p, targets),
                    StringComparer.OrdinalIgnoreCase
                );
                var storeCodes = NormalizeCodes(request.StoreCodes);
                var preview = new SyncProductsToStoresPreviewDto
                {
                    Mode = request.Mode,
                    TotalProducts = products.Count,
                    TotalStores = storeCodes.Count,
                    Products = products
                        .Select(p => new SyncProductsToStoresPreviewProductDto
                        {
                            ProductCode = p.ProductCode!,
                            ItemNumber = p.ItemNumber,
                            ProductName = p.ProductName,
                            PurchasePrice = p.PurchasePrice,
                            RetailPrice = sources[p.ProductCode!].RetailPrice,
                            ProductRetailPrice = p.RetailPrice,
                            IsAutoPricing = p.IsAutoPricing,
                            SuggestedDiscountRate = sources[p.ProductCode!].SuggestedDiscountRate,
                        })
                        .ToList(),
                };

                var activeStores = await db.Queryable<Store>()
                    .Where(store => store.IsActive && !store.IsDeleted)
                    .Select(store => new { store.StoreCode, store.StoreName })
                    .ToListAsync();
                var activeStoreNames = activeStores
                    .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
                    .GroupBy(store => store.StoreCode!.Trim(), StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => group.First().StoreName, StringComparer.OrdinalIgnoreCase);

                // 一次读出选中商品在全部分店的记录：既算各店「已有记录」数，也给选中分店做逐行预览。
                var storeRows = new List<StoreRetailPrice>();
                foreach (var batch in productCodes.Chunk(CodeBatchSize))
                {
                    var batchCodes = batch.ToList();
                    storeRows.AddRange(
                        await db.Queryable<StoreRetailPrice>()
                            .Where(row => row.ProductCode != null && batchCodes.Contains(row.ProductCode) && row.StoreCode != null)
                            .ToListAsync()
                    );
                }
                foreach (var group in storeRows
                    .Where(row => !row.IsDeleted && activeStoreNames.ContainsKey(row.StoreCode!.Trim()))
                    .GroupBy(row => row.StoreCode!.Trim(), StringComparer.OrdinalIgnoreCase))
                {
                    preview.StoreRecordCounts[group.Key] = group
                        .Select(row => row.ProductCode!.Trim())
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .Count();
                }

                if (storeCodes.Count == 0)
                {
                    return ApiResponse<SyncProductsToStoresPreviewDto>.OK(preview);
                }

                var rowsByKey = storeRows
                    .GroupBy(row => RowKey(row.StoreCode!, row.ProductCode!))
                    // 与执行一致：同店同商品取第一条（执行时 FirstOrDefault 也是取到的第一条）。
                    .ToDictionary(group => group.Key, group => group.First());
                IReadOnlyList<StorePendingPriceTask>? pendingTasks = null;
                if (_priceTaskService != null && ProductStoreSyncPlanner.AffectsPriceTasks(request))
                {
                    pendingTasks = await _priceTaskService.GetPendingTasksAsync(productCodes, storeCodes, cancellationToken);
                }
                var pendingByKey = (pendingTasks ?? Array.Empty<StorePendingPriceTask>())
                    .GroupBy(task => RowKey(task.StoreCode, task.ProductCode))
                    .ToDictionary(group => group.Key, group => group.First());
                preview.PriceTasksAvailable = pendingTasks != null;

                var rows = new List<SyncProductsToStoresPreviewRowDto>();
                var retailChangedStores = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var storeCode in storeCodes)
                {
                    activeStoreNames.TryGetValue(storeCode, out var storeName);
                    foreach (var product in products)
                    {
                        var code = product.ProductCode!;
                        rowsByKey.TryGetValue(RowKey(storeCode, code), out var existing);
                        if (existing?.IsDeleted == true)
                        {
                            // 已删除的分店记录执行时不会被改写，也不会重建：预览同样不列。
                            continue;
                        }

                        var source = sources[code];
                        var plan = ProductStoreSyncPlanner.Plan(request, source, existing);
                        pendingByKey.TryGetValue(RowKey(storeCode, code), out var pending);
                        targets.TryGetValue(code, out var target);
                        var outcome = ProductStoreSyncPlanner.Classify(
                            request,
                            plan,
                            target,
                            pending,
                            preview.PriceTasksAvailable
                        );
                        CountOutcome(preview, outcome);
                        if (plan.RetailOrDiscountChanged)
                        {
                            retailChangedStores.Add(storeCode);
                        }

                        rows.Add(new SyncProductsToStoresPreviewRowDto
                        {
                            StoreCode = storeCode,
                            StoreName = storeName,
                            ProductCode = code,
                            ItemNumber = product.ItemNumber,
                            ProductName = product.ProductName,
                            HasRecord = existing != null,
                            RetailPriceBefore = existing?.StoreRetailPriceValue,
                            RetailPriceAfter = plan.SkippedSpecial ? existing?.StoreRetailPriceValue : plan.RetailPrice,
                            PurchasePriceBefore = existing?.PurchasePrice,
                            PurchasePriceAfter = plan.SkippedSpecial ? existing?.PurchasePrice : plan.PurchasePrice,
                            DiscountRateBefore = existing?.DiscountRate,
                            DiscountRateAfter = plan.SkippedSpecial ? existing?.DiscountRate : plan.DiscountRate,
                            IsAutoPricingBefore = existing?.IsAutoPricing,
                            IsAutoPricingAfter = plan.SkippedSpecial ? existing?.IsAutoPricing : plan.IsAutoPricing,
                            Outcome = outcome,
                            ExistingTaskKind = pending?.Kind,
                        });
                    }
                }

                preview.TotalRows = rows.Count;
                preview.RetailChangedStoreCount = retailChangedStores.Count;
                if (rows.Count > PreviewRowLimit)
                {
                    // 行数太多时把会变化的排在前面，「不变」「跳过」放到后面再截断。
                    preview.RowsTruncated = true;
                    rows = rows
                        .Select((row, index) => (row, index))
                        .OrderBy(item => PreviewOutcomeOrder(item.row.Outcome))
                        .ThenBy(item => item.index)
                        .Take(PreviewRowLimit)
                        .Select(item => item.row)
                        .ToList();
                }
                preview.Rows = rows;
                return ApiResponse<SyncProductsToStoresPreviewDto>.OK(preview);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "同步到分店预览失败");
                return ApiResponse<SyncProductsToStoresPreviewDto>.Error(
                    "同步预览加载失败，请稍后重试",
                    "DATABASE_ERROR"
                );
            }
        }

        public static ApiResponse<SyncProductsToStoresResult> BuildAggregateResponse(
            SyncProductsToStoresResult result,
            IReadOnlyCollection<BatchOperationFailureDto>? failureDetails = null,
            int? succeededStoreCount = null
        )
        {
            var failures = failureDetails?.ToList() ?? new List<BatchOperationFailureDto>();
            var containsBusyFailure = failures.Any(failure =>
                string.Equals(
                    failure.ErrorCode,
                    SetChildPurchasePriceMutationLock.BusyErrorCode,
                    StringComparison.Ordinal
                )
            );
            // 通知分店改价时分店价可以一行都不写，不能再按「创建 + 更新 = 0」判断全部失败，改看有没有分店成功。
            var allFailed = succeededStoreCount.HasValue
                ? result.FailedCount > 0 && succeededStoreCount.Value == 0
                : result.FailedCount > 0 && result.CreatedCount + result.UpdatedCount == 0;
            if (allFailed)
            {
                return new ApiResponse<SyncProductsToStoresResult>
                {
                    Success = false,
                    Message = containsBusyFailure
                        ? "套装商品正在被其他操作修改，请稍后重试"
                        : "商品同步到分店失败，请稍后重试或联系管理员",
                    ErrorCode = containsBusyFailure
                        ? SetChildPurchasePriceMutationLock.BusyErrorCode
                        : "SYNC_PRODUCTS_TO_STORES_FAILED",
                    Data = result,
                    Details = failures.Count > 0 ? failures : result,
                    Timestamp = DateTime.UtcNow,
                };
            }

            var message = result.FailedCount > 0
                ? "商品同步到分店部分完成，部分分店失败"
                : "同步成功";
            var response = ApiResponse<SyncProductsToStoresResult>.OK(result, message);
            if (failures.Count > 0)
            {
                response.Details = failures;
            }
            return response;
        }

        public static async Task<List<T>> RunStoreSyncTasksAsync<T>(
            IReadOnlyList<Func<Task<T>>> taskFactories,
            int maxConcurrency = 3
        )
        {
            if (taskFactories.Count == 0)
            {
                return new List<T>();
            }

            var results = new T[taskFactories.Count];
            var nextIndex = -1;
            var workerCount = Math.Min(maxConcurrency, taskFactories.Count);

            async Task WorkerAsync()
            {
                while (true)
                {
                    var index = Interlocked.Increment(ref nextIndex);
                    if (index >= taskFactories.Count)
                    {
                        return;
                    }

                    results[index] = await taskFactories[index]();
                }
            }

            var workers = Enumerable.Range(0, workerCount).Select(_ => WorkerAsync()).ToList();
            await Task.WhenAll(workers);
            return results.ToList();
        }

        private static bool HasAnySyncField(SyncProductsToStoresRequest request) =>
            request.SyncPurchasePrice
            || request.SyncRetailPrice
            || request.SyncIsAutoPricing
            || request.SyncIsSpecialProduct
            || request.SyncDiscountRate;

        private static string ResolveActor(SyncProductsToStoresRequest request) =>
            string.IsNullOrWhiteSpace(request.RequestedBy) ? "System" : request.RequestedBy.Trim();

        private async Task<IReadOnlyDictionary<string, StorePriceTarget>> LoadPriceTargetsAsync(
            IReadOnlyCollection<string> productCodes
        )
        {
            if (_priceTaskService == null || productCodes.Count == 0)
            {
                return new Dictionary<string, StorePriceTarget>(StringComparer.OrdinalIgnoreCase);
            }
            return await _priceTaskService.GetPriceTargetsAsync(productCodes);
        }

        private static ProductStoreSyncPlanner.SourceValues BuildSource(
            Product product,
            IReadOnlyDictionary<string, StorePriceTarget> targets
        )
        {
            targets.TryGetValue(product.ProductCode ?? string.Empty, out var target);
            return new ProductStoreSyncPlanner.SourceValues(
                product.ProductCode!,
                product.LocalSupplierCode,
                product.PurchasePrice,
                // 任务目标价（仓库零售价优先）；没有任务服务时退回商品主档零售价（原有行为）。
                target?.RetailPrice ?? product.RetailPrice,
                product.IsAutoPricing,
                product.IsSpecialProduct,
                target?.DiscountRate
            );
        }

        /// <summary>
        /// 全部分店同步完成后统一评估价格任务：只评估同步成功的分店，未选中的分店不动。
        /// 放在所有分店之后、用请求作用域的连接串行执行，避免和分店独立连接并发抢锁。
        /// 任务生成失败只记日志和结果说明，不回滚已经改好的分店价格。
        /// </summary>
        private async Task EvaluatePriceTasksAsync(
            SyncProductsToStoresRequest request,
            SyncProductsToStoresResult result,
            IReadOnlyCollection<string> productCodes,
            IReadOnlyCollection<string> succeededStoreCodes,
            IReadOnlyCollection<StorePriceOverwrite> overwrites,
            IReadOnlyCollection<StorePriceTaskKey> createKeys,
            string actor
        )
        {
            if (
                _priceTaskService == null
                || succeededStoreCodes.Count == 0
                || !ProductStoreSyncPlanner.AffectsPriceTasks(request)
            )
            {
                return;
            }

            try
            {
                result.PriceTasks = await _priceTaskService.EvaluateSelectedStoresAsync(
                    productCodes,
                    succeededStoreCodes,
                    overwrites,
                    createKeys,
                    new PriceTaskInitiator(actor, PriceTaskSource, request.PriceTaskReference, DateTime.UtcNow)
                );
            }
            catch (Exception ex)
            {
                _logger.LogError(
                    ex,
                    "商品同步到分店后生成价格任务失败，分店价格不回滚。商品 {ProductCodes}，分店 {StoreCodes}",
                    string.Join(",", productCodes),
                    string.Join(",", succeededStoreCodes)
                );
                result.PriceTaskError = "分店价格已同步，但生成换标签 / 改价任务失败，请到「价格变更任务」页核对";
            }
        }

        private async Task<StoreSyncResult> SyncToSingleStoreAsync(
            SyncProductsToStoresRequest request,
            string storeCode,
            List<Product> products,
            List<ProductSetCode> productSetCodes,
            IReadOnlyDictionary<string, StorePriceTarget> targets,
            string actor
        )
        {
            var result = new StoreSyncResult { StoreCode = storeCode };

            ISqlSugarClient? independentDb = null;
            try
            {
                independentDb = CreateIndependentConnection();
                await independentDb.Ado.BeginTranAsync();

                var requestedProductCodes = products.Select(p => p.ProductCode).ToList();
                var lockScope = await SetChildPurchasePriceMutationLock.AcquireProductsAsync(
                    independentDb,
                    requestedProductCodes
                );
                // 等待业务锁期间来源主档或套装关系可能已变化，必须锁内重读，不能回写锁前缓存实体。
                products = await independentDb.Queryable<Product>()
                    .Where(p => p.ProductCode != null && requestedProductCodes.Contains(p.ProductCode))
                    .Where(p => !p.IsDeleted)
                    .ToListAsync();
                var lockedProductCodes = products
                    .Select(p => p.ProductCode)
                    .Where(code => !string.IsNullOrWhiteSpace(code))
                    .Select(code => code!)
                    .ToList();
                // 锁内复读保持 ProductSetCode 事实来源，避免回写锁前关系快照或受 ProductType 影响漏行。
                productSetCodes = lockedProductCodes.Count == 0
                    ? new List<ProductSetCode>()
                    : await independentDb.Queryable<ProductSetCode>()
                        .Where(p =>
                            (p.SetType == 1 || p.SetType == 2)
                            && lockedProductCodes.Contains(p.ProductCode)
                        )
                        .Where(p => p.IsActive && !p.IsDeleted)
                        .ToListAsync();
                lockScope.EnsureCovers(independentDb, lockedProductCodes);

                var storeMultiCodeProductDb = new SimpleClient<StoreMultiCodeProduct>(independentDb);
                var storeRetailPriceDb = new SimpleClient<StoreRetailPrice>(independentDb);

                // 先读分店现有记录并做规划：套装子项要看父商品是否按特殊商品跳过，价格任务要用覆盖前的旧值。
                var productCodes = products.Select(p => p.ProductCode).ToList();
                var existingRetailPriceRecords = await storeRetailPriceDb
                    .AsQueryable()
                    .Where(p => p.StoreCode == storeCode)
                    .Where(p => productCodes.Contains(p.ProductCode))
                    .ToListAsync();

                var plannedRows = new List<(Product Product, StoreRetailPrice? Existing, ProductStoreSyncPlanner.RowPlan Plan)>();
                foreach (var product in products)
                {
                    var existingRecord = existingRetailPriceRecords.FirstOrDefault(p =>
                        p.StoreCode == storeCode && p.ProductCode == product.ProductCode
                    );
                    if (existingRecord?.IsDeleted == true)
                    {
                        // 已删除的分店记录：原逻辑更新时带 !IsDeleted 条件，实际不会改写也不会重建，这里保持不动。
                        continue;
                    }
                    plannedRows.Add((
                        product,
                        existingRecord,
                        ProductStoreSyncPlanner.Plan(request, BuildSource(product, targets), existingRecord)
                    ));
                }
                var skippedParentCodes = plannedRows
                    .Where(row => row.Plan.SkippedSpecial)
                    .Select(row => row.Product.ProductCode!)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);

                // 本次新建或改写了零售价的多码子码：主价落库后要改回跟随本店主价。
                var retailWrittenMultiCodeRows = new List<StoreMultiCodeProduct>();
                if (productSetCodes.Count > 0)
                {
                    var productCodesNeedMultiCodeSync = productSetCodes
                        .Select(p => p.ProductCode)
                        .Where(code => !string.IsNullOrWhiteSpace(code))
                        .Select(code => code!)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();

                    var existingMultiCodeRecords = await storeMultiCodeProductDb
                        .AsQueryable()
                        .Where(p => p.StoreCode == storeCode)
                        .Where(p =>
                            p.ProductCode != null
                            && productCodesNeedMultiCodeSync.Contains(p.ProductCode)
                        )
                        .Where(p => !p.IsDeleted)
                        .ToListAsync();

                    var newMultiCodeRecords = new List<StoreMultiCodeProduct>();
                    var updateMultiCodeRecords = new List<(StoreMultiCodeProduct Record, bool WriteRetail)>();

                    foreach (var productSetCode in productSetCodes)
                    {
                        var existingRecord = existingMultiCodeRecords.FirstOrDefault(p =>
                            p.StoreCode == storeCode
                            && p.ProductCode == productSetCode.ProductCode
                            && p.MultiCodeProductCode == productSetCode.SetProductCode
                        );

                        if (existingRecord == null)
                        {
                            var newRecord = new StoreMultiCodeProduct
                            {
                                UUID = UuidHelper.GenerateUuid7(),
                                StoreCode = storeCode,
                                ProductCode = productSetCode.ProductCode,
                                MultiCodeProductCode = productSetCode.SetProductCode,
                                StoreMultiCodeProductCode = storeCode + productSetCode.SetProductCode,
                                MultiBarcode = productSetCode.SetBarcode,
                                // Type1/Type2 均先以空成本落库，统一服务再按门店主成本计算，避免复制总部旧值。
                                PurchasePrice = null,
                                // 新建记录两种模式都带上零售价（分店原来没有，不存在「通知改价」）。
                                MultiCodeRetailPrice = request.SyncRetailPrice
                                    ? productSetCode.SetRetailPrice
                                    : null,
                                IsAutoPricing = false,
                                IsActive = true,
                                CreatedBy = actor,
                                CreatedAt = DateTime.Now,
                            };
                            newMultiCodeRecords.Add(newRecord);
                            retailWrittenMultiCodeRows.Add(newRecord);
                        }
                        else
                        {
                            // Type1/Type2 子项成本只能由统一服务写回，不能先覆盖为总部成本。
                            var writeRetail = ProductStoreSyncPlanner.ShouldWriteMultiCodeRetail(
                                request,
                                existingRecord.MultiCodeRetailPrice,
                                productSetCode.SetRetailPrice,
                                skippedParentCodes.Contains(productSetCode.ProductCode ?? string.Empty)
                            );
                            if (writeRetail)
                            {
                                existingRecord.MultiCodeRetailPrice = productSetCode.SetRetailPrice;
                                retailWrittenMultiCodeRows.Add(existingRecord);
                            }

                            existingRecord.MultiBarcode = productSetCode.SetBarcode;
                            existingRecord.UpdatedBy = actor;
                            existingRecord.UpdatedAt = DateTime.Now;
                            updateMultiCodeRecords.Add((existingRecord, writeRetail));
                        }
                    }

                    if (newMultiCodeRecords.Count > 0)
                    {
                        await independentDb
                            .Fastest<StoreMultiCodeProduct>()
                            .PageSize(2000)
                            .BulkCopyAsync(newMultiCodeRecords);
                        result.StoreMultiCodeProductCreatedCount = newMultiCodeRecords.Count;
                        result.CreatedCount += newMultiCodeRecords.Count;
                    }

                    if (updateMultiCodeRecords.Count > 0)
                    {
                        foreach (var (record, writeRetail) in updateMultiCodeRecords)
                        {
                            var update = independentDb.Updateable<StoreMultiCodeProduct>()
                                .Where(x => x.UUID == record.UUID && !x.IsDeleted);
                            if (writeRetail)
                                update = update.SetColumns(x =>
                                    x.MultiCodeRetailPrice == record.MultiCodeRetailPrice
                                );
                            await update
                                .SetColumns(x => x.MultiBarcode == record.MultiBarcode)
                                .SetColumns(x => x.UpdatedBy == record.UpdatedBy)
                                .SetColumns(x => x.UpdatedAt == record.UpdatedAt)
                                .ExecuteCommandAsync();
                        }
                        result.StoreMultiCodeProductUpdatedCount = updateMultiCodeRecords.Count;
                        result.UpdatedCount += updateMultiCodeRecords.Count;
                    }
                }

                var newRetailPriceRecords = new List<StoreRetailPrice>();
                var updateRetailPriceRecords = new List<(StoreRetailPrice Record, ProductStoreSyncPlanner.RowPlan Plan)>();

                foreach (var (product, existingRecord, plan) in plannedRows)
                {
                    var productCode = product.ProductCode!;
                    if (ProductStoreSyncPlanner.CanCreatePriceTask(request, plan))
                    {
                        result.CreateKeys.Add(new StorePriceTaskKey(storeCode, productCode));
                    }

                    if (plan.SkippedSpecial)
                    {
                        result.SkippedSpecialCount += 1;
                        continue;
                    }

                    if (plan.IsNew || existingRecord == null)
                    {
                        newRetailPriceRecords.Add(new StoreRetailPrice
                        {
                            UUID = UuidHelper.GenerateUuid7(),
                            StoreCode = storeCode,
                            ProductCode = productCode,
                            StoreProductCode = storeCode + productCode,
                            SupplierCode = product.LocalSupplierCode,
                            PurchasePrice = plan.PurchasePrice,
                            StoreRetailPriceValue = plan.RetailPrice,
                            IsAutoPricing = plan.IsAutoPricing,
                            IsSpecialProduct = plan.IsSpecialProduct,
                            DiscountRate = plan.DiscountRate,
                            IsActive = true,
                            CreatedBy = actor,
                            CreatedAt = DateTime.Now,
                        });
                        continue;
                    }

                    if (!plan.HasWrites)
                    {
                        // 例如通知模式只勾了零售价：分店记录一个字段都不写，交给价格任务。
                        continue;
                    }

                    if (plan.RetailOrDiscountChanged)
                    {
                        // 写库前采集旧值（货架上的价格），事后无法推断。
                        result.Overwrites.Add(new StorePriceOverwrite(
                            storeCode,
                            productCode,
                            plan.OldRetailPrice,
                            plan.OldDiscountRate
                        ));
                    }
                    updateRetailPriceRecords.Add((existingRecord, plan));
                }

                if (newRetailPriceRecords.Count > 0)
                {
                    await independentDb
                        .Fastest<StoreRetailPrice>()
                        .PageSize(2000)
                        .BulkCopyAsync(newRetailPriceRecords);
                    result.StoreRetailPriceCreatedCount = newRetailPriceRecords.Count;
                    result.CreatedCount += newRetailPriceRecords.Count;
                }

                if (updateRetailPriceRecords.Count > 0)
                {
                    var updatedAt = DateTime.Now;
                    foreach (var (record, plan) in updateRetailPriceRecords)
                    {
                        var uuid = record.UUID;
                        var purchasePrice = plan.PurchasePrice;
                        var retailPrice = plan.RetailPrice;
                        var discountRate = plan.DiscountRate;
                        var isAutoPricing = plan.IsAutoPricing;
                        var isSpecialProduct = plan.IsSpecialProduct;
                        var update = independentDb.Updateable<StoreRetailPrice>()
                            .Where(x => x.UUID == uuid && !x.IsDeleted);
                        if (plan.WritePurchase)
                            update = update.SetColumns(x => x.PurchasePrice == purchasePrice);
                        if (plan.WriteRetail)
                            update = update.SetColumns(x => x.StoreRetailPriceValue == retailPrice);
                        if (plan.WriteDiscount)
                            update = update.SetColumns(x => x.DiscountRate == discountRate);
                        if (plan.WriteAutoPricing)
                            update = update.SetColumns(x => x.IsAutoPricing == isAutoPricing);
                        if (plan.WriteSpecial)
                            update = update.SetColumns(x => x.IsSpecialProduct == isSpecialProduct);
                        await update
                            .SetColumns(x => x.UpdatedBy == actor)
                            .SetColumns(x => x.UpdatedAt == updatedAt)
                            .ExecuteCommandAsync();
                    }
                    result.StoreRetailPriceUpdatedCount = updateRetailPriceRecords.Count;
                    result.UpdatedCount += updateRetailPriceRecords.Count;
                }

                // 上面多码写的是总部价；分店主价已全部落库，一品多码统一改成本店主价（套装子项不动）。
                // 通知改价模式下分店主价没变，新补的多码同样按分店现价卖，不会提前用上总部新价。
                await StoreMultiCodeRetailPriceFollower.FollowAsync(
                    independentDb,
                    retailWrittenMultiCodeRows.Select(x => (x.StoreCode, x.ProductCode)),
                    actor,
                    retailWrittenMultiCodeRows.Select(x => x.MultiCodeProductCode)
                );
                await StoreMultiCodeRetailPriceFollower.FollowProductsAsync(
                    independentDb,
                    plannedRows
                        .Where(row => row.Plan.WriteRetail && !row.Plan.SkippedSpecial)
                        .Select(row => row.Product.ProductCode),
                    new[] { storeCode },
                    actor
                );

                if (productSetCodes.Any(x => x.SetType == 1 || x.SetType == 2))
                {
                    var setParentCodes = productSetCodes
                        .Select(x => x.ProductCode)
                        .Where(code => !string.IsNullOrWhiteSpace(code))
                        .Select(code => code!)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();
                    var storeParentPrices = await independentDb.Queryable<StoreRetailPrice>()
                        .Where(price =>
                            price.StoreCode == storeCode
                            && price.ProductCode != null
                            && setParentCodes.Contains(price.ProductCode)
                            && price.IsActive
                            && !price.IsDeleted
                        )
                        .ToListAsync();
                    var invalidParentPrice = setParentCodes.FirstOrDefault(productCode =>
                    {
                        var matching = storeParentPrices
                            .Where(price => string.Equals(price.ProductCode, productCode, StringComparison.OrdinalIgnoreCase))
                            .ToList();
                        return matching.Count != 1 || matching[0].PurchasePrice.GetValueOrDefault() <= 0;
                    });
                    if (invalidParentPrice != null)
                    {
                        throw new InvalidOperationException($"门店 {storeCode} 主商品 {invalidParentPrice} 成本记录缺失、重复或为空");
                    }

                    // 门店关系已完整落库后统一计算：Type1 按零售价分摊，Type2 等于对应门店主成本。
                    var writeback = await new SetChildPurchasePriceService(independentDb)
                        .RecalculateStoresLockedAsync(
                            lockScope,
                            productCodes,
                            new[] { storeCode },
                            actor
                        );
                    if (writeback.StoreMultiCodeProduct.SkippedGroupCount > 0)
                    {
                        throw new InvalidOperationException(
                            writeback.Errors.FirstOrDefault()?.Reason ?? "目标套装组无法重算"
                        );
                    }
                }

                await independentDb.Ado.CommitTranAsync();
                result.Success = true;
            }
            catch (Exception ex)
            {
                if (independentDb != null)
                {
                    try
                    {
                        await independentDb.Ado.RollbackTranAsync();
                    }
                    catch (Exception rollbackEx)
                    {
                        _logger.LogWarning(
                            rollbackEx,
                            "同步商品到分店 {StoreCode} 回滚失败",
                            storeCode
                        );
                    }
                }
                _logger.LogError(ex, "同步商品到分店 {StoreCode} 失败", storeCode);
                var isBusy = SetChildPurchasePriceMutationLock.TryResolveConflict(ex, out _);
                var message = isBusy
                    ? $"分店 {storeCode}: 套装商品正在被其他操作修改，请稍后重试"
                    : $"分店 {storeCode} 同步失败，请稍后重试或联系管理员";
                result.Success = false;
                result.FailedCount = 1;
                result.ErrorCode = isBusy
                    ? SetChildPurchasePriceMutationLock.BusyErrorCode
                    : "SYNC_PRODUCTS_TO_STORES_FAILED";
                result.Errors = new List<string> { message };
                result.FailureDetails.Add(new BatchOperationFailureDto
                {
                    ItemKey = storeCode,
                    Message = message,
                    ErrorCode = result.ErrorCode,
                });
                // 整店回滚：这家店的覆盖旧值 / 任务白名单都作废。
                result.Overwrites.Clear();
                result.CreateKeys.Clear();
            }
            finally
            {
                if (independentDb != null)
                {
                    independentDb.Dispose();
                }
            }

            return result;
        }

        private static List<string> NormalizeCodes(IEnumerable<string>? codes) =>
            (codes ?? Enumerable.Empty<string>())
                .Where(code => !string.IsNullOrWhiteSpace(code))
                .Select(code => code.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

        private static (string, string) RowKey(string storeCode, string productCode) =>
            (storeCode.Trim().ToUpperInvariant(), productCode.Trim().ToUpperInvariant());

        private static void CountOutcome(SyncProductsToStoresPreviewDto preview, string outcome)
        {
            switch (outcome)
            {
                case ProductStoreSyncPreviewOutcomes.LabelOnly:
                    preview.LabelOnlyCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.PriceUpdate:
                    preview.PriceUpdateCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.Updated:
                    preview.UpdatedCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.Created:
                    preview.CreatedCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.SkippedSpecial:
                    preview.SkippedSpecialCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.SpecialNoTask:
                    preview.SpecialNoTaskCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.NotNotified:
                    preview.NotNotifiedCount += 1;
                    break;
                case ProductStoreSyncPreviewOutcomes.TaskClosed:
                    preview.TaskClosedCount += 1;
                    break;
                default:
                    preview.UnchangedCount += 1;
                    break;
            }
        }

        private static int PreviewOutcomeOrder(string outcome) => outcome switch
        {
            ProductStoreSyncPreviewOutcomes.LabelOnly => 0,
            ProductStoreSyncPreviewOutcomes.PriceUpdate => 1,
            ProductStoreSyncPreviewOutcomes.Created => 2,
            ProductStoreSyncPreviewOutcomes.TaskClosed => 3,
            ProductStoreSyncPreviewOutcomes.NotNotified => 4,
            ProductStoreSyncPreviewOutcomes.Updated => 5,
            ProductStoreSyncPreviewOutcomes.SpecialNoTask => 6,
            ProductStoreSyncPreviewOutcomes.SkippedSpecial => 7,
            _ => 8,
        };

        private class StoreSyncResult
        {
            public string StoreCode { get; set; } = string.Empty;
            public bool Success { get; set; }
            public int CreatedCount { get; set; }
            public int UpdatedCount { get; set; }
            public int FailedCount { get; set; }
            public int StoreMultiCodeProductCreatedCount { get; set; }
            public int StoreMultiCodeProductUpdatedCount { get; set; }
            public int StoreRetailPriceCreatedCount { get; set; }
            public int StoreRetailPriceUpdatedCount { get; set; }
            public int SkippedSpecialCount { get; set; }
            public List<StorePriceOverwrite> Overwrites { get; } = new();
            public List<StorePriceTaskKey> CreateKeys { get; } = new();
            public List<string> Errors { get; set; } = new();
            public string? ErrorCode { get; set; }
            public List<BatchOperationFailureDto> FailureDetails { get; set; } = new();
        }
    }
}
